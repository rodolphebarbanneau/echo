# Echo technical specification

**Revision 13 · 13 December 2026 · API 4 · SQLite schema 17**

The build targets [T3 Code v0.1.16](https://github.com/pingdotgg/t3code/tree/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff). The [manifest](../overlay/manifest.json), submodule and workspace lockfile form one pin. See the [upgrade procedure](space-upgrade.md) for existing installations and [implementation report](implementation-report.md) for validation and limitations.

## 1. Product and ownership

Echo coordinates work across T3 Code environments. A person should be able to tell what needs a decision, which outcomes have evidence and which threads the system may steer. A quiet Space remains useful as a durable home for Projects and conversations.

| Owner | Responsibilities |
| --- | --- |
| T3 Code | Environments, Projects, checkouts, credentials, sessions, threads and groups, provider configuration, source control, worktrees, terminals, diffs, issues, pull requests, native editors and settings |
| Echo Master | Spaces, memberships, orchestration policy, goals and proofs, decisions, activity, boards, widgets, fleet coordination and durable state |
| Echo client | Connection lifecycle, Space context, projections, device preferences and the presentation of server state |
| Worker | Native execution in a selected environment under that environment’s permissions |

Build inside the native application. Extend an existing control, store, route or service when it owns the behavior. Keep the upstream source pristine. Put new orchestration logic in the smallest applicable Echo package. A patch should connect a native extension point to that implementation. A replacement sidebar, settings router, chat surface, duplicate thread database or parallel group model would create two owners of the same state.

## 2. Domain model

### 2.1 Vocabulary and identity

| Concept | Durable identity | Meaning |
| --- | --- | --- |
| Root | `spaceId: null` | Cross-Space overview and its own orchestrator, shown as **Root** in navigation |
| Space | `SpaceId` | Persistent context for work with its own preferences, boards, goals and orchestrator |
| Project | `ScopedProjectRef` | A native Project addressed by environment and `ProjectId` |
| Membership | `SpaceProject` | A Space ID, scoped Project reference and time of linking |
| Thread | `ScopedThreadRef` | A native conversation on an environment |
| Thread group | Native group on a thread | A user-visible relationship between native conversations |
| Goal | `GoalId` | An outcome owned by one Space |
| Check | `GoalCheckId` | A criterion with a human or verifier decision and evidence |
| Action | `ActionId` | A decision, request, review or failure with a lifecycle |
| Effect | `EffectId` | A proposed or executed operation, its authority and gate result |
| Board | `BoardId` | Ordered collection of widget placements at Root or inside one Space |
| Widget | `WidgetId` | A built-in or custom implementation that may be placed on multiple boards |

`SpaceId` and native `ProjectId` have distinct brands. Use `spaceId` for ownership. A native `projectId` requires its environment even if the application has only one machine. Persisted IDs are opaque. An existing Space may have an ID generated before the naming change. Never derive meaning by inspecting that prefix.

A Space can have zero or many Projects. The same Project can belong to several Spaces. Membership, thread management and visibility are independent. Linking a Project gives it a place in navigation. It grants no automatic right to write to its threads. Removing a link leaves native content untouched. An explicitly assigned thread can stay visible after unlinking.

### 2.2 Resolving context

A navigation origin selects the sidebar workspace. The saved assignment selects the thread owner independently of management. Only when creating new work, prefer the initiating eligible Space and use a unique active membership from Root. Ambiguity must never silently select the first Space. Use Root or request a destination when a decision requires an explicit owner. Ignore archived memberships for active navigation. Reconcile persisted selections only after hydration. Empty, offline and still loading are different states.

A worker launch may request the native group of an existing authorized managed thread in that environment. Validate the reference on the server. Preserve the native group identity through the launch effect and host command. Reject unrelated references. Keep native group expansion, pinning and filtering behavior, including the native Labs switch.

## 3. Runtime architecture

### 3.1 Packages

| Source | Contract |
| --- | --- |
| [contracts](../packages/contracts/src) | Effect schemas, branded IDs, RPC method and permission tables, deltas and MCP data |
| [server](../packages/server/src) | OrchestrationEngine, OrchestrationStore, OrchestrationDatabase, OrchestrationMcpServer, policy gate, fleet and widget execution |
| [client runtime](../packages/client-runtime/src) | Transport, snapshots, ordered deltas, lifecycle, replay protection and pure selectors, independent of the DOM |
| [widget SDK](../packages/widget-sdk/src) | Typed widget context, validation and authoring tools |
| [server integration](../overlay/server/src/echo) | Host services, native command dispatch, HTTP routing, origin checks, session and scope binding |
| [web integration](../overlay/web/src/echo) | Native presentation, routing, sidebar composition, settings, Orbit and conversations |
| [desktop integration](../overlay/desktop/src) | Local role, application identity, updates, packaging and platform behavior |

Use product prefixes for boundaries such as `@echo/*`, `echo.*`, `echo_*`, environment variables, storage keys, host adapters and branding. Within a domain use names that describe responsibility. Prefer native contracts and existing Effect schema conventions over structurally equivalent new types.

### 3.2 Connection and state

The Master exposes authenticated JSON RPC at `/api/echo/rpc` and a server-sent event feed at `/api/echo/events`. The client begins with `echo.hello`. Require API 4 before snapshot or stream setup. Surface an actionable incompatibility error on mismatch. Use the advertised capabilities and actual session rights for availability. The server enforces each method’s required scope.

The snapshot field `rootOrchestratorThreadId` and change event `root_orchestrator_thread` identify the Root conversation. A null thread ID clears the binding. The widget tools use `placeOnRootBoard` to request placement on the default Root board.

A snapshot includes Spaces, memberships, goals, checks, links, actions, policies, boards, widgets, managed threads, fleet state and a revision. Apply changes in revision order. Advance a cursor only after applying a valid change. Request a fresh snapshot after a gap, invalid event or stale cursor. Ignore work from a superseded connection. Bound connection retries and allow a fresh attempt after pairing. Do not retry a user mutation merely because the stream reconnects.

Mutations have client-generated IDs. Bind retry receipts to the authorized actor and method. Concurrent calls for the same operation must share an outcome. Preserve receipts across restarts without replaying sensitive credentials or objects from an incompatible schema. A change to the requested effect requires a fresh approval.

### 3.3 Native host and workspaces

The Master uses native services and commands to create and open internal conversations. A newly created Space works before a provider is configured. Create the internal workspace and thread when needed, deduplicate concurrent opens, and reuse the stored thread on subsequent visits. Restore registered workspaces with the current loopback endpoint and tokens on restart.

Use the same title for the hidden native Project and its conversation. Assign thread titles manually, reuse the convention on rotation and synchronize titles when a Space or widget is renamed.

| Scope | Workspace relative to the Echo home | Example title |
| --- | --- | --- |
| Root | `orchestrators/root/` | `Echo Orchestrator` |
| Space | `orchestrators/<spaceId>/` | `Echo Orchestrator - Kestrel` |
| Widget builder | `widget-builders/<slug>/` | `Echo Widget - Deployment Monitor` |

Keep all internal Projects and threads out of user-facing lists, switchers, search and launch candidates. Retain direct record access so the native conversation, composer, history and tool integration work. Distinguish scratch destinations from internal Projects. Never claim an arbitrary repository based on a matching directory basename.

## 4. Persistence and upgrades

The Echo home owns `echo.sqlite`, orchestration workspaces, widget repositories and backups. Access native work through T3 Code. Only one running Master should own an Echo home.

1. Keep historical schema migrations immutable. Back up the existing database and apply pending migrations in order. Schema 6 invalidates old automated command proof. Schema 7 introduces the worker model preference. Schema 8 stores typed proposals and undelivered Space updates.
2. Rename the owning tables to `space`, `space_project` and `space_policy`. Update child references and add a reverse index for native Project membership. Derive initial order deterministically and retain original IDs, timestamps and native thread references.
3. Preserve action history, approvals, effect authority, wake ownership, budgets, board placements and widget IDs. Upgrade structured keys in stored documents. Abort on collisions. Leave user prose and native IDs unchanged.
4. Discard old cached response bodies while retaining mutation receipts. Advance the revision. Responses from an earlier API must never overwrite API 4 state.
5. The offline tool also inspects widget source without executing it, previews changes on a temporary database and writes versioned widget edits with recovery copies. A database transaction cannot roll back Git. Keep the recovery copy until the migrated installation has been verified.
6. Migrate browser state on first access. Retain a selected Space and real manual clusters and positions. Retire only synthetic Idle layout data. Isolate Orbit state by Master. Never claim another Master’s layout based on an empty initial snapshot.
7. Schema 9 migrates Root metadata, pending wakes, the seeded board ID and its placement IDs once. On first startup the Master moves `orchestrators/home/` to `orchestrators/root/`, updates the native Project path and synchronizes internal titles through T3 Code. Preserve native IDs. If both directories exist, stop without merging them. Keep the migration pending until the native updates succeed.
8. Schema 14 records worker results, operation receipts, routed requests and the exact checks shown for Goal acceptance. Reconcile current native requests on reconnect. Recover the most recent eligible managed result from the prior seven days without reopening earlier approvals or transferring another Space's results.
9. Schema 15 persists the capture boundary for each assignment revision, native source history and recoverable gaps. Moving a thread back to its original Space must not authorize intervening runs.
10. Schema 16 stores jobs, disposition history, receipts, pending deliveries, proof references, review ownership and Root acknowledgments. Back up the database before migration. Roll back the upgrade on any failed checkpoint. Preserve new decisions and inspect outstanding commands before reverting to an older installation.
11. Schema 17 retains the original Root route when a destination disappears, records native message identities for reconciliation and tracks dedicated analysis usage. Preserve unanswered routes, ownership revisions and uncertain commands across migration and restart.

Canonical links use `/echo/spaces/$spaceId`, `/boards/$slug`, `/goals/$goalId` and `/orchestrator` beneath that root. Orbit uses `/echo/orbit/spaces/$spaceId`. Settings uses `/settings/spaces?spaceId=…`. Upgrade saved Alpha 5 links once, before history initialization, including Electron hash routes. Replace the current history entry and preserve the board, query, anchor and browser state. Only an explicit old Echo setting identifies an old Space settings link. Native `/settings/projects` keeps its own scope.

## 5. Functional requirements

### 5.1 Spaces and settings

Use the native Settings shell, navigation, search registry, scope boundary, typography, sections, keyboard focus and close behavior. Keep the native Project page. Open Space settings directly on the selected Space and show the native scope selector at the top. Spaces and Widgets have dedicated entries. Studio adds editing actions to its own breadcrumb row only for an actual widget slug. The library retains the native settings header. Hide unsupported cloud account or guest-sharing controls consistently in navigation and search. Keep the supported native Labs options.

Open the selected Space from the switcher, context menu, Board header, Orbit, command palette or a direct link. Settings search exposes sections for appearance, Project links, rules and boards. Without a Space ID, show **All spaces**, **Choose a space**, **Add space** and the **Your spaces** list in the native Projects settings layout. The active Master owns Space settings, memberships and each Orchestrator’s native thread. Show only the Space selector. Preserve the native Project and environment selection for other settings pages. List all linked Projects with their own machines, including disconnected checkouts. Return to the overview with **All spaces**. Preserve pending settings search targets through selection. Handle unavailable IDs, service disconnects and archived Spaces explicitly.

| Section | Behavior |
| --- | --- |
| Selected Space | Follow the Project page layout with the Space selector, info notice and one group containing Name, Space icon, Pin and Archive. Save the name on blur or Enter. Use the native icon picker and file controls. |
| Details | Save the optional description on blur or Ctrl/Cmd+Enter. Change or reset the accent independently of the icon. Open the Space and inspect creation and update dates. |
| Projects | List only linked Projects, including unavailable checkouts. Open native Project settings or unlink from just this Space. |
| Orchestration | Choose an available provider and model, set a supported reasoning effort or use the model default |
| Workers | Configure runtime permissions, preferred machines and execution order |
| Reviews and automation | Configure routine work, review rounds, allowed merge targets and protected branches, with consequences visible |
| Rules and budgets | Manage learned preferences and execution limits, expose customized values and reset budgets |
| Boards | Create, rename, reorder, make default and remove custom boards |
| Lifecycle | Archive reversibly, restore or confirm permanent deletion of Echo-owned data |

Within a Space, **Add project** opens a searchable native palette. Search all eligible Projects by name, machine or path, including those linked to other Spaces. Check existing links and prevent duplicate selection. Offer **Open local folder…**, **Create new project…** and **Clone repository…** through the native machine and source flows. Link the resulting Project to the initiating Space without starting a draft or changing other memberships. A local folder does not need Git. Root and draft project pickers retain their native behavior.

The primary Space identity component is `SpaceIcon`. Reuse the native icon schema and picker for named icons, emoji and monograms. Fallback initials respect Unicode graphemes. In Orbit, center uploaded artwork and crop it to fill the existing circular disc without a color backing. Preserve the inset for glyphs and the normal icon shape everywhere else. Icon and image changes must be reflected after a single state update across all subscribed surfaces.

Accept PNG, JPEG and WebP files by selection or drop. Inspect headers before decoding, enforce 5 MiB, 8,192 pixels per side and 16,777,216 total pixels, and reject unsupported formats. Draw a proportional bitmap at most 256 pixels per side into a new transparent canvas. Preview the resulting PNG before committing it. The server independently validates the normalized PNG and stores it with a digest under the Space. Only the digest reference is included in state. An authenticated read is scoped by Space and digest. Bound the cache per connection and Master, fall back on failure, and ignore late results for superseded identities.

### 5.2 Goals and proof

A goal is active, paused or achieved. Its close mode is all checks, manual or standing. Count active checks with valid proof. A thread declaring success, a model recommendation or the completion of a review cannot alone close a check. Proposed checks require acceptance. A dismissed suggestion remains dismissed. A human hold prevents automatic closure until explicitly cleared.

Use the same calendar to set a due date when creating or editing a Goal. A new day is due at 17:00 local time. Preserve any exact deadline already set for the selected day. Show the local time, allow clearing the deadline and keep unsaved changes in the picker if saving fails. In narrow panes, move check controls below the check description and use native dropdowns for completion and scheduling.

A check has a human or verifier decider. Supported facts include a merged pull request, green CI, file existence and the result of an approved command. Keep the observed evidence separate from generated summaries. Bind command approval to the exact configuration. Changing a verifier invalidates its previous automated proof. Links distinguish a thread that works toward an outcome from a thread that carries evidence.

Default to executable plus individual arguments for a new command check. Keep shell syntax opt-in. Show the working directory, elapsed time, exit code and bounded, redacted output of the last attempt even on failure. Approval covers the execution mode, exact command or argument list, machine and Project. Do not retry commands migrated from earlier versions until a terminal operator has reapproved them.

### 5.3 Orchestration

Observe native events and reconcile after reconnects. Deduplicate observations and coalesce wakes for a scope. A wake has a bounded context, a scoped token and a budget. A simultaneous interactive open and automated wake must reuse one orchestrator thread. The Root orchestrator triages across Spaces. A Space orchestrator can propose or act only within its own membership, management authority and policy. A widget-builder conversation has its own narrower capability set.

Persist results by environment, thread and run. Keep the assignment revision with each result. A wake records delivery only. Track decisions, blockers, tasks and a final review separately. Link outcomes to real Actions, checks or committed work. Revisit deferred items and raise one recovery Action when two turns leave work unaccounted for. Keep structured and free-form worker output untrusted. A report cannot authorize effects, supply ownership or verify a Goal.

Bind a worker report to its machine, thread, native run and current assignment revision. Use the versioned report contract when the target supports it. Keep a plain-text fallback. Scan prose independently of native submissions or fenced reports, redact secrets and preserve the original source location where available. Imported output cannot set identity, proof or permissions. Distinguish an unavailable source, a partial excerpt and incomplete analysis. Give the operator a route to the exact run. Treat private setup as a supervised or manual step and never collect credentials through a report.

Run local analysis independently of the worker. The [optional classifier](worker-extraction-eval.md) requires a dedicated Master secret, an explicit allowlist of Spaces and global and per-Space daily request limits. Treat model suggestions as unverified. Keep private setup on the worker, including when a native request gains details later. Preserve queued work on budget exhaustion or a disconnected machine. An attempt blocked by these conditions cannot count as a missed opportunity to handle the result.

Track the report, linked decision and native work as separate states. A worker command must carry the item and an accepted execution receipt to count as delegated. Retain the report history when late evidence arrives. Match proof to the recorded check configuration, assignment and source event. Invalidate stale verification after moves and edits. User stops suppress automatic continuation. Delayed jobs must retain their work across restart and reconnect. Count settled attempts without progress separately from transport retries.

Save a human decision, its mutation receipt and the intent to dispatch in one SQLite transaction. Verify current authority before dispatch. Only resume a saved command that has not been sent. If the machine may already have accepted the command, inspect its receipt or open one delivery Action. Do not retry an uncertain effect automatically. An active native request and a new follow-up message can refer to different run IDs. Follow the specific accepted run.

Persist review intent before dispatch and reconcile the reviewer and any forwarded findings against the current owner, phase, run and deadline. Accept a verification proof and the resulting progress together. Reject late proof after reassignment or check changes. Preserve unhandled dependencies when delegation is declined or its outcome is uncertain. Allow a correction only against the original source span of the current report.

Return a Space outcome under the original route. Bind retries to the request identity and destination. Expired or unavailable destinations must leave the request visible for recovery. Require the Root Orchestrator to acknowledge each response explicitly. After repeated omissions, offer recovery using the saved response without rerunning the request.

Use a durable route ID for Root requests and the Space response. Return a receipt for slow worker operations. Read full evidence by run and offset. A restricted coordinator session can only invoke the tools for its role. Keep provider credentials out of Project files. Side chats have a separate conversation and read-only access. Only the user's chosen content returns to a draft or Action answer.

Provider selection follows native instance and model availability. Do not retain a reasoning choice from a different model. Use the actual model capability descriptors. Continue to show unavailable machines in the saved execution order so a temporary disconnect does not erase the user's preference.

#### Following a Goal through to a decision

New user-created Goals start with the event loop enabled unless the user opts out. Creation, a new check, an accepted proposal and a worker result can all advance work. A worker handles long-running work on the appropriate machine. Side chats clarify decisions. An orchestrator should return after assigning work and always create an Action for a human decision. Reading a worker report is separate from verifying its claim.

Persist pending Space updates across restarts. Coalesce up to ten updates per delivery. Retry transient delivery failures within the budget. A pending request, active run, running subagent or outstanding background task prevents a terminal worker report. Compare completed reports to detect progress. Surface the current run and status in scoped context and keep bounded reply excerpts inside untrusted-data delimiters. Native notifications carry a summary. Read the original digest for incomplete evidence.

For an unattended, event-driven Goal, allow one further planning turn if the orchestrator finishes without a next step. Escalate a second idle turn or an orchestrator failure to an Action. Skip this fallback while a worker is busy or a decision is already open or snoozed. A single option selection carries the same decision authority as a written answer. Never forward a declined permission as new worker instructions.

#### Worker configuration and ownership

Resolve worker models using the explicitly approved launch override, Space preference, native Project or Project group setting, environment default and configured fallback in that order. Reject an unavailable pinned selection and surface a configuration Action. Treat model selection for the orchestrator separately.

Only settle a completed Echo-launched worker managed by the issuing Space. Bind the operation to the current native run, check live work and authority again at execution and use T3 settlement. Retain the conversation. Reassignment never transfers the original Space’s launch authority. Only explicit native deletion evidence permits pruning links, membership and managed state. Disconnection, partial inventory and archived threads are insufficient evidence.

Use T3’s scheduler for schedule creation, listing and edits. The caller cannot grant a scheduled task higher unattended privileges. Existing thread bindings inherit the live thread configuration until explicitly detached.

### 5.4 Policy gate and invariants

A goal lifecycle proposal binds pause, resume or deletion to the current Goal and checks. Only explicit approval applies it. A newly proposed check appears as a decision in Actions. Accepting it does not mark the check met or authorize its command. A preference can be saved through **Do this yourself next time** or **Settings → Spaces → Learned & manual rules**. A separate proposal can tighten worker steering, merge approval or branch protection. Both require settings write access. Removing a restriction remains a manual policy change.

For a human browser step, offer supervised help on a named connected machine and member Project. Present the task before any launch, with independent choices for supervised assistance, manual completion and refusal. Check machine, Project and runtime again on approval. The worker uses available browser tools in approval-required mode. Private native requests remain in the worker thread and cannot be answered through the orchestrator. Credential entry and authentication stay with the user.

`ActionGate` evaluates typed effects, factual checks and Space policy. Its verdict is allow, ask or refuse. Only explicit policy changes may widen automation. Learned rules guide choices inside the allowed boundary. Default budgets are 12 orchestrator runs per hour, 150 per day, three consecutive automatic follow-ups without progress and 40 tool calls per run. Optional token budgets are independent.

Disabling `handleSmallThings` requires approval for otherwise eligible worker launches, follow-ups, routine answers and worker archival. Permission requests, supervised assistance, explicit worker model overrides and force pushes require explicit approval independently. Branch rules cover the source of a push or pull request (creating a pull request can publish commits) and the target of a merge. Patterns match exact names or a prefix followed by `*`. Echo rechecks automatic effects against current policy after asynchronous reads and during recovery. An automated merge also needs current review evidence.

| ID | Invariant |
| --- | --- |
| I1 | Only a user decision or the verifier can mark a check met. No MCP tool exposes this operation. |
| I2 | An automatically decided check has a verifier. |
| I3 | A held check stays unmet until a user clears the hold. |
| I4 | Persist the operation, originating scope and verdict before execution. Use stable command identities on retries. |
| I5 | Approvals bind to the exact payload digest. Revalidate mutable facts before execution. |
| I6 | The effect classes are steer, publish and land. The gate handles each supported operation explicitly. |
| I7 | Tokens are restricted to their actual scope. Root can route work and read across Spaces without acquiring Space write permissions. |
| I8 | Automated sends require a managed thread and current authority. |
| I9 | Keep secret values, pairing credentials and raw tokens out of logs, wake packets, durable response caches and model-visible state. |
| I10 | Use native services to change T3 Code state. Keep Echo-owned files under the Echo home. |
| I11 | Read original evidence from the source and identify model-generated interpretation separately. |
| I12 | Unlinking, dismissing, archiving or deleting Echo data preserves native Projects, checkouts, threads and work. |
| I13 | Preserve dismissed suggestions. The orchestrator proposes checks for explicit acceptance. |

Before a merge, verify the expected head, target, required reviews and current CI. Protected branches take precedence over allowed landing patterns. Recheck permissions and membership on deferred operations and retries. A newly shared Project must never transfer authority over an older effect.

### 5.5 Actions and keyboard behavior

Actions cover approvals, input, review and failures. Support open, snoozed, resolved, dismissed and expired states. Keep the original question, available choices, evidence, asking history, resolution and actor. A pending action can open a scoped side conversation. A late answer may not reopen a dismissed action. Explicit approval requires an actual choice. Do not turn a model recommendation into consent.

Keep shortcut definitions and help together. J and K move through Actions, digits select an option, R replies, A asks first, E snoozes, O opens a thread and B returns to a Board. V toggles Orbit. C toggles the conversation and slash focuses the composer. Question mark shows help. Preserve native modifier shortcuts, text entry, dialogs, popovers and interactive Enter behavior. Provide keyboard access to the same primary actions as pointer users.

### 5.6 Boards and widgets

Scope boards to Root or a single Space. Seed Root on startup. A new Space starts with no boards. Offer **Create default board** and **Start with blank canvas** in both standard view and Orbit. The Master creates the first board and its optional default widgets in one transaction. A blank choice opens the editor and persists even when no widgets are added. Keep setup available until a choice is saved.

The first board by persisted position is the default. The initial board has a protected identity and can be reordered. An explicit slug always identifies that board, including the slug `board` after reordering. Validate reorder requests against the exact board set in the scope. Deleting a custom board removes its placements and preserves the library.

Use the same tab row and native composer glass in standard and Orbit boards. On Boards and Actions, content scrolls behind the composer. Reserve its measured height, including the device safe area, so the final item and focused controls can scroll fully into view. Use the thread width setting for Action content and replies.

The Root board’s Usage & limits widget follows the native Usage page’s provider filters, quota calculations, percentage preference and reporting period. Show provider allowances, upcoming resets, token totals and estimated cost when pricing is complete. Distinguish missing access or unavailable readings from exhausted limits. Opening Usage keeps the board in place.

The Master advertises `boards.layout.rows` through `echo.hello` when it can validate and persist mixed-width stacks. Require this capability for the board editor and widget width controls. If it is absent, allow viewing and explain how to update the Master before editing.

Use the available board width for layout. A saved placement has a zero-based row and column, a width of 3–12 columns and an independent height. The default height fits content. A fixed height is 3–24 steps of 48 pixels with scrollable content. Pack each row from the left. Leave unused columns at the end of the row. Close vacancies when a widget moves, is hidden or is removed. Allow one optional section break between occupied rows, stored as one skipped row and rendered as an extra gutter. Never leave leading space or consecutive empty rows.

Each board column can contain a stack of lines. Each line starts at the same column and can hold multiple independently sized cards. Store the cards in reading order within each stack, from left to right on each line and top to bottom across lines. Omit the stack index for the first card and number the remaining cards from 1 without gaps. Set `beside` to true for a card that immediately follows its left neighbor on the same line. Save its absolute column. Reserve the width of the widest line. When only one line remains, its cards become ordinary board siblings. Preserve reading order through save, restore and undo.

At 1040 pixels and wider, show the saved layout. On narrower boards, collapse extra spacing and distribute each row proportionally across its full width. Allow up to three columns from 800 pixels, two from 600 pixels and one below 600 pixels. In a two-column view, wrap four columns into two pairs. When a row starts with one wide card followed by two narrower ones, give the wide card its own line and pair the other two. Keep stacked cards together when wrapping. Phones flatten stacks into one list. Preserve reading order and never save a projected layout on window resize.

Edit the saved 12-column grid whenever the board is at least 600 pixels wide. Use a title preview if a widget is too narrow to show its content. Below 600 pixels, edit in reading order and preserve the saved widths and section breaks. On touchscreens, drag the handle to move a widget and swipe the body to scroll. Keep drop targets stationary until release. Show a line between rows for insertion and outline a destination when hovering on a row. Reorder within a row at the neighboring widget’s midpoint. Insert when space permits, otherwise exchange occupied slots.

Anchor the selected card’s left edge during resize and stop at the board’s right edge. Use free space first. Move or wrap cards to the right while keeping their sizes, preserving complete neighboring stacks and later section breaks. Drag the right edge for width, the bottom edge for height or the bottom-right corner for both. Use the same limits for the keyboard and toolbar. On a stack, preview **Place beside** at the side of a card or in the free space on its line. Only the incoming card may narrow to fit. Offer the same operation from the move menu.

Use the native Settings card surface for the edit toolbar. In a column, show a local insertion line when a card approaches the top or bottom edge of another card or the empty area below it. A drop here inserts the card into that stack. A drop on the center of a stacked card exchanges the individual cards. Keep the action and widget title together in the drag preview. Hide markers for unchanged positions. Releasing over the sidebar, toolbar or outside the board cancels the move.

Provide a click or tap alternative to dragging. The selected widget’s name in the toolbar opens move, stack, swap and separate-row commands. Enter opens the menu from the focused widget. Return keyboard focus to the widget and announce its new position. Show width as a rounded percentage of the 12-column grid. Preview available widths with their exact column counts and explain when the widget must move left to grow. Height offers Fit content, Compact (3 rows), Medium (6 rows), Tall (9 rows) and a custom row count. Apply custom edits only on confirmation. On phones, offer vertical reordering and height controls.

On wider boards, group spacing, packing and reset in the Layout menu. Offer a gap above the selected row only where one can be added or removed. Pack rows closes gaps across the board while retaining widget sizes, reading order and stacks. Reset layout restores default sizes and spacing.

Arrow keys move the focused widget and Shift with an arrow key resizes it. Alt with up or down stacks or separates cards. Escape cancels a gesture. Support undo and redo, toggling space above a row, fitting height to content, compacting and resetting the layout. Commit a completed edit through `echo.boards.setLayout` as one transaction. Reject stale, overlapping or incorrectly spaced placements. Reconcile local history against the committed revision so delayed events cannot overwrite a newer layout. A failed save restores the last confirmed layout and its undo history. Restore hidden widgets next to a surviving stack neighbor or to their previous row when space permits, otherwise append them. Reset restores automatic placement in the current reading order. Widget Studio and the library use the same width and collision rules. Widget render sizes remain separate from grid widths.

A placement owns size, layout, configuration and visibility. Brief uses the standard placement menu in its date row, including on an empty Root board. Independent placements may share one widget. Built-ins and custom widgets are displayed through the same board model. A custom widget has versioned source and a dedicated builder thread. Validate imports and requested capabilities before execution. Run widget code in a bounded subprocess and restrict privileged operations to current grants. Imports cannot bring their own authorization. Reject conflicting edits, revert file changes if a commit fails and prevent stale refreshes from overwriting newer snapshots.

At creation or in Widget Studio, let users choose a Lucide icon and color, an emoji or a colored monogram. They may override the name and description independently. Show the effective appearance in the library, Studio, board gallery and every placement. If the builder has not provided an icon or its name is unknown, show a puzzle piece.

Store the user's overrides on the widget, separately from its source and approvals. An unset field follows the manifest, while an explicitly empty description hides the description. Resetting the appearance follows the latest manifest, including after a rebuild or restore. A shared JSON or ZIP bundle includes the effective appearance in its copy of `widget.json`. Its `icon` can be a Lucide name or the native picker’s structured icon. Importing it treats the exported appearance as the new defaults.

The current SDK provides `ctx.echo.spaces()`. Space-aware widgets use explicit Space IDs. Native Project references remain scoped by environment. Version-sensitive widget snapshots must be keyed by the current configuration digest.

### 5.7 Sidebar and thread creation

Compose with the native sidebar. Show the native Back and Forward buttons beside Echo in the expanded desktop sidebar, including in browsers with the Navigation API. Reserve both buttons in the sidebar minimum width and keep unavailable directions visible and disabled. Retain its virtualization, selection, context menus, filtering, drag-and-drop, group and pin semantics, snoozing, working and settled shelves, keyboard navigation and native draft rows. Clear selections before a scope change can apply an action to invisible rows. Build membership indexes once per projection. Never perform a Project-by-thread scan for every rendered row.

At Root, place searchable Spaces and native Projects controls next to New Thread. Inside a Space, keep the Space switcher above search and replace the Spaces toolbar button with Goals, immediately before Projects. Use the same searchable combobox, row spacing, selection badge, keyboard interaction and hover controls as the native Project picker. At Root, list Add space, Root and active Spaces in that order. Inside a Space, show **Orchestrator** first to open that Space’s conversation. Follow it with **Boards** in the current Space’s tab order, **New goal** and **Space settings**. Place **Search spaces** directly between these shortcuts and the Add space, Root and Space rows. Keep search visible while scrolling. Typing shows matching Spaces first, followed by matching shortcuts. Clearing search restores the full menu. Keep the header tabs available as direct shortcuts. Use native collapsible section headers with a title, count and chevron. Keep creation in the toolbar pickers, even when there are no rows to show.

The Goals picker lists **Add goal**, **All goals**, then the current Space’s active, paused and achieved Goals. Include collapsed group members in sidebar order. Search by title. Mark the current Goal with the native selection badge. Selecting a Goal opens its page and **All goals** returns to the Space’s default board. Preserve the native Project filter.

Use FolderRoot alone for the global workspace breadcrumb. Keep **Root** beside the same icon in the Space switcher and corner menu. Selecting Echo in the sidebar or Orbit opens the default Root board. On mobile, close the sidebar after navigation. Preserve the native Projects menu when the list is empty so a user can add a Project in place. Keep hover and focus actions within each card. Show Space membership, progress and pending counts alongside the name when enabled. Space rows include their Orchestrator’s native thread status by default. Keep the same quiet state for idle threads and let users move or hide the status in Appearance. Action cards show their context, status, age and title.

Keep the Root icon or the Space icon and name visible in the standard header when the sidebar is collapsed. Selecting Root or a Space in the page header opens its default board, or board setup if needed. Leave 16px between the workspace and Board tabs. Boards keep tab navigation. Use a slash for each level of a Goal, Action, Orchestrator or thread path. Goals use Target and Actions use their kind icon. Place Space settings at the top right, next to Edit Board on Boards.

A thread shows its assigned active Space, then the native Project and thread. Selecting the Project creates a thread in it. Root stays global when a thread opens from its sidebar. A direct thread link uses the saved owner. Unassigned threads omit the Space and settings button.

In both views, the workspace parent returns to its default board. Orbit keeps Overview available as a separate tab. The final breadcrumb opens a searchable picker from the whole title. Reveal its chevron on hover, keyboard focus and menu open. Keep it visible on touch devices. Scope Goals to the Space, Actions to the original queue, and threads to the same machine, Project and Space assignment. Preserve native thread commands and Action paging. Back and Forward revisit the selected destinations. Never submit, transfer or clear a draft or interrupt a running turn when switching.

The Orchestrator title switches between Root and active Spaces. Use the same search, keyboard navigation, icons, selection badge and pinned order as the sidebar picker. Show pending counts beside Spaces. Keep board shortcuts and management commands in the sidebar. Each Orchestrator has its own conversation and panel. Show activity in the native conversation and errors in context. Keep pending counts and the Snoozed filter with Actions. History lists previous conversations from this workspace on the Master. Support date and preview search, read-only transcripts and a return to the live conversation.

Standard and Orbit share one Orchestrator layout. Align the current scope’s status to the trailing edge of the conversation header. Keep Details on the conversation side of the divider. Use T3 Code’s thread panel controls and canvas measurements. Inline details remain visible during conversation interaction. When space runs out, collapse them into a closed popover that opens on demand and dismisses on outside click. Restore the thread’s inline visibility when space returns. Include Workers, Activity and Side chat with the existing Actions, Goals and History. Preserve an accessible title on narrow screens. From 1280px, dock surfaces beside the conversation and move the window controls into the panel tab bar. Keep the divider neutral and reserve room for the conversation when the sidebar is visible. Below 1280px, open the same surfaces in a sheet. Switching views keeps the workspace, draft and active tab. Maximizing a surface and entering Orbit fullscreen are independent controls.

Each machine and thread pair has at most one assignment. Use the same assignment for work, badges, activity counts, Orbit and event routing. Project links supply eligible destinations. A new draft in a Space uses that Space when eligible. Root proposes the only active membership when one exists. Shared Projects, scratch and explicit Outside Spaces drafts remain unassigned by default. Keep the choice through promotion and retries. The Master validates the final scoped identity and rejects stale moves. The thread menu offers **Move to Space…**. Moves keep history, native status and pins, confer no permissions and invalidate stale operations. Removing a Project link retains historical assignments. Archiving hides the Space while keeping its history reachable at Root.

Schema 11 preserves explicit owners, then uses confirmed works_for links and finally unique active membership at migration. Conflicts stay unassigned. Ignore proof-only links. Resolve offline machines from authoritative native data and the saved membership baseline. Include assignments in the API 4 snapshot and change feed.

The default Root presentation shows Actions, all active Spaces and native thread sections. A Space replaces the Spaces section with Goals and filters the work in view. Keep pinned Spaces first. A quiet Space stays selectable with or without a goal, active work or linked Project. Archive is the explicit way to hide it. Do not synthesize an Idle collection.

Each open Action appears once. The default order uses rank, creation time and ID. A manual sidebar arrangement also sets the order for the Board’s first Action, the pager and automatic advancement. Preserve that order for matching items in narrower queues. Keep the header sticky inside the queue and preserve the visible card on changes or expansion. Root triage stays global even for a Space-owned Action. A Space, Goal, worker or Orbit collection keeps its original queue. Persist validated navigation context in history, suspend the sidebar search until return, and advance after confirmation. A shared link without context uses the active owner or Root. Snoozed decisions live in Orchestrator → Actions → Snoozed.

Use the native thread sorting and group menu behavior within Pending actions, Spaces and Goals. Drag the live card vertically to reorder. Drop under a heading, between members or on a collapsed heading to join a group. Drag a heading to move the group and its visible members together. Create groups through Add to group or the keyboard. Groups support nesting up to four levels, moving, renaming, collapse and ungrouping. A collapsed group keeps the currently selected item visible. Keep pinned Spaces together ahead of other Spaces. Never change task status, ownership or authorization from a drop.

Store custom order and groups per Master, workspace and section on this device. The row context menu offers grouping, moving and reset. With a row focused, Alt+Up or Alt+Down moves it, Alt+Right groups it with the preceding row and Alt+Left moves it out. Escape cancels a drag. Reset in Appearance clears custom arrangements for the current Master. Native thread groups remain independent.

Use one Space group tree for the sidebar and Orbit. Each Orbit cluster represents one named group, including groups with a single member. Show only direct children at each zoom level. Group names, membership, sibling order and nesting round-trip from both views. Collapse is a sidebar preference. Orbit keeps its free positions, zoom and activity-based layout. Pinning promotes a group without splitting it. Preserve archived memberships, remove empty groups, and exclude the No space unit. On migration, keep explicit sidebar assignments, match equivalent Orbit groups to preserve deep links and anchors, and adopt unassigned Orbit members. Never import or reset another Master's arrangement.

Search includes open Actions, Spaces, Goals of all statuses and native thread results. A Project filter narrows only conversations. Keep active and paused Goals together in the same order and groups. Label paused cards in place. Include both in the Goals section count and keep active work summaries scoped to active Goals. A single Goal may show named check progress. Keep standing Goals free of completion fractions. Preserve manual order when swapping two filtered Spaces.

Keep native drafts and pinned conversations ahead of Active, Working, Snoozed and Settled. Active starts collapsed, preserving the selected row and its ancestry. The other native groups retain their visibility and preferences. Store Echo expansion per workspace on this device. Classic keeps the ordinary unheaded native list. Custom can limit Root to Outside Spaces.

Settings → Appearance uses T3 Code’s row editor for Spaces, Actions, Goals and Threads. Show a resizable preview, context choices where relevant and an independent reset for each layout. Keep section visibility, order and Root thread filtering in Sections. Reconcile Working with the native setting. Migrate the effective layout of existing Echo, Classic and Custom installations on first use. Never reset native thread fields, manual group order or Orbit clusters when resetting an Echo appearance option.

New Thread is the primary entry to the orchestrator. Offer the current Root or Space conversation first, then eligible native destinations and scratch. A direct native command with an explicit Project retains its shortcut. A filter or a list containing only one eligible Project cannot bypass the general picker. Never pull a repository from another Space to fill an empty list. There is no permanent Orchestrator sidebar row.

### 5.8 Orbit and conversations

Orbit has its own presentation context. Show all active Spaces and preserve manual clusters as activity changes. Support pointer placement, keyboard arrangement, zoom, focus, overview and Board faces, scoped goals and actions, and the return to Standard View. Keep the chosen board, focus and presentation in navigation state. Opening Issues, Pull Requests, settings or another supported utility from Orbit must preserve its underlying workspace and suppress the Standard sidebar throughout the transition. Issues and Pull Requests use the Echo breadcrumb and standard history arrows. Back and close return to the correct presentation.

Boards and Orbit show a compact Orchestrator entry with a circular microphone, live thread status and an arrow. Clicking the prompt or pressing slash opens the scoped conversation and focuses the native composer there. The microphone follows the same path for dictation. Keep drafts in the conversation and indicate an unsent draft when returning to the board. Use the workspace header or history to return. Preserve model, effort, draft text, attachments, slash commands, voice controls and native behavior. A view change must not submit or discard the draft. Separate drafts by actual conversation and scope. An archived or missing Space must never fall back to sending to Root.

When a conversation needs input or approval, offer a compact prompt that opens the request in its conversation. Keep the underlying Board readable. Action replies use the same controls in both presentations. Asking a side question keeps the Action open. Allow returning with Back to answer or Escape without losing the answer, step or question draft.

For multi-step input Actions, use the same answer composer in standard view and Orbit. Text, value and open choice questions accept typed replies. A custom answer takes precedence over a selected suggestion. Clearing it restores the suggestion. Keep answers keyed to the original question IDs and preserve exact provider option values. Use explicit controls for confirmations and fixed choices. Private prompts and forms that require native controls stay in the worker thread.

In Orbit, the conversation header and composer remain fixed within the panel. The timeline owns scrolling. Opening or resizing a conversation must preserve its anchor, and a user reading earlier messages must retain their place. Use a single full-stage conversation for each scope. Honor reduced motion, narrow windows, safe area and desktop window controls.

## 6. Trust boundaries and security

- Treat all model replies, tool output, worker events, widget source and imported bundles as untrusted input. Validate the structure and membership of every consequential request. Re-read mutable authority on the server.
- Bind authenticated requests to the native session and verify its current scopes. Never derive authority from the client’s selected sidebar or a request-supplied actor. Restrict HTTP origins to recognized local, desktop and explicitly configured clients. Reject untrusted and forwarded requests at the loopback MCP boundary.
- Issue separate MCP credentials for Root, each Space and each builder. Rotation or removal must invalidate stale credentials. Keep direct provider and tool access out of orchestration workspaces except for the allowed scoped interface.
- Treat service logs as persistent. A background service announces readiness without printing a token or pairing URL. Issue a pairing credential only through the explicit command. Enrolled devices receive the intersection of requested, caller and environment rights. Preserve an empty intersection. Device revocation must preserve the administrator’s session.
- Do not persist secrets in widget state, UI diagnostics or activity. Limit web content, widget execution time and resources. Keep privileges restricted independently of widget display size, origin and installation mechanism.
- An app upgrade uses synthetic fixtures for validation. Never run migration or test scripts against a developer’s normal home, browser profile, desktop session or production device.

## 7. API and integration

The [RPC contract](../packages/contracts/src/rpc.ts) is authoritative for payloads and required scopes. The engine is authoritative for per-object checks. Keep MCP descriptions, provider instructions and the [synthetic evaluations](../evals) synchronized.

| Boundary | Rules |
| --- | --- |
| `echo.hello`, `echo.sync.*` | Negotiate the API before opening a stream. Use a snapshot when replay cannot provide a complete sequence. |
| `echo.spaces.*` | Create, update, delete, set and retrieve images, link and unlink Projects and designate management explicitly. |
| `echo.goals.*`, `echo.checks.*`, `echo.links.*` | Preserve verification authority and the history of proposed, accepted and dismissed relationships. |
| `echo.actions.*`, `echo.orchestrator.*` | Bind decisions to their request, keep context explicit and avoid duplicate work during retries. |
| `echo.policy.*`, `echo.rules.*` | Apply settings permissions to changes. Learned preferences do not bypass the policy gate. |
| `echo.boards.*`, `echo.widgets.*` | Validate scope, placements, order, capabilities, edit revisions and configuration digests. |
| `echo.fleet.*` | Require access management rights for enrollment or revocation and check remote scope intersections. |
| `/api/echo/mcp` | Authenticate a loopback-only bearer, map it to one scope and expose the appropriate JSON-schema tool catalog. |

A breaking wire change requires an explicit migration and an API version change. Keep old field readers in upgrade tools and historical migrations only. Use a small startup URL converter for externally saved bookmarks. Preserve the native meaning of every T3 Code route.

## 8. Implementation and review

Use semantic controls, native dialogs, error and empty states, visible focus, discoverable tooltips, and explicit confirmation for deletion. Loading state must not offer operations against unhydrated data. Disable duplicate destructive actions while they are pending. Avoid global DOM queries, animation timers and manual React memoization where a native hook, a committed router match or the compiler supplies the required behavior.

Review keyboard-only navigation, long names, color contrast, machine loss, retries, provider absence and shared membership. Test large native thread collections and plots with many quiet Spaces. Avoid work proportional to the product of all memberships and all threads. Bound layout collision work and preserve stable geometry when activity changes.

## 9. Repository boundaries

`upstream/t3code` is the pinned Git submodule. `.build/t3code` is a disposable detached worktree generated by the overlay. Keep source changes in `packages/`, `overlay/`, `scripts/` and the relevant tests. Only the overlay tool owns the generated worktree. Edit patches at their source and apply from a clean pin before handing off changes. The historical design prototype in `mockup/` is not shipped. The running application and this specification define current behavior.

## 10. Upstream updates

Use the repository sync command with an explicit tag or commit. Review changes in native routing, Sidebar, composer, settings, server hosting, permission APIs, bundling and desktop packaging. Pin the exact resolved SHA and lockfile. Release tags can precede upstream package bumps. Stamp the generated server and web packages with the selected tag. Keep the Echo release metadata separate. The Echo version and the desktop runtime determine release artwork and titles, independent of connected servers.

The overlay permits up to 20 patches and 1,770 changed lines. The workspace integration adds native onboarding and settings hooks, Map and List capability controls, desktop service IPC and scoped invitation renewal with regression coverage. See [Workspaces and machines](./workspaces.md). The increase shares the native row editor, routes worker navigation and enforces provider session roles at the native adapter boundary. The 13 lines added for the native thread breadcrumb connect ChatHeader to the Echo scope hook and menu while retaining native rename and context actions. The budget includes native scheduling, scoped Project filters, Active disclosure, draft promotion, keyboard and drag behavior, and native regression tests. Count changed lines including tests. Keep orchestration behavior in the source overlay. Avoid vendoring native pages or lists to evade this budget. Review the reasons for any increased budget. Both apply and check validate the patch budget before accessing the build contents. `overlay:check` compares copied source and verifies the reverse applicability of each patch. A source sync alone cannot install a changed patch.

## 11. Operations and validation

Use the [README](../README.md) for toolchain, development and packaging commands. The Master may run locally in Desktop or as a service. Explicitly configure storage for service use. Preserve upstream license and attribution requirements. Use Echo product identity, pairing and update channels. Release identifiers are independent of the pinned T3 Code tag.

Run from the repository root with the pinned submodule available.

```sh
npm run overlay:apply
npm run overlay:check
npm run check:branding
node scripts/run-in-build.ts --filter t3 build
npm run lint
npm run tc
npm run test
npm run evals
npm run smoke
npm run test:e2e
npm run test:demo
node .build/t3code/apps/web/node_modules/playwright/cli.js install chromium --only-shell
npm run test:native
```

The Echo release version controls the web and desktop stage and default artwork independently of the pinned upstream and connected server. The web build generates the typed route tree. Typecheck the four Echo packages and the native server, desktop and web apps. Treat applicable lint warnings as failures. Test the previous data format with real SQLite, Git-backed widgets and isolated homes. Exercise concurrent calls, replay after restart, unauthorized scopes, approvals, proof invalidation, stale polling, sandbox isolation and error recovery.

Run targeted native tests when editing upstream integration points. Inspect representative browser and packaged desktop captures across light and dark themes, Root and Space scopes, empty and populated data, wide and narrow layouts, boards and Orbit. Sample composer geometry and opacity throughout transitions. Exercise native settings search, keyboard navigation, draft recovery, scroll isolation and utility return paths. Test the actual packaged app on the available platform, including hash routing, persistence, updates metadata and native modules. Record any platform or environment gaps separately from verified results.
