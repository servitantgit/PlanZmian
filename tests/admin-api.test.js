/* ================================================================
   Tests for Pages Functions: admin auth, schedule validation,
   atomic admin PUT (conditional write + history in one batch).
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
   rows: Map year -> { revision, data_json, hours_json }
   history: array of inserted history binds */
function makeFakeDb(initialRows) {
  const rows = new Map(Object.entries(initialRows || {}).map(([y, r]) => [Number(y), { ...r }]));
  const history = [];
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
      if (sql.includes('INSERT INTO schedule_years')) {
        const year = stmt.params[1];
        if (!rows.has(year)) {
          rows.set(year, {
            revision: stmt.params[4],
            data_json: stmt.params[2],
            hours_json: stmt.params[3],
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
          changes = 1;
        }
      } else if (sql.includes('INSERT INTO schedule_history')) {
        if (sql.includes('changes() = 1') && lastChanges === 1) {
          history.push(stmt.params);
          changes = 1;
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
  assert.strictEqual(db.history.length, 1);
});

test('PUT existing year with matching revision updates atomically', async () => {
  const db = makeFakeDb({ 2027: { revision: 15, data_json: '{}', hours_json: '{}' } });
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 15 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).revision, 16);
  assert.strictEqual(db.rows.get(2027).revision, 16);
  assert.strictEqual(db.history.length, 1);
  assert.ok(
    db.calls.statements[0].includes('revision = ?'),
    'write must be conditional on revision'
  );
});

test('PUT stale revision -> 409, nothing written, no history', async () => {
  const db = makeFakeDb({ 2027: { revision: 15, data_json: '{"old":1}', hours_json: '{}' } });
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 14 });
  assert.strictEqual(res.status, 409);
  const body = await res.json();
  assert.strictEqual(body.error, 'revision_conflict');
  assert.strictEqual(body.currentRevision, 15);
  assert.strictEqual(db.rows.get(2027).data_json, '{"old":1}');
  assert.strictEqual(db.history.length, 0);
});

test('PUT new year but row already exists -> 409 (concurrent create loses)', async () => {
  const db = makeFakeDb({ 2027: { revision: 1, data_json: '{"winner":1}', hours_json: '{}' } });
  const res = await putYear(db, { data: makeData(2027), hours: makeHours(), expectedRevision: 0 });
  assert.strictEqual(res.status, 409);
  assert.strictEqual((await res.json()).currentRevision, 1);
  assert.strictEqual(db.rows.get(2027).data_json, '{"winner":1}');
  assert.strictEqual(db.history.length, 0);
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
