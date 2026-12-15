/** The standard Board: its empty and populated states, editing, custom boards and responsive layout. */
import type { CdpPage } from "./browser.ts";
import { verifyComposerDock } from "./composer.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

export async function verifyBriefMenu(page: CdpPage, scope: string) {
  const selector = JSON.stringify(scope + ' button[aria-label="Options for Brief"]');
  const ready = await page.waitFor(`(() => {
    const buttons = document.querySelectorAll(${selector});
    if (buttons.length !== 1) return false;
    const button = buttons[0];
    const rect = button.getBoundingClientRect();
    const tile = button.closest("article")?.getBoundingClientRect();
    const label = button.closest("header")?.firstElementChild?.getBoundingClientRect();
    return tile && label && rect.width > 0 && rect.right <= innerWidth &&
      Math.abs(tile.right - rect.right) <= 1 && label.right < rect.left &&
      Math.abs(label.top + label.bottom - rect.top - rect.bottom) <= 1;
  })()`);
  assert(ready, "Brief must have one right-aligned options button beside its date");
  await page.eval(`document.querySelector(${selector}).click()`);
  assert(
    await page.waitFor(`(() => {
    const menu = document.querySelector('[data-slot="menu-popup"]');
    return menu?.innerText.includes("Hide") &&
      (innerWidth < 640 || menu.innerText.includes("Move or resize"));
  })()`),
    "Brief must offer the same menu as other built-in widgets",
  );
  await page.pressEscape();
  assert(
    await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]') &&
    document.querySelector(${selector})`),
    "Closing the Brief menu should keep its board open",
  );
}

export async function verifyEmptyRootBoard({ page }: E2eSession): Promise<void> {
  // 3. Desktop 1440px 2-column Board + floating Orchestrator composer + full-stage Orchestrator view + Actions surface
  const floatingComposerReady = await page.waitFor(
    `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]'))`,
    12_000,
  );
  assert(floatingComposerReady, "Root Board did not mount floating bottom Orchestrator composer");
  await sleep(400);
  await page.shot("e2e-02-root-empty");

  const rootGeom = await page.eval<{
    overflowX: boolean;
    hasDockedAside: boolean;
    hasFloatingComposer: boolean;
    hasSidebarOrchRow: boolean;
    cornerRight: number | null;
    headerIconOnly: boolean;
    cornerUsesAccountAvatar: boolean;
    hasNewThreadPicker: boolean;
    briefCopyMatches: boolean;
  }>(`(() => {
    const dockedAside = document.querySelector('aside[aria-label="Orchestrator"]');
    const floatingComposer = document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]');
    const sidebarOrchRows = document.querySelectorAll('[data-app-sidebar] button[data-sidebar-row="orchestrator"]');
    const cornerBtn = document.querySelector('button[aria-label="Settings and environments"]');
    const cornerRect = cornerBtn?.getBoundingClientRect();
    const addWidgetBtn = document.querySelector('button[aria-label="Add a widget"]');
    const editBoardBtn = document.querySelector('button[aria-label="Edit the board"]');
    const boardHeader = editBoardBtn?.closest('header');
    const headerText = boardHeader?.innerText ?? '';
    const headerIconOnly = Boolean(
      !addWidgetBtn &&
      editBoardBtn &&
      (editBoardBtn.textContent?.trim() ?? '') === '' &&
      !headerText.includes('Add widget') &&
      !headerText.includes('All widgets')
    );
    const cornerAvatar = cornerBtn?.querySelector('[data-echo-account-avatar]');
    const cornerIdenticonPath = cornerAvatar?.querySelector('svg path')?.getAttribute('d') ?? '';
    const cornerIdenticonCells = (cornerIdenticonPath.match(/Z/g)?.length ?? 0) + (cornerAvatar?.querySelectorAll('svg rect').length ?? 0);
    const cornerHasEchoLogo = Boolean(cornerBtn?.querySelector('circle[r="18"]'));
    const cornerUsesAccountAvatar = Boolean(cornerAvatar && cornerIdenticonCells >= 8 && !cornerHasEchoLogo);
    const newThread = document.querySelector('[data-app-sidebar] button[aria-label="New thread"]');
    const hasNewThreadPicker = Boolean(newThread && newThread.getBoundingClientRect().width > 0);
    const mainText = document.querySelector('main')?.innerText ?? '';
    const briefCopyMatches =
      mainText.includes('Nothing waits on you.') &&
      mainText.includes('Ask for something new') &&
      !mainText.includes('Ask Echo something');
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      hasDockedAside: Boolean(dockedAside),
      hasFloatingComposer: Boolean(floatingComposer),
      hasSidebarOrchRow: sidebarOrchRows.length === 1 &&
        sidebarOrchRows[0].querySelectorAll('[data-echo-card-line]').length === 2 &&
        sidebarOrchRows[0].querySelector('[data-echo-card-line=middle]')?.innerText.trim() === 'No active goals',
      cornerRight: cornerRect ? Math.round(cornerRect.right) : null,
      headerIconOnly,
      cornerUsesAccountAvatar,
      hasNewThreadPicker,
      briefCopyMatches,
    };
  })()`);
  assert(!rootGeom.overflowX, "Root 1440px has horizontal overflow");
  assert(
    !rootGeom.hasDockedAside,
    "Root Board must NOT render a permanent docked right-hand Orchestrator rail",
  );
  assert(rootGeom.hasFloatingComposer, "Root Board missing floating bottom Orchestrator composer");
  assert(
    rootGeom.hasSidebarOrchRow,
    "An empty Root board should show one two-line Orchestrator card",
  );
  assert(
    rootGeom.cornerRight !== null && rootGeom.cornerRight >= 1390,
    `Echo corner menu must sit at far top-right inside Board header (got right=${rootGeom.cornerRight})`,
  );
  await verifyBriefMenu(page, "[data-board-scroll]");
  assert(
    rootGeom.headerIconOnly,
    "Board header must use icon-only Add a widget / Edit the board buttons",
  );
  assert(
    rootGeom.cornerUsesAccountAvatar,
    "Top-right menu trigger must render a deterministic environment identicon avatar instead of the Echo logo!",
  );
  assert(rootGeom.hasNewThreadPicker, "Native sidebar header missing the New thread picker");
  assert(
    rootGeom.briefCopyMatches,
    "Brief widget must read 'Nothing waits on you.' and 'Ask for something new', not 'Ask Echo something'!",
  );

  // Open the top-right account/workspace avatar menu and capture it for visual inspection
  await page.eval(
    `document.querySelector('button[aria-label="Settings and environments"]')?.click()`,
  );
  const cornerMenuReady = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="menu-popup"] [data-echo-account-avatar]')) && (document.querySelector('[data-slot="menu-popup"]')?.textContent ?? '').includes('Connected')`,
    5_000,
  );
  assert(cornerMenuReady, "Top-right account avatar menu did not render workspace avatar + status");
  const cornerMenuItems = await page.eval<string[]>(
    `Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]')).map((el) => el.textContent?.trim() ?? '')`,
  );
  assert(
    cornerMenuItems.some((t) => t.startsWith("Root") && !t.includes("Root Board")) &&
      cornerMenuItems.some((t) => t === "Settings") &&
      cornerMenuItems.some((t) => t === "Spaces") &&
      cornerMenuItems.some((t) => t === "Widgets") &&
      cornerMenuItems.some((t) => t.startsWith("Environments")) &&
      !cornerMenuItems.some((t) => t.includes("Sharing & access")),
    `User menu items should be cohesive ('Root', 'Settings', 'Spaces', 'Widgets', 'Environments', 'Keyboard shortcuts'): ${JSON.stringify(cornerMenuItems)}`,
  );
  await sleep(200);
  await page.shot("e2e-03b-corner-avatar-menu");
  await page.eval(
    `document.querySelector('button[aria-label="Settings and environments"]')?.click()`,
  );
  await page.waitFor(`!document.querySelector('[data-slot="menu-popup"]')`, 3_000);
  await sleep(150);
}

