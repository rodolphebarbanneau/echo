# Testing Echo offline

Creating a Goal, answering a question or restarting a host can dispatch work. Always run integration tests with isolated profiles and the fixture provider. Keep diagnostic records free of bearer tokens, prompts, account identifiers and pairing URLs.

## Choosing a suite

Run `npm run test:upstream` before installation to check the pinned inputs in a disposable copy. Follow the [build instructions](../CONTRIBUTING.md#verify-a-change) before running tests against the application. Finish builds before starting browser tests. A desktop build can replace the web assets used by a running test server.

Use `npm run test:tools` for the tooling and integration tests that run with Node. The runner discovers `*.test.ts` under `scripts/` and `tests/`. Put a module’s unit tests beside it. Put scenarios that exercise several components in the matching suite under `tests/`. Keep checks that need a physical machine, an installer or a historical checkout behind explicit commands.

The browser suites start at `tests/e2e/run.ts`, `tests/demo/run.ts` and `tests/workspaces/run.ts`. Each uses its own disposable profile. Shared scenario reporting lives in `tests/shared/`. Server, desktop, upgrade and visual checks have separate directories here.

## Which checks can dispatch work?

| Command | Behavior |
| --- | --- |
| `npm run smoke` | Serves the built web app with the native server source. Exercises RPC, persistent SQLite, SSE, a widget, scoped MCP and synthetic turns. |
| `npm run test:swarm` | Runs three Spaces concurrently on a disposable Master using simulated providers. Verifies the model and traits used for each turn, review decisions, replay, paused restart, interruption, queue cancellation and resume. |
| `npm run test:e2e` | Runs the service and pair command test first. Starts another Master and drives Chromium. Creating work, scheduler ticks, native messages and the widget builder can dispatch turns. |
| `npm run test:demo` | Seeds a disposable demo and opens Chromium. Exercises Actions, clarification, automatic wakes and restart against the same test database. |
| `npm run demo -- --smoke` | Seeds a new temporary demo, checks snapshot counts and runs the synthetic turn checks without launching a browser. |
| `npm run demo` | Interactive local demonstration with simulated answers. Uses loopback and keeps sample data under `~/.echo/demo` by default. Prints a private one-click pairing link and can open the user's browser. Use a dedicated demo directory. |
| `npm test` | Runs the isolation preflight, then unit and integration tests. Engine tests use injected hosts, projections, gateways and receipts for scheduled work, analysis, follow-up, review and recovery. The recovery tests terminate isolated child processes at 23 boundaries. They check the reopened SQLite database and use a separate simulated receiver log to detect repeated dispatch. |
| `npm run test:native` | Native web components in a browser with test bindings. No standalone Master is needed. |
| `npm run evals` | Synthetic orchestration checks with a local gateway and fixtures. Model quality and billing cannot be inferred from these checks. |

## How containment works

1. `scripts/offline/environment.ts` builds an allowlisted child environment with separate homes, provider directories, configuration, local Git settings and temporary storage. Automated Master runs allocate a free loopback port and fresh databases. Browser automation uses a fresh profile, a rejecting proxy and restricted hostname resolution. Test setup installs browser binaries before the offline stage.
2. `scripts/offline/provider.ts` launches a separate Node process with private IPC and read access to `scripts/offline/`, the generated workspace and the disposable home. Only the disposable home is writable. `scripts/offline/child.ts` requires the launch handshake. It resolves whole source modules before startup, including the driver catalog, host, offline discovery, prices and temporary secret storage. On versions of Node that gate network access, the fixture requests socket permission to listen on loopback. Its guard restricts outbound sockets to the assigned loopback port. Process services use T3's direct spawner to keep child commands under that guard. The fixture skips host and forge CLI discovery, power inhibitors and native resource monitoring. On Windows the guard permits the system cleanup utility only for a live process launched by the guard. Missing required substitutions abort startup. The normal application has no test RPC, fixture flag or fallback to a fixture account.
3. `scripts/offline/composition.ts` supplies one typed recording driver under the native Codex instance ID. It uses a fixed model snapshot time and emits synthetic turn events through the native session manager. The engine's own timers and SQLite writes still run. The host checks the registered adapter's identity and exercises the injected analysis boundary before returning to the engine. The review check uses a real disposable native Project, the offline model and a fixed one-line diff supplied only for its synthetic worker. The worker must actually run through the native adapter.
4. MCP test clients acquire short-lived workspace leases over IPC after server registration. A newer native session can invalidate a previous lease. Credentials stay out of workspace files. A disconnected fixture exits. Guard failures report counters through IPC and terminate the server even when the caller catches an error.
5. `scripts/offline/turns.ts` creates a synthetic Goal, waits for an automatic turn, a retry and its follow-up Action, asks a question and sends a direct native message. It requires the fake answer and counter increases. The startup analysis probe is included in `analyses`. After that probe, the common turn check launches a worker through the Space MCP endpoint and requires both a new analysis and an automatic review. Any nonzero `realAdapters`, `providerProcesses`, `externalConnections` or `registrationFailures` fails an ordinary run.

Run `node --test scripts/offline/provider.test.ts` after installing the overlay. It checks refusal without IPC, rejected operations caught by their caller and deliberately missing registration before any provider session. It also checks that Git discovery stops at the demo boundary and that Settings can request voice status without launching a GPU probe. Native transcription is unavailable in the demo.

Run `npm run test:demo` against the built web assets to check reconnection. A stopped host should show one native reconnect control in the Orchestrator. If only Echo loses its connection, its banner should report the stale data and clear when sync resumes.

## Worker report checks

`npm test` exercises both structured provider response formats using injected transports, quota exhaustion, delayed responses, request privacy and two isolated loopback workers. The [extraction regression suite](../evals/README.md) uses local production logic. The process recovery suite kills disposable child processes and reopens their SQLite files. An uncertain receipt must leave one visible recovery path. No automated test needs a provider account or a linked machine.

`node evals/worker-classifier.ts` without arguments checks the synthetic dataset and prints the request bounds without making a network request. Its explicitly authorized live mode is separate from all installation, CI, test and demo commands.

## Optional physical machine check

This separate integration test needs network access to a trusted Linux SSH host with Python 3 and a standalone stock T3 Code binary. Install the pinned build dependencies locally, run `npm run overlay:sync`, and use an SSH account with an existing verified host key and batch authentication.

```sh
node tests/server/remote-machine.ts user@host /absolute/path/to/t3
```

The test starts a disposable T3 server under a private directory in `/tmp` and forwards its loopback port over SSH. It exchanges a single-use invitation, checks the machine identity, reads the shell, tests denial of administrative access, and disconnects the machine. Stock T3 Code 0.1.16 requires an administrator to revoke the session. The test uses the disposable server's administrator to do that, then checks that Echo retries the pending operation and clears the credential. The SSH session owns the temporary server and its cleanup. This check uses no existing T3 profile, project or provider account.

## Limits

Linux CI runs the verification commands via `bash .github/scripts/run-offline.sh <command>`. This creates a network namespace with only loopback, drops privileges and clears the inherited environment before tests. Descendants inherit the namespace. Tool installation and builds are separate stages. Local application guards and browser policies do not provide equivalent operating-system confinement for arbitrary native code. Run checks in an isolated account or runner with no real provider credentials.

The fixture uses the native server source and built SPA. Temporary settings use rename without an fsync guarantee under Node permissions. These checks do not certify packaged desktop startup, production server bundles, credential storage durability or genuine provider behavior. The desktop packaging smoke and manual UI scripts are outside this harness. Keep real-provider evaluations separate and run them only with explicit authorization, a dedicated account and a fixed budget.

## Workspace acceptance

After building the server with its bundled web client, run `npm run test:workspaces` for Chromium coverage of the setup choices, separate browser windows, persisted selection, offline recovery, native Map and List, phone invitations and revocation. The test uses an isolated fixture and writes screenshots under `.build/workspace-check` by default.

Run `npm run test:hosts` to launch two temporary workspace hosts and verify that each accepts only its own desktop credential. The default test suite also runs this check when the built server is available.

After also packing the desktop app with `vp pack` from `.build/t3code/apps/desktop`, run `npm run test:desktop-workspaces` on a desktop with Electron installed. It exercises a fresh, disposable profile, two independent local hosts, draft isolation while switching, navigation after restart, identity checks and snapshot recovery. It never uses the signed application’s profile or changes the real OS login setting.

The folder picker scenarios use the real renderer, desktop bridge and local servers. They replace only Electron’s operating system dialog with choices from a temporary directory. They cover adding a Project, attaching a folder to a draft, cancellation and stopping a workspace while the dialog is open. The New Space scenario checks that the name, color and existing selections survive a cancelled pick and that choosing the same folder twice creates exactly one link when the form is submitted.

For an upgrade check, prepare the released Alpha 9 sources and their pinned overlay in a separate directory. Set `ECHO_ALPHA9_ROOT` to that directory, then run `npm run test:upgrade`. Both versions run in temporary profiles. The test compares the workspace records, evidence and duplicate-delivery safeguards across the upgrade.

## Regression checks

Build each revision with the same pinned runtime and browser on the same machine. Set `ECHO_E2E_SHOTS_DIR` to an empty directory for each suite and revision. Run `npm run test:e2e` and `npm run test:demo` separately. Keep the reference outside the candidate directory.

```sh
npm run test:visual -- e2e --baseline .build/reference-e2e --current .build/current-e2e
npm run test:visual -- demo --baseline .build/reference-demo --current .build/current-demo
```

The comparator checks stable regions at full resolution and writes the changed rectangles and a JSON report to `.build/visual-regression`. Review the original frames for focus, clipping, loading states and time-dependent content. An exception in `tests/visual/accepted-differences.ts` needs a bounded area, a verified defect, the fix and a regression test. The tool rejects stale exceptions. Keep raw browser captures private.

For publication, install the locked site dependencies with `npm ci --prefix site`, build Echo and run `npm run capture`. This uses the isolated release story and the actual UI. Use `-- --list` to inspect the available shots and `-- --out .build/captures` to inspect changes before replacing public assets. Check every frame for personal data and unresolved loading indicators. Rebuild the static site after changing images.

### Rehearse the studio workflow

Run `npm run capture -- --rehearse --out .build/captures` to capture the release story, create a paused task, verify its settings after a reload, bind it to a worker thread and remove it. Neither save enables the task.

To follow the two rollout decisions through their simulated workers, run `node --test scripts/demo/story/rollout.integration.test.ts` from the repository root. This exercise runs in a fresh profile and checks for duplicate launches, the approval gate and the links from each report to its next decision. It also runs in `npm test`.

For the companion recovery scenario, run the following command from `.build/t3code/packages/echo-server` after installing the overlay. It traces two simulated machines through a delivery failure, a coordinator restart and proof verification. The scenario also runs as part of `npm test`.

```sh
node ../../node_modules/vite-plus/bin/vp test run --config ../../vite.config.ts --reporter=verbose src/fleet/studioScenario.test.ts
```

### Workspace guide images

With the same site dependencies, the built server and client, the packed desktop app, Electron and Chromium available, run the optional capture from the repository root. On Linux, run it with a display.

```sh
npm run test:desktop-workspaces -- --capture-guides
```

This mode uses the desktop test's disposable profile. It captures Welcome, the local host form and the menu for two newly created workspaces, then switches back to Northlight. A separate isolated browser session opens the Environments list and the Workspace devices section of Sharing & access. The browser authenticates through a private request. The script never creates a device invitation.

The script checks the displayed labels and inputs against the expected sample content and rejects QR elements. Only after all five crops pass does it save WebP files and `site/public/screenshots/workspace-guides.json` with their dimensions, byte counts and SHA-256 digests. The main capture manifest stays separate. Inspect the five frames for clipping or private information, rebuild the site and run `npm --prefix site run check` to verify the guide links.

## Measuring performance

Use Node from the pinned T3 toolchain. Finish the production web, server and desktop builds before testing. Run one measurement at a time with the same inputs, browser, power mode and hardware. Save each run to a separate file. Keep measurements local, as machine information and error messages can appear in the output.

```sh
node scripts/performance/bundle.ts --out .build/performance/bundle.json
node scripts/performance/server.ts --out .build/performance/server.json
node --expose-gc scripts/performance/server-scale.ts
node scripts/performance/orbit.ts --out .build/performance/orbit.json
node scripts/performance/client-bench.ts --out .build/performance/client.json --iterations 4 --stability-cycles 10 --queue-sizes 8,50,200,500 --orbit-scale 24
node scripts/performance/desktop-bench.ts --out .build/performance/desktop.json --switch-iterations 8 --restart-runs 3 --idle-seconds 5 --gpu off
```

The scale test uses in-memory SQLite, up to 10,000 synthetic thread summaries and 50,000 resolved Actions. It writes `.build/performance/server-scale.json` by default. Use `--out` to keep separate baseline and comparison reports. The full snapshot measurement includes all history and excludes JSON encoding. Compare it with the filtered reads before changing which rows the client can see.

Compare cold and warm starts separately. Review median and tail latency, post-collection heap across repeated navigation, idle CPU, outbound counters, page errors and processes after shutdown. Repeat noisy results with competing builds stopped. Check rendered behavior and output equality alongside timing measurements.
