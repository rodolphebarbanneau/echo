/** Title menus and the Orchestrator, Goal, Space and Project pickers. */
import assert from "node:assert/strict";
import { verifyMinimizedComposer } from "./composer.ts";
import { verifyOrbitOrchestratorPanel, verifyOrchestratorDetails } from "./orchestrator.ts";
import {
  shot,
  type DemoSession,
  type Locator,
  type Page,
  type WorkspaceControls,
} from "./support.ts";

export async function scopePickerLayout(popup: Locator, count = 2) {
  return popup.evaluate((element, count) => {
    const rect = element.getBoundingClientRect();
    const search = element.querySelector("input")!.getBoundingClientRect();
    const rows = [...element.querySelectorAll('[role="option"]')].sort(
      (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
    );
    const options = rows.slice(0, count).map((row) => {
      const box = row.getBoundingClientRect();
      const label = row.querySelector('[data-slot="combobox-item-content"] > span.truncate')!;
      return {
        top: Math.round(box.top - rect.top),
        height: Math.round(box.height),
        indent: Math.round(label.getBoundingClientRect().left - rect.left),
        selected: row.getAttribute("aria-selected") === "true",
        badge: Boolean(row.querySelector("svg.lucide-check")),
      };
    });
    return {
      width: Math.round(rect.width),
      inputHeight: Math.round(search.height),
      inputInset: Math.round(search.left - rect.left),
      options,
    };
  }, count);
}

export async function verifyTitleMenus(page: Page, base: string) {
  const title = page.locator('[aria-current="page"] [data-echo-title-switcher]');
  const popup = page.locator("[data-breadcrumb-picker]");
  const options = popup.getByRole("option");
  const switcherFor = (text: string) => title.and(page.getByLabel(text));
  async function switchTo(from: string, search: string, expectedCount?: number) {
    await switcherFor(from).click();
    await options.first().waitFor();
    if (expectedCount !== undefined) assert.equal(await options.count(), expectedCount);
    await popup.locator("input").fill(search);
    await options.filter({ hasText: search }).first().waitFor();
    await popup.locator("input").press("Enter");
    await switcherFor(search).waitFor();
    await popup.waitFor({ state: "hidden" });
  }
  const sidebar = page.locator("[data-app-sidebar]");
  const rows = sidebar.locator('[data-sidebar-row^="action:"]');
  const row = rows.filter({ hasText: "Publish @loftline" }).first();
  const actionId = (await row.getAttribute("data-sidebar-row"))!.slice("action:".length);
  const spaceId = await sidebar
    .locator('button[data-space-id][title="Loftline"]')
    .getAttribute("data-space-id");
  assert(spaceId);
  const count = await rows.count();
  await row.click();
  await switchTo("Publish @loftline", "Configure staging canary", count);
  await page
    .getByRole("group", { name: new RegExp("of " + count + " · Root$") })
    .first()
    .waitFor();
  await page.goBack();
  await title.filter({ hasText: "Publish @loftline" }).waitFor();
  await page.goto(base + "/echo/orbit/actions/" + actionId);
  await switchTo("Publish @loftline", "Drop WebGL", 4);
  await page.goto(base + "/echo/spaces/" + spaceId);
  const goal = sidebar
    .locator('[data-sidebar-row^="goal:"]')
    .filter({ hasText: "Zero-allocation" })
    .first();
  const goalId = (await goal.getAttribute("data-sidebar-row"))!.slice("goal:".length);
  await goal.click();
  await switchTo("Zero-allocation", "Viewer review", 2);
  await page.goto(base + "/echo/orbit/spaces/" + spaceId + "/goals/" + goalId);
  await switchTo("Zero-allocation", "Viewer review", 2);

  await page.goto(base + "/echo/orbit");
  await page.locator(".ob-root").waitFor();
  const launcher = await verifyMinimizedComposer(page, "orbit");
  await launcher.press("Enter");
  const conversation = page.locator("[data-orbit-conversation-canvas]");
  const chat = conversation.locator("[data-echo-orchestrator-chat]");
  const editor = chat.locator('[contenteditable="true"]');
  await editor.click();
  const rootThread = await chat.getAttribute("data-side-chat-pane");
  assert(rootThread);
  await page.keyboard.insertText("Unsent Root message");
  await editor.filter({ hasText: "Unsent Root message" }).waitFor();
  await title.click();
  await page
    .locator("[data-orchestrator-scope-picker]")
    .getByRole("option")
    .filter({ hasText: "Loftline" })
    .click();
  await page.waitForURL("**/echo/orbit/spaces/" + spaceId);
  // The URL changes before React commits the new conversation. Check the
  // destination editor immediately on mount, including its thread identity.
  await conversation.and(page.locator(`[data-echo-orch-scope="${spaceId}"]`)).waitFor();
  await editor.waitFor();
  const spaceThread = await chat.getAttribute("data-side-chat-pane");
  assert(
    spaceThread && spaceThread !== rootThread,
    "A Space must open its own Orchestrator thread",
  );
  assert.equal((await editor.innerText()).trim(), "");
  await editor.click();
  await page.keyboard.insertText("Unsent Loftline message");
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await verifyOrbitOrchestratorPanel(page);
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await page.locator('[data-orbit-history] button[aria-label="Back"]').click();
  await editor.filter({ hasText: "Unsent Root message" }).waitFor();
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");
  await page.locator('[data-orbit-history] button[aria-label="Forward"]').click();
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  // Both presentation switches must carry the Space, draft and active surface.
  await page.locator("[data-orbit-topbar] [data-right-panel-toggle]").click();
  const bar = page.locator("[data-right-panel-tabbar]");
  const activeHistory = bar.getByRole("tab", { name: "History", selected: true });
  await activeHistory.waitFor();
  await bar.locator("[data-orbit-exit-btn]").click();
  await page.locator("[data-echo-orchestrator-view] [data-echo-orchestrator-history]").waitFor();
  await activeHistory.waitFor();
  await bar.locator("[data-echo-overview-trigger]").click();
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await activeHistory.waitFor();
  await bar.locator("[data-right-panel-toggle]").click();
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");
  const orbitPath = page.getByRole("navigation", { name: "Orbit path" });
  const openOverview = async (id: string | null) => {
    await orbitPath.locator(`[data-echo-workspace="${id ?? "root"}"]`).click();
    const path = id ? "/echo/orbit/spaces/" + id : "/echo/orbit";
    await page.waitForURL((url) => url.pathname === path && url.search === "");
    await conversation.waitFor({ state: "hidden" });
    await page.locator(id ? "[data-orbit-space-view]" : "[data-orbit-canvas]").waitFor();
    await page
      .locator("[data-orbit-faces]")
      .getByRole("button", {
        name: "Overview",
        pressed: true,
        exact: true,
      })
      .waitFor();
  };
  await openOverview(spaceId);
  // Opening the conversation over this same overview must still let the scope dismiss it.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await launcher.click();
  await chat.locator('[contenteditable="true"]:focus').waitFor();
  await orbitPath.locator(`[data-echo-workspace="${spaceId}"] [data-space-icon]`).waitFor();
  await shot(page, "02-orbit-space-return-phone");
  await orbitPath.locator(`[data-echo-workspace="${spaceId}"]`).click();
  await conversation.waitFor({ state: "hidden" });
  await page.locator("[data-orbit-space-view]").waitFor();
  await page.setViewportSize(viewport);
  await launcher.click();
  await chat.locator('[contenteditable="true"]:focus').waitFor();
  await openOverview(spaceId);
  await openOverview(null);
  await page.goto(base + "/echo");
  await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
  console.log(
    "Verified title search, queue and Space boundaries, Orbit History and draft restoration.",
  );
}

/** Switch live conversations with a pinned Space, unsent drafts and an open Actions panel. */
async function verifyOrchestratorSwitcher(page: Page) {
  const sidebar = page.locator("[data-app-sidebar]");
  const rows = sidebar.locator("button[data-space-id]");
  await rows.first().filter({ hasText: "Kestrel" }).waitFor();
  const spaces = await rows.evaluateAll((items) =>
    items.map((item) => ({
      id: item.getAttribute("data-space-id")!,
      name: item.getAttribute("title")!,
      pending: Number(item.querySelector('[aria-label^="Pending actions:"]')?.textContent ?? 0),
    })),
  );
  const root = {
    id: "root",
    name: "Root",
    pending: await sidebar.locator('[data-sidebar-row^="action:"]').count(),
  };
  const kestrel = spaces[0]!;
  const loftline = spaces.find((space) => space.name === "Loftline")!;
  const view = page.locator("[data-echo-orchestrator-view]");
  const switcher = view.locator("[data-echo-orchestrator-switcher]");
  const popup = page.locator("[data-orchestrator-scope-picker]");
  const search = popup.getByPlaceholder("Search spaces...");
  const options = popup.getByRole("option");
  const option = (name: string) => options.filter({ has: page.getByText(name, { exact: true }) });
  const chat = view.locator("[data-echo-orchestrator-chat]");
  const editor = chat.locator('[contenteditable="true"]');
  const panel = view.locator("[data-echo-orchestrator-right-panel]");
  const openActions = async (count: number) => {
    await view.locator("[data-right-panel-toggle]").click();
    const actions = panel.locator('[data-echo-surface-option="actions"]');
    await actions.locator(`[aria-label="${count} waiting"]`).waitFor();
    await panel.locator('[data-echo-surface-option="history"]').waitFor();
    await actions.click();
    await panel.getByRole("tab", { name: /^Open/ }).click();
  };
  const filter = panel.getByLabel("Search actions and decisions", { exact: true });
  const board = page.getByRole("navigation", { name: "Board path" });

  const verifyScope = async ({ name, id }: typeof root, draft = "") => {
    const path = id === "root" ? "/echo/orchestrator" : `/echo/spaces/${id}/orchestrator`;
    await page.waitForURL((url) => url.pathname === path);
    await popup.waitFor({ state: "hidden" });
    await view.locator(`[data-echo-workspace="${id}"]`).waitFor();
    await view.locator('[aria-current="page"] [data-echo-orchestrator-switcher]').waitFor();
    const sidebarScope =
      id === "root"
        ? '[data-sidebar-section="spaces"]'
        : `[data-space-switcher][aria-label*="${name}"]`;
    await sidebar.locator(sidebarScope).waitFor();
    assert.equal(await view.locator("header [data-echo-orch-waiting-badge]").count(), 0);
    await editor.waitFor();
    if (draft) await editor.filter({ hasText: draft }).waitFor();
    assert.equal((await editor.innerText()).trim(), draft, `Unexpected draft in ${name}`);
    const thread = await chat.getAttribute("data-side-chat-pane");
    assert(thread, `Missing ${name} Orchestrator thread`);
    return thread;
  };
  const clearDraftAndPanel = async () => {
    await filter.waitFor();
    await view.locator("[data-right-panel-toggle]").click();
    await panel.waitFor({ state: "hidden" });
    await editor.press("ControlOrMeta+a");
    await editor.press("Backspace");
  };

  await board.getByRole("button", { name: "Root", exact: true }).waitFor();
  const launcher = await verifyMinimizedComposer(page, "board");
  await launcher.click();
  const rootThread = await verifyScope(root);
  const rootDraft = "Unsent Root question";
  await editor.focus();
  await page.keyboard.insertText(rootDraft);
  await editor.filter({ hasText: rootDraft }).waitFor();
  await openActions(root.pending);
  const bar = panel.locator("[data-right-panel-tabbar]");
  await bar.getByRole("button", { name: "Add panel surface" }).click();
  await page.getByRole("menuitem", { name: /^Side chat/ }).click();
  await panel.getByRole("button", { name: "Start side chat" }).waitFor();
  await verifyOrchestratorDetails(
    page,
    view.locator("header:has([data-orchestrator-details])"),
    "03-root-side-chat-details",
  );
  await bar.getByRole("tab", { name: /^Actions/ }).click();
  await filter.fill("Publish @loftline");
  await switcher.click();
  await option("Root").locator("svg.lucide-check").waitFor();
  await option("Harbor Docs").waitFor();
  assert.equal(await options.count(), spaces.length + 1, "Only Root and active Spaces belong here");
  assert.equal(
    await popup
      .locator('[title^="Space settings for"], [title^="Pin "], [title^="Unpin "]')
      .count(),
    0,
    "The Orchestrator picker should only switch conversations",
  );
  assert.equal(await options.first().locator("svg.lucide-folder-root").count(), 1);
  assert.equal(await options.first().locator("[data-orchestrator-pending]").count(), 0);
  for (const [index, space] of spaces.entries()) {
    const row = options.nth(index + 1);
    assert.equal(
      await row.getByText(space.name, { exact: true }).count(),
      1,
      "Pinned order changed",
    );
    assert.equal(await row.locator("[data-space-icon]").count(), 1);
    assert.deepEqual(
      await row.locator("[data-orchestrator-pending]").allTextContents(),
      space.pending ? [String(space.pending)] : [],
      `Unexpected pending count for ${space.name}`,
    );
  }
  await shot(page, "03-root-orchestrator-switcher");
  await search.fill("  KesTREl ");
  await option("Root").waitFor({ state: "hidden" });
  await search.press("Enter");
  const kestrelThread = await verifyScope(kestrel);
  assert.notEqual(kestrelThread, rootThread);
  assert.equal(await panel.count(), 0, "Root's open right panel followed the conversation");
  await openActions(kestrel.pending);
  await filter.waitFor();
  assert.equal(await filter.inputValue(), "", "Kestrel inherited Root's search");
  assert.equal(await panel.locator("[data-action-surface-row]").count(), kestrel.pending);
  const spaceDraft = "Unsent Kestrel question";
  await editor.focus();
  await page.keyboard.insertText(spaceDraft);
  await editor.filter({ hasText: spaceDraft }).waitFor();
  await switcher.click();
  await option(kestrel.name).locator("svg.lucide-check").waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(
    await options.count(),
    spaces.length + 1,
    "Space shortcuts leaked into the conversation picker",
  );
  await shot(page, "03-space-orchestrator-switcher");
  await option(loftline.name).click();
  const loftlineThread = await verifyScope(loftline);
  assert.equal(new Set([rootThread, kestrelThread, loftlineThread]).size, 3);
  assert.equal(await panel.count(), 0);
  await openActions(loftline.pending);
  await filter.fill("Publish @loftline");
  await sidebar.getByRole("button", { name: "Go back", exact: true }).click();
  assert.equal(await verifyScope(kestrel, spaceDraft), kestrelThread);
  assert.equal(await filter.inputValue(), "", "Back leaked Loftline's panel search into Kestrel");
  await clearDraftAndPanel();
  await sidebar.getByRole("button", { name: "Go forward", exact: true }).click();
  assert.equal(await verifyScope(loftline), loftlineThread);
  assert.equal(await filter.inputValue(), "Publish @loftline", "Forward lost Loftline's filter");
  await view.locator("[data-right-panel-toggle]").click();
  await switcher.click();
  await option("Root").click();
  assert.equal(await verifyScope(root, rootDraft), rootThread);
  await clearDraftAndPanel();
  await view.locator('[data-echo-workspace="root"]').click();
  await page.waitForURL((url) => url.pathname === "/echo");
  await board.waitFor();
  console.log(
    "Verified Orchestrator picker order, counts, keyboard search, scoped drafts, panels and history.",
  );
}

async function verifyGoalSwitcher(page: Page) {
  const sidebar = page.locator("[data-app-sidebar]");
  const trigger = sidebar.locator("[data-goal-switcher]");
  const popup = page.locator("[data-goal-scope-picker]");
  const input = popup.getByPlaceholder("Search goals...");
  const options = popup.getByRole("option");
  const option = (title: string) => options.filter({ has: page.getByText(title, { exact: true }) });
  const boardUrl = page.url();
  const spacePath = new URL(boardUrl).pathname.split("/boards/")[0]!;
  const title = "Zero-allocation camera spring pipeline";
  const row = sidebar.locator(`[data-sidebar-row^="goal:"][title="${title}"]`);
  const goalId = (await row.getAttribute("data-sidebar-row"))!.slice("goal:".length);
  const restingBackground = async () => {
    await popup.waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
    return trigger.evaluate((button) => getComputedStyle(button).backgroundColor);
  };
  const boardBackground = await restingBackground();
  const open = async () => {
    await popup.waitFor({ state: "hidden" });
    await trigger.click();
    await input.and(popup.locator(":focus")).waitFor();
    await option(title).waitFor();
    assert.equal(await input.inputValue(), "", "Goal search should reset between openings");
  };
  await open();
  await option("Viewer review: every finding fixed").waitFor();
  assert.equal(
    await options.count(),
    4,
    "Only Loftline’s two goals and the two commands belong here",
  );
  assert.deepEqual(
    (await options.allTextContents()).slice(0, 2).map((text) => text.trim()),
    ["Add goal", "All goals"],
  );
  const layout = await scopePickerLayout(popup);
  assert(
    layout.options[1]?.selected && layout.options[1].badge,
    "The board should select All goals",
  );
  await shot(page, "03-goals");
  await input.fill("no-such-goal-76952");
  await popup.getByText("No matching goals.", { exact: true }).waitFor();
  await input.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await sidebar.locator("[data-goal-switcher]:focus").waitFor();

  await open();
  await option("Add goal").click();
  const dialog = page.getByRole("dialog", { name: "New goal", exact: true });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(page.url(), boardUrl, "Cancel should leave the current board open");

  await open();
  await input.fill("  CaMeRa  ");
  await option("All goals").waitFor({ state: "hidden" });
  await option(title).waitFor();
  assert.equal(await options.count(), 1);
  await input.press("Enter");
  await page.waitForURL((url) => url.pathname === spacePath + "/goals/" + goalId);
  await row.and(sidebar.locator('[aria-current="page"]')).waitFor();
  assert.equal(
    await restingBackground(),
    boardBackground,
    "Selecting a goal must not highlight the closed picker",
  );
  await shot(page, "03-selected-goal-closed");
  await open();
  await option(title).locator("svg.lucide-check").waitFor();
  assert.equal(await option(title).getAttribute("aria-selected"), "true");
  assert.equal(await popup.locator("svg.lucide-check").count(), 1);
  await shot(page, "03-selected-goal");
  await input.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await sidebar.getByRole("button", { name: "Go back", exact: true }).click();
  await page.waitForURL(boardUrl);
  await open();
  await option("All goals").locator("svg.lucide-check").waitFor();
  await option(title).click();
  await page.waitForURL((url) => url.pathname === spacePath + "/goals/" + goalId);
  assert.equal(
    await restingBackground(),
    boardBackground,
    "Mouse selection must leave the picker at rest",
  );
  await open();
  await option("All goals").click();
  await page.waitForURL((url) => url.pathname === spacePath);
  await page.getByRole("navigation", { name: "Board path" }).waitFor();
  return layout;
}

export async function verifySpaceSwitcher(page: Page, spaces: Locator, projects: Locator) {
  const popup = page.locator("[data-space-scope-picker]");
  const input = popup.getByPlaceholder("Search spaces...");
  const option = (name: string) => popup.getByRole("option", { name, exact: true });
  const verifyScopedOrder = async (...boards: string[]) => {
    const expected = [
      "Orchestrator",
      ...boards,
      "New goal",
      "Space settings",
      "Search spaces...",
      "Add space",
      "Root",
    ];
    const visible = await popup.evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      const rows = [...menu.querySelectorAll('input, [role="option"]')]
        .map((node) => ({
          label: node instanceof HTMLInputElement ? node.placeholder : node.textContent?.trim(),
          rect: node.getBoundingClientRect(),
        }))
        .sort((a, b) => a.rect.top - b.rect.top);
      return rows
        .filter(
          ({ rect }, index) =>
            rect.height > 0 &&
            rect.top >= Math.max(0, bounds.top) &&
            rect.bottom <= Math.min(innerHeight, bounds.bottom) + 1 &&
            (!index || rect.top >= rows[index - 1]!.rect.bottom - 1),
        )
        .map((row) => row.label);
    });
    assert.deepEqual(
      visible.slice(0, expected.length),
      expected,
      "Search should separate shortcuts and Spaces",
    );
    assert.equal(
      await popup.getByText("Spaces", { exact: true }).count(),
      0,
      "Redundant Spaces heading",
    );
    assert(
      await input.evaluate((field) => document.activeElement === field),
      "Search should have focus",
    );
  };
  const searchShortcut = async (term: string, name: string) => {
    await input.fill(term);
    await option("Loftline").waitFor({ state: "hidden" });
    assert.equal(await popup.getByRole("option").count(), 1);
    const result = await option(name).boundingBox();
    const search = await input.boundingBox();
    assert(
      search && result && result.y >= search.y + search.height,
      "Place matching shortcuts below search",
    );
    await page.keyboard.press("Enter");
  };
  const visitOrchestrator = async (via: "click" | "search") => {
    const boardUrl = page.url();
    const spaceId = new URL(boardUrl).pathname.split("/")[3];
    assert(spaceId, "Expected a Space board");
    if (via === "click") {
      await option("Orchestrator").click();
    } else {
      await searchShortcut("ORCH", "Orchestrator");
    }
    await popup.waitFor({ state: "hidden" });
    await page
      .locator(`[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId}"]`)
      .waitFor();
    await page
      .locator("[data-app-sidebar]")
      .getByRole("button", { name: "Go back", exact: true })
      .click();
    await page.waitForURL(boardUrl);
    await page.getByRole("navigation", { name: "Board path" }).waitFor();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await page.locator("[data-space-switcher]:focus").waitFor();
  };
  await spaces.click();
  await input.waitFor();
  await option("Root").waitFor();
  await shot(page, "03-spaces");
  const layout = await scopePickerLayout(popup);
  assert(
    layout.options[1]?.selected && layout.options[1].badge,
    "Root needs the native check badge",
  );
  assert.equal(await popup.getByRole("option").count(), 8, "Unexpected commands in Space picker");
  await input.fill("no-such-space-76952");
  await popup.getByText("No matching spaces.", { exact: true }).waitFor();
  await input.fill("  KesTREl ");
  await option("Kestrel").waitFor();
  assert.equal(await popup.getByRole("option").count(), 1);
  await close();
  await spaces.click();
  await option("Add space").waitFor();
  assert.equal(await input.inputValue(), "", "Space search survived closing the picker");
  await option("Add space").click();
  const dialog = page.getByRole("dialog", { name: "New Space" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });

  await spaces.click();
  const kestrel = option("Kestrel");
  await kestrel.hover();
  await kestrel.locator('[title^="Pin Kestrel"]').click();
  await kestrel.locator('[title^="Unpin Kestrel"]').waitFor();
  await input.focus();
  await close();
  await verifyOrchestratorSwitcher(page);
  await spaces.click();
  await kestrel.hover();
  await kestrel.locator('[title^="Unpin Kestrel"]').click();
  await kestrel.locator('[title^="Pin Kestrel"]').waitFor();
  await input.fill("kestrel");
  await kestrel.waitFor();
  await input.press("Enter");
  await spaces.filter({ hasText: "Kestrel" }).waitFor();
  await page.setViewportSize({ width: 1100, height: 410 });
  await spaces.click();
  await kestrel.locator("svg.lucide-check").waitFor();
  await option("Board").waitFor();
  assert.equal(await option("Releases").count(), 0, "Loftline's board leaked into Kestrel");
  const settings = option("Space settings");
  await shot(page, "03-kestrel-short-menu");
  await verifyScopedOrder("Board");
  await option("Harbor Docs").scrollIntoViewIfNeeded();
  await shot(page, "03-kestrel-scrolled-menu");
  assert(
    await input.evaluate((field) => {
      const box = field.getBoundingClientRect();
      return (
        document.activeElement === field &&
        document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === field
      );
    }),
    "Scrolling to the last Space should keep search visible and focused",
  );
  await close();
  await spaces.click();
  await visitOrchestrator("click");
  await spaces.click();
  await settings.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Space scope: Kestrel", exact: true }).waitFor();
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await spaces.filter({ hasText: "Kestrel" }).click();
  await input.fill("a");
  await option("Atlas API").waitFor();
  await input.press("ArrowDown");
  await option("Northstar").and(popup.locator("[data-highlighted]")).waitFor();
  await input.press("Enter");
  await spaces.filter({ hasText: "Northstar" }).waitFor();
  await spaces.click();
  await option("Loftline").click();
  const loftline = spaces.filter({ hasText: "Loftline" });
  const tabs = page.locator("[data-echo-board-tabs]");
  await loftline.click();
  await popup.getByText("Boards", { exact: true }).waitFor();
  await option("Releases").waitFor();
  await option("New goal").waitFor();
  await option("Space settings").waitFor();
  assert.equal(await option("Operations").count(), 0, "Root's board leaked into Loftline");
  await shot(page, "03-loftline-menu");
  await verifyScopedOrder("Board", "Releases");
  assert(
    await popup.evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      return [...menu.querySelectorAll('[role="option"]')].every((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
      });
    }),
    "The Space dropdown hides shortcuts even though there is room on screen",
  );
  await searchShortcut("relea", "Releases");
  await tabs.getByRole("button", { name: "Releases", exact: true, pressed: true }).waitFor();
  await loftline.click();
  await visitOrchestrator("search");
  await tabs.getByRole("button", { name: "Releases", exact: true, pressed: true }).waitFor();
  await page
    .getByRole("navigation", { name: "Board path" })
    .getByRole("button", { name: "Loftline", exact: true })
    .click();
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  await loftline.click();
  await option("New goal").click();
  const goal = page.getByRole("dialog", { name: "New goal", exact: true });
  await goal.getByRole("button", { name: "Cancel" }).click();
  await goal.waitFor({ state: "hidden" });
  await loftline.click();
  await option("Board").click();
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  const goalLayout = await verifyGoalSwitcher(page);
  await loftline.click();
  await option("Root").click();
  await page
    .getByRole("navigation", { name: "Board path" })
    .getByRole("button", { name: "Root", exact: true })
    .waitFor();
  assert.equal(
    await page.locator("[data-goal-switcher]").count(),
    0,
    "Goals stayed in the Root toolbar",
  );
  await projects.click();
  const native = page.locator('[data-slot="combobox-popup"]').filter({
    has: page.getByPlaceholder("Search projects..."),
  });
  await native.getByRole("option", { name: "All projects" }).waitFor();
  await shot(page, "04-project-menu");
  const projectLayout = await scopePickerLayout(native);
  assert.deepEqual(layout, projectLayout, "Space and Project picker geometry or selection differs");
  assert.deepEqual(
    goalLayout,
    projectLayout,
    "Goal and Project picker geometry or selection differs",
  );
  console.log(
    "Verified native Goal picker layout, Space isolation, search, selection, creation dialog and navigation.",
  );
  console.log(
    "Verified native Space picker layout, search, pins, scoped Orchestrator shortcuts, boards, goal creation and settings.",
  );
}

