/**
 * Shared measurement, CDP telemetry, statistical summary, bundle inventory,
 * and process-tree resource helpers for Echo beta performance benchmarks.
 * Strictly read-only against the application and built artifacts.
 */
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import type {
  CDPSession,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

export interface NumericSummary {
  readonly count: number;
  readonly min: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
  readonly samples: readonly number[];
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const clamped = Math.max(0, Math.min(1, p));
  const index = clamped * (sorted.length - 1);
  const low = Math.floor(index);
  const high = Math.ceil(index);
  if (low === high) return sorted[low]!;
  const weight = index - low;
  return sorted[low]! * (1 - weight) + sorted[high]! * weight;
}

export function summarizeNumbers(rawSamples: readonly number[]): NumericSummary {
  const samples = rawSamples.filter((n) => Number.isFinite(n)).map(round2);
  if (samples.length === 0) {
    return { count: 0, min: 0, median: 0, p95: 0, max: 0, mean: 0, samples: [] };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    min: round2(sorted[0]!),
    median: round2(percentile(sorted, 0.5)),
    p95: round2(percentile(sorted, 0.95)),
    max: round2(sorted[sorted.length - 1]!),
    mean: round2(sum / sorted.length),
    samples,
  };
}

export interface HardwareMetadata {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly osRelease: string;
  readonly osVersion: string;
  readonly cpuModel: string;
  readonly cpuLogicalCores: number;
  readonly cpuSpeedMHz: number;
  readonly totalMemoryGB: number;
  readonly freeMemoryGB: number;
  readonly nodeVersion: string;
  readonly nodeExecPath: string;
}

export function collectHardwareMetadata(): HardwareMetadata {
  const cpus = Os.cpus();
  const primary = cpus[0];
  return {
    platform: process.platform,
    arch: process.arch,
    osRelease: Os.release(),
    osVersion: typeof Os.version === "function" ? Os.version() : Os.release(),
    cpuModel: primary?.model?.trim() ?? "unknown",
    cpuLogicalCores: cpus.length,
    cpuSpeedMHz: primary?.speed ?? 0,
    totalMemoryGB: round2(Os.totalmem() / 1024 ** 3),
    freeMemoryGB: round2(Os.freemem() / 1024 ** 3),
    nodeVersion: process.version,
    nodeExecPath: process.execPath,
  };
}

function safeGit(repoRoot: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export interface ArtifactStamp {
  readonly path: string;
  readonly exists: boolean;
  readonly sizeBytes: number;
  readonly mtimeIso: string | null;
}

function stampFile(repoRoot: string, relPath: string): ArtifactStamp {
  const abs = Path.resolve(repoRoot, relPath);
  try {
    const stat = Fs.statSync(abs);
    return {
      path: relPath,
      exists: true,
      sizeBytes: stat.size,
      mtimeIso: stat.mtime.toISOString(),
    };
  } catch {
    return { path: relPath, exists: false, sizeBytes: 0, mtimeIso: null };
  }
}

export interface BuildMetadata {
  readonly appVersion: string;
  readonly gitBranch: string | null;
  readonly gitCommit: string | null;
  readonly gitDirtyFiles: number | null;
  readonly artifacts: ReadonlyArray<ArtifactStamp>;
}

export function collectBuildMetadata(repoRoot: string): BuildMetadata {
  let appVersion = "unknown";
  try {
    const pkg = JSON.parse(Fs.readFileSync(Path.join(repoRoot, "package.json"), "utf8")) as {
      version?: string;
    };
    if (pkg.version) appVersion = pkg.version;
  } catch {
    // ignore
  }
  const porcelain = safeGit(repoRoot, ["status", "--porcelain"]);
  const dirtyCount =
    porcelain === null ? null : porcelain.length === 0 ? 0 : porcelain.split(/\r?\n/u).length;
  return {
    appVersion,
    gitBranch: safeGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
    gitCommit: safeGit(repoRoot, ["rev-parse", "HEAD"]),
    gitDirtyFiles: dirtyCount,
    artifacts: [
      stampFile(repoRoot, ".build/t3code/apps/web/dist/index.html"),
      stampFile(repoRoot, ".build/t3code/apps/server/dist/client/index.html"),
      stampFile(repoRoot, ".build/t3code/apps/server/dist/bin.mjs"),
      stampFile(repoRoot, ".build/t3code/apps/desktop/dist-electron/main.cjs"),
      stampFile(repoRoot, ".build/t3code/apps/desktop/dist-electron/preload.cjs"),
    ],
  };
}

function walkFiles(dir: string, skipDirNames: ReadonlySet<string> = new Set()): string[] {
  if (!Fs.existsSync(dir)) return [];
  const results: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of Fs.readdirSync(current, { withFileTypes: true })) {
      const full = Path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirNames.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        results.push(full);
      }
    }
  }
  return results;
}

