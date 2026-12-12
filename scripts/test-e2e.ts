import { spawn } from "node:child_process";
import * as Fs from "node:fs";
import * as Net from "node:net";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const SERVER_BIN = Path.join(REPO_ROOT, ".build", "t3code", "apps", "server", "dist", "bin.mjs");
const SHOTS_DIR = Process.env.ECHO_E2E_SHOTS_DIR || null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`E2E ASSERTION FAILED: ${msg}`);
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function findBrowserExecutable(): string {
  const env = Process.env;
  const mac = (name: string) => `/Applications/${name}.app/Contents/MacOS/${name}`;
  const candidates =
    Process.platform === "win32"
      ? [
          [env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe"],
          [env.ProgramFiles, "Microsoft/Edge/Application/msedge.exe"],
          [env.ProgramFiles, "Google/Chrome/Application/chrome.exe"],
          [env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"],
        ]
          .filter((parts): parts is [string, string] => Boolean(parts[0]))
          .map(([root, rel]) => Path.join(root, rel))
      : Process.platform === "darwin"
        ? [mac("Google Chrome"), mac("Microsoft Edge"), mac("Chromium")]
        : ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].map(
            (name) => `/usr/bin/${name}`,
          );
  const override = env.ECHO_E2E_BROWSER;
  const found =
    (override && Fs.existsSync(override) ? override : null) ??
    candidates.find((p) => Fs.existsSync(p));
  if (!found) {
    throw new Error("No headless Chromium/Edge/Chrome browser found. Set ECHO_E2E_BROWSER env var.");
  }
  return found;
}

interface CdpPage {
  readonly consoleErrors: Array<string>;
  readonly addInitScript: (source: string) => Promise<string>;
  readonly removeInitScript: (identifier: string) => Promise<void>;
  readonly goto: (url: string, waitMs?: number) => Promise<void>;
  readonly eval: <T = unknown>(expression: string) => Promise<T>;
  readonly waitFor: (expression: string, timeoutMs?: number) => Promise<boolean>;
  readonly mouse: (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    x: number,
    y: number,
    options?: { readonly button?: "left" | "none"; readonly buttons?: number; readonly clickCount?: number },
  ) => Promise<void>;
  readonly resize: (width: number, height: number, mobile?: boolean) => Promise<void>;
  readonly setColorScheme: (scheme: "dark" | "light") => Promise<void>;
  readonly shot: (name: string) => Promise<void>;
  readonly close: () => Promise<void>;
}

async function openBrowser(width = 1440, height = 900): Promise<CdpPage> {
  const profile = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-browser-"));
  const portFile = Path.join(profile, "DevToolsActivePort");
  const proc = spawn(
    findBrowserExecutable(),
    [
      "--headless=new",
      ...(Process.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
      "--disable-gpu",
      "--hide-scrollbars",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let wsUrl: string | null = null;
  for (let i = 0; i < 200 && !wsUrl; i++) {
    await sleep(150);
    try {
      const debugPort = Fs.readFileSync(portFile, "utf8").split("\n")[0]?.trim();
      if (!debugPort) continue;
      const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as Array<{
        readonly type: string;
        readonly url: string;
        readonly webSocketDebuggerUrl?: string;
      }>;
      const page = targets.find((t) => t.type === "page" && t.url === "about:blank");
      if (page?.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl;
    } catch {
      // Starting up
    }
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error("Headless browser did not start in time.");
  }

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (err) => reject(err));
  });

  let nextId = 0;
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  const consoleErrors: Array<string> = [];

  ws.addEventListener("message", (event) => {
    const data = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (data.method === "Runtime.exceptionThrown") {
      const details = (data.params as { exceptionDetails?: { text?: string; exception?: { description?: string } } })
        ?.exceptionDetails;
      consoleErrors.push(`EXCEPTION: ${details?.exception?.description ?? details?.text ?? "unknown"}`);
    }
    if (data.method === "Runtime.consoleAPICalled") {
      const params = data.params as { type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (params.type === "error") {
        const text = (params.args ?? []).map((a) => String(a.value ?? a.description ?? "")).join(" ");
        // Ignore expected pre-auth 401 fetch noise during initial /pair load
        if (!text.includes("401")) {
          consoleErrors.push(`CONSOLE_ERROR: ${text}`);
        }
      }
    }
    const id = data.id as number | undefined;
    if (id !== undefined && pending.has(id)) {
      const handler = pending.get(id)!;
      pending.delete(id);
      handler(data);
    }
  });

  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      nextId += 1;
      const myId = nextId;
      const timer = setTimeout(() => {
        pending.delete(myId);
        reject(new Error(`CDP ${method} timed out`));
      }, 25_000);
      pending.set(myId, (reply) => {
        clearTimeout(timer);
        if (reply.error) {
          reject(new Error(`CDP ${method}: ${(reply.error as { message?: string }).message ?? "error"}`));
        } else {
          resolve((reply.result as Record<string, unknown>) ?? {});
        }
      });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await send("Page.bringToFront");

  const page: CdpPage = {
    consoleErrors,
    async addInitScript(source) {
      const res = (await send("Page.addScriptToEvaluateOnNewDocument", { source })) as {
        identifier?: string;
      };
      return res.identifier ?? "";
    },
    async removeInitScript(identifier) {
      if (!identifier) return;
      await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    },
    async goto(url, waitMs = 1200) {
      await send("Page.navigate", { url });
      await sleep(waitMs);
    },
    async eval<T = unknown>(expression: string): Promise<T> {
      const res = (await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      })) as {
        result?: { value?: T };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      };
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "Eval error");
      }
      return res.result?.value as T;
    },
    async waitFor(expression: string, timeoutMs = 12_000): Promise<boolean> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const ok = await page.eval<boolean>(`Boolean(${expression})`);
          if (ok) return true;
        } catch {
          // keep polling until deadline
        }
        await sleep(200);
      }
      return false;
    },
    async mouse(type, x, y, options = {}) {
      await send("Input.dispatchMouseEvent", {
        type,
        x: Math.round(x),
        y: Math.round(y),
        button: options.button ?? (type === "mouseMoved" ? "none" : "left"),
        buttons: options.buttons ?? (type === "mouseReleased" ? 0 : 1),
        clickCount: options.clickCount ?? (type === "mouseMoved" ? 0 : 1),
        pointerType: "mouse",
      });
    },
    async resize(w, h, mobile = false) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: w,
        height: h,
        deviceScaleFactor: 1,
        mobile,
      });
      await sleep(300);
    },
    async setColorScheme(scheme) {
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme }],
      });
      await sleep(250);
    },
    async shot(name) {
      if (!SHOTS_DIR) return;
      Fs.mkdirSync(SHOTS_DIR, { recursive: true });
      const res = (await send("Page.captureScreenshot", { format: "png" })) as { data: string };
      Fs.writeFileSync(Path.join(SHOTS_DIR, `${name}.png`), Buffer.from(res.data, "base64"));
    },
    async close() {
      try {
        await Promise.race([send("Browser.close"), sleep(800)]);
      } catch {
        // ignore
      }
      try {
        ws.close();
      } catch {
        // ignore
      }
      proc.kill();
      for (let i = 0; i < 15; i++) {
        await sleep(200);
        try {
          Fs.rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          // wait for release
        }
      }
    },
  };
  return page;
}

