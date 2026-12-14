/** Editing a Board's layout: moving, resizing, gaps, stacks and rows of mixed widths, on every screen size. */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { verifyMinimizedComposer } from "./composer.ts";
import { shot, type Locator, type Page } from "./support.ts";

export async function verifyBoardLayoutCapability(page: Page, base: string) {
  const rpc = "**/api/echo/rpc";
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.hello") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    assert(body.result.capabilities.includes("boards.layout.rows"));
    body.result.capabilities = body.result.capabilities.filter(
      (name: string) => name !== "boards.layout.rows",
    );
    await route.fulfill({ response, json: body });
  });
  try {
    await page.goto(base + "/echo");
    await page.locator("[data-board-grid]").waitFor();
    await page.getByRole("button", { name: "Edit the board" }).click();
    await page
      .getByText(/Update or restart the Echo Master/)
      .first()
      .waitFor();
    assert.equal(await page.locator("[data-board-layout-toolbar], [data-board-drag]").count(), 0);
    await page.goto(base + "/settings/widgets");
    const width = page.locator('[aria-label="Widget width for Brief"]');
    await width.waitFor();
    assert.equal(
      await width.getAttribute("role"),
      null,
      "Widths must be read-only on an older Master",
    );
  } finally {
    await page.unroute(rpc);
  }
}

async function verifyBoardTouch(page: Page, tile: Locator) {
  const session = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 0 }],
    });
  try {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const box = await tile.boundingBox();
    assert(box && box.height >= 144);
    const x = box.x + box.width / 2;
    const y = box.y + 120;
    const move = page.locator("[data-board-move]");
    await touch("touchStart", x, y);
    for (let i = 1; i <= 8; i++) await touch("touchMove", x, y - i * 10);
    // Let the scroll settle before lifting the finger to avoid a momentum fling.
    await delay(150);
    await touch("touchEnd");
    const after = await tile.boundingBox();
    assert(after && after.y < box.y - 20, "Swiping the widget body should scroll the board");
    assert.equal(await move.count(), 0, "A swipe should not select a widget");
    await tile.evaluate((element) => element.scrollIntoView({ block: "start" }));
    const start = await tile.boundingBox();
    assert(start);
    await touch("touchStart", x, start.y + 90);
    await touch("touchEnd");
    await move.waitFor();
  } finally {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await session.detach();
  }
}

/**
 * The Board editor's controls on the Root Board. Locators are resolved each time they are used,
 * so one set serves every phase of the layout walkthrough.
 */
export type BoardEditor = ReturnType<typeof locateBoardEditor>;

