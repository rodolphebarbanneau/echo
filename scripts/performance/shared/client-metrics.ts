/** Browser and Electron renderer measurements using CDP and page-side observers. */
import type {
  CDPSession,
  Page,
} from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { round2, summarizeNumbers, type NumericSummary } from "./statistics.ts";

export interface CdpMetricsSnapshot {
  readonly jsHeapUsedMB: number;
  readonly jsHeapTotalMB: number;
  readonly domNodes: number;
  readonly jsEventListeners: number;
  readonly documents: number;
  readonly frames: number;
  readonly layoutObjects: number;
  readonly layoutCount: number;
  readonly recalcStyleCount: number;
  readonly layoutMs: number;
  readonly recalcStyleMs: number;
  readonly scriptMs: number;
  readonly taskMs: number;
  readonly v8CompileMs: number;
}

export interface CdpMetricsDelta {
  readonly scriptMs: number;
  readonly layoutMs: number;
  readonly recalcStyleMs: number;
  readonly taskMs: number;
  readonly v8CompileMs: number;
  readonly layoutCount: number;
  readonly recalcStyleCount: number;
  readonly jsHeapUsedDeltaMB: number;
  readonly domNodesDelta: number;
  readonly jsEventListenersDelta: number;
}

export interface CdpProbe {
  readonly session: CDPSession;
  snapshotMetrics(): Promise<CdpMetricsSnapshot>;
  forceGC(): Promise<void>;
  dispose(): Promise<void>;
}

export async function createCdpProbe(page: Page): Promise<CdpProbe> {
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable", { timeDomain: "threadTicks" }).catch(async () => {
    await session.send("Performance.enable");
  });
  const snapshotMetrics = async (): Promise<CdpMetricsSnapshot> => {
    const response = (await session.send("Performance.getMetrics")) as {
      metrics: Array<{ name: string; value: number }>;
    };
    const map = new Map(response.metrics.map((m) => [m.name, m.value]));
    const get = (key: string) => map.get(key) ?? 0;
    return {
      jsHeapUsedMB: round2(get("JSHeapUsedSize") / 1024 ** 2),
      jsHeapTotalMB: round2(get("JSHeapTotalSize") / 1024 ** 2),
      domNodes: Math.round(get("Nodes")),
      jsEventListeners: Math.round(get("JSEventListeners")),
      documents: Math.round(get("Documents")),
      frames: Math.round(get("Frames")),
      layoutObjects: Math.round(get("LayoutObjects")),
      layoutCount: Math.round(get("LayoutCount")),
      recalcStyleCount: Math.round(get("RecalcStyleCount")),
      layoutMs: round2(get("LayoutDuration") * 1000),
      recalcStyleMs: round2(get("RecalcStyleDuration") * 1000),
      scriptMs: round2(get("ScriptDuration") * 1000),
      taskMs: round2(get("TaskDuration") * 1000),
      v8CompileMs: round2(get("V8CompileDuration") * 1000),
    };
  };
  const forceGC = async (): Promise<void> => {
    await session.send("HeapProfiler.collectGarbage").catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await session.send("HeapProfiler.collectGarbage").catch(() => undefined);
  };
  const dispose = async (): Promise<void> => {
    await session.detach().catch(() => undefined);
  };
  return { session, snapshotMetrics, forceGC, dispose };
}

export function diffCdpMetrics(
  before: CdpMetricsSnapshot,
  after: CdpMetricsSnapshot,
): CdpMetricsDelta {
  return {
    scriptMs: round2(Math.max(0, after.scriptMs - before.scriptMs)),
    layoutMs: round2(Math.max(0, after.layoutMs - before.layoutMs)),
    recalcStyleMs: round2(Math.max(0, after.recalcStyleMs - before.recalcStyleMs)),
    taskMs: round2(Math.max(0, after.taskMs - before.taskMs)),
    v8CompileMs: round2(Math.max(0, after.v8CompileMs - before.v8CompileMs)),
    layoutCount: Math.max(0, after.layoutCount - before.layoutCount),
    recalcStyleCount: Math.max(0, after.recalcStyleCount - before.recalcStyleCount),
    jsHeapUsedDeltaMB: round2(after.jsHeapUsedMB - before.jsHeapUsedMB),
    domNodesDelta: after.domNodes - before.domNodes,
    jsEventListenersDelta: after.jsEventListeners - before.jsEventListeners,
  };
}

/**
 * Inject passive PerformanceObservers before navigation so long tasks,
 * paint entries, and boot-shell removal timestamp are captured cleanly.
 */
