/**
 * Captures the product screenshots used by the site.
 *
 *   node scripts/capture.ts
 *
 * Each run prepares a disposable home, plays the Loftline 2.4 release story in the
 * offline fixture, opens the real application in a real browser, and walks to each
 * view through its routes and controls. Nothing is drawn or edited afterwards. A
 * capture is written only after its view has settled and passed the checks below.
 *
 * Options
 *   --out <dir>      Where the WebP files and manifest.json go. Default site/public/screenshots.
 *   --only a,b       Capture only these names. The manifest keeps its other entries.
 *   --home <dir>     Reuse a home from an earlier run instead of seeding a new one.
 *   --keep           Keep the home afterwards and print its path.
 *   --png <dir>      Also write the lossless PNG of every capture to this directory.
 *   --rehearse       Exercise a paused scheduled task after the screenshots.
 *   --list           Print the capture names and stop.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { seedAndPairDemo } from "./demo.ts";
import { launchStoryFixture } from "./demo/story-fixture.ts";
import { STORY, STORY_SPAN } from "./demo/story.ts";
import { CLARIFICATIONS, CONVERSATION, WORKERS } from "./demo/story-script.ts";
import { offlineEnvironment } from "./offline-environment.ts";
import { getFreePort } from "./server-process.ts";
import { findBrowserExecutable, offlineBrowserArgs } from "./test-browser.ts";
import type {
  Browser,
  BrowserContext,
  Page,
} from "../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

const repo = Path.resolve(import.meta.dirname, "..");
const { chromium } = createRequire(
  new URL("../.build/t3code/apps/desktop/package.json", import.meta.url),
)("playwright-core");

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2 } as const;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3 } as const;
const WEBP = { quality: 90, effort: 6 } as const;

interface Ids {
  readonly spaces: Readonly<Record<string, string>>;
  readonly goals: Readonly<Record<string, string>>;
  readonly actions: Readonly<Record<string, string>>;
}

interface Capture {
  readonly name: string;
  /** Describes the image for someone who cannot see it. */
  readonly alt: string;
  /** One sentence for the page that shows it. */
  readonly caption: string;
  readonly device?: "phone";
  /** Text that must be on screen, which proves the view shows the story and not an empty state. */
  readonly shows: ReadonlyArray<string>;
  /** Limits the image to one region of the page. */
  readonly clip?: string;
  /** The view states this machine's own loopback address, which names no network and no person. */
  readonly loopback?: true;
  readonly open: (page: Page, ids: Ids) => Promise<void>;
}

const visit = (page: Page, path: string) => page.goto(path, { waitUntil: "domcontentloaded" });
const seen = (page: Page, text: string) => page.getByText(text, { exact: false }).first().waitFor();
// What the story's participants say is written once, in story-script.ts. The captures
// wait for those same words, so a change to the story cannot leave a stale check here.
const opening = (text: string) => text.split("\n", 1)[0]!;
const SAID = {
  risk: CONVERSATION.loftlineRisk.ask,
  riskAnswer: opening(CONVERSATION.loftlineRisk.reply),
  rollback: CLARIFICATIONS.rollbackSessions.ask,
  rollbackAnswer: CLARIFICATIONS.rollbackSessions.reply.split(". ", 1)[0] + ".",
  benchmark: WORKERS.benchmark.title,
  benchmarkResult: opening(WORKERS.benchmark.reply),
} as const;
const top = (page: Page) =>
  page
    .locator('[data-action-scroll] [data-slot="scroll-area-viewport"]')
    .first()
    .evaluate((node) => node.scrollTo({ top: 0 }));

