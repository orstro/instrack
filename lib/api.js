/**
 * InstaTrack API — shared backend handler.
 *
 * Used by both the Cloudflare Worker and the Vercel serverless function.
 * Holds the lookup credentials and calls an authorized backend provider.
 * The static frontend never sees credentials. No statistics are invented.
 *
 * Primary provider (public one-click lookups):
 *   OOMOL_API_KEY      - OOMOL Connector personal key, stored only as a backend secret
 * Fallback provider (optional):
 *   META_ACCESS_TOKEN  - Meta User access token with Instagram API permissions
 *   IG_USER_ID         - The app user's authorized Instagram professional account ID
 * Optional:
 *   ALLOWED_ORIGIN     - Comma separated origins, or * for any (default *)
 *   API_VERSION        - Graph API version (default v27.0)
 *   ADMIN_KEY          - Optional override for GET /admin/snapshots.
 */

const OOMOL_ACTION_BASE = 'https://connector.oomol.com/v1/actions/';
const OOMOL_ACTION = 'unifapi.get_instagram_user';
const DEFAULT_API_VERSION = 'v27.0';
const USERNAME_RE = /^[a-z0-9._]+$/i;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 15;
const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Public demo fallback so /admin works without Vercel environment variables.
// Set ADMIN_KEY in a real private deployment and remove this value.
const FALLBACK_ADMIN_KEY = '9b39435b7e2f8e5642d997eb3a78273d221fee3579da3deda091c8cfa977d50d';
const rateBuckets = new Map();
// Shared snapshots are kept here when no KV binding is configured. Serverless
// instances are ephemeral, so Cloudflare KV is recommended for production.
const snapshotCache = new Map();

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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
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
  const text = String(message || 'The API request failed.');
  return token ? text.split(token).join('[redacted]') : text;
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (!raw || raw.length > 16_384) {
    throw new ApiFault('INVALID_BODY', 'The request body was empty or too large.', '', 400);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiFault('INVALID_BODY', 'The request body must be JSON.', '', 400);
  }
}

// Vercel pre-parses some POST bodies before the function runs, and a JSON
// Content-Type can be rejected before our handler sees it. A simple GET with
// query parameters has no body and needs no CORS preflight, so helpers use it.
async function contributionPayload(request, url) {
  if (request.method === 'GET') {
    const params = url?.searchParams;
    return {
      username: params?.get('username'),
      followers: params?.get('followers'),
      following: params?.get('following'),
      mediaCount: params?.get('mediaCount'),
      displayName: params?.get('displayName'),
      profilePictureUrl: params?.get('profilePictureUrl'),
    };
  }
  return await readJsonBody(request);
}

function snapshotKey(username) {
  return `instagram:${String(username).toLowerCase()}`;
}

function isFreshSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const stamp = Date.parse(snapshot.retrievedAt || snapshot.contributedAt || snapshot.storedAt || 0);
  return Number.isFinite(stamp) && Date.now() - stamp <= SNAPSHOT_TTL_MS && Date.now() - stamp >= -60_000;
}

async function readSnapshot(env, username) {
  const key = snapshotKey(username);
  if (env.LOOKUP_CACHE && typeof env.LOOKUP_CACHE.get === 'function') {
    try {
      const stored = await env.LOOKUP_CACHE.get(key, 'json');
      if (isFreshSnapshot(stored)) return stored;
    } catch {
      // A cache outage must never block a scan.
    }
  }
  const local = snapshotCache.get(key);
  if (isFreshSnapshot(local)) return local;
  if (local) snapshotCache.delete(key);
  return null;
}

async function writeSnapshot(env, username, snapshot) {
  const stored = { ...snapshot, storedAt: new Date().toISOString() };
  const key = snapshotKey(username);
  snapshotCache.set(key, stored);
  if (env.LOOKUP_CACHE && typeof env.LOOKUP_CACHE.put === 'function') {
    try {
      await env.LOOKUP_CACHE.put(key, JSON.stringify(stored), {
        expirationTtl: Math.floor(SNAPSHOT_TTL_MS / 1000),
      });
    } catch {
      // In-memory cache still works for warm instances.
    }
  }
  return stored;
}

function checkAdmin(request, env) {
  const expected = String(env.ADMIN_KEY || FALLBACK_ADMIN_KEY);
  if (!expected) {
    throw new ApiFault('ADMIN_NOT_CONFIGURED', 'Admin access is not configured on this deployment.', 'Set ADMIN_KEY as a backend secret.', 503);
  }
  if (String(request.headers.get('X-Admin-Key') || '') !== expected) {
    throw new ApiFault('UNAUTHORIZED', 'The admin key is incorrect.', '', 401);
  }
}

