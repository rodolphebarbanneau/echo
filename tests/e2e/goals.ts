/** Goals: creating one, its page and its due date. */
import type { CdpPage } from "./browser.ts";
import { verifySpacePath } from "./navigation.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

async function verifyGoalDate(page: CdpPage, mode: "create" | "edit") {
  const selector = mode === "create" ? "#echo-new-goal-due" : "main button[data-goal-due-date]";
  const trigger = `document.querySelector('${selector}')`;
  const editor = "document.querySelector('[data-goal-due-editor]')";
  const action = (name: string) =>
    `Array.from(${editor}.querySelectorAll('button')).find(b => b.textContent.trim() === '${name}')`;
  const open = async () => {
    await page.eval(`${trigger}.click()`);
    const fits = await page.waitFor(`(() => {
      const body = ${editor};
      const viewport = body?.closest('[data-slot="popover-viewport"]');
      const popup = viewport?.closest('[data-slot="popover-popup"]');
      if (!popup || getComputedStyle(popup).opacity !== "1" || popup.getAnimations().length) return false;
      const calendar = body?.querySelector('[data-slot="calendar"]')?.getBoundingClientRect();
      const title = body?.querySelector('[data-slot="popover-title"]')?.getBoundingClientRect();
      const save = ${action("Save")}?.getBoundingClientRect();
      if (!viewport || !calendar || !title || !save) return false;
      const bounds = viewport.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth + 1 &&
        viewport.scrollWidth <= viewport.clientWidth + 1 &&
        title.left >= bounds.left + 8 && title.bottom + 6 <= calendar.top &&
        save.top >= calendar.bottom + 8 && save.right <= bounds.right - 6;
    })()`);
    assert(fits, `Goal date editor should separate title, calendar and controls in ${mode} mode`);
  };
  await open();
  const day = await page.eval<string>(`(() => {
    const cell = ${editor}.querySelector('[data-day$="-16"]:not([data-outside])');
    cell.querySelector("button").click();
    return cell.dataset.day;
  })()`);
  assert(await page.waitFor(`!${action("Save")}.disabled`), "Selecting a day should enable Save");
  await page.eval(`${action("Save")}.click()`);
  assert(
    await page.waitFor(`!${editor} &&
    ${trigger}?.dataset.goalDueDate === new Date('${day}T17:00:00').toISOString()`),
    "The selected Goal deadline must preserve the local calendar day",
  );
  if (mode === "create") return;
  await open();
  assert(
    await page.eval(`${action("Save")}.disabled &&
    Boolean(${editor}.querySelector('[data-selected][data-day="${day}"]'))`),
    "Reopening the due date should show the saved selection without allowing a redundant write",
  );
  await page.shot("e2e-06b-goal-date");
  await page.pressEscape();
  assert(await page.waitFor(`!${editor}`), "Escape should close the calendar");
  await page.resize(320, 720, true);
  await open();
  await page.shot("e2e-06c-goal-date-phone");
  await page.eval(`${action("Clear")}.click()`);
  assert(
    await page.waitFor(`!${editor} && ${trigger}?.dataset.goalDueDate === ''`),
    "Clear should remove the Goal deadline",
  );
  await page.resize(320, 1400, true);
  await page.shot("e2e-06d-goal-phone");
  const narrowGoal = await page.eval<{
    fits: boolean;
    fullText: boolean;
    selectors: number;
  }>(`(() => {
    const content = document.querySelector("[data-echo-goal-content]");
    const rows = [...content.querySelectorAll("[data-goal-check-row]")];
    const choices = [...content.querySelectorAll('[data-slot="select-trigger"]')]
      .filter(el => ["Goal completion", "Loop schedule"].includes(el.ariaLabel));
    return {
      fits: content.scrollWidth <= content.clientWidth + 1 && content.getBoundingClientRect().right <= innerWidth,
      fullText: rows.length > 0 && rows.every(row => row.firstElementChild.clientWidth >= row.clientWidth - 1),
      selectors: choices.filter(el => el.clientWidth > 0 && el.getBoundingClientRect().right <= innerWidth).length,
    };
  })()`);
  assert(
    narrowGoal.fits && narrowGoal.fullText && narrowGoal.selectors === 2,
    `At 320px, check controls should wrap and both settings should fit. Received ${JSON.stringify(narrowGoal)}`,
  );
  await page.resize(1440, 900, false);
  assert(
    await page.eval(`["Goal completion", "Loop schedule"].every(label =>
    document.querySelector('[data-slot="toggle-group"][aria-label="' + label + '"]')?.clientWidth > 0)`),
    "Wide Goal panes should restore the segmented settings",
  );
}