export async function verifyLongPickers(page: Page, spaceUrl: string) {
  const rpc = "**/api/echo/rpc";
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    for (let i = 1; i <= 80; i++) {
      body.result.spaces.push({
        ...body.result.spaces[0],
        id: "space_picker_" + i,
        name: "Sample " + i,
        position: 100 + i,
      });
      body.result.goals.push({
        ...body.result.goals[0],
        id: "goal_picker_" + i,
        title: "Milestone " + i,
        spaceId,
        status: i === 80 ? "achieved" : "paused",
        achievedAt: i === 80 ? body.result.goals[0].createdAt : null,
      });
    }
    await route.fulfill({ response, json: body });
  });
  try {
    await page.goto(spaceUrl);
    await page.locator("[data-space-switcher]").filter({ hasText: "Kestrel" }).click();
    const popup = page.locator("[data-space-scope-picker]");
    const search = popup.getByPlaceholder("Search spaces...");
    await popup.getByRole("option", { name: "Add space", exact: true }).waitFor();
    assert(
      (await popup.getByRole("option").count()) < 80,
      "The Space picker should virtualize long lists",
    );
    await search.press("ArrowUp");
    const highlighted = popup.locator('[role="option"][data-highlighted]');
    await highlighted.filter({ hasText: "Sample" }).waitFor();
    await page.waitForFunction(() => {
      const menu = document.querySelector("[data-space-scope-picker]");
      const last = menu?.querySelector('[role="option"][data-highlighted]');
      return (
        menu &&
        last &&
        last.getAttribute("aria-posinset") === last.getAttribute("aria-setsize") &&
        last.getBoundingClientRect().bottom <= menu.getBoundingClientRect().bottom
      );
    });
    await shot(page, "17-long-space-menu");
    await search.fill("Sample 78");
    await popup.getByRole("option", { name: "Sample 78", exact: true }).waitFor();
    await search.fill("");
    await popup.getByRole("option", { name: "Orchestrator", exact: true }).waitFor();
    await search.press("Escape");
    await popup.waitFor({ state: "hidden" });
    const goalTrigger = page.locator("[data-goal-switcher]");
    await goalTrigger.click();
    const goals = page.locator("[data-goal-scope-picker]");
    const field = goals.getByPlaceholder("Search goals...");
    await goals
      .getByRole("option", { name: /Milestone 1\s*Paused/ })
      .first()
      .waitFor();
    assert((await goals.getByRole("option").count()) < 80, "Virtualize long goal lists");
    await field.fill("Milestone 80");
    await goals.getByRole("option", { name: /Milestone 80\s*Achieved/ }).waitFor();
    await field.press("Enter");
    await page.waitForURL((url) => url.pathname.endsWith("/goals/goal_picker_80"));
    // The router can update the URL before committing the new goal. The
    // virtualized list reads the selected goal when the popup opens.
    await page.getByRole("heading", { name: "Milestone 80", level: 1, exact: true }).waitFor();
    await goals.waitFor({ state: "hidden" });
    await goalTrigger.click();
    const selected = goals.getByRole("option", { name: /Milestone 80/, selected: true });
    await selected.waitFor();
    await page.waitForFunction(() => {
      const popup = document.querySelector("[data-goal-scope-picker]");
      const row = popup?.querySelector('[aria-selected="true"]');
      return (
        popup &&
        row &&
        row.getBoundingClientRect().bottom <= popup.getBoundingClientRect().bottom + 1
      );
    });
    await shot(page, "18-long-goal-menu");
    await field.press("Escape");
  } finally {
    await page.unroute(rpc);
  }
}

