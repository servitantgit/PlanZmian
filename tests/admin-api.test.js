/* ================================================================
   Tests for Pages Functions: admin auth, schedule validation,
   atomic admin PUT (seed copy + conditional write + history +
   prune to 30, all in one batch).
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const BRIGADES = ['A', 'B', 'C', 'D'];

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function makeData(year) {
  const data = {};
  for (let m = 1; m <= 12; m++) {
    data[String(m)] = {};
    for (const b of BRIGADES) data[String(m)][b] = new Array(daysInMonth(year, m)).fill('R');
  }
  return data;
}

function makeHours() {
  const hours = {};
  for (let m = 1; m <= 12; m++) {
    hours[String(m)] = { A: 168, B: 168, C: 168, D: 168 };
  }
  return hours;
}

const ENV_BASE = {
  GOOGLE_CLIENT_ID: 'test-client-id',
  ADMIN_EMAILS: 'admin@example.com, second@example.com',
};

let tokenSeq = 0;
function stubTokeninfo(info, ok = true) {
  const original = global.fetch;
  global.fetch = async () => ({
    ok,
    json: async () => info,
  });
  return () => {
    global.fetch = original;
  };
}

function adminRequest(token, body) {
  return new Request('https://planzmian.pages.dev/api/admin/schedule/2027', {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function validTokeninfo(overrides) {
  return Object.assign(
    {
      aud: 'test-client-id',
      email: 'admin@example.com',
      email_verified: 'true',
      expires_in: 3600,
    },
    overrides || {}
  );
}

/* Fake D1: simulates the conditional-write semantics the handler relies on.
   rows: Map year -> { revision, data_json, hours_json, updated_at, updated_by }
   history: array of history rows { id, schedule_id, year, revision,
   data_json, hours_json, saved_at, saved_by }, in insertion order */
