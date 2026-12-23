/* ================================================================
   PLAN ZMIAN — SYNC TRACKING MODULE
   
   PRIVATE MODULE — tracks user's local sync state
   NEVER commit personal data to git — this module only manages
   timestamps in localStorage.
   
   Purpose:
   - Track when user last modified data (any save operation)
   - Track when user last successfully synced to Google Drive
   - Detect unsynced changes (modified > lastSync)
   - Prevent data loss when logging out with pending changes
   ================================================================ */

const SYNC_META_KEY = 'gillette_sync_meta';

function normalizeSyncShift(value) {
  return value === null || value === undefined ? '' : String(value);
}

function countShiftArrayDifferences(first, second) {
  const firstDays = Array.isArray(first) ? first : [];
  const secondDays = Array.isArray(second) ? second : [];
  const sharedLength = Math.min(firstDays.length, secondDays.length);
  let differences = Math.abs(firstDays.length - secondDays.length);

  for (let index = 0; index < sharedLength; index++) {
    if (
      normalizeSyncShift(firstDays[index]) !==
      normalizeSyncShift(secondDays[index])
    ) {
      differences++;
    }
  }

  return differences;
}

function buildLegacyFactoryReference(year, month, brigade, currentDays) {
  const legacyDays = Array.isArray(currentDays) ? currentDays.slice() : [];
  const key = `${year}-${month}-${brigade}`;

  if (key === '2026-2-B') {
    legacyDays.splice(9, 1);
  } else if (key === '2026-4-A') {
    legacyDays.splice(8, 1);
    legacyDays.push('');
  } else if (key === '2026-10-A') {
    legacyDays.splice(10, 1);
    if (legacyDays.length > 0) {
      legacyDays[legacyDays.length - 1] = '';
    }
  } else if (key === '2026-12-C') {
    legacyDays.splice(30, 1);
  }

  return legacyDays;
}

function selectPersonalScheduleReference(
  year,
  month,
  brigade,
  customDays,
  currentFactoryDays,
  allowLegacyReference
) {
  const currentDays = Array.isArray(currentFactoryDays)
    ? currentFactoryDays
    : [];

  if (!allowLegacyReference) return currentDays;

  const legacyDays = buildLegacyFactoryReference(
    year,
    month,
    brigade,
    currentDays
  );

  const currentDifferenceCount = countShiftArrayDifferences(
    customDays,
    currentDays
  );
  const legacyDifferenceCount = countShiftArrayDifferences(
    customDays,
    legacyDays
  );

  return legacyDifferenceCount < currentDifferenceCount
    ? legacyDays
    : currentDays;
}

function buildPersonalScheduleOverrides(
  customData,
  factoryData,
  allowLegacyReference
) {
  const overrides = {};
  const custom = customData && typeof customData === 'object' ? customData : {};
  const factory = factoryData && typeof factoryData === 'object' ? factoryData : {};

  Object.keys(custom).forEach((year) => {
    const customYear = custom[year];
    if (!customYear || typeof customYear !== 'object') return;

    Object.keys(customYear).forEach((month) => {
      const customMonth = customYear[month];
      if (!customMonth || typeof customMonth !== 'object') return;

      Object.keys(customMonth).forEach((brigade) => {
        const customDays = customMonth[brigade];
        if (!Array.isArray(customDays)) return;

        const factoryDays =
          factory[year] &&
          factory[year][month] &&
          Array.isArray(factory[year][month][brigade])
            ? factory[year][month][brigade]
            : [];

        const referenceDays = selectPersonalScheduleReference(
          year,
          month,
          brigade,
          customDays,
          factoryDays,
          allowLegacyReference === true
        );

        customDays.forEach((value, index) => {
          const customShift = normalizeSyncShift(value);
          const referenceShift = normalizeSyncShift(referenceDays[index]);

          if (customShift !== referenceShift) {
            overrides[`${year}-${month}-${brigade}-${index + 1}`] = customShift;
          }
        });
      });
    });
  });

  return overrides;
}

function normalizeShiftOverrides(overrides) {
  const normalized = {};

  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    return normalized;
  }

  Object.keys(overrides)
    .sort()
    .forEach((key) => {
      if (!/^\d{4}-\d{1,2}-[ABCD]-\d{1,2}$/.test(key)) return;

      const value = overrides[key];
      if (value !== '' && value !== 'R' && value !== 'P' && value !== 'N') {
        return;
      }

      normalized[key] = value;
    });

  return normalized;
}

