/* ================================================================
   PLAN ZMIAN — PUT /api/admin/schedule/:year

   Admin-only. Writes one factory year to D1.
   SPEC: docs/ADMIN_BACKEND_SPEC.md 6.2 / 6.3
   Phase 2: no history list / rollback endpoints yet (schema ready).
   ================================================================ */

import { requireAdmin, jsonError } from '../../../_lib/auth.js';
import { validateScheduleYear, normalizeYearPayload } from '../../../_lib/validate.mjs';

const SCHEDULE_ID = 'gillette';
const MAX_BODY_BYTES = 256 * 1024;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function unavailable() {
  console.warn('[api/admin/schedule] data source unavailable');
  return jsonResponse(503, { error: 'unavailable' });
}

/**
 * Cloudflare Pages Function — PUT only for Phase 2.
 * Dynamic route param: context.params.year
 */
export async function onRequestPut(context) {
  const { request, env, params } = context;

  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const adminEmail = admin.email;

  if (!env.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') {
    return unavailable();
  }

  const yearRaw = params && params.year;
  const year = Number(yearRaw);
  if (!Number.isInteger(year)) {
    return jsonResponse(400, { error: 'validation', details: ['year must be an integer'] });
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: 'payload_too_large' });
  }

  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'payload_too_large' });
    }
    body = JSON.parse(text);
  } catch {
    return jsonResponse(400, { error: 'validation', details: ['invalid JSON body'] });
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse(400, { error: 'validation', details: ['body must be an object'] });
  }

  const { data, hours, expectedRevision } = body;
  if (expectedRevision === undefined || expectedRevision === null) {
    return jsonResponse(400, {
      error: 'validation',
      details: ['expectedRevision is required (use 0 for a new year)'],
    });
  }
  const expected = Number(expectedRevision);
  if (!Number.isInteger(expected) || expected < 0) {
    return jsonResponse(400, {
      error: 'validation',
      details: ['expectedRevision must be a non-negative integer'],
    });
  }

  const validation = validateScheduleYear(year, data, hours);
  if (!validation.ok) {
    return jsonResponse(400, { error: 'validation', details: validation.details });
  }

  const normalized = normalizeYearPayload(data, hours);
  const dataJson = JSON.stringify(normalized.data);
  const hoursJson = JSON.stringify(normalized.hours);
  const now = new Date().toISOString();

  try {
    const newRevision = expected + 1;

    // Atomic optimistic locking: the revision check lives INSIDE the write
    // statement, so two concurrent PUTs cannot both pass. Everything below
    // goes in one D1 batch (single transaction), in this order:
    //   1. preserve the pre-first-Publish seed row in history, before the
    //      year row is overwritten. It only fires when the current row is
    //      still the seed at exactly expectedRevision and that revision has
    //      no history row yet, so a stale PUT copies nothing and the seed
    //      is preserved exactly once;
    //   2. the conditional year write;
    //   3. the history row for the new revision, guarded by changes() so
    //      it only lands when the conditional write changed the year row;
    //   4. prune history to the latest 30 revisions for this schedule/year,
    //      guarded by changes() from step 3 so a stale PUT prunes nothing.
    const preserveSeed = env.DB.prepare(
      `INSERT INTO schedule_history
         (schedule_id, year, revision, data_json, hours_json, saved_at, saved_by)
       SELECT schedule_id, year, revision, data_json, hours_json, updated_at, updated_by
       FROM schedule_years
       WHERE schedule_id = ? AND year = ? AND revision = ? AND updated_by = 'seed'
         AND NOT EXISTS (
           SELECT 1 FROM schedule_history
           WHERE schedule_history.schedule_id = schedule_years.schedule_id
             AND schedule_history.year = schedule_years.year
             AND schedule_history.revision = schedule_years.revision
         )`
    ).bind(SCHEDULE_ID, year, expected);

    const writeYear =
      expected === 0
        ? env.DB.prepare(
            `INSERT INTO schedule_years
               (schedule_id, year, data_json, hours_json, revision, updated_at, updated_by)
             SELECT ?, ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (
               SELECT 1 FROM schedule_years WHERE schedule_id = ? AND year = ?
             )`
          ).bind(
            SCHEDULE_ID,
            year,
            dataJson,
            hoursJson,
            newRevision,
            now,
            adminEmail,
            SCHEDULE_ID,
            year
          )
        : env.DB.prepare(
            `UPDATE schedule_years
             SET data_json = ?, hours_json = ?, revision = ?, updated_at = ?, updated_by = ?
             WHERE schedule_id = ? AND year = ? AND revision = ?`
          ).bind(dataJson, hoursJson, newRevision, now, adminEmail, SCHEDULE_ID, year, expected);

    const writeHistory = env.DB.prepare(
      `INSERT INTO schedule_history
         (schedule_id, year, revision, data_json, hours_json, saved_at, saved_by)
       SELECT ?, ?, ?, ?, ?, ?, ?
       WHERE changes() = 1`
    ).bind(SCHEDULE_ID, year, newRevision, dataJson, hoursJson, now, adminEmail);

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
      // Lost the race (or the year state differs from expectedRevision).
      // Read the current revision only to report it; nothing was written.
      const current = await env.DB.prepare(
        'SELECT revision FROM schedule_years WHERE schedule_id = ? AND year = ?'
      )
        .bind(SCHEDULE_ID, year)
        .first();
      return jsonResponse(409, {
        error: 'revision_conflict',
        currentRevision: current ? Number(current.revision) || 0 : 0,
      });
    }

    return jsonResponse(200, {
      year,
      revision: newRevision,
      updatedAt: now,
    });
  } catch (err) {
    console.warn('[api/admin/schedule] write failed');
    return unavailable();
  }
}

/** Reject other methods explicitly */
export async function onRequest(context) {
  if (context.request.method === 'PUT') {
    return onRequestPut(context);
  }
  return jsonError(405, 'method_not_allowed');
}
