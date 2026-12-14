import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { DesktopBridge } from "../../../.build/t3code/packages/contracts/src/ipc.ts";
import { waitTwoFrames } from "../shared/client-metrics.ts";
import { sampleProcessTree, type ProcessTreeSample } from "../shared/processes.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { waitForDistinctBackends } from "./fixtures.ts";
import { sampleElectronMetrics, type ElectronAppMetricsSummary } from "./resources.ts";
import type { DesktopSession, LaunchedDesktop } from "./session.ts";
import { expectRoute, expectSelected, type Workspaces } from "./workspaces.ts";

async function benchmarkHostLifecycle(
  { page, rootPid }: LaunchedDesktop,
  { first, second }: Workspaces,
) {
  // 6. Host Lifecycle Management (stop -> memory reclaimed -> start -> backup -> restore)
  console.log(
    "[desktop-bench] 6/6 Benchmarking host lifecycle operations (stop, start, backup, restore)...",
  );
  type HostCommand = Parameters<NonNullable<DesktopBridge["manageEchoHost"]>>[0];
  const manage = (action: HostCommand) =>
    page.evaluate((cmd) => window.desktopBridge!.manageEchoHost!(cmd), {
      ...action,
      id: second.id,
    });

  const beforeStopTree = sampleProcessTree(rootPid);
  const stopT0 = performance.now();
  await manage({ kind: "stop", confirmed: true });
  await page.waitForFunction(
    () => window.desktopBridge!.getLocalEnvironmentBootstraps().length === 1,
  );
  const stopMs = round2(performance.now() - stopT0);
  await delay(400);
  const afterStopTree = sampleProcessTree(rootPid);

  // Backup and restore require the local host to be stopped.
  const backupT0 = performance.now();
  await manage({ kind: "backup" });
  const backupMs = round2(performance.now() - backupT0);

  const restoreT0 = performance.now();
  await manage({ kind: "restore", confirmed: true });
  const restoreMs = round2(performance.now() - restoreT0);

  const startT0 = performance.now();
  await manage({ kind: "start" });
  await waitForDistinctBackends(page, [first.id, second.id]);
  const startMs = round2(performance.now() - startT0);
  const afterStartTree = sampleProcessTree(rootPid);

  return {
    stopMs,
    startMs,
    backupMs,
    restoreMs,
    memoryReclaimedOnStopMB: round2(
      beforeStopTree.totalWorkingSetMB - afterStopTree.totalWorkingSetMB,
    ),
    memoryAddedOnStartMB: round2(
      afterStartTree.totalWorkingSetMB - afterStopTree.totalWorkingSetMB,
    ),
    processCountBeforeStop: beforeStopTree.processCount,
    processCountAfterStop: afterStopTree.processCount,
    processCountAfterStart: afterStartTree.processCount,
  };
}

export async function benchmarkRestarts(
  session: DesktopSession,
  initial: LaunchedDesktop,
  workspaces: Workspaces,
  restartRuns: number,
) {
  const { first, second } = workspaces;
  // 5. Warm Restart Startup & Clean Shutdown (with 2 running workspaces)
  console.log(
    `[desktop-bench] 5/6 Measuring clean shutdown & ${restartRuns} warm restarts (2 workspaces)...`,
  );
  const shutdownTimes: number[] = [];
  const aliveImmediatelyCounts: number[] = [];
  const teardownTailTimes: number[] = [];
  const orphanCounts: number[] = [];
  const restartWindowMs: number[] = [];
  const restartDclMs: number[] = [];
  const restartRestoredMs: number[] = [];
  const restartAllBackendsMs: number[] = [];
  let lastRestartTree: ProcessTreeSample | null = null;
  let lastRestartElectronMem: ElectronAppMetricsSummary | null = null;

  let desktop = initial;
  async function recordShutdown() {
    const closed = await session.close(desktop);
    shutdownTimes.push(closed.shutdownMs);
    aliveImmediatelyCounts.push(closed.aliveImmediatelyAfterClose);
    teardownTailTimes.push(closed.teardownTailMs);
    orphanCounts.push(closed.remainingProcessCount);
  }

  for (let r = 0; r < restartRuns; r += 1) {
    await recordShutdown();
    const t0 = performance.now();
    desktop = await session.launch();
    const { page, app, rootPid } = desktop;

    await expectSelected(page, first.id);
    await expectRoute(page, "/echo/orbit");
    await waitTwoFrames(page);
    const restoredMs = round2(performance.now() - t0);

    await waitForDistinctBackends(page, [first.id, second.id]);
    const allBackendsMs = round2(performance.now() - t0);

    restartWindowMs.push(desktop.launchToWindowMs);
    restartDclMs.push(desktop.launchToDomContentLoadedMs);
    restartRestoredMs.push(restoredMs);
    restartAllBackendsMs.push(allBackendsMs);

    lastRestartTree = sampleProcessTree(rootPid);
    lastRestartElectronMem = await sampleElectronMetrics(app);
  }

  const hostLifecycle = await benchmarkHostLifecycle(desktop, workspaces);
  await recordShutdown();

  return {
    warmRestartTwoWorkspaces: {
      runs: restartRuns,
      launchToWindowMs: summarizeNumbers(restartWindowMs),
      launchToDomContentLoadedMs: summarizeNumbers(restartDclMs),
      launchToRestoredViewMs: summarizeNumbers(restartRestoredMs),
      launchToAllBackendsReadyMs: summarizeNumbers(restartAllBackendsMs),
      shutdownMs: summarizeNumbers(shutdownTimes),
      aliveImmediatelyAfterCloseCounts: aliveImmediatelyCounts,
      teardownTailAfterCloseMs: summarizeNumbers(teardownTailTimes),
      postShutdownRemainingProcesses: orphanCounts,
      steadyStateOsProcessTree: lastRestartTree,
      steadyStateElectronAppMetrics: lastRestartElectronMem,
    },
    hostLifecycle,
  };
}
