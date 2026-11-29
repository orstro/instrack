/**
 * Cloudflare Worker entry point. The API logic is shared with the Vercel
 * serverless function in lib/api.js so both hosts behave identically.
 */
import { handleRequest } from '../lib/api.js';

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
