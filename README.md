<p align="center">
  <a href="https://echo.brbnn.com">
    <img src="./assets/readme-banner.png" width="100%" alt="Echo desktop app showing Overview and Actions" />
  </a>
</p>

<h1 align="center">Echo</h1>

<p align="center">
  <strong>The open-source orchestration layer for coding agents, built on T3 Code.</strong>
</p>

<p align="center">
  <a href="https://echo.brbnn.com"><strong>Website</strong></a> ·
  <a href="https://github.com/rodolphebarbanneau/echo/releases"><strong>Download</strong></a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

Echo brings coding agents, goals and decisions together in **Spaces**. A Space can start with a single goal or bring together several T3 Code Projects across machines. You can link a Project to multiple Spaces and keep its existing threads, worktrees and history.

Use your own subscriptions with Claude Code, Codex CLI, OpenCode, Antigravity, Grok Build, Muse Code or an ACP-compatible agent.

## Your first workspace

On a fresh desktop installation, choose **Create a workspace** to host one on this computer or **Connect to a workspace** to join an existing host. You can skip agent setup and organize your Spaces immediately. The avatar menu switches workspaces in both the standard view and Orbit.

- **Settings → Workspaces** manages names, icons, host startup, snapshots and recovery.
- **Settings → Environments** retains T3 Code’s Map and List. **Add machine** lets you authorize access from this device and execution by the workspace independently.
- **Settings → Sharing & access** issues and revokes device invitations. Phone and browser invitations work without access to any execution machine.

See the [workspace guide](./docs/workspaces.md) for upgrades, local services and recovery. The [server guide](./deploy/README.md) covers separate deployments on one server.

## What you get

- **Spaces** stay where you put them, even when work finishes. In **Settings → Spaces**, choose an icon or image, link Projects, manage Boards and set orchestration rules.
- **Orbit** gives you an overview of every unarchived Space. Arrange Spaces in clusters, inspect goal progress and open pending Actions. Press `W` to switch between the overview and a Board. Press `V` to leave Orbit.
- **Boards** hold live widgets across all Spaces or within a single Space. In a new Space, choose **Create default board** for the standard widgets or **Start with blank canvas** to pick your own. You can leave and make this choice later.
  - Choose **Edit the board** and select a widget. Open its name in the toolbar or press `Enter` to move, stack, or swap it.
  - Drag the right edge to change width, the bottom edge to change height, or the bottom-right corner for both. **Width** shows the share of the board and lists exact column counts. Move a card left to unlock wider sizes. **Height** can fit the content, use a preset or take a custom value from 3 to 24 grid rows. Widening a card moves or wraps neighbors on its right and preserves their sizes.
  - To stack cards beside a tall widget, drag a card under its shorter neighbor until **Stack below** appears. Each card has its own width and height. Narrow one card, then drag another into the space next to it or choose **Place beside** from the move menu. Drop between rows for a new row, or release outside the board to cancel.
  - Open **Layout** to add or remove a gap above the selected row. **Pack rows** closes gaps across the board while keeping widget sizes and order. **Reset layout** restores default sizes and spacing. On a phone, swipe a card to scroll, drag its handle to reorder, or tap the card for controls.
  - Arrow keys move the focused widget. Hold `Shift` to resize it or use `Alt` with up or down to stack or separate cards. Press `Escape` to cancel a drag.
- **Widgets** can appear on multiple boards with different sizes and positions. Build custom TypeScript widgets in the local widget repository. Choose an icon, name and description during setup, or use the pencil beside the widget name in **Settings → Widgets**. Appearance changes apply across boards.
- **Actions** collect approvals, questions, code reviews and failed runs in one queue. Ask for clarification before unblocking a worker or save a recurring decision as a rule.
- **Goals and checks** track progress with evidence from merged pull requests, CI, files and verification commands.
- **Remote workers** run stock T3 Code on machines connected over LAN or Tailscale. Echo Desktop keeps its own profile so it can run alongside T3 Code.

## Set a Goal and answer Actions

