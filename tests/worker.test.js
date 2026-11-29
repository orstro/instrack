import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../api/worker.js';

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

async function get(path, workerEnv = env) {
  const response = await worker.fetch(new Request(`https://worker.test${path}`), workerEnv);
  return { response, body: await response.json() };
}

test('health reports configuration state without exposing secrets', async () => {
  const { response, body } = await get('/health', { ALLOWED_ORIGIN: '*' });
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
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
