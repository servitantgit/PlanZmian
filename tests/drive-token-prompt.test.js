/* ================================================================
   Regression tests for the Google login window appearing during
   background auto-sync (js/sync.js).

   Root causes guarded here:
   - initTokenClient without prompt defaults to 'select_account' in
     GIS, so interactive requests showed the account chooser every
     time, and no login_hint was ever passed.
   - Background refresh used prompt:'', which still opens the GIS
     popup window and may show account selection. Background work
     must use prompt:'none' (no auth/consent screens, error instead)
     and the narrow Drive scope only.
   - Auto-sync download went through ensureDriveToken(true), an
     interactive path, from a background trigger.
   - A failed silent refresh was retried by every visibilitychange /
     menu open / online event, throwing Google windows repeatedly.
   - A silent in-flight request swallowed a user-initiated one.
   - A late GIS callback after logout could resurrect the session.
   - A GIS script that failed to load at startup (offline) poisoned
     every later refresh until reload; e-mail identity attempts were
     burned by plain network failures.

   Source-level guard, like token-storage.test.js: it proves the
   request configuration and call paths in js/sync.js, not live
   Google behavior in a browser.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'sync.js'), 'utf8');

function section(startMarker, endMarker) {
  const start = SRC.indexOf(startMarker);
  assert.notStrictEqual(start, -1, `missing marker: ${startMarker}`);
  const end = SRC.indexOf(endMarker, start);
  assert.notStrictEqual(end, -1, `missing end marker: ${endMarker}`);
  return SRC.slice(start, end);
}

test('token client init pins prompt and login_hint (no select_account default)', () => {
  const init = section('function initGDriveTokenClient', 'function requestDriveAccessToken');
  assert.ok(init.includes("prompt: ''"), 'init must override GIS select_account default');
  assert.ok(init.includes('login_hint: driveUserEmail || undefined'));
  assert.ok(!SRC.includes("prompt: 'select_account'"));
  assert.ok(!SRC.includes("prompt: 'consent'"));
  assert.ok(!SRC.includes("cfg.prompt = ''"), 'old background prompt must be gone');
});

test('background token requests use prompt none, narrow scope, login_hint', () => {
  const req = section('function requestDriveAccessToken', 'async function trySilentDriveRefresh');
  assert.ok(req.includes("prompt: interactive ? '' : 'none'"));
  assert.ok(req.includes('login_hint: driveUserEmail || undefined'));
  // Silent requests never widen scope with identity; interactive may.
  assert.ok(req.includes(': interactive\n        ? getRequestedScope()\n        : DRIVE_SCOPE;'));
});

test('auto-sync check and download stay non-interactive', () => {
  const auto = section('async function handleAutoSyncCheck', 'window.handleAutoSyncCheck');
  assert.ok(auto.includes('ensureDriveToken(false)'));
  assert.ok(auto.includes('downloadFromDrive(false, { interactive: false })'));
  assert.ok(!auto.includes('ensureDriveToken(true)'));
  const download = section('async function downloadFromDrive(', 'const doApply');
  assert.ok(download.includes('ensureDriveToken(interactive)'));
  assert.ok(download.includes('if (interactive) showToast'));
});

test('silent failure cools down background retries; online/user clears it', () => {
  const silent = section('async function trySilentDriveRefresh', 'async function ensureDriveToken');
  assert.ok(silent.includes('DRIVE_SILENT_COOLDOWN_MS'));
  assert.ok(silent.includes('gDriveSilentFailAt'));
  const init = section('function initSync', 'if (document.readyState');
  assert.ok(init.includes("window.addEventListener('online'"));
  assert.ok(init.includes('gDriveSilentFailAt = 0;'));
  // Failure paths record the cooldown; success clears it.
  assert.ok(SRC.includes('if (pending && !pending.interactive) gDriveSilentFailAt = Date.now();'));
  assert.ok(SRC.includes('gDriveSilentFailAt = 0;\n          persistDriveToken'));
});

test('silent in-flight request does not swallow a user-initiated one', () => {
  const req = section('function requestDriveAccessToken', 'async function trySilentDriveRefresh');
  assert.ok(req.includes('gDriveTokenPending'));
  assert.ok(req.includes('pending.interactive'));
  assert.ok(req.includes('requestDriveAccessToken(opts)'), 'interactive retries after silent settles');
  assert.ok(!SRC.includes('_lastInteractive'), 'per-request state, not client state');
});

test('late GIS callback after logout/disable cannot resurrect the session', () => {
  const init = section('function initGDriveTokenClient', 'function requestDriveAccessToken');
  assert.ok(init.includes('pending.generation !== gDriveAuthGeneration'));
  const logout = section('function performLogoutDrive', '/* === EXPOSE');
  assert.ok(logout.includes('gDriveAuthGeneration++;'));
  const toggle = section('function setDriveFeatureEnabled', 'function driveFeatureOn');
  assert.ok(toggle.includes('gDriveAuthGeneration++;'));
});

test('GIS load failure is retryable and silent refresh loads GIS on demand', () => {
  const load = section('function loadGis', 'function initGDriveTokenClient');
  assert.ok(load.includes('gDriveGisLoadPromise'));
  assert.ok(load.includes('gDriveGisLoadPromise = null;'), 'failed load clears cached promise');
  assert.ok(load.includes('resolve(false)'));
  const silent = section('async function trySilentDriveRefresh', 'async function ensureDriveToken');
  assert.ok(silent.includes('await loadGis()'));
});

test('e-mail identity attempts are not burned by network failures', () => {
  const email = section('async function fetchDriveUserEmail', 'function loadGis');
  const catchAt = email.indexOf('} catch (e) {');
  assert.notStrictEqual(catchAt, -1);
  const catchBlock = email.slice(catchAt, email.indexOf('return null;', catchAt));
  assert.ok(!catchBlock.includes('bumpTries();'));
});

test('scheduled refresh and 401 replay stay silent', () => {
  const schedule = section('function scheduleDriveTokenRefresh', 'async function fetchDriveUserEmail');
  assert.ok(schedule.includes('requestDriveAccessToken({ interactive: false })'));
  const fetchFn = section('async function driveFetch', 'async function findDriveFile');
  assert.ok(fetchFn.includes('trySilentDriveRefresh()'));
  assert.ok(!fetchFn.includes('interactive: true'));
});
