(function () {
  var DEFAULT_API = 'https://instrack.vercel.app/api/contribute';
  var LEGACY_API = 'https://instrack-276lxeevo-theend72s-projects.vercel.app/api/contribute';
  var STORAGE_KEY = 'instrack.extension.apiUrl';

  var apiInput = document.getElementById('apiUrl');
  var saveBtn = document.getElementById('saveBtn');
  var status = document.getElementById('status');

  try {
    var stored = String(localStorage.getItem(STORAGE_KEY) || '').trim().replace(/\/+$/, '');
    apiInput.value = stored && stored !== LEGACY_API ? stored : DEFAULT_API;
  } catch (error) {
    apiInput.value = DEFAULT_API;
  }

  function setStatus(text, isError) {
    status.textContent = text;
    status.style.color = isError ? '#b91c1c' : '#15803d';
  }

  // A GET with query parameters has no request body, so Vercel cannot
  // pre-parse it and the browser needs no CORS preflight.
  function contributionUrl(api, data) {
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
    return api + (api.indexOf('?') === -1 ? '?' : '&') + params.join('&');
  }

  saveBtn.addEventListener('click', async function () {
    var api = apiInput.value.trim().replace(/\/+$/, '');
    if (!/^https:\/\//i.test(api)) {
      setStatus('Use a full https:// API address.', true);
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, api);
    } catch (error) {
      // Storage is optional.
    }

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

      var response = await fetch(contributionUrl(api, scraped.data), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      var payload = await response.json().catch(function () { return { ok: false, message: 'Invalid API response.' }; });

      if (!response.ok || !payload.ok) {
        setStatus(payload.message || 'The API could not save this profile.', true);
        return;
      }

      setStatus('Saved @' + scraped.data.username + '. Everyone can scan it for free.', false);
    } catch (error) {
      setStatus(error.message || 'Unexpected error.', true);
    } finally {
      saveBtn.disabled = false;
    }
  });
})();
