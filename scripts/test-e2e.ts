/**
 * Offline end-to-end check of the built Echo web client.
 *
 * Starts a real Echo server on the synthetic provider, pairs a headless browser with it and walks
 * the product feature by feature. The scenarios share one workspace and run in order: later ones
 * build on the Spaces, Goals, widgets and Actions that earlier ones created.
 */
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { launchFixture } from "./fixture-provider.ts";
import { createScenarioRunner } from "./scenarios/scenario-runner.ts";
import {
  createReviewAction,
  verifyActionBesideSpace,
  verifyActionDetail,
  verifySnoozedActions,
} from "./scenarios/e2e/actions.ts";
import {
  returnToRootBoard,
  verifyBoardEditing,
  verifyCustomBoardLifecycle,
  verifyEmptyRootBoard,
  verifyKeyboardShortcutsDialog,
  verifyPopulatedRootBoard,
  verifyResponsiveRootBoard,
} from "./scenarios/e2e/boards.ts";
import { openBrowser, type CdpPage } from "./scenarios/e2e/browser.ts";
import { verifyComposerEntry } from "./scenarios/e2e/composer.ts";
import { verifyGoalPage, verifyNewGoalDialog } from "./scenarios/e2e/goals.ts";
import { verifySpacePicker } from "./scenarios/e2e/navigation.ts";
import {
  enterOrbitFromRootBoard,
  verifyOrbitClusters,
  verifyOrbitFocus,
  verifyOrbitLayoutMenu,
  verifyOrbitReloadKeepsSpaces,
  verifyOrbitRoot,
  verifyOrbitSpaceArtwork,
} from "./scenarios/e2e/orbit/overview.ts";
import {
  exitOrbit,
  verifyOrbitBoardFace,
  verifyOrbitConversation,
  verifyOrbitScreenSizes,
  verifyOrbitSettingsBackdrop,
} from "./scenarios/e2e/orbit/presentation.ts";
import {
  verifyOrbitActionStage,
  verifyOrbitGoalView,
  verifyOrbitSpaceView,
} from "./scenarios/e2e/orbit/space.ts";
import {
  verifyCompletedTurnOnSpaceRow,
  verifyRootOrchestrator,
  verifyRootOrchestratorIsolation,
} from "./scenarios/e2e/orchestrator.ts";
import { pairInBrowser, verifyBrandAssets, verifyPairingScreen } from "./scenarios/e2e/pairing.ts";
import {
  verifySettingsBackdrop,
  verifySettingsPages,
  verifySidebarAppearance,
} from "./scenarios/e2e/settings.ts";
import {
  verifySpaceAppearance,
  verifySpaceBoardSetup,
  verifySpaceOrchestrator,
  verifySpaceRulesInSettings,
  verifySpaceSettingsOverview,
} from "./scenarios/e2e/spaces.ts";
import { assert, type E2eSession } from "./scenarios/e2e/support.ts";
import { verifyNativeThread, verifyScratchDraft } from "./scenarios/e2e/threads.ts";
import {
  verifyDelegatedWidgetBuild,
  verifyWidgetPlacementAndReset,
  verifyWidgetRoutes,
  verifyWidgetStudioAndLibrary,
} from "./scenarios/e2e/widgets.ts";
import { seedLoftlineWorkspace, seedOrbitWorkspace } from "./scenarios/e2e/workspace-data.ts";
import { getFreePort } from "./server-process.ts";

const REPO_ROOT = Path.resolve(import.meta.dirname, "..");
const WEB_CLIENT = Path.join(REPO_ROOT, ".build", "t3code", "apps", "web", "dist", "index.html");