const CAPTURES: ReadonlyArray<Capture> = [
  {
    name: "orbit",
    alt: "Echo's Orbit view. Six Spaces sit on a dark canvas, each ringed by the progress of its Goals, with the decisions that wait on the person orbiting the Space they belong to.",
    caption: "Orbit shows every Space at once and puts what waits on you first.",
    shows: ["Loftline", "Kestrel", "Atlas API", "Northstar", "Harbor Docs"],
    open: async (page) => {
      await visit(page, "/echo/orbit");
      await page.locator("[data-orbit-canvas]").waitFor();
    },
  },
  {
    name: "space",
    alt: "The Loftline Space in Orbit, with its two Goals, their checks and the three decisions that wait on the person.",
    caption: "Open a Space to see its Goals, the checks behind them and what is blocking each one.",
    shows: ["Loftline", "Ship Loftline 2.4 with the new renderer"],
    open: async (page, ids) => {
      await visit(page, "/echo/orbit/spaces/" + ids.spaces.loftline);
      await page.locator("[data-orbit-space-view]").waitFor();
    },
  },
  {
    name: "board",
    alt: "The Root Board, a grid of widgets that summarises pending Actions, Goals and recent activity across all Spaces.",
    caption: "The Root Board gathers every Space into one page of widgets.",
    shows: ["Loftline"],
    open: async (page) => {
      await visit(page, "/echo");
      await page.locator("[data-board-grid]").waitFor();
    },
  },
  {
    name: "space-board",
    alt: "The Loftline Space Board with the Space's pending Actions, Goals and workers.",
    caption: "Each Space has its own Board, scoped to that Space's work.",
    shows: ["Loftline", "Start the staged rollout of Loftline 2.4?"],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline);
      await page.locator("[data-board-grid]").waitFor();
    },
  },
  {
    name: "goal",
    alt: "The Goal “Ship Loftline 2.4 with the new renderer” with four checks. Two are met with their proof, one waits on an approval and one is open.",
    caption: "A Goal is done when its checks are met, and every check shows its proof.",
    shows: [
      "Ship Loftline 2.4 with the new renderer",
      "Mean frame time stays under 12 ms on the studio scene",
    ],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/goals/" + ids.goals.release);
      await seen(page, "Staged rollout approved");
    },
  },
  {
    name: "approval",
    alt: "An approval Action asking whether to start the staged rollout of Loftline 2.4, with a benchmark table comparing versions 2.3 and 2.4 as evidence.",
    caption: "An approval arrives with the evidence behind it and a recommended answer.",
    shows: ["Start the staged rollout of Loftline 2.4?", "Renderer benchmark, studio scene"],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      await seen(page, "Renderer benchmark, studio scene");
      await top(page);
    },
  },
  {
    name: "questions",
    alt: "A multi-step Action for the Kestrel Space. The first of three questions asks what share of production traffic Loftline 2.4 should take first.",
    caption: "When a decision has several parts, Echo asks them one step at a time.",
    shows: [
      "Set up the production rollout for Loftline 2.4",
      "What share of production traffic should 2.4 take first?",
    ],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.settings);
      await seen(page, "What share of production traffic should 2.4 take first?");
    },
  },
  {
    name: "ask-first",
    alt: "The rollout approval with an Ask first exchange. The person asked what happens to people who are editing during a rollback, and Echo answered before any decision was made.",
    caption: "Ask first lets you question an Action without answering it.",
    shows: [SAID.rollback, SAID.rollbackAnswer],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      const answer = page.getByText(SAID.rollbackAnswer, { exact: false }).first();
      await answer.waitFor();
      await answer.scrollIntoViewIfNeeded();
    },
  },
  {
    name: "orchestrator",
    alt: "A conversation with the Loftline Orchestrator about the riskiest part of shipping 2.4, beside a panel listing the Space's workers, Actions and Goals.",
    caption:
      "Every Space has an Orchestrator you can talk to. It knows the Space's Goals, workers and open decisions.",
    shows: [SAID.risk, SAID.riskAnswer],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/orchestrator");
      await page.locator("[data-echo-orchestrator-chat]").waitFor();
      await seen(page, SAID.riskAnswer);
    },
  },
  {
    name: "activity",
    alt: "The activity panel of the Loftline Orchestrator, listing what workers and the Orchestrator did, newest first.",
    caption: "Activity records what Echo and its workers did while you were away.",
    shows: ["Activity"],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/orchestrator");
      await page.locator("[data-echo-orchestrator-chat]").waitFor();
      await seen(page, SAID.riskAnswer);
      await page
        .getByRole("button", { name: /^Activity/u })
        .first()
        .click();
    },
  },
  {
    name: "worker",
    alt: "The thread of a worker that benchmarked the 2.4 renderer, ending in a table of frame times for versions 2.3 and 2.4.",
    caption: "Workers are ordinary threads. Open one to read exactly what it did.",
    shows: [SAID.benchmarkResult],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/orchestrator");
      await page.locator("[data-echo-orchestrator-chat]").waitFor();
      await page
        .getByRole("button", { name: /^Workers/u })
        .first()
        .click();
      await page.getByText(SAID.benchmark, { exact: false }).first().click();
      await seen(page, SAID.benchmarkResult);
    },
  },
  {
    name: "edit-board",
    alt: "The Root Board in edit mode. Each widget shows handles to move, resize or remove it.",
    caption: "Boards are yours to arrange. Move, resize and add widgets in edit mode.",
    shows: ["Done"],
    open: async (page) => {
      await visit(page, "/echo");
      await page.locator("[data-board-grid]").waitFor();
      await page.getByRole("button", { name: "Edit the board" }).first().click();
    },
  },
  {
    name: "widget-studio",
    alt: "Widget Studio showing the custom “Release readiness” widget. Its preview counts the checks met and draws one progress bar for each Goal that gates the release.",
    caption: "Widget Studio is where a custom widget is described, built and previewed.",
    shows: ["Release readiness", "Checks met", "Declared capabilities"],
    open: async (page) => {
      await visit(page, "/settings/widgets/release-readiness");
      await seen(page, "Checks met");
      await seen(page, "Declared capabilities");
    },
  },
  {
    name: "environments",
    alt: "The Environments settings page showing the machine this workspace runs on.",
    caption: "Environments lists the machines Echo can run work on.",
    shows: ["Studio workstation"],
    open: async (page) => {
      await visit(page, "/settings/connections");
      await seen(page, "Studio workstation");
    },
  },
  {
    name: "settings",
    alt: "Automation, approval and review controls in the Loftline Space settings.",
    caption: "Each Space carries its own automation policy and learned preferences.",
    shows: ["Automation & approvals", "Always requires approval", "Review"],
    open: async (page, ids) => {
      await visit(page, "/settings/spaces?spaceId=" + ids.spaces.loftline);
      const automation = page
        .locator('[data-space-settings-id="' + ids.spaces.loftline + '"]')
        .getByText("Automation & approvals", { exact: true });
      // The heading goes to the top of the settings pane with a little room above it.
      await automation.evaluate((node) => {
        node.scrollIntoView({ block: "start", behavior: "instant" });
        for (let pane = node.parentElement; pane; pane = pane.parentElement) {
          if (pane.scrollHeight <= pane.clientHeight + 1) continue;
          if (!/auto|scroll/u.test(getComputedStyle(pane).overflowY)) continue;
          pane.scrollBy({ top: -28, behavior: "instant" });
          break;
        }
      });
    },
  },
  {
    name: "workspace",
    alt: "The settings of the Northlight workspace, with its name, the machine that hosts it and the devices that may reach it.",
    caption: "A workspace holds a studio's Spaces, Boards and devices.",
    shows: ["Northlight", "Studio workstation", "Workspace devices"],
    open: async (page) => {
      await visit(page, "/settings/workspaces");
      await page.getByText("Northlight", { exact: true }).first().click();
      await seen(page, "Workspace identity");
    },
  },
  {
    name: "sharing",
    alt: "Sharing and access for the Studio workstation. Network access is off, and one invited device, the Studio tablet, can reach the Northlight workspace.",
    caption:
      "Sharing & access shows which devices can reach a workspace and lets you revoke any of them.",
    shows: ["Sharing & access", "Workspace devices", "Studio tablet"],
    loopback: true,
    open: async (page) => {
      await visit(page, "/settings/access");
      await seen(page, "Studio tablet");
    },
  },
  {
    name: "sidebar",
    alt: "Echo's sidebar scoped to the Loftline Space, listing its pending Actions and its Goals with their progress.",
    caption: "The sidebar keeps a Space's pending Actions and Goals one click away.",
    shows: ["Pending actions", "Start the staged rollout of Loftline"],
    clip: "[data-app-sidebar]",
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline);
      await page.locator("[data-app-sidebar] [data-sidebar-row^='action:']").first().waitFor();
    },
  },
  {
    name: "mobile",
    alt: "The rollout approval on a phone, with the question, Echo's recommendation and the answers within reach of a thumb.",
    caption: "Decisions fit on a phone, so an approval does not have to wait for a desk.",
    device: "phone",
    shows: ["Start the staged rollout of Loftline 2.4?"],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      await seen(page, "Start the staged rollout of Loftline 2.4?");
      await top(page).catch(() => undefined);
    },
  },
];

