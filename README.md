# InstaTrack

A lightweight, static Instagram account tracker built with HTML, CSS and vanilla JavaScript. Use the free browser extension on a profile you are viewing, then enter the username on the site to load the saved numbers, store them in IndexedDB, and compare them with the previous profile.

Visitors need no account, API key or paid lookup. Every number comes from a public snapshot saved by the extension in the visitor's own browser.

## What the extension shares

- Username, follower count, following count, post count, display name and profile image URL when the page shows them.
- Private, age-restricted or unavailable fields stay `Unknown`. Nothing is fabricated.
- The extension never asks for an Instagram password and never sends cookies or private messages.
- If no saved profile exists for a username, the site tells the visitor to use the extension.

Changes are **numerical differences between saved scans**. A `+12 followers` result is not a list of new followers and the UI says so.

## Architecture

```
Extension on instagram.com -> GET /api/contribute -> Vercel shared snapshot
Website on Vercel          -> GET /api/cached      -> Vercel shared snapshot
Website                    -> IndexedDB           -> local profile history

```

The website never calls a paid lookup. It only reads free shared snapshots through the same-origin Vercel function, with the direct Worker as a fallback. The optional OOMOL/Meta providers remain in lib/api.js for custom deployments, but the public site does not use them.

## Backend

The shared handler uses the OOMOL Connector action `unifapi.get_instagram_user` as its primary lookup, mapping the returned public fields into InstaTrack's scan format. An optional Meta Instagram Graph API path remains as a fallback if no OOMOL key is configured.

Public lookups no longer need any provider key — visitors only read shared snapshots. The backend variables below are optional for custom/admin use:

- `ADMIN_KEY` — secret for the private `/admin.html` page (do not commit it).
- `OOMOL_API_KEY` — a personal OOMOL Connector key (`api-…`), created at <https://console.oomol.com/api-key>.
- `META_ACCESS_TOKEN`
- `IG_USER_ID`

Never put these values in the repository or in `vercel.json`.

The optional Cloudflare Worker uses the same `lib/api.js` handler and can be deployed separately for the GitHub Pages fallback:

```bash
cd worker
cp wrangler.toml.example wrangler.toml
npx wrangler login
npx wrangler secret put OOMOL_API_KEY
npx wrangler deploy
```

Check the deployment:

```bash
curl https://instrack-api.<your-subdomain>.workers.dev/health
# {"ok":true,"configured":true,"provider":"OOMOL Connector",...}
```

The backend includes a best-effort in-memory limit of 15 scans per minute per instance.

## Frontend deployment

Deploy the repository root to Vercel with no build command. api/[...path].js serves /api/cached, /api/contribute and /api/avatar on the same origin; api/admin/snapshots.js serves the private admin route. The public website no longer calls /api/scan or any paid provider.

**Important:** keep Vercel Deployment Protection off. /api/cached must return JSON to visitors, not a Vercel login page.

The client checks the same-origin Vercel cache first, then the direct Worker cache. No account, API key or settings screen is needed.

If no snapshot is found for a username, the site says to use the free extension on that Instagram profile and try again.

## Private admin page

`/admin` (alias of `/admin.html`) is the owner-only view of snapshots contributed by visitors. It is not linked from the public UI. Open `/admin` and enter the demo admin key. An `ADMIN_KEY` environment variable can override the hardcoded demo value. The key is kept only in `sessionStorage` for the current browser tab; **Log out** clears it. The page calls `GET /api/admin/snapshots` with `X-Admin-Key`.

This public demo uses a hardcoded fallback key in `lib/api.js`, so no Vercel variable is required. For a genuinely private deployment, replace that value with a secret `ADMIN_KEY` environment variable and remove the fallback. A missing or wrong key returns `401 UNAUTHORIZED`.

## Free browser helper

Open `browser-helper.html` on the deployed site and drag the bookmarklet to the bookmarks bar. While logged into Instagram, open a public profile and click the bookmark. It reads the follower count, following count, name and profile picture that your browser can already see, then sends them to `/api/contribute` as a simple GET query. No password, cookie or private data is sent.

