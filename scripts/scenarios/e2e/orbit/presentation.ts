/** Orbit as a presentation of the whole app: its Board face, conversation, Settings backdrop and screen sizes. */
import { verifyBriefMenu } from "../boards.ts";
import { verifyComposerDock } from "../composer.ts";
import { verifyOrchestratorDetails } from "../orchestrator.ts";
import { assert, sleep, type E2eSession } from "../support.ts";
import type { SeededWorkspace } from "../workspace-data.ts";
import {
  measureBoardTabs,
  orbitSpaceSelector,
  verifyOrbitImage,
  verifyOrbitPath,
} from "./checks.ts";

export async function verifyOrbitBoardFace(
  { page, baseUrl }: E2eSession,
  standardTabStyle: string,
): Promise<void> {
  // 11h. Board Face Toggle inside Orbit ('W' key on Root)
  await page.goto(`${baseUrl}/echo/orbit`, 1200);
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  const orbitBoardFaceReady = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-board-face] [data-board-grid]'))`,
    6_000,
  );
  assert(orbitBoardFaceReady, "Pressing 'W' in Orbit Root did not switch to embedded Board face");
  const boardFaceCheck = await page.eval<{
    noDuplicateHeader: boolean;
    hasComposer: boolean;
  }>(`(() => ({
    noDuplicateHeader: !document.querySelector('[data-orbit-board-face] [data-echo-overview-trigger]') &&
      document.querySelectorAll('button[aria-label="Settings and environments"]').length === 1,
    hasComposer: Boolean(document.querySelector('[data-orbit-composer]')),
  }))()`);
  assert(
    boardFaceCheck.noDuplicateHeader && boardFaceCheck.hasComposer,
    `Orbit Board Face check failed: ${JSON.stringify(boardFaceCheck)}`,
  );
  await sleep(350);
  await verifyOrbitPath(page, "board-face");
  assert(
    (await measureBoardTabs(page, "[data-orbit-faces]")) === standardTabStyle,
    "Embedded and standard board tabs use different styles",
  );
  await verifyComposerDock(page, "Orbit Root Board", true);
  await verifyBriefMenu(page, "[data-orbit-board-face]");
  await page.shot("e2e-15h-orbit-board-face");

  // Toggle back to Overview face via 'W'
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  await page.waitFor(`Boolean(document.querySelector('[data-orbit-canvas]'))`, 5_000);
  await sleep(250);
}