async function listSnapshots(env) {
  const byKey = new Map(snapshotCache);
  if (env.LOOKUP_CACHE && typeof env.LOOKUP_CACHE.list === 'function') {
    try {
      let cursor = null;
      do {
        const page = await env.LOOKUP_CACHE.list({ prefix: 'instagram:', cursor });
        for (const item of page.keys || []) {
          const key = typeof item === 'string' ? item : item.name;
          const stored = await env.LOOKUP_CACHE.get(key, 'json');
          if (stored) byKey.set(key, stored);
        }
        cursor = page.list_complete ? null : page.cursor;
      } while (cursor);
    } catch {
      // The in-memory list is still available if KV listing is unavailable.
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const timeA = Date.parse(a.storedAt || a.contributedAt || a.retrievedAt || 0) || 0;
    const timeB = Date.parse(b.storedAt || b.contributedAt || b.retrievedAt || 0) || 0;
    return timeB - timeA;
  });
}

function mapOomolError(envelope, status, env) {
  const error = envelope?.error || {};
  const code = error.code || envelope?.code || '';
  const rawMessage = error.message || envelope?.message || 'The OOMOL lookup failed.';
  const message = redact(rawMessage, env.OOMOL_API_KEY);
  const text = `${code} ${message}`.toLowerCase();

  if (/insufficient.?credit|insufficient.?balance|out of credit|no credits/i.test(text)) {
    return new ApiFault(
      'OOMOL_INSUFFICIENT_CREDIT',
      message,
      'The OOMOL account has no credit left. Top it up at https://console.oomol.com, then scan again.',
      402,
    );
  }
  if (/rate.?limit|rate_limited|quota/i.test(text)) {
    return new ApiFault('RATE_LIMITED', message, 'Wait a moment or try again later.', 429);
  }
  if (/credential|auth|unauthor|forbidden|scope_missing/i.test(text) || status === 401 || status === 403) {
    return new ApiFault('AUTH_ERROR', message, 'The OOMOL key needs to be renewed in the backend secrets.', 401);
  }
  if (/not found|profile_not_found|unsupported|app_not_found|provider_not_configured/i.test(text)) {
    return new ApiFault(
      'UNSUPPORTED_ACCOUNT',
      `No public Instagram profile was returned for @${envelope?.username || 'this username'}.`,
      'Check the username. Private and age-restricted profiles are not available.',
      404,
    );
  }
  if (/invalid_input|invalid_request/i.test(text)) {
    return new ApiFault('INVALID_USERNAME', message, 'Use a valid Instagram username.', 400);
  }
  return new ApiFault('API_ERROR', message, '', 502);
}

