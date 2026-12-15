/** Validate the same seeded workspace users get from npm run demo, with a disposable profile. */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { seedAndPairDemo } from "../../scripts/demo/workspace.ts";
import { launchFixture } from "../../scripts/offline/provider.ts";
import { verifyFixtureTurns } from "../../scripts/offline/turns.ts";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";
import { verifyActionPager, verifyQueueSizes, verifyStepAnswers } from "./actions.ts";
import {
  locateBoardEditor,
  verifyBoardLayoutAcrossSurfaces,
  verifyBoardLayoutCapability,
  verifyBoardLayoutOnPhone,
  verifyBoardMixedRows,
  verifyBoardMovesAndHistory,
  verifyBoardResizeAndGaps,
  verifyBoardStacks,
} from "./board-layout.ts";
import {
  verifyBlankSpaceBoard,
  verifyBoardHeader,
  verifySeededRootBoard,
  verifyUsageWidget,
} from "./boards.ts";
import { verifyMinimizedComposer } from "./composer.ts";
import {
  verifyOrchestratorHostLoss,
  verifyOrchestratorOffline,
  verifyRootBudgets,
  verifyWorkspacePause,
} from "./orchestrator.ts";
import {
  verifyArrangeSpaces,
  verifyLongPickers,
  verifyScopePickerRows,
  verifySpaceSwitcher,
  verifyTitleMenus,
} from "./pickers.ts";
import {
  verifyCloneAndFolderProjects,
  verifyMembershipAfterRestart,
  verifyOpenSpaceFromSettings,
  verifyProjectCreation,
  verifyProjectLinking,
  verifyScopedProjectCreation,
  verifySharedProjectThreads,
} from "./projects.ts";
import {
  verifyOrchestratorModelSetting,
  verifyScopedSettings,
  verifySpaceAutomationSettings,
  verifySpaceDirectory,
} from "./settings.ts";
import { verifySidebarBaseline, verifySidebarControls, verifySidebarGrouping } from "./sidebar.ts";
import { verifyColdStartup } from "./startup.ts";
import {
  createDemoSession,
  locateWorkspaceControls,
  shot,
  type Browser,
  type Page,
} from "./support.ts";
import { verifyWidgetBuildDraft } from "./widgets.ts";
import { createScenarioRunner } from "../shared/scenario.ts";
import { getFreePort } from "../../scripts/shared/server-process.ts";
import {
  findBrowserExecutable,
  loadPlaywright,
  offlineBrowserArgs,
} from "../../scripts/shared/browser.ts";

