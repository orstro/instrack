(function () {
  var API = 'https://instrack.vercel.app/api/contribute';

  var saveBtn = document.getElementById('saveBtn');
  var status = document.getElementById('status');

  function setStatus(text, isError) {
    status.textContent = text;
    status.style.color = isError ? '#b91c1c' : '#15803d';
  }

  // A GET with query parameters has no request body, so Vercel cannot
  // pre-parse it and the browser needs no CORS preflight.
  function contributionUrl(data) {
    var params = [];
    function add(name, value) {
      if (value === null || value === undefined || value === '') return;
      params.push(encodeURIComponent(name) + '=' + encodeURIComponent(value));
    }
    add('username', data.username);
    add('followers', data.followers);
    add('following', data.following);
    add('mediaCount', data.mediaCount);
    add('displayName', data.displayName);
    add('profilePictureUrl', data.profilePictureUrl);
    return API + '?' + params.join('&');
  }

  saveBtn.addEventListener('click', async function () {
    saveBtn.disabled = true;
    setStatus('Reading the profile…', false);

    try {
      var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      var tab = tabs[0];
      if (!tab || !tab.url || !/^https:\/\/(www\.)?instagram\.com\//i.test(tab.url)) {
        setStatus('Open an Instagram profile page first.', true);
        return;
      }

      var scraped;
      try {
        scraped = await chrome.tabs.sendMessage(tab.id, { type: 'INSTATRACK_SCRAPE' });
      } catch (error) {
        setStatus('Refresh the Instagram tab, then try again.', true);
        return;
      }

      if (!scraped || !scraped.ok) {
        setStatus((scraped && scraped.error) || 'Could not read this profile.', true);
        return;
      }

      setStatus('Saving @' + scraped.data.username + '…', false);

      var response = await fetch(contributionUrl(scraped.data), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      var payload = await response.json().catch(function () { return { ok: false, message: 'Invalid API response.' }; });

      if (!response.ok || !payload.ok) {
        setStatus(payload.message || 'The API could not save this profile.', true);
        return;
      }

      // Serverless caches are per-instance, so hand the saved snapshot to the
      // website directly. This guarantees the person who saved it sees it.
      var snapshot = payload.snapshot || scraped.data;
      var viewUrl = 'https://instrack.vercel.app/?profile='
        + encodeURIComponent(JSON.stringify(snapshot)) + '#/';
      setStatus('Saved @' + scraped.data.username + '. Opening InstaTrack…', false);
      try {
        await chrome.tabs.create({ url: viewUrl });
      } catch (error) {
        setStatus('Saved @' + scraped.data.username + '. Open InstaTrack to view it.', false);
      }
    } catch (error) {
      setStatus(error.message || 'Unexpected error.', true);
    } finally {
      saveBtn.disabled = false;
    }
  });
})();
