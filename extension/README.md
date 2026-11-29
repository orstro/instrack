# InstaTrack browser extension

This extension saves public Instagram profile counts to InstaTrack from a profile page you are already viewing while logged in.

It sends only:

- username
- follower count
- following count
- post count
- display name
- profile image URL

It never sends your password, cookies, messages or private data.

## Install in Chrome / Edge / Brave

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this `extension` folder.
5. Pin **InstaTrack Profile Saver** to the toolbar.

## Use

1. Open an Instagram profile, for example `https://www.instagram.com/end2pluto/`.
2. Click the extension icon.
3. Click **Save this profile**.
4. Open InstaTrack and scan the username. The shared snapshot is used before any paid provider.

If the popup says “Refresh the Instagram tab”, reload that tab and click save again. Content scripts are injected when the page loads.

## Firefox

Firefox can load it temporarily from `about:debugging` → **This Firefox** → **Load Temporary Add-on** → select `extension/manifest.json`.

## API address

The default API is `https://instrack.vercel.app/api/contribute`. An old saved preview URL is replaced automatically. You can change it in the popup to your own Worker URL if you host the backend elsewhere.

After updating these files, click **Reload** on the extension card in `chrome://extensions` so the new popup code and host permission take effect.
