/**
 * Production-build Electron Desktop performance benchmark for Echo beta.
 * Launches the built `.build/t3code/apps/desktop/dist-electron/main.cjs` bundle
 * with disposable private temp profiles and `offlineEnvironment` isolation,
 * modeled directly on `scripts/test-desktop-workspaces.ts`.
 *
 * Usage:
 *   node scripts/performance/desktop-bench.ts [--out .build/beta-desktop-before.json]
 *     [--switch-iterations 8] [--restart-runs 3] [--idle-seconds 5] [--gpu off]
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type {
  ElectronApplication,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { DesktopBridge } from "../../.build/t3code/packages/contracts/src/ipc.ts";
import { sanitizeConsoleText, sanitizeDiagnosticUrl } from "./diagnostics.ts";
import { offlineEnvironment } from "../offline-environment.ts";
import {
  alivePidsFrom,
  collectBuildMetadata,
  collectHardwareMetadata,
  createCdpProbe,
  diffCdpMetrics,
  installPageTelemetry,
  inventoryDesktopBundle,
  measureFrameWindow,
  readLongTasksSince,
  readNavigationTelemetry,
  round2,
  sampleProcessTree,
  summarizeNumbers,
  waitTwoFrames,
  type CdpProbe,
  type ProcessTreeSample,
} from "./client-metrics.ts";

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

const repoRoot = Path.resolve(import.meta.dirname, "../..");
const desktopDir = Path.join(repoRoot, ".build/t3code/apps/desktop");
const distElectronDir = Path.join(desktopDir, "dist-electron");
const serverDistDir = Path.join(repoRoot, ".build/t3code/apps/server/dist");
const require = createRequire(Path.join(desktopDir, "package.json"));
const { _electron } = require("playwright-core");

for (const file of [
  "dist-electron/main.cjs",
  "../server/dist/bin.mjs",
  "../server/dist/client/index.html",
]) {
  assert(Fs.existsSync(Path.resolve(desktopDir, file)), "Missing built desktop fixture: " + file);
}

const { values: cli } = parseArgs({
  options: {
    out: { type: "string", default: ".build/beta-desktop-before.json" },
    "switch-iterations": { type: "string", default: "8" },
    "restart-runs": { type: "string", default: "3" },
    "idle-seconds": { type: "string", default: "5" },
    gpu: { type: "string", default: "off" },
  },
});

const outPath = Path.resolve(repoRoot, cli.out!);
const switchIterations = Math.max(4, Math.min(24, Number(cli["switch-iterations"]) || 8));
const restartRuns = Math.max(1, Math.min(6, Number(cli["restart-runs"]) || 3));
const idleSeconds = Math.max(2, Math.min(15, Number(cli["idle-seconds"]) || 5));
const gpuEnabled = cli.gpu === "on";

const temp = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-perf-desktop-"));
const env = offlineEnvironment(temp);
if (process.platform === "linux") {
  for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
}

const pageErrors: string[] = [];
const consoleErrors: string[] = [];
const externalRequests: string[] = [];

interface Http5xxBucket {
  readonly method: string;
  readonly status: number;
  readonly url: string;
  count: number;
}
interface Console5xxBucket {
  readonly status: number;
  readonly url: string;
  count: number;
}
let http5xxCount = 0;
const http5xxByKey = new Map<string, Http5xxBucket>();
const console5xxByKey = new Map<string, Console5xxBucket>();

function recordHttp5xx(method: string, status: number, rawUrl: string): void {
  const url = sanitizeDiagnosticUrl(rawUrl);
  http5xxCount += 1;
  const key = `${method} ${status} ${url}`;
  const bucket = http5xxByKey.get(key);
  if (bucket) bucket.count += 1;
  else http5xxByKey.set(key, { method, status, url, count: 1 });
}

function recordConsoleError(rawText: string, rawLocationUrl: string): void {
  const text = sanitizeConsoleText(rawText);
  const url = rawLocationUrl ? sanitizeDiagnosticUrl(rawLocationUrl) : null;
  consoleErrors.push(url ? `${text} [${url}]` : text);
  const statusMatch = /\bstatus of (5\d\d)\b/u.exec(text);
  if (statusMatch || (url !== null && /\b5\d\d\b/u.test(text))) {
    const status = statusMatch ? Number(statusMatch[1]) : 500;
    const targetUrl = url ?? "<unknown-url>";
    const key = `${status} ${targetUrl}`;
    const bucket = console5xxByKey.get(key);
    if (bucket) bucket.count += 1;
    else console5xxByKey.set(key, { status, url: targetUrl, count: 1 });
  }
}

function checkDesktopUrlAllowed(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl);
    if (["echo:", "data:", "blob:", "devtools:", "about:", "file:"].includes(parsed.protocol)) {
      return;
    }
    if (
      ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol) &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1")
    ) {
      return;
    }
    externalRequests.push(sanitizeDiagnosticUrl(rawUrl));
  } catch {
    // ignore unparseable pseudo-urls
  }
}

interface ElectronAppMetricsSummary {
  readonly processCount: number;
  readonly totalWorkingSetMB: number;
  readonly totalPrivateMB: number;
  readonly totalCpuPct: number;
  readonly mainNodeMemoryMB: {
    readonly rssMB: number;
    readonly heapUsedMB: number;
    readonly heapTotalMB: number;
    readonly externalMB: number;
  };
  readonly byType: Readonly<
    Record<string, { count: number; workingSetMB: number; privateMB: number; cpuPct: number }>
  >;
}

async function sampleElectronMetrics(app: ElectronApplication): Promise<ElectronAppMetricsSummary> {
  const raw = await app.evaluate(({ app: electronApp }) => {
    const metrics = electronApp.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      cpuPct: m.cpu.percentCPUUsage,
      workingSetKB: m.memory.workingSetSize,
      privateKB: m.memory.privateBytes ?? 0,
    }));
    const mem = process.memoryUsage();
    return {
      metrics,
      nodeMem: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        external: mem.external,
      },
    };
  });

  const byType: Record<
    string,
    { count: number; workingSetMB: number; privateMB: number; cpuPct: number }
  > = {};
  let totalWS = 0;
  let totalPriv = 0;
  let totalCpu = 0;
  for (const m of raw.metrics) {
    const wsMB = m.workingSetKB / 1024;
    const privMB = m.privateKB / 1024;
    totalWS += wsMB;
    totalPriv += privMB;
    totalCpu += m.cpuPct;
    const bucket = byType[m.type] ?? { count: 0, workingSetMB: 0, privateMB: 0, cpuPct: 0 };
    bucket.count += 1;
    bucket.workingSetMB = round2(bucket.workingSetMB + wsMB);
    bucket.privateMB = round2(bucket.privateMB + privMB);
    bucket.cpuPct = round2(bucket.cpuPct + m.cpuPct);
    byType[m.type] = bucket;
  }

  return {
    processCount: raw.metrics.length,
    totalWorkingSetMB: round2(totalWS),
    totalPrivateMB: round2(totalPriv),
    totalCpuPct: round2(totalCpu),
    mainNodeMemoryMB: {
      rssMB: round2(raw.nodeMem.rss / 1024 ** 2),
      heapUsedMB: round2(raw.nodeMem.heapUsed / 1024 ** 2),
      heapTotalMB: round2(raw.nodeMem.heapTotal / 1024 ** 2),
      externalMB: round2(raw.nodeMem.external / 1024 ** 2),
    },
    byType,
  };
}

interface LaunchedDesktop {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly cdp: CdpProbe;
  readonly rootPid: number;
  readonly launchStartMs: number;
  readonly launchToWindowMs: number;
  readonly launchToDomContentLoadedMs: number;
  readonly electronVersion: string;
}

async function launchDesktop(): Promise<LaunchedDesktop> {
  const t0 = performance.now();
  const args = [
    "--user-data-dir=" + Path.join(temp, "electron"),
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-background-networking",
    ...(gpuEnabled ? [] : ["--disable-gpu"]),
    "dist-electron/main.cjs",
  ];
  const app = (await _electron.launch({
    executablePath: require("electron"),
    cwd: desktopDir,
    env: { ...env, T3CODE_DISABLE_AUTO_UPDATE: "1", ELECTRON_NO_ATTACH_CONSOLE: "1" },
    args,
    timeout: 45_000,
  })) as ElectronApplication;

  const page = await app.firstWindow({ timeout: 45_000 });
  const launchToWindowMs = round2(performance.now() - t0);
  page.setDefaultTimeout(45_000);
  page.context().on("request", (req) => checkDesktopUrlAllowed(req.url()));
  page.context().on("response", (res) => {
    if (res.status() >= 500) {
      recordHttp5xx(res.request().method(), res.status(), res.url());
    }
  });
  page.on("websocket", (ws) => checkDesktopUrlAllowed(ws.url()));
  page.on("pageerror", (error) => pageErrors.push(sanitizeConsoleText(error.message)));
  page.on("console", (msg) => {
    if (msg.type() === "error") recordConsoleError(msg.text(), msg.location().url);
  });

  const info = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      // Keep the window invisible & off-screen rather than win.hide(), because
      // win.hide() pauses Chromium's BeginFrame/RAF compositor on Windows.
      try {
        win.setSkipTaskbar(true);
      } catch {
        // unsupported on some platforms
      }
      try {
        win.setOpacity(0);
      } catch {
        // unsupported on some platforms
      }
      win.setBounds({ x: -32000, y: -32000, width: 1440, height: 900 });
      win.webContents.setBackgroundThrottling(false);
    }
    return {
      userData: electronApp.getPath("userData"),
      electronVersion: process.versions.electron ?? "unknown",
    };
  });
  const subdir = Path.relative(Fs.realpathSync(temp), Fs.realpathSync(info.userData));
  assert(
    subdir && !subdir.startsWith("..") && !Path.isAbsolute(subdir),
    "Unexpected Electron profile",
  );

  await page.waitForLoadState("domcontentloaded");
  const launchToDomContentLoadedMs = round2(performance.now() - t0);
  await installPageTelemetry(page);
  const cdp = await createCdpProbe(page);

  return {
    app,
    page,
    cdp,
    rootPid: app.process().pid ?? 0,
    launchStartMs: t0,
    launchToWindowMs,
    launchToDomContentLoadedMs,
    electronVersion: info.electronVersion,
  };
}

async function closeDesktopAndVerifyClean(
  app: ElectronApplication,
  cdp: CdpProbe | undefined,
  rootPid: number,
): Promise<{
  shutdownMs: number;
  aliveImmediatelyAfterClose: number;
  teardownTailMs: number;
  remainingProcessCount: number;
}> {
  // Capture all descendant PIDs BEFORE closing so we detect lingering/orphaned
  // child backend servers even after the root Electron PID exits.
  const trackedPids = sampleProcessTree(rootPid).processes.map((p) => p.pid);
  if (!trackedPids.includes(rootPid) && rootPid > 0) trackedPids.push(rootPid);

  await cdp?.dispose().catch(() => undefined);
  const t0 = performance.now();
  await app.close();
  const shutdownMs = round2(performance.now() - t0);

  const immediateAlive = alivePidsFrom(trackedPids);
  const tailStart = performance.now();
  let remaining = immediateAlive;
  const deadline = Date.now() + 5000;
  while (remaining.length > 0 && Date.now() < deadline) {
    await delay(100);
    remaining = alivePidsFrom(trackedPids);
  }
  const teardownTailMs = immediateAlive.length > 0 ? round2(performance.now() - tailStart) : 0;

  return {
    shutdownMs,
    aliveImmediatelyAfterClose: immediateAlive.length,
    teardownTailMs,
    remainingProcessCount: remaining.length,
  };
}

const hosts = (page: Page) => page.evaluate(() => window.desktopBridge!.getEchoHosts!().hosts);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page) => page.locator("[data-echo-corner-menu]:visible").first();
const launcher = (page: Page) => page.locator("[data-echo-floating-composer-trigger]:visible");
const conversationEditor =
  '[data-echo-orchestrator-chat] [contenteditable="true"], [data-echo-orchestrator-draft] textarea';

type Route = "/echo" | "/echo/orbit";

async function expectRoute(page: Page, path: Route) {
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === path);
  if (path === "/echo/orbit") {
    await page
      .locator("[data-orbit-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.locator("[data-orbit-topbar]:visible").waitFor();
    await page.locator("[data-orbit-canvas]").waitFor();
  } else {
    await page
      .locator("[data-board-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.getByRole("navigation", { name: "Board path" }).waitFor();
    await page.locator("[data-board-grid], [data-board-scroll]").first().waitFor();
  }
}

async function expectSelected(page: Page, id: string) {
  await page.waitForFunction((expected) => {
    const profile = JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}");
    return (
      profile.selected === expected && profile.setup === null && !location.hash.includes("welcome")
    );
  }, id);
  try {
    await menu(page).waitFor();
  } catch (err) {
    const diag = await page
      .evaluate(() => ({
        url: location.href,
        text: document.body.innerText.slice(0, 300),
      }))
      .catch(() => null);
    throw new Error(
      `expectSelected(${id}) failed waiting for corner menu: ${JSON.stringify(diag)}`,
      { cause: err },
    );
  }
}

async function expectDraft(page: Page, draft: string) {
  await page.waitForFunction(
    ({ selector, expected }) => {
      const editor = document.activeElement;
      if (
        !(editor instanceof HTMLElement) ||
        !editor.matches(selector) ||
        !editor.getClientRects().length
      ) {
        return false;
      }
      return (
        (editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText.trim()) ===
        expected
      );
    },
    { selector: conversationEditor, expected: draft },
  );
}

async function createWorkspaceViaUi(page: Page, name: string) {
  const t0 = performance.now();
  await page.getByLabel("Workspace name").fill(name);
  await button(page, "Create workspace").click();
  await button(page, "Continue without an agent").click();
  const host = (await hosts(page)).find((item) => item.name === name);
  assert(host && !host.primary && host.running && host.id === host.environmentId);
  await expectSelected(page, host.id);
  await expectRoute(page, "/echo");
  await waitTwoFrames(page);
  const createToReadyMs = round2(performance.now() - t0);
  return { host, createToReadyMs };
}

async function waitForDistinctBackends(page: Page, expectedIds: readonly string[]) {
  await page.waitForFunction(
    (count) => {
      const local = window.desktopBridge!.getLocalEnvironmentBootstraps();
      return (
        local.length === count &&
        local.every((h) => h.httpBaseUrl && h.bootstrapToken) &&
        new Set(local.map((h) => h.httpBaseUrl)).size === count
      );
    },
    expectedIds.length,
    { timeout: 45_000 },
  );
  const bootstraps = await page.evaluate(() =>
    window.desktopBridge!.getLocalEnvironmentBootstraps().map((h) => ({
      id: h.id,
      url: h.httpBaseUrl!,
      token: h.bootstrapToken!,
    })),
  );
  assert.deepEqual(
    new Set(bootstraps.map((b) => b.id)),
    new Set(expectedIds.map((id) => "echo:" + id)),
  );
  for (const host of bootstraps) {
    const wellKnown = new URL("/.well-known/t3/environment", host.url);
    assert.equal(wellKnown.hostname, "127.0.0.1");
    const response = await fetch(wellKnown, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    assert(response.ok, `Backend health check failed for ${host.id}`);
    assert.equal(host.id, "echo:" + (await response.json()).environmentId);
  }
  return bootstraps;
}

/**
 * Seed realistic Spaces, Boards, and Goals directly into each local loopback backend
 * so workspace switching benchmarks populated Boards & Orbit canvases rather than empty states.
 */
