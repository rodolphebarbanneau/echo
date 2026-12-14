/** Optional companion to npm run test:desktop-workspaces -- --capture-guides. */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type {
  Browser,
  Locator,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { launchStoryFixture } from "../demo/story/fixture.ts";
import { getFreePort } from "../shared/server-process.ts";
import {
  createEncoder,
  echoVersion,
  SCREENSHOTS_DIR,
  WEBP,
  type Encoder,
  type Frame,
} from "./images.ts";
import { APPEARANCE, DEVICES, launchCaptureBrowser, newCapturePage } from "./session.ts";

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
    "Use this computer’s agent profiles",
    "Anyone who can run agents here can use your existing sign-ins and settings.",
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
      // A switch's implicit HTML form value ("on") is never visible. Check any explicit value.
      if (field.type === "checkbox" && !field.hasAttribute("value") && field.value === "on")
        return field.placeholder;
      return field.value + " " + field.placeholder;
    });
    const unsafe = !!node.querySelector(
      'canvas,video,iframe,[data-qr],[aria-label*="QR" i],img:not([src="/echo-app-icon.svg"]),input[type=password]',
    );
    return { text: [(node as HTMLElement).innerText, ...values].join(" "), unsafe };
  });
  assertGuideCopy(name, text, unsafe);
}

export function assertGuideCopy(name: Name, text: string, unsafe: boolean) {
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

async function photograph(name: Name, area: Locator, encode: Encoder) {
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
  return encode(name, png, "guide");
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
    browser = await launchCaptureBrowser(temp);
    const { width, height, deviceScaleFactor } = DEVICES.desktop;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor,
      locale: APPEARANCE.locale,
      colorScheme: APPEARANCE.colorScheme,
      reducedMotion: "reduce",
    });
    const page = await newCapturePage(context, fixture, errors);
    page.setDefaultTimeout(45_000);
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
  const encode = createEncoder();
  const frames: Frame[] = [];
  const save: Save = async (name, area) => {
    frames.push(await photograph(name, area, encode));
    console.log("[workspace-guides] Verified " + name);
  };
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  // Electron can set its native theme after the first paint. Pin the appearance in
  // the disposable guide profile so the machine theme cannot change these images.
  await page.evaluate(() => localStorage.setItem("t3code:theme-appearance-mode", "dark"));
  await page.reload();
  await page.locator("html.dark").waitFor({ state: "attached" });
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
  assert.deepEqual(new Set(frames.map(({ entry }) => entry.name)), new Set(Object.keys(allowed)));
  const manifest = {
    command: "npm run test:desktop-workspaces -- --capture-guides",
    version: echoVersion(),
    browser,
    format: { type: "webp", ...WEBP },
    captures: frames.map((frame) => frame.entry),
  };
  Fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  for (const { entry, data } of frames)
    Fs.writeFileSync(Path.join(SCREENSHOTS_DIR, entry.file), data);
  Fs.writeFileSync(
    Path.join(SCREENSHOTS_DIR, "workspace-guides.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log("[workspace-guides] Saved five WebP files and workspace-guides.json.");
}