interface Options {
  readonly out: string;
  readonly only: ReadonlySet<string> | null;
  readonly home: string | null;
  readonly keep: boolean;
  readonly png: string | null;
  readonly list: boolean;
  readonly rehearse: boolean;
}

function parse(argv: ReadonlyArray<string>): Options {
  let out = Path.join(repo, "site", "public", "screenshots");
  let only: Set<string> | null = null;
  let home: string | null = null;
  let keep = false;
  let png: string | null = null;
  let list = false;
  let rehearse = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (!next) throw new Error(arg + " needs a value.");
      return next;
    };
    if (arg === "--out") out = Path.resolve(value());
    else if (arg === "--only")
      only = new Set(
        value()
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean),
      );
    else if (arg === "--home") home = Path.resolve(value());
    else if (arg === "--png") png = Path.resolve(value());
    else if (arg === "--keep") keep = true;
    else if (arg === "--rehearse") rehearse = true;
    else if (arg === "--list") list = true;
    else throw new Error("Unknown option " + arg + ".");
  }
  for (const name of only ?? []) {
    if (!CAPTURES.some((capture) => capture.name === name))
      throw new Error("Unknown capture " + name + ".");
  }
  return { out, only, home, keep, png, list, rehearse };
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

/** Waits until fonts are loaded, nothing reports that it is loading and the layout has stopped moving. */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // A progress bar with a value is a measurement. One without a value is a spinner.
  await page.waitForFunction(
    () => {
      // Settings dialogs can cover a still-mounted background route. Inspect the active surface.
      const root =
        document.querySelector<HTMLElement>('[role="dialog"]:not([inert])') ?? document.body;
      const indicators = root.querySelectorAll(
        '[aria-busy="true"], [data-slot="skeleton"], [data-loading="true"], [role="progressbar"]:not([aria-valuenow])',
      );
      return (
        ![...indicators].some((node) => {
          if (
            node.closest("[inert]") ||
            !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
          )
            return false;
          const box = node.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.right > 0 &&
            box.bottom > 0 &&
            box.left < innerWidth &&
            box.top < innerHeight
          );
        }) && !/\bLoading\b/u.test(root.innerText)
      );
    },
    undefined,
    { timeout: 20_000 },
  );
  // Entrance transitions end on their own. Looping ones, such as a live indicator, are part of the view.
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (animation) =>
              animation.playState !== "running" ||
              animation.effect?.getComputedTiming().iterations === Infinity,
          ),
      undefined,
      { timeout: 8_000 },
    )
    .catch(() => undefined);
  let previous = "";
  for (let attempt = 0; attempt < 12; attempt++) {
    const layout = await page.evaluate(
      () =>
        [
          ...document.querySelectorAll(
            "main, [data-app-sidebar], [role='dialog'], h1, h2, [data-board-grid] > *",
          ),
        ]
          .map((node) => {
            const box = node.getBoundingClientRect();
            return [box.x, box.y, box.width, box.height].map(Math.round).join(",");
          })
          .join(";") +
        "|" +
        document.body.innerText.length,
    );
    if (layout === previous) return;
    previous = layout;
    await page.waitForTimeout(350);
  }
  throw new Error("The layout did not settle.");
}

