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
GitHub Pages (static frontend) ──GET /health, /scan──▶ Cloudflare Worker
index.html / css / JS modules                         api/worker.js
IndexedDB (in the browser)                            │
                                                      └──HTTPS──▶ OOMOL Connector gateway
```

The frontend only knows the public Worker URL. The OOMOL API key stays in Worker secrets and is never available to visitors.

## Backend

The Worker uses the OOMOL Connector action `unifapi.get_instagram_user` as its primary lookup, mapping the returned public fields into InstaTrack's scan format. An optional Meta Instagram Graph API path remains as a fallback if no OOMOL key is configured.

Required secret:

- `OOMOL_API_KEY` — a personal OOMOL Connector key (`api-…`), created at <https://console.oomol.com/api-key>.

Optional fallback secrets:

- `META_ACCESS_TOKEN`
- `IG_USER_ID`

Deploy with Wrangler:

```bash
cd api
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

The Worker includes a best-effort in-memory limit of 15 scans per minute per IP.

## Frontend deployment

The default backend URL is set in `instagram-api.js` (`DEFAULT_API_BASE`). If you deploy your own Worker, update that constant and push. GitHub Pages serves the repository root from the `main` branch.

Visitors can point the app at their own Worker with the gear icon in the header. If a saved URL becomes unreachable, the client retries once against the public default Worker so scans keep working; the custom URL is not discarded. "Use default backend" clears the saved URL.

Some networks block `*.workers.dev` entirely. The error banner shows the exact URL that was tried, and the "Live lookup blocked?" panel lets visitors save numbers they read on the profile instead. Those entries are clearly labelled as manual and never presented as API results.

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
├── style.css             responsive light/dark design
├── app.js                rendering, routing and actions
├── database.js           IndexedDB storage
├── instagram-api.js      validation and secure backend client
├── comparison.js         pure comparison/formatting rules
├── charts.js             Chart.js wrapper
├── assets/               logo, favicon and background
├── api/
│   ├── worker.js         Cloudflare Worker (OOMOL lookup, Meta fallback)
│   └── wrangler.toml.example
├── tests/                Node test suite (development only)
└── README.md
```

## Testing

Node.js is only needed for development tests — the website itself has no build step or runtime dependency:

```bash
node --test tests/*.test.js
```

The tests cover username validation, comparison states, response normalization, the IndexedDB save/compare/delete/clear flow, and both Worker providers (using small in-memory fakes).

## Common errors

| Message | Meaning |
| --- | --- |
| `API_NOT_CONFIGURED` | Worker secrets are missing. |
| `AUTH_ERROR` | The backend credential expired or lacks access. Renew the Worker secret. |
| `UNSUPPORTED_ACCOUNT` | Profile is private, age-gated, or could not be found. |
| `RATE_LIMITED` | Too many scans in a short period. Wait a minute. |
| `STAT_UNAVAILABLE` | The provider omitted the follower count; nothing was saved. |
| `NETWORK_ERROR` | Backend offline or unreachable (after one retry on the default Worker). |
| `WRONG_URL` | An advanced custom backend URL points at a webpage instead of the API. |

Not affiliated with Meta, Instagram or OOMOL.