Contributed snapshots are served by `/api/cached` for seven days. The extension and bookmarklet are the only sources for the public site. Sources are labelled "free shared snapshot" in the UI.

Without configuration, snapshots live in each serverless instance memory. For a genuinely shared cache, create a free Cloudflare KV namespace, bind it as `LOOKUP_CACHE` in `worker/wrangler.toml`, and deploy the Worker. The browser checks both the same-origin Vercel cache and the direct Worker cache, and the extension mirrors every contribution to both.

## Browser extension

The `extension/` folder contains a Manifest V3 extension for Chrome, Edge, Brave and Firefox. It saves the same public profile fields as the bookmarklet, but with a normal popup button. The deployed site exposes it at `/extension.html` with a ZIP download at `/extension.zip`. Load it unpacked from `chrome://extensions` (Developer mode → Load unpacked → select the unzipped `extension/` folder). See `extension/README.md` for details.

For local development, any static file server works:

```bash
python -m http.server 8000
```

Chart.js is loaded from a CDN; everything else is local.

## Use the tracker

1. Install the free extension, open an Instagram profile, and click **Save this profile**. It opens InstaTrack with that snapshot already loaded.
2. Enter that username on the site and tap **Find profile**. If nothing is saved yet, the site links back to the extension.
3. Open an account card to see its chart and complete scan history.
4. Export JSON or CSV, delete one account, or clear all history from the dashboard.

History is stored in IndexedDB on the current device and browser. Refreshing keeps it. Clearing browser site data removes it. Export first if you want a backup.

## Files

```
instagram-tracker/
├── index.html            UI structure
├── admin.html            private snapshot viewer
├── admin/
│   └── index.html        /admin alias that opens the viewer
├── browser-helper.html    free bookmarklet installer
├── extension.html         website install page + extension.zip download
├── extension.zip          downloadable extension package
├── extension/            optional Chrome/Edge/Firefox extension
├── style.css             responsive light/dark design
├── app.js                rendering, routing and actions
├── database.js           IndexedDB storage
├── instagram-api.js      validation and secure backend client
├── comparison.js         pure comparison/formatting rules
├── charts.js             Chart.js wrapper
├── assets/               logo, favicon and background
├── api/
│   ├── [...path].js      Vercel serverless function for /api/*
│   └── admin/
│       └── snapshots.js  explicit route for the private admin endpoint
├── lib/
│   ├── api.js            shared backend handler (snapshot cache, admin list, optional providers)
│   └── vercel.js         Vercel request adapter
├── worker/
│   ├── index.js          optional Cloudflare Worker entry point
│   └── wrangler.toml.example
├── tests/                Node test suite (development only)
└── README.md
```

## Testing

Node.js is only needed for development tests — the website itself has no build step or runtime dependency:

```bash
node --test tests/*.test.js
```

The tests cover username validation, comparison states, response normalization, the IndexedDB save/compare/delete/clear flow, the Vercel function, and both backend providers (using small in-memory fakes).

## Common errors

| Message | Meaning |
| --- | --- |
| `API_NOT_CONFIGURED` | `OOMOL_API_KEY` is missing from Vercel environment variables (or Worker secrets). |
| `AUTH_ERROR` | The backend credential expired or lacks access. Renew the secret. |
| `UNSUPPORTED_ACCOUNT` | Profile is private, age-gated, or could not be found. |
| `RATE_LIMITED` | Too many scans in a short period. Wait a minute. |
| `OOMOL_INSUFFICIENT_CREDIT` | The OOMOL account has no credit left. Top it up at <https://console.oomol.com>. |
| `STAT_UNAVAILABLE` | The provider omitted the follower count; nothing was saved. |
| `NETWORK_ERROR` | Backend offline or unreachable (after one retry on the default Worker). |
| `WRONG_URL` | An advanced custom backend URL points at a webpage instead of the API. |

Not affiliated with Meta, Instagram or OOMOL.
