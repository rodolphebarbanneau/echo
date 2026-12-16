/**
 * Exercise the production Electron bundle with real local servers and a disposable
 * device profile. Build the client, server and desktop first. No accounts required.
 */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import { checkNewSpacePicker, checkPendingPicker, checkProjectPicker } from "./folderPicker.ts";
import { loadPlaywright } from "../../scripts/shared/browser.ts";
import { BUILD_DIR } from "../../scripts/shared/paths.ts";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import type {
  ElectronApplication,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { DesktopBridge } from "../../.build/t3code/packages/contracts/src/ipc.ts";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

const desktop = Path.join(BUILD_DIR, "apps/desktop");
const captureGuides = process.argv.includes("--capture-guides");
const require = createRequire(Path.join(desktop, "package.json"));
const { _electron } = loadPlaywright();
for (const file of [
  "dist-electron/main.cjs",
  "../server/dist/bin.mjs",
  "../server/dist/client/index.html",
]) {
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
  app = (await _electron.launch({
    executablePath: require("electron"),
    cwd: desktop,
    env: { ...env, T3CODE_DISABLE_AUTO_UPDATE: "1", ELECTRON_NO_ATTACH_CONSOLE: "1" },
    args: [
      "--user-data-dir=" + Path.join(temp, "electron"),
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-background-networking",
      "--disable-gpu",
      ...(captureGuides
        ? ["--lang=en-US", "--force-dark-mode", "--force-device-scale-factor=2"]
        : []),
      "dist-electron/main.cjs",
    ],
    timeout: 45_000,
  })) as ElectronApplication;
  const page = await app.firstWindow({ timeout: 45_000 });
  page.on("pageerror", (error) => errors.push(error.name));
  page.setDefaultTimeout(45_000);
  const userData = await app.evaluate(({ app, BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.setBackgroundThrottling(false);
      win.hide();
    }
    return app.getPath("userData");
  });
  const subdir = Path.relative(Fs.realpathSync(temp), Fs.realpathSync(userData));
  assert(
    subdir && !subdir.startsWith("..") && !Path.isAbsolute(subdir),
    "Unexpected Electron profile",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForLoadState("domcontentloaded");
  return page;
}

const hosts = (page: Page) => page.evaluate(() => window.desktopBridge!.getEchoHosts!().hosts);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page) => page.locator("[data-echo-corner-menu]:visible").first();
const profileLabel = "Use this computer’s agent profiles";
type Route = "/echo" | "/echo/orbit";

async function expectRoute(page: Page, path: Route) {
  // Electron uses TanStack's hash history. Check both navigation and the committed view.
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === path);
  if (path === "/echo/orbit") await page.locator("[data-orbit-topbar]:visible").waitFor();
  else await page.getByRole("navigation", { name: "Board path" }).waitFor();
}

async function expectSelected(page: Page, id: string) {
  await page.waitForFunction((expected) => {
    const profile = JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}");
    return (
      profile.selected === expected && profile.setup === null && !location.hash.includes("welcome")
    );
  }, id);
  await menu(page).waitFor();
}

// This profile deliberately skips agent setup. Accept either the full-stage draft
// editor or its native successor if the Orchestrator thread becomes available.
const conversationEditor =
  '[data-echo-orchestrator-chat] [contenteditable="true"], [data-echo-orchestrator-draft] textarea';
const launcher = (page: Page) => page.locator("[data-echo-floating-composer-trigger]:visible");

async function expectDraft(page: Page, draft: string) {
  await page.waitForFunction(
    ({ selector, expected }) => {
      const editor = document.activeElement;
      if (
        !(editor instanceof HTMLElement) ||
        !editor.matches(selector) ||
        !editor.getClientRects().length
      )
        return false;
      return (
        (editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText.trim()) ===
        expected
      );
    },
    { selector: conversationEditor, expected: draft },
  );
}

