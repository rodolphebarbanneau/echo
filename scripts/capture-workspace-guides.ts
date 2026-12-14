/** Optional companion to scripts/test-desktop-workspaces.ts. No real account or saved profile. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import type {
  Browser,
  Locator,
  Page,
} from "../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { launchStoryFixture } from "./demo/story-fixture.ts";
import { offlineEnvironment } from "./offline-environment.ts";
import { getFreePort } from "./server-process.ts";
import { findBrowserExecutable, offlineBrowserArgs } from "./test-browser.ts";

const root = Path.resolve(import.meta.dirname, "..");
const { chromium } = createRequire(Path.join(root, ".build/t3code/apps/desktop/package.json"))(
  "playwright-core",
);
const sharp = createRequire(Path.join(root, "site/package.json"))("sharp");
const format = { quality: 90, effort: 6 };
const workspace = "Northlight";
const second = "Playground";
const machine = "Studio workstation";

// Crop to the real control or section. Accept only known words from that surface,
// including input values. Never log unexpected text or write raw screenshots.
const allowed = {
  "workspace-welcome": [
    "Welcome to Echo",
    "Organize your work, coordinate agents and manage projects across your machines.",
    "Create a workspace",
    "Connect to a workspace",
    "Set up this computer as a worker",
  ],
  "workspace-create": [
    "Create a workspace",
    "Choose where Echo will store your work and run your Orchestrator.",
    "Workspace name",
    workspace,
    "Workspace host",
    "This computer",
    "Recommended · Runs while this computer is awake.",
    "Another machine",
    "Keep working when this device disconnects.",
    "Create workspace",
    "Back",
  ],
  "workspace-switch": [
    workspace,
    second,
    "Create workspace",
    "Connect to workspace",
    "Manage workspaces",
  ],
  "environments-list": [
    "Environments",
    "Map",
    "List",
    "Add machine",
    machine,
    "This machine",
    "Connected",
    "Workspace host",
    "No saved remote environments",
    "Choose “Add machine” to pair another machine",
  ],
  "sharing-access": [
    "Workspace devices",
    "Invite device",
    "Manage invitations and device access for " + workspace,
    "No devices invited yet.",
  ],
};
type Name = keyof typeof allowed;
type Save = (name: Name, area: Locator) => Promise<void>;

async function checkRegion(name: Name, area: Locator) {
  const { text, unsafe } = await area.evaluate((node) => {
    const values = Array.from(node.querySelectorAll("input,textarea"), (element) => {
      const field = element as HTMLInputElement | HTMLTextAreaElement;
      return field.value + " " + field.placeholder;
    });
    const unsafe = !!node.querySelector(
      'canvas,video,iframe,[data-qr],[aria-label*="QR" i],img:not([src="/echo-app-icon.svg"]),input[type=password]',
    );
    return { text: [(node as HTMLElement).innerText, ...values].join(" "), unsafe };
  });
  assert(
    !unsafe && !/[\\/@=]|[a-z]+:|\d/iu.test(text.replaceAll("T3 Connect", "")),
    name + " contains private or unexpected content",
  );
  const normalize = (value: string) => value.replace(/\s+/gu, " ").trim().toLowerCase();
  const copy = normalize(text);
  for (const phrase of allowed[name]) {
    assert(
      copy.includes(normalize(phrase)),
      name + " is missing expected interface copy: " + phrase,
    );
  }
  const expected = normalize(
    allowed[name].join(" ") +
      (name === "environments-list" ? " or connect one from T3 Connect" : ""),
  );
  const words = new Set(expected.match(/[\p{L}\p{N}]+/gu));
  assert(
    copy.match(/[\p{L}\p{N}]+/gu)?.every((word) => words.has(word)),
    name + " contains unreviewed text",
  );
}

async function photograph(name: Name, area: Locator) {
  const page = area.page();
  await area.waitFor();
  await page.mouse.move(0, 0);
  await area.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  // Settings is itself a native dialog. It may contain the subject of
  // a capture. Any other visible overlay could obscure the selected UI.
  const overlays = await area.evaluate((subject) =>
    Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="tooltip"]'))
      .filter(
        (el) =>
          !el.contains(subject) &&
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== "hidden",
      )
      .map((el) => el.getAttribute("role")),
  );
  assert.deepEqual(overlays, [], name + " is obscured by an overlay");
  await checkRegion(name, area);
  const png = await area.screenshot({ animations: "disabled", caret: "hide", scale: "device" });
  await checkRegion(name, area);
  const image = sharp(png);
  const { width, height } = await image.metadata();
  const { channels } = await image.stats();
  assert(
    width > 200 && height > 60 && channels.some((channel: { stdev: number }) => channel.stdev > 5),
    name + " is blank or clipped",
  );
  const data = (await image.webp(format).toBuffer()) as Buffer;
  const exported = await sharp(data).metadata();
  assert.deepEqual([exported.format, exported.width, exported.height], ["webp", width, height]);
  return {
    data,
    entry: {
      name,
      file: name + ".webp",
      width,
      height,
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    },
  };
}

// Use a primary browser host with the same isolated provider and authentication API
// as the demo. Establish the initial session privately, without putting a token in a URL.
async function settings(temp: string, save: Save, errors: string[]) {
  const port = await getFreePort();
  const base = "http://127.0.0.1:" + port;
  const fixture = launchStoryFixture(Path.join(temp, "settings"), port, { machine });
  let browser: Browser | undefined;
  try {
    const credential = await fixture.waitForPairing();
    browser = (await chromium.launch({
      executablePath: findBrowserExecutable(),
      headless: true,
      env: offlineEnvironment(Path.join(temp, "browser")),
      args: offlineBrowserArgs,
    })) as Browser;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "en-US",
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    context.on("request", (request) => fixture.browserRequest(request.url()));
    const auth = await context.request.post(base + "/api/auth/browser-session", {
      data: { credential },
      maxRedirects: 0,
    });
    assert(auth.ok(), "Failed to authorize the isolated browser");
    const renamed = await context.request.post(base + "/api/echo/rpc", {
      data: {
        method: "echo.workspace.update",
        payload: {
          mutationId: "workspace_guide",
          name: workspace,
          icon: null,
        },
      },
      maxRedirects: 0,
    });
    assert(renamed.ok(), "Failed to name the sample workspace");
    const page = await context.newPage();
    page.on("websocket", (socket) => fixture.browserRequest(socket.url()));
    page.on("pageerror", (error) => errors.push(error.name));
    page.setDefaultTimeout(45_000);
    await page.goto(base + "/echo");
    await page.waitForFunction(
      () => !!JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}").selected,
    );
    await page.goto(base + "/settings/connections");
    const list = page
      .locator("section")
      .filter({ has: page.getByLabel("Show environments as") })
      .last();
    await list.getByText("List", { exact: true }).click();
    await list.getByText("Workspace host", { exact: true }).waitFor();
    await list.getByText(machine, { exact: true }).first().waitFor();
    await list
      .getByText(/This machine\s*·\s*Connected/u)
      .first()
      .waitFor();
    await list.getByText("No saved remote environments", { exact: true }).waitFor();
    await save("environments-list", list);
    await page.goto(base + "/settings/access");
    const sharing = page.locator("section#workspace-devices");
    await sharing.getByText("No devices invited yet.", { exact: true }).waitFor();
    await sharing
      .getByText("Manage invitations and device access for " + workspace + ".")
      .waitFor();
    assert(await sharing.getByRole("button", { name: "Invite device" }).isEnabled());
    await save("sharing-access", sharing);
    return browser.version();
  } finally {
    try {
      await browser?.close();
    } finally {
      await fixture.finish();
    }
  }
}

export async function captureWorkspaceGuides(
  page: Page,
  fixture: {
    create: (page: Page, name: string) => Promise<{ id: string }>;
    menu: (page: Page) => Locator;
    expectSelected: (page: Page, id: string) => Promise<void>;
    temp: string;
    errors: string[];
  },
) {
  const frames: Array<Awaited<ReturnType<typeof photograph>>> = [];
  const save: Save = async (name, area) => {
    frames.push(await photograph(name, area));
    console.log("[workspace-guides] Verified " + name);
  };
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const welcome = (title: string) =>
    page.getByRole("heading", { name: title, exact: true }).locator("xpath=../..");
  await save("workspace-welcome", welcome("Welcome to Echo"));
  await page.getByRole("button", { name: "Create a workspace", exact: true }).click();
  const name = page.getByLabel("Workspace name");
  await name.fill(workspace);
  await name.blur();
  assert.equal(
    await page.getByRole("button", { name: /This computer/ }).getAttribute("aria-pressed"),
    "true",
  );
  await save("workspace-create", welcome("Create a workspace"));
  const first = await fixture.create(page, workspace);
  await fixture.menu(page).click();
  await page.getByRole("menuitem", { name: "Create workspace", exact: true }).click();
  await fixture.create(page, second);
  await fixture.menu(page).click();
  const section = page.locator('[data-slot="menu-group"]').filter({
    has: page.getByRole("menuitem", { name: "Manage workspaces" }),
  });
  await section.locator('[aria-label="Current workspace"]').waitFor();
  await save("workspace-switch", section);
  await section.getByRole("menuitem", { name: workspace, exact: true }).click();
  await fixture.expectSelected(page, first.id);

  const browser = await settings(fixture.temp, save, fixture.errors);
  assert.deepEqual(fixture.errors, []);
  assert.equal(frames.length, Object.keys(allowed).length);
  const output = Path.join(root, "site/public/screenshots");
  const manifest = {
    command: "node scripts/test-desktop-workspaces.ts --capture-guides",
    version: JSON.parse(Fs.readFileSync(Path.join(root, "package.json"), "utf8")).version,
    browser,
    format: { type: "webp", ...format },
    captures: frames.map((frame) => frame.entry),
  };
  Fs.mkdirSync(output, { recursive: true });
  for (const { entry, data } of frames) Fs.writeFileSync(Path.join(output, entry.file), data);
  Fs.writeFileSync(
    Path.join(output, "workspace-guides.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log("[workspace-guides] Saved five WebP files and workspace-guides.json.");
}
