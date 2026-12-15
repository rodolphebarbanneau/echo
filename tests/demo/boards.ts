/** The standard Board: the seeded Root, its header and navigation, the Usage widget and a Space's first Board. */
import assert from "node:assert/strict";
import { verifyOrchestratorModelLabel } from "./orchestrator.ts";
import { verifyMinimizedComposer } from "./composer.ts";
import { shot, type DemoSession, type Page } from "./support.ts";

export async function verifySeededRootBoard({ page }: DemoSession): Promise<void> {
  await page.getByText("Kestrel", { exact: true }).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const spaces = page.locator("[data-app-sidebar] button[data-space-id]");
  for (const name of ["Loftline", "Northstar"]) {
    const avatar = spaces
      .and(page.getByTitle(name, { exact: true }))
      .locator('[data-space-icon="image"] img');
    await avatar.waitFor();
    await avatar.evaluate((image: HTMLImageElement) => image.decode());
  }
  assert.equal(await spaces.locator('[data-space-icon="monogram"]').count(), 2);
  const glyphs = spaces.locator('[data-space-icon="lucide"] svg');
  await glyphs.nth(1).waitFor();
  assert.equal(await glyphs.count(), 2);
  for (const name of ["In progress", "Landed", "Recent decisions", "Pull requests"]) {
    const tile = page.getByRole("article", { name, exact: true });
    const borders = await tile.evaluate((element) => {
      const header = element.querySelector(":scope > header")!;
      const content = header.nextElementSibling!;
      const body = Array.from(content.children).find((child) => child.getClientRects().length)!;
      return [
        getComputedStyle(header).borderBottomWidth,
        getComputedStyle(content).borderTopWidth,
        getComputedStyle(body).borderTopWidth,
      ];
    });
    assert.deepEqual(borders, ["0px", "0px", "0px"], name + " has a rule below its title");
  }
  await shot(page, "01-root");
}

export async function verifyBlankSpaceBoard(page: Page, base: string) {
  await page.goto(base + "/echo");
  await page.locator("[data-app-sidebar] [data-space-switcher]").click();
  await page.getByRole("option", { name: "Add space", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Space", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Blank workspace");
  await dialog.getByRole("button", { name: "Create Space", exact: true }).click();
  const setup = page.locator("[data-board-setup]");
  const blank = setup.getByRole("button", { name: "Start with blank canvas", exact: true });
  const standard = setup.getByRole("button", { name: "Create default board", exact: true });
  await blank.waitFor();
  await standard.waitFor();
  const spaceUrl = page.url();
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  assert(spaceId, "New Space should open on its own board setup");
  assert.equal(await page.locator("[data-board-tile]").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const button of [standard, blank]) {
    await button.click({ trial: true });
    const box = await button.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 390, "Board choice clipped on a phone");
  }
  await shot(page, "25-board-setup-phone");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Leaving setup undecided keeps the same choice available in Orbit.
  await page.goto(base + "/echo/orbit/spaces/" + spaceId + "?face=board");
  await page.locator("[data-orbit-board-face] [data-board-setup]").waitFor();
  await shot(page, "25-board-setup-orbit");
  await blank.click();
  const empty = page.getByText("This board is empty", { exact: true });
  await empty.waitFor();
  await page.getByRole("button", { name: "Browse widgets", exact: true }).waitFor();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto(spaceUrl);
  await empty.waitFor();
  assert.equal(await setup.count(), 0, "A saved blank canvas must not reopen setup");
  assert.equal(await page.locator("[data-board-tile]").count(), 0);
  await shot(page, "25-board-blank");

  await page.getByRole("button", { name: "Add a widget", exact: true }).click();
  const gallery = page.getByRole("dialog", { name: "Add a widget", exact: true });
  await gallery.getByLabel("Find a widget").fill("Brief");
  await gallery.getByRole("button", { name: "Add", exact: true }).click();
  const tiles = page.locator("[data-board-grid] [data-board-tile]");
  await tiles.first().waitFor();
  await page.reload();
  await tiles.first().waitFor();
  assert.deepEqual(
    await tiles.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
    ["Brief"],
  );
  console.log(
    "Verified first-board setup, Orbit blank canvas, persistence and adding a single widget.",
  );
}

