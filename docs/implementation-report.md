# Spaces and native integration

**Implementation review · 14 December 2026**

## Outcome

Spaces are the persistent unit of orchestration. Native Projects remain repositories and checkouts in an environment. A Project can participate in several Spaces and a Space can exist with no Project at all. The primary workflow is to set Goals and answer Actions. Root keeps decisions across Spaces in one ranked queue. Choose a Space to focus on its Goals, conversations and pending decisions. Quiet Spaces stay visible and keep their chosen Orbit arrangement.

The [technical specification](specs.md) describes the product behavior and ownership boundaries. The [upgrade procedure](space-upgrade.md) covers existing Masters and custom widgets.

## Architecture and migration

- Replaced the old orchestration domain across schemas, SQL, RPC, MCP, selectors, prompts, widgets, routes and settings. The names `OrchestrationEngine`, `OrchestrationStore` and `OrchestrationDatabase` describe separate responsibilities. Membership reuses the native scoped Project contract. Branded IDs distinguish native Projects from Spaces.
- Kept the first four database migrations intact. Schema 5 preserves identity, history, rules, permissions, widget placements and native thread references. It also retains the original Space of deferred operations and updates configuration digests for existing widget snapshots. Schemas 6 through 8 add command results and approval invalidation, worker preferences, typed proposals and pending wakes.
- Added an offline upgrade command with preview, database and widget backups, syntax-aware source edits and repeat-run checks. Ambiguous widget code stops the migration. API 4 rejects incompatible peers before applying state. Saved browser and Electron URLs and local layout records are converted at entry.
- Schema 9 moves the global scope to Root and migrates metadata, pending wakes, default board and placement IDs while preserving mutation receipts. The first upgraded Master startup moves the workspace and updates native Project and thread metadata through T3 Code, preserving the IDs and history. The [upgrade procedure](space-upgrade.md) covers conflicts and retries.
- Kept the native session revocation lookup for previously enrolled devices. Those session labels belong to external T3 Code environments and cannot be changed by an Echo database migration. Dropping the lookup could strand a session after revocation.

## Alpha 8 worker coordination verification

Reviewed the [worker handoff](worker-orchestration-handoff.md) against the working tree on 13 December 2026. Base commit `4efa0ee60ee071bd6c3ae77fedd4fd310b00290f`. The local test snapshot predates the Alpha 8 metadata and final CI fixture adjustments. Its 157 non-documentation paths have fingerprint `09856d8a4a11ea8fb7a3fe38647b24505d340770e5b1ff08994319383bb1884c`. To reproduce, sort the union of the paths changed from HEAD and unignored untracked paths, excluding `docs/` and `CHANGELOG.md`. Hash the concatenated UTF-8 records with SHA-256. Each record contains the Git path, a NUL byte, the lowercase SHA-256 of the working file bytes (or `deleted`), then LF. Line endings matter.

### What changed

- A worker run belongs to one machine, thread and assignment revision. SQLite retains the source identity, capture gaps, report revisions and unhandled items across reconnects. A newer run cannot turn incomplete older work into a success. Report readers can request evidence in bounded pages.
- Supported runs request structured reports. Echo also checks legacy reports and prose for remaining work. A bounded job handles analysis separately from the main conversation. Decisions and missing access can open Actions. Evidence and current authority are required to advance work. A completed conversation alone cannot acknowledge a routed request.
- A decision and its delivery intent commit together. Replay compares the operation and payload, rechecks the target and looks for a receipt. A saved answer can still require attention. If Echo cannot tell whether a command ran, it asks for inspection before another attempt. The UI distinguishes a saved answer from confirmed work.
- Schemas 15 and 16 add capture, jobs, delivery, review ownership, operation receipts and proof records. Schema 17 retains Root requests across Space deletion, indexes open reviews and commands, records native message IDs and persists analysis budgets. Keep the automatic pre-upgrade backup. Before rollback, pause dispatch and reconcile pending and uncertain work. Retain the upgraded database. Restoring an older backup alone would discard newer answers and could replay work.

### Acceptance evidence

These entries describe the exercised boundaries. A row can cover part of a scenario. The offline checks do not certify every permutation in the handoff.