Create a Goal in a Space. The event loop is on by default for new Goals. Echo can propose checks, hand work to a worker, inspect its report and bring the next decision back to **Actions**. You can turn the loop off for manual planning. A worker finishing a run does not prove that a check passed.

For a browser task, an Action may offer supervised help on a named machine. Review the task and Project before choosing **Let Echo help**. You can also complete the task yourself or decline it. Enter passwords, tokens and sign-in codes directly in the service or the native private prompt. The worker needs browser tools on that machine.

**Do this yourself next time** saves a preference when a suggestion is available. You can also add or remove preferences under **Settings → Spaces → Learned & manual rules**. Use Space policies to require approvals or protect branches. The orchestrator can propose a tighter restriction for you to review.

In **Settings → Spaces**, choose a Space and open **Automation & approvals**. Turn off **Automate routine worker tasks** to approve each worker launch, follow-up, routine answer and archive in Actions. Echo always asks for worker permission requests, supervised assistance, explicit model overrides and force pushes.

Git operations have separate rules. Echo can automatically push an unprotected work branch and open a pull request from it. Add `*` under **Protected branches** to require approval for every branch Echo pushes, opens a pull request from or merges into. These rules apply to Echo’s own operations. A worker’s shell access depends on its runtime permissions.

## Find your work

The **Root** view shows open Actions, active Spaces and native threads across the workspace. Collapse **Pending actions** to reach your Spaces, then expand it to resume at the same decision. Choose a Space to see its goals and threads. To return to Root, choose **Root** in the Space switcher or corner menu. Use the settings button at the top right to edit the current Space.

From a Board, select the folder icon or Space name to open its Orchestrator. Click **Orchestrator** in the header to switch conversations. In the right panel, choose **History** to search dates and previews and read earlier conversations, or **Actions → Snoozed** for deferred decisions. You can also click a Goal, Action or thread title to switch within its Space, queue or Project.

Open **New thread → Orchestrator** to continue the conversation for Root or the selected Space. You can also use the composer on a Board or in Orbit. For a regular thread, choose **No project** or a Project. Shift-click **New thread** from an existing thread to use its current Project.

A shared Project can host work for several Spaces. Each conversation belongs to one Space or **Outside Spaces**. Starting work inside a Space assigns it there. From Root, a Project with exactly one eligible Space proposes that Space. Change it in the draft details or use **Move to Space…** in an existing thread’s menu. Linking a Project later leaves its existing conversations where they are.

**Active** starts collapsed. **Working**, **Snoozed** and **Settled** follow your T3 settings. The Project picker filters conversations within the current workspace. For an unassigned-only view, choose **Settings → Appearance → Custom → Outside Spaces only**.

The native T3 Code sidebar keeps thread search, pinning, drag and drop, snoozing and settlement. Enable **Thread groups** under **Settings → Labs** on supported environments.

To organize Spaces, Actions or goals, right-click a card and choose **Add to group…**. Drag a card under a heading, between members or onto a collapsed heading to join a group. Drag the heading to move the whole group. With a card focused, use Alt+↑ or Alt+↓ to move it, Alt+→ to group it with the preceding row and Alt+← to move it out.

Space groups also appear as clusters in Orbit. Use **Layout → Arrange Spaces…** to change membership or order. Choose **In order** to follow the sidebar order on the canvas. Groups are saved on this device for each Master.

Under **Settings → Appearance → Sidebar**, choose a preset, change the sections shown at Root and inside Spaces, or customize thread, Space, goal and Action rows. Presentation preferences stay on your device.

## Download

Prebuilt desktop installers for **macOS**, **Windows**, and **Linux** are published on [GitHub Releases](https://github.com/rodolphebarbanneau/echo/releases) and at [echo.brbnn.com](https://echo.brbnn.com/#download):

| Platform | Architecture | Installer |
| --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) / Intel (`x64`) | `.dmg` / `.zip` |
| **Windows** | 64-bit (`x64`) | NSIS `.exe` |
| **Linux** | `x64` / `arm64` | `.AppImage` / `.deb` |