async function oomolRequest(action, input, env) {
  const url = `${OOMOL_ACTION_BASE}${encodeURIComponent(action)}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OOMOL_API_KEY}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ input }),
      cf: { cacheTtl: 0 },
    });
  } catch {
    throw new ApiFault('API_ERROR', 'Could not reach the OOMOL Connector gateway.', '', 502);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiFault('API_ERROR', 'The OOMOL Connector returned an invalid response.', '', 502);
  }

  if (!response.ok || payload?.success === false) throw mapOomolError(payload, response.status, env);
  return payload?.data || {};
}

function mapGraphError(payload, env) {
  const error = payload?.error || {};
  const code = Number(error.code || 0);
  const message = redact(error.message, env.META_ACCESS_TOKEN);

  if ([190, 102, 463].includes(code) || /access token|permission|session has been expired/i.test(message)) {
    return new ApiFault('AUTH_ERROR', message, 'Renew the backend secrets with the required Instagram permissions.', 401);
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

/** Instagram CDN images set CORP: same-origin, so browsers cannot hotlink them. */
function avatarTarget(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return null;
    if (!/(^|\.)cdninstagram\.com$/i.test(url.hostname) && !/(^|\.)fbcdn\.net$/i.test(url.hostname)) {
      return null;
    }
    return url.toString();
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

async function handleMetaScan(url, request, env, corsHeaders) {
  const validation = validateUsername(url.searchParams.get('username'));
  if (!validation.ok) {
    throw new ApiFault('INVALID_USERNAME', validation.error, 'Use letters, numbers, periods and underscores.', 400);
  }
  const username = validation.username;

  if (!env.META_ACCESS_TOKEN || !env.IG_USER_ID) {
    throw new ApiFault(
      'API_NOT_CONFIGURED',
      'The tracking backend is not configured.',
      'Set META_ACCESS_TOKEN and IG_USER_ID as backend secrets. See README.md.',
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

async function handleOomolScan(username, request, env, corsHeaders) {
  if (!env.OOMOL_API_KEY) {
    throw new ApiFault(
      'API_NOT_CONFIGURED',
      'The tracking backend is not configured.',
      'Set OOMOL_API_KEY as a backend secret (Worker secret or Vercel environment variable).',
      503,
    );
  }

  enforceRateLimit(request);

  const payload = await oomolRequest(OOMOL_ACTION, { username }, env);
  // Connector actions may wrap their real output in a nested `data` object.
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const unavailable = {};

  const result = {
    ok: true,
    username: cleanUsername(data.username) || username,
    displayName: typeof data.full_name === 'string' && data.full_name.trim() ? data.full_name.trim() : null,
    profilePictureUrl: profileUrl(data.profile_pic_url),
    followers: count(data.follower_count),
    following: count(data.following_count),
    mediaCount: count(data.media_count),
    source: 'oomol',
    retrievedAt: new Date().toISOString(),
    unavailable,
  };

  if (result.followers === null) {
    throw new ApiFault(
      'STAT_UNAVAILABLE',
      'The lookup did not return a follower count for this account.',
      'No statistics were saved.',
      502,
    );
  }
  if (result.following === null) {
    unavailable.following = 'The lookup did not return a following count for this profile.';
  }
  if (!result.profilePictureUrl) {
    unavailable.profilePicture = 'The lookup did not return a profile picture for this profile.';
  }

  return json(result, 200, corsHeaders);
}

async function handleContribute(request, env, corsHeaders, url) {
  const payload = await contributionPayload(request, url);
  const validation = validateUsername(payload?.username);
  if (!validation.ok) {
    throw new ApiFault('INVALID_USERNAME', validation.error, 'Use letters, numbers, periods and underscores.', 400);
  }

  const followers = count(payload?.followers);
  if (followers === null) {
    throw new ApiFault('INVALID_COUNT', 'Enter a follower count as a whole number.', '', 400);
  }

  enforceRateLimit(request);

  const now = new Date().toISOString();
  const snapshot = {
    ok: true,
    username: validation.username,
    displayName: typeof payload.displayName === 'string' && payload.displayName.trim()
      ? payload.displayName.trim().slice(0, 120)
      : null,
    profilePictureUrl: avatarTarget(payload.profilePictureUrl),
    followers,
    following: count(payload.following),
    mediaCount: count(payload.mediaCount),
    source: 'community-cache',
    retrievedAt: now,
    contributedAt: now,
    unavailable: {},
  };

  if (snapshot.following === null) {
    snapshot.unavailable.following = 'The helper did not return a following count.';
  }
  if (!snapshot.profilePictureUrl) {
    snapshot.unavailable.profilePicture = 'The helper did not return a profile picture.';
  }

  const stored = await writeSnapshot(env, validation.username, snapshot);
  return json({ ok: true, saved: true, snapshot: stored }, 200, corsHeaders);
}

async function handleCached(url, env, corsHeaders) {
  const validation = validateUsername(url.searchParams.get('username'));
  if (!validation.ok) {
    throw new ApiFault('INVALID_USERNAME', validation.error, 'Use letters, numbers, periods and underscores.', 400);
  }

  const snapshot = await readSnapshot(env, validation.username);
  return json({
    ok: true,
    found: Boolean(snapshot),
    snapshot: snapshot || null,
  }, 200, corsHeaders);
}

async function handleAvatar(url, request, env, corsHeaders) {
  const target = avatarTarget(url.searchParams.get('url'));
  if (!target) {
    throw new ApiFault(
      'INVALID_AVATAR_URL',
      'Only Instagram CDN profile images can be proxied.',
      '',
      400,
    );
  }

  enforceRateLimit(request);

  let upstream;
  try {
    upstream = await fetch(target, {
      headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
      cf: { cacheTtl: 86400 },
    });
  } catch {
    throw new ApiFault('AVATAR_UNAVAILABLE', 'The profile image could not be fetched.', '', 502);
  }

  if (!upstream.ok) {
    throw new ApiFault('AVATAR_UNAVAILABLE', 'The profile image is not available.', '', 404);
  }

  const type = String(upstream.headers.get('Content-Type') || 'image/jpeg').split(';')[0].trim();
  if (!/^image\//i.test(type)) {
    throw new ApiFault('AVATAR_UNAVAILABLE', 'The profile image response was not an image.', '', 502);
  }

  return new Response(await upstream.arrayBuffer(), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...corsHeaders,
    },
  });
}

async function handleScan(url, request, env, corsHeaders) {
  const validation = validateUsername(url.searchParams.get('username'));
  if (!validation.ok) {
    throw new ApiFault('INVALID_USERNAME', validation.error, 'Use letters, numbers, periods and underscores.', 400);
  }

  const cached = await readSnapshot(env, validation.username);
  if (cached) {
    return json({
      ...cached,
      ok: true,
      source: 'community-cache',
    }, 200, corsHeaders);
  }

  if (env.OOMOL_API_KEY) {
    return await handleOomolScan(validation.username, request, env, corsHeaders);
  }
  return await handleMetaScan(url, request, env, corsHeaders);
}

export async function handleRequest(request, env) {
  const cors = buildCors(request, env);
  if (!cors.allowed) {
    return json({ ok: false, code: 'ORIGIN_FORBIDDEN', message: 'Origin is not allowed.' }, 403);
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors.headers });
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    return failure(new ApiFault('METHOD_NOT_ALLOWED', 'Only GET and POST requests are supported.', '', 405), cors.headers);
  }

  try {
    const url = new URL(request.url);

    if (url.pathname === '/health' || url.pathname === '/api/health') {
      const oomolReady = Boolean(env.OOMOL_API_KEY);
      const metaReady = Boolean(env.META_ACCESS_TOKEN && env.IG_USER_ID);
      const configured = oomolReady || metaReady;
      const missing = [];
      if (!configured) {
        if (!oomolReady) missing.push('OOMOL_API_KEY');
        if (!metaReady) {
          if (!env.META_ACCESS_TOKEN) missing.push('META_ACCESS_TOKEN');
          if (!env.IG_USER_ID) missing.push('IG_USER_ID');
        }
      }
      return json({
        ok: true,
        configured,
        provider: oomolReady ? 'OOMOL Connector' : 'Meta Instagram Graph API',
        mode: configured ? 'live' : 'unconfigured',
        missing,
        message: configured
          ? 'Ready to look up public Instagram profiles.'
          : `Set ${missing.join(', ')} as Vercel environment variables (Production, Preview and Development) or Worker secrets, then redeploy.`,
      }, 200, cors.headers);
    }

    if (url.pathname === '/admin/snapshots' || url.pathname === '/api/admin/snapshots') {
      if (request.method !== 'GET') {
        throw new ApiFault('METHOD_NOT_ALLOWED', 'Use GET to read admin snapshots.', '', 405);
      }
      checkAdmin(request, env);
      const snapshots = await listSnapshots(env);
      return json({ ok: true, count: snapshots.length, snapshots }, 200, cors.headers);
    }

    if (url.pathname === '/contribute' || url.pathname === '/api/contribute') {
      if (request.method !== 'GET' && request.method !== 'POST') {
        throw new ApiFault('METHOD_NOT_ALLOWED', 'Use GET or POST to contribute a snapshot.', '', 405);
      }
      return await handleContribute(request, env, cors.headers, url);
    }

    if (url.pathname === '/cached' || url.pathname === '/api/cached') {
      if (request.method !== 'GET') {
        throw new ApiFault('METHOD_NOT_ALLOWED', 'Use GET to read a cached snapshot.', '', 405);
      }
      return await handleCached(url, env, cors.headers);
    }

    if (url.pathname === '/scan' || url.pathname === '/api/scan') {
      if (request.method !== 'GET') {
        throw new ApiFault('METHOD_NOT_ALLOWED', 'Use GET to scan a username.', '', 405);
      }
      return await handleScan(url, request, env, cors.headers);
    }

    if (url.pathname === '/avatar' || url.pathname === '/api/avatar') {
      if (request.method !== 'GET') {
        throw new ApiFault('METHOD_NOT_ALLOWED', 'Use GET to load a profile image.', '', 405);
      }
      return await handleAvatar(url, request, env, cors.headers);
    }

    return failure(new ApiFault('NOT_FOUND', 'Unknown endpoint.', '', 404), cors.headers);
  } catch (error) {
    if (error instanceof ApiFault) return failure(error, cors.headers);
    return failure(
      new ApiFault('SERVER_ERROR', 'An unexpected backend error occurred.', '', 500),
      cors.headers,
    );
  }
}
