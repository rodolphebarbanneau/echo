/** Orbit's focused views of one Space, one Goal and one Action. */
import { verifyBriefMenu } from "../boards.ts";
import { verifyComposerDock } from "../composer.ts";
import { assert, sleep, type E2eSession } from "../support.ts";
import type { SeededWorkspace } from "../workspace-data.ts";
import { verifyOrbitImage, verifyOrbitPath, waitForOrbitFocus } from "./checks.ts";

/** Ring and marker sizes of the Space view's Goals tab, which the Goal view must continue. */
export type OrbitSpaceRing = Awaited<ReturnType<typeof verifyOrbitSpaceView>>;

export async function verifyOrbitSpaceView({ page, baseUrl }: E2eSession, seeded: SeededWorkspace) {
  // 11e. Space View (/echo/orbit/spaces/$spaceId) + Goals tab & zero-jump Goal View
  await page.goto(`${baseUrl}/echo/orbit/spaces/${seeded.spaceId}`, 1300);
  const orbitSpaceReady = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-space-view]')) && Boolean(document.querySelector('#obList'))`,
    6_000,
  );
  assert(orbitSpaceReady, "Orbit Space View did not render");
  await waitForOrbitFocus(page, "space");
  await verifyOrbitPath(page, "space");
  await verifyOrbitImage(page, "[data-orbit-space-view]");
  assert(
    await page.eval(`document.querySelector('.ob-crumb-parent')?.innerText === "Core"`),
    "Missing parent group in Orbit Space path",
  );
  await page.shot("e2e-15e-orbit-space");
  await page.resize(390, 844, true);
  await verifyOrbitPath(page, "grouped Space on phone");
  await page.shot("e2e-15e-orbit-space-phone");
  await page.resize(320, 720, true);
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  assert(
    await page.waitFor("document.querySelector('[data-orbit-board-face]')"),
    "Missing Space board",
  );
  await verifyOrbitPath(page, "grouped Space board on small phone");
  await verifyComposerDock(page, "Orbit Space Board on phone", true);
  await verifyBriefMenu(page, "[data-orbit-board-face]");
  await page.shot("e2e-15e-orbit-space-board-phone");
  assert(
    await page.eval(`(() => {
    const grid = document.querySelector('[data-orbit-board-face] [data-board-grid]');
    const brief = grid?.querySelector('h1')?.parentElement;
    const buttons = Array.from(brief?.querySelectorAll('button') ?? []);
    return buttons.length >= 2 && buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.width && rect.left >= 0 && rect.right <= innerWidth;
    });
  })()`),
    "Space board actions extend off the phone screen",
  );
  await page.eval("document.querySelector('[data-orbit-collapsed-faces]').click()");
  assert(
    await page.waitFor(`document.querySelector('[role="menu"] [data-orbit-space-settings]') &&
    document.querySelector('[role="menu"] [data-orbit-fullscreen-btn]')`),
    "Compact board lost Space settings or fullscreen",
  );
  await page.eval("document.querySelector('[data-orbit-collapsed-faces]').click()");
  assert(
    await page.waitFor("!document.querySelector('[role=menu]')"),
    "Compact toolbar did not close",
  );
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  assert(
    await page.waitFor("document.querySelector('[data-orbit-space-view]')"),
    "Space did not reopen",
  );
  await page.resize(1440, 900, false);
  await waitForOrbitFocus(page, "space");
  // Clicking the Space breadcrumb from Space Board must return to Space Overview, not board.
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
  );
  assert(
    await page.waitFor("Boolean(document.querySelector('[data-orbit-board-face]'))", 5_000),
    "Space board did not open on desktop",
  );
  await page.eval(
    `document.querySelector('.ob-crumb [data-echo-workspace="${seeded.spaceId}"]')?.click()`,
  );
  assert(
    await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-space-view]')) && !document.querySelector('[data-orbit-board-face]') && !location.search`,
      5_000,
    ),
    "Space breadcrumb from Space Board did not return to Space Overview",
  );
  await waitForOrbitFocus(page, "space");

  // Verify Space View uses the exact same centered top .ob-hd hero as Root/Cluster, has no snoozed subtitle,
  // focuses the lead action mark on the left, and keeps right content cleanly below the hero.
  const spaceHeroCheck = await page.eval<{
    hasHero: boolean;
    centerDelta: number;
    sideGapBelowHero: number;
    hasSnoozedSub: boolean;
    focusedActionCount: number;
    actionsRingSw: number;
    actionsMarkSize: number;
  }>(`(() => {
    const hero = document.querySelector('[data-orbit-space-view] [data-orbit-headline]')?.getBoundingClientRect();
    const side = document.querySelector('[data-orbit-space-view] [data-orbit-space-side]')?.getBoundingClientRect();
    const subText = document.querySelector('[data-orbit-space-view] .ob-hd-sub')?.textContent ?? '';
    const focusedActionCount = document.querySelectorAll('[data-orbit-space-view] .ob-act-mark.is-focused').length;
    const seg = document.querySelector('[data-orbit-space-view] .ob-dial-seg');
    const mark = document.querySelector('[data-orbit-space-view] .ob-act-mark');
    if (!hero || !side) {
      return { hasHero: false, centerDelta: 999, sideGapBelowHero: -999, hasSnoozedSub: true, focusedActionCount: 0, actionsRingSw: 0, actionsMarkSize: 0 };
    }
    return {
      hasHero: true,
      centerDelta: Math.round(Math.abs((hero.left + hero.right) / 2 - window.innerWidth / 2)),
      sideGapBelowHero: Math.round(side.top - hero.bottom),
      hasSnoozedSub: subText.toLowerCase().includes('snoozed'),
      focusedActionCount,
      actionsRingSw: Number(seg?.getAttribute('stroke-width') ?? 0),
      actionsMarkSize: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
    };
  })()`);
  assert(
    spaceHeroCheck.hasHero &&
      spaceHeroCheck.centerDelta <= 4 &&
      spaceHeroCheck.sideGapBelowHero >= 24 &&
      !spaceHeroCheck.hasSnoozedSub &&
      spaceHeroCheck.focusedActionCount === 1,
    `Orbit Space hero/focus check failed: ${JSON.stringify(spaceHeroCheck)}`,
  );

  // Verify Actions tab does NOT leak "+ New goal" into its tab bar or panel, and Goals tab shows the contextual inline "+ New goal" row.
  const actionsTabNoNewGoal = await page.eval<boolean>(
    `!Array.from(document.querySelectorAll('[data-orbit-space-view] button')).some((b) => b.textContent?.includes('New goal'))`,
  );
  assert(actionsTabNoNewGoal, "Orbit Space Actions tab unexpectedly rendered a 'New goal' button");

  // Measure first goal ring geometry on Goals tab before entering Goal View
  await page.eval(
    `Array.from(document.querySelectorAll('[data-orbit-space-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.click()`,
  );
  const goalsTabActive = await page.waitFor(
    `Array.from(document.querySelectorAll('[data-orbit-space-view] [role="tab"]')).find((b) => b.textContent?.includes('Goals'))?.getAttribute('aria-selected') === 'true'`,
    3_000,
  );
  assert(goalsTabActive, "Goals tab did not activate in Orbit Space View");
  const goalsTabHasInlineNewGoal = await page.eval<boolean>(
    `Boolean(document.querySelector('[data-orbit-space-view] [role="tabpanel"] [data-orbit-new-goal]'))`,
  );
  assert(
    goalsTabHasInlineNewGoal,
    "Orbit Space Goals tab missing contextual inline 'New goal' row",
  );
  await waitForOrbitFocus(page, "space");
  await page.shot("e2e-15e2-orbit-space-goals");
  const spaceRingMetrics = await page.eval<{
    sw: number;
    d: string;
    tickCount: number;
    goalsMarkSize: number;
  } | null>(`(() => {
    const seg = document.querySelector('[data-orbit-space-view] .ob-dial-seg');
    const mark = document.querySelector('[data-orbit-space-view] .ob-act-mark');
    if (!seg) return null;
    return {
      sw: Number(seg.getAttribute('stroke-width') ?? 0),
      d: seg.getAttribute('d') ?? '',
      tickCount: document.querySelectorAll('[data-orbit-space-view] .ob-tick-btn').length,
      goalsMarkSize: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
    };
  })()`);
  assert(
    Boolean(
      spaceRingMetrics &&
      spaceRingMetrics.sw > spaceHeroCheck.actionsRingSw + 2 &&
      spaceHeroCheck.actionsMarkSize > spaceRingMetrics.goalsMarkSize + 4,
    ),
    `Orbit Space Goals tab focal animation check failed: actions=${JSON.stringify(spaceHeroCheck)} goals=${JSON.stringify(spaceRingMetrics)}`,
  );
  return spaceRingMetrics;
}

