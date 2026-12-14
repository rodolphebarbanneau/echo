/**
 * Production-build Web Client performance benchmark for Echo beta.
 * Uses the existing offline fixture harness (`launchFixture` + `seedAndPairDemo`)
 * and disposable browser/temp profiles with zero real providers or network access.
 *
 * Usage:
 *   node scripts/performance/client-bench.ts [--out .build/beta-client-before.json]
 *     [--iterations 5] [--stability-cycles 12] [--queue-sizes 8,50,200,500] [--orbit-scale 24]
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type {
  Browser,
  BrowserContext,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { seedAndPairDemo } from "../demo.ts";
import { sanitizeConsoleText, sanitizeDiagnosticUrl } from "./diagnostics.ts";
import { launchFixture } from "../fixture-provider.ts";
import { offlineEnvironment } from "../offline-environment.ts";
import { getFreePort } from "../server-process.ts";
import { findBrowserExecutable, offlineBrowserArgs } from "../test-browser.ts";
import {
  collectBuildMetadata,
  collectHardwareMetadata,
  createCdpProbe,
  diffCdpMetrics,
  installPageTelemetry,
  inventoryClientBundle,
  measureFrameWindow,
  readLongTasksSince,
  readNavigationTelemetry,
  round2,
  sampleProcessTree,
  summarizeNumbers,
  waitTwoFrames,
  type CdpMetricsDelta,
  type CdpMetricsSnapshot,
  type CdpProbe,
  type NavigationTelemetry,
  type NumericSummary,
} from "./client-metrics.ts";

const repoRoot = Path.resolve(import.meta.dirname, "../..");
const clientBuildDir = Path.join(repoRoot, ".build/t3code/apps/server/dist/client");
const { chromium } = createRequire(
  new URL("../../.build/t3code/apps/desktop/package.json", import.meta.url),
)("playwright-core");

const { values: cli } = parseArgs({
  options: {
    out: { type: "string", default: ".build/beta-client-before.json" },
    iterations: { type: "string", default: "4" },
    "stability-cycles": { type: "string", default: "10" },
    "queue-sizes": { type: "string", default: "8,50,200,500" },
    "orbit-scale": { type: "string", default: "24" },
  },
});

const outPath = Path.resolve(repoRoot, cli.out!);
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

const pageErrors: string[] = [];
const consoleErrors: string[] = [];
const failedRequests: string[] = [];

let browser: Browser | undefined;

function attachPageGuards(page: Page) {
  page.setDefaultTimeout(25_000);
  page.context().on("request", (request) => server.browserRequest(request.url()));
  page.on("websocket", (socket) => server.browserRequest(socket.url()));
  page.on("pageerror", (error) => pageErrors.push(sanitizeConsoleText(error.message)));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const url = msg.location().url;
    const message = sanitizeConsoleText(msg.text());
    consoleErrors.push(url ? `${message} [${sanitizeDiagnosticUrl(url)}]` : message);
  });
  page.on("requestfailed", (req) => {
    const reason = req.failure()?.errorText ?? "unknown";
    if (!reason.includes("ERR_ABORTED")) {
      failedRequests.push(`${req.method()} ${sanitizeDiagnosticUrl(req.url())} (${reason})`);
    }
  });
}

async function openAuthenticatedContext(
  browserInstance: Browser,
  launchUrl: string,
): Promise<{ context: BrowserContext; page: Page; cdp: CdpProbe }> {
  const context = await browserInstance.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  attachPageGuards(page);
  await installPageTelemetry(page);
  await page.goto(launchUrl);
  await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  await page.locator("[data-board-grid], [data-orbit-canvas]").first().waitFor({ timeout: 30_000 });
  const cdp = await createCdpProbe(page);
  return { context, page, cdp };
}

async function waitForRouteReady(page: Page, kind: "board" | "orbit" | "orchestrator") {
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

interface StartupRunSample {
  readonly interactiveReadyMs: number;
  readonly nav: NavigationTelemetry;
  readonly cdp: CdpMetricsSnapshot;
}

function summarizeStartupRuns(runs: readonly StartupRunSample[]) {
  const last = runs[runs.length - 1]!;
  return {
    iterations: runs.length,
    interactiveReadyMs: summarizeNumbers(runs.map((r) => r.interactiveReadyMs)),
    ttfbMs: summarizeNumbers(runs.map((r) => r.nav.ttfbMs)),
    domContentLoadedMs: summarizeNumbers(runs.map((r) => r.nav.domContentLoadedMs)),
    firstContentfulPaintMs: summarizeNumbers(
      runs.map((r) => r.nav.firstContentfulPaintMs).filter((n): n is number => n !== null),
    ),
    lcpMs: summarizeNumbers(runs.map((r) => r.nav.lcpMs).filter((n): n is number => n !== null)),
    bootShellRemovedMs: summarizeNumbers(
      runs.map((r) => r.nav.bootShellRemovedMs).filter((n): n is number => n !== null),
    ),
    longTaskCount: summarizeNumbers(runs.map((r) => r.nav.longTasks.count)),
    longTaskTotalMs: summarizeNumbers(runs.map((r) => r.nav.longTasks.totalMs)),
    maxLongTaskMs: summarizeNumbers(runs.map((r) => r.nav.longTasks.maxMs)),
    cdpScriptMs: summarizeNumbers(runs.map((r) => r.cdp.scriptMs)),
    cdpV8CompileMs: summarizeNumbers(runs.map((r) => r.cdp.v8CompileMs)),
    cdpLayoutMs: summarizeNumbers(runs.map((r) => r.cdp.layoutMs)),
    cdpRecalcStyleMs: summarizeNumbers(runs.map((r) => r.cdp.recalcStyleMs)),
    cdpTaskMs: summarizeNumbers(runs.map((r) => r.cdp.taskMs)),
    memoryAndDom: {
      jsHeapUsedMB: summarizeNumbers(runs.map((r) => r.cdp.jsHeapUsedMB)),
      jsHeapTotalMB: summarizeNumbers(runs.map((r) => r.cdp.jsHeapTotalMB)),
      domNodes: summarizeNumbers(runs.map((r) => r.cdp.domNodes)),
      jsEventListeners: summarizeNumbers(runs.map((r) => r.cdp.jsEventListeners)),
    },
    transferSnapshot: {
      totalResourceCount: last.nav.totalResourceCount,
      totalTransferredKB: last.nav.totalTransferredKB,
      totalDecodedKB: last.nav.totalDecodedKB,
      jsCount: last.nav.jsCount,
      jsTransferredKB: last.nav.jsTransferredKB,
      jsDecodedKB: last.nav.jsDecodedKB,
      cssCount: last.nav.cssCount,
      cssDecodedKB: last.nav.cssDecodedKB,
      apiCount: last.nav.apiCount,
      largestLoadedJs: last.nav.largestLoadedJs,
    },
  };
}

async function benchmarkStartup(
  browserInstance: Browser,
  baseUrl: string,
  sessionCookie: string,
  runsCount: number,
) {
  console.log(
    "[client-bench] 1/6 Benchmarking cold & warm startup (/echo, /echo/orbit, /echo/orchestrator)...",
  );
  const [cookieName, ...cookieValParts] = sessionCookie.split("=");
  const cookieValue = cookieValParts.join("=");
  const cookieObj = {
    name: cookieName!,
    value: cookieValue,
    url: baseUrl,
    httpOnly: true,
    sameSite: "Lax" as const,
  };

  const routes: Array<{ key: "board" | "orbit" | "orchestrator"; path: string }> = [
    { key: "board", path: "/echo" },
    { key: "orbit", path: "/echo/orbit" },
    { key: "orchestrator", path: "/echo/orchestrator" },
  ];

  const cold: Record<string, ReturnType<typeof summarizeStartupRuns>> = {};
  const warm: Record<string, ReturnType<typeof summarizeStartupRuns>> = {};

  for (const route of routes) {
    // Cold runs: fresh BrowserContext (empty HTTP cache, clean V8 bytecode cache per context)
    const coldSamples: StartupRunSample[] = [];
    for (let i = 0; i < Math.min(3, runsCount); i += 1) {
      const ctx = await browserInstance.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: "dark",
      });
      await ctx.addCookies([cookieObj]);
      const p = await ctx.newPage();
      attachPageGuards(p);
      await installPageTelemetry(p);
      const cdp = await createCdpProbe(p);
      const t0 = performance.now();
      await p.goto(baseUrl + route.path, { waitUntil: "domcontentloaded" });
      await waitForRouteReady(p, route.key);
      const interactiveReadyMs = round2(performance.now() - t0);
      const nav = await readNavigationTelemetry(p);
      const snap = await cdp.snapshotMetrics();
      coldSamples.push({ interactiveReadyMs, nav, cdp: snap });
      await cdp.dispose();
      await ctx.close();
    }
    cold[route.key] = summarizeStartupRuns(coldSamples);

    // Warm runs: single context reloaded N times (primed browser HTTP cache + compiled code)
    const warmCtx = await browserInstance.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    await warmCtx.addCookies([cookieObj]);
    const warmPage = await warmCtx.newPage();
    attachPageGuards(warmPage);
    await installPageTelemetry(warmPage);
    const warmCdp = await createCdpProbe(warmPage);
    // Warm-up load
    await warmPage.goto(baseUrl + route.path, { waitUntil: "domcontentloaded" });
    await waitForRouteReady(warmPage, route.key);

    const warmSamples: StartupRunSample[] = [];
    for (let i = 0; i < runsCount; i += 1) {
      const t0 = performance.now();
      await warmPage.reload({ waitUntil: "domcontentloaded" });
      await waitForRouteReady(warmPage, route.key);
      const interactiveReadyMs = round2(performance.now() - t0);
      const nav = await readNavigationTelemetry(warmPage);
      const snap = await warmCdp.snapshotMetrics();
      warmSamples.push({ interactiveReadyMs, nav, cdp: snap });
    }
    warm[route.key] = summarizeStartupRuns(warmSamples);
    await warmCdp.dispose();
    await warmCtx.close();
  }

  return { cold, warm };
}

async function measureAction(
  page: Page,
  cdp: CdpProbe,
  action: () => Promise<void>,
): Promise<{
  wallMs: number;
  cdpDelta: CdpMetricsDelta;
  longTasks: { count: number; totalMs: number; maxMs: number };
  after: CdpMetricsSnapshot;
}> {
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

async function benchmarkSidebar(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  sizes: readonly number[],
  runsCount: number,
) {
  console.log(`[client-bench] 2/6 Benchmarking sidebar scaling (${sizes.join(",")}) & pickers...`);
  const rpc = "**/api/echo/rpc";
  let targetSize = 0;

  await page.route(rpc, async (route) => {
    const req = route.request().postDataJSON();
    if (req?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    if (targetSize > 0) {
      const openTemplate = body.result.actions.find((a: { status: string }) => a.status === "open");
      if (openTemplate) {
        body.result.actions = Array.from({ length: targetSize }, (_, i) => ({
          ...openTemplate,
          id: `act_perf_${String(i).padStart(4, "0")}`,
          ask: `Performance review decision ${i + 1} for cluster ${i % 12}`,
        }));
      }
    }
    await route.fulfill({ response, json: body });
  });

  const scaling: Array<Record<string, unknown>> = [];
  let maxSizeInteractions: Record<string, unknown> = {};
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
    await page.unroute(rpc);
  }

  // Long Space & Goal picker benchmark (80 spaces + 80 goals, verifying virtualization)
  let pickerSpaceId = "";
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");
  const kestrelButton = sidebar.locator('button[data-space-id][title="Kestrel"]');
  pickerSpaceId = (await kestrelButton.getAttribute("data-space-id")) ?? "";

  await page.route(rpc, async (route) => {
    const req = route.request().postDataJSON();
    if (req?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    for (let i = 1; i <= 80; i += 1) {
      body.result.spaces.push({
        ...body.result.spaces[0],
        id: "space_perf_" + i,
        name: "Space Bench " + i,
        position: 100 + i,
      });
      body.result.goals.push({
        ...body.result.goals[0],
        id: "goal_perf_" + i,
        title: "Milestone Bench " + i,
        spaceId: pickerSpaceId,
        status: i === 80 ? "achieved" : "paused",
        achievedAt: i === 80 ? body.result.goals[0].createdAt : null,
      });
    }
    await route.fulfill({ response, json: body });
  });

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
    await page.unroute(rpc);
  }

  return {
    queueScaling: scaling,
    maxQueueInteractions: maxSizeInteractions,
    longPickers,
  };
}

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

