/** A disposable headless browser driven over the Chrome DevTools Protocol, without a driver library. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";
import { findBrowserExecutable, offlineBrowserArgs } from "../../scripts/shared/browser.ts";
import { sleep } from "./support.ts";

const SHOTS_DIR = Process.env.ECHO_E2E_SHOTS_DIR || null;

export interface CdpPage {
  readonly cookies: (origin: string) => Promise<string>;
  readonly consoleErrors: Array<string>;
  readonly addInitScript: (source: string) => Promise<string>;
  readonly removeInitScript: (identifier: string) => Promise<void>;
  readonly insertText: (text: string) => Promise<void>;
  readonly pressEscape: () => Promise<void>;
  readonly pressLetter: (letter: string) => Promise<void>;
  readonly goto: (url: string, waitMs?: number) => Promise<void>;
  readonly eval: <T = unknown>(expression: string) => Promise<T>;
  readonly waitFor: (expression: string, timeoutMs?: number) => Promise<boolean>;
  readonly mouse: (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    x: number,
    y: number,
    options?: {
      readonly button?: "left" | "none";
      readonly buttons?: number;
      readonly clickCount?: number;
    },
  ) => Promise<void>;
  readonly resize: (width: number, height: number, mobile?: boolean) => Promise<void>;
  readonly setColorScheme: (scheme: "dark" | "light") => Promise<void>;
  readonly shot: (name: string) => Promise<void>;
  readonly close: () => Promise<void>;
}

export async function openBrowser(
  browserRequest: (url: string) => void,
  width = 1440,
  height = 900,
): Promise<CdpPage> {
  const executable = findBrowserExecutable();
  const profile = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-browser-"));
  let proc: ReturnType<typeof spawn> | undefined;
  const cleanup = async () => {
    proc?.kill();
    await Fs.promises.rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 12,
      retryDelay: 200,
    });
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
      const details = (
        data.params as {
          exceptionDetails?: { text?: string; exception?: { description?: string } };
        }
      )?.exceptionDetails;
      consoleErrors.push(
        `EXCEPTION: ${details?.exception?.description ?? details?.text ?? "unknown"}`,
      );
    }
    if (data.method === "Runtime.consoleAPICalled") {
      const params = data.params as {
        type?: string;
        args?: Array<{ value?: unknown; description?: string }>;
      };
      if (params.type === "error") {
        const text = (params.args ?? [])
          .map((a) => String(a.value ?? a.description ?? ""))
          .join(" ");
        consoleErrors.push(`CONSOLE_ERROR: ${text}`);
      }
    }
    const id = data.id as number | undefined;
    if (id !== undefined && pending.has(id)) {
      const handler = pending.get(id)!;
      pending.delete(id);
      handler(data);
    }
  });

  const send = (
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> =>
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
          reject(
            new Error(`CDP ${method}: ${(reply.error as { message?: string }).message ?? "error"}`),
          );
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

  const pressKey = async (key: string, code: string, windowsVirtualKeyCode: number) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode });
    }
  };

  const page: CdpPage = {
    async cookies(origin) {
      const { cookies } = await send("Network.getCookies", { urls: [origin] });
      return (cookies as Array<{ name: string; value: string }>)
        .map(({ name, value }) => name + "=" + value)
        .join("; ");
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
    pressEscape: () => pressKey("Escape", "Escape", 27),
    async pressLetter(letter) {
      if (!/^[a-z]$/i.test(letter)) throw new Error("Expected one keyboard letter");
      const upper = letter.toUpperCase();
      await pressKey(letter.toLowerCase(), "Key" + upper, upper.charCodeAt(0));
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
        throw new Error(
          res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "Eval error",
        );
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
