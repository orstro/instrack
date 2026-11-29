/**
 * Vercel serverless entry point for /api/*.
 *
 * The frontend calls same-origin /api/health, /api/scan, /api/avatar,
 * /api/contribute and /api/cached. Credentials come from Vercel environment
 * variables and never reach the browser. The shared handler is the same one
 * used by the Cloudflare Worker.
 */
import { handleVercelRequest } from '../lib/vercel.js';

export default async function handler(req, res) {
  await handleVercelRequest(req, res);
}
