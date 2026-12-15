/** Orbit's map of the workspace: entering it, focusing a Space, grouping Spaces and arranging them. */
import type { CdpPage } from "../browser.ts";
import { assert, sleep, type E2eSession } from "../support.ts";
import type { OrbitWorkspace, SeededWorkspace } from "../workspace-data.ts";
import {
  measureBoardTabs,
  orbitSpaceSelector,
  verifyOrbitImage,
  verifyOrbitPath,
} from "./checks.ts";

async function verifyOrbitUtilities(page: CdpPage): Promise<void> {
  const clean = `Boolean(document.querySelector('[data-orbit-presentation="true"]')) &&
    !document.querySelector('[data-app-sidebar], [data-slot="sidebar-rail"], [data-slot="sidebar-gap"]')`;
  const returnControl = '[data-orbit-utility-header] button[aria-label="Back"]';
  const origin = await page.eval<string>("location.href");
  const preference = await page.eval<string | null>(
    "localStorage.getItem('chat_thread_sidebar_open')",
  );
  const restored = `location.href === ${JSON.stringify(origin)} && ${clean} &&
    document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"]')`;
  // Usage and Settings are native modals. They must preserve the live cluster behind them.
  await page.eval(
    `document.querySelector('[data-orbit-footer-chrome] button[aria-label="Usage"]')?.click()`,
  );
  assert(
    await page.waitFor(`location.pathname === '/usage' && ${clean} &&
    document.querySelector('[data-app-modal]') && document.querySelector('[data-echo-route-shell][inert] [data-orbit-level="cluster"]')`),
    "Usage replaced the selected Orbit cluster or exposed the sidebar",
  );
  await page.eval(`document.querySelector('[data-app-modal] button[aria-label="Close"]').click()`);
  assert(
    await page.waitFor(`!document.querySelector('[data-app-modal]') && ${restored}`),
    "Usage did not return to Orbit",
  );
  for (const [label, path] of [
    ["Issues", "/issues"],
    ["Pull requests", "/pull-requests"],
  ] as const) {
    const selector = `[data-orbit-footer-chrome] button[aria-label="${label}"]`;
    const available = await page.waitFor(`document.querySelector('${selector}')`, 1500);
    if (!available && label === "Issues") {
      console.log("[e2e] Server does not advertise the Issues capability.");
      continue;
    }
    assert(available, "Missing " + label + " utility");
    const result = await page.eval<{ clean: boolean; arrived: boolean }>(`(async () => {
      const shown = () => location.pathname === '${path}' && document.querySelector('${returnControl}')?.getBoundingClientRect().width > 0;
      const start = performance.now();
      document.querySelector('${selector}').click();
      let clean = true;
      do {
        await new Promise(requestAnimationFrame);
        clean &&= (${clean});
      } while ((!shown() || performance.now() - start < 420) && performance.now() - start < 6000);
      return { clean, arrived: shown() };
    })()`);
    assert(
      result.arrived && result.clean,
      `${label} did not retain the Orbit presentation through navigation: ${JSON.stringify(result)}`,
    );
    const header = await page.eval<boolean>(`(() => {
      const nav = document.querySelector('[data-orbit-utility-header]');
      if (!nav?.textContent.includes('Echo') || !nav.textContent.toLowerCase().includes('${label.toLowerCase()}')) return false;
      const items = Array.from(nav.querySelectorAll('ol > *')).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
      return Boolean(nav.querySelector('button[aria-label="Forward"]')) &&
        items.length >= 3 && items.every((r, i) => i === 0 || r.left >= items[i - 1].right - 1) &&
        !document.querySelector('[data-orbit-utility-return]');
    })()`);
    assert(header, label + " must keep non-overlapping Echo, title and history controls");
    await verifyOrbitPath(page, label);
    await page.shot("e2e-15-" + path.slice(1));
    await page.resize(390, 844, true);
    await verifyOrbitPath(page, label + " on phone");
    await page.shot("e2e-15-" + path.slice(1) + "-phone");
    if (path === "/pull-requests") {
      // Give the empty fixture scroll depth so the real condensed header mounts.
      await page.eval(`(() => {
        const list = document.querySelector('[data-workspace-area="pull-requests"] .topbar-scroll-fade');
        list.firstElementChild.style.minHeight = "200vh";
        list.scrollTop = 500;
      })()`);
      const search = 'header button[aria-label="Search pull requests"]';
      assert(
        await page.waitFor(`document.querySelector('${search}')`),
        "PR header did not condense",
      );
      await verifyOrbitPath(page, "condensed pull requests");
      await page.eval(`document.querySelector('${search}').click()`);
      assert(
        await page.waitFor("document.querySelector('header input:focus')"),
        "PR search did not expand",
      );
      await page.resize(320, 720, true);
      await verifyOrbitPath(page, "expanded PR search");
      await page.shot("e2e-15-pr-search-phone");
      await page.eval("document.activeElement?.blur()");
    }
    await page.resize(1440, 900, false);
    await page.eval(`document.querySelector('${returnControl}').click()`);
    assert(await page.waitFor(restored), "Back did not restore the exact Orbit cluster");
    await page.eval("history.forward()");
    assert(
      await page.waitFor(
        `location.pathname === '${path}' && ${clean} && document.querySelector('${returnControl}')`,
      ),
      "Forward exposed the normal sidebar",
    );
    await page.eval(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`,
    );
    assert(await page.waitFor(restored), "Escape did not return to Orbit");
    assert(
      (await page.eval("localStorage.getItem('chat_thread_sidebar_open')")) === preference,
      "Orbit utilities changed the saved sidebar preference",
    );
  }
}

/** Returns the style of the standard Board tabs, which Orbit's own tabs must match. */
export async function enterOrbitFromRootBoard({ page, baseUrl }: E2eSession) {
  // Navigate to Root Board, measure Standard View corner & footer alignment, then click Overview to enter Orbit
  await page.goto(`${baseUrl}/echo`, 1200);
  // Every workspace header has an Overview button. Wait for the loaded Root Board
  // before clicking, including when a previous Space is still being restored.
  const overviewBtnReady = await page.waitFor(
    `location.pathname === '/echo' &&
      document.querySelector('nav[aria-label="Board path"] [data-echo-workspace="root"]') &&
      document.querySelector('[data-board-grid]') &&
      document.querySelector('[data-echo-overview-trigger]')?.getBoundingClientRect().width > 0`,
  );
  assert(overviewBtnReady, "Overview trigger button did not mount on Root Board");
  const standardTabStyle = await measureBoardTabs(page, "[data-echo-board-tabs]");
  const standardChromeGeom = await page.eval<{
    cornerRight: number;
    cornerTop: number;
    rightEdgeInset: number;
    gapBeforeCorner: number;
    footerSettingsLeft: number;
    footerSettingsBottom: number;
  }>(`(() => {
    const corner = document.querySelector('button[aria-label="Settings and environments"]')?.getBoundingClientRect();
    const overview = document.querySelector('[data-echo-overview-trigger]')?.getBoundingClientRect();
    const footerSettings = document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-footer"] button[aria-label="Settings"]')?.getBoundingClientRect();
    return {
      cornerRight: Math.round(corner?.right ?? -1),
      cornerTop: Math.round(corner?.top ?? -1),
      rightEdgeInset: corner ? Math.round(window.innerWidth - corner.right) : -1,
      gapBeforeCorner: corner && overview ? Math.round(corner.left - overview.right) : -1,
      footerSettingsLeft: Math.round(footerSettings?.left ?? -1),
      footerSettingsBottom: Math.round(footerSettings?.bottom ?? -1),
    };
  })()`);
  const overviewPoint = await page.eval<{ x: number; y: number }>(`(async () => {
    await new Promise(requestAnimationFrame);
    const button = document.querySelector('[data-echo-overview-trigger]');
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (!button.contains(document.elementFromPoint(x, y))) throw Error('Overview button is covered');
    return { x, y };
  })()`);
  await page.mouse("mousePressed", overviewPoint.x, overviewPoint.y);
  await page.mouse("mouseReleased", overviewPoint.x, overviewPoint.y);
  // Sample the shell, lazy route and rendered canvas together. A route change
  // can finish before the first layout on a cold headless browser.
  const orbitEntry = `(() => {
    const canvas = document.querySelector('[data-orbit-canvas]');
    const view = canvas?.closest('[data-echo-orbit-view]');
    const rect = canvas?.getBoundingClientRect();
    return {
      path: location.pathname,
      level: view?.getAttribute('data-orbit-level'),
      presentation: view?.closest('[data-orbit-presentation]')?.getAttribute('data-orbit-presentation'),
      visible: Boolean(rect && rect.width && rect.height),
      spaces: canvas?.querySelectorAll('[data-orbit-space-id]').length ?? 0,
    };
  })()`;
  const orbitRootReady = await page.waitFor(
    `(() => {
    const entry = ${orbitEntry};
    return entry.path === '/echo/orbit' && entry.presentation === 'true' &&
      entry.level === 'root' && entry.visible && entry.spaces >= 2;
  })()`,
    30_000,
  );
  if (!orbitRootReady) {
    await page.shot("e2e-orbit-entry-failure");
    const state = await page.eval(orbitEntry);
    throw new Error(
      `Overview failed to open Orbit Root: ${JSON.stringify(state)} ${page.consoleErrors.join("\n")}`,
    );
  }
  await page.eval(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
  );
  const orbitChromeGeom = await page.eval<{
    cornerRight: number;
    cornerTop: number;
    rightEdgeInset: number;
    gapBeforeCorner: number;
    footerSettingsLeft: number;
    footerSettingsBottom: number;
    updateBtnRight: number | null;
  }>(`(() => {
    const corner = document.querySelector('button[aria-label="Settings and environments"]')?.getBoundingClientRect();
    const exitBtn = document.querySelector('[data-orbit-exit-btn]')?.getBoundingClientRect();
    const footerSettings = document.querySelector('[data-orbit-footer-chrome] button[aria-label="Settings"]')?.getBoundingClientRect();
    const updateBtn = Array.from(document.querySelectorAll('[data-orbit-footer-chrome] button'))
      .find((b) => /update/i.test(b.getAttribute('aria-label') ?? ''));
    const updateRect = updateBtn?.getBoundingClientRect();
    return {
      cornerRight: Math.round(corner?.right ?? -1),
      cornerTop: Math.round(corner?.top ?? -1),
      rightEdgeInset: corner ? Math.round(window.innerWidth - corner.right) : -1,
      gapBeforeCorner: corner && exitBtn ? Math.round(corner.left - exitBtn.right) : -1,
      footerSettingsLeft: Math.round(footerSettings?.left ?? -1),
      footerSettingsBottom: Math.round(footerSettings?.bottom ?? -1),
      updateBtnRight: updateRect && updateRect.width > 0 ? Math.round(updateRect.right) : null,
    };
  })()`);
  assert(
    Math.abs(orbitChromeGeom.cornerRight - standardChromeGeom.cornerRight) <= 1 &&
      Math.abs(orbitChromeGeom.cornerTop - standardChromeGeom.cornerTop) <= 1 &&
      standardChromeGeom.rightEdgeInset >= 10 &&
      standardChromeGeom.rightEdgeInset <= 14 &&
      orbitChromeGeom.rightEdgeInset >= 10 &&
      orbitChromeGeom.rightEdgeInset <= 14 &&
      standardChromeGeom.gapBeforeCorner >= 10 &&
      standardChromeGeom.gapBeforeCorner <= 14 &&
      orbitChromeGeom.gapBeforeCorner >= 10 &&
      orbitChromeGeom.gapBeforeCorner <= 14 &&
      Math.abs(orbitChromeGeom.footerSettingsLeft - standardChromeGeom.footerSettingsLeft) <= 1 &&
      Math.abs(orbitChromeGeom.footerSettingsBottom - standardChromeGeom.footerSettingsBottom) <=
        1 &&
      (orbitChromeGeom.updateBtnRight === null ||
        Math.abs(orbitChromeGeom.updateBtnRight - orbitChromeGeom.cornerRight) <= 4),
    `Orbit chrome does not align cleanly with Standard View chrome / 12px edge inset / avatar spacing: standard=${JSON.stringify(standardChromeGeom)} orbit=${JSON.stringify(orbitChromeGeom)}`,
  );
  await verifyOrbitPath(page, "root-desktop");
  await page.shot("e2e-15a-orbit-root-desktop");
  return standardTabStyle;
}

export async function verifyOrbitRoot(
  { page }: E2eSession,
  standardTabStyle: string,
): Promise<void> {
  const orbitRootCheck = await page.eval<{
    sidebarHidden: boolean;
    noStandaloneOrch: boolean;
    singleCornerMenu: boolean;
    hasOverviewFaceTab: boolean;
    noOrbitWordInUi: boolean;
    hasNodes: boolean;
    hasLayoutTrigger: boolean;
    hasComposer: boolean;
    overflowX: boolean;
  }>(`(() => {
    const sb = document.querySelector('[data-slot="sidebar"]');
    const sidebarHidden = !sb || getComputedStyle(sb).display === 'none';
    const noStandaloneOrch = !document.querySelector('aside[aria-label="Orchestrator"]');
    const singleCornerMenu = document.querySelectorAll('button[aria-label="Settings and environments"]').length === 1;
    const faces = document.querySelector('[data-orbit-faces]');
    const hasOverviewFaceTab = Boolean(faces && faces.textContent?.includes('Overview'));
    const visibleText = (document.querySelector('[data-echo-orbit-view]')?.innerText ?? '').toLowerCase();
    const noOrbitWordInUi = !visibleText.includes('orbit');
    const hasNodes = document.querySelectorAll('[data-orbit-space-id]').length >= 2;
    const hasLayoutTrigger = Boolean(document.querySelector('[data-orbit-layout-trigger]'));
    const hasComposer = Boolean(document.querySelector('[data-orbit-composer]'));
    return {
      sidebarHidden,
      noStandaloneOrch,
      singleCornerMenu,
      hasOverviewFaceTab,
      noOrbitWordInUi,
      hasNodes,
      hasLayoutTrigger,
      hasComposer,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  assert(
    orbitRootCheck.sidebarHidden &&
      orbitRootCheck.noStandaloneOrch &&
      orbitRootCheck.singleCornerMenu &&
      orbitRootCheck.hasOverviewFaceTab &&
      orbitRootCheck.noOrbitWordInUi &&
      orbitRootCheck.hasNodes &&
      orbitRootCheck.hasLayoutTrigger &&
      orbitRootCheck.hasComposer &&
      !orbitRootCheck.overflowX,
    `Orbit Root desktop check failed: ${JSON.stringify(orbitRootCheck)}`,
  );
  assert(
    (await measureBoardTabs(page, "[data-orbit-faces]")) === standardTabStyle,
    "Overview and standard board tabs use different styles",
  );

  const orbitRingStyle = await page.eval<{
    okSegCount: number;
    okSegStrokeMatchesInk: boolean;
    okSegOpacity: number | null;
    badBadgeCount: number;
    badBadgeOpticallyNudged: boolean;
  }>(`(() => {
    const root = document.querySelector('.ob-root');
    const rootInk = root ? getComputedStyle(root).color : '';
    const okSegs = Array.from(document.querySelectorAll('.ob-dial-seg.sg-ok'));
    const firstOk = okSegs[0] ?? null;
    const okCs = firstOk ? getComputedStyle(firstOk) : null;
    const okSegStrokeMatchesInk = !okCs || okCs.stroke === rootInk;
    const okSegOpacity = okCs ? Number.parseFloat(okCs.opacity) : null;
    const badSvgs = Array.from(document.querySelectorAll('.ob-act-mark.t-bad svg'));
    const firstBad = badSvgs[0] ?? null;
    const badCs = firstBad ? getComputedStyle(firstBad) : null;
    const badBadgeOpticallyNudged =
      !badCs ||
      (badCs.translate && badCs.translate !== 'none' && badCs.translate.includes('-')) ||
      (badCs.transform && badCs.transform !== 'none' && badCs.transform.includes('-'));
    return {
      okSegCount: okSegs.length,
      okSegStrokeMatchesInk,
      okSegOpacity,
      badBadgeCount: badSvgs.length,
      badBadgeOpticallyNudged,
    };
  })()`);
  assert(
    orbitRingStyle.okSegStrokeMatchesInk &&
      (orbitRingStyle.okSegOpacity === null ||
        (orbitRingStyle.okSegOpacity >= 0.35 && orbitRingStyle.okSegOpacity <= 0.45)) &&
      orbitRingStyle.badBadgeOpticallyNudged,
    `Orbit ring / failed-badge centering check failed: ${JSON.stringify(orbitRingStyle)}`,
  );
}

export async function verifyOrbitReloadKeepsSpaces({ page, baseUrl }: E2eSession): Promise<void> {
  // Full browser reload on /echo/orbit MUST NEVER flash [data-orbit-empty-root] ("Echo is ready on...") while hydrating spaces.
  const reloadWatcherId = await page.addInitScript(`
    window.__echoEmptyFlashSeen = false;
    const checkEmptyFlash = () => {
      if (document.querySelector('[data-orbit-empty-root]')) {
        window.__echoEmptyFlashSeen = true;
      }
    };
    const mo = new MutationObserver(checkEmptyFlash);
    mo.observe(document, { childList: true, subtree: true, attributes: true });
    document.addEventListener('DOMContentLoaded', checkEmptyFlash);
  `);
  try {
    await page.goto(`${baseUrl}/echo/orbit`, 600);
    const reloadedNodesReady = await page.waitFor(
      `document.querySelectorAll('[data-orbit-space-id]').length >= 2`,
      10_000,
    );
    const emptyFlashSeen = await page.eval<boolean>(`Boolean(window.__echoEmptyFlashSeen)`);
    assert(
      reloadedNodesReady && !emptyFlashSeen,
      `Full reload on /echo/orbit flashed empty onboarding screen before hydration (reloadedNodesReady=${reloadedNodesReady}, emptyFlashSeen=${emptyFlashSeen})`,
    );
  } finally {
    await page.removeInitScript(reloadWatcherId);
  }
}

export async function verifyOrbitSpaceArtwork(
  { page }: E2eSession,
  seeded: SeededWorkspace,
  { orbitSeed }: OrbitWorkspace,
): Promise<void> {
  const orbitImageSpace = orbitSpaceSelector(seeded.spaceId);
  await verifyOrbitImage(page, orbitImageSpace);
  const disc = JSON.stringify(orbitSpaceSelector(orbitSeed.space2Id) + " .ob-disc");
  const initials = `(() => {
    const node = document.querySelector(${disc});
    return node && !node.querySelector('[data-space-icon]') && node.textContent.trim() &&
      getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)';
  })()`;
  assert(await page.eval(initials), "Orbit initials lost their Space color");

  const glyphs = [
    { kind: "lucide", name: "server", color: "purple" },
    { kind: "monogram", text: "KE", color: "blue" },
    { kind: "emoji", emoji: "🌊" },
  ] as const;
  const setIcon = async (icon: (typeof glyphs)[number] | null) => {
    const payload = {
      mutationId: "orbit_icon_" + (icon?.kind ?? "reset"),
      spaceId: orbitSeed.space2Id,
      icon,
    };
    await page.eval(`(async () => {
      const response = await fetch('/api/echo/rpc', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'echo.spaces.update', payload: ${JSON.stringify(payload)} }),
      });
      const result = await response.json();
      if (!result.ok) throw Error(JSON.stringify(result.error));
    })()`);
  };
  try {
    for (const icon of glyphs) {
      await setIcon(icon);
      const scale = icon.kind === "monogram" ? 0.64 : 0.5;
      const fits = await page.waitFor(`(() => {
        const node = document.querySelector(${disc});
        const frame = node?.querySelector('[data-space-icon="${icon.kind}"]');
        if (!frame?.firstElementChild) return false;
        const circle = node.getBoundingClientRect();
        const box = frame.getBoundingClientRect();
        return circle.width > 0 &&
          Math.abs(box.width - circle.width * ${scale}) < 1 &&
          Math.abs(box.height - circle.height * ${scale}) < 1 &&
          Math.abs(box.left + box.right - circle.left - circle.right) < 1 &&
          Math.abs(box.top + box.bottom - circle.top - circle.bottom) < 1;
      })()`);
      assert(fits, `Orbit ${icon.kind} should stay centered and inset inside its Space disc`);
      if (icon.kind === "monogram") {
        const singleBackground = await page.eval(`(() => {
          const node = document.querySelector(${disc});
          const frame = node?.querySelector('[data-space-icon="monogram"]');
          const transparent = "rgba(0, 0, 0, 0)";
          return frame?.textContent.trim() === "KE" &&
            getComputedStyle(node).backgroundColor !== transparent &&
            [frame, ...frame.querySelectorAll("*")].every(
              el => getComputedStyle(el).backgroundColor === transparent
            );
        })()`);
        assert(singleBackground, "Orbit monograms should only show the disc background");
      }
    }
  } finally {
    await setIcon(null);
  }
  assert(
    await page.waitFor(initials),
    "Orbit should restore automatic initials when the icon is cleared",
  );
}

export async function verifyOrbitFocus(
  { page }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // 11b. Single click Loftline space label -> Focus zoom + persistent action pill & suggestion bar
  const orbitImageSpace = orbitSpaceSelector(seeded.spaceId);
  // (Clicking the disc itself opens the Space view instead.)
  const loftlineLabelBox = await page.eval<{
    x: number;
    y: number;
    noIdleGroup: boolean;
  } | null>(`(() => {
    const el = document.querySelector('[data-orbit-space-id="${seeded.spaceId}"] .ob-node-label');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const noIdleGroup = !document.querySelector('.ob-idle-bead, [data-orbit-cluster-id="g-idle"]');
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      noIdleGroup,
    };
  })()`);
  assert(loftlineLabelBox !== null, "Could not locate Loftline .ob-node-label on Orbit canvas");
  assert(loftlineLabelBox.noIdleGroup, "A removed synthetic Idle cluster is visible");
  await page.mouse("mousePressed", loftlineLabelBox.x, loftlineLabelBox.y, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await page.mouse("mouseReleased", loftlineLabelBox.x, loftlineLabelBox.y, {
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  await sleep(450);
  await page.shot("e2e-15b-orbit-focus");

  const focusCheck = await page.eval<{ focused: boolean; hasSug: boolean }>(`(() => ({
    focused: Boolean(document.querySelector('[data-orbit-space-id="${seeded.spaceId}"].is-focused')),
    hasSug: Boolean(document.querySelector('.ob-sug')),
  }))()`);
  assert(
    focusCheck.focused,
    `Clicking Loftline label did not focus it: ${JSON.stringify(focusCheck)}`,
  );
  await verifyOrbitImage(page, orbitImageSpace + ".is-focused");
  await page.eval(
    `document.querySelector('[data-orbit-space-settings="${seeded.spaceId}"]')?.click()`,
  );
  assert(
    await page.waitFor(`location.pathname === '/settings/spaces' &&
    new URLSearchParams(location.search).get('spaceId') === '${seeded.spaceId}' &&
    document.querySelector('[data-app-modal] [data-space-settings-id="${seeded.spaceId}"]') &&
    !document.querySelector('[data-app-sidebar]')`),
    "Focused Space settings opened the wrong context",
  );
  await page.eval(
    `document.querySelector('[data-app-modal] header button[aria-label="Close"]').click()`,
  );
  assert(
    await page.waitFor(`!document.querySelector('[data-app-modal]') &&
    document.querySelector('[data-orbit-space-id="${seeded.spaceId}"].is-focused')`),
    "Closing Space settings lost focus in Orbit",
  );

  // Unfocus with Escape so we test drag-to-cluster cleanly
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
  );
  await sleep(350);
}

export async function verifyOrbitClusters(
  { page }: E2eSession,
  seeded: SeededWorkspace,
  { orbitSeed }: OrbitWorkspace,
): Promise<void> {
  // 11c. Drag Kestrel onto Loftline to form a Cluster -> inline rename '#obName' appears -> rename to "Core"
  const dragPair = await page.eval<{
    from: { x: number; y: number };
    to: { x: number; y: number };
  } | null>(`(() => {
    const a = document.querySelector('[data-orbit-space-id="${orbitSeed.space2Id}"] .ob-disc')
      ?? document.querySelector('[data-orbit-space-id="${orbitSeed.space2Id}"]');
    const b = document.querySelector('[data-orbit-space-id="${seeded.spaceId}"] .ob-disc')
      ?? document.querySelector('[data-orbit-space-id="${seeded.spaceId}"]');
    if (!a || !b) return null;
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return {
      from: { x: ra.left + ra.width / 2, y: ra.top + ra.height / 2 },
      to: { x: rb.left + rb.width / 2, y: rb.top + rb.height / 2 },
    };
  })()`);
  assert(dragPair !== null, "Could not locate Kestrel & Loftline discs for drag-to-cluster test");
  await page.mouse("mousePressed", dragPair.from.x, dragPair.from.y, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  for (let step = 1; step <= 12; step++) {
    const t = step / 12;
    await page.mouse(
      "mouseMoved",
      dragPair.from.x + (dragPair.to.x - dragPair.from.x) * t,
      dragPair.from.y + (dragPair.to.y - dragPair.from.y) * t,
      { button: "left", buttons: 1 },
    );
    await sleep(25);
  }
  await sleep(120);
  await page.mouse("mouseReleased", dragPair.to.x, dragPair.to.y, {
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
  const clusterFormed = await page.waitFor(`Boolean(document.querySelector('#obName'))`, 5_000);
  assert(
    clusterFormed,
    "Dragging Kestrel onto Loftline did not form a cluster and open inline rename '#obName'",
  );
  await page.eval(`(() => {
    const inp = document.querySelector('#obName');
    if (!inp) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(inp, 'Core');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    inp.form?.requestSubmit();
  })()`);
  await sleep(450);
  await page.shot("e2e-15c-orbit-cluster");

  const clusterCheck = await page.eval<{ hasCoreHead: boolean; hasClusterArc: boolean }>(`(() => ({
    hasCoreHead: (document.querySelector('.ob-head-btn')?.textContent ?? '').includes('Core'),
    hasClusterArc: document.querySelectorAll('[data-orbit-arcs] path.ob-arc').length >= 1,
  }))()`);
  assert(
    clusterCheck.hasCoreHead && clusterCheck.hasClusterArc,
    `Cluster head/arc check failed after rename: ${JSON.stringify(clusterCheck)}`,
  );

  // 11d. Click cluster head 'Core' to zoom into Cluster view (clean center with no redundant back button)
  await page.eval(`document.querySelector('.ob-head-btn')?.click()`);
  const clusterZoomReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"]')) && !document.querySelector('.ob-cluster-back')`,
    6_000,
  );
  assert(
    clusterZoomReady,
    "Clicking cluster head did not open clean Cluster Zoom view without center back button",
  );
  await sleep(450);
  await verifyOrbitPath(page, "cluster-zoom");
  await page.shot("e2e-15d-orbit-cluster-zoom");
  await page.eval(`document.querySelector('.ob-crumb button[aria-current="page"]').click()`);
  assert(
    await page.waitFor("document.querySelector('.ob-crumb form input:focus')"),
    "Group rename did not open",
  );
  await verifyOrbitPath(page, "group rename");
  await page.eval("document.activeElement.blur()");
  assert(
    await page.waitFor("!document.querySelector('.ob-crumb form')"),
    "Group rename did not close",
  );
  await verifyOrbitUtilities(page);
}

export async function verifyOrbitLayoutMenu({ page }: E2eSession): Promise<void> {
  // Cluster and Root breadcrumbs always return to Overview, never a board face.
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  assert(
    await page.waitFor(`Boolean(document.querySelector('[data-orbit-board-face]'))`, 5_000),
    "Pressing 'W' in Cluster Zoom did not open the Cluster board",
  );
  await page.eval(
    `Array.from(document.querySelectorAll('.ob-crumb button')).find((b) => b.textContent?.trim() === 'Core')?.click()`,
  );
  assert(
    await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"] [data-orbit-canvas]')) && !location.search.includes('face=board') && !document.querySelector('[data-orbit-board-face]')`,
      5_000,
    ),
    "The active cluster breadcrumb should return to Cluster Overview, not stay on the board",
  );
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  assert(
    await page.waitFor(`Boolean(document.querySelector('[data-orbit-board-face]'))`, 5_000),
    "Pressing 'W' in Cluster Zoom did not reopen the Cluster board",
  );
  // The workspace identity returns to Root Overview from a cluster board.
  await page.eval(`document.querySelector('.ob-crumb [data-echo-workspace="root"]').click()`);
  assert(
    await page.waitFor(
      `document.querySelector('[data-echo-orbit-view][data-orbit-level="root"] [data-orbit-canvas]') && !location.search && !document.querySelector('[data-orbit-board-face]')`,
    ),
    "The Echo breadcrumb should leave the cluster board and open the Root overview",
  );
  await page.eval(
    `document.querySelector('[data-orbit-faces] button[aria-pressed="false"]').click()`,
  );
  assert(
    await page.waitFor(`document.querySelector('[data-orbit-board-face]')`),
    "The Board tab should still open the Root board",
  );
  await page.eval(`document.querySelector('.ob-crumb [data-echo-workspace="root"]').click()`);
  assert(
    await page.waitFor(
      `document.querySelector('[data-orbit-canvas]') && !location.search && !document.querySelector('[data-orbit-board-face]')`,
    ),
    "The Echo breadcrumb should return from Root board to Root overview",
  );
  await page.eval(
    `document.querySelector('[data-orbit-faces] button[aria-pressed="false"]').click()`,
  );
  assert(
    await page.waitFor(`document.querySelector('[data-orbit-board-face]')`),
    "The Board tab should reopen the Root board",
  );
  await page.eval(
    `Array.from(document.querySelectorAll('[data-orbit-faces] button')).find(b => b.textContent.trim() === "Overview").click()`,
  );
  assert(
    await page.waitFor(`document.querySelector('[data-orbit-canvas]')`),
    "Overview should restore the map",
  );
  await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
  const layoutMenuOpen = await page.waitFor(
    `['Needs you first', 'Arrange Spaces'].every((title) => document.querySelector('[data-orbit-layout-menu]')?.textContent?.includes(title))`,
    4_000,
  );
  assert(layoutMenuOpen, "Orbit Layout menu did not open");
  const layoutMenuCheck = await page.eval<{
    radioCount: number;
    checkedCount: number;
    singleLineDesc: boolean;
    hasBlueCheck: boolean;
  }>(`(() => {
    const popup = document.querySelector('[data-orbit-layout-menu]');
    if (!popup) return { radioCount: 0, checkedCount: 0, singleLineDesc: false, hasBlueCheck: true };
    const radios = Array.from(popup.querySelectorAll('[role="menuitemradio"]'));
    const checked = radios.filter((el) => el.getAttribute('aria-checked') === 'true');
    const desc = popup.querySelector('p');
    const descRect = desc?.getBoundingClientRect();
    const hasBlueCheck = Boolean(popup.querySelector('.text-primary'));
    return {
      radioCount: radios.length,
      checkedCount: checked.length,
      singleLineDesc: Boolean(descRect && descRect.height <= 28),
      hasBlueCheck,
    };
  })()`);
  assert(
    layoutMenuCheck.radioCount === 3 &&
      layoutMenuCheck.checkedCount === 1 &&
      layoutMenuCheck.singleLineDesc &&
      !layoutMenuCheck.hasBlueCheck,
    `Orbit Layout menu did not match the native T3 MenuRadioGroup: ${JSON.stringify(layoutMenuCheck)}`,
  );
  await sleep(150);
  await page.shot("e2e-15d2-orbit-layout-menu");
  await page.eval(
    `Array.from(document.querySelectorAll('[data-orbit-layout-menu] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Needs you first'))?.click()`,
  );
  const layoutMenuAutoClosed = await page.waitFor(
    `!document.querySelector('[data-orbit-layout-menu]')`,
    4_000,
  );
  assert(
    layoutMenuAutoClosed,
    "Orbit Layout menu did not auto-close after selecting 'Needs you first'",
  );
  await sleep(350);
  await page.eval(`document.querySelector('[data-orbit-layout-trigger]')?.click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-orbit-layout-menu]'))`, 4_000);
  await page.eval(
    `Array.from(document.querySelectorAll('[data-orbit-layout-menu] [role="menuitemradio"]')).find((el) => el.textContent?.includes('Free'))?.click()`,
  );
  await page.waitFor(`!document.querySelector('[data-orbit-layout-menu]')`, 4_000);
  await sleep(250);
}
