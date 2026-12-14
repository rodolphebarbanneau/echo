/** Full browser coverage for workspace onboarding using an isolated native T3 host. */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import type {
  Browser,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { seedAndPairDemo } from "../../scripts/demo/workspace.ts";
import { launchFixture } from "../../scripts/offline/provider.ts";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";
import { getFreePort } from "../../scripts/shared/server-process.ts";
import {
  findBrowserExecutable,
  loadPlaywright,
  offlineBrowserArgs,
} from "../../scripts/shared/browser.ts";

const { chromium } = loadPlaywright();
const port = await getFreePort();
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-workspace-check-"));
const artifacts = Path.resolve(process.env.ECHO_E2E_SHOTS_DIR || ".build/workspace-check");
Fs.mkdirSync(artifacts, { recursive: true });
const server = launchFixture(home, port);
let browser: Browser | undefined;
let current: Page | undefined;
const errors: string[] = [];
const watch = (page: Page) => {
  current = page;
  page.context().on("request", (request) => server.browserRequest(request.url()));
  page.on("websocket", (socket) => server.browserRequest(socket.url()));
  page.on("pageerror", (error) => errors.push(error.name));
  page.setDefaultTimeout(30_000);
  return page;
};
const shot = async (label: string) => {
  await current!.screenshot({ path: Path.join(artifacts, label + ".png"), animations: "disabled" });
  assert(
    await current!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    label + " overflow",
  );
};
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
try {
  const {
    baseUrl: base,
    browserLaunchUrl,
    sessionCookie,
  } = await seedAndPairDemo(server, home, port);
  const rpc = async (method: string, payload: object = {}) => {
    const res = await fetch(base + "/api/echo/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({ method, payload }),
    });
    assert.equal(res.status, 200, method);
    return (await res.json()).result;
  };
  browser = (await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
    env: offlineEnvironment(Path.join(home, "browser")),
    args: offlineBrowserArgs,
  })) as Browser;
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  const page = watch(await desktop.newPage());
  await page.goto(browserLaunchUrl);
  await page.waitForURL((url) => url.pathname === "/echo");
  await page.waitForFunction(
    () => !!JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}").selected,
  );
  const sibling = await desktop.newPage();
  sibling.on("websocket", (socket) => server.browserRequest(socket.url()));
  sibling.on("pageerror", (error) => errors.push(error.name));
  await sibling.goto(base + "/echo");
  await sibling.getByText("By space", { exact: true }).first().waitFor();
  await page.goto(base + "/welcome");
  await button(page, "Create a workspace").waitFor();
  await shot("01-welcome");
  await button(page, "Create a workspace").click();
  assert(await button(page, /This computer/).isDisabled());
  await button(page, "Set up a new server").click();
  await page.getByLabel("Public HTTPS address").fill("https://team.example.com");
  await button(page, "Connect and verify").waitFor();
  await page.getByLabel("SSH destination (optional)").fill("host; exit");
  await page.getByText("Use an SSH host alias or user@host.").waitFor();
  await page.getByLabel("SSH destination (optional)").fill("deploy@team");
  await page.getByText(/npm run workspace:provision -- --host deploy@team/).waitFor();
  await page.getByText(/docker --host ssh:\/\/deploy@team exec/).waitFor();
  await button(page, "Back").click();
  await button(page, "Back").click();
  await button(page, "Connect to a workspace").click();
  await button(page, /Connected/)
    .first()
    .click();
  await button(page, "Connect").waitFor();
  await shot("02-verify");
  await sibling.reload();
  await sibling.getByText("By space", { exact: true }).first().waitFor();
  assert.equal(new URL(sibling.url()).pathname, "/echo");
  await sibling.close();
  await page.reload();
  await button(page, "Connect").click();
  await page.waitForURL((url) => url.pathname === "/echo");
  await page.goto(base + "/settings/workspaces");
  await button(page, /Current workspace/).click();
  // An administrator on another device changes the name while this window
  // edits only the icon. Saving the icon must not undo the external rename.
  await page.getByLabel("Workspace icon").fill("PT");
  await rpc("echo.workspace.update", {
    mutationId: "workspace_rename_from_another_device",
    name: "Product team",
    icon: null,
  });
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>('input[aria-label="Workspace name"]')?.value ===
      "Product team",
  );
  assert.equal(await page.getByLabel("Workspace icon").inputValue(), "PT");
  await button(page, "Save").click();
  await button(page, "Save").waitFor({ state: "hidden" });
  assert.equal((await rpc("echo.hello")).workspaceName, "Product team");
  assert.equal((await rpc("echo.hello")).workspaceIcon, "PT");
  await page.reload();
  await page.locator('input[aria-label="Workspace name"]').waitFor();
  assert.equal(await page.getByLabel("Workspace name").inputValue(), "Product team");
  await shot("03-settings");
  console.log(
    "[workspaces] Verified welcome, restart during verification, host metadata and persistence.",
  );
  await page.goto(base + "/settings/connections");
  await button(page, "Add machine").first().waitFor();
  await page.getByText("Map", { exact: true }).first().click();
  await page.getByText("This device", { exact: true }).first().waitFor();
  await shot("04-map");
  await page.getByText("List", { exact: true }).first().click();
  await page.getByText(/Choose “Add machine” to pair/).waitFor();
  await shot("05-list");
  await button(page, "Add machine").first().click();
  const connectDevice = page.getByRole("checkbox", { name: "Connect this device" });
  const allowExecution = page.getByRole("checkbox", { name: "Allow workspace execution" });
  const fileReads = page.getByRole("checkbox", { name: "Read project files" });
  const sourceWrites = page.getByRole("checkbox", { name: "Write to source control" });
  await allowExecution.waitFor();
  assert(await connectDevice.isChecked());
  assert(await allowExecution.isChecked());
  assert(!(await fileReads.isChecked()));
  assert(!(await sourceWrites.isChecked()));
  await fileReads.click();
  assert(await fileReads.isChecked());
  assert(!(await sourceWrites.isChecked()));
  await allowExecution.click();
  await fileReads.waitFor({ state: "hidden" });
  assert(await connectDevice.isChecked());
  assert(!(await allowExecution.isChecked()));
  await page.getByRole("textbox", { name: "Host", exact: true }).waitFor();
  // Neither opt-out can silently enable the other capability.
  await connectDevice.click();
  assert(!(await connectDevice.isChecked()));
  assert(!(await allowExecution.isChecked()));
  await page.getByText("Choose at least one way to use this machine.").waitFor();
  await page.getByRole("textbox", { name: "Host", exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.getByLabel("Execution pairing link", { exact: false }).count(), 0);
  await allowExecution.click();
  assert(!(await connectDevice.isChecked()));
  assert(!(await fileReads.isChecked()));
  assert(!(await sourceWrites.isChecked()));
  await page.getByLabel("Execution pairing link", { exact: false }).fill("unused");
  await allowExecution.click();
  assert(!(await connectDevice.isChecked()));
  assert(!(await allowExecution.isChecked()));
  await allowExecution.click();
  assert.equal(await page.getByLabel("Execution pairing link", { exact: false }).inputValue(), "");
  await page.keyboard.press("Escape");
  await allowExecution.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    localStorage.setItem("echo.workspaces.v2", "{");
  });
  await page.goto(base + "/echo");
  await page.getByText("Recover workspace settings").waitFor();
  await button(page, "Restore previous list").click();
  await page.waitForLoadState("domcontentloaded");
  await page.goto(base + "/echo");
  await page.waitForFunction(
    () => !!JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}").selected,
  );
  await page.evaluate(() => {
    const key = "echo.workspaces.v2";
    const profile = JSON.parse(localStorage.getItem(key)!);
    profile.selected = "unreachable";
    profile.entries.push({
      ...profile.entries[0],
      id: profile.selected,
      name: "Offline workspace",
    });
    localStorage.setItem(key, JSON.stringify(profile));
    sessionStorage.removeItem("echo.activeWorkspace.v2");
  });
  await page.goto(base + "/echo");
  await page.getByText("Reconnect to Offline workspace", { exact: true }).waitFor();
  await shot("06-unavailable");
  await button(page, "Switch workspace").click();
  await button(page, /Connected/)
    .first()
    .click();
  await button(page, "Connect").click();
  await page.waitForURL((url) => url.pathname === "/echo");
  console.log(
    "[workspaces] Verified native environment views, damaged profile recovery and explicit offline switching.",
  );
  const issued = await rpc("echo.fleet.enrolDevice", {
    mutationId: "workspace_mobile_check",
    label: "Phone",
  });
  const mobile = watch(
    await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    }),
  );
  const invitation = new URL(issued.credentials[0].pairingUrl);
  await mobile.goto(base + "/pair" + invitation.hash);
  await button(mobile, "Connect").waitFor();
  await mobile.getByText("Product team", { exact: true }).first().waitFor();
  assert.equal(await mobile.getByRole("switch").count(), 0);
  assert.equal(await mobile.getByText(/Permissions have changed/).count(), 0);
  await shot("07-mobile-invite");
  await button(mobile, "Connect").click();
  await mobile.waitForURL((url) => url.pathname === "/echo");
  await mobile.getByText("By space", { exact: true }).first().waitFor();
  await shot("08-mobile-board");
  await rpc("echo.fleet.revokeDevice", {
    mutationId: "workspace_mobile_revoke",
    deviceId: issued.device.id,
  });
  await mobile.waitForFunction(
    () =>
      location.pathname === "/pair" || document.body.innerText.includes("Reconnect your account"),
  );
  assert.equal(await mobile.getByText("By space", { exact: true }).count(), 0);
  assert.equal((await rpc("echo.hello")).workspaceName, "Product team");
  assert.deepEqual(errors, []);
  console.log(
    "[workspaces] Verified mobile invitation, explicit confirmation and restricted access.",
  );
} catch (error) {
  await shot("failure").catch(() => undefined);
  throw error;
} finally {
  await browser?.close();
  await server.finish();
  Fs.rmSync(home, { recursive: true, force: true });
}
