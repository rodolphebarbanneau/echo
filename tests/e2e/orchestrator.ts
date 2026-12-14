/** The Orchestrator conversation, its details and work surfaces, and the isolation of its workspace. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import { fixtureBearer } from "../../scripts/offline/provider.ts";
import { verifyFixtureTurns } from "../../scripts/offline/turns.ts";
import type { CdpPage } from "./browser.ts";
import { chooseThreadDestination } from "./navigation.ts";
import { assert, sleep, type E2eSession } from "./support.ts";

export async function verifyOrchestratorDetails(page: CdpPage, orbit: boolean) {
  const view = orbit ? "[data-orbit-conversation-canvas]" : "[data-echo-orchestrator-view]";
  const toggle = `document.querySelector('${view} header [data-orchestrator-details] [aria-label="Toggle thread details panel"]')`;
  const canvas = `document.querySelector('${view} [data-echo-orchestrator-chat] [data-chat-canvas]')`;
  const inline = `${canvas}?.querySelector('[data-thread-details-panel="inline"] [data-thread-details-card]')`;
  const popup = `document.querySelector('[data-thread-details-panel="popover"] [data-thread-details-card]')`;
  assert(
    await page.waitFor(`${toggle}?.getBoundingClientRect().width > 0`),
    "Missing native Orchestrator details control",
  );
  const shortcut = `window.dispatchEvent(new KeyboardEvent('keydown', {
    key:'B', code:'KeyB', shiftKey:true, ctrlKey:!navigator.platform.startsWith('Mac'), metaKey:navigator.platform.startsWith('Mac'), bubbles:true, cancelable:true
  }))`;
  const original = await page.eval<{ width: number; height: number }>(
    "({ width: innerWidth, height: innerHeight })",
  );
  const wide = () => page.resize(orbit ? 1200 : 1500, 900);
  const narrow = () => page.resize(820, 900);
  const fitsInline = `(() => {
    const card = ${inline}?.getBoundingClientRect();
    const stack = ${canvas}?.querySelector('[data-chat-composer-stack]')?.getBoundingClientRect();
    const area = ${canvas}?.getBoundingClientRect();
    return card && stack && !${popup} && ${toggle}?.getAttribute('aria-pressed') === 'true' &&
      card.width >= 220 && card.height >= 160 && stack.width > 0 &&
      stack.right <= card.left + 1 && card.right <= area.right && card.top >= area.top;
  })()`;
  const folded = `!${inline} && !${popup} && ${toggle}?.getAttribute('aria-pressed') === 'false'`;
  await wide();
  assert(
    await page.waitFor(fitsInline),
    "Wide Orchestrator details must open inline beside the chat lane",
  );
  const editor = await page.eval<{ x: number; y: number }>(`(() => {
    const rect = ${canvas}.querySelector('[data-chat-composer-stack] [contenteditable=true]').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await page.mouse("mousePressed", editor.x, editor.y);
  await page.mouse("mouseReleased", editor.x, editor.y);
  assert(
    await page.waitFor(
      `${fitsInline} && ${canvas}?.querySelector('[data-chat-composer-stack]')?.contains(document.activeElement)`,
    ),
    "Clicking the composer dismissed persistent inline details",
  );
  await narrow();
  assert(
    await page.waitFor(folded),
    "Shrinking the chat must collapse details without opening a popover",
  );
  await wide();
  assert(await page.waitFor(fitsInline), "Returning to a wide chat must restore inline details");
  await page.eval(orbit ? `${toggle}.click()` : shortcut);
  assert(await page.waitFor(folded), "Inline details toggle did not close the card");
  await narrow();
  await wide();
  assert(await page.waitFor(folded), "Resizing reopened a manually closed inline details card");
  await narrow();
  await page.eval(orbit ? shortcut : `${toggle}.click()`);
  const details = await page.waitFor(`(() => {
    const card = ${popup};
    if (!card?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      getComputedStyle(card.closest('[role=dialog]')).opacity !== '1' ||
      !card.innerText.includes('Master') || !card.innerText.includes('Model')) return false;
    const box = card.getBoundingClientRect();
    if (box.width < 220 || box.height < 160 || box.left < 0 || box.right > innerWidth + 1) return false;
    const ids = Array.from(card.querySelectorAll('[data-thread-details-block-id]'), (el) => el.dataset.threadDetailsBlockId);
    return ['orchestrator','workers','actions','goals','sideChats','automation'].every(id => ids.includes(id)) &&
      !ids.some(id => ['branch','openIn','git','repositories','scripts','servers'].includes(id)) &&
      card.querySelector('[aria-label="Move Workers"]');
  })()`);
  assert(
    details,
    "Orchestrator details omitted coordination blocks, leaked workspace controls or failed to open",
  );
  await page.shot(orbit ? "e2e-15j-orbit-orchestrator-details" : "e2e-02-orchestrator-details");
  if (!orbit) {
    const customize = `Array.from(${popup}.querySelectorAll('button')).find(el => el.innerText.trim() === 'Choose what to show')`;
    const item = `Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).find(el => el.innerText.trim() === 'Workers')`;
    const reset = `Array.from(document.querySelectorAll('[role=menuitem]')).find(el => el.innerText.trim() === 'Reset to default')`;
    const workers = `${popup}.querySelector('[data-thread-details-block-id=workers]')`;
    await page.eval(`${customize}.click()`);
    assert(await page.waitFor(item), "Missing details customization menu");
    await page.eval(`${item}.click()`);
    assert(await page.waitFor(`!${workers} && ${customize}`), "Could not hide Workers");
    await sleep(300);
    if (!(await page.eval(`Boolean(${item})`))) await page.eval(`${customize}.click()`);
    assert(await page.waitFor(reset), "Missing details reset");
    await page.eval(`${reset}.click()`);
    assert(await page.waitFor(`${workers} && !(${reset})`), "Could not restore Workers");
  }
  await wide();
  assert(
    await page.waitFor(fitsInline),
    "An open details popover did not transfer to the inline card",
  );
  await narrow();
  assert(await page.waitFor(folded), "A stale details popover reopened on shrink");
  await page.eval(orbit ? shortcut : `${toggle}.click()`);
  assert(await page.waitFor(popup), "Details popover did not reopen after resizing");
  await page.eval(orbit ? shortcut : `${toggle}.click()`);
  assert(await page.waitFor(folded), "Orchestrator details did not dismiss");
  await page.resize(original.width, original.height);
}

async function verifyWorkSurfaces(page: CdpPage) {
  const panel = "document.querySelector('[data-echo-orchestrator-right-panel]')";
  for (const [kind, label, content] of [
    ["workers", "Workers", "No workers in this scope yet"],
    ["activity", "Activity", "No activity yet"],
    ["side-chat", "Side chat", "Start side chat"],
  ]) {
    const option = `document.querySelector('[data-echo-surface-option="${kind}"]')`;
    assert(await page.waitFor(option), "Missing " + kind + " launcher option");
    await page.eval(`${option}.click()`);
    assert(
      await page.waitFor(`${panel}?.innerText.includes('${content}') &&
      ${panel}.querySelector('[role=tab][aria-selected=true]')?.innerText === '${label}'`),
      "Opening " + kind + " did not activate its own surface",
    );
    if (kind === "side-chat") {
      await page.eval(
        `Array.from(${panel}.querySelectorAll('button')).find(el=>el.innerText.trim()==='Start side chat').click()`,
      );
      assert(
        await page.waitFor(`${panel}.querySelector('[data-echo-side-chat] [contenteditable=true]') &&
        ${panel}.innerText.includes('Read only') &&
        document.querySelector('[data-echo-orchestrator-chat] [contenteditable=true]')`),
        "Clarification fork did not leave two independent composers available",
      );
      await page.shot("e2e-02a-orchestrator-clarification");
    }
    await page.eval(`${panel}.querySelector('[aria-label="Close ${label} tab"]').click()`);
    assert(await page.waitFor(`!${panel}`), "Last surface did not close the panel");
    await page.eval(
      `document.querySelector('[data-echo-orchestrator-view] [data-right-panel-toggle]').click()`,
    );
  }
  assert(
    await page.waitFor("document.querySelector('[data-echo-surface-launcher]')"),
    "Missing launcher after checking work surfaces",
  );
}

export async function verifyRootOrchestrator({ page }: E2eSession): Promise<void> {
  // Start the global Orchestrator using the native command palette.
  await chooseThreadDestination(page, "Orchestrator");
  const fullOrchReady = await page.waitFor(
    `location.pathname === '/echo/orchestrator' && Boolean(document.querySelector('[data-echo-orchestrator-view] [data-echo-orchestrator-chat] [contenteditable="true"]'))`,
    12_000,
  );
  assert(
    fullOrchReady,
    "Full-stage /echo/orchestrator did not mount T3 Code's real embedded ChatView composer",
  );
  await sleep(300);

  const orchViewCheck = await page.eval<{
    orchModeHidden: boolean;
    orchScopeAll: boolean;
    hasBackBoardBtn: boolean;
    hasThreadPath: boolean;
  }>(`(() => {
    const view = document.querySelector('[data-echo-orchestrator-view]');
    const modeBlocks = Array.from(view?.querySelectorAll('[data-resting-block="mode"], [data-resting-controls-overflow]') ?? []);
    const headerButtons = Array.from(view?.querySelectorAll('header button') ?? []);
    const crumb = view?.querySelector('nav[aria-label="Orchestrator path"]');
    const current = crumb?.querySelector('[aria-current="page"]');
    const root = crumb?.querySelector('[data-echo-workspace="root"]');
    return {
      orchModeHidden: modeBlocks.every((el) => getComputedStyle(el).display === 'none'),
      orchScopeAll: view?.getAttribute('data-echo-orch-scope') === 'all',
      hasBackBoardBtn: headerButtons.some((b) => (b.textContent ?? '').trim() === 'Board'),
      hasThreadPath: current?.textContent.trim() === 'Orchestrator' &&
        Boolean(current.querySelector('[aria-label="Switch Orchestrator"] .lucide-chevron-down')) &&
        root?.getAttribute('aria-label') === 'Root' && !root.textContent.trim() &&
        Boolean(root.querySelector('svg.lucide-folder-root') && !root.querySelector('svg.lucide-chevron-down')),
    };
  })()`);
  assert(
    orchViewCheck.orchModeHidden,
    "Full-stage Orchestrator composer still exposes the T3 Permissions mode switcher!",
  );
  assert(
    orchViewCheck.orchScopeAll,
    "Full-stage Root Orchestrator missing data-echo-orch-scope='all'",
  );
  assert(
    !orchViewCheck.hasBackBoardBtn,
    "OrchestratorView still renders an unwanted '← Board' header button",
  );
  assert(
    orchViewCheck.hasThreadPath,
    "Expected an icon-only Root button and a switchable Orchestrator title",
  );
  await verifyOrchestratorDetails(page, false);

  // Open right panel inside full-stage Orchestrator -> MUST show T3 "Open a surface" launcher (Actions & Goals), NOT auto-open Actions!
  await page.eval(`document.querySelector('[data-right-panel-toggle]')?.click()`);
  const surfaceLauncherReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-surface-launcher]'))`,
    5_000,
  );
  assert(
    surfaceLauncherReady,
    "Toggling right panel in OrchestratorView did not open the T3 'Open a surface' launcher",
  );
  const orchLauncherCheck = await page.eval<{
    hasActionsOption: boolean;
    hasGoalsOption: boolean;
    hasHistoryOption: boolean;
    noAutoOpenedActions: boolean;
    headingText: string;
  }>(`(() => ({
    hasActionsOption: Boolean(document.querySelector('[data-echo-surface-option="actions"]')),
    hasGoalsOption: Boolean(document.querySelector('[data-echo-surface-option="goals"]')),
    hasHistoryOption: Boolean(document.querySelector('[data-echo-surface-option="history"]')),
    noAutoOpenedActions: !document.querySelector('[data-echo-actions-surface]'),
    headingText: (document.querySelector('[data-echo-surface-launcher] h3')?.textContent ?? '').trim(),
  }))()`);
  assert(
    orchLauncherCheck.hasActionsOption &&
      orchLauncherCheck.hasGoalsOption &&
      orchLauncherCheck.hasHistoryOption &&
      orchLauncherCheck.noAutoOpenedActions &&
      orchLauncherCheck.headingText === "Open a surface",
    `Orchestrator right panel launcher check failed: ${JSON.stringify(orchLauncherCheck)}`,
  );
  await sleep(150);
  await page.shot("e2e-02a-orchestrator-surface-launcher");
  await verifyWorkSurfaces(page);

  // Pick Actions from the surface launcher & verify T3-cohesive single header + resize wider than 640px
  await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
  const actionsSurfaceReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`,
    5_000,
  );
  assert(actionsSurfaceReady, "Clicking Actions in surface launcher did not open Actions surface");
  await sleep(200);
  const orchHeaderGeom = await page.eval<{
    headerTop: number;
    headerHeight: number;
    tabbarTop: number;
    tabbarHeight: number;
    hasRedundantCloseBtn: boolean;
  }>(`(() => {
    const header = document.querySelector('[data-echo-orchestrator-view] header');
    const tabbar = document.querySelector('[data-echo-orchestrator-right-panel] [data-right-panel-tabbar]');
    const hr = header?.getBoundingClientRect();
    const tr = tabbar?.getBoundingClientRect();
    return {
      headerTop: Math.round(hr?.top ?? -1),
      headerHeight: Math.round(hr?.height ?? -1),
      tabbarTop: Math.round(tr?.top ?? -1),
      tabbarHeight: Math.round(tr?.height ?? -1),
      hasRedundantCloseBtn: Boolean(tabbar?.querySelector('button[aria-label="Close right panel"]')),
    };
  })()`);
  assert(
    orchHeaderGeom.tabbarTop === orchHeaderGeom.headerTop &&
      Math.abs(orchHeaderGeom.tabbarHeight - orchHeaderGeom.headerHeight) <= 1 &&
      !orchHeaderGeom.hasRedundantCloseBtn,
    `OrchestratorView right panel header is not aligned to a single T3 topbar row: ${JSON.stringify(orchHeaderGeom)}`,
  );
  await page.shot("e2e-02b-full-orchestrator-actions-surface");

  const resizeSepInfo = await page.eval<{
    x: number;
    y: number;
    width: number;
    minWidth: number;
    maxWidth: number;
    viewportWidth: number;
    rowWidth: number;
  } | null>(`(() => {
    const sep = document.querySelector('[role="separator"][aria-label="Resize surface panel"]');
    if (!sep) return null;
    const r = sep.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      width: sep.closest("aside").getBoundingClientRect().width,
      minWidth: Number(sep.getAttribute('aria-valuemin') ?? 0),
      maxWidth: Number(sep.getAttribute('aria-valuemax') ?? 0),
      viewportWidth: window.innerWidth,
      rowWidth: sep.closest("aside").parentElement.clientWidth,
    };
  })()`);
  assert(resizeSepInfo !== null, "Orchestrator surface resize handle not found");
  const expectedMax = Math.max(
    360,
    Math.min(Math.floor(resizeSepInfo.viewportWidth * 0.7), resizeSepInfo.rowWidth - 360),
  );
  assert(
    resizeSepInfo.minWidth === 360 && resizeSepInfo.maxWidth === expectedMax,
    "Surface panel must use the native viewport cap and reserve chat space beside the sidebar",
  );
  assert(
    resizeSepInfo.width === Math.min(540, expectedMax),
    `Orchestrator must open at the native thread width (got ${resizeSepInfo.width}px)`,
  );
  await page.mouse("mouseMoved", resizeSepInfo.x, resizeSepInfo.y, { buttons: 0 });
  assert(
    await page.waitFor(`(() => {
    const sep = document.querySelector('[role="separator"][aria-label="Resize surface panel"]');
    return sep?.matches(":hover") &&
      getComputedStyle(sep.firstElementChild).backgroundColor === getComputedStyle(sep.closest("aside")).borderLeftColor;
  })()`),
    "Hovered surface divider must match the sidebar border",
  );
  await page.mouse("mousePressed", resizeSepInfo.x, resizeSepInfo.y, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await page.mouse("mouseMoved", resizeSepInfo.x - 360, resizeSepInfo.y, {
    button: "left",
    buttons: 1,
  });
  await page.mouse("mouseReleased", resizeSepInfo.x - 360, resizeSepInfo.y, {
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await sleep(200);
  const resizedWidth = await page.eval<number>(
    `Math.round(document.querySelector('aside[aria-label="Orchestrator surfaces"]')?.getBoundingClientRect().width ?? 0)`,
  );
  assert(
    Math.abs(resizedWidth - Math.min(expectedMax, resizeSepInfo.width + 360)) <= 1,
    `Orchestrator surface panel did not follow the drag within native bounds (got ${resizedWidth}px)`,
  );
  await page.eval(
    `document.querySelector('[role="separator"][aria-label="Resize surface panel"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
  );
  assert(
    await page.waitFor(
      `document.querySelector('aside[aria-label="Orchestrator surfaces"]')?.getBoundingClientRect().width === ${resizeSepInfo.width}`,
    ),
    "Double-clicking the divider must reset the native width",
  );

  // Also verify opening the Orchestrator Model Picker popover hides Permissions trigger
  const orchPickerPermCheck = await page.eval<{
    opened: boolean;
    permTriggerVisible: boolean;
  }>(`(async () => {
    const view = document.querySelector('[data-echo-orchestrator-view]');
    const trigger = view?.querySelector('.group\\\\/model-trigger, button[aria-haspopup="dialog"]');
    if (!trigger) return { opened: false, permTriggerVisible: false };
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    trigger.click();
    await new Promise((r) => setTimeout(r, 350));
    const popups = Array.from(document.querySelectorAll('[data-slot="popover-popup"]'));
    const permTriggers = Array.from(document.querySelectorAll('[data-composer-permissions-trigger]'));
    const permTriggerVisible = permTriggers.some((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (document.querySelector('[data-slot="popover-popup"]:not([data-closed])')) {
      trigger.click();
    }
    await new Promise((r) => setTimeout(r, 250));
    return { opened: popups.length > 0, permTriggerVisible };
  })()`);
  assert(
    !orchPickerPermCheck.permTriggerVisible,
    "Orchestrator Model Picker popover still exposes a visible Permissions trigger!",
  );
}

/** Returns the bearer of the Root Orchestrator's own provider session. */
export async function verifyRootOrchestratorIsolation({
  baseUrl,
  echoHome,
  baseDir,
  fixture: { child: srv },
}: E2eSession) {
  // 7. Dedicated Widget Builder Thread + Completed-Only Board Placement + Settings Overlay Widgets & Split Studio
  const rootSettingsFile = Path.join(
    echoHome,
    "orchestrators",
    "root",
    ".claude",
    "settings.local.json",
  );
  assert(
    Fs.existsSync(rootSettingsFile),
    `Expected Root orchestrator settings at ${rootSettingsFile}`,
  );
  const rootClaudeSettings = JSON.parse(Fs.readFileSync(rootSettingsFile, "utf8")) as {
    permissions?: {
      disableBypassPermissionsMode?: string;
      disableAutoMode?: string;
      allow?: Array<string>;
      deny?: Array<string>;
    };
  };
  assert(
    rootClaudeSettings.permissions?.disableBypassPermissionsMode === "disable" &&
      rootClaudeSettings.permissions?.disableAutoMode === "disable",
    `Root orchestrator .claude/settings.local.json missing locked bypass/auto mode disables: ${JSON.stringify(rootClaudeSettings)}`,
  );
  for (const deniedTool of ["Bash(*)", "Read(*)", "Grep(*)", "Edit(*)", "Write(*)"]) {
    assert(
      rootClaudeSettings.permissions?.deny?.includes(deniedTool),
      `Root orchestrator .claude/settings.local.json missing deny rule for ${deniedTool}`,
    );
  }

  const rootMcpFile = Path.join(echoHome, "orchestrators", "root", ".mcp.json");
  assert(!Fs.existsSync(rootMcpFile), "MCP credentials must stay out of workspaces.");
  const rootAuthHeader = await fixtureBearer(srv, Path.dirname(rootMcpFile));
  assert(rootAuthHeader.startsWith("Bearer "), "Missing Root MCP bearer token");

  // Verify Streamable HTTP MCP transport routes on real Master server:
  // GET /api/echo/mcp MUST return 405 (never fall through to GET * SPA index.html!), DELETE MUST return 204.
  const mcpGetRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "GET",
    headers: { accept: "text/event-stream", authorization: rootAuthHeader },
  });
  assert(
    mcpGetRes.status === 405,
    `Expected GET /api/echo/mcp to return 405 Method Not Allowed (not SPA index.html), got ${mcpGetRes.status}`,
  );
  const mcpDeleteRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "DELETE",
    headers: { authorization: rootAuthHeader },
  });
  assert(
    mcpDeleteRes.status === 204,
    `Expected DELETE /api/echo/mcp to return 204 No Content, got ${mcpDeleteRes.status}`,
  );

  // Provider sessions never add tools or credentials to Project settings.
  const settingsJsonFile = [
    Path.join(baseDir, "userdata", "settings.json"),
    Path.join(baseDir, "settings.json"),
  ].find((candidate) => Fs.existsSync(candidate));
  const settingsRawText = settingsJsonFile ? Fs.readFileSync(settingsJsonFile, "utf8") : "";
  assert(!settingsRawText.includes(rootAuthHeader.slice(7)), "Leaked a session token to settings.");
  assert(!settingsRawText.includes("/api/echo/mcp"), "Echo should not be a Project MCP server.");
  return rootAuthHeader;
}

export async function verifyCompletedTurnOnSpaceRow({
  page,
  baseUrl,
  fixture,
}: E2eSession): Promise<void> {
  const verifiedSpace = await verifyFixtureTurns(fixture, baseUrl, await page.cookies(baseUrl));
  // Internal Orchestrators are intentionally absent from the public thread list.
  // Check an unread completion on the actual Space row, independent of the preview.
  const verifiedRow = JSON.stringify(
    `[data-app-sidebar] [data-sidebar-row="space:${verifiedSpace}"]`,
  );
  assert(
    await page.waitFor(
      `document.querySelector(${verifiedRow})?.querySelector('[data-orchestrator-status="done"] svg')`,
      15_000,
    ),
    "The Space row did not show the completed Orchestrator turn",
  );
}
