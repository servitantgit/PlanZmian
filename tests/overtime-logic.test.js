/* ================================================================
   Tests for js/overtime-logic.js

   Covers pure functions:
   - categorizeOvertime(year, month, day, shift, position, hours)
     → { h50, h100, h200 } — hours by pay rate
   - calcOvertimeTime(shift, position, hours)
     → { from, to } — start/end hours

   Rules being tested (as of current code):
   - Holiday work → +200% always
   - Sunday overtime → +100% always
   - Weekend OT type → +100% always
   - Day hours (06:00-22:00) → +50%
   - Night hours (22:00-06:00) → +100%

   Note: Business rules may need adjustment per Polish/Ukrainian
   labor law. Tests reflect CURRENT code behavior, not "correct" rates.
   Update tests when categorizeOvertime logic changes.
   ================================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { categorizeOvertime, calcOvertimeTime } = require('../js/overtime-logic.js');

// ============================================================
// categorizeOvertime — Regular workday OT (przed)
// ============================================================

test('categorizeOvertime: przed on regular workday R shift, pre-dawn night hours', () => {
  // R shift = 06:00-14:00. OT przed 2h = 04:00-06:00.
  // Night window per code: h >= 22 || h < 6 → 04:00 and 05:00 are night hours.
  // Wednesday (regular workday), no holiday
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 2);
  assert.deepStrictEqual(result, { h50: 0, h100: 2, h200: 0 });
});

test('categorizeOvertime: przed on regular workday R shift, night hours only', () => {
  // R shift = 06:00-14:00. OT przed 4h = 02:00-06:00 (all night hours)
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 4);
  assert.deepStrictEqual(result, { h50: 0, h100: 4, h200: 0 });
});

test('categorizeOvertime: przed on regular workday R shift, mixed hours', () => {
  // R shift = 06:00-14:00. OT przed 3h = 03:00-06:00 (all night hours)
  // 03-04, 04-05, 05-06 — all before 06:00 = night
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 3);
  assert.deepStrictEqual(result, { h50: 0, h100: 3, h200: 0 });
});

// ============================================================
// categorizeOvertime — Regular workday OT (po)
// ============================================================

test('categorizeOvertime: po on regular workday R shift, day hours', () => {
  // R shift = 06:00-14:00. OT po 2h = 14:00-16:00 (all day hours)
  const result = categorizeOvertime(2026, 3, 4, 'R', 'po', 2);
  assert.deepStrictEqual(result, { h50: 2, h100: 0, h200: 0 });
});

test('categorizeOvertime: po on regular workday P shift, mixed day/night', () => {
  // P shift = 14:00-22:00. OT po 3h = 22:00-01:00
  // 22-23, 23-00, 00-01 = all night hours
  const result = categorizeOvertime(2026, 3, 4, 'P', 'po', 3);
  assert.deepStrictEqual(result, { h50: 0, h100: 3, h200: 0 });
});

test('categorizeOvertime: po on N shift crosses to next day', () => {
  // N shift = 22:00-06:00 (next day). OT po 2h = 06:00-08:00 (day hours)
  const result = categorizeOvertime(2026, 3, 4, 'N', 'po', 2);
  assert.deepStrictEqual(result, { h50: 2, h100: 0, h200: 0 });
});

// ============================================================
// categorizeOvertime — Holidays (always +200%)
// ============================================================

test('categorizeOvertime: holiday work → all hours +200% (przed)', () => {
  // 1 May 2026 = Święto Pracy (Polish holiday)
  const result = categorizeOvertime(2026, 5, 1, 'R', 'przed', 3);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 3 });
});

test('categorizeOvertime: holiday work → all hours +200% (po)', () => {
  // 25 December 2026 = Boże Narodzenie
  const result = categorizeOvertime(2026, 12, 25, 'R', 'po', 5);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 5 });
});

test('categorizeOvertime: holiday weekend type → still +200%', () => {
  // 1 November 2026 = Wszystkich Świętych. Weekend OT type
  const result = categorizeOvertime(2026, 11, 1, null, 'weekend', 8);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 8 });
});

// ============================================================
// categorizeOvertime — Sunday special rules
// ============================================================

test('categorizeOvertime: Sunday przed → normal day rate (4-brigade)', () => {
  // 4 January 2026 = Sunday (not holiday). R shift, OT przed 2h.
  // R = 06:00-14:00, so OT przed 2h = 04:00-06:00 (pre-dawn = night hours)
  // For 4-brigade schedule, Sunday is a regular workday → night hours = +100%
  const result = categorizeOvertime(2026, 1, 4, 'R', 'przed', 2);
  assert.deepStrictEqual(result, { h50: 0, h100: 2, h200: 0 });
});

test('categorizeOvertime: Sunday weekend type → +100%', () => {
  // Any Sunday, weekend OT
  const result = categorizeOvertime(2026, 1, 4, null, 'weekend', 8);
  assert.deepStrictEqual(result, { h50: 0, h100: 8, h200: 0 });
});

// ============================================================
// categorizeOvertime — Weekend type (non-Sunday)
// ============================================================

test('categorizeOvertime: Saturday weekend type → +100%', () => {
  // 3 January 2026 = Saturday (not holiday). Weekend OT
  const result = categorizeOvertime(2026, 1, 3, null, 'weekend', 8);
  assert.deepStrictEqual(result, { h50: 0, h100: 8, h200: 0 });
});

test('categorizeOvertime: Sunday po day hours → +50% (4-brigade regular workday)', () => {
  // 4 January 2026 = Sunday. R shift 06-14, OT po 2h = 14:00-16:00 (day)
  const result = categorizeOvertime(2026, 1, 4, 'R', 'po', 2);
  assert.deepStrictEqual(result, { h50: 2, h100: 0, h200: 0 });
});

test('categorizeOvertime: Saturday po day hours → +50% (4-brigade regular workday)', () => {
  // 3 January 2026 = Saturday. R shift 06-14, OT po 2h = 14:00-16:00 (day)
  const result = categorizeOvertime(2026, 1, 3, 'R', 'po', 2);
  assert.deepStrictEqual(result, { h50: 2, h100: 0, h200: 0 });
});

test('categorizeOvertime: Sunday night OT → +100% (regular night rate)', () => {
  // Sunday, P shift 14-22, OT po 2h = 22:00-24:00 (all night)
  const result = categorizeOvertime(2026, 1, 4, 'P', 'po', 2);
  assert.deepStrictEqual(result, { h50: 0, h100: 2, h200: 0 });
});

// ============================================================
// categorizeOvertime — Edge cases
// ============================================================

test('categorizeOvertime: 0 hours returns all zeros', () => {
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 0);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 0 });
});

test('categorizeOvertime: 1 hour minimum', () => {
  const result = categorizeOvertime(2026, 3, 4, 'R', 'po', 1);
  assert.deepStrictEqual(result, { h50: 1, h100: 0, h200: 0 });
});

// ============================================================
// calcOvertimeTime — Start/end hour calculation
// ============================================================

test('calcOvertimeTime: przed R shift 2h → 04:00-06:00', () => {
  const result = calcOvertimeTime('R', 'przed', 2);
  assert.deepStrictEqual(result, { from: 4, to: 6 });
});

test('calcOvertimeTime: przed R shift 8h → crosses midnight backwards', () => {
  // 06:00 - 8h = -2 → 22:00 previous day
  const result = calcOvertimeTime('R', 'przed', 8);
  assert.deepStrictEqual(result, { from: 22, to: 6 });
});

test('calcOvertimeTime: po R shift 2h → 14:00-16:00', () => {
  const result = calcOvertimeTime('R', 'po', 2);
  assert.deepStrictEqual(result, { from: 14, to: 16 });
});

test('calcOvertimeTime: po P shift 3h → 22:00-01:00 (crosses midnight)', () => {
  const result = calcOvertimeTime('P', 'po', 3);
  assert.deepStrictEqual(result, { from: 22, to: 1 });
});

test('calcOvertimeTime: po N shift 2h → 06:00-08:00', () => {
  // N ends at 30 (= 06:00 next day). +2h = 08:00
  const result = calcOvertimeTime('N', 'po', 2);
  assert.deepStrictEqual(result, { from: 6, to: 8 });
});

test('calcOvertimeTime: przed N shift 2h → 20:00-22:00', () => {
  // N starts at 22:00. -2h = 20:00
  const result = calcOvertimeTime('N', 'przed', 2);
  assert.deepStrictEqual(result, { from: 20, to: 22 });
});

// ============================================================
// Regression protection
// ============================================================

test('categorizeOvertime: returns object with exact keys h50/h100/h200', () => {
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 2);
  const keys = Object.keys(result).sort();
  assert.deepStrictEqual(keys, ['h100', 'h200', 'h50']);
});

test('categorizeOvertime: all values are non-negative numbers', () => {
  const result = categorizeOvertime(2026, 3, 4, 'R', 'przed', 3);
  assert.ok(typeof result.h50 === 'number' && result.h50 >= 0);
  assert.ok(typeof result.h100 === 'number' && result.h100 >= 0);
  assert.ok(typeof result.h200 === 'number' && result.h200 >= 0);
});

test('categorizeOvertime: total hours equals input', () => {
  // Sum of h50+h100+h200 should equal input hours
  const testCases = [
    { y: 2026, m: 3, d: 4, s: 'R', pos: 'przed', h: 2 },
    { y: 2026, m: 3, d: 4, s: 'P', pos: 'po', h: 3 },
    { y: 2026, m: 5, d: 1, s: 'R', pos: 'po', h: 5 }, // holiday
    { y: 2026, m: 1, d: 4, s: 'R', pos: 'przed', h: 2 }, // sunday
  ];

  for (const tc of testCases) {
    const result = categorizeOvertime(tc.y, tc.m, tc.d, tc.s, tc.pos, tc.h);
    const total = result.h50 + result.h100 + result.h200;
    assert.strictEqual(total, tc.h,
      `Total ${total} !== input ${tc.h} for ${JSON.stringify(tc)}`);
  }
});


// ============================================================
// Weekend position — Sub-task 4a coverage
// (Weekend Hours feature: recording N hours on any factory-free day)
// ============================================================

test('categorizeOvertime: weekend on Wednesday (weekday day-off) → +100%', () => {
  // 4 March 2026 = Wednesday, not holiday. Real use case from Sub-task 2b-fix:
  // brigade has 'W' (free) by factory, user worked 5 hours as overtime.
  const result = categorizeOvertime(2026, 3, 4, null, 'weekend', 5);
  assert.deepStrictEqual(result, { h50: 0, h100: 5, h200: 0 });
});

test('categorizeOvertime: weekend on Thursday (weekday day-off) → +100%', () => {
  // 5 March 2026 = Thursday. Another weekday day-off scenario.
  const result = categorizeOvertime(2026, 3, 5, null, 'weekend', 3.5);
  assert.deepStrictEqual(result, { h50: 0, h100: 3.5, h200: 0 });
});

test('categorizeOvertime: weekend 0.5 hours minimum → +100%', () => {
  // Edge case: minimum allowed hours (0.5) — used as UI input min value.
  const result = categorizeOvertime(2026, 1, 3, null, 'weekend', 0.5);
  assert.deepStrictEqual(result, { h50: 0, h100: 0.5, h200: 0 });
});

test('categorizeOvertime: weekend full 8h shift on holiday → +200%', () => {
  // Full-day work on holiday — same rate as adding R shift + weekend type.
  const result = categorizeOvertime(2026, 5, 1, null, 'weekend', 8);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 8 });
});

test('categorizeOvertime: weekend hours parameter accepts null shift', () => {
  // Weekend branch must NOT dereference shiftHours[shift] — shift is null.
  // This is why Sub-task 2b/3 could pass shift=null in categorizeOvertime calls.
  const runs = () => categorizeOvertime(2026, 1, 4, null, 'weekend', 5);
  assert.doesNotThrow(runs, 'weekend branch must not read shiftHours[null]');
});

test('categorizeOvertime: weekend total hours preserved (sum == input)', () => {
  // Regression: for any weekend hours input, h50+h100+h200 must equal input.
  const testCases = [
    { y: 2026, m: 1, d: 3, h: 5 },     // Saturday
    { y: 2026, m: 1, d: 4, h: 8 },     // Sunday
    { y: 2026, m: 5, d: 1, h: 12 },    // Holiday
    { y: 2026, m: 3, d: 4, h: 6.5 },   // Wednesday day-off
    { y: 2026, m: 11, d: 1, h: 0.5 },  // All Saints (edge)
  ];
  for (const tc of testCases) {
    const r = categorizeOvertime(tc.y, tc.m, tc.d, null, 'weekend', tc.h);
    const total = r.h50 + r.h100 + r.h200;
    assert.strictEqual(total, tc.h,
      `Total ${total} !== input ${tc.h} for weekend on ${tc.y}-${tc.m}-${tc.d}`);
  }
});

test('categorizeOvertime: weekend on holiday takes precedence over Sunday', () => {
  // Sanity: 1 January 2026 = Thursday + New Year holiday. Holiday rule wins → +200%.
  // (Not Sunday-vs-holiday collision, but verifies holiday branch executes first.)
  const result = categorizeOvertime(2026, 1, 1, null, 'weekend', 4);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 4 });
});

// ============================================================
// Additional edge / boundary cases
// ============================================================

test('categorizeOvertime: Easter Monday 2026 is holiday (+200%)', () => {
  // Easter 2026 = April 5, Monday = April 6
  const result = categorizeOvertime(2026, 4, 6, 'R', 'po', 4);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 4 });
});

test('categorizeOvertime: Corpus Christi 2026 is holiday (+200%)', () => {
  // Easter + 60 days: April 5 + 60 = June 4, 2026
  const result = categorizeOvertime(2026, 6, 4, 'P', 'przed', 2);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 2 });
});

test('categorizeOvertime: P shift przed 2h is still day hours (12:00-14:00)', () => {
  // P = 14:00-22:00, przed 2h = 12:00-14:00 → day → +50%
  const result = categorizeOvertime(2026, 3, 4, 'P', 'przed', 2);
  assert.deepStrictEqual(result, { h50: 2, h100: 0, h200: 0 });
});

test('categorizeOvertime: R po crossing into night boundary at 22:00', () => {
  // R ends 14:00; po 8h = 14:00-22:00 — all day hours (22 not included as start of night in loop?
  // loop: curHour = 14; hours 0..7 → 14,15,16,17,18,19,20,21 — all day
  const result = categorizeOvertime(2026, 3, 4, 'R', 'po', 8);
  assert.deepStrictEqual(result, { h50: 8, h100: 0, h200: 0 });
});

test('categorizeOvertime: R po 9h includes first night hour at 22:00', () => {
  // hours 0..8 → 14..22 inclusive as start hours → 22 is night
  const result = categorizeOvertime(2026, 3, 4, 'R', 'po', 9);
  assert.deepStrictEqual(result, { h50: 8, h100: 1, h200: 0 });
});

test('calcOvertimeTime: przed P shift 2h → 12:00-14:00', () => {
  assert.deepStrictEqual(calcOvertimeTime('P', 'przed', 2), { from: 12, to: 14 });
});

test('calcOvertimeTime: 0 hours przed keeps from===to at shift start', () => {
  assert.deepStrictEqual(calcOvertimeTime('R', 'przed', 0), { from: 6, to: 6 });
});

test('calcOvertimeTime: 0 hours po keeps from===to at shift end (R end 14)', () => {
  assert.deepStrictEqual(calcOvertimeTime('R', 'po', 0), { from: 14, to: 14 });
});

// ============================================================
// Fractional hours (0.5 step) — minute-accurate categorization
// ============================================================

test('categorizeOvertime: fractional 0.5h po on R (day)', () => {
  // R ends 14:00; po 0.5h = 14:00-14:30 → all day
  const result = categorizeOvertime(2026, 3, 4, 'R', 'po', 0.5);
  assert.deepStrictEqual(result, { h50: 0.5, h100: 0, h200: 0 });
});

test('categorizeOvertime: fractional 1.5h po on P crossing night', () => {
  // P ends 22:00; po 1.5h = 22:00-23:30 → all night
  const result = categorizeOvertime(2026, 3, 4, 'P', 'po', 1.5);
  assert.deepStrictEqual(result, { h50: 0, h100: 1.5, h200: 0 });
});

test('categorizeOvertime: fractional 4.8h weekend holiday → +200%', () => {
  const result = categorizeOvertime(2026, 5, 1, null, 'weekend', 4.8);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 4.8 });
});

test('calcOvertimeTime: fractional po 0.5 on R', () => {
  assert.deepStrictEqual(calcOvertimeTime('R', 'po', 0.5), { from: 14, to: 14.5 });
});

test('calcOvertimeTime: fractional przed 1.5 on R', () => {
  // R start 6; przed 1.5 → from 4.5 to 6
  assert.deepStrictEqual(calcOvertimeTime('R', 'przed', 1.5), { from: 4.5, to: 6 });
});

// formatDurationHours / formatTimeRange (from _core)
const {
  formatDurationHours,
  formatTimeRange,
  formatClockTime,
} = require('../js/duration.js');

test('formatDurationHours: whole hours', () => {
  assert.strictEqual(formatDurationHours(4), '4h');
  assert.strictEqual(formatDurationHours(0), '0h');
});

test('formatDurationHours: hours + minutes (4.8 → 4h 48m)', () => {
  assert.strictEqual(formatDurationHours(4.8), '4h 48m');
  assert.strictEqual(formatDurationHours(4 + 40 / 60), '4h 40m');
  assert.strictEqual(formatDurationHours(0.5), '30m');
});

test('formatDurationHours: custom units (uk style)', () => {
  assert.strictEqual(
    formatDurationHours(4.8, { hoursUnit: 'год', minutesUnit: 'хв' }),
    '4год 48хв'
  );
});

test('formatClockTime / formatTimeRange: fractional', () => {
  assert.strictEqual(formatClockTime(14.5), '14:30');
  assert.strictEqual(formatClockTime(4.8), '04:48');
  assert.strictEqual(formatTimeRange(14, 14.5), '14:00–14:30');
  assert.strictEqual(formatTimeRange(4.5, 6), '04:30–06:00');
});

const { decimalHoursToParts, partsToDecimalHours } = require('../js/duration.js');

test('decimalHoursToParts / partsToDecimalHours round-trip', () => {
  assert.deepStrictEqual(decimalHoursToParts(4.8), { hours: 4, minutes: 48 });
  assert.deepStrictEqual(decimalHoursToParts(4 + 40 / 60), { hours: 4, minutes: 40 });
  assert.deepStrictEqual(decimalHoursToParts(0.5), { hours: 0, minutes: 30 });
  assert.strictEqual(partsToDecimalHours(4, 41), 4 + 41 / 60);
  assert.strictEqual(partsToDecimalHours(0, 30), 0.5);
  assert.strictEqual(partsToDecimalHours(4, 48), 4.8);
  // clamp minutes
  assert.strictEqual(partsToDecimalHours(1, 99), 1 + 59 / 60);
});

// ============================================================
// Audit 2026-12-23: summary consistency and invalid data
// ============================================================

const { summarizeOvertimeDays } = require('../js/overtime-logic.js');

test('categorizeOvertime: Christmas Eve is a holiday from 2025, not before', () => {
  assert.deepStrictEqual(categorizeOvertime(2026, 12, 24, null, 'weekend', 8), {
    h50: 0,
    h100: 0,
    h200: 8,
  });
  assert.deepStrictEqual(categorizeOvertime(2024, 12, 24, null, 'weekend', 8), {
    h50: 0,
    h100: 8,
    h200: 0,
  });
});

test('categorizeOvertime: invalid hours or missing shift never crash or go negative', () => {
  assert.deepStrictEqual(categorizeOvertime(2026, 5, 1, 'R', 'po', -2), {
    h50: 0,
    h100: 0,
    h200: 0,
  });
  assert.deepStrictEqual(categorizeOvertime(2026, 3, 4, '', 'po', 2), {
    h50: 0,
    h100: 0,
    h200: 0,
  });
  assert.deepStrictEqual(categorizeOvertime(2026, 3, 4, 'R', 'po', NaN), {
    h50: 0,
    h100: 0,
    h200: 0,
  });
});

test('summarizeOvertimeDays: added Saturday shift equals 8 weekend hours', () => {
  const added = summarizeOvertimeDays(2026, 1, [
    { day: 3, shift: 'R', factoryShift: '', onVacation: false, overtimes: {} },
  ]);
  const hoursOnly = summarizeOvertimeDays(2026, 1, [
    {
      day: 3,
      shift: '',
      factoryShift: '',
      onVacation: false,
      overtimes: { weekend: { hours: 8 } },
    },
  ]);
  assert.deepStrictEqual(added, { h50: 0, h100: 8, h200: 0, count: 1 });
  assert.deepStrictEqual(added, hoursOnly);
});

test('summarizeOvertimeDays: added weekday day-off shift is +100%, holiday +200%', () => {
  assert.deepStrictEqual(
    summarizeOvertimeDays(2026, 3, [
      { day: 4, shift: 'P', factoryShift: 'W', onVacation: false, overtimes: {} },
    ]),
    { h50: 0, h100: 8, h200: 0, count: 1 }
  );
  assert.deepStrictEqual(
    summarizeOvertimeDays(2026, 12, [
      { day: 24, shift: 'R', factoryShift: '', onVacation: false, overtimes: {} },
    ]),
    { h50: 0, h100: 0, h200: 8, count: 1 }
  );
});

test('summarizeOvertimeDays: vacation and stale przed/po without shift are excluded', () => {
  const result = summarizeOvertimeDays(2026, 3, [
    {
      day: 4,
      shift: 'R',
      factoryShift: 'R',
      onVacation: true,
      overtimes: { przed: { hours: 2 }, weekend: { hours: 8 } },
    },
    {
      day: 5,
      shift: '',
      factoryShift: '',
      onVacation: false,
      overtimes: { po: { hours: 2 } },
    },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 0, count: 0 });
});

test('summarizeOvertimeDays: weekend hours prevent added-shift double count', () => {
  const result = summarizeOvertimeDays(2026, 1, [
    {
      day: 4,
      shift: 'R',
      factoryShift: '',
      onVacation: false,
      overtimes: { weekend: { hours: 5 } },
    },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 5, h200: 0, count: 1 });
});

test('summarizeOvertimeDays: corrupt hours are ignored', () => {
  const result = summarizeOvertimeDays(2026, 3, [
    {
      day: 4,
      shift: 'R',
      factoryShift: 'R',
      onVacation: false,
      overtimes: {
        przed: { hours: -2 },
        po: { hours: 'x' },
        weekend: { hours: 99 },
      },
    },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 0, count: 0 });
});

// ============================================================
// Confirmed plant rule 2026-12-23: free day +100%, state
// holiday +200%, split by actual clock minutes at midnight.
// 11 November is a Polish state holiday.
// ============================================================

test('summarizeOvertimeDays: added night shift starting on holiday splits at midnight', () => {
  // 11 Nov 22:00-24:00 holiday +200%; 12 Nov 00:00-06:00 free day +100%.
  const result = summarizeOvertimeDays(2026, 11, [
    { day: 11, shift: 'N', factoryShift: '', onVacation: false, overtimes: {} },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 6, h200: 2, count: 1 });
});

test('summarizeOvertimeDays: added night shift crossing into holiday splits at midnight', () => {
  // 10 Nov 22:00-24:00 free day +100%; 11 Nov 00:00-06:00 holiday +200%.
  const result = summarizeOvertimeDays(2026, 11, [
    { day: 10, shift: 'N', factoryShift: '', onVacation: false, overtimes: {} },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 2, h200: 6, count: 1 });
});

test('summarizeOvertimeDays: added day shift on holiday is all +200%', () => {
  const result = summarizeOvertimeDays(2026, 11, [
    { day: 11, shift: 'R', factoryShift: '', onVacation: false, overtimes: {} },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 0, h200: 8, count: 1 });
});

test('summarizeOvertimeDays: przed/po around an added free-day shift are +100%', () => {
  // Added R shift 06:00-14:00 plus 2h po (14:00-16:00) on a free day:
  // daytime hours, but free-day work, so +100% rather than +50%.
  const result = summarizeOvertimeDays(2026, 3, [
    {
      day: 4,
      shift: 'R',
      factoryShift: '',
      onVacation: false,
      overtimes: { po: { hours: 2 } },
    },
  ]);
  assert.deepStrictEqual(result, { h50: 0, h100: 10, h200: 0, count: 2 });
});

test('categorizeOvertime: po crossing out of a holiday splits at midnight', () => {
  // P shift on 11 Nov ends 22:00; po 4h = 22:00-02:00.
  // 22:00-24:00 holiday +200%; 00:00-02:00 night +100%.
  assert.deepStrictEqual(categorizeOvertime(2026, 11, 11, 'P', 'po', 4), {
    h50: 0,
    h100: 2,
    h200: 2,
  });
});

test('categorizeOvertime: po after night shift into a holiday morning is +200%', () => {
  // N shift starting 10 Nov ends 11 Nov 06:00; po 2h falls on the holiday.
  assert.deepStrictEqual(categorizeOvertime(2026, 11, 10, 'N', 'po', 2), {
    h50: 0,
    h100: 0,
    h200: 2,
  });
});

test('categorizeOvertime: przed on the morning after a holiday is not +200%', () => {
  // R shift 12 Nov, przed 2h = 04:00-06:00, ordinary night +100%.
  assert.deepStrictEqual(categorizeOvertime(2026, 11, 12, 'R', 'przed', 2), {
    h50: 0,
    h100: 2,
    h200: 0,
  });
});