function getPersonalShiftOverrides(payload) {
  const source = payload && typeof payload === 'object' ? payload : null;

  if (
    source &&
    Object.prototype.hasOwnProperty.call(source, 'shiftOverrides')
  ) {
    return normalizeShiftOverrides(source.shiftOverrides);
  }

  const customData = source
    ? source.customSchedule || {}
    : typeof customSchedule !== 'undefined'
      ? customSchedule
      : {};

  const embeddedFactoryIsAvailable = !!(
    source &&
    source.factorySchedule &&
    typeof source.factorySchedule === 'object'
  );

  const referenceFactory = embeddedFactoryIsAvailable
    ? source.factorySchedule
    : typeof factorySchedule !== 'undefined'
      ? factorySchedule
      : {};

  return normalizeShiftOverrides(
    buildPersonalScheduleOverrides(
      customData,
      referenceFactory,
      !embeddedFactoryIsAvailable
    )
  );
}

function createScheduleYearFromFactory(year, sourceFactory) {
  const result = {};
  const factoryYear =
    sourceFactory &&
    sourceFactory[year] &&
    typeof sourceFactory[year] === 'object'
      ? sourceFactory[year]
      : {};

  for (let month = 1; month <= 12; month++) {
    const daysInMonth = new Date(Number(year), month, 0).getDate();
    result[month] = {};

    ['A', 'B', 'C', 'D'].forEach((brigade) => {
      const factoryDays =
        factoryYear[month] && Array.isArray(factoryYear[month][brigade])
          ? factoryYear[month][brigade]
          : [];

      result[month][brigade] = new Array(daysInMonth)
        .fill('')
        .map((unused, index) => normalizeSyncShift(factoryDays[index]));
    });
  }

  return result;
}

function buildCustomScheduleFromShiftOverrides(overrides, sourceFactory) {
  const normalized = normalizeShiftOverrides(overrides);
  const factory =
    sourceFactory && typeof sourceFactory === 'object' ? sourceFactory : {};
  const result = {};

  Object.keys(normalized).forEach((key) => {
    const match = key.match(/^(\d{4})-(\d{1,2})-([ABCD])-(\d{1,2})$/);
    if (!match) return;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const brigade = match[3];
    const day = Number(match[4]);

    if (month < 1 || month > 12) return;
    if (day < 1 || day > new Date(year, month, 0).getDate()) return;

    if (!result[year]) {
      result[year] = createScheduleYearFromFactory(year, factory);
    }

    result[year][month][brigade][day - 1] = normalized[key];
  });

  return result;
}

function buildFactoryDraftOverrides(draftData, factoryData) {
  const overrides = {};
  const drafts = draftData && typeof draftData === 'object' ? draftData : {};
  const factory = factoryData && typeof factoryData === 'object' ? factoryData : {};

  Object.keys(drafts).forEach((year) => {
    const draftYear = drafts[year];
    if (!draftYear || typeof draftYear !== 'object') return;

    Object.keys(draftYear).forEach((month) => {
      const draftMonth = draftYear[month];
      if (!draftMonth || typeof draftMonth !== 'object') return;

      Object.keys(draftMonth).forEach((brigade) => {
        const draftDays = draftMonth[brigade];
        if (!Array.isArray(draftDays)) return;

        const factoryDays =
          factory[year] &&
          factory[year][month] &&
          Array.isArray(factory[year][month][brigade])
            ? factory[year][month][brigade]
            : [];

        draftDays.forEach((value, index) => {
          if (value === null || value === undefined) return;

          const draftShift = normalizeSyncShift(value);
          const factoryShift = normalizeSyncShift(factoryDays[index]);

          if (draftShift !== factoryShift) {
            overrides[`${year}-${month}-${brigade}-${index + 1}`] = draftShift;
          }
        });
      });
    });
  });

  return overrides;
}

