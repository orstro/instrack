/**
 * Frontend client for the InstaTrack backend (a Cloudflare Worker).
 * The access token and Graph API calls live on the backend only.
 * Nothing in this file contains credentials or generates sample statistics.
 */

/** Same-origin path used when the site is hosted on Vercel (see vercel.json). */
export const DEFAULT_API_BASE = '/api';
/** Direct Worker URL, used as a fallback when same-origin /api is unavailable. */
export const FALLBACK_API_BASE = 'https://instrack-api.candle-hyphen.workers.dev';
const STORAGE_KEY = 'instrack.apiBaseUrl';
const REQUEST_TIMEOUT_MS = 20000;
const USERNAME_RE = /^[a-z0-9._]+$/i;
const RESERVED_PATHS = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'stories', 'tags']);

export class ApiError extends Error {
  constructor(code, message, hint = '', status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

/** Accepts a plain username, @username, or an instagram.com profile URL. */
export function normalizeUsername(input) {
  let value = String(input ?? '').trim();

  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (/(^|\.)instagram\.com$/i.test(parsed.hostname)) {
        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parts.length && !RESERVED_PATHS.has(parts[0].toLowerCase())) {
          value = parts[0];
        }
      }
    } catch {
      // Keep the original text; validation below will reject it.
    }
  }

  if (value.startsWith('@')) value = value.slice(1).trim();
  return value;
}

/** Validate a username locally before making any network request. */
export function validateUsername(input) {
  const username = normalizeUsername(input);

  if (!username) {
    return { ok: false, username: '', error: 'Enter an Instagram username.' };
  }
  if (username.length > 30) {
    return { ok: false, username, error: 'Instagram usernames are at most 30 characters.' };
  }
  if (!USERNAME_RE.test(username)) {
    return {
      ok: false,
      username,
      error: 'Use only letters, numbers, periods and underscores (no spaces or @ in the result).',
    };
  }
  if (username.startsWith('.') || username.endsWith('.') || username.includes('..')) {
    return { ok: false, username, error: 'Usernames cannot start or end with a period or contain "..".' };
  }
  if (username.startsWith('_') || username.endsWith('_')) {
    return { ok: false, username, error: 'Usernames cannot start or end with an underscore.' };
  }

  return { ok: true, username, error: '' };
}

function browserStorage() {
  return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
}

/** Backend base URL. Relative paths work when the Worker is on the same origin. */
export function getApiBaseUrl() {
  try {
    const stored = browserStorage()?.getItem(STORAGE_KEY);
    if (!stored || !stored.trim()) return DEFAULT_API_BASE;
    const cleaned = stored.trim().replace(/\/+$/, '');
    // A website address can never answer API requests; discard it automatically.
    if (/github\.io/i.test(cleaned)) {
      browserStorage()?.removeItem(STORAGE_KEY);
      return DEFAULT_API_BASE;
    }
    return cleaned;
  } catch {
    return DEFAULT_API_BASE;
  }
}

/** True when the active backend is a real API URL (including the default Worker). */
export function hasExplicitApiBase() {
  const base = getApiBaseUrl();
  return (base.startsWith('/') || /^https?:\/\//i.test(base)) && !/github\.io/i.test(base);
}

export function setApiBaseUrl(value) {
  const trimmed = String(value ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    try { browserStorage()?.removeItem(STORAGE_KEY); } catch { /* storage disabled */ }
    return DEFAULT_API_BASE;
  }
  const isHttps = /^https:\/\//i.test(trimmed);
  const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed);
  if (!isHttps && !isLocalDev && !trimmed.startsWith('/')) {
    throw new Error('Use a full https:// Worker URL, a local http://localhost URL, or a same-origin path starting with "/".');
  }
  if (isHttps && /github\.io/i.test(trimmed)) {
    throw new Error('That is the GitHub Pages website address. Enter your Cloudflare Worker URL instead.');
  }
  try { browserStorage()?.setItem(STORAGE_KEY, trimmed); } catch { /* storage disabled */ }
  return trimmed;
}

export function clearApiBaseUrl() {
  try { browserStorage()?.removeItem(STORAGE_KEY); } catch { /* storage disabled */ }
  return DEFAULT_API_BASE;
}

/**
 * Make one request against an explicit base URL. Kept separate from fetchJson
 * so a dead custom URL can be retried on the public Worker without silently
 * overwriting the visitor's saved setting.
 */