function makeFakeDb(initialRows, initialHistory) {
  const rows = new Map(Object.entries(initialRows || {}).map(([y, r]) => [Number(y), { ...r }]));
  let nextHistoryId = 1;
  const history = (initialHistory || []).map((h) => ({ id: nextHistoryId++, ...h }));
  const calls = { batch: 0, statements: [] };

  function prepare(sql) {
    return {
      sql,
      bind(...params) {
        return { sql, params };
      },
    };
  }

  async function batch(statements) {
    calls.batch += 1;
    calls.statements = statements.map((s) => s.sql);
    const results = [];
    let lastChanges = 0;
    for (const stmt of statements) {
      const sql = stmt.sql.replace(/\s+/g, ' ');
      let changes = 0;
      if (sql.includes('INSERT INTO schedule_history') && sql.includes('FROM schedule_years') && sql.includes("updated_by = 'seed'")) {
        // Preserve-seed copy: only the seed row at exactly expectedRevision,
        // and only when that revision has no history row yet.
        const year = stmt.params[1];
        const expected = stmt.params[2];
        const row = rows.get(year);
        const targetOk =
          stmt.params.length < 6 ||
          history.some((h) => h.year === year && h.revision === stmt.params[5]);
        if (
          row &&
          row.revision === expected &&
          row.updated_by === 'seed' &&
          targetOk &&
          !history.some((h) => h.year === year && h.revision === row.revision)
        ) {
          history.push({
            id: nextHistoryId++,
            schedule_id: stmt.params[0],
            year,
            revision: row.revision,
            data_json: row.data_json,
            hours_json: row.hours_json,
            saved_at: row.updated_at,
            saved_by: row.updated_by,
          });
          changes = 1;
        }
      } else if (sql.includes('UPDATE schedule_years') && sql.includes('SELECT data_json FROM schedule_history')) {
        // Rollback: copy target history revision into the year row, only
        // when current revision == expected and the target exists.
        const year = stmt.params[10];
        const expected = stmt.params[11];
        const toRevision = stmt.params[2];
        const row = rows.get(year);
        const target = [...history].reverse().find((h) => h.year === year && h.revision === toRevision);
        if (row && row.revision === expected && target) {
          row.data_json = target.data_json;
          row.hours_json = target.hours_json;
          row.revision = stmt.params[6];
          row.updated_at = stmt.params[7];
          row.updated_by = stmt.params[8];
          changes = 1;
        }
      } else if (sql.includes('INSERT INTO schedule_history') && sql.includes('FROM schedule_years') && sql.includes('changes() = 1')) {
        // Rollback history row for the new revision, copied from the year row.
        const year = stmt.params[3];
        const row = rows.get(year);
        if (lastChanges === 1 && row && row.revision === stmt.params[4]) {
          history.push({
            id: nextHistoryId++,
            schedule_id: stmt.params[2],
            year,
            revision: row.revision,
            data_json: row.data_json,
            hours_json: row.hours_json,
            saved_at: stmt.params[0],
            saved_by: stmt.params[1],
          });
          changes = 1;
        }
      } else if (sql.includes('INSERT INTO schedule_years')) {
        const year = stmt.params[1];
        if (!rows.has(year)) {
          rows.set(year, {
            revision: stmt.params[4],
            data_json: stmt.params[2],
            hours_json: stmt.params[3],
            updated_at: stmt.params[5],
            updated_by: stmt.params[6],
          });
          changes = 1;
        }
      } else if (sql.includes('UPDATE schedule_years')) {
        const year = stmt.params[6];
        const expected = stmt.params[7];
        const row = rows.get(year);
        if (row && row.revision === expected) {
          row.revision = stmt.params[2];
          row.data_json = stmt.params[0];
          row.hours_json = stmt.params[1];
          row.updated_at = stmt.params[3];
          row.updated_by = stmt.params[4];
          changes = 1;
        }
      } else if (sql.includes('INSERT INTO schedule_history')) {
        if (sql.includes('changes() = 1') && lastChanges === 1) {
          history.push({
            id: nextHistoryId++,
            schedule_id: stmt.params[0],
            year: stmt.params[1],
            revision: stmt.params[2],
            data_json: stmt.params[3],
            hours_json: stmt.params[4],
            saved_at: stmt.params[5],
            saved_by: stmt.params[6],
          });
          changes = 1;
        }
      } else if (sql.includes('DELETE FROM schedule_history')) {
        // Prune: guarded by changes() from the history insert, scoped to
        // one schedule/year, keeps the latest 30 by revision (id breaks ties).
        if (sql.includes('changes() = 1') && lastChanges === 1) {
          const year = stmt.params[1];
          const keepIds = new Set(
            history
              .filter((h) => h.schedule_id === stmt.params[0] && h.year === year)
              .sort((a, b) => b.revision - a.revision || b.id - a.id)
              .slice(0, 30)
              .map((h) => h.id)
          );
          for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].year === year && !keepIds.has(history[i].id)) {
              history.splice(i, 1);
              changes += 1;
            }
          }
        }
      }
      lastChanges = changes;
      results.push({ meta: { changes } });
    }
    return results;
  }

  // SELECT revision ... .first() path used only for conflict reporting
  const db = {
    rows,
    history,
    calls,
    batch,
    prepare(sql) {
      const stmt = prepare(sql);
      const origBind = stmt.bind;
      stmt.bind = (...params) => {
        const bound = origBind(...params);
        bound.first = async () => {
          const row = rows.get(params[1]);
          return row ? { revision: row.revision } : null;
        };
        bound.all = async () => ({
          results: history
            .filter((h) => h.schedule_id === params[0] && h.year === params[1])
            .sort((a, b) => b.revision - a.revision || b.id - a.id)
            .slice(0, params[2])
            .map((h) => ({ revision: h.revision, saved_at: h.saved_at, saved_by: h.saved_by })),
        });
        return bound;
      };
      return stmt;
    },
  };
  return db;
}

async function loadModules() {
  const auth = await import('../functions/_lib/auth.js');
  const validate = await import('../functions/_lib/validate.mjs');
  const put = await import('../functions/api/admin/schedule/[year].js');
  return { auth, validate, put };
}

// ============================================================
// validate
// ============================================================

