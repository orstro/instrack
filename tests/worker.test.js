import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

const originalFetch = globalThis.fetch;
const env = {
  META_ACCESS_TOKEN: 'secret-token-value',
  IG_USER_ID: '17841400000000000',
  ALLOWED_ORIGIN: '*',
};

afterEach(() => { globalThis.fetch = originalFetch; });

function mockGraph(handler) {
  globalThis.fetch = async (url) => {
    const text = String(url);
    const body = handler(text);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

async function get(path, workerEnv = env, headers = {}) {
  const response = await worker.fetch(new Request(`https://worker.test${path}`, { headers }), workerEnv);
  return { response, body: await response.json() };
}

async function post(path, body, workerEnv = env, headers = {}) {
  const response = await worker.fetch(new Request(`https://worker.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', ...headers },
    body: JSON.stringify(body),
  }), workerEnv);
  return { response, body: await response.json() };
}

test('health reports configuration state without exposing secrets', async () => {
  const { response, body } = await get('/health', { ALLOWED_ORIGIN: '*' });
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
  assert.deepEqual(body.missing, ['OOMOL_API_KEY', 'META_ACCESS_TOKEN', 'IG_USER_ID']);
  assert.match(body.message, /Vercel environment variables/);
  assert.equal(JSON.stringify(body).includes('secret-token-value'), false);
});

test('scan fails clearly when the backend is unconfigured', async () => {
  const { response, body } = await get('/scan?username=example', { ALLOWED_ORIGIN: '*' });
  assert.equal(response.status, 503);
  assert.equal(body.code, 'API_NOT_CONFIGURED');
  assert.equal(body.ok, false);
});

test('own account scan uses real Graph API fields only', async () => {
  mockGraph(() => ({
    id: '17841400000000000',
    username: 'example',
    name: 'Example Account',
    followers_count: 12451,
    follows_count: 842,
    profile_picture_url: 'https://example.com/a.jpg',
  }));

  const { response, body } = await get('/scan?username=%40example');
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.followers, 12451);
  assert.equal(body.following, 842);
  assert.equal(body.source, 'own-account');
  assert.equal(body.profilePictureUrl, 'https://example.com/a.jpg');
});

test('business discovery returns followers but marks following as unknown', async () => {
  mockGraph((url) => {
    if (url.includes('business_discovery.username')) {
      if (url.includes('profile_picture_url')) {
        return { error: { message: 'Unknown field', code: 100 } };
      }
      return {
        id: '17841400000000000',
        business_discovery: {
          id: '17841401441775531',
          username: 'bluebottle',
          followers_count: 267788,
          media_count: 1205,
        },
      };
    }
    return { id: '17841400000000000', username: 'owner', followers_count: 100 };
  });

  const { response, body } = await get('/scan?username=bluebottle');
  assert.equal(response.status, 200);
  assert.equal(body.followers, 267788);
  assert.equal(body.following, null);
  assert.match(body.unavailable.following, /not exposed/i);
  assert.equal(body.profilePictureUrl, null);
  assert.match(body.unavailable.profilePicture, /not exposed/i);
  assert.equal(body.source, 'business-discovery');
});

test('undiscoverable accounts produce an explicit unsupported error', async () => {
  mockGraph((url) => {
    if (url.includes('business_discovery.username')) {
      return { id: '17841400000000000' };
    }
    return { id: '17841400000000000', username: 'owner', followers_count: 100 };
  });

  const { response, body } = await get('/scan?username=personalaccount');
  assert.equal(response.status, 404);
  assert.equal(body.code, 'UNSUPPORTED_ACCOUNT');
  assert.match(body.hint, /Business and Creator|professional/i);
});

test('token values are redacted from API errors', async () => {
  mockGraph(() => ({ error: { message: `Invalid token ${env.META_ACCESS_TOKEN}`, code: 190 } }));

  const { response, body } = await get('/scan?username=example');
  assert.equal(response.status, 401);
  assert.equal(body.code, 'AUTH_ERROR');
  assert.equal(JSON.stringify(body).includes(env.META_ACCESS_TOKEN), false);
  assert.match(body.message, /redacted/i);
});

test('invalid usernames are rejected before any API call', async () => {
  globalThis.fetch = async () => { throw new Error('fetch should not be called'); };
  const { response, body } = await get('/scan?username=bad%20name');
  assert.equal(response.status, 400);
  assert.equal(body.code, 'INVALID_USERNAME');
});

const oomolEnv = { OOMOL_API_KEY: 'api-test-secret', ALLOWED_ORIGIN: '*' };

function mockOomol(handler) {
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /connector\.oomol\.com\/v1\/actions\/unifapi\.get_instagram_user/);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.headers?.Authorization, 'Bearer api-test-secret');
    const input = JSON.parse(init.body).input;
    return new Response(JSON.stringify(handler(input)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

test('health reports OOMOL as the active provider', async () => {
  const { response, body } = await get('/health', oomolEnv);
  assert.equal(response.status, 200);
  assert.equal(body.configured, true);
  assert.equal(body.provider, 'OOMOL Connector');
  assert.deepEqual(body.missing, []);
  assert.equal(JSON.stringify(body).includes('api-test-secret'), false);
});

test('OOMOL scan maps public profile fields without inventing statistics', async () => {
  mockOomol((input) => ({
    success: true,
    data: {
      request_id: 'req_test',
      data: {
        id: input.username,
        username: input.username,
        full_name: 'Example Account',
        profile_pic_url: 'https://example.com/avatar.jpg',
        follower_count: 12451,
        following_count: 842,
        media_count: 95,
      },
      billing: { credits_charged: 3 },
    },
  }));

  const { response, body } = await get('/scan?username=%40example', oomolEnv);
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.source, 'oomol');
  assert.equal(body.displayName, 'Example Account');
  assert.equal(body.followers, 12451);
  assert.equal(body.following, 842);
  assert.equal(body.mediaCount, 95);
  assert.equal(body.profilePictureUrl, 'https://example.com/avatar.jpg');
});

test('OOMOL scan leaves missing counts unknown and explains why', async () => {
  mockOomol(() => ({
    success: true,
    data: {
      username: 'example',
      follower_count: 500,
      following_count: null,
      media_count: null,
      profile_pic_url: null,
    },
  }));

  const { response, body } = await get('/scan?username=example', oomolEnv);
  assert.equal(response.status, 200);
  assert.equal(body.followers, 500);
  assert.equal(body.following, null);
  assert.equal(body.mediaCount, null);
  assert.match(body.unavailable.following, /did not return/i);
  assert.match(body.unavailable.profilePicture, /did not return/i);
});

test('OOMOL errors are mapped and secrets are redacted', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    error: { code: 'rate_limited', message: 'Too many requests with api-test-secret' },
  }), { status: 429, headers: { 'Content-Type': 'application/json' } });

  const { response, body } = await get('/scan?username=example', oomolEnv);
  assert.equal(response.status, 429);
  assert.equal(body.code, 'RATE_LIMITED');
  assert.equal(JSON.stringify(body).includes('api-test-secret'), false);
  assert.match(body.message, /redacted/i);
});

test('OOMOL insufficient credit gets a top-up hint', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false,
    error: {
      code: 'OOMOL_INSUFFICIENT_CREDIT',
      message: 'Insufficient balance to complete the task.',
    },
  }), { status: 402, headers: { 'Content-Type': 'application/json' } });

  const { response, body } = await get('/scan?username=example', oomolEnv);
  assert.equal(response.status, 402);
  assert.equal(body.code, 'OOMOL_INSUFFICIENT_CREDIT');
  assert.match(body.hint, /console\.oomol\.com/);
});

test('browser helpers can contribute with a GET query string', async () => {
  const avatar = 'https://scontent-iad6-1.cdninstagram.com/v/t51.2885-19/b.jpg';
  const query = new URLSearchParams({
    username: 'gethelper',
    followers: '77',
    following: '8',
    displayName: 'GET Helper',
    profilePictureUrl: avatar,
  });
  const contribution = await get(`/contribute?${query}`, oomolEnv, { 'CF-Connecting-IP': 'get-helper-ip' });

  assert.equal(contribution.response.status, 200);
  assert.equal(contribution.body.saved, true);
  assert.equal(contribution.body.snapshot.username, 'gethelper');
  assert.equal(contribution.body.snapshot.followers, 77);
  assert.equal(contribution.body.snapshot.following, 8);
  assert.equal(contribution.body.snapshot.displayName, 'GET Helper');
  assert.equal(contribution.body.snapshot.profilePictureUrl, avatar);
  assert.equal(contribution.body.snapshot.source, 'community-cache');
});

test('admin snapshots are private and list contributed profiles', async () => {
  const adminEnv = { ...oomolEnv, ADMIN_KEY: 'admin-test-secret' };
  await post('/contribute', {
    username: 'adminuser',
    followers: 5,
    following: 2,
  }, adminEnv, { 'CF-Connecting-IP': 'admin-test-ip' });

  const missingKey = await get('/admin/snapshots', oomolEnv);
  assert.equal(missingKey.response.status, 401);
  assert.equal(missingKey.body.code, 'UNAUTHORIZED');

  const fallback = await get('/admin/snapshots', oomolEnv, {
    'X-Admin-Key': '9b39435b7e2f8e5642d997eb3a78273d221fee3579da3deda091c8cfa977d50d',
  });
  assert.equal(fallback.response.status, 200);
  assert.equal(fallback.body.ok, true);

  const wrongKey = await get('/admin/snapshots', adminEnv, { 'X-Admin-Key': 'wrong' });
  assert.equal(wrongKey.response.status, 401);
  assert.equal(wrongKey.body.code, 'UNAUTHORIZED');

  const response = await get('/admin/snapshots', adminEnv, { 'X-Admin-Key': 'admin-test-secret' });
  assert.equal(response.response.status, 200);
  assert.equal(response.body.ok, true);
  assert.ok(response.body.count >= 1);
  assert.ok(response.body.snapshots.some((item) => item.username === 'adminuser'));
});

test('browser helper snapshots are reused by later scans', async () => {
  const ip = { 'CF-Connecting-IP': 'helper-test-ip' };
  const contribution = await post('/contribute', {
    username: '@HelperUser',
    followers: 12345,
    following: 678,
    displayName: 'Helper User',
    profilePictureUrl: 'https://scontent-iad6-1.cdninstagram.com/v/t51.2885-19/a.jpg',
  }, oomolEnv, ip);

  assert.equal(contribution.response.status, 200);
  assert.equal(contribution.body.saved, true);
  assert.equal(contribution.body.snapshot.username, 'HelperUser');
  assert.equal(contribution.body.snapshot.source, 'community-cache');

  globalThis.fetch = async () => { throw new Error('Cached scans must not call a paid provider'); };

  const scan = await get('/scan?username=helperuser', oomolEnv, ip);
  assert.equal(scan.response.status, 200);
  assert.equal(scan.body.source, 'community-cache');
  assert.equal(scan.body.followers, 12345);
  assert.equal(scan.body.following, 678);

  const cached = await get('/cached?username=helperuser', oomolEnv, ip);
  assert.equal(cached.body.found, true);
  assert.equal(cached.body.snapshot.displayName, 'Helper User');
});

test('browser helper contributions require a real follower count', async () => {
  const { response, body } = await post('/contribute', {
    username: 'helperuser2',
    followers: 'about 100',
  }, oomolEnv, { 'CF-Connecting-IP': 'helper-invalid-ip' });

  assert.equal(response.status, 400);
  assert.equal(body.code, 'INVALID_COUNT');
});

test('avatar endpoint proxies Instagram CDN images for the browser', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /cdninstagram\.com/);
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' },
    });
  };

  const target = 'https://scontent-iad6-1.cdninstagram.com/v/t51.2885-19/a.jpg?stp=abc';
  const response = await worker.fetch(
    new Request(`https://worker.test/avatar?url=${encodeURIComponent(target)}`),
    { ALLOWED_ORIGIN: '*' },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /image\/jpeg/);
  assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.equal(await response.arrayBuffer().then((buffer) => buffer.byteLength), 3);
});

test('avatar endpoint refuses non-CDN URLs', async () => {
  globalThis.fetch = async () => { throw new Error('fetch should not be called'); };
  const response = await worker.fetch(
    new Request(`https://worker.test/avatar?url=${encodeURIComponent('https://example.com/a.jpg')}`),
    { ALLOWED_ORIGIN: '*' },
  );
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.equal(body.code, 'INVALID_AVATAR_URL');
});
