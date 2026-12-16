/** The native sidebar: its sticky sections, row hover controls, grouping and New thread picker. */
import assert from "node:assert/strict";
import {
  shot,
  type DemoSession,
  type Locator,
  type Page,
  type WorkspaceControls,
} from "./support.ts";

export async function verifyHoverControl(target: Locator, label: string) {
  await target.hover();
  assert(
    await target.evaluate((row, label) => {
      const card = row.parentElement;
      if (!card) return false;
      const control = card.querySelector(`button[aria-label="${label}"]`);
      if (!control) return false;
      const rect = card.getBoundingClientRect();
      const button = control.getBoundingClientRect();
      return (
        button.width > 0 &&
        button.left >= rect.left &&
        button.right <= rect.right &&
        button.top >= rect.top &&
        button.bottom <= rect.bottom
      );
    }, label),
    label + " should stay inside its card",
  );
}

export async function verifySidebarGrouping(page: Page, base: string) {
  const sidebar = page.locator("[data-app-sidebar]");
  // T3 briefly keeps an inert copy of a removed row for the exit animation.
  const cards = (kind: string) =>
    sidebar.locator(`li[data-echo-outline-key]:not([inert]) [data-sidebar-row^="${kind}:"]`);
  const identities = (kind: string) =>
    cards(kind).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-sidebar-row")!));
  const reset = async (card: Locator) => {
    await card.click({ button: "right" });
    await page.getByText("Reset order and groups", { exact: true }).last().click();
  };
  const createGroup = async (name: string) => {
    const dialog = page.getByRole("dialog", { name: "Add to group" });
    await dialog.getByRole("textbox", { name: "Group name" }).fill(name);
    await dialog.getByRole("button", { name: "Create group", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const lifted = sidebar.locator("li[data-echo-outline-key][data-echo-dragging]");
  const drag = async (from: Locator, to: Locator, inspect?: () => Promise<void>) => {
    await to.scrollIntoViewIfNeeded();
    const a = await from.boundingBox();
    const b = await to.boundingBox();
    assert(a && b);
    const x = a.x + 35;
    await page.mouse.move(x, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, b.y + b.height / 2, { steps: 8 });
    await lifted.waitFor();
    await inspect?.();
    await page.mouse.up();
    await lifted.waitFor({ state: "detached" });
  };
  const actions = cards("action");
  await actions.nth(2).waitFor();
  const original = await identities("action");
  await drag(actions.first(), actions.nth(1), async () => {
    // Both the grabbed card and its sibling must move before release.
    await page.waitForFunction(() => {
      const source = document.querySelector("[data-echo-dragging]");
      const sibling = source?.nextElementSibling;
      return (
        source &&
        sibling &&
        sibling.getBoundingClientRect().bottom <= source.getBoundingClientRect().top + 2
      );
    });
    assert.equal(
      await lifted.locator("[data-sidebar-row]").getAttribute("data-sidebar-row"),
      original[0],
    );
    await page.keyboard.press("Escape");
  });
  assert.deepEqual(await identities("action"), original, "Escape must cancel the drag");
  await drag(actions.first(), actions.nth(1));
  assert.equal(
    (await identities("action"))[0],
    original[1],
    "Action drag should reorder without opening",
  );
  await page.reload();
  await actions.nth(2).waitFor();
  assert.equal((await identities("action"))[0], original[1], "Manual order should survive reload");
  await page.getByRole("button", { name: /^Start with the first/ }).click();
  await page.waitForURL((url) => url.pathname.endsWith("/" + original[1]!.slice(7)));
  await page.goBack();
  await actions.first().waitFor();
  await reset(actions.first());
  assert.deepEqual(await identities("action"), original);
  const queue = sidebar.locator('[data-sidebar-row="section:actions"]');
  await queue.click();
  const spaces = cards("space");
  const spaceOrder = await identities("space");
  const groups = cards("group");
  await spaces.nth(1).click({ button: "right" });
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Delivery");
  await groups.first().filter({ hasText: "Delivery" }).waitFor();
  const delivery = await groups.first().getAttribute("data-sidebar-row");
  assert(delivery);
  await drag(spaces.nth(2), spaces.nth(1));
  assert.equal(await spaces.nth(1).getAttribute("data-sidebar-parent"), delivery);
  assert.equal(await spaces.nth(2).getAttribute("data-sidebar-parent"), delivery);
  assert.deepEqual((await identities("space")).slice(1, 3), [spaceOrder[2], spaceOrder[1]]);

  // The leading edge of the entire group, not just its heading, crosses the next Space.
  const heading = groups.first();
  const start = await heading.boundingBox();
  const next = await spaces.nth(3).boundingBox();
  assert(start && next);
  const x = start.x + 35;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + next.height, { steps: 8 });
  await lifted.waitFor();
  const carried = sidebar.locator("li[data-echo-carried]");
  assert.equal(await carried.count(), 2);
  await page.waitForFunction((distance) => {
    const block = document.querySelectorAll("li[data-echo-dragging], li[data-echo-carried]");
    return (
      block.length === 3 &&
      [...block].every((row) => {
        const { transform } = getComputedStyle(row);
        return (
          transform !== "none" && Math.abs(new DOMMatrixReadOnly(transform).m42 - distance) < 2
        );
      })
    );
  }, next.height);
  await shot(page, "01-sidebar-group-drag");
  // Select a child as soon as the dragged group lands, before the next paint.
  // Delayed focus restoration must not redirect Alt+Right to the heading.
  await lifted.evaluate((row, id) => {
    const list = row.parentElement!;
    const release = new MutationObserver(() => {
      if (row.hasAttribute("data-echo-dragging")) return;
      release.disconnect();
      list
        .querySelector<HTMLElement>(`li:not([inert]) [data-sidebar-row="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true });
    });
    release.observe(row, { attributeFilter: ["data-echo-dragging"] });
  }, spaceOrder[1]!);
  await page.mouse.up();
  await carried.first().waitFor({ state: "detached" });
  assert.deepEqual((await identities("space")).slice(1, 4), [
    spaceOrder[3],
    spaceOrder[2],
    spaceOrder[1],
  ]);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("data-sidebar-row")),
    spaceOrder[1],
    "A completed group drag must not steal focus from the next selection",
  );
  await page.keyboard.press("Alt+ArrowRight");
  assert.equal(await page.getByRole("textbox", { name: "Group name" }).inputValue(), "");
  await createGroup("Launch");
  await groups.nth(1).filter({ hasText: "Launch" }).waitFor();
  assert.equal(await groups.count(), 2);
  assert.equal(await groups.nth(1).getAttribute("data-sidebar-parent"), delivery);
  await groups.first().click();
  assert.equal(await spaces.count(), spaceOrder.length - 2);
  await groups.first().click();
  await shot(page, "01-sidebar-groups");
  const launch = await groups.nth(1).getAttribute("data-sidebar-row");
  assert(launch);
  const groupedOrder = await identities("space");
  const members = groupedOrder.slice(2, 4).map((id) => id.slice("space:".length));
  const clusterHead = (group: string) =>
    page.locator(`[data-orbit-cluster-head="${group.slice("group:".length)}"]`);
  const path = page.getByRole("navigation", { name: "Orbit path" });
  // Cold loads in each view must restore the same group IDs, nesting and members.
  await page.goto(base + "/echo/orbit");
  await clusterHead(delivery).filter({ hasText: "Delivery" }).waitFor();
  assert.equal(await clusterHead(launch).count(), 0, "A subgroup must not leak into Root");
  await clusterHead(delivery).click();
  await path.getByText("Delivery", { exact: true }).waitFor();
  await clusterHead(launch).filter({ hasText: "Launch" }).click();
  await path.getByText("Launch", { exact: true }).click();
  const rename = path.getByRole("textbox", { name: "Group name" });
  await rename.fill("Release");
  await rename.press("Enter");
  await path.getByText("Release", { exact: true }).waitFor();
  await page.reload();
  await path.getByText("Release", { exact: true }).waitFor();
  const nodes = page.locator("[data-orbit-canvas] [data-orbit-space-id]");
  await nodes.nth(1).waitFor({ state: "attached" });
  assert.deepEqual(
    (
      await nodes.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-orbit-space-id")))
    ).sort(),
    members.toSorted(),
    "Orbit should show exactly the Spaces nested in the sidebar subgroup",
  );
  await page.goto(base + "/echo");
  await groups.nth(1).filter({ hasText: "Release" }).waitFor();
  assert.match(await groups.first().innerText(), /Delivery/);
  assert.deepEqual(await identities("group"), [delivery, launch]);
  assert.equal(await groups.nth(1).getAttribute("data-sidebar-parent"), delivery);
  assert.deepEqual(await identities("space"), groupedOrder);
  for (const index of [2, 3])
    assert.equal(await spaces.nth(index).getAttribute("data-sidebar-parent"), launch);
  await reset(spaces.nth(2));
  assert.deepEqual(await identities("space"), spaceOrder);
  assert.equal(await groups.count(), 0);

  // The keyboard/touch path in Orbit can seed a single-member group. Dropping
  // another Space onto its collapsed heading must keep the group closed.
  await page.goto(base + "/echo/orbit");
  await page.locator("[data-orbit-layout-trigger]").click();
  await page.getByText("Arrange Spaces…", { exact: true }).click();
  const arrange = page.getByRole("dialog", { name: "Arrange Spaces" });
  await arrange.getByRole("button", { name: "Change group" }).click();
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Operations");
  await arrange
    .getByRole("button", { name: "Change group" })
    .filter({ hasText: "Operations" })
    .waitFor();
  await arrange.getByRole("button", { name: "Done" }).click();
  await page.locator("[data-orbit-cluster-head]").filter({ hasText: "Operations" }).waitFor();
  await page.goto(base + "/echo");
  await heading.filter({ hasText: "Operations" }).click();
  assert.equal(await spaces.count(), spaceOrder.length - 1);
  const addition = await spaces.first().getAttribute("data-sidebar-row");
  await drag(spaces.first(), heading);
  assert.equal(await heading.getAttribute("aria-expanded"), "false");
  assert.equal(await spaces.count(), spaceOrder.length - 2);
  await heading.click();
  const operations = await heading.getAttribute("data-sidebar-row");
  const membersInGroup = sidebar.locator(
    `li[data-echo-outline-key]:not([inert]) [data-sidebar-parent="${operations}"]`,
  );
  assert.equal(await membersInGroup.count(), 2);
  assert.equal(await membersInGroup.first().getAttribute("data-sidebar-row"), addition);
  await reset(membersInGroup.first());
  assert.deepEqual(await identities("space"), spaceOrder);
  await queue.click();
  await sidebar.locator('button[data-space-id][title="Loftline"]').click();
  const goals = cards("goal");
  await goals.nth(1).waitFor();
  const goalOrder = await identities("goal");
  await drag(goals.first(), goals.nth(1));
  assert.equal((await identities("goal"))[0], goalOrder[1]);
  const firstGoal = await goals.first().getAttribute("title");
  await sidebar.locator("[data-goal-switcher]").click();
  const picker = page.locator("[data-goal-scope-picker]");
  const firstChoice = picker.getByRole("option").nth(2);
  await firstChoice.waitFor();
  assert.equal(
    await firstChoice.innerText(),
    firstGoal,
    "The picker should follow manual Goal order",
  );
  await picker.getByPlaceholder("Search goals...").press("Escape");
  await picker.waitFor({ state: "hidden" });
  await goals.first().press("Alt+ArrowDown");
  assert.deepEqual(await identities("goal"), goalOrder);
  await reset(goals.first());

  // A pause is a status change, including in manually arranged groups.
  const review = goals.filter({ hasText: "Viewer review" });
  await review.click({ button: "right" });
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Reviews");
  const reviews = groups.filter({ hasText: "Reviews" });
  await reviews.waitFor();
  const parent = await reviews.getAttribute("data-sidebar-row");
  const groupedGoalOrder = await identities("goal");
  await review.click();
  await page.getByRole("button", { name: "Pause goal", exact: true }).click();
  await review.getByText("Paused · Loop saved", { exact: true }).waitFor();
  await page.getByText("Loop is paused", { exact: true }).waitFor();
  assert.equal(await sidebar.locator('[data-sidebar-section="paused"]').count(), 0);
  assert.equal(
    await sidebar.locator('[data-sidebar-row="section:goals"] > span:last-of-type').innerText(),
    "2",
  );
  assert.match(await sidebar.locator("[data-space-switcher]").innerText(), /2 goals/);
  await review.locator('[aria-label="Pending actions: 1"]').waitFor();
  await review.getByText("1/3", { exact: true }).waitFor();
  assert.equal(await review.getAttribute("data-sidebar-parent"), parent);
  assert.deepEqual(await identities("goal"), groupedGoalOrder);
  await shot(page, "01-paused-goal");
  await page.getByRole("button", { name: "Resume goal", exact: true }).click();
  await review.getByText("Loop", { exact: true }).waitFor();
  await page.getByText("Loop is on", { exact: true }).waitFor();
  assert.equal(await review.getAttribute("data-sidebar-parent"), parent);
  assert.deepEqual(await identities("goal"), groupedGoalOrder);
  await reset(review);
  await page.goto(base + "/echo");
  await actions.nth(2).waitFor();
  console.log(
    "Verified sidebar drags, triage order, nested Orbit groups, rename persistence, collapse, keyboard Goal moves and reset.",
  );
}

export async function verifyNewThreadHover(page: Page) {
  const palette = page.locator("[data-command-palette]");
  const items = palette.locator('[data-slot="command-item"]');
  const first = items.first();
  await palette.getByText("No project", { exact: true }).waitFor();
  assert.match(await first.innerText(), /Orchestrator/);
  const background = () => first.evaluate((row) => getComputedStyle(row).backgroundColor);
  const idle = await background();
  await first.hover();
  const hovered = await background();
  assert.notEqual(hovered, idle, "The first hover should highlight Orchestrator");
  await page.keyboard.press("ArrowDown");
  await items.nth(1).and(palette.locator("[data-active]")).waitFor();
  assert.equal(await background(), idle, "Keyboard navigation should move the hover highlight");
  await page.keyboard.press("ArrowUp");
  await first.and(palette.locator("[data-active]")).waitFor();
  assert.equal(await background(), hovered, "Mouse and keyboard highlights should match");
  await page.keyboard.press("ArrowUp");
  await items.last().and(palette.locator("[data-active]")).waitFor();
  await page.keyboard.press("ArrowDown");
  await first.and(palette.locator("[data-active]")).waitFor();
}

export async function verifySidebarControls(page: Page, group: "spaces" | "goals") {
  const sidebar = page.locator("[data-app-sidebar]");
  const card = sidebar.locator('button[data-sidebar-row="orchestrator"]');
  const pending = sidebar.locator('[data-sidebar-row="section:actions"]');
  await card.waitFor();
  assert.equal(await card.locator("[data-echo-card-line]").count(), 2);
  assert.equal(await pending.locator(":scope > span:first-child").innerText(), "Actions");
  assert.equal(
    await card.locator('[aria-label^="Pending actions:"]').innerText(),
    await pending.locator(":scope > span:last-of-type").innerText(),
    "The Orchestrator badge should count the current queue",
  );
  await card.press("ArrowDown");
  await pending.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("ArrowUp");
  await card.and(page.locator(":focus")).waitFor();
  assert(
    await pending.evaluate((row) => {
      const sticky = row.closest(".sticky");
      const surface = row.closest('[data-sidebar="sidebar"]');
      if (!sticky || !surface) return false;
      const bar = getComputedStyle(sticky);
      const native = getComputedStyle(surface);
      return (
        bar.position === "sticky" &&
        bar.backgroundColor === native.backgroundColor &&
        bar.backgroundImage === native.backgroundImage &&
        bar.backgroundSize === native.backgroundSize
      );
    }),
    "The sticky queue header must match the native sidebar color and grain",
  );
  const header = sidebar.locator(`[data-sidebar-row="section:${group}"]`);
  const space = group === "spaces";
  const section = sidebar.locator(`[data-sidebar-section="${group}"]`);
  const items = section.locator(`[data-sidebar-row^="${space ? "space" : "goal"}:"]`);
  const picker = sidebar.locator(space ? "[data-space-switcher]" : "[data-goal-switcher]");
  const projects = sidebar.locator('button[aria-label^="Projects"]').first();
  const newThread = sidebar.getByRole("button", { name: "New thread", exact: true });
  assert.equal(await picker.getAttribute("aria-label"), space ? "Spaces" : "Goals");
  assert.equal(await sidebar.locator("[data-goal-switcher]").count(), space ? 0 : 1);
  assert.equal(
    await section.locator('svg.lucide-plus, [data-sidebar-action-for^="section:"]').count(),
    0,
  );
  const title = header.locator(":scope > span:first-child");
  const count = header.locator(":scope > span:last-of-type");
  const chevron = header.locator(":scope > svg:last-child");
  await items.first().waitFor();
  const total = await items.count();
  assert.equal(await count.innerText(), String(total));
  const positions = () =>
    Promise.all(
      [title, count, chevron].map((item) =>
        item.evaluate((el) => {
          if (!el.checkVisibility({ checkOpacity: true }))
            throw new Error("Hidden section control");
          const { left, right, top, height } = el.getBoundingClientRect();
          const row = el.closest("[data-sidebar-section]")!.getBoundingClientRect();
          return { left, right, center: top + height / 2 - row.top };
        }),
      ),
    );
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(width / 2, 40);
    const [scope, folder, compose] = await Promise.all(
      [picker, projects, newThread].map((button) => button.boundingBox()),
    );
    assert(
      scope &&
        folder &&
        compose &&
        scope.y === folder.y &&
        scope.height === folder.height &&
        scope.width === folder.width &&
        Math.abs(scope.x + scope.width - folder.x) <= 1 &&
        Math.abs(folder.x + folder.width - compose.x) <= 1,
      `Expected ${group}, Projects and New thread side by side at ${width}px`,
    );
    await header.scrollIntoViewIfNeeded();
    const idle = await positions();
    const [label, number, arrow] = idle;
    const reference = await pending.locator(":scope > svg:last-child").boundingBox();
    assert(
      reference &&
        label &&
        number &&
        arrow &&
        label.right < number.left &&
        number.right <= arrow.left &&
        arrow.left - number.right <= 10 &&
        Math.abs(reference.x - arrow.left) <= 1 &&
        idle.every((item) => Math.abs(item.center - label.center) <= 1),
      `Misaligned ${group} controls at ${width}px: ${JSON.stringify(idle)}`,
    );
    await header.hover();
    assert.deepEqual(await positions(), idle, "Hover should preserve the count and layout");
    await page.mouse.move(width / 2, 40);
    await header.focus();
    assert.deepEqual(
      await positions(),
      idle,
      "Keyboard focus should preserve the count and layout",
    );
  }
  await header.press("Enter");
  assert.equal(await header.getAttribute("aria-expanded"), "false");
  assert.equal(await count.innerText(), String(total), "The count must remain when collapsed");
  await items.first().waitFor({ state: "hidden" });
  await chevron.click();
  assert.equal(await header.getAttribute("aria-expanded"), "true");
  await items.first().waitFor();
  assert.equal(await items.count(), total);
  await header.blur();
  const row = space
    ? sidebar.locator('button[data-space-id][title="Loftline"]')
    : sidebar.locator('[data-sidebar-section="goals"] button[data-sidebar-row^="goal:"]').first();
  await row.scrollIntoViewIfNeeded();
  assert.equal(
    await sidebar
      .locator('[data-sidebar-action-for^="space:"], [data-sidebar-action-for^="goal:"]')
      .count(),
    0,
    "Space and Goal rows should not have a separate menu button",
  );
  const badge = row.locator('[aria-label^="Pending actions:"]');
  const badgeBox = space || (await badge.count()) ? await badge.boundingBox() : null;
  if (space) {
    assert(
      await row.evaluate((button) => {
        const style = getComputedStyle(button);
        return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderWidth === "0px";
      }),
      "Idle Space rows should be transparent and borderless like native threads",
    );
    const card = await row.boundingBox();
    const inset = await row.evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineEnd));
    assert(
      badgeBox && card && Math.abs(card.x + card.width - inset - badgeBox.x - badgeBox.width) <= 1,
      "The pending count should use the Space row's full trailing edge",
    );
  }
  await row.hover();
  assert(
    await row.evaluate((button) => getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)"),
    "Hover should highlight the entire row",
  );
  if (badgeBox) {
    assert.deepEqual(
      await badge.boundingBox(),
      badgeBox,
      "Hover should keep the pending count in place",
    );
    assert(await badge.evaluate((el) => el.checkVisibility({ checkOpacity: true })));
  }
  const item = page.getByText(space ? "Space settings" : "Add to group…", { exact: true }).last();
  await row.click({ button: "right" });
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
  await row.press("Shift+F10");
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
}

/** Returns the multi-step Action and a queued Action that later scenarios open. */
export async function verifySidebarBaseline({ page }: DemoSession, { sidebar }: WorkspaceControls) {
  const action = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Configure staging canary" })
    .first();
  const actionId = (await action.getAttribute("data-sidebar-row"))!.slice("action:".length);
  assert.equal(
    await sidebar.getByRole("button", { name: "Root", exact: true }).count(),
    0,
    "Redundant Root selector",
  );
  assert(
    !(await sidebar.getByText("No projects yet", { exact: true }).count()),
    "Empty Projects footer",
  );
  assert(!(await page.locator(".sidebar-stage-backdrop").count()), "Unexpected channel artwork");
  assert(!(await page.title()).includes("Nightly"));
  const firstAction = sidebar.locator('[data-sidebar-row^="action:"]').first();
  const queuedAction = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Publish @loftline" })
    .first();
  const queuedId = (await queuedAction.getAttribute("data-sidebar-row"))!.slice("action:".length);
  await verifyHoverControl(firstAction, "Snooze action");
  await shot(page, "02-hover");
  await sidebar.locator('button[data-space-id][title="Loftline"]').hover();
  await shot(page, "02-space-hover");
  return { actionId, queuedId };
}
