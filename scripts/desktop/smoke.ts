/** Exercise an unpacked installer or a local Electron binary against a disposable workspace. */
import { type ChildProcess, spawn } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { ECHO_API_VERSION } from "../../packages/contracts/src/apiVersion.ts";
import { offlineEnvironment } from "../offline/environment.ts";
import { BUILD_DIR } from "../shared/paths.ts";
import { getFreePort, observeMaster } from "../shared/server-process.ts";
import type { Platform } from "./options.ts";

function resolvePackagedPaths(
  unpackedDir: string,
  platform: Platform,
): { readonly electronBin: string; readonly serverEntry: string } {
  if (platform === "win") {
    const winDir = Fs.readdirSync(unpackedDir).find(
      (entry) => entry.startsWith("win") && entry.endsWith("-unpacked"),
    );
    if (!winDir) {
      throw new Error(`Could not locate win*-unpacked inside ${unpackedDir}`);
    }
    const base = Path.join(unpackedDir, winDir);
    const exeName = Fs.readdirSync(base).find(
      (entry) => entry.endsWith(".exe") && !entry.toLowerCase().includes("uninstall"),
    );
    if (!exeName) {
      throw new Error(`Could not locate Echo executable inside ${base}`);
    }
    return {
      electronBin: Path.join(base, exeName),
      serverEntry: Path.join(base, "resources", "server.asar", "apps", "server", "dist", "bin.mjs"),
    };
  }
  if (platform === "mac") {
    const macDir = Fs.readdirSync(unpackedDir).find((entry) => entry.startsWith("mac"));
    if (!macDir) {
      throw new Error(`Could not locate mac* unpacked directory inside ${unpackedDir}`);
    }
    const base = Path.join(unpackedDir, macDir);
    const appBundle = Fs.readdirSync(base).find((entry) => entry.endsWith(".app"));
    if (!appBundle) {
      throw new Error(`Could not locate .app bundle inside ${base}`);
    }
    const macOsDir = Path.join(base, appBundle, "Contents", "MacOS");
    const binName = Fs.readdirSync(macOsDir)[0];
    if (!binName) {
      throw new Error(`Could not locate Mach-O executable inside ${macOsDir}`);
    }
    return {
      electronBin: Path.join(macOsDir, binName),
      serverEntry: Path.join(
        base,
        appBundle,
        "Contents",
        "Resources",
        "app.asar",
        "apps",
        "server",
        "dist",
        "bin.mjs",
      ),
    };
  }
  const linuxDir = Fs.readdirSync(unpackedDir).find(
    (entry) => entry.startsWith("linux") && entry.endsWith("-unpacked"),
  );
  if (!linuxDir) {
    throw new Error(`Could not locate linux*-unpacked inside ${unpackedDir}`);
  }
  const base = Path.join(unpackedDir, linuxDir);
  return {
    electronBin: Path.join(base, "echo-desktop"),
    serverEntry: Path.join(base, "resources", "app.asar", "apps", "server", "dist", "bin.mjs"),
  };
}

async function verifyRendererAccess(baseUrl: string): Promise<void> {
  const htmlRes = await fetch(`${baseUrl}/`);
  const html = await htmlRes.text();
  if (!htmlRes.ok || !/<title>Echo\b/.test(html) || /<title>T3 Code\b/.test(html)) {
    throw new Error(
      `[smoke] Packaged server / index HTML failed Echo branding check (status=${htmlRes.status})`,
    );
  }

  // Unauthenticated RPC fails closed.
  const unauthRpc = await fetch(`${baseUrl}/api/echo/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "echo://app" },
    body: JSON.stringify({ method: "echo.hello", payload: {} }),
  });
  if (unauthRpc.status !== 401) {
    throw new Error(`[smoke] Expected 401 on unauth /api/echo/rpc, got ${unauthRpc.status}`);
  }

  // RPC and the events stream must accept the renderer origin.
  for (const [pathname, method, reqHeaders] of [
    ["/api/echo/rpc", "POST", "authorization,content-type"],
    ["/api/echo/events", "GET", "authorization"],
  ] as const) {
    const preflightRes = await fetch(`${baseUrl}${pathname}`, {
      method: "OPTIONS",
      headers: {
        origin: "echo://app",
        "access-control-request-method": method,
        "access-control-request-headers": reqHeaders,
      },
    });
    if (!preflightRes.ok) {
      throw new Error(`[smoke] CORS preflight OPTIONS ${pathname} failed (${preflightRes.status})`);
    }
    const allowOrigin = preflightRes.headers.get("access-control-allow-origin");
    const allowHeaders = (
      preflightRes.headers.get("access-control-allow-headers") ?? ""
    ).toLowerCase();
    if (allowOrigin !== "echo://app" && allowOrigin !== "*") {
      throw new Error(
        `[smoke] Unexpected Access-Control-Allow-Origin on OPTIONS ${pathname}: ${String(allowOrigin)}`,
      );
    }
    if (!allowHeaders.includes("authorization")) {
      throw new Error(
        `[smoke] OPTIONS ${pathname} missing 'authorization' in Access-Control-Allow-Headers: ${allowHeaders}`,
      );
    }
  }
}

async function pairRenderer(baseUrl: string, pairingToken: string): Promise<string> {
  const sessRes = await fetch(`${baseUrl}/api/auth/browser-session`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "echo://app",
    },
    body: JSON.stringify({ credential: pairingToken }),
  });
  if (!sessRes.ok) {
    throw new Error(
      `[smoke] /api/auth/browser-session failed (${sessRes.status}): ${await sessRes.text()}`,
    );
  }
  const sessCors = sessRes.headers.get("access-control-allow-origin");
  if (sessCors !== "echo://app" && sessCors !== "*") {
    throw new Error(
      `[smoke] Expected Access-Control-Allow-Origin: echo://app or * on /api/auth/browser-session, got: ${String(sessCors)}`,
    );
  }
  const setCookie = sessRes.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("[smoke] Missing Set-Cookie from /api/auth/browser-session");
  }
  return setCookie.split(";")[0]!;
}

