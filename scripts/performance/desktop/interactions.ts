import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import {
  diffCdpMetrics,
  measureFrameWindow,
  readLongTasksSince,
  waitTwoFrames,
} from "../shared/client-metrics.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { sampleIdleWindow } from "./resources.ts";
import type { LaunchedDesktop } from "./session.ts";
import {
  expectDraft,
  expectRoute,
  expectSelected,
  launcher,
  menu,
  type Route,
  type Workspaces,
} from "./workspaces.ts";

export async function benchmarkSwitches(
  { page, cdp }: LaunchedDesktop,
  { first, second, firstDraft, secondDraft }: Workspaces,
  switchIterations: number,
) {
  // 3. Workspace Switching Benchmark (Workspace 1 [Orbit] <-> Workspace 2 [Board])
  console.log(
    `[desktop-bench] 3/6 Benchmarking workspace switching (${switchIterations} switches)...`,
  );
  await cdp.forceGC();
  await waitTwoFrames(page);
  const switchBaselineCdp = await cdp.snapshotMetrics();

  const toBoardSwitchMs: number[] = [];
  const toOrbitSwitchMs: number[] = [];
  const allSwitchMs: number[] = [];
  const switchSelectCommitMs: number[] = [];
  const switchScriptMs: number[] = [];
  const switchLayoutMs: number[] = [];
  const switchRecalcMs: number[] = [];
  const draftRestoreMs: number[] = [];

  for (let i = 0; i < switchIterations; i += 1) {
    const target = i % 2 === 0 ? second : first;
    const expectedPath: Route = i % 2 === 0 ? "/echo" : "/echo/orbit";
    const expectedDraftText = i % 2 === 0 ? secondDraft : firstDraft;

    const before = await cdp.snapshotMetrics();
    const since = await page.evaluate(() => performance.now());
    await menu(page).click();
    const item = page.getByRole("menuitem", { name: target.name, exact: true });
    await item.waitFor();

    const t0 = performance.now();
    await item.click();
    await expectSelected(page, target.id);
    const selectCommit = round2(performance.now() - t0);
    await expectRoute(page, expectedPath);
    await waitTwoFrames(page);
    const totalMs = round2(performance.now() - t0);

    const after = await cdp.snapshotMetrics();
    const delta = diffCdpMetrics(before, after);
    void (await readLongTasksSince(page, since));

    allSwitchMs.push(totalMs);
    if (expectedPath === "/echo") toBoardSwitchMs.push(totalMs);
    else toOrbitSwitchMs.push(totalMs);
    switchSelectCommitMs.push(selectCommit);
    switchScriptMs.push(delta.scriptMs);
    switchLayoutMs.push(delta.layoutMs);
    switchRecalcMs.push(delta.recalcStyleMs);

    // On first 2 switches, also benchmark composer launcher -> unsent draft restoration
    if (i < 2) {
      const dt0 = performance.now();
      await launcher(page).click();
      if (expectedPath === "/echo/orbit") {
        await page.locator("[data-orbit-conversation-canvas]:visible").waitFor();
      } else {
        await page.waitForURL(
          (url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator",
        );
      }
      await expectDraft(page, expectedDraftText);
      draftRestoreMs.push(round2(performance.now() - dt0));
      if (expectedPath === "/echo/orbit") {
        await page.locator("[data-orbit-chat-back]:visible").click();
      } else {
        await page.goBack();
      }
      await expectRoute(page, expectedPath);
    }
  }

  // Ensure we end on Workspace 1 (Orbit) for restart consistency
  if (switchIterations % 2 === 1) {
    await menu(page).click();
    await page.getByRole("menuitem", { name: first.name, exact: true }).click();
    await expectSelected(page, first.id);
    await expectRoute(page, "/echo/orbit");
  }

  await cdp.forceGC();
  await waitTwoFrames(page);
  const switchFinalCdp = await cdp.snapshotMetrics();

  return {
    iterations: switchIterations,
    allSwitchesMs: summarizeNumbers(allSwitchMs),
    toBoardWorkspaceMs: summarizeNumbers(toBoardSwitchMs),
    toOrbitWorkspaceMs: summarizeNumbers(toOrbitSwitchMs),
    selectCommitMs: summarizeNumbers(switchSelectCommitMs),
    composerDraftRestoreMs: summarizeNumbers(draftRestoreMs),
    cdpScriptMs: summarizeNumbers(switchScriptMs),
    cdpLayoutMs: summarizeNumbers(switchLayoutMs),
    cdpRecalcStyleMs: summarizeNumbers(switchRecalcMs),
    postGcRetentionDelta: {
      jsHeapUsedDeltaMB: round2(switchFinalCdp.jsHeapUsedMB - switchBaselineCdp.jsHeapUsedMB),
      domNodesDelta: switchFinalCdp.domNodes - switchBaselineCdp.domNodes,
      jsEventListenersDelta: switchFinalCdp.jsEventListeners - switchBaselineCdp.jsEventListeners,
      baselineHeapMB: switchBaselineCdp.jsHeapUsedMB,
      finalHeapMB: switchFinalCdp.jsHeapUsedMB,
    },
  };
}

export async function benchmarkRenderer(
  { app, page, cdp, rootPid }: LaunchedDesktop,
  { first, second, secondDraft }: Workspaces,
  idleSeconds: number,
) {
  // 4. Electron Renderer Interactive Check (Orbit spring + Composer typing inside echo://app)
  console.log(
    "[desktop-bench] 4/6 Measuring Orbit focus spring & Composer typing inside Electron...",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const orbitSpaceLabel = page
    .locator("[data-orbit-canvas] [data-orbit-space-id] button.ob-node-label")
    .first();
  let electronOrbitFocus: Record<string, unknown> = {};
  if ((await orbitSpaceLabel.count()) > 0) {
    const fpsSamples: number[] = [];
    const p95Samples: number[] = [];
    const scriptSamples: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const before = await cdp.snapshotMetrics();
      const fw = measureFrameWindow(page, 600).catch(() => null);
      try {
        await orbitSpaceLabel.click({ force: true });
      } catch (err) {
        await fw;
        throw err;
      }
      const frames = await fw;
      assert(frames, "Electron Orbit frame measurement failed");
      const after = await cdp.snapshotMetrics();
      const delta = diffCdpMetrics(before, after);
      fpsSamples.push(frames.fps);
      p95Samples.push(frames.frameTimeMs.p95);
      scriptSamples.push(delta.scriptMs);
      await page.keyboard.press("Escape");
      await delay(300);
    }
    electronOrbitFocus = {
      fps: summarizeNumbers(fpsSamples),
      frameTimeP95Ms: summarizeNumbers(p95Samples),
      scriptMs: summarizeNumbers(scriptSamples),
    };
  }

  // Idle resource observation on Orbit view
  const idleOrbit = await sampleIdleWindow(app, page, cdp, rootPid, idleSeconds);

  // Switch to Board view on Workspace 2 and measure Composer typing + Idle Board
  await menu(page).click();
  await page.getByRole("menuitem", { name: second.name, exact: true }).click();
  await expectSelected(page, second.id);
  await expectRoute(page, "/echo");

  const idleBoard = await sampleIdleWindow(app, page, cdp, rootPid, idleSeconds);

  // Composer typing burst inside Electron
  await launcher(page).click();
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator");
  await expectDraft(page, secondDraft);
  const typeBefore = await cdp.snapshotMetrics();
  const keyLatencies: number[] = [];
  for (const ch of " — verifying Electron typing latency") {
    const kt0 = performance.now();
    await page.keyboard.type(ch);
    await waitTwoFrames(page);
    keyLatencies.push(round2(performance.now() - kt0));
  }
  const typeAfter = await cdp.snapshotMetrics();
  await page.goBack();
  await expectRoute(page, "/echo");

  // Switch back to Workspace 1 (/echo/orbit) before restart tests
  await menu(page).click();
  await page.getByRole("menuitem", { name: first.name, exact: true }).click();
  await expectSelected(page, first.id);
  await expectRoute(page, "/echo/orbit");

  return {
    rendererInElectron: {
      orbitFocusSpring600ms: electronOrbitFocus,
      composerTyping: {
        keystrokeToPaintMs: summarizeNumbers(keyLatencies),
        cdpDelta: diffCdpMetrics(typeBefore, typeAfter),
      },
    },
    idleResources: {
      orbitView: idleOrbit,
      boardView: idleBoard,
    },
  };
}