async function checkDraft(page: Page, path: Route, draft: string, createDraft = false) {
  await launcher(page).click();
  const inOrbit = path === "/echo/orbit";
  if (inOrbit) await page.locator("[data-orbit-conversation-canvas]:visible").waitFor();
  else await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator");
  // Do not focus the editor programmatically. Clicking the launcher must deliver
  // keyboard focus, even when the previous workspace already has an unsent draft.
  await expectDraft(page, createDraft ? "" : draft);
  if (createDraft) {
    await page.keyboard.insertText(draft);
    await expectDraft(page, draft);
  }
  if (inOrbit) await page.locator("[data-orbit-chat-back]:visible").click();
  else await page.goBack();
  await expectRoute(page, path);
  await launcher(page).waitFor();
  assert.equal(
    await page
      .locator("[data-echo-floating-composer] :is(textarea, [contenteditable=true])")
      .count(),
    0,
    "An unsent draft must not expand the launcher into an editor",
  );
}

async function restoreWorkspace(
  page: Page,
  host: { id: string; name: string },
  path: Route,
  draft: string,
) {
  await menu(page).click();
  await page.getByRole("menuitem", { name: host.name, exact: true }).click();
  await expectSelected(page, host.id);
  await expectRoute(page, path);
  // Both workspaces can be at /echo. Read the actual editor after reopening it.
  await checkDraft(page, path, draft);
}

async function create(page: Page, name: string, agentProfile: "system" | "workspace" = "system") {
  await page.getByLabel("Workspace name").fill(name);
  const profiles = page.getByRole("switch", { name: profileLabel });
  assert(await profiles.isChecked());
  if (agentProfile === "workspace") {
    await profiles.uncheck();
    await page.getByRole("button", { name: /^Another machine/u }).click();
    assert.equal(await profiles.count(), 0);
    await page.getByRole("button", { name: /^This computer/u }).click();
    assert(!(await profiles.isChecked()));
  }
  await button(page, "Create workspace").click();
  await button(page, "Continue without an agent").click();
  const host = (await hosts(page)).find((item) => item.name === name);
  assert(host && !host.primary && host.running && host.id === host.environmentId);
  assert.equal(host.agentProfile, agentProfile);
  await expectSelected(page, host.id);
  await expectRoute(page, "/echo");
  return host;
}

async function goToWorkspaceSettings(page: Page, name: string) {
  await page.locator("section#workspaces").getByRole("button", { name }).click();
}

// Exercise the real preload, IPC validation, PNG decoder and Windows API. The
// disposable app stays hidden, so we can inspect the API calls without focus
// immediately clearing the badge.
async function checkWindowsBadge(app: ElectronApplication, page: Page) {
  const windowHandle = await app.browserWindow(page);
  const probe = await windowHandle.evaluateHandle((main) => {
    main.hide();
    const original = main.setOverlayIcon;
    const calls: { width: number; description: string }[] = [];
    main.setOverlayIcon = (image: { getSize(): { width: number } } | null, description: string) => {
      original.call(main, image, description);
      calls.push({ width: image?.getSize().width ?? 0, description });
    };
    return {
      calls,
      restore: () => {
        main.setOverlayIcon = original;
      },
    };
  });
  try {
    await page.evaluate(async () => {
      const bridge = window.desktopBridge!;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      canvas.getContext("2d")!.fillRect(8, 8, 48, 48);
      await bridge.setNotificationBadge({ count: 2, image: canvas.toDataURL() });
      await bridge.setNotificationBadge({ count: 1, image: null });
      await bridge.setNotificationBadge({ count: 0, image: null });
    });
    const calls = await probe.evaluate(({ calls }) => calls);
    assert.deepEqual(calls.slice(-3), [
      { width: 64, description: "2 unread notifications" },
      { width: 16, description: "1 unread notification" },
      { width: 0, description: "" },
    ]);
  } finally {
    await probe.evaluate((probe) => probe.restore());
    await probe.dispose();
    await windowHandle.dispose();
  }
}