export async function verifyScopePickerRows(
  { page }: DemoSession,
  { projects, spaces, picker }: WorkspaceControls,
): Promise<void> {
  await projects.click();
  const option = page.getByRole("option", { name: /EchoRendererTest/ }).first();
  await option.waitFor();
  assert.equal(
    await page.getByRole("option", { name: "demo", exact: true }).count(),
    0,
    "Demo storage root appeared as a project",
  );
  await shot(page, "06-projects");
  const projectLayout = await scopePickerLayout(page.locator('[data-slot="combobox-popup"]'), 3);
  await page.keyboard.press("Escape");
  await spaces.click();
  const spacePopup = page.locator("[data-space-scope-picker]");
  const loftline = spacePopup.getByRole("option", { name: "Loftline", exact: true });
  await loftline.hover();
  await shot(page, "06-space-row");
  assert.deepEqual(
    await scopePickerLayout(spacePopup, 3),
    projectLayout,
    "The first Space row should align with the first native Project row",
  );
  await loftline.locator('[title="Space settings for Loftline"]').click();
  await page.getByRole("button", { name: "Space scope: Loftline", exact: true }).waitFor();
  await picker.waitFor();
  await page
    .locator("#space-appearance")
    .getByRole("button", { name: "Choose a space icon", exact: true })
    .waitFor();
  await shot(page, "07-focus");
}

