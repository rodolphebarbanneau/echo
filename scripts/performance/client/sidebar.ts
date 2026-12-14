import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import {
  diffCdpMetrics,
  measureFrameWindow,
  waitTwoFrames,
  type CdpProbe,
} from "../shared/client-metrics.ts";
import { round2, summarizeNumbers, type NumericSummary } from "../shared/statistics.ts";
import { measureAction, waitForRouteReady } from "./actions.ts";
import { addPickerOptions, interceptSnapshot, scaleQueue } from "./snapshots.ts";

export async function benchmarkSidebar(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  sizes: readonly number[],
  runsCount: number,
) {
  console.log(`[client-bench] 2/6 Benchmarking sidebar scaling (${sizes.join(",")}) & pickers...`);
  let targetSize = 0;
  const resetQueue = await interceptSnapshot(page, (snapshot) => scaleQueue(snapshot, targetSize));

  const scaling: Array<Record<string, unknown>> = [];
  let maxSizeInteractions: Record<string, unknown> & {
    expandMs?: NumericSummary;
    searchFilterMs?: NumericSummary;
  } = {};
  const sidebar = page.locator("[data-app-sidebar]");
  const queueSection = sidebar.locator('[data-sidebar-section="actions"]');
  const queueHeader = queueSection.locator('[data-sidebar-row="section:actions"]');
  const actionRows = queueSection.locator(
    'li[data-echo-outline-key]:not([inert]) [data-sidebar-row^="action:"]',
  );

  try {
    for (const size of sizes) {
      targetSize = size;
      const before = await cdp.snapshotMetrics();
      const t0 = performance.now();
      await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
      await waitForRouteReady(page, "board");
      if (size > 0) {
        await actionRows.nth(size - 1).waitFor({ state: "attached" });
      }
      await waitTwoFrames(page);
      const readyMs = round2(performance.now() - t0);
      const after = await cdp.snapshotMetrics();
      // Keyboard navigation retains a button for every row, even when only
      // the cards in the viewport and overscan range are mounted.
      const renderedRows = await actionRows.count();
      const mountedCards = await queueSection
        .locator('[data-echo-row-surface] [data-sidebar-row^="action:"]')
        .count();

      scaling.push({
        actionCount: size,
        renderedActionRows: renderedRows,
        mountedActionCards: mountedCards || renderedRows,
        isVirtualized: (mountedCards || renderedRows) < size,
        loadReadyMs: readyMs,
        domNodes: after.domNodes,
        jsEventListeners: after.jsEventListeners,
        jsHeapUsedMB: after.jsHeapUsedMB,
        cdpDelta: diffCdpMetrics(before, after),
      });

      // On the largest queue size, benchmark collapse/expand, search filter, and scroll smoothness.
      if (size === Math.max(...sizes) && size >= 50) {
        const collapseTimes: number[] = [];
        const expandTimes: number[] = [];
        const collapseScriptMs: number[] = [];
        const expandScriptMs: number[] = [];
        const expandLayoutMs: number[] = [];
        for (let i = 0; i < runsCount; i += 1) {
          const c = await measureAction(page, cdp, async () => {
            await queueHeader.click();
            await actionRows.first().waitFor({ state: "detached" });
          });
          collapseTimes.push(c.wallMs);
          collapseScriptMs.push(c.cdpDelta.scriptMs);

          const e = await measureAction(page, cdp, async () => {
            await queueHeader.click();
            await actionRows.nth(size - 1).waitFor({ state: "attached" });
          });
          expandTimes.push(e.wallMs);
          expandScriptMs.push(e.cdpDelta.scriptMs);
          expandLayoutMs.push(e.cdpDelta.layoutMs);
        }

        // Scroll smoothness across the large queue
        const scrollViewport = sidebar.locator('[data-slot="scroll-area-viewport"]').first();
        await scrollViewport.hover();
        const scrollBefore = await cdp.snapshotMetrics();
        const scrollFramesPromise = measureFrameWindow(page, 1200).catch(() => null);
        for (let step = 0; step < 18; step += 1) {
          await page.mouse.wheel(0, 260);
          await delay(50);
        }
        const scrollFrames = await scrollFramesPromise;
        assert(scrollFrames, "Scroll frame window failed");
        const scrollAfter = await cdp.snapshotMetrics();
        await scrollViewport.evaluate((el) => {
          el.scrollTop = 0;
        });

        // Search filter latency over large queue
        const searchInput = sidebar.locator('input[type="search"]');
        const queries = [
          `decision ${Math.floor(size / 2)}`,
          "cluster 7",
          `decision ${size}`,
          "no-matching-item-xyz",
        ];
        const filterLatencies: number[] = [];
        const clearLatencies: number[] = [];
        const filterScriptMs: number[] = [];
        for (const q of queries) {
          const res = await measureAction(page, cdp, async () => {
            await searchInput.fill(q);
            await waitTwoFrames(page);
          });
          filterLatencies.push(res.wallMs);
          filterScriptMs.push(res.cdpDelta.scriptMs);

          const cleared = await measureAction(page, cdp, async () => {
            await searchInput.fill("");
            await actionRows.nth(size - 1).waitFor({ state: "attached" });
          });
          clearLatencies.push(cleared.wallMs);
        }

        maxSizeInteractions = {
          actionCount: size,
          collapseMs: summarizeNumbers(collapseTimes),
          collapseScriptMs: summarizeNumbers(collapseScriptMs),
          expandMs: summarizeNumbers(expandTimes),
          expandScriptMs: summarizeNumbers(expandScriptMs),
          expandLayoutMs: summarizeNumbers(expandLayoutMs),
          searchFilterMs: summarizeNumbers(filterLatencies),
          searchFilterScriptMs: summarizeNumbers(filterScriptMs),
          searchClearMs: summarizeNumbers(clearLatencies),
          scrollSmoothness: {
            frames: scrollFrames,
            cdpDelta: diffCdpMetrics(scrollBefore, scrollAfter),
          },
        };
      }
    }
  } finally {
    await resetQueue();
  }

  // Long Space & Goal picker benchmark (80 spaces + 80 goals, verifying virtualization)
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");
  const kestrelButton = sidebar.locator('button[data-space-id][title="Kestrel"]');
  const pickerSpaceId = (await kestrelButton.getAttribute("data-space-id")) ?? "";
  const resetPickers = await interceptSnapshot(page, (snapshot) =>
    addPickerOptions(snapshot, pickerSpaceId),
  );

  let longPickers: Record<string, unknown> = {};
  try {
    await page.goto(`${baseUrl}/echo/spaces/${pickerSpaceId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-space-switcher]").filter({ hasText: "Kestrel" }).waitFor();
    const spaceTrigger = page.locator("[data-space-switcher]");
    const spacePopup = page.locator("[data-space-scope-picker]");
    const spaceSearch = spacePopup.getByPlaceholder("Search spaces...");
    const spaceOpenMs: number[] = [];
    const spaceFilterMs: number[] = [];
    let spaceRenderedOptions = 0;

    for (let i = 0; i < runsCount; i += 1) {
      const opened = await measureAction(page, cdp, async () => {
        await spaceTrigger.click();
        await spacePopup.getByRole("option", { name: "Add space", exact: true }).waitFor();
      });
      spaceOpenMs.push(opened.wallMs);
      spaceRenderedOptions = await spacePopup.getByRole("option").count();
      const filtered = await measureAction(page, cdp, async () => {
        await spaceSearch.fill("Space Bench 78");
        await spacePopup.getByRole("option", { name: "Space Bench 78", exact: true }).waitFor();
      });
      spaceFilterMs.push(filtered.wallMs);
      await spaceSearch.press("Escape");
      await spacePopup.waitFor({ state: "hidden" });
    }

    const goalTrigger = page.locator("[data-goal-switcher]");
    const goalPopup = page.locator("[data-goal-scope-picker]");
    const goalSearch = goalPopup.getByPlaceholder("Search goals...");
    const goalOpenMs: number[] = [];
    const goalFilterMs: number[] = [];
    let goalRenderedOptions = 0;

    for (let i = 0; i < runsCount; i += 1) {
      const opened = await measureAction(page, cdp, async () => {
        await goalTrigger.click();
        await goalPopup
          .getByRole("option", { name: /Milestone Bench 1/ })
          .first()
          .waitFor();
      });
      goalOpenMs.push(opened.wallMs);
      goalRenderedOptions = await goalPopup.getByRole("option").count();
      const filtered = await measureAction(page, cdp, async () => {
        await goalSearch.fill("Milestone Bench 80");
        await goalPopup.getByRole("option", { name: /Milestone Bench 80/ }).waitFor();
      });
      goalFilterMs.push(filtered.wallMs);
      await goalSearch.press("Escape");
      await goalPopup.waitFor({ state: "hidden" });
    }

    longPickers = {
      syntheticSpaceCount: 86,
      spaceRenderedOptions,
      spaceListVirtualized: spaceRenderedOptions < 80,
      spaceOpenMs: summarizeNumbers(spaceOpenMs),
      spaceFilterMs: summarizeNumbers(spaceFilterMs),
      syntheticGoalCount: 81,
      goalRenderedOptions,
      goalListVirtualized: goalRenderedOptions < 80,
      goalOpenMs: summarizeNumbers(goalOpenMs),
      goalFilterMs: summarizeNumbers(goalFilterMs),
    };
  } finally {
    await resetPickers();
  }

  return {
    queueScaling: scaling,
    maxQueueInteractions: maxSizeInteractions,
    longPickers,
  };
}
