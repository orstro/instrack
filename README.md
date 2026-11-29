# InstaTrack

A lightweight, static Instagram account tracker built with HTML, CSS and vanilla JavaScript. Enter a public username, scan real profile numbers, save each scan in IndexedDB, and compare it with the previous scan.

Visitors need no setup: the site talks to a secure backend that holds the lookup credential. The credential is **never** shipped to the browser.

## What the lookup can and cannot do

- Looks up **public Instagram profiles** by username.
- Returns follower count, following count, media/post count, display name and profile picture when the provider exposes them.
- Private, age-restricted or nonexistent profiles return an explicit error — no guessed numbers.
- Missing fields stay `Unknown`. Nothing is fabricated.
- The app never asks for Instagram passwords and never uses private/unofficial browser-side endpoints.

Changes are **numerical differences between saved scans**. A `+12 followers` result is not a list of new followers and the UI says so.

## Architecture

```
Vercel (static frontend + serverless API)
index.html / css / JS modules ──same-origin GET /api/*──▶ api/[...path].js
IndexedDB (in the browser)                              │
                                                        └──▶ lib/api.js ──HTTPS──▶ OOMOL Connector gateway
```

The browser only calls its own Vercel domain, so no browser or network can block a cross-origin `workers.dev` request. The API runs as a Vercel serverless function using the shared handler in `lib/api.js`; the OOMOL key is a Vercel environment variable and is never available to visitors. If the site is still opened from GitHub Pages, the client automatically retries the optional direct Worker URL.

## Backend

The shared handler uses the OOMOL Connector action `unifapi.get_instagram_user` as its primary lookup, mapping the returned public fields into InstaTrack's scan format. An optional Meta Instagram Graph API path remains as a fallback if no OOMOL key is configured.

Required environment variable on Vercel (Project Settings → Environment Variables, for Production/Preview/Development):

- `OOMOL_API_KEY` — a personal OOMOL Connector key (`api-…`), created at <https://console.oomol.com/api-key>.

Optional fallback variables:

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

Deploy the repository root to Vercel: import `orstro/instrack`, set Root Directory to `.`, use no build command, and add `OOMOL_API_KEY` in Project Settings → Environment Variables. `api/[...path].js` serves `/api/health`, `/api/scan`, `/api/avatar`, `/api/contribute` and `/api/cached` on the same origin, so the frontend uses `DEFAULT_API_BASE = '/api'`. GitHub Pages still works via the direct-Worker fallback in `FALLBACK_API_BASE`.

**Important:** turn off Vercel Deployment Protection (Vercel Authentication / Password Protection) for the project. While it is on, `/api/health` returns the Vercel login page instead of JSON and visitors who are not signed in see a broken app. The app detects that page and shows a specific error. After changing the setting, reopen the site in a private window and confirm `/api/health` returns JSON with `"configured":true`.

Visitors can point the app at their own Worker with the gear icon in the header. If `/api` is unavailable (for example on GitHub Pages), the client retries once against the direct Worker. "Use default backend" clears the saved URL and returns to `/api`.

Some networks block `*.workers.dev` entirely. The error banner shows the exact URL that was tried, and the "Live lookup blocked?" panel lets visitors save numbers they read on the profile instead. Those entries are clearly labelled as manual and never presented as API results.

## Free browser helper

Open `browser-helper.html` on the deployed site and drag the bookmarklet to the bookmarks bar. While logged into Instagram, open a public profile and click the bookmark. It reads the follower count, following count, name and profile picture that your browser can already see, then sends them to `/api/contribute` as a simple GET query. No password, cookie or private data is sent.

Contributed snapshots are served by `/api/scan` for seven days, so the next visitor gets a free result without a paid provider. Manual entries and successful live scans also contribute automatically. Sources are labelled "free shared snapshot" in the UI, never as a live API result.

Without configuration, snapshots live in each serverless instance's memory. For a genuinely shared cache, create a free Cloudflare KV namespace, bind it as `LOOKUP_CACHE` in `worker/wrangler.toml`, and deploy the Worker. The browser checks both the same-origin Vercel cache and the direct Worker cache before any paid scan, and mirrors every contribution to both. The Vercel function uses its in-memory cache; the Worker uses KV when the binding exists.

## Browser extension

The `extension/` folder contains a Manifest V3 extension for Chrome, Edge, Brave and Firefox. It saves the same public profile fields as the bookmarklet, but with a normal popup button. The deployed site exposes it at `/extension.html` with a ZIP download at `/extension.zip`. Load it unpacked from `chrome://extensions` (Developer mode → Load unpacked → select the unzipped `extension/` folder). See `extension/README.md` for details.

For local development, any static file server works:

```bash
python -m http.server 8000
```

Chart.js is loaded from a CDN; everything else is local.

## Use the tracker

1. Enter a username (with or without `@`, or an `instagram.com/…` profile URL) and tap **Scan account**.
2. The app shows the real retrieved values, the change since the previous scan, and any statistics the provider did not return.
3. Open an account card to see its chart and complete scan history.
4. Export JSON or CSV, delete one account, or clear all history from the dashboard.

History is stored in IndexedDB on the current device and browser. Refreshing keeps it. Clearing browser site data removes it. Export first if you want a backup.

## Files

```
instagram-tracker/
├── index.html            UI structure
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
│   └── [...path].js      Vercel serverless function for /api/*
├── lib/
│   └── api.js            shared backend handler (OOMOL lookup, Meta fallback)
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