export async function verifyArrangeSpaces({ page, go }: DemoSession): Promise<void> {
  await go("/echo/orbit");
  await page.locator("[data-orbit-layout-trigger]").click();
  await page.locator("[data-orbit-layout-menu]").getByText("Arrange Spaces").click();
  const arrange = page.getByRole("dialog", { name: "Arrange Spaces" });
  await arrange.waitFor();
  await arrange.locator('button[aria-label^="Space scope:"]').click();
  const kestrel = page.getByRole("menuitemradio", { name: /Kestrel/ }).first();
  await kestrel.waitFor();
  assert(
    await kestrel.evaluate((row) => {
      const icon = row.querySelector("[data-space-icon]")?.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (!icon || !icon.width) return false;
      const range = document.createRange();
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent?.includes("Kestrel")) continue;
        range.selectNodeContents(walker.currentNode);
        const label = range.getBoundingClientRect();
        return (
          icon.right + 4 <= label.left &&
          label.right <= bounds.right &&
          Math.abs((icon.top + icon.bottom - label.top - label.bottom) / 2) <= 3
        );
      }
      return false;
    }),
    "The Space icon and label need a gap and a common center line",
  );
  await shot(page, "13-arrange");
  console.log("Verified Ask, Back to answer, restored draft, Escape, Arrange Spaces.");
}