async function requestJson(path, base, { signal, method = 'GET', body = null } = {}) {
  if (signal?.aborted) {
    throw new ApiError('ABORTED', 'The request was cancelled.', 'Try again.');
  }

  const controller = new AbortController();
  const timer = typeof setTimeout === 'function'
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : null;
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const isPost = method === 'POST';
    // text/plain keeps contributions a CORS "simple request", so no preflight
    // is needed when a helper runs on instagram.com.
    const init = {
      method,
      headers: isPost
        ? { 'Content-Type': 'text/plain', Accept: 'application/json' }
        : { Accept: 'application/json' },
      signal: controller.signal,
    };
    if (isPost) init.body = typeof body === 'string' ? body : JSON.stringify(body);

    const response = await fetch(`${base}${path}`, init);
    let raw;
    try {
      raw = await response.text();
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new ApiError('TIMEOUT', 'The scan took too long and was cancelled.', 'Try again in a moment.');
      }
      throw new ApiError('BAD_RESPONSE', 'The backend returned an unreadable response.', 'Try again in a moment.', response.status);
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      const contentType = response.headers.get('content-type') || '';
      const looksLikeWebpage = /^\s*</.test(raw) || /html/i.test(contentType);
      if (/login\s*-\s*vercel/i.test(raw) || /data-dpl-id=/i.test(raw)) {
        throw new ApiError(
          'VERCEL_PROTECTED',
          'The Vercel deployment is behind a login screen.',
          'Turn off Deployment Protection (Vercel Authentication / Password Protection) for the project, then reload.',
          response.status,
        );
      }
      if (looksLikeWebpage) {
        throw new ApiError(
          'WRONG_URL',
          'That address returned a webpage, not the tracker API.',
          'The lookup service URL may be misconfigured. Try refreshing the page.',
          response.status,
        );
      }
      throw new ApiError(
        'BAD_RESPONSE',
        `The backend returned an invalid response (HTTP ${response.status}).`,
        'Try again in a moment.',
        response.status,
      );
    }
    return { response, payload };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError') {
      throw new ApiError('TIMEOUT', 'The scan took too long and was cancelled.', 'Try again in a moment.');
    }
    const reason = error?.message ? ` Reason: ${error.message}.` : '';
    const browserHint = typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent)
      ? ' Firefox may be blocking this request — turn off Enhanced Tracking Protection for this site or allow workers.dev in your ad blocker.'
      : ' Ad blockers can also block this request.';
    throw new ApiError(
      'NETWORK_ERROR',
      'Could not reach the tracking backend.',
      `Check your internet connection and try again in a moment.${browserHint}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

async function fetchJson(path, options) {
  const base = getApiBaseUrl();
  try {
    return await requestJson(path, base, options);
  } catch (error) {
    // A stale or invalid saved backend URL can strand visitors on an unreachable
    // endpoint. Clear it and retry once against the default backend.
    const recoverable = ['NETWORK_ERROR', 'TIMEOUT', 'WRONG_URL', 'BAD_RESPONSE'].includes(error?.code);
    const hasCustomBase = base && base !== DEFAULT_API_BASE && base !== FALLBACK_API_BASE;
    if (recoverable && hasCustomBase) {
      clearApiBaseUrl();
      try {
        return await requestJson(path, DEFAULT_API_BASE, options);
      } catch (retryError) {
        if (retryError?.code === 'NETWORK_ERROR' || retryError?.code === 'WRONG_URL') {
          if (DEFAULT_API_BASE !== FALLBACK_API_BASE) {
            return requestJson(path, FALLBACK_API_BASE, options);
          }
        }
        throw retryError;
      }
    }

    // On Vercel, /api is proxied to the Worker. If the site is still served
    // from GitHub Pages (or a custom URL is dead), retry once on the direct
    // Worker so the app keeps working during the hosting move. The saved URL
    // is left intact so a temporary outage is not discarded.
    const shouldRetry = error?.code === 'NETWORK_ERROR'
      ? base !== FALLBACK_API_BASE
      : error?.code === 'WRONG_URL' && base === DEFAULT_API_BASE;
    if (shouldRetry) {
      return requestJson(path, FALLBACK_API_BASE, options);
    }
    throw error;
  }
}

function errorFromPayload(payload, status) {
  return new ApiError(
    payload?.code || 'API_ERROR',
    payload?.message || 'The API request failed.',
    payload?.hint || '',
    status,
  );
}

/** Non-throwing connectivity/configuration check used for the status badge. */
export async function checkApiStatus(signal) {
  try {
    const { response, payload } = await fetchJson('/health', { signal });
    return {
      ok: Boolean(response.ok && payload?.ok),
      configured: Boolean(payload?.configured),
      provider: payload?.provider || 'Meta Instagram API',
      message: payload?.message || '',
      code: payload?.code || '',
    };
  } catch (error) {
    return {
      ok: false,
      configured: false,
      provider: 'Meta Instagram API',
      message: [error.message, error.hint].filter(Boolean).join(' '),
      code: error.code,
    };
  }
}

function asCount(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function asUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Build a scan from numbers the visitor read on the Instagram profile.
 * This is never presented as an API result: the source is 'manual' and no
 * statistics are invented when a field is left blank.
 */
export function normalizeManualEntry({ username, followers, following } = {}) {
  const validation = validateUsername(username);
  if (!validation.ok) {
    throw new ApiError('INVALID_USERNAME', validation.error);
  }

  const followerCount = asCount(followers);
  if (followerCount === null) {
    throw new ApiError('INVALID_COUNT', 'Enter a follower count as a whole number (0 or more).');
  }

  const followingCount = asCount(following);

  return {
    username: validation.username,
    displayName: null,
    profilePictureUrl: null,
    followers: followerCount,
    following: followingCount,
    mediaCount: null,
    source: 'manual',
    retrievedAt: null,
    unavailable: {
      following: followingCount === null ? 'Following count was not entered.' : '',
      profilePicture: 'Profile picture is not available for manually entered accounts.',
    },
  };
}

/**
 * Convert a backend response into the app's scan record.
 * Missing fields stay null; no values are invented or estimated.
 */
export function normalizeScanResponse(payload, requestedUsername) {
  if (!payload || payload.ok === false) {
    throw errorFromPayload(payload, 200);
  }

  const followers = asCount(payload.followers);
  if (followers === null) {
    throw new ApiError(
      'STAT_UNAVAILABLE',
      'The lookup did not return a follower count for this account.',
      'No statistics were saved.',
    );
  }

  const unavailable = payload.unavailable && typeof payload.unavailable === 'object'
    ? payload.unavailable
    : {};

  return {
    username: String(payload.username || requestedUsername).replace(/^@/, ''),
    displayName: typeof payload.displayName === 'string' ? payload.displayName : null,
    profilePictureUrl: asUrl(payload.profilePictureUrl),
    followers,
    following: asCount(payload.following),
    mediaCount: asCount(payload.mediaCount),
    source: ['own-account', 'oomol', 'manual', 'business-discovery', 'community-cache'].includes(payload.source)
      ? payload.source
      : 'business-discovery',
    retrievedAt: typeof payload.retrievedAt === 'string' ? payload.retrievedAt : null,
    unavailable: {
      following: typeof unavailable.following === 'string' ? unavailable.following : '',
      profilePicture: typeof unavailable.profilePicture === 'string' ? unavailable.profilePicture : '',
    },
  };
}

/**
 * Read the snapshot handed off by the browser extension.
 * Serverless caches are per-instance, so this URL payload guarantees the
 * person who just saved a profile sees it immediately on the website.
 */
export function parseSharedProfileFromSearch(search = '') {
  const raw = new URLSearchParams(search).get('profile');
  if (!raw) return null;

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!payload || !validateUsername(payload.username).ok) return null;

  try {
    const snapshot = normalizeScanResponse(payload, payload.username);
    snapshot.source = 'community-cache';
    snapshot.retrievedAt = typeof payload.retrievedAt === 'string' ? payload.retrievedAt : null;
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Look for a free shared snapshot before asking a paid provider.
 * The browser can check both the same-origin Vercel function and the direct
 * Worker, so a Cloudflare KV cache still works while the site is on Vercel.
 */
export async function getSharedSnapshot(username, signal) {
  const bases = [getApiBaseUrl(), FALLBACK_API_BASE].filter((base, index, all) => all.indexOf(base) === index);
  for (const base of bases) {
    try {
      const { response, payload } = await requestJson(
        `/cached?username=${encodeURIComponent(username)}`,
        base,
        { signal },
      );
      if (response.ok && payload?.ok && payload.found && payload.snapshot) {
        return normalizeScanResponse(payload.snapshot, username);
      }
    } catch {
      // A missing or blocked cache must not stop a normal scan.
    }
  }
  return null;
}

/** Perform a live scan through the secure backend. */
export async function scanAccount(username, signal) {
  const shared = await getSharedSnapshot(username, signal);
  if (shared) return shared;

  const { response, payload } = await fetchJson(
    `/scan?username=${encodeURIComponent(username)}`,
    { signal },
  );
  if (!response.ok || payload?.ok === false) {
    throw errorFromPayload(payload, response.status);
  }
  return normalizeScanResponse(payload, username);
}

function contributionQuery(snapshot) {
  const params = new URLSearchParams();
  const add = (key, value) => {
    if (value === null || value === undefined || value === '') return;
    params.set(key, String(value));
  };
  add('username', snapshot?.username);
  add('followers', snapshot?.followers);
  add('following', snapshot?.following);
  add('mediaCount', snapshot?.mediaCount);
  add('displayName', snapshot?.displayName);
  add('profilePictureUrl', snapshot?.profilePictureUrl);
  return params.toString();
}

/** Share a verified snapshot so the next visitor gets it without a paid API. */
export async function contributeSnapshot(snapshot, signal) {
  // GET query params avoid Vercel's body pre-parsing and need no CORS preflight.
  const query = contributionQuery(snapshot);
  const { response, payload } = await fetchJson(`/contribute?${query}`, { signal });
  if (!response.ok || payload?.ok === false) {
    throw errorFromPayload(payload, response.status);
  }

  // Mirror to the Worker as well. When it has a KV binding, every visitor
  // benefits even though the website itself is served from Vercel.
  if (getApiBaseUrl() !== FALLBACK_API_BASE) {
    requestJson(`/contribute?${query}`, FALLBACK_API_BASE, { signal }).catch(() => {});
  }

  return {
    ok: true,
    saved: Boolean(payload.saved),
    snapshot: normalizeScanResponse(payload.snapshot, snapshot.username),
  };
}
