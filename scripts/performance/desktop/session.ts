import assert from "node:assert/strict";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ElectronApplication,
  Page,
} from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { offlineEnvironment } from "../../offline/environment.ts";
import { loadPlaywright } from "../../shared/browser.ts";
import { BUILD_DIR } from "../../shared/paths.ts";
import { createCdpProbe, installPageTelemetry, type CdpProbe } from "../shared/client-metrics.ts";
import { alivePidsFrom, sampleProcessTree } from "../shared/processes.ts";
import { round2 } from "../shared/statistics.ts";
import { createDesktopDiagnostics } from "./diagnostics.ts";

export const desktopDir = Path.join(BUILD_DIR, "apps/desktop");
const require = createRequire(Path.join(desktopDir, "package.json"));

export interface LaunchedDesktop {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly cdp: CdpProbe;
  readonly rootPid: number;
  readonly launchStartMs: number;
  readonly launchToWindowMs: number;
  readonly launchToDomContentLoadedMs: number;
  readonly electronVersion: string;
}
export type DesktopSession = ReturnType<typeof createDesktopSession>;

export function createDesktopSession(temp: string, gpuEnabled: boolean) {
  const { _electron } = loadPlaywright();
  const env = offlineEnvironment(temp);
  if (process.platform === "linux") {
    for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  const diagnostics = createDesktopDiagnostics();
  let activeApp: ElectronApplication | undefined;
  let activeCdp: CdpProbe | undefined;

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
    const app = await _electron.launch({
      executablePath: require("electron"),
      cwd: desktopDir,
      env: { ...env, T3CODE_DISABLE_AUTO_UPDATE: "1", ELECTRON_NO_ATTACH_CONSOLE: "1" },
      args,
      timeout: 45_000,
    });
    activeApp = app;
    const page = await app.firstWindow({ timeout: 45_000 });
    const launchToWindowMs = round2(performance.now() - t0);
    page.setDefaultTimeout(45_000);
    diagnostics.attach(page);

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
    activeCdp = cdp;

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

  async function close({ app, cdp, rootPid }: LaunchedDesktop) {
    const result = await closeDesktopAndVerifyClean(app, cdp, rootPid);
    activeApp = undefined;
    activeCdp = undefined;
    return result;
  }

  async function dispose() {
    if (activeCdp) await activeCdp.dispose().catch(() => undefined);
    if (activeApp) await activeApp.close().catch(() => activeApp?.process().kill());
  }

  return { launch: launchDesktop, close, dispose, diagnostics: diagnostics.summarize };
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
