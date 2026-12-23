/* ================================================================
   Storage quota behavior: a failed localStorage write must roll
   in-memory state back to what is actually persisted, and one-shot
   migrations must not mark themselves done when their data write
   failed. Loads the real classic scripts in a VM with a stub
   localStorage that can be switched to quota-exceeded.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadApp(initial) {
  const store = new Map(Object.entries(initial || {}));
  const state = { quota: false };
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (state.quota) {
        const err = new Error('quota');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
  };
  const ctx = {
    console,
    localStorage,
    window: { addEventListener() {} },
    setTimeout,
  };
  vm.createContext(ctx);
  for (const f of [
    'js/schedules/_core.js',
    'js/personal/sync-tracking.js',
    'js/personal/notes-tracking.js',
    'js/core.js',
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, {
      filename: f,
    });
  }
  return { ctx, store, state, run: (code) => vm.runInContext(code, ctx) };
}

test('quota: failed note save rolls memory back to persisted state', () => {
  const app = loadApp({
    gillette_notes_v1: JSON.stringify({
      '2026-12-24-A': [{ id: '1', tag: null, text: 'kept' }],
    }),
  });
  app.state.quota = true;
  const ok = app.run(`
    notes['2026-12-25-A'] = [{ id: '2', tag: null, text: 'lost' }];
    saveNotes(notes);
  `);
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(Object.keys(app.run('notes')), ['2026-12-24-A']);
  assert.strictEqual(
    JSON.parse(app.store.get('gillette_notes_v1'))['2026-12-25-A'],
    undefined
  );
});

test('quota: successful save after quota clears persists normally', () => {
  const app = loadApp({});
  app.state.quota = true;
  assert.strictEqual(
    app.run(`notes['2026-12-25-A'] = [{ id: '2', tag: null, text: 'x' }]; saveNotes(notes);`),
    false
  );
  app.state.quota = false;
  assert.strictEqual(
    app.run(`notes['2026-12-25-A'] = [{ id: '2', tag: null, text: 'x' }]; saveNotes(notes);`),
    true
  );
  assert.ok(app.store.get('gillette_notes_v1').includes('2026-12-25-A'));
});

test('quota: unified-notes migration does not set its flag when write fails', () => {
  const app = loadApp({
    gillette_notes_v1: JSON.stringify({ '2026-12-24-A': 'legacy note' }),
    gillette_prefs_v1: JSON.stringify({ uiMode: 'advanced' }),
  });
  app.state.quota = true;
  app.run('migrateUnifiedNotes()');
  assert.notStrictEqual(app.run('prefs.notesUnifiedMigratedV1'), true);
  // Legacy data is still what is persisted, so a retry can redo the migration.
  assert.strictEqual(
    JSON.parse(app.store.get('gillette_notes_v1'))['2026-12-24-A'],
    'legacy note'
  );
  app.state.quota = false;
  app.run('migrateUnifiedNotes()');
  assert.strictEqual(app.run('prefs.notesUnifiedMigratedV1'), true);
  const migrated = JSON.parse(app.store.get('gillette_notes_v1'));
  assert.strictEqual(migrated['2026-12-24-A'][0].text, 'legacy note');
});
