# Spaces and native integration

**Implementation review · 12 December 2026**

## Outcome

Spaces are the persistent unit of orchestration. Native Projects remain repositories and checkouts in an environment. A Project can participate in several Spaces and a Space can exist with no Project at all. The primary workflow is to set Goals and answer Actions. Root keeps decisions across Spaces in one ranked queue. Choose a Space to focus on its Goals, conversations and pending decisions. Quiet Spaces stay visible and keep their chosen Orbit arrangement.

The [technical specification](specs.md) describes the product behavior and ownership boundaries. The [upgrade procedure](space-upgrade.md) covers existing Masters and custom widgets.

## Architecture and migration

- Replaced the old orchestration domain across schemas, SQL, RPC, MCP, selectors, prompts, widgets, routes and settings. The names `OrchestrationEngine`, `OrchestrationStore` and `OrchestrationDatabase` describe separate responsibilities. Membership reuses the native scoped Project contract. Branded IDs distinguish native Projects from Spaces.
- Kept the first four database migrations intact. Schema 5 preserves identity, history, rules, permissions, widget placements and native thread references. It also retains the original Space of deferred operations and updates configuration digests for existing widget snapshots. Schemas 6 through 8 add command results and approval invalidation, worker preferences, typed proposals and pending wakes.
- Added an offline upgrade command with preview, database and widget backups, syntax-aware source edits and repeat-run checks. Ambiguous widget code stops the migration. API 4 rejects incompatible peers before applying state. Saved browser and Electron URLs and local layout records are converted at entry.
- Schema 9 moves the global scope to Root and migrates metadata, pending wakes, default board and placement IDs while preserving mutation receipts. The first upgraded Master startup moves the workspace and updates native Project and thread metadata through T3 Code, preserving the IDs and history. The [upgrade procedure](space-upgrade.md) covers conflicts and retries.
- Kept the native session revocation lookup for previously enrolled devices. Those session labels belong to external T3 Code environments and cannot be changed by an Echo database migration. Dropping the lookup could strand a session after revocation.

## Sidebar grouping and Action navigation

Project links make checkouts eligible for new work. Schema 11 records assignment independently of management, using a machine and native thread ID pair. API 4 delivers the assignment in snapshots and changes. The migration keeps explicit choices and conflicting work links outside any automatic reassignment. The membership baseline is available to machines that reconnect after the upgrade. Moves preserve the native conversation and require current authorization for later work.

The native scrolling list contains the full Action queue, Spaces or Goals, drafts, pinned threads and the native shelves. Active starts closed. Native requests and the current conversation stay visible. Scoped Settled totals use a continuation indicator when the native server supplies only a Project-wide count. Exact matching totals become available as history loads.

Navigation stores the originating collection separately from the owner of the current Action. Root, Space, Goal, worker and Orbit queues retain that context across the pager and automatic advancement. Closing a detail restores the originating route. Search and Project selection stay local to the workspace. Snoozed decisions are available through the orchestrator’s Actions panel.

## Sidebar and Board controls

The Orchestrator title switches between Root and active Spaces in both views. The picker shows pending counts and leaves management commands in the sidebar. Changing workspaces pushes a route into history, restores the native thread and isolates the panel search, tabs and draft. The shared panel exposes Actions, Goals and read-only History. History uses project-scoped conversation records on the Master and opens transcripts separately from the live composer.

Standard and Orbit mount the same Orchestrator split view. Its header moves the window controls into the tab strip when docked. T3’s resize handle and drag logic use the available workspace width, including changes when the sidebar returns. On narrow screens the panel opens as a sheet. Orbit’s Expand and Shrink icons control fullscreen independently of the panel’s maximize and restore buttons.

The sidebar uses the native pointer sensor for dragging Actions, Spaces, Goals and their groups. The target line shows an insertion position. A highlighted row accepts a group drop. Section layouts are local to the device and scoped by Master and workspace. Reset order and groups restores server order for that section. The sticky header uses the sidebar grain. Spaces and Goals use native collapsible section headers. The toolbar pickers handle creation even when the sections are empty. Counts stay visible next to the disclosure chevrons, including on hover and keyboard focus. Space and Goal rows keep their pending counts visible and expose commands through right-click or Shift+F10.

Both Board views use the same tab controls and full-width composer fade. The Action footer has its own layout row, keeping scrolling text behind the native scroll fade. Goal creation and editing use the same calendar. A newly chosen due day uses 17:00 local time. Reopening and keeping an existing date preserves the original deadline.

## Native integration and UX

