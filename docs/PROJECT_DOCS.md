# PROJECT_DOCS.md - Plan Zmian Technical Documentation

This document is the current English technical reference for Plan Zmian.
It is intended for developers and AI agents. Current source code is always the
final authority when this document and runtime behavior differ.

## 1. Project Overview

Plan Zmian is a local-first Progressive Web App for a four-brigade factory
shift schedule.

- Production URL: https://planzmian.pages.dev/
- Hosting: Cloudflare Pages (auto-deploy from the repository root on branch `main`, see §11)
- Legacy URL: https://servitantgit.github.io/PlanZmian/ — redirect stub only, see §11
- Stack: Vanilla JavaScript, HTML, CSS, localStorage, Service Worker
- JavaScript architecture: classic browser scripts, shared global scope
- No npm runtime dependencies
- No build system
- No ES modules
- No backend server (Cloudflare Pages Functions + D1 for the factory schedule)
- Languages: Polish, English, Ukrainian

Branding: the app was called *Grafik Gillette* until v4.0 and is now
*Plan Zmian*. The user-visible name changed (page titles, manifest, i18n
`appName`, notifications, ICS `PRODID`, privacy policy, docs), while all
storage identifiers were intentionally **kept** for data compatibility —
`localStorage` keys (`gillette_*`, `grafik_*`), Google Drive file names
(`grafik-gillette-data*.json`), schedule id `gillette`, the
`js/schedules/gillette/` folder and the ICS event `UID` suffix `@gillette`.
Do not "fix" these identifiers — renaming them would orphan existing user data.

Primary schedule entities:

- Brigades: A, B, C, D
- Shifts: R (morning), P (afternoon), N (night)
- Free day: empty string internally, displayed as W/free
- Personal data: custom shifts, vacations, overtime, notes, preferences
- Public factory schedule: Cloudflare D1 is the production source of truth; versioned JavaScript files in git remain the offline / empty-database fallback

Google Drive is optional. It is used only for personal-data backup and
synchronization between a user's own devices.

## 2. Runtime Load Order

The script order in `index.html` is significant. Current order:

1. `js/duration.js`
2. `js/schedules/_core.js`
3. `js/schedules/_registry.js`
4. `js/schedules/gillette/metadata.js`
5. `js/schedules/gillette/2026.js`
6. `js/schedules/gillette/2027.js`
7. `js/schedules/remote.js`
8. `js/personal/sync-tracking.js`
9. `js/personal/notes-tracking.js`
10. `js/overtime-logic.js`
11. `js/core.js`
12. `js/ui.js`
13. `js/edit.js`
14. `js/dashboard.js`
15. `js/smart-popup.js`
16. `js/calendar.js`
17. `js/views.js`
18. `js/actions.js`
19. `js/pwa.js`
20. `js/sync.js`
21. `js/admin.js`
22. `js/i18n/pl.js`
23. `js/i18n/en.js`
24. `js/i18n/uk.js`
25. `js/i18n/i18n.js`
26. `js/personalization.js`
27. `js/app-shell.js`
28. `js/settings.js`
29. `js/admin-center.js`
30. `js/notes-view.js`
31. `js/main.js`

`js/duration.js` must load before modules that use its duration helpers.
`js/schedules/remote.js` loads after the static schedule fallback and before
`js/core.js`. `main.js` remains last because it initializes application
state and renders the initial view.

CSS load order is also significant. `css/app-shell.css` is the final normal
screen cascade layer.

## 3. Storage Model

All personal data is stored locally first. Storage keys are defined in
`js/schedules/_core.js`.

> **Legacy identifiers (do not rename).** The app was rebranded from Grafik Gillette to Plan Zmian, but the storage keys below,
> the Google Drive file names (`grafik-gillette-data.json` + `.backup-1..3.json`), the schedule id `gillette` and the
> `js/schedules/gillette/` directory keep their old names on purpose. Renaming them would orphan existing user data and
> Drive backups. A rename requires a migration that reads the old key/file and writes the new one.