export async function installPageTelemetry(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as {
      __echoBench?: {
        longTasks: Array<{ startTime: number; duration: number }>;
        lcpMs: number | null;
        bootShellRemovedMs: number | null;
      };
    };
    const state = {
      longTasks: [] as Array<{ startTime: number; duration: number }>,
      lcpMs: null as number | null,
      bootShellRemovedMs: null as number | null,
    };
    win.__echoBench = state;
    try {
      const longTaskObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({ startTime: entry.startTime, duration: entry.duration });
          if (state.longTasks.length > 2000) state.longTasks.shift();
        }
      });
      longTaskObs.observe({ type: "longtask", buffered: true });
    } catch {
      // ignore if unsupported
    }
    try {
      const lcpObs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) state.lcpMs = last.startTime;
      });
      lcpObs.observe({ type: "largest-contentful-paint", buffered: true });
    } catch {
      // ignore
    }
    const watchBootShell = () => {
      const root = document.getElementById("root");
      if (!root) {
        requestAnimationFrame(watchBootShell);
        return;
      }
      if (!document.getElementById("boot-shell")) {
        state.bootShellRemovedMs = performance.now();
        return;
      }
      const mo = new MutationObserver(() => {
        if (!document.getElementById("boot-shell")) {
          state.bootShellRemovedMs = performance.now();
          mo.disconnect();
        }
      });
      mo.observe(root, { childList: true, subtree: true });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", watchBootShell, { once: true });
    } else {
      watchBootShell();
    }
  });
}

export interface LongTaskSummary {
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
}

export async function readLongTasksSince(page: Page, sinceMs: number): Promise<LongTaskSummary> {
  const raw = await page.evaluate((minStart) => {
    const win = window as unknown as {
      __echoBench?: { longTasks: Array<{ startTime: number; duration: number }> };
    };
    const items = (win.__echoBench?.longTasks ?? []).filter((t) => t.startTime >= minStart);
    let total = 0;
    let max = 0;
    for (const item of items) {
      total += item.duration;
      if (item.duration > max) max = item.duration;
    }
    return { count: items.length, totalMs: total, maxMs: max };
  }, sinceMs);
  return {
    count: raw.count,
    totalMs: round2(raw.totalMs),
    maxMs: round2(raw.maxMs),
  };
}

export interface NavigationTelemetry {
  readonly ttfbMs: number;
  readonly domInteractiveMs: number;
  readonly domContentLoadedMs: number;
  readonly loadEventEndMs: number;
  readonly firstPaintMs: number | null;
  readonly firstContentfulPaintMs: number | null;
  readonly lcpMs: number | null;
  readonly bootShellRemovedMs: number | null;
  readonly totalResourceCount: number;
  readonly totalTransferredKB: number;
  readonly totalDecodedKB: number;
  readonly jsCount: number;
  readonly jsTransferredKB: number;
  readonly jsDecodedKB: number;
  readonly cssCount: number;
  readonly cssDecodedKB: number;
  readonly apiCount: number;
  readonly largestLoadedJs: ReadonlyArray<{
    readonly name: string;
    readonly decodedKB: number;
    readonly transferKB: number;
    readonly durationMs: number;
  }>;
  readonly longTasks: LongTaskSummary;
}

