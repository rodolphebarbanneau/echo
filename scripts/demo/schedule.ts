/** Rehearse native scheduling against the paired, disposable Loftline story after capture. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Page } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { WORKERS } from "../offline/story/script.ts";

const project = "loftline-viewport";
const thread = WORKERS.benchmark.title;
const checkout = "Use the project checkout";
const freshSession = "One thread, fresh session each run";
const prompt = "Summarize the latest Loftline frame times. Leave the project unchanged.";

export async function verifyScheduledTask(page: Page): Promise<void> {
  const origin = new URL(page.url());
  assert.equal(origin.protocol, "http:");
  assert.equal(origin.hostname, "127.0.0.1");
  await page.goto(new URL("/settings/scheduled-tasks", origin).href, {
    waitUntil: "domcontentloaded",
  });

  // Use only this rehearsal's row, even if a previous run stopped midway.
  const title = "Loftline frame times " + randomUUID().slice(0, 8);
  const actions = page.getByRole("button", { name: "Actions for " + title, exact: true });
  const editor = page.getByRole("dialog", { name: /^(New|Edit) task$/u });
  const taskEnabled = editor.getByRole("switch", { name: "Enabled", exact: true });
  const field = (name: string) => editor.locator("#scheduled-task-" + name);
  const model = editor.locator("[data-chat-provider-model-picker]");
  const permissions = field("runtime-mode");
  const choose = async (control: string, label: string) => {
    await field(control).click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await field(control).filter({ hasText: label }).waitFor();
  };
  const menu = async (action: "Edit" | "Delete") => {
    await actions.click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const savePaused = async (button: "Create task" | "Save task") => {
    // Neither save may arm the scheduler. Never click the row switch or Run now.
    assert.equal(await taskEnabled.getAttribute("aria-checked"), "false");
    await editor.getByRole("button", { name: button, exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await actions.waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    await actions.waitFor();
    const enabled = page.getByRole("switch", { name: "Enable " + title, exact: true });
    assert.equal(await enabled.getAttribute("aria-checked"), "false");
    await page.getByText("Every 90 min · Paused", { exact: true }).waitFor();
    await menu("Edit");
    assert.equal(await taskEnabled.getAttribute("aria-checked"), "false");
    assert.equal(await field("title").inputValue(), title);
    assert.equal(await field("prompt").inputValue(), prompt);
    assert.equal(await field("interval").inputValue(), "90");
    await field("project").filter({ hasText: project }).waitFor();
  };

  await page.getByRole("button", { name: "New task", exact: true }).click();
  if ((await taskEnabled.getAttribute("aria-checked")) === "true") {
    await taskEnabled.click();
  }
  await editor.getByRole("switch", { name: "Enabled", exact: true, checked: false }).waitFor();
  await field("environment").filter({ hasText: "Studio workstation" }).waitFor();
  await field("title").fill(title);
  await choose("project", project);
  await choose("workspace", checkout);
  await field("prompt").fill(prompt);
  await permissions.click();
  await page.getByRole("option", { name: /^Supervised\b/u }).click();
  await model.filter({ hasText: "Simulated agent" }).waitFor();
  await editor.getByText("Every interval", { exact: true }).click();
  await field("interval").fill("90");
  await savePaused("Create task");
  await field("destination").filter({ hasText: "New thread each run" }).waitFor();
  await field("workspace").filter({ hasText: checkout }).waitFor();
  await permissions.filter({ hasText: "Supervised" }).waitFor();
  await model.filter({ hasText: "Simulated agent" }).waitFor();
  assert((await permissions.isEnabled()) && (await model.isEnabled()));

  // A bound task uses the actual worker's checkout, model and permissions.
  await choose("destination", freshSession);
  await field("destination-thread").click();
  await page.getByPlaceholder("Search all threads...", { exact: true }).fill(thread);
  await page.getByRole("option", { name: thread, exact: true }).click();
  const boundControls = async () => {
    await field("destination").filter({ hasText: freshSession }).waitFor();
    await field("destination-thread").filter({ hasText: thread }).waitFor();
    await editor
      .getByText("This thread controls permissions, model and checkout.", { exact: false })
      .waitFor();
    await model.filter({ hasText: "Simulated agent" }).waitFor();
    await permissions.filter({ hasText: /Supervised|Auto|Full access/u }).waitFor();
    assert((await permissions.isDisabled()) && (await model.isDisabled()));
    const path = editor.locator("input#scheduled-task-workspace[readonly]");
    assert.match(await path.inputValue(), /[\\/]loftline-viewport$/u);
    return permissions.innerText();
  };
  const inherited = await boundControls();
  await savePaused("Save task");
  assert.equal(await boundControls(), inherited);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await menu("Delete");
  const confirm = page.getByRole("alertdialog").filter({ hasText: title });
  await confirm.getByRole("button", { name: "Confirm", exact: true }).click();
  await confirm.waitFor({ state: "hidden" });
  await page.getByText(title, { exact: true }).waitFor({ state: "hidden" });
  console.log(
    "[demo] Verified paused scheduled task creation, inherited thread controls and deletion.",
  );
}