| Storage key                   | Purpose                                 |
| ----------------------------- | --------------------------------------- |
| `gillette_prefs_v1`           | User preferences                        |
| `gillette_custom_schedule_v2` | Personal shift overrides                |
| `gillette_urlops_v1`          | Vacation dates                          |
| `gillette_overtimes_v1`       | Overtime records                        |
| `gillette_notes_v1`           | Unified day-note lists                  |
| `gillette_factory_drafts_v1`  | Local admin factory drafts              |
| `gillette_sync_meta`          | Sync timestamps, fingerprints, revision |
| `grafik_drive_token`          | Short-lived Google access token         |
| `grafik_drive_token_expiry`   | Access-token expiry timestamp           |
| `grafik_drive_file_id`        | Google Drive app-data file ID           |
| `grafik_drive_user_email`     | Cached signed-in email                  |
| `grafik_drive_had_session`    | Local Drive session marker              |
| `planzmian_remote_schedule_v1` | Cached remote (Cloudflare D1) factory schedule |

Never commit browser localStorage content to git.

### 3.2 Remote factory schedule (Cloudflare D1) — **live**

Source of truth for the **public factory** schedule is **Cloudflare D1**,
served by Pages Functions on the same origin as the PWA
(`planzmian.pages.dev`). Spec: `docs/ADMIN_BACKEND_SPEC.md`.
Personal data and Google Drive sync are unchanged.

**Status (2026-12-23):** Phase 1 (read) + Phase 1.5 (seed) + Phase 2
(admin Publish) + Phase 3 (history UI / rollback API) are **implemented**;
a `schedule_history` row for the new revision is written atomically on
each successful Publish and rollback (see write path).

#### Read path (all users)

- Binding: Cloudflare Pages → D1 database, binding name **`DB`**
  (no `wrangler.toml` in the repo — bindings/secrets are dashboard-managed
  and a Pages `wrangler.toml` can override dashboard configuration; see
  `docs/AGENT.md` §7.1a).
- `migrations/0001_init.sql` — tables `schedule_years`, `schedule_history`
  (`schedule_id` always `'gillette'`). Applied manually in the D1 console.
- `functions/api/schedule.js` — `GET /api/schedule` (public, no auth):
  - `200 { scheduleId, generatedAt, years: { "2026": { revision, updatedAt,
    data, hours } } }`; **`updatedBy` is never exposed**;
  - `Cache-Control: no-cache` + `ETag`; `If-None-Match` → `304`
    (weak `W/` ETags may still return 200 — non-blocking);
  - empty DB → `200 { years: {} }`; missing `env.DB` / DB error →
    `503 { error: 'unavailable' }` with no details leaked.
- `js/schedules/remote.js` — classic script after the static
  `gillette/2026.js` and `gillette/2027.js` fallbacks, before `core.js`:
  - sync apply of `localStorage['planzmian_remote_schedule_v1']` at load;
  - async `fetch('/api/schedule')` → `registerYearData` **in place**;
  - validation: months 1–12, brigades A/B/C/D, values `''|R|P|N` only;
  - re-check on `visibilitychange` (≤1/60s) and `online`.
- `sw.js` — `/api/*` is never cache-first; `/api/admin/*` never cached.
- Static `js/schedules/gillette/2026.js` and `2027.js` remain the
  **offline / empty-DB fallbacks** only. Priority: D1 (and its localStorage
  cache) > static files.

#### Write path (admins only) — Phase 2

- Env (Cloudflare → Variables and Secrets, not in git):
  - `GOOGLE_CLIENT_ID` — same value as `DEFAULT_CLIENT_ID` in `js/sync.js`;
  - `ADMIN_EMAILS` — comma-separated, lowercase (Secret recommended).
- `functions/_lib/auth.js` — `requireAdmin(request, env)`: Bearer Google
  access token → `tokeninfo` → `aud`/`azp` == `GOOGLE_CLIENT_ID`,
  `email_verified`, email ∈ `ADMIN_EMAILS`. Success cached ≤60s per isolate.
- `functions/_lib/validate.mjs` — pure validator (year, data, hours);
  hours are **not** recomputed on the server.
