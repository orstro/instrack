# InstaTrack

A lightweight, static Instagram account tracker built with HTML, CSS and vanilla JavaScript. Enter a username, scan the officially supported public statistics, save each scan in IndexedDB, and compare it with the previous scan.

## What the official API can and cannot do

InstaTrack uses the **Meta Instagram Graph API only**. This matters:

- Only **Instagram Business and Creator (professional) accounts** are supported. Personal consumer accounts cannot be read by the API.
- Scanning **your own connected professional account** can return followers, following (`follows_count`) and profile picture, depending on token permissions.
- Scanning **other professional accounts** uses `business_discovery`. It returns `followers_count` (and sometimes media count). **Following count is not exposed there**, so InstaTrack shows `Unknown` instead of guessing.
- Age-restricted accounts and accounts the API cannot discover are unavailable.
- The app never asks for Instagram passwords and never uses private/unofficial endpoints.
- No sample or fabricated statistics exist in the code. If a value is missing, it is displayed as `Unknown`.

Changes are **numerical differences between saved scans**. A `+12 followers` result is not a list of new followers and the UI says so.

## Use it without an API (works for everyone)

Meta requires a server-side token, so a public static site cannot scan arbitrary accounts for visitors by default. Instead of showing an API error, the app offers an honest manual path:

1. Enter a username and tap **Scan account**.
2. With no backend configured, the **manual entry** panel opens automatically.
3. Type the follower/following numbers you see on the Instagram profile and save.

Manual entries are always labelled “entered manually — not fetched from the Meta API”. Blank fields stay `Unknown`. They are saved, compared and charted exactly like API scans, so anyone can use the tracker immediately. If a Cloudflare Worker is configured, the same button performs a real API scan instead.

## Architecture

```
GitHub Pages (static frontend)   ──GET /health, /scan──▶  Cloudflare Worker (secret token)
index.html / css / JS modules                            api/worker.js
IndexedDB (in the browser)                               ──HTTPS──▶ Meta Graph API
```

The frontend stores only the Worker URL in `localStorage`. The Meta access token stays in Worker secrets and is never shipped to the browser.

## 1. Deploy the secure backend

### Create a Meta app and token

1. Create a Meta app at <https://developers.facebook.com/apps/> and add the **Instagram API** product (Instagram API with Facebook Login is needed for Business Discovery).
2. Connect your Instagram professional account to a Facebook Page in the app setup.
3. Request the permissions your scans need, at minimum:
   - `instagram_basic`
   - `pages_read_engagement`
   - `instagram_manage_insights` (for Business Discovery field expansion)
4. Generate a long-lived User access token. If your token was obtained through a Business Manager Page role, `ads_read` or `ads_management` may also be required.
5. Find your Instagram professional account ID:

   ```bash
   curl "https://graph.facebook.com/v27.0/me/accounts?fields=instagram_business_account{id,username}&access_token=YOUR_TOKEN"
   ```

   Use the `instagram_business_account.id` value as `IG_USER_ID`.

Applications that scan accounts other than the token owner generally require Meta App Review for the corresponding permissions. Until approved, scans of other accounts may fail with a clear API error.

### Deploy the Worker

```bash
cd api
npm install -g wrangler        # if Wrangler is not installed yet
cp wrangler.toml.example wrangler.toml
npx wrangler login

# Edit wrangler.toml and set ALLOWED_ORIGIN to your GitHub Pages URL
npx wrangler secret put META_ACCESS_TOKEN
npx wrangler secret put IG_USER_ID
npx wrangler deploy
```

Check the deployment:

```bash
curl https://instrack-api.<your-subdomain>.workers.dev/health
# {"ok":true,"configured":true,"provider":"Meta Instagram Graph API",...}
```

The Worker includes a simple in-memory limit of 15 scans per minute per IP. It is best effort because Workers isolates do not share memory.

## 2. Deploy the frontend to GitHub Pages

1. Create a GitHub repository and push this folder to the `main` branch (keep `index.html` at the repository root).
2. In the repository, go to **Settings → Pages → Build and deployment**.
3. Set **Source: Deploy from a branch**, branch `main`, folder `/ (root)`, then save.
4. Open `https://<username>.github.io/<repository>/`.
5. Tap the **settings (gear)** icon in the top right, paste your Worker URL (for example `https://instrack-api.<subdomain>.workers.dev`) and save. The status banner disappears when the backend is connected and configured.

For local development, any static file server works, for example:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`. Chart.js is loaded from a CDN; everything else is local. A same-origin `/api` endpoint is used if no Worker URL is configured.

## 3. Use the tracker

1. Enter a username (with or without `@`, or an `instagram.com/…` profile URL) and tap **Scan account**.
2. The app shows real retrieved values, the change since the previous scan, and any statistics the API did not provide.
3. Open an account card to see its chart and complete scan history.
4. Export JSON or CSV, delete one account, or clear all history from the dashboard.

History is stored in IndexedDB on the current device and browser. Refreshing the page keeps it. Clearing browser site data removes it. Export first if you want a backup.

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
├── assets/               logo and favicon
├── api/
│   ├── worker.js         Cloudflare Worker (Meta API proxy)
│   └── wrangler.toml.example
├── tests/                Node test suite (development only)
└── README.md
```

## Testing

Node.js is only needed for development tests — the website itself has no build step or runtime dependency:

```bash
node --test tests/*.test.js
```

The tests cover username validation, comparison states, response normalization and the IndexedDB save/compare/delete/clear flow (using a small in-memory IndexedDB shim).

## Common errors

| Message | Meaning |
| --- | --- |
| `API_NOT_CONFIGURED` | Worker secrets are missing. |
| `AUTH_ERROR` | Token expired or lacks permissions. Renew the token. |
| `UNSUPPORTED_ACCOUNT` | Account is personal, age-gated, or not discoverable via Business Discovery. |
| `RATE_LIMITED` | Too many scans in a short period. Wait a minute. |
| `STAT_UNAVAILABLE` | The API omitted the follower count; nothing was saved. |
| `WRONG_URL` | The address returned a webpage instead of the API. You entered the GitHub Pages website URL — enter the Worker URL instead. |
| `NETWORK_ERROR` | Wrong Worker URL or offline device. |

Not affiliated with Meta or Instagram.
