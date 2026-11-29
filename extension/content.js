/**
 * InstaTrack content script.
 * Runs on instagram.com only. It reads what the logged-in browser already sees
 * and returns it to the extension popup. It never reads cookies or passwords.
 */
(function () {
  function parseCount(raw) {
    var text = String(raw || '').replace(/,/g, '').trim().toUpperCase();
    var match = text.match(/^([0-9]+(?:\.[0-9]+)?)\s*([KMB])?$/);
    if (!match) return null;
    var factor = match[2] === 'K' ? 1000 : match[2] === 'M' ? 1000000 : match[2] === 'B' ? 1000000000 : 1;
    return Math.round(parseFloat(match[1]) * factor);
  }

  function keyForLabel(label) {
    if (/^follower/i.test(label)) return 'followers';
    if (/^follow/i.test(label)) return 'following';
    if (/^post/i.test(label)) return 'posts';
    return null;
  }

  function addLabel(found, raw, label) {
    var key = keyForLabel(label);
    if (!key || found[key] !== undefined) return;
    found[key] = parseCount(raw);
  }

  function readLabels(root, found) {
    var elements = root.querySelectorAll('*');
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (el.children.length > 3) continue;

      var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text && text.length <= 80) {
        var match = text.match(/^([0-9.,]+(?:\s*[KMB])?)\s+(followers?|following|posts?)$/i);
        if (match) addLabel(found, match[1], match[2]);
      }

      var aria = el.getAttribute && el.getAttribute('aria-label');
      if (aria) {
        var ariaMatch = aria.replace(/\s+/g, ' ').trim()
          .match(/^([0-9.,]+(?:\s*[KMB])?)\s+(followers?|following|posts?)$/i);
        if (ariaMatch) addLabel(found, ariaMatch[1], ariaMatch[2]);
      }
    }
  }

  function scrape() {
    var host = location.hostname.replace(/^www\./, '');
    if (host !== 'instagram.com') {
      throw new Error('Open an instagram.com profile page first.');
    }

    var pathMatch = location.pathname.match(/^\/([A-Za-z0-9._]+)\/?$/);
    if (!pathMatch) {
      throw new Error('Open a profile like instagram.com/username.');
    }

    var username = pathMatch[1];
    var found = {};
    var header = document.querySelector('header');
    if (header) readLabels(header, found);
    if (found.followers === undefined || found.followers === null) readLabels(document, found);

    if (found.followers === undefined || found.followers === null) {
      throw new Error('Instagram did not show a follower count. Refresh the page while logged in, then try again.');
    }

    var title = document.title || '';
    var nameMatch = title.match(/^(.*?)\s*\(@/);
    var displayName = nameMatch && nameMatch[1] ? nameMatch[1].trim() : null;
    if (!displayName || displayName.toLowerCase() === username.toLowerCase()) {
      var heading = document.querySelector('header h2');
      displayName = heading && (heading.textContent || '').trim() ? heading.textContent.trim() : null;
    }

    var og = document.querySelector('meta[property="og:image"]');
    var avatar = og && og.content ? og.content : null;
    if (!avatar) {
      var image = document.querySelector('header img[src]');
      avatar = image ? image.src : null;
    }

    return {
      username: username,
      followers: found.followers,
      following: found.following === undefined ? null : found.following,
      mediaCount: found.posts === undefined ? null : found.posts,
      displayName: displayName,
      profilePictureUrl: /^https:\/\//.test(String(avatar || '')) ? avatar : null,
      source: 'browser-helper'
    };
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || message.type !== 'INSTATRACK_SCRAPE') return false;
    try {
      sendResponse({ ok: true, data: scrape() });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || String(error) });
    }
    return true;
  });
})();
