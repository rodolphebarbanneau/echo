# Changelog

All notable changes to Echo are documented in this file.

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
