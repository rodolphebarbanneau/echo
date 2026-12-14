import { performance } from "node:perf_hooks";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import {
  diffCdpMetrics,
  readLongTasksSince,
  waitTwoFrames,
  type CdpProbe,
} from "../shared/client-metrics.ts";
import { round2 } from "../shared/statistics.ts";

export async function waitForRouteReady(page: Page, kind: "board" | "orbit" | "orchestrator") {
  if (kind === "board") {
    await page
      .locator("[data-board-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.locator("[data-board-grid]").waitFor();
    await page.locator('[data-app-sidebar] [data-sidebar-section="spaces"]').waitFor();
  } else if (kind === "orbit") {
    await page
      .locator("[data-orbit-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.locator("[data-orbit-canvas]").waitFor();
    await page
      .locator("[data-orbit-canvas] [data-orbit-space-id]")
      .first()
      .waitFor({ state: "attached" });
  } else {
    await page.locator("[data-echo-orchestrator-chat] [contenteditable='true']").waitFor();
  }
  await waitTwoFrames(page);
}

export async function measureAction(page: Page, cdp: CdpProbe, action: () => Promise<void>) {
  const sinceMs = await page.evaluate(() => performance.now());
  const before = await cdp.snapshotMetrics();
  const t0 = performance.now();
  await action();
  await waitTwoFrames(page);
  const wallMs = round2(performance.now() - t0);
  const after = await cdp.snapshotMetrics();
  const longTasks = await readLongTasksSince(page, sinceMs);
  return { wallMs, cdpDelta: diffCdpMetrics(before, after), longTasks, after };
}
