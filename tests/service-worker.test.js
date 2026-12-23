/* ================================================================
   Service worker install contract: the app shell precaches
   atomically. If any JS/CSS/HTML asset fails, install rejects and
   skipWaiting is never called, so the previous worker and its
   complete cache keep serving offline instead of being deleted by
   activate over a partial cache. Icons are best-effort.
   Loads the real sw.js in a VM with stub caches/self.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadWorker(failAssets) {
  const listeners = {};
  const state = { skipWaiting: false, addedAll: null, added: [] };
  const cache = {
    addAll: async (assets) => {
      state.addedAll = assets.slice();
      const bad = assets.find((a) => failAssets.includes(a));
      if (bad) throw new Error('precache failed: ' + bad);
    },
    add: async (asset) => {
      state.added.push(asset);
      if (failAssets.includes(asset)) throw new Error('precache failed: ' + asset);
    },
    put: async () => {},
  };
  const self = {
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    skipWaiting: () => {
      state.skipWaiting = true;
    },
    clients: { claim: async () => {} },
    registration: { showNotification: async () => {}, unregister: async () => {} },
  };
  const ctx = {
    console,
    self,
    caches: {
      open: async () => cache,
      keys: async () => [],
      delete: async () => true,
      match: async () => undefined,
    },
    clients: { matchAll: async () => [] },
    URL,
    Response,
    fetch: async () => new Response(null, { status: 504 }),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), ctx, {
    filename: 'sw.js',
  });
  async function install() {
    let waited;
    listeners.install({
      waitUntil: (p) => {
        waited = p;
      },
    });
    await waited;
  }
  return { state, install };
}

test('install precaches the whole shell incl. duration.js, then skipWaiting', async () => {
  const worker = loadWorker([]);
  await worker.install();
  assert.ok(worker.state.addedAll.includes('./index.html'));
  assert.ok(worker.state.addedAll.includes('./js/duration.js'));
  assert.ok(worker.state.addedAll.includes('./js/core.js'));
  assert.ok(worker.state.addedAll.includes('./js/sync.js'));
  assert.ok(worker.state.addedAll.every((a) => !a.startsWith('./icons/')));
  assert.strictEqual(worker.state.skipWaiting, true);
});

test('install rejects when a shell asset fails; old worker keeps serving', async () => {
  const worker = loadWorker(['./js/core.js']);
  await assert.rejects(worker.install(), /precache failed/);
  assert.strictEqual(worker.state.skipWaiting, false);
});

test('install still succeeds when only an icon fails', async () => {
  const worker = loadWorker(['./icons/icon-512.png']);
  await worker.install();
  assert.strictEqual(worker.state.skipWaiting, true);
});
