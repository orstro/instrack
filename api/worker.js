/**
 * InstaTrack API — Cloudflare Worker (ES module).
 *
 * Holds the Meta access token and calls the official Instagram Graph API.
 * The static frontend never sees credentials. No private/unofficial endpoints
 * are used, and no statistics are invented.
 *
 * Required secrets:
 *   META_ACCESS_TOKEN  - User access token with Instagram API permissions
 *   IG_USER_ID         - The app user's authorized Instagram professional account ID
 * Optional:
 *   ALLOWED_ORIGIN     - Comma separated origins, or * for any (default *)
 *   API_VERSION        - Graph API version (default v27.0)
 */

const DEFAULT_API_VERSION = 'v27.0';
const USERNAME_RE = /^[a-z0-9._]+$/i;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 15;
const rateBuckets = new Map();

class ApiFault extends Error {
  constructor(code, message, hint = '', status = 400) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

function failure(fault, corsHeaders) {
  return json({
    ok: false,
    code: fault.code || 'API_ERROR',
    message: fault.message || 'The API request failed.',
    hint: fault.hint || '',
  }, fault.status || 400, corsHeaders);
}

function buildCors(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGIN || '*').split(',').map((item) => item.trim()).filter(Boolean);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };

  if (!origin) {
    headers['Access-Control-Allow-Origin'] = allowed[0] || '*';
    return { headers, allowed: true };
  }
  if (allowed.includes('*') || allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    return { headers, allowed: true };
  }
  return { headers, allowed: false };
}

function cleanUsername(input) {
  let value = String(input || '').trim();
  if (value.startsWith('@')) value = value.slice(1).trim();
  return value;
}

function validateUsername(input) {
  const username = cleanUsername(input);
  if (!username) return { ok: false, error: 'Enter an Instagram username.' };
  if (username.length > 30) return { ok: false, error: 'Instagram usernames are at most 30 characters.' };
  if (!USERNAME_RE.test(username)) return { ok: false, error: 'Invalid Instagram username.' };
  if (username.startsWith('.') || username.endsWith('.') || username.includes('..')) {
    return { ok: false, error: 'Invalid Instagram username.' };
  }
  return { ok: true, username };
}

function enforceRateLimit(request) {
  const key = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for') || 'local';
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, bucket] of rateBuckets) {
      if (now - bucket.start > RATE_WINDOW_MS) rateBuckets.delete(bucketKey);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(key, { start: now, count: 1 });
    return;
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT) {
    throw new ApiFault('RATE_LIMITED', 'Too many scans in a short time.', 'Wait a minute and try again.', 429);
  }
}

function redact(message, token) {
  const text = String(message || 'The Meta API request failed.');
  return token ? text.split(token).join('[redacted]') : text;
}

function mapGraphError(payload, env) {
  const error = payload?.error || {};
  const code = Number(error.code || 0);
  const message = redact(error.message, env.META_ACCESS_TOKEN);

  if ([190, 102, 463].includes(code) || /access token|permission|session has been expired/i.test(message)) {
    return new ApiFault('AUTH_ERROR', message, 'Renew the Worker secrets with the required Instagram permissions.', 401);
  }
  if ([4, 17, 32, 613].includes(code) || /rate limit|too many requests/i.test(message)) {
    return new ApiFault('RATE_LIMITED', message, 'Wait a minute and scan again.', 429);
  }
  if ([100, 10].includes(code)) {
    return new ApiFault('UNSUPPORTED_ACCOUNT', message, 'Only supported Instagram professional accounts can be scanned.', 400);
  }
  return new ApiFault('API_ERROR', message, '', 502);
}

async function graphRequest(query, env) {
  const version = env.API_VERSION || DEFAULT_API_VERSION;
  const url = `https://graph.facebook.com/${version}/${query}`;

  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cf: { cacheTtl: 0 },
    });
  } catch {
    throw new ApiFault('API_ERROR', 'Could not reach the Meta Graph API.', '', 502);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiFault('API_ERROR', 'The Meta Graph API returned an invalid response.', '', 502);
  }

  if (!response.ok || payload?.error) throw mapGraphError(payload, env);
  return payload;
}

function queryFor(id, fields, env) {
  const params = new URLSearchParams({ fields, access_token: env.META_ACCESS_TOKEN });
  return `${encodeURIComponent(id)}?${params.toString()}`;
}

function count(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

function profileUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return null;
  try {
    return new URL(value).toString();
  } catch {
    return null;
  }
}

async function optionalGraphRequest(query, env) {
  try {
    return await graphRequest(query, env);
  } catch {
    return null;
  }
}

