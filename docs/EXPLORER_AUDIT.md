# Explorer and transfer reliability audit

This change keeps CSQuest's palette, Nunito typography, permission model, storage mappings and existing directory hierarchy. It reorganizes the Explorer around an address/navigation row, a command row, the existing tree, a scrolling file list and a compact status bar. Per-file checkboxes are removed. Right-click, a file's actions menu, selection mode and conventional modifier-key selection provide file operations.

## Confirmed findings and causes

- Restored transfer records were unconditionally converted to `paused`, without querying the corresponding upload ID. A completed backend upload could therefore remain labelled as needing the original file indefinitely. The baseline fixture reproduced this with a backend `ready` record, its exact ID and a stale paused browser record; no upload-status reconciliation request occurred.
- The private uploader treated an unknown upload ID as permission to create another session. A stale or expired record could restart work under a new ID instead of reporting that its original session no longer existed.
- Private and public queues had separate scheduling, retry, cancellation and persistence implementations. Their callbacks, timers and cancellation paths did not share a consistent lifecycle. The replacement uses one scheduler with injected private/public transports and stable upload IDs.
- Completion and dismissal races discovered during implementation were reproduced with real browser requests: completion could be published before its worker finished unwinding, and terminal state needed protection during disposal. A persisted backend ISO timestamp also required normalization before comparing browser-record revisions. Both received regression tests.
- Browser selection changes from a context menu do not produce the former checkbox `change` event. Video-duration totals now also observe the Explorer selection event, including public links, and retain their visible status-bar location after file-list filtering.
- The admin user page exposed creation choices and enabled bulk Library-access controls before any user was selected. Creation now uses a compact account menu; bulk access controls are contextual, and the user-table header checkbox reflects partial selection.

## Changes and preserved behavior

- Existing file actions are reused through compact command popovers. Storage measurements, storage settings, sharing and access tools remain available under Storage. Playback resume, playlists, transfers, activity and undo history are grouped under Activity. A search query exposes Advanced search, including existing collection/type/size/date filters and location scope.
- The original `explorerTree` hierarchy, expansion behavior, drive order and route attributes remain in use. The architecture browser test snapshots backend folder records before and after navigation and checks they are unchanged.
- The shared transfer queue reconciles exact session IDs against the server. Only a `ready` response establishes completion. Missing sessions become unavailable and dismissible; a same-name file never establishes identity or completion.
- Pause/cancel abort active requests and invalidate stale callbacks. Resume checks accepted server progress and file identity. Native Web Locks coordinate same-origin tabs. Cancellation that loses a race with server finalization resolves to Complete and preserves the ready file.
- Completion/cancellation receipts and dismissal tombstones persist. Clearing transfer history does not delete Library files. Transient failures, missing local files and expired sessions have distinct recovery states.
- A shared transfer preview supports compact summaries, internal scrolling, eligible bulk actions and a full transfer manager. The pause icon uses solid SVG bars. No additional framework or competing design system is introduced.
- File views, address editing, breadcrumbs, playback, directory creation, permissions, public passwords/caps and existing transfer routes remain part of the current architecture. Unsupported clipboard-copy operations are not presented as functional commands.

## Measured before and after

Measurements use the same viewport dimensions and fixture contents: 45 completed files, a nested Block/COA/Week 1 hierarchy, DS, Boot/Resources and an Object drive. The list is scrolled to its beginning. Screenshots and raw measurements are in `qa-results/explorer-audit/` in the local workspace.

| Metric | Before | After |
| --- | ---: | ---: |
| File area starts, 1440 × 900 | 403.6 px | 92 px |
| Available file browsing height, 1440 × 900 | 453.2 px | 782 px (87% of viewport) |
| Fully visible rows, 1440 × 900 | 8 | 20 |
| File area starts, 1024 × 768 | 526.8 px | 92 px |
| Available file browsing height, 1024 × 768 | 198.0 px | 650 px (85% of viewport) |
| Fully visible rows, 1024 × 768 | 3 | 17 |
| Available file browsing height, 390 × 844 | 668 px | 720 px |
| Fully visible rows, 390 × 844 | 9 | 14 |
| Desktop file row height | 51 px | 36 px |
| Mobile file row height | 65 px | 48 px |
| File table header | 40 px | 30 px |
| Per-file checkbox count in fixture | 46 | 0 |
| Collapsed transfer preview | 390 × 56 px | 360 × 55.8 px |
| Expanded transfer preview, one completed item | 390 × 253 px | 360 × 196.6 px |

