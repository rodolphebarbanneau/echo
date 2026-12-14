/** Product screenshots, optional PNGs and the ordered site manifest. */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type { Page } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { STORY, STORY_SPAN } from "../demo/story/seed.ts";
import { REPO_ROOT } from "../shared/paths.ts";
import { CAPTURES, type Capture } from "./catalog.ts";
import { inspect, readSafeFrame } from "./checks.ts";
import { createEncoder, echoVersion, SCREENSHOTS_DIR, WEBP, type Frame } from "./images.ts";
import { APPEARANCE, DEVICES } from "./session.ts";

type ProductEntry = Frame["entry"] & {
  viewport: (typeof DEVICES)[keyof typeof DEVICES];
  region?: string;
  route: string;
  alt: string;
  caption: string;
};

// Include only known route parameters, never workspace IDs, arbitrary queries or pairing fragments.
export function manifestRoute(url: URL) {
  const path = url.pathname.replace(
    /[a-z]+_[0-9a-f]{8}-[0-9a-f-]{27}/gu,
    (id) => ":" + id.split("_", 1)[0],
  );
  const query: string[] = [];
  if (url.searchParams.has("spaceId")) query.push("spaceId=:space");
  if (url.searchParams.has("workspaceId")) query.push("workspaceId=:workspace");
  return query.length ? path + "?" + query.join("&") : path;
}

/** Keep all pixels in memory until the view passes inspection on both sides of the screenshot. */
export async function checkedScreenshot(page: Page, capture: Capture, home: string) {
  await inspect(page, capture, home);
  const viewport = DEVICES[capture.device ?? "desktop"];
  const region = capture.clip ? await page.locator(capture.clip).first().boundingBox() : null;
  if (capture.clip) assert(region, capture.name + " has no " + capture.clip + " to capture.");
  const png = await page.screenshot({
    type: "png",
    scale: "device",
    ...(region ? { clip: region } : {}),
  });
  await inspect(page, capture, home);
  const size = {
    width: Math.round((region?.width ?? viewport.width) * viewport.deviceScaleFactor),
    height: Math.round((region?.height ?? viewport.height) * viewport.deviceScaleFactor),
  };
  return { png, size, viewport };
}

export async function saveDiagnostic(page: Page, capture: Capture, home: string, pngDir: string) {
  await readSafeFrame(page, capture, home);
  const png = await page.screenshot({ type: "png" });
  await readSafeFrame(page, capture, home);
  Fs.writeFileSync(Path.join(pngDir, capture.name + ".failed.png"), png);
}

export function prepareOutput(out: string, pngDir: string | null, partial: boolean) {
  const encode = createEncoder();
  const manifestPath = Path.join(out, "manifest.json");
  const entries = new Map<string, ProductEntry>();
  if (partial && Fs.existsSync(manifestPath)) {
    const previous = JSON.parse(Fs.readFileSync(manifestPath, "utf8")) as {
      captures: ProductEntry[];
    };
    for (const entry of previous.captures) entries.set(entry.name, entry);
  }
  Fs.mkdirSync(out, { recursive: true });
  if (pngDir) Fs.mkdirSync(pngDir, { recursive: true });

  const save = async (
    capture: Capture,
    url: URL,
    { png, size, viewport }: Awaited<ReturnType<typeof checkedScreenshot>>,
  ) => {
    const { data, entry } = await encode(capture.name, png, size);
    const { name, file, width, height, bytes, sha256 } = entry;
    Fs.writeFileSync(Path.join(out, file), data);
    if (name === "orbit" && out === SCREENSHOTS_DIR) {
      Fs.writeFileSync(Path.join(REPO_ROOT, "assets", "readme-banner.png"), png);
    }
    if (pngDir) Fs.writeFileSync(Path.join(pngDir, name + ".png"), png);
    entries.set(name, {
      name,
      file,
      width,
      height,
      viewport,
      ...(capture.clip ? { region: capture.clip } : {}),
      route: manifestRoute(url),
      alt: capture.alt,
      caption: capture.caption,
      bytes,
      sha256,
    });
    console.log(`[capture] ${file.padEnd(20)}${width}x${height}  ${Math.round(bytes / 1024)} kB`);
  };

  const writeManifest = (start: string, browser: string) => {
    const order = CAPTURES.map((capture) => capture.name);
    const manifest = {
      generator: "scripts/capture/cli.ts",
      command: "npm run capture",
      scenario: STORY.id,
      workspace: STORY.workspace,
      provider: "simulated",
      storyDate: new Date(Date.parse(start) + STORY_SPAN).toISOString().slice(0, 10),
      appearance: APPEARANCE,
      format: { type: "webp", ...WEBP },
      versions: { echo: echoVersion(), node: process.versions.node, browser },
      captures: [...entries.values()].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)),
    };
    Fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  };
  return { save, writeManifest };
}