| Area | Result |
| --- | --- |
| Sidebar | Root shows separate Spaces and Projects controls beside New Thread. Both use the native search input, virtualized list, selection badge and row controls. The Root picker lists Add space, Root and active Spaces. Inside a Space, the Goals button takes its toolbar position. Search opens a Goal by title. Add goal creates one in the current Space and All goals returns to its default board. The full Space switcher above search opens that Space’s Orchestrator from its first item. Boards, New goal and Space settings follow. Search separates these shortcuts from the Space list, stays visible while scrolling and prioritizes matching Space names. Short menus expand to fit these shortcuts while long lists use virtualization. The global breadcrumb uses FolderRoot alone. The Space switcher and corner menu pair it with **Root**. The Orchestrator title opens the conversation picker. The composer keeps its BotMessageSquare icon and shows a pressed state in the conversation. Selecting a workspace on a Board opens its Orchestrator. Space settings appear in the upper right. Action and Space cards keep their metadata and hover controls within the same bounds. The native empty Projects footer is gone. |
| New Thread | The orchestrator is the first general destination. Scoped Projects and scratch work remain available. Direct native Project commands retain their existing context. Internal workspaces are hidden from discovery. |
| Custom widgets | Board and library build forms and Widget Studio share the native icon picker. Migration 010 stores optional icon, title and description overrides. Rebuilds and restores preserve these choices. Exports apply them to the shared copy. |
| Internal titles | Hidden Projects and their conversations share titles such as `Echo Orchestrator`, `Echo Orchestrator - Kestrel` and `Echo Widget - Deployment Monitor`. Titles follow Space and widget renames. |
| Settings | Restored the native shell, Project settings and supported Labs features. Settings → Spaces opens the All spaces overview, with a Space selector, creation action and grouped list. The selected Space uses the Project layout for its info notice, name, icon, pin and archive controls. Name and description save independently on blur. The active Master stores Space settings and Orchestrator conversations. Spaces lists every linked Project and preserves the native settings scope. Orchestrator provider setup targets the Master. Added Space search entries, lifecycle, Project links, policy and budget controls, provider effort options, board order and appearance. Removed the duplicate settings shell and standalone rules screen. |
| Identity | Native icons, monograms and emoji share one rendering path with normalized, authenticated images. Orbit crops each uploaded image to fill its circular disc in the overview, Space and Goal views. The feed carries a digest. The decoder and server enforce separate validation limits. The native icon picker loads only when opened. |
| Boards and Orbit | Preserved explicit board selections after changing the default. Removed automatic Idle grouping. Preserved manual clusters and separated layouts by Master. Added keyboard arrangement, aligned the selector icons and text, and reduced repeated collision work for large diagrams. |
| Conversations | Board and Orbit share composer controls and the square conversation button. A pending question or approval opens in its conversation from a compact prompt. Ask first and Back to answer preserve separate drafts, including when returning with Escape. |
| Utilities | Issues and Pull Requests retain the Echo breadcrumb and the standard history arrows in Orbit. Returning restores the previous workspace and focus. |

## Other corrections

The review covered approval binding, stale state after reconnects, verifier invalidation, retry identity, worker enrollment, widget import permissions and failed Git commits. The host now applies the same grantable-scope filter as the enrollment service and fails closed on empty scope sets. Concurrent first opens and automated wakes share one persistent conversation. Older cached responses cannot hydrate the new client. A background service no longer prints pairing credentials during startup.

Testing exposed two further regressions. The Widget Studio header condition also matched the library’s trailing slash, which removed its breadcrumb and close control. The Labs view advertised unavailable guest links. Both were corrected in the native integration and covered by the browser run. The native settings search now carries the selected Space into the target and retains the query when clearing the temporary highlight. Visual inspection also caught a truncated daily wake limit. The shared policy number control now fits the full range, and the browser suite measures the space available for the formatted maximum.

The native sidebar tests caught unrelated thread rows rendering again after switching threads or opening the terminal. Passing the layout to a changing scope object had prevented React Compiler from reusing it. The metadata hook now reads the layout separately. The focused browser tests and seeded demo regression are part of CI.

## Demo and Project discovery

Reproduced a new Project appearing in the thread header while the sidebar still said it had no Projects. The filter treated every path under `~/.echo` as internal. Native Projects created in the demo live under that directory. The filter now recognizes internal identities and reserved workspaces, and the launchers disable automatic registration of the working directory. Project names alone never establish an internal identity.

The demo previously cleared its data directory on each ordinary launch. It now reopens the existing workspace. `npm run demo -- --fresh` creates a separate sample without modifying the existing Projects. It cannot restore files already removed by a previous launch. The demo and verification scripts allow up to 90 seconds for initial migrations. They read complete pairing links from each output stream separately and redact tokens before retaining diagnostics.

## Upstream

