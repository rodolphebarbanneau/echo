# Echo

**Coordinate your AI agents across projects and machines.** Set a shared goal, review their work and make decisions in one inbox. Echo is an open-source desktop app and self-hosted server built on [T3 Code](https://github.com/pingdotgg/t3code).

[Download Echo](https://echo.brbnn.com/download/) · [Get started](https://echo.brbnn.com/docs/getting-started/) · [Documentation](https://echo.brbnn.com/docs/) · [Changelog](CHANGELOG.md)

[![Orbit showing Loftline’s pending decisions alongside five other Spaces](assets/readme-banner.png)](https://echo.brbnn.com/#product)

## How it works

1. **Create a Space.** Organize related work such as customer research, a launch campaign or a software release. Link project folders when you need them.
2. **Set a Goal.** Define what counts as done. A research brief might need a source for every claim. A release might need a passing benchmark.
3. **Review Actions.** When an agent needs a decision, inspect the evidence, ask a follow-up question and choose what happens next.
4. **Follow progress.** Open Orbit for a workspace overview, or customize a Board with the widgets you use every day.

Host your workspace on a desktop or [run a dedicated server](deploy/README.md). Authorize access from other devices separately from permission to execute work. Your [provider settings](https://echo.brbnn.com/docs/providers/) determine which models run and where context is sent. Requests can incur charges.

## Install

Choose the correct platform and processor from [GitHub Releases](https://github.com/rodolphebarbanneau/echo/releases). Check the signing notes and verify the checksum using the [installation guide](https://echo.brbnn.com/docs/installation/). Before upgrading an existing installation, [back up the workspace](https://echo.brbnn.com/docs/backup/) and [check the migration steps](https://echo.brbnn.com/docs/upgrade/).

## Run the demo from source

Use Git, Node.js 26.14.0 and [Vite+](https://vite.plus/). The demo uses simulated agents. Keep its local pairing link private.

```sh
git clone https://github.com/rodolphebarbanneau/echo.git
cd echo
git submodule update --init upstream/t3code
npm run overlay:apply
npm run build:app
npm run demo -- --fresh
```

For development, tests and packaging, see [Contributing](CONTRIBUTING.md). Please [report security issues privately](SECURITY.md).
