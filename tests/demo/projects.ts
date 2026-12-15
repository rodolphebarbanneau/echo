/** Native Projects in Spaces: creating, linking, sharing between Spaces, cloning and opening folders. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { offlineEnvironment } from "../../scripts/offline/environment.ts";
import { verifyBoardHeader } from "./boards.ts";
import { verifyNewThreadHover, verifySidebarControls } from "./sidebar.ts";
import { shot, type DemoSession, type WorkspaceControls } from "./support.ts";

export async function verifyProjectCreation(
  { page }: DemoSession,
  { add, field, threadPath, newInProject }: WorkspaceControls,
): Promise<void> {
  await add.click();
  await page.getByText("New project", { exact: true }).first().click();
  await field.fill("EchoRendererTest");
  await field.press("Enter");
  await newInProject.waitFor();
  const draftTitle = threadPath.locator("[data-echo-title-switcher]");
  const draftInput = page.locator('[contenteditable="true"]:visible').last();
  await draftInput.click();
  await page.keyboard.insertText("Unsent project draft");
  await draftInput.filter({ hasText: "Unsent project draft" }).waitFor();
  await newInProject.click();
  await draftInput.filter({ hasText: "Unsent project draft" }).waitFor({ state: "hidden" });
  await draftTitle.click();
  await page.locator("[data-breadcrumb-picker]").getByText("Unsent project draft").click();
  await draftInput.filter({ hasText: "Unsent project draft" }).waitFor();
  await draftInput.press("ControlOrMeta+a");
  await draftInput.press("Backspace");
  assert.equal(
    await threadPath.locator("[data-echo-workspace]").count(),
    0,
    "Unassigned Project acquired a Space",
  );
  await shot(page, "05-created");
  assert.equal(await page.locator('[data-stage-art="nightly"]').count(), 0, "Nightly Send artwork");
}

export async function verifyProjectLinking(
  { page, narrow }: DemoSession,
  {
    chooseSpace,
    section,
    addProject,
    linked,
    palette,
    existing,
    search,
    create,
    checkmark,
  }: WorkspaceControls,
): Promise<void> {
  await chooseSpace("Kestrel", "08-picker");
  assert.equal(await section.getByText("EchoRendererTest", { exact: true }).count(), 0);
  await addProject.click();
  await existing.waitFor();
  await create.waitFor();
  await palette.getByText("Open local folder…", { exact: true }).waitFor();
  await palette.getByText("Clone repository…", { exact: true }).waitFor();
  await shot(page, "08-project-picker");
  await narrow("08-compact-project-picker");
  await search.fill("no-such-project-76952");
  await existing.waitFor({ state: "hidden" });
  await search.fill("renderertest");
  await existing.click();
  await palette.waitFor({ state: "hidden" });
  await linked.waitFor();
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot(page, "09-linked");
  const permissions = section.getByRole("button", { name: /^File access for .*EchoRendererTest/ });
  await permissions.click();
  const fileAccess = page.getByRole("dialog", { name: "File access", exact: true });
  await fileAccess.getByText("Your workspace access", { exact: true }).waitFor();
  await fileAccess.getByText("Approved folder", { exact: true }).waitFor();
  await fileAccess.getByText("Orchestrator · Default access · Allowed", { exact: true }).waitFor();
  const checkPath = fileAccess.getByRole("textbox", { name: "Check a project file" });
  await checkPath.fill("src/main.ts");
  await fileAccess.getByRole("button", { name: "Check path" }).click();
  await fileAccess.getByText("Orchestrator · Path · Allowed", { exact: true }).waitFor();
  await checkPath.fill(".env");
  await fileAccess.getByRole("button", { name: "Check path" }).click();
  await fileAccess.getByText("Orchestrator · Path · No access", { exact: true }).waitFor();
  assert(await fileAccess.getByRole("button", { name: "Save access" }).isDisabled());
  const chooseAccess = async (label: string) => {
    await fileAccess.getByLabel("File access level").click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  await chooseAccess("Specific files and folders");
  const input = fileAccess.getByRole("textbox", { name: "Relative path" });
  const add = fileAccess.getByRole("button", { name: "Add", exact: true });
  await input.fill("../secret");
  assert(await add.isDisabled());
  await input.fill("src/main.ts");
  await add.click();
  await fileAccess.getByRole("button", { name: "Save access" }).click();
  await fileAccess.waitFor({ state: "hidden" });
  await permissions.click();
  await fileAccess.getByRole("button", { name: "Remove src/main.ts" }).waitFor();
  await checkPath.fill("src/main.ts");
  await fileAccess.getByRole("button", { name: "Check path" }).click();
  await fileAccess.getByText("Orchestrator · Path · Allowed", { exact: true }).waitFor();
  await checkPath.fill("other.ts");
  await fileAccess.getByRole("button", { name: "Check path" }).click();
  await fileAccess.getByText("Orchestrator · Path · No access", { exact: true }).waitFor();
  await fileAccess.getByRole("button", { name: "Turn off access" }).click();
  await fileAccess.waitFor({ state: "hidden" });
  await permissions.click();
  await fileAccess.getByText("Orchestrator · Saved access · No access", { exact: true }).waitFor();
  await fileAccess.getByRole("button", { name: "Cancel" }).click();
  await fileAccess.waitFor({ state: "hidden" });
  await addProject.click();
  await existing.waitFor();
  await checkmark.waitFor();
  assert.equal(
    await palette
      .locator('[data-slot="command-item"]')
      .filter({ hasText: "EchoRendererTest" })
      .count(),
    0,
    "Already-linked Projects should not be selectable again",
  );
  await shot(page, "09-already-linked");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await chooseSpace("Loftline");
  assert.equal(await section.getByText("EchoRendererTest", { exact: true }).count(), 0);
  await addProject.click();
  await existing.click();
  await palette.waitFor({ state: "hidden" });
  await linked.waitFor();
  await chooseSpace("All spaces");
}

/** Returns the address and id of the Kestrel Space, which stays open afterwards. */
export async function verifyOpenSpaceFromSettings(
  { page, narrow }: DemoSession,
  { sidebar, section }: WorkspaceControls,
) {
  await page.setViewportSize({ width: 390, height: 844 });
  assert(
    await page.locator("#space-rules").evaluate((el) => el.scrollWidth <= el.clientWidth),
    "Automation and approvals overflow the settings section on a phone",
  );
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  assert(
    await section.evaluate((element) => element.scrollWidth <= element.clientWidth),
    "Linked Projects overflow the settings section on a phone",
  );
  await narrow("09-compact-settings");
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await sidebar.locator('[data-space-switcher][aria-label*="Kestrel"]').waitFor();
  assert.equal(await sidebar.getByRole("button", { name: "Root", exact: true }).count(), 0);
  await sidebar.locator("[data-space-switcher]").click();
  await page.getByRole("option", { name: "Root", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await shot(page, "10-space");
  await verifySidebarControls(page, "goals");
  const spaceUrl = page.url();
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  assert(spaceId, "Missing Space route");
  await verifyBoardHeader(page, "Kestrel", spaceId);
  console.log(
    "Verified Root and Space Board paths, Orchestrator navigation and collapsed-sidebar settings.",
  );
  return { spaceUrl, spaceId };
}

export async function verifyScopedProjectCreation(
  { page }: DemoSession,
  {
    sidebar,
    projects,
    spaces,
    add,
    field,
    palette,
    existing,
    create,
    checkmark,
  }: WorkspaceControls,
  spaceUrl: string,
): Promise<void> {
  await sidebar.getByRole("button", { name: "New thread", exact: true }).click();
  await verifyNewThreadHover(page);
  await palette.getByText("Add project", { exact: true }).click();
  await palette.getByText("Add to Kestrel", { exact: true }).waitFor();
  await checkmark.waitFor();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  assert.equal(page.url(), spaceUrl, "Cancelling assignment left the current Space");
  await projects.click();
  await add.click();
  await existing.waitFor();
  await checkmark.waitFor();
  await create.click();
  await palette.getByText("Add existing project", { exact: true }).click();
  await existing.waitFor();
  await create.click();
  await field.fill("EchoKestrelOnly");
  await field.press("Enter");
  await palette.waitFor({ state: "hidden" });
  await spaces.filter({ hasText: "2 projects" }).waitFor();
  assert.equal(page.url(), spaceUrl, "Scoped creation unexpectedly left the Space");
  console.log("Linked an existing Project to two Spaces and created a Project from Kestrel.");
}

export async function verifySharedProjectThreads(
  { page, go }: DemoSession,
  { sidebar, threadPath, newInProject, palette }: WorkspaceControls,
  spaceId: string,
): Promise<void> {
  const openSharedProject = async () => {
    await sidebar.getByRole("button", { name: "New thread", exact: true }).click();
    await palette
      .locator('[data-slot="command-item"]')
      .filter({ hasText: "EchoRendererTest" })
      .click();
    await palette.waitFor({ state: "hidden" });
    await newInProject.waitFor();
  };
  await openSharedProject();
  const threadScope = threadPath.locator("[data-echo-workspace]").filter({ hasText: "Kestrel" });
  await threadScope.waitFor();
  const threadSettings = page.locator(
    "[data-workspace-titlebar-controls] [data-echo-space-settings]",
  );
  await threadSettings.waitFor();
  assert.equal(await threadSettings.getAttribute("data-echo-space-settings"), spaceId);
  for (const [width, label] of [
    [1440, "10-shared-project-thread"],
    [390, "10-compact-thread"],
    [320, "10-narrow-thread"],
  ] as const) {
    await page.setViewportSize({ width, height: width < 400 ? 844 : 900 });
    await shot(page, label);
    assert(
      await threadPath.evaluate((nav) => {
        const controls = document.querySelector("[data-workspace-titlebar-controls]")!;
        const settings = controls.querySelector("[data-echo-space-settings]")!;
        const rect = settings.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const path = [...nav.querySelectorAll("li")].map((item) => item.getBoundingClientRect());
        const current = path.at(-1)!;
        return (
          path.length === 5 &&
          current.width >= 32 &&
          path.every((item, index) => !index || item.left >= path[index - 1]!.right + 3) &&
          settings.contains(hit) &&
          nav.getBoundingClientRect().right <= rect.left + 1 &&
          [...controls.querySelectorAll("button")].every((button) => {
            if (button === settings || button.closest("[inert]")) return true;
            const other = button.getBoundingClientRect();
            return !other.width || other.left >= rect.right;
          })
        );
      }),
      "Space settings overlaps the thread path or panel controls at " + width + "px",
    );
    const provider = page.locator(
      "[data-chat-composer-footer-controls] :is([data-chat-provider-model-picker], [data-chat-provider-unavailable])",
    );
    await provider.waitFor();
    assert(
      await provider.evaluate((button) => {
        const bounds = button.getBoundingClientRect();
        const lane = button
          .closest("[data-chat-composer-footer-controls]")!
          .getBoundingClientRect();
        return (
          bounds.left >= lane.left - 1 &&
          bounds.right <= lane.right + 1 &&
          button.scrollWidth <= button.clientWidth + 1 &&
          button.scrollHeight <= button.clientHeight + 1
        );
      }),
      "Provider control overlaps the attachment or send controls at " + width + "px",
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await newInProject.click();
  await threadPath.getByText("New thread", { exact: true }).waitFor();
  await threadScope.click();
  await page
    .getByRole("navigation", { name: "Board path" })
    .locator(`[data-echo-workspace="${spaceId}"]`)
    .waitFor();
  await go("/echo");
  await page
    .getByRole("navigation", { name: "Board path" })
    .getByRole("button", { name: "Root", exact: true })
    .waitFor();
  await openSharedProject();
  assert.equal(
    await threadPath.locator("[data-echo-workspace]").count(),
    0,
    "A Project shared by two Spaces was assigned an arbitrary breadcrumb from Root",
  );
  assert.equal(await threadSettings.count(), 0, "An ambiguous Project exposed Space settings");
  console.log(
    "Verified scoped and unscoped native thread paths and titlebar controls down to 320px.",
  );
}

export async function verifyMembershipAfterRestart(
  { page, go }: DemoSession,
  { chooseSpace, section, addProject, linked }: WorkspaceControls,
  settingsPath: string,
): Promise<void> {
  await go(settingsPath);
  await linked.waitFor();
  const scopedProject = section.getByRole("button", { name: /^Unlink .*EchoKestrelOnly/ });
  await scopedProject.waitFor();
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot(page, "14-restarted");
  await chooseSpace("Loftline");
  await linked.waitFor();
  assert.equal(await section.getByText("EchoKestrelOnly", { exact: true }).count(), 0);
  await linked.click();
  await linked.waitFor({ state: "hidden" });
  await page.reload();
  await addProject.waitFor();
  assert.equal(await section.getByText("EchoRendererTest", { exact: true }).count(), 0);
  await chooseSpace("Kestrel");
  await linked.waitFor();
  await scopedProject.waitFor();
  console.log(
    "Both Space memberships survived restart. Unlinking from Loftline preserved Kestrel.",
  );
}

export async function verifyCloneAndFolderProjects(
  { page, home }: DemoSession,
  { chooseSpace, section, addProject, palette, search, checkmark }: WorkspaceControls,
): Promise<void> {
  await addProject.click();
  await palette.getByText("Clone repository…", { exact: true }).click();
  await palette.getByText("Git URL", { exact: true }).waitFor();
  assert.equal(await palette.getByText("Local folder", { exact: true }).count(), 0);
  await shot(page, "15-clone-sources");
  // Exercise the real clone registration without depending on a forge or credentials.
  const source = Path.join(home, "origin.git");
  const destination = Path.join(home, "EchoClone");
  execFileSync("git", ["init", "--bare", "--quiet", source], {
    windowsHide: true,
    env: offlineEnvironment(home),
  });
  await palette.getByText("Git URL", { exact: true }).click();
  const url = palette.getByPlaceholder("Enter Git clone URL");
  await url.fill(pathToFileURL(source).href);
  await url.press("Enter");
  const destinationInput = palette.getByPlaceholder(/^Enter (project )?path/);
  await destinationInput.fill(destination);
  await destinationInput.press("Enter");
  await palette.waitFor({ state: "hidden" });
  await section.getByRole("button", { name: "Unlink EchoClone" }).waitFor();
  const deadline = Date.now() + 15_000;
  const head = Path.join(destination, ".git", "HEAD");
  while (!Fs.existsSync(head) && Date.now() < deadline) await delay(100);
  assert(Fs.existsSync(head), "Cloned Project was linked but Git did not create its checkout");

  const folder = Path.join(home, "Echo notes");
  Fs.mkdirSync(folder);
  Fs.writeFileSync(Path.join(folder, "notes.txt"), "A folder without a Git repository.");
  const openFolder = async () => {
    await addProject.click();
    await palette.getByText("Open local folder…", { exact: true }).click();
    const path = palette.getByPlaceholder(/^Enter (project )?path/);
    await path.fill(folder);
    await path.press("Enter");
    await palette.waitFor({ state: "hidden" });
    await section.getByRole("button", { name: "Unlink Echo notes" }).waitFor();
  };
  await openFolder();
  assert.equal(
    Fs.readFileSync(Path.join(folder, "notes.txt"), "utf8"),
    "A folder without a Git repository.",
  );
  assert(!Fs.existsSync(Path.join(folder, ".git")), "Opening a folder initialized Git");
  await chooseSpace("Loftline");
  await openFolder();
  await addProject.click();
  await search.fill(folder);
  const notes = palette.getByText("Echo notes", { exact: true });
  await notes.waitFor();
  assert.equal(await notes.count(), 1);
  await checkmark.waitFor();
  await shot(page, "16-folder-search");
  console.log(
    "Verified native clone sources, folder registration, path search and reuse across Spaces.",
  );
}