| Cases | Observations and limits |
| --- | --- |
| A01–A02 | Dispatch, wire and parser tests cover requested schemas, fallback, malformed output and independent prose. A separate native launch-service test exercised idempotent retry, follow-up, persisted report and stale steer. Stock remote launch relies on instructions and fenced output. The strict steering checks require the overlay. |
| A03–A05 | Native projection and capture tests cover shell-only reads, late replies, holes across more than ten runs, revision changes after reassignment, lost access and restart. Multibyte pages retain source boundaries. Oversized captures can remain explicitly incomplete and need a scoped thread read. |
| A06–A08 | The mixed authentication example yielded the session decision and access blocker. The deployment retained prerequisites. Malformed analysis retried once. The [four-language evaluation](worker-extraction-eval.md) found all 61 labeled items with zero extras and 53 exact replies out of 68. This includes the previously missed preference. The optional model path stays disabled by default. Synthetic transports tested authorization, cancellation, retry and budget limits. |
| A09–A10 | Capture tests cover unresolved and hydrated requests, external resolution, recurring sign-in waits, awaited work and explicit stop racing a reply. Requests that gain private context lose their ordinary reply controls. The server validates the listed manual choices. Private controls stay native. |
| A11–A13 | A burst, partial dispositions, grouped recovery, targeted retry, revised reports, stable item identity and proof checks were exercised. Corrections must match the current source. Failed or declined delegations reopen obligations. Delayed analysis retains its retry without triggering false recovery. Arbitrary paraphrases from different workers can still require reconciliation. |
| A14–A15 | Integration tests cover competing answers, changed checks, stale targets, rollback inside acceptance, restart after commit before send and restart with an uncertain send. A duplicate answer produced one continuation. An interrupted outbound command was not blindly repeated. |
| A16–A17 | Tests cover delayed reviewer registration, findings delivery, stale approvals, late proof, changed owners and uncertain receipts. Root requests keep their destinations and dependencies. A conversational reply leaves a route pending. Expiry and missing acknowledgments are recoverable. |
| A18–A19 | Synthetic Codex and Claude adapter tests exercise role restrictions. Two independent loopback workers exercised HTTP and WebSocket enrollment, overlapping native IDs, changed permissions, disconnects, reconnects and late receipts. Supervised assistance checks scope, machine and expiry. No physical linked machine, live provider, personal browser or phone was used. |
| A20–A21 | Native browser tests and the restarted demo exercised navigation, sidebar appearance, standard and Orbit layouts, Details and private chat. Local evidence includes `.build/worker-v17-demo/02-orbit-details-docked.png`, `.build/worker-v17-demo/03-root-side-chat-details.png` and `.build/worker-v17-e2e/e2e-02-orchestrator-details.png`. A regression test covers notification formatting. |
| A22 | On-disk fixtures upgraded schemas 13, 14 and 16 to 17. A forced checkpoint failure rolled back pending migrations and the backfill. Retry and two restarts preserved the tested associations and counts. |
| A23 | The [offline guard](offline-verification.md) rejected broken fixture setup. Passing guarded integration runs recorded zero attempts to open real adapters, provider processes or external connections. They exercised a real local T3 server from source, built web client, SQLite and synthetic provider over IPC. |

### Verification runs

- All 16 patches applied against the pinned upstream tree in an isolated Git index. Overlay verification checked source correspondence and 1,509 of 1,511 budgeted lines. Type checks, lint, four orchestration evaluations, and the full build passed.
- All 888 default checks passed, including 35 Node preflight and recovery tests, 310 Echo server tests and 433 web tests. The native browser run passed 53 checks. Service and pairing passed. All 11 end-to-end scenarios passed, including the 320px Orbit conversation. The phone assertion now waits for the requested CSS viewport before comparing history visibility against the component breakpoints. The restarted browser demo and standalone demo smoke passed.
- The strengthened Master smoke recorded nine fixture requests. End-to-end recorded 13. The browser demo recorded four before restart and ten after restart. The CLI demo recorded twelve. Each full run required a real scheduler retry, native turn, private clarification, worker analysis and automatic review against the isolated adapter. A one-line synthetic diff for the disposable worker triggered the production review loop. Each run recorded zero real adapter, provider-process and external-connection attempts.
- Earlier overlapping runs hit two widget VM timeouts. The budget was left intact. The clean run passed. Final release checks use the CI and packaging workflows for the tagged source.

### Recovery and verification limits

The first 13 of 23 process-termination tests in `scripts/worker-recovery.test.mjs` terminate a child Master process during observation, report insertion, job insertion, Action insertion, analysis commit, wake reservation, wake dispatch, decision commit, transition to sending, external acceptance, receipt write, transition to waiting and completion. Each test opens the same SQLite file again, replays the answer, verifies integrity and counts commands using a separate synthetic receiver log. Each recovered case had one result for the original run, one decision record and one received command. Loss of the acknowledgment or interruption during the receipt write produced a visible delivery check. Other tests cover migration rollback, unavailable sources, conflicting answers and old runs returning late.

Ten additional tests terminate the process at review intent, registration, completed registration, findings, forwarded receipt, review completion, check proof, Root request, Space response and Root acknowledgment. They reopen the database to check atomicity and recovery. Separate delay tests exercise owner changes, uncertain commands and late acknowledgments. Unexplored combinations of failure timing and network behavior remain possible. When a receiver cannot prove acceptance, Echo requires inspection before a repeat.