export async function verifyOrbitConversation({ page }: E2eSession): Promise<void> {
  // 11i. Unboxed Open-Canvas Orchestrator Conversation via 'C' key
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`,
  );
  const orbitCanvasChatReady = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-conversation-canvas] [contenteditable="true"]')) && Boolean(document.querySelector('.ob-root.is-chat-open')) && Boolean(document.querySelector('[data-orbit-chat-back]:not([disabled])'))`,
    12_000,
  );
  assert(
    orbitCanvasChatReady,
    "Pressing 'C' in Orbit did not open unboxed Open-Canvas Orchestrator conversation",
  );
  await sleep(350);
  await verifyOrchestratorDetails(page, true);
  const orbitCanvasCheck = await page.eval<{
    hasTopRightBackBtn: boolean;
    hasLeftBackBtn: boolean;
    hasFooterIcons: boolean;
    emptyPlaceholderHidden: boolean;
  }>(`(() => {
    const chatWrap = document.querySelector('[data-orbit-conversation-canvas] [data-echo-orchestrator-chat]');
    const isEmpty = chatWrap?.getAttribute('data-echo-orchestrator-empty') === 'true';
    const conv = chatWrap?.querySelector('[data-workspace-area="conversation"]');
    const convHidden = !isEmpty || (conv ? getComputedStyle(conv).visibility === 'hidden' : true);
    return {
      hasTopRightBackBtn: Boolean(document.querySelector('[data-orbit-back-to-overview]')),
      hasLeftBackBtn: Boolean(document.querySelector('[data-orbit-chat-back]:not([disabled])')),
      hasFooterIcons: document.querySelectorAll('[data-orbit-footer-chrome] [data-slot="sidebar-menu-button"]').length >= 1,
      emptyPlaceholderHidden: convHidden,
    };
  })()`);
  assert(
    !orbitCanvasCheck.hasTopRightBackBtn &&
      orbitCanvasCheck.hasLeftBackBtn &&
      orbitCanvasCheck.hasFooterIcons &&
      orbitCanvasCheck.emptyPlaceholderHidden,
    `Orbit Open-Canvas check failed: ${JSON.stringify(orbitCanvasCheck)}`,
  );
  await verifyOrbitPath(page, "sheet");
  await page.shot("e2e-15i-orbit-sheet");
  await page.resize(320, 720, true);
  assert(
    await page.waitFor(
      "matchMedia('(width: 320px)').matches && document.querySelector('[data-orbit-chat-back]')",
    ),
    "Orbit conversation did not settle at 320px",
  );
  await verifyOrbitPath(page, "conversation on small phone");
  await page.shot("e2e-15i-orbit-sheet-phone");
  await page.resize(1440, 900, false);
  // Close Open-Canvas via left Back arrow, then re-open via 'C' and verify Escape also closes it
  await page.eval(`document.querySelector('[data-orbit-chat-back]')?.click()`);
  const closedViaBackArrow = await page.waitFor(
    `!document.querySelector('[data-orbit-conversation-canvas]') && !document.querySelector('.ob-root.is-chat-open')`,
    4_000,
  );
  assert(
    closedViaBackArrow,
    "Clicking left Back arrow did not close Orbit Open-Canvas conversation",
  );
  await sleep(150);
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`,
  );
  await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-conversation-canvas] [contenteditable="true"]'))`,
    6_000,
  );
  await sleep(150);
  // Close Open-Canvas via Escape
  const escPreDiag = await page.eval(`(() => {
    const sel = '[data-app-modal], [role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden]):not([aria-hidden="true"]), [data-slot="dialog-popup"]:not([data-closed]):not([hidden]), [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden]), [data-composer-command-drawer="true"]';
    const beforeMatched = document.querySelector(sel)?.outerHTML?.slice(0, 200) ?? null;
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    return { beforeMatched, defaultPrevented: ev.defaultPrevented };
  })()`);
  const orbitCanvasClosed = await page.waitFor(
    `!document.querySelector('[data-orbit-conversation-canvas]') && !document.querySelector('.ob-root.is-chat-open')`,
    4_000,
  );
  if (!orbitCanvasClosed) {
    const diag = await page.eval(`(() => ({
      hasCanvas: Boolean(document.querySelector('[data-orbit-conversation-canvas]')),
      isChatOpen: Boolean(document.querySelector('.ob-root.is-chat-open')),
      activeEl: document.activeElement?.tagName ?? null,
    }))()`);
    assert(
      false,
      `Pressing Escape did not close Orbit Open-Canvas conversation: pre=${JSON.stringify(escPreDiag)} post=${JSON.stringify(diag)}`,
    );
  }
  await sleep(250);
}

export async function verifyOrbitSettingsBackdrop({ page }: E2eSession): Promise<void> {
  // 11j. Settings overlay backdrop over Orbit preserves mounted Orbit shell inert with ZERO remount
  await page.eval(`(() => {
    const shell = document.querySelector('[data-echo-orbit-view]');
    if (shell) shell.__e2eOrbitMarker = 'preserved_orbit';
  })()`);
  await page.eval(
    `document.querySelector('button[aria-label="Settings and environments"]')?.click()`,
  );
  await page.waitFor(`Boolean(document.querySelector('[data-slot="menu-popup"]'))`, 4_000);
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="menu-popup"] [role="menuitem"]')).find((el) => el.textContent?.trim() === 'Settings')?.click()`,
  );
  const settingsOverOrbitReady = await page.waitFor(
    `Boolean(document.querySelector('[data-app-modal]')) && location.pathname.startsWith('/settings')`,
    6_000,
  );
  assert(settingsOverOrbitReady, "Opening Settings from Orbit did not open Settings modal");
  const orbitBackdropCheck = await page.eval<{
    keptMounted: boolean;
    markerIntact: boolean;
    shellInert: boolean;
  }>(`(() => {
    const routeShell = document.querySelector('[data-echo-route-shell]');
    const orbitEl = document.querySelector('[data-echo-orbit-view]');
    return {
      keptMounted: Boolean(orbitEl),
      markerIntact: Boolean(orbitEl && orbitEl.__e2eOrbitMarker === 'preserved_orbit'),
      shellInert: Boolean(routeShell?.hasAttribute('inert')),
    };
  })()`);
  assert(
    orbitBackdropCheck.keptMounted &&
      orbitBackdropCheck.markerIntact &&
      orbitBackdropCheck.shellInert,
    `Orbit did not remain mounted & inert behind Settings modal: ${JSON.stringify(orbitBackdropCheck)}`,
  );
  await sleep(250);
  await page.shot("e2e-15j-orbit-settings-backdrop");
  // Close Settings modal
  await page.eval(
    `document.querySelector('[data-app-modal] button[aria-label="Close settings"], [data-app-modal] button[aria-label="Close"]')?.click()`,
  );
  await page.waitFor(`!document.querySelector('[data-app-modal]')`, 5_000);
  await sleep(250);
}