export async function verifyUsageWidget(page: Page) {
  const tile = page.locator('[data-board-tile="bw_root_usage_and_limits"]');
  const link = tile.getByRole("link", { name: "View usage" });
  await link.scrollIntoViewIfNeeded();
  assert.doesNotMatch(
    await tile.innerText(),
    /fleet connected|hourly wakes|daily wakes|active spaces/i,
  );
  const origin = page.url();
  await link.click();
  await page.waitForURL((url) => url.pathname === "/usage");
  await page.locator('[data-app-modal] button[aria-label="Close"]').click();
  await page.waitForURL(origin);
  await link.waitFor();
  await page.locator('[data-board-tile="bw_root_brief"]').scrollIntoViewIfNeeded();
}

export async function verifyBoardHeader(page: Page, name: string, spaceId: string | null) {
  const path = page.getByRole("navigation", { name: "Board path" });
  const scope = path.getByRole("button", { name, exact: true });
  await scope.locator(spaceId ? "[data-space-icon]" : "svg.lucide-folder-root").waitFor();
  if (!spaceId) assert.equal((await scope.innerText()).trim(), "", "Root must be icon-only");
  const tabs = path.locator("[data-echo-board-tabs]");
  await tabs.getByText("Board", { exact: true }).waitFor();
  assert.equal(
    await path.getByText("/", { exact: true }).count(),
    0,
    "Board tabs are not path segments",
  );
  const identity = await (spaceId ? scope : scope.locator("svg.lucide-folder-root")).boundingBox();
  const row = await tabs.boundingBox();
  assert(
    identity && row && Math.abs(row.x - (identity.x + identity.width) - 16) <= 1,
    "Expected a 16px gap between the visible workspace and Board tabs",
  );
  if (!spaceId) {
    const operations = tabs.getByRole("button", { name: "Operations", exact: true });
    await operations.hover();
    assert(
      await tabs.evaluate((element) => {
        const active = element.querySelector('button[aria-pressed="true"]');
        const hovered = element.querySelector('button[aria-pressed="false"]:hover');
        if (!active || !hovered) return false;
        const selected = getComputedStyle(active);
        const highlight = getComputedStyle(hovered);
        const buttons = [...element.querySelectorAll("button")];
        return (
          selected.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          selected.backgroundColor === highlight.backgroundColor &&
          selected.color === highlight.color &&
          buttons.every((button, index) => {
            const box = button.getBoundingClientRect();
            const previous = buttons[index - 1]?.getBoundingClientRect();
            return (
              box.height === 28 && (!previous || Math.abs(box.left - previous.right - 4) <= 0.6)
            );
          })
        );
      }),
      "Board, Operations and the add control should align with even gaps and consistent hover styling",
    );
    const settings = page.getByRole("button", { name: /^Space settings for / });
    assert.equal(await settings.count(), 0, "Root has no Space settings");
    await operations.click();
    await tabs.getByRole("button", { name: "Operations", exact: true, pressed: true }).waitFor();
  }
  await scope.click();
  const boardPath = spaceId ? "/echo/spaces/" + spaceId : "/echo";
  await page.waitForURL((url) => url.pathname === boardPath);
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  const launcher = await verifyMinimizedComposer(page, "board");
  await launcher.click();
  const orchestrator = page.locator(
    `[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId ?? "all"}"]`,
  );
  await orchestrator.locator("[data-echo-orchestrator-chat]").waitFor();
  assert.equal(
    await orchestrator.locator("[data-board-orchestrator-open]").count(),
    0,
    "The full conversation should not repeat the compact launcher",
  );
  const conversation = orchestrator.getByRole("navigation", { name: "Orchestrator path" });
  const workspace = conversation.locator("[data-echo-workspace]");
  const switcher = conversation.locator('[aria-current="page"] [data-echo-orchestrator-switcher]');
  await switcher.locator("svg.lucide-chevron-down").waitFor();
  assert.equal(await switcher.getAttribute("aria-label"), "Switch Orchestrator");
  assert.equal(await workspace.locator("svg.lucide-chevron-down").count(), 0);
  assert.equal(await workspace.getAttribute("data-echo-workspace"), spaceId ?? "root");
  if (spaceId) await workspace.getByText(name, { exact: true }).waitFor();
  else assert.equal((await workspace.innerText()).trim(), "", "Root must stay icon-only");
  const current = conversation.locator('[aria-current="page"]');
  await current.getByText("Orchestrator", { exact: true }).waitFor();
  assert.equal(
    await current.locator("svg").count(),
    1,
    "Only the menu chevron belongs on the title",
  );
  await page.mouse.move(0, 0);
  if (!spaceId) {
    // At desktop width the native details panel opens once the chat bundle has mounted.
    const card = page.locator('[data-thread-details-panel="inline"] [data-thread-details-card]');
    await verifyOrchestratorModelLabel(card);
    await card.getByText("Choose what to show", { exact: true }).waitFor();
  }
  await shot(page, spaceId ? "10-space-orchestrator" : "01-root-orchestrator");
  for (const width of [1440, 390, 320]) {
    if (width !== 1440) await page.setViewportSize({ width, height: 844 });
    const spacing = await workspace.evaluate((button) => {
      const nav = button.closest("nav")!;
      const content = (
        button.querySelector(".lucide-folder-root") ?? button
      ).getBoundingClientRect();
      const slash = nav.querySelector('li[aria-hidden="true"]')!.getBoundingClientRect();
      const title = nav.querySelector('[aria-current="page"]')!.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      return {
        inset: content.left - nav.getBoundingClientRect().left,
        before: slash.left - content.right,
        after: title.left - slash.right,
        target: Math.min(target.width, target.height),
      };
    });
    assert(
      Math.abs(spacing.inset) <= 1 &&
        spacing.before > 0 &&
        Math.abs(spacing.before - spacing.after) <= 1,
      `${name} breadcrumb at ${width}px has uneven spacing: ${JSON.stringify(spacing)}`,
    );
    if (!spaceId) assert(spacing.target >= (width < 640 ? 32 : 28), "Root click target shrank");
  }
  const popup = page.locator("[data-orchestrator-scope-picker]");
  await switcher.click();
  await popup
    .getByRole("option")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator("svg.lucide-check")
    .waitFor();
  await shot(
    page,
    spaceId ? "10-compact-orchestrator-switcher" : "01-compact-orchestrator-switcher",
  );
  assert(
    await popup.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
    }),
    `${name} Orchestrator picker exceeds the phone viewport`,
  );
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await switcher.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.locator("[data-app-sidebar]");
  const brand = sidebar.getByRole("link", { name: "Echo", exact: true });
  const back = sidebar.getByRole("button", { name: "Go back", exact: true });
  const forward = sidebar.getByRole("button", { name: "Go forward", exact: true });
  await back.waitFor();
  await forward.waitFor();
  assert(await forward.isDisabled(), "Forward must start disabled on a fresh navigation");
  await back.click();
  await scope.waitFor();
  if (!spaceId) {
    // At 800px the desktop sidebar is clamped to its minimum width.
    await page.setViewportSize({ width: 800, height: 900 });
    await shot(page, "01-root-history");
  }
  const [sidebarBox, logo, previous, next] = await Promise.all(
    [sidebar, brand, back, forward].map((element) => element.boundingBox()),
  );
  assert(
    sidebarBox &&
      logo &&
      previous &&
      next &&
      previous.x >= logo.x + logo.width &&
      next.x >= previous.x + previous.width &&
      next.x + next.width <= sidebarBox.x + sidebarBox.width &&
      Math.abs(previous.y - next.y) <= 1 &&
      Math.abs(logo.y - previous.y) <= 1,
    "Back and Forward must fit beside the Echo wordmark on one line",
  );
  await forward.click();
  await workspace.waitFor();
  assert(await forward.isDisabled(), "Forward stayed enabled at the end of history");
  await workspace.click();
  await page.waitForURL((url) => url.pathname === boardPath);
  await scope.waitFor();
  const card = sidebar.locator('button[data-sidebar-row="orchestrator"]');
  const selected = card.and(page.locator('[aria-current="page"]'));
  const activity = card.locator('[data-echo-card-line="middle"]');
  await activity.filter({ hasText: /active goals?/ }).waitFor();
  assert(!(await activity.innerText()).includes(name), "The card duplicated the current scope");
  assert.equal(await selected.count(), 0, "Board selected the Orchestrator card");
  await card.click();
  await page.waitForURL((url) => url.pathname === boardPath + "/orchestrator");
  await orchestrator.locator("[data-echo-orchestrator-chat]").waitFor();
  await selected.waitFor();
  await back.click();
  await scope.waitFor();
  await selected.waitFor({ state: "detached" });
  if (!spaceId) {
    await page.setViewportSize({ width: 1440, height: 900 });
    return;
  }
  console.log(
    "Verified sidebar Back and Forward on Root and Space Boards at normal and minimum widths.",
  );

  // The startup route restores the last Space. Clicking Echo must bypass it.
  const rootBoard = async () => {
    await page.waitForURL((url) => url.pathname === "/echo" && !url.search);
    await path.locator('[data-echo-workspace="root"]').waitFor();
    await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  };
  const spaceSwitcher = sidebar.locator(`[data-space-switcher][aria-label*="${name}"]`);
  await spaceSwitcher.waitFor();
  assert.equal(await brand.getAttribute("href"), "/echo");
  await brand.click();
  await rootBoard();
  await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
  await page.goBack();
  await scope.waitFor();
  await spaceSwitcher.waitFor();
  await page.goForward();
  await rootBoard();
  await back.click();
  await scope.waitFor();
  await spaceSwitcher.waitFor();

  const toggle = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
  await toggle.click();
  await page.locator('[data-sidebar-control] [aria-pressed="false"]').waitFor();
  await shot(page, "10-collapsed-board");
  const trigger = await toggle.boundingBox();
  const label = await scope.getByText(name, { exact: true }).boundingBox();
  assert(
    trigger && label && label.width > 1 && trigger.x + trigger.width <= label.x,
    "The workspace name must stay visible beside the sidebar toggle",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "10-compact-board");
  assert(
    await path.evaluate((nav) => {
      const box = nav.getBoundingClientRect();
      const workspace = nav.querySelector("[data-echo-workspace]")!.getBoundingClientRect();
      const tabs = nav.querySelector("[data-echo-board-tabs]")!.getBoundingClientRect();
      const header = nav.closest("header")!;
      return (
        workspace.width > 0 &&
        workspace.left >= 0 &&
        workspace.right <= tabs.left &&
        tabs.width > 0 &&
        tabs.right <= box.right + 1 &&
        header.scrollWidth <= header.clientWidth + 1 &&
        [...header.querySelectorAll("button")].every((button) => {
          const rect = button.getBoundingClientRect();
          return !rect.width || nav.contains(button) || rect.left >= box.right;
        })
      );
    }),
    "Compact Board path overlaps the tabs or header controls",
  );
  await toggle.click();
  await spaceSwitcher.waitFor();
  await brand.click();
  await sidebar.waitFor({ state: "hidden" });
  await rootBoard();
  await page.goBack();
  await scope.waitFor();
  console.log(
    "Verified Echo opens the Root board from a Space, closes the mobile sidebar and preserves history.",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Space settings for " + name, exact: true }).click();
  await page.locator(`[data-space-settings-id="${spaceId}"]`).waitFor();
  await page.getByRole("button", { name: "Space scope: " + name, exact: true }).waitFor();
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await scope.waitFor();
  await toggle.click();
  await page.locator('[data-sidebar-control] [aria-pressed="true"]').waitFor();
}
