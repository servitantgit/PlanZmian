/* GET /api/admin/schedule/:year/history — admin only, metadata only.
   SPEC: docs/ADMIN_BACKEND_SPEC.md 6.4 (Phase 3). */

import { handleHistory } from '../../../../_lib/admin-schedule.js';
import { jsonError } from '../../../../_lib/auth.js';

export async function onRequestGet(context) {
  return handleHistory(context);
}

export async function onRequest(context) {
  if (context.request.method === 'GET') return handleHistory(context);
  return jsonError(405, 'method_not_allowed');
}
