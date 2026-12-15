import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ElectronApplication,
  Page,
} from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

// Keep the renderer, preload, IPC handler and backend pool real. Intercept
// only Electron's OS chooser, so no personal folder is ever selected.
async function interceptFolderDialog(app: ElectronApplication) {
  const handle = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showOpenDialog;
    let opened = Promise.withResolvers<void>();
    let answer = Promise.withResolvers<string | null>();
    let calls = 0;
    let interactive = false;
    dialog.showOpenDialog = async (...args: unknown[]) => {
      const options = args.at(-1) as { properties?: string[] };
      if (!options.properties?.includes("openDirectory")) throw new Error("Expected folder dialog");
      calls++;
      // An unexpected dialog during a refusal check must fail the count assertion
      // immediately, without waiting for a choice the test will never provide.
      if (!interactive) return { canceled: true, filePaths: [] };
      opened.resolve();
      const path = await answer.promise;
      return path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] };
    };
    return {
      count: () => calls,
      enableChoices: () => {
        interactive = true;
      },
      waitForOpen: async () => {
        const timer = setTimeout(
          () => opened.reject(new Error("Folder dialog did not open")),
          10000,
        );
        try {
          await opened.promise;
        } finally {
          clearTimeout(timer);
        }
      },
      choose: (path: string | null) => {
        answer.resolve(path);
        opened = Promise.withResolvers<void>();
        answer = Promise.withResolvers<string | null>();
      },
      restore: () => {
        dialog.showOpenDialog = original;
        answer.resolve(null);
      },
    };
  });
  return {
    count: () => handle.evaluate((picker) => picker.count()),
    enableChoices: () => handle.evaluate((picker) => picker.enableChoices()),
    waitForOpen: () => handle.evaluate((picker) => picker.waitForOpen()),
    choose: (path: string | null) => handle.evaluate((picker, value) => picker.choose(value), path),
    async [Symbol.asyncDispose]() {
      await handle.evaluate((picker) => picker.restore());
      await handle.dispose();
    },
  };
}

export async function checkProjectPicker(app: ElectronApplication, page: Page, temp: string) {
  const project = "Echo picked folder";
  const folder = Path.join(temp, project);
  const attachment = "Folder for the draft";
  Fs.mkdirSync(Path.join(folder, attachment), { recursive: true });
  await using picker = await interceptFolderDialog(app);
  assert.equal(
    await page.evaluate(() => window.desktopBridge!.getLocalEnvironmentEnabled()),
    false,
  );
  assert.equal(await page.evaluate(() => window.desktopBridge!.pickFolder()), null);
  assert.equal(
    await page.evaluate(() =>
      window.desktopBridge!.pickFolder({ targetEnvironmentId: "echo:missing" }),
    ),
    null,
  );
  assert.equal(await picker.count(), 0);
  await picker.enableChoices();

  const palette = page.locator("[data-command-palette]");
  const openFolder = page.getByRole("button", { name: /^Open in (File Explorer|Finder|Files)$/ });
  const browse = async () => {
    await page.locator('[data-app-sidebar] button[aria-label^="Projects"]').first().click();
    await page.getByText("Add project", { exact: true }).last().click();
    await palette.getByText("Local folder", { exact: true }).click();
    await openFolder.click();
    await picker.waitForOpen();
  };

  // The host can stay running after the palette that requested a path has closed.
  const abandoned = "Folder from closed palette";
  Fs.mkdirSync(Path.join(temp, abandoned));
  await browse();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await picker.choose(Path.join(temp, abandoned));

  // Cancelling the OS dialog leaves the same palette ready for another try.
  await browse();
  await picker.choose(null);
  await openFolder.click();
  await picker.waitForOpen();
  await picker.choose(folder);
  await palette.waitFor({ state: "hidden" });
  const newThread = (name: string) =>
    page.getByRole("button", { name: "New thread in " + name, exact: true });
  await newThread(project).waitFor();
  assert.equal(await newThread(abandoned).count(), 0);

  await page.getByRole("button", { name: "Attach files or a folder", exact: true }).click();
  await page.getByRole("menuitem", { name: "Folder…", exact: true }).click();
  await picker.waitForOpen();
  await picker.choose(Path.join(folder, attachment));
  await page.locator('[contenteditable="true"]:visible').filter({ hasText: attachment }).waitFor();
  assert.equal(await picker.count(), 4);
}