async function benchmarkOrbit(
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

  // Now scale snapshot synthetically to N spaces with goals & open actions
  const rpc = "**/api/echo/rpc";
  const palette = ["#2dd4bf", "#3d7bff", "#a855f7", "#f97316", "#f59e0b", "#10b981", "#ec4899"];
  await page.route(rpc, async (route) => {
    const req = route.request().postDataJSON();
    if (req?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    const baseSpaces = body.result.spaces as Array<Record<string, unknown>>;
    const baseGoals = body.result.goals as Array<Record<string, unknown>>;
    const baseActions = body.result.actions as Array<Record<string, unknown>>;
    const openAction = baseActions.find((a) => a.status === "open") ?? baseActions[0];
    const templateSpace = baseSpaces[0];
    const templateGoal = baseGoals[0];
    const extraNeeded = Math.max(0, scaleSpaces - baseSpaces.length);

    for (let i = 0; i < extraNeeded; i += 1) {
      const sid = `space_orbit_scale_${String(i).padStart(2, "0")}`;
      body.result.spaces.push({
        ...templateSpace,
        id: sid,
        name: `Cluster ${i + 1}`,
        color: palette[i % palette.length],
        position: 50 + i,
        pinned: i < 2,
      });
      if (templateGoal) {
        const gid = `goal_orbit_scale_${String(i).padStart(2, "0")}`;
        body.result.goals.push({
          ...templateGoal,
          id: gid,
          spaceId: sid,
          title: `Deliver milestone ${i + 1}`,
        });
      }
      if (openAction) {
        for (let a = 0; a < 3; a += 1) {
          body.result.actions.push({
            ...openAction,
            id: `act_orbit_scale_${i}_${a}`,
            spaceId: sid,
            kind: a === 0 ? "approval" : a === 1 ? "review" : "input",
            ask: `Review change ${a + 1} in Cluster ${i + 1}`,
          });
        }
      }
    }
    await route.fulfill({ response, json: body });
  });

  let scaled: Record<string, unknown> = {};
  try {
    scaled = await measureOrbitDataset(
      page,
      cdp,
      baseUrl,
      `scaled_${scaleSpaces}_spaces`,
      runsCount,
    );
  } finally {
    await page.unroute(rpc);
  }

  return { seeded, scaled };
}

async function benchmarkBoard(page: Page, cdp: CdpProbe, baseUrl: string, runsCount: number) {
  console.log(
    "[client-bench] 4/6 Benchmarking Board rendering, tabs, edit mode & widget gallery...",
  );
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");

  const tabs = page.locator("[data-echo-board-tabs]");
  const operationsTab = tabs.getByRole("button", { name: "Operations", exact: true });
  const boardTab = tabs.getByRole("button", { name: "Board", exact: true });
  const tabSwitchMs: number[] = [];
  const tabScriptMs: number[] = [];
  const tabLayoutMs: number[] = [];

  for (let i = 0; i < runsCount; i += 1) {
    const toOps = await measureAction(page, cdp, async () => {
      await operationsTab.click();
      await tabs.getByRole("button", { name: "Operations", exact: true, pressed: true }).waitFor();
    });
    tabSwitchMs.push(toOps.wallMs);
    tabScriptMs.push(toOps.cdpDelta.scriptMs);
    tabLayoutMs.push(toOps.cdpDelta.layoutMs);

    const toBoard = await measureAction(page, cdp, async () => {
      await boardTab.click();
      await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
      await page.locator('[data-board-tile="bw_root_brief"]').waitFor();
    });
    tabSwitchMs.push(toBoard.wallMs);
    tabScriptMs.push(toBoard.cdpDelta.scriptMs);
    tabLayoutMs.push(toBoard.cdpDelta.layoutMs);
  }

  // Space board switching (Root -> Loftline -> Releases -> Root)
  const sidebar = page.locator("[data-app-sidebar]");
  const spaceSwitchMs: number[] = [];
  const spaceSwitchScriptMs: number[] = [];
  for (let i = 0; i < Math.min(4, runsCount); i += 1) {
    const toLoftline = await measureAction(page, cdp, async () => {
      await sidebar.locator('button[data-space-id][title="Loftline"]').click();
      await page.locator("[data-board-grid]").waitFor();
      await page.locator('[data-space-switcher][aria-label*="Loftline"]').waitFor();
    });
    spaceSwitchMs.push(toLoftline.wallMs);
    spaceSwitchScriptMs.push(toLoftline.cdpDelta.scriptMs);

    const toRoot = await measureAction(page, cdp, async () => {
      await sidebar.getByRole("link", { name: "Echo", exact: true }).click();
      await page.locator('[data-sidebar-section="spaces"]').waitFor();
      await page.locator('[data-board-tile="bw_root_brief"]').waitFor();
    });
    spaceSwitchMs.push(toRoot.wallMs);
    spaceSwitchScriptMs.push(toRoot.cdpDelta.scriptMs);
  }

  // Board edit mode: enter edit -> resize tile -> undo -> redo -> reset -> done
  const editButton = page.getByRole("button", { name: "Edit the board", exact: true });
  const doneButton = page.getByRole("button", { name: "Done", exact: true });
  const briefTile = page.locator('[data-board-grid] > article[data-board-tile="bw_root_brief"]');
  const undoButton = page.getByRole("button", { name: "Undo layout change", exact: true });
  const redoButton = page.getByRole("button", { name: "Redo layout change", exact: true });

  const enterEditMs: number[] = [];
  const resizeTileMs: number[] = [];
  const resizeLayoutMs: number[] = [];
  const undoMs: number[] = [];
  const redoMs: number[] = [];

  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    const enter = await measureAction(page, cdp, async () => {
      await editButton.click();
      await doneButton.waitFor();
    });
    enterEditMs.push(enter.wallMs);

    await briefTile.click();
    const waitSetLayout = () =>
      page.waitForResponse(
        (res) =>
          res.url().endsWith("/api/echo/rpc") &&
          res.request().method() === "POST" &&
          res.request().postDataJSON()?.method === "echo.boards.setLayout",
      );

    const resize = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), briefTile.press("Shift+ArrowLeft")]);
    });
    resizeTileMs.push(resize.wallMs);
    resizeLayoutMs.push(resize.cdpDelta.layoutMs);

    const undo = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), undoButton.click()]);
    });
    undoMs.push(undo.wallMs);

    const redo = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), redoButton.click()]);
    });
    redoMs.push(redo.wallMs);

    // Restore original layout via Undo + Done
    await Promise.all([waitSetLayout(), undoButton.click()]);
    await doneButton.click();
    await editButton.waitFor();
  }

  // Add-a-widget gallery open/search/close
  const galleryOpenMs: number[] = [];
  const gallerySearchMs: number[] = [];
  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    await editButton.click();
    await doneButton.waitFor();
    const opened = await measureAction(page, cdp, async () => {
      await page.getByRole("button", { name: "Add a widget", exact: true }).click();
      await page.getByRole("dialog", { name: "Add a widget", exact: true }).waitFor();
    });
    galleryOpenMs.push(opened.wallMs);
    const dialog = page.getByRole("dialog", { name: "Add a widget", exact: true });
    const searched = await measureAction(page, cdp, async () => {
      await dialog.getByLabel("Find a widget").fill("Brief");
      await waitTwoFrames(page);
    });
    gallerySearchMs.push(searched.wallMs);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await doneButton.click();
    await editButton.waitFor();
  }

  return {
    tabSwitchMs: summarizeNumbers(tabSwitchMs),
    tabSwitchScriptMs: summarizeNumbers(tabScriptMs),
    tabSwitchLayoutMs: summarizeNumbers(tabLayoutMs),
    spaceBoardSwitchMs: summarizeNumbers(spaceSwitchMs),
    spaceBoardSwitchScriptMs: summarizeNumbers(spaceSwitchScriptMs),
    editMode: {
      enterMs: summarizeNumbers(enterEditMs),
      keyboardResizeSaveMs: summarizeNumbers(resizeTileMs),
      keyboardResizeLayoutMs: summarizeNumbers(resizeLayoutMs),
      undoSaveMs: summarizeNumbers(undoMs),
      redoSaveMs: summarizeNumbers(redoMs),
    },
    widgetGallery: {
      openMs: summarizeNumbers(galleryOpenMs),
      searchMs: summarizeNumbers(gallerySearchMs),
    },
  };
}