async function verifySession(baseUrl: string, cookieHeader: string): Promise<number> {
  const rpcRes = await fetch(`${baseUrl}/api/echo/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "echo://app",
      cookie: cookieHeader,
    },
    body: JSON.stringify({ method: "echo.hello", payload: {} }),
  });
  if (!rpcRes.ok) {
    throw new Error(
      `[smoke] Authenticated /api/echo/rpc failed (${rpcRes.status}): ${await rpcRes.text()}`,
    );
  }
  const rpcCors = rpcRes.headers.get("access-control-allow-origin");
  if (rpcCors !== "echo://app" && rpcCors !== "*") {
    throw new Error(
      `[smoke] Expected Access-Control-Allow-Origin: echo://app or * on /api/echo/rpc, got: ${String(rpcCors)}`,
    );
  }
  const rpcJson = (await rpcRes.json()) as {
    readonly ok?: boolean;
    readonly result?: Record<string, unknown>;
  };
  if (!rpcJson.ok || rpcJson.result?.apiVersion !== ECHO_API_VERSION) {
    throw new Error(
      `[smoke] Unexpected /api/echo/rpc echo.hello response: ${JSON.stringify(rpcJson)}`,
    );
  }

  // An untrusted web origin must not be able to reuse the browser session.
  const evilRpcRes = await fetch(`${baseUrl}/api/echo/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example",
      cookie: cookieHeader,
    },
    body: JSON.stringify({ method: "echo.hello", payload: {} }),
  });
  if (evilRpcRes.status !== 401) {
    throw new Error(
      `[smoke] Expected 401 for untrusted Origin cookie request on /api/echo/rpc, got ${evilRpcRes.status}`,
    );
  }

  // Loopback MCP rejects browser requests, including the Electron origin.
  const mcpOriginRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "echo://app",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  if (mcpOriginRes.status !== 403) {
    throw new Error(
      `[smoke] Expected 403 when Origin header sent to /api/echo/mcp, got ${mcpOriginRes.status}`,
    );
  }
  return Object.keys(rpcJson.result).length;
}

function verifyDatabase(echoHome: string): void {
  const echoSqlitePath = Path.join(echoHome, "echo.sqlite");
  if (!Fs.existsSync(echoSqlitePath)) {
    const files = Fs.readdirSync(echoHome);
    throw new Error(
      `[smoke] Expected echo.sqlite to be created inside ${echoHome}, found: ${files.join(", ")}`,
    );
  }
}

async function verifySpaceAndWidget(
  baseUrl: string,
  cookieHeader: string,
): Promise<ReadonlyArray<string>> {
  const callEchoRpc = async <T>(method: string, payload: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "echo://app",
        cookie: cookieHeader,
      },
      body: JSON.stringify({ method, payload }),
    });
    const json = (await res.json()) as {
      readonly ok?: boolean;
      readonly result?: T;
      readonly error?: { readonly reason?: string };
    };
    if (!res.ok || !json.ok || json.result === undefined) {
      throw new Error(
        `[smoke] ${method} failed under Electron (${res.status}): ${json.error?.reason ?? JSON.stringify(json)}`,
      );
    }
    return json.result;
  };

  const space = await callEchoRpc<{ id: string }>("echo.spaces.create", {
    mutationId: "electron_smoke_space",
    name: "Desktop Smoke",
    color: "#1267cb",
  });
  const { spaces } = await callEchoRpc<{ spaces: Array<{ id: string }> }>("echo.sync.snapshot", {});
  if (!spaces.some(({ id }) => id === space.id)) {
    throw new Error("[smoke] Created Space missing from authenticated snapshot.");
  }

  const createdWidget = await callEchoRpc<{ readonly id: string; readonly slug: string }>(
    "echo.widgets.create",
    {
      mutationId: "electron_smoke_widget_create",
      slug: "electron-smoke-widget",
      title: "Electron Smoke Widget",
      template: "status",
      defaultSize: "l",
    },
  );
  const widgetCheck = await callEchoRpc<{
    readonly ok: boolean;
    readonly errors: ReadonlyArray<string>;
    readonly sizesChecked: ReadonlyArray<string>;
  }>("echo.widgets.check", { slug: createdWidget.slug });
  if (!widgetCheck.ok || widgetCheck.sizesChecked.length === 0) {
    throw new Error(
      `[smoke] Custom widget check failed under Electron: ${widgetCheck.errors.join("; ") || "no sizes checked"}`,
    );
  }
  const widgetRefresh = await callEchoRpc<{
    readonly tree: unknown;
    readonly error: string | null;
  }>("echo.widgets.refresh", {
    mutationId: "electron_smoke_widget_refresh",
    widgetId: createdWidget.id,
    size: "l",
  });
  if (widgetRefresh.error !== null || widgetRefresh.tree === null) {
    throw new Error(
      `[smoke] Custom widget refresh failed under Electron: ${widgetRefresh.error ?? "null tree"}`,
    );
  }
  return widgetCheck.sizesChecked;
}

async function stopServer(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
  for (const [signal, grace] of [
    ["SIGTERM", 2500],
    ["SIGKILL", 1500],
  ] as const) {
    child.kill(signal);
    if (await Promise.race([exited, sleep(grace, false, { ref: false })])) return;
  }
  throw new Error("The desktop test server did not stop.");
}

async function runElectronServerSmoke(
  electronBin: string,
  serverEntry: string,
  label: string,
): Promise<void> {
  if (!Fs.existsSync(electronBin)) {
    throw new Error(`[smoke] Electron binary missing: ${electronBin}`);
  }
  console.log(`[build-desktop] Smoke-testing ${label}: ${electronBin}`);
  console.log(`[build-desktop] Server entry: ${serverEntry}`);

  const port = await getFreePort();
  const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-electron-smoke-"));
  try {
    const baseDir = Path.join(tmpRoot, "t3");
    const echoHome = Path.join(tmpRoot, "echo");
    Fs.mkdirSync(baseDir, { recursive: true });
    Fs.mkdirSync(echoHome, { recursive: true });

    const proc = spawn(
      electronBin,
      [
        serverEntry,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--base-dir",
        baseDir,
        "--no-browser",
      ],
      {
        cwd: tmpRoot,
        env: {
          ...offlineEnvironment(tmpRoot),
          ELECTRON_RUN_AS_NODE: "1",
          T3CODE_HOME: baseDir,
          T3CODE_DISABLE_AUTO_UPDATE: "true",
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      const pairingToken = await observeMaster(proc).waitForPairing();
      await verifyRendererAccess(baseUrl);
      const cookieHeader = await pairRenderer(baseUrl, pairingToken);
      const rpcKeys = await verifySession(baseUrl, cookieHeader);
      verifyDatabase(echoHome);
      const sizesChecked = await verifySpaceAndWidget(baseUrl, cookieHeader);
      console.log(
        `[build-desktop] SMOKE PASS (${label}): Electron + @echo/server + node:sqlite + widget sandbox (${sizesChecked.join("/")}) + echo://app CORS verified (rpc keys=${rpcKeys}).`,
      );
    } finally {
      await stopServer(proc);
    }
  } finally {
    Fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}