export async function verifyNewGoalDialog({ page }: E2eSession): Promise<void> {
  // Verify New Goal dialog layout (clean stacked Due date + non-overflowing segmented toggles!)
  await page.eval(
    `Array.from(document.querySelectorAll('main button')).find((b) => b.textContent?.includes('New goal'))?.click()`,
  );
  const newGoalDialogReady = await page.waitFor(
    `Boolean(document.querySelector('[data-slot="dialog-popup"] button#echo-new-goal-due'))`,
    4_000,
  );
  assert(newGoalDialogReady, "New goal dialog did not open from Space Board");
  await sleep(200);
  await page.shot("e2e-06a-new-goal-dialog");
  const newGoalLayout = await page.eval<{
    togglesFit: boolean;
    dueStackedCleanly: boolean;
  }>(`(() => {
    const popup = document.querySelector('[data-slot="dialog-popup"]');
    const toggles = Array.from(popup?.querySelectorAll('[data-slot="toggle-group"] [data-slot="toggle"]') ?? []);
    const togglesFit = toggles.length === 3 && toggles.every((el) => el.scrollWidth <= el.clientWidth + 1);
    const dueLabel = popup?.querySelector('label[for="echo-new-goal-due"]');
    const dueInput = popup?.querySelector('button#echo-new-goal-due');
    const dueStackedCleanly = Boolean(
      dueLabel && dueInput && dueInput.getBoundingClientRect().top >= dueLabel.getBoundingClientRect().bottom - 1
    );
    return { togglesFit, dueStackedCleanly };
  })()`);
  assert(
    newGoalLayout.togglesFit && newGoalLayout.dueStackedCleanly,
    `New goal dialog layout broken: ${JSON.stringify(newGoalLayout)}`,
  );
  await verifyGoalDate(page, "create");
  await page.eval(
    `Array.from(document.querySelectorAll('[data-slot="dialog-popup"] button')).find((b) => b.textContent?.trim() === 'Cancel')?.click()`,
  );
  await page.waitFor(`!document.querySelector('[data-slot="dialog-popup"]')`, 3_000);
  await sleep(150);
}

export async function verifyGoalPage(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // Verify Goal page (clean icon-only Pause + Edit header with NO overflow menu; Delete goal lives strictly inside Edit mode!)
  await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/goals/${seeded.goalId}`, 1400);
  await verifySpacePath(page, "Goal", seeded.spaceId, "lucide-target");
  await page.shot("e2e-06-goal");
  await verifyGoalDate(page, "edit");
  const goalHeaderCheck = await page.eval<{
    hasCheckText: boolean;
    hasRunNow: boolean;
    headerHasMetBadge: boolean;
    pauseBtnIconOnly: boolean;
    editBtnIconOnly: boolean;
    noOverflowMenuInView: boolean;
    noDeleteInView: boolean;
  }>(`(() => {
    const header = document.querySelector('main header');
    const pauseBtn = header?.querySelector('button[aria-label="Pause goal"], button[aria-label="Resume goal"]');
    const editBtn = header?.querySelector('button[aria-label="Edit goal"]');
    const optBtn = header?.querySelector('button[aria-label="Goal options"]');
    const delBtn = header?.querySelector('button[aria-label="Delete goal"]');
    const pr = pauseBtn?.getBoundingClientRect();
    const er = editBtn?.getBoundingClientRect();
    return {
      hasCheckText: document.body.innerText.includes('Per-frame render suite passes under 16ms'),
      hasRunNow: document.body.innerText.includes('Run now'),
      headerHasMetBadge: /\\d+\\/\\d+\\s+met/i.test(header?.textContent ?? '') || Boolean(header?.querySelector('[data-slot="badge"]')),
      pauseBtnIconOnly: Boolean(pauseBtn && (pauseBtn.textContent ?? '').trim() === '' && pr && Math.round(pr.width) === 28 && Math.round(pr.height) === 28),
      editBtnIconOnly: Boolean(editBtn && (editBtn.textContent ?? '').trim() === '' && er && Math.round(er.width) === 28 && Math.round(er.height) === 28),
      noOverflowMenuInView: !optBtn,
      noDeleteInView: !delBtn,
    };
  })()`);
  assert(
    goalHeaderCheck.hasCheckText &&
      goalHeaderCheck.hasRunNow &&
      !goalHeaderCheck.headerHasMetBadge &&
      goalHeaderCheck.pauseBtnIconOnly &&
      goalHeaderCheck.editBtnIconOnly &&
      goalHeaderCheck.noOverflowMenuInView &&
      goalHeaderCheck.noDeleteInView,
    `Goal page header check failed: ${JSON.stringify(goalHeaderCheck)}`,
  );
  // Enter Goal edit mode -> Delete goal + Done appear cleanly, then exit via Done
  await page.eval(`document.querySelector('main header button[aria-label="Edit goal"]')?.click()`);
  const goalEditControlsReady = await page.waitFor(
    `Boolean(document.querySelector('main header button[aria-label="Delete goal"]')) && Array.from(document.querySelectorAll('main header button')).some((b) => (b.textContent ?? '').trim() === 'Done')`,
    3_000,
  );
  assert(goalEditControlsReady, "Goal edit mode did not expose Delete goal and Done controls");
  await page.eval(
    `Array.from(document.querySelectorAll('main header button')).find((b) => (b.textContent ?? '').trim() === 'Done')?.click()`,
  );
  await page.waitFor(
    `!document.querySelector('main header button[aria-label="Delete goal"]')`,
    3_000,
  );
}
