/** Custom widgets: a delegated build in an isolated builder, Widget Studio, the library and Board placement. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import { fixtureBearer } from "../../scripts/offline/provider.ts";
import type { CdpPage } from "./browser.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

const fipTitle = "FIP Radio Live";

// The Studio header once the title and icon chosen during the build have been applied.
const customizedStudio = `Array.from(document.querySelectorAll('[data-app-modal] header h1')).some(h =>
  h.textContent.trim() === '${fipTitle}' && h.closest('header').querySelector('svg.lucide-music')?.closest('[data-widget-icon="lucide"]'))`;

async function setBuildingWidgetAppearance(page: CdpPage): Promise<void> {
  await page.eval(`document.querySelector('[data-widget-appearance-edit]').click()`);
  const title = "[data-widget-appearance] input[data-widget-appearance-title]";
  assert(
    await page.waitFor(`document.querySelector('${title}:enabled')`),
    "Cannot customize a building widget",
  );
  await page.eval(
    `document.querySelector('${title}').focus(); document.querySelector('${title}').select()`,
  );
  await page.insertText(fipTitle);
  await page.eval(
    `document.querySelector('[data-widget-appearance] [data-widget-icon-picker]').click()`,
  );

  const music = 'button[aria-label="Music"][aria-pressed]';
  const violet = '[aria-label="Icon color"] button[aria-label="Violet"]';
  assert(
    await page.waitFor(`document.querySelector('${music}') && document.querySelector('${violet}')`),
    "Widget editor did not open the native icon picker",
  );
  await page.eval(
    `document.querySelector('${music}').click(); document.querySelector('${violet}').click()`,
  );
  assert(
    await page.waitFor(`document.querySelector('${music}[aria-pressed="true"]') &&
    document.querySelector('${violet}[aria-pressed="true"]')`),
    "Music icon and violet color were not selected",
  );
  await page.eval(
    `Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Save icon').click()`,
  );
  assert(
    await page.waitFor(`!document.querySelector('${violet}') &&
    document.querySelector('${title}')?.value === '${fipTitle}' &&
    document.querySelector('[data-widget-appearance] svg.lucide-music')`),
    "Widget appearance preview lost the title or icon",
  );
  await page.shot("e2e-07-studio-appearance");
  await page.eval(`document.querySelector('[data-widget-appearance-save]').click()`);
  assert(
    await page.waitFor(`!document.querySelector('[data-widget-appearance]') &&
    document.querySelector('[data-app-modal] header:has(h1) svg.lucide-music') &&
    document.body.innerText.includes('Building your widget')`),
    "Saving appearance must keep the widget in progress",
  );
}

export async function verifyDelegatedWidgetBuild(
  { page, baseUrl, echoHome, fixture: { child: srv, logTail } }: E2eSession,
  rootAuthHeader: string,
): Promise<void> {
  const callMcp = async (
    auth: string,
    name: string,
    args: Record<string, unknown>,
    expectError = false,
  ): Promise<Record<string, unknown>> => {
    const res = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(name === "echo_upsert_widget" ? 90_000 : 45_000),
    }).catch((err) => {
      throw new Error(
        `MCP ${name} fetch failed: ${err instanceof Error ? err.message : String(err)}\nServer logs tail:\n${logTail()}`,
      );
    });
    const json = (await res.json()) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    if (expectError) {
      assert(
        Boolean(json.error || json.result?.isError),
        `Expected MCP ${name} to fail, got: ${JSON.stringify(json)}`,
      );
      return json;
    }
    assert(!json.error && !json.result?.isError, `MCP ${name} failed: ${JSON.stringify(json)}`);
    const text = json.result?.content?.[0]?.text;
    assert(text, `MCP ${name} returned no widget result`);
    const result: unknown = JSON.parse(text);
    assert(
      result && typeof result === "object" && !Array.isArray(result),
      `MCP ${name} expected a widget object`,
    );
    return result as Record<string, unknown>;
  };

  // Root orchestrator MUST reject direct echo_upsert_widget and instead delegate via echo_build_widget!
  await callMcp(
    rootAuthHeader,
    "echo_upsert_widget",
    { slug: "fip-radio", commitMessage: "nope", files: {} },
    true,
  );
  const buildStarted = await callMcp(rootAuthHeader, "echo_build_widget", {
    slug: "fip-radio",
    prompt: "Build a French FIP Radio live audio widget",
    placeOnRootBoard: true,
  });
  assert(
    buildStarted.slug === "fip-radio" &&
      buildStarted.status === "building" &&
      typeof buildStarted.builderThreadId === "string" &&
      buildStarted.settingsPath === "/settings/widgets/fip-radio",
    `echo_build_widget returned unexpected response: ${JSON.stringify(buildStarted)}`,
  );

  // Verify dedicated widget builder workspace + locked permissions + separate MCP token
  const builderSettingsFile = Path.join(
    echoHome,
    "widget-builders",
    "fip-radio",
    ".claude",
    "settings.local.json",
  );
  assert(
    Fs.existsSync(builderSettingsFile),
    `Expected widget builder settings at ${builderSettingsFile}`,
  );
  const builderMcpFile = Path.join(echoHome, "widget-builders", "fip-radio", ".mcp.json");
  assert(!Fs.existsSync(builderMcpFile), "MCP credentials must stay out of workspaces.");

  // CRITICAL: While status === "building", widget MUST NOT appear on Root Board AND boards.placeWidget MUST reject it!
  await page.goto(`${baseUrl}/echo`, 1200);
  const buildingBoardCheck = await page.eval<{
    fipShownOnBoard: boolean;
    builderLeakedToSidebar: boolean;
    placeRejected: boolean;
    sidebarText: string;
  }>(`(async () => {
    const boardGridText = document.querySelector('[data-board-grid]')?.innerText ?? '';
    const sidebarText = document.querySelector('[data-app-sidebar]')?.innerText ?? '';
    const snapRes = await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'echo.sync.snapshot', payload: {} }),
    });
    const snap = (await snapRes.json()).result;
    const fip = snap.widgets.find((w) => w.slug === 'fip-radio');
    const placeRes = await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'echo.boards.placeWidget',
        payload: {
          mutationId: 'e2e_place_building_' + Date.now(),
          boardId: 'board_root_default',
          widgetId: fip.id,
          size: 'l',
        },
      }),
    });
    const placeJson = await placeRes.json();
    return {
      fipShownOnBoard: boardGridText.includes('FIP Radio') || boardGridText.includes('fip-radio'),
      builderLeakedToSidebar: sidebarText.includes('Echo Widget - ') || sidebarText.includes('fip-radio'),
      placeRejected: placeJson.ok === false,
      sidebarText: sidebarText.slice(0, 600),
    };
  })()`);
  assert(!buildingBoardCheck.fipShownOnBoard, "Widget appeared on Board BEFORE build completed!");
  assert(
    !buildingBoardCheck.builderLeakedToSidebar,
    `Dedicated widget builder thread leaked into Root sidebar! Sidebar text: ${JSON.stringify(buildingBoardCheck.sidebarText)}`,
  );
  assert(buildingBoardCheck.placeRejected, "boards.placeWidget did not reject a building widget!");

  // Open Settings Overlay Widget Studio while building -> verify Building card + dedicated Builder Thread inside modal!
  await page.goto(`${baseUrl}/settings/widgets/fip-radio`, 1500);
  const studioBuildingReady = await page.waitFor(
    `Boolean(document.querySelector('[data-app-modal]')) && document.body.innerText.includes('Building your widget')`,
    8_000,
  );
  assert(
    studioBuildingReady,
    "Settings Overlay Widget Studio did not show building state for fip-radio",
  );
  await sleep(400);
  await page.shot("e2e-07-studio-building");
  await setBuildingWidgetAppearance(page);

  // Failed build attempt via widget builder token MUST stay 'building' and NOT appear on any board!
  // Starting the native builder invalidates earlier leases for this workspace.
  // Issue this provider session after the builder turn, just before its first tool.
  const builderAuthHeader = await fixtureBearer(srv, Path.dirname(builderMcpFile));
  assert(
    builderAuthHeader.startsWith("Bearer ") && builderAuthHeader !== rootAuthHeader,
    "Widget builder must have its own isolated MCP token",
  );
  const failedUpsert = await callMcp(builderAuthHeader, "echo_upsert_widget", {
    slug: "fip-radio",
    commitMessage: "Broken draft manifest",
    files: {
      "widget.json": JSON.stringify({ id: "fip-radio", title: "Broken" }),
      "index.ts": `export default {};`,
    },
  });
  assert(
    failedUpsert.completed === false &&
      failedUpsert.placedOnBoardId === null &&
      failedUpsert.status === "building",
    `Broken build should remain building and off-board: ${JSON.stringify(failedUpsert)}`,
  );

  // Complete build via dedicated widget builder token -> validates, refreshes, and auto-places on Root Board!
  const fipUpsert = await callMcp(builderAuthHeader, "echo_upsert_widget", {
    slug: "fip-radio",
    commitMessage: "Create FIP Radio live audio widget",
    files: {
      "widget.json": JSON.stringify(
        {
          schemaVersion: 1,
          id: "fip-radio",
          title: "FIP Radio",
          description: "Listen to Radio France FIP live streams",
          icon: "radio",
          defaultSize: "l",
          sizes: ["s", "l", "xl"],
          refreshSeconds: 3600,
          capabilities: {},
        },
        null,
        2,
      ),
      "index.ts": `import { defineWidget, ui } from "@echo/widget-sdk";
export default defineWidget({
  async read() {
    return {
      stations: [
        { label: "FIP", streamUrl: "${baseUrl}/fixture/fip-hifi.aac" },
        { label: "FIP Jazz", streamUrl: "${baseUrl}/fixture/fipjazz-hifi.aac" },
        { label: "FIP Rock", streamUrl: "${baseUrl}/fixture/fiprock-hifi.aac" },
        { label: "FIP Groove", streamUrl: "${baseUrl}/fixture/fipgroove-hifi.aac" },
        { label: "FIP Electro", streamUrl: "${baseUrl}/fixture/fipelectro-hifi.aac" },
      ],
    };
  },
  render(data) {
    return ui.audio({
      title: "FIP — Radio France",
      subtitle: "Live eclectic radio",
      streamUrl: data.stations[0].streamUrl,
      stations: data.stations,
    });
  },
});`,
    },
  });
  assert(
    fipUpsert.status === "ok" &&
      fipUpsert.completed === true &&
      fipUpsert.refreshed === true &&
      fipUpsert.placedOnBoardId === "board_root_default",
    `Dedicated widget builder FIP Radio upsert failed: ${JSON.stringify(fipUpsert)}`,
  );

  const fipCheck = await callMcp(builderAuthHeader, "echo_check_widget", { slug: "fip-radio" });
  assert(
    fipCheck.ok === true,
    `Widget builder echo_check_widget failed: ${JSON.stringify(fipCheck)}`,
  );

  const fipRead = await callMcp(builderAuthHeader, "echo_read_widget", { slug: "fip-radio" });
  const fipFiles = (fipRead.files ?? {}) as Record<string, string>;
  assert(
    typeof fipFiles["index.ts"] === "string" && fipFiles["index.ts"].includes("ui.audio"),
    `Widget builder echo_read_widget missing index.ts: ${JSON.stringify(fipRead)}`,
  );
  const sourceManifest = JSON.parse(fipFiles["widget.json"] ?? "{}");
  assert(
    sourceManifest.title === "FIP Radio" && sourceManifest.icon === "radio",
    "Customization rewrote the builder's manifest",
  );
  const exportedAppearance = await page.eval<boolean>(`(async () => {
    const response = await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'echo.widgets.export', payload: { slug: 'fip-radio' } }),
    });
    const bundle = JSON.parse((await response.json()).result.bundleJson);
    const { title, icon } = JSON.parse(bundle.files['widget.json']);
    return title === '${fipTitle}' && icon.kind === 'lucide' && icon.name === 'music' && icon.color === 'violet';
  })()`);
  assert(exportedAppearance, "Widget export lost the user's chosen title, icon or color");
}

export async function verifyWidgetStudioAndLibrary({ page }: E2eSession): Promise<void> {
  // Verify completed FIP Radio snaps LIVE inside Settings Overlay Split Studio (with embedded dedicated builder thread!)
  const fipStudioReady = await page.waitFor(
    `Boolean(document.querySelector('[data-app-modal] audio')) && Boolean(document.querySelector('[data-app-modal] [data-echo-orchestrator-chat] [contenteditable="true"]'))`,
    12_000,
  );
  assert(
    fipStudioReady,
    "Settings Overlay Split Studio did not render live FIP Radio audio + dedicated builder ChatView",
  );
  assert(
    await page.waitFor(customizedStudio),
    "Widget builder overwrote the custom Studio title or icon",
  );
  await sleep(400);
  await page.shot("e2e-07b-fip-radio-widget");
  const fipStudio = await page.eval<{
    inSettingsModal: boolean;
    hasAudio: boolean;
    hasBuilderChat: boolean;
    builderModeHidden: boolean;
    hasOldDraftBtn: boolean;
    leftHeaderTop: number;
    leftHeaderHeight: number;
    rightHeaderTop: number;
    rightHeaderHeight: number;
  }>(`(() => {
    const modal = document.querySelector('[data-app-modal]');
    const builderPane = modal?.querySelector('[data-echo-orchestrator-chat]');
    const modeBlocks = Array.from(builderPane?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
    const leftHeader = modal?.querySelector('nav[aria-label="Settings breadcrumb"]')?.closest('header')?.getBoundingClientRect();
    const rightHeader = modal?.querySelector('aside[aria-label="Widget builder"] > header')?.getBoundingClientRect();
    return {
      inSettingsModal: Boolean(modal),
      hasAudio: Boolean(modal?.querySelector('audio')),
      hasBuilderChat: Boolean(builderPane?.querySelector('[contenteditable="true"]')),
      builderModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
      hasOldDraftBtn: document.body.innerText.includes('Draft in orchestrator'),
      leftHeaderTop: Math.round(leftHeader?.top ?? -1),
      leftHeaderHeight: Math.round(leftHeader?.height ?? -1),
      rightHeaderTop: Math.round(rightHeader?.top ?? -100),
      rightHeaderHeight: Math.round(rightHeader?.height ?? -100),
    };
  })()`);
  assert(
    fipStudio.inSettingsModal &&
      fipStudio.hasAudio &&
      fipStudio.hasBuilderChat &&
      fipStudio.builderModeHidden &&
      !fipStudio.hasOldDraftBtn &&
      Math.abs(fipStudio.leftHeaderTop - fipStudio.rightHeaderTop) <= 1 &&
      Math.abs(fipStudio.leftHeaderHeight - fipStudio.rightHeaderHeight) <= 1,
    `Settings Overlay Split Studio check failed: ${JSON.stringify(fipStudio)}`,
  );

  // Measure Settings breadcrumb coordinates on /settings/widgets/fip-radio before clicking 'Widgets'
  const studioBreadcrumbRects = await page.eval<{
    settings: { left: number; top: number; width: number; height: number };
    sep1: { left: number; top: number; right: number };
    widgets: { left: number; top: number; right: number; width: number; height: number };
    sep2: { left: number; top: number };
  } | null>(`(() => {
    const items = Array.from(document.querySelectorAll('[data-app-modal] header nav[aria-label="Settings breadcrumb"] ol > li'));
    if (items.length < 4) return null;
    const toBox = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, width: r.width, height: r.height };
    };
    const widgetsEl = items[2].querySelector('button') ?? items[2];
    return {
      settings: toBox(items[0]),
      sep1: toBox(items[1]),
      widgets: toBox(widgetsEl),
      sep2: toBox(items[3]),
    };
  })()`);
  assert(
    studioBreadcrumbRects !== null,
    "Settings breadcrumb missing expected items on /settings/widgets/fip-radio",
  );
  const gapBeforeWidgets = studioBreadcrumbRects.widgets.left - studioBreadcrumbRects.sep1.right;
  const gapAfterWidgets = studioBreadcrumbRects.sep2.left - studioBreadcrumbRects.widgets.right;
  assert(
    Math.abs(gapBeforeWidgets - gapAfterWidgets) <= 1,
    `Widget breadcrumb spacing must be symmetrical around 'Widgets': before=${gapBeforeWidgets}, after=${gapAfterWidgets}`,
  );

  // Click 'Widgets' in Settings Overlay breadcrumb -> navigates cleanly to /settings/widgets inside Settings modal!
  await page.eval(
    `document.querySelector('[data-app-modal] header nav[aria-label="Settings breadcrumb"] button').click()`,
  );
  const widgetsCrumbWorked = await page.waitFor(`
    location.pathname === '/settings/widgets' &&
    document.querySelector('[data-app-modal] header nav[aria-label="Settings breadcrumb"] [aria-current="page"]')?.innerText.trim() === 'Widgets'`);
  assert(widgetsCrumbWorked, "Clicking 'Widgets' did not render the Widgets library breadcrumb");
  assert(
    await page.waitFor(`(() => {
    const row = document.querySelector('[data-widget-row="fip-radio"]');
    return row?.innerText.includes('${fipTitle}') && row.querySelector('svg.lucide-music');
  })()`),
    "Widgets library lost the custom FIP title or icon",
  );
  await page.shot("e2e-07a-widgets-library");
  const libraryBreadcrumbRects = await page.eval<{
    settings: { left: number; top: number; width: number; height: number };
    sep1: { left: number; top: number; right: number };
    widgets: { left: number; top: number; width: number; height: number };
  } | null>(`(() => {
    const items = Array.from(document.querySelectorAll('[data-app-modal] header nav[aria-label="Settings breadcrumb"] ol > li'));
    if (items.length < 3) return null;
    const toBox = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, width: r.width, height: r.height };
    };
    return {
      settings: toBox(items[0]),
      sep1: toBox(items[1]),
      widgets: toBox(items[2]),
    };
  })()`);
  assert(
    libraryBreadcrumbRects !== null,
    "Settings breadcrumb missing expected items on /settings/widgets",
  );
  assert(
    Math.abs(studioBreadcrumbRects.settings.left - libraryBreadcrumbRects.settings.left) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.settings.top - libraryBreadcrumbRects.settings.top) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.sep1.left - libraryBreadcrumbRects.sep1.left) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.widgets.left - libraryBreadcrumbRects.widgets.left) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.widgets.top - libraryBreadcrumbRects.widgets.top) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.widgets.width - libraryBreadcrumbRects.widgets.width) <= 0.5 &&
      Math.abs(studioBreadcrumbRects.widgets.height - libraryBreadcrumbRects.widgets.height) <= 0.5,
    `Settings/Widgets breadcrumb shifted between /settings/widgets/$slug and /settings/widgets: studio=${JSON.stringify(studioBreadcrumbRects)}, library=${JSON.stringify(libraryBreadcrumbRects)}`,
  );
  await page.waitFor(
    `(() => { const t = document.querySelector('[data-app-modal]')?.innerText ?? ''; return t.includes('Release pulse') && t.includes('FIP Radio') && t.includes('Build widget'); })()`,
    5_000,
  );
  const libText = await page.eval<string>(
    "document.querySelector('[data-app-modal]')?.innerText ?? ''",
  );
  assert(
    libText.includes("Widgets") &&
      libText.includes("Release pulse") &&
      libText.includes("FIP Radio") &&
      libText.includes("By space") &&
      libText.includes("Build widget"),
    `Settings Overlay Widgets Library (/settings/widgets) missing expected widgets or 'Build widget' control: ${libText.slice(0, 600)}`,
  );
  const settingsNavOrder = await page.eval<{
    hasEchoHeading: boolean;
    widgetsRightAfterSnapshots: boolean;
    hasNativeAndSpaceSettings: boolean;
  }>(`(() => {
    const nav = document.querySelector('[data-app-modal]');
    const headings = Array.from(nav?.querySelectorAll('h3') ?? [])
      .filter((h) => !h.className.includes('sr-only'))
      .map((h) => h.textContent?.trim());
    const sections = Array.from(nav?.querySelectorAll('[data-settings-section]') ?? []).map((el) =>
      el.getAttribute('data-settings-section')
    );
    const snapIdx = sections.indexOf('/settings/snap-shot');
    const widgIdx = sections.indexOf('/settings/widgets');
    return {
      hasEchoHeading: headings.includes('Echo'),
      hasNativeAndSpaceSettings: sections.includes('/settings/spaces') && sections.includes('/settings/projects'),
      widgetsRightAfterSnapshots: snapIdx >= 0 && widgIdx === snapIdx + 1,
    };
  })()`);
  assert(
    !settingsNavOrder.hasEchoHeading &&
      settingsNavOrder.widgetsRightAfterSnapshots &&
      settingsNavOrder.hasNativeAndSpaceSettings,
    `Settings sidebar must omit 'Echo' group heading and place Widgets directly below Snapshots: ${JSON.stringify(settingsNavOrder)}`,
  );
  await page.eval(
    `Array.from(document.querySelectorAll('[data-app-modal] button')).find(b => b.textContent.trim() === 'Build widget').click()`,
  );
  assert(
    await page.waitFor(`document.querySelector('#echo-build-widget-prompt') &&
    document.querySelector('[data-slot="dialog-popup"] [data-widget-icon-picker]')?.getBoundingClientRect().width > 0`),
    "Widgets library builder is missing its icon picker",
  );
  await page.shot("e2e-07-library-build");
  await page.pressEscape();
  assert(
    await page.waitFor(`!document.querySelector('#echo-build-widget-prompt')`),
    "Cannot cancel the widget builder",
  );
}

export async function verifyWidgetRoutes(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // Verify legacy /echo/widgets/fip-radio cleanly redirects to /settings/widgets/fip-radio
  await page.goto(`${baseUrl}/echo/widgets/fip-radio`, 0);
  await page.waitFor("location.pathname === '/settings/widgets/fip-radio'");
  const redirectedPath = await page.eval<string>("location.pathname");
  assert(
    redirectedPath === "/settings/widgets/fip-radio",
    `Expected /echo/widgets/fip-radio to redirect to /settings/widgets/fip-radio, got ${redirectedPath}`,
  );

  await page.goto(`${baseUrl}/settings/widgets/${seeded.widgetSlug}`, 0);
  await page.waitFor(`(() => {
    const text = document.querySelector('[data-app-modal]')?.innerText ?? '';
    return text.includes('Release pulse') && text.includes('Add to board');
  })()`);
  await page.shot("e2e-07-widget-studio");
  const widgetText = await page.eval<string>(
    "document.querySelector('[data-app-modal]')?.innerText ?? ''",
  );
  assert(
    widgetText.includes("Release pulse"),
    `Settings Overlay Widget Studio missing Release pulse: ${widgetText.slice(0, 400)}`,
  );
  assert(
    !widgetText.includes("needs_approval"),
    "Widget Studio leaked raw snake_case 'needs_approval'",
  );
  assert(widgetText.includes("Add to board"), "Widget Studio missing 'Add to board' control");
}

export async function verifyWidgetPlacementAndReset({ page, baseUrl }: E2eSession): Promise<void> {
  // NOW visit Root Board -> completed FIP Radio widget IS automatically placed and playable on the Board!
  await page.goto(`${baseUrl}/echo`, 0);
  await page.waitFor(`location.pathname === '/echo' &&
    document.body.innerText.includes('FIP — Radio France') &&
    document.querySelector('audio') && document.querySelector('button[aria-label*="Play"]')`);
  await page.shot("e2e-07c-root-with-fip-radio");
  assert(
    await page.waitFor(`Array.from(document.querySelectorAll('[data-board-grid] header h2')).some(h =>
    h.textContent.trim() === '${fipTitle}' && h.closest('header').querySelector('svg.lucide-music'))`),
    "Placed widget did not retain the title and icon chosen while building",
  );
  const fipBoardCheck = await page.eval<{
    hasFipTitle: boolean;
    hasAudioEl: boolean;
    hasPlayBtn: boolean;
  }>(`(() => ({
    hasFipTitle: document.body.innerText.includes('FIP Radio') && document.body.innerText.includes('FIP — Radio France'),
    hasAudioEl: Boolean(document.querySelector('audio')),
    hasPlayBtn: Boolean(document.querySelector('button[aria-label*="Play"]')),
  }))()`);
  assert(
    fipBoardCheck.hasFipTitle && fipBoardCheck.hasAudioEl && fipBoardCheck.hasPlayBtn,
    `Completed FIP Radio widget did not appear live on Root Board: ${JSON.stringify(fipBoardCheck)}`,
  );
  await page.goto(`${baseUrl}/settings/widgets/fip-radio`, 0);
  assert(
    await page.waitFor(customizedStudio),
    "Widget appearance did not survive reloading Studio",
  );
  await page.eval(`document.querySelector('[data-widget-appearance-edit]').click()`);
  assert(
    await page.waitFor(`document.querySelector('[data-widget-appearance-reset]:enabled')`),
    "Missing widget appearance reset",
  );
  await page.eval(`document.querySelector('[data-widget-appearance-reset]').click()`);
  assert(
    // Save is already enabled before React commits the reset. Wait for the
    // cleared draft so the next click cannot save the old customization.
    await page.waitFor(`document.querySelector('[data-widget-appearance-reset]:disabled') &&
      document.querySelector('[data-widget-appearance-title]')?.value === '' &&
      document.querySelector('[data-widget-appearance-save]:enabled')`),
    "The appearance reset did not clear the widget name before saving",
  );
  await page.eval(`document.querySelector('[data-widget-appearance-save]').click()`);
  const resetVisible = await page.waitFor(`!document.querySelector('[data-widget-appearance]') &&
    Array.from(document.querySelectorAll('[data-app-modal] header h1')).some(h =>
      h.textContent.trim() === 'FIP Radio' && h.closest('header').querySelector('svg.lucide-radio'))`);
  if (!resetVisible) await page.shot("widget-reset-failure");
  assert(resetVisible, "Reset did not restore the manifest title and radio icon");
  await page.goto(`${baseUrl}/echo`, 0);
  // Widget Studio can already show the updated board behind its modal while
  // the navigation is pending. Wait for the new, interactive workspace.
  assert(
    await page.waitFor(`location.pathname === '/echo' && !document.querySelector('[data-app-modal]') &&
    document.querySelector('[data-echo-route-shell]:not([inert]) [data-board-grid] header svg.lucide-radio') &&
    !document.querySelector('[data-board-grid]').innerText.includes('${fipTitle}')`),
    "Board kept the reset widget appearance",
  );
}