async function handleScan(url, request, env, corsHeaders) {
  const validation = validateUsername(url.searchParams.get('username'));
  if (!validation.ok) {
    throw new ApiFault('INVALID_USERNAME', validation.error, 'Use letters, numbers, periods and underscores.', 400);
  }
  const username = validation.username;

  if (!env.META_ACCESS_TOKEN || !env.IG_USER_ID) {
    throw new ApiFault(
      'API_NOT_CONFIGURED',
      'The tracking backend is not configured.',
      'Set META_ACCESS_TOKEN and IG_USER_ID as Worker secrets. See README.md.',
      503,
    );
  }

  enforceRateLimit(request);

  const unavailable = { following: '', profilePicture: '' };
  const ownFields = 'id,username,name,followers_count,follows_count,profile_picture_url';
  let own = null;

  try {
    own = await graphRequest(queryFor(env.IG_USER_ID, ownFields, env), env);
  } catch (error) {
    // Some tokens cannot read optional fields. Retry with the minimum fields.
    if (error.code === 'AUTH_ERROR' || error.code === 'RATE_LIMITED') throw error;
    own = await graphRequest(queryFor(env.IG_USER_ID, 'id,username,followers_count', env), env);
    unavailable.following = 'The official API did not return a following count for this account.';
    unavailable.profilePicture = 'The official API did not return a profile picture for this account.';
  }

  const result = {
    ok: true,
    username,
    displayName: null,
    profilePictureUrl: null,
    followers: null,
    following: null,
    mediaCount: null,
    source: 'business-discovery',
    retrievedAt: new Date().toISOString(),
    unavailable,
  };

  const ownUsername = String(own.username || '').toLowerCase();

  if (ownUsername === username.toLowerCase()) {
    result.source = 'own-account';
    result.displayName = typeof own.name === 'string' ? own.name : null;
    result.profilePictureUrl = profileUrl(own.profile_picture_url);
    result.followers = count(own.followers_count);
    result.following = count(own.follows_count);
    if (result.following === null && !unavailable.following) {
      unavailable.following = 'The official API did not return a following count for this account.';
    }
    if (!result.profilePictureUrl && !unavailable.profilePicture) {
      unavailable.profilePicture = 'The official API did not return a profile picture for this account.';
    }
  } else {
    const discoveryQuery = queryFor(
      env.IG_USER_ID,
      `business_discovery.username(${username}){id,username,followers_count,media_count}`,
      env,
    );
    const discoveryPayload = await graphRequest(discoveryQuery, env);
    const discovery = discoveryPayload?.business_discovery;

    if (!discovery || typeof discovery !== 'object') {
      throw new ApiFault(
        'UNSUPPORTED_ACCOUNT',
        `The official API did not return data for @${username}.`,
        'Only Instagram Business and Creator accounts that the API can discover are supported. Personal and age-restricted accounts are not available.',
        404,
      );
    }

    result.username = String(discovery.username || username).toLowerCase();
    result.followers = count(discovery.followers_count);
    result.mediaCount = count(discovery.media_count);
    unavailable.following = 'Following count is not exposed by the official API for accounts found through Business Discovery.';

    const picturePayload = await optionalGraphRequest(
      queryFor(env.IG_USER_ID, `business_discovery.username(${username}){profile_picture_url}`, env),
      env,
    );
    result.profilePictureUrl = profileUrl(picturePayload?.business_discovery?.profile_picture_url);
    if (!result.profilePictureUrl) {
      unavailable.profilePicture = 'Profile picture is not exposed by the official API for this account.';
    }
  }

  if (result.followers === null) {
    throw new ApiFault(
      'STAT_UNAVAILABLE',
      'The official API did not return a follower count for this account.',
      'No statistics were saved.',
      502,
    );
  }

  return json(result, 200, corsHeaders);
}

export default {
  async fetch(request, env) {
    const cors = buildCors(request, env);
    if (!cors.allowed) {
      return json({ ok: false, code: 'ORIGIN_FORBIDDEN', message: 'Origin is not allowed.' }, 403);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors.headers });
    }
    if (request.method !== 'GET') {
      return failure(new ApiFault('METHOD_NOT_ALLOWED', 'Only GET requests are supported.', '', 405), cors.headers);
    }

    try {
      const url = new URL(request.url);

      if (url.pathname === '/health' || url.pathname === '/api/health') {
        const configured = Boolean(env.META_ACCESS_TOKEN && env.IG_USER_ID);
        return json({
          ok: true,
          configured,
          provider: 'Meta Instagram Graph API',
          mode: configured ? 'live' : 'unconfigured',
          message: configured
            ? 'Ready to scan supported Instagram professional accounts.'
            : 'Set META_ACCESS_TOKEN and IG_USER_ID Worker secrets to enable scans.',
        }, 200, cors.headers);
      }

      if (url.pathname === '/scan' || url.pathname === '/api/scan') {
        return await handleScan(url, request, env, cors.headers);
      }

      return failure(new ApiFault('NOT_FOUND', 'Unknown endpoint.', '', 404), cors.headers);
    } catch (error) {
      if (error instanceof ApiFault) return failure(error, cors.headers);
      return failure(
        new ApiFault('SERVER_ERROR', 'An unexpected backend error occurred.', '', 500),
        cors.headers,
      );
    }
  },
};