/** Refuses a view that would publish something private, unfinished or broken. */
async function inspect(page: Page, capture: Capture, home: string) {
  const text = await page.evaluate(() => document.body.innerText);
  // Settings also renders project folders far above the scrolled viewport. Inspect
  // every text range that can reach the frame, including labels, input values and
  // partially clipped lines. Never redact or rewrite anything in the captured UI.
  const rendered = await page.evaluate(() => {
    const visible: string[] = [];
    const intersects = (rect: DOMRect, element: Element | null) => {
      let left = Math.max(0, rect.left);
      let top = Math.max(0, rect.top);
      let right = Math.min(innerWidth, rect.right);
      let bottom = Math.min(innerHeight, rect.bottom);
      // A scrolled-out item can still have window-relative coordinates inside
      // the page. Intersect each enclosing scrollport, separately on each axis.
      for (let parent = element; parent; parent = parent.parentElement) {
        if (right <= left || bottom <= top) return false;
        const style = getComputedStyle(parent);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const box = parent.getBoundingClientRect();
        if (style.overflowX !== "visible") {
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        if (style.overflowY !== "visible") {
          top = Math.max(top, box.top);
          bottom = Math.min(bottom, box.bottom);
        }
      }
      return right > left && bottom > top;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      if (intersects(range.getBoundingClientRect(), node.parentElement))
        visible.push(node.textContent);
    }
    for (const input of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input,textarea",
    )) {
      if (intersects(input.getBoundingClientRect(), input.parentElement))
        visible.push(input.value, input.placeholder);
    }
    return visible.join("\n");
  });
  const user = Os.userInfo().username;
  // Loopback is the same address on every machine. Any other private range is refused.
  const shown = capture.loopback
    ? rendered.replace(/\b127\.0\.0\.1(?::\d{2,5})?\b/gu, "loopback")
    : rendered;
  const forbidden: ReadonlyArray<readonly [string, RegExp | string]> = [
    // The story runs on its own clock. Today's real date means some part ignored it.
    ["the real date instead of the story's", new Date().toISOString().slice(0, 10)],
    ["the operating system user name", user],
    ["the computer name", Os.hostname()],
    [
      "a private network address",
      /\b(?:10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b|\b(?:fe[89ab][\da-f]|f[cd][\da-f]{2}):[\da-f:]+/iu,
    ],
    ["a home directory", Os.homedir()],
    ["the capture's own directory", home],
    ["a filesystem path", /(?:[A-Za-z]:\\|\/(?:Users|home)\/)[^\s]*/u],
    ["a pairing link or token", /\/pair#|token=|pairing code/iu],
    ["a test fixture label", /Fixture answer|Offline fixture|echo-offline/u],
    ["an engine recovery prompt", /How should Echo continue|Resume coordination/u],
    ["an error message", /Something went wrong|Unexpected error|Failed to load|failed to start/iu],
    ["a loading state", /\bLoading\b|Reconnecting|Connecting…/u],
  ];
  for (const [what, pattern] of forbidden) {
    const found =
      typeof pattern === "string"
        ? shown.toLowerCase().includes(pattern.toLowerCase())
        : pattern.test(shown);
    assert(!found, capture.name + " shows " + what + ".");
  }
  for (const expected of capture.shows) {
    assert(text.includes(expected), capture.name + " does not show “" + expected + "”.");
  }
  const page_ = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    width: window.innerWidth,
    height: window.innerHeight,
    // A dialog or menu that leaves the viewport would be cut off in the image.
    clipped: [
      ...document.querySelectorAll('[role="dialog"], [role="menu"], [data-slot="popover-content"]'),
    ]
      .filter(
        (node) =>
          (node as HTMLElement).offsetParent !== null ||
          getComputedStyle(node).position === "fixed",
      )
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .some(
        (box) =>
          box.left < 0 ||
          box.top < 0 ||
          box.right > window.innerWidth + 1 ||
          box.bottom > window.innerHeight + 1,
      ),
    qr: document.querySelectorAll(
      'canvas[aria-label*="QR" i], svg[aria-label*="QR" i], img[alt*="QR" i], [data-qr]',
    ).length,
  }));
  assert(!page_.overflow, capture.name + " overflows sideways.");
  assert(!page_.clipped, capture.name + " has a dialog or menu that leaves the viewport.");
  assert(!page_.qr, capture.name + " shows a pairing QR code.");
}

