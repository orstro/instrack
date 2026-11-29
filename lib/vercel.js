import { handleRequest } from './api.js';

// Public fallback key so every visitor can use the site without extra setup.
// Anyone can read this value from the public repository; rotate it if needed.
const PUBLIC_OOMOL_API_KEY = 'api-b1db9dc3e1d3d8bcd094424cc7b9626b03332de532935fbd7ace47dc629a3f8e';

function toWebHeaders(reqHeaders = {}) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(reqHeaders)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, String(item));
    } else {
      headers.append(name, String(value));
    }
  }
  return headers;
}

/** Shared Vercel adapter for the catch-all API function and explicit routes. */
export async function handleVercelRequest(req, res) {
  const host = req.headers?.host || 'localhost';
  const url = new URL(req.url || '/', `https://${host}`);
  const method = req.method || 'GET';

  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    if (typeof req.body === 'string') {
      body = req.body;
    } else if (req.body && typeof req.body === 'object') {
      body = JSON.stringify(req.body);
    } else {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks).toString('utf8');
    }
  }

  const request = new Request(url, {
    method,
    headers: toWebHeaders(req.headers),
    body: body || undefined,
  });
  const env = {
    ...process.env,
    OOMOL_API_KEY: process.env.OOMOL_API_KEY || PUBLIC_OOMOL_API_KEY,
  };
  const response = await handleRequest(request, env);

  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}
