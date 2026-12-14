# Offline verification

## Incident note

A synthetic Goal in a browser check could wake an orchestrator and open a real provider session. Seeding the Goal, waiting for a schedule, restarting the server or asking a question can all schedule work without a human pressing Send. The earlier fixture depended on matching generated code. A changed bundle could miss the intended interception. No account or billing records are available here to establish whether a session ran or a charge occurred.

One legacy HTTP integration test also detected the installed Codex CLI and could start an app-server and thread for MCP negotiation. It did not submit a model turn. Its earlier runs had no fixture counters. The test now obtains the client settings from the restricted execution role, discovers tools and calls the authorized Space endpoint entirely over loopback. A separate version check in a temporary home unexpectedly selected upstream tests. The process group was stopped. This was outside the measured runs.

During verification the new guard also blocked native target discovery and background price lookups. The offline server now uses empty remote targets and local pricing. Neither lookup establishes past model usage. Keep diagnostic records free of bearer tokens, prompts, account identifiers and pairing URLs.

## Which checks can dispatch work?

| Command | Behavior |
| --- | --- |
| `npm run smoke` | Serves the built web app with the native server source. Exercises RPC, persistent SQLite, SSE, a widget, scoped MCP and synthetic turns. |
| `npm run test:e2e` | Runs the service and pair command test first. Starts another Master and drives Chromium. Creating work, scheduler ticks, native messages and the widget builder can dispatch turns. |
| `npm run test:demo` | Seeds a disposable demo and opens Chromium. Exercises Actions, clarification, automatic wakes and restart against the same test database. |
| `npm run demo -- --smoke` | Seeds a new temporary demo, checks snapshot counts and runs the synthetic turn checks without launching a browser. |
| `npm run demo` | Interactive local demonstration with simulated answers. Uses loopback and keeps sample data under `~/.echo/demo` by default. Prints a private one-click pairing link and can open the user's browser. Use a dedicated demo directory. |
| `npm test` | Runs the isolation preflight, then unit and integration tests. Engine tests use injected hosts, projections, gateways and receipts for scheduled work, analysis, follow-up, review and recovery. The recovery tests terminate isolated child processes at 23 boundaries. They check the reopened SQLite database and use a separate simulated receiver log to detect repeated dispatch. |
| `npm run test:native` | Native web components in a browser with test bindings. No standalone Master is needed. |
| `npm run evals` | Synthetic orchestration checks with a local gateway and fixtures. Model quality and billing cannot be inferred from these checks. |

## How containment works

1. `scripts/offline-environment.ts` builds an allowlisted child environment with separate homes, provider directories, configuration, local Git settings and temporary storage. Automated Master runs allocate a free loopback port and fresh databases. Browser automation uses a fresh profile, a rejecting proxy and restricted hostname resolution. Test setup installs browser binaries before the offline stage.
2. `scripts/fixture-provider.ts` launches a separate Node process with private IPC and file permissions scoped to the scripts, generated workspace and disposable home. `scripts/fixture-provider.mjs` requires the launch handshake. It resolves whole source modules before startup, including the driver catalog, host, offline discovery, prices and temporary secret storage. On versions of Node that gate network access, the fixture requests socket permission to listen on loopback. Its guard restricts outbound sockets to the assigned loopback port. Process services use T3's direct spawner to keep child commands under that guard. The fixture skips host and forge CLI discovery, power inhibitors and native resource monitoring. On Windows the guard permits the system cleanup utility only for a live process launched by the guard. Missing required substitutions abort startup. The normal application has no test RPC, fixture flag or fallback to a fixture account.
3. `scripts/fixture-composition.ts` supplies one typed recording driver under the native Codex instance ID. It uses a fixed model snapshot time and emits synthetic turn events through the native session manager. The engine's own timers and SQLite writes still run. The host checks the registered adapter's identity and exercises the injected analysis boundary before returning to the engine. The review check uses a real disposable native Project, the offline model and a fixed one-line diff supplied only for its synthetic worker. The worker must actually run through the native adapter.
4. MCP test clients acquire short-lived workspace leases over IPC after server registration. A newer native session can invalidate a previous lease. Credentials stay out of workspace files. A disconnected fixture exits. Guard failures report counters through IPC and terminate the server even when the caller catches an error.
5. `scripts/fixture-turns.ts` creates a synthetic Goal, waits for an automatic turn, a retry and its follow-up Action, asks a question and sends a direct native message. It requires the fake answer and counter increases. The startup analysis probe is included in `analyses`. After that probe, the common turn check launches a worker through the Space MCP endpoint and requires both a new analysis and an automatic review. Any nonzero `realAdapters`, `providerProcesses`, `externalConnections` or `registrationFailures` fails an ordinary run.

