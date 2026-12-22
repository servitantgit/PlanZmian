'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function load2027() {
  const code = fs.readFileSync(
    path.join(ROOT, 'js', 'schedules', 'gillette', '2027.js'),
    'utf8'
  );
  let captured = null;
  vm.runInNewContext(code, {
    registerYearData(scheduleId, year, data, hours) {
      captured = { scheduleId, year, data, hours };
    },
  });
  return captured;
}

test('2027 fallback registers a complete year', () => {
  const captured = load2027();
  assert.ok(captured, '2027.js must call registerYearData()');
  assert.strictEqual(captured.scheduleId, 'gillette');
  assert.strictEqual(captured.year, 2027);

  for (let month = 1; month <= 12; month++) {
    const days = new Date(Date.UTC(2027, month, 0)).getUTCDate();
    for (const brigade of ['A', 'B', 'C', 'D']) {
      const shifts = captured.data[month][brigade];
      assert.strictEqual(shifts.length, days, `${month}/${brigade} length`);
      assert.ok(
        shifts.every((shift) => ['', 'R', 'P', 'N'].includes(shift)),
        `${month}/${brigade} shift codes`
      );
      assert.strictEqual(typeof captured.hours[month][brigade], 'number');
      assert.ok(captured.hours[month][brigade] > 0);
    }
  }
});

test('2027 fallback is wired into the page and service worker', () => {
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(index.includes('js/schedules/gillette/2027.js'));
  assert.ok(sw.includes('./js/schedules/gillette/2027.js'));
  assert.ok(
    index.indexOf('2027.js') < index.indexOf('js/schedules/remote.js'),
    'static fallback must load before remote schedule'
  );
});
