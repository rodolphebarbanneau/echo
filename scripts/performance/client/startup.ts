import { performance } from "node:perf_hooks";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import {
  createCdpProbe,
  readNavigationTelemetry,
  type CdpMetricsSnapshot,
  type CdpProbe,
  type NavigationTelemetry,
} from "../shared/client-metrics.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { waitForRouteReady } from "./actions.ts";
import type { ClientSession } from "./session.ts";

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

type StartupRoute = "board" | "orbit" | "orchestrator";

async function measureStartup(
  page: Page,
  cdp: CdpProbe,
  route: StartupRoute,
  url?: string,
): Promise<StartupRunSample> {
  const t0 = performance.now();
  if (url) await page.goto(url, { waitUntil: "domcontentloaded" });
  else await page.reload({ waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, route);
  const interactiveReadyMs = round2(performance.now() - t0);
  const nav = await readNavigationTelemetry(page);
  return { interactiveReadyMs, nav, cdp: await cdp.snapshotMetrics() };
}

export async function benchmarkStartup(
  session: ClientSession,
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

  const routes: Array<{ key: StartupRoute; path: string }> = [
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
      const { context, page } = await session.openPage(cookieObj);
      const cdp = await createCdpProbe(page);
      coldSamples.push(await measureStartup(page, cdp, route.key, baseUrl + route.path));
      await cdp.dispose();
      await context.close();
    }
    cold[route.key] = summarizeStartupRuns(coldSamples);

    // Warm runs: single context reloaded N times (primed browser HTTP cache + compiled code)
    const { context: warmCtx, page: warmPage } = await session.openPage(cookieObj);
    const warmCdp = await createCdpProbe(warmPage);
    // Warm-up load
    await warmPage.goto(baseUrl + route.path, { waitUntil: "domcontentloaded" });
    await waitForRouteReady(warmPage, route.key);

    const warmSamples: StartupRunSample[] = [];
    for (let i = 0; i < runsCount; i += 1) {
      warmSamples.push(await measureStartup(warmPage, warmCdp, route.key));
    }
    warm[route.key] = summarizeStartupRuns(warmSamples);
    await warmCdp.dispose();
    await warmCtx.close();
  }

  return { cold, warm };
}
