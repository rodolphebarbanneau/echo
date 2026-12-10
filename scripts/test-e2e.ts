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

    // 3. Desktop 1440px 3-column geometry + Orchestrator real T3 ChatView composer + far top-right corner menu
    const realComposerReady = await page.waitFor(
      `Boolean(document.querySelector('aside[aria-label="Orchestrator"] [contenteditable="true"]'))`,
      12_000,
    );
    assert(realComposerReady, "Orchestrator did not auto-mount T3 Code's real embedded ChatView composer");
    await sleep(400);
    await page.shot("e2e-02-home-empty");

    const homeGeom = await page.eval<{
      overflowX: boolean;
      hasAside: boolean;
      asideRight: number | null;
      hasRealComposer: boolean;
      cornerInAside: boolean;
      cornerRight: number | null;
      hasBriefOverflow: boolean;
      headerIconOnly: boolean;
      orchModeHidden: boolean;
      headerStylesMatch: boolean;
      orchResizeMax: number;
      resizeUsesSidebarBorder: boolean;
      cornerUsesAccountAvatar: boolean;
      orchUsesBrainAndScopeBadge: boolean;
      briefMatchesMockup: boolean;
    }>(`(() => {
      const aside = document.querySelector('aside[aria-label="Orchestrator"]');
      const rect = aside?.getBoundingClientRect();
      const composer = aside?.querySelector('[contenteditable="true"]');
      const cornerBtn = document.querySelector('button[aria-label="Settings and environments"]');
      const cornerRect = cornerBtn?.getBoundingClientRect();
      const hasBriefOverflow = Boolean(document.querySelector('button[aria-label="Options for Brief"]'));
      const addWidgetBtn = document.querySelector('button[aria-label="Add a widget"]');
      const editBoardBtn = document.querySelector('button[aria-label="Edit the board"]');
      const boardHeader = addWidgetBtn?.closest('header');
      const orchHeader = aside?.querySelector('header');
      const headerText = boardHeader?.innerText ?? '';
      const headerIconOnly = Boolean(
        addWidgetBtn &&
        editBoardBtn &&
        (addWidgetBtn.textContent?.trim() ?? '') === '' &&
        (editBoardBtn.textContent?.trim() ?? '') === '' &&
        !headerText.includes('Add widget') &&
        !headerText.includes('All widgets')
      );
      const modeBlocks = Array.from(aside?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
      const orchModeHidden = modeBlocks.every((el) => getComputedStyle(el).display === 'none');
      const boardBg = boardHeader ? getComputedStyle(boardHeader).backgroundColor : '';
      const orchBg = orchHeader ? getComputedStyle(orchHeader).backgroundColor : '';
      const boardH = boardHeader ? Math.round(boardHeader.getBoundingClientRect().height) : 0;
      const orchH = orchHeader ? Math.round(orchHeader.getBoundingClientRect().height) : 0;
      const headerStylesMatch = Boolean(
        boardHeader &&
        orchHeader &&
        Math.abs(boardH - orchH) <= 1 &&
        (orchBg === boardBg || (boardBg === 'rgba(0, 0, 0, 0)' && orchBg === getComputedStyle(document.body).backgroundColor))
      );
      const resizeSep = aside?.querySelector('[role="separator"][aria-label="Resize orchestrator panel"]');
      const orchResizeMax = Number(resizeSep?.getAttribute('aria-valuemax') ?? 0);
      const resizeBar = resizeSep?.firstElementChild;
      const resizeUsesSidebarBorder = Boolean(resizeBar && resizeBar.className.includes('bg-sidebar-border') && !resizeBar.className.includes('bg-primary'));
      const cornerAvatar = cornerBtn?.querySelector('[data-echo-account-avatar]');
      const cornerIdenticonPath = cornerAvatar?.querySelector('svg path')?.getAttribute('d') ?? '';
      const cornerIdenticonCells = (cornerIdenticonPath.match(/Z/g)?.length ?? 0) + (cornerAvatar?.querySelectorAll('svg rect').length ?? 0);
      const cornerHasEchoLogo = Boolean(cornerBtn?.querySelector('circle[r="18"]'));
      const cornerUsesAccountAvatar = Boolean(cornerAvatar && cornerIdenticonCells >= 8 && !cornerHasEchoLogo);
      const orchScopeAttr = aside?.getAttribute('data-echo-orch-scope');
      const orchHeaderNoScopeBadge = Boolean(
        orchHeader &&
        orchHeader.textContent?.trim() === 'Orchestrator' &&
        !orchHeader.querySelector('[data-slot="badge"]') &&
        orchScopeAttr === 'all' &&
        !aside?.querySelector('circle[r="18"]')
      );
      const sidebarBackBtn = document.querySelector('[data-app-sidebar] button[aria-label="Go back"]');
      const sidebarFwdBtn = document.querySelector('[data-app-sidebar] button[aria-label="Go forward"]');
      const hasSidebarHistoryArrows = Boolean(
        sidebarBackBtn &&
        sidebarFwdBtn &&
        sidebarBackBtn.getBoundingClientRect().width > 0 &&
        sidebarFwdBtn.getBoundingClientRect().width > 0
      );
      const orchToggleEl = aside?.querySelector('[data-echo-right-panel-toggle]');
      const orchToggleRect = orchToggleEl ? orchToggleEl.getBoundingClientRect() : null;
      const mainText = document.querySelector('main')?.innerText ?? '';
      const briefMatchesMockup =
        mainText.includes('Nothing waits on you.') &&
        mainText.includes('Ask for something new') &&
        !mainText.includes('Ask Echo something');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasAside: Boolean(aside),
        asideRight: rect ? Math.round(rect.right) : null,
        hasRealComposer: Boolean(composer),
        cornerInAside: Boolean(aside && cornerBtn && aside.contains(cornerBtn)),
        cornerRight: cornerRect ? Math.round(cornerRect.right) : null,
        hasBriefOverflow,
        headerIconOnly,
        orchModeHidden,
        headerStylesMatch,
        orchResizeMax,
        resizeUsesSidebarBorder,
        cornerUsesAccountAvatar,
        orchHeaderNoScopeBadge,
        hasSidebarHistoryArrows,
        orchToggleRect: orchToggleRect
          ? {
              right: Math.round(orchToggleRect.right),
              top: Math.round(orchToggleRect.top),
              width: Math.round(orchToggleRect.width),
              height: Math.round(orchToggleRect.height),
            }
          : null,
        briefMatchesMockup,
      };
    })()`);
    assert(!homeGeom.overflowX, "Home 1440px has horizontal overflow");
    assert(homeGeom.hasAside, "Orchestrator panel is not open by default on 1440px desktop");
    assert(
      homeGeom.asideRight !== null && homeGeom.asideRight <= 1440,
      `Orchestrator panel clipped past right viewport (${homeGeom.asideRight} > 1440)`,
    );
    assert(homeGeom.hasRealComposer, "Orchestrator panel is missing T3 Code's real contenteditable composer");
    assert(
      homeGeom.cornerInAside && homeGeom.cornerRight !== null && homeGeom.cornerRight >= 1390,
      `Echo corner menu must sit at far top-right inside Orchestrator header (got cornerInAside=${homeGeom.cornerInAside}, right=${homeGeom.cornerRight})`,
    );
    assert(!homeGeom.hasBriefOverflow, "Stray floating '...' menu button still present on Brief widget");
    assert(homeGeom.headerIconOnly, "Board header must use icon-only Add a widget / Edit the board buttons");
    assert(homeGeom.orchModeHidden, "Orchestrator composer still exposes the T3 Permissions mode switcher!");
    assert(homeGeom.headerStylesMatch, "Orchestrator header surface/height does not match Board header!");
    assert(homeGeom.orchResizeMax >= 1000, `Orchestrator resize max too restrictive (${homeGeom.orchResizeMax} < 1000)`);
    assert(homeGeom.resizeUsesSidebarBorder, "Orchestrator resize handle must match left SidebarRail (bg-sidebar-border, not bg-primary)!");
    assert(homeGeom.cornerUsesAccountAvatar, "Top-right menu trigger must render a deterministic environment identicon avatar instead of the Echo logo!");
    assert(homeGeom.orchHeaderNoScopeBadge, "Standalone Orchestrator header must show BrainIcon + 'Orchestrator' with NO scope badge and no Echo logo!");
    assert(homeGeom.hasSidebarHistoryArrows, "Sidebar header is missing Back/Forward history arrows to the right of Echo!");
    assert(
      homeGeom.orchToggleRect !== null &&
        homeGeom.orchToggleRect.width === 28 &&
        homeGeom.orchToggleRect.height === 28,
      `Orchestrator right-panel toggle must be 28x28 matching T3 Code Toggle size='sm': ${JSON.stringify(homeGeom.orchToggleRect)}`,
    );
    assert(homeGeom.briefMatchesMockup, "Brief widget must match mockup ('Nothing waits on you.' + 'Ask for something new', not 'Ask Echo something')!");
    const homeRightToggleRect = homeGeom.orchToggleRect;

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

    // Verify Orchestrator panel resizes smoothly wider than old 640px cap via pointer drag, then double-click resets
    const resizeSepBox = await page.eval<{ x: number; y: number } | null>(`(() => {
      const sep = document.querySelector('[role="separator"][aria-label="Resize orchestrator panel"]');
      if (!sep) return null;
      const r = sep.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert(resizeSepBox !== null, "Orchestrator resize handle not found");
    await page.mouse("mousePressed", resizeSepBox.x, resizeSepBox.y, { button: "left", buttons: 1, clickCount: 1 });
    await page.mouse("mouseMoved", resizeSepBox.x - 360, resizeSepBox.y, { button: "left", buttons: 1 });
    await page.mouse("mouseReleased", resizeSepBox.x - 360, resizeSepBox.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(200);
    const resizedWidth = await page.eval<number>(
      `Math.round(document.querySelector('aside[aria-label="Orchestrator"]')?.getBoundingClientRect().width ?? 0)`,
    );
    assert(resizedWidth >= 700, `Orchestrator did not resize wider than old 640px cap (got ${resizedWidth}px)`);
    await page.eval(`document.querySelector('[role="separator"][aria-label="Resize orchestrator panel"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(200);

    // Also verify opening the Orchestrator Model Picker popover hides Permissions trigger
    const orchPickerPermCheck = await page.eval<{ opened: boolean; permTriggerVisible: boolean }>(`(async () => {
      const aside = document.querySelector('aside[aria-label="Orchestrator"]');
      const trigger = aside?.querySelector('.group\\\\/model-trigger, button[aria-haspopup="dialog"]');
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
    console.log("[e2e] PASS 3/10: Desktop 3-column geometry, icon-only header, locked Orchestrator permissions & far-top-right corner menu verified.");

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
      `Boolean(document.querySelector('aside[aria-label="Orchestrator"] [data-chat-composer-surface]'))`,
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
      const orchComposer = document.querySelector('aside[aria-label="Orchestrator"] [data-chat-composer-surface]')?.getBoundingClientRect();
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
    assert(homePopInfo.composerWidth >= 330, `Orchestrator composer was overly squeezed (${homePopInfo.composerWidth}px < 330px)`);

    // Open Add a widget dialog -> verify prompt-first "Build a new widget" and ZERO starter templates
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

    // Enter Board Edit Mode -> test real pointer DnD (ZERO scaleX/scaleY squishing, ZERO clipping, persisted reorder!)
    await page.eval(`document.querySelector('button[aria-label="Edit the board"]')?.click()`);
    const editReady = await page.waitFor(
      `Boolean(Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done'))`,
      5_000,
    );
    assert(editReady, "Board Edit mode did not activate");
    await sleep(250);
    await page.shot("e2e-03b2-board-edit-rest");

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

    // Open "Add a widget" dialog and verify its ScrollArea does not inherit rounded corners between header & footer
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
    await sleep(150);

    // Verify Project Board has clean header (NO redundant project breadcrumb, NO 'Settings and rules' tab)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/board`, 1400);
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

    // Verify Goal page (icon-only Pause + Edit + Options header, NO '0/0 met' badge, Edit -> Done works!)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/goals/${seeded.goalId}`, 1400);
    await page.shot("e2e-06-goal");
    const goalHeaderCheck = await page.eval<{
      hasCheckText: boolean;
      hasRunNow: boolean;
      headerHasMetBadge: boolean;
      pauseBtnIconOnly: boolean;
      editBtnIconOnly: boolean;
      optionsBtn28: boolean;
    }>(`(() => {
      const header = document.querySelector('main header');
      const pauseBtn = header?.querySelector('button[aria-label="Pause goal"], button[aria-label="Resume goal"]');
      const editBtn = header?.querySelector('button[aria-label="Edit goal"]');
      const optBtn = header?.querySelector('button[aria-label="Goal options"]');
      const pr = pauseBtn?.getBoundingClientRect();
      const er = editBtn?.getBoundingClientRect();
      const or = optBtn?.getBoundingClientRect();
      return {
        hasCheckText: document.body.innerText.includes('Per-frame render suite passes under 16ms'),
        hasRunNow: document.body.innerText.includes('Run now'),
        headerHasMetBadge: /\\d+\\/\\d+\\s+met/i.test(header?.textContent ?? '') || Boolean(header?.querySelector('[data-slot="badge"]')),
        pauseBtnIconOnly: Boolean(pauseBtn && (pauseBtn.textContent ?? '').trim() === '' && pr && Math.round(pr.width) === 28 && Math.round(pr.height) === 28),
        editBtnIconOnly: Boolean(editBtn && (editBtn.textContent ?? '').trim() === '' && er && Math.round(er.width) === 28 && Math.round(er.height) === 28),
        optionsBtn28: Boolean(optBtn && or && Math.round(or.width) === 28 && Math.round(or.height) === 28),
      };
    })()`);
    assert(
      goalHeaderCheck.hasCheckText &&
        goalHeaderCheck.hasRunNow &&
        !goalHeaderCheck.headerHasMetBadge &&
        goalHeaderCheck.pauseBtnIconOnly &&
        goalHeaderCheck.editBtnIconOnly &&
        goalHeaderCheck.optionsBtn28,
      `Goal page header check failed: ${JSON.stringify(goalHeaderCheck)}`,
    );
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
      };
    })()`);
    assert(!buildingBoardCheck.fipShownOnBoard, "Widget appeared on Board BEFORE build completed!");
    assert(!buildingBoardCheck.builderLeakedToSidebar, "Dedicated widget builder thread leaked into Home sidebar!");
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
    }>(`(() => {
      const modal = document.querySelector('[data-app-modal]');
      const builderPane = modal?.querySelector('[data-echo-orchestrator-chat]');
      const modeBlocks = Array.from(builderPane?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
      return {
        inSettingsModal: Boolean(modal),
        hasAudio: Boolean(modal?.querySelector('audio')),
        hasBuilderChat: Boolean(builderPane?.querySelector('[contenteditable="true"]')),
        builderModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
        hasOldDraftBtn: document.body.innerText.includes('Draft in orchestrator'),
      };
    })()`);
    assert(
      fipStudio.inSettingsModal &&
        fipStudio.hasAudio &&
        fipStudio.hasBuilderChat &&
        fipStudio.builderModeHidden &&
        !fipStudio.hasOldDraftBtn,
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
    // Open Settings via SPA navigation from Home Board (/echo) and assert Home Board + Orchestrator stay mounted in place!
    const homeSettingsBackdrop = await page.eval<{
      opened: boolean;
      pathname: string;
      sameShellNode: boolean;
      sameOrchNode: boolean;
      shellInert: boolean;
      orchInert: boolean;
      shellWidth: number;
      shellHeight: number;
      orchWidth: number;
      hasHomeContentBehind: boolean;
    }>(`(async () => {
      const shellBefore = document.querySelector('[data-echo-route-shell]');
      const orchBefore = document.querySelector('aside[aria-label="Orchestrator"]');
      window.__echoBgShell = shellBefore;
      window.__echoBgOrch = orchBefore;
      const menuBtn = document.querySelector('button[aria-label="Settings and environments"]');
      if (!menuBtn) return { opened: false, pathname: location.pathname, sameShellNode: false, sameOrchNode: false, shellInert: false, orchInert: false, shellWidth: 0, shellHeight: 0, orchWidth: 0, hasHomeContentBehind: false };
      menuBtn.click();
      await new Promise((r) => setTimeout(r, 250));
      const settingsItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings');
      if (!settingsItem) return { opened: false, pathname: location.pathname, sameShellNode: false, sameOrchNode: false, shellInert: false, orchInert: false, shellWidth: 0, shellHeight: 0, orchWidth: 0, hasHomeContentBehind: false };
      settingsItem.click();
      await new Promise((r) => setTimeout(r, 600));
      const modal = document.querySelector('[data-app-modal]');
      const shellAfter = document.querySelector('[data-echo-route-shell]');
      const orchAfter = document.querySelector('aside[aria-label="Orchestrator"]');
      const shellRect = shellAfter ? shellAfter.getBoundingClientRect() : { width: 0, height: 0 };
      const orchRect = orchAfter ? orchAfter.getBoundingClientRect() : { width: 0, height: 0 };
      const shellText = shellAfter?.textContent ?? '';
      return {
        opened: Boolean(modal) && location.pathname.startsWith('/settings/'),
        pathname: location.pathname,
        sameShellNode: Boolean(shellBefore) && shellBefore === shellAfter,
        sameOrchNode: Boolean(orchBefore) && orchBefore === orchAfter,
        shellInert: Boolean(shellAfter?.inert),
        orchInert: Boolean(orchAfter?.inert),
        shellWidth: Math.round(shellRect.width),
        shellHeight: Math.round(shellRect.height),
        orchWidth: Math.round(orchRect.width),
        hasHomeContentBehind: shellText.includes('FIP Radio') && shellText.includes('By project'),
      };
    })()`);
    await page.shot("e2e-08a-settings-over-home");
    assert(
      homeSettingsBackdrop.opened &&
        homeSettingsBackdrop.sameShellNode &&
        homeSettingsBackdrop.sameOrchNode &&
        homeSettingsBackdrop.shellInert &&
        homeSettingsBackdrop.orchInert &&
        homeSettingsBackdrop.shellWidth > 400 &&
        homeSettingsBackdrop.shellHeight > 400 &&
        homeSettingsBackdrop.orchWidth >= 340 &&
        homeSettingsBackdrop.hasHomeContentBehind,
      `Settings modal unmounted or hid Home Board / Orchestrator backdrop: ${JSON.stringify(homeSettingsBackdrop)}`,
    );

    const closedBackToHome = await page.eval<{
      returnedHome: boolean;
      sameShellNode: boolean;
      sameOrchNode: boolean;
      shellActive: boolean;
      orchActive: boolean;
    }>(`(async () => {
      const closeBtn = Array.from(document.querySelectorAll('[data-app-modal] header button')).at(-1);
      if (!closeBtn) return { returnedHome: false, sameShellNode: false, sameOrchNode: false, shellActive: false, orchActive: false };
      closeBtn.click();
      await new Promise((r) => setTimeout(r, 600));
      const shellNow = document.querySelector('[data-echo-route-shell]');
      const orchNow = document.querySelector('aside[aria-label="Orchestrator"]');
      return {
        returnedHome: location.pathname === '/echo' && !document.querySelector('[data-app-modal]'),
        sameShellNode: Boolean(shellNow) && shellNow === window.__echoBgShell,
        sameOrchNode: Boolean(orchNow) && orchNow === window.__echoBgOrch,
        shellActive: Boolean(shellNow) && !shellNow.inert,
        orchActive: Boolean(orchNow) && !orchNow.inert,
      };
    })()`);
    assert(
      closedBackToHome.returnedHome &&
        closedBackToHome.sameShellNode &&
        closedBackToHome.sameOrchNode &&
        closedBackToHome.shellActive &&
        closedBackToHome.orchActive,
      `Closing Settings did not cleanly restore live Home Board without remounting: ${JSON.stringify(closedBackToHome)}`,
    );

    // Also verify Project Board + Project Orchestrator stay mounted behind Settings!
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}`, 1200);
    const projectSettingsBackdrop = await page.eval<{
      opened: boolean;
      sameShellNode: boolean;
      shellInert: boolean;
      orchInert: boolean;
      orchScopeMatchesProject: boolean;
    }>(`(async () => {
      const shellBefore = document.querySelector('[data-echo-route-shell]');
      const menuBtn = document.querySelector('button[aria-label="Settings and environments"]');
      if (!menuBtn) return { opened: false, sameShellNode: false, shellInert: false, orchInert: false, orchScopeMatchesProject: false };
      menuBtn.click();
      await new Promise((r) => setTimeout(r, 250));
      const settingsItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings');
      if (!settingsItem) return { opened: false, sameShellNode: false, shellInert: false, orchInert: false, orchScopeMatchesProject: false };
      settingsItem.click();
      await new Promise((r) => setTimeout(r, 600));
      const shellAfter = document.querySelector('[data-echo-route-shell]');
      const orchAfter = document.querySelector('aside[aria-label="Orchestrator"]');
      const scopeAttr = orchAfter?.getAttribute('data-echo-orch-scope');
      return {
        opened: Boolean(document.querySelector('[data-app-modal]')) && location.pathname.startsWith('/settings/'),
        sameShellNode: Boolean(shellBefore) && shellBefore === shellAfter,
        shellInert: Boolean(shellAfter?.inert),
        orchInert: Boolean(orchAfter?.inert),
        orchScopeMatchesProject: scopeAttr === ${JSON.stringify(seeded.projectId)},
      };
    })()`);
    await page.shot("e2e-08c-settings-over-project");
    assert(
      projectSettingsBackdrop.opened &&
        projectSettingsBackdrop.sameShellNode &&
        projectSettingsBackdrop.shellInert &&
        projectSettingsBackdrop.orchInert &&
        projectSettingsBackdrop.orchScopeMatchesProject,
      `Settings modal over Project Board lost background project board or orchestrator scope: ${JSON.stringify(projectSettingsBackdrop)}`,
    );

    await page.goto(`${baseUrl}/settings/connections`, 1400);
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
    assert(askReplyReady, "Inline Before you answer did not render a reply with 'Add to my answer'");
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
      noStandaloneOrchAside: boolean;
      noDuplicateConvoToggle: boolean;
      singleRightPanelToggle: boolean;
    }>(`(() => {
      const launcher = document.querySelector('[aria-label="Open a surface"]');
      const orchBtn = Array.from(launcher?.querySelectorAll('button') ?? []).find((btn) =>
        btn.textContent?.includes('Orchestrator')
      );
      return {
        hasEchoItem: Boolean(orchBtn) && !orchBtn?.querySelector('circle[r="18"]'),
        hasEchoShortcut: Boolean(orchBtn?.querySelector('kbd')?.textContent?.trim() === 'O'),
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
        !surface.querySelector('circle[r="18"]')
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
      homeRightToggleRect !== null &&
        echoTabCheck.threadRightToggleRect !== null &&
        Math.abs(homeRightToggleRect.right - echoTabCheck.threadRightToggleRect.right) <= 2 &&
        Math.abs(homeRightToggleRect.top - echoTabCheck.threadRightToggleRect.top) <= 2 &&
        homeRightToggleRect.width === echoTabCheck.threadRightToggleRect.width &&
        homeRightToggleRect.height === echoTabCheck.threadRightToggleRect.height,
      `Right-panel toggle alignment diverged between Home Board (${JSON.stringify(homeRightToggleRect)}) and Thread (${JSON.stringify(echoTabCheck.threadRightToggleRect)})!`,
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

    // Navigate to Home Board, wait for Overview button to mount, then click to enter Overview (Orbit)
    await page.goto(`${baseUrl}/echo`, 1200);
    const overviewBtnReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-overview-trigger]'))`,
      8_000,
    );
    assert(overviewBtnReady, "Overview trigger button did not mount on Home Board");
    await page.eval(`document.querySelector('[data-echo-overview-trigger]')?.click()`);
    const orbitHomeReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="home"] [data-orbit-canvas]')) && document.documentElement.dataset.echoOrbit === 'true'`,
      8_000,
    );
    assert(orbitHomeReady, "Clicking Overview trigger did not open Orbit Home with data-echo-orbit='true'");
    await sleep(600);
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

    // 11d. Click cluster head 'Core' to zoom into Cluster view
    await page.eval(`document.querySelector('.ob-head-btn')?.click()`);
    const clusterZoomReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"]')) && Boolean(document.querySelector('.ob-cluster-back'))`,
      6_000,
    );
    assert(clusterZoomReady, "Clicking cluster head did not open Cluster Zoom view with centered back button");
    await sleep(450);
    await page.shot("e2e-15d-orbit-cluster-zoom");

    // Test Layout menu modes ("Needs you first", "In order", back to "Free") on Home — auto-closes on click!
    await page.eval(`document.querySelector('.ob-cluster-back')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="home"]'))`, 5_000);
    await sleep(300);
    await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
    const layoutMenuOpen = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="menu-popup"]')) && (document.querySelector('[data-slot="menu-popup"]')?.textContent ?? '').includes('Needs you first')`,
      4_000,
    );
    assert(layoutMenuOpen, "Orbit Layout menu did not open");
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"], [data-slot="menu-popup"] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Needs you first'))?.click()`);
    const layoutMenuAutoClosed = await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]')`, 4_000);
    assert(layoutMenuAutoClosed, "Orbit Layout menu did not auto-close after selecting 'Needs you first'");
    await sleep(350);
    await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"], [data-slot="menu-popup"] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Free'))?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]')`, 4_000);
    await sleep(250);

    // 11e. Project View (/echo/orbit/projects/$projectId) + Goals tab & zero-jump Goal View
    await page.goto(`${baseUrl}/echo/orbit/projects/${seeded.projectId}`, 1300);
    const orbitProjReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-project-view]')) && Boolean(document.querySelector('#obList'))`,
      6_000,
    );
    assert(orbitProjReady, "Orbit Project View did not render");
    await sleep(350);
    await page.shot("e2e-15e-orbit-project");

    // Measure first goal ring geometry on Goals tab before entering Goal View
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-project-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.click()`);
    const goalsTabActive = await page.waitFor(
      `Array.from(document.querySelectorAll('[data-orbit-project-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.getAttribute('aria-selected') === 'true'`,
      3_000,
    );
    assert(goalsTabActive, "Goals tab did not activate in Orbit Project View");
    await sleep(200);
    const projRingMetrics = await page.eval<{ sw: number; d: string } | null>(`(() => {
      const seg = document.querySelector('[data-orbit-project-view] .ob-dial-seg');
      if (!seg) return null;
      return { sw: Number(seg.getAttribute('stroke-width') ?? 0), d: seg.getAttribute('d') ?? '' };
    })()`);

    // 11f. Goal View (/echo/orbit/projects/$projectId/goals/$goalId) + verify zero ring jump & ← Goals returns to Goals tab
    await page.eval(`document.querySelector('#obList .ob-row')?.click()`);
    const orbitGoalReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-goal-view]')) && (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').includes('Per-frame render suite passes under 16ms')`,
      6_000,
    );
    assert(orbitGoalReady, "Orbit Goal View did not render goal checks");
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
    const actionStageCheck = await page.eval<{ hasCorner: boolean; hasSpine: boolean; hasChoices: boolean }>(`(() => ({
      hasCorner: Boolean(document.querySelector('.ob-corner-svg')),
      hasSpine: Boolean(document.querySelector('.ob-spine')),
      hasChoices: document.querySelectorAll('.ob-choice').length >= 2,
    }))()`);
    assert(
      actionStageCheck.hasCorner && actionStageCheck.hasSpine && actionStageCheck.hasChoices,
      `Orbit Action Stage missing corner ring, check spine, or choices: ${JSON.stringify(actionStageCheck)}`,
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
    const explainCheck = await page.eval<{ hasDeadScrim: boolean; hasFloatingCapCard: boolean; hasInlineAnswer: boolean }>(`(() => ({
      hasDeadScrim: Boolean(document.querySelector('.ob-scrim')),
      hasFloatingCapCard: Boolean(document.querySelector('.ob-cap-card')),
      hasInlineAnswer: Boolean(document.querySelector('[data-orbit-action-answer] [data-action-side-chat]')?.textContent?.includes('Add to my answer')),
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

    // 11i. Rising Orchestrator Conversation Sheet via 'C' key
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`);
    const orbitSheetReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-conversation-sheet] [contenteditable="true"]'))`,
      12_000,
    );
    assert(orbitSheetReady, "Pressing 'C' in Orbit did not open rising live Orchestrator conversation sheet");
    await sleep(350);
    await page.shot("e2e-15i-orbit-sheet");
    // Close sheet via Escape
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.querySelector('[data-orbit-conversation-sheet]')`, 4_000);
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
    const tabletCheck = await page.eval<{ isTurn: boolean; hasCollapsedFaces: boolean; overflowX: boolean }>(`(() => ({
      isTurn: Boolean(document.querySelector('.ob-root.turn')),
      hasCollapsedFaces: Boolean(document.querySelector('[data-orbit-collapsed-faces]')),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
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
    console.log("[e2e] PASS 11/11: Complete Orbit / Overview experience verified (Home, Focus, Drag-Cluster, Cluster Zoom, Layouts, Project, Goal, Action Stage, Board Face, Rising Sheet, Settings Backdrop, Portrait/Phone/Light, V toggle) with 0 console errors.");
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
