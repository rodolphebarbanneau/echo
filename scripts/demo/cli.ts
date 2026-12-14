import { spawn } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import Process from "node:process";
import { launchFixture } from "../offline/provider.ts";
import { verifyFixtureTurns } from "../offline/turns.ts";
import { getFreePort } from "../shared/server-process.ts";
import { createDemoClient } from "../offline/client.ts";
import { prepareDemoRoot, seedAndPairDemo, seededDemoScenario } from "./workspace.ts";

interface DemoCliOptions {
  readonly port: string;
  readonly host: string;
  readonly fresh: boolean;
  readonly openBrowser: boolean;
  readonly smoke: boolean;
  readonly classic: boolean;
  readonly dataRoot: string;
}

function parseArgs(argv: ReadonlyArray<string>): DemoCliOptions {
  let port = Process.env.ECHO_DEMO_PORT ?? "4774";
  let host = Process.env.ECHO_DEMO_HOST ?? "127.0.0.1";
  let fresh = false;
  let openBrowser = true;
  let smoke = false;
  let classic = false;
  let dataRoot = Process.env.ECHO_DEMO_DATA_DIR ?? Path.join(Os.homedir(), ".echo", "demo");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fresh") {
      fresh = true;
    } else if (arg === "--keep") {
      fresh = false;
    } else if (arg === "--no-browser") {
      openBrowser = false;
    } else if (arg === "--smoke") {
      smoke = true;
      openBrowser = false;
    } else if (arg === "--classic") {
      classic = true;
    } else if (arg === "--port" && argv[i + 1]) {
      port = argv[i + 1]!;
      i += 1;
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[i + 1]!;
      i += 1;
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataRoot = Path.resolve(argv[i + 1]!);
      i += 1;
    }
  }

  return { port, host, fresh, openBrowser, smoke, classic, dataRoot: Path.resolve(dataRoot) };
}

function launchBrowserUrl(url: string): void {
  const command =
    Process.platform === "win32" ? "cmd" : Process.platform === "darwin" ? "open" : "xdg-open";
  const args = Process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const browser = spawn(command, args, { detached: true, stdio: "ignore" });
  browser.once("error", () => {
    console.warn("[demo] Could not launch the browser. Open the pairing link above.");
  });
  browser.unref();
}

async function verifySmoke(
  fixture: ReturnType<typeof launchFixture>,
  baseUrl: string,
  sessionCookie: string,
) {
  const { spaces, goals, actions } = await createDemoClient(baseUrl, sessionCookie).rpc<{
    spaces: unknown[];
    goals: unknown[];
    actions: unknown[];
  }>("echo.sync.snapshot");
  if (spaces.length < 6 || goals.length < 6 || actions.length < 7) {
    throw new Error("Seeded demo did not meet the minimum data checks.");
  }
  console.log(
    `[demo] Smoke verification OK: snapshot has ${spaces.length} spaces, ${goals.length} goals, ${actions.length} actions.`,
  );
  await verifyFixtureTurns(fixture, baseUrl, sessionCookie);
}

async function main(): Promise<void> {
  const opts = parseArgs(Process.argv.slice(2));
  if (!opts.smoke && !["localhost", "127.0.0.1"].includes(opts.host)) {
    throw new Error("The offline demo only listens on loopback.");
  }
  const port = opts.smoke ? await getFreePort() : Number(opts.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("The offline demo needs a port between 1 and 65535.");
  }
  // Interactive demos can retain sample data. Automated smoke never reopens a demo.
  const dataRoot = opts.smoke
    ? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-smoke-"))
    : prepareDemoRoot(opts.dataRoot, opts.fresh);
  console.log(
    `[demo] Starting offline sample workspace in ${dataRoot}. Provider replies are simulated.`,
  );
  // A new sample workspace plays the release story. A workspace seeded earlier keeps
  // its data and the fixture it was made with, and smoke runs stay on the classic one.
  const scenario =
    seededDemoScenario(dataRoot) ?? (opts.smoke || opts.classic ? "classic" : "story");
  const fixture =
    scenario === "story"
      ? (await import("./story/fixture.ts")).launchStoryFixture(dataRoot, port)
      : launchFixture(dataRoot, port);
  const shutdown = () => {
    void fixture.stop();
  };
  Process.once("exit", () => {
    fixture.child.kill();
  });
  Process.once("SIGINT", shutdown);
  Process.once("SIGTERM", shutdown);
  try {
    const { baseUrl, browserLaunchUrl, sessionCookie } = await seedAndPairDemo(
      fixture,
      dataRoot,
      port,
      { scenario },
    );
    if (opts.smoke) {
      await verifySmoke(fixture, baseUrl, sessionCookie);
      return;
    }

    console.log("");
    console.log("========================================================================");
    console.log("  Echo Demo Workspace Ready!");
    console.log("========================================================================");
    console.log(`  One-click auto-pair URL : ${browserLaunchUrl}`);
    console.log(`  Overview (Orbit) view   : ${baseUrl}/echo/orbit  (or press V anywhere)`);
    console.log(`  Dashboard Root Board    : ${baseUrl}/echo`);
    console.log("------------------------------------------------------------------------");
    console.log("  Shortcuts: V = Overview/Dashboard · W = Board face · C = Orchestrator");
    console.log("             Drag a space onto another to cluster · F = Fullscreen");
    console.log("  Press Ctrl+C to stop the demo server.");
    console.log("========================================================================");
    console.log("");

    if (opts.openBrowser) {
      launchBrowserUrl(browserLaunchUrl);
    }

    await new Promise<void>((done) =>
      fixture.child.once("exit", (code) => {
        Process.exitCode = code ?? 0;
        done();
      }),
    );
  } finally {
    try {
      await fixture.finish();
    } finally {
      if (opts.smoke) Fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 8 });
    }
  }
}

await main();