export interface BundleAssetSummary {
  readonly name: string;
  readonly sizeKB: number;
}

export interface ClientBundleInventory {
  readonly directory: string;
  readonly indexHtmlKB: number;
  readonly runtimeAssetCount: number;
  readonly runtimeTotalMB: number;
  readonly jsCount: number;
  readonly jsTotalMB: number;
  readonly cssCount: number;
  readonly cssTotalKB: number;
  readonly wasmCount: number;
  readonly wasmTotalKB: number;
  readonly fontCount: number;
  readonly fontTotalKB: number;
  readonly sourceMapCount: number;
  readonly sourceMapTotalMB: number;
  readonly entryScripts: readonly string[];
  readonly entryModulePreloads: readonly string[];
  readonly topJsChunks: readonly BundleAssetSummary[];
  readonly topCssChunks: readonly BundleAssetSummary[];
}

export function inventoryClientBundle(clientDir: string): ClientBundleInventory {
  const files = walkFiles(clientDir);
  let runtimeBytes = 0;
  let runtimeCount = 0;
  let jsBytes = 0;
  let jsCount = 0;
  let cssBytes = 0;
  let cssCount = 0;
  let wasmBytes = 0;
  let wasmCount = 0;
  let fontBytes = 0;
  let fontCount = 0;
  let mapBytes = 0;
  let mapCount = 0;
  const jsFiles: Array<{ name: string; size: number }> = [];
  const cssFiles: Array<{ name: string; size: number }> = [];

  for (const file of files) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(clientDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) {
      mapCount += 1;
      mapBytes += size;
      continue;
    }
    runtimeCount += 1;
    runtimeBytes += size;
    if (rel.endsWith(".js") || rel.endsWith(".mjs")) {
      jsCount += 1;
      jsBytes += size;
      jsFiles.push({ name: Path.basename(rel), size });
    } else if (rel.endsWith(".css")) {
      cssCount += 1;
      cssBytes += size;
      cssFiles.push({ name: Path.basename(rel), size });
    } else if (rel.endsWith(".wasm")) {
      wasmCount += 1;
      wasmBytes += size;
    } else if (/\.(?:woff2?|ttf|otf)$/iu.test(rel)) {
      fontCount += 1;
      fontBytes += size;
    }
  }

  let indexHtmlKB = 0;
  const entryScripts: string[] = [];
  const entryModulePreloads: string[] = [];
  const indexPath = Path.join(clientDir, "index.html");
  if (Fs.existsSync(indexPath)) {
    const html = Fs.readFileSync(indexPath, "utf8");
    indexHtmlKB = round2(Buffer.byteLength(html, "utf8") / 1024);
    for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/gu)) {
      entryScripts.push(match[1]!);
    }
    for (const match of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/gu)) {
      entryModulePreloads.push(match[1]!);
    }
  }

  jsFiles.sort((a, b) => b.size - a.size);
  cssFiles.sort((a, b) => b.size - a.size);

  return {
    directory: clientDir,
    indexHtmlKB,
    runtimeAssetCount: runtimeCount,
    runtimeTotalMB: round2(runtimeBytes / 1024 ** 2),
    jsCount,
    jsTotalMB: round2(jsBytes / 1024 ** 2),
    cssCount,
    cssTotalKB: round2(cssBytes / 1024),
    wasmCount,
    wasmTotalKB: round2(wasmBytes / 1024),
    fontCount,
    fontTotalKB: round2(fontBytes / 1024),
    sourceMapCount: mapCount,
    sourceMapTotalMB: round2(mapBytes / 1024 ** 2),
    entryScripts,
    entryModulePreloads,
    topJsChunks: jsFiles.slice(0, 15).map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
    topCssChunks: cssFiles
      .slice(0, 8)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
  };
}

export interface DesktopBundleInventory {
  readonly distElectronTotalMB: number;
  readonly distElectronSourceMapsMB: number;
  readonly serverDistTotalMB: number;
  readonly distElectronFiles: readonly BundleAssetSummary[];
  readonly serverDistTopFiles: readonly BundleAssetSummary[];
}

