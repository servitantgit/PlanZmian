/* ================================================================
   Regression tests: auto-sync was download-only.

   Scenario: auto-sync on, note added on the laptop, phone never saw
   it. Root causes guarded here:
   - Nothing uploaded after a local edit: handleAutoSyncCheck only
     downloaded, and updateLastModified only bumped a timestamp.
     The note reached Drive only via a manual Upload tap.
   - The phone checked Drive only on load / visibilitychange /
     menu open: an already-open visible app never fetched the new
     copy, and there was no focus/pageshow/interval trigger.
   - Background upload must stay background: silent token only,
     no conflict/regression modal from a timer, no toast per edit,
     and a changed Drive copy is never overwritten silently.

   The updateLastModified hook is tested behaviorally; the sync.js
   wiring is a source-level guard, like drive-token-prompt.test.js:
   it proves call paths and configuration, not live Google behavior.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Behavioural part: a local edit must schedule the auto-upload.
const store = new Map();
global.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
let scheduled = 0;
global.window = {
  scheduleDriveAutoUpload: () => {
    scheduled++;
  },
};

const { updateLastModified, getSyncMeta } = require('../js/personal/sync-tracking.js');

test('updateLastModified schedules auto-upload after a local edit', () => {
  updateLastModified();
  assert.strictEqual(scheduled, 1);
  assert.ok(getSyncMeta().lastModified > 0);
  updateLastModified();
  assert.strictEqual(scheduled, 2, 'every save re-arms the debounce');
});

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'sync.js'), 'utf8');

function section(startMarker, endMarker) {
  const start = SRC.indexOf(startMarker);
  assert.notStrictEqual(start, -1, `missing marker: ${startMarker}`);
  const end = SRC.indexOf(endMarker, start);
  assert.notStrictEqual(end, -1, `missing end marker: ${endMarker}`);
  return SRC.slice(start, end);
}

test('auto-sync check uploads local edits when Drive has not moved', () => {
  const auto = section('async function handleAutoSyncCheck', 'window.handleAutoSyncCheck');
  assert.ok(auto.includes("uploadToDrive(false, { interactive: false })"));
  assert.ok(auto.includes("return ok ? 'uploaded' : 'error';"));
  // Download and conflict paths are preserved.
  assert.ok(auto.includes('downloadFromDrive(false, { interactive: false })'));
  assert.ok(auto.includes("return 'conflict';"));
});

test('scheduled auto-upload is debounced, gated and non-interactive', () => {
  const sched = section('function scheduleDriveAutoUpload', 'window.scheduleDriveAutoUpload');
  assert.ok(sched.includes('DRIVE_AUTO_UPLOAD_DEBOUNCE_MS'));
  assert.ok(sched.includes('clearTimeout(gDriveAutoUploadTimer)'));
  assert.ok(sched.includes('isDriveAutoSyncEnabled()'));
  assert.ok(sched.includes('isDriveLoggedIn()'));
  assert.ok(sched.includes('hasUnsyncedChanges()'));
  assert.ok(sched.includes('uploadToDrive(false, { interactive: false })'));
  assert.ok(sched.includes('gDriveCheckStale = true;'), 'silent failure stays visible');
  assert.ok(!sched.includes('ensureDriveToken(true)'));
});

test('background upload never shows login UI, modals or per-edit toasts', () => {
  const upload = section('async function uploadToDriveLocked', '/* === ODCZYT === */');
  assert.ok(upload.includes('ensureDriveToken(interactive)'));
  assert.ok(!upload.includes('ensureDriveToken(true)'));
  // Conflict/regression confirmations are manual-only; background aborts.
  assert.ok(upload.includes('if (!interactive) {'));
  assert.ok(upload.includes('if (!interactive) return false;'));
  const modalAt = upload.indexOf('showUploadConflictWarning()');
  const guardAt = upload.indexOf('if (!interactive) {');
  assert.ok(guardAt !== -1 && guardAt < modalAt, 'background guard precedes conflict modal');
  // Every toast in the upload path is interactive-only, except the
  // once-only conflict warning and the manual-cancel notices that sit
  // behind the interactive-only confirmation modals above.
  const toasts = upload.match(/.*showToast\(.*/g) || [];
  const unguarded = toasts.filter(
    (line) =>
      !line.includes('if (interactive)') &&
      !line.includes('driveSyncConflictWarn') &&
      !line.includes('driveUploadCancelled')
  );
  assert.deepStrictEqual(unguarded, []);
});

test('phone fetches new copy while app stays open: focus, pageshow, interval', () => {
  const init = section('function initSync', 'if (document.readyState');
  assert.ok(init.includes("window.addEventListener('focus'"));
  assert.ok(init.includes("window.addEventListener('pageshow'"));
  assert.ok(init.includes("document.addEventListener('visibilitychange'"));
  assert.ok(init.includes("window.addEventListener('online'"));
  assert.ok(init.includes('setInterval('));
  assert.ok(init.includes('DRIVE_AUTO_CHECK_INTERVAL_MS'));
  assert.ok(init.includes("document.visibilityState === 'visible'"));
});