const { chromium } = loadPlaywright();
let port = await getFreePort();
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-check-"));
const launchDemo = () => launchFixture(home, port);
let server = launchDemo();
const stopServer = () => server.finish();
let browser: Browser | undefined;
let page: Page | undefined;
const errors: string[] = [];
let fixtureCookie = "";
async function waitForPairingLink() {
  const { browserLaunchUrl, sessionCookie } = await seedAndPairDemo(server, home, port);
  fixtureCookie = sessionCookie;
  return browserLaunchUrl;
}
const scenario = createScenarioRunner("demo", async () => {
  if (!page) return null;
  const size = page.viewportSize();
  return new URL(page.url()).pathname + (size ? " at " + size.width + "x" + size.height : "");
});
try {
  const link = await waitForPairingLink();
  browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
    env: offlineEnvironment(Path.join(home, "browser")),
    args: offlineBrowserArgs,
  });
  page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  page.context().on("request", (request) => server.browserRequest(request.url()));
  page.on("websocket", (socket) => server.browserRequest(socket.url()));
  page.setDefaultTimeout(18_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(link);
  await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  let base = new URL(link).origin;
  let demo = createDemoSession(page, base, home);
  const controls = locateWorkspaceControls(page);

  await scenario(
    "Startup",
    "A cold load paints one splash and one loading state, in Orbit and on the Board",
    () => verifyColdStartup(demo),
  );
  await scenario("Boards", "The seeded Root Board renders with its Spaces", () =>
    verifySeededRootBoard(demo),
  );
  await scenario(
    "Orchestrator composer",
    "The minimized Board composer is a single glass pill that opens the conversation",
    () => verifyMinimizedComposer(demo.page, "board"),
  );
  await scenario("Widgets", "The Usage widget links to usage and returns to the Board", () =>
    verifyUsageWidget(demo.page),
  );
  await scenario(
    "Sidebar",
    "Pending Actions stay sticky above the Spaces list and its rows can be collapsed",
    () => verifySidebarControls(demo.page, "spaces"),
  );
  await scenario(
    "Sidebar",
    "Rows can be dragged, grouped, renamed and collapsed, and groups survive in Orbit",
    () => verifySidebarGrouping(demo.page, base),
  );
  await scenario(
    "Actions",
    "The queue handles 0 to 500 Actions, keeps its position and supports snooze and Undo",
    () => verifyQueueSizes(demo.page, base),
  );
  await scenario(
    "Navigation",
    "Title menus search and switch conversations within the right Space, including Orbit History",
    () => verifyTitleMenus(demo.page, base),
  );
  await scenario(
    "Boards",
    "The Root Board header offers Back, Forward and the Echo home at every width",
    () => verifyBoardHeader(demo.page, "Root", null),
  );
  await scenario(
    "Widgets",
    "A widget builder draft keeps its icon and description until it is cancelled",
    () => verifyWidgetBuildDraft(demo.page),
  );
  const { actionId, queuedId } = await scenario(
    "Sidebar",
    "The sidebar shows the seeded Actions and Spaces without placeholders or channel artwork",
    () => verifySidebarBaseline(demo, controls),
  );
  await scenario(
    "Navigation",
    "The Space picker searches, pins and opens Orchestrators, Boards, Goals and settings",
    () => verifySpaceSwitcher(demo.page, controls.spaces, controls.projects),
  );
  await scenario(
    "Projects",
    "A new Project opens a native draft that is not assigned to any Space",
    () => verifyProjectCreation(demo, controls),
  );
  await scenario(
    "Navigation",
    "Project and Space picker rows share one layout, and a Space row opens its settings",
    () => verifyScopePickerRows(demo, controls),
  );
  await scenario(
    "Projects",
    "An existing Project can be linked to two Spaces but only once to each",
    () => verifyProjectLinking(demo, controls),
  );
  await scenario("Settings", "The Space directory lists every Space and offers to add one", () =>
    verifySpaceDirectory(demo, controls),
  );
  const { settingsPath, scopedUrl, projectUrl } = await scenario(
    "Settings",
    "Space settings keep the native scope and match the layout of Project settings",
    () => verifyScopedSettings(demo, controls),
  );
  await scenario(
    "Settings",
    "The Orchestrator model setting offers the ready provider, or its setup when none is ready",
    () => verifyOrchestratorModelSetting(demo, controls, scopedUrl, projectUrl),
  );
  await scenario(
    "Settings",
    "Worker automation can be changed per Space while mandatory approvals stay fixed",
    () => verifySpaceAutomationSettings(demo, controls, settingsPath),
  );
  const { spaceUrl, spaceId } = await scenario(
    "Spaces",
    "Open Space leaves Settings for the Space Board, on a phone and on a desktop",
    () => verifyOpenSpaceFromSettings(demo, controls),
  );
  await scenario("Projects", "A Project created inside a Space belongs to that Space only", () =>
    verifyScopedProjectCreation(demo, controls, spaceUrl),
  );
  await scenario(
    "Native threads",
    "A thread shows its Space only when its Project belongs to exactly one, down to 320 pixels",
    () => verifySharedProjectThreads(demo, controls, spaceId),
  );
  await scenario(
    "Actions",
    "The Action pager and options tray fit a small phone and a short landscape window",
    () => verifyActionPager(demo, queuedId),
  );
  await scenario(
    "Actions",
    "A multi-step Action keeps custom answers between Orbit, Ask and the standard view, then saves them",
    () => verifyStepAnswers(demo, actionId),
  );
  await scenario("Orbit", "Arrange Spaces lists each Space with an aligned icon and label", () =>
    verifyArrangeSpaces(demo),
  );

  await scenario(
    "Orchestrator",
    "A stopped workspace host shows one native reconnect control",
    () => verifyOrchestratorHostLoss(demo.page, base, stopServer),
  );
  await page.goto("about:blank");
  // Windows can keep the old listener's port unavailable after shutdown.
  // Keep the workspace, but verify persistence from a freshly paired origin.
  port = await getFreePort();
  server = launchDemo();
  const restartLink = await waitForPairingLink();
  base = new URL(restartLink).origin;
  demo = createDemoSession(page, base, home);
  await page.context().clearCookies();
  await page.goto(restartLink);
  await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  await scenario(
    "Workspace settings",
    "Reopening an existing demo and visiting Settings keeps the Orchestrator reachable",
    async () => {
      await demo.go("/settings/workspaces");
      await demo.page.getByRole("button", { name: /Current workspace/ }).waitFor();
      await demo.go("/echo/orchestrator");
      await demo.page.locator("[data-echo-orchestrator-chat]").waitFor();
      server.assertIsolated();
    },
  );
  await scenario(
    "Projects",
    "Space memberships survive a server restart, and unlinking one Space keeps the other",
    () => verifyMembershipAfterRestart(demo, controls, settingsPath),
  );
  await scenario(
    "Projects",
    "A repository can be cloned and a plain folder opened as Projects, then reused across Spaces",
    () => verifyCloneAndFolderProjects(demo, controls),
  );
  const spacePath = new URL(spaceUrl);
  await scenario("Navigation", "Space and Goal pickers stay usable with very long lists", () =>
    verifyLongPickers(demo.page, base + spacePath.pathname + spacePath.search + spacePath.hash),
  );
  await scenario(
    "Boards",
    "An older server without row layouts leaves the Board and widget widths read-only",
    () => verifyBoardLayoutCapability(demo.page, base),
  );

  const editor = locateBoardEditor(demo.page);
  await scenario(
    "Board layout",
    "Widgets move by drag or keyboard, a cancelled or rejected edit changes nothing, and history undoes each step",
    () => verifyBoardMovesAndHistory(demo.page, base, editor),
  );
  const height = await scenario(
    "Board layout",
    "Widgets resize from their edges, rows take gaps, and a hidden widget returns at its size",
    () => verifyBoardResizeAndGaps(demo.page, editor),
  );
  await scenario(
    "Board layout",
    "A saved layout reflows to one column on a phone and can be edited there by touch",
    () => verifyBoardLayoutOnPhone(demo.page, editor, height),
  );
  await scenario(
    "Board layout",
    "The same layout is edited from Orbit and the widget library, and gaps collapse on a tablet",
    () => verifyBoardLayoutAcrossSurfaces(demo.page, base, editor, height),
  );
  await scenario(
    "Board layout",
    "A widget can be stacked under a shorter neighbour beside a tall one",
    () => verifyBoardStacks(demo.page, editor),
  );
  await scenario(
    "Board layout",
    "Stacks accept partial rows, side-by-side placement and mixed widths, then reset",
    () => verifyBoardMixedRows(demo.page, editor),
  );
  await scenario(
    "Boards",
    "A Space without a Board starts from a blank canvas, also in Orbit",
    () => verifyBlankSpaceBoard(demo.page, base),
  );
  await scenario("Orchestrator", "Root budget changes and resets survive reload", () =>
    verifyRootBudgets(demo.page, base),
  );
  await scenario(
    "Orchestrator",
    "Worker permissions and workspace pause are available from Root",
    () => verifyWorkspacePause(demo.page, base),
  );
  await scenario(
    "Orchestrator",
    "Event stream and workspace outages show one connection notice and recover",
    () => verifyOrchestratorOffline(demo.page, base),
  );
  assert.deepEqual(errors, [], "Renderer errors");
  await verifyFixtureTurns(server, base, fixtureCookie);
} catch (error) {
  if (page) {
    await shot(page, "failure").catch(() => undefined);
    console.error("At", new URL(page.url()).pathname);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  try {
    await stopServer();
  } finally {
    await Fs.promises.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}