export function inventoryDesktopBundle(
  distElectronDir: string,
  serverDistDir: string,
): DesktopBundleInventory {
  const electronFiles = walkFiles(distElectronDir);
  let electronRuntime = 0;
  let electronMaps = 0;
  const electronList: Array<{ name: string; size: number }> = [];
  for (const file of electronFiles) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(distElectronDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) {
      electronMaps += size;
    } else {
      electronRuntime += size;
      electronList.push({ name: rel, size });
    }
  }
  electronList.sort((a, b) => b.size - a.size);

  const serverFiles = walkFiles(serverDistDir, new Set(["client"]));
  let serverRuntime = 0;
  const serverList: Array<{ name: string; size: number }> = [];
  for (const file of serverFiles) {
    const size = Fs.statSync(file).size;
    const rel = Path.relative(serverDistDir, file).replaceAll("\\", "/");
    if (rel.endsWith(".map")) continue;
    serverRuntime += size;
    serverList.push({ name: rel, size });
  }
  serverList.sort((a, b) => b.size - a.size);

  return {
    distElectronTotalMB: round2(electronRuntime / 1024 ** 2),
    distElectronSourceMapsMB: round2(electronMaps / 1024 ** 2),
    serverDistTotalMB: round2(serverRuntime / 1024 ** 2),
    distElectronFiles: electronList
      .slice(0, 15)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
    serverDistTopFiles: serverList
      .slice(0, 15)
      .map((f) => ({ name: f.name, sizeKB: round2(f.size / 1024) })),
  };
}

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

export interface ProcessNodeSample {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly role: string;
  readonly workingSetMB: number;
  readonly privateMB: number;
  readonly cpuSeconds: number;
}

export interface ProcessTreeSample {
  readonly rootPid: number;
  readonly processCount: number;
  readonly totalWorkingSetMB: number;
  readonly totalPrivateMB: number;
  readonly totalCpuSeconds: number;
  readonly byRole: Readonly<
    Record<string, { count: number; workingSetMB: number; privateMB: number; cpuSeconds: number }>
  >;
  readonly processes: readonly ProcessNodeSample[];
}

function classifyProcessRole(name: string, cmdLine: string, isRoot: boolean): string {
  const lower = cmdLine.toLowerCase();
  if (lower.includes("fixture-child.ts")) return "fixture-server";
  if (lower.includes("apps\\server\\dist\\bin.mjs") || lower.includes("apps/server/dist/bin.mjs")) {
    return "local-backend-server";
  }
  const typeMatch = /--type=([a-z0-9-]+)/iu.exec(cmdLine);
  if (typeMatch) return `chromium-${typeMatch[1]!.toLowerCase()}`;
  if (isRoot) return "root";
  if (name.toLowerCase().includes("electron")) return "electron-helper";
  if (name.toLowerCase().includes("node")) return "node-child";
  return "other";
}

/**
 * Check which specific previously-captured PIDs (strictly owned by our benchmark
 * process tree) are still alive using signal 0.
 */
export function alivePidsFrom(pids: readonly number[]): number[] {
  const alive: number[] = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
      alive.push(pid);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM") alive.push(pid);
    }
  }
  return alive;
}

/**
 * Sample OS memory/CPU strictly for `rootPid` and its descendant process tree.
 * Never inspects or reports unrelated processes on the host machine.
 */
