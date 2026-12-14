/** The widget builder draft: icon, description and cancelling. */
import assert from "node:assert/strict";
import { shot, type Page } from "./support.ts";

export async function verifyWidgetBuildDraft(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const brief = button("Options for Brief");
  await page.locator("[data-board-grid] h1").hover();
  await page.waitForFunction(() => {
    const menu = document.querySelector('button[aria-label="Options for Brief"]');
    return menu && getComputedStyle(menu).opacity === "1";
  });
  const box = await brief.boundingBox();
  const next = await button("Options for By space").boundingBox();
  assert(
    box &&
      next &&
      box.width === next.width &&
      box.height === next.height &&
      Math.abs(box.x - next.x) <= 1,
    "Brief and By space menus should align",
  );
  await shot(page, "01-brief-hover");
  await brief.click();
  await page.getByRole("menuitem", { name: "Hide", exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "Move or resize", exact: true }).click();
  await page.getByRole("group", { name: "Arrange Brief" }).waitFor();
  await page.locator('[data-board-tile="bw_root_brief"]:focus').waitFor();
  assert.equal(await brief.count(), 0, "Edit mode should replace the Brief menu");
  await button("Add a widget").click();
  const fields = page.locator("[data-widget-appearance]");
  const title = fields.locator("input[data-widget-appearance-title]");
  const description = fields.locator("textarea[data-widget-appearance-description]");
  await title.fill("Morning weather");
  await button("Add description").click();
  await description.fill("Forecast for the commute");
  await button("Choose widget icon").click();
  await page.getByText("Monogram", { exact: true }).click();
  await page.locator("#project-monogram").fill("WX");
  await button("Save icon").click();
  await fields.locator('[data-widget-icon="monogram"]').waitFor();
  await button("Choose widget icon").click();
  await page.getByText("Emoji", { exact: true }).click();
  await page.getByLabel("Custom emoji", { exact: true }).fill("\u{1f324}\ufe0f");
  await button("Save icon").click();
  await fields.locator('[data-widget-icon="emoji"]').waitFor();
  assert.equal(await title.inputValue(), "Morning weather");
  assert.equal(await description.inputValue(), "Forecast for the commute");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "01-build-widget-phone");
  await button("Reset icon").click();
  await fields.locator('[data-widget-icon="default"]').waitFor();
  assert.equal(await description.inputValue(), "Forecast for the commute");
  await button("Reset description").click();
  assert.equal(await description.inputValue(), "");
  assert.equal(await title.inputValue(), "Morning weather");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Escape");
  await fields.waitFor({ state: "hidden" });
  await button("Add a widget").click();
  await title.waitFor();
  assert.equal(
    await title.inputValue(),
    "",
    "Closing the builder should discard unsaved appearance",
  );
  await shot(page, "01-build-widget");
  await page.keyboard.press("Escape");
  await fields.waitFor({ state: "hidden" });
  await button("Done").click();
  console.log(
    "Verified native widget monograms, emoji, description, independent resets and draft cancellation.",
  );
}