export async function returnToRootBoard({ page, baseUrl }: E2eSession): Promise<void> {
  // Wait for the Root board to mount before dispatching its keyboard shortcut.
  await page.goto(`${baseUrl}/echo`, 0);
  assert(
    await page.waitFor(
      `location.pathname === '/echo' && document.querySelector('[data-echo-board-tabs]') && document.querySelector('[data-echo-board-composer]')`,
    ),
    "Root Board did not mount after returning from the Orchestrator",
  );
}

export async function verifyKeyboardShortcutsDialog({ page }: E2eSession): Promise<void> {
  // 4. Global keyboard shortcuts (?) work on Root Board
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))`,
  );
  const shortcutsOpened = await page.waitFor(
    `document.body.innerText.includes('Keyboard shortcuts') && (document.body.innerText.includes('Toggle') || document.body.innerText.includes('conversation'))`,
    5_000,
  );
  assert(shortcutsOpened, "Global '?' keyboard shortcuts dialog did not open on Root Board");
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
  );
  await sleep(250);
}

export async function verifyPopulatedRootBoard(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // A quiet Space is visible once alongside the native sidebar sections. The Board
  // pairs Wide widgets in 2 cols, gives Orchestrator composer full rail width, uses prompt-first Add a widget dialog,
  // and supports distortion-free Board Edit Mode pointer DnD!
  await page.goto(`${baseUrl}/echo`, 1400);
  await page.waitFor(
    `Boolean(document.querySelector('[data-board-orchestrator-composer] [data-board-orchestrator-input]')) && document.body.innerText.includes('Loftline')`,
    8_000,
  );
  await page.shot("e2e-03-root-populated");
  const rootPopInfo = await page.eval<{
    hasLoftline: boolean;
    quietSpaceCount: number;
    hasIdleSection: boolean;
    twoColPairOk: boolean;
    composerWidth: number;
  }>(`(() => {
    const text = document.body.innerText;
    const sidebar = document.querySelector('[data-app-sidebar]');
    const quietSpaces = sidebar?.querySelectorAll('[data-sidebar-section="spaces"] [data-space-id="${seeded.spaceId}"]');
    const headings = Array.from(document.querySelectorAll('h2, h3, span, div')).filter(
      (el) => el.children.length === 0 && (el.textContent?.trim() === 'In progress' || el.textContent?.trim() === 'Landed')
    );
    const inProg = headings.find((el) => el.textContent?.trim() === 'In progress')?.getBoundingClientRect();
    const landed = headings.find((el) => el.textContent?.trim() === 'Landed')?.getBoundingClientRect();
    const twoColPairOk = Boolean(
      inProg && landed && Math.abs(inProg.top - landed.top) < 24 && landed.left > inProg.left + 120
    );
    const orchComposer = document.querySelector('[data-board-orchestrator-composer] > div')?.getBoundingClientRect();
    return {
      hasLoftline: text.includes('Loftline'),
      quietSpaceCount: quietSpaces?.length ?? 0,
      hasIdleSection: Boolean(sidebar?.innerText.split(/\\n/).some((item) => /^Idle\\b/.test(item.trim()))),
      twoColPairOk,
      composerWidth: orchComposer ? Math.round(orchComposer.width) : 0,
    };
  })()`);
  assert(rootPopInfo.hasLoftline, "Populated Root missing Loftline space");
  assert(
    rootPopInfo.quietSpaceCount === 1 && !rootPopInfo.hasIdleSection,
    "Quiet Loftline Space should be listed once under Spaces",
  );
  assert(
    rootPopInfo.twoColPairOk,
    "Root Board Wide widgets ('In progress' & 'Landed') did not pair side-by-side in 2 columns at 1440px",
  );
  assert(
    rootPopInfo.composerWidth >= 330,
    `Floating Board Orchestrator composer was overly squeezed (${rootPopInfo.composerWidth}px < 330px)`,
  );
}

export async function verifyBoardEditing({ page }: E2eSession): Promise<void> {
  // Enter Board Edit Mode -> verify Add a widget appears ONLY in edit mode, check prompt-first dialog, then test DnD!
  await page.eval(`document.querySelector('button[aria-label="Edit the board"]')?.click()`);
  const editReady = await page.waitFor(
    `Boolean(document.querySelector('button[aria-label="Add a widget"]')) && Boolean(Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done'))`,
    5_000,
  );
  assert(editReady, "Board Edit mode did not activate with Add a widget and Done controls");
  assert(
    await page.eval(`!document.querySelector('button[aria-label="Options for Brief"]') &&
    document.querySelectorAll('[role="group"][aria-label="Arrange Brief"]').length === 1`),
    "Brief should have only the arrangement controls in edit mode",
  );
  await sleep(250);
  await page.shot("e2e-03b2-board-edit-rest");

  // Open Add a widget dialog inside Edit Mode -> verify prompt-first "Build a new widget" and ZERO starter templates
  await page.eval(`document.querySelector('button[aria-label="Add a widget"]')?.click()`);
  const addDialogReady = await page.waitFor(
    `document.body.innerText.includes('Build a new widget') && document.body.innerText.includes('Build it')`,
    5_000,
  );
  assert(addDialogReady, "Add a widget dialog missing prompt-first 'Build a new widget' bar");
  await sleep(250);
  await page.shot("e2e-03b-add-widget-dialog");
  const addDialogCheck = await page.eval<{
    hasBannedTemplates: boolean;
    hasSections: boolean;
  }>(`(() => {
    const popup = document.querySelector('[data-slot="dialog-popup"]')?.innerText ?? document.body.innerText;
    const banned = ['Live Status', 'Pull Request Tracker', 'Action Queue', 'Blank SDK', 'Starter template'];
    return {
      hasBannedTemplates: banned.some((t) => popup.includes(t)),
      hasSections: popup.includes('Built into Echo') && popup.includes('Built for you') && popup.includes('Build it'),
    };
  })()`);
  assert(
    !addDialogCheck.hasBannedTemplates,
    "Add a widget dialog still shows banned starter templates!",
  );
  assert(
    addDialogCheck.hasSections,
    "Add a widget dialog missing expected Built into Echo / Built for you / Build it UI",
  );
  assert(
    await page.eval(
      `document.querySelector('[data-slot="dialog-popup"] [data-widget-icon-picker]')?.getBoundingClientRect().width > 0`,
    ),
    "Board widget builder is missing its icon picker",
  );
  await page.resize(390, 844, true);
  assert(
    await page.eval(`(() => {
    const row = document.querySelector('[data-widget-appearance]');
    const picker = row?.querySelector('[data-widget-icon-picker]')?.getBoundingClientRect();
    const name = row?.querySelector('[data-widget-appearance-title]')?.getBoundingClientRect();
    return picker && name && picker.width > 0 && name.width > 80 &&
      picker.left >= 0 && picker.right < name.left && name.right <= innerWidth &&
      row.scrollWidth <= row.clientWidth + 1 &&
      Math.abs(picker.y + picker.height / 2 - name.y - name.height / 2) <= 1;
  })()`),
    "Widget icon and name must fit on one row at phone width",
  );
  await page.shot("e2e-03b-add-widget-phone");
  await page.resize(1440, 900);
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Close')?.click()`,
  );
  const addDialogClosed = await page.waitFor(
    `!document.querySelector('[data-slot="dialog-popup"]')`,
    5_000,
  );
  assert(addDialogClosed, "Add a widget dialog did not close when clicking Close");
  await sleep(250);

  const dragCoords = await page.eval<{
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    beforeOrder: Array<string>;
  } | null>(`(() => {
    const tiles = Array.from(document.querySelectorAll('[data-board-grid] > article'));
    const titles = tiles.map((t) => t.querySelector('h2')?.textContent?.trim() ?? 'Brief');
    const landedTile = tiles.find((t) => t.querySelector('h2')?.textContent?.trim() === 'Landed');
    const inProgTile = tiles.find((t) => t.querySelector('h2')?.textContent?.trim() === 'In progress');
    if (!landedTile || !inProgTile) return null;
    landedTile.scrollIntoView({ block: 'center' });
    const r1 = landedTile.getBoundingClientRect();
    const r2 = inProgTile.getBoundingClientRect();
    return {
      fromX: r1.left + r1.width * 0.5,
      fromY: r1.top + Math.min(40, r1.height * 0.5),
      toX: r2.left + r2.width * 0.45,
      toY: r2.top + Math.min(40, r2.height * 0.5),
      beforeOrder: titles,
    };
  })()`);
  assert(dragCoords !== null, "Could not locate Landed / In progress tiles for DnD test");
  await page.mouse("mousePressed", dragCoords.fromX, dragCoords.fromY, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  for (let step = 1; step <= 10; step++) {
    const t = step / 10;
    const mx = dragCoords.fromX + (dragCoords.toX - dragCoords.fromX) * t;
    const my = dragCoords.fromY + (dragCoords.toY - dragCoords.fromY) * t;
    await page.mouse("mouseMoved", mx, my, { button: "left", buttons: 1 });
    await sleep(30);
  }
  await sleep(200);
  await page.shot("e2e-03c-board-dnd-mid");
  const midDragCheck = await page.eval<{
    overflowX: boolean;
    hasScaledTile: boolean;
    clippedTiles: Array<string>;
    hasCompactPreview: boolean;
    destinationMatches: boolean;
    overlayWidth: number;
    renameInputWidth: number;
  }>(`(() => {
    const tiles = Array.from(document.querySelectorAll('[data-board-grid] > article'));
    const clippedTiles = [];
    let hasScaledTile = false;
    for (const tile of tiles) {
      const tf = getComputedStyle(tile).transform;
      if (tf && tf !== 'none') {
        const m = tf.match(/matrix\\(([^)]+)\\)/);
        if (m) {
          const parts = m[1].split(',').map((s) => Number(s.trim()));
          if (Math.abs((parts[0] ?? 1) - 1) > 0.02 || Math.abs((parts[3] ?? 1) - 1) > 0.02) {
            hasScaledTile = true;
          }
        }
      }
      const r = tile.getBoundingClientRect();
      if (r.left < -4 || r.right > window.innerWidth + 4) {
        clippedTiles.push(tile.querySelector('h2')?.textContent?.trim() ?? 'tile');
      }
    }
    const overlayEl = document.querySelector('[data-drag-overlay-widget]');
    const overlayRect = overlayEl?.getBoundingClientRect();
    const overlayText = overlayEl?.textContent ?? '';
    const source = tiles.find(tile => tile.getAttribute("aria-label") === "Landed");
    const target = tiles.find(tile => tile.getAttribute("aria-label") === "In progress")?.getBoundingClientRect();
    const marker = document.querySelector("[data-board-drop-target]")?.getBoundingClientRect();
    const destinationMatches = Boolean(marker && target &&
      ["top", "bottom", "left", "right"].every(edge => Math.abs(marker[edge] - target[edge]) <= 1));
    const hasCompactPreview = Boolean(
      overlayEl &&
      overlayRect &&
      overlayRect.width > 0 && overlayRect.width <= 256 &&
      overlayRect.height > 0 && overlayRect.height <= 48 &&
      overlayRect.left >= 0 && overlayRect.right <= innerWidth &&
      overlayText.includes('Landed') &&
      !overlayText.includes('Nothing landed yet.') &&
      source?.textContent.includes('Nothing landed yet.') &&
      Number(getComputedStyle(source).opacity) < 1
    );
    const renameWrap = document.querySelector('[data-board-rename-input]');
    const renameInputWidth = renameWrap ? Math.round(renameWrap.getBoundingClientRect().width) : 999;
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      hasScaledTile,
      clippedTiles,
      hasCompactPreview,
      destinationMatches,
      overlayWidth: overlayRect ? Math.round(overlayRect.width) : 0,
      renameInputWidth,
    };
  })()`);
  assert(!midDragCheck.overflowX, "Board edit mid-drag triggered horizontal overflow!");
  assert(
    !midDragCheck.hasScaledTile,
    "Board edit mid-drag applied scaleX/scaleY distortion to a tile!",
  );
  assert(
    midDragCheck.clippedTiles.length === 0,
    `Board edit mid-drag clipped tiles off-screen: ${midDragCheck.clippedTiles.join(", ")}`,
  );
  assert(
    midDragCheck.hasCompactPreview && midDragCheck.destinationMatches,
    `Dragging must show one compact label, dim the source and outline the exact destination (got ${JSON.stringify(midDragCheck)})`,
  );
  assert(
    midDragCheck.renameInputWidth > 0 && midDragCheck.renameInputWidth < 115,
    `Board tab rename input must auto-fit 'Board' instead of fixed w-36 (got width=${midDragCheck.renameInputWidth}px)`,
  );

  await page.mouse("mouseReleased", dragCoords.toX, dragCoords.toY, {
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await sleep(450);
  await page.shot("e2e-03d-board-dnd-after");
  await page.eval(
    `Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done')?.click()`,
  );
  await sleep(450);

  const afterOrder = await page.eval<Array<string>>(
    `Array.from(document.querySelectorAll('[data-board-grid] > article')).map((t) => t.querySelector('h2')?.textContent?.trim() ?? 'Brief')`,
  );
  const landedIdxAfter = afterOrder.indexOf("Landed");
  const inProgIdxAfter = afterOrder.indexOf("In progress");
  assert(
    landedIdxAfter >= 0 && inProgIdxAfter >= 0 && landedIdxAfter < inProgIdxAfter,
    `Board DnD did not reorder 'Landed' before 'In progress' (before=${JSON.stringify(dragCoords.beforeOrder)}, after=${JSON.stringify(afterOrder)})`,
  );

  // Re-enter Edit Mode briefly to verify "Add a widget" dialog ScrollArea does not inherit rounded corners
  await page.eval(`document.querySelector('button[aria-label="Edit the board"]')?.click()`);
  await page.waitFor(`Boolean(document.querySelector('button[aria-label="Add a widget"]'))`, 4_000);
  await page.eval(`document.querySelector('button[aria-label="Add a widget"]')?.click()`);
  const galleryDialogReady = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="dialog-popup"] [data-slot="scroll-area-viewport"]'))`,
    5_000,
  );
  assert(galleryDialogReady, "Add a widget dialog did not open");
  await sleep(250);
  await page.shot("e2e-03e-add-widget-dialog");
  const addDialogRadii = await page.eval<{
    rootTopRight: string;
    rootBottomRight: string;
    viewportTopRight: string;
    viewportBottomRight: string;
  }>(`(() => {
    const vp = document.querySelector('[data-slot="dialog-popup"] [data-slot="scroll-area-viewport"]');
    const root = vp?.parentElement;
    const rs = root ? getComputedStyle(root) : null;
    const vs = vp ? getComputedStyle(vp) : null;
    return {
      rootTopRight: rs?.borderTopRightRadius ?? '',
      rootBottomRight: rs?.borderBottomRightRadius ?? '',
      viewportTopRight: vs?.borderTopRightRadius ?? '',
      viewportBottomRight: vs?.borderBottomRightRadius ?? '',
    };
  })()`);
  assert(
    addDialogRadii.rootTopRight === "0px" &&
      addDialogRadii.rootBottomRight === "0px" &&
      addDialogRadii.viewportTopRight === "0px" &&
      addDialogRadii.viewportBottomRight === "0px",
    `Add a widget dialog ScrollArea still inherits rounded corners: ${JSON.stringify(addDialogRadii)}`,
  );
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Close')?.click()`,
  );
  await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 3_000);
  await page.eval(
    `Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === 'Done')?.click()`,
  );
  await page.waitFor(`!document.querySelector('button[aria-label="Add a widget"]')`, 3_000);
  await sleep(150);
}