The raw visible-control counter includes controls inside every visible file row, and partially visible controls near viewport edges. It increased from 63 to 72 at 1440 × 900, from 52 to 64 at 1024 × 768, and from 30 to 46 on the phone fixture as more rows and their actions became visible. It should not be interpreted as a decrease in total controls. The meaningful reduction is in permanently expanded chrome: two primary rows occupy 92 desktop pixels, and advanced forms and administrative sections no longer consume file-list height. The capture context supports touch, so row action menus remain available without hover.

Representative identical-size comparisons:

- `before-explorer-1440x900.png` / `after-explorer-1440x900.png`
- `before-explorer-1024x768.png` / `after-explorer-1024x768.png`
- `before-explorer-390x844.png` / `after-explorer-390x844.png`
- `before-transfers-1440x900.png` / `after-transfers-1440x900.png`

No before/after network-throughput or timing benchmark was collected by these visual captures. Throughput improvements should not be inferred from the layout measurements.

## Verification

- `tests/explorer-architecture-browser.cjs`: private/public Explorer; compact primary rows; no file checkboxes; search disclosure and context actions after filtering; multi-selection; command availability; column visibility/resizing; sorting; Storage/Activity grouping; Back/Forward/Up; keyboard context menu and focus restoration; unchanged folder records; 1440/1024/390/320 widths; mobile left swipe; five real public uploads with four active and one queued; safe transfer-history clearing.
- `tests/transfer-lifecycle-browser.cjs`: real backend success; stale completed record and reconstruction; dismissal preserving the file; lost finalization acknowledgement; accepted-chunk pause/resume; rapid repeated resume; paused cancellation and reconstruction; unavailable session dismissal; missing original file; zero-byte file; cancellation during finalization; native two-tab Web Locks contention and handoff from the verified accepted offset.
- `tests/platform-contextual-controls-browser.cjs`: no-selection admin controls; two-user selection; tri-state header checkbox; account creation menu; keyboard/outside/Escape behavior and focus; creation dialog; desktop/mobile overflow.
- `tests/platform-consistency-audit-browser.cjs`: Subjects, Learn, Practice, Practice errors, Course map, My progress, Social, My profile, Settings, Help, Users & access, Reported issues and Podcasts at 1440 × 900 and 390 × 844 in light and dark themes. Both before and after runs cover 52 states and report no horizontal page overflow, unnamed visible buttons, unlabelled visible fields or uncaught browser errors. These checks are targeted structural checks, not a full assistive-technology certification.
- `tests/explorer-audit-capture.cjs before|after`: reproduces the stale-completion finding and records screenshots, viewport geometry, rows, controls, transfer dimensions and tree labels.
- Existing browser helpers and the desktop-control/video-metadata regression tests are migrated to contextual selection and menus. Their final execution status is recorded with the release checks; this document does not claim that every historical browser test was run.

## Limits

Uploads do not continue after closing the browser. A genuinely incomplete transfer may require the original local file after a reload or restart because normal browser file permissions cannot be recovered automatically. A verified completed upload never needs reselection. Legacy uploads without an integrity checksum remain accurately marked as unverified rather than acquiring a fabricated verification result.

The lifecycle browser test uses files up to 16 MiB plus a tail to exercise real 8 MiB chunk boundaries and resume offsets. Separate large-file soak results and production-provider checks, when performed, must be reported separately. The before/after fixtures use isolated local storage and a fake Object Storage adapter; they do not validate live Oracle multipart traffic or reproduce the user's private production uploads. Native Web Locks are exercised in Edge; browser support and embedded/private modes may differ.

## Backend and final release verification