async function seedLocalWorkspace(
  baseUrl: string,
  bootstrapToken: string,
  prefix: string,
): Promise<{ seeded: boolean; authMethod: string; spaces: number; goals: number; boards: number }> {
  const url = new URL(baseUrl);
  assert.equal(url.hostname, "127.0.0.1");
  let headers: Record<string, string> = { "content-type": "application/json" };
  let authMethod = "none";

  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential: bootstrapToken }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (tokenRes?.ok) {
    const tokenBody = (await tokenRes.json()) as { accessToken?: string; token?: string };
    const bearer = tokenBody.accessToken ?? tokenBody.token;
    if (bearer) {
      headers = { "content-type": "application/json", authorization: `Bearer ${bearer}` };
      authMethod = "oauth-token";
    }
  }
  if (authMethod === "none") {
    const sessionRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: bootstrapToken }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (sessionRes?.ok) {
      const cookies = sessionRes.headers
        .getSetCookie()
        .map((c) => c.split(";", 1)[0]!)
        .join("; ");
      headers = { "content-type": "application/json", cookie: cookies };
      authMethod = "browser-session";
    }
  }
  if (authMethod === "none") {
    headers = { "content-type": "application/json", authorization: `Bearer ${bootstrapToken}` };
    authMethod = "direct-bearer";
  }

  let seq = 0;
  const rpc = async <T = unknown>(method: string, payload: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        method,
        payload: { mutationId: `desktop_bench_${prefix}_${Date.now()}_${++seq}`, ...payload },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T };
    if (!res.ok || !body.ok) return null;
    return body.result as T;
  };

  const defs = [
    { name: `${prefix} Core`, color: "#3d7bff" },
    { name: `${prefix} Runtime`, color: "#2dd4bf" },
    { name: `${prefix} Platform`, color: "#a855f7" },
    { name: `${prefix} Quality`, color: "#f97316" },
  ];
  let spaces = 0;
  let goals = 0;
  let boards = 0;
  for (const def of defs) {
    const space = await rpc<{ id: string }>("echo.spaces.create", {
      name: def.name,
      color: def.color,
    });
    if (!space) return { seeded: false, authMethod, spaces, goals, boards };
    spaces += 1;
    await rpc("echo.boards.initialize", { spaceId: space.id, template: "default" });
    boards += 1;
    const goal = await rpc<{ id: string }>("echo.goals.create", {
      spaceId: space.id,
      title: `${def.name} beta readiness milestone`,
      closeMode: "all_checks",
      loopEnabled: false,
    });
    if (goal) {
      goals += 1;
      await rpc("echo.checks.create", {
        goalId: goal.id,
        text: `Verify ${def.name} performance budgets`,
        decider: "human",
      });
      await rpc("echo.checks.create", {
        goalId: goal.id,
        text: `Verify ${def.name} stability checks`,
        decider: "human",
      });
    }
  }
  await rpc("echo.boards.create", {
    spaceId: null,
    slug: "operations",
    title: "Operations",
  });
  boards += 1;
  return { seeded: true, authMethod, spaces, goals, boards };
}