- `functions/api/admin/schedule/[year].js` — `PUT /api/admin/schedule/:year`:
  body `{ data, hours, expectedRevision }`. Optimistic locking is atomic:
  the revision check is inside the conditional `UPDATE` (or
  `INSERT ... WHERE NOT EXISTS` for a new year), and the year plus a
  `schedule_history` row for the new revision are written in one D1 batch
  (history guarded by `changes() = 1`). A stale/concurrent PUT writes
  nothing and returns `409 revision_conflict` with `currentRevision`;
  success is `200 { year, revision, updatedAt }`. The same batch preserves
  the seed row before the first Publish and prunes history to the latest
  30 revisions per year.
- Phase 3 (`functions/_lib/admin-schedule.js`):
  `GET /api/admin/schedule/:year/history` returns metadata only
  (`revision`, `savedAt`, `savedBy`, latest 30) plus `currentRevision`;
  `POST /api/admin/schedule/:year/rollback` `{ toRevision, expectedRevision }`
  creates a **new** revision copying the target's data/hours under the same
  atomic rules — stale `expectedRevision` → `409`, missing/pruned target →
  `404 revision_not_found`, nothing written either way. UI in Admin Center →
  Factory tab → Publication history; Publish and rollback clear the local
  draft for the year on success.
- Client: `publishFactoryScheduleYear(year)` in `js/admin-center.js`
  via `adminApiFetch` (Google Bearer, not `driveFetch`). Publish controls:
  - **📤** on the factory editor bar (while painting);
  - **Опублікувати / Publish** in Admin Center → Factory tab.
- Export `.js` (git deploy path) remains as an optional fallback only.

### 3.1 Preferences

`prefs` is loaded and sanitized by `sanitizePrefs()` in `js/core.js`.
Unknown preference keys are preserved for forward compatibility. Every new
known preference must receive schema validation in `sanitizePrefs()`.

Relevant current preferences:

