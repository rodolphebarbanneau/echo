# Changelog

All notable changes to Echo are documented in this file.

## [0.1.0-alpha.22] - 2026-12-18

**Back up your workspace before upgrading.** Alpha 22 migrates the database from schema 23 to 24. Update the host and clients together, then reload browser tabs. Returning to Alpha 21 requires restoring your backup. [Upgrade guide](docs/upgrade.mdx#upgrading-to-alpha-22)

### Review and publish GitHub issues

- Review several drafts together and choose which ones to publish. Echo shows the GitHub CLI account on the host, the public repository, the exact text and possible duplicates among open and closed issues. Manual posting remains available.
- Each approved draft gets its own receipt. Echo checks the published issue against the approved content and account. If a reply is lost, use **Verify without resending** to check the outcome before trying again.
- In French conversations, Echo keeps the review and saved decision in French even when the issue itself is in English.

### Recover work and correct reports

- Grouped reviews show the affected items from older reports. Review proposed extraction errors across reports together, compare the excerpts and confirm only the corrections you select.
- Older launch notices show request history and explain when the original request is unavailable. Checking a Project never launches a worker.
- Echo tracks worker delivery across restarts so an uncertain result can be checked before someone sends the same work again.

### Project inspection and diagnostics

- Passive Git checks avoid writing the index, including on Windows when another tool holds the index lock. Genuine repository errors remain visible.
- You can include a recent, sanitized Project inspection failure in a workspace diagnostic. Review the report before copying or downloading it.

## [0.1.0-alpha.21] - 2026-12-18

Alpha 21 keeps database schema 23. Back up your workspace, update the host and clients together, then reload browser tabs. [Upgrade guide](docs/upgrade.mdx#upgrading-to-alpha-21)

### Public GitHub research and issue reports

- Ask the Space Orchestrator to inspect a public GitHub repository, compare releases or look for existing issues without linking a local checkout. Public reads use anonymous requests and can hit GitHub rate limits.
- Review a draft and its destination before posting it yourself on GitHub. Paste the issue URL back into Echo to verify it. If GitHub is unavailable, the receipt identifies the link as confirmed only by you.
- Copy or download a local Markdown diagnostic from a launch Action or **Settings → Workspaces → Diagnostics**, even when a worker cannot start.

### Project checks and approvals

- Echo distinguishes a busy Git index, a missing project, a repository mismatch and a connection failure. An error in one tracked folder no longer hides healthy repositories.
- Each blocked launch keeps its own request. **Check again** verifies the project without starting a worker. Choose the verified checkout before continuing.
- Follow a task from its approval to its worker run and result. The history distinguishes an accepted command from a confirmed outcome.

### Decisions and worker reports

- Review exactly which follow-ups will stop and which can still trigger reminders. Open a restart review from the conversation, inspect prerequisites and confirm the selection before work returns to the queue.
- English and French recovery prompts and receipts explain the consequences of each choice. Edited reviews require a current revision, and long report previews keep nearby question context.
- Echo handles more French access requests, distinguishes ongoing incidents from resolved ones and filters navigation examples and fictional evaluations. You can correct an older misclassified excerpt in **Work** when its source is identifiable.

## [0.1.0-alpha.20] - 2026-12-18

Back up your workspace before updating. Alpha 20 upgrades the database to schema 23. Update the host and clients together, then reload open browser tabs. [Upgrade guide](docs/upgrade.mdx#upgrading-to-alpha-20)

### Decisions and approvals

- Each task gets its own approval, even when two workers need identical instructions. Echo checks the delivery receipt before recording a delegation. [#59](https://github.com/rodolphebarbanneau/echo/issues/59) [#61](https://github.com/rodolphebarbanneau/echo/issues/61)
- English and French decision prompts follow the conversation. Worker questions keep the context that explains each choice. If an Orchestrator updates an open review, you can inspect the new scope before reusing a draft. [#62](https://github.com/rodolphebarbanneau/echo/issues/62) [#63](https://github.com/rodolphebarbanneau/echo/issues/63) [#64](https://github.com/rodolphebarbanneau/echo/issues/64)
- When several Projects match a launch, choose the checkout by machine and folder. If none are available, Echo explains which connection, permission or setting needs attention. [#67](https://github.com/rodolphebarbanneau/echo/issues/67) [#68](https://github.com/rodolphebarbanneau/echo/issues/68)

### Worker reports and recovery

- Echo recognizes shared access requirements and incidents that are still blocking work. It filters simulation results, test examples and navigation instructions. [#55](https://github.com/rodolphebarbanneau/echo/issues/55) [#56](https://github.com/rodolphebarbanneau/echo/issues/56) [#57](https://github.com/rodolphebarbanneau/echo/issues/57) [#60](https://github.com/rodolphebarbanneau/echo/issues/60)
- In **Work**, dismiss a mistaken extraction with a reason while preserving the original report. [#58](https://github.com/rodolphebarbanneau/echo/issues/58)
- A blocked task links to its existing decision, including one in a different thread in the same Space. Root can open a saved Space decision and return to the conversation. Restart confirmations and saved decisions explain which prerequisites still block work. [#65](https://github.com/rodolphebarbanneau/echo/issues/65) [#66](https://github.com/rodolphebarbanneau/echo/issues/66) [#69](https://github.com/rodolphebarbanneau/echo/issues/69) [#70](https://github.com/rodolphebarbanneau/echo/issues/70)

## [0.1.0-alpha.19] - 2026-12-17

### Decisions and follow-ups

- **Continue without stopping** saves your answer and leaves work eligible. Stopping items takes a separate confirmation showing your answer and the affected work. You can now restart selected items across reports together from the saved decision. Restarting returns them for review without replaying previous operations. [#49](https://github.com/rodolphebarbanneau/echo/issues/49)
- A checked item stays visible when new reports push it onto another page. Echo rechecks permissions and revisions on refresh and reconnect. [#51](https://github.com/rodolphebarbanneau/echo/issues/51)

### Worker reports and Windows projects

- Echo recognizes when a French or English status says no new access is needed. It still flags missing access and keeps private setup on the worker. [#52](https://github.com/rodolphebarbanneau/echo/issues/52)
- Delivery dates in Markdown tables no longer hide blockers, tasks or questions. A resolved incident on a completed row stays out of the queue, while ongoing problems remain visible. [#53](https://github.com/rodolphebarbanneau/echo/issues/53) · [#54](https://github.com/rodolphebarbanneau/echo/issues/54)
- Windows projects keep their GitHub association when Git and the workspace report the same checkout with different path separators. [#50](https://github.com/rodolphebarbanneau/echo/issues/50)

[Manage follow-ups](docs/actions.mdx) · [Upgrade Echo](docs/upgrade.mdx)

## [0.1.0-alpha.18] - 2026-12-17

### Worker reports and saved decisions

- Fixed English and French status tables that hid real blockers when the columns included both **Case** and **Note**. Scoring grids and fictional examples stay out of the queue. [#46](https://github.com/rodolphebarbanneau/echo/issues/46)
- Under **Actions → By you**, browse past the first 80 pending reports in a Space. Stop items from one report at a time without changing your original answer. Update the workspace host and reload connected clients to see older reports. [#47](https://github.com/rodolphebarbanneau/echo/issues/47)
- When two follow-ups share a name, the preview and saved receipt identify the source report for each. Echo rechecks access after reconnecting and keeps your selections for unchanged items. [#48](https://github.com/rodolphebarbanneau/echo/issues/48)

[Manage follow-ups](docs/actions.mdx) · [Upgrade Echo](docs/upgrade.mdx)

## [0.1.0-alpha.17] - 2026-12-17

### Decisions and notifications

- Actions now show what prompted each question and what your choices change. Echo keeps answers for different documents separate and recognizes more repeat questions. Interview scripts and fictional examples in Markdown tables stay out of your queue.
- Grouped requests name the unfinished work. Expand the reports before choosing **Return for review** or **Close without another review**. If the work changes while you decide, Echo shows the change and asks you to choose again.
- Review which follow-ups will stop before saving. Under **Actions → By you**, see what stopped with your answer and what changed later. [Review decisions and receipts](docs/actions.mdx)
- In-app alerts identify the work. Desktop alerts keep details private unless you enable **Show Action previews** on that device.

### Goals and workers

- Review the checklist before opening thread history, search all eligible threads, and return to the same check. Echo warns when unlinking proof could reopen a Goal. Undoing a check removal restores its links and original proof.
- See what **Run now** requested, which checks need your review, and when custom schedules run. Activity stays with a renamed Goal. Failed saves keep your edits available for retry. [Manage Goals](docs/goals.mdx)
- Follow-ups can wait for the same worker run across restarts. The Orchestrator can check the shared browser’s status before asking you to troubleshoot it.

### Windows and upgrades

- Fixed a missing Windows environment variable that caused Codex CLI updates to fail in local workspaces.
- The host upgrades the workspace database to schema 22. Reload browser tabs and update connected clients before answering grouped requests. To switch back to Alpha 16, restore your pre-upgrade backup. [Upgrade guide](docs/upgrade.mdx)

## [0.1.0-alpha.16] - 2026-12-16

### Supervised browsing

- Open the helper’s shared browser directly from the approved Action. Find it again under **Actions → By you** in the same Space. If the picture stalls, **Reconnect** retries the same tab. [#15](https://github.com/rodolphebarbanneau/echo/issues/15)
- The helper now waits until an interactive viewer displays the picture. Update the machine running the helper and reload any browser windows you left open during the update. [Using supervised assistance](docs/actions.mdx)

### Follow-up decisions

- Choosing an option loads the latest linked tasks and blockers. **Save answer only** leaves them pending. **Save and stop** applies only to the items you check. If the list changes while you decide, Echo asks you to review it again. [#16](https://github.com/rodolphebarbanneau/echo/issues/16)
- Echo checks your rule before asking which items to stop. If saving fails, selections on unchanged reports stay checked when you retry. [#17](https://github.com/rodolphebarbanneau/echo/issues/17)

## [0.1.0-alpha.15] - 2026-12-16

### Desktop windows and system tray

- On Windows and Linux, use the tray icon to reopen Echo, manage workspaces, open Settings or quit. **Keep running** leaves hosted workspaces available when you close the window. Choose **Remember my choice** or change it later under **Settings → General → When closing Echo**. [Managing workspaces](docs/workspaces.mdx)
- The close prompt and manual update dialogs now follow Echo’s theme. If the tray is unavailable, **Keep running** minimizes the window so you can still reach it.

### Actions and side chats

- **Ask in side chat** opens the discussion beside the Space’s Orchestrator. Use **Back to Action** to return with your attached note. Direct links and history keep the conversation in its Space, and the transcript shows your question without the internal instructions. [Answering Actions](docs/actions.mdx)
- Supervised assistance requests now recheck their 15-minute deadline after sleep or an interrupted connection and when you submit a decision. An expired request stays in history and requires a fresh approval.

### Review models

- New reviews inherit the Space’s Orchestrator model and options by default. Existing threads and explicit Review model choices stay unchanged. If that model is unavailable on the worker’s machine, choose an available one under **Settings → Spaces → Review model**. [Choosing models](docs/providers.mdx)

## [0.1.0-alpha.14] - 2026-12-16

### Supervised assistance

- **Open shared browser** takes you to the helper’s own tab. The helper waits until an interactive viewer receives a frame. Keep the tab visible while the helper works and handle sign-in yourself. Update the machine running the helper for supervised browsing support. [#14](https://github.com/rodolphebarbanneau/echo/issues/14)
- Each assistance request expires after **15 minutes**, including while Echo is disconnected or paused. Expired requests stay in history. Ask for a new request to start a helper. [#12](https://github.com/rodolphebarbanneau/echo/issues/12)

### Decide which follow-ups continue

- Select individual tasks or blockers when answering a decision and choose **Save and stop** to end their reminders and retries. Other items can continue. This leaves running workers and Goal checks alone. [#13](https://github.com/rodolphebarbanneau/echo/issues/13)
- Open **Actions → By you** to manage older report items, review your choices or restart a specific item. [Working with Actions](docs/actions.mdx)

### Notifications and desktop

- Echo Actions now use your **Thread notifications** preferences. A request that also appears in a thread counts once. Returning to Echo clears the badge and keeps pending Actions in your queue.
- Improved sound playback after sleep and restored Windows taskbar and tray indicators. Your existing sound and notification choices carry over. [Notification settings](docs/appearance.mdx)
- GitHub star prompts, issue reports and update notices now point to Echo.

## [0.1.0-alpha.13] - 2026-12-15

### Before you upgrade

- **Linked Projects now allow read-only access by default.** A Space Orchestrator can read eligible files on authorized machines. File contents may reach your AI provider. An untouched **Off** in Alpha 12 becomes enabled. Echo keeps recorded opt-outs and allowlists. Unlink sensitive Projects before updating if you need to keep them private. [Review file access](docs/spaces.mdx).
- **Automation limits start off.** Echo removes untouched defaults. If you customized a wake, tool or follow-up limit, Echo keeps that group of limits together. Check **Settings → Spaces → Automation limits** for old values. Root has its own limits. Provider charges and quotas still apply.
- On first start, the host upgrades an Alpha 12 workspace from schema 18 to 21. Update paired clients too. Keep a complete pre-upgrade backup if you may need to return to Alpha 12. [Upgrade guide](docs/upgrade.mdx).

### Control the work

- **Pause automation** holds new work across Root and every Space while current turns can finish. **Stop all** also interrupts Echo-managed turns and cancels queued Echo messages it can identify. Echo reports machines it couldn’t reach and stays paused until you choose **Resume**.
- Open **Permissions** in the Orchestrator header to control delegation and worker permissions. Answer supported worker requests directly in **Actions**. Persistent permissions require a separate confirmation.
- Choose models and provider options by role in **Settings → Spaces**. For example, use a smaller model for **Ask first** while keeping your planning model for the Orchestrator. Reviews and Widget Studio can also use separate models. [Model defaults](docs/providers.mdx).

### Make decisions with context

- Actions show the request, its source and what your answer will do. Echo filters repeated excerpts, quoted questions and worker recaps. It keeps draft answers when switching views and distinguishes reopening a decision from sending a correction.
- Echo checks that a permission request still matches what you reviewed. Pressing Enter no longer grants an approval implicitly. You can still reject or cancel supported permission requests while paused.
- Echo tracks answers against the responding worker run, retries confirmed failed Orchestrator turns with backoff and flags uncertain deliveries for review. [Working with Actions](docs/actions.mdx).

### Navigation and setup

- Orbit breadcrumbs return to the overview. Back and Forward restore the conversation for each visit.
- **Add folder** returns you to the **New Space** form with your choices intact. The desktop folder picker now works on local Echo workspaces.

## [0.1.0-alpha.12] - 2026-12-15

### Orchestrator in the sidebar

- Open the Orchestrator directly from the sidebar at Root or inside a Space. The new two-line card shows conversation status, pending Actions, active goals and running threads. **Pending actions** is now **Actions**.
- The card appears above **Actions** by default. Existing custom section orders stay in place. In **Settings → Appearance → Sidebar**, use **Sections** to show, hide or move the card and **Orchestrator rows** to choose its fields. [Customize your sidebar](docs/appearance.mdx).

### Orbit and Boards

- Open the **Root** folder in Orbit to find threads and Actions outside Spaces. The Root breadcrumb takes you back to that list from an Action. Its thread count includes settled threads shown in the list.
- Space images fill the disc in Orbit. Icons and initials keep their padding, and monograms no longer have a second background.
- Board widgets use tighter spacing below their titles and drop the extra divider above the content.

### Demo and guides

- New demo workspaces mix images, icons and initials. The updated guides and website show the new sidebar and walk through a release decision in plain language.
- Upgrading from Alpha 11 requires no database migration. Echo keeps your workspace data and agent profiles.

## [0.1.0-alpha.11] - 2026-12-14

### Local agent sign-in

- New local workspaces discover existing Codex and Claude Code sign-ins on this computer by default. Turn off **Use this computer’s agent profiles** during creation to sign in separately.
- Echo now creates private profile folders before checking providers. This fixes the missing `CODEX_HOME` error on first launch.
- Existing workspaces keep their current profiles and data. To switch, stop hosting in **Settings → Workspaces**, change the profile setting and start hosting again. Re-enable automatic startup at sign-in if you previously used it.
- Anyone who can run agents in a workspace with shared profiles can use those accounts. [Review how agent profiles work](docs/providers.mdx) before sharing access.

## [0.1.0-alpha.10] - 2026-12-14

### Inspect a Space

- Ask the Space Orchestrator which Projects belong to the Space, where they run, what their scheduled tasks do and where each task reports. Inspect linked repositories, branches and pull requests. Results distinguish missing resources, missing associations, restricted access and facts Echo cannot verify. See [Space inspection](docs/spaces.mdx) and [#11](https://github.com/rodolphebarbanneau/echo/issues/11).
- Compare your workspace permissions with machine and Orchestrator access under **Settings → Spaces → Projects → File access**. Checking a path leaves its permissions unchanged. An autonomous run cannot assume your identity.
- File access starts **Off** for every Space and Project. Administrators can approve specific files, folders or a whole Project. Reads are limited to eligible UTF-8 files up to 256 KiB. File contents may be sent to your configured AI provider.

### Boards, conversations and reliability

- Select Echo or a Space to open its default Board. The compact composer shows Orchestrator status and opens the conversation directly. Orchestrator details and side panels follow native thread sizing, and Action shortcuts line up with their options.
- Boards and Orbit load conversation tools on demand. Large Action queues keep fewer cards active while you scroll.
- A disconnected machine no longer clears a verified check. Unconfirmed worker updates wait for review before a retry.
- Widget imports require approval, including read-only widgets. Replacing an existing widget keeps its Board placements and requires confirmation of the version being replaced.
- An unavailable secondary workspace no longer prevents other workspaces from starting.
- The offline demo follows a staged release from benchmark reports to a rollout decision. The new guides cover setup, decisions, recovery and sharing.

### Before upgrading

- Stop the host and make a [complete backup](docs/backup.mdx). Alpha 10 upgrades the Alpha 9 database from schema 17 to 18 on startup. Rolling back requires restoring the matching backup.
- Update the workspace host first, then clients and execution machines. Remote file inspection requires an Echo worker with file read permission and a separate grant for that Space and Project. See the [upgrade guide](docs/upgrade.mdx).

## [0.1.0-alpha.9] - 2026-12-14

### Workspaces and onboarding

- Choose where to host a workspace, connect to an existing one, or set up a computer for execution. Setup can resume after a restart. Connecting an agent is optional.
- Switch workspaces from the avatar menu in both standard and Orbit views. Each workspace keeps its own data, navigation and active drafts.
- Manage multiple local hosts in **Settings → Workspaces**. Back up or restore workspace data, choose startup behavior and recover archived hosts. On Windows and Linux you can keep hosting after closing the main window.
- Set up a separate Docker host from the server or over SSH. Echo checks that the public address reaches the expected machine.

### Machines and access

- Manage machines in T3 Code’s native Environments map and list. Device access and workspace execution have independent permissions. A failed execution setup preserves a working device connection.
- Invite devices even when an execution machine is offline. Echo tracks unfinished revocations and can identify the exact execution session for an administrator to revoke.
- Fixed workspace navigation loops, stale setup after switching windows and accidental changes to execution consent.

### Upgrading

Back up existing host and T3 data before upgrading. Keep each workspace paired with its original T3 identity. Echo migrates the saved workspace selection and offers recovery if the configuration is damaged. See the [workspace guide](docs/workspaces.mdx).

## [0.1.0-alpha.8] - 2026-12-13

**Upgrading from Alpha 7** — Back up the Master and update it first. On startup, the Master upgrades SQLite from schema 13 to 17. Keep the backup and check pending deliveries before any rollback. See the [upgrade guide](docs/upgrade.mdx).

### Worker reports and recovery

- Inspect a worker’s report, its original run, pending decisions and follow-up status. Echo keeps incomplete results visible and groups stalled coordination by Space.
- Answers are saved before dispatch. If delivery cannot be confirmed, Echo offers a status check and avoids repeating the command.
- Echo-capable workers can submit a structured report. Older servers can still return a message. The Master checks both for outstanding work.
- Review findings and Goal checks stay tied to the original run. Root tracks each Space’s response until it is acknowledged.
- Optional [model analysis](docs/providers.mdx#optional-analysis-of-worker-replies) is off by default. It requires a dedicated account, explicit Space selection and request limits.

### Sidebar and Orchestrator

- Customize Spaces, Actions, Goals and Threads with the same sidebar editor. Arrange sections separately at Root and inside a Space. Existing layouts migrate automatically.
- Inspect workers, recent activity and Orchestrator details in standard and Orbit views. Open a private side chat and choose which replies to share.
- Paused Goals stay in the Goals group and show their status on the card.
- Approvals stay bound to the displayed request. A Goal proposal only activates the checks you reviewed. Coordinator and clarification sessions receive separate scoped tools.

## [0.1.0-alpha.7] - 2026-12-13

**Upgrading from Alpha 6** — Back up the Master before updating. The Master upgrades existing boards and generated Action titles to SQLite schema 13 on startup. Update the Master before using the new editor. For earlier versions, follow the [Spaces upgrade guide](docs/upgrade.mdx).

### Boards and widgets
- Choose the default board or a blank canvas when you create a Space.
- Stack widgets beside a tall card, place several cards on one line of a stack, and resize each independently. Neighbors keep their sizes and wrap when needed. Narrow screens adapt without rewriting your layout.
- **Width** previews the available sizes and shows exact column counts. **Height** offers Fit content, three presets, and custom heights from 3 to 24 rows.
- Drag an edge to resize, or select a widget and use its toolbar. On phones, drag the handle to reorder. Press Enter on a focused widget for move, stack, and swap commands.
- Use **Layout** to add a gap, pack rows, or reset the board. Undo and redo cover these changes. Dropping outside the board cancels a move. A failed save restores the last confirmed layout and undo history.
- **Usage & limits** now shows AI provider limits and reset times using the same data as the Usage page.

### Navigation and conversations
- Standard and Orbit share the Orchestrator panel for Actions, Goals, and searchable conversation History. Switch between Root and Spaces from the Orchestrator title.
- Group and reorder Spaces, Actions, and Goals using the same gestures as native threads. Space groups and Orbit clusters now share names, nesting, members, and order on each device. If existing groups disagree, the sidebar assignment takes priority.
- Action pages and floating composers share the thread view’s scroll behavior and spacing. Opening a Goal highlights its sidebar row and leaves the picker button idle.
- Generated Action titles use readable worker names. Completed follow-ups show what Echo sent once, and pending approvals stay phrased as questions.

### Space rules
- Space settings distinguish adjustable automation from approvals Echo always requires. Opening a pull request from a protected branch now asks first because it can push commits.
- Echo rechecks current Space permissions before resuming automatic work after a restart. A queued launch cannot restore broader worker permissions that were withdrawn.

## [0.1.0-alpha.6] - 2026-12-12

**Before upgrading**, back up the Master and its native data, then follow the [Spaces upgrade guide](docs/upgrade.mdx). Update the Master and clients together for API 4 and SQLite schema 11. Custom widgets may require an offline migration.

### Orchestration
- Echo now starts planning new Goals by default, carries worker results and single-choice answers back to the orchestrator, retries missed deliveries and raises an Action if a Goal stalls.
- Approval Actions can pause, resume or delete a Goal, save a preference, tighten a Space policy or request a supervised browser worker on a named machine. Sign-in and private values stay with the user.
- Workers follow Space and native model preferences. Echo can settle its completed workers and reconcile confirmed native deletions. Native schedules support model, effort, workspace and permission controls.
- Command checks now distinguish executable arguments from shell syntax and retain failure details. **Existing command checks need fresh approval.** Review the [upgrade guide](docs/upgrade.mdx).

### Changed
- Root brings together the full ranked Action queue, Spaces and native conversations. Collapsing the queue keeps your reading position. Deferred decisions are under Orchestrator → Actions → Snoozed.
- Threads retain one assignment across shared Projects. Use **Move to Space…** to organize an existing thread.
- Echo Projects are now Spaces. A Space can share native Projects with other Spaces and can exist without any Projects or active goals.
- The global scope is now Root. Choose **Root** in the Space switcher or corner menu to return to it. The Master moves the workspace on first startup. Internal Project and thread titles now follow the Space or widget name, preserving conversation history.
- Updated the upstream pin to T3 Code `v0.1.16` for native Thread groups. The Echo release controls the default sidebar and Send button artwork.
- The sidebar now has a searchable Goals picker next to Projects inside a Space. Create a Space or Goal from its toolbar picker. The group headers keep their counts and collapse controls.
- The Space picker now follows the native Project picker, including search, keyboard navigation, pinning and settings on each row.
- Standard headers show the current workspace and open its orchestrator on click. Space settings appear at the top right. Shared Projects keep the selected Space in the thread path.
- Restored the native settings shell and sidebar. Settings → Spaces includes appearance, uploaded images, Projects, policies, boards and lifecycle controls. Appearance controls both sidebar layouts and rows.
- New Thread opens a destination picker with the current orchestrator first. Quiet Spaces stay visible at Root and in manual Orbit clusters.
- Boards and Orbit share conversation controls. Orbit preserves navigation context when opening Issues and Pull Requests.

### Fixed
- An interrupted Orchestrator turn can no longer leave the Thinking indicator on indefinitely. Echo clears expired deliveries at startup and during idle periods.
- Accepting a review or choosing manual inspection no longer starts another worker turn. Native permissions require an explicit Approve or Reject decision.
- Space reordering accepts retried requests. Deleting a Space expires its pending proposals and keeps native worker requests available.
- Widget approvals apply only to the reviewed code and manifest. Each placement displays data for its own configuration.
- Projects created within the demo appear in native pickers and can be linked to Spaces. Restarting the demo preserves its workspace. Use `--fresh` for a separate sample.
- Restored Action and Space cards with aligned hover controls. Root has dedicated Spaces and Projects controls. Space settings opens directly on a Space with a selector at the top.
- Orbit uses the Echo breadcrumb and history arrows on Issues and Pull Requests. Action replies preserve drafts when switching between Ask first and Answer. Pending conversation requests open from a compact prompt on the Board.
- Action approvals now require an explicit choice. Concurrent retries share the same operation, and delayed replies can no longer reopen a dismissed action.
- Changes to a verifier invalidate its previous automated proof. Automated merges recheck the pull request head, target branch and CI status before execution.
- Live sync recovers from malformed events and ignores responses from a previous connection. Removing a worker discards pending polls.
- Device enrolment respects empty permission intersections. Echo keeps pairing links out of the SQLite response cache and clears previously cached links on startup.
- Widget imports require fresh approvals for privileged capabilities. Studio detects conflicting edits, and stale refreshes can no longer replace newer widget state.
- Echo restores the previous widget files if Git cannot commit an edit or deletion.
- Desktop updates and website downloads check installer compatibility.
- Service launchers use the configured Echo data directory and skip issuing pairing credentials at startup. Run the pair command to connect a device.

## [0.1.0-alpha.5] - 2026-12-12

### Added
- **Full-Stage Orchestrator Thread & Unified Floating Composer:**
  - Replaced the docked right-side Orchestrator rail with a unified floating Orchestrator composer on Standard Boards and Orbit Overview (expanding cleanly into T3 Code's native composer on focus) plus full-stage `/echo/orchestrator` and `/echo/projects/$projectId/orchestrator` thread routes aligned to native T3 Code thread headers and right-hand surfaces (`Actions`, `Goals`).
  - Added the **Orchestrator** surface tab inside normal worker threads' right-hand panel alongside T3 Code's native surfaces, plus an unboxed open-canvas Orchestrator conversation experience in Orbit View.
- **Action History & Snooze Controls:**
  - Added full Actions history auditability (`Resolved`, `Snoozed`, and `Recent decisions` access) so users can revisit past decisions, inspect resolutions, and reopen or wake snoozed actions in both Standard View (`Actions` surface & Action detail) and Orbit Project View.
  - Added T3-aligned action snoozing (`echo.actions.snooze` / `echo.actions.wake` with persisted `snoozedUntil` presets, custom date/time picker, and automatic wake scheduling) across Action detail, Actions surfaces, and Orbit Project View.
- **T3-Aligned Desktop Auto-Updates & Native Wake Notifications:**
  - Aligned desktop auto-update packaging and release CI with T3 Code (`app-update.yml`, merged multi-arch `latest*.yml`, `.blockmap` preservation, `electron-updater` on Windows/Linux/signed macOS, and verified DMG download + Finder mount on unsigned macOS).
  - Dispatched automated orchestrator wakes via T3 native `OrchestrationV2Notification` with compact fingerprinted delta wakes and noise filtering.

### Fixed
- **Orbit Overview & Project View Polish:**
  - Restored mockup-faithful Project Orbit View left-side 60fps critically-damped spring animations (`SPRING = 14`), tab-aware focal scaling (`Actions` / `Goals` / `Threads` / `Goal View` with zero-jump selected ring and steady center/right column), action/goal/thread focus lens, linked check-segment lighting, and interactive ring check ticks.
  - Redesigned the Orbit **Layout** menu (and aligned sibling board/session menus) with T3 Code's native `<MenuRadioGroup>` / `<MenuRadioItemIndicator />`, semantic leading icons, and single-line hover/focus preview captions.
  - Fixed Orbit failed-badge icon centering, mockup-exact goal ring colors, focused action pill clearance, contextual inline `New goal` inside the `Goals` tab, zero-flash hydration on page reload (animated `EchoMark` boot logo), symmetrical 12px outer chrome insets, removed redundant cluster center back buttons, removed noisy `"N snoozed"` hero subtitles, and switched the Action detail pager (`< N of M >`) to borderless ghost buttons.
- **Standard View & Sidebar UX Cohesion:**
  - Aligned sidebar `Snoozed` / `Settled` sections to the bottom (matching T3 Code), placed `Orchestrator` first in the project switcher, aligned Edit-mode board/goal deletion & add-widget controls, cleaned up worker-thread right-panel Orchestrator surface headers, and aligned Widget Builder header styling.
- **Widget Sandbox & MCP Budget Hardening:**
  - Fixed widget sandbox execution under Electron (`ELECTRON_RUN_AS_NODE=1`, self-healing harness cache, stdout flush, `windowsHide`) and enforced a universal 20 KB UTF-8 MCP response budget with paginated `echo_read_action` and lean `echo_get_context`.

## [0.1.0-alpha.4] - 2026-12-10

### Fixed
- **Orchestrator MCP Tools Available Across All Providers (Codex, Claude, ACP/Antigravity, Cursor, OpenCode):**
  - Registered each Home, Project, and Widget Builder orchestrator's `echo` HTTP MCP server natively inside T3 Code's per-project `ServerSettingsService` (`projectSettingsOverrides[t3ProjectId].mcpServers.echo`) with `Authorization` stored as `sensitive: true` in T3's `ServerSecretStore` (redacted in `settings.json` and client snapshots, materialized into every provider session, and strictly isolated from normal user repositories per Invariant I7).
  - Resolved `masterLoopbackUrl` from the live bound `HttpServer.address` (preserving loopback-only Invariant I10 across dynamic `--port 0` Desktop restarts) and re-synced all active orchestrator workspaces on every startup, including pre-existing Alpha 3 orchestrator threads.
  - Hardened `OrchestratorThreads` with SHA-256 token-digest lookups, single-flight concurrent workspace initialization, retry-safe registration without cache poisoning, and owner-only `0o600` permissions on `.mcp.json`.
- **Full MCP Streamable HTTP Spec Compliance on `/api/echo/mcp`:**
  - Mounted `GET /api/echo/mcp` (`405 Method Not Allowed` with `Allow: POST, DELETE`) and `DELETE /api/echo/mcp` (`204 No Content`) so T3's `GET *` SPA catch-all never serves `index.html` to MCP clients probing SSE, added `WWW-Authenticate: Bearer` on `401` and `Cache-Control: no-store` on all MCP responses.
  - Added `protocolVersion` negotiation (`2025-06-18` / `2025-03-26` / `2024-11-05`), `202` empty responses for all JSON-RPC notifications, empty `resources/list` / `resources/templates/list` / `prompts/list` handlers, accurate MCP tool `annotations` on all 19 tools, and MCP-compliant `{ isError: true, content }` tool error results.
- **Enterprise Integration & Protocol Test Coverage:**
  - Added end-to-end integration tests against real T3 `ServerSettingsService` + `ServerSecretStore` + `resolveAgentTools` (covering 3-scope isolation, redacted disk persistence, legacy thread upgrades, and dynamic-port restarts), SPA catch-all route conflict tests, live `codex app-server` MCP handshake & `tools/call` verification, and production E2E assertions in `scripts/test-e2e.ts`.

## [0.1.0-alpha.3] - 2026-12-10

### Added
- **Flexible Echo Master Hosting (Remote VPS Master + Local Worker / Client-Only Desktop):**
  - Choose which server owns Echo Master in **Settings → Environments** (`Auto` or pin any connected remote VPS/Tailscale/SSH server), with live server probing (`master` vs `worker_only`), one-click **Use as Echo Master**, and split-brain warnings.
  - Added persisted **This computer** local desktop role (`Master` / `Worker` / `Client only`) so Echo Desktop can keep local repositories running as a Worker (`ECHO_ENABLED=0`) or act purely as a thin client while an always-on VPS hosts Echo Master. Secondary WSL backends also automatically pass `ECHO_ENABLED=0`.
  - Added full remote Master transport support (Bearer, DPoP, and same-origin cookie auth), `ECHO_PUBLIC_URL` / `ECHO_MASTER_NAME` / reverse-proxy `X-Forwarded-*` pairing URL resolution, and updated VPS deployment guides (`deploy/README.md`, Docker, systemd).
- **In-App GitHub Releases Update Checks (Stage 1):** Packaged Echo Desktop builds now check `rodolphebarbanneau/echo` GitHub Releases from **Settings → About** and open the matching verified installer download without touching upstream T3 Code feeds.
- **Sidebar Draft Threads & Thread Actions:** Unsent composer drafts stay visible in the sidebar with discard controls, and every thread card now includes a `···` menu for Settle/Unsettle, Snooze 1h/Unsnooze, Archive/Unarchive, and Delete.

### Fixed
- **Instant "New Thread" Without Requiring a Repository First:** Clicking **New thread** immediately opens a Scratch thread (on local or any connected remote VPS) instead of blocking with `"Add a repository first"`, and project-scoped **New thread** inside a project with zero linked repos starts a clean Scratch thread rather than hijacking another project's repository.
- **Electron Hash-History Redirect Loop (`/?draft=1`):** Fixed `_chat.index` to read TanStack Router's `useLocation().searchStr` instead of `window.location.search`, which was empty under Electron's `echo://app/#/?draft=1` hash routing.
- **Native "Add Repository" Everywhere:** Always show the **Repositories** section in **Settings → Projects** (even when empty) with **Add repository** wired to T3's native `add-project` flow (local picker, remote VPS browser, Git clone, create repo, WSL), replaced dead-end settings redirects in `CreateProjectDialog`, preserved `project`/`machine`/`checkout` query params, and raised the Command Palette z-index (`z-60`) above the Settings modal (`z-50`).
- **Workspace Picker Hygiene:** Filtered internal Echo orchestrator/widget-builder directories out of Command Palette lookups and filtered T3 Scratch workspaces out of repo import lists.

## [0.1.0-alpha.2] - 2026-12-09

### Fixed
- **Electron Desktop Master Connection (`405` / CORS):** Resolved the primary local Echo Master `httpBaseUrl` dynamically via `window.desktopBridge` instead of posting to `echo://app/api/echo/rpc`, authenticated packaged desktop RPC requests with `credentials: "omit"` and `Authorization: Bearer <token>`, and streamed `/api/echo/events` SSE over `fetch` (`ReadableStream`) so live sync works seamlessly in packaged Windows, macOS, and Linux apps.
- **Website & Release Hygiene:** Matched `echo.brbnn.com` favicon to the full-bleed adaptive Echo tab icon, fixed Linux x64 primary download asset detection (`x86_64.AppImage`), and cleaned up site/README navigation and naming.

## [0.1.0-alpha.1] - 2026-12-09

First public alpha release of Echo built on pinned upstream T3 Code (`v0.1.14`).

### Highlights
- **Build-Time Overlay Architecture:** Clean 8-patch overlay (`85/120` lines budgeted) with zero edits to `upstream/t3code`, full branding and trademark hygiene (`check:branding`), and reproducible builds via `overlay:apply` / `overlay:check`.
- **Overview (Orbit) Spatial Workspace:** Interactive project rings, drag-and-drop project clustering, cluster zoom, Project/Goal/Action stages, Board face, rising live Orchestrator conversation sheet, voice/text pill composer, and instant `V` toggle with Dashboard.
- **Action Inbox & Inline Ask-First:** Consolidated approval, input, review, and failure triage with raw T3 evidence blocks, multi-step wizards, keyboard shortcuts (`1-9`, `Enter`, `R`, `A`, `E`/`S`, `O`, `J`/`K`), undoable automated actions, and inline `Before you answer` side-chat directly below Action content with a unified `Answer` / `Ask` floating glass composer.
- **Goals, Checks & Deterministic Proof:** Project goals with verifiable checks (`pr_merged`, `ci_green`, `file_exists`, approved `command`), continuous wake loops, and deterministic ActionGate policy enforcement (Invariants I1–I13).
- **Native Widget Boards & Sandboxed `@echo/widget-sdk`:** Customizable multi-board layouts, 11 built-in reactive widgets, dedicated widget-builder threads with completion-gated board placement, Split Studio inside Settings -> Widgets, git-backed `~/.echo/widgets/` storage, and `.echo-widget.zip` / Git import & export.
- **Cross-Platform Desktop Packaging (`win`, `mac` arm64+x64, `linux` x64+arm64):**
  - Isolated Echo desktop identity (`com.echo.desktop`, `echo-v1` Electron `userData`, `~/.echo/userdata`, `echo-desktop` Linux binary, Echo macOS/Linux/Windows icons & DMG backgrounds) that coexists cleanly alongside stock T3 Code.
  - Safe auto-updater guard preventing accidental upstream `pingdotgg/t3code` updates on unsigned alpha builds.
  - Automated multi-OS GitHub Actions release pipeline with integrated packaged Electron + `@echo/server` + `node:sqlite` smoke verification and `SHA256SUMS.txt` checksums.
- **Code Quality & CI Hardening:**
  - Dedicated zero-error Echo lint gate (`npm run lint`) covering React Compiler/Hooks/Ref safety, ESLint correctness, schema compilation, em-dash copy hygiene, and zero non-test `as any` casts.
  - Full CI verification covering branding, overlay boundary, lint, typecheck, production build, unit/scenario/sandbox tests, synthetic orchestrator evals, and the 11-check browser E2E suite.
  - Rich pre-seeded demo launcher (`npm run demo`).
