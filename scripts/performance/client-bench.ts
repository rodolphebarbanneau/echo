/**
 * Production-build Web Client performance benchmark for Echo.
 * Uses the existing offline fixture harness (`launchFixture` + `seedAndPairDemo`)
 * and disposable browser/temp profiles with zero real providers or network access.
 *
 * Usage:
 *   node scripts/performance/client-bench.ts [--out .build/performance/client.json]
 *     [--iterations 5] [--stability-cycles 12] [--queue-sizes 8,50,200,500] [--orbit-scale 24]
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import type { Browser } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { seedAndPairDemo } from "../demo/workspace.ts";
import { launchFixture } from "../offline/provider.ts";
import { offlineEnvironment } from "../offline/environment.ts";
import { getFreePort } from "../shared/server-process.ts";
import { findBrowserExecutable, loadPlaywright, offlineBrowserArgs } from "../shared/browser.ts";
import { BUILD_DIR, REPO_ROOT } from "../shared/paths.ts";
import { inventoryClientBundle } from "./bundle/inventory.ts";
import { benchmarkBoard } from "./client/board.ts";
import { benchmarkComposer } from "./client/composer.ts";
import { benchmarkOrbit } from "./client/orbit.ts";
import { contextOptions, createClientSession } from "./client/session.ts";
import { benchmarkSidebar } from "./client/sidebar.ts";
import { benchmarkStabilityAndResources } from "./client/stability.ts";
import { benchmarkStartup } from "./client/startup.ts";
import { collectBuildMetadata, collectHardwareMetadata } from "./shared/metadata.ts";
import { writeReport } from "./shared/report.ts";
import { round2 } from "./shared/statistics.ts";

const clientBuildDir = Path.join(BUILD_DIR, "apps/server/dist/client");
const { chromium } = loadPlaywright();

const { values: cli } = parseArgs({
  options: {
    out: { type: "string", default: ".build/performance/client.json" },
    iterations: { type: "string", default: "4" },
    "stability-cycles": { type: "string", default: "10" },
    "queue-sizes": { type: "string", default: "8,50,200,500" },
    "orbit-scale": { type: "string", default: "24" },
  },
});

const outPath = Path.resolve(REPO_ROOT, cli.out!);
const iterations = Math.max(2, Math.min(15, Number(cli.iterations) || 4));
const stabilityCycles = Math.max(4, Math.min(40, Number(cli["stability-cycles"]) || 10));
const queueSizes = (cli["queue-sizes"] ?? "8,50,200,500")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n >= 0 && n <= 2000);
const orbitScale = Math.max(8, Math.min(60, Number(cli["orbit-scale"]) || 24));

assert(
  Fs.existsSync(Path.join(clientBuildDir, "index.html")),
  "Missing built production client at " + clientBuildDir,
);

const port = await getFreePort();
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-perf-client-"));
const browserExecutable = findBrowserExecutable();
const server = launchFixture(home, port);

let browser: Browser | undefined;

const startedAt = new Date().toISOString();
const wallStart = performance.now();

try {
  const { baseUrl, browserLaunchUrl, sessionCookie } = await seedAndPairDemo(server, home, port);

  browser = await chromium.launch({
    executablePath: browserExecutable,
    headless: true,
    env: offlineEnvironment(Path.join(home, "browser")),
    args: offlineBrowserArgs,
  });

  const browserVersion = browser.version();
  const bundleInventory = inventoryClientBundle(clientBuildDir);
  const session = createClientSession(browser, server);
  const startup = await benchmarkStartup(session, baseUrl, sessionCookie, iterations);

  // Main authenticated page for interactive scenarios
  const main = await session.openAuthenticatedContext(browserLaunchUrl);
  try {
    const sidebar = await benchmarkSidebar(main.page, main.cdp, baseUrl, queueSizes, iterations);
    const orbit = await benchmarkOrbit(main.page, main.cdp, baseUrl, orbitScale, iterations);
    const board = await benchmarkBoard(main.page, main.cdp, baseUrl, iterations);
    const composer = await benchmarkComposer(main.page, main.cdp, baseUrl, iterations);
    const resourceAndStability = await benchmarkStabilityAndResources(
      main.page,
      main.cdp,
      baseUrl,
      stabilityCycles,
      session,
    );

    await main.cdp.dispose();
    await main.context.close();
    await browser.close();
    browser = undefined;

    await server.finish();

    const report = {
      schemaVersion: 1,
      suite: "beta-client",
      timestamp: startedAt,
      totalBenchmarkDurationSec: round2((performance.now() - wallStart) / 1000),
      rerunCommand: `node scripts/performance/client-bench.ts --out ${Path.relative(REPO_ROOT, outPath).replaceAll("\\", "/")} --iterations ${iterations} --stability-cycles ${stabilityCycles} --queue-sizes ${queueSizes.join(",")} --orbit-scale ${orbitScale}`,
      hardware: collectHardwareMetadata(),
      build: collectBuildMetadata(REPO_ROOT),
      scenario: {
        browserName: Path.basename(browserExecutable),
        browserVersion,
        headless: true,
        ...contextOptions,
        iterations,
        stabilityCycles,
        queueSizes,
        orbitScale,
        offlineIsolation: true,
        offlineCounters: { ...server.counters },
      },
      bundleInventory,
      startup,
      sidebar,
      orbit,
      board,
      composer,
      resourceAndStability,
    };

    writeReport(outPath, report);

    console.log("\n=== Echo Client Performance Summary ===");
    console.log(`Saved JSON: ${outPath}`);
    console.log(
      `Cold startup (median ready): Board ${startup.cold.board?.interactiveReadyMs.median}ms | Orbit ${startup.cold.orbit?.interactiveReadyMs.median}ms | Orchestrator ${startup.cold.orchestrator?.interactiveReadyMs.median}ms`,
    );
    console.log(
      `Warm startup (median ready): Board ${startup.warm.board?.interactiveReadyMs.median}ms | Orbit ${startup.warm.orbit?.interactiveReadyMs.median}ms | Orchestrator ${startup.warm.orchestrator?.interactiveReadyMs.median}ms`,
    );
    console.log(
      `Sidebar 500-action expand median: ${sidebar.maxQueueInteractions.expandMs?.median ?? "n/a"}ms | filter median: ${sidebar.maxQueueInteractions.searchFilterMs?.median ?? "n/a"}ms`,
    );
    console.log(
      `Orbit seeded idle script/s: ${orbit.seeded.idle2s.scriptMsPerSec}ms | focus FPS median: ${orbit.seeded.focusSpringTransition650ms.fps.median} | scaled(${orbitScale}) focus FPS median: ${orbit.scaled.focusSpringTransition650ms?.fps?.median ?? "n/a"}`,
    );
    console.log(
      `Board tab switch median: ${board.tabSwitchMs.median}ms | edit resize median: ${board.editMode.keyboardResizeSaveMs.median}ms`,
    );
    console.log(
      `Composer open median: ${composer.pillToOrchestratorOpenMs.median}ms | keystroke p95: ${composer.orchestratorTyping.keystrokeToPaintMs.p95}ms`,
    );
    console.log(
      `Stability (${stabilityCycles} cycles, post-GC): heap delta ${resourceAndStability.retentionDeltaAfterGC.jsHeapUsedDeltaMB}MB (${resourceAndStability.retentionDeltaAfterGC.jsHeapUsedDeltaPct}%), DOM delta ${resourceAndStability.retentionDeltaAfterGC.domNodesDelta}, listeners delta ${resourceAndStability.retentionDeltaAfterGC.jsEventListenersDelta}, pageErrors ${resourceAndStability.stability.pageErrorCount}`,
    );
  } finally {
    await main.cdp.dispose().catch(() => undefined);
    await main.context.close().catch(() => undefined);
  }
} finally {
  await browser?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  await Fs.promises.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
