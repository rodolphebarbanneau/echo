<p align="center">
  <a href="https://echo.brbnn.com">
    <img src="./assets/readme-banner.png" width="100%" alt="Echo desktop app showing Overview (Orbit) and Action Inbox" />
  </a>
</p>

<h1 align="center">Echo</h1>

<p align="center">
  <strong>Goal-driven orchestration, spatial Overview, Action inbox, and native widget boards on top of T3 Code.</strong>
</p>

<p align="center">
  <a href="https://echo.brbnn.com"><strong>Website</strong></a> ·
  <a href="https://github.com/rodolphebarbanneau/echo/releases"><strong>Download</strong></a> ·
  <a href="./docs/specs.md">Architecture</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

> **Unofficial Notice:** Echo is an independent open-source project built on top of the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code. Echo is **not** affiliated with, endorsed by, or sponsored by Ping Labs / T3 Tools, Inc.

Echo layers a calm orchestration control plane directly onto your coding agents. Keep using your own subscriptions (Claude Code, Codex CLI, OpenCode, Antigravity, Grok Build, Muse Code, and any ACP agent) while Echo tracks goals against deterministic checks, triages worker interruptions into one keyboard-driven Action inbox, and lets you switch instantly between a spatial **Overview (Orbit)** and customizable **Widget Boards**.

## What you get

- **Overview (Orbit) + Dashboard:** See every active project as a live progress ring with color-coded Action marks, drag projects into clusters, zoom into Project / Goal / Action stages, or flip to Dashboard boards anytime with `V`.
- **Action Inbox & Inline Ask-First:** Consolidates worker approvals, buried questions, review-until-clean verdicts, and failed runs with raw evidence. Press `A` to interrogate the diff inline without unblocking the waiting worker, create standing rules, or hit one-click Undo on automated choices.
- **Deterministic Goals & ActionGate:** Verifiers (`pr_merged`, `ci_green`, `file_exists`, approved commands) own check truth. Policy switches, protected branches, and budgets are enforced in TypeScript before every worker side effect.
- **Native Widget Boards & `@echo/widget-sdk`:** Arrange 11 built-in reactive widgets across Home and project boards, or build sandboxed custom TypeScript widgets inside dedicated builder threads and Split Studio, stored in git-backed `~/.echo/widgets`.
- **Master + Stock Workers:** Run Echo on your Master machine; remote worker machines stay 100% stock T3 Code over LAN or Tailscale.
- **Clean Build-Time Overlay, Not a Fork:** Upstream T3 Code stays untouched in `upstream/t3code` with 8 minimal patches, and Echo Desktop ships with an isolated profile (`com.echo.desktop`, `~/.echo/userdata`) that installs cleanly alongside stock T3 Code.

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

### Try the seeded demo

Launch Echo with pre-seeded projects, goals, deterministic checks, waiting Actions, and native widgets:

```bash
git clone --recurse-submodules https://github.com/rodolphebarbanneau/echo.git
cd echo
npm run overlay:apply
npm run demo
```

Or run Echo in live development mode against your own repositories:

```bash
npm run dev
```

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

## Documentation

- [Architecture, Invariants & Verification Specs](./docs/specs.md)
- [Changelog](./CHANGELOG.md)
- [Website (`echo.brbnn.com`)](https://echo.brbnn.com)

## License & Attribution

Echo is released under the [MIT License](./LICENSE).

Built on top of the open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase. All T3 Code names, logos, and trademarks belong to T3 Tools, Inc. Echo uses its own independent branding, icons, desktop app identity, and distribution channels.
