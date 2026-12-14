import { performance } from "node:perf_hooks";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { waitTwoFrames, type CdpProbe, type CdpMetricsSnapshot } from "../shared/client-metrics.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { waitForRouteReady } from "./actions.ts";
import type { ClientSession } from "./session.ts";

function checkpoint(cycle: number, snap: CdpMetricsSnapshot) {
  return {
    cycle,
    jsHeapUsedMB: snap.jsHeapUsedMB,
    jsHeapTotalMB: snap.jsHeapTotalMB,
    domNodes: snap.domNodes,
    jsEventListeners: snap.jsEventListeners,
    documents: snap.documents,
    frames: snap.frames,
  };
}

export async function benchmarkStabilityAndResources(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  cycles: number,
  session: ClientSession,
) {
  console.log(`[client-bench] 6/6 Running ${cycles}-cycle stability & memory retention soak...`);
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");

  const sidebar = page.locator("[data-app-sidebar]");
  const kestrelId =
    (await sidebar
      .locator('button[data-space-id][title="Kestrel"]')
      .getAttribute("data-space-id")) ?? "";
  const firstActionId = (
    (await sidebar
      .locator('[data-sidebar-row^="action:"]')
      .first()
      .getAttribute("data-sidebar-row")) ?? ""
  ).slice("action:".length);

  // Stabilize baseline with forced GC
  await cdp.forceGC();
  await waitTwoFrames(page);
  const baselineCdp = await cdp.snapshotMetrics();
  const baselineServerProc = session.sampleServer();
  const checkpoints = [checkpoint(0, baselineCdp)];

  const cycleDurationsMs: number[] = [];
  const stepInterval = Math.max(1, Math.floor(cycles / 4));

  for (let cycle = 1; cycle <= cycles; cycle += 1) {
    const t0 = performance.now();
    // 100% client-side SPA navigations (zero full document reloads) so retained JS heap,
    // DOM nodes, and event listeners expose true SPA leaks across route mount/unmount cycles.
    // 1. Root Board -> Orbit
    await page.locator("[data-echo-overview-trigger]:visible").first().click();
    await waitForRouteReady(page, "orbit");

    // 2. Orbit -> Root Board
    await page.locator("[data-orbit-exit-btn]:visible").first().click();
    await waitForRouteReady(page, "board");

    // 3. Root Board -> Kestrel Space Board -> Kestrel Space Orbit -> Kestrel Space Board
    if (kestrelId) {
      await sidebar.locator('button[data-space-id][title="Kestrel"]').click();
      await page.locator('[data-space-switcher][aria-label*="Kestrel"]').waitFor();
      await page.locator("[data-board-grid]").waitFor();

      await page.locator("[data-echo-overview-trigger]:visible").first().click();
      await page.locator("[data-orbit-space-view]").waitFor();

      await page.locator("[data-orbit-exit-btn]:visible").first().click();
      await page.locator("[data-board-grid]").waitFor();
    }

    // 4. Space Board -> Root Board via Echo brand link
    await sidebar.getByRole("link", { name: "Echo", exact: true }).click();
    await waitForRouteReady(page, "board");

    // 5. Root Board -> Action Detail -> Root Board
    if (firstActionId) {
      await sidebar.locator(`[data-sidebar-row="action:${firstActionId}"]`).click();
      await page.locator("[data-action-reply]").waitFor();
      await sidebar.getByRole("link", { name: "Echo", exact: true }).click();
      await waitForRouteReady(page, "board");
    }

    // 6. Root Board -> Orchestrator Composer -> Root Board
    await page.locator("[data-echo-floating-composer-trigger]:visible").click();
    await waitForRouteReady(page, "orchestrator");
    await page.locator('[data-echo-orchestrator-view] [data-echo-workspace="root"]').click();
    await waitForRouteReady(page, "board");

    cycleDurationsMs.push(round2(performance.now() - t0));

    if (cycle === 2 || cycle % stepInterval === 0 || cycle === cycles) {
      await cdp.forceGC();
      await waitTwoFrames(page);
      checkpoints.push(checkpoint(cycle, await cdp.snapshotMetrics()));
    }
  }

  const finalCheckpoint = checkpoints[checkpoints.length - 1]!;
  const finalServerProc = session.sampleServer();
  const heapGrowthMB = round2(finalCheckpoint.jsHeapUsedMB - baselineCdp.jsHeapUsedMB);
  const heapGrowthPct =
    baselineCdp.jsHeapUsedMB > 0 ? round2((heapGrowthMB / baselineCdp.jsHeapUsedMB) * 100) : 0;

  return {
    cycles,
    cycleDurationMs: summarizeNumbers(cycleDurationsMs),
    checkpoints,
    retentionDeltaAfterGC: {
      jsHeapUsedDeltaMB: heapGrowthMB,
      jsHeapUsedDeltaPct: heapGrowthPct,
      domNodesDelta: finalCheckpoint.domNodes - baselineCdp.domNodes,
      jsEventListenersDelta: finalCheckpoint.jsEventListeners - baselineCdp.jsEventListeners,
      documentsDelta: finalCheckpoint.documents - baselineCdp.documents,
      framesDelta: finalCheckpoint.frames - baselineCdp.frames,
    },
    fixtureServerProcess: {
      before: baselineServerProc,
      after: finalServerProc,
    },
    stability: session.diagnostics(),
  };
}