function buildComparableSyncState(payload) {
  const source = payload && typeof payload === 'object' ? payload : null;
  const sourcePrefs = source
    ? source.prefs && typeof source.prefs === 'object'
      ? source.prefs
      : {}
    : typeof prefs !== 'undefined' && prefs
      ? prefs
      : {};

  const currentFactory =
    typeof factorySchedule !== 'undefined' && factorySchedule
      ? factorySchedule
      : {};

  const personalOverrides =
    typeof getPersonalShiftOverrides === 'function'
      ? getPersonalShiftOverrides(source)
      : {};

  const drafts = source
    ? source.factoryDrafts || {}
    : typeof factoryDrafts !== 'undefined'
      ? factoryDrafts
      : {};

  const vacationLimits = source
    ? source.vacationLimits || sourcePrefs.urlopLimits || {}
    : sourcePrefs.urlopLimits || {};

  return {
    customSchedule: personalOverrides,
    factoryDrafts: buildFactoryDraftOverrides(drafts, currentFactory),
    urlops: source
      ? source.urlops || {}
      : typeof urlops !== 'undefined'
        ? urlops
        : {},
    overtimes: source
      ? source.overtimes || {}
      : typeof overtimes !== 'undefined'
        ? overtimes
        : {},
    notes: source
      ? source.notes || {}
      : typeof notes !== 'undefined'
        ? notes
        : {},
    personalPrefs: {
      cellColors: sourcePrefs.cellColors || {},
      cellSkin: sourcePrefs.cellSkin || 'full',
      vacationLimits,
      vacationPreUsed:
        sourcePrefs.vacationPreUsed &&
        typeof sourcePrefs.vacationPreUsed === 'object' &&
        !Array.isArray(sourcePrefs.vacationPreUsed)
          ? sourcePrefs.vacationPreUsed
          : {},
    },
  };
}

function stableSyncSerialize(value) {
  if (value === null) return 'null';

  if (Array.isArray(value)) {
    return `[${value
      .map((item) => stableSyncSerialize(item === undefined ? null : item))
      .join(',')}]`;
  }

  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined && typeof value[key] !== 'function')
      .sort();

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableSyncSerialize(value[key])}`)
      .join(',')}}`;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  return JSON.stringify(String(value));
}

function hashSyncString(value) {
  let first = 2166136261;
  let second = 2246822507;

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first ^= code;
    first = Math.imul(first, 16777619);
    second ^= code;
    second = Math.imul(second, 3266489917);
  }

  return (
    'v1-' +
    (first >>> 0).toString(16).padStart(8, '0') +
    '-' +
    (second >>> 0).toString(16).padStart(8, '0')
  );
}

function getSyncFingerprint(payload) {
  return hashSyncString(stableSyncSerialize(buildComparableSyncState(payload)));
}

function reconcileSyncedFingerprint(remotePayload) {
  if (!remotePayload || typeof remotePayload !== 'object') return false;

  const localFingerprint = getSyncFingerprint();
  const remoteFingerprint = getSyncFingerprint(remotePayload);

  if (localFingerprint !== remoteFingerprint) return false;

  const meta = getSyncMeta();
  meta.syncedFingerprint = localFingerprint;
  meta.changeCount = 0;
  meta.lastKnownDiffCount = 0;
  setSyncMeta(meta);
  return true;
}

/**
 * Reads sync metadata from localStorage.
 * @returns {object} - { lastModified: number, lastSync: number, changeCount: number }
 */
function safeSyncNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function getSyncMeta() {
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    if (!raw) return { lastModified: 0, lastSync: 0, changeCount: 0, revision: 0 };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('sync meta is not an object');
    }
    return {
      lastModified: safeSyncNumber(parsed.lastModified),
      lastSync: safeSyncNumber(parsed.lastSync),
      changeCount: safeSyncNumber(parsed.changeCount),
      syncedFingerprint:
        typeof parsed.syncedFingerprint === 'string' ? parsed.syncedFingerprint : '',
      lastKnownDiffCount:
        typeof parsed.lastKnownDiffCount === 'number' &&
        Number.isFinite(parsed.lastKnownDiffCount) &&
        parsed.lastKnownDiffCount >= 0
          ? parsed.lastKnownDiffCount
          : null,
      revision: safeSyncNumber(parsed.revision),
    };
  } catch (e) {
    console.warn('[sync-tracking] Failed to parse sync meta:', e);
    // Corrupt meta must never read as "everything is synced": without a
    // trustworthy base fingerprint/revision, local data is unsynced.
    return {
      lastModified: 0,
      lastSync: 0,
      changeCount: 1,
      lastKnownDiffCount: null,
      revision: 0,
      metaCorrupt: true,
    };
  }
}