export function locateBoardEditor(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const grid = page.locator("[data-board-grid]");
  const selector = '[data-board-grid] > article[data-board-tile="bw_root_brief"]';
  const brief = page.locator(selector);
  const at = (column: number, width: number) =>
    page
      .locator(`${selector}[data-row="0"][data-column="${column}"][data-width="${width}"]`)
      .waitFor();
  const save = async (edit: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/echo/rpc") &&
          response.request().method() === "POST" &&
          response.request().postDataJSON().method === "echo.boards.setLayout",
      ),
      edit(),
    ]);
    const saved = await response.json();
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
  };
  const startDrag = async (handle: Locator, columns: number, dy = 0) => {
    await handle.hover();
    const box = await handle.boundingBox();
    const board = await grid.boundingBox();
    assert(box && board);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (columns * board.width) / 12, y + dy, { steps: 8 });
  };
  const layoutOptions = button("Layout options");
  const layoutItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const layoutCommand = async (name: string) => {
    await layoutOptions.click();
    await save(() => layoutItem(name).click());
  };
  const widthSelect = page.getByRole("combobox", { name: "Set widget width" });
  const widthOption = (columns: number) =>
    page.getByRole("option", {
      name: Math.round((columns / 12) * 100) + "% " + columns + " columns",
      exact: true,
    });
  const setWidth = async (columns: number) => {
    await widthSelect.click();
    await save(() => widthOption(columns).click());
  };
  const heightSelect = page.getByRole("button", { name: /^Set widget height,/ });
  const customHeight = page.getByLabel("Custom height in rows");
  const setHeight = async (rows: number) => {
    await heightSelect.click();
    if (!rows) {
      await save(() => button("Fit content").click());
      return;
    }
    await customHeight.fill(String(rows));
    await save(() => button("Apply").click());
  };
  const checkSizeControls = async (expected: string[]) => {
    const toolbar = page.locator("[data-board-layout-toolbar]");
    await toolbar
      .locator("[data-board-height-value]")
      .filter({ hasText: expected.at(-1)! })
      .waitFor();
    const values = await toolbar.evaluate((root) => {
      const bounds = root.getBoundingClientRect();
      return [
        ...root.querySelectorAll<HTMLElement>(
          '[data-slot="select-value"], [data-board-height-value]',
        ),
      ].map((value) => {
        const trigger = value.closest("button")!;
        const box = trigger.getBoundingClientRect();
        return {
          text: value.innerText.trim(),
          fits:
            value.scrollWidth <= value.clientWidth &&
            trigger.scrollWidth <= trigger.clientWidth &&
            box.left >= bounds.left &&
            box.right <= bounds.right,
        };
      });
    });
    assert.deepEqual(
      values,
      expected.map((text) => ({ text, fits: true })),
      "The toolbar must show each complete size and unit",
    );
  };
  const grip = brief.locator("[data-board-drag]");
  const second = grid.locator(':scope > article[aria-label="By space"]');
  const columnBackdrop = grid.locator(":scope > .grid.grid-cols-12");
  const indicator = grid.locator("[data-board-drop-target]");
  const dragLabel = page.locator("[data-drag-overlay-widget]");
  const progress = grid.locator('article[aria-label="In progress"]');
  const landed = grid.locator('article[aria-label="Landed"]');
  const landedGrip = landed.locator("[data-board-drag]");
  const stackTarget = grid.locator("[data-board-stack-target]");
  return {
    button,
    grid,
    selector,
    brief,
    at,
    save,
    startDrag,
    layoutOptions,
    layoutItem,
    layoutCommand,
    widthSelect,
    widthOption,
    setWidth,
    heightSelect,
    customHeight,
    setHeight,
    checkSizeControls,
    grip,
    second,
    columnBackdrop,
    indicator,
    dragLabel,
    progress,
    landed,
    landedGrip,
    stackTarget,
  };
}

export async function verifyBoardMovesAndHistory(
  page: Page,
  base: string,
  {
    button,
    grid,
    selector,
    brief,
    at,
    save,
    startDrag,
    heightSelect,
    customHeight,
    setHeight,
    checkSizeControls,
    grip,
    second,
    columnBackdrop,
    indicator,
    dragLabel,
  }: BoardEditor,
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(base + "/echo");
  await at(0, 12);
  await button("Edit the board").click();
  await page.locator('[data-board-layout-toolbar] [data-slot="settings-group"]').waitFor();
  const from = await grip.boundingBox();
  const to = await second.boundingBox();
  assert(from && to);
  assert.equal(await columnBackdrop.count(), 0, "Keep empty space clear in the board editor");
  await startDrag(grip, 0, to.y + 24 - (from.y + from.height / 2));
  await indicator.waitFor();
  const dragBox = await dragLabel.boundingBox();
  assert(
    dragBox && dragBox.height < 50 && dragBox.width <= 256,
    "The preview must leave its destination visible",
  );
  await page.mouse.move(30, 180);
  await dragLabel.filter({ hasText: "Release to cancel" }).waitFor();
  await indicator.waitFor({ state: "hidden" });
  await page.mouse.up();
  await dragLabel.waitFor({ state: "detached" });
  assert(
    await button("Undo layout change").isDisabled(),
    "Releasing over the sidebar must cancel the move",
  );
  await at(0, 12);
  await startDrag(grip, 0, to.y + 24 - (from.y + from.height / 2));
  await indicator.waitFor();
  assert.equal(await columnBackdrop.count(), 0, "Only highlight the drop destination while moving");
  const marker = await indicator.boundingBox();
  const duringDrag = await second.boundingBox();
  assert(
    marker && duringDrag && Math.abs(marker.y - to.y) < 1 && Math.abs(duringDrag.y - to.y) < 1,
    "The drop target must stay under the pointer",
  );
  await save(() => page.mouse.up());
  await page.locator(selector + '[data-row="1"]').waitFor();
  assert.equal(await second.getAttribute("data-row"), "0", "Drop exchanges unequal-height rows");
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  await page.locator(selector + ":focus").waitFor();
  await save(() => page.keyboard.press("Control+Shift+z"));
  await page.locator(selector + '[data-row="1"]').waitFor();
  await save(() => page.keyboard.press("Control+z"));
  await at(0, 12);
  await brief.click();
  await checkSizeControls(["100%", "Fit content"]);
  await heightSelect.click();
  for (const draft of ["2", "25", "4.5"]) {
    await customHeight.fill(draft);
    assert.equal(await customHeight.getAttribute("aria-invalid"), "true");
    assert(await button("Apply").isDisabled());
  }
  await customHeight.fill("");
  assert(await button("Apply").isDisabled());
  await customHeight.fill("5");
  await page.keyboard.press("Escape");
  await customHeight.waitFor({ state: "hidden" });
  assert.equal(await brief.getAttribute("data-height"), "0", "Cancel keeps automatic sizing");
  await heightSelect.click();
  await save(() => button("Compact 3 rows").click());
  await checkSizeControls(["100%", "3 rows"]);
  await heightSelect.click();
  assert(await button("Decrease height").isDisabled());
  await save(() => button("Fit content").click());
  await setHeight(24);
  await checkSizeControls(["100%", "24 rows"]);
  await heightSelect.click();
  assert(await button("Increase height").isDisabled());
  await page.keyboard.press("Escape");
  await customHeight.waitFor({ state: "hidden" });
  await shot(page, "19-board-full-width");
  const viewport = page.viewportSize()!;
  const margin = viewport.width - (await grid.evaluate((node) => node.clientWidth));
  for (const width of [720, 719, 600]) {
    await page.setViewportSize({ width: width + margin, height: viewport.height });
    await checkSizeControls(["100%", "24 rows"]);
  }
  await page.setViewportSize(viewport);
  await save(() => button("Undo layout change").click());
  await checkSizeControls(["100%", "Fit content"]);
  await save(() => brief.press("Shift+ArrowLeft"));
  await at(0, 11);
  await checkSizeControls(["92%", "Fit content"]);
  await brief.press("ArrowRight");
  await at(0, 11);
  // A rejected edit must preserve the previous successful edit and its history.
  const rpc = "**/api/echo/rpc";
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.boards.setLayout") return route.continue();
    await route.fulfill({
      status: 409,
      json: { ok: false, error: { code: "conflict", reason: "Test layout conflict" } },
    });
  });
  try {
    await brief.press("Shift+ArrowLeft");
    await page.getByText("Could not save board layout", { exact: true }).first().waitFor();
    await at(0, 11);
    assert(await button("Undo layout change").isEnabled());
  } finally {
    await page.unroute(rpc);
  }
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  await save(() => button("Redo layout change").click());
  await at(0, 11);
}

