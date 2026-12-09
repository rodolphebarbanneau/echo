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

Echo layers a calm orchestration control plane directly onto your coding agents. Keep using your own subscriptions (Claude Code, Codex CLI, OpenCode, Antigravity, Grok Build, Muse Code, and any ACP agent) while Echo tracks goals against real checks, collects worker decisions into one keyboard-first queue, and lets you switch instantly between **Overview** and customizable **Boards**.

## What you get

- **Overview & Boards:** See every active project as a live progress ring with pending actions, drag projects into clusters, zoom into Project / Goal / Action views, or switch to customizable Boards anytime with `V`.
- **Actions:** Consolidates worker approvals, questions, code reviews, and failed runs with full evidence. Press `A` to ask clarifying questions inline without unblocking the worker, turn repeated calls into standing rules, or hit one-click undo.
- **Goals & Checks:** Automated verifiers (`pr_merged`, `ci_green`, `file_exists`, commands) own check status, with policy guardrails and protected branches enforced in code before worker side effects.
- **Widgets:** Arrange live widgets across Home and project boards, or build sandboxed custom TypeScript widgets stored locally in `~/.echo/widgets`.
- **Multi-Machine:** Run Echo on your primary machine while remote workers stay stock T3 Code over LAN or Tailscale.
- **Isolated & Local-First:** Echo Desktop ships with its own isolated profile (`com.echo.desktop`, `~/.echo/userdata`) so it installs cleanly alongside stock T3 Code.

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
- Auto-updates are disabled in unsigned alpha builds so Echo Desktop never downloads upstream T3 Code binaries.

</details>

## Run from source

### Prerequisites

- Git (on Windows: `git config --global core.longpaths true`)
- Node.js 24+ and [Vite+ (`vp`)](https://vite.plus)
- Rust (`cargo`) only when packaging native desktop installers

### Quick start

```bash
git clone https://github.com/rodolphebarbanneau/echo.git
cd echo
git submodule update --init upstream/t3code
npm run overlay:apply
npm run dev
```

Want to try Echo with sample data (projects, goals, checks, actions, and widgets)? Run `npm run demo` instead.

<details>
<summary>Verification suites, desktop packaging &amp; upstream sync</summary>

```bash
# Branding, overlay boundary, strict lint gate, and typecheck
npm run check:branding
npm run overlay:check
npm run lint
npm run tc

# Unit/invariant/scenario tests, synthetic evals, and browser E2E suite
npm run test
npm run evals
npm run test:e2e

# Build a desktop installer with packaged Electron + SQLite smoke check
npm run build:desktop -- --platform win --arch x64 --smoke
npm run build:desktop -- --platform mac --arch arm64 --smoke
npm run build:desktop -- --platform linux --arch x64 --smoke

# Sync pinned upstream T3 Code release
node scripts/sync-upstream.ts v0.1.15
```

</details>

## License

Echo is released under the [MIT License](./LICENSE), built on the open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase.
