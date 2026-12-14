/** Native T3 Code threads inside an Echo workspace. */
import { chooseThreadDestination } from "./navigation.ts";
import { assert, sleep, type E2eSession } from "./support.ts";

export async function verifyScratchDraft({ page }: E2eSession): Promise<void> {
  // Native scratch work should start a genuine draft without opening a conversation.
  await chooseThreadDestination(page, "No project");
  const scratchReady = await page.waitFor(
    `location.pathname.includes('/draft') && !document.body.innerText.includes('Could not open the link')`,
  );
  assert(scratchReady, "No project did not open a native draft");
}

export async function verifyNativeThread({ page }: E2eSession): Promise<void> {
  // Click the existing real T3 server thread in the sidebar to verify ZERO subheader bar,
  // native Echo items inside ThreadDetailsCard, and normal T3 thread Permissions
  await page.eval(
    `document.querySelector('[data-testid="sidebar-active-shelf-toggle"][aria-expanded="false"]')?.click()`,
  );
  const masterThread = `Array.from(document.querySelectorAll('[data-app-sidebar] [data-thread-item] [data-sidebar-row]'))
    .find((el) => el.textContent?.includes('New thread'))`;
  assert(await page.waitFor(masterThread, 8_000), "Could not find Master server thread in sidebar");
  await page.eval(`${masterThread}.click()`);
  const threadReady = await page.waitFor(
    `Boolean(document.querySelector('header[data-chat-header]')) && Boolean(document.querySelector('[data-thread-details-card] [data-echo-thread-details-section]'))`,
    12_000,
  );
  assert(
    threadReady,
    "T3 server thread did not finish rendering ChatHeader + Echo section inside ThreadDetailsCard",
  );
  await sleep(300);
  await page.shot("e2e-14-thread-strip");
  const titleMenu = "header[data-chat-header] [data-echo-title-switcher]";
  assert(
    await page.waitFor(`document.querySelector('${titleMenu}')`, 5_000),
    "Missing thread switcher",
  );
  await page.eval(`document.querySelector('${titleMenu}').click()`);
  const commands = `document.querySelectorAll('[data-breadcrumb-picker] [role=option]')[1]`;
  assert(
    await page.waitFor(`${commands}?.textContent.includes('Thread actions')`, 5_000),
    "Thread actions should be immediately below the current thread",
  );
  await page.eval(`${commands}.click()`);
  assert(
    await page.waitFor(
      `document.body.innerText.includes("Rename") && document.body.innerText.includes("Archive")`,
      5_000,
    ),
    "The native thread commands must remain available when switching is enabled",
  );
  await page.pressEscape();
  await page.waitFor(`!document.querySelector('[data-breadcrumb-picker]')`, 5_000);
  await sleep(200);
  const stripGeom = await page.eval<{
    hasHeader: boolean;
    noThreadSubheaderBar: boolean;
    echoInsideDetailsCard: boolean;
    hasLinkToGoal: boolean;
    hasLetEchoDriveWithHint: boolean;
    noStandaloneOrchAside: boolean;
    noDuplicateConvoToggle: boolean;
    singleRightPanelToggle: boolean;
    controlsClearOfCornerAnchor: boolean;
    centerThreadModeVisible: boolean;
  }>(`(() => {
    const headerEl = document.querySelector('header[data-chat-header]');
    const header = headerEl?.getBoundingClientRect();
    const detailsCard = document.querySelector('[data-thread-details-card]');
    const echoSection = detailsCard?.querySelector('[data-echo-thread-details-section]');
    const sectionText = echoSection?.textContent ?? '';
    const aside = document.querySelector('aside[aria-label="Orchestrator"]');
    const dupToggle = document.querySelector(
      'button[aria-label="Show conversation"], button[aria-label="Hide conversation"]'
    );
    const rightPanelToggles = Array.from(document.querySelectorAll('[data-right-panel-toggle]'));
    const cornerAnchor = document.querySelector('[data-echo-thread-corner-anchor]')?.getBoundingClientRect();
    const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
      el.className.includes('z-50') && el.querySelector('button')
    )?.getBoundingClientRect();
    const controlsClearOfCornerAnchor =
      Boolean(cornerAnchor) && (!fixedControls || fixedControls.right <= cornerAnchor.left + 2);
    const centerMode = Array.from(document.querySelectorAll('[data-resting-block="mode"]')).find(
      (el) => !el.closest('[data-echo-orchestrator-chat]')
    );
    const centerThreadModeVisible = !centerMode || getComputedStyle(centerMode).display !== 'none';
    return {
      hasHeader: Boolean(header),
      noThreadSubheaderBar: Boolean(headerEl) && !document.querySelector('div.h-8.border-b'),
      echoInsideDetailsCard: Boolean(echoSection),
      hasLinkToGoal: sectionText.includes('Link to a goal'),
      hasLetEchoDriveWithHint:
        sectionText.includes('Let orchestrator drive') &&
        sectionText.includes('follow-ups') &&
        !echoSection?.querySelector('circle[r="18"]'),
      noStandaloneOrchAside: !aside,
      noDuplicateConvoToggle: !dupToggle,
      singleRightPanelToggle: rightPanelToggles.length === 1,
      controlsClearOfCornerAnchor,
      centerThreadModeVisible,
    };
  })()`);
  assert(
    stripGeom.hasHeader &&
      stripGeom.noThreadSubheaderBar &&
      stripGeom.echoInsideDetailsCard &&
      stripGeom.hasLinkToGoal &&
      stripGeom.hasLetEchoDriveWithHint &&
      stripGeom.noStandaloneOrchAside &&
      stripGeom.noDuplicateConvoToggle &&
      stripGeom.singleRightPanelToggle &&
      stripGeom.controlsClearOfCornerAnchor &&
      stripGeom.centerThreadModeVisible,
    `Thread details menu / merged right-panel check failed: ${JSON.stringify(stripGeom)}`,
  );

  // Expand inline Goal picker inside ThreadDetailsCard and verify active goal checks appear cleanly
  const expandedGoalPicker = await page.eval<boolean>(`(() => {
    const btn = Array.from(
      document.querySelectorAll('[data-echo-thread-details-section] button')
    ).find((el) => el.textContent?.includes('Link to a goal'));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(expandedGoalPicker, "Could not expand 'Link to a goal' inside ThreadDetailsCard");
  const pickerReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-goal-picker]')) && (document.querySelector('[data-echo-goal-picker]')?.textContent ?? '').includes('Viewer review')`,
    5_000,
  );
  assert(pickerReady, "Inline Goal picker inside ThreadDetailsCard did not render active goals");
  await sleep(250);
  await page.shot("e2e-14a-thread-menu-goal-picker");
  // Collapse inline picker cleanly
  await page.eval(`(() => {
    const btn = Array.from(
      document.querySelectorAll('[data-echo-thread-details-section] button')
    ).find((el) => el.textContent?.includes('Link to a goal'));
    btn?.click();
  })()`);
  await sleep(150);

  // Verify native surfaces and their Orchestrator (O) and Actions (A) shortcuts.
  const openedLauncher = await page.eval<boolean>(`(() => {
    if (document.querySelector('[aria-label="Open a surface"]')) return true;
    const toggle = document.querySelector('[data-right-panel-toggle]');
    if (!toggle) return false;
    toggle.click();
    return true;
  })()`);
  assert(openedLauncher, "Could not open T3 thread right panel");
  const launcherReady = await page.waitFor(
    `Boolean(document.querySelector('[aria-label="Open a surface"]'))`,
    8_000,
  );
  assert(launcherReady, "Thread right panel 'Open a surface' launcher did not appear");
  await sleep(300);
  await page.shot("e2e-14b-thread-right-panel-launcher");

  const launcherCheck = await page.eval<{
    hasEchoItem: boolean;
    hasEchoShortcut: boolean;
    hasActionsItem: boolean;
    hasActionsShortcut: boolean;
    noStandaloneOrchAside: boolean;
    noDuplicateConvoToggle: boolean;
    singleRightPanelToggle: boolean;
  }>(`(() => {
    const launcher = document.querySelector('[aria-label="Open a surface"]');
    const buttons = Array.from(launcher?.querySelectorAll('button') ?? []);
    const orchBtn = buttons.find((btn) => btn.textContent?.includes('Orchestrator'));
    const actionsBtn = buttons.find((btn) => btn.textContent?.includes('Actions'));
    return {
      hasEchoItem: Boolean(orchBtn) && !orchBtn?.querySelector('circle[r="18"]'),
      hasEchoShortcut: Boolean(orchBtn?.querySelector('kbd')?.textContent?.trim() === 'O'),
      hasActionsItem: Boolean(actionsBtn),
      hasActionsShortcut: Boolean(actionsBtn?.querySelector('kbd')?.textContent?.trim() === 'A'),
      noStandaloneOrchAside: !document.querySelector('aside[aria-label="Orchestrator"]'),
      noDuplicateConvoToggle: !document.querySelector(
        'button[aria-label="Show conversation"], button[aria-label="Hide conversation"]'
      ),
      singleRightPanelToggle: document.querySelectorAll('[data-right-panel-toggle]').length === 1,
    };
  })()`);
  assert(
    launcherCheck.hasEchoItem &&
      launcherCheck.hasEchoShortcut &&
      launcherCheck.hasActionsItem &&
      launcherCheck.hasActionsShortcut &&
      launcherCheck.noStandaloneOrchAside &&
      launcherCheck.noDuplicateConvoToggle &&
      launcherCheck.singleRightPanelToggle,
    `Merged thread right-panel launcher check failed: ${JSON.stringify(launcherCheck)}`,
  );

  // Click "Orchestrator" inside Open a surface -> verify native Orchestrator tab opens inside T3's right panel
  const clickedEchoSurface = await page.eval<boolean>(`(() => {
    const launcher = document.querySelector('[aria-label="Open a surface"]');
    const orchBtn = Array.from(launcher?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('Orchestrator')
    );
    if (!orchBtn) return false;
    orchBtn.click();
    return true;
  })()`);
  assert(clickedEchoSurface, "Could not click Orchestrator in 'Open a surface'");
  const echoSurfaceReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-thread-surface] [contenteditable="true"]'))`,
    12_000,
  );
  assert(echoSurfaceReady, "Merged Orchestrator right-panel tab did not mount live composer");
  await sleep(350);
  await page.shot("e2e-14c-thread-echo-tab");

  const echoTabCheck = await page.eval<{
    hasEchoTab: boolean;
    hasLiveComposer: boolean;
    orchModeHidden: boolean;
    centerThreadModeVisible: boolean;
    tabbarClearsControls: boolean;
    noStandaloneOrchAside: boolean;
    noScopeBadgeClutter: boolean;
    threadRightToggleRect: { right: number; top: number; width: number; height: number } | null;
  }>(`(() => {
    const tabbar = document.querySelector('[data-right-panel-tabbar]');
    const orchTab = Array.from(tabbar?.querySelectorAll('[role="tab"], button') ?? []).find((el) =>
      el.textContent?.trim() === 'Orchestrator'
    );
    const surface = document.querySelector('[data-echo-thread-surface]');
    const noScopeBadgeClutter = Boolean(
      surface &&
      !surface.querySelector('[data-echo-orch-scope-strip]') &&
      !surface.querySelector('[data-echo-surface-expand]') &&
      !(surface.textContent ?? '').includes('waiting on you') &&
      !Array.from(surface.querySelectorAll('circle[r="18"]')).some(
        (el) => !el.closest('[data-echo-orchestrator-empty-hero]')
      )
    );
    const orchComposer = surface?.querySelector('[contenteditable="true"]');
    const orchVisibleModes = Array.from(
      surface?.querySelectorAll('[data-resting-block="mode"]') ?? []
    ).filter((el) => getComputedStyle(el).display !== 'none');
    const centerMode = Array.from(document.querySelectorAll('[data-resting-block="mode"]')).find(
      (el) => !el.closest('[data-echo-orchestrator-chat]')
    );
    const orchTabRect = orchTab?.getBoundingClientRect();
    const fixedControls = Array.from(document.querySelectorAll('div.fixed')).find((el) =>
      el.className.includes('z-50') && el.querySelector('button')
    )?.getBoundingClientRect();
    const tabbarClearsControls =
      !orchTabRect || !fixedControls || orchTabRect.right <= fixedControls.left + 2;
    const rightToggle = document.querySelector('[data-right-panel-toggle]');
    const rtr = rightToggle ? rightToggle.getBoundingClientRect() : null;
    return {
      hasEchoTab: Boolean(orchTab) && !orchTab?.querySelector('circle[r="18"]'),
      hasLiveComposer: Boolean(orchComposer),
      orchModeHidden: orchVisibleModes.length === 0,
      centerThreadModeVisible: !centerMode || getComputedStyle(centerMode).display !== 'none',
      tabbarClearsControls,
      noStandaloneOrchAside: !document.querySelector('aside[aria-label="Orchestrator"]'),
      noScopeBadgeClutter,
      threadRightToggleRect: rtr
        ? {
            right: Math.round(rtr.right),
            top: Math.round(rtr.top),
            width: Math.round(rtr.width),
            height: Math.round(rtr.height),
          }
        : null,
    };
  })()`);
  assert(
    echoTabCheck.hasEchoTab &&
      echoTabCheck.hasLiveComposer &&
      echoTabCheck.orchModeHidden &&
      echoTabCheck.centerThreadModeVisible &&
      echoTabCheck.tabbarClearsControls &&
      echoTabCheck.noStandaloneOrchAside &&
      echoTabCheck.noScopeBadgeClutter,
    `Merged Orchestrator tab inside thread right panel failed checks: ${JSON.stringify(echoTabCheck)}`,
  );
  assert(
    echoTabCheck.threadRightToggleRect !== null &&
      echoTabCheck.threadRightToggleRect.width === 28 &&
      echoTabCheck.threadRightToggleRect.height === 28,
    `Thread right-panel toggle must be 28x28: ${JSON.stringify(echoTabCheck.threadRightToggleRect)}`,
  );

  // Click the thread header top-right menu button while right panel is open -> verify popover opens with Link to a goal + Let Echo drive
  const openedThreadMenuPopover = await page.eval<boolean>(`(() => {
    const header = document.querySelector('header[data-chat-header]');
    const trigger = header?.querySelector('button[aria-label*="Thread"], button[aria-label*="details"], button[data-thread-panel-toggle]')
      ?? Array.from(header?.querySelectorAll('button') ?? []).at(-1);
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  assert(openedThreadMenuPopover, "Could not click thread top-right menu button");
  const popoverReady = await page.waitFor(
    `Boolean(document.querySelector('[data-thread-details-card] [data-echo-thread-details-section]'))`,
    5_000,
  );
  assert(popoverReady, "Thread top-right menu popover did not render Echo section");
  await sleep(250);
  await page.shot("e2e-14d-thread-menu-popover");
}
