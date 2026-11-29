/**
 * Explicit Vercel route for the private admin snapshot list.
 *
 * The catch-all API function only handles one path segment on this project,
 * so /api/admin/snapshots needs its own function file. Authentication is
 * enforced inside lib/api.js with the ADMIN_KEY backend secret.
 */
import { handleVercelRequest } from '../../lib/vercel.js';

export default async function handler(req, res) {
  await handleVercelRequest(req, res);
}