test('validate: valid year passes', async () => {
  const { validate } = await loadModules();
  assert.deepStrictEqual(validate.validateScheduleYear(2027, makeData(2027), makeHours()), {
    ok: true,
  });
});

test('validate: leap February length enforced', async () => {
  const { validate } = await loadModules();
  const data = makeData(2028);
  data['2'].A = new Array(28).fill('R');
  const res = validate.validateScheduleYear(2028, data, makeHours());
  assert.strictEqual(res.ok, false);
});

test('validate: invalid shift, missing month, bad hours, bad year rejected', async () => {
  const { validate } = await loadModules();
  const badShift = makeData(2027);
  badShift['1'].A[0] = 'W';
  assert.strictEqual(validate.validateScheduleYear(2027, badShift, makeHours()).ok, false);

  const missing = makeData(2027);
  delete missing['12'];
  assert.strictEqual(validate.validateScheduleYear(2027, missing, makeHours()).ok, false);

  const badHours = makeHours();
  badHours['1'].A = 745;
  assert.strictEqual(validate.validateScheduleYear(2027, makeData(2027), badHours).ok, false);

  assert.strictEqual(validate.validateScheduleYear(1999, makeData(2027), makeHours()).ok, false);
  assert.strictEqual(validate.validateScheduleYear(2027, null, makeHours()).ok, false);
  assert.strictEqual(validate.validateScheduleYear(2027, makeData(2027), null).ok, false);
});

// ============================================================
// auth
// ============================================================

test('auth: no token -> 401, missing config -> 503', async () => {
  const { auth } = await loadModules();
  const noToken = await auth.requireAdmin(
    new Request('https://x/', { method: 'PUT' }),
    { ...ENV_BASE }
  );
  assert.strictEqual(noToken.status, 401);

  const noConfig = await auth.requireAdmin(adminRequest('tok-x'), {});
  assert.strictEqual(noConfig.status, 503);
});

test('auth: wrong audience / unverified / non-admin rejected, admin accepted', async () => {
  const { auth } = await loadModules();
  const cases = [
    [validTokeninfo({ aud: 'other' }), 403],
    [validTokeninfo({ email_verified: 'false' }), 403],
    [validTokeninfo({ email: 'stranger@example.com' }), 403],
    [validTokeninfo({ email: undefined }), 403],
    [validTokeninfo({ expires_in: 0 }), 401],
  ];
  for (const [info, status] of cases) {
    const restore = stubTokeninfo(info);
    try {
      const res = await auth.requireAdmin(adminRequest(`tok-${++tokenSeq}`), { ...ENV_BASE });
      assert.strictEqual(res.status, status, JSON.stringify(info));
    } finally {
      restore();
    }
  }

  const restore = stubTokeninfo(validTokeninfo());
  try {
    const res = await auth.requireAdmin(adminRequest(`tok-${++tokenSeq}`), { ...ENV_BASE });
    assert.deepStrictEqual(res, { email: 'admin@example.com' });
  } finally {
    restore();
  }
});

test('auth: tokeninfo failure -> 401, no details leaked', async () => {
  const { auth } = await loadModules();
  const restore = stubTokeninfo({}, false);
  try {
    const res = await auth.requireAdmin(adminRequest(`tok-${++tokenSeq}`), { ...ENV_BASE });
    assert.strictEqual(res.status, 401);
    const body = await res.json();
    assert.deepStrictEqual(body, { error: 'invalid_token' });
  } finally {
    restore();
  }
});

// ============================================================
// PUT: atomic conditional write
// ============================================================

async function putYear(db, body, year = '2027') {
  const { put } = await loadModules();
  const restore = stubTokeninfo(validTokeninfo());
  try {
    return await put.onRequestPut({
      request: adminRequest(`tok-${++tokenSeq}`, body),
      env: { ...ENV_BASE, DB: db },
      params: { year },
    });
  } finally {
    restore();
  }
}

