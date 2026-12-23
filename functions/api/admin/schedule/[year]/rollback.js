/* POST /api/admin/schedule/:year/rollback — admin only.
   Creates a NEW revision with the target revision's data; history is
   never rewritten. SPEC: docs/ADMIN_BACKEND_SPEC.md 6.5 (Phase 3). */

import { handleRollback } from '../../../../_lib/admin-schedule.js';
import { jsonError } from '../../../../_lib/auth.js';

export async function onRequestPost(context) {
  return handleRollback(context);
}

export async function onRequest(context) {
  if (context.request.method === 'POST') return handleRollback(context);
  return jsonError(405, 'method_not_allowed');
}