The [manifest](../overlay/manifest.json) pins [T3 Code v0.1.16](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16). The upstream stable tag resolves to the same commit as the previously used nightly, `64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff`. The generated server and web packages use the pinned stable version. Echo supplies the desktop and web release channel separately. The sidebar and Send button now follow the Echo build and the existing appearance override, independently of the connected server.

The 14 patches apply in order to the pinned upstream tree and use 1,243 changed lines, including native tests. The budget permits 16 patches and 1,243 changed lines. The sidebar integration adds native Active grouping, Project filtering, keyboard behavior and the thread breadcrumb menu. Draft reuse and promotion preserve the initiating workspace. The patch set covers the app root, sidebar, thread destinations and metadata, server mounting, desktop role, branding, Orbit presentation, native composer actions, settings and the native task scheduler. The submodule contains no local source edits. Updated the lockfile, toolchain handling, release checks, native app typechecking and Windows packaging for this pin.

## Alpha tester follow-up

| Report | Implementation |
| --- | --- |
| #4 Worker model | Shared model selection on local and linked machines with an explicit approval for an override and an Action for missing configuration |
| #5 Worker archival | `echo_archive_thread` settles only finished Echo workers still managed by the same Space and bound to the reviewed run |
| #6 Schedules | Native schedule tool, service, settings and tests cover permissions, effort, model, workspace, listing and edits |
| #7 Windows proof | Argument arrays and explicit shell mode, approval invalidation, retained failure evidence and regression tests for child exit status |
| #8 Housekeeping | Completion detection, progress tracking, confirmed deletion cleanup, and `echo_propose_goal_change` with confirmation against current checks |
| #9 Rules | Published `suggestedRule` and `echo_propose_rule`, with settings authorization and restrictive policy choices |
| #10 Thinking indicator | The Master reconciles unfinished wakes on startup and expires stale deliveries even when the Space stays idle |

A stock worker can prune old Project removal events. When native proof is unavailable the membership remains until manually unlinked. Supervised assistance launches a tracked approval-required worker using available browser tools on the chosen machine. It does not provide unattended desktop control, intercept messages or enter credentials.

## Verification

### Orchestrator switcher

The switcher build passed 527 default tests, all 11 end-to-end scenarios, lint, type checks and overlay verification. The seeded demo switched between Root, Kestrel and Loftline by keyboard and pointer. It verified distinct conversation IDs, unsent drafts, sidebar scope, pending counts and panel searches across Back and Forward. It checked the breadcrumb at 1,440, 390 and 320 pixels. A Windows file rename failed during the first isolated server restart. The full demo passed on a fresh profile. These checks used local conversations without a signed-in model provider.

### Sidebar, Board and calendar verification

The rebuilt source passed 525 default tests, 52 native Chromium cases, all 11 end-to-end scenarios and the seeded demo. Type checks, lint, branding and overlay verification passed. The demo exercised drag cancellation, nested groups, keyboard moves, persistence across reloads, order reset and queues of up to 500 Actions. It also checked that a Project shared by two Spaces retained both links across a restart and kept the remaining link when one was removed.

The browser checks cover both Board layouts, tab spacing, the composer fade and bottom inset, circular images, Action controls and the Goal calendar. The calendar logic passed in Europe/Paris, America/Los_Angeles and Pacific/Kiritimati. Mobile checks used responsive Chromium views. At 320 pixels the check controls wrap below the text, and native selectors replace the wide completion and schedule controls.

### Initial sidebar grouping verification

The source build passed 511 default tests, 52 native Chromium cases, lint, type checks, branding and overlay verification. The demo exercised 0, 1, 8, 50 and 500 open decisions by substituting snapshots in a disposable browser profile. It checked the sticky header, one-click collapse, position restoration, Goal discovery, cross-Space navigation, reload, keyboard and inline snooze, Undo and sibling selection. The end-to-end suite also checks that snoozing moves a decision from the sidebar to the existing orchestrator panel and that waking it restores the card.

Assignment coverage includes shared Projects, promotion on another machine, cancellation, stale moves, conflicting work associations, approval invalidation, reconnects and a restart during migration. The tests used local databases, native browser fixtures and simulated remote workers. Live remote machines and existing user profiles were excluded.

An Orbit rerun showed initials in place of a previously loaded Space image after a layout change. The image loader now retries unavailable images up to three times and cancels pending retries when the Space or Master changes. The demo returns an empty first response and verifies that the second request restores the image without a reload. All 11 end-to-end scenarios passed on the rebuilt app. The local Master smoke test passed, including authenticated startup, the event stream, widget execution and device revocation.

### Root and Space header follow-up

