/** Vocabulary shared by the scenarios that walk the seeded demo workspace. */
import assert from "node:assert/strict";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type {
  Browser,
  Locator,
  Page,
} from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";

export type { Browser, Locator, Page };

const artifacts = Path.resolve(process.env.ECHO_E2E_SHOTS_DIR || ".build/demo-check");
Fs.mkdirSync(artifacts, { recursive: true });

/** Saves a screenshot of the current state beside the other artifacts of this run. */
export async function shot(page: Page, label: string) {
  await page.screenshot({ path: Path.join(artifacts, label + ".png"), animations: "disabled" });
}

/** The paired browser page and the disposable demo server behind it. */
export interface DemoSession {
  readonly page: Page;
  /** Origin of the demo server. */
  readonly base: string;
  /** Disposable home of the demo server. Scenarios create their repositories and folders here. */
  readonly home: string;
  /** Opens a path of the app. */
  readonly go: (path: string) => Promise<void>;
  /** Captures the current view at phone width and requires it to fit without scrolling sideways. */
  readonly narrow: (label: string) => Promise<void>;
}

export function createDemoSession(page: Page, base: string, home: string): DemoSession {
  const go = async (path: string) => {
    await page.goto(base + path, { waitUntil: "domcontentloaded" });
  };
  const narrow = async (label: string) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, label);
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      "Unexpected page overflow in " + label,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  return { page, base, home, go, narrow };
}

/**
 * The controls that stay on screen across the Projects, Spaces and Settings scenarios.
 * Locators are resolved each time they are used, so one set serves the whole walkthrough.
 */
export type WorkspaceControls = ReturnType<typeof locateWorkspaceControls>;

export function locateWorkspaceControls(page: Page) {
  const sidebar = page.locator("[data-app-sidebar]");
  const projects = sidebar.locator('button[aria-label^="Projects"]').first();
  const spaces = sidebar.locator("[data-space-switcher]");
  const add = page.getByText("Add project", { exact: true }).last();
  const field = page.getByPlaceholder("Project name");
  const threadPath = page.getByRole("navigation", { name: "Thread breadcrumb" });
  const newInProject = threadPath.getByRole("button", {
    name: "New thread in EchoRendererTest",
    exact: true,
  });
  const picker = page.locator('button[aria-label^="Space scope:"]');
  const chooseSpace = async (name: "All spaces" | "Kestrel" | "Loftline", screenshot?: string) => {
    await picker.click();
    const choice = page.getByRole("menuitemradio", { name: new RegExp(name) });
    await choice.waitFor();
    if (screenshot) await shot(page, screenshot);
    await choice.click();
    await page.getByRole("button", { name: "Space scope: " + name, exact: true }).waitFor();
  };
  const section = page.locator("#space-projects");
  const addProject = section.getByRole("button", { name: "Add project", exact: true });
  const linked = section.getByRole("button", { name: /^Unlink .*EchoRendererTest/ });
  const palette = page.locator("[data-command-palette]");
  const existing = palette.getByText("EchoRendererTest", { exact: true });
  const search = palette.getByRole("combobox");
  const create = palette.getByText("Create new project…", { exact: true });
  const checkmark = palette.locator('[aria-label="Already linked"]');
  const settings = page.locator("[data-settings-page-scroll]");
  const choices = settings.locator("[data-space-settings-choice]");
  const environment = settings.locator('button[aria-label^="Environment scope:"]');
  return {
    sidebar,
    projects,
    spaces,
    add,
    field,
    threadPath,
    newInProject,
    picker,
    chooseSpace,
    section,
    addProject,
    linked,
    palette,
    existing,
    search,
    create,
    checkmark,
    settings,
    choices,
    environment,
  };
}