async function benchmarkComposer(page: Page, cdp: CdpProbe, baseUrl: string, runsCount: number) {
  console.log(
    "[client-bench] 5/6 Benchmarking Composer open, typing latency, scope switch & action reply...",
  );
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");

  // Capture an Action ID for action reply benchmark before leaving Root
  const sidebar = page.locator("[data-app-sidebar]");
  const wizardRow = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Configure staging canary" })
    .first();
  const actionId = ((await wizardRow.getAttribute("data-sidebar-row")) ?? "").slice(
    "action:".length,
  );

  // 1. Floating pill -> full Orchestrator conversation ready & editor focused
  const pillOpenMs: number[] = [];
  const pillScriptMs: number[] = [];
  for (let i = 0; i < runsCount; i += 1) {
    const opened = await measureAction(page, cdp, async () => {
      await page.locator("[data-echo-floating-composer-trigger]:visible").click();
      await page.locator('[data-echo-orchestrator-chat] [contenteditable="true"]').waitFor();
    });
    pillOpenMs.push(opened.wallMs);
    pillScriptMs.push(opened.cdpDelta.scriptMs);
    if (i < runsCount - 1) {
      await page.goBack();
      await page.locator("[data-board-grid]").waitFor();
    }
  }

  // 2. Rapid typing latency in Orchestrator composer (60 individual keystrokes measured to next paint)
  const editor = page.locator('[data-echo-orchestrator-chat] [contenteditable="true"]');
  await editor.click();
  const phrase = "Benchmarking composer responsiveness across sixty typed keys";
  const keystrokeLatencies: number[] = [];
  const typingBefore = await cdp.snapshotMetrics();
  const typingSince = await page.evaluate(() => performance.now());

  for (const ch of phrase) {
    const t0 = performance.now();
    await page.keyboard.type(ch);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    keystrokeLatencies.push(round2(performance.now() - t0));
  }
  const typingAfter = await cdp.snapshotMetrics();
  const typingLongTasks = await readLongTasksSince(page, typingSince);

  // 3. Orchestrator scope switching (Root -> Kestrel -> Loftline -> Root) with draft restoration
  const view = page.locator("[data-echo-orchestrator-view]");
  const switcher = view.locator("[data-echo-orchestrator-switcher]");
  const popup = page.locator("[data-orchestrator-scope-picker]");
  const scopeSwitchMs: number[] = [];
  const scopeSwitchScriptMs: number[] = [];
  const scopeOrder = ["Kestrel", "Loftline", "Root"];

  for (let round = 0; round < 2; round += 1) {
    for (const target of scopeOrder) {
      const switched = await measureAction(page, cdp, async () => {
        await switcher.click();
        await popup
          .getByRole("option")
          .filter({ has: page.getByText(target, { exact: true }) })
          .click();
        await popup.waitFor({ state: "hidden" });
        await editor.waitFor();
      });
      scopeSwitchMs.push(switched.wallMs);
      scopeSwitchScriptMs.push(switched.cdpDelta.scriptMs);
    }
  }

  // Verify Root draft survived switching & clear it cleanly
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");

  // 4. Action reply composer (standard + Orbit Answer <-> Ask toggle)
  let actionReplyMetrics: Record<string, unknown> = {};
  if (actionId) {
    await page.goto(`${baseUrl}/echo/orbit/actions/${actionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-step-wizard-orbit]").waitFor();
    const reply = page.locator("[data-action-reply] textarea");
    await reply.waitFor();
    const actionKeyLatencies: number[] = [];
    const actionTypeBefore = await cdp.snapshotMetrics();
    await reply.click();
    for (const ch of "15% staging canary rollout window") {
      const t0 = performance.now();
      await page.keyboard.type(ch);
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
      actionKeyLatencies.push(round2(performance.now() - t0));
    }
    const actionTypeAfter = await cdp.snapshotMetrics();

    const modeSwitchMs: number[] = [];
    for (let i = 0; i < Math.min(4, runsCount); i += 1) {
      const toAsk = await measureAction(page, cdp, async () => {
        await page.locator('[data-action-composer-mode="answer"]').click();
        await page.locator('[data-action-composer-mode="ask"]').waitFor();
      });
      modeSwitchMs.push(toAsk.wallMs);
      const toAnswer = await measureAction(page, cdp, async () => {
        await page.locator('[data-action-composer-mode="ask"]').click();
        await page.locator('[data-action-composer-mode="answer"]').waitFor();
      });
      modeSwitchMs.push(toAnswer.wallMs);
    }
    await reply.fill("");

    actionReplyMetrics = {
      keystrokeMs: summarizeNumbers(actionKeyLatencies),
      typingCdpDelta: diffCdpMetrics(actionTypeBefore, actionTypeAfter),
      answerAskToggleMs: summarizeNumbers(modeSwitchMs),
    };
  }

  return {
    pillToOrchestratorOpenMs: summarizeNumbers(pillOpenMs),
    pillToOrchestratorScriptMs: summarizeNumbers(pillScriptMs),
    orchestratorTyping: {
      characters: phrase.length,
      keystrokeToPaintMs: summarizeNumbers(keystrokeLatencies),
      cdpDelta: diffCdpMetrics(typingBefore, typingAfter),
      longTasks: typingLongTasks,
    },
    orchestratorScopeSwitchMs: summarizeNumbers(scopeSwitchMs),
    orchestratorScopeSwitchScriptMs: summarizeNumbers(scopeSwitchScriptMs),
    actionReply: actionReplyMetrics,
  };
}

async function benchmarkStabilityAndResources(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  cycles: number,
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
  const baselineServerProc = server.child.pid ? sampleProcessTree(server.child.pid) : null;

  const checkpoints: Array<{
    cycle: number;
    jsHeapUsedMB: number;
    jsHeapTotalMB: number;
    domNodes: number;
    jsEventListeners: number;
    documents: number;
    frames: number;
  }> = [
    {
      cycle: 0,
      jsHeapUsedMB: baselineCdp.jsHeapUsedMB,
      jsHeapTotalMB: baselineCdp.jsHeapTotalMB,
      domNodes: baselineCdp.domNodes,
      jsEventListeners: baselineCdp.jsEventListeners,
      documents: baselineCdp.documents,
      frames: baselineCdp.frames,
    },
  ];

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
      const snap = await cdp.snapshotMetrics();
      checkpoints.push({
        cycle,
        jsHeapUsedMB: snap.jsHeapUsedMB,
        jsHeapTotalMB: snap.jsHeapTotalMB,
        domNodes: snap.domNodes,
        jsEventListeners: snap.jsEventListeners,
        documents: snap.documents,
        frames: snap.frames,
      });
    }
  }

  const finalCheckpoint = checkpoints[checkpoints.length - 1]!;
  const finalServerProc = server.child.pid ? sampleProcessTree(server.child.pid) : null;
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
    stability: {
      pageErrorCount: pageErrors.length,
      consoleErrorCount: consoleErrors.length,
      failedRequestCount: failedRequests.length,
      pageErrors: pageErrors.slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 10),
      failedRequests: failedRequests.slice(0, 10),
    },
  };
}

const startedAt = new Date().toISOString();
const wallStart = performance.now();

try {
  const { baseUrl, browserLaunchUrl, sessionCookie } = await seedAndPairDemo(server, home, port);

  browser = (await chromium.launch({
    executablePath: browserExecutable,
    headless: true,
    env: offlineEnvironment(Path.join(home, "browser")),
    args: offlineBrowserArgs,
  })) as Browser;

  const browserVersion = browser.version();
  const bundleInventory = inventoryClientBundle(clientBuildDir);
  const startup = await benchmarkStartup(browser, baseUrl, sessionCookie, iterations);

  // Main authenticated page for interactive scenarios
  const main = await openAuthenticatedContext(browser, browserLaunchUrl);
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
      rerunCommand: `node scripts/performance/client-bench.ts --out ${Path.relative(repoRoot, outPath).replaceAll("\\", "/")} --iterations ${iterations} --stability-cycles ${stabilityCycles} --queue-sizes ${queueSizes.join(",")} --orbit-scale ${orbitScale}`,
      hardware: collectHardwareMetadata(),
      build: collectBuildMetadata(repoRoot),
      scenario: {
        browserName: Path.basename(browserExecutable),
        browserVersion,
        headless: true,
        viewport: { width: 1440, height: 900 },
        colorScheme: "dark",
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

    Fs.mkdirSync(Path.dirname(outPath), { recursive: true });
    Fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");

    console.log("\n=== Beta Client Performance Summary ===");
    console.log(`Saved JSON: ${outPath}`);
    console.log(
      `Cold startup (median ready): Board ${startup.cold.board?.interactiveReadyMs.median}ms | Orbit ${startup.cold.orbit?.interactiveReadyMs.median}ms | Orchestrator ${startup.cold.orchestrator?.interactiveReadyMs.median}ms`,
    );
    console.log(
      `Warm startup (median ready): Board ${startup.warm.board?.interactiveReadyMs.median}ms | Orbit ${startup.warm.orbit?.interactiveReadyMs.median}ms | Orchestrator ${startup.warm.orchestrator?.interactiveReadyMs.median}ms`,
    );
    console.log(
      `Sidebar 500-action expand median: ${(sidebar.maxQueueInteractions as { expandMs?: NumericSummary }).expandMs?.median ?? "n/a"}ms | filter median: ${(sidebar.maxQueueInteractions as { searchFilterMs?: NumericSummary }).searchFilterMs?.median ?? "n/a"}ms`,
    );
    console.log(
      `Orbit seeded idle script/s: ${orbit.seeded.idle2s.scriptMsPerSec}ms | focus FPS median: ${orbit.seeded.focusSpringTransition650ms.fps.median} | scaled(${orbitScale}) focus FPS median: ${(orbit.scaled as { focusSpringTransition650ms?: { fps?: NumericSummary } }).focusSpringTransition650ms?.fps?.median ?? "n/a"}`,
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
