/**
 * Exercise the production Electron bundle with real local servers and a disposable
 * device profile. Build the client, server and desktop first. No accounts required.
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import type { ElectronApplication, Page } from "../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { DesktopBridge } from "../.build/t3code/packages/contracts/src/ipc.ts";
import { offlineEnvironment } from "./offline-environment.ts";

declare global {
  interface Window { desktopBridge?: DesktopBridge }
}

const desktop = Path.resolve(import.meta.dirname, "../.build/t3code/apps/desktop");
const require = createRequire(Path.join(desktop, "package.json"));
const { _electron } = require("playwright-core");
for (const file of ["dist-electron/main.cjs", "../server/dist/bin.mjs", "../server/dist/client/index.html"]) {
  assert(Fs.existsSync(Path.resolve(desktop, file)), "Missing built desktop fixture " + file);
}
const temp = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-desktop-workspaces-"));
const env = offlineEnvironment(temp);
// Linux needs a display for Electron. Keep the fixture independent of provider credentials.
if (process.platform === "linux") {
  for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
}
const errors: string[] = [];
let app: ElectronApplication | undefined;

async function openWindow(): Promise<Page> {
  app = await _electron.launch({
    executablePath: require("electron"),
    cwd: desktop,
    env: { ...env, T3CODE_DISABLE_AUTO_UPDATE: "1", ELECTRON_NO_ATTACH_CONSOLE: "1" },
    args: [
      "--user-data-dir=" + Path.join(temp, "electron"),
      "--disable-background-timer-throttling",
      "--disable-background-networking",
      "--disable-gpu",
      "dist-electron/main.cjs",
    ],
    timeout: 45_000,
  }) as ElectronApplication;
  const page = await app.firstWindow({ timeout: 45_000 });
  page.on("pageerror", error => errors.push(error.name));
  page.setDefaultTimeout(45_000);
  const userData = await app.evaluate(({ app, BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.hide();
    return app.getPath("userData");
  });
  const subdir = Path.relative(Fs.realpathSync(temp), Fs.realpathSync(userData));
  assert(subdir && !subdir.startsWith("..") && !Path.isAbsolute(subdir), "Unexpected Electron profile");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForLoadState("domcontentloaded");
  return page;
}

const hosts = (page: Page) => page.evaluate(() => window.desktopBridge!.getEchoHosts!().hosts);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page) => page.locator("[data-echo-corner-menu]:visible").first();
type Route = "/echo" | "/echo/orbit";

async function expectRoute(page: Page, path: Route) {
  // Electron uses TanStack's hash history. Check both navigation and the committed view.
  await page.waitForURL(url => url.hash.slice(1).split(/[?#]/u)[0] === path);
  if (path === "/echo/orbit") await page.locator("[data-orbit-topbar]:visible").waitFor();
  else await page.getByRole("navigation", { name: "Board path" }).waitFor();
}

async function expectSelected(page: Page, id: string) {
  await page.waitForFunction(expected => {
    const profile = JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}");
    return profile.selected === expected && profile.setup === null && !location.hash.includes("welcome");
  }, id);
  await menu(page).waitFor();
}

// No account is configured in this profile. Before a provider is signed in, the real
// Orchestrator composer accepts a draft without creating a thread or sending a turn.
const composer = (page: Page) => page.locator("[data-echo-floating-composer]:visible");
async function writeDraft(page: Page, draft: string) {
  await composer(page).locator("[data-echo-floating-composer-trigger]").click();
  const editor = composer(page).locator("textarea");
  assert.equal(await editor.inputValue(), "", "A new workspace must not inherit a draft");
  await editor.focus();
  await page.keyboard.insertText(draft);
  assert.equal(await editor.inputValue(), draft);
}

async function restoreWorkspace(
  page: Page, host: { id: string; name: string }, path: Route, draft: string,
) {
  await menu(page).click();
  await page.getByRole("menuitem", { name: host.name, exact: true }).click();
  await expectSelected(page, host.id);
  await expectRoute(page, path);
  // Do not reopen the editor or mutate storage. A pending draft should already be visible.
  // Both workspaces can be at /echo, so the URL alone cannot confirm a completed switch.
  await page.waitForFunction(expected =>
    Array.from(document.querySelectorAll<HTMLTextAreaElement>("[data-echo-floating-composer] textarea"))
      .some(input => input.getClientRects().length > 0 && input.value === expected), draft);
  const editor = composer(page).locator("textarea");
  await editor.waitFor();
  assert.equal(await editor.inputValue(), draft, "Wrong restored draft in " + host.name);
}

async function create(page: Page, name: string) {
  await page.getByLabel("Workspace name").fill(name);
  await button(page, "Create workspace").click();
  await button(page, "Continue without an agent").click();
  const host = (await hosts(page)).find(item => item.name === name);
  assert(host && !host.primary && host.running && host.id === host.environmentId);
  await expectSelected(page, host.id);
  await expectRoute(page, "/echo");
  return host;
}

try {
  let page = await openWindow();
  const fresh = await page.evaluate(() => {
    const bridge = window.desktopBridge!;
    return [bridge.getEchoHosts!().status, bridge.getEchoLocalRole!(),
      bridge.getLocalEnvironmentEnabled(), bridge.getLocalEnvironmentBootstraps().length];
  });
  assert.deepEqual(fresh, ["unconfigured", "off", false, 0]);
  assert(!Fs.existsSync(Path.join(env.ECHO_HOME!, "userdata", "environment-id")));
  await button(page, "Create a workspace").click();
  const first = await create(page, "Desktop test one");
  const firstDraft = "Unsent planning question for workspace one";
  const secondDraft = "Unsent review question for workspace two";
  await writeDraft(page, firstDraft);
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Create workspace" }).click();
  const second = await create(page, "Desktop test two");
  assert.notEqual(first.id, second.id);
  await writeDraft(page, secondDraft);

  const expectDistinctServers = async () => {
    await page.waitForFunction(() => {
      const local = window.desktopBridge!.getLocalEnvironmentBootstraps();
      return local.length === 2 && local.every(h => h.httpBaseUrl && h.bootstrapToken)
        && new Set(local.map(h => h.httpBaseUrl)).size === 2
        && new Set(local.map(h => h.bootstrapToken)).size === 2;
    });
    const endpoints = await page.evaluate(() => window.desktopBridge!.getLocalEnvironmentBootstraps()
      .map(h => ({ id: h.id, url: h.httpBaseUrl! })));
    assert.deepEqual(new Set(endpoints.map(h => h.id)), new Set(["echo:" + first.id, "echo:" + second.id]));
    for (const host of endpoints) {
      const url = new URL("/.well-known/t3/environment", host.url);
      assert.equal(url.hostname, "127.0.0.1");
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
      assert(response.ok);
      assert.equal(host.id, "echo:" + (await response.json()).environmentId);
    }
  };
  await expectDistinctServers();
  await restoreWorkspace(page, first, "/echo", firstDraft);
  await page.locator("[data-echo-overview-trigger]:visible").click();
  await expectRoute(page, "/echo/orbit");
  assert.equal(await composer(page).locator("textarea").inputValue(), firstDraft);
  await restoreWorkspace(page, second, "/echo", secondDraft);
  await restoreWorkspace(page, first, "/echo/orbit", firstDraft);
  // Exercise native window events without showing a system dialog or modifying
  // login settings. A regular quit must still close the disposable profile.
  if (process.platform !== "darwin") {
    const closeCheck = await app!.evaluate(async ({ BrowserWindow, dialog }) => {
      const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes("/echo/orbit"));
      if (!main) throw new Error("Missing Orbit window");
      const original = dialog.showMessageBox;
      const prompts: string[] = [];
      dialog.showMessageBox = async (...args) => {
        const options = args.length === 2 ? args[1] : args[0];
        if (options && "message" in options) prompts.push(options.message);
        return { response: 2, checkboxChecked: false };
      };
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Missing native close event")), 5_000);
          main.once("close", () => {
            clearTimeout(timeout);
            resolve();
          });
          main.close();
        });
        return { prompts, closed: main.isDestroyed() };
      } finally {
        dialog.showMessageBox = original;
      }
    });
    assert.deepEqual(closeCheck, { prompts: ["Keep Echo running in the background?"], closed: false });
    await expectDistinctServers();
  }
  await app!.close();
  app = undefined;
  page = await openWindow();
  await expectSelected(page, first.id);
  await expectRoute(page, "/echo/orbit");
  await expectDistinctServers();

  type Command = Parameters<NonNullable<DesktopBridge["manageEchoHost"]>>[0];
  const manage = (action: Command) => page.evaluate(command =>
    window.desktopBridge!.manageEchoHost!(command), { ...action, id: second.id });
  await manage({ kind: "start" });
  await expectDistinctServers();
  await manage({ kind: "stop", confirmed: true });
  await manage({ kind: "backup" });
  await manage({ kind: "restore", confirmed: true });
  await manage({ kind: "delete", confirmed: true, name: second.name });
  assert((await hosts(page)).find(h => h.id === second.id)?.archived);
  await manage({ kind: "unarchive" });
  assert.equal((await hosts(page)).find(h => h.id === second.id)?.archived, false);
  assert.deepEqual(await page.evaluate(() => window.desktopBridge!.getLocalEnvironmentBootstraps()
    .map(h => h.id)), ["echo:" + first.id]);
  assert.deepEqual(errors, []);
  console.log("Desktop onboarding, host isolation, draft and navigation restoration, restart and recovery passed.");
} finally {
  if (app) await app.close().catch(() => app?.process().kill());
  Fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