The older route test could detect an installed Codex CLI, open an app-server and start a thread to negotiate MCP. It never requested a model response. It now tests role configuration and the tool list directly against loopback. A separate version probe in a temporary home unexpectedly selected upstream tests. The process group was stopped. The environment was sanitized but neither the probe nor the legacy handshake had fixture counters. There is no evidence of a billed turn. Historical usage cannot be established from these checks. Linux network namespace isolation received a syntax check on Windows. The desktop package, real provider quality and a live remote Goal journey remain unverified. The linked second machine was unreachable. The dedicated synthetic benchmark dry run made no requests. No authorized paid evaluation profile was supplied.

## Worker coordination and sidebar appearance

The Master stores one result per worker run with its original assignment revision. Worker reports keep decisions, tasks and blockers separate. A compact wake can cover many results, each with its own progress, retry count and evidence. Reconciliation checks live requests and revisits unhandled results after restarts. Accepting a Goal proposal activates only the reviewed checks. A later change to those checks requires fresh review.

The Orchestrator panel has Workers, Activity and Side chat in both layouts. The header opens customizable Details. Remote controls check the current assignment and run. Private clarification lives in a separate thread. An explicit handoff copies a selected response into a draft or an Action.

Appearance migrates existing device settings into independent section and card editors. Resets leave manual order, groups and Orbit clusters intact.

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

The 20 patches apply in order to the pinned upstream tree. The additional integrations support the native workspace onboarding and machine settings, local desktop services and scoped device sessions, including native tests. The additional integrations share T3 Code’s sidebar row editor, connect worker navigation and restrict the tools exposed to coordinator and clarification sessions. The sidebar integration adds native Active grouping, Project filtering, keyboard behavior and the thread breadcrumb menu. Draft reuse and promotion preserve the initiating workspace. The patch set covers the app root, sidebar, thread destinations and metadata, server mounting, desktop role, branding, Orbit presentation, native composer actions, settings and the native task scheduler. The submodule contains no local source edits. Updated the lockfile, toolchain handling, release checks, native app typechecking and Windows packaging for this pin.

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

### Workspace setup and machine access

The [workspace guide](workspaces.md) covers the new setup, switching and recovery flows. A fresh Windows profile started without a server. We created two local hosts, checked their independent environment identities and endpoints, and switched between Board and Orbit with different unsent drafts. Reopening the app restored the selected workspace and route. Stopping, backing up, restoring and archiving the second workspace left the first available. This test uses the Electron bundle and a disposable profile. It does not change OS login settings.

Chromium checks cover interrupted setup, two windows with separate selections, rename, invitation confirmation at phone width, damaged settings, explicit offline switching and access revocation. Native tests cover Map and List integration, pairing links and proof-bound session renewal. A separate physical Linux test ran stock T3 Code through an SSH tunnel, verified independent device and workspace grants, and checked that a failed revocation remained pending until an administrator revoked the target session. It did not expose a public listener or use a real provider account.

### Worker coordination and appearance

The default suite passed 721 tests, including repository and migration checks. All four workflow evaluations passed. The buried-question evaluation reads a worker reply through the fleet mirror and checks the resulting Action. Additional regressions cover overlapping reports, unanswered items after restart, stale retry decisions, changed Goal checks, slow operations and Root notification recovery.

The built Master smoke test loaded the Root and Space worker overviews before provider setup. It also checked the Space tool list, pairing, SSE, widgets and revocation. The browser suite exercised both navigation modes, responsive Details, sidebar customization and a native side chat. The offline fixture substitutes clarification output and disables automatic provider turns. It validates routing and persistence without assessing model quality.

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
- Browser and desktop tests used isolated profiles and local services. They do not prove compatibility with every remote provider or physical device. An early browser run allowed a synthetic Goal to start a provider turn. The harness now isolates provider settings and credentials and blocks live sessions. The passing offline run did not test a real microphone, external production worker or cross-device deployment.
- Restricted sessions support the Codex and Claude Agent adapters. Other adapters are refused until they can enforce tool isolation. Prose extraction is heuristic. Every worker report requires a final review so an unrecognized question still reaches the coordinator.
- One Windows startup run during concurrent builds failed with `EPERM` while the native settings writer was replacing a file in a temporary profile. Two consecutive runs of the same packaged binary with fresh profiles passed. A separate packaging attempt encountered a busy staging executable during Electron configuration. The final package, native startup and UI runs passed. The cause of the Windows file locks was not established. The upstream writer already bounds retries and protects against conflicting updates.
- Windows x64 was the available desktop platform. macOS, Linux desktop and mobile packaging were not run. The Linux container check concerns the server. The focused upstream tests supplement Echo’s own suite. The entire unrelated upstream test matrix was not run.
- Alpha 6 uses the standard Echo desktop update channel. The [upgrade guide](space-upgrade.md) covers backups and the coordinated API 4 upgrade.