async function main(): Promise<void> {
  assert(Fs.existsSync(SERVER_BIN), `Built server binary missing at ${SERVER_BIN}`);
  const port = await getFreePort();
  const dataRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-srv-"));
  const baseDir = Path.join(dataRoot, "t3");
  const echoHome = Path.join(dataRoot, "echo");
  Fs.mkdirSync(baseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  const baseUrl = `http://127.0.0.1:${port}`;
  let combinedLogs = "";
  let pairingToken: string | null = null;

  console.log(`[e2e] Starting Echo Master on ${baseUrl}...`);
  const srv = spawn(
    Process.execPath,
    [SERVER_BIN, "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir, "--no-browser"],
    {
      cwd: dataRoot,
      env: { ...Process.env, ECHO_HOME: echoHome, T3CODE_NO_BROWSER: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const onChunk = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    combinedLogs += text;
    const match = /(?:#token=|token=)([A-Za-z0-9._-]{8,})/.exec(text);
    if (match?.[1] && !pairingToken) pairingToken = match[1];
  };
  srv.stdout.on("data", onChunk);
  srv.stderr.on("data", onChunk);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !pairingToken) {
    await sleep(250);
  }
  assert(pairingToken !== null, `Did not receive pairing token within 30s.\nLogs:\n${combinedLogs}`);

  let page: CdpPage | null = null;
  try {
    // Verify Echo favicon and Inter Variable font stylesheet are served
    const favRes = await fetch(`${baseUrl}/favicon.ico`);
    assert(favRes.ok, `/favicon.ico returned ${favRes.status}`);
    const fontCssRes = await fetch(`${baseUrl}/fonts/inter.css`);
    assert(fontCssRes.ok, `/fonts/inter.css returned ${fontCssRes.status}`);

    page = await openBrowser(1440, 900);

    // 1. Pairing screen branding check
    await page.goto(baseUrl, 1500);
    const pairReady = await page.waitFor(`document.body.innerText.includes("Pair with this environment")`);
    if (!pairReady) {
      const url = await page.eval<string>("location.href");
      const text = await page.eval<string>("document.body.innerText.slice(0, 500)");
      throw new Error(
        `E2E ASSERTION FAILED: Pairing screen did not render (url=${url}, text=${JSON.stringify(text)}, consoleErrors=${JSON.stringify(page.consoleErrors)})`,
      );
    }
    const pairText = await page.eval<string>("document.body.innerText");
    const pairTitle = await page.eval<string>("document.title");
    assert(pairTitle.startsWith("Echo"), `Expected Echo page title, got: ${pairTitle}`);
    assert(pairText.includes("Echo"), "Pairing screen missing Echo branding");
    assert(!pairText.includes("T3 Code"), "Pairing screen leaked 'T3 Code'");
    await page.shot("e2e-01-pairing");
    console.log("[e2e] PASS 1/10: Pairing screen carries clean Echo branding.");

    // 2. Real in-browser pairing flow (no manual page reload!) -> auto-connects EchoConnection!
    await page.eval(`(() => {
      const input = document.querySelector('input');
      if (!input) throw new Error('Pairing input missing');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(pairingToken)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Continue');
      if (!btn) throw new Error('Continue button missing');
      btn.click();
    })()`);

    const landedOnEcho = await page.waitFor(
      `location.pathname.startsWith('/echo') && document.body.innerText.includes('Board')`,
      15_000,
    );
    assert(landedOnEcho, `Did not auto-navigate to /echo after pairing (at ${await page.eval("location.href")})`);

    // Verify EchoConnection auto-recovers from pre-pair 401 WITHOUT hard reload!
    const connectedAfterPair = await page.waitFor(
      `document.body.innerText.includes('1/1') || !document.body.innerText.includes('Offline')`,
      10_000,
    );
    assert(connectedAfterPair, "Echo did not auto-connect after in-browser pairing");
    await sleep(600);
    await page.shot("e2e-02-home-empty");
    console.log("[e2e] PASS 2/10: Real in-browser pairing auto-connects Echo without manual reload.");

    // 3. Desktop 1440px 2-column Board + floating Orchestrator composer + full-stage Orchestrator view + Actions surface
    const floatingComposerReady = await page.waitFor(
      `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]'))`,
      12_000,
    );
    assert(floatingComposerReady, "Home Board did not mount floating bottom Orchestrator composer");
    await sleep(400);
    await page.shot("e2e-02-home-empty");

    const homeGeom = await page.eval<{
      overflowX: boolean;
      hasDockedAside: boolean;
      hasFloatingComposer: boolean;
      hasSidebarOrchRow: boolean;
      cornerRight: number | null;
      hasBriefOverflow: boolean;
      headerIconOnly: boolean;
      cornerUsesAccountAvatar: boolean;
      hasSidebarHistoryArrows: boolean;
      briefMatchesMockup: boolean;
    }>(`(() => {
      const dockedAside = document.querySelector('aside[aria-label="Orchestrator"]');
      const floatingComposer = document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]');
      const sidebarOrchRow = document.querySelector('[data-sidebar-orchestrator-row]');
      const cornerBtn = document.querySelector('button[aria-label="Settings and environments"]');
      const cornerRect = cornerBtn?.getBoundingClientRect();
      const hasBriefOverflow = Boolean(document.querySelector('button[aria-label="Options for Brief"]'));
      const addWidgetBtn = document.querySelector('button[aria-label="Add a widget"]');
      const editBoardBtn = document.querySelector('button[aria-label="Edit the board"]');
      const boardHeader = editBoardBtn?.closest('header');
      const headerText = boardHeader?.innerText ?? '';
      const headerIconOnly = Boolean(
        !addWidgetBtn &&
        editBoardBtn &&
        (editBoardBtn.textContent?.trim() ?? '') === '' &&
        !headerText.includes('Add widget') &&
        !headerText.includes('All widgets')
      );
      const cornerAvatar = cornerBtn?.querySelector('[data-echo-account-avatar]');
      const cornerIdenticonPath = cornerAvatar?.querySelector('svg path')?.getAttribute('d') ?? '';
      const cornerIdenticonCells = (cornerIdenticonPath.match(/Z/g)?.length ?? 0) + (cornerAvatar?.querySelectorAll('svg rect').length ?? 0);
      const cornerHasEchoLogo = Boolean(cornerBtn?.querySelector('circle[r="18"]'));
      const cornerUsesAccountAvatar = Boolean(cornerAvatar && cornerIdenticonCells >= 8 && !cornerHasEchoLogo);
      const sidebarBackBtn = document.querySelector('[data-app-sidebar] button[aria-label="Go back"]');
      const sidebarFwdBtn = document.querySelector('[data-app-sidebar] button[aria-label="Go forward"]');
      const hasSidebarHistoryArrows = Boolean(
        sidebarBackBtn &&
        sidebarFwdBtn &&
        sidebarBackBtn.getBoundingClientRect().width > 0 &&
        sidebarFwdBtn.getBoundingClientRect().width > 0
      );
      const mainText = document.querySelector('main')?.innerText ?? '';
      const briefMatchesMockup =
        mainText.includes('Nothing waits on you.') &&
        mainText.includes('Ask for something new') &&
        !mainText.includes('Ask Echo something');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasDockedAside: Boolean(dockedAside),
        hasFloatingComposer: Boolean(floatingComposer),
        hasSidebarOrchRow: Boolean(sidebarOrchRow),
        cornerRight: cornerRect ? Math.round(cornerRect.right) : null,
        hasBriefOverflow,
        headerIconOnly,
        cornerUsesAccountAvatar,
        hasSidebarHistoryArrows,
        briefMatchesMockup,
      };
    })()`);
    assert(!homeGeom.overflowX, "Home 1440px has horizontal overflow");
    assert(!homeGeom.hasDockedAside, "Home Board must NOT render a permanent docked right-hand Orchestrator rail");
    assert(homeGeom.hasFloatingComposer, "Home Board missing floating bottom Orchestrator composer");
    assert(homeGeom.hasSidebarOrchRow, "Sidebar missing pinned Orchestrator row");
    assert(
      homeGeom.cornerRight !== null && homeGeom.cornerRight >= 1390,
      `Echo corner menu must sit at far top-right inside Board header (got right=${homeGeom.cornerRight})`,
    );
    assert(!homeGeom.hasBriefOverflow, "Stray floating '...' menu button still present on Brief widget");
    assert(homeGeom.headerIconOnly, "Board header must use icon-only Add a widget / Edit the board buttons");
    assert(homeGeom.cornerUsesAccountAvatar, "Top-right menu trigger must render a deterministic environment identicon avatar instead of the Echo logo!");
    assert(homeGeom.hasSidebarHistoryArrows, "Sidebar header is missing Back/Forward history arrows to the right of Echo!");
    assert(homeGeom.briefMatchesMockup, "Brief widget must match mockup ('Nothing waits on you.' + 'Ask for something new', not 'Ask Echo something')!");

    // Open the top-right account/workspace avatar menu and capture it for visual inspection
    await page.eval(`document.querySelector('button[aria-label="Settings and environments"]')?.click()`);
    const cornerMenuReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="menu-popup"] [data-echo-account-avatar]')) && (document.querySelector('[data-slot="menu-popup"]')?.textContent ?? '').includes('Connected')`,
      5_000,
    );
    assert(cornerMenuReady, "Top-right account avatar menu did not render workspace avatar + status");
    const cornerMenuItems = await page.eval<string[]>(
      `Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]')).map((el) => el.textContent?.trim() ?? '')`,
    );
    assert(
      cornerMenuItems.some((t) => t.startsWith("Home") && !t.includes("Home Board")) &&
        cornerMenuItems.some((t) => t === "Settings") &&
        cornerMenuItems.some((t) => t === "Projects") &&
        cornerMenuItems.some((t) => t === "Widgets") &&
        cornerMenuItems.some((t) => t.startsWith("Environments")) &&
        !cornerMenuItems.some((t) => t.includes("Sharing & access")),
      `User menu items should be cohesive ('Home', 'Settings', 'Projects', 'Widgets', 'Environments', 'Keyboard shortcuts'): ${JSON.stringify(cornerMenuItems)}`,
    );
    await sleep(200);
    await page.shot("e2e-03b-corner-avatar-menu");
    await page.eval(`document.querySelector('button[aria-label="Settings and environments"]')?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]')`, 3_000);
    await sleep(150);

    // Open full-stage Orchestrator via pinned sidebar row -> verify real T3 ChatView composer, locked permissions, and resizable Actions surface!
    await page.eval(`document.querySelector('[data-sidebar-orchestrator-row]')?.click()`);
    const fullOrchReady = await page.waitFor(
      `location.pathname === '/echo/orchestrator' && Boolean(document.querySelector('[data-echo-orchestrator-view] [data-echo-orchestrator-chat] [contenteditable="true"]'))`,
      12_000,
    );
    assert(fullOrchReady, "Full-stage /echo/orchestrator did not mount T3 Code's real embedded ChatView composer");
    await sleep(300);

    const orchViewCheck = await page.eval<{
      orchModeHidden: boolean;
      orchScopeAll: boolean;
      hasBackBoardBtn: boolean;
      hasBreadcrumbIcon: boolean;
    }>(`(() => {
      const view = document.querySelector('[data-echo-orchestrator-view]');
      const modeBlocks = Array.from(view?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
      const headerButtons = Array.from(view?.querySelectorAll('header button') ?? []);
      const crumb = view?.querySelector('nav[aria-label="Orchestrator path"]');
      return {
        orchModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
        orchScopeAll: view?.getAttribute('data-echo-orch-scope') === 'all',
        hasBackBoardBtn: headerButtons.some((b) => (b.textContent ?? '').trim() === 'Board'),
        hasBreadcrumbIcon: Boolean(crumb?.querySelector('svg')),
      };
    })()`);
    assert(orchViewCheck.orchModeHidden, "Full-stage Orchestrator composer still exposes the T3 Permissions mode switcher!");
    assert(orchViewCheck.orchScopeAll, "Full-stage Home Orchestrator missing data-echo-orch-scope='all'");
    assert(!orchViewCheck.hasBackBoardBtn, "OrchestratorView still renders an unwanted '← Board' header button");
    assert(!orchViewCheck.hasBreadcrumbIcon, "OrchestratorView breadcrumb still renders an unwanted Brain icon");

    // Open right panel inside full-stage Orchestrator -> MUST show T3 "Open a surface" launcher (Actions & Goals), NOT auto-open Actions!
    await page.eval(`document.querySelector('[data-right-panel-toggle]')?.click()`);
    const surfaceLauncherReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-surface-launcher]'))`,
      5_000,
    );
    assert(surfaceLauncherReady, "Toggling right panel in OrchestratorView did not open the T3 'Open a surface' launcher");
    const orchLauncherCheck = await page.eval<{
      hasActionsOption: boolean;
      hasGoalsOption: boolean;
      noAutoOpenedActions: boolean;
      headingText: string;
    }>(`(() => ({
      hasActionsOption: Boolean(document.querySelector('[data-echo-surface-option="actions"]')),
      hasGoalsOption: Boolean(document.querySelector('[data-echo-surface-option="goals"]')),
      noAutoOpenedActions: !document.querySelector('[data-echo-actions-surface]'),
      headingText: (document.querySelector('[data-echo-surface-launcher] h3')?.textContent ?? '').trim(),
    }))()`);
    assert(
      orchLauncherCheck.hasActionsOption &&
        orchLauncherCheck.hasGoalsOption &&
        orchLauncherCheck.noAutoOpenedActions &&
        orchLauncherCheck.headingText === "Open a surface",
      `Orchestrator right panel launcher check failed: ${JSON.stringify(orchLauncherCheck)}`,
    );
    await sleep(150);
    await page.shot("e2e-02a-orchestrator-surface-launcher");

    // Pick Actions from the surface launcher & verify T3-cohesive single header + resize wider than 640px
    await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
    const actionsSurfaceReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`,
      5_000,
    );
    assert(actionsSurfaceReady, "Clicking Actions in surface launcher did not open Actions surface");
    await sleep(200);
    const orchHeaderGeom = await page.eval<{
      headerTop: number;
      headerHeight: number;
      tabbarTop: number;
      tabbarHeight: number;
      hasRedundantCloseBtn: boolean;
    }>(`(() => {
      const header = document.querySelector('[data-echo-orchestrator-view] header');
      const tabbar = document.querySelector('[data-echo-orchestrator-right-panel] [data-right-panel-tabbar]');
      const hr = header?.getBoundingClientRect();
      const tr = tabbar?.getBoundingClientRect();
      return {
        headerTop: Math.round(hr?.top ?? -1),
        headerHeight: Math.round(hr?.height ?? -1),
        tabbarTop: Math.round(tr?.top ?? -1),
        tabbarHeight: Math.round(tr?.height ?? -1),
        hasRedundantCloseBtn: Boolean(tabbar?.querySelector('button[aria-label="Close right panel"]')),
      };
    })()`);
    assert(
      orchHeaderGeom.tabbarTop === orchHeaderGeom.headerTop &&
        Math.abs(orchHeaderGeom.tabbarHeight - orchHeaderGeom.headerHeight) <= 1 &&
        !orchHeaderGeom.hasRedundantCloseBtn,
      `OrchestratorView right panel header is not aligned to a single T3 topbar row: ${JSON.stringify(orchHeaderGeom)}`,
    );
    await page.shot("e2e-02b-full-orchestrator-actions-surface");

    const resizeSepInfo = await page.eval<{
      x: number;
      y: number;
      maxWidth: number;
      usesSidebarBorder: boolean;
    } | null>(`(() => {
      const sep = document.querySelector('[role="separator"][aria-label="Resize surface panel"]');
      if (!sep) return null;
      const r = sep.getBoundingClientRect();
      const bar = sep.firstElementChild;
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        maxWidth: Number(sep.getAttribute('aria-valuemax') ?? 0),
        usesSidebarBorder: Boolean(bar && bar.className.includes('bg-sidebar-border') && !bar.className.includes('bg-primary')),
      };
    })()`);
    assert(resizeSepInfo !== null, "Orchestrator surface resize handle not found");
    assert(resizeSepInfo.maxWidth >= 1000, `Surface resize max too restrictive (${resizeSepInfo.maxWidth} < 1000)`);
    assert(resizeSepInfo.usesSidebarBorder, "Surface resize handle must use bg-sidebar-border, not bg-primary");
    await page.mouse("mousePressed", resizeSepInfo.x, resizeSepInfo.y, { button: "left", buttons: 1, clickCount: 1 });
    await page.mouse("mouseMoved", resizeSepInfo.x - 360, resizeSepInfo.y, { button: "left", buttons: 1 });
    await page.mouse("mouseReleased", resizeSepInfo.x - 360, resizeSepInfo.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(200);
    const resizedWidth = await page.eval<number>(
      `Math.round(document.querySelector('aside[aria-label="Orchestrator surfaces"]')?.getBoundingClientRect().width ?? 0)`,
    );
    assert(resizedWidth >= 700, `Orchestrator surface panel did not resize wider than 640px (got ${resizedWidth}px)`);
    await page.eval(`document.querySelector('[role="separator"][aria-label="Resize surface panel"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(150);

    // Also verify opening the Orchestrator Model Picker popover hides Permissions trigger
    const orchPickerPermCheck = await page.eval<{ opened: boolean; permTriggerVisible: boolean }>(`(async () => {
      const view = document.querySelector('[data-echo-orchestrator-view]');
      const trigger = view?.querySelector('.group\\\\/model-trigger, button[aria-haspopup="dialog"]');
      if (!trigger) return { opened: false, permTriggerVisible: false };
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      trigger.click();
      await new Promise((r) => setTimeout(r, 350));
      const popups = Array.from(document.querySelectorAll('[data-slot="popover-popup"]'));
      const permTriggers = Array.from(document.querySelectorAll('[data-composer-permissions-trigger]'));
      const permTriggerVisible = permTriggers.some((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (document.querySelector('[data-slot="popover-popup"]:not([data-closed])')) {
        trigger.click();
      }
      await new Promise((r) => setTimeout(r, 250));
      return { opened: popups.length > 0, permTriggerVisible };
    })()`);
    assert(
      !orchPickerPermCheck.permTriggerVisible,
      "Orchestrator Model Picker popover still exposes a visible Permissions trigger!",
    );

    // Navigate back to Home Board via 'B' shortcut
    await page.goto(`${baseUrl}/echo`, 800);
    console.log("[e2e] PASS 3/10: 2-column Board + floating Orchestrator composer + full-stage Orchestrator + Actions surface verified.");

    // 4. Global keyboard shortcuts (?) work on Home Board
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))`);
    const shortcutsOpened = await page.waitFor(
      `document.body.innerText.includes('Keyboard shortcuts') && (document.body.innerText.includes('Toggle') || document.body.innerText.includes('conversation'))`,
      5_000,
    );
    assert(shortcutsOpened, "Global '?' keyboard shortcuts dialog did not open on Home Board");
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(250);
    console.log("[e2e] PASS 4/10: Global '?' keyboard shortcuts dialog works on Home Board.");

    // 5. Clicking sidebar "New thread" does NOT hit broken /new error page
    const newThreadResult = await page.eval<string>(`(async () => {
      const btn = document.querySelector('button[aria-label="New thread"]');
      if (!btn) return 'missing';
      btn.click();
      await new Promise((r) => setTimeout(r, 700));
      return document.body.innerText.includes('Could not open the link') ? 'broken_link_error' : location.pathname;
    })()`);
    assert(
      newThreadResult !== "broken_link_error",
      "Clicking sidebar 'New thread' crashed to 'Could not open the link'",
    );
    console.log(`[e2e] PASS 5/10: Sidebar 'New thread' works cleanly (${newThreadResult}).`);

    // 6. Create real Project, Goal, Check, Manual Rule, and Custom TS Widget via live RPC
    const seeded = await page.eval<{
      projectId: string;
      goalId: string;
      checkId: string;
      ruleId: string;
      widgetSlug: string;
      exportHasZip: boolean;
      exportHasJson: boolean;
      importPreviewOk: boolean;
    }>(`(async () => {
      const rpc = async (method, payload) => {
        const res = await fetch('/api/echo/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, payload }),
        });
        const body = await res.json();
        if (!body.ok) throw new Error(method + ' failed: ' + JSON.stringify(body.error));
        return body.result;
      };
      const mut = (id) => ({ mutationId: 'e2e_' + id + '_' + Date.now() });
      const proj = await rpc('echo.projects.create', {
        ...mut('proj'),
        name: 'Loftline',
        color: '#2dd4bf',
      });
      const goal = await rpc('echo.goals.create', {
        ...mut('goal'),
        echoProjectId: proj.id,
        title: 'Viewer review: every finding fixed',
        closeMode: 'all_checks',
        loopEnabled: true,
        loopSchedule: '0 */2 * * *',
      });
      const check = await rpc('echo.checks.create', {
        ...mut('chk'),
        goalId: goal.id,
        text: 'Per-frame render regression suite green',
        decider: 'human',
      });
      await rpc('echo.checks.update', {
        ...mut('chk_upd'),
        checkId: check.id,
        text: 'Per-frame render suite passes under 16ms',
      });
      const rule = await rpc('echo.rules.create', {
        ...mut('rule'),
        echoProjectId: proj.id,
        text: 'Always run typecheck before proposing a merge',
      });
      const widget = await rpc('echo.widgets.create', {
        ...mut('widget'),
        slug: 'release-pulse',
        title: 'Release pulse',
        description: 'Live project and goal readiness summary',
        template: 'status',
        defaultSize: 'l',
      });
      const exported = await rpc('echo.widgets.export', { slug: widget.slug });
      const preview = await rpc('echo.widgets.previewImport', { jsonBundle: exported.bundleJson });
      return {
        projectId: proj.id,
        goalId: goal.id,
        checkId: check.id,
        ruleId: rule.id,
        widgetSlug: widget.slug,
        exportHasZip: typeof exported.zipBase64 === 'string' && exported.zipBase64.length > 20,
        exportHasJson: typeof exported.bundleJson === 'string' && exported.bundleJson.includes('release-pulse'),
        importPreviewOk: preview.slug === 'release-pulse',
      };
    })()`);
    assert(seeded.exportHasZip && seeded.exportHasJson, "Widget export missing ZIP or JSON bundle");
    assert(seeded.importPreviewOk, "Widget JSON import preview failed");

    // Verify Home Board shows unified sidebar (NO separate Projects section; idle Loftline under Idle),
    // pairs Wide widgets in 2 cols, gives Orchestrator composer full rail width, uses prompt-first Add a widget dialog,
    // and supports distortion-free Board Edit Mode pointer DnD!
    await page.goto(`${baseUrl}/echo`, 1400);
    await page.waitFor(
      `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]')) && document.body.innerText.includes('Loftline')`,
      8_000,
    );
    await page.shot("e2e-03-home-populated");
    const homePopInfo = await page.eval<{
      hasLoftline: boolean;
      hasRoboticEchoProjectLabel: boolean;
      hasSeparateProjectsHeader: boolean;
      loftlineUnderIdle: boolean;
      twoColPairOk: boolean;
      composerWidth: number;
    }>(`(() => {
      const text = document.body.innerText;
      const sidebar = document.querySelector('[data-app-sidebar]');
      const sidebarText = sidebar?.innerText ?? '';
      const sidebarButtons = Array.from(sidebar?.querySelectorAll('button') ?? []);
      const hasSeparateProjectsHeader = sidebarButtons.some((b) => /^Projects\s*\d*$/i.test(b.textContent?.trim() ?? ''));
      const idleIdx = sidebarText.indexOf('Idle');
      const loftlineIdx = sidebarText.indexOf('Loftline');
      const loftlineUnderIdle = idleIdx >= 0 && loftlineIdx > idleIdx;
      const headings = Array.from(document.querySelectorAll('h2, h3, span, div')).filter(
        (el) => el.children.length === 0 && (el.textContent?.trim() === 'In progress' || el.textContent?.trim() === 'Landed')
      );
      const inProg = headings.find((el) => el.textContent?.trim() === 'In progress')?.getBoundingClientRect();
      const landed = headings.find((el) => el.textContent?.trim() === 'Landed')?.getBoundingClientRect();
      const twoColPairOk = Boolean(
        inProg && landed && Math.abs(inProg.top - landed.top) < 24 && landed.left > inProg.left + 120
      );
      const orchComposer = document.querySelector('[data-board-orchestrator-composer] > div')?.getBoundingClientRect();
      return {
        hasLoftline: text.includes('Loftline'),
        hasRoboticEchoProjectLabel: text.includes('Echo project'),
        hasSeparateProjectsHeader,
        loftlineUnderIdle,
        twoColPairOk,
        composerWidth: orchComposer ? Math.round(orchComposer.width) : 0,
      };
    })()`);
    assert(homePopInfo.hasLoftline, "Populated Home missing Loftline project");
    assert(!homePopInfo.hasRoboticEchoProjectLabel, "Sidebar still displays robotic 'Echo project' subtitle");
    assert(!homePopInfo.hasSeparateProjectsHeader, "Home sidebar still has a separate 'Projects' fold header!");
    assert(homePopInfo.loftlineUnderIdle, "Idle Loftline project did not appear under 'Idle' in unified Home sidebar");
    assert(homePopInfo.twoColPairOk, "Home Board Wide widgets ('In progress' & 'Landed') did not pair side-by-side in 2 columns at 1440px");
    assert(homePopInfo.composerWidth >= 330, `Floating Board Orchestrator composer was overly squeezed (${homePopInfo.composerWidth}px < 330px)`);

    // Clicking the resting Board pill expands T3 Code's real ChatView composer; Escape collapses it cleanly back to the resting pill.
    await page.eval(`document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]')?.click()`);
    const boardExpandedReady = await page.waitFor(
      `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-echo-floating-composer-chat="true"] [contenteditable="true"]'))`,
      8_000,
    );
    assert(boardExpandedReady, "Clicking Board resting pill did not expand into real T3 ChatView composer");
    await sleep(300);
    await page.shot("e2e-03-board-composer-expanded");
    const boardExpandedCheck = await page.eval<{
      hasEditable: boolean;
      timelineHidden: boolean;
      modeHidden: boolean;
      hostWidth: number;
      hostHeight: number;
    }>(`(() => {
      const chat = document.querySelector('[data-board-orchestrator-composer] [data-echo-floating-composer-chat="true"]');
      const editable = chat?.querySelector('[contenteditable="true"]');
      const conv = chat?.querySelector('[data-workspace-area="conversation"]');
      const visibleModes = Array.from(chat?.querySelectorAll('[data-resting-block="mode"]') ?? []).filter(
        (el) => getComputedStyle(el).display !== 'none',
      );
      const hostRect = chat?.querySelector('[data-slot="composer-host"]')?.getBoundingClientRect();
      return {
        hasEditable: Boolean(editable),
        timelineHidden: !conv || getComputedStyle(conv).display === 'none',
        modeHidden: visibleModes.length === 0,
        hostWidth: hostRect ? Math.round(hostRect.width) : 0,
        hostHeight: hostRect ? Math.round(hostRect.height) : 0,
      };
    })()`);
    assert(
      boardExpandedCheck.hasEditable &&
        boardExpandedCheck.timelineHidden &&
        boardExpandedCheck.modeHidden &&
        boardExpandedCheck.hostWidth >= 560 &&
        boardExpandedCheck.hostHeight >= 72 &&
        boardExpandedCheck.hostHeight <= 220,
      `Board expanded T3 composer check failed: ${JSON.stringify(boardExpandedCheck)}`,
    );
    await page.eval(`document.querySelector('[data-board-orchestrator-composer] [contenteditable="true"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const boardCollapsedBack = await page.waitFor(
      `document.querySelector('[data-board-orchestrator-composer] [data-echo-floating-composer]')?.getAttribute('data-echo-floating-composer-state') === 'collapsed'`,
      4_000,
    );
    assert(boardCollapsedBack, "Pressing Escape on empty expanded Board composer did not collapse back to resting pill");

    // Enter Board Edit Mode -> verify Add a widget appears ONLY in edit mode, check prompt-first dialog, then test DnD!
    await page.eval(`document.querySelector('button[aria-label="Edit the board"]')?.click()`);
    const editReady = await page.waitFor(
      `Boolean(document.querySelector('button[aria-label="Add a widget"]')) && Boolean(Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done'))`,
      5_000,
    );
    assert(editReady, "Board Edit mode did not activate with Add a widget and Done controls");
    await sleep(250);
    await page.shot("e2e-03b2-board-edit-rest");

    // Open Add a widget dialog inside Edit Mode -> verify prompt-first "Build a new widget" and ZERO starter templates
    await page.eval(`document.querySelector('button[aria-label="Add a widget"]')?.click()`);
    const addDialogReady = await page.waitFor(
      `document.body.innerText.includes('Build a new widget') && document.body.innerText.includes('Build it')`,
      5_000,
    );
    assert(addDialogReady, "Add a widget dialog missing prompt-first 'Build a new widget' bar");
    await sleep(250);
    await page.shot("e2e-03b-add-widget-dialog");
    const addDialogCheck = await page.eval<{ hasBannedTemplates: boolean; hasSections: boolean }>(`(() => {
      const popup = document.querySelector('[data-slot="dialog-popup"]')?.innerText ?? document.body.innerText;
      const banned = ['Live Status', 'Pull Request Tracker', 'Action Queue', 'Blank SDK', 'Starter template'];
      return {
        hasBannedTemplates: banned.some((t) => popup.includes(t)),
        hasSections: popup.includes('Built into Echo') && popup.includes('Built for you') && popup.includes('Build it'),
      };
    })()`);
    assert(!addDialogCheck.hasBannedTemplates, "Add a widget dialog still shows banned starter templates!");
    assert(addDialogCheck.hasSections, "Add a widget dialog missing expected Built into Echo / Built for you / Build it UI");
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Close')?.click()`);
    const addDialogClosed = await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 5_000);
    assert(addDialogClosed, "Add a widget dialog did not close when clicking Close");
    await sleep(250);

    const dragCoords = await page.eval<{
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      beforeOrder: Array<string>;
    } | null>(`(() => {
      const tiles = Array.from(document.querySelectorAll('[data-board-grid] > article'));
      const titles = tiles.map((t) => t.querySelector('h2')?.textContent?.trim() ?? 'Brief');
      const landedTile = tiles.find((t) => t.querySelector('h2')?.textContent?.trim() === 'Landed');
      const inProgTile = tiles.find((t) => t.querySelector('h2')?.textContent?.trim() === 'In progress');
      if (!landedTile || !inProgTile) return null;
      landedTile.scrollIntoView({ block: 'center' });
      const r1 = landedTile.getBoundingClientRect();
      const r2 = inProgTile.getBoundingClientRect();
      return {
        fromX: r1.left + r1.width * 0.5,
        fromY: r1.top + Math.min(40, r1.height * 0.5),
        toX: r2.left + r2.width * 0.45,
        toY: r2.top + Math.min(40, r2.height * 0.5),
        beforeOrder: titles,
      };
    })()`);
    assert(dragCoords !== null, "Could not locate Landed / In progress tiles for DnD test");
    await page.mouse("mousePressed", dragCoords.fromX, dragCoords.fromY, { button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 10; step++) {
      const t = step / 10;
      const mx = dragCoords.fromX + (dragCoords.toX - dragCoords.fromX) * t;
      const my = dragCoords.fromY + (dragCoords.toY - dragCoords.fromY) * t;
      await page.mouse("mouseMoved", mx, my, { button: "left", buttons: 1 });
      await sleep(30);
    }
    await sleep(200);
    await page.shot("e2e-03c-board-dnd-mid");
    const midDragCheck = await page.eval<{
      overflowX: boolean;
      hasScaledTile: boolean;
      clippedTiles: Array<string>;
      hasFullWidgetOverlay: boolean;
      overlayWidth: number;
      renameInputWidth: number;
    }>(`(() => {
      const tiles = Array.from(document.querySelectorAll('[data-board-grid] > article'));
      const clippedTiles = [];
      let hasScaledTile = false;
      for (const tile of tiles) {
        const tf = getComputedStyle(tile).transform;
        if (tf && tf !== 'none') {
          const m = tf.match(/matrix\\(([^)]+)\\)/);
          if (m) {
            const parts = m[1].split(',').map((s) => Number(s.trim()));
            if (Math.abs((parts[0] ?? 1) - 1) > 0.02 || Math.abs((parts[3] ?? 1) - 1) > 0.02) {
              hasScaledTile = true;
            }
          }
        }
        const r = tile.getBoundingClientRect();
        if (r.left < -4 || r.right > window.innerWidth + 4) {
          clippedTiles.push(tile.querySelector('h2')?.textContent?.trim() ?? 'tile');
        }
      }
      const overlayEl = document.querySelector('[data-drag-overlay-widget]');
      const overlayRect = overlayEl?.getBoundingClientRect();
      const overlayText = overlayEl?.textContent ?? '';
      const hasFullWidgetOverlay = Boolean(
        overlayEl &&
        overlayRect &&
        overlayRect.width >= 200 &&
        overlayRect.height >= 70 &&
        overlayText.includes('Landed') &&
        overlayText.includes('Nothing landed yet.')
      );
      const renameWrap = document.querySelector('[data-board-rename-input]');
      const renameInputWidth = renameWrap ? Math.round(renameWrap.getBoundingClientRect().width) : 999;
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasScaledTile,
        clippedTiles,
        hasFullWidgetOverlay,
        overlayWidth: overlayRect ? Math.round(overlayRect.width) : 0,
        renameInputWidth,
      };
    })()`);
    assert(!midDragCheck.overflowX, "Board edit mid-drag triggered horizontal overflow!");
    assert(!midDragCheck.hasScaledTile, "Board edit mid-drag applied scaleX/scaleY distortion to a tile!");
    assert(
      midDragCheck.clippedTiles.length === 0,
      `Board edit mid-drag clipped tiles off-screen: ${midDragCheck.clippedTiles.join(", ")}`,
    );
    assert(
      midDragCheck.hasFullWidgetOverlay,
      `Board DnD DragOverlay must render the actual full widget card (got ${JSON.stringify(midDragCheck)})`,
    );
    assert(
      midDragCheck.renameInputWidth > 0 && midDragCheck.renameInputWidth < 115,
      `Board tab rename input must auto-fit 'Board' instead of fixed w-36 (got width=${midDragCheck.renameInputWidth}px)`,
    );

    await page.mouse("mouseReleased", dragCoords.toX, dragCoords.toY, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(450);
    await page.shot("e2e-03d-board-dnd-after");
    await page.eval(`Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done')?.click()`);
    await sleep(450);

    const afterOrder = await page.eval<Array<string>>(
      `Array.from(document.querySelectorAll('[data-board-grid] > article')).map((t) => t.querySelector('h2')?.textContent?.trim() ?? 'Brief')`,
    );
    const landedIdxAfter = afterOrder.indexOf("Landed");
    const inProgIdxAfter = afterOrder.indexOf("In progress");
    assert(
      landedIdxAfter >= 0 && inProgIdxAfter >= 0 && landedIdxAfter < inProgIdxAfter,
      `Board DnD did not reorder 'Landed' before 'In progress' (before=${JSON.stringify(dragCoords.beforeOrder)}, after=${JSON.stringify(afterOrder)})`,
    );

    // Re-enter Edit Mode briefly to verify "Add a widget" dialog ScrollArea does not inherit rounded corners
    await page.eval(`document.querySelector('button[aria-label="Edit the board"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('button[aria-label="Add a widget"]'))`, 4_000);
    await page.eval(`document.querySelector('button[aria-label="Add a widget"]')?.click()`);
    const galleryDialogReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="dialog-popup"] [data-slot="scroll-area-viewport"]'))`,
      5_000,
    );
    assert(galleryDialogReady, "Add a widget dialog did not open");
    await sleep(250);
    await page.shot("e2e-03e-add-widget-dialog");
    const addDialogRadii = await page.eval<{
      rootTopRight: string;
      rootBottomRight: string;
      viewportTopRight: string;
      viewportBottomRight: string;
    }>(`(() => {
      const vp = document.querySelector('[data-slot="dialog-popup"] [data-slot="scroll-area-viewport"]');
      const root = vp?.parentElement;
      const rs = root ? getComputedStyle(root) : null;
      const vs = vp ? getComputedStyle(vp) : null;
      return {
        rootTopRight: rs?.borderTopRightRadius ?? '',
        rootBottomRight: rs?.borderBottomRightRadius ?? '',
        viewportTopRight: vs?.borderTopRightRadius ?? '',
        viewportBottomRight: vs?.borderBottomRightRadius ?? '',
      };
    })()`);
    assert(
      addDialogRadii.rootTopRight === "0px" &&
        addDialogRadii.rootBottomRight === "0px" &&
        addDialogRadii.viewportTopRight === "0px" &&
        addDialogRadii.viewportBottomRight === "0px",
      `Add a widget dialog ScrollArea still inherits rounded corners: ${JSON.stringify(addDialogRadii)}`,
    );
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Close')?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 3_000);
    await page.eval(`Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done')?.click()`);
    await page.waitFor(`!document.querySelector('button[aria-label="Add a widget"]')`, 3_000);
    await sleep(150);

    // Verify custom board creation + edit-mode Delete board flow (strictly inside edit mode, zero dangling overflow menu)
    await page.eval(`document.querySelector('main header button[aria-label="New board"]')?.click()`);
    const newBoardDialogReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="dialog-popup"] input'))`,
      4_000,
    );
    assert(newBoardDialogReady, "New board dialog did not open");
    await page.eval(`(() => {
      const inp = document.querySelector('[data-slot="dialog-popup"] input');
      if (!inp) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(inp, 'Ops');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.waitFor(
      `(() => { const b = Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((el) => (el.textContent ?? '').trim() === 'Create board'); return Boolean(b && !b.disabled); })()`,
      3_000,
    );
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => (b.textContent ?? '').trim() === 'Create board')?.click()`);
    const opsBoardActive = await page.waitFor(
      `location.pathname === '/echo/boards/ops' && (document.querySelector('main header')?.innerText ?? '').includes('Ops') && !document.querySelector('main header button[aria-label="Delete board"]')`,
      5_000,
    );
    assert(opsBoardActive, "Custom board 'Ops' did not open cleanly without Delete button in view mode");
    await sleep(250);
    await page.eval(`document.querySelector('main header button[aria-label="Edit the board"]')?.click()`);
    const boardDeleteInEditReady = await page.waitFor(
      `Boolean(document.querySelector('main header button[aria-label="Delete board"]')) && !document.querySelector('main header button[aria-label^="Board options"]')`,
      4_000,
    );
    assert(boardDeleteInEditReady, "Custom board edit mode must expose Delete board directly without a dangling overflow menu");
    await page.eval(`document.querySelector('main header button[aria-label="Delete board"]')?.click()`);
    const deleteBoardDialogReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="alert-dialog-popup"]'))`,
      4_000,
    );
    assert(deleteBoardDialogReady, "Delete board confirmation dialog did not open");
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="alert-dialog-popup"] button')).find((b) => (b.textContent ?? '').trim() === 'Delete board')?.click()`);
    const opsBoardDeleted = await page.waitFor(
      `(location.pathname === '/echo' || location.pathname === '/echo/board') && !document.querySelector('main header')?.innerText.includes('Ops')`,
      5_000,
    );
    assert(opsBoardDeleted, "Deleting custom board 'Ops' did not remove it and return to default Board");

    // Verify Project Board has clean header (NO redundant project breadcrumb, NO 'Settings and rules' tab)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/board`, 1000);
    await page.waitFor(`document.body.innerText.includes('Viewer review')`, 8_000);
    await page.shot("e2e-04-project-board");
    const projBoardCheck = await page.eval<{
      hasGoal: boolean;
      headerText: string;
    }>(`(() => ({
      hasGoal: document.body.innerText.includes('Viewer review'),
      headerText: document.querySelector('main header')?.innerText ?? '',
    }))()`);
    assert(projBoardCheck.hasGoal, "Project board missing created goal");
    assert(
      !projBoardCheck.headerText.includes("Settings and rules") &&
        !projBoardCheck.headerText.includes("Loftline"),
      `Project Board header still has redundant project prefix or 'Settings and rules' button: ${JSON.stringify(projBoardCheck)}`,
    );

    // Verify ProjectSwitcher order: Orchestrator first, Project settings below Add repository, NO "Waiting on you" group
    await page.eval(`document.querySelector('button[aria-label$="pages and project switcher"]')?.click()`);
    const switcherMenuReady = await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
    assert(switcherMenuReady, "ProjectSwitcher dropdown did not open");
    await sleep(150);
    await page.shot("e2e-04b-project-switcher");
    const switcherCheck = await page.eval<{
      items: Array<string>;
      groupLabels: Array<string>;
    }>(`(() => {
      const popup = document.querySelector('[data-slot="menu-popup"]');
      const items = Array.from(popup?.querySelectorAll('[role="menuitem"]') ?? []).map((el) => (el.textContent ?? '').trim());
      const groupLabels = Array.from(popup?.querySelectorAll('[data-slot="menu-group-label"]') ?? []).map((el) => (el.textContent ?? '').trim());
      return { items, groupLabels };
    })()`);
    assert(
      switcherCheck.items[0] === "Orchestrator",
      `ProjectSwitcher first item must be Orchestrator (got: ${JSON.stringify(switcherCheck.items)})`,
    );
    const addRepoIdx = switcherCheck.items.indexOf("Add repository");
    const projSettingsIdx = switcherCheck.items.indexOf("Project settings");
    assert(
      addRepoIdx >= 0 && projSettingsIdx === addRepoIdx + 1,
      `Project settings must sit directly after Add repository: ${JSON.stringify(switcherCheck.items)}`,
    );
    assert(
      !switcherCheck.groupLabels.includes("Waiting on you"),
      `ProjectSwitcher must not render a separate 'Waiting on you' section: ${JSON.stringify(switcherCheck.groupLabels)}`,
    );
    // Navigate via Orchestrator item in ProjectSwitcher & verify Project Orchestrator header + Actions surface + bottom-pinned sidebar shelf
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]')).find((el) => (el.textContent ?? '').trim() === 'Orchestrator')?.click()`);
    const projOrchReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-view][data-echo-orch-scope="${seeded.projectId}"] [contenteditable="true"]'))`,
      12_000,
    );
    assert(projOrchReady, "Clicking Orchestrator in ProjectSwitcher did not open Project Orchestrator");
    await page.eval(`(() => {
      const toggle = document.querySelector('[data-right-panel-toggle]');
      if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
    })()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-surface-launcher], [data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await sleep(250);
    const projOrchCheck = await page.eval<{
      hasBackBoardBtn: boolean;
      hasBrainIconInCrumb: boolean;
      headerTop: number;
      tabbarTop: number;
      headerHeight: number;
      tabbarHeight: number;
    }>(`(() => {
      const view = document.querySelector('[data-echo-orchestrator-view]');
      const header = view?.querySelector('header');
      const tabbar = view?.querySelector('[data-right-panel-tabbar]');
      const hr = header?.getBoundingClientRect();
      const tr = tabbar?.getBoundingClientRect();
      return {
        hasBackBoardBtn: Array.from(header?.querySelectorAll('button') ?? []).some((b) => (b.textContent ?? '').trim() === 'Board'),
        hasBrainIconInCrumb: Boolean(header?.querySelector('nav[aria-label="Orchestrator path"] svg')),
        headerTop: Math.round(hr?.top ?? -1),
        tabbarTop: Math.round(tr?.top ?? -1),
        headerHeight: Math.round(hr?.height ?? -1),
        tabbarHeight: Math.round(tr?.height ?? -1),
      };
    })()`);
    assert(
      !projOrchCheck.hasBackBoardBtn &&
        !projOrchCheck.hasBrainIconInCrumb &&
        projOrchCheck.headerTop === projOrchCheck.tabbarTop &&
        Math.abs(projOrchCheck.headerHeight - projOrchCheck.tabbarHeight) <= 1,
      `Project OrchestratorView header check failed: ${JSON.stringify(projOrchCheck)}`,
    );
    await page.shot("e2e-04c-project-orchestrator");
    // Return to Project Board for remaining project board checks
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/board`, 800);
    await page.waitFor(`document.body.innerText.includes('Viewer review')`, 8_000);

    // Verify New Goal dialog layout (clean stacked Due date + non-overflowing segmented toggles!)
    await page.eval(`Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.includes('New goal'))?.click()`);
    const newGoalDialogReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="dialog-popup"] input#echo-new-goal-due'))`,
      4_000,
    );
    assert(newGoalDialogReady, "New goal dialog did not open from Project Board");
    await sleep(200);
    await page.shot("e2e-06a-new-goal-dialog");
    const newGoalLayout = await page.eval<{
      togglesFit: boolean;
      dueStackedCleanly: boolean;
    }>(`(() => {
      const popup = document.querySelector('[data-slot="dialog-popup"]');
      const toggles = Array.from(popup?.querySelectorAll('[data-slot="toggle-group"] [data-slot="toggle"]') ?? []);
      const togglesFit = toggles.length === 3 && toggles.every((el) => el.scrollWidth <= el.clientWidth + 1);
      const dueLabel = popup?.querySelector('label[for="echo-new-goal-due"]');
      const dueInput = popup?.querySelector('input#echo-new-goal-due');
      const dueStackedCleanly = Boolean(
        dueLabel && dueInput && dueInput.getBoundingClientRect().top >= dueLabel.getBoundingClientRect().bottom - 1
      );
      return { togglesFit, dueStackedCleanly };
    })()`);
    assert(
      newGoalLayout.togglesFit && newGoalLayout.dueStackedCleanly,
      `New goal dialog layout broken: ${JSON.stringify(newGoalLayout)}`,
    );
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Cancel')?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 3_000);
    await sleep(150);

    // Verify legacy /echo/projects/:id/rules redirects cleanly into Settings -> Projects overlay (with Rules embedded!)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/rules`, 1400);
    await page.shot("e2e-05-rules");
    const rulesRedirectInfo = await page.eval<{
      pathname: string;
      inSettingsModal: boolean;
      breadcrumbText: string;
      text: string;
    }>(`(() => ({
      pathname: location.pathname,
      inSettingsModal: Boolean(document.querySelector('[data-app-modal]')),
      breadcrumbText: document.querySelector('[data-app-modal] header nav')?.textContent ?? '',
      text: document.querySelector('[data-app-modal]')?.innerText ?? '',
    }))()`);
    assert(
      rulesRedirectInfo.pathname === "/settings/projects" &&
        rulesRedirectInfo.inSettingsModal &&
        rulesRedirectInfo.breadcrumbText.includes("Projects") &&
        rulesRedirectInfo.breadcrumbText.includes("Loftline"),
      `Project rules did not open inside Settings -> Projects overlay: ${JSON.stringify(rulesRedirectInfo)}`,
    );
    await page.eval(`(() => {
      const vp = document.querySelector('[data-app-modal] [data-settings-page-scroll]');
      if (vp) vp.scrollTop = vp.scrollHeight;
    })()`);
    await sleep(300);
    await page.shot("e2e-05b-rules-bottom");
    assert(!rulesRedirectInfo.text.includes("ActionGate"), "Rules in Settings -> Projects still leaks 'ActionGate' jargon!");
    assert(rulesRedirectInfo.text.includes("Handle small things itself"), "Settings -> Projects missing 'Handle small things itself'");
    assert(
      rulesRedirectInfo.text.includes("Always run typecheck before proposing a merge"),
      "Manually created rule missing in Settings -> Projects",
    );

    // Click 'Projects' in Settings breadcrumb -> overview shows Loftline and hides ALL internal Echo workspaces!
    await page.eval(`Array.from(document.querySelectorAll('[data-app-modal] header button')).find((b) => b.textContent?.trim() === 'Projects')?.click()`);
    await sleep(400);
    await page.shot("e2e-05c-settings-projects");
    const projectsOverviewText = await page.eval<string>("document.querySelector('[data-app-modal]')?.innerText ?? ''");
    assert(
      projectsOverviewText.includes("Loftline") &&
        !projectsOverviewText.includes("Echo Home Orchestrator") &&
        !projectsOverviewText.includes("Echo Orchestrator —") &&
        !projectsOverviewText.includes("Widget · "),
      `Settings -> Projects overview leaked internal Echo workspaces or missed Loftline: ${projectsOverviewText.slice(0, 400)}`,
    );

    // Verify Goal page (clean icon-only Pause + Edit header with NO overflow menu; Delete goal lives strictly inside Edit mode!)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/goals/${seeded.goalId}`, 1400);
    await page.shot("e2e-06-goal");
    const goalHeaderCheck = await page.eval<{
      hasCheckText: boolean;
      hasRunNow: boolean;
      headerHasMetBadge: boolean;
      pauseBtnIconOnly: boolean;
      editBtnIconOnly: boolean;
      noOverflowMenuInView: boolean;
      noDeleteInView: boolean;
    }>(`(() => {
      const header = document.querySelector('main header');
      const pauseBtn = header?.querySelector('button[aria-label="Pause goal"], button[aria-label="Resume goal"]');
      const editBtn = header?.querySelector('button[aria-label="Edit goal"]');
      const optBtn = header?.querySelector('button[aria-label="Goal options"]');
      const delBtn = header?.querySelector('button[aria-label="Delete goal"]');
      const pr = pauseBtn?.getBoundingClientRect();
      const er = editBtn?.getBoundingClientRect();
      return {
        hasCheckText: document.body.innerText.includes('Per-frame render suite passes under 16ms'),
        hasRunNow: document.body.innerText.includes('Run now'),
        headerHasMetBadge: /\\d+\\/\\d+\\s+met/i.test(header?.textContent ?? '') || Boolean(header?.querySelector('[data-slot="badge"]')),
        pauseBtnIconOnly: Boolean(pauseBtn && (pauseBtn.textContent ?? '').trim() === '' && pr && Math.round(pr.width) === 28 && Math.round(pr.height) === 28),
        editBtnIconOnly: Boolean(editBtn && (editBtn.textContent ?? '').trim() === '' && er && Math.round(er.width) === 28 && Math.round(er.height) === 28),
        noOverflowMenuInView: !optBtn,
        noDeleteInView: !delBtn,
      };
    })()`);
    assert(
      goalHeaderCheck.hasCheckText &&
        goalHeaderCheck.hasRunNow &&
        !goalHeaderCheck.headerHasMetBadge &&
        goalHeaderCheck.pauseBtnIconOnly &&
        goalHeaderCheck.editBtnIconOnly &&
        goalHeaderCheck.noOverflowMenuInView &&
        goalHeaderCheck.noDeleteInView,
      `Goal page header check failed: ${JSON.stringify(goalHeaderCheck)}`,
    );
    // Enter Goal edit mode -> Delete goal + Done appear cleanly, then exit via Done
    await page.eval(`document.querySelector('main header button[aria-label="Edit goal"]')?.click()`);
    const goalEditControlsReady = await page.waitFor(
      `Boolean(document.querySelector('main header button[aria-label="Delete goal"]')) && Array.from(document.querySelectorAll('main header button')).some((b) => (b.textContent ?? '').trim() === 'Done')`,
      3_000,
    );
    assert(goalEditControlsReady, "Goal edit mode did not expose Delete goal and Done controls");
    await page.eval(`Array.from(document.querySelectorAll('main header button')).find((b) => (b.textContent ?? '').trim() === 'Done')?.click()`);
    await page.waitFor(`!document.querySelector('main header button[aria-label="Delete goal"]')`, 3_000);
    console.log("[e2e] PASS 6/10: Project, Goal, Check edit, Rules, and Board flows verified end-to-end.");

    // 7. Dedicated Widget Builder Thread + Completed-Only Board Placement + Settings Overlay Widgets & Split Studio
    const homeSettingsFile = Path.join(echoHome, "orchestrators", "home", ".claude", "settings.local.json");
    assert(Fs.existsSync(homeSettingsFile), `Expected Home orchestrator settings at ${homeSettingsFile}`);
    const homeClaudeSettings = JSON.parse(Fs.readFileSync(homeSettingsFile, "utf8")) as {
      permissions?: {
        disableBypassPermissionsMode?: string;
        disableAutoMode?: string;
        allow?: Array<string>;
        deny?: Array<string>;
      };
    };
    assert(
      homeClaudeSettings.permissions?.disableBypassPermissionsMode === "disable" &&
        homeClaudeSettings.permissions?.disableAutoMode === "disable",
      `Home orchestrator .claude/settings.local.json missing locked bypass/auto mode disables: ${JSON.stringify(homeClaudeSettings)}`,
    );
    for (const deniedTool of ["Bash(*)", "Read(*)", "Grep(*)", "Edit(*)", "Write(*)"]) {
      assert(
        homeClaudeSettings.permissions?.deny?.includes(deniedTool),
        `Home orchestrator .claude/settings.local.json missing deny rule for ${deniedTool}`,
      );
    }

    const homeMcpFile = Path.join(echoHome, "orchestrators", "home", ".mcp.json");
    assert(Fs.existsSync(homeMcpFile), `Expected Home .mcp.json at ${homeMcpFile}`);
    const homeMcpCfg = JSON.parse(Fs.readFileSync(homeMcpFile, "utf8")) as {
      mcpServers?: { echo?: { headers?: { Authorization?: string } } };
    };
    const homeAuthHeader = homeMcpCfg.mcpServers?.echo?.headers?.Authorization ?? "";
    assert(homeAuthHeader.startsWith("Bearer "), "Missing Home MCP bearer token");

    // Verify Streamable HTTP MCP transport routes on real Master server:
    // GET /api/echo/mcp MUST return 405 (never fall through to GET * SPA index.html!), DELETE MUST return 204.
    const mcpGetRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "GET",
      headers: { accept: "text/event-stream", authorization: homeAuthHeader },
    });
    assert(
      mcpGetRes.status === 405,
      `Expected GET /api/echo/mcp to return 405 Method Not Allowed (not SPA index.html), got ${mcpGetRes.status}`,
    );
    const mcpDeleteRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "DELETE",
      headers: { authorization: homeAuthHeader },
    });
    assert(
      mcpDeleteRes.status === 204,
      `Expected DELETE /api/echo/mcp to return 204 No Content, got ${mcpDeleteRes.status}`,
    );

    // Verify Echo registered `mcpServers.echo` inside T3 Code's native per-project ServerSettings
    // (required for Codex, Claude, ACP, Cursor, OpenCode) with bearer token redacted in settings.json.
    const settingsJsonFile = [
      Path.join(baseDir, "userdata", "settings.json"),
      Path.join(baseDir, "settings.json"),
    ].find((candidate) => Fs.existsSync(candidate));
    assert(Boolean(settingsJsonFile), `Expected T3 settings.json under ${baseDir}`);
    const settingsRawText = Fs.readFileSync(settingsJsonFile!, "utf8");
    const homeRawToken = homeAuthHeader.replace(/^Bearer\s+/i, "");
    assert(
      !settingsRawText.includes(homeRawToken),
      "T3 settings.json must NEVER store the Echo MCP bearer token in plaintext!",
    );
    const settingsParsed = JSON.parse(settingsRawText) as {
      projectSettingsOverrides?: Record<
        string,
        {
          mcpServers?: {
            echo?: {
              enabled?: boolean;
              transport?: {
                type?: string;
                url?: string;
                headers?: Array<{ name: string; value: string; sensitive?: boolean; valueRedacted?: boolean }>;
              };
            };
          };
        }
      >;
    };
    const registeredEchoEntries = Object.values(settingsParsed.projectSettingsOverrides ?? {}).filter(
      (entry) =>
        entry.mcpServers?.echo?.enabled === true &&
        entry.mcpServers.echo.transport?.type === "http" &&
        entry.mcpServers.echo.transport.url === `${baseUrl}/api/echo/mcp` &&
        entry.mcpServers.echo.transport.headers?.some(
          (h) => h.name === "Authorization" && h.sensitive === true && h.valueRedacted === true && h.value === "",
        ),
    );
    assert(
      registeredEchoEntries.length >= 2,
      `Expected at least Home + Project Echo MCP registrations in T3 settings.json, found ${registeredEchoEntries.length}: ${settingsRawText}`,
    );

    const callMcp = async (auth: string, name: string, args: Record<string, unknown>, expectError = false) => {
      const res = await fetch(`${baseUrl}/api/echo/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        signal: AbortSignal.timeout(45_000),
      }).catch((err) => {
        throw new Error(
          `MCP ${name} fetch failed: ${err instanceof Error ? err.message : String(err)}\nServer logs tail:\n${combinedLogs.slice(-2000)}`,
        );
      });
      const json = (await res.json()) as {
        error?: { message?: string };
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      if (expectError) {
        assert(Boolean(json.error || json.result?.isError), `Expected MCP ${name} to fail, got: ${JSON.stringify(json)}`);
        return json;
      }
      assert(!json.error && !json.result?.isError, `MCP ${name} failed: ${JSON.stringify(json)}`);
      return JSON.parse(json.result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
    };

    // Home orchestrator MUST reject direct echo_upsert_widget and instead delegate via echo_build_widget!
    await callMcp(homeAuthHeader, "echo_upsert_widget", { slug: "fip-radio", commitMessage: "nope", files: {} }, true);
    const buildStarted = await callMcp(homeAuthHeader, "echo_build_widget", {
      slug: "fip-radio",
      prompt: "Build a French FIP Radio live audio widget",
      placeOnHomeBoard: true,
    });
    assert(
      buildStarted.slug === "fip-radio" &&
        buildStarted.status === "building" &&
        typeof buildStarted.builderThreadId === "string" &&
        buildStarted.settingsPath === "/settings/widgets/fip-radio",
      `echo_build_widget returned unexpected response: ${JSON.stringify(buildStarted)}`,
    );

    // Verify dedicated widget builder workspace + locked permissions + separate MCP token
    const builderSettingsFile = Path.join(echoHome, "widget-builders", "fip-radio", ".claude", "settings.local.json");
    assert(Fs.existsSync(builderSettingsFile), `Expected widget builder settings at ${builderSettingsFile}`);
    const builderMcpFile = Path.join(echoHome, "widget-builders", "fip-radio", ".mcp.json");
    assert(Fs.existsSync(builderMcpFile), `Expected widget builder .mcp.json at ${builderMcpFile}`);
    const builderAuthHeader =
      (JSON.parse(Fs.readFileSync(builderMcpFile, "utf8")) as {
        mcpServers?: { echo?: { headers?: { Authorization?: string } } };
      }).mcpServers?.echo?.headers?.Authorization ?? "";
    assert(builderAuthHeader.startsWith("Bearer ") && builderAuthHeader !== homeAuthHeader, "Widget builder must have its own isolated MCP token");

    // CRITICAL: While status === "building", widget MUST NOT appear on Home Board AND boards.placeWidget MUST reject it!
    await page.goto(`${baseUrl}/echo`, 1200);
    const buildingBoardCheck = await page.eval<{
      fipShownOnBoard: boolean;
      builderLeakedToSidebar: boolean;
      placeRejected: boolean;
      sidebarText: string;
    }>(`(async () => {
      const boardGridText = document.querySelector('[data-board-grid]')?.innerText ?? '';
      const sidebarText = document.querySelector('[data-app-sidebar]')?.innerText ?? '';
      const snapRes = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'echo.sync.snapshot', payload: {} }),
      });
      const snap = (await snapRes.json()).result;
      const fip = snap.widgets.find((w) => w.slug === 'fip-radio');
      const placeRes = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.boards.placeWidget',
          payload: {
            mutationId: 'e2e_place_building_' + Date.now(),
            boardId: 'board_home_default',
            widgetId: fip.id,
            size: 'l',
          },
        }),
      });
      const placeJson = await placeRes.json();
      return {
        fipShownOnBoard: boardGridText.includes('FIP Radio') || boardGridText.includes('fip-radio'),
        builderLeakedToSidebar: sidebarText.includes('Widget ·') || sidebarText.includes('fip-radio'),
        placeRejected: placeJson.ok === false,
        sidebarText: sidebarText.slice(0, 600),
      };
    })()`);
    assert(!buildingBoardCheck.fipShownOnBoard, "Widget appeared on Board BEFORE build completed!");
    assert(
      !buildingBoardCheck.builderLeakedToSidebar,
      `Dedicated widget builder thread leaked into Home sidebar! Sidebar text: ${JSON.stringify(buildingBoardCheck.sidebarText)}`,
    );
    assert(buildingBoardCheck.placeRejected, "boards.placeWidget did not reject a building widget!");

    // Open Settings Overlay Widget Studio while building -> verify Building card + dedicated Builder Thread inside modal!
    await page.goto(`${baseUrl}/settings/widgets/fip-radio`, 1500);
    const studioBuildingReady = await page.waitFor(
      `Boolean(document.querySelector('[data-app-modal]')) && document.body.innerText.includes('Building your widget')`,
      8_000,
    );
    assert(studioBuildingReady, "Settings Overlay Widget Studio did not show building state for fip-radio");
    await sleep(400);
    await page.shot("e2e-07-studio-building");

    // Failed build attempt via widget builder token MUST stay 'building' and NOT appear on any board!
    const failedUpsert = await callMcp(builderAuthHeader, "echo_upsert_widget", {
      slug: "fip-radio",
      commitMessage: "Broken draft manifest",
      files: {
        "widget.json": JSON.stringify({ id: "fip-radio", title: "Broken" }),
        "index.ts": `export default {};`,
      },
    });
    assert(
      failedUpsert.completed === false && failedUpsert.placedOnBoardId === null && failedUpsert.status === "building",
      `Broken build should remain building and off-board: ${JSON.stringify(failedUpsert)}`,
    );

    // Complete build via dedicated widget builder token -> validates, refreshes, and auto-places on Home Board!
    const fipUpsert = await callMcp(builderAuthHeader, "echo_upsert_widget", {
      slug: "fip-radio",
      commitMessage: "Create FIP Radio live audio widget",
      files: {
        "widget.json": JSON.stringify(
          {
            schemaVersion: 1,
            id: "fip-radio",
            title: "FIP Radio",
            description: "Listen to Radio France FIP live streams",
            icon: "radio",
            defaultSize: "l",
            sizes: ["s", "l", "xl"],
            refreshSeconds: 3600,
            capabilities: {},
          },
          null,
          2,
        ),
        "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk";
export default defineWidget({
  async read() {
    return {
      stations: [
        { label: "FIP", streamUrl: "https://icecast.radiofrance.fr/fip-hifi.aac" },
        { label: "FIP Jazz", streamUrl: "https://icecast.radiofrance.fr/fipjazz-hifi.aac" },
        { label: "FIP Rock", streamUrl: "https://icecast.radiofrance.fr/fiprock-hifi.aac" },
        { label: "FIP Groove", streamUrl: "https://icecast.radiofrance.fr/fipgroove-hifi.aac" },
        { label: "FIP Electro", streamUrl: "https://icecast.radiofrance.fr/fipelectro-hifi.aac" },
      ],
    };
  },
  render(data) {
    return ui.audio({
      title: "FIP — Radio France",
      subtitle: "Live eclectic radio",
      streamUrl: data.stations[0].streamUrl,
      stations: data.stations,
    });
  },
});`,
      },
    });
    assert(
      fipUpsert.status === "ok" &&
        fipUpsert.completed === true &&
        fipUpsert.refreshed === true &&
        fipUpsert.placedOnBoardId === "board_home_default",
      `Dedicated widget builder FIP Radio upsert failed: ${JSON.stringify(fipUpsert)}`,
    );

    const fipCheck = await callMcp(builderAuthHeader, "echo_check_widget", { slug: "fip-radio" });
    assert(fipCheck.ok === true, `Widget builder echo_check_widget failed: ${JSON.stringify(fipCheck)}`);

    const fipRead = await callMcp(builderAuthHeader, "echo_read_widget", { slug: "fip-radio" });
    const fipFiles = (fipRead.files ?? {}) as Record<string, string>;
    assert(
      typeof fipFiles["index.ts"] === "string" && fipFiles["index.ts"].includes("ui.audio"),
      `Widget builder echo_read_widget missing index.ts: ${JSON.stringify(fipRead)}`,
    );

    // Verify completed FIP Radio snaps LIVE inside Settings Overlay Split Studio (with embedded dedicated builder thread!)
    const fipStudioReady = await page.waitFor(
      `Boolean(document.querySelector('[data-app-modal] audio')) && Boolean(document.querySelector('[data-app-modal] [data-echo-orchestrator-chat] [contenteditable="true"]'))`,
      12_000,
    );
    assert(fipStudioReady, "Settings Overlay Split Studio did not render live FIP Radio audio + dedicated builder ChatView");
    await sleep(400);
    await page.shot("e2e-07b-fip-radio-widget");
    const fipStudio = await page.eval<{
      inSettingsModal: boolean;
      hasAudio: boolean;
      hasBuilderChat: boolean;
      builderModeHidden: boolean;
      hasOldDraftBtn: boolean;
      leftHeaderTop: number;
      leftHeaderHeight: number;
      rightHeaderTop: number;
      rightHeaderHeight: number;
    }>(`(() => {
      const modal = document.querySelector('[data-app-modal]');
      const builderPane = modal?.querySelector('[data-echo-orchestrator-chat]');
      const modeBlocks = Array.from(builderPane?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
      const leftHeader = modal?.querySelector('nav[aria-label="Settings breadcrumb"]')?.closest('header')?.getBoundingClientRect();
      const rightHeader = modal?.querySelector('aside[aria-label="Widget builder"] > header')?.getBoundingClientRect();
      return {
        inSettingsModal: Boolean(modal),
        hasAudio: Boolean(modal?.querySelector('audio')),
        hasBuilderChat: Boolean(builderPane?.querySelector('[contenteditable="true"]')),
        builderModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
        hasOldDraftBtn: document.body.innerText.includes('Draft in orchestrator'),
        leftHeaderTop: Math.round(leftHeader?.top ?? -1),
        leftHeaderHeight: Math.round(leftHeader?.height ?? -1),
        rightHeaderTop: Math.round(rightHeader?.top ?? -100),
        rightHeaderHeight: Math.round(rightHeader?.height ?? -100),
      };
    })()`);
    assert(
      fipStudio.inSettingsModal &&
        fipStudio.hasAudio &&
        fipStudio.hasBuilderChat &&
        fipStudio.builderModeHidden &&
        !fipStudio.hasOldDraftBtn &&
        Math.abs(fipStudio.leftHeaderTop - fipStudio.rightHeaderTop) <= 1 &&
        Math.abs(fipStudio.leftHeaderHeight - fipStudio.rightHeaderHeight) <= 1,
      `Settings Overlay Split Studio check failed: ${JSON.stringify(fipStudio)}`,
    );

    // Measure Settings breadcrumb coordinates on /settings/widgets/fip-radio before clicking 'Widgets'
    const studioBreadcrumbRects = await page.eval<{
      settings: { left: number; top: number; width: number; height: number };
      sep1: { left: number; top: number; right: number };
      widgets: { left: number; top: number; right: number; width: number; height: number };
      sep2: { left: number; top: number };
    } | null>(`(() => {
      const items = Array.from(document.querySelectorAll('[data-app-modal] header nav[aria-label="Settings breadcrumb"] ol > li'));
      if (items.length < 4) return null;
      const toBox = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, width: r.width, height: r.height };
      };
      const widgetsEl = items[2].querySelector('button') ?? items[2];
      return {
        settings: toBox(items[0]),
        sep1: toBox(items[1]),
        widgets: toBox(widgetsEl),
        sep2: toBox(items[3]),
      };
    })()`);
    assert(studioBreadcrumbRects !== null, "Settings breadcrumb missing expected items on /settings/widgets/fip-radio");
    const gapBeforeWidgets = studioBreadcrumbRects.widgets.left - studioBreadcrumbRects.sep1.right;
    const gapAfterWidgets = studioBreadcrumbRects.sep2.left - studioBreadcrumbRects.widgets.right;
    assert(
      Math.abs(gapBeforeWidgets - gapAfterWidgets) <= 1,
      `Widget breadcrumb spacing must be symmetrical around 'Widgets': before=${gapBeforeWidgets}, after=${gapAfterWidgets}`,
    );

    // Click 'Widgets' in Settings Overlay breadcrumb -> navigates cleanly to /settings/widgets inside Settings modal!
    const widgetsCrumbWorked = await page.eval<boolean>(`(async () => {
      const modal = document.querySelector('[data-app-modal]');
      const btn = Array.from(modal?.querySelectorAll('header button') ?? []).find((b) => b.textContent?.trim() === 'Widgets');
      if (!btn) return false;
      btn.click();
      await new Promise((r) => setTimeout(r, 500));
      return location.pathname === '/settings/widgets';
    })()`);
    assert(widgetsCrumbWorked, "Clicking 'Widgets' breadcrumb in Settings Overlay Studio did not navigate to /settings/widgets");
    await sleep(300);
    await page.shot("e2e-07a-widgets-library");
    const libraryBreadcrumbRects = await page.eval<{
      settings: { left: number; top: number; width: number; height: number };
      sep1: { left: number; top: number; right: number };
      widgets: { left: number; top: number; width: number; height: number };
    } | null>(`(() => {
      const items = Array.from(document.querySelectorAll('[data-app-modal] header nav[aria-label="Settings breadcrumb"] ol > li'));
      if (items.length < 3) return null;
      const toBox = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, width: r.width, height: r.height };
      };
      return {
        settings: toBox(items[0]),
        sep1: toBox(items[1]),
        widgets: toBox(items[2]),
      };
    })()`);
    assert(libraryBreadcrumbRects !== null, "Settings breadcrumb missing expected items on /settings/widgets");
    assert(
      Math.abs(studioBreadcrumbRects.settings.left - libraryBreadcrumbRects.settings.left) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.settings.top - libraryBreadcrumbRects.settings.top) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.sep1.left - libraryBreadcrumbRects.sep1.left) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.widgets.left - libraryBreadcrumbRects.widgets.left) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.widgets.top - libraryBreadcrumbRects.widgets.top) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.widgets.width - libraryBreadcrumbRects.widgets.width) <= 0.5 &&
        Math.abs(studioBreadcrumbRects.widgets.height - libraryBreadcrumbRects.widgets.height) <= 0.5,
      `Settings/Widgets breadcrumb shifted between /settings/widgets/$slug and /settings/widgets: studio=${JSON.stringify(studioBreadcrumbRects)}, library=${JSON.stringify(libraryBreadcrumbRects)}`,
    );
    await page.waitFor(
      `(() => { const t = document.querySelector('[data-app-modal]')?.innerText ?? ''; return t.includes('Release pulse') && t.includes('FIP Radio') && t.includes('Build widget'); })()`,
      5_000,
    );
    const libText = await page.eval<string>("document.querySelector('[data-app-modal]')?.innerText ?? ''");
    assert(
      libText.includes("Widgets") &&
        libText.includes("Release pulse") &&
        libText.includes("FIP Radio") &&
        libText.includes("By project") &&
        libText.includes("Build widget"),
      `Settings Overlay Widgets Library (/settings/widgets) missing expected widgets or 'Build widget' control: ${libText.slice(0, 600)}`,
    );
    const settingsNavOrder = await page.eval<{
      hasEchoHeading: boolean;
      widgetsRightAfterSnapshots: boolean;
    }>(`(() => {
      const nav = document.querySelector('[data-app-modal] nav[role="navigation"]');
      const headings = Array.from(nav?.querySelectorAll('h3') ?? [])
        .filter((h) => !h.className.includes('sr-only'))
        .map((h) => h.textContent?.trim());
      const sections = Array.from(nav?.querySelectorAll('[data-settings-section]') ?? []).map((el) =>
        el.getAttribute('data-settings-section')
      );
      const snapIdx = sections.indexOf('/settings/snap-shot');
      const widgIdx = sections.indexOf('/settings/widgets');
      return {
        hasEchoHeading: headings.includes('Echo'),
        widgetsRightAfterSnapshots: snapIdx >= 0 && widgIdx === snapIdx + 1,
      };
    })()`);
    assert(
      !settingsNavOrder.hasEchoHeading && settingsNavOrder.widgetsRightAfterSnapshots,
      `Settings sidebar must omit 'Echo' group heading and place Widgets directly below Snapshots: ${JSON.stringify(settingsNavOrder)}`,
    );

    // Verify legacy /echo/widgets/fip-radio cleanly redirects to /settings/widgets/fip-radio
    await page.goto(`${baseUrl}/echo/widgets/fip-radio`, 1000);
    const redirectedPath = await page.eval<string>("location.pathname");
    assert(
      redirectedPath === "/settings/widgets/fip-radio",
      `Expected /echo/widgets/fip-radio to redirect to /settings/widgets/fip-radio, got ${redirectedPath}`,
    );

    await page.goto(`${baseUrl}/settings/widgets/${seeded.widgetSlug}`, 1500);
    await page.shot("e2e-07-widget-studio");
    const widgetText = await page.eval<string>("document.querySelector('[data-app-modal]')?.innerText ?? ''");
    assert(widgetText.includes("Release pulse"), "Settings Overlay Widget Studio missing Release pulse");
    assert(!widgetText.includes("needs_approval"), "Widget Studio leaked raw snake_case 'needs_approval'");
    assert(widgetText.includes("Add to board"), "Widget Studio missing 'Add to board' control");

    // NOW visit Home Board -> completed FIP Radio widget IS automatically placed and playable on the Board!
    await page.goto(`${baseUrl}/echo`, 1400);
    await page.shot("e2e-07c-home-with-fip-radio");
    const fipBoardCheck = await page.eval<{ hasFipTitle: boolean; hasAudioEl: boolean; hasPlayBtn: boolean }>(`(() => ({
      hasFipTitle: document.body.innerText.includes('FIP Radio') && document.body.innerText.includes('FIP — Radio France'),
      hasAudioEl: Boolean(document.querySelector('audio')),
      hasPlayBtn: Boolean(document.querySelector('button[aria-label*="Play"]')),
    }))()`);
    assert(
      fipBoardCheck.hasFipTitle && fipBoardCheck.hasAudioEl && fipBoardCheck.hasPlayBtn,
      `Completed FIP Radio widget did not appear live on Home Board: ${JSON.stringify(fipBoardCheck)}`,
    );
    console.log("[e2e] PASS 7/10: Settings Overlay Widgets + Split Studio, dedicated widget builder thread, completed-only board placement, and FIP Radio verified.");

    // 8. Settings Overlay backdrop preservation over Echo routes + Environments, Labs, Access & About
    // Open Settings via SPA navigation from Home Board (/echo) and assert Home Board stays mounted in place!
    const homeSettingsBackdrop = await page.eval<{
      opened: boolean;
      pathname: string;
      sameShellNode: boolean;
      shellInert: boolean;
      shellWidth: number;
      shellHeight: number;
      hasHomeContentBehind: boolean;
    }>(`(async () => {
      const shellBefore = document.querySelector('[data-echo-route-shell]');
      window.__echoBgShell = shellBefore;
      const menuBtn = document.querySelector('button[aria-label="Settings and environments"]');
      if (!menuBtn) return { opened: false, pathname: location.pathname, sameShellNode: false, shellInert: false, shellWidth: 0, shellHeight: 0, hasHomeContentBehind: false };
      menuBtn.click();
      await new Promise((r) => setTimeout(r, 250));
      const settingsItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings');
      if (!settingsItem) return { opened: false, pathname: location.pathname, sameShellNode: false, shellInert: false, shellWidth: 0, shellHeight: 0, hasHomeContentBehind: false };
      settingsItem.click();
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && !document.querySelector('[data-app-modal]')) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 150));
      const modal = document.querySelector('[data-app-modal]');
      const shellAfter = document.querySelector('[data-echo-route-shell]');
      const shellRect = shellAfter ? shellAfter.getBoundingClientRect() : { width: 0, height: 0 };
      const shellText = shellAfter?.textContent ?? '';
      return {
        opened: Boolean(modal) && location.pathname.startsWith('/settings/'),
        pathname: location.pathname,
        sameShellNode: Boolean(shellBefore) && shellBefore === shellAfter,
        shellInert: Boolean(shellAfter?.inert),
        shellWidth: Math.round(shellRect.width),
        shellHeight: Math.round(shellRect.height),
        hasHomeContentBehind: shellText.includes('FIP Radio') && shellText.includes('By project'),
      };
    })()`);
    await page.shot("e2e-08a-settings-over-home");
    assert(
      homeSettingsBackdrop.opened &&
        homeSettingsBackdrop.sameShellNode &&
        homeSettingsBackdrop.shellInert &&
        homeSettingsBackdrop.shellWidth > 400 &&
        homeSettingsBackdrop.shellHeight > 400 &&
        homeSettingsBackdrop.hasHomeContentBehind,
      `Settings modal unmounted or hid Home Board backdrop: ${JSON.stringify(homeSettingsBackdrop)}`,
    );

    const closedBackToHome = await page.eval<{
      returnedHome: boolean;
      sameShellNode: boolean;
      shellActive: boolean;
    }>(`(async () => {
      const closeBtn = Array.from(document.querySelectorAll('[data-app-modal] header button')).at(-1);
      if (!closeBtn) return { returnedHome: false, sameShellNode: false, shellActive: false };
      closeBtn.click();
      await new Promise((r) => setTimeout(r, 600));
      const shellNow = document.querySelector('[data-echo-route-shell]');
      return {
        returnedHome: location.pathname === '/echo' && !document.querySelector('[data-app-modal]'),
        sameShellNode: Boolean(shellNow) && shellNow === window.__echoBgShell,
        shellActive: Boolean(shellNow) && !shellNow.inert,
      };
    })()`);
    assert(
      closedBackToHome.returnedHome &&
        closedBackToHome.sameShellNode &&
        closedBackToHome.shellActive,
      `Closing Settings did not cleanly restore live Home Board without remounting: ${JSON.stringify(closedBackToHome)}`,
    );

    // Also verify Project Orchestrator route stays mounted with project scope behind Settings!
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/orchestrator`, 1200);
    const projectSettingsBackdrop = await page.eval<{
      opened: boolean;
      sameShellNode: boolean;
      shellInert: boolean;
      orchScopeMatchesProject: boolean;
    }>(`(async () => {
      const shellBefore = document.querySelector('[data-echo-route-shell]');
      const menuBtn = document.querySelector('button[aria-label="Settings and environments"]');
      if (!menuBtn) return { opened: false, sameShellNode: false, shellInert: false, orchScopeMatchesProject: false };
      menuBtn.click();
      await new Promise((r) => setTimeout(r, 250));
      const settingsItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings');
      if (!settingsItem) return { opened: false, sameShellNode: false, shellInert: false, orchScopeMatchesProject: false };
      settingsItem.click();
      await new Promise((r) => setTimeout(r, 600));
      const shellAfter = document.querySelector('[data-echo-route-shell]');
      const orchView = shellAfter?.querySelector('[data-echo-orchestrator-view]');
      const scopeAttr = orchView?.getAttribute('data-echo-orch-scope');
      return {
        opened: Boolean(document.querySelector('[data-app-modal]')) && location.pathname.startsWith('/settings/'),
        sameShellNode: Boolean(shellBefore) && shellBefore === shellAfter,
        shellInert: Boolean(shellAfter?.inert),
        orchScopeMatchesProject: scopeAttr === ${JSON.stringify(seeded.projectId)},
      };
    })()`);
    await page.shot("e2e-08c-settings-over-project");
    assert(
      projectSettingsBackdrop.opened &&
        projectSettingsBackdrop.sameShellNode &&
        projectSettingsBackdrop.shellInert &&
        projectSettingsBackdrop.orchScopeMatchesProject,
      `Settings modal over Project Orchestrator lost background route or scope: ${JSON.stringify(projectSettingsBackdrop)}`,
    );

    await page.goto(`${baseUrl}/settings/connections`, 1000);
    await page.waitFor(
      `document.body.innerText.includes('1/1 online') && document.body.innerText.includes('Connected')`,
      8_000,
    );
    await page.shot("e2e-08-settings-connections");
    const connInfo = await page.eval<{ text: string; hasFlowchart: boolean }>(`(() => ({
      text: document.body.innerText,
      hasFlowchart: Boolean(document.querySelector('[data-fleet-scene]')) || document.body.innerText.includes('Find a machine'),
    }))()`);
    assert(connInfo.text.includes("1/1 online") && connInfo.text.includes("Connected"), "Master not showing 1/1 Connected in Settings");
    assert(!connInfo.hasFlowchart, "Settings -> Environments still renders the ugly EnvironmentsMap flowchart!");

    await page.goto(`${baseUrl}/settings/labs`, 1200);
    await page.shot("e2e-08b-settings-labs");
    const labsText = await page.eval<string>("document.body.innerText");
    assert(!labsText.includes("T3 Connect") && !labsText.includes("Guest links") && !labsText.includes("Linked environments"), "Settings -> Labs leaked T3 Connect / Guest links / Linked environments!");

    await page.goto(`${baseUrl}/settings/access`, 1400);
    await page.shot("e2e-09-settings-access");
    const enrollAndRevokeOk = await page.eval<boolean>(`(async () => {
      const rpc = async (method, payload) => {
        const res = await fetch('/api/echo/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, payload }),
        });
        return res.json();
      };
      const enrolled = await rpc('echo.fleet.enrolDevice', {
        mutationId: 'e2e_enrol_' + Date.now(),
        label: 'Test Phone',
      });
      if (!enrolled.ok) throw new Error('enrolDevice failed: ' + JSON.stringify(enrolled.error));
      const revoked = await rpc('echo.fleet.revokeDevice', {
        mutationId: 'e2e_revoke_' + Date.now(),
        deviceId: enrolled.result.device.id,
      });
      if (!revoked.ok) throw new Error('revokeDevice failed: ' + JSON.stringify(revoked.error));
      // Critical security check: admin's OWN browser session must STILL be valid!
      const helloAfter = await rpc('echo.hello', {});
      return helloAfter.ok === true;
    })()`);
    assert(enrollAndRevokeOk, "Revoking an enrolled device logged out the admin's own session!");

    await page.goto(`${baseUrl}/settings/about`, 1400);
    await page.shot("e2e-10-settings-about");
    const aboutText = await page.eval<string>("document.body.innerText");
    assert(
      aboutText.includes("unofficial open-source project") && aboutText.includes("T3 Tools, Inc."),
      "Settings -> About is missing the mandatory Echo trademark notice (Spec 11.6)",
    );
    console.log("[e2e] PASS 8/10: Settings Environments, safe Device Enrollment/Revoke, and About trademark verified.");

    // 9. Multi-viewport responsive (1280px, 1024px, 390px mobile) & Light Mode checks
    await page.goto(`${baseUrl}/echo`, 1200);
    for (const [label, w, h, mobile] of [
      ["1280", 1280, 800, false],
      ["1024", 1024, 768, false],
      ["mobile-390", 390, 844, true],
    ] as const) {
      await page.resize(w, h, mobile);
      const layout = await page.eval<{ overflow: boolean; hasSheetOpen: boolean }>(`(() => ({
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        hasSheetOpen: Boolean(document.querySelector('[data-side-chat-pane]')),
      }))()`);
      await page.shot(`e2e-11-home-${label}`);
      assert(!layout.overflow, `Horizontal overflow detected at ${label} (${w}x${h})`);
      if (w < 1280) {
        assert(!layout.hasSheetOpen, `Orchestrator sheet auto-opened uninvited at ${label} (${w}x${h})`);
      }
    }
    await page.resize(1440, 900, false);
    await page.setColorScheme("light");
    await page.shot("e2e-12-home-light");
    await page.setColorScheme("dark");
    console.log("[e2e] PASS 9/10: Responsive 1280px/1024px/390px, Light Mode, and clean narrow Sheet behavior verified.");

    // 10. Real Action Detail View (via live MCP) + T3 Server Thread with ThreadGoalStrip (zero header collision!)
    const mcpFile = Path.join(echoHome, "orchestrators", seeded.projectId, ".mcp.json");
    assert(Fs.existsSync(mcpFile), `Expected project .mcp.json at ${mcpFile}`);
    const mcpCfg = JSON.parse(Fs.readFileSync(mcpFile, "utf8")) as {
      mcpServers?: { echo?: { headers?: { Authorization?: string } } };
    };
    const authHeader = mcpCfg.mcpServers?.echo?.headers?.Authorization ?? "";
    assert(authHeader.startsWith("Bearer "), "Missing project MCP bearer token");

    const createActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "echo_create_action",
          arguments: {
            kind: "review",
            ask: "Merge PR #48: eliminate per-frame allocations in WebGL viewport?",
            summary:
              "Review loop passed in 1 round with 0 remaining findings. Benchmarks dropped frame time from 19.4ms to 11.2ms across 500 frames.",
            options: [
              { id: "merge", label: "Merge to main", hint: "Squash merge PR #48 now" },
              { id: "revise", label: "Request changes", hint: "Send follow-up feedback to worker" },
              { id: "defer", label: "Leave open for now" },
            ],
            recommendation: {
              optionId: "merge",
              rationale: "All 48 renderer tests and frame budget checks pass with zero regressions.",
            },
            evidenceRefs: [
              {
                kind: "compare",
                title: "Benchmark delta (500 frames)",
                columns: ["Metric", "Before", "After"],
                rows: [
                  ["Mean frame time", "19.4 ms", "11.2 ms"],
                  ["Heap allocations / frame", "34", "0"],
                  ["Renderer unit tests", "48 / 48", "48 / 48"],
                ],
                note: "Measured on desktop WebGL2 scene with 120k vertices.",
              },
              {
                kind: "command",
                where: "loftline/viewport",
                command: "pnpm --filter @loftline/viewport test:perf",
                note: "All 48 renderer tests passed with 0 regressions.",
              },
              {
                kind: "note",
                tone: "info",
                title: "Review agent verdict",
                body: "Checked ownership bounds and reset paths: buffer zeroing runs before reuse; no stale frame leakage possible.",
              },
            ],
          },
        },
      }),
    });
    const mcpActionJson = (await createActionRes.json()) as {
      result?: { content?: Array<{ text?: string }> };
    };
    const parsedAction = JSON.parse(mcpActionJson.result?.content?.[0]?.text ?? "{}") as {
      actionId?: string;
      action?: { id?: string };
      id?: string;
    };
    const createdActionId = parsedAction.actionId ?? parsedAction.action?.id ?? parsedAction.id;
    assert(createdActionId, `echo_create_action did not return action id: ${JSON.stringify(mcpActionJson)}`);

    await page.goto(`${baseUrl}/echo/actions/${createdActionId}`, 1500);
    await page.shot("e2e-13-action-detail");
    await page.setColorScheme("light");
    await sleep(250);
    await page.shot("e2e-12b-action-light");
    await page.setColorScheme("dark");
    await sleep(250);
    const actionCheck = await page.eval<{
      hasAsk: boolean;
      hasEvidence: boolean;
      hasOptions: boolean;
      hasComposer: boolean;
      noJargon: boolean;
    }>(`(() => {
      const text = document.body.innerText;
      return {
        hasAsk: text.includes('eliminate per-frame allocations'),
        hasEvidence: text.includes('Benchmark delta') && text.includes('11.2 ms') && text.includes('Review agent verdict'),
        hasOptions: text.includes('Merge to main') && text.includes('Recommended'),
        hasComposer: Boolean(document.querySelector('main textarea')),
        noJargon: !text.includes('Invariant I9'),
      };
    })()`);
    assert(
      actionCheck.hasAsk && actionCheck.hasEvidence && actionCheck.hasOptions && actionCheck.hasComposer && actionCheck.noJargon,
      `ActionView check failed: ${JSON.stringify(actionCheck)}`,
    );

    // Verify inline "Before you answer" side-chat below Evidence (ZERO right slide-over <Sheet>)
    const clickedAskFirst = await page.eval<boolean>(`(() => {
      const btn = Array.from(document.querySelectorAll('main footer button')).find((el) =>
        el.textContent?.includes('Ask first'),
      );
      if (!(btn instanceof HTMLElement)) return false;
      btn.click();
      return true;
    })()`);
    assert(clickedAskFirst, "Could not find Ask first button in ActionView footer");
    await sleep(250);
    const inlineAskModeCheck = await page.eval<{
      noSheetPopup: boolean;
      hasInlineThread: boolean;
      modeIsAsk: boolean;
      singleAskControl: boolean;
      hasContextStrip: boolean;
      hasAskPlaceholder: boolean;
      hasSuggestions: boolean;
    }>(`(() => {
      const section = document.querySelector('main [data-action-side-chat]');
      const ta = document.querySelector('main footer textarea');
      const askButtons = Array.from(document.querySelectorAll('main footer button')).filter((el) =>
        el.textContent?.includes('Ask first'),
      );
      return {
        noSheetPopup: !document.querySelector('[data-slot="sheet-popup"]'),
        hasInlineThread: Boolean(section && section.textContent?.includes('Before you answer')),
        modeIsAsk: Boolean(document.querySelector('main footer [data-action-composer-mode="ask"]')),
        singleAskControl: askButtons.length === 1,
        hasContextStrip: Boolean(document.querySelector('main footer [data-slot="composer-context-strip"]')),
        hasAskPlaceholder: Boolean(ta && ta.getAttribute('placeholder')?.includes('Ask about it first')),
        hasSuggestions: Boolean(section && section.textContent?.includes('Why do you recommend this?')),
      };
    })()`);
    assert(
      inlineAskModeCheck.noSheetPopup &&
        inlineAskModeCheck.hasInlineThread &&
        inlineAskModeCheck.modeIsAsk &&
        inlineAskModeCheck.singleAskControl &&
        inlineAskModeCheck.hasContextStrip &&
        inlineAskModeCheck.hasAskPlaceholder &&
        inlineAskModeCheck.hasSuggestions,
      `Inline Ask mode check failed: ${JSON.stringify(inlineAskModeCheck)}`,
    );

    const clickedSuggestion = await page.eval<boolean>(`(() => {
      const chip = Array.from(document.querySelectorAll('main [data-action-side-chat] button')).find((el) =>
        el.textContent?.includes('Why do you recommend this?'),
      );
      if (!(chip instanceof HTMLElement)) return false;
      chip.click();
      return true;
    })()`);
    assert(clickedSuggestion, "Could not click suggested question chip inside inline Before you answer");
    const askReplyReady = await page.waitFor(
      `Boolean(document.querySelector('main [data-action-side-chat]')?.textContent?.includes('Add to my answer'))`,
      12_000,
    );
    if (!askReplyReady) {
      const askDiag = await page.eval(`(() => ({
        sideChatText: (document.querySelector('main [data-action-side-chat]')?.textContent ?? '').slice(0, 400),
        toasts: Array.from(document.querySelectorAll('[data-slot="toast-popup"], [role="status"], [role="alert"]')).map((el) => el.textContent?.trim()).filter(Boolean).join(' | ').slice(0, 300),
        status: document.querySelector('[data-echo-route-shell]')?.textContent?.includes('is offline') ?? false,
      }))()`);
      assert(
        false,
        `Inline Before you answer did not render a reply with 'Add to my answer': ${JSON.stringify(askDiag)} errors=${JSON.stringify(page.consoleErrors)}`,
      );
    }
    await sleep(300);
    await page.shot("e2e-13-action-ask-inline");

    await page.eval<void>(`(() => {
      const attachBtn = Array.from(document.querySelectorAll('main [data-action-side-chat] button')).find((el) =>
        el.textContent?.includes('Add to my answer'),
      );
      if (attachBtn instanceof HTMLElement) attachBtn.click();
      const modeBtn = document.querySelector('main footer [data-action-composer-mode="ask"]');
      if (modeBtn instanceof HTMLElement) modeBtn.click();
    })()`);
    await sleep(200);
    const attachedAndReturned = await page.eval<{
      stillNoSheet: boolean;
      attachedChipVisible: boolean;
      backToAnswerMode: boolean;
    }>(`(() => ({
      stillNoSheet: !document.querySelector('[data-slot="sheet-popup"]'),
      attachedChipVisible: Boolean(document.querySelector('main footer button[aria-label="Remove attached side-chat note"]')),
      backToAnswerMode: Boolean(document.querySelector('main footer [data-action-composer-mode="answer"]')),
    }))()`);
    assert(
      attachedAndReturned.stillNoSheet &&
        attachedAndReturned.attachedChipVisible &&
        attachedAndReturned.backToAnswerMode,
      `Inline Ask attach & mode toggle check failed: ${JSON.stringify(attachedAndReturned)}`,
    );

    // Navigate to Home -> verify Loftline promoted from Idle to Threads (now that it has an open Action!)
    await page.goto(`${baseUrl}/echo`, 1200);
    await page.shot("e2e-13b-home-active-sidebar");
    const activeSidebarCheck = await page.eval<{
      hasActionCard: boolean;
      loftlineUnderThreads: boolean;
    }>(`(() => {
      const sidebar = document.querySelector('[data-app-sidebar]');
      const text = sidebar?.innerText ?? '';
      const threadsIdx = text.indexOf('Threads');
      const idleIdx = text.indexOf('Idle');
      const loftlineIdx = text.indexOf('Loftline', threadsIdx >= 0 ? threadsIdx : 0);
      const loftlineUnderThreads = threadsIdx >= 0 && loftlineIdx > threadsIdx && (idleIdx < 0 || loftlineIdx < idleIdx);
      return {
        hasActionCard: text.includes('Merge PR #48'),
        loftlineUnderThreads,
      };
    })()`);
    assert(
      activeSidebarCheck.hasActionCard && activeSidebarCheck.loftlineUnderThreads,
      `Open Action did not surface in sidebar / promote Loftline to Threads: ${JSON.stringify(activeSidebarCheck)}`,
    );

    // Click the existing real T3 server thread in the sidebar to verify ZERO subheader bar,
    // native Echo items inside ThreadDetailsCard, and normal T3 thread Permissions
    await page.waitFor(
      `Array.from(document.querySelectorAll('[data-app-sidebar] button, [data-app-sidebar] [role="button"], [data-app-sidebar] a')).some((el) => el.textContent?.includes('New thread') && el.getAttribute('aria-label') !== 'New thread')`,
      8_000,
    );
    const clickedThread = await page.eval<boolean>(`(() => {
      const items = Array.from(document.querySelectorAll('[data-app-sidebar] button, [data-app-sidebar] [role="button"], [data-app-sidebar] a'));
      const threadItem = items.find((el) => el.textContent?.includes('New thread') && el.getAttribute('aria-label') !== 'New thread');
      if (!threadItem) return false;
      threadItem.click();
      return true;
    })()`);
    assert(clickedThread, "Could not find Master server thread in sidebar");
    const threadReady = await page.waitFor(
      `Boolean(document.querySelector('header[data-chat-header]')) && Boolean(document.querySelector('[data-thread-details-card] [data-echo-thread-details-section]'))`,
      12_000,
    );
    assert(threadReady, "T3 server thread did not finish rendering ChatHeader + Echo section inside ThreadDetailsCard");
    await sleep(300);
    await page.shot("e2e-14-thread-strip");
    const stripGeom = await page.eval<{
      hasHeader: boolean;
      noThreadSubheaderBar: boolean;
      echoInsideDetailsCard: boolean;
      hasLinkToGoal: boolean;
      hasLetEchoDriveWithHint: boolean;
      noStandaloneOrchAside: boolean;
      noDuplicateConvoToggle: boolean;
      singleRightPanelToggle: boolean;
      controlsClearOfCornerAnchor: boolean;
      centerThreadModeVisible: boolean;
    }>(`(() => {
      const headerEl = document.querySelector('header[data-chat-header]');
      const header = headerEl?.getBoundingClientRect();
      const afterHeader = headerEl?.nextElementSibling;
      // Ensure NO Echo subheader bar exists directly under ChatHeader
      const noThreadSubheaderBar =
        Boolean(afterHeader) &&
        !afterHeader.className.includes('h-8') &&
        !(afterHeader.textContent ?? '').includes('Let Echo drive') ||
        Boolean(afterHeader?.querySelector('[data-thread-details-card]'));
      const detailsCard = document.querySelector('[data-thread-details-card]');
      const echoSection = detailsCard?.querySelector('[data-echo-thread-details-section]');
      const sectionText = echoSection?.textContent ?? '';
      const aside = document.querySelector('aside[aria-label="Orchestrator"]');
      const dupToggle = document.querySelector(
        'button[aria-label="Show conversation"], button[aria-label="Hide conversation"]'
      );
      const rightPanelToggles = Array.from(document.querySelectorAll('[data-right-panel-toggle]'));
      const cornerAnchor = document.querySelector('[data-echo-thread-corner-anchor]')?.getBoundingClientRect();
      const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
        el.className.includes('z-50') && el.querySelector('button')
      )?.getBoundingClientRect();
      const controlsClearOfCornerAnchor =
        Boolean(cornerAnchor) && (!fixedControls || fixedControls.right <= cornerAnchor.left + 2);
      const centerMode = Array.from(document.querySelectorAll('[data-resting-block="mode"]')).find(
        (el) => !el.closest('[data-echo-orchestrator-chat]')
      );
      const centerThreadModeVisible = !centerMode || getComputedStyle(centerMode).display !== 'none';
      return {
        hasHeader: Boolean(header),
        noThreadSubheaderBar: Boolean(headerEl) && !document.querySelector('div.h-8.border-b'),
        echoInsideDetailsCard: Boolean(echoSection),
        hasLinkToGoal: sectionText.includes('Link to a goal'),
        hasLetEchoDriveWithHint:
          sectionText.includes('Let orchestrator drive') &&
          sectionText.includes('follow-ups') &&
          !echoSection?.querySelector('circle[r="18"]'),
        noStandaloneOrchAside: !aside,
        noDuplicateConvoToggle: !dupToggle,
        singleRightPanelToggle: rightPanelToggles.length === 1,
        controlsClearOfCornerAnchor,
        centerThreadModeVisible,
      };
    })()`);
    assert(
      stripGeom.hasHeader &&
        stripGeom.noThreadSubheaderBar &&
        stripGeom.echoInsideDetailsCard &&
        stripGeom.hasLinkToGoal &&
        stripGeom.hasLetEchoDriveWithHint &&
        stripGeom.noStandaloneOrchAside &&
        stripGeom.noDuplicateConvoToggle &&
        stripGeom.singleRightPanelToggle &&
        stripGeom.controlsClearOfCornerAnchor &&
        stripGeom.centerThreadModeVisible,
      `Thread details menu / merged right-panel check failed: ${JSON.stringify(stripGeom)}`,
    );

    // Expand inline Goal picker inside ThreadDetailsCard and verify active goal checks appear cleanly
    const expandedGoalPicker = await page.eval<boolean>(`(() => {
      const btn = Array.from(
        document.querySelectorAll('[data-echo-thread-details-section] button')
      ).find((el) => el.textContent?.includes('Link to a goal'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(expandedGoalPicker, "Could not expand 'Link to a goal' inside ThreadDetailsCard");
    const pickerReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-goal-picker]')) && (document.querySelector('[data-echo-goal-picker]')?.textContent ?? '').includes('Viewer review')`,
      5_000,
    );
    assert(pickerReady, "Inline Goal picker inside ThreadDetailsCard did not render active goals");
    await sleep(250);
    await page.shot("e2e-14a-thread-menu-goal-picker");
    // Collapse inline picker cleanly
    await page.eval(`(() => {
      const btn = Array.from(
        document.querySelectorAll('[data-echo-thread-details-section] button')
      ).find((el) => el.textContent?.includes('Link to a goal'));
      btn?.click();
    })()`);
    await sleep(150);

    // Open T3's unified thread right panel -> verify Echo appears in "Open a surface" with shortcut "E"
    const openedLauncher = await page.eval<boolean>(`(() => {
      if (document.querySelector('[aria-label="Open a surface"]')) return true;
      const toggle = document.querySelector('[data-right-panel-toggle]');
      if (!toggle) return false;
      toggle.click();
      return true;
    })()`);
    assert(openedLauncher, "Could not open T3 thread right panel");
    const launcherReady = await page.waitFor(
      `Boolean(document.querySelector('[aria-label="Open a surface"]'))`,
      8_000,
    );
    assert(launcherReady, "Thread right panel 'Open a surface' launcher did not appear");
    await sleep(300);
    await page.shot("e2e-14b-thread-right-panel-launcher");

    const launcherCheck = await page.eval<{
      hasEchoItem: boolean;
      hasEchoShortcut: boolean;
      hasActionsItem: boolean;
      hasActionsShortcut: boolean;
      noStandaloneOrchAside: boolean;
      noDuplicateConvoToggle: boolean;
      singleRightPanelToggle: boolean;
    }>(`(() => {
      const launcher = document.querySelector('[aria-label="Open a surface"]');
      const buttons = Array.from(launcher?.querySelectorAll('button') ?? []);
      const orchBtn = buttons.find((btn) => btn.textContent?.includes('Orchestrator'));
      const actionsBtn = buttons.find((btn) => btn.textContent?.includes('Actions'));
      return {
        hasEchoItem: Boolean(orchBtn) && !orchBtn?.querySelector('circle[r="18"]'),
        hasEchoShortcut: Boolean(orchBtn?.querySelector('kbd')?.textContent?.trim() === 'O'),
        hasActionsItem: Boolean(actionsBtn),
        hasActionsShortcut: Boolean(actionsBtn?.querySelector('kbd')?.textContent?.trim() === 'A'),
        noStandaloneOrchAside: !document.querySelector('aside[aria-label="Orchestrator"]'),
        noDuplicateConvoToggle: !document.querySelector(
          'button[aria-label="Show conversation"], button[aria-label="Hide conversation"]'
        ),
        singleRightPanelToggle: document.querySelectorAll('[data-right-panel-toggle]').length === 1,
      };
    })()`);
    assert(
      launcherCheck.hasEchoItem &&
        launcherCheck.hasEchoShortcut &&
        launcherCheck.hasActionsItem &&
        launcherCheck.hasActionsShortcut &&
        launcherCheck.noStandaloneOrchAside &&
        launcherCheck.noDuplicateConvoToggle &&
        launcherCheck.singleRightPanelToggle,
      `Merged thread right-panel launcher check failed: ${JSON.stringify(launcherCheck)}`,
    );

    // Click "Orchestrator" inside Open a surface -> verify native Orchestrator tab opens inside T3's right panel
    const clickedEchoSurface = await page.eval<boolean>(`(() => {
      const launcher = document.querySelector('[aria-label="Open a surface"]');
      const orchBtn = Array.from(launcher?.querySelectorAll('button') ?? []).find((btn) =>
        btn.textContent?.includes('Orchestrator')
      );
      if (!orchBtn) return false;
      orchBtn.click();
      return true;
    })()`);
    assert(clickedEchoSurface, "Could not click Orchestrator in 'Open a surface'");
    const echoSurfaceReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-thread-surface] [contenteditable="true"]'))`,
      12_000,
    );
    assert(echoSurfaceReady, "Merged Orchestrator right-panel tab did not mount live composer");
    await sleep(350);
    await page.shot("e2e-14c-thread-echo-tab");

    const echoTabCheck = await page.eval<{
      hasEchoTab: boolean;
      hasLiveComposer: boolean;
      orchModeHidden: boolean;
      centerThreadModeVisible: boolean;
      tabbarClearsControls: boolean;
      noStandaloneOrchAside: boolean;
      noScopeBadgeClutter: boolean;
      threadRightToggleRect: { right: number; top: number; width: number; height: number } | null;
    }>(`(() => {
      const tabbar = document.querySelector('[data-right-panel-tabbar]');
      const orchTab = Array.from(tabbar?.querySelectorAll('[role="tab"], button') ?? []).find((el) =>
        el.textContent?.trim() === 'Orchestrator'
      );
      const surface = document.querySelector('[data-echo-thread-surface]');
      const noScopeBadgeClutter = Boolean(
        surface &&
        !surface.querySelector('[data-echo-orch-scope-strip]') &&
        !surface.querySelector('[data-echo-surface-expand]') &&
        !(surface.textContent ?? '').includes('waiting on you') &&
        !Array.from(surface.querySelectorAll('circle[r="18"]')).some(
          (el) => !el.closest('[data-echo-orchestrator-empty-hero]')
        )
      );
      const orchComposer = surface?.querySelector('[contenteditable="true"]');
      const orchVisibleModes = Array.from(
        surface?.querySelectorAll('[data-resting-block="mode"]') ?? []
      ).filter((el) => getComputedStyle(el).display !== 'none');
      const centerMode = Array.from(document.querySelectorAll('[data-resting-block="mode"]')).find(
        (el) => !el.closest('[data-echo-orchestrator-chat]')
      );
      const orchTabRect = orchTab?.getBoundingClientRect();
      const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
        el.className.includes('z-50') && el.querySelector('button')
      )?.getBoundingClientRect();
      const tabbarClearsControls =
        !orchTabRect || !fixedControls || orchTabRect.right <= fixedControls.left + 2;
      const rightToggle = document.querySelector('[data-right-panel-toggle]');
      const rtr = rightToggle ? rightToggle.getBoundingClientRect() : null;
      return {
        hasEchoTab: Boolean(orchTab) && !orchTab?.querySelector('circle[r="18"]'),
        hasLiveComposer: Boolean(orchComposer),
        orchModeHidden: orchVisibleModes.length === 0,
        centerThreadModeVisible: !centerMode || getComputedStyle(centerMode).display !== 'none',
        tabbarClearsControls,
        noStandaloneOrchAside: !document.querySelector('aside[aria-label="Orchestrator"]'),
        noScopeBadgeClutter,
        threadRightToggleRect: rtr
          ? {
              right: Math.round(rtr.right),
              top: Math.round(rtr.top),
              width: Math.round(rtr.width),
              height: Math.round(rtr.height),
            }
          : null,
      };
    })()`);
    assert(
      echoTabCheck.hasEchoTab &&
        echoTabCheck.hasLiveComposer &&
        echoTabCheck.orchModeHidden &&
        echoTabCheck.centerThreadModeVisible &&
        echoTabCheck.tabbarClearsControls &&
        echoTabCheck.noStandaloneOrchAside &&
        echoTabCheck.noScopeBadgeClutter,
      `Merged Orchestrator tab inside thread right panel failed checks: ${JSON.stringify(echoTabCheck)}`,
    );
    assert(
      echoTabCheck.threadRightToggleRect !== null &&
        echoTabCheck.threadRightToggleRect.width === 28 &&
        echoTabCheck.threadRightToggleRect.height === 28,
      `Thread right-panel toggle must be 28x28: ${JSON.stringify(echoTabCheck.threadRightToggleRect)}`,
    );

    // Click the thread header top-right menu button while right panel is open -> verify popover opens with Link to a goal + Let Echo drive
    const openedThreadMenuPopover = await page.eval<boolean>(`(() => {
      const header = document.querySelector('header[data-chat-header]');
      const trigger = header?.querySelector('button[aria-label*="Thread"], button[aria-label*="details"], button[data-thread-panel-toggle]')
        ?? Array.from(header?.querySelectorAll('button') ?? []).at(-1);
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    assert(openedThreadMenuPopover, "Could not click thread top-right menu button");
    const popoverReady = await page.waitFor(
      `Boolean(document.querySelector('[data-thread-details-card] [data-echo-thread-details-section]'))`,
      5_000,
    );
    assert(popoverReady, "Thread top-right menu popover did not render Echo section");
    await sleep(250);
    await page.shot("e2e-14d-thread-menu-popover");

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions:\n${page.consoleErrors.join("\n")}`,
    );
    console.log("[e2e] PASS 10/11: Action detail view, clean thread header + Echo menu items, and merged Echo thread right-panel tab verified with 0 console errors.");

    // 11. Orbit / Overview complete experience (galaxy canvas, drag-cluster, layouts, Project/Goal/Action views, Board face, rising sheet, Settings backdrop, portrait/phone/light)
    await page.setColorScheme("dark");
    await page.resize(1440, 900, false);

    // Seed 2 more projects + goals + an action attached to Loftline's check so Orbit has rich multi-project, cluster, goal-ring, and check-spine data
    const orbitSeed = await page.eval<{
      proj2Id: string;
      proj3Id: string;
      goal2Id: string;
    }>(`(async () => {
      const rpc = async (method, payload) => {
        const res = await fetch('/api/echo/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, payload }),
        });
        const body = await res.json();
        if (!body.ok) throw new Error(method + ' failed: ' + JSON.stringify(body.error));
        return body.result;
      };
      const mut = (id) => ({ mutationId: 'e2e_orb_' + id + '_' + Date.now() });
      const p2 = await rpc('echo.projects.create', {
        ...mut('p2'),
        name: 'Kestrel',
        color: '#3d7bff',
      });
      const g2 = await rpc('echo.goals.create', {
        ...mut('g2'),
        echoProjectId: p2.id,
        title: 'Zero-downtime deploy pipeline',
        closeMode: 'all_checks',
        loopEnabled: false,
      });
      await rpc('echo.checks.create', {
        ...mut('c2a'),
        goalId: g2.id,
        text: 'Canary rollout verified in staging',
        decider: 'human',
      });
      await rpc('echo.checks.create', {
        ...mut('c2b'),
        goalId: g2.id,
        text: 'Rollback script passes smoke tests',
        decider: 'human',
      });
      const p3 = await rpc('echo.projects.create', {
        ...mut('p3'),
        name: 'Vesper',
        color: '#f59e0b',
      });
      return { proj2Id: p2.id, proj3Id: p3.id, goal2Id: g2.id };
    })()`);

    // Create a second Action linked directly to Loftline + its goal check so the Action stage displays the corner ring + check spine
    const orbitActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "echo_create_action",
          arguments: {
            echoProjectId: seeded.projectId,
            checkId: seeded.checkId,
            kind: "approval",
            ask: "Publish @loftline/viewport 2.4.0 to npm?",
            summary: "All frame-budget checks passed across 500 WebGL2 frames. Ready to tag and publish.",
            options: [
              { id: "publish", label: "Publish 2.4.0", hint: "Tag v2.4.0 and publish to npm", recommended: true },
              { id: "hold", label: "Hold release", hint: "Keep changes on main without publishing" },
            ],
            recommendation: {
              optionId: "publish",
              rationale: "Benchmarks improved 42% with zero regressions.",
              suggestedRule: "Always run perf benchmarks before npm publish",
            },
            evidenceRefs: [
              {
                kind: "note",
                tone: "info",
                title: "Release readiness",
                body: "Package tarball verified: 48 kB gzipped, zero extraneous files.",
              },
            ],
          },
        },
      }),
    });
    const orbitActionJson = (await orbitActionRes.json()) as {
      result?: { content?: Array<{ text?: string }> };
    };
    const parsedOrbitAction = JSON.parse(orbitActionJson.result?.content?.[0]?.text ?? "{}") as {
      actionId?: string;
      action?: { id?: string };
      id?: string;
    };
    const orbitProjectActionId =
      parsedOrbitAction.actionId ?? parsedOrbitAction.action?.id ?? parsedOrbitAction.id;
    assert(orbitProjectActionId, `Failed to create project-linked Action for Orbit: ${JSON.stringify(orbitActionJson)}`);

    // Ensure Kestrel's orchestrator workspace exists so we can read its scoped MCP token and seed an Action on Kestrel
    await page.eval(`(async () => {
      const res = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.orchestrator.ensureThread',
          payload: { mutationId: 'e2e_orb_kestrel_orch_' + Date.now(), echoProjectId: '${orbitSeed.proj2Id}' },
        }),
      });
      const body = await res.json();
      if (!body.ok) throw new Error('ensureThread Kestrel failed: ' + JSON.stringify(body.error));
    })()`);
    const kestrelMcpFile = Path.join(echoHome, "orchestrators", orbitSeed.proj2Id, ".mcp.json");
    assert(Fs.existsSync(kestrelMcpFile), `Expected Kestrel .mcp.json at ${kestrelMcpFile}`);
    const kestrelMcpCfg = JSON.parse(Fs.readFileSync(kestrelMcpFile, "utf8")) as {
      mcpServers?: { echo?: { headers?: { Authorization?: string } } };
    };
    const kestrelAuthHeader = kestrelMcpCfg.mcpServers?.echo?.headers?.Authorization ?? "";
    assert(kestrelAuthHeader.startsWith("Bearer "), "Missing Kestrel MCP bearer token");

    const kestrelActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: kestrelAuthHeader,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "echo_create_action",
          arguments: {
            kind: "input",
            ask: "Confirm canary traffic split percentage for staging?",
            summary: "Defaulting to 10% canary split before ramping to 100%.",
            options: [
              { id: "10pct", label: "Start at 10%", recommended: true },
              { id: "25pct", label: "Start at 25%" },
            ],
          },
        },
      }),
    });
    assert(kestrelActionRes.ok, "Failed to seed Kestrel open action for Orbit clustering test");

    // Verify Project Orchestrator inline waiting badge, Actions surface, unified ProjectSwitcher (multi-project), and bottom-pinned Snoozed sidebar shelf
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/orchestrator`, 1200);
    const waitingBadgeReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-view] header [data-echo-orch-waiting-badge]'))`,
      8_000,
    );
    assert(waitingBadgeReady, "Project Orchestrator header missing inline 'waiting on you' badge");
    await page.eval(`document.querySelector('[data-echo-orchestrator-view] header [data-echo-orch-waiting-badge]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await sleep(250);
    await page.shot("e2e-14e-project-orch-waiting-actions");

    // Temporarily snooze the Loftline action to verify bottom-pinned Snoozed shelf in EchoSidebar
    await page.eval(`(async () => {
      await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.actions.snooze',
          payload: {
            mutationId: 'e2e_snooze_check_' + Date.now(),
            actionId: '${orbitProjectActionId}',
            snoozedUntil: new Date(Date.now() + 3600_000).toISOString(),
          },
        }),
      });
    })()`);
    const snoozedShelfReady = await page.waitFor(
      `Boolean(document.querySelector('[data-sidebar-shelf="snoozed"]'))`,
      6_000,
    );
    assert(snoozedShelfReady, "Snoozed shelf did not appear in EchoSidebar");
    await sleep(200);
    await page.shot("e2e-14f-sidebar-snoozed-bottom");
    const snoozedShelfGeom = await page.eval<{ gapToFooter: number; shelfTop: number; footerTop: number }>(`(() => {
      const shelf = document.querySelector('[data-sidebar-shelf="snoozed"]');
      const footer = document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-footer"]');
      const sr = shelf?.getBoundingClientRect();
      const fr = footer?.getBoundingClientRect();
      return {
        gapToFooter: sr && fr ? Math.round(fr.top - sr.bottom) : 9999,
        shelfTop: Math.round(sr?.top ?? 0),
        footerTop: Math.round(fr?.top ?? 0),
      };
    })()`);
    assert(
      snoozedShelfGeom.gapToFooter >= 0 && snoozedShelfGeom.gapToFooter <= 24,
      `EchoSidebar Snoozed shelf is not pinned to bottom above footer: ${JSON.stringify(snoozedShelfGeom)}`,
    );
    // Wake the action back so Orbit tests see it as open
    await page.eval(`(async () => {
      await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.actions.wake',
          payload: {
            mutationId: 'e2e_wake_check_' + Date.now(),
            actionId: '${orbitProjectActionId}',
          },
        }),
      });
    })()`);
    await page.waitFor(`!document.querySelector('[data-sidebar-shelf="snoozed"]')`, 6_000);

    // Also verify multi-project ProjectSwitcher dropdown has unified "Projects" (no "Waiting on you" split)
    await page.eval(`document.querySelector('button[aria-label$="pages and project switcher"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
    await sleep(150);
    await page.shot("e2e-14g-project-switcher-multi");
    const multiSwitcherText = await page.eval<string>(`document.querySelector('[data-slot="menu-popup"]')?.innerText ?? ''`);
    assert(
      !multiSwitcherText.includes("Waiting on you") && multiSwitcherText.includes("Projects"),
      `Multi-project ProjectSwitcher should use a single 'Projects' group without 'Waiting on you': ${JSON.stringify(multiSwitcherText)}`,
    );
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(150);

    // Navigate to Home Board, measure Standard View corner & footer alignment, then click Overview to enter Orbit
    await page.goto(`${baseUrl}/echo`, 1200);
    const overviewBtnReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-overview-trigger]'))`,
      8_000,
    );
    assert(overviewBtnReady, "Overview trigger button did not mount on Home Board");
    const standardChromeGeom = await page.eval<{
      cornerRight: number;
      cornerTop: number;
      rightEdgeInset: number;
      gapBeforeCorner: number;
      footerSettingsLeft: number;
      footerSettingsBottom: number;
    }>(`(() => {
      const corner = document.querySelector('button[aria-label="Settings and environments"]')?.getBoundingClientRect();
      const overview = document.querySelector('[data-echo-overview-trigger]')?.getBoundingClientRect();
      const footerSettings = document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-footer"] button[aria-label="Settings"]')?.getBoundingClientRect();
      return {
        cornerRight: Math.round(corner?.right ?? -1),
        cornerTop: Math.round(corner?.top ?? -1),
        rightEdgeInset: corner ? Math.round(window.innerWidth - corner.right) : -1,
        gapBeforeCorner: corner && overview ? Math.round(corner.left - overview.right) : -1,
        footerSettingsLeft: Math.round(footerSettings?.left ?? -1),
        footerSettingsBottom: Math.round(footerSettings?.bottom ?? -1),
      };
    })()`);
    await page.eval(`document.querySelector('[data-echo-overview-trigger]')?.click()`);
    const orbitHomeReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="home"] [data-orbit-canvas]')) && document.documentElement.dataset.echoOrbit === 'true'`,
      8_000,
    );
    assert(orbitHomeReady, "Clicking Overview trigger did not open Orbit Home with data-echo-orbit='true'");
    await sleep(600);
    const orbitChromeGeom = await page.eval<{
      cornerRight: number;
      cornerTop: number;
      rightEdgeInset: number;
      gapBeforeCorner: number;
      footerSettingsLeft: number;
      footerSettingsBottom: number;
      updateBtnRight: number | null;
    }>(`(() => {
      const corner = document.querySelector('button[aria-label="Settings and environments"]')?.getBoundingClientRect();
      const exitBtn = document.querySelector('[data-orbit-exit-btn]')?.getBoundingClientRect();
      const footerSettings = document.querySelector('[data-orbit-footer-chrome] button[aria-label="Settings"]')?.getBoundingClientRect();
      const updateBtn = Array.from(document.querySelectorAll('[data-orbit-footer-chrome] button'))
        .find((b) => /update/i.test(b.getAttribute('aria-label') ?? ''));
      const updateRect = updateBtn?.getBoundingClientRect();
      return {
        cornerRight: Math.round(corner?.right ?? -1),
        cornerTop: Math.round(corner?.top ?? -1),
        rightEdgeInset: corner ? Math.round(window.innerWidth - corner.right) : -1,
        gapBeforeCorner: corner && exitBtn ? Math.round(corner.left - exitBtn.right) : -1,
        footerSettingsLeft: Math.round(footerSettings?.left ?? -1),
        footerSettingsBottom: Math.round(footerSettings?.bottom ?? -1),
        updateBtnRight: updateRect && updateRect.width > 0 ? Math.round(updateRect.right) : null,
      };
    })()`);
    assert(
      Math.abs(orbitChromeGeom.cornerRight - standardChromeGeom.cornerRight) <= 1 &&
        Math.abs(orbitChromeGeom.cornerTop - standardChromeGeom.cornerTop) <= 1 &&
        standardChromeGeom.rightEdgeInset >= 10 &&
        standardChromeGeom.rightEdgeInset <= 14 &&
        orbitChromeGeom.rightEdgeInset >= 10 &&
        orbitChromeGeom.rightEdgeInset <= 14 &&
        standardChromeGeom.gapBeforeCorner >= 10 &&
        standardChromeGeom.gapBeforeCorner <= 14 &&
        orbitChromeGeom.gapBeforeCorner >= 10 &&
        orbitChromeGeom.gapBeforeCorner <= 14 &&
        Math.abs(orbitChromeGeom.footerSettingsLeft - standardChromeGeom.footerSettingsLeft) <= 1 &&
        Math.abs(orbitChromeGeom.footerSettingsBottom - standardChromeGeom.footerSettingsBottom) <= 1 &&
        (orbitChromeGeom.updateBtnRight === null ||
          Math.abs(orbitChromeGeom.updateBtnRight - orbitChromeGeom.cornerRight) <= 4),
      `Orbit chrome does not align cleanly with Standard View chrome / 12px edge inset / avatar spacing: standard=${JSON.stringify(standardChromeGeom)} orbit=${JSON.stringify(orbitChromeGeom)}`,
    );
    await page.shot("e2e-15a-orbit-home-desktop");

    const orbitHomeCheck = await page.eval<{
      sidebarHidden: boolean;
      noStandaloneOrch: boolean;
      singleCornerMenu: boolean;
      hasOverviewFaceTab: boolean;
      noOrbitWordInUi: boolean;
      hasNodes: boolean;
      hasLayoutTrigger: boolean;
      hasComposer: boolean;
      overflowX: boolean;
    }>(`(() => {
      const sb = document.querySelector('[data-slot="sidebar"]');
      const sidebarHidden = !sb || getComputedStyle(sb).display === 'none';
      const noStandaloneOrch = !document.querySelector('aside[aria-label="Orchestrator"]');
      const singleCornerMenu = document.querySelectorAll('button[aria-label="Settings and environments"]').length === 1;
      const faces = document.querySelector('[data-orbit-faces]');
      const hasOverviewFaceTab = Boolean(faces && faces.textContent?.includes('Overview'));
      const visibleText = (document.querySelector('[data-echo-orbit-view]')?.innerText ?? '').toLowerCase();
      const noOrbitWordInUi = !visibleText.includes('orbit');
      const hasNodes = document.querySelectorAll('[data-orbit-project-id]').length >= 2;
      const hasLayoutTrigger = Boolean(document.querySelector('[data-orbit-layout-trigger]'));
      const hasComposer = Boolean(document.querySelector('[data-orbit-composer]'));
      return {
        sidebarHidden,
        noStandaloneOrch,
        singleCornerMenu,
        hasOverviewFaceTab,
        noOrbitWordInUi,
        hasNodes,
        hasLayoutTrigger,
        hasComposer,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert(
      orbitHomeCheck.sidebarHidden &&
        orbitHomeCheck.noStandaloneOrch &&
        orbitHomeCheck.singleCornerMenu &&
        orbitHomeCheck.hasOverviewFaceTab &&
        orbitHomeCheck.noOrbitWordInUi &&
        orbitHomeCheck.hasNodes &&
        orbitHomeCheck.hasLayoutTrigger &&
        orbitHomeCheck.hasComposer &&
        !orbitHomeCheck.overflowX,
      `Orbit Home desktop check failed: ${JSON.stringify(orbitHomeCheck)}`,
    );

    const orbitVisualSpec = await page.eval<{
      okSegCount: number;
      okSegStrokeMatchesInk: boolean;
      okSegOpacity: number | null;
      badBadgeCount: number;
      badBadgeOpticallyNudged: boolean;
    }>(`(() => {
      const root = document.querySelector('.ob-root');
      const rootInk = root ? getComputedStyle(root).color : '';
      const okSegs = Array.from(document.querySelectorAll('.ob-dial-seg.sg-ok'));
      const firstOk = okSegs[0] ?? null;
      const okCs = firstOk ? getComputedStyle(firstOk) : null;
      const okSegStrokeMatchesInk = !okCs || okCs.stroke === rootInk;
      const okSegOpacity = okCs ? Number.parseFloat(okCs.opacity) : null;
      const badSvgs = Array.from(document.querySelectorAll('.ob-act-mark.t-bad svg'));
      const firstBad = badSvgs[0] ?? null;
      const badCs = firstBad ? getComputedStyle(firstBad) : null;
      const badBadgeOpticallyNudged =
        !badCs ||
        (badCs.translate && badCs.translate !== 'none' && badCs.translate.includes('-')) ||
        (badCs.transform && badCs.transform !== 'none' && badCs.transform.includes('-'));
      return {
        okSegCount: okSegs.length,
        okSegStrokeMatchesInk,
        okSegOpacity,
        badBadgeCount: badSvgs.length,
        badBadgeOpticallyNudged,
      };
    })()`);
    assert(
      orbitVisualSpec.okSegStrokeMatchesInk &&
        (orbitVisualSpec.okSegOpacity === null ||
          (orbitVisualSpec.okSegOpacity >= 0.35 && orbitVisualSpec.okSegOpacity <= 0.45)) &&
        orbitVisualSpec.badBadgeOpticallyNudged,
      `Orbit mockup ring / failed-badge centering check failed: ${JSON.stringify(orbitVisualSpec)}`,
    );

    // Full browser reload on /echo/orbit MUST NEVER flash [data-orbit-empty-home] ("Echo is ready on...") while hydrating projects.
    const reloadWatcherId = await page.addInitScript(`
      window.__echoEmptyFlashSeen = false;
      const checkEmptyFlash = () => {
        if (document.querySelector('[data-orbit-empty-home]')) {
          window.__echoEmptyFlashSeen = true;
        }
      };
      const mo = new MutationObserver(checkEmptyFlash);
      mo.observe(document, { childList: true, subtree: true, attributes: true });
      document.addEventListener('DOMContentLoaded', checkEmptyFlash);
    `);
    try {
      await page.goto(`${baseUrl}/echo/orbit`, 600);
      const reloadedNodesReady = await page.waitFor(
        `document.querySelectorAll('[data-orbit-project-id]').length >= 2`,
        10_000,
      );
      const emptyFlashSeen = await page.eval<boolean>(`Boolean(window.__echoEmptyFlashSeen)`);
      assert(
        reloadedNodesReady && !emptyFlashSeen,
        `Full reload on /echo/orbit flashed empty onboarding screen before hydration (reloadedNodesReady=${reloadedNodesReady}, emptyFlashSeen=${emptyFlashSeen})`,
      );
    } finally {
      await page.removeInitScript(reloadWatcherId);
    }

    // Clicking the resting Orbit pill expands the EXACT same real T3 ChatView composer; Escape collapses back without leaving Orbit Home.
    await page.eval(`document.querySelector('[data-orbit-composer] [data-echo-floating-composer-trigger]')?.click()`);
    const orbitExpandedReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-composer] [data-echo-floating-composer-chat="true"] [contenteditable="true"]'))`,
      8_000,
    );
    assert(orbitExpandedReady, "Clicking Orbit resting pill did not expand into real T3 ChatView composer");
    await sleep(300);
    await page.shot("e2e-15a2-orbit-composer-expanded");
    const orbitExpandedCheck = await page.eval<{
      hasEditable: boolean;
      timelineHidden: boolean;
      modeHidden: boolean;
      hostWidth: number;
      hostHeight: number;
    }>(`(() => {
      const chat = document.querySelector('[data-orbit-composer] [data-echo-floating-composer-chat="true"]');
      const editable = chat?.querySelector('[contenteditable="true"]');
      const conv = chat?.querySelector('[data-workspace-area="conversation"]');
      const visibleModes = Array.from(chat?.querySelectorAll('[data-resting-block="mode"]') ?? []).filter(
        (el) => getComputedStyle(el).display !== 'none',
      );
      const hostRect = chat?.querySelector('[data-slot="composer-host"]')?.getBoundingClientRect();
      return {
        hasEditable: Boolean(editable),
        timelineHidden: !conv || getComputedStyle(conv).display === 'none',
        modeHidden: visibleModes.length === 0,
        hostWidth: hostRect ? Math.round(hostRect.width) : 0,
        hostHeight: hostRect ? Math.round(hostRect.height) : 0,
      };
    })()`);
    assert(
      orbitExpandedCheck.hasEditable &&
        orbitExpandedCheck.timelineHidden &&
        orbitExpandedCheck.modeHidden &&
        orbitExpandedCheck.hostWidth >= 560 &&
        orbitExpandedCheck.hostHeight >= 72 &&
        orbitExpandedCheck.hostHeight <= 220,
      `Orbit expanded T3 composer check failed: ${JSON.stringify(orbitExpandedCheck)}`,
    );
    await page.eval(`document.querySelector('[data-orbit-composer] [contenteditable="true"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const orbitCollapsedBack = await page.waitFor(
      `document.querySelector('[data-orbit-composer]')?.getAttribute('data-echo-floating-composer-state') === 'collapsed'`,
      4_000,
    );
    assert(orbitCollapsedBack, "Pressing Escape on empty expanded Orbit composer did not collapse back to resting pill");

    // 11b. Single click Loftline project label -> Focus zoom + persistent action pill & suggestion bar
    // (Clicking .ob-disc directly opens Project View per orbit-view.md!)
    const loftlineLabelBox = await page.eval<{ x: number; y: number; hasNoProjectBead: boolean } | null>(`(() => {
      const el = document.querySelector('[data-orbit-project-id="${seeded.projectId}"] .ob-node-label');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const idleTexts = Array.from(document.querySelectorAll('.ob-idle-bead')).map((b) => b.textContent?.trim() ?? '');
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        hasNoProjectBead: idleTexts.some((t) => t.includes('No project')),
      };
    })()`);
    assert(loftlineLabelBox !== null, "Could not locate Loftline .ob-node-label on Orbit canvas");
    assert(!loftlineLabelBox.hasNoProjectBead, "Internal .echo threads leaked a 'No project' bead into Idle!");
    await page.mouse("mousePressed", loftlineLabelBox.x, loftlineLabelBox.y, { button: "left", buttons: 1, clickCount: 1 });
    await page.mouse("mouseReleased", loftlineLabelBox.x, loftlineLabelBox.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(450);
    await page.shot("e2e-15b-orbit-focus");

    const focusCheck = await page.eval<{ focused: boolean; hasSug: boolean }>(`(() => ({
      focused: Boolean(document.querySelector('[data-orbit-project-id="${seeded.projectId}"].is-focused')),
      hasSug: Boolean(document.querySelector('.ob-sug')),
    }))()`);
    assert(focusCheck.focused, `Clicking Loftline label did not focus it: ${JSON.stringify(focusCheck)}`);

    // Unfocus with Escape so we test drag-to-cluster cleanly
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(350);

    // 11c. Drag Kestrel onto Loftline to form a Cluster -> inline rename '#obName' appears -> rename to "Core"
    const dragPair = await page.eval<{
      from: { x: number; y: number };
      to: { x: number; y: number };
    } | null>(`(() => {
      const a = document.querySelector('[data-orbit-project-id="${orbitSeed.proj2Id}"] .ob-disc')
        ?? document.querySelector('[data-orbit-project-id="${orbitSeed.proj2Id}"]');
      const b = document.querySelector('[data-orbit-project-id="${seeded.projectId}"] .ob-disc')
        ?? document.querySelector('[data-orbit-project-id="${seeded.projectId}"]');
      if (!a || !b) return null;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return {
        from: { x: ra.left + ra.width / 2, y: ra.top + ra.height / 2 },
        to: { x: rb.left + rb.width / 2, y: rb.top + rb.height / 2 },
      };
    })()`);
    assert(dragPair !== null, "Could not locate Kestrel & Loftline discs for drag-to-cluster test");
    await page.mouse("mousePressed", dragPair.from.x, dragPair.from.y, { button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 12; step++) {
      const t = step / 12;
      await page.mouse(
        "mouseMoved",
        dragPair.from.x + (dragPair.to.x - dragPair.from.x) * t,
        dragPair.from.y + (dragPair.to.y - dragPair.from.y) * t,
        { button: "left", buttons: 1 },
      );
      await sleep(25);
    }
    await sleep(120);
    await page.mouse("mouseReleased", dragPair.to.x, dragPair.to.y, { button: "left", buttons: 0, clickCount: 1 });
    const clusterFormed = await page.waitFor(`Boolean(document.querySelector('#obName'))`, 5_000);
    assert(clusterFormed, "Dragging Kestrel onto Loftline did not form a cluster and open inline rename '#obName'");
    await page.eval(`(() => {
      const inp = document.querySelector('#obName');
      if (!inp) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(inp, 'Core');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      inp.form?.requestSubmit();
    })()`);
    await sleep(450);
    await page.shot("e2e-15c-orbit-cluster");

    const clusterCheck = await page.eval<{ hasCoreHead: boolean; hasClusterArc: boolean }>(`(() => ({
      hasCoreHead: (document.querySelector('.ob-head-btn')?.textContent ?? '').includes('Core'),
      hasClusterArc: document.querySelectorAll('[data-orbit-arcs] path.ob-arc').length >= 1,
    }))()`);
    assert(
      clusterCheck.hasCoreHead && clusterCheck.hasClusterArc,
      `Cluster head/arc check failed after rename: ${JSON.stringify(clusterCheck)}`,
    );

    // 11d. Click cluster head 'Core' to zoom into Cluster view (clean center with no redundant back button)
    await page.eval(`document.querySelector('.ob-head-btn')?.click()`);
    const clusterZoomReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"]')) && !document.querySelector('.ob-cluster-back')`,
      6_000,
    );
    assert(clusterZoomReady, "Clicking cluster head did not open clean Cluster Zoom view without center back button");
    await sleep(450);
    await page.shot("e2e-15d-orbit-cluster-zoom");

    // Return to Home via top-left Echo breadcrumb, then test Layout menu modes ("Needs you first", "In order", back to "Free")
    await page.eval(`document.querySelector('button[aria-label="Echo Overview Home"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="home"]'))`, 5_000);
    await sleep(300);
    await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
    const layoutMenuOpen = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-layout-menu]')) && (document.querySelector('[data-orbit-layout-menu]')?.textContent ?? '').includes('Needs you first')`,
      4_000,
    );
    assert(layoutMenuOpen, "Orbit Layout menu did not open");
    const layoutMenuCheck = await page.eval<{
      radioCount: number;
      checkedCount: number;
      singleLineDesc: boolean;
      hasBlueCheck: boolean;
    }>(`(() => {
      const popup = document.querySelector('[data-orbit-layout-menu]');
      if (!popup) return { radioCount: 0, checkedCount: 0, singleLineDesc: false, hasBlueCheck: true };
      const radios = Array.from(popup.querySelectorAll('[role="menuitemradio"]'));
      const checked = radios.filter((el) => el.getAttribute('aria-checked') === 'true');
      const desc = popup.querySelector('p');
      const descRect = desc?.getBoundingClientRect();
      const hasBlueCheck = Boolean(popup.querySelector('.text-primary'));
      return {
        radioCount: radios.length,
        checkedCount: checked.length,
        singleLineDesc: Boolean(descRect && descRect.height <= 28),
        hasBlueCheck,
      };
    })()`);
    assert(
      layoutMenuCheck.radioCount === 3 &&
        layoutMenuCheck.checkedCount === 1 &&
        layoutMenuCheck.singleLineDesc &&
        !layoutMenuCheck.hasBlueCheck,
      `Orbit Layout menu did not match native T3 MenuRadioGroup spec: ${JSON.stringify(layoutMenuCheck)}`,
    );
    await sleep(150);
    await page.shot("e2e-15d2-orbit-layout-menu");
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-layout-menu] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Needs you first'))?.click()`);
    const layoutMenuAutoClosed = await page.waitFor(`!document.querySelector('[data-orbit-layout-menu]')`, 4_000);
    assert(layoutMenuAutoClosed, "Orbit Layout menu did not auto-close after selecting 'Needs you first'");
    await sleep(350);
    await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-orbit-layout-menu]'))`, 4_000);
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-layout-menu] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Free'))?.click()`);
    await page.waitFor(`!document.querySelector('[data-orbit-layout-menu]')`, 4_000);
    await sleep(250);

    // 11e. Project View (/echo/orbit/projects/$projectId) + Goals tab & zero-jump Goal View
    await page.goto(`${baseUrl}/echo/orbit/projects/${seeded.projectId}`, 1300);
    const orbitProjReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-project-view]')) && Boolean(document.querySelector('#obList'))`,
      6_000,
    );
    assert(orbitProjReady, "Orbit Project View did not render");
    await sleep(500);
    await page.shot("e2e-15e-orbit-project");

    // Verify Project View uses the exact same centered top .ob-hd hero as Home/Cluster, has no snoozed subtitle,
    // focuses the lead action mark on the left, and keeps right content cleanly below the hero.
    const projHeroCheck = await page.eval<{
      hasHero: boolean;
      centerDelta: number;
      sideGapBelowHero: number;
      hasSnoozedSub: boolean;
      focusedActionCount: number;
      actionsRingSw: number;
      actionsMarkSize: number;
    }>(`(() => {
      const hero = document.querySelector('[data-orbit-project-view] [data-orbit-headline]')?.getBoundingClientRect();
      const side = document.querySelector('[data-orbit-project-view] [data-orbit-project-side]')?.getBoundingClientRect();
      const subText = document.querySelector('[data-orbit-project-view] .ob-hd-sub')?.textContent ?? '';
      const focusedActionCount = document.querySelectorAll('[data-orbit-project-view] .ob-act-mark.is-focused').length;
      const seg = document.querySelector('[data-orbit-project-view] .ob-dial-seg');
      const mark = document.querySelector('[data-orbit-project-view] .ob-act-mark');
      if (!hero || !side) {
        return { hasHero: false, centerDelta: 999, sideGapBelowHero: -999, hasSnoozedSub: true, focusedActionCount: 0, actionsRingSw: 0, actionsMarkSize: 0 };
      }
      return {
        hasHero: true,
        centerDelta: Math.round(Math.abs((hero.left + hero.right) / 2 - window.innerWidth / 2)),
        sideGapBelowHero: Math.round(side.top - hero.bottom),
        hasSnoozedSub: subText.toLowerCase().includes('snoozed'),
        focusedActionCount,
        actionsRingSw: Number(seg?.getAttribute('stroke-width') ?? 0),
        actionsMarkSize: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
      };
    })()`);
    assert(
      projHeroCheck.hasHero &&
        projHeroCheck.centerDelta <= 4 &&
        projHeroCheck.sideGapBelowHero >= 24 &&
        !projHeroCheck.hasSnoozedSub &&
        projHeroCheck.focusedActionCount === 1,
      `Orbit Project hero/focus check failed: ${JSON.stringify(projHeroCheck)}`,
    );

    // Verify Actions tab does NOT leak "+ New goal" into its tab bar or panel, and Goals tab shows the contextual inline "+ New goal" row.
    const actionsTabNoNewGoal = await page.eval<boolean>(
      `!Array.from(document.querySelectorAll('[data-orbit-project-view] button')).some((b) => b.textContent?.includes('New goal'))`,
    );
    assert(actionsTabNoNewGoal, "Orbit Project Actions tab unexpectedly rendered a 'New goal' button");

    // Measure first goal ring geometry on Goals tab before entering Goal View
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-project-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.click()`);
    const goalsTabActive = await page.waitFor(
      `Array.from(document.querySelectorAll('[data-orbit-project-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.getAttribute('aria-selected') === 'true'`,
      3_000,
    );
    assert(goalsTabActive, "Goals tab did not activate in Orbit Project View");
    const goalsTabHasInlineNewGoal = await page.eval<boolean>(
      `Boolean(document.querySelector('[data-orbit-project-view] [role="tabpanel"] [data-orbit-new-goal]'))`,
    );
    assert(goalsTabHasInlineNewGoal, "Orbit Project Goals tab missing contextual inline 'New goal' row");
    await sleep(550);
    await page.shot("e2e-15e2-orbit-project-goals");
    const projRingMetrics = await page.eval<{ sw: number; d: string; tickCount: number; goalsMarkSize: number } | null>(`(() => {
      const seg = document.querySelector('[data-orbit-project-view] .ob-dial-seg');
      const mark = document.querySelector('[data-orbit-project-view] .ob-act-mark');
      if (!seg) return null;
      return {
        sw: Number(seg.getAttribute('stroke-width') ?? 0),
        d: seg.getAttribute('d') ?? '',
        tickCount: document.querySelectorAll('[data-orbit-project-view] .ob-tick-btn').length,
        goalsMarkSize: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
      };
    })()`);
    assert(
      Boolean(
        projRingMetrics &&
          projRingMetrics.sw > projHeroCheck.actionsRingSw + 2 &&
          projHeroCheck.actionsMarkSize > projRingMetrics.goalsMarkSize + 4,
      ),
      `Orbit Project Goals tab focal animation check failed: actions=${JSON.stringify(projHeroCheck)} goals=${JSON.stringify(projRingMetrics)}`,
    );

    // 11f. Goal View (/echo/orbit/projects/$projectId/goals/$goalId) + verify zero ring jump & ← Goals returns to Goals tab
    const preGoalClickDiag = await page.eval(`(() => ({
      pathname: location.pathname,
      activeTab: document.querySelector('[data-orbit-project-view] [role="tab"][aria-selected="true"]')?.textContent ?? null,
      rowCount: document.querySelectorAll('#obList .ob-row').length,
      firstRowText: document.querySelector('#obList .ob-row')?.textContent?.trim() ?? null,
    }))()`);
    await page.eval(`document.querySelector('#obList .ob-row')?.click()`);
    const orbitGoalReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-goal-view]')) && (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').includes('Per-frame render suite passes under 16ms')`,
      6_000,
    );
    if (!orbitGoalReady) {
      const postGoalClickDiag = await page.eval(`(() => ({
        pathname: location.pathname,
        hasGoalView: Boolean(document.querySelector('[data-orbit-goal-view]')),
        hasProjView: Boolean(document.querySelector('[data-orbit-project-view]')),
        goalViewText: (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').slice(0, 400),
        bodyText: (document.body.innerText ?? '').slice(0, 400),
      }))()`);
      assert(
        false,
        `Orbit Goal View did not render goal checks: pre=${JSON.stringify(preGoalClickDiag)} post=${JSON.stringify(postGoalClickDiag)}`,
      );
    }
    await sleep(350);
    const goalRingMetrics = await page.eval<{ sw: number; hasInlineAddCheck: boolean }>(`(() => {
      const seg = document.querySelector('[data-orbit-goal-view] .ob-dial-seg');
      return {
        sw: Number(seg?.getAttribute('stroke-width') ?? 0),
        hasInlineAddCheck: Boolean(document.querySelector('[data-orbit-goal-view] input[aria-label="Add a check"]')),
      };
    })()`);
    assert(
      !projRingMetrics || Math.abs(projRingMetrics.sw - goalRingMetrics.sw) < 1.5,
      `Goal ring thickness jumped between Project View (${projRingMetrics?.sw}) and Goal View (${goalRingMetrics.sw})`,
    );
    assert(goalRingMetrics.hasInlineAddCheck, "Orbit Goal View missing inline '+ Add a check' control");
    await page.shot("e2e-15f-orbit-goal");
    // Clicking ← Goals returns to Project View on the Goals tab!
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-goal-view] button')).find((b) => b.textContent?.includes('Goals'))?.click()`);
    const returnedToGoalsTab = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-project-view] [role="tab"][aria-selected="true"]')?.textContent?.includes('Goals'))`,
      5_000,
    );
    assert(returnedToGoalsTab, "Clicking '← Goals' from Goal View did not return to Project View on the Goals tab");
    await sleep(200);

    // 11g. Action Stage (/echo/orbit/actions/$actionId) + Snooze Escape + Explain (no dead scrim!)
    await page.goto(`${baseUrl}/echo/orbit/actions/${orbitProjectActionId}`, 1300);
    const orbitActionReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-action-stage]')) && (document.querySelector('[data-orbit-action-stage]')?.innerText ?? '').includes('Publish @loftline/viewport 2.4.0')`,
      6_000,
    );
    assert(orbitActionReady, "Orbit Action Stage did not render");
    const actionStageCheck = await page.eval<{
      hasCorner: boolean;
      hasSpine: boolean;
      hasChoices: boolean;
      hasFooterIcons: boolean;
    }>(`(() => ({
      hasCorner: Boolean(document.querySelector('.ob-corner-svg')),
      hasSpine: Boolean(document.querySelector('.ob-spine')),
      hasChoices: document.querySelectorAll('.ob-choice').length >= 2,
      hasFooterIcons: document.querySelectorAll('[data-orbit-footer-chrome] [data-slot="sidebar-menu-button"]').length >= 1,
    }))()`);
    assert(
      !actionStageCheck.hasCorner &&
        actionStageCheck.hasSpine &&
        actionStageCheck.hasChoices &&
        actionStageCheck.hasFooterIcons,
      `Orbit Action Stage corner removal, check spine, choices, or footer icons check failed: ${JSON.stringify(actionStageCheck)}`,
    );
    // Snooze menu -> Escape must close ONLY the menu, NOT leave Action Stage!
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))`);
    const snoozeOpened = await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
    assert(snoozeOpened, "Pressing 'E' on Action Stage did not open Snooze menu");
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(250);
    const snoozeEscapeCheck = await page.eval<{ stillOnStage: boolean; menuClosed: boolean }>(`(() => ({
      stillOnStage: Boolean(document.querySelector('[data-orbit-action-stage]')),
      menuClosed: !document.querySelector('[data-slot="menu-popup"]'),
    }))()`);
    assert(
      snoozeEscapeCheck.stillOnStage && snoozeEscapeCheck.menuClosed,
      `Escape while Snooze menu was open misbehaved: ${JSON.stringify(snoozeEscapeCheck)}`,
    );
    // Explain [X] must render inline below Evidence (ZERO dead .ob-scrim and ZERO floating .ob-cap-card overlay!)
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))`);
    const explainInlineReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-action-answer] [data-action-side-chat]')?.textContent?.includes('Add to my answer'))`,
      12_000,
    );
    const explainCheck = await page.eval<{
      hasDeadScrim: boolean;
      hasFloatingCapCard: boolean;
      hasInlineAnswer: boolean;
      answerText: string;
      activeOverlay: string | null;
      toasts: string;
    }>(`(() => ({
      hasDeadScrim: Boolean(document.querySelector('.ob-scrim')),
      hasFloatingCapCard: Boolean(document.querySelector('.ob-cap-card')),
      hasInlineAnswer: Boolean(document.querySelector('[data-orbit-action-answer] [data-action-side-chat]')?.textContent?.includes('Add to my answer')),
      answerText: (document.querySelector('[data-orbit-action-answer]')?.textContent ?? '').slice(0, 300),
      activeOverlay: document.querySelector('[data-app-modal], [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden])')?.outerHTML?.slice(0, 200) ?? null,
      toasts: Array.from(document.querySelectorAll('[data-slot="toast"], [role="status"], [role="alert"]')).map((el) => el.textContent?.trim()).filter(Boolean).join(' | ').slice(0, 300),
    }))()`);
    assert(!explainCheck.hasDeadScrim, "Triggering Explain [X] on Action Stage mounted a dead .ob-scrim!");
    assert(!explainCheck.hasFloatingCapCard, "Triggering Explain [X] on Action Stage rendered an overlapping .ob-cap-card over Evidence!");
    assert(explainInlineReady && explainCheck.hasInlineAnswer, `Triggering Explain [X] on Action Stage did not render inline answer below Evidence: ${JSON.stringify(explainCheck)}`);
    await page.shot("e2e-15g-orbit-action");

    // 11h. Board Face Toggle inside Orbit ('W' key on Home)
    await page.goto(`${baseUrl}/echo/orbit`, 1200);
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`);
    const orbitBoardFaceReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-board-face] [data-board-grid]'))`,
      6_000,
    );
    assert(orbitBoardFaceReady, "Pressing 'W' in Orbit Home did not switch to embedded Board face");
    const boardFaceCheck = await page.eval<{ noDuplicateHeader: boolean; hasComposer: boolean }>(`(() => ({
      noDuplicateHeader: document.querySelectorAll('[data-orbit-board-face] header[data-workspace-page-header]').length === 0,
      hasComposer: Boolean(document.querySelector('[data-orbit-composer]')),
    }))()`);
    assert(
      boardFaceCheck.noDuplicateHeader && boardFaceCheck.hasComposer,
      `Orbit Board Face check failed: ${JSON.stringify(boardFaceCheck)}`,
    );
    await sleep(350);
    await page.shot("e2e-15h-orbit-board-face");

    // Toggle back to Overview face via 'W'
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`);
    await page.waitFor(`Boolean(document.querySelector('[data-orbit-canvas]'))`, 5_000);
    await sleep(250);

    // 11i. Unboxed Open-Canvas Orchestrator Conversation via 'C' key
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`);
    const orbitCanvasChatReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-conversation-canvas] [contenteditable="true"]')) && Boolean(document.querySelector('.ob-root.is-chat-open')) && Boolean(document.querySelector('[data-orbit-chat-back]:not([disabled])'))`,
      12_000,
    );
    assert(orbitCanvasChatReady, "Pressing 'C' in Orbit did not open unboxed Open-Canvas Orchestrator conversation");
    await sleep(350);
    const orbitCanvasCheck = await page.eval<{
      hasTopRightBackBtn: boolean;
      hasLeftBackBtn: boolean;
      hasFooterIcons: boolean;
      emptyPlaceholderHidden: boolean;
    }>(`(() => {
      const chatWrap = document.querySelector('[data-orbit-conversation-canvas] [data-echo-orchestrator-chat]');
      const isEmpty = chatWrap?.getAttribute('data-echo-orchestrator-empty') === 'true';
      const conv = chatWrap?.querySelector('[data-workspace-area="conversation"]');
      const convHidden = !isEmpty || (conv ? getComputedStyle(conv).visibility === 'hidden' : true);
      return {
        hasTopRightBackBtn: Boolean(document.querySelector('[data-orbit-back-to-overview]')),
        hasLeftBackBtn: Boolean(document.querySelector('[data-orbit-chat-back]:not([disabled])')),
        hasFooterIcons: document.querySelectorAll('[data-orbit-footer-chrome] [data-slot="sidebar-menu-button"]').length >= 1,
        emptyPlaceholderHidden: convHidden,
      };
    })()`);
    assert(
      !orbitCanvasCheck.hasTopRightBackBtn &&
        orbitCanvasCheck.hasLeftBackBtn &&
        orbitCanvasCheck.hasFooterIcons &&
        orbitCanvasCheck.emptyPlaceholderHidden,
      `Orbit Open-Canvas check failed: ${JSON.stringify(orbitCanvasCheck)}`,
    );
    await page.shot("e2e-15i-orbit-sheet");
    // Close Open-Canvas via left Back arrow, then re-open via 'C' and verify Escape also closes it
    await page.eval(`document.querySelector('[data-orbit-chat-back]')?.click()`);
    const closedViaBackArrow = await page.waitFor(
      `!document.querySelector('[data-orbit-conversation-canvas]') && !document.querySelector('.ob-root.is-chat-open')`,
      4_000,
    );
    assert(closedViaBackArrow, "Clicking left Back arrow did not close Orbit Open-Canvas conversation");
    await sleep(150);
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`);
    await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-conversation-canvas] [contenteditable="true"]'))`,
      6_000,
    );
    await sleep(150);
    // Close Open-Canvas via Escape
    const escPreDiag = await page.eval(`(() => {
      const sel = '[data-app-modal], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]):not([aria-hidden="true"]), [data-slot="dialog-popup"]:not([data-closed]):not([hidden]), [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden]), [data-composer-command-drawer="true"]';
      const beforeMatched = document.querySelector(sel)?.outerHTML?.slice(0, 200) ?? null;
      const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
      return { beforeMatched, defaultPrevented: ev.defaultPrevented };
    })()`);
    const orbitCanvasClosed = await page.waitFor(
      `!document.querySelector('[data-orbit-conversation-canvas]') && !document.querySelector('.ob-root.is-chat-open')`,
      4_000,
    );
    if (!orbitCanvasClosed) {
      const diag = await page.eval(`(() => ({
        hasCanvas: Boolean(document.querySelector('[data-orbit-conversation-canvas]')),
        isChatOpen: Boolean(document.querySelector('.ob-root.is-chat-open')),
        activeEl: document.activeElement?.tagName ?? null,
      }))()`);
      assert(false, `Pressing Escape did not close Orbit Open-Canvas conversation: pre=${JSON.stringify(escPreDiag)} post=${JSON.stringify(diag)}`);
    }
    await sleep(250);

    // 11j. Settings overlay backdrop over Orbit preserves mounted Orbit shell inert with ZERO remount
    await page.eval(`(() => {
      const shell = document.querySelector('[data-echo-orbit-view]');
      if (shell) shell.__e2eOrbitMarker = 'preserved_orbit';
    })()`);
    await page.eval(`document.querySelector('button[aria-label="Settings and environments"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings')?.click()`);
    const settingsOverOrbitReady = await page.waitFor(
      `Boolean(document.querySelector('[data-app-modal]')) && location.pathname.startsWith('/settings')`,
      6_000,
    );
    assert(settingsOverOrbitReady, "Opening Settings from Orbit did not open Settings modal");
    const orbitBackdropCheck = await page.eval<{ keptMounted: boolean; markerIntact: boolean; shellInert: boolean }>(`(() => {
      const routeShell = document.querySelector('[data-echo-route-shell]');
      const orbitEl = document.querySelector('[data-echo-orbit-view]');
      return {
        keptMounted: Boolean(orbitEl),
        markerIntact: Boolean(orbitEl && orbitEl.__e2eOrbitMarker === 'preserved_orbit'),
        shellInert: Boolean(routeShell?.hasAttribute('inert')),
      };
    })()`);
    assert(
      orbitBackdropCheck.keptMounted && orbitBackdropCheck.markerIntact && orbitBackdropCheck.shellInert,
      `Orbit did not remain mounted & inert behind Settings modal: ${JSON.stringify(orbitBackdropCheck)}`,
    );
    await sleep(250);
    await page.shot("e2e-15j-orbit-settings-backdrop");
    // Close Settings modal
    await page.eval(`document.querySelector('[data-app-modal] button[aria-label="Close settings"], [data-app-modal] button[aria-label="Close"]')?.click()`);
    await page.waitFor(`!document.querySelector('[data-app-modal]')`, 5_000);
    await sleep(250);

    // 11k. Portrait Tablet (768x1024 -> .turn rotated world + collapsed .ob-allb faces)
    await page.resize(768, 1024, false);
    await sleep(450);
    const tabletCheck = await page.eval<{
      isTurn: boolean;
      hasCollapsedFaces: boolean;
      overflowX: boolean;
      isChatOpen: boolean;
      hasFacesNav: boolean;
      level: string | null;
      face: string | null;
      pathname: string;
      viewport: string;
    }>(`(() => ({
      isTurn: Boolean(document.querySelector('.ob-root.turn')),
      hasCollapsedFaces: Boolean(document.querySelector('[data-orbit-collapsed-faces]')),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      isChatOpen: Boolean(document.querySelector('.ob-root.is-chat-open')),
      hasFacesNav: Boolean(document.querySelector('[data-orbit-faces]')),
      level: document.querySelector('[data-echo-orbit-view]')?.getAttribute('data-orbit-level') ?? null,
      face: document.querySelector('[data-echo-orbit-view]')?.getAttribute('data-orbit-face') ?? null,
      pathname: location.pathname,
      viewport: window.innerWidth + 'x' + window.innerHeight,
    }))()`);
    assert(
      tabletCheck.isTurn && tabletCheck.hasCollapsedFaces && !tabletCheck.overflowX,
      `Orbit portrait tablet check failed: ${JSON.stringify(tabletCheck)}`,
    );
    await page.shot("e2e-15k-orbit-tablet-portrait");

    // 11l. Phone (390x844 -> .turn.small)
    await page.resize(390, 844, true);
    await sleep(450);
    const phoneCheck = await page.eval<{ isSmallTurn: boolean; overflowX: boolean }>(`(() => ({
      isSmallTurn: Boolean(document.querySelector('.ob-root.turn.small')),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    }))()`);
    assert(
      phoneCheck.isSmallTurn && !phoneCheck.overflowX,
      `Orbit phone check failed: ${JSON.stringify(phoneCheck)}`,
    );
    await page.shot("e2e-15l-orbit-phone");

    // 11m. Desktop Light Mode (1440x900)
    await page.resize(1440, 900, false);
    await page.setColorScheme("light");
    await sleep(450);
    await page.shot("e2e-15m-orbit-light");
    await page.setColorScheme("dark");
    await sleep(200);

    // 11n. Bidirectional 'V' toggle back to Dashboard (/echo) restores T3 sidebar cleanly
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }))`);
    const backToDashReady = await page.waitFor(
      `location.pathname === '/echo' && document.documentElement.dataset.echoOrbit === undefined`,
      6_000,
    );
    assert(backToDashReady, "Pressing 'V' in Orbit did not return cleanly to Dashboard /echo and restore sidebar");

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions during Orbit E2E:\n${page.consoleErrors.join("\n")}`,
    );
    console.log("[e2e] PASS 11/11: Complete Orbit / Overview experience verified (Home, Focus, Drag-Cluster, Cluster Zoom, Layouts, Project, Goal, Action Stage, Board Face, Unboxed Open-Canvas Chat, Settings Backdrop, Portrait/Phone/Light, V toggle) with 0 console errors.");
    console.log("\n[e2e] ALL 11 END-TO-END CHECKS PASSED!");
  } finally {
    if (page) await page.close();
    srv.kill();
    await sleep(400);
    try {
      Fs.rmSync(dataRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows handle cleanup delay
    }
  }
}

await main();