function sampleIdleProcesses(rootPid: number) {
  let startMs = performance.now();
  const tree = sampleProcessTree(rootPid);
  const cpu = new Map<number, number>();
  if (process.platform === "win32") {
    for (const p of tree.processes) cpu.set(p.pid, p.cpuSeconds);
  } else if (tree.processCount) {
    // The shared Unix tree sampler only collects RSS. Query cumulative CPU for
    // these PIDs alone. Linux ps reports whole seconds, macOS includes fractions.
    const pids = tree.processes.map((p) => p.pid).join(",");
    startMs = performance.now();
    try {
      const output = execFileSync("ps", ["-p", pids, "-o", "pid=,time="], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of output.split("\n")) {
        const time = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/u.exec(line);
        if (!time) continue;
        const [, pid, days = "0", hours = "0", minutes, seconds] = time;
        const totalMinutes = (Number(days) * 24 + Number(hours)) * 60 + Number(minutes);
        cpu.set(Number(pid), totalMinutes * 60 + Number(seconds));
      }
    } catch {
      // Missing counters must remain distinguishable from measured zero CPU.
    }
  }
  // The synchronous OS query can take appreciable time. Estimate its sample
  // instant at the midpoint and use monotonic elapsed time between queries.
  return { tree, cpu, atMs: (startMs + performance.now()) / 2 };
}