export async function verifyOrbitGoalView(
  { page }: E2eSession,
  spaceRingMetrics: OrbitSpaceRing,
): Promise<void> {
  // 11f. Goal View (/echo/orbit/spaces/$spaceId/goals/$goalId) + verify zero ring jump & ← Goals returns to Goals tab
  const preGoalClickDiag = await page.eval(`(() => ({
    pathname: location.pathname,
    activeTab: document.querySelector('[data-orbit-space-view] [role="tab"][aria-selected="true"]')?.textContent ?? null,
    rowCount: document.querySelectorAll('#obList .ob-row').length,
    firstRowText: document.querySelector('#obList .ob-row')?.textContent?.trim() ?? null,
  }))()`);
  await page.eval(`document.querySelector('#obList .ob-row')?.click()`);
  const orbitGoalReady = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-goal-view]')) && (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').includes('Per-frame render suite passes under 16ms')`,
    6_000,
  );
  if (!orbitGoalReady) {
    const postGoalClickDiag = await page.eval(`(() => ({
      pathname: location.pathname,
      hasGoalView: Boolean(document.querySelector('[data-orbit-goal-view]')),
      hasSpaceView: Boolean(document.querySelector('[data-orbit-space-view]')),
      goalViewText: (document.querySelector('[data-orbit-goal-view]')?.innerText ?? '').slice(0, 400),
      bodyText: (document.body.innerText ?? '').slice(0, 400),
    }))()`);
    assert(
      false,
      `Orbit Goal View did not render goal checks: pre=${JSON.stringify(preGoalClickDiag)} post=${JSON.stringify(postGoalClickDiag)}`,
    );
  }
  await waitForOrbitFocus(page, "goal");
  const goalRingMetrics = await page.eval<{ sw: number; hasInlineAddCheck: boolean }>(`(() => {
    const seg = document.querySelector('[data-orbit-goal-view] .ob-dial-seg');
    return {
      sw: Number(seg?.getAttribute('stroke-width') ?? 0),
      hasInlineAddCheck: Boolean(document.querySelector('[data-orbit-goal-view] input[aria-label="Add a check"]')),
    };
  })()`);
  assert(
    !spaceRingMetrics || Math.abs(spaceRingMetrics.sw - goalRingMetrics.sw) < 1.5,
    `Goal ring thickness jumped between Space View (${spaceRingMetrics?.sw}) and Goal View (${goalRingMetrics.sw})`,
  );
  assert(
    goalRingMetrics.hasInlineAddCheck,
    "Orbit Goal View missing inline '+ Add a check' control",
  );
  await verifyOrbitPath(page, "goal");
  await verifyComposerDock(page, "Orbit Goal");
  await verifyOrbitImage(page, "[data-orbit-goal-view]");
  await page.shot("e2e-15f-orbit-goal");
  // Clicking ← Goals returns to Space View on the Goals tab!
  await page.eval(
    `Array.from(document.querySelectorAll('[data-orbit-goal-view] button')).find((b) => b.textContent?.includes('Goals'))?.click()`,
  );
  const returnedToGoalsTab = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-space-view] [role="tab"][aria-selected="true"]')?.textContent?.includes('Goals'))`,
    5_000,
  );
  assert(
    returnedToGoalsTab,
    "Clicking '← Goals' from Goal View did not return to Space View on the Goals tab",
  );
  // Using the Space breadcrumb from Goal Overview or Goal Board must preserve the Goals tab on Space Overview.
  for (const fromBoard of [false, true]) {
    await page.eval(`document.querySelector('#obList .ob-row')?.click()`);
    assert(
      await page.waitFor(`Boolean(document.querySelector('[data-orbit-goal-view]'))`, 6_000),
      "Could not reopen Goal View to verify Space breadcrumb return",
    );
    if (fromBoard) {
      await page.eval(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))`,
      );
      assert(
        await page.waitFor(`Boolean(document.querySelector('[data-orbit-board-face]'))`, 5_000),
        "Pressing 'W' on Goal View did not open Goal Board",
      );
    }
    await page.eval(
      `document.querySelector('.ob-crumb [data-echo-workspace]:not([data-echo-workspace="root"])')?.click()`,
    );
    const breadcrumbReturnedToGoals = await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-space-view]')) && !document.querySelector('[data-orbit-board-face]') && new URLSearchParams(location.search).get('tab') === 'goals' && Boolean(document.querySelector('[data-orbit-space-view] [role="tab"][aria-selected="true"]')?.textContent?.includes('Goals'))`,
      6_000,
    );
    assert(
      breadcrumbReturnedToGoals,
      `Clicking Space breadcrumb from Goal ${fromBoard ? "Board" : "Overview"} did not preserve the Goals tab on Space Overview`,
    );
  }
  await sleep(200);
}

