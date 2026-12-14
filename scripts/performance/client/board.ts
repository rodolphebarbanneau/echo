import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { waitTwoFrames, type CdpProbe } from "../shared/client-metrics.ts";
import { summarizeNumbers } from "../shared/statistics.ts";
import { measureAction, waitForRouteReady } from "./actions.ts";

export async function benchmarkBoard(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  runsCount: number,
) {
  console.log(
    "[client-bench] 4/6 Benchmarking Board rendering, tabs, edit mode & widget gallery...",
  );
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");

  const tabs = page.locator("[data-echo-board-tabs]");
  const operationsTab = tabs.getByRole("button", { name: "Operations", exact: true });
  const boardTab = tabs.getByRole("button", { name: "Board", exact: true });
  const tabSwitchMs: number[] = [];
  const tabScriptMs: number[] = [];
  const tabLayoutMs: number[] = [];

  for (let i = 0; i < runsCount; i += 1) {
    const toOps = await measureAction(page, cdp, async () => {
      await operationsTab.click();
      await tabs.getByRole("button", { name: "Operations", exact: true, pressed: true }).waitFor();
    });
    tabSwitchMs.push(toOps.wallMs);
    tabScriptMs.push(toOps.cdpDelta.scriptMs);
    tabLayoutMs.push(toOps.cdpDelta.layoutMs);

    const toBoard = await measureAction(page, cdp, async () => {
      await boardTab.click();
      await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
      await page.locator('[data-board-tile="bw_root_brief"]').waitFor();
    });
    tabSwitchMs.push(toBoard.wallMs);
    tabScriptMs.push(toBoard.cdpDelta.scriptMs);
    tabLayoutMs.push(toBoard.cdpDelta.layoutMs);
  }

  // Space board switching (Root -> Loftline -> Releases -> Root)
  const sidebar = page.locator("[data-app-sidebar]");
  const spaceSwitchMs: number[] = [];
  const spaceSwitchScriptMs: number[] = [];
  for (let i = 0; i < Math.min(4, runsCount); i += 1) {
    const toLoftline = await measureAction(page, cdp, async () => {
      await sidebar.locator('button[data-space-id][title="Loftline"]').click();
      await page.locator("[data-board-grid]").waitFor();
      await page.locator('[data-space-switcher][aria-label*="Loftline"]').waitFor();
    });
    spaceSwitchMs.push(toLoftline.wallMs);
    spaceSwitchScriptMs.push(toLoftline.cdpDelta.scriptMs);

    const toRoot = await measureAction(page, cdp, async () => {
      await sidebar.getByRole("link", { name: "Echo", exact: true }).click();
      await page.locator('[data-sidebar-section="spaces"]').waitFor();
      await page.locator('[data-board-tile="bw_root_brief"]').waitFor();
    });
    spaceSwitchMs.push(toRoot.wallMs);
    spaceSwitchScriptMs.push(toRoot.cdpDelta.scriptMs);
  }

  // Board edit mode: enter edit -> resize tile -> undo -> redo -> reset -> done
  const editButton = page.getByRole("button", { name: "Edit the board", exact: true });
  const doneButton = page.getByRole("button", { name: "Done", exact: true });
  const briefTile = page.locator('[data-board-grid] > article[data-board-tile="bw_root_brief"]');
  const undoButton = page.getByRole("button", { name: "Undo layout change", exact: true });
  const redoButton = page.getByRole("button", { name: "Redo layout change", exact: true });

  const enterEditMs: number[] = [];
  const resizeTileMs: number[] = [];
  const resizeLayoutMs: number[] = [];
  const undoMs: number[] = [];
  const redoMs: number[] = [];

  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    const enter = await measureAction(page, cdp, async () => {
      await editButton.click();
      await doneButton.waitFor();
    });
    enterEditMs.push(enter.wallMs);

    await briefTile.click();
    const waitSetLayout = () =>
      page.waitForResponse(
        (res) =>
          res.url().endsWith("/api/echo/rpc") &&
          res.request().method() === "POST" &&
          res.request().postDataJSON()?.method === "echo.boards.setLayout",
      );

    const resize = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), briefTile.press("Shift+ArrowLeft")]);
    });
    resizeTileMs.push(resize.wallMs);
    resizeLayoutMs.push(resize.cdpDelta.layoutMs);

    const undo = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), undoButton.click()]);
    });
    undoMs.push(undo.wallMs);

    const redo = await measureAction(page, cdp, async () => {
      await Promise.all([waitSetLayout(), redoButton.click()]);
    });
    redoMs.push(redo.wallMs);

    // Restore original layout via Undo + Done
    await Promise.all([waitSetLayout(), undoButton.click()]);
    await doneButton.click();
    await editButton.waitFor();
  }

  // Add-a-widget gallery open/search/close
  const galleryOpenMs: number[] = [];
  const gallerySearchMs: number[] = [];
  for (let i = 0; i < Math.min(3, runsCount); i += 1) {
    await editButton.click();
    await doneButton.waitFor();
    const opened = await measureAction(page, cdp, async () => {
      await page.getByRole("button", { name: "Add a widget", exact: true }).click();
      await page.getByRole("dialog", { name: "Add a widget", exact: true }).waitFor();
    });
    galleryOpenMs.push(opened.wallMs);
    const dialog = page.getByRole("dialog", { name: "Add a widget", exact: true });
    const searched = await measureAction(page, cdp, async () => {
      await dialog.getByLabel("Find a widget").fill("Brief");
      await waitTwoFrames(page);
    });
    gallerySearchMs.push(searched.wallMs);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await doneButton.click();
    await editButton.waitFor();
  }

  return {
    tabSwitchMs: summarizeNumbers(tabSwitchMs),
    tabSwitchScriptMs: summarizeNumbers(tabScriptMs),
    tabSwitchLayoutMs: summarizeNumbers(tabLayoutMs),
    spaceBoardSwitchMs: summarizeNumbers(spaceSwitchMs),
    spaceBoardSwitchScriptMs: summarizeNumbers(spaceSwitchScriptMs),
    editMode: {
      enterMs: summarizeNumbers(enterEditMs),
      keyboardResizeSaveMs: summarizeNumbers(resizeTileMs),
      keyboardResizeLayoutMs: summarizeNumbers(resizeLayoutMs),
      undoSaveMs: summarizeNumbers(undoMs),
      redoSaveMs: summarizeNumbers(redoMs),
    },
    widgetGallery: {
      openMs: summarizeNumbers(galleryOpenMs),
      searchMs: summarizeNumbers(gallerySearchMs),
    },
  };
}