type IdleProcesses = ReturnType<typeof sampleIdleProcesses>;

function idleCpuWindow(before: IdleProcesses, after: IdleProcesses) {
  if (!before.tree.processCount || !after.tree.processCount) return null;
  const wallMs = after.atMs - before.atMs;
  const usage = (seconds: number, measured: number) => ({
    cpuSecondsDelta: measured ? round2(seconds) : null,
    cpuCorePct: measured && wallMs > 0 ? round2((seconds * 100_000) / wallMs) : null,
  });
  const roles = new Set([...Object.keys(before.tree.byRole), ...Object.keys(after.tree.byRole)]);
  let totalSeconds = 0;
  let totalMeasured = 0;
  const byRole = Object.fromEntries(
    Array.from(roles, (role) => {
      const pids = (tree: ProcessTreeSample) =>
        new Set(tree.processes.filter((p) => p.role === role).map((p) => p.pid));
      const initial = pids(before.tree);
      const final = pids(after.tree);
      const stoppedPids = [...initial].filter((pid) => !final.has(pid));
      const startedPids: number[] = [];
      const measuredPids: number[] = [];
      const unavailablePids: number[] = [];
      let seconds = 0;
      for (const pid of final) {
        const start = before.cpu.get(pid);
        const end = after.cpu.get(pid);
        if (!initial.has(pid)) startedPids.push(pid);
        else if (start === undefined || end === undefined || end < start) unavailablePids.push(pid);
        else {
          measuredPids.push(pid);
          seconds += end - start;
        }
      }
      totalSeconds += seconds;
      totalMeasured += measuredPids.length;
      return [
        role,
        {
          ...usage(seconds, measuredPids.length),
          measuredPids,
          startedPids,
          stoppedPids,
          unavailablePids,
        },
      ] as const;
    }),
  );
  return { wallMs: round2(wallMs), ...usage(totalSeconds, totalMeasured), byRole };
}