/** Returns the Brief's manual height in rows, which the saved layout must keep. */
export async function verifyBoardResizeAndGaps(
  page: Page,
  {
    button,
    grid,
    selector,
    brief,
    at,
    save,
    startDrag,
    layoutOptions,
    layoutItem,
    layoutCommand,
    setHeight,
    grip,
    second,
    indicator,
    progress,
    landed,
    landedGrip,
  }: BoardEditor,
) {
  await startDrag(brief.locator('[data-board-resize="right"]'), -2, 80);
  await save(() => page.mouse.up());
  await at(0, 9);
  const height = Number(await brief.getAttribute("data-height"));
  assert(height >= 3 && height <= 24, "Corner resize should set an explicit row span");
  const dragOverSecond = async () => {
    await grip.hover();
    const source = await grip.boundingBox();
    const destination = await second.boundingBox();
    assert(source && destination);
    await startDrag(grip, 0, destination.y + 24 - (source.y + source.height / 2));
    await indicator.waitFor();
  };
  await dragOverSecond();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await at(0, 9);
  await dragOverSecond();
  await save(() => page.mouse.up());
  await page.locator(selector + '[data-row="1"][data-column="0"][data-width="9"]').waitFor();
  assert.equal(await second.getAttribute("data-row"), "0");
  await save(() => button("Undo layout change").click());
  await at(0, 9);
  assert.equal(
    await grid.locator('[data-board-resize="left"], [data-board-resize] svg').count(),
    0,
  );
  const checkSplit = async (left: number) => {
    assert.equal(await progress.getAttribute("data-width"), String(left));
    assert.equal(await landed.getAttribute("data-column"), String(left));
    assert.equal(await landed.getAttribute("data-width"), "6");
    assert.equal(await landed.getAttribute("data-row"), await progress.getAttribute("data-row"));
  };
  await checkSplit(6);
  await progress.evaluate((tile) => tile.scrollIntoView({ block: "center" }));
  await startDrag(progress.locator('[data-board-resize="width"]'), 1, 60);
  await save(() => page.mouse.up());
  assert.equal(await progress.getAttribute("data-width"), "7");
  assert.equal(await progress.getAttribute("data-height"), "0");
  assert.equal(await landed.getAttribute("data-width"), "6");
  assert.equal(await landed.getAttribute("data-column"), "0");
  assert.equal(await landed.getAttribute("data-row"), "3");
  await save(() => button("Undo layout change").click());
  await checkSplit(6);
  await startDrag(progress.locator('[data-board-resize="width"]'), -1);
  await save(() => page.mouse.up());
  await checkSplit(5);
  await save(() => button("Undo layout change").click());
  await checkSplit(6);
  await landed.evaluate((tile) => tile.scrollIntoView({ block: "center" }));
  const gripBox = await landedGrip.boundingBox();
  const sharedRow = await progress.boundingBox();
  assert(gripBox && sharedRow);
  const gapY = sharedRow.y - 10;
  await startDrag(landedGrip, 0, gapY - gripBox.y - gripBox.height / 2);
  await indicator.waitFor();
  const line = await indicator.boundingBox();
  assert(
    line && line.height <= 3 && Math.abs(line.y + line.height / 2 - gapY) < 1,
    "Dropping between rows should show a single insertion line in that gap",
  );
  await save(() => page.mouse.up());
  assert.equal(await landed.getAttribute("data-column"), "0");
  assert.equal(await landed.getAttribute("data-row"), "2");
  assert.equal(await progress.getAttribute("data-row"), "3");
  await save(() => button("Undo layout change").click());
  await checkSplit(6);
  await brief.click();
  await layoutOptions.click();
  await layoutItem("Reset layout").waitFor();
  assert.equal(await layoutItem("Add gap above row").count(), 0, "Do not offer a leading gap");
  await page.keyboard.press("Escape");
  await second.click();
  await layoutCommand("Add gap above row");
  assert.equal(await second.getAttribute("data-row"), "2");
  const firstRow = await brief.boundingBox();
  const secondRow = await second.boundingBox();
  assert(
    firstRow && secondRow && Math.abs(secondRow.y - firstRow.y - firstRow.height - 40) < 1,
    "One extra space should give a 40px editing gap",
  );
  await layoutOptions.click();
  await layoutItem("Remove gap above row").waitFor();
  const layoutMenu = page.getByRole("menu").filter({ has: layoutItem("Pack rows") });
  const layoutRows = await layoutMenu.getByRole("menuitem").evaluateAll((rows) =>
    rows.map((row) => {
      const icon = row.querySelector("svg")!.getBoundingClientRect();
      const label = row.querySelector<HTMLElement>('[data-slot="menu-item-label"]')!;
      const text = label.getBoundingClientRect();
      return {
        height: row.clientHeight,
        labelStart: text.left,
        centered: Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2) <= 1,
        fits: label.scrollWidth <= label.clientWidth,
      };
    }),
  );
  assert.equal(layoutRows.length, 3);
  assert(
    layoutRows.every(
      (row) =>
        row.centered &&
        row.fits &&
        row.height === layoutRows[0]!.height &&
        row.labelStart === layoutRows[0]!.labelStart,
    ),
    "Layout commands should have aligned icons and complete, single-line labels",
  );
  await shot(page, "19-board-layout-options");
  await save(() => layoutItem("Remove gap above row").click());
  assert.equal(await second.getAttribute("data-row"), "1");
  await at(0, 9);
  await brief.click();
  await setHeight(0);
  await page.locator(selector + '[data-height="0"]').waitFor();
  await save(() => button("Undo layout change").click());
  await shot(page, "19-board-layout");
  await button("Hide Brief from board").click();
  await brief.waitFor({ state: "detached" });
  await page.getByRole("button", { name: /Brief.*Restore/ }).click();
  await page.locator(selector + ":focus").waitFor();
  await at(0, 9);
  assert.equal(
    Number(await brief.getAttribute("data-height")),
    height,
    "Restore retains manual size",
  );
  await button("Done").click();
  await page.reload();
  return height;
}

