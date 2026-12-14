/**
 * Exercise the packaged Electron renderer and its real local backend with disposable state.
 * Run in an isolated graphical session, e.g. a Windows CI desktop or Xvfb on Linux.
 * Usage: node scripts/smoke-desktop-ui.ts --executable <path to unpacked Echo executable>
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type {
  Browser,
  Page,
} from "../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

const { chromium } = createRequire(
  new URL("../.build/t3code/apps/desktop/package.json", import.meta.url),
)("playwright-core");
const { values } = parseArgs({
  options: {
    executable: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
if (!values.executable) throw new Error("Specify --executable with the packaged Echo binary.");
const executable = Fs.realpathSync(values.executable);
const artifacts = Path.resolve(values["artifacts-dir"] ?? ".build/desktop-ui-smoke");
const timeout = 45_000;
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-ui-check-"));
const profile = Path.join(home, "profile");
const appData = Path.join(home, "config");
const data = Path.join(home, "echo");
const name = "Desktop smoke";
let browser: Browser | undefined;
let page: Page | undefined;
let child: ChildProcess | undefined;
let step = "launch";

function isolatedEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "SystemDrive",
    "COMSPEC",
    "PATHEXT",
    "WINDIR",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "ProgramData",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "LANG",
    "TERM",
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (process.platform === "win32" && env.SystemRoot) {
    // Keep provider discovery away from the developer's locally installed agent CLIs.
    const git = execFileSync("where.exe", ["git.exe"], {
      encoding: "utf8",
      windowsHide: true,
    }).split(/\r?\n/u)[0]!;
    env.PATH = [Path.dirname(git), Path.join(env.SystemRoot, "System32"), env.SystemRoot].join(";");
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    APPDATA: appData,
    LOCALAPPDATA: Path.join(home, "local"),
    XDG_CONFIG_HOME: appData,
    XDG_CACHE_HOME: Path.join(home, "cache"),
    XDG_DATA_HOME: Path.join(home, "data"),
    CODEX_HOME: Path.join(home, ".codex"),
    CLAUDE_CONFIG_DIR: Path.join(home, ".claude"),
    T3CODE_HOME: data,
    ECHO_HOME: data,
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_DISABLE_AUTO_UPDATE: "true",
    T3CODE_NO_BROWSER: "1",
  };
}

// The upstream release test uses the renderer's ephemeral CDP endpoint. Packaged Electron
// disables main-process inspection. Only accept the local endpoint from the child we launched.
function endpoint(app: ChildProcess) {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error("Renderer debugging endpoint unavailable.")),
      timeout,
    );
    app.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    app.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("Packaged app exited: " + code));
    });
    app.stderr?.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-4000);
      const match =
        /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)\s/iu.exec(
          output,
        );
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
  });
}

async function go(route: string) {
  step = "navigate to " + route;
  await page!.evaluate((hash) => {
    location.hash = hash;
  }, route);
  await page!.waitForURL((url) => url.hash === "#" + route);
}

async function shot(label: string) {
  Fs.mkdirSync(artifacts, { recursive: true });
  await page!.screenshot({ path: Path.join(artifacts, label + ".png"), timeout: 10_000 });
}

try {
  for (const folder of [profile, appData, data]) Fs.mkdirSync(folder, { recursive: true });
  child = spawn(
    executable,
    [
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      "--user-data-dir=" + profile,
      "--lang=en-US",
    ],
    {
      cwd: home,
      stdio: ["ignore", "ignore", "pipe"],
      env: isolatedEnvironment(),
      windowsHide: true,
    },
  );
  const launched: Browser = await chromium.connectOverCDP(await endpoint(child), { timeout });
  browser = launched;
  const context = launched.contexts()[0];
  assert(context, "Missing renderer context.");
  page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout }));
  page.setDefaultTimeout(timeout);
  page.setDefaultNavigationTimeout(timeout);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message.slice(0, 240)));
  step = "verify the isolated Echo renderer";
  await page.waitForURL((url) => url.protocol === "echo:" && url.hostname === "app");
  // The protocol URL is available before the cold-start redirect to the Root Board.
  await page.locator("[data-board-scroll]").first().waitFor();
  await go("/settings/spaces");
  step = "verify the empty Spaces overview";
  const overview = page.locator("[data-settings-page-scroll]");
  await overview.getByText("No spaces yet", { exact: true }).waitFor();
  await overview.getByRole("button", { name: "Space scope: All spaces", exact: true }).waitFor();
  const environment = overview.locator('button[aria-label^="Environment scope:"]');
  assert.equal(await environment.count(), 0, "The Space directory belongs to the Master");
  await shot("00-spaces-overview");
  step = "create a Space in native settings";
  await overview.getByRole("button", { name: "Add space", exact: true }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create Space", exact: true }).click();
  const details = page.locator("[data-space-settings-id]");
  await details.waitFor();
  assert.equal(await environment.count(), 0, "Space edits must not expose a machine target");
  await details
    .locator('[data-slot="alert"][data-variant="info"]')
    .filter({ hasText: "Master" })
    .waitFor();
  const id = await details.getAttribute("data-space-settings-id");
  assert(id && /^space_[a-z\d-]+$/iu.test(id), "Missing canonical Space ID.");
  assert.equal(new URL(page.url()).hash, "#/settings/spaces?spaceId=" + id);
  step = "open the native icon picker from Space settings";
  await shot("00-space-detail");
  await details.getByRole("button", { name: "Choose a space icon", exact: true }).click();
  const iconDialog = page.getByRole("dialog", { name: "Choose Space icon" });
  await iconDialog.getByRole("button", { name: "Cancel" }).click();
  await iconDialog.waitFor({ state: "hidden" });
  step = "upload and save a Space image";
  const icon = await details.locator("[data-space-icon]").first().screenshot();
  await details.locator("[data-space-image]").setInputFiles({
    name: "monogram.png",
    mimeType: "image/png",
    buffer: icon,
  });
  await details.getByRole("button", { name: "Save image", exact: true }).click();
  const waitForIcon = () =>
    page!.waitForFunction(
      ([width, height]) => {
        const image = document.querySelector<HTMLImageElement>(
          '[data-space-settings-id] [data-space-icon="image"] img',
        );
        return image?.naturalWidth === width && image?.naturalHeight === height;
      },
      [icon.readUInt32BE(16), icon.readUInt32BE(20)],
    );
  await waitForIcon();
  await shot("01-space-settings");
  step = "reload the Space settings deep link";
  await page.reload({ waitUntil: "domcontentloaded" });
  await details.waitFor();
  assert.equal(await details.getAttribute("data-space-settings-id"), id);
  assert.equal(await details.getByLabel("Space name", { exact: true }).inputValue(), name);
  await waitForIcon();
  step = "edit the Space and verify the next click survives saving on blur";
  const spaceName = details.getByLabel("Space name", { exact: true });
  const pin = details.getByRole("switch", { name: "Pin space", exact: true });
  await spaceName.fill(name + " draft");
  await spaceName.press("Escape");
  assert.equal(await spaceName.inputValue(), name);
  await spaceName.fill(name + " edited");
  await pin.click();
  await overview
    .getByRole("button", { name: "Space scope: " + name + " edited", exact: true })
    .waitFor();
  await details.getByRole("switch", { name: "Pin space", checked: true }).waitFor();
  await spaceName.fill(name);
  await spaceName.press("Enter");
  await overview.getByRole("button", { name: "Space scope: " + name, exact: true }).waitFor();
  step = "archive and restore the Space";
  const archive = details.getByRole("button", { name: "Archive", exact: true });
  await archive.click();
  await details.getByRole("button", { name: "Unarchive", exact: true }).click();
  await archive.waitFor();
  await waitForIcon();
  step = "set up the first Space board from Settings";
  await details.getByRole("button", { name: "Set up board", exact: true }).click();
  const setup = page.locator("[data-board-setup]");
  await setup.getByRole("button", { name: "Start with blank canvas", exact: true }).waitFor();
  await setup.getByRole("button", { name: "Create default board", exact: true }).click();
  await page.locator("[data-board-grid]").waitFor();
  await page.getByRole("button", { name: "Space settings for " + name, exact: true }).click();
  await details.waitFor();
  step = "select a new default board";
  await details.getByLabel("New board name", { exact: true }).fill("Deployment");
  await details.getByRole("button", { name: "Create board", exact: true }).click();
  await details.getByRole("button", { name: "Make default", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector("#space-boards button")?.textContent === "Deployment",
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await details.waitFor();
  step = "open the Space Board from Settings";
  await details.getByRole("button", { name: "Open Space", exact: true }).click();
  await page.waitForURL((url) => url.hash === "#/echo/spaces/" + id);
  await page.locator("[data-board-scroll]").first().waitFor();
  await page.getByRole("button", { name: "Deployment", exact: true, pressed: true }).waitFor();
  step = "create the first goal from the Space toolbar";
  const sidebar = page.locator("[data-app-sidebar]");
  const goalsButton = sidebar.locator('[data-goal-switcher][aria-label="Goals"]');
  const goalsPicker = page.locator("[data-goal-scope-picker]");
  await goalsButton.click();
  const addGoal = goalsPicker.getByRole("option", { name: "Add goal", exact: true });
  await addGoal.waitFor();
  assert.equal(await goalsPicker.getByRole("option").count(), 2);
  assert.equal(await sidebar.locator('[data-sidebar-section="goals"]').count(), 0);
  await addGoal.click();
  const newGoal = page.getByRole("dialog", { name: "New goal", exact: true });
  const goalTitle = "Verify the release on Windows";
  await newGoal.locator("#echo-new-goal-title").fill(goalTitle);
  await newGoal.getByRole("switch", { name: "Continuous loop" }).uncheck();
  await newGoal.getByRole("button", { name: "Create goal", exact: true }).click();
  await page.waitForURL((url) => url.hash.startsWith("#/echo/spaces/" + id + "/goals/"));
  const currentGoal = new URL(page.url()).hash;
  await page.reload({ waitUntil: "domcontentloaded" });
  await sidebar.locator('[data-sidebar-row^="goal:"][aria-current="page"]').waitFor();
  assert.equal(new URL(page.url()).hash, currentGoal);
  await goalsButton.click();
  await goalsPicker.getByRole("option", { name: goalTitle, selected: true }).waitFor();
  await shot("01-goal-picker");
  await goalsPicker.getByRole("option", { name: "All goals", exact: true }).click();
  await page.waitForURL((url) => url.hash === "#/echo/spaces/" + id);
  await page.getByRole("button", { name: "Deployment", exact: true, pressed: true }).waitFor();
  await page.getByRole("button", { name: "Board", exact: true, pressed: false }).click();
  await page.waitForURL((url) => url.hash === "#/echo/spaces/" + id + "/boards/board");
  await shot("02-space-board");
  step = "open Orbit from the Space Board";
  await page.locator("[data-echo-overview-trigger]").first().click();
  await page.locator("[data-echo-orbit-view]").waitFor();
  assert.match(new URL(page.url()).hash, /^#\/echo\/orbit(?:\/|$|\?)/u);
  assert.equal(new URL(page.url()).hash, "#/echo/orbit/spaces/" + id + "?board=board");
  await go("/echo/orbit");
  await page
    .locator('[data-echo-orbit-view][data-orbit-level="root"] [data-orbit-canvas]')
    .waitFor();
  await shot("03-orbit-root");
  await go("/echo/orbit/spaces/" + id);
  await page.locator("[data-orbit-space-view]").waitFor();
  await shot("04-orbit-space");
  step = "reload the Space in Orbit";
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("[data-orbit-space-view]").waitFor();
  assert.equal(new URL(page.url()).hash, "#/echo/orbit/spaces/" + id);
  step = "upgrade a saved Alpha 5 Space URL in Electron hash history";
  await page.evaluate((spaceId) => {
    history.replaceState(history.state, "", "#/echo/projects/" + spaceId + "/boards/board");
  }, id);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/echo/spaces/" + id + "/boards/board");
  step = "find Space boards with the native settings search";
  await page.getByRole("button", { name: "Space settings for " + name, exact: true }).click();
  await details.waitFor();
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("Space boards");
  await page.locator("#settings-search-result-space-boards").waitFor();
  await search.press("Enter");
  await page.waitForFunction((id) => {
    const boards = document.querySelector("#space-boards");
    return (
      location.hash === "#/settings/spaces?spaceId=" + id &&
      boards !== null &&
      boards.getBoundingClientRect().top < innerHeight - 80
    );
  }, id);
  await shot("05-settings-search");
  assert.deepEqual(errors, [], "Uncaught renderer errors");
  console.log(
    "Packaged desktop UI passed Space creation, edits, pinning, archive and restore, image upload, Settings search, goal creation and selection, default board changes, Orbit and saved hash navigation.",
  );
} catch (error) {
  console.error("Desktop UI check failed at " + step);
  if (page) {
    console.error("Renderer route", page.url().split("?")[0]?.slice(0, 180));
    await shot("failure").catch(() => undefined);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child!.once("exit", resolve));
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } catch {
        child.kill();
      }
    } else {
      child.kill();
    }
    await Promise.race([exited, delay(5000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  // Electron helpers can retain Chromium profile handles for a moment after process exit.
  await Fs.promises.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
