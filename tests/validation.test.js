import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  DEFAULT_API_BASE,
  FALLBACK_API_BASE,
  checkApiStatus,
  clearApiBaseUrl,
  contributeSnapshot,
  getApiBaseUrl,
  getSharedSnapshot,
  hasExplicitApiBase,
  normalizeManualEntry,
  normalizeScanResponse,
  normalizeUsername,
  parseSharedProfileFromSearch,
  setApiBaseUrl,
  validateUsername,
} from '../instagram-api.js';

test('normalizes @prefix and profile URLs', () => {
  assert.equal(normalizeUsername('  @Example  '), 'Example');
  assert.equal(normalizeUsername('https://www.instagram.com/example/?igsh=abc'), 'example');
  assert.equal(normalizeUsername('https://instagram.com/p/somepost'), 'https://instagram.com/p/somepost');
});

test('validates usernames locally', () => {
  assert.equal(validateUsername('example').ok, true);
  assert.equal(validateUsername('@example.user_1').username, 'example.user_1');
  assert.equal(validateUsername('').ok, false);
  assert.equal(validateUsername('bad name').ok, false);
  assert.equal(validateUsername('bad!name').ok, false);
  assert.equal(validateUsername('a'.repeat(31)).ok, false);
  assert.equal(validateUsername('.starts.with.dot').ok, false);
  assert.equal(validateUsername('two..dots').ok, false);
  assert.equal(validateUsername('_leading').ok, false);
});