export async function verifyBoardLayoutOnPhone(
  page: Page,
  {
    button,
    grid,
    selector,
    brief,
    at,
    save,
    startDrag,
    layoutOptions,
    checkSizeControls,
  }: BoardEditor,
  height: number,
): Promise<void> {
  const checkDesktop = async () => {
    await at(0, 9);
    assert.equal(Number(await brief.getAttribute("data-height")), height);
    const board = await grid.boundingBox();
    const box = await brief.boundingBox();
    assert(board && box && Math.abs(box.x - board.x) < 1, "Rows must start at the board edge");
  };
  await checkDesktop();
  await page.setViewportSize({ width: 390, height: 844 });
  await at(0, 12);
  await page.waitForFunction(() => {
    const grid = document.querySelector("[data-board-grid]");
    if (!grid) return false;
    const board = grid.getBoundingClientRect();
    const tiles = Array.from(grid.querySelectorAll(":scope > article[data-board-tile]"));
    let bottom = board.top;
    return (
      tiles.length > 1 &&
      tiles.every((tile) => {
        const box = tile.getBoundingClientRect();
        const fits =
          Math.abs(box.width - board.width) <= 1 &&
          box.top >= bottom - 1 &&
          box.left >= -1 &&
          box.right <= window.innerWidth + 1;
        bottom = box.bottom;
        return fits;
      })
    );
  });
  await shot(page, "20-board-layout-phone");
  await button("Edit the board").click();
  await verifyBoardTouch(page, brief);
  const phoneStart = await brief.boundingBox();
  await startDrag(brief.locator('[data-board-resize="right"]'), 0, 48);
  await save(() => page.mouse.up());
  const phoneEnd = await brief.boundingBox();
  assert(
    phoneStart &&
      phoneEnd &&
      Math.abs(phoneStart.y - phoneEnd.y) < 1 &&
      phoneEnd.height === phoneStart.height + 48,
    "First phone resize must not move the grid",
  );
  await save(() => button("Undo layout change").click());
  await brief.click();
  await save(() => brief.press("ArrowDown"));
  await page.locator(selector + '[data-row="1"]').waitFor();
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  await page.waitForFunction(() => {
    const tile = document.querySelector('[data-board-tile="bw_root_brief"]');
    const toolbar = document.querySelector("[data-board-layout-toolbar]");
    return (
      tile && toolbar && tile.getBoundingClientRect().top >= toolbar.getBoundingClientRect().bottom
    );
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await brief.focus();
  await button("Move Brief").click();
  await save(() => page.getByRole("menuitem", { name: "Move down", exact: true }).click());
  await page.locator(selector + '[data-row="1"]').waitFor();
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  assert.equal(
    await layoutOptions.count(),
    0,
    "A phone should not reset a hidden desktop arrangement",
  );
  await checkSizeControls([height + " rows"]);
  const rename = page.locator("[data-board-rename-input]");
  assert(
    await rename.evaluate((element) => {
      const tabs = element.closest("[data-echo-board-tabs]")?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return tabs && box.width >= 60 && box.left >= tabs.left - 1 && box.right <= tabs.right + 1;
    }),
    "The board name should fit beside phone edit controls",
  );
  await button("Board tools").click();
  await page.getByRole("menuitem", { name: "Add a widget" }).waitFor();
  await page.keyboard.press("Escape");
  await button("Done").waitFor();
  await shot(page, "20-board-edit-phone");
  assert(
    await page.evaluate(() => {
      const controls = document.querySelectorAll(
        '[aria-label="Board layout"] button, [data-board-grid] article',
      );
      return [...controls].every((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= innerWidth + 1;
      });
    }),
    "The editor should fit a small phone",
  );
  await button("Done").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkDesktop();
}

export async function verifyBoardLayoutAcrossSurfaces(
  page: Page,
  base: string,
  {
    button,
    selector,
    brief,
    at,
    save,
    startDrag,
    layoutCommand,
    widthOption,
    setWidth,
    second,
  }: BoardEditor,
  height: number,
): Promise<void> {
  await page.goto(base + "/echo/orbit");
  await page.locator("[data-orbit-layout-trigger]").waitFor();
  await page.keyboard.press("w");
  await page.locator("[data-orbit-board-face] " + selector).waitFor();
  await at(0, 9);
  await verifyMinimizedComposer(page, "orbit");
  await button("Edit the board").click();
  await button("Add a widget").click();
  const gallery = page.getByRole("dialog", { name: "Add a widget" });
  await gallery.waitFor();
  await page.keyboard.press("Escape");
  await gallery.waitFor({ state: "hidden" });
  await button("Done").waitFor();
  await brief.click();
  await setWidth(8);
  await at(0, 8);
  assert.equal(
    await page.locator("[data-echo-board-composer]").count(),
    0,
    "Edit mode should leave the canvas clear",
  );
  assert.equal(
    await page.locator("[data-orbit-footer-chrome]").count(),
    0,
    "Orbit utilities must not cover resize handles",
  );
  await shot(page, "21-orbit-board-layout");
  await save(() => button("Undo layout change").click());
  await at(0, 9);
  await button("Done").click();
  await page.locator("[data-orbit-footer-chrome]").waitFor();
  await page.goto(base + "/settings/widgets");
  const libraryWidth = page.locator('[aria-label="Widget width for Brief"]');
  await libraryWidth.filter({ hasText: "75%" }).click();
  const eight = widthOption(8);
  await eight.waitFor();
  await shot(page, "22-board-library-width");
  await save(() => eight.click());
  await libraryWidth.filter({ hasText: "67%" }).waitFor();
  await page.goto(base + "/echo");
  await at(0, 8);
  assert.equal(
    Number(await brief.getAttribute("data-height")),
    height,
    "Library width must preserve height",
  );
  await button("Edit the board").click();
  await second.click();
  await layoutCommand("Add gap above row");
  assert.equal(await second.getAttribute("data-row"), "2");
  await button("Done").click();
  await page.setViewportSize({ width: 1050, height: 900 });
  await at(0, 12);
  assert.equal(await second.getAttribute("data-row"), "1", "Tablet layout collapses section gaps");
  await page.setViewportSize({ width: 1440, height: 900 });
  await at(0, 8);
  assert.equal(await second.getAttribute("data-row"), "2", "Desktop keeps the saved section gap");
  await button("Edit the board").click();
  await layoutCommand("Pack rows");
  assert.equal(await second.getAttribute("data-row"), "1");
  await at(0, 8);
  await save(() => button("Undo layout change").click());
  assert.equal(await second.getAttribute("data-row"), "2");
  await layoutCommand("Reset layout");
  await at(0, 12);
  await page.setViewportSize({ width: 1050, height: 900 });
  await startDrag(brief.locator('[data-board-resize="right"]'), -9);
  await save(() => page.mouse.up());
  await at(0, 3);
  const quarter = await brief.boundingBox();
  await setWidth(4);
  await at(0, 4);
  const third = await brief.boundingBox();
  assert(
    quarter && third && third.width > quarter.width + 40,
    "Tablet editing must use the same columns as the width control",
  );
  await layoutCommand("Reset layout");
  await at(0, 12);
  await page.setViewportSize({ width: 1440, height: 900 });
}

export async function verifyBoardStacks(
  page: Page,
  {
    button,
    grid,
    brief,
    at,
    save,
    startDrag,
    layoutCommand,
    second,
    progress,
    landed,
    landedGrip,
    stackTarget,
  }: BoardEditor,
): Promise<void> {
  // Place a tall Brief beside In progress, then drop Landed into the unused
  // space under In progress without changing the tall card's height.
  await save(() => second.press("ArrowUp"));
  await brief.evaluate((tile) => tile.scrollIntoView({ block: "center" }));
  await startDrag(brief.locator('[data-board-resize="right"]'), -6, 96);
  await save(() => page.mouse.up());
  await save(() => progress.press("ArrowUp"));
  await brief.evaluate((tile) => tile.scrollIntoView({ block: "center" }));
  await landedGrip.hover();
  const tall = await brief.boundingBox();
  const short = await progress.boundingBox();
  const drag = await landedGrip.boundingBox();
  assert(
    tall &&
      short &&
      drag &&
      Math.abs(tall.y - short.y) < 1 &&
      short.x > tall.x &&
      tall.height > short.height + 80,
    "Tall and short cards should share a row",
  );
  await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
  await page.mouse.down();
  await page.mouse.move(short.x + short.width / 2, short.y + short.height + 48, { steps: 8 });
  await stackTarget.waitFor();
  const preview = await stackTarget.boundingBox();
  assert(
    preview &&
      preview.x >= short.x - 1 &&
      preview.x + preview.width <= short.x + short.width + 1 &&
      preview.y > short.y + short.height - 1,
    "Stack preview belongs only to the shorter column",
  );
  await shot(page, "23-board-stack-target");
  await save(() => page.mouse.up());

  const checkStack = async (left: number) => {
    await grid.locator('[data-board-stack] article[aria-label="Landed"][data-stack="1"]').waitFor();
    assert.equal(await progress.getAttribute("data-stack"), "0");
    for (const tile of [progress, landed]) {
      assert.equal(await tile.getAttribute("data-row"), "1");
      assert.equal(await tile.getAttribute("data-column"), String(left));
      assert.equal(await tile.getAttribute("data-width"), "6");
    }
    const side = await brief.boundingBox();
    const upper = await progress.boundingBox();
    const lower = await landed.boundingBox();
    assert(
      side &&
        upper &&
        lower &&
        side.height === tall.height &&
        upper.x > side.x + side.width &&
        Math.abs(side.y - upper.y) < 1 &&
        Math.abs(upper.x - lower.x) < 1 &&
        Math.abs(upper.width - lower.width) < 1 &&
        lower.y > upper.y + upper.height &&
        lower.y + lower.height <= side.y + side.height + 1,
      "Both widgets must fit alongside Brief",
    );
  };
  await checkStack(6);
  await save(() => button("Undo layout change").click());
  assert.equal(await landed.getAttribute("data-row"), "2");
  await save(() => button("Redo layout change").click());
  await checkStack(6);
  await save(() => brief.press("Shift+ArrowLeft"));
  await checkStack(5);
  await shot(page, "23-board-stacked-widgets");
  await save(() => landed.press("ArrowUp"));
  await grid.locator('[data-board-stack] article[aria-label="Landed"][data-stack="0"]').waitFor();
  await save(() => landed.press("ArrowDown"));
  await checkStack(5);
  await save(() => button("Move Landed to its own row").click());
  await grid.locator("[data-board-stack]").waitFor({ state: "detached" });
  assert.equal(await landed.getAttribute("data-row"), "2");
  await save(() => button("Undo layout change").click());
  await checkStack(5);
  await button("Done").click();
  await page.reload();
  await checkStack(5);
  await page.setViewportSize({ width: 390, height: 844 });
  await grid.locator('article[aria-label="Landed"][data-row="3"][data-width="12"]').waitFor();
  const phoneCards = await Promise.all([brief, progress, landed].map((tile) => tile.boundingBox()));
  const phoneGrid = await grid.boundingBox();
  assert(
    phoneGrid &&
      phoneCards.every(
        (box, i) =>
          box &&
          Math.abs(box.width - phoneGrid.width) < 1 &&
          (!i || box.y > phoneCards[i - 1]!.y + phoneCards[i - 1]!.height),
      ),
    "Phone layout should flatten the stack in reading order",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkStack(5);
  await button("Edit the board").click();
  await layoutCommand("Reset layout");
  await save(() => brief.press("ArrowUp"));
  await layoutCommand("Reset layout");
  await button("Done").click();
  await page.reload();
  await at(0, 12);
}

export async function verifyBoardMixedRows(
  page: Page,
  {
    button,
    grid,
    brief,
    at,
    save,
    startDrag,
    layoutCommand,
    widthSelect,
    widthOption,
    setWidth,
    setHeight,
    checkSizeControls,
    second,
    dragLabel,
    progress,
    landed,
    stackTarget,
  }: BoardEditor,
): Promise<void> {
  // Stack into a partially filled row. The destination is wider than the
  // dragged widget, with two unoccupied columns at the right edge.
  await button("Edit the board").click();
  await startDrag(brief.locator('[data-board-resize="right"]'), -9, 288);
  await save(() => page.mouse.up());
  await at(0, 3);
  await startDrag(second.locator('[data-board-resize="right"]'), -5);
  await save(() => page.mouse.up());
  await save(() => second.press("ArrowUp"));
  const bySpace = grid.locator('article[aria-label="By space"]');
  await bySpace.and(grid.locator('[data-row="0"][data-column="3"][data-width="7"]')).waitFor();
  const source = progress.locator("[data-board-drag]");
  await source.hover();
  const destination = await bySpace.boundingBox();
  const handle = await source.boundingBox();
  assert(destination && handle);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    destination.x + destination.width / 2,
    destination.y + destination.height + 30,
    { steps: 8 },
  );
  await stackTarget.waitFor();
  await dragLabel.filter({ hasText: "Stack below" }).waitFor();
  await save(() => page.mouse.up());
  const stacked = progress.and(
    grid.locator('[data-row="0"][data-column="3"][data-width="7"][data-stack="1"]'),
  );
  await stacked.waitFor();
  await shot(page, "23-board-partial-stack");
  await button("Done").click();
  await page.reload();
  await stacked.waitFor();
  await at(0, 3);
  assert.equal(
    await landed.getAttribute("data-column"),
    "0",
    "The source row closes up after stacking",
  );
  await button("Edit the board").click();
  await landed.press("Enter");
  const below = page.getByRole("menuitem", { name: "Stack below", exact: true });
  await below.waitFor();
  await page.keyboard.press("Escape");
  await landed.and(grid.locator("article:focus")).waitFor();
  await page.keyboard.press("Enter");
  await below.hover();
  const destinationItem = page.getByRole("menuitem", { name: /In progress.*Row 1/ });
  await destinationItem.waitFor();
  await shot(page, "24-board-move-menu");
  await save(() => destinationItem.click());
  await landed.and(grid.locator('[data-stack="2"][data-width="7"]')).waitFor();
  await widthSelect.click();
  await page.getByText("Move left for wider sizes", { exact: true }).waitFor();
  assert.equal(await widthOption(12).count(), 0, "Sizes beyond the right edge are unavailable");
  await save(() => widthOption(8).click());
  assert.equal(await landed.getAttribute("data-width"), "8");
  assert.equal(await progress.getAttribute("data-width"), "7");
  assert.equal(await bySpace.getAttribute("data-width"), "7");
  await setHeight(5);
  await checkSizeControls(["67%", "5 rows"]);
  assert.equal(await landed.getAttribute("data-height"), "5");
  assert.equal(await progress.getAttribute("data-height"), "0");
  await shot(page, "24-board-move-result");
  // Two cards above one wider card, all next to the tall Brief.
  await save(() => landed.press("ArrowUp"));
  await save(() => landed.press("ArrowUp"));
  await setWidth(3);
  await page.setViewportSize({ width: 1600, height: 1100 });
  await landed.evaluate((tile) => tile.scrollIntoView({ block: "start" }));
  const top = await landed.boundingBox();
  const peer = await source.boundingBox();
  assert(top && peer);
  await page.mouse.move(peer.x + peer.width / 2, peer.y + peer.height / 2);
  await page.mouse.down();
  await page.mouse.move(top.x + top.width + 80, top.y + top.height / 2, { steps: 10 });
  const beside = grid.locator("[data-board-beside-target]");
  await beside.waitFor();
  await dragLabel.filter({ hasText: "Place beside" }).waitFor();
  const slot = await beside.boundingBox();
  await save(() => page.mouse.up());
  const checkMixed = async () => {
    await progress.and(grid.locator('[data-beside][data-column="6"][data-width="6"]')).waitFor();
    const [left, right, wide] = await Promise.all(
      [landed, progress, bySpace].map((tile) => tile.boundingBox()),
    );
    assert(
      left &&
        right &&
        wide &&
        Math.abs(left.y - right.y) < 1 &&
        right.x > left.x + left.width &&
        Math.abs(wide.x - left.x) < 1 &&
        wide.width > right.width &&
        wide.y > left.y + left.height,
      "The upper cards should sit side by side above the independently sized lower card",
    );
    return right;
  };
  const dropped = await checkMixed();
  assert(
    slot && Math.abs(slot.x - dropped.x) < 1 && Math.abs(slot.width - dropped.width) < 1,
    "The drop preview must match the saved slot",
  );
  await save(() => button("Undo layout change").click());
  await progress.and(grid.locator('[data-stack="2"][data-width="7"]')).waitFor();
  await save(() => button("Redo layout change").click());
  await checkMixed();
  await save(() => button("Undo layout change").click());
  await progress.press("Enter");
  await page.getByRole("menuitem", { name: "Place beside", exact: true }).hover();
  await save(() => page.getByRole("menuitem", { name: /Landed.*Row 1/ }).click());
  await checkMixed();
  await startDrag(landed.locator('[data-board-resize="height"]'), 1, -48);
  await save(() => page.mouse.up());
  assert.equal(await landed.getAttribute("data-height"), "4");
  assert.equal(await landed.getAttribute("data-width"), "3");
  await setHeight(0);
  await checkMixed();
  await bySpace.click();
  await setWidth(9);
  await shot(page, "24-board-mixed-stack");
  await button("Done").click();
  await page.reload();
  await checkMixed();
  await page.setViewportSize({ width: 390, height: 844 });
  await bySpace.and(grid.locator('[data-row="3"][data-width="12"]')).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkMixed();
  assert.equal(await bySpace.getAttribute("data-width"), "9");
  await button("Edit the board").click();
  await layoutCommand("Reset layout");
  await button("Done").click();
  console.log(
    "Verified board editing, cancellation, history, responsive gaps, mixed-width stacks, edge resizing and saved layout reset.",
  );
}