export async function readNavigationTelemetry(page: Page): Promise<NavigationTelemetry> {
  const data = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    const paints = performance.getEntriesByType("paint");
    const fp = paints.find((p) => p.name === "first-paint")?.startTime ?? null;
    const fcp = paints.find((p) => p.name === "first-contentful-paint")?.startTime ?? null;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];

    let totalTransfer = nav?.transferSize ?? 0;
    let totalDecoded = nav?.decodedBodySize ?? 0;
    let jsCount = 0;
    let jsTransfer = 0;
    let jsDecoded = 0;
    let cssCount = 0;
    let cssDecoded = 0;
    let apiCount = 0;
    const jsList: Array<{ name: string; decoded: number; transfer: number; duration: number }> = [];

    for (const r of resources) {
      totalTransfer += r.transferSize;
      totalDecoded += r.decodedBodySize;
      let pathname = r.name;
      try {
        pathname = new URL(r.name).pathname;
      } catch {
        // keep raw name
      }
      if (pathname.endsWith(".js") || pathname.endsWith(".mjs") || r.initiatorType === "script") {
        jsCount += 1;
        jsTransfer += r.transferSize;
        jsDecoded += r.decodedBodySize;
        jsList.push({
          name: pathname.split("/").pop() ?? pathname,
          decoded: r.decodedBodySize,
          transfer: r.transferSize,
          duration: r.duration,
        });
      } else if (pathname.endsWith(".css")) {
        cssCount += 1;
        cssDecoded += r.decodedBodySize;
      } else if (pathname.startsWith("/api/")) {
        apiCount += 1;
      }
    }
    jsList.sort((a, b) => b.decoded - a.decoded);

    const bench = (
      window as unknown as {
        __echoBench?: {
          longTasks: Array<{ startTime: number; duration: number }>;
          lcpMs: number | null;
          bootShellRemovedMs: number | null;
        };
      }
    ).__echoBench;
    const tasks = bench?.longTasks ?? [];
    let ltTotal = 0;
    let ltMax = 0;
    for (const task of tasks) {
      ltTotal += task.duration;
      if (task.duration > ltMax) ltMax = task.duration;
    }

    return {
      ttfbMs: nav ? nav.responseStart - nav.requestStart : 0,
      domInteractiveMs: nav?.domInteractive ?? 0,
      domContentLoadedMs: nav?.domContentLoadedEventEnd ?? 0,
      loadEventEndMs: nav?.loadEventEnd ?? 0,
      firstPaintMs: fp,
      firstContentfulPaintMs: fcp,
      lcpMs: bench?.lcpMs ?? null,
      bootShellRemovedMs: bench?.bootShellRemovedMs ?? null,
      totalResourceCount: resources.length,
      totalTransferredKB: totalTransfer / 1024,
      totalDecodedKB: totalDecoded / 1024,
      jsCount,
      jsTransferredKB: jsTransfer / 1024,
      jsDecodedKB: jsDecoded / 1024,
      cssCount,
      cssDecodedKB: cssDecoded / 1024,
      apiCount,
      largestLoadedJs: jsList.slice(0, 10),
      longTasks: { count: tasks.length, totalMs: ltTotal, maxMs: ltMax },
    };
  });

  return {
    ttfbMs: round2(data.ttfbMs),
    domInteractiveMs: round2(data.domInteractiveMs),
    domContentLoadedMs: round2(data.domContentLoadedMs),
    loadEventEndMs: round2(data.loadEventEndMs),
    firstPaintMs: data.firstPaintMs === null ? null : round2(data.firstPaintMs),
    firstContentfulPaintMs:
      data.firstContentfulPaintMs === null ? null : round2(data.firstContentfulPaintMs),
    lcpMs: data.lcpMs === null ? null : round2(data.lcpMs),
    bootShellRemovedMs: data.bootShellRemovedMs === null ? null : round2(data.bootShellRemovedMs),
    totalResourceCount: data.totalResourceCount,
    totalTransferredKB: round2(data.totalTransferredKB),
    totalDecodedKB: round2(data.totalDecodedKB),
    jsCount: data.jsCount,
    jsTransferredKB: round2(data.jsTransferredKB),
    jsDecodedKB: round2(data.jsDecodedKB),
    cssCount: data.cssCount,
    cssDecodedKB: round2(data.cssDecodedKB),
    apiCount: data.apiCount,
    largestLoadedJs: data.largestLoadedJs.map((item) => ({
      name: item.name,
      decodedKB: round2(item.decoded / 1024),
      transferKB: round2(item.transfer / 1024),
      durationMs: round2(item.duration),
    })),
    longTasks: {
      count: data.longTasks.count,
      totalMs: round2(data.longTasks.totalMs),
      maxMs: round2(data.longTasks.maxMs),
    },
  };
}

export interface FrameWindowResult {
  readonly durationMs: number;
  readonly frameCount: number;
  readonly fps: number;
  readonly documentHidden: boolean;
  readonly frameTimeMs: NumericSummary;
  readonly droppedOver16_7ms: number;
  readonly jankOver33_3ms: number;
  readonly freezeOver50ms: number;
}

export async function measureFrameWindow(
  page: Page,
  durationMs: number,
): Promise<FrameWindowResult> {
  const result = await page.evaluate(
    (targetMs) =>
      new Promise<{ elapsedMs: number; deltas: number[]; hidden: boolean }>((resolve) => {
        const deltas: number[] = [];
        const wallStart = performance.now();
        let start = 0;
        let prev = 0;
        let rafId = 0;
        let done = false;
        const finish = (elapsedMs: number) => {
          if (done) return;
          done = true;
          if (rafId) cancelAnimationFrame(rafId);
          clearTimeout(fallback);
          resolve({ elapsedMs, deltas, hidden: document.hidden });
        };
        const fallback = setTimeout(() => finish(performance.now() - wallStart), targetMs + 120);
        const step = (ts: number) => {
          if (done) return;
          if (start === 0) {
            start = ts;
            prev = ts;
          } else {
            deltas.push(ts - prev);
            prev = ts;
          }
          if (ts - start >= targetMs) {
            finish(ts - start);
          } else {
            rafId = requestAnimationFrame(step);
          }
        };
        rafId = requestAnimationFrame(step);
      }),
    durationMs,
  );
  const summary = summarizeNumbers(result.deltas);
  const droppedOver16_7ms = result.deltas.filter((d) => d > 16.7).length;
  const jankOver33_3ms = result.deltas.filter((d) => d > 33.3).length;
  const freezeOver50ms = result.deltas.filter((d) => d > 50).length;
  const fps = result.elapsedMs > 0 ? round2((result.deltas.length / result.elapsedMs) * 1000) : 0;
  return {
    durationMs: round2(result.elapsedMs),
    frameCount: result.deltas.length,
    fps,
    documentHidden: result.hidden,
    frameTimeMs: summary,
    droppedOver16_7ms,
    jankOver33_3ms,
    freezeOver50ms,
  };
}

export async function waitTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        if (document.hidden) {
          setTimeout(() => setTimeout(resolve, 0), 0);
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 150);
        requestAnimationFrame(() => requestAnimationFrame(done));
      }),
  );
}
