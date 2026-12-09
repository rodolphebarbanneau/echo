# Echo

> **Unofficial Notice:** Echo is an independent open-source project built on top of the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) codebase. Echo is **not** affiliated with, endorsed by, or sponsored by Ping Labs / T3.

Echo (`0.1.0-alpha.1`) is a goal-driven orchestration, **Overview (Orbit)**, **Action** inbox, **Goals / Checks / Proof**, and native **Widget Boards** control plane layered as a clean build-time overlay on pinned upstream T3 Code (`v0.1.14`).

## Architecture Highlights

- **Zero-sprawl build-time overlay (not a fork, not an iframe):** Upstream T3 Code stays pinned in `upstream/t3code` (8 minimal patches, `85/120` changed lines budgeted). All Echo code lives cleanly in `packages/` and `overlay/`.
- **Master + stock workers:** Only your Master server runs Echo (`@echo/server` mounted onto T3 Code's HTTP router at `/api/echo/rpc`, `/api/echo/events`, and loopback-only `/api/echo/mcp`). Worker machines stay 100% stock T3 Code.
- **Overview (Orbit) + Dashboard:** Spatial Overview canvas with project rings, drag-and-drop clustering, cluster zoom, Project/Goal/Action stages, Board face, rising live Orchestrator conversation sheet, and instant `V` toggle between Overview and Dashboard.
- **Action Inbox & Inline Ask-First:** Consolidates worker approvals, buried questions, automated review-until-clean results, and failed runs with raw T3 evidence, inline `Before you answer` side-chat directly below Action content (`Answer` / `Ask` composer toggle), multi-step T3 wizards, keyboard triage, and one-click Undo for automated actions ("Handled for you").
- **Goals, Checks & Proof:** Deterministic verifiers (`pr_merged`, `ci_green`, `file_exists`, approved `command`) own check truth. Orchestrator agents can propose checks and suggest links, never mark checks met (Invariant I1).
- **Deterministic ActionGate:** Policy switches (`handleSmallThings`, `reviewEnabled`, `landingMode`, `protectedBranches`, budgets) are enforced in TypeScript code before every worker side effect (Invariants I4–I8).
- **Native Widget Boards & `@echo/widget-sdk`:** Multi-board drag/resize layouts with 11 built-in reactive widgets plus sandboxed custom TypeScript widgets built in dedicated widget-builder threads, stored in git-backed `~/.echo/widgets/`, rendered with T3 Code's native primitives inside Settings -> Widgets & Split Studio, with `.echo-widget.zip` and Git import/export.
- **Isolated Desktop Identity:** Echo Desktop ships with its own app ID (`com.echo.desktop`), isolated Electron `userData` (`echo-v1`), isolated state directory (`~/.echo/userdata`), Linux binary (`echo-desktop`), and Echo icons — installing cleanly alongside stock T3 Code without collisions.

## Quickstart (Fresh Machine)

### Prerequisites
- Git (on Windows: `git config --global core.longpaths true`)
- [Vite+ (`vp`)](https://vite.plus) — manages the pinned Node & pnpm toolchain required by T3 Code.
- Rust (`cargo`) — only required if building native desktop installers (`npm run build:desktop`).

### Install, Verify & Run
```bash
git clone --recurse-submodules https://github.com/rodolphebarbanneau/echo.git
cd echo

# 1. Assemble .build/t3code, apply Echo patches, and install dependencies
npm run overlay:apply

# 2. Verify branding/desktop hygiene, patch budget, strict lint gate, and typecheck
npm run check:branding
npm run overlay:check
npm run lint
npm run tc

# 3. Run unit, invariant, scenario, sandbox, eval, and browser E2E suites
npm run test
npm run evals
npm run test:e2e

# 4. Launch Echo with rich pre-seeded demo data (projects, goals, checks, actions, boards)
npm run demo

# Or start Echo in live development mode against your own workspace
npm run dev
```

## Building Desktop Installers

Build signed or unsigned installers for the current host OS (with an integrated packaged Electron + `@echo/server` + `node:sqlite` smoke check):

```bash
# Windows (NSIS .exe + SHA256SUMS.txt + packaged smoke test)
npm run build:desktop -- --platform win --arch x64 --smoke

# macOS Apple Silicon / Intel (.dmg + .zip + SHA256SUMS.txt + packaged smoke test)
npm run build:desktop -- --platform mac --arch arm64 --smoke
npm run build:desktop -- --platform mac --arch x64 --smoke

# Linux x64 / arm64 (.AppImage + .deb + SHA256SUMS.txt + packaged smoke test)
npm run build:desktop -- --platform linux --arch x64 --smoke
npm run build:desktop -- --platform linux --arch arm64 --smoke
```

Cross-platform release builds for Linux (`x64` / `arm64`), macOS (`arm64` / `x64`), and Windows (`x64`) are automated via [`.github/workflows/release.yml`](.github/workflows/release.yml) when pushing a `v*` tag (for example `v0.1.0-alpha.1`) or running `workflow_dispatch`.

### Unsigned Alpha Notes
- Verify downloads with `sha256sum -c SHA256SUMS.txt --ignore-missing`.
- **macOS (unsigned alpha):** Right-click `Echo.app` -> **Open**, or run `xattr -dr com.apple.quarantine /Applications/Echo.app`.
- **Windows (unsigned alpha):** Click **More info** -> **Run anyway** on Windows SmartScreen.
- Automatic updates are disabled in unsigned alpha builds so Echo Desktop never downloads upstream T3 Code binaries.

## Updating Upstream T3 Code

```bash
node scripts/sync-upstream.ts v0.1.15
```

See [docs/specs.md](docs/specs.md) for the complete architecture, data model, 13 invariants (I1–I13), security model, and verification gates (G1–G15).
