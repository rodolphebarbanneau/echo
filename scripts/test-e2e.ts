import { launchFixture, fixtureBearer } from "./fixture-provider.ts";
import { verifyFixtureTurns } from "./fixture-turns.ts";
import { offlineEnvironment } from "./offline-environment.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as Fs from "node:fs";
import { findBrowserExecutable, offlineBrowserArgs } from "./test-browser.ts";
import { getFreePort } from "./server-process.ts";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const WEB_CLIENT = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "dist", "index.html");
const SHOTS_DIR = Process.env.ECHO_E2E_SHOTS_DIR || null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`E2E ASSERTION FAILED: ${msg}`);
  }
}

interface CdpPage {
  readonly cookies: (origin: string) => Promise<string>;
  readonly consoleErrors: Array<string>;
  readonly addInitScript: (source: string) => Promise<string>;
  readonly removeInitScript: (identifier: string) => Promise<void>;
  readonly insertText: (text: string) => Promise<void>;
  readonly pressEscape: () => Promise<void>;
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

async function openBrowser(browserRequest: (url: string) => void, width = 1440, height = 900): Promise<CdpPage> {
  const executable = findBrowserExecutable();
  const profile = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-browser-"));
  let proc: ReturnType<typeof spawn> | undefined;
  const cleanup = async () => {
    proc?.kill();
    await Fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  };
  try {
    proc = spawn(
      executable,
      [
        "--headless=new",
        ...(Process.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
        "--disable-gpu",
        "--hide-scrollbars",
        ...offlineBrowserArgs,
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`,
        "about:blank",
      ],
      { stdio: "ignore", env: offlineEnvironment(profile), windowsHide: true },
    );
    await once(proc, "spawn");
    return await connectBrowser(profile, browserRequest, cleanup, width, height);
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function connectBrowser(
  profile: string,
  browserRequest: (url: string) => void,
  cleanup: () => Promise<void>,
  width: number,
  height: number,
): Promise<CdpPage> {
  const portFile = Path.join(profile, "DevToolsActivePort");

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
    if (data.method === "Network.requestWillBeSent") {
      browserRequest((data.params as { request: { url: string } }).request.url);
    }
    if (data.method === "Network.webSocketCreated") {
      browserRequest((data.params as { url: string }).url);
    }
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
  await send("Network.enable");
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
    async cookies(origin) {
      const { cookies } = await send("Network.getCookies", { urls: [origin] });
      return (cookies as Array<{ name: string; value: string }>)
        .map(({ name, value }) => name + "=" + value).join("; ");
    },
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
    async insertText(text) {
      await send("Input.insertText", { text });
    },
    async pressEscape() {
      for (const type of ["rawKeyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      }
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
      await cleanup();
    },
  };
  return page;
}

async function chooseThreadDestination(page: CdpPage, title: "Orchestrator" | "No project"): Promise<void> {
  const selector = '[data-command-palette] [data-slot="command-item"]';
  await page.eval(`document.querySelector('[data-app-sidebar] button[aria-label="New thread"]')?.click()`);
  // Scratch depends on the native environment becoming ready, independently of Project rows.
  assert(await page.waitFor(`Array.from(document.querySelectorAll('${selector}')).some((el) => el.innerText.includes("No project"))`, 15_000),
    "New thread picker did not offer scratch on the connected environment");

  const items = await page.eval<string[]>(`Array.from(document.querySelectorAll('${selector}'), (el) => el.innerText.trim())`);
  assert(
    items[0]?.includes("Orchestrator") && items[1]?.includes("No project") &&
      !items.some((item) => /Echo Orchestrator|Echo Widget - /.test(item)),
    `Wrong order or internal project leaked into New thread: ${JSON.stringify(items)}`,
  );
  await page.shot(title === "Orchestrator" ? "e2e-02-picker" : "e2e-03-picker");
  await page.eval(`document.querySelectorAll('${selector}')[${title === "Orchestrator" ? 0 : 1}].click()`);
}

// Match the native chat stack spacer at each breakpoint. The tests use an
// emulated viewport without device cutouts, so the safe-area inset is zero.
const nativeComposerInset = `parseFloat(getComputedStyle(document.documentElement).fontSize) *
  (matchMedia("(min-width: 40rem)").matches ? 1.25 : 1)`;

async function verifyComposerDock(page: CdpPage, name: string, board = false) {
  const ready = await page.waitFor(`(() => {
    const host = document.querySelector('[data-echo-floating-composer]');
    if (!host) return false;
    const box = host.getBoundingClientRect();
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (!box.height || !near(innerHeight - box.bottom, ${nativeComposerInset})) return false;
    if (!${board}) return true;
    const dock = host.closest('[data-echo-board-composer]');
    const scroll = document.querySelector('[data-board-scroll]');
    if (!dock || !scroll) return false;
    const bounds = dock.getBoundingClientRect();
    const view = scroll.getBoundingClientRect();
    const pane = scroll.querySelector('[data-slot="scroll-area-viewport"]');
    return near(bounds.bottom, view.bottom) && near(bounds.left, view.left) &&
      near(bounds.right, view.right) && getComputedStyle(dock).backgroundImage === "none" &&
      pane && parseFloat(getComputedStyle(pane).scrollPaddingBottom) >= bounds.height - 1;
  })()`, 4000);
  assert(ready, name + " lost native bottom spacing or full-width Board coverage");
}

async function verifyActionFooter(page: CdpPage, name: string) {
  const ready = await page.waitFor(`(() => {
    const view = document.querySelector('[data-action-scroll] [data-slot="scroll-area-viewport"]');
    const footer = document.querySelector('[data-action-footer]');
    const strip = footer?.querySelector('[data-slot="composer-context-strip"]');
    if (!view || !footer || !strip) return false;
    const viewport = view.getBoundingClientRect();
    const dock = footer.getBoundingClientRect();
    const article = view.querySelector('article')?.getBoundingClientRect();
    const shell = footer.querySelector('[data-slot="composer-shell"]')?.getBoundingClientRect();
    return viewport.height > 0 && Math.abs(viewport.bottom - dock.bottom) <= 1 &&
      Math.abs(innerHeight - dock.bottom) <= 1 &&
      Math.abs(parseFloat(getComputedStyle(strip).paddingBottom) - (${nativeComposerInset})) <= 1 &&
      parseFloat(getComputedStyle(view).scrollPaddingBottom) >= dock.height - 1 &&
      article && shell && Math.abs(article.left - shell.left) < 1 && Math.abs(article.right - shell.right) < 1 &&
      strip.scrollWidth <= strip.clientWidth + 1;
  })()`, 4000);
  assert(ready, name + " should scroll behind the aligned Action composer with room for its controls");
}

async function sampleComposerTransition(page: CdpPage, variant: "board" | "orbit"): Promise<void> {
  await verifyComposerDock(page, variant + " resting", variant === "board");
  const frames = await page.eval<Array<{ glass: boolean; height: number; bottom: number; width: number }>>(`(async () => {
    const host = document.querySelector('[data-echo-floating-composer]');
    const toggle = host?.querySelector('[aria-label="Orchestrator conversation"]');
    if (!host || !toggle || toggle.getAttribute('aria-pressed') !== 'false') throw Error('Collapsed toggle absent');
    const sample = () => {
      const box = host.getBoundingClientRect();
      const shell = host.querySelector('[data-slot="composer-shell"]');
      const panel = host.querySelector('[data-slot="composer-host"]');
      const editor = host.querySelector('[data-chat-composer-main-surface]');
      const glass = host.isConnected && getComputedStyle(host).backgroundImage === "none" &&
        [shell && getComputedStyle(shell, "::before"), panel && getComputedStyle(panel, "::before"),
          editor && getComputedStyle(editor)].some(style =>
            style && style.display !== "none" && style.backdropFilter.includes("blur("));
      return { glass, bottom: box.bottom, height: box.height, width: box.width };
    };
    const frames = [sample()];
    host.querySelector('[data-echo-floating-composer-trigger]').click();
    const start = performance.now();
    // On a cold load a single render can take the entire transition duration.
    // Keep checking every frame until the expanded box has actually settled.
    let stable = 0;
    do {
      await new Promise(requestAnimationFrame);
      const previous = frames.at(-1);
      const frame = sample();
      frames.push(frame);
      stable = frame.height > frames[0].height && frame.height === previous.height &&
        frame.width === previous.width ? stable + 1 : 0;
      if (stable >= 2 && performance.now() - start >= 360) return frames;
    } while (performance.now() - start < 4000);
    throw Error('Composer expansion did not settle: ' + JSON.stringify(frames.slice(-4)));
  })()`);
  const initial = frames[0];
  const final = frames.at(-1);
  assert(initial && final && final.height > initial.height && final.width >= initial.width &&
    frames.every((frame) => frame.glass && frame.height > 0 && Math.abs(frame.bottom - initial.bottom) < 2),
    `${variant} composer lost its surface, anchor or dimensions: ${JSON.stringify(frames)}`);
  await verifyComposerDock(page, variant + " expanded", variant === "board");
}

async function exerciseConversationToggle(page: CdpPage, variant: "board" | "orbit"): Promise<void> {
  const selector = variant === "orbit" ? "[data-orbit-conv-toggle]" : "[data-board-orchestrator-open]";
  const stage = variant === "orbit" ? "[data-orbit-conversation-canvas]" : "[data-echo-orchestrator-view]";
  const draft = "Keep this unsent " + variant + " draft";
  const before = await page.eval<string>("location.href");
  const editable = '[data-echo-floating-composer] [contenteditable="true"]';
  const checkAction = `(() => {
    const host = document.querySelector('[data-echo-floating-composer]');
    const button = host?.querySelector('${selector}[aria-pressed="false"]');
    const chat = button?.getBoundingClientRect();
    const send = host?.querySelector('button[type="submit"]')?.getBoundingClientRect();
    return button?.querySelector("svg.lucide-bot-message-square") && chat && send &&
      chat.width > 0 && send.width > 0 && chat.right <= send.left + 1 &&
      send.left - chat.right < 24 && Math.abs(chat.top - send.top) < 8;
  })()`;
  assert(await page.waitFor(checkAction), variant + " conversation toggle is not beside the native submit button");
  await page.eval(`document.querySelector('${editable}').focus()`);
  await page.insertText(draft);
  assert(await page.waitFor(`document.querySelector('${editable}')?.innerText.includes('${draft}') && ${checkAction}`), "Draft displaced the conversation toggle");
  await page.eval(`document.querySelector('[data-echo-floating-composer] ${selector}')?.click()`);
  assert(await page.waitFor(`document.querySelector('${stage} [contenteditable="true"]')?.innerText.includes('${draft}') &&
    document.querySelector('${stage} ${selector}[aria-pressed="true"] svg.lucide-bot-message-square')`),
    variant + " lost draft or pressed conversation toggle");
  if (variant === "orbit") {
    assert(await page.waitFor(`(() => {
      const current = document.querySelector('[data-orbit-topbar] [aria-current="page"]');
      return current?.textContent.trim() === 'Orchestrator' && Boolean(current.querySelector('[data-echo-orchestrator-switcher] .lucide-chevron-down'));
    })()`), "Orbit should use the shared Orchestrator title switcher");
  }
  await page.shot("e2e-" + variant + "-toggle-open");
  await page.eval(`document.querySelector('${stage} ${selector}[aria-pressed="true"]').click()`);
  assert(await page.waitFor(`location.href === ${JSON.stringify(before)} && !document.querySelector('${stage}') && document.querySelector('[data-echo-floating-composer]')`), "Conversation did not restore " + before);
  await page.eval(`document.querySelector('[data-echo-floating-composer-trigger]')?.click()`);
  assert(await page.waitFor(`document.querySelector('${editable}')?.innerText.trim() === '${draft}' && ${checkAction}`),
    "Return should restore the unsent draft and unpressed toggle");
  await page.eval(`(() => {
    const editor = document.querySelector('${editable}');
    editor.focus();
    getSelection().selectAllChildren(editor);
    document.execCommand('delete');
  })()`);
  assert(await page.waitFor(`!document.querySelector('${editable}')?.innerText.trim()`), "Could not clear the test draft");
}

async function verifySpacePath(page: CdpPage, kind: "Goal" | "Action", spaceId: string, icon: string) {
  const valid = await page.waitFor(`(() => {
    const nav = document.querySelector('nav[aria-label="${kind} path"]');
    return nav?.querySelector('[data-echo-workspace="${spaceId}"] [data-space-icon]') &&
      nav.querySelectorAll('li[aria-hidden]').length === 1 &&
      Boolean(nav.querySelector('[aria-current="page"] svg[class*="${icon}"]')) &&
      Boolean(nav.closest('header')?.querySelector('button[data-echo-space-settings="${spaceId}"]'));
  })()`);
  assert(valid, kind + " path must have its Space, kind icon, title and scoped settings");
}

async function verifyCompactWorkspacePath(page: CdpPage, title: "Action" | "Orchestrator"): Promise<void> {
  await page.resize(320, 720, true);
  if (title === "Action") await verifyActionFooter(page, "Compact reply");
  const readable = await page.eval<boolean>(`(() => {
    const nav = document.querySelector('nav[aria-label="${title} path"]');
    const current = nav?.querySelector('[aria-current="page"] [data-slot="workspace-breadcrumb-text"]');
    if (!current) return false;
    const label = current.getBoundingClientRect();
    const header = nav.closest('header').getBoundingClientRect();
    return label.width >= 32 && label.right <= header.right && label.top >= header.top &&
      label.bottom <= header.bottom && nav.scrollWidth <= nav.clientWidth + 1;
  })()`);
  await page.shot("e2e-compact-" + title.toLowerCase());
  assert(readable, title + " header lost the current page on a small phone");
  await page.resize(1440, 900, false);
}

// Measure rendered targets, not just container widths. A reset on a button can erase
// its space around the label while the rest of the navigation still fits perfectly.
async function measureBoardTabs(page: CdpPage, selector: string) {
  const result = await page.eval<{ issues: string[]; style: string }>(`(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    const buttons = [...row.querySelectorAll("button")];
    const active = row.querySelector('button[aria-pressed="true"]');
    const plus = row.querySelector('button[aria-label="New board"]');
    if (!active || !plus || buttons.at(-1) !== plus) throw Error("Missing selected board tab or add control");
    const bounds = row.getBoundingClientRect();
    const issues = [];
    const near = (a, b) => Math.abs(a - b) <= 0.6;
    const gap = parseFloat(getComputedStyle(row).columnGap);
    const tools = row.hasAttribute("data-orbit-faces")
      ? document.querySelector(".ob-top-right")
      : document.querySelector("[data-echo-overview-trigger]")?.parentElement;
    if (!tools || !near(gap, parseFloat(getComputedStyle(tools).columnGap)))
      issues.push("tab gap differs from header controls " + gap);
    buttons.forEach((button, index) => {
      const box = button.getBoundingClientRect();
      const label = button.getAttribute("aria-label") ?? button.textContent;
      if (!near(box.height, 28) || !near(box.top + box.height / 2, bounds.top + bounds.height / 2))
        issues.push("misaligned " + label);
      if (index && !near(box.left - buttons[index - 1].getBoundingClientRect().right, gap))
        issues.push("uneven gap before " + label);
      if (button === plus) {
        if (!near(box.width, box.height) || !near(box.right, bounds.right)) issues.push("misplaced add button");
      } else {
        const text = button.querySelector('span').getBoundingClientRect();
        if (!near(text.left - box.left, 10) || !near(box.right - text.right, 10))
          issues.push("incorrect label insets for " + label);
      }
    });
    const css = getComputedStyle(active);
    if (css.backgroundColor === "rgba(0, 0, 0, 0)") issues.push("missing active background");
    return {
      issues,
      style: [css.backgroundColor, css.color, css.fontSize, css.fontWeight, css.borderRadius, gap].join("|"),
    };
  })()`);
  assert(!result.issues.length, `Invalid board tabs in ${selector}. ${result.issues.join(", ")}`);
  return result.style;
}

// Orbit uses frame-driven springs. A resize or selected tab can be committed
// while the markers still have their phone or previous-tab dimensions.
async function waitForOrbitFocus(page: CdpPage, view: "space" | "goal"): Promise<void> {
  const settled = await page.eval<boolean>(`new Promise(resolve => {
    let previous, frames = 0, since = 0;
    const deadline = performance.now() + 4000;
    const sample = now => {
      const root = document.querySelector('[data-orbit-${view}-view]');
      const stroke = Number(root?.querySelector('.ob-dial-seg')?.getAttribute('stroke-width'));
      const size = root?.querySelector('.ob-act-mark')?.getBoundingClientRect().width;
      const current = [stroke, size].join('/');
      if (!stroke || !size || previous !== current) {
        previous = current;
        frames = 0;
        since = now;
      } else if (++frames >= 4 && now - since >= 100) {
        return resolve(true);
      }
      if (now >= deadline) return resolve(false);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  })`);
  assert(settled, `Orbit ${view} ring and marker sizes did not settle`);
}

async function verifyOrbitPath(page: CdpPage, context: string): Promise<void> {
  const issues = await page.eval<string[]>(`(() => {
    const nav = document.querySelector('[data-orbit-utility-header]') ?? document.querySelector('.ob-crumb');
    if (!nav) return ['missing path'];
    const errors = [];
    const row = nav.querySelector(':scope > ol') ?? nav;
    const rect = el => el.getBoundingClientRect();
    const visible = el => getComputedStyle(el).display !== 'none' && !el.classList.contains('sr-only');
    const items = Array.from(row.children).filter(visible);
    const bounds = rect(row);
    const center = r => (r.top + r.bottom) / 2;
    const near = (a, b) => Math.abs(a - b) <= 0.6;
    let edge = bounds.left;
    for (const item of items) {
      const target = item.querySelector('.ob-root-link, [data-orbit-history]') ?? item;
      const r = rect(target);
      const name = target.textContent.trim() || target.tagName;
      if (!r.width || !near(center(r), center(bounds)) || r.left < edge - 0.6 || r.right > bounds.right + 0.6)
        errors.push(name + ' outside path, misaligned or overlapping');
      if (target.matches('[data-orbit-history]')) {
        const arrows = Array.from(target.querySelectorAll('button')).map(rect);
        if (!near(r.left - edge, 8) || arrows.length !== 2 || !near(arrows[1].left - arrows[0].right, 2) ||
            arrows.some(a => a.width < 24 || !near(a.width, a.height) || !near(center(a), center(r))))
          errors.push('history geometry ' + JSON.stringify({ gap: r.left - edge, arrows }));
      } else if (target.matches('[aria-hidden="true"]')) {
        if (!near(r.width, 12) || !near(edge, r.left)) errors.push('uneven separator');
      } else {
        const css = getComputedStyle(target);
        if (css.paddingLeft !== '6px' || css.paddingRight !== '6px' || !near(edge, r.left) ||
            (target.matches('button') && !near(r.height, 28)))
          errors.push(name + ' target: ' + css.padding + ' at ' + (r.left - edge) + 'px gap, height ' + r.height);
        for (const label of target.querySelectorAll('.ob-crumb-label, h1, input:not([aria-hidden="true"]), [data-echo-title-switcher] [data-slot="workspace-breadcrumb-text"]')) {
          if (!visible(label)) continue;
          const box = rect(label);
          if (!box.width || box.left < r.left + 5.4 || box.right > r.right - 5.4)
            errors.push(name + ' label clipped or missing inset');
        }
      }
      edge = r.right;
    }
    const header = nav.closest('header');
    const history = row.querySelector('[data-orbit-history]');
    // The emulated mobile visual viewport can retain the previous zoom on
    // resize. Check the same layout breakpoints as OrbitNavigationControls.
    const chatBack = history?.querySelector('[data-orbit-chat-back]');
    const showHistory = row !== nav || matchMedia(chatBack ? '(min-width: 400px)' : '(min-width: 48rem)').matches;
    if (!history || (showHistory && !visible(history)))
      errors.push('missing history at ' + document.documentElement.clientWidth + ' CSS px');
    for (const control of header.querySelectorAll('input, button')) {
      if (!nav.contains(control) && rect(control).width && (rect(control).left < bounds.right || rect(control).right > innerWidth))
        errors.push('header control outside available area');
    }
    for (const control of header.querySelectorAll('[data-orbit-faces], .ob-top-right')) {
      if (rect(control).left < bounds.right + 7.4) errors.push('crowded header controls');
    }
    if (bounds.left < 0 || bounds.right > innerWidth || rect(header).right > innerWidth + 1)
      errors.push('header overflow');
    return errors;
  })()`);
  assert(!issues.length, `Invalid Orbit path in ${context}: ${issues.join(", ")}`);
}

async function verifyOrbitUtilities(page: CdpPage): Promise<void> {
  const clean = `Boolean(document.querySelector('[data-orbit-presentation="true"]')) &&
    !document.querySelector('[data-app-sidebar], [data-slot="sidebar-rail"], [data-slot="sidebar-gap"]')`;
  const returnControl = '[data-orbit-utility-header] button[aria-label="Back"]';
  const origin = await page.eval<string>("location.href");
  const preference = await page.eval<string | null>("localStorage.getItem('chat_thread_sidebar_open')");
  const restored = `location.href === ${JSON.stringify(origin)} && ${clean} &&
    document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"]')`;
  // Usage and Settings are native modals. They must preserve the live cluster behind them.
  await page.eval(`document.querySelector('[data-orbit-footer-chrome] button[aria-label="Usage"]')?.click()`);
  assert(await page.waitFor(`location.pathname === '/usage' && ${clean} &&
    document.querySelector('[data-app-modal]') && document.querySelector('[data-echo-route-shell][inert] [data-orbit-level="cluster"]')`),
    "Usage replaced the selected Orbit cluster or exposed the sidebar");
  await page.eval(`document.querySelector('[data-app-modal] button[aria-label="Close"]').click()`);
  assert(await page.waitFor(`!document.querySelector('[data-app-modal]') && ${restored}`), "Usage did not return to Orbit");
  for (const [label, path] of [["Issues", "/issues"], ["Pull requests", "/pull-requests"]] as const) {
    const selector = `[data-orbit-footer-chrome] button[aria-label="${label}"]`;
    const available = await page.waitFor(`document.querySelector('${selector}')`, 1500);
    if (!available && label === "Issues") {
      console.log("[e2e] Server does not advertise the Issues capability.");
      continue;
    }
    assert(available, "Missing " + label + " utility");
    const result = await page.eval<{ clean: boolean; arrived: boolean }>(`(async () => {
      const shown = () => location.pathname === '${path}' && document.querySelector('${returnControl}')?.getBoundingClientRect().width > 0;
      const start = performance.now();
      document.querySelector('${selector}').click();
      let clean = true;
      do {
        await new Promise(requestAnimationFrame);
        clean &&= (${clean});
      } while ((!shown() || performance.now() - start < 420) && performance.now() - start < 6000);
      return { clean, arrived: shown() };
    })()`);
    assert(result.arrived && result.clean, `${label} did not retain the Orbit presentation through navigation: ${JSON.stringify(result)}`);
    const header = await page.eval<boolean>(`(() => {
      const nav = document.querySelector('[data-orbit-utility-header]');
      if (!nav?.textContent.includes('Echo') || !nav.textContent.toLowerCase().includes('${label.toLowerCase()}')) return false;
      const items = Array.from(nav.querySelectorAll('ol > *')).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
      return Boolean(nav.querySelector('button[aria-label="Forward"]')) &&
        items.length >= 3 && items.every((r, i) => i === 0 || r.left >= items[i - 1].right - 1) &&
        !document.querySelector('[data-orbit-utility-return]');
    })()`);
    assert(header, label + " must keep non-overlapping Echo, title and history controls");
    await verifyOrbitPath(page, label);
    await page.shot("e2e-15-" + path.slice(1));
    await page.resize(390, 844, true);
    await verifyOrbitPath(page, label + " on phone");
    await page.shot("e2e-15-" + path.slice(1) + "-phone");
    if (path === "/pull-requests") {
      // Give the empty fixture scroll depth so the real condensed header mounts.
      await page.eval(`(() => {
        const list = document.querySelector('[data-workspace-area="pull-requests"] .topbar-scroll-fade');
        list.firstElementChild.style.minHeight = "200vh";
        list.scrollTop = 500;
      })()`);
      const search = 'header button[aria-label="Search pull requests"]';
      assert(await page.waitFor(`document.querySelector('${search}')`), "PR header did not condense");
      await verifyOrbitPath(page, "condensed pull requests");
      await page.eval(`document.querySelector('${search}').click()`);
      assert(await page.waitFor("document.querySelector('header input:focus')"), "PR search did not expand");
      await page.resize(320, 720, true);
      await verifyOrbitPath(page, "expanded PR search");
      await page.shot("e2e-15-pr-search-phone");
      await page.eval("document.activeElement?.blur()");
    }
    await page.resize(1440, 900, false);
    await page.eval(`document.querySelector('${returnControl}').click()`);
    assert(await page.waitFor(restored), "Back did not restore the exact Orbit cluster");
    await page.eval("history.forward()");
    assert(await page.waitFor(`location.pathname === '${path}' && ${clean} && document.querySelector('${returnControl}')`), "Forward exposed the normal sidebar");
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    assert(await page.waitFor(restored), "Escape did not return to Orbit");
    assert(await page.eval("localStorage.getItem('chat_thread_sidebar_open')") === preference, "Orbit utilities changed the saved sidebar preference");
  }
}

async function verifySpacePicker(page: CdpPage, spaces: readonly string[], shot: string): Promise<void> {
  const trigger = '[data-app-sidebar] [data-space-switcher]';
  const picker = '[data-space-scope-picker]';
  const input = `${picker} input[aria-label="Search spaces"]`;
  const options = `${picker} [role="option"]`;
  const expected = ["Orchestrator", "Board", "New goal", "Space settings", "Add space", "Root", ...spaces];
  await page.eval(`document.querySelector('${trigger}').focus(); document.activeElement.click()`);
  assert(
    await page.waitFor(`document.querySelector('${input}:focus') && document.querySelectorAll('${options}').length === ${expected.length}`),
    "Space picker did not focus its search field and show all destinations",
  );
  // Compare visual order even when a long list recycles nodes.
  const rows = await page.eval<Array<{ label: string; selected: boolean; badge: boolean }>>(`
    Array.from(document.querySelectorAll('${options}'))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map(row => {
        const label = row.cloneNode(true);
        label.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove());
        return {
          label: label.textContent.trim(),
          selected: row.getAttribute('aria-selected') === 'true',
          badge: Boolean(row.querySelector('[data-space-icon]')?.parentElement.querySelector('svg.lucide-check')),
        };
      })`);
  assert(
    rows.length === expected.length && rows.every(({ label, selected, badge }, index) =>
      label === expected[index] && selected === (label === "Loftline") && badge === selected),
    `Unexpected Space picker order or selection: ${JSON.stringify(rows)}`,
  );
  assert(
    await page.waitFor(`(() => {
      const popup = document.querySelector('${picker}');
      const search = popup.querySelector("input").getBoundingClientRect();
      const rows = Array.from(popup.querySelectorAll('[role="option"]'));
      const board = rows.find(row => row.textContent.trim() === 'Board');
      const heading = board?.previousElementSibling;
      const settings = rows.find(row => row.textContent.trim() === 'Space settings');
      const addSpace = rows.find(row => row.textContent.trim() === 'Add space');
      const bounds = popup.getBoundingClientRect();
      return heading?.textContent.trim() === 'Boards' &&
        addSpace?.previousElementSibling?.textContent.trim() !== 'Spaces' &&
        settings.getBoundingClientRect().bottom <= search.top + 1 &&
        addSpace.getBoundingClientRect().top >= search.bottom - 1 &&
        heading.getBoundingClientRect().top >= rows[0].getBoundingClientRect().bottom - 1 &&
        heading.getBoundingClientRect().bottom <= board.getBoundingClientRect().top + 1 &&
        rows.every(row => {
          const rect = row.getBoundingClientRect();
          return rect.height > 0 && rect.top >= Math.max(0, bounds.top) - 1 &&
            rect.bottom <= Math.min(innerHeight, bounds.bottom) + 1;
        });
    })()`),
    "Show Space shortcuts above search and destinations below it without clipping",
  );
  await page.shot(shot);
  await page.pressEscape();
  assert(
    await page.waitFor(`!document.querySelector('${picker}') && document.querySelector('${trigger}:focus')`),
    "Escape did not dismiss the Space picker and return focus to its trigger",
  );
}

const fipTitle = "FIP Radio Live";

async function setBuildingWidgetAppearance(page: CdpPage): Promise<void> {
  await page.eval(`document.querySelector('[data-widget-appearance-edit]').click()`);
  const title = '[data-widget-appearance] input[data-widget-appearance-title]';
  assert(await page.waitFor(`document.querySelector('${title}:enabled')`), "Cannot customize a building widget");
  await page.eval(`document.querySelector('${title}').focus(); document.querySelector('${title}').select()`);
  await page.insertText(fipTitle);
  await page.eval(`document.querySelector('[data-widget-appearance] [data-widget-icon-picker]').click()`);

  const music = 'button[aria-label="Music"][aria-pressed]';
  const violet = '[aria-label="Icon color"] button[aria-label="Violet"]';
  assert(await page.waitFor(`document.querySelector('${music}') && document.querySelector('${violet}')`),
    "Widget editor did not open the native icon picker");
  await page.eval(`document.querySelector('${music}').click(); document.querySelector('${violet}').click()`);
  assert(await page.waitFor(`document.querySelector('${music}[aria-pressed="true"]') &&
    document.querySelector('${violet}[aria-pressed="true"]')`), "Music icon and violet color were not selected");
  await page.eval(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Save icon').click()`);
  assert(await page.waitFor(`!document.querySelector('${violet}') &&
    document.querySelector('${title}')?.value === '${fipTitle}' &&
    document.querySelector('[data-widget-appearance] svg.lucide-music')`), "Widget appearance preview lost the title or icon");
  await page.shot("e2e-07-studio-appearance");
  await page.eval(`document.querySelector('[data-widget-appearance-save]').click()`);
  assert(await page.waitFor(`!document.querySelector('[data-widget-appearance]') &&
    document.querySelector('[data-app-modal] header:has(h1) svg.lucide-music') &&
    document.body.innerText.includes('Building your widget')`), "Saving appearance must keep the widget in progress");
}

async function verifyOrchestratorDetails(page: CdpPage, orbit: boolean) {
  const toggle = `document.querySelector('[data-orchestrator-details] [aria-label="Toggle thread details panel"]')`;
  const popup = `document.querySelector('[data-thread-details-panel="popover"] [data-thread-details-card]')`;
  assert(await page.waitFor(`${toggle}?.getBoundingClientRect().width > 0`), "Missing native Orchestrator details control");
  const shortcut = `window.dispatchEvent(new KeyboardEvent('keydown', {
    key:'B', code:'KeyB', shiftKey:true, ctrlKey:!navigator.platform.startsWith('Mac'), metaKey:navigator.platform.startsWith('Mac'), bubbles:true, cancelable:true
  }))`;
  await page.eval(orbit ? shortcut : `${toggle}.click()`);
  const details = await page.waitFor(`(() => {
    const card = ${popup};
    if (!card?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      getComputedStyle(card.closest('[role=dialog]')).opacity !== '1' ||
      !card.innerText.includes('Master') || !card.innerText.includes('Model')) return false;
    const box = card.getBoundingClientRect();
    if (box.width < 220 || box.height < 160 || box.left < 0 || box.right > innerWidth + 1) return false;
    const ids = Array.from(card.querySelectorAll('[data-thread-details-block-id]'), (el) => el.dataset.threadDetailsBlockId);
    return ['orchestrator','workers','actions','goals','sideChats','automation'].every(id => ids.includes(id)) &&
      !ids.some(id => ['branch','openIn','git','repositories','scripts','servers'].includes(id)) &&
      card.querySelector('[aria-label="Move Workers"]');
  })()`);
  assert(details, "Orchestrator details omitted coordination blocks, leaked workspace controls or failed to open");
  await page.shot(orbit ? "e2e-15j-orbit-orchestrator-details" : "e2e-02-orchestrator-details");
  if (!orbit) {
    const customize = `Array.from(${popup}.querySelectorAll('button')).find(el => el.innerText.trim() === 'Choose what to show')`;
    const item = `Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).find(el => el.innerText.trim() === 'Workers')`;
    const reset = `Array.from(document.querySelectorAll('[role=menuitem]')).find(el => el.innerText.trim() === 'Reset to default')`;
    const workers = `${popup}.querySelector('[data-thread-details-block-id=workers]')`;
    await page.eval(`${customize}.click()`);
    assert(await page.waitFor(item), "Missing details customization menu");
    await page.eval(`${item}.click()`);
    assert(await page.waitFor(`!${workers} && ${customize}`), "Could not hide Workers");
    await sleep(300);
    if (!await page.eval(`Boolean(${item})`)) await page.eval(`${customize}.click()`);
    assert(await page.waitFor(reset), "Missing details reset");
    await page.eval(`${reset}.click()`);
    assert(await page.waitFor(`${workers} && !(${reset})`), "Could not restore Workers");
  }
  await page.eval(orbit ? shortcut : `${toggle}.click()`);
  assert(await page.waitFor(`!${popup}`), "Orchestrator details did not dismiss");
}

async function verifyWorkSurfaces(page: CdpPage) {
  const panel = "document.querySelector('[data-echo-orchestrator-right-panel]')";
  for (const [kind,label,content] of [
    ["workers", "Workers", "No workers in this scope yet"],
    ["activity", "Activity", "No activity yet"],
    ["side-chat", "Side chat", "Start side chat"],
  ]) {
    const option = `document.querySelector('[data-echo-surface-option="${kind}"]')`;
    assert(await page.waitFor(option), "Missing " + kind + " launcher option");
    await page.eval(`${option}.click()`);
    assert(await page.waitFor(`${panel}?.innerText.includes('${content}') &&
      ${panel}.querySelector('[role=tab][aria-selected=true]')?.innerText === '${label}'`), "Opening " + kind + " did not activate its own surface");
    if (kind === "side-chat") {
      await page.eval(`Array.from(${panel}.querySelectorAll('button')).find(el=>el.innerText.trim()==='Start side chat').click()`);
      assert(await page.waitFor(`${panel}.querySelector('[data-echo-side-chat] [contenteditable=true]') &&
        ${panel}.innerText.includes('Read only') &&
        document.querySelector('[data-echo-orchestrator-chat] [contenteditable=true]')`), "Clarification fork did not leave two independent composers available");
      await page.shot("e2e-02a-orchestrator-clarification");
    }
    await page.eval(`${panel}.querySelector('[aria-label="Close ${label} tab"]').click()`);
    assert(await page.waitFor(`!${panel}`), "Last surface did not close the panel");
    await page.eval(`document.querySelector('[data-echo-orchestrator-view] [data-right-panel-toggle]').click()`);
  }
  assert(await page.waitFor("document.querySelector('[data-echo-surface-launcher]')"), "Missing launcher after checking work surfaces");
}

async function verifySidebarAppearance(page: CdpPage, baseUrl: string): Promise<void> {
  const appearance = baseUrl + "/settings/appearance";
  const spaces = 'document.querySelector(\'[data-app-sidebar] [data-sidebar-section="spaces"]\')';
  const customize = (name: string) => `document.querySelector('[aria-label="Customize ${name}"]')`;
  const reset = (name: string) => `document.querySelector('[aria-label="Reset ${name} to default"]')`;
  const open = async (name: string) => {
    assert(await page.waitFor(customize(name)), "Cannot customize " + name);
    await page.eval(`${customize(name)}.click()`);
    const ready = name === "Sections" ? "[data-section-handle]" : "[data-layout-line=hidden]";
    assert(await page.waitFor(`document.querySelector('${ready}')`), "Missing editor for " + name);
  };
  const done = async () => {
    await page.eval(`Array.from(document.querySelectorAll('[role=dialog] button')).find(el => el.innerText === 'Done').click()`);
    assert(await page.waitFor(`!document.querySelector('[data-section-handle], [data-layout-line]')`), "Sidebar editor stayed open");
  };
  const key = async (selector: string, key: string) => {
    await page.eval(`document.querySelector('${selector}').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '${key}' }))`);
  };
  await page.goto(appearance);
  const items = ["Sections", "Space rows", "Action rows", "Goal rows", "Thread rows"];
  assert(await page.waitFor(`${spaces} && !document.querySelector('[aria-label="Sidebar layout preset"]') &&
    [${items.map(customize).join(",")}].every((item,i,all) => item && (!i || all[i-1].compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING))`),
  "Expected five ordered native sidebar settings");
  await page.eval(`${customize("Sections")}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await page.shot("e2e-05d-sidebar-appearance");

  await open("Sections");
  const visible = '[data-section-lane=visible] [data-section-handle=spaces]';
  const hidden = '[data-section-lane=hidden] [data-section-handle=spaces]';
  // Escape cancels a real drag without closing the dialog or persisting a drop.
  await sleep(220);
  await page.shot("e2e-05d-sidebar-sections");
  const drag = await page.eval<{ x: number; y: number; dest: number }>(`(() => {
    const source = document.querySelector('${visible}').getBoundingClientRect();
    const target = document.querySelector('[data-section-lane=hidden]').getBoundingClientRect();
    return { x: source.x + 12, y: source.y + source.height / 2, dest: target.x + 20 };
  })()`);
  await page.mouse("mousePressed", drag.x, drag.y);
  await page.mouse("mouseMoved", drag.x + 12, drag.y);
  await page.mouse("mouseMoved", drag.dest, drag.y);
  assert(await page.waitFor(`document.querySelector('${visible}[aria-pressed=true]')`), "Section drag did not start");
  await page.pressEscape();
  await page.mouse("mouseReleased", drag.dest, drag.y);
  assert(await page.waitFor(`document.querySelector('${visible}:not([aria-pressed=true])') && ${spaces}`), "Escape did not cancel the section drag");
  // The cancelled overlay can still be animating. Activate the new sensor
  // before moving onto the drop lane so a fast release cannot skip onMove.
  await page.mouse("mousePressed", drag.x, drag.y);
  await page.mouse("mouseMoved", drag.x + 12, drag.y);
  assert(await page.waitFor(`document.querySelector('${visible}[aria-pressed=true]')`), "Second section drag did not start");
  await page.mouse("mouseMoved", drag.dest, drag.y);
  assert(await page.waitFor(`document.querySelector('[data-section-lane=hidden]').classList.contains('ring-1')`),
    "Section drag did not reach Hidden");
  await page.mouse("mouseReleased", drag.dest, drag.y);
  assert(await page.waitFor(`document.querySelector('${hidden}') && !${spaces}`), "Dropping Spaces into Hidden did not update the sidebar");
  await key(hidden, "ArrowLeft");
  assert(await page.waitFor(`document.querySelector('${visible}') && ${spaces}`), "Keyboard restore did not show Spaces");
  await key(visible, "ArrowUp");
  assert(await page.waitFor(`document.querySelector('[data-section-handle]').dataset.sectionHandle === 'spaces'`), "Section reorder failed");
  // After a drag T3 suppresses synthetic clicks until the next pointer press.
  const eye = await page.eval<{ x: number; y: number }>(`(() => {
    const box = document.querySelector('[aria-label="Hide Spaces"]').getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  await page.mouse("mousePressed", eye.x, eye.y);
  await page.mouse("mouseReleased", eye.x, eye.y);
  assert(await page.waitFor(`document.querySelector('${hidden}') && !${spaces}`), "Hiding Spaces did not update the sidebar");
  await page.eval(`Array.from(document.querySelectorAll('[role=dialog] button')).find(el => el.innerText === 'Inside a Space').click()`);
  assert(await page.waitFor(`document.querySelector('[data-section-handle=goals]') &&
    !document.querySelector('[data-section-handle=spaces], [aria-label="Threads at Root"]')`), "Wrong sections inside a Space");
  await done();
  await open("Space rows");
  await key("[data-layout-key=projects]", "ArrowUp");
  const counts = `document.querySelector('[data-layout-key=projects][data-layout-item-line=bottom]') &&
    document.querySelector('[data-preview-kind=spaceRow]')?.innerText.includes('2 projects')`;
  assert(await page.waitFor(counts), "Row preview did not follow keyboard editing");
  await done();
  await page.goto(appearance);
  assert(await page.waitFor(`${reset("Sections")} && ${reset("Space rows")} && !${spaces}`), "Sidebar edits did not persist across reload");
  await page.eval(`${reset("Sections")}.click()`);
  assert(await page.waitFor(`${spaces} && !${reset("Sections")} && ${reset("Space rows")}`), "Resetting sections changed row preferences");

  for (const [name, kind] of [["Space rows","spaceRow"], ["Action rows","actionRow"], ["Goal rows","goalRow"], ["Thread rows",null]] as const) {
    await open(name);
    assert(await page.waitFor(`document.querySelectorAll('[data-layout-line]').length === 4 &&
      document.querySelector('[aria-label="Preview width"]') && document.querySelector('[data-layout-key=title]')`), "Missing native controls for " + name);
    if (kind) {
      assert(await page.waitFor(`document.querySelectorAll('[data-preview-kind=${kind}]').length === 5`), "Missing real preview rows for " + name);
    } else {
      assert(await page.eval(`document.querySelector('[data-layout-key=projectName]') &&
        !document.querySelector('[data-layout-key=projects], [data-preview-kind]')`), "Echo row settings leaked into thread rows");
    }
    if (kind === "spaceRow") {
      assert(await page.eval(`Boolean(${counts})`), "Custom Space row was lost on reload");
      const grip = '[aria-label="Preview width"]';
      const width = `Number(document.querySelector('${grip}').getAttribute('aria-valuenow'))`;
      const before = await page.eval<number>(width);
      await key(grip, "ArrowLeft");
      assert(await page.waitFor(`${width} < ${before}`), "Keyboard resize failed");
      await page.shot("e2e-05e-space-rows");
      await page.resize(390, 844, true);
      assert(await page.waitFor(`document.querySelectorAll('[data-preview-kind=spaceRow]').length === 5 &&
        Array.from(document.querySelectorAll('[data-preview-kind=spaceRow]')).every(el => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1;
        })`), "Space preview did not fit the mobile dialog");
      await page.shot("e2e-05f-space-rows-mobile");
      await page.resize(1440, 900, false);
    }
    if (kind === "actionRow") {
      const row = `document.querySelector('[data-preview-kind=actionRow]')`;
      assert(await page.eval(`${row}.innerText.includes('Goal due') && ${row}.innerText.includes('Studio')`), "Missing Action deadline or Space");
      await page.eval(`Array.from(document.querySelectorAll('[role=dialog] button')).find(el => el.innerText === 'Inside a Space').click()`);
      assert(await page.waitFor(`${row}.innerText.includes('Ship the redesigned') && !${row}.innerText.includes('Studio')`), "Scoped Action preview did not switch to its Goal");
    }
    await done();
  }
  await page.eval(`${reset("Space rows")}.click()`);
  assert(await page.waitFor(`!${reset("Space rows")} && ${spaces}`), "Reset Space rows failed");
}

async function verifyBriefMenu(page: CdpPage, scope: string) {
  const selector = JSON.stringify(scope + ' button[aria-label="Options for Brief"]');
  const ready = await page.waitFor(`(() => {
    const buttons = document.querySelectorAll(${selector});
    if (buttons.length !== 1) return false;
    const button = buttons[0];
    const rect = button.getBoundingClientRect();
    const tile = button.closest("article")?.getBoundingClientRect();
    const label = button.closest("header")?.firstElementChild?.getBoundingClientRect();
    return tile && label && rect.width > 0 && rect.right <= innerWidth &&
      Math.abs(tile.right - rect.right) <= 1 && label.right < rect.left &&
      Math.abs(label.top + label.bottom - rect.top - rect.bottom) <= 1;
  })()`);
  assert(ready, "Brief must have one right-aligned options button beside its date");
  await page.eval(`document.querySelector(${selector}).click()`);
  assert(await page.waitFor(`(() => {
    const menu = document.querySelector('[data-slot="menu-popup"]');
    return menu?.innerText.includes("Hide") &&
      (innerWidth < 640 || menu.innerText.includes("Move or resize"));
  })()`), "Brief must offer the same menu as other built-in widgets");
  await page.pressEscape();
  assert(await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]') &&
    document.querySelector(${selector})`), "Closing the Brief menu should keep its board open");
}

async function verifyOrbitImage(page: CdpPage, scope: string): Promise<void> {
  const selector = JSON.stringify(scope + ' .ob-disc > [data-space-icon="image"] > img');
  const ready = await page.waitFor(`(() => {
    const img = document.querySelector(${selector});
    if (img?.naturalWidth !== 256) return false;
    const disc = img.closest('.ob-disc');
    const target = disc.getBoundingClientRect();
    const image = img.getBoundingClientRect();
    const artwork = getComputedStyle(img);
    const frame = getComputedStyle(img.parentElement);
    return image.width > 0 && image.height > 0 &&
      Math.abs(target.width - target.height) <= 1 &&
      Math.abs(image.width - target.width) <= 1 &&
      Math.abs(image.height - target.height) <= 1 &&
      frame.borderRadius === "50%" && frame.overflow === "hidden" &&
      artwork.borderRadius === "50%" && artwork.objectFit === "cover" &&
      artwork.objectPosition === "50% 50%" &&
      Math.abs(image.left + image.right - target.left - target.right) <= 1 &&
      Math.abs(image.top + image.bottom - target.top - target.bottom) <= 1 &&
      [disc, img.parentElement, img].every(el => {
        const style = getComputedStyle(el);
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          style.backgroundImage === 'none' && style.boxShadow === 'none';
      });
  })()`);
  if (ready) return;
  await page.shot("orbit-image-failure");
  const detail = await page.eval(`(() => {
    const disc = document.querySelector(${JSON.stringify(scope + " .ob-disc")});
    const img = disc?.querySelector("img");
    return {
      path: location.pathname,
      icon: disc?.querySelector("[data-space-icon]")?.getAttribute("data-space-icon"),
      width: img?.naturalWidth,
      image: img?.getBoundingClientRect(),
      fit: img && getComputedStyle(img).objectFit,
      crop: img && getComputedStyle(img.parentElement).borderRadius,
      target: disc?.getBoundingClientRect(),
      background: disc && getComputedStyle(disc).backgroundColor,
    };
  })()`);
  throw new Error(`Expected a centered Orbit image filling a transparent circular disc in ${scope}. ${JSON.stringify(detail)}`);
}

async function verifyGoalDate(page: CdpPage, mode: "create" | "edit") {
  const selector = mode === "create" ? "#echo-new-goal-due" : "main button[data-goal-due-date]";
  const trigger = `document.querySelector('${selector}')`;
  const editor = "document.querySelector('[data-goal-due-editor]')";
  const action = (name: string) =>
    `Array.from(${editor}.querySelectorAll('button')).find(b => b.textContent.trim() === '${name}')`;
  const open = async () => {
    await page.eval(`${trigger}.click()`);
    const fits = await page.waitFor(`(() => {
      const body = ${editor};
      const viewport = body?.closest('[data-slot="popover-viewport"]');
      const popup = viewport?.closest('[data-slot="popover-popup"]');
      if (!popup || getComputedStyle(popup).opacity !== "1" || popup.getAnimations().length) return false;
      const calendar = body?.querySelector('[data-slot="calendar"]')?.getBoundingClientRect();
      const title = body?.querySelector('[data-slot="popover-title"]')?.getBoundingClientRect();
      const save = ${action("Save")}?.getBoundingClientRect();
      if (!viewport || !calendar || !title || !save) return false;
      const bounds = viewport.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth + 1 &&
        viewport.scrollWidth <= viewport.clientWidth + 1 &&
        title.left >= bounds.left + 8 && title.bottom + 6 <= calendar.top &&
        save.top >= calendar.bottom + 8 && save.right <= bounds.right - 6;
    })()`);
    assert(fits, `Goal date editor should separate title, calendar and controls in ${mode} mode`);
  };
  await open();
  const day = await page.eval<string>(`(() => {
    const cell = ${editor}.querySelector('[data-day$="-16"]:not([data-outside])');
    cell.querySelector("button").click();
    return cell.dataset.day;
  })()`);
  assert(await page.waitFor(`!${action("Save")}.disabled`), "Selecting a day should enable Save");
  await page.eval(`${action("Save")}.click()`);
  assert(await page.waitFor(`!${editor} &&
    ${trigger}?.dataset.goalDueDate === new Date('${day}T17:00:00').toISOString()`),
    "The selected Goal deadline must preserve the local calendar day");
  if (mode === "create") return;
  await open();
  assert(await page.eval(`${action("Save")}.disabled &&
    Boolean(${editor}.querySelector('[data-selected][data-day="${day}"]'))`),
    "Reopening the due date should show the saved selection without allowing a redundant write");
  await page.shot("e2e-06b-goal-date");
  await page.pressEscape();
  assert(await page.waitFor(`!${editor}`), "Escape should close the calendar");
  await page.resize(320, 720, true);
  await open();
  await page.shot("e2e-06c-goal-date-phone");
  await page.eval(`${action("Clear")}.click()`);
  assert(await page.waitFor(`!${editor} && ${trigger}?.dataset.goalDueDate === ''`),
    "Clear should remove the Goal deadline");
  await page.resize(320, 1400, true);
  await page.shot("e2e-06d-goal-phone");
  const narrowGoal = await page.eval<{ fits: boolean; fullText: boolean; selectors: number }>(`(() => {
    const content = document.querySelector("[data-echo-goal-content]");
    const rows = [...content.querySelectorAll("[data-goal-check-row]")];
    const choices = [...content.querySelectorAll('[data-slot="select-trigger"]')]
      .filter(el => ["Goal completion", "Loop schedule"].includes(el.ariaLabel));
    return {
      fits: content.scrollWidth <= content.clientWidth + 1 && content.getBoundingClientRect().right <= innerWidth,
      fullText: rows.length > 0 && rows.every(row => row.firstElementChild.clientWidth >= row.clientWidth - 1),
      selectors: choices.filter(el => el.clientWidth > 0 && el.getBoundingClientRect().right <= innerWidth).length,
    };
  })()`);
  assert(narrowGoal.fits && narrowGoal.fullText && narrowGoal.selectors === 2,
    `At 320px, check controls should wrap and both settings should fit. Received ${JSON.stringify(narrowGoal)}`);
  await page.resize(1440, 900, false);
  assert(await page.eval(`["Goal completion", "Loop schedule"].every(label =>
    document.querySelector('[data-slot="toggle-group"][aria-label="' + label + '"]')?.clientWidth > 0)`),
    "Wide Goal panes should restore the segmented settings");
}

async function verifySpaceSettingsOverview(page: CdpPage, baseUrl: string, spaceId: string) {
  const scopeLayout = async (target: "Project" | "Space") => {
    const first = `button[aria-label="${target} scope: All ${target.toLowerCase()}s"]`;
    const environment = '[data-settings-page-scroll] button[aria-label^="Environment scope:"]';
    assert(await page.waitFor(`document.querySelector('${first}')`), `Missing ${target} selector`);
    assert(await page.eval<boolean>(`Boolean(document.querySelector('${environment}'))`) === (target === "Project"),
      "The environment selector belongs only on native Project settings");
    return page.eval<string>(`(async () => {
      await document.fonts.ready;
      const owner = document.querySelector('${first}');
      const a = owner.getBoundingClientRect();
      const style = getComputedStyle(owner);
      return JSON.stringify([Math.round(a.x), Math.round(a.y), a.height,
        style.fontSize, style.fontWeight, style.borderRadius]);
    })()`);
  };
  await page.goto(baseUrl + "/settings/projects");
  const projects = await scopeLayout("Project");
  await page.goto(baseUrl + "/settings/spaces");
  const spaces = await scopeLayout("Space");
  assert(spaces === projects, `Space scope controls differ from Projects: ${spaces} vs ${projects}`);

  const row = `[data-space-settings-choice="${spaceId}"]`;
  const overview = `document.querySelector('${row}')?.innerText.includes('Loftline') &&
    !document.querySelector('[data-space-settings-id]') && !new URLSearchParams(location.search).has('spaceId')`;
  assert(await page.waitFor(overview), "Unscoped Space settings should list Spaces without selecting one");
  assert(await page.eval(`(() => {
    const content = document.querySelector('[data-settings-page-scroll]');
    return ['Choose a space', 'Add space', 'Your spaces'].every(label => content.innerText.includes(label)) &&
      content.querySelector('[data-slot="empty-media"]') && content.querySelector('${row} [data-space-icon]') &&
      content.querySelector('${row} svg.lucide-chevron-right') !== null;
  })()`), "Missing Space chooser, creation action, or list row affordances");
  await page.shot("e2e-05c-settings-spaces");

  await page.eval(`document.querySelector('${row}').click()`);
  const details = `document.querySelector('[data-space-settings-id="${spaceId}"]') &&
    new URLSearchParams(location.search).get('spaceId') === '${spaceId}'`;
  assert(await page.waitFor(details), "Choosing a row did not open that Space");
  await page.eval(`document.querySelector('button[aria-label="Space scope: Loftline"]').click()`);
  const options = `Array.from(document.querySelectorAll('[role="menuitemradio"], [role="option"]'))`;
  const all = `${options}.find(el => el.textContent.trim() === 'All spaces')`;
  assert(await page.waitFor(all), "Missing All spaces option");
  const labels = await page.eval<string>(`${options}.map(el => el.textContent).join(' ')`);
  assert(labels.includes("Loftline") && !/Echo Orchestrator|Echo Widget - /u.test(labels),
    `Unexpected Space scope choices: ${labels}`);
  await page.eval(`${all}.click()`);
  assert(await page.waitFor(overview), "All spaces did not return to the Space chooser");

  // A stale native scope must survive a round trip through Master-owned Space settings.
  const nativeScope = { project: "old-project", checkout: "old-checkout", machine: "old-environment" };
  await page.goto(baseUrl + "/settings/spaces?" + new URLSearchParams(nativeScope));
  assert(await page.waitFor(overview), "An unavailable native checkout hid the Space directory");
  await page.eval(`document.querySelector('${row}').click()`);
  assert(await page.waitFor(`${details} && document.querySelector('[aria-label="Space name"]:enabled')`),
    "An unavailable native checkout blocked Space editing");
  await page.eval(`document.querySelector('[data-settings-section="/settings/projects"]').click()`);
  assert(await page.waitFor(`location.pathname === '/settings/projects' &&
    document.querySelector('button[aria-label="Environment scope: Unavailable environment"]') &&
    Object.entries(${JSON.stringify(nativeScope)}).every(([key, value]) => new URLSearchParams(location.search).get(key) === value)`),
    "Navigating through a Space changed the native Project, environment or checkout scope");

  // A settings search can target a section before the user has chosen a Space.
  await page.goto(baseUrl + "/settings/spaces#space-boards");
  assert(await page.waitFor(overview), "Unscoped settings target bypassed the Space chooser");
  await page.eval(`document.querySelector('${row}').click()`);
  assert(await page.waitFor(`${details} && !location.hash &&
    document.querySelector('#space-boards')?.getBoundingClientRect().top < innerHeight - 80`),
    "Selecting a Space lost the requested Boards section");
}

async function verifySpaceAppearance(page: CdpPage, baseUrl: string, spaceId: string): Promise<void> {
  const description = "Desktop rendering and release readiness";
  const editor = '[aria-label="Space description"]';
  const button = (label: string) => `Array.from(document.querySelectorAll('[data-space-settings-id] button')).find((b) => b.innerText.trim() === '${label}' && !b.disabled)`;
  const name = `document.querySelector('input[aria-label="Space name"]')`;
  const rename = async (value: string, enter: boolean) => {
    await page.eval(`${name}.focus(); ${name}.select()`);
    await page.insertText(value);
    await page.eval(enter
      ? `${name}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`
      : `${name}.blur()`);
    assert(await page.waitFor(`document.querySelector('button[aria-label="Space scope: ${value}"]') && !${name}.disabled`),
      "Space name was not saved on " + (enter ? "Enter" : "blur"));
  };
  await rename("Loftline Labs", true);
  await rename("Loftline", false);
  await page.eval(`document.querySelector('${editor}').focus(); document.querySelector('${editor}').select()`);
  await page.insertText(description);
  await page.eval(`document.querySelector('${editor}').blur()`);
  assert(await page.waitFor(`document.querySelector('${editor}')?.defaultValue === '${description}' && !document.querySelector('${editor}').disabled`),
    "Space description was not saved on blur");
  await page.eval(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 384;
    const context = canvas.getContext('2d');
    // Leave the center transparent so a tint behind the artwork is visible in screenshots.
    context.strokeStyle = '#628dff';
    context.lineWidth = 56;
    context.strokeRect(48, 48, canvas.width - 96, canvas.height - 96);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'space.png', {type:'image/png'}));
    const input = document.querySelector('[data-space-image]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  assert(await page.waitFor(`${button("Save image")} && document.querySelector('img[alt="New Space image preview"]')`), "Space image preview failed");
  await page.eval(`${button("Save image")}.click()`);
  const loaded = `document.querySelector('[data-space-settings-id] [data-space-icon="image"] img')?.naturalWidth === 256`;
  assert(await page.waitFor(loaded), "Space image did not resolve at the stored size");
  await page.goto(baseUrl + "/settings/spaces?spaceId=" + spaceId);
  assert(await page.waitFor(`${loaded} && document.querySelector('${editor}')?.value === '${description}'`), "Image or description did not survive reload");
  await page.shot("e2e-05-space-image");
  const color = `document.querySelector('button[aria-label="Choose an accent color"]')`;
  await page.eval(`${color}.click()`);
  const swatch = `document.querySelector('button[aria-label="Use color #ec4899"]')`;
  assert(await page.waitFor(swatch), "Space accent palette did not open");
  await page.eval(`${swatch}.click()`);
  assert(await page.waitFor(`${color}.textContent.includes('#EC4899') && !${color}.disabled && ${loaded}`),
    "Changing the Space accent did not preserve the image");
  await page.eval(`document.querySelector('button[aria-label="Reset accent color to default"]').click()`);
  assert(await page.waitFor(`${color}.textContent.includes('#6366F1') && !${color}.disabled && ${loaded}`),
    "Resetting the accent did not preserve the image");
  await page.goto(baseUrl + "/echo/spaces/" + spaceId);
  const settings = 'button[data-echo-space-settings="' + spaceId + '"]';
  assert(await page.waitFor(`document.querySelector('${settings}')`), "Space header has no settings entry");
  await page.eval(`document.querySelector('${settings}').click()`);
  const search = '[role="combobox"][aria-label="Search settings"]';
  assert(await page.waitFor(`document.querySelector('${search}') && document.querySelector('[data-space-settings-id]')?.dataset.spaceSettingsId === '${spaceId}'`), "Space header opened the wrong settings");
  await page.eval(`document.querySelector('${search}').focus()`);
  await page.insertText("Space boards");
  const result = '#settings-search-result-space-boards';
  assert(await page.waitFor(`document.querySelector('${result}')`), "Space boards is missing from native settings search");
  await page.eval(`document.querySelector('${result}').click()`);
  const sectionOpened = await page.waitFor(`!location.hash && new URLSearchParams(location.search).get("spaceId") === '${spaceId}' &&
    document.querySelector('#space-boards')?.getBoundingClientRect().top < innerHeight - 80`);
  if (!sectionOpened) {
    await page.shot("settings-search-failure");
    const path = await page.eval("location.pathname + location.search + location.hash");
    throw new Error("Native search lost the Space or did not scroll to its boards at " + path);
  }
  const dailyLimit = 'input#echo-budget-orchestratorRunsPerDay';
  assert(await page.waitFor(`document.querySelector('${dailyLimit}')?.clientWidth > 0`), "Daily wake budget field is missing");
  await page.shot("e2e-05-search-boards");
  const budget = await page.eval<{ available: number; required: number } | null>(`(() => {
    const input = document.querySelector('${dailyLimit}');
    if (!input) return null;
    const style = getComputedStyle(input);
    const context = document.createElement('canvas').getContext('2d');
    context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const available = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { available, required: context.measureText((2000).toLocaleString()).width };
  })()`);
  assert(budget, "Daily wake budget field is missing");
  assert(budget.available >= budget.required, "Daily wake budget clips its maximum value " + JSON.stringify(budget));
}

async function main(): Promise<void> {
  assert(Fs.existsSync(WEB_CLIENT), `Built web client missing at ${WEB_CLIENT}`);
  const port = await getFreePort();
  const dataRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-srv-"));
  const baseDir = Path.join(dataRoot, "t3");
  const echoHome = Path.join(dataRoot, "echo");
  Fs.mkdirSync(baseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`[e2e] Starting Echo Master on ${baseUrl}...`);
  const fixture = launchFixture(dataRoot, port, "e2e");
  const { child: srv, waitForPairing, logTail } = fixture;
  let page: CdpPage | null = null;
  try {
    const pairingToken = await waitForPairing();

    // Verify Echo favicon and Inter Variable font stylesheet are served
    const favRes = await fetch(`${baseUrl}/favicon.ico`);
    assert(favRes.ok, `/favicon.ico returned ${favRes.status}`);
    const fontCssRes = await fetch(`${baseUrl}/fonts/inter.css`);
    assert(fontCssRes.ok, `/fonts/inter.css returned ${fontCssRes.status}`);

    page = await openBrowser(fixture.browserRequest, 1440, 900);

    // 1. Pairing screen branding check
    await page.goto(baseUrl, 1500);
    const pairReady = await page.waitFor(
      `document.body.innerText.includes("Pair with this environment")`,
      30_000,
    );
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
    console.log("[e2e] PASS 1/11: Pairing screen carries clean Echo branding.");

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
    await page.shot("e2e-02-root-empty");
    console.log("[e2e] PASS 2/11: Real in-browser pairing auto-connects Echo without manual reload.");

    // 3. Desktop 1440px 2-column Board + floating Orchestrator composer + full-stage Orchestrator view + Actions surface
    const floatingComposerReady = await page.waitFor(
      `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]'))`,
      12_000,
    );
    assert(floatingComposerReady, "Root Board did not mount floating bottom Orchestrator composer");
    await sleep(400);
    await page.shot("e2e-02-root-empty");

    const rootGeom = await page.eval<{
      overflowX: boolean;
      hasDockedAside: boolean;
      hasFloatingComposer: boolean;
      hasSidebarOrchRow: boolean;
      cornerRight: number | null;
      headerIconOnly: boolean;
      cornerUsesAccountAvatar: boolean;
      hasNewThreadPicker: boolean;
      briefMatchesMockup: boolean;
    }>(`(() => {
      const dockedAside = document.querySelector('aside[aria-label="Orchestrator"]');
      const floatingComposer = document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]');
      const sidebarOrchRow = document.querySelector('[data-sidebar-orchestrator-row]');
      const cornerBtn = document.querySelector('button[aria-label="Settings and environments"]');
      const cornerRect = cornerBtn?.getBoundingClientRect();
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
      const newThread = document.querySelector('[data-app-sidebar] button[aria-label="New thread"]');
      const hasNewThreadPicker = Boolean(newThread && newThread.getBoundingClientRect().width > 0);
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
        headerIconOnly,
        cornerUsesAccountAvatar,
        hasNewThreadPicker,
        briefMatchesMockup,
      };
    })()`);
    assert(!rootGeom.overflowX, "Root 1440px has horizontal overflow");
    assert(!rootGeom.hasDockedAside, "Root Board must NOT render a permanent docked right-hand Orchestrator rail");
    assert(rootGeom.hasFloatingComposer, "Root Board missing floating bottom Orchestrator composer");
    assert(!rootGeom.hasSidebarOrchRow, "Pinned Orchestrator row still present in the native sidebar");
    assert(
      rootGeom.cornerRight !== null && rootGeom.cornerRight >= 1390,
      `Echo corner menu must sit at far top-right inside Board header (got right=${rootGeom.cornerRight})`,
    );
    await verifyBriefMenu(page, "[data-board-scroll]");
    assert(rootGeom.headerIconOnly, "Board header must use icon-only Add a widget / Edit the board buttons");
    assert(rootGeom.cornerUsesAccountAvatar, "Top-right menu trigger must render a deterministic environment identicon avatar instead of the Echo logo!");
    assert(rootGeom.hasNewThreadPicker, "Native sidebar header missing the New thread picker");
    assert(rootGeom.briefMatchesMockup, "Brief widget must match mockup ('Nothing waits on you.' + 'Ask for something new', not 'Ask Echo something')!");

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
      cornerMenuItems.some((t) => t.startsWith("Root") && !t.includes("Root Board")) &&
        cornerMenuItems.some((t) => t === "Settings") &&
        cornerMenuItems.some((t) => t === "Spaces") &&
        cornerMenuItems.some((t) => t === "Widgets") &&
        cornerMenuItems.some((t) => t.startsWith("Environments")) &&
        !cornerMenuItems.some((t) => t.includes("Sharing & access")),
      `User menu items should be cohesive ('Root', 'Settings', 'Spaces', 'Widgets', 'Environments', 'Keyboard shortcuts'): ${JSON.stringify(cornerMenuItems)}`,
    );
    await sleep(200);
    await page.shot("e2e-03b-corner-avatar-menu");
    await page.eval(`document.querySelector('button[aria-label="Settings and environments"]')?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]')`, 3_000);
    await sleep(150);

    // Start the global Orchestrator using the native command palette.
    await chooseThreadDestination(page, "Orchestrator");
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
      hasThreadPath: boolean;
    }>(`(() => {
      const view = document.querySelector('[data-echo-orchestrator-view]');
      const modeBlocks = Array.from(view?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
      const headerButtons = Array.from(view?.querySelectorAll('header button') ?? []);
      const crumb = view?.querySelector('nav[aria-label="Orchestrator path"]');
      const current = crumb?.querySelector('[aria-current="page"]');
      const root = crumb?.querySelector('[data-echo-workspace="root"]');
      return {
        orchModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
        orchScopeAll: view?.getAttribute('data-echo-orch-scope') === 'all',
        hasBackBoardBtn: headerButtons.some((b) => (b.textContent ?? '').trim() === 'Board'),
        hasThreadPath: current?.textContent.trim() === 'Orchestrator' &&
          Boolean(current.querySelector('[aria-label="Switch Orchestrator"] .lucide-chevron-down')) &&
          root?.getAttribute('aria-label') === 'Root' && !root.textContent.trim() &&
          Boolean(root.querySelector('svg.lucide-folder-root') && !root.querySelector('svg.lucide-chevron-down')),
      };
    })()`);
    assert(orchViewCheck.orchModeHidden, "Full-stage Orchestrator composer still exposes the T3 Permissions mode switcher!");
    assert(orchViewCheck.orchScopeAll, "Full-stage Root Orchestrator missing data-echo-orch-scope='all'");
    assert(!orchViewCheck.hasBackBoardBtn, "OrchestratorView still renders an unwanted '← Board' header button");
    assert(orchViewCheck.hasThreadPath, "Expected an icon-only Root button and a switchable Orchestrator title");
    await verifyOrchestratorDetails(page, false);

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
      hasHistoryOption: boolean;
      noAutoOpenedActions: boolean;
      headingText: string;
    }>(`(() => ({
      hasActionsOption: Boolean(document.querySelector('[data-echo-surface-option="actions"]')),
      hasGoalsOption: Boolean(document.querySelector('[data-echo-surface-option="goals"]')),
      hasHistoryOption: Boolean(document.querySelector('[data-echo-surface-option="history"]')),
      noAutoOpenedActions: !document.querySelector('[data-echo-actions-surface]'),
      headingText: (document.querySelector('[data-echo-surface-launcher] h3')?.textContent ?? '').trim(),
    }))()`);
    assert(
      orchLauncherCheck.hasActionsOption &&
        orchLauncherCheck.hasGoalsOption &&
        orchLauncherCheck.hasHistoryOption &&
        orchLauncherCheck.noAutoOpenedActions &&
        orchLauncherCheck.headingText === "Open a surface",
      `Orchestrator right panel launcher check failed: ${JSON.stringify(orchLauncherCheck)}`,
    );
    await sleep(150);
    await page.shot("e2e-02a-orchestrator-surface-launcher");
    await verifyWorkSurfaces(page);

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
      rowWidth: number;
    } | null>(`(() => {
      const sep = document.querySelector('[role="separator"][aria-label="Resize surface panel"]');
      if (!sep) return null;
      const r = sep.getBoundingClientRect();
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        maxWidth: Number(sep.getAttribute('aria-valuemax') ?? 0),
        rowWidth: sep.closest("aside").parentElement.clientWidth,
      };
    })()`);
    assert(resizeSepInfo !== null, "Orchestrator surface resize handle not found");
    assert(resizeSepInfo.maxWidth === Math.min(1400, resizeSepInfo.rowWidth - 360),
      "Surface panel must leave room for the conversation and sidebar");
    await page.mouse("mouseMoved", resizeSepInfo.x, resizeSepInfo.y, { buttons: 0 });
    assert(await page.waitFor(`(() => {
      const sep = document.querySelector('[role="separator"][aria-label="Resize surface panel"]');
      return sep?.matches(":hover") &&
        getComputedStyle(sep.firstElementChild).backgroundColor === getComputedStyle(sep.closest("aside")).borderLeftColor;
    })()`), "Hovered surface divider must match the sidebar border");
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

    // Wait for the Root board to mount before dispatching its keyboard shortcut.
    await page.goto(`${baseUrl}/echo`, 0);
    assert(
      await page.waitFor(`location.pathname === '/echo' && document.querySelector('[data-echo-board-tabs]') && document.querySelector('[data-echo-board-composer]')`),
      "Root Board did not mount after returning from the Orchestrator",
    );
    console.log("[e2e] PASS 3/11: 2-column Board + floating Orchestrator composer + full-stage Orchestrator + Actions surface verified.");

    // 4. Global keyboard shortcuts (?) work on Root Board
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))`);
    const shortcutsOpened = await page.waitFor(
      `document.body.innerText.includes('Keyboard shortcuts') && (document.body.innerText.includes('Toggle') || document.body.innerText.includes('conversation'))`,
      5_000,
    );
    assert(shortcutsOpened, "Global '?' keyboard shortcuts dialog did not open on Root Board");
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(250);
    console.log("[e2e] PASS 4/11: Global '?' keyboard shortcuts dialog works on Root Board.");

    // Native scratch work should start a genuine draft without opening a conversation.
    await chooseThreadDestination(page, "No project");
    const scratchReady = await page.waitFor(
      `location.pathname.includes('/draft') && !document.body.innerText.includes('Could not open the link')`,
    );
    assert(scratchReady, "No project did not open a native draft");
    console.log("[e2e] PASS 5/11: Native New thread destination picker and scratch draft verified.");

    // 6. Create real Space, Goal, Check, Manual Rule, and Custom TS Widget via live RPC
    const seeded = await page.eval<{
      spaceId: string;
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
      const space = await rpc('echo.spaces.create', {
        ...mut('space'),
        name: 'Loftline',
        color: '#2dd4bf',
      });
      const goal = await rpc('echo.goals.create', {
        ...mut('goal'),
        spaceId: space.id,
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
        spaceId: space.id,
        text: 'Always run typecheck before proposing a merge',
      });
      const widget = await rpc('echo.widgets.create', {
        ...mut('widget'),
        slug: 'release-pulse',
        title: 'Release pulse',
        description: 'Live space and goal readiness summary',
        template: 'status',
        defaultSize: 'l',
      });
      const exported = await rpc('echo.widgets.export', { slug: widget.slug });
      const preview = await rpc('echo.widgets.previewImport', { jsonBundle: exported.bundleJson });
      return {
        spaceId: space.id,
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

    // A quiet Space is visible once alongside the native sidebar sections. The Board
    // pairs Wide widgets in 2 cols, gives Orchestrator composer full rail width, uses prompt-first Add a widget dialog,
    // and supports distortion-free Board Edit Mode pointer DnD!
    await page.goto(`${baseUrl}/echo`, 1400);
    await page.waitFor(
      `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]')) && document.body.innerText.includes('Loftline')`,
      8_000,
    );
    await page.shot("e2e-03-root-populated");
    const rootPopInfo = await page.eval<{
      hasLoftline: boolean;
      quietSpaceCount: number;
      hasIdleSection: boolean;
      twoColPairOk: boolean;
      composerWidth: number;
    }>(`(() => {
      const text = document.body.innerText;
      const sidebar = document.querySelector('[data-app-sidebar]');
      const quietSpaces = sidebar?.querySelectorAll('[data-sidebar-section="spaces"] [data-space-id="${seeded.spaceId}"]');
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
        quietSpaceCount: quietSpaces?.length ?? 0,
        hasIdleSection: Boolean(sidebar?.innerText.split(/\\n/).some((item) => /^Idle\\b/.test(item.trim()))),
        twoColPairOk,
        composerWidth: orchComposer ? Math.round(orchComposer.width) : 0,
      };
    })()`);
    assert(rootPopInfo.hasLoftline, "Populated Root missing Loftline space");
    assert(rootPopInfo.quietSpaceCount === 1 && !rootPopInfo.hasIdleSection, "Quiet Loftline Space should be listed once under Spaces");
    assert(rootPopInfo.twoColPairOk, "Root Board Wide widgets ('In progress' & 'Landed') did not pair side-by-side in 2 columns at 1440px");
    assert(rootPopInfo.composerWidth >= 330, `Floating Board Orchestrator composer was overly squeezed (${rootPopInfo.composerWidth}px < 330px)`);

    // Clicking the resting Board pill expands T3 Code's real ChatView composer; Escape collapses it cleanly back to the resting pill.
    await sampleComposerTransition(page, "board");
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
    await exerciseConversationToggle(page, "board");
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
    assert(await page.eval(`!document.querySelector('button[aria-label="Options for Brief"]') &&
      document.querySelectorAll('[role="group"][aria-label="Arrange Brief"]').length === 1`),
      "Brief should have only the arrangement controls in edit mode");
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
    assert(await page.eval(`document.querySelector('[data-slot="dialog-popup"] [data-widget-icon-picker]')?.getBoundingClientRect().width > 0`),
      "Board widget builder is missing its icon picker");
    await page.resize(390, 844, true);
    assert(await page.eval(`(() => {
      const row = document.querySelector('[data-widget-appearance]');
      const picker = row?.querySelector('[data-widget-icon-picker]')?.getBoundingClientRect();
      const name = row?.querySelector('[data-widget-appearance-title]')?.getBoundingClientRect();
      return picker && name && picker.width > 0 && name.width > 80 &&
        picker.left >= 0 && picker.right < name.left && name.right <= innerWidth &&
        row.scrollWidth <= row.clientWidth + 1 &&
        Math.abs(picker.y + picker.height / 2 - name.y - name.height / 2) <= 1;
    })()`), "Widget icon and name must fit on one row at phone width");
    await page.shot("e2e-03b-add-widget-phone");
    await page.resize(1440, 900);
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
      hasCompactPreview: boolean;
      destinationMatches: boolean;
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
      const source = tiles.find(tile => tile.getAttribute("aria-label") === "Landed");
      const target = tiles.find(tile => tile.getAttribute("aria-label") === "In progress")?.getBoundingClientRect();
      const marker = document.querySelector("[data-board-drop-target]")?.getBoundingClientRect();
      const destinationMatches = Boolean(marker && target &&
        ["top", "bottom", "left", "right"].every(edge => Math.abs(marker[edge] - target[edge]) <= 1));
      const hasCompactPreview = Boolean(
        overlayEl &&
        overlayRect &&
        overlayRect.width > 0 && overlayRect.width <= 256 &&
        overlayRect.height > 0 && overlayRect.height <= 48 &&
        overlayRect.left >= 0 && overlayRect.right <= innerWidth &&
        overlayText.includes('Landed') &&
        !overlayText.includes('Nothing landed yet.') &&
        source?.textContent.includes('Nothing landed yet.') &&
        Number(getComputedStyle(source).opacity) < 1
      );
      const renameWrap = document.querySelector('[data-board-rename-input]');
      const renameInputWidth = renameWrap ? Math.round(renameWrap.getBoundingClientRect().width) : 999;
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        hasScaledTile,
        clippedTiles,
        hasCompactPreview,
        destinationMatches,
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
      midDragCheck.hasCompactPreview && midDragCheck.destinationMatches,
      `Dragging must show one compact label, dim the source and outline the exact destination (got ${JSON.stringify(midDragCheck)})`,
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

    // A Space can have real work before its first board is created.
    await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}`, 1000);
    const setupAction = (name: string) =>
      `Array.from(document.querySelectorAll('[data-board-setup] button')).find(b => b.textContent.trim() === '${name}' && !b.disabled)`;
    const chooseDefault = setupAction("Create default board");
    assert(
      await page.waitFor(`${chooseDefault} && ${setupAction("Start with blank canvas")} && !document.querySelector('[data-board-tile]')`),
      "A new Space should offer both board choices before placing any widgets",
    );
    await page.shot("e2e-04-space-board-setup");
    await page.eval(`${chooseDefault}.click()`);
    const defaultBoardReady = `!document.querySelector('[data-board-setup]') &&
      document.querySelectorAll('[data-board-grid] [data-board-tile]').length === 9 &&
      document.querySelector('[data-board-grid]')?.innerText.includes('Viewer review')`;
    assert(await page.waitFor(defaultBoardReady), "The default board should include the existing goal and all nine Space widgets");
    // Scope, tabs and settings stay visible without adding a separate settings tab.
    await page.shot("e2e-04-space-board");
    const spaceBoardCheck = await page.eval<{
      hasGoal: boolean;
      headerText: string;
    }>(`(() => ({
      hasGoal: document.body.innerText.includes('Viewer review'),
      headerText: document.querySelector('nav[aria-label="Board path"]')?.innerText ?? '',
    }))()`);
    assert(spaceBoardCheck.hasGoal, "Space board missing created goal");
    assert(
      !spaceBoardCheck.headerText.includes("Settings and rules") &&
        spaceBoardCheck.headerText.includes("Loftline") && !spaceBoardCheck.headerText.includes("/"),
      `Expected Space identity followed by board tabs: ${JSON.stringify(spaceBoardCheck)}`,
    );

    await verifySpacePicker(page, ["Loftline"], "e2e-04b-space-switcher");
    await chooseThreadDestination(page, "Orchestrator");
    const spaceOrchReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-view][data-echo-orch-scope="${seeded.spaceId}"] [contenteditable="true"]'))`,
      12_000,
    );
    assert(spaceOrchReady, "Native picker did not resolve the Space Orchestrator");
    await page.eval(`(() => {
      const toggle = document.querySelector('[data-right-panel-toggle]');
      if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
    })()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-surface-launcher], [data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await sleep(250);
    const spaceOrchCheck = await page.eval<{
      hasBackBoardBtn: boolean;
      hasThreadCrumb: boolean;
      headerTop: number;
      tabbarTop: number;
      headerHeight: number;
      tabbarHeight: number;
    }>(`(() => {
      const view = document.querySelector('[data-echo-orchestrator-view]');
      const header = view?.querySelector('header');
      const current = header?.querySelector('nav[aria-label="Orchestrator path"] [aria-current="page"]');
      const tabbar = view?.querySelector('[data-right-panel-tabbar]');
      const hr = header?.getBoundingClientRect();
      const tr = tabbar?.getBoundingClientRect();
      return {
        hasBackBoardBtn: Array.from(header?.querySelectorAll('button') ?? []).some((b) => (b.textContent ?? '').trim() === 'Board'),
        hasThreadCrumb: current?.textContent.trim() === 'Orchestrator' && Boolean(current.querySelector('[data-echo-orchestrator-switcher] .lucide-chevron-down')),
        headerTop: Math.round(hr?.top ?? -1),
        tabbarTop: Math.round(tr?.top ?? -1),
        headerHeight: Math.round(hr?.height ?? -1),
        tabbarHeight: Math.round(tr?.height ?? -1),
      };
    })()`);
    assert(
      !spaceOrchCheck.hasBackBoardBtn &&
        spaceOrchCheck.hasThreadCrumb &&
        spaceOrchCheck.headerTop === spaceOrchCheck.tabbarTop &&
        Math.abs(spaceOrchCheck.headerHeight - spaceOrchCheck.tabbarHeight) <= 1,
      `Space OrchestratorView header check failed: ${JSON.stringify(spaceOrchCheck)}`,
    );
    await page.shot("e2e-04c-space-orchestrator");
    // Return to Space Board for remaining space board checks
    await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}`, 800);
    assert(await page.waitFor(defaultBoardReady), "Reopening the Space should keep the selected default board");

    // Verify New Goal dialog layout (clean stacked Due date + non-overflowing segmented toggles!)
    await page.eval(`Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.includes('New goal'))?.click()`);
    const newGoalDialogReady = await page.waitFor(
      `Boolean(document.querySelector('[data-slot="dialog-popup"] button#echo-new-goal-due'))`,
      4_000,
    );
    assert(newGoalDialogReady, "New goal dialog did not open from Space Board");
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
      const dueInput = popup?.querySelector('button#echo-new-goal-due');
      const dueStackedCleanly = Boolean(
        dueLabel && dueInput && dueInput.getBoundingClientRect().top >= dueLabel.getBoundingClientRect().bottom - 1
      );
      return { togglesFit, dueStackedCleanly };
    })()`);
    assert(
      newGoalLayout.togglesFit && newGoalLayout.dueStackedCleanly,
      `New goal dialog layout broken: ${JSON.stringify(newGoalLayout)}`,
    );
    await verifyGoalDate(page, "create");
    await page.eval(`Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Cancel')?.click()`);
    await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 3_000);
    await sleep(150);

    // Space rules belong to the native Settings page alongside the rest of the Space configuration.
    await page.goto(`${baseUrl}/settings/spaces?spaceId=${seeded.spaceId}`);
    assert(await page.waitFor(`document.querySelector('[data-app-modal] [data-space-settings-id="${seeded.spaceId}"]')`),
      "The selected Space did not finish loading in Settings");
    await page.shot("e2e-05-rules");
    const spaceSettingsInfo = await page.eval<{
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
      spaceSettingsInfo.pathname === "/settings/spaces" &&
        spaceSettingsInfo.inSettingsModal &&
        spaceSettingsInfo.breadcrumbText.includes("Spaces") &&
        await page.eval<boolean>(`Boolean(document.querySelector('[data-space-settings-id="${seeded.spaceId}"]'))`),
      `Space rules did not open inside Settings -> Spaces overlay: ${JSON.stringify(spaceSettingsInfo)}`,
    );
    await page.eval(`(() => {
      const vp = document.querySelector('[data-app-modal] [data-settings-page-scroll]');
      if (vp) vp.scrollTop = vp.scrollHeight;
    })()`);
    await sleep(300);
    await page.shot("e2e-05b-rules-bottom");
    assert(!spaceSettingsInfo.text.includes("ActionGate"), "Rules in Settings -> Spaces still leaks 'ActionGate' jargon!");
    assert(
      spaceSettingsInfo.text.includes("Automate routine worker tasks") &&
        spaceSettingsInfo.text.includes("Always requires approval") &&
        await page.eval<boolean>(`document.querySelectorAll('#space-rules [role="switch"]').length === 1`),
      "Settings should distinguish editable worker automation from mandatory approvals",
    );
    assert(
      spaceSettingsInfo.text.includes("Always run typecheck before proposing a merge"),
      "Manually created rule missing in Settings -> Spaces",
    );

    await verifySpaceAppearance(page, baseUrl, seeded.spaceId);
    await verifySidebarAppearance(page, baseUrl);

    await verifySpaceSettingsOverview(page, baseUrl, seeded.spaceId);

    // Verify Goal page (clean icon-only Pause + Edit header with NO overflow menu; Delete goal lives strictly inside Edit mode!)
    await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/goals/${seeded.goalId}`, 1400);
    await verifySpacePath(page, "Goal", seeded.spaceId, "lucide-target");
    await page.shot("e2e-06-goal");
    await verifyGoalDate(page, "edit");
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
    console.log("[e2e] PASS 6/11: Space, Goal, Check edit, Rules, and Board flows verified end-to-end.");

    // 7. Dedicated Widget Builder Thread + Completed-Only Board Placement + Settings Overlay Widgets & Split Studio
    const rootSettingsFile = Path.join(echoHome, "orchestrators", "root", ".claude", "settings.local.json");
    assert(Fs.existsSync(rootSettingsFile), `Expected Root orchestrator settings at ${rootSettingsFile}`);
    const rootClaudeSettings = JSON.parse(Fs.readFileSync(rootSettingsFile, "utf8")) as {
      permissions?: {
        disableBypassPermissionsMode?: string;
        disableAutoMode?: string;
        allow?: Array<string>;
        deny?: Array<string>;
      };
    };
    assert(
      rootClaudeSettings.permissions?.disableBypassPermissionsMode === "disable" &&
        rootClaudeSettings.permissions?.disableAutoMode === "disable",
      `Root orchestrator .claude/settings.local.json missing locked bypass/auto mode disables: ${JSON.stringify(rootClaudeSettings)}`,
    );
    for (const deniedTool of ["Bash(*)", "Read(*)", "Grep(*)", "Edit(*)", "Write(*)"]) {
      assert(
        rootClaudeSettings.permissions?.deny?.includes(deniedTool),
        `Root orchestrator .claude/settings.local.json missing deny rule for ${deniedTool}`,
      );
    }

    const rootMcpFile = Path.join(echoHome, "orchestrators", "root", ".mcp.json");
    assert(!Fs.existsSync(rootMcpFile), "MCP credentials must stay out of workspaces.");
    const rootAuthHeader = await fixtureBearer(srv, Path.dirname(rootMcpFile));
    assert(rootAuthHeader.startsWith("Bearer "), "Missing Root MCP bearer token");

    // Verify Streamable HTTP MCP transport routes on real Master server:
    // GET /api/echo/mcp MUST return 405 (never fall through to GET * SPA index.html!), DELETE MUST return 204.
    const mcpGetRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "GET",
      headers: { accept: "text/event-stream", authorization: rootAuthHeader },
    });
    assert(
      mcpGetRes.status === 405,
      `Expected GET /api/echo/mcp to return 405 Method Not Allowed (not SPA index.html), got ${mcpGetRes.status}`,
    );
    const mcpDeleteRes = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "DELETE",
      headers: { authorization: rootAuthHeader },
    });
    assert(
      mcpDeleteRes.status === 204,
      `Expected DELETE /api/echo/mcp to return 204 No Content, got ${mcpDeleteRes.status}`,
    );

    // Provider sessions never add tools or credentials to Project settings.
    const settingsJsonFile = [
      Path.join(baseDir, "userdata", "settings.json"),
      Path.join(baseDir, "settings.json"),
    ].find((candidate) => Fs.existsSync(candidate));
    const settingsRawText = settingsJsonFile ? Fs.readFileSync(settingsJsonFile, "utf8") : "";
    assert(!settingsRawText.includes(rootAuthHeader.slice(7)), "Leaked a session token to settings.");
    assert(!settingsRawText.includes("/api/echo/mcp"), "Echo should not be a Project MCP server.");

    const callMcp = async (
      auth: string,
      name: string,
      args: Record<string, unknown>,
      expectError = false,
    ): Promise<Record<string, unknown>> => {
      const res = await fetch(`${baseUrl}/api/echo/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        signal: AbortSignal.timeout(name === "echo_upsert_widget" ? 90_000 : 45_000),
      }).catch((err) => {
        throw new Error(
          `MCP ${name} fetch failed: ${err instanceof Error ? err.message : String(err)}\nServer logs tail:\n${logTail()}`,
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
      const text = json.result?.content?.[0]?.text;
      assert(text, `MCP ${name} returned no widget result`);
      const result: unknown = JSON.parse(text);
      assert(result && typeof result === "object" && !Array.isArray(result), `MCP ${name} expected a widget object`);
      return result as Record<string, unknown>;
    };

    // Root orchestrator MUST reject direct echo_upsert_widget and instead delegate via echo_build_widget!
    await callMcp(rootAuthHeader, "echo_upsert_widget", { slug: "fip-radio", commitMessage: "nope", files: {} }, true);
    const buildStarted = await callMcp(rootAuthHeader, "echo_build_widget", {
      slug: "fip-radio",
      prompt: "Build a French FIP Radio live audio widget",
      placeOnRootBoard: true,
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
    assert(!Fs.existsSync(builderMcpFile), "MCP credentials must stay out of workspaces.");

    // CRITICAL: While status === "building", widget MUST NOT appear on Root Board AND boards.placeWidget MUST reject it!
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
            boardId: 'board_root_default',
            widgetId: fip.id,
            size: 'l',
          },
        }),
      });
      const placeJson = await placeRes.json();
      return {
        fipShownOnBoard: boardGridText.includes('FIP Radio') || boardGridText.includes('fip-radio'),
        builderLeakedToSidebar: sidebarText.includes('Echo Widget - ') || sidebarText.includes('fip-radio'),
        placeRejected: placeJson.ok === false,
        sidebarText: sidebarText.slice(0, 600),
      };
    })()`);
    assert(!buildingBoardCheck.fipShownOnBoard, "Widget appeared on Board BEFORE build completed!");
    assert(
      !buildingBoardCheck.builderLeakedToSidebar,
      `Dedicated widget builder thread leaked into Root sidebar! Sidebar text: ${JSON.stringify(buildingBoardCheck.sidebarText)}`,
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
    await setBuildingWidgetAppearance(page);

    // Failed build attempt via widget builder token MUST stay 'building' and NOT appear on any board!
    // Starting the native builder invalidates earlier leases for this workspace.
    // Issue this provider session after the builder turn, just before its first tool.
    const builderAuthHeader = await fixtureBearer(srv, Path.dirname(builderMcpFile));
    assert(builderAuthHeader.startsWith("Bearer ") && builderAuthHeader !== rootAuthHeader, "Widget builder must have its own isolated MCP token");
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

    // Complete build via dedicated widget builder token -> validates, refreshes, and auto-places on Root Board!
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
        { label: "FIP", streamUrl: "${baseUrl}/fixture/fip-hifi.aac" },
        { label: "FIP Jazz", streamUrl: "${baseUrl}/fixture/fipjazz-hifi.aac" },
        { label: "FIP Rock", streamUrl: "${baseUrl}/fixture/fiprock-hifi.aac" },
        { label: "FIP Groove", streamUrl: "${baseUrl}/fixture/fipgroove-hifi.aac" },
        { label: "FIP Electro", streamUrl: "${baseUrl}/fixture/fipelectro-hifi.aac" },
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
        fipUpsert.placedOnBoardId === "board_root_default",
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
    const sourceManifest = JSON.parse(fipFiles["widget.json"] ?? "{}");
    assert(sourceManifest.title === "FIP Radio" && sourceManifest.icon === "radio", "Customization rewrote the builder's manifest");
    const exportedAppearance = await page.eval<boolean>(`(async () => {
      const response = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'echo.widgets.export', payload: { slug: 'fip-radio' } }),
      });
      const bundle = JSON.parse((await response.json()).result.bundleJson);
      const { title, icon } = JSON.parse(bundle.files['widget.json']);
      return title === '${fipTitle}' && icon.kind === 'lucide' && icon.name === 'music' && icon.color === 'violet';
    })()`);
    assert(exportedAppearance, "Widget export lost the user's chosen title, icon or color");

    // Verify completed FIP Radio snaps LIVE inside Settings Overlay Split Studio (with embedded dedicated builder thread!)
    const fipStudioReady = await page.waitFor(
      `Boolean(document.querySelector('[data-app-modal] audio')) && Boolean(document.querySelector('[data-app-modal] [data-echo-orchestrator-chat] [contenteditable="true"]'))`,
      12_000,
    );
    assert(fipStudioReady, "Settings Overlay Split Studio did not render live FIP Radio audio + dedicated builder ChatView");
    const customizedStudio = `Array.from(document.querySelectorAll('[data-app-modal] header h1')).some(h =>
      h.textContent.trim() === '${fipTitle}' && h.closest('header').querySelector('svg.lucide-music')?.closest('[data-widget-icon="lucide"]'))`;
    assert(await page.waitFor(customizedStudio), "Widget builder overwrote the custom Studio title or icon");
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
    await page.eval(`document.querySelector('[data-app-modal] header nav[aria-label="Settings breadcrumb"] button').click()`);
    const widgetsCrumbWorked = await page.waitFor(`
      location.pathname === '/settings/widgets' &&
      document.querySelector('[data-app-modal] header nav[aria-label="Settings breadcrumb"] [aria-current="page"]')?.innerText.trim() === 'Widgets'`);
    assert(widgetsCrumbWorked, "Clicking 'Widgets' did not render the Widgets library breadcrumb");
    assert(await page.waitFor(`(() => {
      const row = document.querySelector('[data-widget-row="fip-radio"]');
      return row?.innerText.includes('${fipTitle}') && row.querySelector('svg.lucide-music');
    })()`), "Widgets library lost the custom FIP title or icon");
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
        libText.includes("By space") &&
        libText.includes("Build widget"),
      `Settings Overlay Widgets Library (/settings/widgets) missing expected widgets or 'Build widget' control: ${libText.slice(0, 600)}`,
    );
    const settingsNavOrder = await page.eval<{
      hasEchoHeading: boolean;
      widgetsRightAfterSnapshots: boolean;
      hasNativeAndSpaceSettings: boolean;
    }>(`(() => {
      const nav = document.querySelector('[data-app-modal]');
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
        hasNativeAndSpaceSettings: sections.includes('/settings/spaces') && sections.includes('/settings/projects'),
        widgetsRightAfterSnapshots: snapIdx >= 0 && widgIdx === snapIdx + 1,
      };
    })()`);
    assert(
      !settingsNavOrder.hasEchoHeading && settingsNavOrder.widgetsRightAfterSnapshots && settingsNavOrder.hasNativeAndSpaceSettings,
      `Settings sidebar must omit 'Echo' group heading and place Widgets directly below Snapshots: ${JSON.stringify(settingsNavOrder)}`,
    );
    await page.eval(`Array.from(document.querySelectorAll('[data-app-modal] button')).find(b => b.textContent.trim() === 'Build widget').click()`);
    assert(await page.waitFor(`document.querySelector('#echo-build-widget-prompt') &&
      document.querySelector('[data-slot="dialog-popup"] [data-widget-icon-picker]')?.getBoundingClientRect().width > 0`),
      "Widgets library builder is missing its icon picker");
    await page.shot("e2e-07-library-build");
    await page.pressEscape();
    assert(await page.waitFor(`!document.querySelector('#echo-build-widget-prompt')`), "Cannot cancel the widget builder");

    // Verify legacy /echo/widgets/fip-radio cleanly redirects to /settings/widgets/fip-radio
    await page.goto(`${baseUrl}/echo/widgets/fip-radio`, 0);
    await page.waitFor("location.pathname === '/settings/widgets/fip-radio'");
    const redirectedPath = await page.eval<string>("location.pathname");
    assert(
      redirectedPath === "/settings/widgets/fip-radio",
      `Expected /echo/widgets/fip-radio to redirect to /settings/widgets/fip-radio, got ${redirectedPath}`,
    );

    await page.goto(`${baseUrl}/settings/widgets/${seeded.widgetSlug}`, 0);
    await page.waitFor(`(() => {
      const text = document.querySelector('[data-app-modal]')?.innerText ?? '';
      return text.includes('Release pulse') && text.includes('Add to board');
    })()`);
    await page.shot("e2e-07-widget-studio");
    const widgetText = await page.eval<string>("document.querySelector('[data-app-modal]')?.innerText ?? ''");
    assert(widgetText.includes("Release pulse"), `Settings Overlay Widget Studio missing Release pulse: ${widgetText.slice(0, 400)}`);
    assert(!widgetText.includes("needs_approval"), "Widget Studio leaked raw snake_case 'needs_approval'");
    assert(widgetText.includes("Add to board"), "Widget Studio missing 'Add to board' control");

    // NOW visit Root Board -> completed FIP Radio widget IS automatically placed and playable on the Board!
    await page.goto(`${baseUrl}/echo`, 0);
    await page.waitFor(`location.pathname === '/echo' &&
      document.body.innerText.includes('FIP — Radio France') &&
      document.querySelector('audio') && document.querySelector('button[aria-label*="Play"]')`);
    await page.shot("e2e-07c-root-with-fip-radio");
    assert(await page.waitFor(`Array.from(document.querySelectorAll('[data-board-grid] header h2')).some(h =>
      h.textContent.trim() === '${fipTitle}' && h.closest('header').querySelector('svg.lucide-music'))`),
      "Placed widget did not retain the title and icon chosen while building");
    const fipBoardCheck = await page.eval<{ hasFipTitle: boolean; hasAudioEl: boolean; hasPlayBtn: boolean }>(`(() => ({
      hasFipTitle: document.body.innerText.includes('FIP Radio') && document.body.innerText.includes('FIP — Radio France'),
      hasAudioEl: Boolean(document.querySelector('audio')),
      hasPlayBtn: Boolean(document.querySelector('button[aria-label*="Play"]')),
    }))()`);
    assert(
      fipBoardCheck.hasFipTitle && fipBoardCheck.hasAudioEl && fipBoardCheck.hasPlayBtn,
      `Completed FIP Radio widget did not appear live on Root Board: ${JSON.stringify(fipBoardCheck)}`,
    );
    await page.goto(`${baseUrl}/settings/widgets/fip-radio`, 0);
    assert(await page.waitFor(customizedStudio), "Widget appearance did not survive reloading Studio");
    await page.eval(`document.querySelector('[data-widget-appearance-edit]').click()`);
    assert(await page.waitFor(`document.querySelector('[data-widget-appearance-reset]:enabled')`), "Missing widget appearance reset");
    await page.eval(`document.querySelector('[data-widget-appearance-reset]').click()`);
    assert(await page.waitFor(`document.querySelector('[data-widget-appearance-save]:enabled')`), "Cannot save widget appearance reset");
    await page.eval(`document.querySelector('[data-widget-appearance-save]').click()`);
    const resetVisible = await page.waitFor(`!document.querySelector('[data-widget-appearance]') &&
      Array.from(document.querySelectorAll('[data-app-modal] header h1')).some(h =>
        h.textContent.trim() === 'FIP Radio' && h.closest('header').querySelector('svg.lucide-radio'))`);
    if (!resetVisible) await page.shot("widget-reset-failure");
    assert(resetVisible, "Reset did not restore the manifest title and radio icon");
    await page.goto(`${baseUrl}/echo`, 0);
    // Widget Studio can already show the updated board behind its modal while
    // the navigation is pending. Wait for the new, interactive workspace.
    assert(await page.waitFor(`location.pathname === '/echo' && !document.querySelector('[data-app-modal]') &&
      document.querySelector('[data-echo-route-shell]:not([inert]) [data-board-grid] header svg.lucide-radio') &&
      !document.querySelector('[data-board-grid]').innerText.includes('${fipTitle}')`), "Board kept the reset widget appearance");
    console.log("[e2e] PASS 7/11: Widget Studio, builder isolation, completed-only board placement, and FIP Radio appearance and reset verified.");

    // 8. Settings Overlay backdrop preservation over Echo routes + Environments, Labs, Access & About
    // The address changes before the Settings chunk has loaded. Check the actual dialog
    // and the live shell together, both on Root and on a scoped workspace.
    const openSettingsOverWorkspace = async (page: CdpPage) => {
      const trigger = 'button[aria-label="Settings and environments"]';
      assert(await page.waitFor(`document.querySelector('[data-echo-route-shell]') &&
        document.querySelector('${trigger}')`), "Missing workspace or settings menu");
      // Keep the DOM identity in the browser. Returning an element by value
      // asks CDP to serialize the entire React owner chain.
      await page.eval(`void (window.__echoBgShell = document.querySelector('[data-echo-route-shell]'))`);
      const clickVisible = async (target: string) => {
        const center = `(() => {
          const el = ${target};
          if (!el || el.closest('[inert], [data-ending-style]') || el.getAnimations().some(a => a.playState === 'running')) return null;
          const {x, y, width, height} = el.getBoundingClientRect();
          const point = [Math.round(x + width / 2), Math.round(y + height / 2)];
          return width && height && el.contains(document.elementFromPoint(...point)) ? point : null;
        })()`;
        assert(await page.waitFor(`Boolean(window.__echoClickPoint = ${center})`), "Settings control was obscured: " + target);
        const [x, y] = await page.eval<[number, number]>("window.__echoClickPoint");
        await page.mouse("mouseMoved", x, y, { buttons: 0 });
        await page.mouse("mousePressed", x, y);
        await page.mouse("mouseReleased", x, y);
      };
      await clickVisible(`document.querySelector('${trigger}')`);
      const settings = `Array.from(document.querySelectorAll('[role="menuitem"]')).find(
        (el) => el.textContent?.trim() === 'Settings')`;
      assert(await page.waitFor(settings), "Missing Settings menu item");
      await clickVisible(settings);
      const opened = await page.waitFor(`location.pathname === '/settings/general' &&
        document.querySelector('[data-app-modal] button[aria-label="Close"]') &&
        document.querySelector('[data-echo-route-shell][inert]')`);
      if (!opened) await page.shot("e2e-08-settings-open-failed");
      assert(opened, "Settings did not open over an inert Echo workspace");
      assert(
        await page.eval(`window.__echoBgShell === document.querySelector('[data-echo-route-shell]')`),
        "Opening Settings replaced the workspace shell",
      );
    };

    await openSettingsOverWorkspace(page);
    const rootSettingsBackdrop = await page.eval<{
      shellWidth: number;
      shellHeight: number;
      hasRootContentBehind: boolean;
    }>(`(() => {
      const { width, height } = window.__echoBgShell.getBoundingClientRect();
      const text = window.__echoBgShell.textContent;
      return {
        shellWidth: Math.round(width),
        shellHeight: Math.round(height),
        hasRootContentBehind: text.includes('FIP Radio') && text.includes('By space'),
      };
    })()`);
    await page.shot("e2e-08a-settings-over-root");
    assert(
      rootSettingsBackdrop.shellWidth > 400 &&
        rootSettingsBackdrop.shellHeight > 400 &&
        rootSettingsBackdrop.hasRootContentBehind,
      `Settings modal hid Root Board backdrop: ${JSON.stringify(rootSettingsBackdrop)}`,
    );

    await page.eval(`document.querySelector('[data-app-modal] button[aria-label="Close"]').click()`);
    assert(
      await page.waitFor(`location.pathname === '/echo' && !document.querySelector('[data-app-modal]') &&
        window.__echoBgShell === document.querySelector('[data-echo-route-shell]') &&
        !window.__echoBgShell.inert`),
      "Closing Settings did not restore the live Root Board without remounting",
    );

    await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/orchestrator`, 0);
    const spaceOrchestrator = `document.querySelector('[data-echo-route-shell] [data-echo-orchestrator-view]')
      ?.getAttribute('data-echo-orch-scope') === ${JSON.stringify(seeded.spaceId)}`;
    assert(await page.waitFor(spaceOrchestrator), "Space Orchestrator did not load");
    await openSettingsOverWorkspace(page);
    await page.shot("e2e-08c-settings-over-space");
    assert(await page.eval(spaceOrchestrator), "Settings lost the Space Orchestrator scope");

    await page.goto(`${baseUrl}/settings/connections`, 1000);
    assert(await page.waitFor(
      `document.querySelector('[data-fleet-scene]') && document.body.innerText.includes('Add machine')`,
      8_000,
    ), "Environments did not show the native map and Add machine");
    await page.shot("e2e-08-settings-connections");
    await page.eval(`[...document.querySelectorAll('[aria-label="Show environments as"] button')].find((item) => item.textContent.trim() === 'List').click()`);
    assert(await page.waitFor(`!document.querySelector('[data-fleet-scene]') &&
      [...document.querySelectorAll('[data-workspace-machine]')].filter(row => row.textContent.includes('Workspace host')).length === 1`),
      "The native List must include exactly one workspace host");
    await page.eval(`[...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Add machine').click()`);
    assert(await page.waitFor(`['Connect this device', 'Allow workspace execution'].every(label =>
      document.querySelector('[role="checkbox"][aria-label="' + label + '"]')?.getAttribute("aria-checked") === "true")`),
      "Add machine must confirm direct and delegated access independently");

    await page.goto(`${baseUrl}/settings/labs`, 1200);
    await page.shot("e2e-08b-settings-labs");
    const labsText = await page.eval<string>("document.body.innerText");
    assert(!labsText.includes("T3 Connect") && !labsText.includes("Guest links") && !labsText.includes("Linked environments"), "Settings -> Labs leaked T3 Connect / Guest links / Linked environments!");

    await page.goto(`${baseUrl}/settings/access`, 1400);
    assert(await page.waitFor(`document.querySelector('#workspace-devices button:not([disabled])')?.textContent.includes('Invite device')`),
      "Workspace device invitations are missing from Sharing & access");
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
      if (enrolled.result.credentials.length !== 1 || enrolled.result.failedWorkerIds.length > 0) {
        throw new Error('A device invitation must grant workspace access only by default.');
      }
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
    console.log("[e2e] PASS 8/11: Settings Environments, safe Device Enrollment/Revoke, and About trademark verified.");

    // 9. Multi-viewport responsive (1280px, 1024px, 390px mobile) & Light Mode checks
    await page.goto(`${baseUrl}/echo`, 1200);
    for (const [label, w, h, mobile] of [
      ["1280", 1280, 800, false],
      ["1024", 1024, 768, false],
      ["mobile-390", 390, 844, true],
    ] as const) {
      await page.resize(w, h, mobile);
      await verifyComposerDock(page, "Root " + label, true);
      const layout = await page.eval<{ overflow: boolean; hasSheetOpen: boolean }>(`(() => ({
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        hasSheetOpen: Boolean(document.querySelector('[data-side-chat-pane]')),
      }))()`);
      await page.shot(`e2e-11-root-${label}`);
      assert(!layout.overflow, `Horizontal overflow detected at ${label} (${w}x${h})`);
      if (w < 1280) {
        assert(!layout.hasSheetOpen, `Orchestrator sheet auto-opened uninvited at ${label} (${w}x${h})`);
      }
    }
    await page.resize(1440, 900, false);
    await page.setColorScheme("light");
    await page.shot("e2e-12-root-light");
    await page.setColorScheme("dark");
    console.log("[e2e] PASS 9/11: Responsive 1280px/1024px/390px, Light Mode, and clean narrow Sheet behavior verified.");

    // 10. Real Action Detail View (via live MCP) + T3 Server Thread with ThreadGoalStrip (zero header collision!)
    const mcpFile = Path.join(echoHome, "orchestrators", seeded.spaceId, ".mcp.json");
    assert(!Fs.existsSync(mcpFile), "MCP credentials must stay out of workspaces.");
    const authHeader = await fixtureBearer(srv, Path.dirname(mcpFile));
    assert(authHeader.startsWith("Bearer "), "Missing space MCP bearer token");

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
    await verifySpacePath(page, "Action", seeded.spaceId, "lucide-circle-check");
    await verifyActionFooter(page, "Reply");
    await page.shot("e2e-13-action-detail");
    await verifyCompactWorkspacePath(page, "Action");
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
    await verifyActionFooter(page, "Ask first");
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
      const askButtons = document.querySelectorAll('main footer [data-action-composer-mode]');
      return {
        noSheetPopup: !document.querySelector('[data-slot="sheet-popup"]'),
        hasInlineThread: Boolean(section && section.textContent?.includes('Before you answer')),
        modeIsAsk: Boolean(document.querySelector('main footer [data-action-composer-mode="ask"]')),
        singleAskControl: askButtons.length === 1 && askButtons[0].textContent.includes('Back to answer'),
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

    // An open Action must never reclassify the Space or promote it to a thread.
    await page.goto(`${baseUrl}/echo`, 1200);
    await page.shot("e2e-13b-root-active-sidebar");
    const activeSidebarCheck = await page.eval<{
      hasActionCard: boolean;
      hasStableSpace: boolean;
    }>(`(() => {
      const sidebar = document.querySelector('[data-app-sidebar]');
      return {
        hasActionCard: Boolean(sidebar?.querySelector('[data-sidebar-section="actions"]')?.innerText.includes('Merge PR #48')),
        hasStableSpace: sidebar?.querySelectorAll('[data-sidebar-section="spaces"] [data-space-id="${seeded.spaceId}"]').length === 1,
      };
    })()`);
    assert(
      activeSidebarCheck.hasActionCard && activeSidebarCheck.hasStableSpace,
      `Action and Space rows failed to coexist: ${JSON.stringify(activeSidebarCheck)}`,
    );

    // Click the existing real T3 server thread in the sidebar to verify ZERO subheader bar,
    // native Echo items inside ThreadDetailsCard, and normal T3 thread Permissions
    await page.eval(`document.querySelector('[data-testid="sidebar-active-shelf-toggle"][aria-expanded="false"]')?.click()`);
    const masterThread = `Array.from(document.querySelectorAll('[data-app-sidebar] [data-thread-item] [data-sidebar-row]'))
      .find((el) => el.textContent?.includes('New thread'))`;
    assert(await page.waitFor(masterThread, 8_000), "Could not find Master server thread in sidebar");
    await page.eval(`${masterThread}.click()`);
    const threadReady = await page.waitFor(
      `Boolean(document.querySelector('header[data-chat-header]')) && Boolean(document.querySelector('[data-thread-details-card] [data-echo-thread-details-section]'))`,
      12_000,
    );
    assert(threadReady, "T3 server thread did not finish rendering ChatHeader + Echo section inside ThreadDetailsCard");
    await sleep(300);
    await page.shot("e2e-14-thread-strip");
    const titleMenu = 'header[data-chat-header] [data-echo-title-switcher]';
    assert(await page.waitFor(`document.querySelector('${titleMenu}')`, 5_000), "Missing thread switcher");
    await page.eval(`document.querySelector('${titleMenu}').click()`);
    const commands = `document.querySelectorAll('[data-breadcrumb-picker] [role=option]')[1]`;
    assert(
      await page.waitFor(`${commands}?.textContent.includes('Thread actions')`, 5_000),
      "Thread actions should be immediately below the current thread",
    );
    await page.eval(`${commands}.click()`);
    assert(
      await page.waitFor(
        `document.body.innerText.includes("Rename") && document.body.innerText.includes("Archive")`,
        5_000,
      ),
      "The native thread commands must remain available when switching is enabled",
    );
    await page.pressEscape();
    await page.waitFor(`!document.querySelector('[data-breadcrumb-picker]')`, 5_000);
    await sleep(200);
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

    // Verify native surfaces and their Orchestrator (O) and Actions (A) shortcuts.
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

    // 11. Orbit / Overview complete experience (galaxy canvas, drag-cluster, layouts, Space/Goal/Action views, Board face, rising sheet, Settings backdrop, portrait/phone/light)
    await page.setColorScheme("dark");
    await page.resize(1440, 900, false);

    // Seed 2 more spaces + goals + an action attached to Loftline's check so Orbit has rich multi-space, cluster, goal-ring, and check-spine data
    const orbitSeed = await page.eval<{
      space2Id: string;
      space3Id: string;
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
      const p2 = await rpc('echo.spaces.create', {
        ...mut('p2'),
        name: 'Kestrel',
        color: '#3d7bff',
      });
      const g2 = await rpc('echo.goals.create', {
        ...mut('g2'),
        spaceId: p2.id,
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
      const p3 = await rpc('echo.spaces.create', {
        ...mut('p3'),
        name: 'Vesper',
        color: '#f59e0b',
      });
      return { space2Id: p2.id, space3Id: p3.id, goal2Id: g2.id };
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
            spaceId: seeded.spaceId,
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
    const orbitSpaceActionId =
      parsedOrbitAction.actionId ?? parsedOrbitAction.action?.id ?? parsedOrbitAction.id;
    assert(orbitSpaceActionId, `Failed to create space-linked Action for Orbit: ${JSON.stringify(orbitActionJson)}`);

    // Ensure Kestrel's orchestrator workspace exists so we can read its scoped MCP token and seed an Action on Kestrel
    await page.eval(`(async () => {
      const res = await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.orchestrator.ensureThread',
          payload: { mutationId: 'e2e_orb_kestrel_orch_' + Date.now(), spaceId: '${orbitSeed.space2Id}' },
        }),
      });
      const body = await res.json();
      if (!body.ok) throw new Error('ensureThread Kestrel failed: ' + JSON.stringify(body.error));
    })()`);
    const kestrelMcpFile = Path.join(echoHome, "orchestrators", orbitSeed.space2Id, ".mcp.json");
    assert(!Fs.existsSync(kestrelMcpFile), "MCP credentials must stay out of workspaces.");
    const kestrelAuthHeader = await fixtureBearer(srv, Path.dirname(kestrelMcpFile));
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

    // The Actions panel owns the pending count and Snoozed filter.
    await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/orchestrator`, 1200);
    const spaceTitleReady = await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orchestrator-view] header [data-echo-orchestrator-switcher]')) && !document.querySelector('[data-echo-orch-waiting-badge]')`,
      8_000,
    );
    assert(spaceTitleReady, "Space Orchestrator must use the shared title switcher without status badges");
    await verifyCompactWorkspacePath(page, "Orchestrator");
    await page.eval(`document.querySelector('[data-echo-orchestrator-view] header [data-right-panel-toggle][aria-pressed="false"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-surface-option="actions"], [data-echo-actions-surface]'))`, 5_000);
    await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`, 5_000);
    await sleep(250);
    await page.shot("e2e-14e-space-orch-waiting-actions");

    // Snoozed decisions live in the orchestrator panel. The native Snoozed shelf is for threads.
    await page.eval(`(async () => {
      await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.actions.snooze',
          payload: {
            mutationId: 'e2e_snooze_check_' + Date.now(),
            actionId: '${orbitSpaceActionId}',
            snoozedUntil: new Date(Date.now() + 3600_000).toISOString(),
          },
        }),
      });
    })()`);
    const pendingRow = `[data-sidebar-section="actions"] [data-sidebar-row="action:${orbitSpaceActionId}"]`;
    const snoozedAction = `[data-echo-actions-surface] [data-action-surface-row="${orbitSpaceActionId}"]`;
    const snoozedTab = `Array.from(document.querySelectorAll('[data-echo-actions-surface] [role=tab]')).find(el=>el.textContent.includes('Snoozed'))`;
    assert(await page.waitFor(`!document.querySelector('${pendingRow}') && Boolean(${snoozedTab})`), "Snoozed Action did not leave the queue");
    assert(await page.eval(`!document.querySelector('[data-app-sidebar] [data-sidebar-row^="action:"][data-sidebar-parent="section:snoozed"]')`), "Action leaked into native Snoozed");
    await page.eval(`${snoozedTab}.click()`);
    assert(await page.waitFor(`Boolean(document.querySelector('${snoozedAction}'))`), "Snoozed Action is missing from Orchestrator");
    await page.shot("e2e-14f-orchestrator-snoozed");
    // Wake the action back so Orbit tests see it as open
    await page.eval(`(async () => {
      await fetch('/api/echo/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'echo.actions.wake',
          payload: {
            mutationId: 'e2e_wake_check_' + Date.now(),
            actionId: '${orbitSpaceActionId}',
          },
        }),
      });
    })()`);
    assert(await page.waitFor(`!document.querySelector('${snoozedAction}') && document.querySelector('[data-sidebar-section="actions"] [data-sidebar-row="action:${orbitSpaceActionId}"]')`), "Waking an Action did not restore it to pending items");

    await verifySpacePicker(page, ["Loftline", "Kestrel", "Vesper"], "e2e-14g-space-switcher-multi");

    // Navigate to Root Board, measure Standard View corner & footer alignment, then click Overview to enter Orbit
    await page.goto(`${baseUrl}/echo`, 1200);
    // Every workspace header has an Overview button. Wait for the loaded Root Board
    // before clicking, including when a previous Space is still being restored.
    const overviewBtnReady = await page.waitFor(
      `location.pathname === '/echo' &&
        document.querySelector('nav[aria-label="Board path"] [data-echo-workspace="root"]') &&
        document.querySelector('[data-board-grid]') &&
        document.querySelector('[data-echo-overview-trigger]')?.getBoundingClientRect().width > 0`,
    );
    assert(overviewBtnReady, "Overview trigger button did not mount on Root Board");
    const standardTabStyle = await measureBoardTabs(page, "[data-echo-board-tabs]");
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
    const overviewPoint = await page.eval<{ x: number; y: number }>(`(async () => {
      await new Promise(requestAnimationFrame);
      const button = document.querySelector('[data-echo-overview-trigger]');
      const rect = button.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      if (!button.contains(document.elementFromPoint(x, y))) throw Error('Overview button is covered');
      return { x, y };
    })()`);
    await page.mouse("mousePressed", overviewPoint.x, overviewPoint.y);
    await page.mouse("mouseReleased", overviewPoint.x, overviewPoint.y);
    // Sample the shell, lazy route and rendered canvas together. A route change
    // can finish before the first layout on a cold headless browser.
    const orbitEntry = `(() => {
      const canvas = document.querySelector('[data-orbit-canvas]');
      const view = canvas?.closest('[data-echo-orbit-view]');
      const rect = canvas?.getBoundingClientRect();
      return {
        path: location.pathname,
        level: view?.getAttribute('data-orbit-level'),
        presentation: view?.closest('[data-orbit-presentation]')?.getAttribute('data-orbit-presentation'),
        visible: Boolean(rect && rect.width && rect.height),
        spaces: canvas?.querySelectorAll('[data-orbit-space-id]').length ?? 0,
      };
    })()`;
    const orbitRootReady = await page.waitFor(`(() => {
      const entry = ${orbitEntry};
      return entry.path === '/echo/orbit' && entry.presentation === 'true' &&
        entry.level === 'root' && entry.visible && entry.spaces >= 2;
    })()`, 30_000);
    if (!orbitRootReady) {
      await page.shot("e2e-orbit-entry-failure");
      const state = await page.eval(orbitEntry);
      throw new Error(`Overview failed to open Orbit Root: ${JSON.stringify(state)} ${page.consoleErrors.join("\n")}`);
    }
    await page.eval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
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
    await verifyOrbitPath(page, "root-desktop");
    await page.shot("e2e-15a-orbit-root-desktop");

    const orbitRootCheck = await page.eval<{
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
      const hasNodes = document.querySelectorAll('[data-orbit-space-id]').length >= 2;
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
      orbitRootCheck.sidebarHidden &&
        orbitRootCheck.noStandaloneOrch &&
        orbitRootCheck.singleCornerMenu &&
        orbitRootCheck.hasOverviewFaceTab &&
        orbitRootCheck.noOrbitWordInUi &&
        orbitRootCheck.hasNodes &&
        orbitRootCheck.hasLayoutTrigger &&
        orbitRootCheck.hasComposer &&
        !orbitRootCheck.overflowX,
      `Orbit Root desktop check failed: ${JSON.stringify(orbitRootCheck)}`,
    );
    assert(await measureBoardTabs(page, "[data-orbit-faces]") === standardTabStyle,
      "Overview and standard board tabs use different styles");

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

    // Full browser reload on /echo/orbit MUST NEVER flash [data-orbit-empty-root] ("Echo is ready on...") while hydrating spaces.
    const reloadWatcherId = await page.addInitScript(`
      window.__echoEmptyFlashSeen = false;
      const checkEmptyFlash = () => {
        if (document.querySelector('[data-orbit-empty-root]')) {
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
        `document.querySelectorAll('[data-orbit-space-id]').length >= 2`,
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

    // Clicking the resting Orbit pill expands the EXACT same real T3 ChatView composer; Escape collapses back without leaving Orbit Root.
    await sampleComposerTransition(page, "orbit");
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
    await exerciseConversationToggle(page, "orbit");
    await page.eval(`document.querySelector('[data-orbit-composer] [contenteditable="true"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const orbitCollapsedBack = await page.waitFor(
      `document.querySelector('[data-orbit-composer]')?.getAttribute('data-echo-floating-composer-state') === 'collapsed'`,
      4_000,
    );
    assert(orbitCollapsedBack, "Pressing Escape on empty expanded Orbit composer did not collapse back to resting pill");

    const orbitImageSpace = `[data-orbit-space-id="${seeded.spaceId}"]`;
    await verifyOrbitImage(page, orbitImageSpace);
    assert(await page.eval(`(() => {
      const initials = document.querySelector('[data-orbit-space-id="${orbitSeed.space2Id}"] .ob-disc');
      return initials && getComputedStyle(initials).backgroundColor !== 'rgba(0, 0, 0, 0)';
    })()`), "Orbit initials lost their Space color");

    // 11b. Single click Loftline space label -> Focus zoom + persistent action pill & suggestion bar
    // (Clicking .ob-disc directly opens Space View per orbit-view.md!)
    const loftlineLabelBox = await page.eval<{ x: number; y: number; noIdleGroup: boolean } | null>(`(() => {
      const el = document.querySelector('[data-orbit-space-id="${seeded.spaceId}"] .ob-node-label');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const noIdleGroup = !document.querySelector('.ob-idle-bead, [data-orbit-cluster-id="g-idle"]');
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        noIdleGroup,
      };
    })()`);
    assert(loftlineLabelBox !== null, "Could not locate Loftline .ob-node-label on Orbit canvas");
    assert(loftlineLabelBox.noIdleGroup, "A removed synthetic Idle cluster is visible");
    await page.mouse("mousePressed", loftlineLabelBox.x, loftlineLabelBox.y, { button: "left", buttons: 1, clickCount: 1 });
    await page.mouse("mouseReleased", loftlineLabelBox.x, loftlineLabelBox.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleep(450);
    await page.shot("e2e-15b-orbit-focus");

    const focusCheck = await page.eval<{ focused: boolean; hasSug: boolean }>(`(() => ({
      focused: Boolean(document.querySelector('[data-orbit-space-id="${seeded.spaceId}"].is-focused')),
      hasSug: Boolean(document.querySelector('.ob-sug')),
    }))()`);
    assert(focusCheck.focused, `Clicking Loftline label did not focus it: ${JSON.stringify(focusCheck)}`);
    await verifyOrbitImage(page, orbitImageSpace + ".is-focused");
    await page.eval(`document.querySelector('[data-orbit-space-settings="${seeded.spaceId}"]')?.click()`);
    assert(await page.waitFor(`location.pathname === '/settings/spaces' &&
      new URLSearchParams(location.search).get('spaceId') === '${seeded.spaceId}' &&
      document.querySelector('[data-app-modal] [data-space-settings-id="${seeded.spaceId}"]') &&
      !document.querySelector('[data-app-sidebar]')`), "Focused Space settings opened the wrong context");
    await page.eval(`document.querySelector('[data-app-modal] header button[aria-label="Close"]').click()`);
    assert(await page.waitFor(`!document.querySelector('[data-app-modal]') &&
      document.querySelector('[data-orbit-space-id="${seeded.spaceId}"].is-focused')`),
      "Closing Space settings lost focus in Orbit");

    // Unfocus with Escape so we test drag-to-cluster cleanly
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(350);

    // 11c. Drag Kestrel onto Loftline to form a Cluster -> inline rename '#obName' appears -> rename to "Core"
    const dragPair = await page.eval<{
      from: { x: number; y: number };
      to: { x: number; y: number };
    } | null>(`(() => {
      const a = document.querySelector('[data-orbit-space-id="${orbitSeed.space2Id}"] .ob-disc')
        ?? document.querySelector('[data-orbit-space-id="${orbitSeed.space2Id}"]');
      const b = document.querySelector('[data-orbit-space-id="${seeded.spaceId}"] .ob-disc')
        ?? document.querySelector('[data-orbit-space-id="${seeded.spaceId}"]');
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
    await verifyOrbitPath(page, "cluster-zoom");
    await page.shot("e2e-15d-orbit-cluster-zoom");
    await page.eval(`document.querySelector('.ob-crumb button[aria-current="page"]').click()`);
    assert(await page.waitFor("document.querySelector('.ob-crumb form input:focus')"), "Group rename did not open");
    await verifyOrbitPath(page, "group rename");
    await page.eval("document.activeElement.blur()");
    assert(await page.waitFor("!document.querySelector('.ob-crumb form')"), "Group rename did not close");
    await verifyOrbitUtilities(page);

    // Return to Root via top-left Echo breadcrumb, then test Layout menu modes ("Needs you first", "In order", back to "Free")
    await page.eval(`document.querySelector('button[aria-label="Echo Overview"]')?.click()`);
    await page.waitFor(`Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="root"]'))`, 5_000);
    await sleep(300);
    await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
    const layoutMenuOpen = await page.waitFor(
      `['Needs you first', 'Arrange Spaces'].every((title) => document.querySelector('[data-orbit-layout-menu]')?.textContent?.includes(title))`,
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

    // 11e. Space View (/echo/orbit/spaces/$spaceId) + Goals tab & zero-jump Goal View
    await page.goto(`${baseUrl}/echo/orbit/spaces/${seeded.spaceId}`, 1300);
    const orbitSpaceReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-space-view]')) && Boolean(document.querySelector('#obList'))`,
      6_000,
    );
    assert(orbitSpaceReady, "Orbit Space View did not render");
    await sleep(500);
    await verifyOrbitPath(page, "space");
    await verifyOrbitImage(page, "[data-orbit-space-view]");
    assert(await page.eval(`document.querySelector('.ob-crumb-parent')?.innerText === "Core"`),
      "Missing parent group in Orbit Space path");
    await page.shot("e2e-15e-orbit-space");
    await page.resize(390, 844, true);
    await verifyOrbitPath(page, "grouped Space on phone");
    await page.shot("e2e-15e-orbit-space-phone");
    await page.resize(320, 720, true);
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`);
    assert(await page.waitFor("document.querySelector('[data-orbit-board-face]')"), "Missing Space board");
    await verifyOrbitPath(page, "grouped Space board on small phone");
    await verifyComposerDock(page, "Orbit Space Board on phone", true);
    await verifyBriefMenu(page, "[data-orbit-board-face]");
    await page.shot("e2e-15e-orbit-space-board-phone");
    assert(await page.eval(`(() => {
      const grid = document.querySelector('[data-orbit-board-face] [data-board-grid]');
      const brief = grid?.querySelector('h1')?.parentElement;
      const buttons = Array.from(brief?.querySelectorAll('button') ?? []);
      return buttons.length >= 2 && buttons.every(button => {
        const rect = button.getBoundingClientRect();
        return rect.width && rect.left >= 0 && rect.right <= innerWidth;
      });
    })()`), "Space board actions extend off the phone screen");
    await page.eval("document.querySelector('[data-orbit-collapsed-faces]').click()");
    assert(await page.waitFor(`document.querySelector('[role="menu"] [data-orbit-space-settings]') &&
      document.querySelector('[role="menu"] [data-orbit-fullscreen-btn]')`), "Compact board lost Space settings or fullscreen");
    await page.eval("document.querySelector('[data-orbit-collapsed-faces]').click()");
    assert(await page.waitFor("!document.querySelector('[role=menu]')"), "Compact toolbar did not close");
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`);
    assert(await page.waitFor("document.querySelector('[data-orbit-space-view]')"), "Space did not reopen");
    await page.resize(1440, 900, false);
    await waitForOrbitFocus(page, "space");

    // Verify Space View uses the exact same centered top .ob-hd hero as Root/Cluster, has no snoozed subtitle,
    // focuses the lead action mark on the left, and keeps right content cleanly below the hero.
    const spaceHeroCheck = await page.eval<{
      hasHero: boolean;
      centerDelta: number;
      sideGapBelowHero: number;
      hasSnoozedSub: boolean;
      focusedActionCount: number;
      actionsRingSw: number;
      actionsMarkSize: number;
    }>(`(() => {
      const hero = document.querySelector('[data-orbit-space-view] [data-orbit-headline]')?.getBoundingClientRect();
      const side = document.querySelector('[data-orbit-space-view] [data-orbit-space-side]')?.getBoundingClientRect();
      const subText = document.querySelector('[data-orbit-space-view] .ob-hd-sub')?.textContent ?? '';
      const focusedActionCount = document.querySelectorAll('[data-orbit-space-view] .ob-act-mark.is-focused').length;
      const seg = document.querySelector('[data-orbit-space-view] .ob-dial-seg');
      const mark = document.querySelector('[data-orbit-space-view] .ob-act-mark');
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
      spaceHeroCheck.hasHero &&
        spaceHeroCheck.centerDelta <= 4 &&
        spaceHeroCheck.sideGapBelowHero >= 24 &&
        !spaceHeroCheck.hasSnoozedSub &&
        spaceHeroCheck.focusedActionCount === 1,
      `Orbit Space hero/focus check failed: ${JSON.stringify(spaceHeroCheck)}`,
    );

    // Verify Actions tab does NOT leak "+ New goal" into its tab bar or panel, and Goals tab shows the contextual inline "+ New goal" row.
    const actionsTabNoNewGoal = await page.eval<boolean>(
      `!Array.from(document.querySelectorAll('[data-orbit-space-view] button')).some((b) => b.textContent?.includes('New goal'))`,
    );
    assert(actionsTabNoNewGoal, "Orbit Space Actions tab unexpectedly rendered a 'New goal' button");

    // Measure first goal ring geometry on Goals tab before entering Goal View
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-space-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.click()`);
    const goalsTabActive = await page.waitFor(
      `Array.from(document.querySelectorAll('[data-orbit-space-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.getAttribute('aria-selected') === 'true'`,
      3_000,
    );
    assert(goalsTabActive, "Goals tab did not activate in Orbit Space View");
    const goalsTabHasInlineNewGoal = await page.eval<boolean>(
      `Boolean(document.querySelector('[data-orbit-space-view] [role="tabpanel"] [data-orbit-new-goal]'))`,
    );
    assert(goalsTabHasInlineNewGoal, "Orbit Space Goals tab missing contextual inline 'New goal' row");
    await waitForOrbitFocus(page, "space");
    await page.shot("e2e-15e2-orbit-space-goals");
    const spaceRingMetrics = await page.eval<{ sw: number; d: string; tickCount: number; goalsMarkSize: number } | null>(`(() => {
      const seg = document.querySelector('[data-orbit-space-view] .ob-dial-seg');
      const mark = document.querySelector('[data-orbit-space-view] .ob-act-mark');
      if (!seg) return null;
      return {
        sw: Number(seg.getAttribute('stroke-width') ?? 0),
        d: seg.getAttribute('d') ?? '',
        tickCount: document.querySelectorAll('[data-orbit-space-view] .ob-tick-btn').length,
        goalsMarkSize: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
      };
    })()`);
    assert(
      Boolean(
        spaceRingMetrics &&
          spaceRingMetrics.sw > spaceHeroCheck.actionsRingSw + 2 &&
          spaceHeroCheck.actionsMarkSize > spaceRingMetrics.goalsMarkSize + 4,
      ),
      `Orbit Space Goals tab focal animation check failed: actions=${JSON.stringify(spaceHeroCheck)} goals=${JSON.stringify(spaceRingMetrics)}`,
    );

    // 11f. Goal View (/echo/orbit/spaces/$spaceId/goals/$goalId) + verify zero ring jump & ← Goals returns to Goals tab
    const preGoalClickDiag = await page.eval(`(() => ({
      pathname: location.pathname,
      activeTab: document.querySelector('[data-orbit-space-view] [role="tab"][aria-selected="true"]')?.textContent ?? null,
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
        hasSpaceView: Boolean(document.querySelector('[data-orbit-space-view]')),
        goalViewText: (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').slice(0, 400),
        bodyText: (document.body.innerText ?? '').slice(0, 400),
      }))()`);
      assert(
        false,
        `Orbit Goal View did not render goal checks: pre=${JSON.stringify(preGoalClickDiag)} post=${JSON.stringify(postGoalClickDiag)}`,
      );
    }
    await waitForOrbitFocus(page, "goal");
    const goalRingMetrics = await page.eval<{ sw: number; hasInlineAddCheck: boolean }>(`(() => {
      const seg = document.querySelector('[data-orbit-goal-view] .ob-dial-seg');
      return {
        sw: Number(seg?.getAttribute('stroke-width') ?? 0),
        hasInlineAddCheck: Boolean(document.querySelector('[data-orbit-goal-view] input[aria-label="Add a check"]')),
      };
    })()`);
    assert(
      !spaceRingMetrics || Math.abs(spaceRingMetrics.sw - goalRingMetrics.sw) < 1.5,
      `Goal ring thickness jumped between Space View (${spaceRingMetrics?.sw}) and Goal View (${goalRingMetrics.sw})`,
    );
    assert(goalRingMetrics.hasInlineAddCheck, "Orbit Goal View missing inline '+ Add a check' control");
    await verifyOrbitPath(page, "goal");
    await verifyComposerDock(page, "Orbit Goal");
    await verifyOrbitImage(page, "[data-orbit-goal-view]");
    await page.shot("e2e-15f-orbit-goal");
    // Clicking ← Goals returns to Space View on the Goals tab!
    await page.eval(`Array.from(document.querySelectorAll('[data-orbit-goal-view] button')).find((b) => b.textContent?.includes('Goals'))?.click()`);
    const returnedToGoalsTab = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-space-view] [role="tab"][aria-selected="true"]')?.textContent?.includes('Goals'))`,
      5_000,
    );
    assert(returnedToGoalsTab, "Clicking '← Goals' from Goal View did not return to Space View on the Goals tab");
    await sleep(200);

    // 11g. Action Stage (/echo/orbit/actions/$actionId) + Snooze Escape + Explain (no dead scrim!)
    await page.goto(`${baseUrl}/echo/orbit/actions/${orbitSpaceActionId}`, 1300);
    const orbitActionReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-action-stage]')) && (document.querySelector('[data-orbit-action-stage]')?.innerText ?? '').includes('Publish @loftline/viewport 2.4.0')`,
      6_000,
    );
    assert(orbitActionReady, "Orbit Action Stage did not render");
    await verifyComposerDock(page, "Orbit Action");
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
    await verifyOrbitPath(page, "action");
    await page.shot("e2e-15g-orbit-action");

    // 11h. Board Face Toggle inside Orbit ('W' key on Root)
    await page.goto(`${baseUrl}/echo/orbit`, 1200);
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`);
    const orbitBoardFaceReady = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-board-face] [data-board-grid]'))`,
      6_000,
    );
    assert(orbitBoardFaceReady, "Pressing 'W' in Orbit Root did not switch to embedded Board face");
    const boardFaceCheck = await page.eval<{ noDuplicateHeader: boolean; hasComposer: boolean }>(`(() => ({
      noDuplicateHeader: !document.querySelector('[data-orbit-board-face] [data-echo-overview-trigger]') &&
        document.querySelectorAll('button[aria-label="Settings and environments"]').length === 1,
      hasComposer: Boolean(document.querySelector('[data-orbit-composer]')),
    }))()`);
    assert(
      boardFaceCheck.noDuplicateHeader && boardFaceCheck.hasComposer,
      `Orbit Board Face check failed: ${JSON.stringify(boardFaceCheck)}`,
    );
    await sleep(350);
    await verifyOrbitPath(page, "board-face");
    assert(await measureBoardTabs(page, "[data-orbit-faces]") === standardTabStyle,
      "Embedded and standard board tabs use different styles");
    await verifyComposerDock(page, "Orbit Root Board", true);
    await verifyBriefMenu(page, "[data-orbit-board-face]");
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
    await verifyOrchestratorDetails(page, true);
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
    await verifyOrbitPath(page, "sheet");
    await page.shot("e2e-15i-orbit-sheet");
    await page.resize(320, 720, true);
    assert(await page.waitFor("matchMedia('(width: 320px)').matches && document.querySelector('[data-orbit-chat-back]')"), "Orbit conversation did not settle at 320px");
    await verifyOrbitPath(page, "conversation on small phone");
    await page.shot("e2e-15i-orbit-sheet-phone");
    await page.resize(1440, 900, false);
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
    await verifyOrbitPath(page, "tablet-portrait");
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
    await verifyOrbitPath(page, "phone");
    await page.shot("e2e-15l-orbit-phone");

    // 11m. Desktop Light Mode (1440x900)
    await page.resize(1440, 900, false);
    await page.setColorScheme("light");
    await sleep(450);
    await verifyOrbitPath(page, "light");
    await verifyOrbitImage(page, orbitImageSpace);
    await page.shot("e2e-15m-orbit-light");
    await page.setColorScheme("dark");
    await sleep(200);

    // 11n. Bidirectional 'V' toggle back to Dashboard (/echo) restores T3 sidebar cleanly
    await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }))`);
    const backToDashReady = await page.waitFor(
      `location.pathname === '/echo' && !document.querySelector('[data-orbit-presentation="true"]') &&
        document.querySelector('[data-app-sidebar] [data-space-switcher]')?.getBoundingClientRect().width > 0`,
      6_000,
    );
    assert(backToDashReady, "Pressing 'V' in Orbit did not return cleanly to Dashboard /echo and restore sidebar");

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions during Orbit E2E:\n${page.consoleErrors.join("\n")}`,
    );
    console.log("[e2e] PASS 11/11: Complete Orbit / Overview experience verified (Root, Focus, Drag-Cluster, Cluster Zoom, Layouts, Space, Goal, Action Stage, Board Face, Unboxed Open-Canvas Chat, Settings Backdrop, Portrait/Phone/Light, V toggle) with 0 console errors.");
    await verifyFixtureTurns(fixture, baseUrl, await page.cookies(baseUrl));
    console.log("\n[e2e] ALL 11 END-TO-END CHECKS PASSED!");
  } catch (error) {
    if (page) {
      await page.shot("e2e-failure").catch(() => undefined);
      if (page.consoleErrors.length) console.error(page.consoleErrors.slice(-5));
    }
    throw error;
  } finally {
    try {
      if (page) await page.close();
    } finally {
      try {
        await fixture.finish();
      } finally {
        await Fs.promises.rm(dataRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      }
    }
  }
}

await main();
