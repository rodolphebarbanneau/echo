import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { diffCdpMetrics, measureFrameWindow, type CdpProbe } from "../shared/client-metrics.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { measureAction, waitForRouteReady } from "./actions.ts";
import { interceptSnapshot, scaleOrbit } from "./snapshots.ts";

async function measureOrbitDataset(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  label: string,
  runsCount: number,
) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const t0 = performance.now();
  const loadBefore = await cdp.snapshotMetrics();
  await page.goto(baseUrl + "/echo/orbit", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "orbit");
  const initialReadyMs = round2(performance.now() - t0);
  const loadAfter = await cdp.snapshotMetrics();
  const spaceNodes = page.locator("[data-orbit-canvas] [data-orbit-space-id]");
  const renderedSpaces = await spaceNodes.count();

  // Wait briefly for initial spring settle, then observe 2s idle cost
  await delay(450);
  const idleBefore = await cdp.snapshotMetrics();
  const idleFrames = await measureFrameWindow(page, 2000);
  const idleAfter = await cdp.snapshotMetrics();
  const idleDelta = diffCdpMetrics(idleBefore, idleAfter);

  // Focus/unfocus spring animation cycles (triggers continuous Orbit spring RAF + React snapshots)
  // Clicking `.ob-node-label` focuses without navigating away; `.ob-disc` opens the Space directly.
  const targetLabel = page
    .locator("[data-orbit-canvas] [data-orbit-space-id] button.ob-node-label")
    .first();
  const focusSpaceId =
    (await page
      .locator("[data-orbit-canvas] [data-orbit-space-id]")
      .first()
      .getAttribute("data-orbit-space-id")) ?? "";
  const focusTransitionFps: number[] = [];
  const focusFrameP95Ms: number[] = [];
  const focusScriptMs: number[] = [];
  const focusLayoutMs: number[] = [];
  const focusRecalcMs: number[] = [];
  const focusDropped: number[] = [];

  for (let i = 0; i < Math.min(4, runsCount); i += 1) {
    const before = await cdp.snapshotMetrics();
    const frameWindow = measureFrameWindow(page, 650).catch(() => null);
    try {
      await targetLabel.click({ force: true });
    } catch (err) {
      await frameWindow;
      throw err;
    }
    const frames = await frameWindow;
    assert(frames, "Frame measurement failed during Orbit focus transition");
    const after = await cdp.snapshotMetrics();
    const delta = diffCdpMetrics(before, after);
    focusTransitionFps.push(frames.fps);
    focusFrameP95Ms.push(frames.frameTimeMs.p95);
    focusScriptMs.push(delta.scriptMs);
    focusLayoutMs.push(delta.layoutMs);
    focusRecalcMs.push(delta.recalcStyleMs);
    focusDropped.push(frames.droppedOver16_7ms);

    // Unfocus via Escape and allow return spring to settle
    await page.keyboard.press("Escape");
    await delay(350);
  }

  // Drill into Space view (click `.ob-disc` -> SPA nav) -> Board face -> back to Root Orbit
  const drillMs: number[] = [];
  const boardFaceMs: number[] = [];
  const returnRootMs: number[] = [];
  const topbar = page.locator("[data-orbit-topbar]");
  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    const disc = page.locator(
      `[data-orbit-canvas] [data-orbit-space-id="${focusSpaceId}"] button.ob-disc`,
    );
    const d1 = await measureAction(page, cdp, async () => {
      await disc.click({ force: true });
      await page.locator("[data-orbit-space-view]").waitFor();
    });
    drillMs.push(d1.wallMs);

    const d2 = await measureAction(page, cdp, async () => {
      const boardBtn = topbar.getByRole("button", { name: "Board", exact: true });
      if ((await boardBtn.count()) > 0) {
        await boardBtn.click();
      } else {
        await topbar.locator("[data-orbit-collapsed-faces]").click();
        await page.getByRole("menuitemradio", { name: "Board" }).click();
      }
      await page
        .locator("[data-orbit-board-face] :is([data-board-grid], [data-board-setup])")
        .waitFor();
    });
    boardFaceMs.push(d2.wallMs);

    const d3 = await measureAction(page, cdp, async () => {
      await topbar.locator('[data-echo-workspace="root"]').click();
      const overviewBtn = topbar.getByRole("button", { name: "Overview", exact: true });
      if ((await overviewBtn.count()) > 0) {
        await overviewBtn.click();
      } else {
        await topbar.locator("[data-orbit-collapsed-faces]").click();
        await page.getByRole("menuitemradio", { name: "Overview" }).click();
      }
      await waitForRouteReady(page, "orbit");
    });
    returnRootMs.push(d3.wallMs);
  }

  // Orbit conversation canvas open/close + right panel dock toggle
  const convOpenMs: number[] = [];
  const convCloseMs: number[] = [];
  const panelDockMs: number[] = [];
  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    const openConv = await measureAction(page, cdp, async () => {
      await page.locator("[data-orbit-conv-toggle]:visible").click();
      await page
        .locator("[data-orbit-conversation-canvas] [data-echo-orchestrator-chat]")
        .waitFor();
    });
    convOpenMs.push(openConv.wallMs);

    const dockPanel = await measureAction(page, cdp, async () => {
      await page.locator("[data-orbit-topbar] [data-right-panel-toggle]").click();
      await page.locator("[data-echo-orchestrator-right-panel]").waitFor();
    });
    panelDockMs.push(dockPanel.wallMs);

    // Undock before closing conversation
    await page.locator("[data-echo-orchestrator-right-panel] [data-right-panel-toggle]").click();
    await page.locator("[data-echo-orchestrator-right-panel]").waitFor({ state: "hidden" });

    const closeConv = await measureAction(page, cdp, async () => {
      await page.locator("[data-orbit-chat-back]:visible").click();
      await page.locator("[data-orbit-canvas]").waitFor();
    });
    convCloseMs.push(closeConv.wallMs);
  }

  return {
    label,
    renderedSpaces,
    initialReadyMs,
    domNodes: loadAfter.domNodes,
    jsEventListeners: loadAfter.jsEventListeners,
    jsHeapUsedMB: loadAfter.jsHeapUsedMB,
    loadCdpDelta: diffCdpMetrics(loadBefore, loadAfter),
    idle2s: {
      fps: idleFrames.fps,
      frameTimeMs: idleFrames.frameTimeMs,
      scriptMsPerSec: round2(idleDelta.scriptMs / 2),
      layoutMsPerSec: round2(idleDelta.layoutMs / 2),
      recalcStyleMsPerSec: round2(idleDelta.recalcStyleMs / 2),
      taskMsPerSec: round2(idleDelta.taskMs / 2),
      layoutCount: idleDelta.layoutCount,
      recalcStyleCount: idleDelta.recalcStyleCount,
    },
    focusSpringTransition650ms: {
      fps: summarizeNumbers(focusTransitionFps),
      frameTimeP95Ms: summarizeNumbers(focusFrameP95Ms),
      droppedFramesOver16_7ms: summarizeNumbers(focusDropped),
      scriptMs: summarizeNumbers(focusScriptMs),
      layoutMs: summarizeNumbers(focusLayoutMs),
      recalcStyleMs: summarizeNumbers(focusRecalcMs),
    },
    drillToSpaceMs: summarizeNumbers(drillMs),
    spaceBoardFaceMs: summarizeNumbers(boardFaceMs),
    returnToRootMs: summarizeNumbers(returnRootMs),
    conversationOpenMs: summarizeNumbers(convOpenMs),
    rightPanelDockMs: summarizeNumbers(panelDockMs),
    conversationCloseMs: summarizeNumbers(convCloseMs),
  };
}

export async function benchmarkOrbit(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  scaleSpaces: number,
  runsCount: number,
) {
  console.log(
    `[client-bench] 3/6 Benchmarking Orbit (seeded 6 spaces + scaled ${scaleSpaces} spaces)...`,
  );
  const seeded = await measureOrbitDataset(page, cdp, baseUrl, "seeded_6_spaces", runsCount);

  const reset = await interceptSnapshot(page, (snapshot) => scaleOrbit(snapshot, scaleSpaces));
  try {
    const scaled = await measureOrbitDataset(
      page,
      cdp,
      baseUrl,
      `scaled_${scaleSpaces}_spaces`,
      runsCount,
    );
    return { seeded, scaled };
  } finally {
    await reset();
  }
}