function resetSyncMeta() {
  try {
    localStorage.removeItem(SYNC_META_KEY);
  } catch (e) {
    console.warn('[sync-tracking] Failed to reset sync meta:', e);
  }
}

function markRestoredAsUnsynced(revision) {
  const meta = getSyncMeta();
  meta.lastModified = Date.now();
  meta.lastSync = 0;
  meta.changeCount = Math.max(1, safeSyncNumber(meta.changeCount));
  meta.lastKnownDiffCount = null;
  meta.syncedFingerprint = '';
  if (typeof revision === 'number' && Number.isFinite(revision)) {
    meta.revision = Math.max(revision, safeSyncNumber(meta.revision));
  }
  delete meta.metaCorrupt;
  setSyncMeta(meta);
}

/**
 * Writes sync metadata to localStorage.
 * @param {object} meta - { lastModified?, lastSync? }
 */
function setSyncMeta(meta) {
  try {
    localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  } catch (e) {
    console.warn('[sync-tracking] Failed to save sync meta:', e);
  }
}

/**
 * Updates lastModified timestamp to now.
 * Call this from any save function (saveUrlops, saveNotes, saveOvertimes, saveCustomSchedule).
 */
function updateLastModified() {
  const meta = getSyncMeta();
  meta.lastModified = Date.now();
  meta.changeCount = (meta.changeCount || 0) + 1;
  setSyncMeta(meta);
  // A local edit is the upload trigger in auto mode. Without this hook
  // auto-sync was download-only: a note added on the laptop never reached
  // Drive (and therefore the phone) until a manual upload. The scheduler
  // lives in js/sync.js (loaded later) and re-checks auto mode, login and
  // unsynced state before doing anything, so download-apply saves — which
  // also pass through here — do not bounce back as uploads.
  if (
    typeof window !== 'undefined' &&
    typeof window.scheduleDriveAutoUpload === 'function'
  ) {
    window.scheduleDriveAutoUpload();
  }
}

/**
 * Updates lastSync timestamp to now.
 * Call this after successful uploadToDrive() / downloadFromDrive().
 * @param {number} [revision] - the sync revision now known to be in effect
 *   (the value just uploaded, or the value read from a downloaded payload).
 *   Revision only ever advances — a lower/older value is ignored so a
 *   stale caller can never roll it backwards.
 */
function updateLastSync(revision, syncedPayload) {
  const meta = getSyncMeta();
  meta.lastSync = Date.now();
  meta.changeCount = 0;
  meta.lastKnownDiffCount = 0;
  // Fingerprint the payload that was actually sent/downloaded, not whatever
  // local state happens to be when the request finishes. Edits made during
  // an upload therefore stay visibly unsynced.
  meta.syncedFingerprint =
    typeof syncedPayload === 'string'
      ? syncedPayload
      : syncedPayload && typeof syncedPayload === 'object'
        ? getSyncFingerprint(syncedPayload)
        : getSyncFingerprint();
  if (typeof revision === 'number' && Number.isFinite(revision)) {
    meta.revision = Math.max(revision, safeSyncNumber(meta.revision));
  }
  delete meta.metaCorrupt;
  setSyncMeta(meta);
}

/**
 * Pure upload decision. `confirm` means the Drive copy is not the base this
 * device last synced with (newer revision, changed fingerprint, or an
 * existing copy with no trustworthy base), so overwriting it needs an
 * explicit user decision. Identical content needs no upload at all.
 */
function decideDriveUpload(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const remotePayload = opts.remotePayload;
  if (!remotePayload || typeof remotePayload !== 'object') {
    return { action: 'allow', reason: 'no-remote' };
  }
  const localFingerprint = opts.localFingerprint || '';
  const remoteFingerprint = opts.remoteFingerprint || '';
  if (localFingerprint && localFingerprint === remoteFingerprint) {
    return { action: 'identical', reason: 'same-fingerprint' };
  }
  const localRevision = safeSyncNumber(opts.localRevision);
  const remoteRevision =
    typeof remotePayload.revision === 'number' &&
    Number.isFinite(remotePayload.revision)
      ? remotePayload.revision
      : null;
  if (remoteRevision !== null && remoteRevision > localRevision) {
    return { action: 'confirm', reason: 'remote-revision-ahead' };
  }
  const syncedFingerprint = opts.syncedFingerprint || '';
  if (!syncedFingerprint) {
    return { action: 'confirm', reason: 'no-sync-base' };
  }
  if (remoteFingerprint && remoteFingerprint !== syncedFingerprint) {
    return { action: 'confirm', reason: 'remote-changed-since-sync' };
  }
  return { action: 'allow', reason: 'remote-is-sync-base' };
}