async function exerciseWorkspaces() {
  let page = await openWindow();
  const fresh = await page.evaluate(() => {
    const bridge = window.desktopBridge!;
    return [
      bridge.getEchoHosts!().status,
      bridge.getEchoLocalRole!(),
      bridge.getLocalEnvironmentEnabled(),
      bridge.getLocalEnvironmentBootstraps().length,
    ];
  });
  assert.deepEqual(fresh, ["unconfigured", "off", false, 0]);
  assert(!Fs.existsSync(Path.join(env.ECHO_HOME!, "userdata", "environment-id")));
  if (captureGuides) {
    const { captureWorkspaceGuides } = await import("../../scripts/capture/workspace-guides.ts");
    await captureWorkspaceGuides(page, { create, menu, expectSelected, temp, errors });
    return;
  }
  await button(page, "Create a workspace").click();
  const first = await create(page, "Desktop test one");
  await checkProjectPicker(app!, page, temp);
  await page.goBack();
  await expectRoute(page, "/echo");
  await checkNewSpacePicker(app!, page, temp, env.ECHO_HOME!, first.id);
  await expectRoute(page, "/echo");
  const firstDraft = "Unsent planning question for workspace one";
  const secondDraft = "Unsent review question for workspace two";
  await checkDraft(page, "/echo", firstDraft, true);
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Create workspace" }).click();
  const second = await create(page, "Desktop test two", "workspace");
  assert.notEqual(first.id, second.id);
  await checkDraft(page, "/echo", secondDraft, true);

  const expectDistinctServers = async () => {
    await page.waitForFunction(() => {
      const local = window.desktopBridge!.getLocalEnvironmentBootstraps();
      return (
        local.length === 2 &&
        local.every((h) => h.httpBaseUrl && h.bootstrapToken) &&
        new Set(local.map((h) => h.httpBaseUrl)).size === 2 &&
        new Set(local.map((h) => h.bootstrapToken)).size === 2
      );
    });
    const endpoints = await page.evaluate(() =>
      window
        .desktopBridge!.getLocalEnvironmentBootstraps()
        .map((h) => ({ id: h.id, url: h.httpBaseUrl! })),
    );
    assert.deepEqual(
      new Set(endpoints.map((h) => h.id)),
      new Set(["echo:" + first.id, "echo:" + second.id]),
    );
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
  await checkDraft(page, "/echo/orbit", firstDraft);
  await restoreWorkspace(page, second, "/echo", secondDraft);
  await restoreWorkspace(page, first, "/echo/orbit", firstDraft);
  // Exercise the real Electron close event, preload and themed dialog. The test
  // window is already hidden, so observe hides without stealing desktop focus.
  if (process.platform !== "darwin") {
    const main = await app!.browserWindow(page);
    const probe = await main.evaluateHandle((win) => {
      const hide = win.hide,
        minimize = win.minimize;
      let backgrounds = 0;
      win.hide = () => {
        backgrounds++;
        hide.call(win);
      };
      win.minimize = () => {
        backgrounds++;
        minimize.call(win);
      };
      return {
        close: () => win.close(),
        getCount: () => backgrounds,
        restore: () => {
          win.hide = hide;
          win.minimize = minimize;
        },
      };
    });
    try {
      const prompt = page.getByRole("alertdialog", {
        name: "Keep Echo running in the background?",
      });
      await probe.evaluate((p) => p.close());
      await prompt.waitFor();
      await prompt.getByRole("button", { name: "Cancel" }).waitFor();
      const checkbox = prompt.getByRole("checkbox", { name: "Remember my choice" });
      const inset = await checkbox.evaluate((element) => {
        const dialog = element.closest('[role="alertdialog"]');
        return dialog
          ? element.getBoundingClientRect().left - dialog.getBoundingClientRect().left
          : 0;
      });
      assert(inset >= 16, "The preference must align with the message in the close dialog");
      await page.keyboard.press("Escape");
      await prompt.waitFor({ state: "detached" });
      assert.equal(await probe.evaluate((p) => p.getCount()), 0);
      assert.equal(
        await page.evaluate(() => window.desktopBridge!.echoWindow!.getCloseBehavior!()),
        "ask",
      );
      await probe.evaluate((p) => p.close());
      await prompt.getByRole("checkbox", { name: "Remember my choice" }).click();
      await prompt.getByRole("button", { name: "Keep running" }).click();
      await prompt.waitFor({ state: "detached" });
      assert.equal(
        await page.evaluate(() => window.desktopBridge!.echoWindow!.getCloseBehavior!()),
        "background",
      );
      assert.equal(await probe.evaluate((p) => p.getCount()), 1);
      await probe.evaluate((p) => p.close());
      await probe.evaluate(async (p) => {
        const until = Date.now() + 5000;
        while (p.getCount() < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
        if (p.getCount() !== 2)
          throw new Error("Saved close behavior did not move Echo to the background");
      });
      assert.equal(await prompt.count(), 0);
    } finally {
      await probe.evaluate((p) => p.restore());
      await probe.dispose();
    }
    await expectDistinctServers();
  }
  if (process.platform === "win32") await checkWindowsBadge(app!, page);
  await app!.close();
  app = undefined;
  page = await openWindow();
  await expectSelected(page, first.id);
  await expectRoute(page, "/echo/orbit");
  await expectDistinctServers();

  if (process.platform !== "darwin") {
    assert.equal(
      await page.evaluate(() => window.desktopBridge!.echoWindow!.getCloseBehavior!()),
      "background",
    );
    const main = await app!.browserWindow(page);
    await main.evaluate((win) => win.webContents.send("echo:window-event", { kind: "settings" }));
    const preference = page.getByRole("combobox", { name: "When closing Echo" });
    await preference.waitFor();
    await page.getByRole("button", { name: "Reset window close behavior to default" }).click();
    await page.waitForFunction(
      async () => (await window.desktopBridge!.echoWindow!.getCloseBehavior!()) === "ask",
    );
    await page.keyboard.press("Escape");
    await expectRoute(page, "/echo/orbit");
  }
  type Command = Parameters<NonNullable<DesktopBridge["manageEchoHost"]>>[0];
  const manage = (action: Command) =>
    page.evaluate((command) => window.desktopBridge!.manageEchoHost!(command), {
      ...action,
      id: second.id,
    });
  await manage({ kind: "start" });
  await expectDistinctServers();
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Manage workspaces" }).click();
  await goToWorkspaceSettings(page, second.name);
  const profiles = (checked: boolean, disabled = false) =>
    page.getByRole("switch", { name: profileLabel, checked, disabled });
  const dialog = page.getByRole("alertdialog");
  await profiles(false, true).waitFor();
  await checkPendingPicker(app!, page, second.id, temp, async () => {
    await page.getByRole("switch", { name: "Host this workspace on this computer" }).click();
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await profiles(false).waitFor();
    await page.waitForFunction(
      (id) => !window.desktopBridge!.getLocalEnvironmentBootstraps().some((host) => host.id === id),
      "echo:" + second.id,
    );
  });
  await profiles(false).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await profiles(false).click();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await profiles(true).waitFor();
  const changed = (await hosts(page)).find((host) => host.id === second.id);
  assert(changed && !changed.running && changed.agentProfile === "system");
  await manage({ kind: "backup" });
  await manage({ kind: "restore", confirmed: true });
  await manage({ kind: "delete", confirmed: true, name: second.name });
  assert((await hosts(page)).find((h) => h.id === second.id)?.archived);
  await manage({ kind: "unarchive" });
  assert.equal((await hosts(page)).find((h) => h.id === second.id)?.archived, false);
  assert.deepEqual(
    await page.evaluate(() =>
      window.desktopBridge!.getLocalEnvironmentBootstraps().map((h) => h.id),
    ),
    ["echo:" + first.id],
  );
  // The only running workspace is the selected one. Settings must remain usable
  // with no live backend, including for someone upgrading their Personal workspace.
  await page.goBack();
  await goToWorkspaceSettings(page, first.name);
  const hosting = page.getByRole("switch", { name: "Host this workspace on this computer" });
  await profiles(true, true).waitFor();
  await hosting.click();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await profiles(true).click();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await profiles(false).waitFor();
  await hosting.click();
  await profiles(false, true).waitFor();
  await page.waitForFunction(
    (id) =>
      window
        .desktopBridge!.getLocalEnvironmentBootstraps()
        .some((host) => host.id === "echo:" + id && host.httpBaseUrl && host.bootstrapToken),
    first.id,
  );
  if (process.platform !== "darwin") {
    const main = await app!.browserWindow(page);
    await main.evaluate((win) => win.webContents.send("echo:window-event", { kind: "settings" }));
    await page.getByRole("combobox", { name: "When closing Echo" }).click();
    await page.getByRole("option", { name: "Quit Echo", exact: true }).click();
    await page.waitForFunction(
      async () => (await window.desktopBridge!.echoWindow!.getCloseBehavior!()) === "quit",
    );
    const ended = app!.waitForEvent("close", { timeout: 20_000 });
    await main.evaluate((win) => win.close());
    await ended;
    app = undefined;
  }
  assert.deepEqual(errors, []);
  console.log(
    "Desktop onboarding, host isolation, draft and navigation restoration, close preferences, restart and recovery passed.",
  );
}

try {
  await exerciseWorkspaces();
} finally {
  if (app) await app.close().catch(() => app?.process().kill());
  Fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
