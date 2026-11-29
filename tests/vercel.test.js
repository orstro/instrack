import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/[...path].js';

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
  } finally {
    if (previousKey === undefined) delete process.env.OOMOL_API_KEY;
    else process.env.OOMOL_API_KEY = previousKey;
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