```javascript
{
  year: 2026,
  shift: 'A',
  view: 'dashboard',
  yearMode: false,

  theme: 'system' | 'light' | 'dark',
  lang: 'pl' | 'en' | 'uk',
  uiMode: 'simple' | 'advanced',
  uiModeToastShown: false,

  cellSkin: 'full' | 'strip' | 'quiet',
  uiSkin: 'industrial' | 'paper' | 'neon',
  tableDensity: 'compact' | 'comfortable',

  startView: 'dashboard' | 'month' | 'table',
  restoreLastView: true,

  notifications: false,
  notificationsLead: 1,

  privacyMode: false,

  // Dashboard only: display an active previous-day N shift under
  // its start date. Does not change active-shift selection.
  nightShiftDisplayPreviousDay: true,

  // Optional Google Drive feature gate.
  driveEnabled: false,

  // Background Drive checks and token refresh.
  // Default false. Manual Upload/Download still work.
  driveAutoSync: false,

  urlopLimits: { A: 26, B: 26, C: 26, D: 26 },
  vacationPreUsed: { A: 0, B: 0, C: 0, D: 0 },

  cellColors: {},

  welcomed: false,
  personalDataMigratedV5: false,
  notesUnifiedMigratedV1: false,

  reduceMotion: false,
  largeText: false,
  compactCells: false
}
3.2 Personal Shift Overrides
customSchedule is stored under gillette_custom_schedule_v2.

{
  [year]: {
    [month]: {
      [brigade]: ['R', 'P', 'N', '', ...]
    }
  }
}
The array index is day - 1.

The current sync payload stores compact shiftOverrides instead of the full
factory-schedule mirror where possible. js/personal/sync-tracking.js rebuilds
a usable nested personal schedule from those overrides.

3.3 Vacations
urlops is stored per brigade:

{
  A: ['2026-09-13', '2026-09-14'],
  B: [],
  C: [],
  D: []
}
Vacation data is personal. Privacy Mode hides it. Vacation limits and
pre-used vacation days are stored in prefs.

3.4 Overtime
Overtime uses a flat key:

`${year}-${month}-${day}-${brigade}`

Example:

{
  '2026-9-13-A': {
    przed: { hours: 2 },
    po: { hours: 1.5 },
    weekend: null
  },
  '2026-11-1-A': {
    przed: null,
    po: null,
    weekend: { hours: 5 }
  }
}

**Duration contract** (canonical module: `js/duration.js`, loaded before schedules/UI):

| Layer | Rule |
|-------|------|
| **Storage** | `hours` is always a non-negative decimal number (e.g. `1.5`, `4.8`). Never store display strings. |
| **Input** | Two fields: whole hours + minutes (0–59). Convert with `partsToDecimalHours`. Weekend limits: `DURATION_LIMITS` (0.5–24h). Przed/po max 5h. |
| **Display** | `formatDurationHoursI18n` → `4год 41хв` / `4h 41m`. Compact timeline: `formatHoursCompact` → `4.7h`. Ranges: `formatTimeRange` / `formatClockTime`. |
| **Validate** | `isValidWeekendDuration` / `isValidPrzedPoDuration`. |

**Categorization:** `categorizeOvertime` counts day/night by the minute so fractional durations are accurate. Night window remains 22:00–06:00.

Three position slots:
- `przed` — overtime BEFORE a scheduled shift (requires the day to have a shift)
- `po` — overtime AFTER a scheduled shift (requires the day to have a shift)
- `weekend` — N hours of work on a day WITHOUT a factory shift for this brigade (0.5-24 hours, no shift required). Categorized as +200% (state holiday), +100% (any other free day). UI provides mutually exclusive choice between adding a full R/P/N shift and recording weekend hours.

An added full R/P/N shift on a free day is overtime at the same rates
(+100% free day, +200% state holiday; Christmas Eve is a state holiday from
2025). Night work crossing midnight into/out of a holiday is split by actual
clock minutes. Overtime during vacation does not enter the monthly summary.

Overtime notes are stored in the unified notes[] list with tags:
- `before` — note attached to overtime.przed
- `after` — note attached to overtime.po
- `weekend` — note attached to overtime.weekend

Records where all three slots are null/absent are deleted from storage (see `setOvertime()` in js/core.js).
Overtime notes are not stored inside overtimes.przed or overtimes.po.
They belong in unified notes with before or after tags.

3.5 Unified Notes
notes[key] contains an array of entries:

{
  '2026-9-13-A': [
    { id: 'note-abc', tag: null, text: 'Free-form note' },
    { id: 'note-def', tag: 'before', text: 'Before-shift overtime note' },
    { id: 'note-ghi', tag: 'after', text: 'After-shift overtime note' }
  ]
}
Rules:

tag: null is a free-form daily note.
tag: 'before' is the singleton note attached to overtime before shift.
tag: 'after' is the singleton note attached to overtime after shift.
A day can contain multiple free-form notes.
A day can contain at most one before and one after note.
Empty inline edits do not delete a note; deletion is a separate action.
Pure note-list logic lives in js/personal/notes-tracking.js and is covered by
tests/notes-tracking.test.js.

3.6 Factory Drafts
Factory drafts are admin working data stored locally under
gillette_factory_drafts_v1.

Draft values have three distinct meanings:

null // no override; use public factory value
'R'  // explicit morning shift
'P'  // explicit afternoon shift
'N'  // explicit night shift
''   // explicit free-day override
An empty string is a real override, not an absence of data.

Factory drafts:

must not be merged into personal customSchedule;
must not be visible in normal user views;
are shown only in the factory editor;
are exported into public schedule files only by the admin publishing flow;
must not be removed by personal-data cleanup.
4. Module Map
Schedules
js/duration.js
Duration contract (storage decimal hours; input H+M; display formatters). See §3.4.

js/schedules/_core.js
Shared constants and pure helpers:

month and weekday display names
shift definitions and time ranges
localStorage key constants
daysInMonthCal()
isWolne()
escapeHtml()
buildHolidays()
(re-exports duration helpers under Node for older tests)
js/schedules/_registry.js
Schedule registry and public-data aliases:

scheduleRegistry
AVAILABLE_YEARS
factorySchedule
factoryMonthHours
registerSchedule()
registerYearData()
shouldShowPersonalData()
setPrivacyMode()
js/schedules/gillette/metadata.js
Gillette schedule metadata:

four brigades: A/B/C/D
shifts R/P/N
continuous 4-brigade rotating schedule definition
js/schedules/gillette/YYYY.js
Public schedule data by year. These files are safe to commit and deploy.

Core Application
js/core.js
Storage and business logic:

preference loading, saving, and validation
personal schedule persistence
vacations and vacation limits
overtime persistence
unified note wrappers
factory draft persistence
schedule lookup
handoff and cycle helpers
personal data cleanup and one-time migrations
js/edit.js
Immediate personal shift editing:

getShiftAtWithPending() is an API-compatible alias for getShiftAt()
applyEdit() saves an override immediately
There is no pending edit buffer or undo/redo stack in the current runtime model.

js/dashboard.js
Dashboard rendering:

current shift card
handoff flow
next seven days
vacation and overtime summary cards
getLiveTimer()
jumpToDate()
getActiveDashboardShiftContext()
Overnight behavior:

after midnight, a previous-day N shift remains the active Dashboard context;
normal N ends at 06:00;
valid po overtime extends its active context and timer;
nightShiftDisplayPreviousDay changes only the date displayed on the card;
it never changes active-shift selection, overtime logic, or handoff logic.
js/calendar.js
Month calendar and selected-day details:

month rendering
selected-day info panel
vacation actions
overtime modal
monthly overtime summary
unified note UI
privacy-aware display rules
js/views.js
Year and table views:

mini-calendars for Year mode
all-brigade month and year tables
navigation from table/year cells to Month view
js/smart-popup.js
Timeline helpers used by Dashboard and Month view:

handoff nodes
cycle-to-free timeline
timeline arrows
segment controls
UI and Shell
js/ui.js
Shared UI helpers:

themes
UI skins
table density
Simple/Advanced UI mode
toast notifications
universal modal and confirmation UI
js/app-shell.js
Application shell owner:

full-screen app panel
action sheet
side drawer
primary navigation
mobile bottom navigation
shell UI synchronization
Do not put feature business logic into this module.

js/settings.js
Settings panel owner:

General settings
Appearance settings
UI mode
notifications
vacation limits
Data & privacy settings
Privacy Mode and local personal-data controls
js/admin.js
Admin identity and client-side Admin Center visibility. The server remains the authority for protected writes.

js/admin-center.js
Admin Center, factory editor, local factory drafts, D1 Publish, and optional JavaScript export.

js/notes-view.js
Full-screen Notes View, filters, navigation to a day, and inline note editing.

js/personalization.js
Low-level cell appearance:

R/P/N/U colors
full, strip, and quiet cell skins
Google Drive and PWA
js/sync.js
Google Drive OAuth and synchronization:

Google Identity Services token client
optional Drive feature gate
login/logout
upload/download
sync modal
remote status checks
conflict detection
silent token refresh
Drive UI status
Important preferences:

prefs.driveEnabled: enables the Google Drive feature.
prefs.driveAutoSync: enables background Drive checks and token refresh.
Manual-only Drive mode:

driveAutoSync defaults to false.
When Drive backup is enabled but auto sync is off, the app does not run:
startup Drive checks;
visibility-return checks;
side-menu auto checks;
proactive token refresh;
automatic remote download.
Manual Upload, Download, sync modal, and explicit login remain available.
Manual actions may try a silent token refresh first.
If silent refresh is unavailable, Google may require interaction after the
user explicitly requests a Drive operation.
js/personal/sync-tracking.js
Sync state and pure sync helpers:

sync metadata
timestamps
fingerprints
compact personal shift overrides
revision comparison
unsynced change detection
js/pwa.js
PWA behavior:

Service Worker registration
update checks
install prompt
notification permissions
shift notification scheduling
5. Privacy Model
Personal data is local-first and visible by default.

Privacy Mode is independent of Google Drive login.

When Privacy Mode is enabled:

public factory schedule remains visible;
personal shift overrides are hidden;
vacations are hidden;
overtime is hidden;
notes are hidden;
personal counters and timers are hidden where applicable;
personal overtime does not extend a night-shift context.
Google Drive is optional backup/synchronization, not a gate for personal-data
visibility.

6. Google Drive OAuth and Sync Strategy
6.1 OAuth Model
The application uses Google Identity Services token flow in a static browser
application.

Access tokens are short-lived, typically around one hour.
A static GitHub Pages application has no secure server-side location for a
long-lived Google refresh token.
Background refresh uses `prompt: 'none'` with the known account as `login_hint`: Google must not show sign-in or consent screens in the background, only return an error. Interactive Google UI appears only after an explicit user action.
Interactive Google UI is used only when an explicit user action needs Drive
access and silent refresh cannot succeed.
The OAuth consent screen should remain in Google Cloud production status. This
avoids the separate Testing grant expiry behavior, but it does not remove the
normal short access-token lifetime.

6.2 Manual-only Drive Mode
prefs.driveAutoSync defaults to false.

When Drive backup is enabled but automatic sync is off, the application does
not perform background Drive checks, visibilitychange checks, proactive token
refresh, or automatic download. Drive is used only after an explicit Upload,
Download, or sign-in action.

This is a user-experience choice for a static browser-only application. Google
access tokens have a limited lifetime, and a manual Drive action may still
require interaction if silent refresh is unavailable. A custom domain or paid
hosting does not remove the normal Google access-token lifetime.

6.3 Automatic Drive Mode
When both driveEnabled and driveAutoSync are true, sync runs in BOTH
directions without user action and without Google sign-in windows:

- a local edit uploads to Drive automatically (debounced, quiet);
- the app checks Drive at startup, on visibility/focus return, on `online`,
  and periodically (about once a minute) while open, and auto-downloads a
  newer remote copy when there are no local unsynced changes;
- token refresh is silent (`prompt: 'none'`); a failed background attempt
  backs off instead of retrying on every trigger;
- if the other device changed Drive meanwhile, background sync never
  overwrites it: it warns once and leaves resolution to the user.
6.4 Conflict Handling
Drive synchronization is not a CRDT. Conflict detection is by content
(fingerprint + monotonic revision), not by record counts or device clocks.

Safety rules (PR #7): a stale device never silently overwrites a newer Drive
copy — upload over a different/newer remote requires explicit confirmation,
and an unreadable remote stops the upload instead of failing open. Edits made
during an upload are not marked synced (the fingerprint is of the payload
actually sent). A partial/corrupt download is rejected or left unsynced,
never marked synchronized. Restore from backup is shown as unsynced until
uploaded. Upload/download/restore are mutually exclusive (one lock). Logout
clears sync metadata so the next account does not inherit it.

When both sides truly changed, the Drive panel offers three resolutions
(PR #11): **merge both copies** (notes, vacations and overtime from both
devices are kept; same note id with different text keeps both; overtime
collision keeps the larger hours), keep this device, or take the Drive copy.
The replaced copy goes to backups first. Known limit: a note deleted on one
device can return after a merge — the safe side without a shared base.

### 6.5 Drive UX — Single Entry Point (v4.1+)

All Google Drive management is consolidated in the Drive card in the side menu. Do not add Drive controls anywhere else.

Drive card structure (top to bottom):

1. **Backup switch** — turns `prefs.driveEnabled` on/off. When off, no GIS load, no login prompts, no background activity.
2. **Account row** — visible only when logged in: avatar letter + email + optional admin badge.
3. **Warning row** — clickable button, visible only when there are unsynced changes or a stale/conflict state. Opens the Sync Options panel.
4. **Sync options button** (`#menuDriveSyncOptions`) — primary button, visible only when logged in. Opens the Sync Options panel.
5. **Logout button** — secondary/outline style, visible only when logged in.

