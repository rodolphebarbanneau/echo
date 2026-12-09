/**
 * Generates high-resolution Echo desktop app icons from `mockup/brand/echo-app-icon.svg`:
 *  - overlay/branding/desktop-macos-1024.png     (1024x1024 macOS HIG optical-inset icon)
 *  - overlay/branding/desktop-universal-1024.png (1024x1024 Linux/universal icon)
 *  - overlay/branding/desktop-windows.ico        (multi-size 16/24/32/48/64/128/256 Windows ICO)
 *
 * Uses headless Chromium/Edge over CDP (zero extra native dependencies).
 */
import { spawn } from "node:child_process";
import * as Fs from "node:fs";
import * as Net from "node:net";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const SOURCE_SVG_PATH = Path.join(REPO_ROOT, "mockup", "brand", "echo-app-icon.svg");
const BRANDING_DIR = Path.join(REPO_ROOT, "overlay", "branding");

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
          [env["ProgramFiles(x86)"], "Google/Chrome/Application/chrome.exe"],
          [env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"],
        ]
          .filter(([root]) => Boolean(root))
          .map(([root, rel]) => Path.join(root!, rel!))
      : Process.platform === "darwin"
        ? [mac("Google Chrome"), mac("Chromium"), mac("Microsoft Edge")]
        : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];

  for (const candidate of candidates) {
    if (Fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Could not find a Chromium/Edge browser binary to rasterize desktop icons.");
}

function packPngsIntoIco(frames: ReadonlyArray<{ readonly size: number; readonly png: Buffer }>): Buffer {
  const headerSize = 6;
  const dirEntrySize = 16;
  const dirBytes = headerSize + dirEntrySize * frames.length;
  let offset = dirBytes;
  const chunks: Array<Buffer> = [];

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (icon)
  header.writeUInt16LE(frames.length, 4);
  chunks.push(header);

  for (const frame of frames) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0); // width (0 = 256)
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1); // height (0 = 256)
    entry.writeUInt8(0, 2); // color palette count
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(frame.png.length, 8); // image bytes length
    entry.writeUInt32LE(offset, 12); // image data offset
    chunks.push(entry);
    offset += frame.png.length;
  }

  for (const frame of frames) {
    chunks.push(frame.png);
  }
  return Buffer.concat(chunks);
}

async function main(): Promise<void> {
  const svgRaw = Fs.readFileSync(SOURCE_SVG_PATH, "utf8").trim();
  const browserPath = findBrowserExecutable();
  const debugPort = await getFreePort();
  const userDataDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-icon-gen-"));

  const proc = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let ws: WebSocket | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve, reject) => {
      if (!ws) return reject(new Error("WebSocket not connected"));
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  try {
    let wsUrl: string | null = null;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (res.ok) {
          const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
          const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry
      }
      await sleep(100);
    }
    if (!wsUrl) throw new Error("Timed out waiting for headless browser CDP endpoint");

    ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws!.addEventListener("open", () => resolve(), { once: true });
      ws!.addEventListener("error", () => reject(new Error("CDP WebSocket error")), { once: true });
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message ?? "CDP error"));
        else resolve(msg.result);
      }
    });

    await send("Page.enable");
    await send("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });

    const renderIconPng = async (
      canvasSize: number,
      insetPx: number,
      dropShadow: boolean,
    ): Promise<Buffer> => {
      await send("Emulation.setDeviceMetricsOverride", {
        width: canvasSize,
        height: canvasSize,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const innerSize = canvasSize - insetPx * 2;
      const html = `<!doctype html>
<html>
<head><style>
  html, body {
    margin: 0; padding: 0;
    width: ${canvasSize}px; height: ${canvasSize}px;
    background: transparent;
    display: flex; align-items: center; justify-content: center;
    overflow: hidden;
  }
  .wrap {
    width: ${innerSize}px; height: ${innerSize}px;
    display: flex; align-items: center; justify-content: center;
    ${dropShadow ? "filter: drop-shadow(0 18px 26px rgba(0, 0, 0, 0.36));" : ""}
  }
  .wrap svg { width: 100%; height: 100%; display: block; }
</style></head>
<body><div class="wrap">${svgRaw}</div></body>
</html>`;
      const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
      await send("Page.navigate", { url: dataUrl });
      await sleep(120);
      const shot = (await send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        clip: { x: 0, y: 0, width: canvasSize, height: canvasSize, scale: 1 },
      })) as { data: string };
      return Buffer.from(shot.data, "base64");
    };

    Fs.mkdirSync(BRANDING_DIR, { recursive: true });

    // 1. macOS 1024x1024 (Apple HIG 824x824 squircle optical inset inside 1024x1024)
    const macPng = await renderIconPng(1024, 100, true);
    Fs.writeFileSync(Path.join(BRANDING_DIR, "desktop-macos-1024.png"), macPng);
    console.log(`[icons] Wrote overlay/branding/desktop-macos-1024.png (${macPng.length} bytes)`);

    // 2. Linux/Universal 1024x1024 (clean 40px inset)
    const linuxPng = await renderIconPng(1024, 40, false);
    Fs.writeFileSync(Path.join(BRANDING_DIR, "desktop-universal-1024.png"), linuxPng);
    console.log(
      `[icons] Wrote overlay/branding/desktop-universal-1024.png (${linuxPng.length} bytes)`,
    );

    // 3. Multi-size Windows ICO (16..256px)
    const icoFrames: Array<{ readonly size: number; readonly png: Buffer }> = [];
    for (const size of ICO_SIZES) {
      const inset = size >= 64 ? Math.round(size * 0.04) : 0;
      const png = await renderIconPng(size, inset, false);
      icoFrames.push({ size, png });
    }
    const icoBuf = packPngsIntoIco(icoFrames);
    Fs.writeFileSync(Path.join(BRANDING_DIR, "desktop-windows.ico"), icoBuf);
    console.log(
      `[icons] Wrote overlay/branding/desktop-windows.ico (${icoBuf.length} bytes, sizes=${ICO_SIZES.join(",")})`,
    );
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await sleep(150);
    Fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

await main();
