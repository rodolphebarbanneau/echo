/** Isolated browser setup and the clock shared by the story server and its pages. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import type {
  Browser,
  BrowserContext,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { createDemoClient } from "../offline/client.ts";
import { launchStoryFixture, type StoryFixture } from "../demo/story/fixture.ts";
import { STORY_SPAN } from "../demo/story/seed.ts";
import { seedAndPairDemo } from "../demo/workspace.ts";
import { offlineEnvironment } from "../offline/environment.ts";
import { findBrowserExecutable, loadPlaywright, offlineBrowserArgs } from "../shared/browser.ts";
import { getFreePort } from "../shared/server-process.ts";
import type { CaptureIds } from "./catalog.ts";

export const DEVICES = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2 },
  phone: { width: 390, height: 844, deviceScaleFactor: 3 },
} as const;
type Device = keyof typeof DEVICES;
export const APPEARANCE = { colorScheme: "dark", locale: "en-US", timeZone: "UTC" } as const;

export function launchCaptureBrowser(home: string) {
  return loadPlaywright().chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
    env: offlineEnvironment(Path.join(home, "browser")),
    args: offlineBrowserArgs,
  });
}

export async function newCapturePage(
  context: BrowserContext,
  fixture: StoryFixture,
  errors: string[],
) {
  context.on("request", (request) => fixture.browserRequest(request.url()));
  const page = await context.newPage();
  page.on("websocket", (socket) => fixture.browserRequest(socket.url()));
  page.on("pageerror", (error) => errors.push(error.name));
  return page;
}

/** The story opens on the first 8 March that is still ahead, so the same dates show on every run that year. */
function storyStart(): string {
  let year = new Date().getUTCFullYear();
  while (Date.UTC(year, 2, 8, 15) < Date.now() + 86_400_000) year++;
  return new Date(Date.UTC(year, 2, 8, 15)).toISOString();
}

// The page reads the same clock as the server. Only Date moves. Timers, animation
// frames and layout run on real time, so the application behaves as it always does.
function shiftDate(offset: number) {
  const Real = Date;
  const now = () => Real.now() + offset;
  function Shifted(this: unknown, ...args: unknown[]) {
    if (!new.target) return new Real(now()).toString();
    return Reflect.construct(Real, args.length ? args : [now()], new.target);
  }
  Object.setPrototypeOf(Shifted, Real);
  Shifted.prototype = Real.prototype;
  Shifted.now = now;
  Shifted.parse = Real.parse;
  Shifted.UTC = Real.UTC;
  (globalThis as { Date: unknown }).Date = Shifted;
}

/** Look up story IDs by name so a reused home works just like a fresh seed. */
async function identify(baseUrl: string, sessionCookie: string): Promise<CaptureIds> {
  const result = await createDemoClient(baseUrl, sessionCookie).rpc<{
    spaces: ReadonlyArray<{ id: string; name: string }>;
    goals: ReadonlyArray<{ id: string; title: string }>;
    actions: ReadonlyArray<{ id: string; ask: string }>;
  }>("echo.sync.snapshot");
  const find = <T extends { id: string }>(
    rows: ReadonlyArray<T>,
    label: (row: T) => string,
    text: string,
  ) => {
    const row = rows.find((entry) => label(entry).startsWith(text));
    if (!row) throw new Error("The story has no “" + text + "”. Capture a freshly seeded home.");
    return row.id;
  };
  return {
    spaces: {
      loftline: find(result.spaces, (row) => row.name, "Loftline"),
      kestrel: find(result.spaces, (row) => row.name, "Kestrel"),
    },
    goals: { release: find(result.goals, (row) => row.title, "Ship Loftline 2.4") },
    actions: {
      rollout: find(result.actions, (row) => row.ask, "Start the staged rollout"),
      settings: find(result.actions, (row) => row.ask, "Set up the production rollout"),
    },
  };
}

async function openStoryPages(
  browser: Browser,
  fixture: StoryFixture,
  baseUrl: string,
  browserLaunchUrl: string,
  offset: number,
) {
  const errors: string[] = [];
  const open = async (device: Device, source?: BrowserContext) => {
    const { width, height, deviceScaleFactor } = DEVICES[device];
    const context = await browser.newContext({
      baseURL: baseUrl,
      viewport: { width, height },
      deviceScaleFactor,
      colorScheme: APPEARANCE.colorScheme,
      locale: APPEARANCE.locale,
      timezoneId: APPEARANCE.timeZone,
      ...(device === "phone" ? { isMobile: true, hasTouch: true } : {}),
      ...(source ? { storageState: await source.storageState() } : {}),
    });
    await context.addInitScript(shiftDate, offset);
    const page = await newCapturePage(context, fixture, errors);
    page.setDefaultTimeout(20_000);
    return page;
  };

  const desktop = await open("desktop");
  // Playwright's navigation errors can include the pairing credential in the URL.
  await desktop.goto(browserLaunchUrl).catch(() => {
    throw new Error("Could not open the isolated browser session.");
  });
  await desktop.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  await desktop
    .locator("[data-app-sidebar], [data-orbit-canvas]")
    .first()
    .waitFor({ timeout: 60_000 });
  let phone: Page | undefined;
  const pageFor = async (device: Device) => {
    if (device === "desktop") return desktop;
    phone ??= await open("phone", desktop.context());
    return phone;
  };
  return { desktop, pageFor, errors };
}

interface StorySession {
  readonly ids: CaptureIds;
  readonly start: string;
  readonly browserVersion: string;
  readonly desktop: Page;
  readonly pageFor: (device: Device) => Promise<Page>;
  readonly errors: string[];
}

export async function withStorySession(
  home: string,
  run: (session: StorySession) => Promise<void>,
) {
  const state = Path.join(home, ".capture.json");
  const earlier = Fs.existsSync(state)
    ? (JSON.parse(Fs.readFileSync(state, "utf8")) as { start: string; resumeAt: string })
    : null;
  const start = earlier?.start ?? storyStart();
  // A reused home resumes after the last instant it has seen. Its clock never runs backwards.
  const bootAt = earlier?.resumeAt ?? start;
  const bootedAt = Date.now();
  const port = await getFreePort();
  console.log(
    "[capture] Preparing an isolated workspace. The story opens on " + start.slice(0, 10) + ".",
  );
  const fixture = launchStoryFixture(home, port, { clock: bootAt });
  const kill = () => fixture.child.kill();
  process.once("exit", kill);
  try {
    const { baseUrl, browserLaunchUrl, sessionCookie, story } = await seedAndPairDemo(
      fixture,
      home,
      port,
      { scenario: "story", clock: start },
    );
    // The server advances by the story phases only when it seeds a new workspace.
    const offset = Date.parse(bootAt) + (story ? STORY_SPAN : 0) - bootedAt;
    const saveClock = () => {
      const resumeAt = new Date(Date.now() + offset + 60_000).toISOString();
      Fs.writeFileSync(state, JSON.stringify({ start, resumeAt }));
    };
    saveClock();
    const ids = await identify(baseUrl, sessionCookie);
    const browser = await launchCaptureBrowser(home);
    try {
      const pages = await openStoryPages(browser, fixture, baseUrl, browserLaunchUrl, offset);
      await run({ ...pages, ids, start, browserVersion: browser.version() });
      await Promise.all(browser.contexts().map((context) => context.close()));
    } finally {
      await browser.close().catch(() => undefined);
      saveClock();
    }
    await fixture.finish();
  } catch (error) {
    // The isolation report can hide the original startup failure.
    await fixture.stop();
    throw error;
  } finally {
    process.off("exit", kill);
  }
}
