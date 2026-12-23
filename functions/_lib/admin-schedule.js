/* Shared helpers for admin schedule history / rollback (Phase 3).
   Rollback never rewrites history: it creates a NEW revision whose
   data/hours are copied from the target history revision, under the
   same atomic optimistic-locking rules as Publish. */

import { requireAdmin } from './auth.js';

export const SCHEDULE_ID = 'gillette';
export const HISTORY_LIMIT = 30;
const MAX_BODY_BYTES = 16 * 1024;

export function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function unavailable() {
  console.warn('[api/admin/schedule] data source unavailable');
  return jsonResponse(503, { error: 'unavailable' });
}

export function parseYear(params) {
  const year = Number(params && params.year);
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}

export function dbReady(env) {
  return !!(env.DB && typeof env.DB.prepare === 'function' && typeof env.DB.batch === 'function');
}

/** Auth + DB + year gate shared by history and rollback. */
export async function adminGate(context) {
  const { request, env, params } = context;
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return { response: admin };
  if (!dbReady(env)) return { response: unavailable() };
  const year = parseYear(params);
  if (year === null) {
    return {
      response: jsonResponse(400, { error: 'validation', details: ['year must be an integer'] }),
    };
  }
  return { adminEmail: admin.email, year };
}

async function currentRevision(env, year) {
  const row = await env.DB.prepare(
    'SELECT revision FROM schedule_years WHERE schedule_id = ? AND year = ?'
  )
    .bind(SCHEDULE_ID, year)
    .first();
  return row ? Number(row.revision) || 0 : 0;
}

/** GET /api/admin/schedule/:year/history — metadata only, no schedule data. */
export async function handleHistory(context) {
  const gate = await adminGate(context);
  if (gate.response) return gate.response;
  const { env } = context;
  const { year } = gate;
  try {
    const result = await env.DB.prepare(
      `SELECT revision, saved_at, saved_by FROM schedule_history
       WHERE schedule_id = ? AND year = ?
       ORDER BY revision DESC, id DESC LIMIT ?`
    )
      .bind(SCHEDULE_ID, year, HISTORY_LIMIT)
      .all();
    const rows = (result && result.results) || [];
    return jsonResponse(200, {
      year,
      currentRevision: await currentRevision(env, year),
      history: rows.map((r) => ({
        revision: Number(r.revision) || 0,
        savedAt: r.saved_at,
        savedBy: r.saved_by,
      })),
    });
  } catch (err) {
    console.warn('[api/admin/schedule] history read failed');
    return unavailable();
  }
}

/** POST /api/admin/schedule/:year/rollback { toRevision, expectedRevision } */
export async function handleRollback(context) {
  const gate = await adminGate(context);
  if (gate.response) return gate.response;
  const { request, env } = context;
  const { year, adminEmail } = gate;

  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return jsonResponse(413, { error: 'payload_too_large' });
    body = JSON.parse(text);
  } catch {
    return jsonResponse(400, { error: 'validation', details: ['invalid JSON body'] });
  }
  const toRevision = Number(body && body.toRevision);
  const expected = Number(body && body.expectedRevision);
  if (!Number.isInteger(toRevision) || toRevision < 1) {
    return jsonResponse(400, {
      error: 'validation',
      details: ['toRevision must be a positive integer'],
    });
  }
  if (!Number.isInteger(expected) || expected < 1) {
    return jsonResponse(400, {
      error: 'validation',
      details: ['expectedRevision must be a positive integer'],
    });
  }
  if (toRevision >= expected) {
    return jsonResponse(400, {
      error: 'validation',
      details: ['toRevision must be older than expectedRevision'],
    });
  }

  const now = new Date().toISOString();
  const newRevision = expected + 1;

  try {
    // One D1 batch (single transaction), same shape as Publish:
    //   1. preserve a pre-first-Publish seed row in history before overwrite;
    //   2. conditional year write copying data/hours from the target
    //      history revision — fires only when the current revision is
    //      exactly expectedRevision AND the target exists;
    //   3. history row for the new revision, guarded by changes() = 1;
    //   4. prune history to the latest 30, guarded the same way.
    // A stale expectedRevision or a missing target writes nothing.
    const preserveSeed = env.DB.prepare(
      `INSERT INTO schedule_history
         (schedule_id, year, revision, data_json, hours_json, saved_at, saved_by)
       SELECT schedule_id, year, revision, data_json, hours_json, updated_at, updated_by
       FROM schedule_years
       WHERE schedule_id = ? AND year = ? AND revision = ? AND updated_by = 'seed'
         AND EXISTS (
           SELECT 1 FROM schedule_history
           WHERE schedule_id = ? AND year = ? AND revision = ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM schedule_history
           WHERE schedule_history.schedule_id = schedule_years.schedule_id
             AND schedule_history.year = schedule_years.year
             AND schedule_history.revision = schedule_years.revision
         )`
    ).bind(SCHEDULE_ID, year, expected, SCHEDULE_ID, year, toRevision);

    const writeYear = env.DB.prepare(
      `UPDATE schedule_years
       SET data_json = (
             SELECT data_json FROM schedule_history
             WHERE schedule_id = ? AND year = ? AND revision = ?
             ORDER BY id DESC LIMIT 1
           ),
           hours_json = (
             SELECT hours_json FROM schedule_history
             WHERE schedule_id = ? AND year = ? AND revision = ?
             ORDER BY id DESC LIMIT 1
           ),
           revision = ?, updated_at = ?, updated_by = ?
       WHERE schedule_id = ? AND year = ? AND revision = ?
         AND EXISTS (
           SELECT 1 FROM schedule_history
           WHERE schedule_id = ? AND year = ? AND revision = ?
         )`
    ).bind(
      SCHEDULE_ID, year, toRevision,
      SCHEDULE_ID, year, toRevision,
      newRevision, now, adminEmail,
      SCHEDULE_ID, year, expected,
      SCHEDULE_ID, year, toRevision
    );

    const writeHistory = env.DB.prepare(
      `INSERT INTO schedule_history
         (schedule_id, year, revision, data_json, hours_json, saved_at, saved_by)
       SELECT schedule_id, year, revision, data_json, hours_json, ?, ?
       FROM schedule_years
       WHERE schedule_id = ? AND year = ? AND revision = ? AND changes() = 1`
    ).bind(now, adminEmail, SCHEDULE_ID, year, newRevision);

    const pruneHistory = env.DB.prepare(
      `DELETE FROM schedule_history
       WHERE schedule_id = ? AND year = ? AND changes() = 1
         AND id NOT IN (
           SELECT id FROM schedule_history
           WHERE schedule_id = ? AND year = ?
           ORDER BY revision DESC, id DESC
           LIMIT 30
         )`
    ).bind(SCHEDULE_ID, year, SCHEDULE_ID, year);

    const results = await env.DB.batch([preserveSeed, writeYear, writeHistory, pruneHistory]);
    const changed = results && results[1] && results[1].meta ? Number(results[1].meta.changes) : 0;

    if (changed !== 1) {
      // Nothing was written. Classify honestly: stale revision vs
      // target revision no longer in history (pruned / never existed).
      const current = await currentRevision(env, year);
      if (current !== expected) {
        return jsonResponse(409, { error: 'revision_conflict', currentRevision: current });
      }
      return jsonResponse(404, { error: 'revision_not_found', currentRevision: current });
    }

    return jsonResponse(200, { year, revision: newRevision, rolledBackTo: toRevision, updatedAt: now });
  } catch (err) {
    console.warn('[api/admin/schedule] rollback failed');
    return unavailable();
  }
}