async function main(): Promise<void> {
  assert(Fs.existsSync(WEB_CLIENT), `Built web client missing at ${WEB_CLIENT}`);
  const port = await getFreePort();
  const dataRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-e2e-srv-"));
  const baseDir = Path.join(dataRoot, "t3");
  const echoHome = Path.join(dataRoot, "echo");
  Fs.mkdirSync(baseDir, { recursive: true });
  Fs.mkdirSync(echoHome, { recursive: true });

  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`[e2e] Starting Echo Master on ${baseUrl}...`);
  const fixture = launchFixture(dataRoot, port, "e2e");
  const { waitForPairing } = fixture;
  let page: CdpPage | null = null;
  const scenario = createScenarioRunner(
    "e2e",
    async () =>
      page &&
      page.eval<string>(
        "location.pathname + location.search + ' at ' + innerWidth + 'x' + innerHeight",
      ),
  );
  try {
    const pairingToken = await waitForPairing();
    await scenario("Branding", "The server serves Echo's favicon and bundled Inter font", () =>
      verifyBrandAssets(baseUrl),
    );

    page = await openBrowser(fixture.browserRequest, 1440, 900);
    const session: E2eSession = { page, baseUrl, echoHome, baseDir, fixture };

    await scenario("Pairing", "The pairing screen carries Echo branding and no upstream name", () =>
      verifyPairingScreen(session),
    );
    console.log("[e2e] PASS 1/11: Pairing screen carries clean Echo branding.");

    await scenario("Pairing", "Pairing in the browser connects Echo without a reload", () =>
      pairInBrowser(session, pairingToken),
    );
    console.log(
      "[e2e] PASS 2/11: Real in-browser pairing auto-connects Echo without manual reload.",
    );

    await scenario(
      "Boards",
      "An empty Root Board shows the floating composer, the Brief and the account menu",
      () => verifyEmptyRootBoard(session),
    );
    await scenario(
      "Orchestrator",
      "The Root Orchestrator opens full-stage with its details, work surfaces and Actions panel",
      () => verifyRootOrchestrator(session),
    );
    await scenario("Boards", "Leaving the Orchestrator restores the Root Board", () =>
      returnToRootBoard(session),
    );
    console.log(
      "[e2e] PASS 3/11: 2-column Board + floating Orchestrator composer + full-stage Orchestrator + Actions surface verified.",
    );

    await scenario(
      "Keyboard shortcuts",
      "Pressing ? on the Root Board opens the shortcuts dialog",
      () => verifyKeyboardShortcutsDialog(session),
    );
    console.log("[e2e] PASS 4/11: Global '?' keyboard shortcuts dialog works on Root Board.");

    await scenario(
      "Native threads",
      "The New thread picker starts a native draft without a Project",
      () => verifyScratchDraft(session),
    );
    console.log(
      "[e2e] PASS 5/11: Native New thread destination picker and scratch draft verified.",
    );

    const seeded = await scenario(
      "Workspace data",
      "A Space, Goal, check, rule and custom widget can be created through the live RPC",
      () => seedLoftlineWorkspace(session),
    );
    await scenario(
      "Boards",
      "A populated Root Board lists the quiet Space once and pairs wide widgets",
      () => verifyPopulatedRootBoard(session, seeded),
    );
    await scenario(
      "Orchestrator composer",
      "The compact Board composer opens the full conversation and keeps an unsent draft",
      () => verifyComposerEntry(session.page, "board"),
    );
    await scenario(
      "Boards",
      "Edit mode offers the widget gallery and reorders widgets by dragging",
      () => verifyBoardEditing(session),
    );
    await scenario("Boards", "A custom board can be created and then deleted from edit mode", () =>
      verifyCustomBoardLifecycle(session),
    );
    await scenario(
      "Spaces",
      "A new Space offers a default or blank board before placing widgets",
      () => verifySpaceBoardSetup(session, seeded),
    );
    await scenario("Spaces", "The Space picker lists shortcuts, Root and every Space", () =>
      verifySpacePicker(session.page, ["Loftline"], "e2e-04b-space-switcher"),
    );
    await scenario("Spaces", "New thread inside a Space opens that Space's Orchestrator", () =>
      verifySpaceOrchestrator(session, seeded),
    );
    await scenario("Goals", "The New goal dialog stacks its fields and saves a due date", () =>
      verifyNewGoalDialog(session),
    );
    await scenario("Spaces", "Space rules and automation are edited in native Settings", () =>
      verifySpaceRulesInSettings(session, seeded),
    );
    await scenario(
      "Spaces",
      "A Space's name, description, image and accent can be changed and found through settings search",
      () => verifySpaceAppearance(session.page, baseUrl, seeded.spaceId),
    );
    await scenario(
      "Sidebar",
      "Sidebar sections and row layouts can be customized, persisted and reset",
      () => verifySidebarAppearance(session.page, baseUrl),
    );
    await scenario(
      "Spaces",
      "Space settings list every Space and keep the native Project scope intact",
      () => verifySpaceSettingsOverview(session.page, baseUrl, seeded.spaceId),
    );
    await scenario("Goals", "The Goal page shows its checks, due date and edit-only controls", () =>
      verifyGoalPage(session, seeded),
    );
    console.log(
      "[e2e] PASS 6/11: Space, Goal, Check edit, Rules, and Board flows verified end-to-end.",
    );

    const rootAuthHeader = await scenario(
      "Orchestrator",
      "The Root Orchestrator runs with locked permissions and a private MCP session",
      () => verifyRootOrchestratorIsolation(session),
    );
    await scenario(
      "Widgets",
      "Root delegates a widget build to an isolated builder and only a valid build reaches the Board",
      () => verifyDelegatedWidgetBuild(session, rootAuthHeader),
    );
    await scenario(
      "Widgets",
      "Widget Studio shows the finished widget beside its builder, and the library lists it",
      () => verifyWidgetStudioAndLibrary(session),
    );
    await scenario(
      "Widgets",
      "The earlier widget address redirects to Widget Studio in Settings",
      () => verifyWidgetRoutes(session, seeded),
    );
    await scenario(
      "Widgets",
      "A finished widget is placed on the Root Board and its appearance can be reset",
      () => verifyWidgetPlacementAndReset(session),
    );
    console.log(
      "[e2e] PASS 7/11: Widget Studio, builder isolation, completed-only board placement, and FIP Radio appearance and reset verified.",
    );

    await scenario(
      "Settings",
      "Settings opens over a live, inert workspace without remounting it",
      () => verifySettingsBackdrop(session, seeded),
    );
    await scenario(
      "Settings",
      "Environments, Labs, Sharing & access and About show Echo's own content",
      () => verifySettingsPages(session),
    );
    console.log(
      "[e2e] PASS 8/11: Settings Environments, safe Device Enrollment/Revoke, and About trademark verified.",
    );

    await scenario(
      "Boards",
      "The Root Board fits 1280, 1024 and 390 pixel screens and light mode",
      () => verifyResponsiveRootBoard(session),
    );
    console.log(
      "[e2e] PASS 9/11: Responsive 1280px/1024px/390px, Light Mode, and clean narrow Sheet behavior verified.",
    );

    const { authHeader, createdActionId } = await scenario(
      "Workspace data",
      "A Space Orchestrator can raise a review Action over MCP",
      () => createReviewAction(session, seeded),
    );
    await scenario(
      "Actions",
      "An Action shows its evidence and options and supports asking before answering",
      () => verifyActionDetail(session, seeded, createdActionId),
    );
    await scenario("Sidebar", "A pending Action and its Space are listed side by side", () =>
      verifyActionBesideSpace(session, seeded),
    );
    await scenario(
      "Native threads",
      "A native thread keeps its commands and gains Echo's details, surfaces and Orchestrator tab",
      () => verifyNativeThread(session),
    );

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions:\n${page.consoleErrors.join("\n")}`,
    );
    console.log(
      "[e2e] PASS 10/11: Action detail view, clean thread header + Echo menu items, and merged Echo thread right-panel tab verified with 0 console errors.",
    );

    const orbitWorkspace = await scenario(
      "Workspace data",
      "Further Spaces, Goals and Actions can be created for a multi-Space workspace",
      () => seedOrbitWorkspace(session, seeded, authHeader),
    );
    const { orbitSpaceActionId } = orbitWorkspace;
    await scenario(
      "Actions",
      "Snoozed Actions live in the Orchestrator's Actions panel and return when woken",
      () => verifySnoozedActions(session, seeded, orbitSpaceActionId),
    );
    await scenario("Spaces", "The Space picker lists every Space of a larger workspace", () =>
      verifySpacePicker(
        session.page,
        ["Loftline", "Kestrel", "Vesper"],
        "e2e-14g-space-switcher-multi",
      ),
    );
    const standardTabStyle = await scenario(
      "Orbit",
      "Overview opens Orbit with the same chrome positions as the standard view",
      () => enterOrbitFromRootBoard(session),
    );
    await scenario(
      "Orbit",
      "The Orbit Root hides the sidebar and draws Spaces, rings and matching Board tabs",
      () => verifyOrbitRoot(session, standardTabStyle),
    );
    await scenario("Orbit", "Reloading Orbit never flashes the empty workspace", () =>
      verifyOrbitReloadKeepsSpaces(session),
    );
    await scenario(
      "Orchestrator composer",
      "The compact Orbit composer opens the full conversation and keeps an unsent draft",
      () => verifyComposerEntry(session.page, "orbit"),
    );
    await scenario(
      "Orbit",
      "Space images fill their disc and initials keep their Space color",
      () => verifyOrbitSpaceArtwork(session, seeded, orbitWorkspace),
    );
    await scenario("Orbit", "Clicking a Space label focuses it and reaches its settings", () =>
      verifyOrbitFocus(session, seeded),
    );
    await scenario(
      "Orbit",
      "Dragging one Space onto another forms a named group that can be opened",
      () => verifyOrbitClusters(session, seeded, orbitWorkspace),
    );
    await scenario("Orbit", "The layout menu arranges Spaces and closes after a choice", () =>
      verifyOrbitLayoutMenu(session),
    );
    const spaceRingMetrics = await scenario(
      "Orbit",
      "The Space view shows its hero, Actions and Goals on desktop and phone",
      () => verifyOrbitSpaceView(session, seeded),
    );
    await scenario("Orbit", "The Goal view continues the Space ring without a jump", () =>
      verifyOrbitGoalView(session, spaceRingMetrics),
    );
    await scenario(
      "Orbit",
      "The Action stage answers inline and keeps Escape local to its menus",
      () => verifyOrbitActionStage(session, orbitSpaceActionId),
    );
    await scenario("Orbit", "W switches Orbit to its embedded Board face", () =>
      verifyOrbitBoardFace(session, standardTabStyle),
    );
    await scenario("Orbit", "C opens the Orchestrator conversation on the canvas", () =>
      verifyOrbitConversation(session),
    );
    await scenario("Orbit", "Settings opens over Orbit without remounting it", () =>
      verifyOrbitSettingsBackdrop(session),
    );
    await scenario("Orbit", "Orbit adapts to a portrait tablet, a phone and light mode", () =>
      verifyOrbitScreenSizes(session, seeded),
    );
    await scenario("Orbit", "V returns to the standard view and restores the sidebar", () =>
      exitOrbit(session),
    );

    assert(
      page.consoleErrors.length === 0,
      `Uncaught browser console errors/exceptions during Orbit E2E:\n${page.consoleErrors.join("\n")}`,
    );
    console.log(
      "[e2e] PASS 11/11: Complete Orbit / Overview experience verified (Root, Focus, Drag-Cluster, Cluster Zoom, Layouts, Space, Goal, Action Stage, Board Face, Unboxed Open-Canvas Chat, Settings Backdrop, Portrait/Phone/Light, V toggle) with 0 console errors.",
    );
    await scenario("Orchestrator", "A completed Orchestrator turn is shown on its Space row", () =>
      verifyCompletedTurnOnSpaceRow(session),
    );
    assert(page.consoleErrors.length === 0, page.consoleErrors.join("\n"));
    console.log("\n[e2e] ALL 11 END-TO-END CHECKS PASSED!");
  } catch (error) {
    if (page) {
      await page.shot("e2e-failure").catch(() => undefined);
      if (page.consoleErrors.length) console.error(page.consoleErrors.slice(-5));
    }
    throw error;
  } finally {
    try {
      if (page) await page.close();
    } finally {
      try {
        await fixture.finish();
      } finally {
        await Fs.promises.rm(dataRoot, {
          recursive: true,
          force: true,
          maxRetries: 8,
          retryDelay: 250,
        });
      }
    }
  }
}

await main();