function endpointRange(start: number, end: number) {
  return { min: Math.min(start, end), max: Math.max(start, end), delta: round2(end - start) };
}

async function sampleIdleWindow(
  app: ElectronApplication,
  page: Page,
  cdp: CdpProbe,
  rootPid: number,
  seconds: number,
) {
  const beforeCdp = await cdp.snapshotMetrics();
  const before = sampleIdleProcesses(rootPid);
  const beforeTree = before.tree;
  // Prime Electron CPU delta counters
  await sampleElectronMetrics(app);
  const frames = await measureFrameWindow(page, seconds * 1000);
  const afterElectron = await sampleElectronMetrics(app);
  const after = sampleIdleProcesses(rootPid);
  const afterTree = after.tree;
  const afterCdp = await cdp.snapshotMetrics();
  const cdpDelta = diffCdpMetrics(beforeCdp, afterCdp);
  const cpuSecDelta = Math.max(0, afterTree.totalCpuSeconds - beforeTree.totalCpuSeconds);

  return {
    windowSeconds: seconds,
    endpointRanges: {
      processCount: endpointRange(beforeTree.processCount, afterTree.processCount),
      workingSetMB: endpointRange(beforeTree.totalWorkingSetMB, afterTree.totalWorkingSetMB),
      privateMB: endpointRange(beforeTree.totalPrivateMB, afterTree.totalPrivateMB),
      jsHeapUsedMB: endpointRange(beforeCdp.jsHeapUsedMB, afterCdp.jsHeapUsedMB),
      domNodes: endpointRange(beforeCdp.domNodes, afterCdp.domNodes),
      jsEventListeners: endpointRange(beforeCdp.jsEventListeners, afterCdp.jsEventListeners),
    },
    renderer: {
      fps: frames.fps,
      frameTimeMs: frames.frameTimeMs,
      droppedOver16_7ms: frames.droppedOver16_7ms,
      scriptMsPerSec: round2(cdpDelta.scriptMs / seconds),
      layoutMsPerSec: round2(cdpDelta.layoutMs / seconds),
      recalcStyleMsPerSec: round2(cdpDelta.recalcStyleMs / seconds),
      taskMsPerSec: round2(cdpDelta.taskMs / seconds),
      jsHeapUsedMB: afterCdp.jsHeapUsedMB,
      domNodes: afterCdp.domNodes,
      jsEventListeners: afterCdp.jsEventListeners,
    },
    electronAppMetrics: afterElectron,
    osProcessTree: {
      processCount: afterTree.processCount,
      totalWorkingSetMB: afterTree.totalWorkingSetMB,
      totalPrivateMB: afterTree.totalPrivateMB,
      aggregateCpuSecondsDelta: round2(cpuSecDelta),
      aggregateCpuCorePct: round2((cpuSecDelta / seconds) * 100),
      byRole: afterTree.byRole,
      cpuWindow: idleCpuWindow(before, after),
    },
  };
}