Verify any download against the release checksums:

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

<details>
<summary>Unsigned alpha install notes (macOS &amp; Windows)</summary>

- **macOS:** Right-click `Echo.app` and select **Open**, or remove quarantine with `xattr -dr com.apple.quarantine /Applications/Echo.app`.
- **Windows:** Click **More info** then **Run anyway** on the SmartScreen prompt.
- Echo Desktop checks Echo's GitHub Releases for updates. On unsigned macOS builds, it verifies the downloaded disk image and opens it in Finder for manual installation.

</details>

## Run from source

### Prerequisites

- Git (on Windows: `git config --global core.longpaths true`)
- Node.js 24+ for the repository scripts and [Vite+ (`vp`)](https://vite.plus) for the workspace. The pinned upstream workspace specifies Node.js 26.14.0.
- Rust (`cargo`) only when packaging native desktop installers

### Quick start

```bash
git clone https://github.com/rodolphebarbanneau/echo.git
cd echo
git submodule update --init upstream/t3code
npm run overlay:apply
npm run dev
```

To explore sample Spaces, goals, checks, Actions and widgets, build the server and its embedded web client after applying the overlay. Stop the demo before rebuilding, then start it again and reload any open tabs. Otherwise a running server can serve a newer web client while still using the previous code.

```bash
node scripts/run-in-build.ts --filter t3 build
npm run demo
```

The demo reopens its previous workspace under `~/.echo/demo`, including native Projects you created. Use `npm run demo -- --fresh` for a separate, newly seeded workspace. The launcher prints its directory. Pass that directory to `--data-dir` to reopen it.

### Upgrade an existing installation

Before opening a previous installation's data with this build, close Echo and follow the [Spaces and Root upgrade guide](./docs/space-upgrade.md). Upgrade the Master and clients together for API 4. The offline tool previews database and widget changes with `--dry-run` and backs up the data before applying them. The Master finishes the Root workspace move on first startup. Review and reapprove any command checks invalidated by the upgrade. Fresh installations can skip this step.

### Upstream version

The [overlay manifest](./overlay/manifest.json) pins [T3 Code v0.1.16](https://github.com/pingdotgg/t3code/tree/64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff) for native Thread groups. The submodule checkout in Quick start uses this exact revision.

<details>
<summary>Verification suites, desktop packaging &amp; upstream sync</summary>

Edit Echo sources in `packages/` and `overlay/`. After code changes, run `npm run overlay:sync` to refresh the generated workspace before testing. For patch, dependency or upstream changes, rerun `npm run overlay:apply`. It resets the generated worktree, so edits made directly under `.build/t3code` will be lost.

```bash
# Branding, overlay boundary, strict lint gate, and typecheck
npm run check:branding
npm run overlay:check
node scripts/run-in-build.ts --filter t3 build
npm run lint
npm run tc

# Unit/invariant/scenario tests, synthetic evals, and browser E2E suite
npm run test
npm run evals
npm run smoke
npm run test:e2e
npm run test:demo
node .build/t3code/apps/web/node_modules/playwright/cli.js install chromium --only-shell
npm run test:native

# Build a desktop installer with packaged Electron + SQLite smoke check
npm run build:desktop -- --platform win --arch x64 --smoke
npm run build:desktop -- --platform mac --arch arm64 --smoke
npm run build:desktop -- --platform linux --arch x64 --smoke

# Refresh the pinned T3 Code release
node scripts/sync-upstream.ts v0.1.16
```

</details>

The [technical specification](./docs/specs.md) describes the runtime boundaries and test expectations. The [implementation report](./docs/implementation-report.md) records the Spaces migration and validation results.

To exercise an unpacked app in an isolated graphical session, run `node scripts/smoke-desktop-ui.ts --executable "<absolute path to Echo executable>"`. The test uses a disposable profile and saves captures under `.build/desktop-ui-smoke/`.

## License

Echo is released under the [MIT License](./LICENSE), built on the open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase.