test('PUT new year (expectedRevision 0) writes year + history in one batch', async () => {
  const db = makeFakeDb();
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 0 });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.revision, 1);
  assert.strictEqual(db.calls.batch, 1, 'exactly one batch');
  assert.strictEqual(db.rows.get(2027).revision, 1);
  // No pre-existing row, so no seed copy: only the new revision's history.
  assert.deepStrictEqual(
    db.history.map((h) => h.revision),
    [1]
  );
  assert.strictEqual(db.history[0].saved_by, 'admin@example.com');
});

test('PUT existing year with matching revision updates atomically', async () => {
  const db = makeFakeDb({ 2027: { revision: 15, data_json: '{}', hours_json: '{}' } });
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 15 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).revision, 16);
  assert.strictEqual(db.rows.get(2027).revision, 16);
  assert.strictEqual(db.history.length, 1);
  assert.strictEqual(db.calls.batch, 1, 'exactly one batch');
  assert.strictEqual(db.calls.statements.length, 4, 'seed copy + write + history + prune');
  assert.ok(
    db.calls.statements[1].includes('UPDATE schedule_years') &&
      db.calls.statements[1].includes('revision = ?'),
    'write must be conditional on revision'
  );
  assert.ok(
    db.calls.statements[3].includes('DELETE FROM schedule_history'),
    'prune runs in the same batch'
  );
});

test('PUT stale revision -> 409, nothing written, no history', async () => {
  // History is already over the prune limit: a stale PUT must not prune it,
  // copy a seed row, or write anything else either.
  const initialHistory = [];
  for (let revision = 1; revision <= 35; revision++) {
    initialHistory.push({
      schedule_id: 'gillette',
      year: 2027,
      revision,
      data_json: '{}',
      hours_json: '{}',
      saved_at: '2026-01-01T00:00:00.000Z',
      saved_by: 'admin@example.com',
    });
  }
  const db = makeFakeDb(
    { 2027: { revision: 15, data_json: '{"old":1}', hours_json: '{}' } },
    initialHistory
  );
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 14 });
  assert.strictEqual(res.status, 409);
  const body = await res.json();
  assert.strictEqual(body.error, 'revision_conflict');
  assert.strictEqual(body.currentRevision, 15);
  assert.strictEqual(db.rows.get(2027).revision, 15);
  assert.strictEqual(db.rows.get(2027).data_json, '{"old":1}');
  assert.deepStrictEqual(
    db.history.map((h) => h.revision),
    initialHistory.map((h) => h.revision),
    'stale PUT writes nothing: no history insert, no prune'
  );
});

test('PUT new year but row already exists -> 409 (concurrent create loses)', async () => {
  const db = makeFakeDb({
    2027: {
      revision: 1,
      data_json: '{"winner":1}',
      hours_json: '{}',
      updated_at: '2026-01-01T00:00:00.000Z',
      updated_by: 'seed',
    },
  });
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 0 });
  assert.strictEqual(res.status, 409);
  assert.strictEqual((await res.json()).currentRevision, 1);
  assert.strictEqual(db.rows.get(2027).data_json, '{"winner":1}');
  assert.strictEqual(db.history.length, 0);
});

test('PUT first Publish preserves the seed row in history exactly once', async () => {
  const db = makeFakeDb({
    2027: {
      revision: 1,
      data_json: '{"seed":1}',
      hours_json: '{"seedHours":1}',
      updated_at: '2026-01-01T00:00:00.000Z',
      updated_by: 'seed',
    },
  });
  const first = await putYear(db, {
    data: makeData(2027),
    hours: makeHours(),
    expectedRevision: 1,
  });
  assert.strictEqual(first.status, 200);
  assert.strictEqual((await first.json()).revision, 2);
  assert.deepStrictEqual(
    db.history.map((h) => h.revision),
    [1, 2],
    'seed revision is copied to history before being overwritten'
  );
  assert.strictEqual(db.history[0].data_json, '{"seed":1}');
  assert.strictEqual(db.history[0].hours_json, '{"seedHours":1}');
  assert.strictEqual(db.history[0].saved_at, '2026-01-01T00:00:00.000Z');
  assert.strictEqual(db.history[0].saved_by, 'seed');

  const second = await putYear(db, {
    data: makeData(2027),
    hours: makeHours(),
    expectedRevision: 2,
  });
  assert.strictEqual(second.status, 200);
  assert.deepStrictEqual(
    db.history.map((h) => h.revision),
    [1, 2, 3],
    'seed is not copied again on the next Publish'
  );
  assert.strictEqual(db.history.filter((h) => h.saved_by === 'seed').length, 1);
});