Run `node --test scripts/fixture-provider.test.mjs` after installing the overlay. It checks refusal without IPC, rejected operations caught by their caller and deliberately missing registration before any provider session. Run the full commands above against the built web assets for integration coverage.

## Worker report checks

`npm test` exercises both structured provider response formats using injected transports, quota exhaustion, delayed responses, request privacy and two isolated loopback workers. The [extraction regression suite](worker-extraction-eval.md) uses local production logic. The process recovery suite kills disposable child processes and reopens their SQLite files. An uncertain receipt must leave one visible recovery path. No automated test needs a provider account or a linked machine.

`node scripts/eval-worker-classifier.ts` without arguments checks the synthetic dataset and prints the request bounds without making a network request. Its explicitly authorized live mode is separate from all installation, CI, test and demo commands.

## Optional physical machine check

This separate integration test needs network access to a trusted Linux SSH host with Python 3 and a standalone stock T3 Code binary. Install the pinned build dependencies locally, run `npm run overlay:sync`, and use an SSH account with an existing verified host key and batch authentication.

```sh
node scripts/verify-remote-machine.ts user@host /absolute/path/to/t3
```

The test starts a disposable T3 server under a private directory in `/tmp` and forwards its loopback port over SSH. It exchanges a single-use invitation, checks the machine identity, reads the shell, tests denial of administrative access, and disconnects the machine. Stock T3 Code 0.1.16 requires an administrator to revoke the session. The test uses the disposable server's administrator to do that, then checks that Echo retries the pending operation and clears the credential. The SSH session owns the temporary server and its cleanup. This check uses no existing T3 profile, project or provider account.

## Limits

Linux CI runs the verification commands via `bash scripts/ci-offline.sh <command>`. This creates a network namespace with only loopback, drops privileges and clears the inherited environment before tests. Descendants inherit the namespace. Tool installation and builds are separate stages. Local application guards and browser policies do not provide equivalent operating-system confinement for arbitrary native code. Run checks in an isolated account or runner with no real provider credentials.

The fixture uses the native server source and built SPA. Temporary settings use rename without an fsync guarantee under Node permissions. These checks do not certify packaged desktop startup, production server bundles, credential storage durability or genuine provider behavior. The desktop packaging smoke and manual UI scripts are outside this harness. Keep real-provider evaluations separate and run them only with explicit authorization, a dedicated account and a fixed budget.

## Workspace acceptance

After building the server with its bundled web client, run `npm run test:workspaces` for Chromium coverage of the setup choices, separate browser windows, persisted selection, offline recovery, native Map and List, phone invitations and revocation. The test uses an isolated fixture and writes screenshots under `.build/workspace-check` by default.

Run `node scripts/run-in-build.ts test:hosts` to launch two temporary workspace hosts and verify that each accepts only its own desktop credential. The default test suite also runs this check when the built server is available.

After also packing the desktop app with `vp pack` from `.build/t3code/apps/desktop`, run `npm run test:desktop-workspaces` on a desktop with Electron installed. It exercises a fresh, disposable profile, two independent local hosts, draft isolation while switching, navigation after restart, identity checks and snapshot recovery. It never uses the signed application’s profile or changes the real OS login setting.
