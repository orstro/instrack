import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/[...path].js';
import adminHandler from '../api/admin/snapshots.js';

function responseMock() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
    },
  };
}

test('the Vercel function serves the same-origin health endpoint', async () => {
  const previousKey = process.env.OOMOL_API_KEY;
  process.env.OOMOL_API_KEY = 'api-test-key';
  const res = responseMock();
  try {
    await handler({
      url: '/api/health',
      method: 'GET',
      headers: {
        host: 'instrack.example.vercel.app',
        origin: 'https://instrack.example.vercel.app',
      },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /application\/json/);
    assert.equal(res.headers['access-control-allow-origin'], 'https://instrack.example.vercel.app');
    const payload = JSON.parse(Buffer.from(res.body).toString('utf8'));
    assert.equal(payload.ok, true);
    assert.equal(payload.configured, true);
    assert.equal(payload.provider, 'OOMOL Connector');
    assert.deepEqual(payload.missing, []);
  } finally {
    if (previousKey === undefined) delete process.env.OOMOL_API_KEY;
    else process.env.OOMOL_API_KEY = previousKey;
  }
});

test('the Vercel function accepts bookmarklet contributions', async () => {
  const res = responseMock();
  await handler({
    url: '/api/contribute',
    method: 'POST',
    headers: {
      host: 'instrack.example.vercel.app',
      origin: 'https://www.instagram.com',
      'content-type': 'text/plain',
    },
    body: JSON.stringify({ username: 'vercelhelper', followers: 99, following: 12 }),
  }, res);

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(Buffer.from(res.body).toString('utf8'));
  assert.equal(payload.saved, true);
  assert.equal(payload.snapshot.followers, 99);
  assert.equal(payload.snapshot.source, 'community-cache');
});

test('the Vercel function accepts GET contributions from the extension', async () => {
  const res = responseMock();
  await handler({
    url: '/api/contribute?username=vercelget&followers=123&following=45&displayName=Vercel%20Helper',
    method: 'GET',
    headers: {
      host: 'instrack.vercel.app',
      origin: 'chrome-extension://abcdefghijklmnop',
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnop');
  const payload = JSON.parse(Buffer.from(res.body).toString('utf8'));
  assert.equal(payload.saved, true);
  assert.equal(payload.snapshot.username, 'vercelget');
  assert.equal(payload.snapshot.followers, 123);
  assert.equal(payload.snapshot.following, 45);
  assert.equal(payload.snapshot.displayName, 'Vercel Helper');
});

test('the Vercel function protects the admin snapshot list', async () => {
  const previousKey = process.env.ADMIN_KEY;
  process.env.ADMIN_KEY = 'vercel-admin-test';
  const res = responseMock();
  try {
    await adminHandler({
      url: '/api/admin/snapshots',
      method: 'GET',
      headers: {
        host: 'instrack.vercel.app',
        'x-admin-key': 'vercel-admin-test',
      },
    }, res);
    assert.equal(res.statusCode, 200);
    const payload = JSON.parse(Buffer.from(res.body).toString('utf8'));
    assert.equal(payload.ok, true);
    assert.ok(Array.isArray(payload.snapshots));
  } finally {
    if (previousKey === undefined) delete process.env.ADMIN_KEY;
    else process.env.ADMIN_KEY = previousKey;
  }
});

test('the Vercel function validates usernames before calling a provider', async () => {
  const res = responseMock();
  await handler({
    url: '/api/scan?username=bad%20name',
    method: 'GET',
    headers: { host: 'instrack.example.vercel.app' },
  }, res);
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(Buffer.from(res.body).toString('utf8'));
  assert.equal(payload.code, 'INVALID_USERNAME');
});