export async function runPackagedElectronSmoke(
  unpackedDir: string,
  platform: Platform,
): Promise<void> {
  const { electronBin, serverEntry } = resolvePackagedPaths(unpackedDir, platform);
  await runElectronServerSmoke(electronBin, serverEntry, `packaged ${platform}`);
}

export async function runLocalElectronSmoke(): Promise<void> {
  const mainBundlePath = Path.join(BUILD_DIR, "apps", "desktop", "dist-electron", "main.cjs");
  if (!Fs.existsSync(mainBundlePath)) {
    throw new Error(`[smoke-local] Built desktop main bundle missing: ${mainBundlePath}`);
  }
  const mainBundle = Fs.readFileSync(mainBundlePath, "utf8");
  for (const expected of ['"com.echo.desktop"', '"echo-v1"', '".echo"', '"echo-dev"']) {
    if (!mainBundle.includes(expected)) {
      throw new Error(
        `[smoke-local] dist-electron/main.cjs is missing Echo identity token: ${expected}`,
      );
    }
  }
  for (const forbidden of [
    '"com.t3tools.t3code"',
    '"t3code-v2"',
    "https://github.com/pingdotgg/t3code/releases",
  ]) {
    if (mainBundle.includes(forbidden)) {
      throw new Error(
        `[smoke-local] dist-electron/main.cjs still contains forbidden upstream token: ${forbidden}`,
      );
    }
  }
  console.log("[build-desktop] Local dist-electron/main.cjs Echo identity audit PASSED.");

  const electronDistDir = Path.join(
    BUILD_DIR,
    "apps",
    "desktop",
    "node_modules",
    "electron",
    "dist",
  );
  const electronBin =
    Process.platform === "win32"
      ? Path.join(electronDistDir, "electron.exe")
      : Process.platform === "darwin"
        ? Path.join(electronDistDir, "Electron.app", "Contents", "MacOS", "Electron")
        : Path.join(electronDistDir, "electron");
  const serverEntry = Path.join(BUILD_DIR, "apps", "server", "dist", "bin.mjs");
  await runElectronServerSmoke(electronBin, serverEntry, `local Electron (${Process.platform})`);
}