export async function verifyOrbitScreenSizes(
  { page }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  const orbitImageSpace = orbitSpaceSelector(seeded.spaceId);
  // 11k. Portrait Tablet (768x1024 -> .turn rotated world + collapsed .ob-allb faces)
  await page.resize(768, 1024, false);
  await sleep(450);
  const tabletCheck = await page.eval<{
    isTurn: boolean;
    hasCollapsedFaces: boolean;
    overflowX: boolean;
    isChatOpen: boolean;
    hasFacesNav: boolean;
    level: string | null;
    face: string | null;
    pathname: string;
    viewport: string;
  }>(`(() => ({
    isTurn: Boolean(document.querySelector('.ob-root.turn')),
    hasCollapsedFaces: Boolean(document.querySelector('[data-orbit-collapsed-faces]')),
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
    isChatOpen: Boolean(document.querySelector('.ob-root.is-chat-open')),
    hasFacesNav: Boolean(document.querySelector('[data-orbit-faces]')),
    level: document.querySelector('[data-echo-orbit-view]')?.getAttribute('data-orbit-level') ?? null,
    face: document.querySelector('[data-echo-orbit-view]')?.getAttribute('data-orbit-face') ?? null,
    pathname: location.pathname,
    viewport: window.innerWidth + 'x' + window.innerHeight,
  }))()`);
  assert(
    tabletCheck.isTurn && tabletCheck.hasCollapsedFaces && !tabletCheck.overflowX,
    `Orbit portrait tablet check failed: ${JSON.stringify(tabletCheck)}`,
  );
  await verifyOrbitPath(page, "tablet-portrait");
  await page.shot("e2e-15k-orbit-tablet-portrait");

  // 11l. Phone (390x844 -> .turn.small)
  await page.resize(390, 844, true);
  await sleep(450);
  const phoneCheck = await page.eval<{ isSmallTurn: boolean; overflowX: boolean }>(`(() => ({
    isSmallTurn: Boolean(document.querySelector('.ob-root.turn.small')),
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  }))()`);
  assert(
    phoneCheck.isSmallTurn && !phoneCheck.overflowX,
    `Orbit phone check failed: ${JSON.stringify(phoneCheck)}`,
  );
  await verifyOrbitPath(page, "phone");
  await page.shot("e2e-15l-orbit-phone");

  // 11m. Desktop Light Mode (1440x900)
  await page.resize(1440, 900, false);
  await page.setColorScheme("light");
  await sleep(450);
  await verifyOrbitPath(page, "light");
  await verifyOrbitImage(page, orbitImageSpace);
  await page.shot("e2e-15m-orbit-light");
  await page.setColorScheme("dark");
  await sleep(200);
}

export async function exitOrbit({ page }: E2eSession): Promise<void> {
  // 11n. Bidirectional 'V' toggle back to Dashboard (/echo) restores T3 sidebar cleanly
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }))`,
  );
  const backToDashReady = await page.waitFor(
    `location.pathname === '/echo' && !document.querySelector('[data-orbit-presentation="true"]') &&
      document.querySelector('[data-app-sidebar] [data-space-switcher]')?.getBoundingClientRect().width > 0`,
    6_000,
  );
  assert(
    backToDashReady,
    "Pressing 'V' in Orbit did not return cleanly to Dashboard /echo and restore sidebar",
  );
}
