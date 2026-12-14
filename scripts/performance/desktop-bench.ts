/**
 * Production-build Electron Desktop performance benchmark for Echo.
 * Launches the built `.build/t3code/apps/desktop/dist-electron/main.cjs` bundle
 * with disposable private temp profiles and `offlineEnvironment` isolation,
 * modeled directly on `tests/desktop/workspaces.ts`.
 *
 * Usage:
 *   node scripts/performance/desktop-bench.ts [--out .build/performance/desktop.json]
 *     [--switch-iterations 8] [--restart-runs 3] [--idle-seconds 5] [--gpu off]
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { BUILD_DIR, REPO_ROOT } from "../shared/paths.ts";
import { inventoryDesktopBundle } from "./bundle/inventory.ts";
import { readNavigationTelemetry, waitTwoFrames } from "./shared/client-metrics.ts";
import { benchmarkRenderer, benchmarkSwitches } from "./desktop/interactions.ts";
import { benchmarkRestarts } from "./desktop/lifecycle.ts";
import { sampleElectronMetrics } from "./desktop/resources.ts";
import { createDesktopSession, desktopDir } from "./desktop/session.ts";
import { button, provisionWorkspaces } from "./desktop/workspaces.ts";
import { collectBuildMetadata, collectHardwareMetadata } from "./shared/metadata.ts";
import { sampleProcessTree } from "./shared/processes.ts";
import { writeReport } from "./shared/report.ts";
import { round2 } from "./shared/statistics.ts";

const distElectronDir = Path.join(desktopDir, "dist-electron");
const serverDistDir = Path.join(BUILD_DIR, "apps/server/dist");

for (const file of [
  "dist-electron/main.cjs",
  "../server/dist/bin.mjs",
  "../server/dist/client/index.html",
]) {
  assert(Fs.existsSync(Path.resolve(desktopDir, file)), "Missing built desktop fixture: " + file);
}

const { values: cli } = parseArgs({
  options: {
    out: { type: "string", default: ".build/performance/desktop.json" },
    "switch-iterations": { type: "string", default: "8" },
    "restart-runs": { type: "string", default: "3" },
    "idle-seconds": { type: "string", default: "5" },
    gpu: { type: "string", default: "off" },
  },
});

const outPath = Path.resolve(REPO_ROOT, cli.out!);
const switchIterations = Math.max(4, Math.min(24, Number(cli["switch-iterations"]) || 8));
const restartRuns = Math.max(1, Math.min(6, Number(cli["restart-runs"]) || 3));
const idleSeconds = Math.max(2, Math.min(15, Number(cli["idle-seconds"]) || 5));
const gpuEnabled = cli.gpu === "on";

const temp = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-perf-desktop-"));
const session = createDesktopSession(temp, gpuEnabled);

const startedAt = new Date().toISOString();
const wallStart = performance.now();

try {
  const bundleInventory = inventoryDesktopBundle(distElectronDir, serverDistDir);

  // 1. Cold first-run startup (0 workspaces -> Welcome screen)
  console.log("[desktop-bench] 1/6 Measuring cold first-run Electron startup (0 workspaces)...");
  const coldLaunch = await session.launch();
  const { app, page, cdp, rootPid } = coldLaunch;
  const electronVersion = coldLaunch.electronVersion;

  await button(page, "Create a workspace").waitFor();
  await waitTwoFrames(page);
  const coldWelcomeReadyMs = round2(performance.now() - coldLaunch.launchStartMs);
  const coldNav = await readNavigationTelemetry(page);
  const coldCdp = await cdp.snapshotMetrics();
  const coldElectronMem = await sampleElectronMetrics(app);
  const coldOsTree = sampleProcessTree(rootPid);

  const coldStartup = {
    launchToWindowMs: coldLaunch.launchToWindowMs,
    launchToDomContentLoadedMs: coldLaunch.launchToDomContentLoadedMs,
    launchToWelcomeInteractiveMs: coldWelcomeReadyMs,
    navigation: coldNav,
    rendererCdp: coldCdp,
    electronAppMetrics: coldElectronMem,
    osProcessTree: coldOsTree,
  };

  const { workspaceProvisioning, workspaces } = await provisionWorkspaces(coldLaunch, coldOsTree);
  const workspaceSwitching = await benchmarkSwitches(coldLaunch, workspaces, switchIterations);
  const { rendererInElectron, idleResources } = await benchmarkRenderer(
    coldLaunch,
    workspaces,
    idleSeconds,
  );
  const { warmRestartTwoWorkspaces, hostLifecycle } = await benchmarkRestarts(
    session,
    coldLaunch,
    workspaces,
    restartRuns,
  );
  const stability = session.diagnostics(warmRestartTwoWorkspaces.postShutdownRemainingProcesses);

  const report = {
    schemaVersion: 1,
    suite: "beta-desktop",
    timestamp: startedAt,
    totalBenchmarkDurationSec: round2((performance.now() - wallStart) / 1000),
    rerunCommand: `node scripts/performance/desktop-bench.ts --out ${Path.relative(REPO_ROOT, outPath).replaceAll("\\", "/")} --switch-iterations ${switchIterations} --restart-runs ${restartRuns} --idle-seconds ${idleSeconds} --gpu ${gpuEnabled ? "on" : "off"}`,
    hardware: collectHardwareMetadata(),
    build: collectBuildMetadata(REPO_ROOT),
    scenario: {
      electronVersion,
      gpuEnabled,
      switchIterations,
      restartRuns,
      idleSeconds,
      windowMode: "offscreen-invisible-1440x900",
      offlineIsolation: true,
      disposableTempProfile: true,
    },
    bundleInventory,
    coldStartupFirstRun: coldStartup,
    workspaceProvisioning,
    workspaceSwitching,
    rendererInElectron,
    warmRestartTwoWorkspaces,
    hostLifecycle,
    idleResources,
    stability,
  };

  writeReport(outPath, report);

  const { oneWorkspace, twoWorkspaces } = workspaceProvisioning.resourceScaling;
  const { stopMs, startMs, backupMs, restoreMs } = hostLifecycle;
  const { orbitView: idleOrbit, boardView: idleBoard } = idleResources;
  const {
    pageErrorCount,
    consoleErrorCount,
    http5xxCount,
    externalRequestCount,
    http5xxResponses,
  } = stability;
  console.log("\n=== Echo Desktop (Electron) Performance Summary ===");
  console.log(`Saved JSON: ${outPath}`);
  console.log(
    `Cold first-run startup: window ${coldStartup.launchToWindowMs}ms | welcome interactive ${coldStartup.launchToWelcomeInteractiveMs}ms | total OS WS ${coldOsTree.totalWorkingSetMB}MB (${coldOsTree.processCount} procs)`,
  );
  console.log(
    `Workspace scaling OS WS: 0ws ${coldOsTree.totalWorkingSetMB}MB -> 1ws ${oneWorkspace.totalWorkingSetMB}MB -> 2ws ${twoWorkspaces.totalWorkingSetMB}MB (~${workspaceProvisioning.resourceScaling.estimatedPerLocalBackendMB.avgBackendWorkingSetMB}MB/backend)`,
  );
  console.log(
    `Workspace switch (${switchIterations}x): median ${workspaceSwitching.allSwitchesMs.median}ms | p95 ${workspaceSwitching.allSwitchesMs.p95}ms | post-GC heap delta ${workspaceSwitching.postGcRetentionDelta.jsHeapUsedDeltaMB}MB`,
  );
  console.log(
    `Warm restart (2ws, ${restartRuns}x): view restored median ${report.warmRestartTwoWorkspaces.launchToRestoredViewMs.median}ms | all backends ready median ${report.warmRestartTwoWorkspaces.launchToAllBackendsReadyMs.median}ms | shutdown median ${report.warmRestartTwoWorkspaces.shutdownMs.median}ms`,
  );
  console.log(
    `Host lifecycle: stop ${stopMs}ms (-${report.hostLifecycle.memoryReclaimedOnStopMB}MB) | start ${startMs}ms (+${report.hostLifecycle.memoryAddedOnStartMB}MB) | backup ${backupMs}ms | restore ${restoreMs}ms`,
  );
  console.log(
    `Idle (${idleSeconds}s): Orbit CPU ${idleOrbit.osProcessTree.aggregateCpuCorePct}% (renderer script ${idleOrbit.renderer.scriptMsPerSec}ms/s) | Board CPU ${idleBoard.osProcessTree.aggregateCpuCorePct}% (renderer script ${idleBoard.renderer.scriptMsPerSec}ms/s)`,
  );
  console.log(
    `Stability: pageErrors ${pageErrorCount} | consoleErrors ${consoleErrorCount} | http5xx ${http5xxCount} | externalRequests ${externalRequestCount} | maxOrphans ${report.stability.maxOrphanProcessesAfterClose}`,
  );
  if (http5xxResponses.length > 0) {
    console.log(
      `HTTP 5xx breakdown: ${http5xxResponses.map((item) => `${item.count}x ${item.method} ${item.status} ${item.url}`).join(" | ")}`,
    );
  }
} finally {
  await session.dispose();
  await Fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