let activeApp: ElectronApplication | undefined;
let activeCdp: CdpProbe | undefined;

const startedAt = new Date().toISOString();
const wallStart = performance.now();

try {
  const bundleInventory = inventoryDesktopBundle(distElectronDir, serverDistDir);

  // 1. Cold first-run startup (0 workspaces -> Welcome screen)
  console.log("[desktop-bench] 1/6 Measuring cold first-run Electron startup (0 workspaces)...");
  const coldLaunch = await launchDesktop();
  activeApp = coldLaunch.app;
  activeCdp = coldLaunch.cdp;
  let { app, page, cdp, rootPid } = coldLaunch;
  const electronVersion = coldLaunch.electronVersion;

  await button(page, "Create a workspace").waitFor();
  await waitTwoFrames(page);
  const coldWelcomeReadyMs = round2(performance.now() - coldLaunch.launchStartMs);
  const coldNav = await readNavigationTelemetry(page);
  const coldCdp = await cdp.snapshotMetrics();
  const coldElectronMem = await sampleElectronMetrics(app);
  const coldOsTree = sampleProcessTree(rootPid);

  const coldStartup = {
    launchToWindowMs: coldLaunch.launchToWindowMs,
    launchToDomContentLoadedMs: coldLaunch.launchToDomContentLoadedMs,
    launchToWelcomeInteractiveMs: coldWelcomeReadyMs,
    navigation: coldNav,
    rendererCdp: coldCdp,
    electronAppMetrics: coldElectronMem,
    osProcessTree: coldOsTree,
  };

  // 2. Provision Workspace 1 & Workspace 2 and measure resource scaling per local server
  console.log(
    "[desktop-bench] 2/6 Provisioning 2 local workspaces & measuring per-server memory scaling...",
  );
  await button(page, "Create a workspace").click();
  const firstCreated = await createWorkspaceViaUi(page, "Bench Workspace One");
  const first = firstCreated.host;
  await waitForDistinctBackends(page, [first.id]);
  const oneWorkspaceElectron = await sampleElectronMetrics(app);
  const oneWorkspaceTree = sampleProcessTree(rootPid);

  // Save an unsent draft in Workspace 1 and move Workspace 1 to Orbit
  const firstDraft = "Workspace one unsent planning draft";
  await launcher(page).click();
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator");
  await expectDraft(page, "");
  await page.keyboard.insertText(firstDraft);
  await expectDraft(page, firstDraft);
  await page.goBack();
  await expectRoute(page, "/echo");

  // Create Workspace 2
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Create workspace" }).click();
  const secondCreated = await createWorkspaceViaUi(page, "Bench Workspace Two");
  const second = secondCreated.host;
  const bootstraps = await waitForDistinctBackends(page, [first.id, second.id]);

  // Seed realistic spaces/goals/boards into both local workspace backends
  const seedResults: Record<string, unknown> = {};
  for (const b of bootstraps) {
    const label = b.id === "echo:" + first.id ? "Alpha" : "Beta";
    seedResults[label] = await seedLocalWorkspace(b.url, b.token, label);
  }
  await delay(500); // allow SSE snapshots to sync seeded state into renderer

  const secondDraft = "Workspace two unsent review draft";
  await launcher(page).click();
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator");
  await expectDraft(page, "");
  await page.keyboard.insertText(secondDraft);
  await expectDraft(page, secondDraft);
  await page.goBack();
  await expectRoute(page, "/echo");

  // Switch to Workspace 1 and put it on Orbit so switches exercise Orbit <-> Board transitions
  await menu(page).click();
  await page.getByRole("menuitem", { name: first.name, exact: true }).click();
  await expectSelected(page, first.id);
  await expectRoute(page, "/echo");
  await page.locator("[data-echo-overview-trigger]:visible").click();
  await expectRoute(page, "/echo/orbit");

  const twoWorkspaceElectron = await sampleElectronMetrics(app);
  const twoWorkspaceTree = sampleProcessTree(rootPid);

  const backend1WS = oneWorkspaceTree.byRole["local-backend-server"]?.workingSetMB ?? 0;
  const backend2WS = twoWorkspaceTree.byRole["local-backend-server"]?.workingSetMB ?? 0;
  const workspaceProvisioning = {
    workspace1CreateMs: firstCreated.createToReadyMs,
    workspace2CreateMs: secondCreated.createToReadyMs,
    seededWorkspaces: seedResults,
    resourceScaling: {
      zeroWorkspaces: {
        processCount: coldOsTree.processCount,
        totalWorkingSetMB: coldOsTree.totalWorkingSetMB,
        totalPrivateMB: coldOsTree.totalPrivateMB,
      },
      oneWorkspace: {
        processCount: oneWorkspaceTree.processCount,
        totalWorkingSetMB: oneWorkspaceTree.totalWorkingSetMB,
        totalPrivateMB: oneWorkspaceTree.totalPrivateMB,
        localBackendServers: oneWorkspaceTree.byRole["local-backend-server"] ?? null,
        electronAppMetrics: oneWorkspaceElectron,
      },
      twoWorkspaces: {
        processCount: twoWorkspaceTree.processCount,
        totalWorkingSetMB: twoWorkspaceTree.totalWorkingSetMB,
        totalPrivateMB: twoWorkspaceTree.totalPrivateMB,
        localBackendServers: twoWorkspaceTree.byRole["local-backend-server"] ?? null,
        electronAppMetrics: twoWorkspaceElectron,
      },
      estimatedPerLocalBackendMB: {
        incrementalTotalWorkingSetMB: round2(
          twoWorkspaceTree.totalWorkingSetMB - oneWorkspaceTree.totalWorkingSetMB,
        ),
        incrementalBackendWorkingSetMB: round2(backend2WS - backend1WS),
        avgBackendWorkingSetMB: round2(backend2WS / 2),
      },
    },
  };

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

  const workspaceSwitching = {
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

  for (let r = 0; r < restartRuns; r += 1) {
    const closed = await closeDesktopAndVerifyClean(app, cdp, rootPid);
    activeApp = undefined;
    activeCdp = undefined;
    shutdownTimes.push(closed.shutdownMs);
    aliveImmediatelyCounts.push(closed.aliveImmediatelyAfterClose);
    teardownTailTimes.push(closed.teardownTailMs);
    orphanCounts.push(closed.remainingProcessCount);

    const t0 = performance.now();
    const relaunched = await launchDesktop();
    app = relaunched.app;
    page = relaunched.page;
    cdp = relaunched.cdp;
    rootPid = relaunched.rootPid;
    activeApp = app;
    activeCdp = cdp;

    await expectSelected(page, first.id);
    await expectRoute(page, "/echo/orbit");
    await waitTwoFrames(page);
    const restoredMs = round2(performance.now() - t0);

    await waitForDistinctBackends(page, [first.id, second.id]);
    const allBackendsMs = round2(performance.now() - t0);

    restartWindowMs.push(relaunched.launchToWindowMs);
    restartDclMs.push(relaunched.launchToDomContentLoadedMs);
    restartRestoredMs.push(restoredMs);
    restartAllBackendsMs.push(allBackendsMs);

    lastRestartTree = sampleProcessTree(rootPid);
    lastRestartElectronMem = await sampleElectronMetrics(app);
  }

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

  // Backup and restore require the local host to be stopped (consistent with test-desktop-workspaces.ts)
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

  // Final clean shutdown check
  const finalShutdown = await closeDesktopAndVerifyClean(app, cdp, rootPid);
  activeApp = undefined;
  activeCdp = undefined;
  shutdownTimes.push(finalShutdown.shutdownMs);
  aliveImmediatelyCounts.push(finalShutdown.aliveImmediatelyAfterClose);
  teardownTailTimes.push(finalShutdown.teardownTailMs);
  orphanCounts.push(finalShutdown.remainingProcessCount);

  const http5xxResponses = Array.from(http5xxByKey.values())
    .sort((a, b) => b.count - a.count || a.url.localeCompare(b.url))
    .slice(0, 20);
  const console5xxAttribution = Array.from(console5xxByKey.values())
    .sort((a, b) => b.count - a.count || a.url.localeCompare(b.url))
    .slice(0, 20);

  const report = {
    schemaVersion: 1,
    suite: "beta-desktop",
    timestamp: startedAt,
    totalBenchmarkDurationSec: round2((performance.now() - wallStart) / 1000),
    rerunCommand: `node scripts/performance/desktop-bench.ts --out ${Path.relative(repoRoot, outPath).replaceAll("\\", "/")} --switch-iterations ${switchIterations} --restart-runs ${restartRuns} --idle-seconds ${idleSeconds} --gpu ${gpuEnabled ? "on" : "off"}`,
    hardware: collectHardwareMetadata(),
    build: collectBuildMetadata(repoRoot),
    scenario: {
      electronVersion,
      gpuEnabled,
      switchIterations,
      restartRuns,
      idleSeconds,
      windowMode: "offscreen-invisible-1440x900",
      offlineIsolation: true,
      disposableTempProfile: true,
    },
    bundleInventory,
    coldStartupFirstRun: coldStartup,
    workspaceProvisioning,
    workspaceSwitching,
    rendererInElectron: {
      orbitFocusSpring600ms: electronOrbitFocus,
      composerTyping: {
        keystrokeToPaintMs: summarizeNumbers(keyLatencies),
        cdpDelta: diffCdpMetrics(typeBefore, typeAfter),
      },
    },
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
    hostLifecycle: {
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
    },
    idleResources: {
      orbitView: idleOrbit,
      boardView: idleBoard,
    },
    stability: {
      pageErrorCount: pageErrors.length,
      consoleErrorCount: consoleErrors.length,
      http5xxCount,
      externalRequestCount: externalRequests.length,
      maxOrphanProcessesAfterClose: Math.max(0, ...orphanCounts),
      pageErrors: pageErrors.slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 10),
      console5xxAttribution,
      http5xxResponses,
      externalRequests: externalRequests.slice(0, 10),
    },
  };

  Fs.mkdirSync(Path.dirname(outPath), { recursive: true });
  Fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log("\n=== Beta Desktop (Electron) Performance Summary ===");
  console.log(`Saved JSON: ${outPath}`);
  console.log(
    `Cold first-run startup: window ${coldStartup.launchToWindowMs}ms | welcome interactive ${coldStartup.launchToWelcomeInteractiveMs}ms | total OS WS ${coldOsTree.totalWorkingSetMB}MB (${coldOsTree.processCount} procs)`,
  );
  console.log(
    `Workspace scaling OS WS: 0ws ${coldOsTree.totalWorkingSetMB}MB -> 1ws ${oneWorkspaceTree.totalWorkingSetMB}MB -> 2ws ${twoWorkspaceTree.totalWorkingSetMB}MB (~${workspaceProvisioning.resourceScaling.estimatedPerLocalBackendMB.avgBackendWorkingSetMB}MB/backend)`,
  );
  console.log(
    `Workspace switch (${switchIterations}x): median ${workspaceSwitching.allSwitchesMs.median}ms | p95 ${workspaceSwitching.allSwitchesMs.p95}ms | post-GC heap delta ${workspaceSwitching.postGcRetentionDelta.jsHeapUsedDeltaMB}MB`,
  );
  console.log(
    `Warm restart (2ws, ${restartRuns}x): view restored median ${report.warmRestartTwoWorkspaces.launchToRestoredViewMs.median}ms | all backends ready median ${report.warmRestartTwoWorkspaces.launchToAllBackendsReadyMs.median}ms | shutdown median ${report.warmRestartTwoWorkspaces.shutdownMs.median}ms`,
  );
  console.log(
    `Host lifecycle: stop ${stopMs}ms (-${report.hostLifecycle.memoryReclaimedOnStopMB}MB) | start ${startMs}ms (+${report.hostLifecycle.memoryAddedOnStartMB}MB) | backup ${backupMs}ms | restore ${restoreMs}ms`,
  );
  console.log(
    `Idle (${idleSeconds}s): Orbit CPU ${idleOrbit.osProcessTree.aggregateCpuCorePct}% (renderer script ${idleOrbit.renderer.scriptMsPerSec}ms/s) | Board CPU ${idleBoard.osProcessTree.aggregateCpuCorePct}% (renderer script ${idleBoard.renderer.scriptMsPerSec}ms/s)`,
  );
  console.log(
    `Stability: pageErrors ${pageErrors.length} | consoleErrors ${consoleErrors.length} | http5xx ${http5xxCount} | externalRequests ${externalRequests.length} | maxOrphans ${report.stability.maxOrphanProcessesAfterClose}`,
  );
  if (http5xxResponses.length > 0) {
    console.log(
      `HTTP 5xx breakdown: ${http5xxResponses.map((item) => `${item.count}x ${item.method} ${item.status} ${item.url}`).join(" | ")}`,
    );
  }
} finally {
  if (activeCdp) await activeCdp.dispose().catch(() => undefined);
  if (activeApp) await activeApp.close().catch(() => activeApp?.process().kill());
  await Fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