The Sync Options panel is a full-screen `app-panel` opened by `openDriveSyncOptionsPanel()` in `js/sync.js`. Contents:

- **Sync mode selector** — Auto / Manual radio rows. Writes `prefs.driveAutoSync` directly. MUST NOT trigger any Drive request or token refresh on toggle (avoids accidental Google popups on misclick).
- **Actions row** — Upload (primary) and Download (secondary) buttons. Both close the panel and delegate to existing `uploadToDrive(true)` / `downloadFromDrive(true)`.
- **Changes table** — local-vs-remote diff fetched asynchronously via `fetchDriveRemotePayload()`. Shows counts per category (vacations, overtime, notes, custom shifts, factory drafts, vacation limits) with 📱 +N / ☁ +N indicators for deltas. Reconciles the local fingerprint if remote matches, updates the badge count.

Rules:

- Settings → Data & privacy must not contain any Drive control. It only owns Privacy Mode, local data counts, and the "Clear local personal data" button.
- The old ad-hoc `syncWithDrive()` modal is retired. The function name is kept for backward compatibility with existing callers (like `handleAutoSyncCheck()` conflict path) — it now just opens the new panel.
- The old `#menuSyncStatus` row, `#menuDriveWarnMore` "Details →" button, and `#stDriveEnabled` / `#stDriveAutoSync` switches from Settings are gone. Do not reintroduce them.
- The warning row itself (`#menuDriveWarn`, now a `<button>`) is the click target for opening the panel from a warning state. It uses `preventDefault()` to avoid accidental form-like behavior.