test('backend URL accepts https, local development and same-origin paths', () => {
  assert.equal(setApiBaseUrl('https://worker.example.com/'), 'https://worker.example.com');
  assert.equal(setApiBaseUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(setApiBaseUrl('/api'), '/api');
  assert.throws(() => setApiBaseUrl('http://example.com'), /https/i);
  assert.throws(() => setApiBaseUrl('https://orstro.github.io/instrack/'), /website address/i);
});

test('a saved GitHub Pages URL is discarded on load', () => {
  const originalWindow = globalThis.window;
  let removed = false;
  globalThis.window = {
    localStorage: {
      getItem: () => 'https://orstro.github.io/instrack/',
      removeItem: () => { removed = true; },
    },
  };
  try {
    assert.equal(getApiBaseUrl(), DEFAULT_API_BASE);
    assert.equal(removed, true);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a webpage at the backend URL produces a clear error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<!doctype html><html><body>Website</body></html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  });
  try {
    const status = await checkApiStatus();
    assert.equal(status.code, 'WRONG_URL');
    assert.match(status.message, /webpage/i);
    assert.match(status.message, /refreshing the page/i);
    assert.doesNotMatch(status.message, /API settings|gear icon/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an unreachable custom Worker is cleared and retried on the default backend', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const requested = [];
  const storage = new Map([['instrack.apiBaseUrl', 'https://old-worker.example.com']]);
  globalThis.window = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      removeItem: (key) => { storage.delete(key); },
      setItem: (key, value) => { storage.set(key, String(value)); },
    },
  };
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).startsWith('https://old-worker.example.com')) {
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify({ ok: true, configured: true, provider: 'OOMOL Connector' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const status = await checkApiStatus();
    assert.equal(status.ok, true);
    assert.equal(status.configured, true);
    assert.equal(storage.has('instrack.apiBaseUrl'), false);
    assert.deepEqual(requested, [
      'https://old-worker.example.com/health',
      `${DEFAULT_API_BASE}/health`,
    ]);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('a same-origin page without the Vercel rewrite falls back to the Worker', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url);
    if (url.startsWith('/api')) {
      return new Response('<!doctype html><html><body>Not found</body></html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    return new Response(JSON.stringify({ ok: true, configured: true, provider: 'OOMOL Connector' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const status = await checkApiStatus();
    assert.equal(status.ok, true);
    assert.deepEqual(requested, ['/api/health', `${FALLBACK_API_BASE}/health`]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a Vercel login screen is reported instead of falling back to the Worker', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url);
    return new Response(
      '<!doctype html><html data-dpl-id="dpl_123"><head><title>Login - Vercel</title></head></html>',
      { status: 200, headers: { 'Content-Type': 'text/html' } },
    );
  };
  try {
    const status = await checkApiStatus();
    assert.equal(status.ok, false);
    assert.equal(status.code, 'VERCEL_PROTECTED');
    assert.match(status.message, /Deployment Protection/i);
    assert.deepEqual(requested, ['/api/health']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a reachable custom Worker error is reported without falling back', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.window = {
    localStorage: {
      getItem: () => 'https://worker.example.com',
      removeItem: () => {},
      setItem: () => {},
    },
  };
  globalThis.fetch = async (url) => {
    requested.push(url);
    return new Response(JSON.stringify({ ok: false, code: 'AUTH_ERROR', message: 'Key expired.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const status = await checkApiStatus();
    assert.equal(status.ok, false);
    assert.equal(status.code, 'AUTH_ERROR');
    assert.deepEqual(requested, ['https://worker.example.com/health']);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('network errors give a clear, visitor-safe message', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const status = await checkApiStatus();
    assert.equal(status.code, 'NETWORK_ERROR');
    assert.match(status.message, /Could not reach the tracking backend/i);
    assert.match(status.message, /internet connection/i);
    assert.doesNotMatch(status.message, /API settings|gear icon/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('stale saved backend URL is cleared and retried on the default backend', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const storage = new Map([['instrack.apiBaseUrl', 'https://stale.example.com']]);
  globalThis.window = {
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); },
    },
  };
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).startsWith('https://stale.example.com')) {
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify({ ok: true, configured: true, provider: 'OOMOL Connector', message: 'Ready.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const status = await checkApiStatus();
    assert.equal(status.ok, true);
    assert.equal(status.configured, true);
    assert.equal(storage.has('instrack.apiBaseUrl'), false);
    assert.equal(getApiBaseUrl(), DEFAULT_API_BASE);
    assert.ok(requested.some((url) => url.startsWith('https://stale.example.com/health')));
    assert.ok(requested.some((url) => url === `${DEFAULT_API_BASE}/health` || url === `${FALLBACK_API_BASE}/health`));
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('manual entry is clearly labelled and keeps user-provided numbers', () => {
  const scan = normalizeManualEntry({ username: '@example', followers: '12451', following: '839' });
  assert.equal(scan.source, 'manual');
  assert.equal(scan.followers, 12451);
  assert.equal(scan.following, 839);
  assert.equal(scan.profilePictureUrl, null);
  assert.match(scan.unavailable.profilePicture, /not available/i);
});

test('manual entry leaves blank statistics unknown and rejects bad counts', () => {
  const scan = normalizeManualEntry({ username: 'example', followers: '0', following: '' });
  assert.equal(scan.followers, 0);
  assert.equal(scan.following, null);
  assert.match(scan.unavailable.following, /not entered/i);
  assert.throws(() => normalizeManualEntry({ username: 'example', followers: '-5' }), /whole number/i);
  assert.throws(() => normalizeManualEntry({ username: 'bad name', followers: '5' }), /letters/i);
});

test('the default backend is same-origin /api with a direct Worker fallback', () => {
  const originalWindow = globalThis.window;
  let stored = null;
  globalThis.window = { localStorage: { getItem: () => stored } };
  try {
    assert.equal(DEFAULT_API_BASE, '/api');
    assert.match(FALLBACK_API_BASE, /^https:\/\/.*workers\.dev$/);
    assert.equal(getApiBaseUrl(), DEFAULT_API_BASE);
    assert.equal(hasExplicitApiBase(), true);
    stored = 'https://worker.example.com';
    assert.equal(hasExplicitApiBase(), true);
    stored = 'https://orstro.github.io/instrack/';
    assert.equal(getApiBaseUrl(), DEFAULT_API_BASE);
    assert.equal(hasExplicitApiBase(), true);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('shared snapshots are found before a paid scan', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url);
    if (url === `${FALLBACK_API_BASE}/cached?username=helperuser`) {
      return new Response(JSON.stringify({
        ok: true,
        found: true,
        snapshot: {
          ok: true,
          username: 'helperuser',
          followers: 321,
          following: 45,
          source: 'community-cache',
          retrievedAt: '2026-11-29T12:00:00.000Z',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, found: false, snapshot: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const scan = await getSharedSnapshot('helperuser');
    assert.equal(scan.followers, 321);
    assert.equal(scan.source, 'community-cache');
    assert.deepEqual(requested, [
      '/api/cached?username=helperuser',
      `${FALLBACK_API_BASE}/cached?username=helperuser`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('contributions use a GET query string and mirror to the Worker', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url, init) => {
    requested.push(url);
    assert.equal(init.method, 'GET');
    return new Response(JSON.stringify({
      ok: true,
      saved: true,
      snapshot: {
        ok: true,
        username: 'helperuser',
        followers: 321,
        following: 45,
        source: 'community-cache',
        retrievedAt: '2026-11-29T12:00:00.000Z',
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await contributeSnapshot({
      username: 'helperuser',
      followers: 321,
      following: 45,
    });
    assert.equal(result.saved, true);
    assert.equal(result.snapshot.followers, 321);
    assert.equal(requested[0], '/api/contribute?username=helperuser&followers=321&following=45');
    assert.equal(requested[1], `${FALLBACK_API_BASE}/contribute?username=helperuser&followers=321&following=45`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('extension handoff parses a saved profile from the URL', () => {
  const payload = {
    ok: true,
    username: 'handoffuser',
    followers: 9876,
    following: 123,
    mediaCount: 45,
    displayName: 'Handoff User',
    profilePictureUrl: null,
    source: 'community-cache',
    retrievedAt: '2026-11-29T22:00:00.000Z',
  };
  const search = '?profile=' + encodeURIComponent(JSON.stringify(payload));

  const scan = parseSharedProfileFromSearch(search);
  assert.equal(scan.username, 'handoffuser');
  assert.equal(scan.followers, 9876);
  assert.equal(scan.source, 'community-cache');
  assert.equal(scan.retrievedAt, payload.retrievedAt);
  assert.equal(parseSharedProfileFromSearch('?profile=not-json'), null);
  assert.equal(parseSharedProfileFromSearch(''), null);
});

test('normalizes real API values and keeps unavailable fields null', () => {
  const scan = normalizeScanResponse({
    ok: true,
    username: 'example',
    followers: '12451',
    following: null,
    profilePictureUrl: 'https://example.com/avatar.jpg',
    mediaCount: 42,
    source: 'business-discovery',
    retrievedAt: '2026-11-29T10:00:00.000Z',
    unavailable: { following: 'Not exposed by the API.' },
  }, 'example');

  assert.equal(scan.followers, 12451);
  assert.equal(scan.following, null);
  assert.equal(scan.unavailable.following, 'Not exposed by the API.');
  assert.equal(scan.profilePictureUrl, 'https://example.com/avatar.jpg');
});

test('does not invent a follower count when the API omits it', () => {
  assert.throws(
    () => normalizeScanResponse({ ok: true, username: 'example', followers: null }, 'example'),
    (error) => error instanceof ApiError && error.code === 'STAT_UNAVAILABLE',
  );
});

test('rejects non-https profile picture URLs and backend errors', () => {
  const scan = normalizeScanResponse({
    ok: true, username: 'example', followers: 10, profilePictureUrl: 'http://example.com/a.jpg',
  }, 'example');
  assert.equal(scan.profilePictureUrl, null);

  assert.throws(
    () => normalizeScanResponse({ ok: false, code: 'UNSUPPORTED_ACCOUNT', message: 'Not supported.' }, 'example'),
    (error) => error instanceof ApiError && error.code === 'UNSUPPORTED_ACCOUNT',
  );
});