test('PUT does not duplicate a seed revision already in history', async () => {
  const db = makeFakeDb(
    {
      2027: {
        revision: 1,
        data_json: '{"seed":1}',
        hours_json: '{}',
        updated_at: '2026-01-01T00:00:00.000Z',
        updated_by: 'seed',
      },
    },
    [
      {
        schedule_id: 'gillette',
        year: 2027,
        revision: 1,
        data_json: '{"seed":1}',
        hours_json: '{}',
        saved_at: '2026-01-01T00:00:00.000Z',
        saved_by: 'seed',
      },
    ]
  );
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 1 });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(
    db.history.map((h) => h.revision),
    [1, 2]
  );
});

test('PUT prunes history to the latest 30 revisions for that year only', async () => {
  const initialHistory = [];
  for (let revision = 1; revision <= 35; revision++) {
    initialHistory.push({
      schedule_id: 'gillette',
      year: 2027,
      revision,
      data_json: '{}',
      hours_json: '{}',
      saved_at: '2026-01-01T00:00:00.000Z',
      saved_by: 'admin@example.com',
    });
  }
  for (let revision = 1; revision <= 3; revision++) {
    initialHistory.push({
      schedule_id: 'gillette',
      year: 2026,
      revision,
      data_json: '{}',
      hours_json: '{}',
      saved_at: '2026-01-01T00:00:00.000Z',
      saved_by: 'admin@example.com',
    });
  }
  const db = makeFakeDb(
    { 2027: { revision: 35, data_json: '{}', hours_json: '{}' } },
    initialHistory
  );
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 35 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).revision, 36);
  assert.strictEqual(db.calls.batch, 1, 'prune happens in the same batch');
  const kept2027 = db.history.filter((h) => h.year === 2027).map((h) => h.revision);
  assert.strictEqual(kept2027.length, 30);
  assert.strictEqual(Math.min(...kept2027), 7, 'oldest revisions are pruned');
  assert.strictEqual(Math.max(...kept2027), 36, 'the new revision is kept');
  assert.deepStrictEqual(
    db.history.filter((h) => h.year === 2026).map((h) => h.revision),
    [1, 2, 3],
    'another year is not pruned'
  );
});

test('PUT validation errors -> 400 before any write', async () => {
  const db = makeFakeDb();
  const bad = makeData(2027);
  bad['3'].B[0] = 'X';
  const res = await putYear(db, { data: bad, hours: makeHours(), expectedRevision: 0 });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(db.calls.batch, 0);

  const noExpected = await putYear(db, { data: makeData(2027), hours: makeHours() });
  assert.strictEqual(noExpected.status, 400);
});

test('PUT without DB batch -> 503', async () => {
  const { put } = await loadModules();
  const restore = stubTokeninfo(validTokeninfo());
  try {
    const res = await put.onRequestPut({
      request: adminRequest(`tok-${++tokenSeq}`, {
        data: makeData(2027),
        hours: makeHours(),
        expectedRevision: 0,
      }),
      env: { ...ENV_BASE, DB: { prepare() {} } },
      params: { year: '2027' },
    });
    assert.strictEqual(res.status, 503);
  } finally {
    restore();
  }
});

// ============================================================
// Phase 3: history list + rollback
// ============================================================