export async function verifyCustomBoardLifecycle({ page }: E2eSession): Promise<void> {
  // Verify custom board creation + edit-mode Delete board flow (strictly inside edit mode, zero dangling overflow menu)
  await page.eval(`document.querySelector('main header button[aria-label="New board"]')?.click()`);
  const newBoardDialogReady = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="dialog-popup"] input'))`,
    4_000,
  );
  assert(newBoardDialogReady, "New board dialog did not open");
  await page.eval(`(() => {
    const inp = document.querySelector('[data-slot="dialog-popup"] input');
    if (!inp) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(inp, 'Ops');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.waitFor(
    `(() => { const b = Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((el) => (el.textContent ?? '').trim() === 'Create board'); return Boolean(b && !b.disabled); })()`,
    3_000,
  );
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => (b.textContent ?? '').trim() === 'Create board')?.click()`,
  );
  const opsBoardActive = await page.waitFor(
    `location.pathname === '/echo/boards/ops' && (document.querySelector('main header')?.innerText ?? '').includes('Ops') && !document.querySelector('main header button[aria-label="Delete board"]')`,
    5_000,
  );
  assert(
    opsBoardActive,
    "Custom board 'Ops' did not open cleanly without Delete button in view mode",
  );
  await sleep(250);
  await page.eval(
    `document.querySelector('main header button[aria-label="Edit the board"]')?.click()`,
  );
  const boardDeleteInEditReady = await page.waitFor(
    `Boolean(document.querySelector('main header button[aria-label="Delete board"]')) && !document.querySelector('main header button[aria-label^="Board options"]')`,
    4_000,
  );
  assert(
    boardDeleteInEditReady,
    "Custom board edit mode must expose Delete board directly without a dangling overflow menu",
  );
  await page.eval(
    `document.querySelector('main header button[aria-label="Delete board"]')?.click()`,
  );
  const deleteBoardDialogReady = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="alert-dialog-popup"]'))`,
    4_000,
  );
  assert(deleteBoardDialogReady, "Delete board confirmation dialog did not open");
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="alert-dialog-popup"] button')).find((b) => (b.textContent ?? '').trim() === 'Delete board')?.click()`,
  );
  const opsBoardDeleted = await page.waitFor(
    `(location.pathname === '/echo' || location.pathname === '/echo/board') && !document.querySelector('main header')?.innerText.includes('Ops')`,
    5_000,
  );
  assert(
    opsBoardDeleted,
    "Deleting custom board 'Ops' did not remove it and return to default Board",
  );
}

export async function verifyResponsiveRootBoard({ page, baseUrl }: E2eSession): Promise<void> {
  // 9. Multi-viewport responsive (1280px, 1024px, 390px mobile) & Light Mode checks
  await page.goto(`${baseUrl}/echo`, 1200);
  for (const [label, w, h, mobile] of [
    ["1280", 1280, 800, false],
    ["1024", 1024, 768, false],
    ["mobile-390", 390, 844, true],
  ] as const) {
    await page.resize(w, h, mobile);
    await verifyComposerDock(page, "Root " + label, true);
    const layout = await page.eval<{ overflow: boolean; hasSheetOpen: boolean }>(`(() => ({
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      hasSheetOpen: Boolean(document.querySelector('[data-side-chat-pane]')),
    }))()`);
    await page.shot(`e2e-11-root-${label}`);
    assert(!layout.overflow, `Horizontal overflow detected at ${label} (${w}x${h})`);
    if (w < 1280) {
      assert(
        !layout.hasSheetOpen,
        `Orchestrator sheet auto-opened uninvited at ${label} (${w}x${h})`,
      );
    }
  }
  await page.resize(1440, 900, false);
  await page.setColorScheme("light");
  await page.shot("e2e-12-root-light");
  await page.setColorScheme("dark");
}