export async function checkNewSpacePicker(
  app: ElectronApplication,
  page: Page,
  temp: string,
  home: string,
  hostId: string,
) {
  const second = "Another project";
  const folder = Path.join(temp, second);
  Fs.mkdirSync(folder);
  await using picker = await interceptFolderDialog(app);
  await picker.enableChoices();
  const route = page.url();
  const dialog = page.getByRole("dialog", { name: "New Space", exact: true });
  const name = dialog.getByLabel("Name", { exact: true });
  const color = dialog.getByRole("radio").nth(2);
  const existing = dialog.getByRole("checkbox", { name: /Echo picked folder/ });
  const added = dialog.getByRole("checkbox", { name: /Another project/ });
  const palette = page.locator("[data-command-palette]");
  const addFolder = dialog.getByRole("button", { name: "Add folder", exact: true });
  const browse = async () => {
    await addFolder.click();
    await palette.getByRole("button", { name: /^Open in (File Explorer|Finder|Files)$/ }).click();
    await picker.waitForOpen();
  };
  const expectDraft = async () => {
    // Wait for the palette's return-focus handler at the end of its exit animation.
    await palette.waitFor({ state: "detached" });
    await dialog.waitFor();
    await addFolder.and(page.locator(":focus")).waitFor({ timeout: 5000 });
    assert.equal(page.url(), route, "The folder picker must not open a thread");
    assert.equal(await name.inputValue(), "Two folders");
    assert(await color.isChecked());
    assert(await existing.isChecked());
  };
  await page.locator("[data-app-sidebar] [data-space-switcher]").click();
  await page.getByRole("option", { name: "Add space", exact: true }).click();
  await name.fill("Two folders");
  await color.click();
  await existing.click();
  await browse();
  await picker.choose(null);
  await page.keyboard.press("Escape");
  await expectDraft();

  await browse();
  await picker.choose(folder);
  await expectDraft();
  assert(await added.isChecked());
  await browse();
  await picker.choose(folder);
  await expectDraft();
  assert(await added.isChecked(), "Picking a folder twice must keep it selected exactly once");
  using db = new DatabaseSync(
    Path.join(home, "userdata", "echo-hosts", hostId, "t3", "userdata", "echo", "echo.sqlite"),
    { readOnly: true },
  );
  const links = db.prepare(
    "SELECT p.environment_id, p.project_id FROM space s LEFT JOIN space_project p ON p.space_id = s.id WHERE s.name = ?",
  );
  assert.deepEqual(links.all("Two folders"), []);
  await dialog.getByRole("button", { name: "Create Space", exact: true }).click();
  await page.locator("[data-board-setup]").waitFor();
  const rows = links.all("Two folders");
  assert.equal(rows.length, 2);
  assert(rows.every((row) => row.environment_id === hostId && row.project_id));
  assert.equal(new Set(rows.map((row) => row.project_id)).size, 2);
  await page.goBack();
}

// Keep another workspace running so an accidental fallback also fails this test.
export async function checkPendingPicker(
  app: ElectronApplication,
  page: Page,
  hostId: string,
  temp: string,
  stop: () => Promise<void>,
) {
  await using picker = await interceptFolderDialog(app);
  await picker.enableChoices();
  const result = page.evaluate(
    (id) => window.desktopBridge!.pickFolder({ targetEnvironmentId: "echo:" + id }),
    hostId,
  );
  await picker.waitForOpen();
  await stop();
  await picker.choose(temp);
  assert.equal(await result, null, "A stopped workspace must discard the late folder selection");
}
