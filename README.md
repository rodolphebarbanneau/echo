# Echo

> **Unofficial Notice:** Echo is an independent open-source project built on top of the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) codebase. Echo is **not** affiliated with, endorsed by, or sponsored by Ping Labs / T3.

Echo is an orchestration, **Action** inbox, **Goals / Checks / Proof**, and native **Widget Boards** control plane layered as a clean build-time overlay on pinned upstream T3 Code (`v0.1.14`).

## Architecture Highlights

- **Zero-sprawl build-time overlay (not a fork, not an iframe):** Upstream T3 Code stays pinned in `upstream/t3code` (6 minimal patches, `< 40` changed lines total). All Echo code lives in `packages/` and `overlay/`.
- **Master + stock workers:** Only your Master server runs Echo (`@echo/server` mounted onto T3 Code's HTTP router at `/api/echo/rpc`, `/api/echo/events`, and loopback-only `/api/echo/mcp`). Worker machines stay 100% stock T3 Code.
- **Action Inbox:** Consolidates worker approvals, buried questions, automated review-until-clean results, and failed runs with raw T3 evidence, Ask-first side-chat, multi-step T3 wizards, keyboard triage, and one-click Undo for automated actions ("Handled for you").
- **Goals, Checks & Proof:** Deterministic verifiers (`pr_merged`, `ci_green`, `file_exists`, approved `command`) own check truth. Orchestrator agents can propose checks and suggest links, never mark checks met (Invariant I1).
- **Deterministic ActionGate:** Policy switches (`handleSmallThings`, `reviewEnabled`, `landingMode`, `protectedBranches`, budgets) are enforced in TypeScript code before every worker side effect (Invariants I4–I8).
- **Native Widget Boards & `@echo/widget-sdk`:** Multi-board layouts with 11 built-in reactive widgets plus custom sandboxed TypeScript widgets stored in git-backed `~/.echo/widgets/`, rendered with T3 Code's native primitives, with `.echo-widget.zip` and Git import/export.

## Quickstart (Fresh Machine)

### Prerequisites
- Git (on Windows: `git config --global core.longpaths true`)
- [Vite+ (`vp`)](https://vite.plus) — manages the pinned Node & pnpm toolchain required by T3 Code.

### Install & Run
```bash
git clone --recurse-submodules https://github.com/rodolphebarbanneau/echo.git
cd echo

# 1. Assemble .build/t3code, apply Echo patches, and install dependencies
node scripts/overlay.ts apply

# 2. Verify branding hygiene and overlay patch boundaries
node scripts/check-branding.ts
node scripts/overlay.ts check

# 3. Run typecheck & tests
npm run typecheck
npm run test

# 4. Start Master dev server + web UI with live overlay sync
npm run dev
```

## Updating Upstream T3 Code

```bash
node scripts/sync-upstream.ts v0.1.15
```

See [docs/specs.md](docs/specs.md) for the complete architecture, data model, 13 invariants (I1–I13), security model, and verification gates (G1–G15).