export function sampleProcessTree(rootPid: number): ProcessTreeSample {
  const empty: ProcessTreeSample = {
    rootPid,
    processCount: 0,
    totalWorkingSetMB: 0,
    totalPrivateMB: 0,
    totalCpuSeconds: 0,
    byRole: {},
    processes: [],
  };
  if (!Number.isInteger(rootPid) || rootPid <= 0) return empty;

  let rawNodes: Array<{
    pid: number;
    parentPid: number;
    name: string;
    cmd: string;
    wsBytes: number;
    privBytes: number;
    cpuSec: number;
  }> = [];

  try {
    if (process.platform === "win32") {
      const psScript = [
        `$root = ${rootPid};`,
        `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, WorkingSetSize, PrivatePageCount, KernelModeTime, UserModeTime;`,
        `$byParent = @{};`,
        `foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $byParent.ContainsKey($k)) { $byParent[$k] = [System.Collections.Generic.List[object]]::new() }; $byParent[$k].Add($p) }`,
        `$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }`,
        `$seen = [System.Collections.Generic.HashSet[int]]::new();`,
        `$queue = [System.Collections.Generic.Queue[int]]::new();`,
        `$out = [System.Collections.Generic.List[object]]::new();`,
        `if ($byId.ContainsKey($root)) { $queue.Enqueue($root); [void]$seen.Add($root) }`,
        `while ($queue.Count -gt 0) {`,
        `  $cur = $queue.Dequeue(); $p = $byId[$cur];`,
        `  $out.Add([pscustomobject]@{ pid = [int]$p.ProcessId; parentPid = [int]$p.ParentProcessId; name = [string]$p.Name; cmd = [string]$p.CommandLine; wsBytes = [double]$p.WorkingSetSize; privBytes = [double]$p.PrivatePageCount; cpuSec = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 10000000.0 });`,
        `  if ($byParent.ContainsKey($cur)) { foreach ($c in $byParent[$cur]) { $cid = [int]$c.ProcessId; if ($seen.Add($cid)) { $queue.Enqueue($cid) } } }`,
        `}`,
        `ConvertTo-Json -InputObject @($out) -Compress -Depth 3`,
      ].join(" ");
      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", psScript],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 15_000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (output) {
        const parsed = JSON.parse(output) as unknown;
        rawNodes = Array.isArray(parsed) ? parsed : [parsed as (typeof rawNodes)[number]];
      }
    } else {
      const output = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm=,args="], {
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const byId = new Map<
        number,
        { pid: number; parentPid: number; rssKB: number; name: string; cmd: string }
      >();
      const byParent = new Map<number, number[]>();
      for (const line of output.split(/\r?\n/u)) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/u.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const parentPid = Number(match[2]);
        const rssKB = Number(match[3]);
        const name = match[4]!;
        const cmd = match[5] ?? "";
        byId.set(pid, { pid, parentPid, rssKB, name, cmd });
        const list = byParent.get(parentPid) ?? [];
        list.push(pid);
        byParent.set(parentPid, list);
      }
      const seen = new Set<number>();
      const queue: number[] = [];
      if (byId.has(rootPid)) {
        queue.push(rootPid);
        seen.add(rootPid);
      }
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const node = byId.get(cur)!;
        rawNodes.push({
          pid: node.pid,
          parentPid: node.parentPid,
          name: node.name,
          cmd: node.cmd,
          wsBytes: node.rssKB * 1024,
          privBytes: node.rssKB * 1024,
          cpuSec: 0,
        });
        for (const childPid of byParent.get(cur) ?? []) {
          if (!seen.has(childPid)) {
            seen.add(childPid);
            queue.push(childPid);
          }
        }
      }
    }
  } catch {
    return empty;
  }

  const processes: ProcessNodeSample[] = rawNodes.map((n) => ({
    pid: n.pid,
    parentPid: n.parentPid,
    name: n.name,
    role: classifyProcessRole(n.name, n.cmd, n.pid === rootPid),
    workingSetMB: round2(n.wsBytes / 1024 ** 2),
    privateMB: round2(n.privBytes / 1024 ** 2),
    cpuSeconds: round2(n.cpuSec),
  }));

  const byRole: Record<
    string,
    { count: number; workingSetMB: number; privateMB: number; cpuSeconds: number }
  > = {};
  let totalWS = 0;
  let totalPriv = 0;
  let totalCpu = 0;
  for (const proc of processes) {
    totalWS += proc.workingSetMB;
    totalPriv += proc.privateMB;
    totalCpu += proc.cpuSeconds;
    const bucket = byRole[proc.role] ?? { count: 0, workingSetMB: 0, privateMB: 0, cpuSeconds: 0 };
    bucket.count += 1;
    bucket.workingSetMB = round2(bucket.workingSetMB + proc.workingSetMB);
    bucket.privateMB = round2(bucket.privateMB + proc.privateMB);
    bucket.cpuSeconds = round2(bucket.cpuSeconds + proc.cpuSeconds);
    byRole[proc.role] = bucket;
  }

  return {
    rootPid,
    processCount: processes.length,
    totalWorkingSetMB: round2(totalWS),
    totalPrivateMB: round2(totalPriv),
    totalCpuSeconds: round2(totalCpu),
    byRole,
    processes,
  };
}
