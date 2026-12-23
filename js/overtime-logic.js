/* ================================================================
   PLAN ZMIAN — Logic module (Overtime)
   Ten plik zawiera czyste funkcje obliczeniowe, bez zależności od DOM/LS.
   
   Requires: js/schedules/_core.js (for shiftHours + buildHolidays)
   ================================================================ */

// In the browser, _core.js is loaded before this file and provides these names
// through the shared classic-script scope. Under Node.js, require the core explicitly.
const overtimeCore =
  typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./schedules/_core.js')
    : null;

/**
 * Categorizes overtime hours into pay rates (+50%, +100%, +200%).
 * @param {number} year
 * @param {number} month - 1-12
 * @param {number} day - 1-31
 * @param {string} shift - 'R', 'P', 'N'
 * @param {string} position - 'przed', 'po', 'weekend', 'added'
 * @param {number} hours
 * @param {object} [options] - { freeDay: boolean } for work added on a
 *   factory-free day (no scheduled shift): +100%, or +200% for the minutes
 *   that actually fall on a state holiday.
 * @returns {object} - { h50, h100, h200 }
 */
function categorizeOvertime(year, month, day, shift, position, hours, options) {
  const numericHours = Number(hours);
  if (!Number.isFinite(numericHours) || numericHours <= 0) {
    return { h50: 0, h100: 0, h200: 0 };
  }
  hours = numericHours;
  if (position !== 'weekend' && !['R', 'P', 'N'].includes(shift)) {
    return { h50: 0, h100: 0, h200: 0 };
  }
  const build = overtimeCore ? overtimeCore.buildHolidays : buildHolidays;
  const isHolidayOn = (y, m, d) => !!build(y)[m + '-' + d];

  // Hours-only work on a day off has no recorded clock time, so the whole
  // entry follows its calendar date: holiday +200%, other free day +100%.
  if (position === 'weekend') {
    return isHolidayOn(year, month, day)
      ? { h50: 0, h100: 0, h200: hours }
      : { h50: 0, h100: hours, h200: 0 };
  }

  const [shStart, shEnd] = (overtimeCore ? overtimeCore.shiftHours : shiftHours)[shift];
  const totalMin = Math.round(hours * 60);
  // Start minute relative to midnight of the shift's calendar date. This
  // keeps przed/po and an added night shift on their actual clock dates
  // when they cross midnight into or out of a holiday.
  let startMin;
  if (position === 'przed') startMin = shStart * 60 - totalMin;
  else if (position === 'added') startMin = shStart * 60;
  else startMin = shEnd * 60;

  const freeDay = !!(options && options.freeDay) || position === 'added';
  const baseMs = Date.UTC(year, month - 1, day);
  const holidayCache = new Map();
  const isHolidayAtMinute = (offsetMin) => {
    const date = new Date(baseMs + offsetMin * 60000);
    const y = date.getUTCFullYear();
    if (!holidayCache.has(y)) holidayCache.set(y, build(y));
    return !!holidayCache.get(y)[date.getUTCMonth() + 1 + '-' + date.getUTCDate()];
  };

  // Count by minutes so fractional hours and the midnight holiday boundary
  // are accurate. Night window: 22:00–06:00.
  let min50 = 0;
  let min100 = 0;
  let min200 = 0;
  for (let i = 0; i < totalMin; i++) {
    const offsetMin = startMin + i;
    if (isHolidayAtMinute(offsetMin)) {
      min200++;
      continue;
    }
    const minuteOfDay = ((offsetMin % 1440) + 1440) % 1440;
    const hourOfDay = Math.floor(minuteOfDay / 60);
    // For 4-brigade 24/7 schedule, Saturday and Sunday are regular workdays.
    // Added work on a factory-free day is +100%; scheduled-shift overtime
    // keeps the day/night distinction (+50% / +100%).
    if (freeDay || hourOfDay >= 22 || hourOfDay < 6) min100++;
    else min50++;
  }
  // Nearest-minute hours so UI never shows float noise (1.333333…).
  const toHours = (min) => Math.round(min) / 60;
  return { h50: toHours(min50), h100: toHours(min100), h200: toHours(min200) };
}

/**
 * Pure monthly summary. Days are supplied by core.js so this stays testable
 * without DOM/localStorage. Work added on a factory-free day is +100%, and
 * the minutes that actually fall on a state holiday are +200% — including
 * an added night shift crossing midnight into or out of the holiday.
 */
function summarizeOvertimeDays(year, month, days) {
  const total = { h50: 0, h100: 0, h200: 0, count: 0 };
  const add = (cat) => {
    total.h50 += cat.h50;
    total.h100 += cat.h100;
    total.h200 += cat.h200;
    total.count++;
  };
  const validHours = (entry, max) => {
    const hours = entry && Number(entry.hours);
    return Number.isFinite(hours) && hours > 0 && hours <= max ? hours : null;
  };

  for (const entry of Array.isArray(days) ? days : []) {
    if (!entry || entry.onVacation) continue;
    const ot = entry.overtimes || {};
    const hasShift = ['R', 'P', 'N'].includes(entry.shift);
    const factoryFree = !['R', 'P', 'N'].includes(entry.factoryShift);

    if (hasShift) {
      for (const position of ['przed', 'po']) {
        const hours = validHours(ot[position], 24);
        if (hours !== null) {
          add(
            categorizeOvertime(year, month, entry.day, entry.shift, position, hours, {
              freeDay: factoryFree,
            })
          );
        }
      }
    }

    const weekendHours = validHours(ot.weekend, 24);
    if (weekendHours !== null && weekendHours >= 0.5) {
      add(categorizeOvertime(year, month, entry.day, null, 'weekend', weekendHours));
      continue;
    }

    if (hasShift && factoryFree) {
      add(categorizeOvertime(year, month, entry.day, entry.shift, 'added', 8));
    }
  }
  return total;
}

/**
 * Calculates start/end time of overtime based on shift and position.
 * @param {string} shift - 'R', 'P', 'N'
 * @param {string} position - 'przed' or 'po'
 * @param {number} hours
 * @returns {object} - { from, to }
 */
function calcOvertimeTime(shift, position, hours) {
  if (!['R', 'P', 'N'].includes(shift) || !Number.isFinite(Number(hours)) || Number(hours) < 0) {
    return { from: 0, to: 0 };
  }
  hours = Number(hours);
  const [start, end] = (overtimeCore ? overtimeCore.shiftHours : shiftHours)[shift];
  let from, to;
  if (position === 'przed') {
    to = start;
    from = start - hours;
    if (from < 0) from += 24;
  } else {
    from = end % 24;
    to = (end + hours) % 24;
  }
  return { from, to };
}

// Node.js export (for tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { categorizeOvertime, calcOvertimeTime, summarizeOvertimeDays };
}
