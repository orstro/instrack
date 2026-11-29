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
3. Click **Save this profile**. There is no API field or setup — the button uses the InstaTrack backend automatically.
4. The popup opens InstaTrack with your saved profile already loaded. You can also open InstaTrack later and find the username.

If the popup says “Refresh the Instagram tab”, reload that tab and click save again. Content scripts are injected when the page loads.

## Firefox

Firefox can load it temporarily from `about:debugging` → **This Firefox** → **Load Temporary Add-on** → select `extension/manifest.json`.

## No setup needed

The popup has one button. It always saves to the InstaTrack backend at `https://instrack.vercel.app/api/contribute`; visitors do not enter or change any API address.

After updating these files, click **Reload** on the extension card in `chrome://extensions` so the new popup code takes effect.