/**
 * Validates the shape of a downloaded Drive payload before anything is
 * applied. Old payloads may omit newer categories, but a category that is
 * present with the wrong type rejects the whole payload: applying half of
 * it and marking the result synced is how good remote data gets lost.
 */
function validateDrivePayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['payload'] };
  }
  const objectCategories = [
    'prefs',
    'shiftOverrides',
    'customSchedule',
    'factorySchedule',
    'factoryDrafts',
    'urlops',
    'overtimes',
    'notes',
    'vacationLimits',
  ];
  let knownCategories = 0;
  objectCategories.forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) return;
    knownCategories++;
    const value = payload[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(key);
    }
  });
  if (knownCategories === 0) errors.push('empty');
  if (payload.urlops && typeof payload.urlops === 'object' && !Array.isArray(payload.urlops)) {
    Object.keys(payload.urlops).forEach((brigade) => {
      if (!Array.isArray(payload.urlops[brigade])) errors.push('urlops.' + brigade);
    });
  }
  if (
    Object.prototype.hasOwnProperty.call(payload, 'revision') &&
    (typeof payload.revision !== 'number' || !Number.isFinite(payload.revision))
  ) {
    errors.push('revision');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Last sync revision known to this device (monotonic counter carried in
 * the Drive payload's `revision` field). Used instead of device clocks to
 * decide who is "ahead", since wall-clock time can drift or differ across
 * timezones between a phone and a laptop.
 * @returns {number}
 */
function getSyncRevision() {
  const meta = getSyncMeta();
  return typeof meta.revision === 'number' ? meta.revision : 0;
}

/**
 * Pure helper: is a downloaded remote payload's revision strictly ahead of
 * what this device already knows about?
 * @param {number} localRevision
 * @param {object} remotePayload - parsed Drive JSON payload
 * @returns {boolean|null} true/false when comparable; null when the remote
 *   payload has no `revision` field (older app version) — callers should
 *   fall back to fingerprint/mtime comparison in that case.
 */
function isRemoteAheadByRevision(localRevision, remotePayload) {
  const remoteRevision =
    remotePayload && typeof remotePayload.revision === 'number'
      ? remotePayload.revision
      : null;
  if (remoteRevision === null) return null;
  const safeLocal = Math.max(0, Number(localRevision) || 0);
  return remoteRevision > safeLocal;
}

/**
 * Checks if there are unsynced changes.
 * @returns {boolean} - true if lastModified > lastSync
 */
function hasUnsyncedChanges() {
  const meta = getSyncMeta();
  if (meta.metaCorrupt) return true;

  if (meta.syncedFingerprint) {
    return getSyncFingerprint() !== meta.syncedFingerprint;
  }

  return meta.lastModified > meta.lastSync;
}

/**
 * Returns human-readable time since last sync in the active UI language.
 * Falls back to Polish when i18n is not available (e.g. isolated Node tests).
 * @returns {string} - e.g. "5 minut temu" / "5 minutes ago" / "5 хв тому"
 */
function timeSinceLastSync() {
  const meta = getSyncMeta();
  const translate = (key, params, fallback) => {
    if (typeof t === 'function') return t(key, params);
    return fallback;
  };

  if (meta.lastSync === 0) return translate('syncNever', undefined, 'nigdy');

  const diffMs = Math.max(0, Date.now() - meta.lastSync);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return translate('syncJustNow', undefined, 'przed chwilą');

  if (diffMin < 60) {
    const key = diffMin === 1 ? 'syncMinuteAgo' : 'syncMinutesAgo';
    return translate(key, { n: diffMin }, diffMin === 1 ? '1 minutę temu' : diffMin + ' minut temu');
  }

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    const key = diffHr === 1 ? 'syncHourAgo' : 'syncHoursAgo';
    return translate(key, { n: diffHr }, diffHr === 1 ? '1 godz. temu' : diffHr + ' godz. temu');
  }

  const diffDays = Math.floor(diffHr / 24);
  const key = diffDays === 1 ? 'syncDayAgo' : 'syncDaysAgo';
  return translate(key, { n: diffDays }, diffDays === 1 ? '1 dzień temu' : diffDays + ' dni temu');
}

/**
 * Number of saved changes since the last successful sync.
 * @returns {number} - 0 when everything is synced; at least 1 when unsynced
 */
function getUnsyncedChangeCount() {
  if (!hasUnsyncedChanges()) return 0;

  const meta = getSyncMeta();
  // Prefer real diff count (обчислений при останньому відкритті sync modal)
  if (meta.lastKnownDiffCount !== null && meta.lastKnownDiffCount !== undefined) {
    return Math.max(1, Number(meta.lastKnownDiffCount) || 0);
  }
  // Fallback: counter save-операцій (не точний, але кращий за нічого)
  return Math.max(1, Number(meta.changeCount) || 0);
}

/**
 * Absolute date-time of the last successful sync in the active UI language.
 * @returns {string} - e.g. "04.09.2026, 14:23" or '' when never synced
 */
function formatLastSyncDateTime() {
  const meta = getSyncMeta();
  if (!meta.lastSync) return '';
  let locale = 'pl-PL';
  try {
    if (typeof currentLang === 'string' && currentLang === 'uk') locale = 'uk-UA';
    else if (typeof currentLang === 'string' && currentLang === 'en') locale = 'en-US';
  } catch (e) {
    // i18n not loaded yet — fall back to pl-PL
  }
  try {
    return new Date(meta.lastSync).toLocaleString(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch (e) {
    return new Date(meta.lastSync).toLocaleString();
  }
}

/**
 * Pure conflict detection for the Sync options panel. A conflict is not
 * "counts differ": notes added on different days on two devices keep the
 * counts equal while the content diverges. Fingerprints decide.
 */
function detectSyncConflict(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const local = opts.localFingerprint || '';
  const remote = opts.remoteFingerprint || '';
  const synced = opts.syncedFingerprint || '';
  if (!remote || local === remote) return false;
  if (synced && remote === synced) return false;
  return opts.hasLocalChanges === true || !synced || local !== synced;
}

function cloneSyncValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function isSyncPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/* Notes: union per day. Same id + same content dedupes; same id with
   different content keeps BOTH (remote copy gets a fresh id) — merging
   must never silently drop a note. Without a common base a note deleted
   on one device can reappear; that is the safe direction. */
function mergeSyncNotes(localNotes, remoteNotes) {
  const local = isSyncPlainObject(localNotes) ? localNotes : {};
  const remote = isSyncPlainObject(remoteNotes) ? remoteNotes : {};
  const merged = {};
  const days = new Set([...Object.keys(local), ...Object.keys(remote)]);
  days.forEach((day) => {
    const result = [];
    const seen = new Set();
    const push = (entry, fromRemote) => {
      if (!entry || typeof entry !== 'object') return;
      const copy = cloneSyncValue(entry);
      const signature = stableSyncSerialize({
        tag: copy.tag || null,
        text: copy.text || '',
      });
      if (seen.has(signature)) return;
      seen.add(signature);
      if (
        fromRemote &&
        copy.id &&
        result.some((existing) => existing.id === copy.id)
      ) {
        copy.id = String(copy.id) + '-drive';
      }
      result.push(copy);
    };
    (Array.isArray(local[day]) ? local[day] : []).forEach((e) => push(e, false));
    (Array.isArray(remote[day]) ? remote[day] : []).forEach((e) => push(e, true));
    if (result.length) merged[day] = result;
  });
  return merged;
}

/* Vacations: union per brigade, exact duplicates dedupe. */
function mergeSyncUrlops(localUrlops, remoteUrlops) {
  const local = isSyncPlainObject(localUrlops) ? localUrlops : {};
  const remote = isSyncPlainObject(remoteUrlops) ? remoteUrlops : {};
  const merged = {};
  const brigades = new Set([...Object.keys(local), ...Object.keys(remote)]);
  brigades.forEach((brigade) => {
    const result = [];
    const seen = new Set();
    [local[brigade], remote[brigade]].forEach((list) => {
      (Array.isArray(list) ? list : []).forEach((entry) => {
        const signature = stableSyncSerialize(entry);
        if (seen.has(signature)) return;
        seen.add(signature);
        result.push(cloneSyncValue(entry));
      });
    });
    if (result.length) merged[brigade] = result;
  });
  return merged;
}

/* Overtime: union per day, per position (przed/po/weekend). When both
   devices recorded different hours for the same position, keep the
   larger value — hours are money, dropping them silently is worse. */
function mergeSyncOvertimes(localOvertimes, remoteOvertimes) {
  const local = isSyncPlainObject(localOvertimes) ? localOvertimes : {};
  const remote = isSyncPlainObject(remoteOvertimes) ? remoteOvertimes : {};
  const merged = {};
  const days = new Set([...Object.keys(local), ...Object.keys(remote)]);
  days.forEach((day) => {
    const a = isSyncPlainObject(local[day]) ? local[day] : {};
    const b = isSyncPlainObject(remote[day]) ? remote[day] : {};
    const entry = {};
    new Set([...Object.keys(a), ...Object.keys(b)]).forEach((field) => {
      const av = a[field];
      const bv = b[field];
      if (typeof av === 'number' && typeof bv === 'number') {
        entry[field] = Math.max(av, bv);
      } else if (av !== undefined && av !== null && av !== 0 && av !== '') {
        entry[field] = cloneSyncValue(av);
      } else if (bv !== undefined) {
        entry[field] = cloneSyncValue(bv);
      }
    });
    if (Object.keys(entry).length) merged[day] = entry;
  });
  return merged;
}

/* Keyed maps where one value must win (custom shift for a day, vacation
   limit): union of keys, this device wins a direct clash. */
function mergeSyncKeyedLocalWins(localMap, remoteMap) {
  const merged = {};
  if (isSyncPlainObject(remoteMap)) {
    Object.keys(remoteMap).forEach((key) => {
      merged[key] = cloneSyncValue(remoteMap[key]);
    });
  }
  if (isSyncPlainObject(localMap)) {
    Object.keys(localMap).forEach((key) => {
      merged[key] = cloneSyncValue(localMap[key]);
    });
  }
  return merged;
}

/* Factory drafts: nested year/month/brigade day arrays with null holes.
   Deep-merge objects; in arrays a non-null local cell wins, otherwise
   the remote cell fills the hole. */
function mergeSyncDraftValue(localValue, remoteValue) {
  if (Array.isArray(localValue) || Array.isArray(remoteValue)) {
    const a = Array.isArray(localValue) ? localValue : [];
    const b = Array.isArray(remoteValue) ? remoteValue : [];
    const length = Math.max(a.length, b.length);
    const result = [];
    for (let i = 0; i < length; i++) {
      result.push(
        a[i] !== null && a[i] !== undefined
          ? cloneSyncValue(a[i])
          : cloneSyncValue(b[i] === undefined ? null : b[i])
      );
    }
    return result;
  }
  if (isSyncPlainObject(localValue) || isSyncPlainObject(remoteValue)) {
    const a = isSyncPlainObject(localValue) ? localValue : {};
    const b = isSyncPlainObject(remoteValue) ? remoteValue : {};
    const result = {};
    new Set([...Object.keys(a), ...Object.keys(b)]).forEach((key) => {
      result[key] = mergeSyncDraftValue(a[key], b[key]);
    });
    return result;
  }
  return localValue !== null && localValue !== undefined
    ? cloneSyncValue(localValue)
    : cloneSyncValue(remoteValue);
}

/**
 * Three-way merge for two tabs of the same browser sharing localStorage.
 * `base` is what this tab last saw persisted, `stored` is what another tab
 * wrote since, `local` is this tab's new value. A key only one side changed
 * keeps that side's value, so notes added on different days in two tabs both
 * survive. A key both sides changed differently resolves to this tab (the
 * latest save), except arrays, which union — a vacation or note added in
 * either tab is kept. Pure: inputs are not mutated.
 */
function mergeStoredValue(base, stored, local) {
  const baseSer = stableSyncSerialize(base === undefined ? null : base);
  const storedSer = stableSyncSerialize(stored === undefined ? null : stored);
  const localSer = stableSyncSerialize(local === undefined ? null : local);
  if (localSer === baseSer) return cloneSyncValue(stored);
  if (storedSer === baseSer || storedSer === localSer) return cloneSyncValue(local);
  if (isSyncPlainObject(base) && isSyncPlainObject(stored) && isSyncPlainObject(local)) {
    const merged = {};
    const keys = new Set([
      ...Object.keys(base),
      ...Object.keys(stored),
      ...Object.keys(local),
    ]);
    keys.forEach((key) => {
      const value = mergeStoredValue(base[key], stored[key], local[key]);
      if (value !== undefined) merged[key] = value;
    });
    return merged;
  }
  if (Array.isArray(stored) && Array.isArray(local)) {
    const seen = new Set();
    const merged = [];
    [...stored, ...local].forEach((item) => {
      const ser = stableSyncSerialize(item === undefined ? null : item);
      if (!seen.has(ser)) {
        seen.add(ser);
        merged.push(cloneSyncValue(item));
      }
    });
    return merged;
  }
  return cloneSyncValue(local);
}

/**
 * Merges two sync payloads into one that keeps both devices' data.
 * Notes/vacations/overtime union; single-value clashes (custom shift,
 * limits, prefs) resolve to this device. Pure: inputs are not mutated.
 */
function mergeSyncPayloads(localPayload, remotePayload) {
  const local = isSyncPlainObject(localPayload) ? localPayload : {};
  const remote = isSyncPlainObject(remotePayload) ? remotePayload : {};
  const localPrefs = isSyncPlainObject(local.prefs) ? local.prefs : {};
  const remotePrefs = isSyncPlainObject(remote.prefs) ? remote.prefs : {};
  const vacationLimits = mergeSyncKeyedLocalWins(
    local.vacationLimits || localPrefs.urlopLimits,
    remote.vacationLimits || remotePrefs.urlopLimits
  );
  const prefs = Object.assign({}, cloneSyncValue(remotePrefs), cloneSyncValue(localPrefs));
  prefs.urlopLimits = vacationLimits;
  return {
    version: 4,
    prefs,
    shiftOverrides: mergeSyncKeyedLocalWins(
      getPersonalShiftOverrides(local),
      getPersonalShiftOverrides(remote)
    ),
    factoryDrafts: mergeSyncDraftValue(local.factoryDrafts || {}, remote.factoryDrafts || {}),
    urlops: mergeSyncUrlops(local.urlops, remote.urlops),
    overtimes: mergeSyncOvertimes(local.overtimes, remote.overtimes),
    notes: mergeSyncNotes(local.notes, remote.notes),
    vacationLimits,
  };
}

/* === EXPOSE TO GLOBAL SCOPE === */
// Guarded so the module can also load under Node.js for isolated logic tests
// (browsers always pass the check, so runtime exposure is unchanged).
if (typeof window !== 'undefined') {
  window.updateLastModified = updateLastModified;
  window.updateLastSync = updateLastSync;
  window.hasUnsyncedChanges = hasUnsyncedChanges;
  window.timeSinceLastSync = timeSinceLastSync;
  window.getSyncMeta = getSyncMeta;
  window.getUnsyncedChangeCount = getUnsyncedChangeCount;
  window.formatLastSyncDateTime = formatLastSyncDateTime;
  window.getSyncFingerprint = getSyncFingerprint;
  window.reconcileSyncedFingerprint = reconcileSyncedFingerprint;
  window.getSyncRevision = getSyncRevision;
  window.isRemoteAheadByRevision = isRemoteAheadByRevision;
  window.decideDriveUpload = decideDriveUpload;
  window.detectSyncConflict = detectSyncConflict;
  window.mergeSyncPayloads = mergeSyncPayloads;
  window.mergeStoredValue = mergeStoredValue;
  window.validateDrivePayload = validateDrivePayload;
  window.resetSyncMeta = resetSyncMeta;
  window.markRestoredAsUnsynced = markRestoredAsUnsynced;
  window.setSyncMeta = setSyncMeta;
  window.normalizeShiftOverrides = normalizeShiftOverrides;
  window.getPersonalShiftOverrides = getPersonalShiftOverrides;
  window.buildCustomScheduleFromShiftOverrides =
    buildCustomScheduleFromShiftOverrides;
}

// Node.js compatibility for unit tests (browser ignores this block)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeShiftOverrides,
    getPersonalShiftOverrides,
    buildCustomScheduleFromShiftOverrides,
    getSyncFingerprint,
    hashSyncString,
    stableSyncSerialize,
    isRemoteAheadByRevision,
    decideDriveUpload,
    detectSyncConflict,
    mergeSyncPayloads,
    mergeStoredValue,
    validateDrivePayload,
    getSyncMeta,
    setSyncMeta,
    updateLastModified,
    updateLastSync,
    hasUnsyncedChanges,
    resetSyncMeta,
    markRestoredAsUnsynced,
  };
}