function historyDb() {
  return makeFakeDb(
    {
      2027: {
        revision: 3,
        data_json: '{"v":3}',
        hours_json: '{"h":3}',
        updated_at: '2026-03-01T00:00:00.000Z',
        updated_by: 'admin@example.com',
      },
    },
    [1, 2, 3].map((revision) => ({
      schedule_id: 'gillette',
      year: 2027,
      revision,
      data_json: `{"v":${revision}}`,
      hours_json: `{"h":${revision}}`,
      saved_at: `2026-0${revision}-01T00:00:00.000Z`,
      saved_by: 'admin@example.com',
    }))
  );
}

async function adminCall(handler, db, method, body, tokenInfo) {
  const restore = stubTokeninfo(tokenInfo || validTokeninfo());
  try {
    return await handler({
      request: new Request('https://planzmian.pages.dev/api/admin/schedule/2027/x', {
        method,
        headers: { Authorization: `Bearer tok-${++tokenSeq}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env: { ...ENV_BASE, DB: db },
      params: { year: '2027' },
    });
  } finally {
    restore();
  }
}

test('history: admin gets metadata only, newest first, with currentRevision', async () => {
  const { handleHistory } = await import('../functions/_lib/admin-schedule.js');
  const res = await adminCall(handleHistory, historyDb(), 'GET');
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.currentRevision, 3);
  assert.deepStrictEqual(body.history.map((h) => h.revision), [3, 2, 1]);
  assert.ok(!JSON.stringify(body).includes('"v"'), 'schedule data must not leak into history list');
});

test('history/rollback: non-admin rejected before any write', async () => {
  const { handleHistory, handleRollback } = await import('../functions/_lib/admin-schedule.js');
  const db = historyDb();
  const stranger = validTokeninfo({ email: 'stranger@example.com' });
  assert.strictEqual((await adminCall(handleHistory, db, 'GET', undefined, stranger)).status, 403);
  assert.strictEqual(
    (await adminCall(handleRollback, db, 'POST', { toRevision: 1, expectedRevision: 3 }, stranger)).status,
    403
  );
  assert.strictEqual(db.calls.batch, 0);
});

test('rollback: creates a NEW revision with target data, history kept', async () => {
  const { handleRollback } = await import('../functions/_lib/admin-schedule.js');
  const db = historyDb();
  const res = await adminCall(handleRollback, db, 'POST', { toRevision: 1, expectedRevision: 3 });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.revision, 4);
  assert.strictEqual(body.rolledBackTo, 1);
  assert.strictEqual(db.rows.get(2027).data_json, '{"v":1}');
  assert.strictEqual(db.rows.get(2027).revision, 4);
  assert.deepStrictEqual(db.history.map((h) => h.revision), [1, 2, 3, 4]);
  assert.strictEqual(db.history[3].data_json, '{"v":1}');
});

test('rollback: stale expectedRevision -> 409, nothing written', async () => {
  const { handleRollback } = await import('../functions/_lib/admin-schedule.js');
  const db = historyDb();
  const res = await adminCall(handleRollback, db, 'POST', { toRevision: 1, expectedRevision: 2 });
  assert.strictEqual(res.status, 409);
  assert.strictEqual((await res.json()).currentRevision, 3);
  assert.strictEqual(db.rows.get(2027).revision, 3);
  assert.strictEqual(db.history.length, 3);
});

test('rollback: missing/pruned target -> 404, nothing written', async () => {
  const { handleRollback } = await import('../functions/_lib/admin-schedule.js');
  const db = historyDb();
  db.history.splice(0, 1); // revision 1 pruned
  const res = await adminCall(handleRollback, db, 'POST', { toRevision: 1, expectedRevision: 3 });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(db.rows.get(2027).revision, 3);
  assert.strictEqual(db.history.length, 2);
});

test('rollback: toRevision not older than expected -> 400 before write', async () => {
  const { handleRollback } = await import('../functions/_lib/admin-schedule.js');
  const db = historyDb();
  for (const body of [
    { toRevision: 3, expectedRevision: 3 },
    { toRevision: 0, expectedRevision: 3 },
    { toRevision: 1 },
    {},
  ]) {
    assert.strictEqual((await adminCall(handleRollback, db, 'POST', body)).status, 400);
  }
  assert.strictEqual(db.calls.batch, 0);
});