Two compatible API additions support the UI and recovery behavior. Upload-status lookup returns 410 for an expired *uploading* session, after access checks; ready files do not expire through this path and no file is removed by lookup. Optional `browse?drive=...&parent=...` filters direct children while retaining the existing permission-ID predicate and pagination. Omitting those parameters preserves all-location browsing. No database migration or storage mapping change is needed.

The full Node suite passed: 272 tests, 263 passed and 9 skipped, no failures. New coverage includes 21 deterministic queue tests and three scoped-search/expiry tests. The integrated transfer-panel browser test exercises the actual picker, four active plus two queued uploads, pause/resume/cancel, route navigation, reload, per-item dismissal and full-manager clearing without deleting destinations. Startup/loading and the migrated desktop-control regression also passed; remaining final browser results are recorded below.

The existing large-transfer soak ran against an isolated local filesystem fixture using concurrent 5,000,000,000-byte Boot and 4,000,000,000-byte Block uploads. Both resumed through an alternate server connection above 2 GB, finalized, downloaded concurrently and matched their full checksums and range responses. Total elapsed time was 160.47 seconds; peak Node process RSS was 265,777,152 bytes (about 266 MB). Upload completion elapsed times from the common start were 110.36 seconds and 97.02 seconds; individual download times were 50.08 and 44.05 seconds. These are local functional/throughput observations, not production internet speed guarantees or a before/after performance comparison. Temporary test data was removed by fixture cleanup. Detailed evidence is in the ignored local `qa-results/library-large-transfer/report.json`.

Copying file content is not added: the existing backend provides moves, not a file-copy operation. No nonfunctional Copy/Paste commands are presented. Duration sorting uses browser-readable metadata; unsupported media retains unavailable duration. Oracle multipart behavior remains covered by existing fake-provider tests rather than a new destructive production-bucket soak. Normal browser closure and same-origin tab reconstruction are tested; an OS-level browser-process crash was not forcibly triggered.

Final migrated browser regressions passed: `library-desktop-controls-browser.cjs` (real advanced-search results, three drives aligned at 900/1024/1280/1440, phone stacking and contextual commands) and `library-design-browser.cjs` (real MP4 metadata, selected-duration totals with unavailable-file exclusion, private/public selection and both themes). The former exposed a legacy 2px card hover lift rather than actual wrapping; compact Explorer drive cards now stay aligned on hover.

The final selection audit also corrected a redraw issue: sorting must retain multi-selection, selected counts and single-item command availability together. The architecture browser regression now selects two items, sorts, verifies both remain selected and Rename stays disabled, then clears the selection.

Playback/viewer regressions also passed: `library-video-mobile-browser.cjs` covers real buffered MP4s, horizontal/vertical layouts, overlay stability, keyboard controls and all twelve speeds; `library-viewers-browser.cjs` covers image/PDF rendering, pagination, zoom/rotation/fullscreen, public PDF access, three viewports and both themes. Downloads retain the native browser download manager; the new panel tracks the platform upload queue and does not invent completion/progress for browser-managed downloads.

## Main implementation files

- `apps/web/public/explorer-chrome.js` and `explorer-architecture.css`: navigation/command composition, contextual popovers, status bar, columns, density and responsive layout.
- `explorer-layout.js`, `explorer-context-menu.js`, `library-organizer.js`, `library-mobile-drawer.js`, `library-video-lengths.js`: row actions, selection, search, existing tree integration, touch navigation and selected metadata.
- `transfer-queue.js`, `transfer-view.js`, `transfer-panel.js`: shared lifecycle, persistence/reconciliation and compact/full transfer UI.
- `library.js`, `public-explorer.js`, `public-upload-queue.js`: private/public adapters and existing operation wiring. Both writable views group folder/text creation under New.
- `platform-ui.js` and `platform-tools.css`: contextual admin account and bulk-access controls.
- `src/platform/library.mjs` and `library-tools.mjs`: compatible expired-session status and scoped-search additions.
- Entry HTML stylesheets, shared icons, browser helpers, new audit/regression scripts and migrated viewer/control scripts complete integration and evidence. There is no new framework, dependency or migration.