interface Sharp {
  (input: Buffer): {
    metadata(): Promise<{ width?: number; height?: number; format?: string }>;
    stats(): Promise<{ channels: ReadonlyArray<{ stdev: number }> }>;
    webp(options: { quality: number; effort: number }): { toBuffer(): Promise<Buffer> };
  };
}

function loadSharp(): Sharp {
  try {
    return createRequire(Path.join(repo, "site", "package.json"))("sharp") as Sharp;
  } catch {
    throw new Error("sharp is not installed. Run npm install in site/ first.");
  }
}

const sanitize = (route: string) =>
  route.replace(/[a-z]+_[0-9a-f]{8}-[0-9a-f-]{27}/gu, (id) => ":" + id.split("_", 1)[0]);

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.list) {
    for (const capture of CAPTURES) console.log(capture.name.padEnd(14) + capture.caption);
    return;
  }
  const sharp = loadSharp();
  const selected = CAPTURES.filter((capture) => !options.only || options.only.has(capture.name));
  const home = options.home ?? Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-capture-"));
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
  process.once("exit", () => {
    fixture.child.kill();
  });
  let browser: Browser | undefined;
  let stopped = false;
  const failures: string[] = [];
  try {
    const { baseUrl, browserLaunchUrl, sessionCookie, story } = await seedAndPairDemo(
      fixture,
      home,
      port,
      {
        scenario: "story",
        clock: start,
      },
    );
    // The server clock is the boot instant plus real time, moved forward by the story's phases.
    const offset = Date.parse(bootAt) + (story ? STORY_SPAN : 0) - bootedAt;
    const resumeAt = () => new Date(Date.now() + offset + 60_000).toISOString();
    Fs.writeFileSync(state, JSON.stringify({ start, resumeAt: resumeAt() }));
    const ids = await identify(baseUrl, sessionCookie);

    browser = (await chromium.launch({
      executablePath: findBrowserExecutable(),
      headless: true,
      env: offlineEnvironment(Path.join(home, "browser")),
      args: offlineBrowserArgs,
    })) as Browser;
    const errors: string[] = [];
    const open = async (
      device: typeof DESKTOP | typeof PHONE,
      storage?: Awaited<ReturnType<BrowserContext["storageState"]>>,
    ) => {
      const context = await browser!.newContext({
        baseURL: baseUrl,
        viewport: { width: device.width, height: device.height },
        deviceScaleFactor: device.deviceScaleFactor,
        colorScheme: "dark",
        locale: "en-US",
        timezoneId: "UTC",
        ...(device === PHONE ? { isMobile: true, hasTouch: true } : {}),
        ...(storage ? { storageState: storage } : {}),
      });
      await context.addInitScript(shiftDate, offset);
      context.on("request", (request) => fixture.browserRequest(request.url()));
      const page = await context.newPage();
      page.on("websocket", (socket) => fixture.browserRequest(socket.url()));
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(20_000);
      return { context, page };
    };
    const desktop = await open(DESKTOP);
    await desktop.page.goto(browserLaunchUrl);
    await desktop.page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
    await desktop.page
      .locator("[data-app-sidebar], [data-orbit-canvas]")
      .first()
      .waitFor({ timeout: 60_000 });
    let phone: Awaited<ReturnType<typeof open>> | undefined;

    Fs.mkdirSync(options.out, { recursive: true });
    if (options.png) Fs.mkdirSync(options.png, { recursive: true });
    const manifestPath = Path.join(options.out, "manifest.json");
    const entries = new Map<string, Record<string, unknown>>(
      options.only && Fs.existsSync(manifestPath)
        ? (
            JSON.parse(Fs.readFileSync(manifestPath, "utf8")) as {
              captures: Array<{ name: string }>;
            }
          ).captures.map((entry) => [entry.name, entry])
        : [],
    );
    for (const capture of selected) {
      const device = capture.device === "phone" ? PHONE : DESKTOP;
      if (capture.device === "phone")
        phone ??= await open(PHONE, await desktop.context.storageState());
      const { page } = capture.device === "phone" ? phone! : desktop;
      errors.length = 0;
      try {
        await capture.open(page, ids);
        await settle(page);
        await inspect(page, capture, home);
        assert.deepEqual(errors, [], capture.name + " raised a page error.");
        const region = capture.clip ? await page.locator(capture.clip).first().boundingBox() : null;
        if (capture.clip) assert(region, capture.name + " has no " + capture.clip + " to capture.");
        const png = (await page.screenshot({
          type: "png",
          scale: "device",
          ...(region ? { clip: region } : {}),
        })) as Buffer;
        const width = Math.round((region?.width ?? device.width) * device.deviceScaleFactor);
        const height = Math.round((region?.height ?? device.height) * device.deviceScaleFactor);
        const source = await sharp(png).metadata();
        assert.deepEqual(
          [source.width, source.height],
          [width, height],
          capture.name + " has the wrong size.",
        );
        const contrast = Math.max(
          ...(await sharp(png).stats()).channels.map((channel) => channel.stdev),
        );
        assert(contrast > 6, capture.name + " is blank.");
        const webp = await sharp(png).webp(WEBP).toBuffer();
        const exported = await sharp(webp).metadata();
        assert.deepEqual(
          [exported.format, exported.width, exported.height],
          ["webp", width, height],
          capture.name + " did not export as a WebP of the same size.",
        );
        assert(
          webp.length > 4_000 && webp.length < 1_500_000,
          capture.name + " has an implausible file size.",
        );
        const file = capture.name + ".webp";
        Fs.writeFileSync(Path.join(options.out, file), webp);
        if (
          capture.name === "orbit" &&
          options.out === Path.join(repo, "site", "public", "screenshots")
        ) {
          Fs.writeFileSync(Path.join(repo, "assets", "readme-banner.png"), png);
        }
        if (options.png) Fs.writeFileSync(Path.join(options.png, capture.name + ".png"), png);
        const url = new URL(page.url());
        entries.set(capture.name, {
          name: capture.name,
          file,
          width,
          height,
          viewport: {
            width: device.width,
            height: device.height,
            deviceScaleFactor: device.deviceScaleFactor,
          },
          ...(capture.clip ? { region: capture.clip } : {}),
          route: sanitize(url.pathname + url.search),
          alt: capture.alt,
          caption: capture.caption,
          bytes: webp.length,
          sha256: createHash("sha256").update(webp).digest("hex"),
        });
        console.log(
          "[capture] " +
            file.padEnd(20) +
            width +
            "x" +
            height +
            "  " +
            Math.round(webp.length / 1024) +
            " kB",
        );
      } catch (error) {
        failures.push(
          capture.name +
            ": " +
            (error instanceof Error ? error.message.split("\n", 4).join(" ") : String(error)),
        );
        console.error("[capture] " + capture.name + " failed. " + failures.at(-1));
        if (options.png) {
          await page
            .screenshot({ path: Path.join(options.png, capture.name + ".failed.png") })
            .catch(() => undefined);
        }
      }
    }
    Fs.writeFileSync(state, JSON.stringify({ start, resumeAt: resumeAt() }));

    const order = CAPTURES.map((capture) => capture.name);
    const versions = (file: string) =>
      (JSON.parse(Fs.readFileSync(Path.join(repo, file), "utf8")) as { version?: string })
        .version ?? null;
    Fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          generator: "scripts/capture.ts",
          command: "node scripts/capture.ts",
          scenario: STORY.id,
          workspace: STORY.workspace,
          // Every reply in these images comes from the scripted offline agent in scripts/demo.
          provider: "simulated",
          storyDate: new Date(Date.parse(start) + STORY_SPAN).toISOString().slice(0, 10),
          appearance: { colorScheme: "dark", locale: "en-US", timeZone: "UTC" },
          format: { type: "webp", ...WEBP },
          versions: {
            echo: versions("package.json"),
            node: process.versions.node,
            browser: browser.version(),
          },
          captures: [...entries.values()].sort(
            (a, b) => order.indexOf(String(a.name)) - order.indexOf(String(b.name)),
          ),
        },
        null,
        2,
      ) + "\n",
    );
    if (options.rehearse)
      await (await import("./demo/schedule.ts")).verifyScheduledTask(desktop.page);
    await desktop.context.close();
    await phone?.context.close();
  } catch (error) {
    // Stop without the isolation report, which would hide the reason the run failed.
    await browser?.close().catch(() => undefined);
    browser = undefined;
    await fixture.stop();
    stopped = true;
    throw error;
  } finally {
    await browser?.close().catch(() => undefined);
    try {
      if (!stopped) await fixture.finish();
    } finally {
      if (options.home || options.keep) console.log("[capture] Home kept at " + home);
      else Fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    }
  }
  if (failures.length) {
    throw new Error(failures.length + " capture(s) failed:\n  " + failures.join("\n  "));
  }
  console.log(
    "[capture] Wrote " +
      selected.length +
      " capture(s) and manifest.json to " +
      Path.relative(repo, options.out),
  );
}

/** Finds the records the captures open by their story names, so a reused home works as well as a new one. */
async function identify(baseUrl: string, cookie: string): Promise<Ids> {
  const response = await fetch(baseUrl + "/api/echo/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ method: "echo.sync.snapshot", payload: {} }),
  });
  const { result } = (await response.json()) as {
    result: {
      spaces: ReadonlyArray<{ id: string; name: string }>;
      goals: ReadonlyArray<{ id: string; title: string }>;
      actions: ReadonlyArray<{ id: string; ask: string }>;
    };
  };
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

await main();