export async function verifyOrbitActionStage(
  { page, baseUrl }: E2eSession,
  orbitSpaceActionId: string,
): Promise<void> {
  // 11g. Action Stage (/echo/orbit/actions/$actionId) + Snooze Escape + Explain (no dead scrim!)
  await page.goto(`${baseUrl}/echo/orbit/actions/${orbitSpaceActionId}`, 1300);
  const orbitActionReady = await page.waitFor(
    `Boolean(document.querySelector('[data-orbit-action-stage]')) && (document.querySelector('[data-orbit-action-stage]')?.innerText ?? '').includes('Publish @loftline/viewport 2.4.0')`,
    6_000,
  );
  assert(orbitActionReady, "Orbit Action Stage did not render");
  await verifyComposerDock(page, "Orbit Action");
  const actionStageCheck = await page.eval<{
    hasCorner: boolean;
    hasSpine: boolean;
    hasChoices: boolean;
    hasFooterIcons: boolean;
  }>(`(() => ({
    hasCorner: Boolean(document.querySelector('.ob-corner-svg')),
    hasSpine: Boolean(document.querySelector('.ob-spine')),
    hasChoices: document.querySelectorAll('.ob-choice').length >= 2,
    hasFooterIcons: document.querySelectorAll('[data-orbit-footer-chrome] [data-slot="sidebar-menu-button"]').length >= 1,
  }))()`);
  assert(
    !actionStageCheck.hasCorner &&
      actionStageCheck.hasSpine &&
      actionStageCheck.hasChoices &&
      actionStageCheck.hasFooterIcons,
    `Orbit Action Stage corner removal, check spine, choices, or footer icons check failed: ${JSON.stringify(actionStageCheck)}`,
  );
  // Enter on a focused button follows DOM focus. Its target and cue must agree.
  await page.eval(`(() => {
    const first = document.querySelector(".ob-choice");
    first.focus();
    first.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}));
  })()`);
  assert(
    await page.waitFor(
      `(() => {
    const second = document.querySelectorAll(".ob-choice")[1];
    return document.activeElement === second && second.getAttribute("aria-pressed") === "true" && second.innerText.includes("Enter");
  })()`,
      4000,
    ),
    "ArrowDown should move both focus and the Enter cue to the second choice",
  );
  await page.eval("document.activeElement?.blur()");
  // Snooze menu -> Escape must close ONLY the menu, NOT leave Action Stage!
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))`,
  );
  const snoozeOpened = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="menu-popup"]'))`,
    4_000,
  );
  assert(snoozeOpened, "Pressing 'E' on Action Stage did not open Snooze menu");
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
  );
  await sleep(250);
  const snoozeEscapeCheck = await page.eval<{
    stillOnStage: boolean;
    menuClosed: boolean;
  }>(`(() => ({
    stillOnStage: Boolean(document.querySelector('[data-orbit-action-stage]')),
    menuClosed: !document.querySelector('[data-slot="menu-popup"]'),
  }))()`);
  assert(
    snoozeEscapeCheck.stillOnStage && snoozeEscapeCheck.menuClosed,
    `Escape while Snooze menu was open misbehaved: ${JSON.stringify(snoozeEscapeCheck)}`,
  );
  // Explain [X] must render inline below Evidence (ZERO dead .ob-scrim and ZERO floating .ob-cap-card overlay!)
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))`,
  );
  const explainInlineReady = await page.waitFor(
    `(() => {
      const text = document.querySelector('[data-orbit-action-answer] [data-action-side-chat]')?.innerText ?? "";
      return text.includes("Fixture answer for the offline UI test.") && text.includes("Add to my answer");
    })()`,
    12_000,
  );
  const explainCheck = await page.eval<{
    hasDeadScrim: boolean;
    hasFloatingCapCard: boolean;
    hasInlineAnswer: boolean;
    answerText: string;
    activeOverlay: string | null;
    toasts: string;
  }>(`(() => ({
    hasDeadScrim: Boolean(document.querySelector('.ob-scrim')),
    hasFloatingCapCard: Boolean(document.querySelector('.ob-cap-card')),
    hasInlineAnswer: Boolean(document.querySelector('[data-orbit-action-answer] [data-action-side-chat]')?.textContent?.includes('Add to my answer')),
    answerText: (document.querySelector('[data-orbit-action-answer]')?.textContent ?? '').slice(0, 300),
    activeOverlay: document.querySelector('[data-app-modal], [data-slot="popover-popup"]:not([data-closed]):not([hidden]), [data-slot="menu-popup"]:not([data-closed]):not([hidden]), [data-slot="select-popup"]:not([data-closed]):not([hidden])')?.outerHTML?.slice(0, 200) ?? null,
    toasts: Array.from(document.querySelectorAll('[data-slot="toast"], [role="status"], [role="alert"]')).map((el) => el.textContent?.trim()).filter(Boolean).join(' | ').slice(0, 300),
  }))()`);
  assert(
    !explainCheck.hasDeadScrim,
    "Triggering Explain [X] on Action Stage mounted a dead .ob-scrim!",
  );
  assert(
    !explainCheck.hasFloatingCapCard,
    "Triggering Explain [X] on Action Stage rendered an overlapping .ob-cap-card over Evidence!",
  );
  assert(
    explainInlineReady && explainCheck.hasInlineAnswer,
    `Triggering Explain [X] on Action Stage did not render inline answer below Evidence: ${JSON.stringify(explainCheck)}`,
  );
  await verifyOrbitPath(page, "action");
  assert(
    await page.eval(
      `document.querySelector('[data-orbit-action-stage]').innerText.split("Benchmarks improved 42% with zero regressions.").length === 2`,
    ),
    "Show the recommendation once, next to its option, even while asking for clarification",
  );
  await page.shot("e2e-15g-orbit-action");
  assert(
    await page.eval(
      `Boolean(document.querySelector('[data-orbit-action-stage] [data-action-composer-mode="ask"]'))`,
    ),
    "Explain must leave the composer asking a follow-up, not submitting a decision",
  );
  await page.eval(`(() => {
    document.activeElement?.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true,cancelable:true}));
  })()`);
  assert(
    await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-action-stage] [data-action-composer-mode="answer"]'))`,
      4_000,
    ),
    "Escape outside the editor must return to the answer without leaving the Action",
  );
  // Action Stage breadcrumbs must return to Space Overview and parent Cluster Overview, not boards.
  await page.eval(
    `document.querySelector('.ob-crumb [data-echo-workspace]:not([data-echo-workspace="root"])')?.click()`,
  );
  assert(
    await page.waitFor(
      `Boolean(document.querySelector('[data-orbit-space-view]')) && !document.querySelector('[data-orbit-board-face]') && !location.search`,
      6_000,
    ),
    "Space breadcrumb from Action Stage did not open Space Overview",
  );
  await page.eval(`document.querySelector('.ob-crumb .ob-crumb-parent')?.click()`);
  assert(
    await page.waitFor(
      `Boolean(document.querySelector('[data-echo-orbit-view][data-orbit-level="cluster"] [data-orbit-canvas]')) && !document.querySelector('[data-orbit-board-face]')`,
      6_000,
    ),
    "Parent group breadcrumb did not open Cluster Overview",
  );
}