The updated source build passed 483 default tests, 51 native browser tests, lint, type checks, branding and overlay verification. The demo checks the 16px gap before the Board tabs, orchestrator navigation, the selected settings scope and the expanded and collapsed sidebar. It clicks the sidebar Back and Forward buttons on Root and Space Boards and checks they fit beside Echo at minimum width. It opens a Project shared by two Spaces from both a Space and Root. The thread path and the native toolbar are measured at 1,440, 390 and 320 pixels. The end-to-end suite also checks Goal, Action and Orchestrator paths, custom Space images and the native thread panel.

### Initial Spaces integration

These results record the Spaces and v0.1.16 integration before the Root migration. The Windows installer and Linux container entries refer to the initial integration pass. Follow-up checks used the source build with disposable profiles. Live third-party accounts and user credentials were excluded.

| Check | Result |
| --- | --- |
| Clean overlay, lockfile, branding and source correspondence | Passed against v0.1.16 |
| Lint and typechecking | No applicable lint warnings or errors across 259 files. All four packages and native web, desktop and server apps passed typechecking. |
| Repository and migration tests | 8 passed, including split pairing links, release stage selection, demo persistence, upgrade preview, backups, history preservation, repeat runs and refusal to overwrite dirty widget sources |
| Package tests | 166 passed across contracts, client runtime, widget SDK and server |
| Native layout, web, server and desktop integrations | 3 native layout, 259 web, 16 server and 16 desktop tests passed. |
| Focused upstream browser fixtures | 51 browser cases passed across eight files, including sidebar, draft, shortcuts, command palette, native schedules and supervised Action decisions |
| Orchestration evaluations | 4 of 4 synthetic cases passed, covering buried questions, untrusted instructions, completion and branch policy |
| Live service | Authenticated startup and pairing, stream snapshot, 20 Space-scoped MCP tools, sandbox execution, widget export, enrollment and revocation passed |
| Browser entry points | All 11 end-to-end scenarios passed with synthetic data. Checked pairing, native thread creation, boards, goals, settings, widgets, actions, thread panels and Orbit. |
| Seeded demo | Created a native Project, selected it in Space settings, linked it, reloaded and restarted the server. Verified the link again after pairing. Checked control bounds, label alignment, narrow views, Ask first and draft retention. |
| Linux | The multi-stage server container built and its packaged CLI startup check passed. The build used cache-only output. |
| Windows x64 | Built an unsigned NSIS installer, verified the artifact SHA-256 checksums and the updater SHA-512 entry, and tested the local and packaged Electron application using temporary homes and isolated renderer profiles. |

The default test command ran **468 tests** in this pass, including native integration cases. The browser harness, service test and evaluations ran separately.

## Visual and desktop review

Inspected light and dark captures of the cross-Space overview, Space settings, image rendering, Orbit, Board and conversation states. The browser suite exercises 390, 1,024 and 1,280 pixel widths as well as a wider desktop viewport. It samples opacity, position and size across composer animation frames, verifies draft retention and checks sidebar visibility through utility navigation. A 5,000-row fixture checks scoped thread selection while retaining the original native row objects.

The Windows UI run uses a temporary application profile and the packaged backend. It verifies creating a Space, opening the native icon picker, uploading and reloading an image, changing the default board, navigating between settings, a Board and Orbit, and opening an Alpha 5 bookmark in Electron hash history. It also checks that pressing Enter in native settings search scrolls to the selected Space’s Boards section. The packaging smoke checks native modules, the actual SQLite implementation and sandboxed TypeScript widgets.

## Limits and release decisions

- No user installation was opened or migrated. The upgrade was exercised on synthetic data. Back up the Master and use the offline tool before updating both users. Custom integrations with indirect or ambiguous SDK access may need a manual edit identified by the dry run.
- Native drag, pin and pagination rules constrain the available section orders. Thread metadata is optional and hidden by default. Appearance choices are device preferences.
- Browser and desktop tests used isolated profiles and local services. They do not prove compatibility with every remote provider or physical device. No live paid model session, real microphone, external production worker or cross-device deployment was used.
- One Windows startup run during concurrent builds failed with `EPERM` while the native settings writer was replacing a file in a temporary profile. Two consecutive runs of the same packaged binary with fresh profiles passed. A separate packaging attempt encountered a busy staging executable during Electron configuration. The final package, native startup and UI runs passed. The cause of the Windows file locks was not established. The upstream writer already bounds retries and protects against conflicting updates.
- Windows x64 was the available desktop platform. macOS, Linux desktop and mobile packaging were not run. The Linux container check concerns the server. The focused upstream tests supplement Echo’s own suite. The entire unrelated upstream test matrix was not run.
- Alpha 6 uses the standard Echo desktop update channel. The [upgrade guide](space-upgrade.md) covers backups and the coordinated API 4 upgrade.