Related helpers (all in `js/sync.js`):

- `openDriveSyncOptionsPanel()` — public, exposed on `window.*`.
- `bindDriveSyncOptionsPanel(body)` — file-local, wires up mode radios, action buttons, and kicks off async diff.
- `renderDriveSyncOptionsDiff(container, localStats, remoteStats, state)` — file-local, renders the diff table (or loading/error state).

7. Admin Publishing Workflow

**Primary path (Cloudflare D1 — production):**

1. Sign in with Google as an admin (`ADMIN_EMAILS` on the server; client
   `js/admin.js` list is UI-only).
2. Admin Center → Factory → Start editing (or open an existing year).
3. Paint R/P/N/W on the calendar. Drafts stay in
   `gillette_factory_drafts_v1` until Publish.
4. Press **📤 Publish** on the factory editor bar (or Publish in Admin
   Center). Client sends `PUT /api/admin/schedule/:year` with merged
   factory+drafts, calculated hours, and `expectedRevision` from the
   remote cache.
5. On `200`, revision bumps; all clients pick up the new year on the next
   `/api/schedule` fetch (visibility / online / cold start).

Never publish personal `customSchedule`, vacations, overtime, or notes as
factory schedule data.

**Optional fallback (static file / git):** Export still builds `YYYY.js`
for offline mirrors or emergency git deploy. It is **not** required for
normal publishing after Phase 2.

