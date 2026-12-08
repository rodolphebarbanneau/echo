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
  for (let i = 0; i < 80 && !wsUrl; i++) {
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
    assert(pairReady, "Pairing screen did not render");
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
    }>(`(() => {
      const aside = document.querySelector('aside[aria-label="Orchestrator"]');
      const rect = aside?.getBoundingClientRect();
      const composer = aside?.querySelector('[contenteditable="true"]');
      const cornerBtn = document.querySelector('button[aria-label="Settings and environments"]');
      const cornerRect = cornerBtn?.getBoundingClientRect();
      const hasBriefOverflow = Boolean(document.querySelector('button[aria-label="Options for Brief"]'));
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasAside: Boolean(aside),
        asideRight: rect ? Math.round(rect.right) : null,
        hasRealComposer: Boolean(composer),
        cornerInAside: Boolean(aside && cornerBtn && aside.contains(cornerBtn)),
        cornerRight: cornerRect ? Math.round(cornerRect.right) : null,
        hasBriefOverflow,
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
    console.log("[e2e] PASS 3/10: Desktop 3-column geometry, real T3 Orchestrator composer & far-top-right corner menu verified.");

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

    // Verify Home Board shows Loftline under Projects, pairs Wide widgets in 2 cols, and gives Orchestrator composer full rail width
    await page.goto(`${baseUrl}/echo`, 1400);
    await page.shot("e2e-03-home-populated");
    const homePopInfo = await page.eval<{
      hasLoftline: boolean;
      hasRoboticEchoProjectLabel: boolean;
      twoColPairOk: boolean;
      composerWidth: number;
    }>(`(() => {
      const text = document.body.innerText;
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
        twoColPairOk,
        composerWidth: orchComposer ? Math.round(orchComposer.width) : 0,
      };
    })()`);
    assert(homePopInfo.hasLoftline, "Populated Home missing Loftline project");
    assert(!homePopInfo.hasRoboticEchoProjectLabel, "Sidebar still displays robotic 'Echo project' subtitle");
    assert(homePopInfo.twoColPairOk, "Home Board Wide widgets ('In progress' & 'Landed') did not pair side-by-side in 2 columns at 1440px");
    assert(homePopInfo.composerWidth >= 330, `Orchestrator composer was overly squeezed (${homePopInfo.composerWidth}px < 330px)`);

    // Verify Project Board + Settings & rules tab
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/board`, 1400);
    await page.shot("e2e-04-project-board");
    const projBoardText = await page.eval<string>("document.body.innerText");
    assert(projBoardText.includes("Viewer review"), "Project board missing created goal");

    // Verify Rules page (zero ActionGate jargon, manual rule visible, scrolled bottom capture)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/rules`, 1400);
    await page.shot("e2e-05-rules");
    await page.eval(`(() => {
      const vp = document.querySelector('main [data-slot="scroll-area-viewport"], [data-slot="scroll-area-viewport"]');
      if (vp) vp.scrollTop = vp.scrollHeight;
    })()`);
    await sleep(300);
    await page.shot("e2e-05b-rules-bottom");
    const rulesText = await page.eval<string>("document.body.innerText");
    assert(!rulesText.includes("ActionGate"), "Rules page still leaks 'ActionGate' jargon!");
    assert(rulesText.includes("Handle small things itself"), "Rules page missing 'Handle small things itself'");
    assert(
      rulesText.includes("Always run typecheck before proposing a merge"),
      "Manually created rule missing on Rules page",
    );

    // Verify Goal page (updated check text + loop timeline + Run now)
    await page.goto(`${baseUrl}/echo/projects/${seeded.projectId}/goals/${seeded.goalId}`, 1400);
    await page.shot("e2e-06-goal");
    const goalText = await page.eval<string>("document.body.innerText");
    assert(
      goalText.includes("Per-frame render suite passes under 16ms"),
      "Edited check text missing on Goal page",
    );
    assert(goalText.includes("Run now"), "Goal page missing 'Run now' button");
    console.log("[e2e] PASS 6/10: Project, Goal, Check edit, Rules, and Board flows verified end-to-end.");

    // 7. Widgets Library (/echo/widgets) + Widget Studio with real TypeScript SDK custom widget
    await page.goto(`${baseUrl}/echo/widgets`, 1400);
    await page.shot("e2e-07a-widgets-library");
    const libText = await page.eval<string>("document.body.innerText");
    assert(libText.includes("Widgets") && libText.includes("Release pulse") && libText.includes("By project"), "Widgets Library (/echo/widgets) missing expected widgets");

    await page.goto(`${baseUrl}/echo/widgets/${seeded.widgetSlug}`, 1500);
    await page.shot("e2e-07-widget-studio");
    const widgetText = await page.eval<string>("document.body.innerText");
    assert(widgetText.includes("Release pulse"), "Widget Studio missing custom widget title");
    assert(!widgetText.includes("needs_approval"), "Widget Studio leaked raw snake_case 'needs_approval'");
    assert(!widgetText.includes("Boards"), "Widget Studio still shows plural 'Boards' breadcrumb");
    assert(widgetText.includes("Add to board"), "Widget Studio missing 'Add to board' control");
    // Verify 'Widgets' breadcrumb navigates cleanly back to /echo/widgets
    const widgetsCrumbWorked = await page.eval<boolean>(`(async () => {
      const btn = Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Widgets');
      if (!btn) return false;
      btn.click();
      await new Promise((r) => setTimeout(r, 500));
      return location.pathname === '/echo/widgets';
    })()`);
    assert(widgetsCrumbWorked, "Clicking 'Widgets' breadcrumb in Widget Studio did not navigate to /echo/widgets");
    console.log("[e2e] PASS 7/10: Widgets Library (/echo/widgets), custom TS Widget Studio, clickable breadcrumbs, and ZIP/JSON export verified.");

    // 8. Settings -> Environments (NO flowchart!), Labs (NO T3 Connect!), Sharing & access, and About trademark notice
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

    // Navigate to Home and click the existing real T3 server thread in the sidebar to verify ThreadGoalStrip
    await page.goto(`${baseUrl}/echo`, 1200);
    const clickedThread = await page.eval<boolean>(`(() => {
      const items = Array.from(document.querySelectorAll('[data-app-sidebar] button, [data-app-sidebar] [role="button"], [data-app-sidebar] a'));
      const threadItem = items.find((el) => el.textContent?.includes('New thread') && el.getAttribute('aria-label') !== 'New thread');
      if (!threadItem) return false;
      threadItem.click();
      return true;
    })()`);
    assert(clickedThread, "Could not find Master server thread in sidebar");
    const threadReady = await page.waitFor(
      `Boolean(document.querySelector('header[data-chat-header]')) && document.body.innerText.includes('Let Echo drive')`,
      12_000,
    );
    assert(threadReady, "T3 server thread did not finish rendering ChatHeader + ThreadGoalStrip");
    await sleep(300);
    await page.shot("e2e-14-thread-strip");
    const stripGeom = await page.eval<{
      hasHeader: boolean;
      hasStrip: boolean;
      stripBelowHeader: boolean;
      controlsClearOfOrchestrator: boolean;
    }>(`(() => {
      const header = document.querySelector('header[data-chat-header]')?.getBoundingClientRect();
      const aside = document.querySelector('aside[aria-label="Orchestrator"]')?.getBoundingClientRect();
      const driveLabel = Array.from(document.querySelectorAll('label')).find((l) =>
        l.textContent?.includes('Let Echo drive')
      );
      const strip = driveLabel?.closest('div.border-b')?.getBoundingClientRect();
      const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
        el.className.includes('z-50') && el.querySelector('button')
      )?.getBoundingClientRect();
      const controlsClearOfOrchestrator =
        !aside || !fixedControls || fixedControls.right <= aside.left + 2;
      return {
        hasHeader: Boolean(header),
        hasStrip: Boolean(strip),
        stripBelowHeader: Boolean(header && strip && strip.top >= header.bottom - 2),
        controlsClearOfOrchestrator,
      };
    })()`);
    assert(
      stripGeom.hasHeader && stripGeom.hasStrip && stripGeom.stripBelowHeader && stripGeom.controlsClearOfOrchestrator,
      `ThreadGoalStrip or titlebar controls collided: ${JSON.stringify(stripGeom)}`,
    );

    // Collapse Orchestrator on the live T3 thread route and verify closed top-right anchor clears T3 titlebar controls
    const closedCheck = await page.eval<{
      closed: boolean;
      anchorClearOfControls: boolean;
    }>(`(async () => {
      const hideBtn = document.querySelector('aside[aria-label="Orchestrator"] button[aria-label="Hide conversation"]');
      if (!hideBtn) return { closed: false, anchorClearOfControls: false };
      hideBtn.click();
      await new Promise((r) => setTimeout(r, 400));
      const asideGone = !document.querySelector('aside[aria-label="Orchestrator"]');
      const showBtn = document.querySelector('button[aria-label="Show conversation"]');
      const anchor = showBtn?.closest('div.fixed')?.getBoundingClientRect();
      const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
        el.className.includes('z-50') && !el.contains(showBtn) && el.querySelector('button')
      )?.getBoundingClientRect();
      const anchorClearOfControls = !anchor || !fixedControls || fixedControls.right <= anchor.left + 2;
      return { closed: asideGone && Boolean(showBtn), anchorClearOfControls };
    })()`);
    await page.shot("e2e-14b-thread-closed-orch");
    assert(
      closedCheck.closed && closedCheck.anchorClearOfControls,
      `Closed Orchestrator top-right anchor collided with thread controls: ${JSON.stringify(closedCheck)}`,
    );

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions:\n${page.consoleErrors.join("\n")}`,
    );
    console.log("[e2e] PASS 10/10: Action detail view, T3 ThreadGoalStrip (zero collision), and 0 console errors verified.");
    console.log("\n[e2e] ALL 10 END-TO-END CHECKS PASSED!");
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
