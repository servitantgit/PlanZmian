/* ================================================================
   Static regression tests for Google Drive token storage in
   js/sync.js.

   Contract: the access token + expiry live in sessionStorage only.
   A legacy localStorage copy is migrated once at load and then
   deleted; both storages are cleared on 401 and on logout. The
   long-lived session marker, e-mail, granted scope and file id
   stay in localStorage so silent refresh keeps working after a
   restart.

   This is a source-level guard: it proves the storage calls in
   js/sync.js follow the contract, not runtime browser behavior.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'sync.js'), 'utf8');

const TOKEN = "'grafik_drive_token'";
const EXPIRY = "'grafik_drive_token_expiry'";

function section(startMarker, endMarker) {
  const start = SRC.indexOf(startMarker);
  assert.notStrictEqual(start, -1, `missing marker: ${startMarker}`);
  const end = SRC.indexOf(endMarker, start);
  assert.notStrictEqual(end, -1, `missing end marker: ${endMarker}`);
  return SRC.slice(start, end);
}

test('token + expiry are never written to localStorage anywhere', () => {
  assert.ok(!SRC.includes(`localStorage.setItem(${TOKEN}`));
  assert.ok(!SRC.includes(`localStorage.setItem(${EXPIRY}`));
});

test('init reads session token and migrates a legacy local copy once', () => {
  const init = section('let gDriveToken', 'function clearStoredDriveToken');
  // Primary source is sessionStorage.
  assert.ok(init.includes(`sessionStorage.getItem(${TOKEN})`));
  assert.ok(init.includes(`sessionStorage.getItem(${EXPIRY})`));
  // Legacy localStorage copy is read (migration) and moved to session.
  assert.ok(init.includes(`localStorage.getItem(${TOKEN})`));
  assert.ok(init.includes(`localStorage.getItem(${EXPIRY})`));
  assert.ok(init.includes(`sessionStorage.setItem(${TOKEN}`));
  assert.ok(init.includes(`sessionStorage.setItem(${EXPIRY}`));
  // Local copies are deleted after migration, unconditionally.
  assert.ok(init.includes(`localStorage.removeItem(${TOKEN})`));
  assert.ok(init.includes(`localStorage.removeItem(${EXPIRY})`));
});

test('clearStoredDriveToken clears both storages', () => {
  const clear = section('function clearStoredDriveToken', 'let gDriveFileId');
  assert.ok(clear.includes(`sessionStorage.removeItem(${TOKEN})`));
  assert.ok(clear.includes(`sessionStorage.removeItem(${EXPIRY})`));
  assert.ok(clear.includes(`localStorage.removeItem(${TOKEN})`));
  assert.ok(clear.includes(`localStorage.removeItem(${EXPIRY})`));
});

test('persistDriveToken writes session only, keeps scope/marker/refresh', () => {
  const persist = section(
    'function persistDriveToken',
    'function scheduleDriveTokenRefresh'
  );
  assert.ok(persist.includes(`sessionStorage.setItem(${TOKEN}`));
  assert.ok(persist.includes(`sessionStorage.setItem(${EXPIRY}`));
  assert.ok(persist.includes(`localStorage.removeItem(${TOKEN})`));
  assert.ok(persist.includes(`localStorage.removeItem(${EXPIRY})`));
  // Granted scope, session marker and refresh scheduling are preserved.
  assert.ok(persist.includes('localStorage.setItem(DRIVE_TOKEN_SCOPE_KEY'));
  assert.ok(persist.includes('markDriveSession();'));
  assert.ok(persist.includes('scheduleDriveTokenRefresh();'));
});

test('hadDriveSession checks the session token, other traces unchanged', () => {
  const had = section('function hadDriveSession', 'function isDriveLoggedIn');
  assert.ok(had.includes(`sessionStorage.getItem(${TOKEN})`));
  assert.ok(!had.includes(`localStorage.getItem(${TOKEN})`));
  // Long-lived traces that drive silent refresh stay as they were.
  assert.ok(had.includes('localStorage.getItem(DRIVE_SESSION_KEY)'));
  assert.ok(had.includes('readDriveSessionCookie()'));
  assert.ok(had.includes('!!driveUserEmail'));
  assert.ok(had.includes('!!gDriveGrantedScope'));
  assert.ok(had.includes("localStorage.getItem('grafik_drive_file_id')"));
});

test('driveFetch 401 clears both storages before silent refresh', () => {
  const fetchFn = section('async function driveFetch', 'async function findDriveFile');
  const clearAt = fetchFn.indexOf('clearStoredDriveToken();');
  const refreshAt = fetchFn.indexOf('trySilentDriveRefresh()');
  assert.notStrictEqual(clearAt, -1, '401 path must clear the stored token');
  assert.notStrictEqual(refreshAt, -1, '401 path must keep silent refresh');
  assert.ok(clearAt < refreshAt, 'clear must happen before silent refresh');
});

test('logout clears both storages and the long-lived traces', () => {
  const logout = section('function performLogoutDrive', '/* === EXPOSE');
  assert.ok(logout.includes('clearStoredDriveToken();'));
  assert.ok(logout.includes("localStorage.removeItem('grafik_drive_file_id')"));
  assert.ok(logout.includes("localStorage.removeItem('grafik_drive_user_email')"));
  assert.ok(logout.includes('localStorage.removeItem(DRIVE_TOKEN_SCOPE_KEY)'));
  assert.ok(logout.includes('clearDriveSessionFlag();'));
});

test('initSync checks the session token, not a local one', () => {
  const init = section('function initSync', 'if (document.readyState');
  assert.ok(init.includes(`sessionStorage.getItem(${TOKEN})`));
  assert.ok(!init.includes(`localStorage.getItem(${TOKEN})`));
});

test('e-mail and granted scope remain in localStorage', () => {
  assert.ok(SRC.includes("localStorage.getItem('grafik_drive_user_email')"));
  assert.ok(SRC.includes('localStorage.getItem(DRIVE_TOKEN_SCOPE_KEY)'));
  const mark = section('function markDriveSession', 'function clearDriveSessionFlag');
  assert.ok(mark.includes("localStorage.setItem(DRIVE_SESSION_KEY, '1')"));
  assert.ok(mark.includes('DRIVE_SESSION_COOKIE'));
});

test('adminApiFetch reads the session token (Publish after token move)', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'js', 'admin-center.js'), 'utf8');
  const start = admin.indexOf('async function adminApiFetch');
  assert.notStrictEqual(start, -1);
  const fn = admin.slice(start, admin.indexOf('function getExpectedRevisionForYear', start));
  assert.ok(fn.includes(`sessionStorage.getItem(${TOKEN})`), 'admin fetch must read session token');
  assert.ok(!fn.includes(`localStorage.getItem(${TOKEN})`), 'local token copy no longer exists');
  assert.ok(fn.includes(`sessionStorage.removeItem(${TOKEN})`), '401 clears session token');
});

test('publish conflict refreshes the revision cache; success clears the draft', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', 'js', 'admin-center.js'), 'utf8');
  const start = admin.indexOf('async function publishFactoryScheduleYear');
  const fn = admin.slice(start, admin.indexOf('async function refreshRemoteScheduleCache', start));
  const conflict = fn.slice(fn.indexOf('resp.status === 409'));
  assert.ok(
    conflict.includes('refreshRemoteScheduleCache()'),
    '409 path must refresh cache so retry uses the new expectedRevision'
  );
  assert.ok(fn.includes('clearFactoryDraftYear(y)'), 'published draft must not overlay a rollback');
});