8. Service Worker and Deployment
Fetch strategy is split by resource type (v4.0+):

App shell — navigations, index.html, css/*, js/* — is NETWORK FIRST.
The cached copy is only the offline fallback. Cloudflare Pages substitutes
__BUILD_ID__ at build time
(sed -i "s/__BUILD_ID__/${CF_PAGES_COMMIT_SHA}/g" sw.js), so the cache name
does change per commit and cache-first would mostly work. Network-first is
kept because a stale cache must never be able to shadow a new deploy, and
because it does not depend on the build command being configured correctly.

Everything else (icons, images, fonts) is CACHE FIRST with background
revalidation. /api/* is never served stale; /api/admin/* is never cached.

Install precaches the app shell atomically: if any shell JS/CSS fails to
cache, the new worker does not activate and the previous complete cache
stays, so a partial download cannot break offline start (PR #14).

Additional rules:

Preserve the unsupported-protocol filter in the fetch handler.
New production JS/CSS files must be registered in index.html and sw.js.
Existing-file content changes need no manual cache version bump.
Do not add temporary test files to the Service Worker cache list.
The Service Worker is NOT registered on localhost / 127.0.0.1 / file://
(js/pwa.js) — local edits must always come from disk; existing workers
and caches are dropped on those origins.
js/pwa.js unregisters leftover registrations when an origin has more than
one, and exposes window.purgeServiceWorkersAndCaches() for a full reset
(unregister every worker, delete every cache, reload).

9. Tests and Quality Checks
Run the repository check (smoke checks + unit tests):

npm run check

Or run the unit-test runner directly:

node tests/run.js

The package declares Node.js >=20; GitHub Actions currently runs Node.js 22.
The workflow runs smoke checks, unit tests, the i18n audit and ESLint as
mandatory steps with pinned tool versions (lockfile); a failure fails CI.

Run translation audit:

node tools/i18n-audit.js
Check JavaScript syntax:

node --check js/dashboard.js
node --check js/sync.js
node --check js/settings.js
The test suites cover pure logic plus the sync/storage/service-worker
contracts that can be exercised without a browser:

tests/admin-api.test.js
tests/drive-auto-upload.test.js
tests/drive-token-prompt.test.js
tests/duration.test.js
tests/fallback-2027.test.js
tests/notes-tracking.test.js
tests/overtime-logic.test.js
tests/remote-schedule.test.js
tests/schedules-core.test.js
tests/seed-schedule.test.js
tests/service-worker.test.js
tests/storage-quota.test.js
tests/sync-tracking.test.js
tests/token-storage.test.js
Live Google OAuth and two-device scenarios still require manual testing.

Note when editing test files: a test() callback truncated mid-body registers
successfully but never runs, and node:test then reports every following test
in the same file as "cancelledByParent". If a whole block of tests is
cancelled, look for orphaned statements left at the end of the file outside
any test() call.

11. Legacy URL and Deployment Topology
SINGLE BRANCH: main. It carries everything — the app in the repository root
(deployed to Cloudflare Pages → https://planzmian.pages.dev/) and the legacy
redirect stub in docs/ (published by GitHub Pages →
https://servitantgit.github.io/PlanZmian/).

Why docs/: GitHub Pages can serve either the branch root or /docs on the
same branch. The branch root is the app, so the stub must live in docs/ or
the legacy URL would serve a second, stale copy of the app. Pages setting:
Source = "Deploy from a branch", Branch = main, Folder = /docs.
There is no deploy workflow for GitHub Pages and there must not be one — a
workflow_dispatch run from an old commit had already overwritten the stub.

The legacy site (https://servitantgit.github.io/PlanZmian/):
GitHub Pages cannot issue HTTP 301s, so docs/index.html uses a
<meta http-equiv="refresh"> (no-JS fallback) plus
window.location.replace() (instant, keeps the old URL out of history), and
sets rel="canonical" + noindex.
docs/sw.js is a SELF-DESTRUCTING worker: install -> skipWaiting,
activate -> delete every cache of the origin + unregister itself +
clients.claim(), fetch -> always network. Without it the previous
cache-first worker would keep serving the old app to returning visitors and
they would never see the redirect.
An installed PWA is bound to its own origin, and a cross-origin redirect is
blocked in standalone display mode. The stub detects
(display-mode: standalone) / navigator.standalone and shows manual re-install
steps, because the redirect would silently fail there.

Note: the repository was renamed Graffik → PlanZmian, so the legacy Pages
path changed with it. The pre-rename URL (…/Graffik/) returns 404; only
…/PlanZmian/ is served.

12. Current Limitations
State is global across classic scripts.
Google Drive sync merge is record-level, not a CRDT; deletions can return after a merge.
Google access tokens have limited lifetimes.
Browser/PWA background execution is not reliable for scheduled activity.
An installed PWA cannot be moved to a new domain — users must delete it and
install again from the new URL.
Some older documentation and historical changelog entries may describe
removed architecture; this document reflects the current intended design.
Some legacy CSS and runtime compatibility code remain intentionally. The
historical regression register in `docs/AGENT.md` is not a verified list of
currently reproducible defects.

Future product ideas (multi-tenant subdomains, other backlog) are not in
scope until explicitly scheduled. See docs/future.md (notes only; do not
implement from that file without a separate task).

12. AI and Engineering Rules
The authoritative engineering rules are in:

docs/AGENT.md
Before modifying code:

Read docs/AGENT.md.
Inspect the current workspace.
Keep tasks focused and small.
Preserve unrelated behavior.
Use classic scripts, not ES modules.
Add every user-facing i18n key to PL, EN, and UK.
Validate every new prefs key in sanitizePrefs().
Do not log personal data or OAuth tokens.
Do not use inline event handlers in generated HTML.
Run relevant tests and manual regression checks before accepting a patch.
```
