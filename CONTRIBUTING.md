# Contributing to Echo

Start with the [source setup](README.md#run-the-demo-from-source). Windows checkouts need long-path support. Install Rust for native desktop packaging. Use an isolated development account without personal provider credentials.

## Source and terminology

- `packages/contracts` owns schemas, identifiers and public RPC names. `packages/server` owns host services, authority, SQLite transactions, worker delivery and verification.
- `packages/client` owns connection state, revision replay and selectors. `packages/widget-sdk` is the authoring API used inside saved bundles.
- `overlay/` connects these packages to the pinned T3 application. See [integration ownership and upgrades](overlay/README.md). Edit the source and run `npm run overlay:sync`. Run `npm run overlay:apply` after patch, lockfile or pin changes. This rebuilds the generated tree at `.build/t3code`, discarding edits there.
- `site/` owns the static website. `docs/` contains the user guides. [Product terminology](https://echo.brbnn.com/docs/concepts/) applies throughout.

Write first-party scripts and tests in TypeScript with erasable syntax. Node runs these files directly, so include the extension on local imports. The Windows service keeps its small CommonJS preload at the path existing Scheduled Tasks use. The generated server and Electron bundles keep their upstream entry names.

Use **workspace** for the installation, **host** for the computer running it, **device** for a client, **machine** for an execution destination and **environment** for the native connection. A **worker** is a delegated thread. Older protocol names such as `masterEnvironmentId` and role values such as `worker` remain stable. Root and Space are scopes within a workspace. A Project is a native checkout. A Goal is an outcome with checks. An Action requests a decision or input. Sidebar groups appear as clusters in Orbit.

Prefer domain folders, PascalCase component or class files, lower camel case functions, `use` for hooks and colocated `.test.ts(x)` files. Use `find` for optional lookup, `select` for derived data and `ensure` for get-or-create. Reserve Echo prefixes for product or integration boundaries. Treat wire strings, bookmarks, database keys, permissions, stored layouts and widget imports as contracts. Append migrations and exercise both fresh and existing data. Preserve history and never replay uncertain external operations automatically.

## Verify a change

Read [offline testing](scripts/TESTING.md) before launching a fixture. Install browser binaries before the offline stage. Never point a migration or test at a user's workspace.

```sh
npm run overlay:check
npm run check:architecture
npm run check:branding
node scripts/run-in-build.ts --filter t3 build
npm run tc
npm run fmt:check
npm run lint
node .build/t3code/apps/desktop/scripts/ensure-electron-runtime.mjs
node .build/t3code/apps/web/node_modules/playwright/cli.js install chromium
npm test
npm run evals
npm run smoke
npm run test:native
npm run test:e2e
npm run test:demo
npm run test:workspaces
```

Use [evaluation methodology](evals/README.md) to interpret synthetic analysis results. Build an unsigned test installer on its target platform with `npm run build:desktop -- --platform win --arch x64 --smoke` or the matching macOS or Linux arguments. Validate installations with fresh profiles. Keep release credentials out of development and pull-request builds.

## Website

Run `npm ci` in `site/`. To refresh real product captures, run `node scripts/capture.ts` from the repository root after building the application. Review each image for real names, paths and secrets. From `site/`, run `npm test`, `npm run build`, `npm run check` and `npm run test:browser` with Chromium installed. The deployable artifact is `site/out/`. The fallback installer list must name a complete public release. Update it only after confirming the published assets.

Keep reviews focused and include verified behavior, fixtures, known limits and any upgrade implications. Report sensitive issues under the [security policy](SECURITY.md).
