/**
 * Vercel serverless entry point for /api/*.
 *
 * The frontend calls same-origin /api/health, /api/scan and /api/avatar.
 * Credentials come from Vercel environment variables and never reach the
 * browser. The shared handler is the same one used by the Cloudflare Worker.
 */
import { handleRequest } from '../lib/api.js';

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

export default async function handler(req, res) {
  const host = req.headers?.host || 'localhost';
  const url = new URL(req.url || '/', `https://${host}`);
  const request = new Request(url, {
    method: req.method || 'GET',
    headers: toWebHeaders(req.headers),
  });

  // Public fallback key so every visitor can use the site without extra setup.
  // Anyone can read this value from the public repository; rotate it if needed.
  const env = {
    ...process.env,
    OOMOL_API_KEY: process.env.OOMOL_API_KEY || 'api-b1db9dc3e1d3d8bcd094424cc7b9626b03332de532935fbd7ace47dc629a3f8e',
  };
  const response = await handleRequest(request, env);

  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}
