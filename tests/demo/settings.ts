/** Space settings inside native Settings: the directory, scope, layout, model and worker automation. */
import assert from "node:assert/strict";
import { savedModels } from "./orchestrator.ts";
import { shot, type DemoSession, type Page, type WorkspaceControls } from "./support.ts";

/** Starts and finishes in the seeded Kestrel Space settings with automation on. */
export async function verifyWorkerAutomation(page: Page) {
  const rules = page.locator("#space-rules");
  const name = "Automate routine worker tasks";
  const toggle = rules.getByRole("switch", { name, exact: true });
  const ready = (checked: boolean) =>
    rules.getByRole("switch", { name, checked, disabled: false }).waitFor();
  const scope = (space: string) =>
    page.getByRole("button", { name: "Space scope: " + space, exact: true });
  await scope("Kestrel").waitFor();
  await rules.getByRole("heading", { name: "Automation & approvals", exact: true }).waitFor();
  await ready(true);
  assert.equal(
    await rules.getByRole("switch").count(),
    1,
    "Fixed approvals must not look editable",
  );
  await rules.getByText("Always requires approval", { exact: true }).waitFor();
  await rules.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(page, "09-worker-automation");

  // Hold a rejected update until the pending state has actually painted.
  const rpc = "**/api/echo/rpc";
  const reject = Promise.withResolvers<void>();
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.policy.update") return route.continue();
    await reject.promise;
    await route.fulfill({
      status: 409,
      json: { ok: false, error: { code: "conflict", reason: "Test policy conflict" } },
    });
  });
  try {
    await toggle.click();
    await rules.getByRole("switch", { name, checked: false, disabled: true }).waitFor();
    reject.resolve();
    await page.getByText("Couldn’t save worker automation", { exact: true }).first().waitFor();
    await ready(true);
  } finally {
    reject.resolve();
    await page.unroute(rpc);
  }

  const spaceId = new URL(page.url()).searchParams.get("spaceId");
  assert(spaceId);
  const save = async (value: boolean, activate: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/echo/rpc") &&
          response.request().method() === "POST" &&
          response.request().postDataJSON()?.method === "echo.policy.update",
      ),
      activate(),
    ]);
    const payload = response.request().postDataJSON().payload;
    assert.equal(payload.spaceId, spaceId);
    assert.deepEqual(payload.patch, { handleSmallThings: value });
    const { ok, result, error } = await response.json();
    assert(ok, JSON.stringify(error));
    assert.equal(result.handleSmallThings, value);
    await ready(value);
  };
  await save(false, () => rules.locator("label").filter({ hasText: name }).click());
  await scope("Kestrel").click();
  await page.getByRole("menuitemradio", { name: /Loftline/ }).click();
  await scope("Loftline").waitFor();
  await ready(true);
  await scope("Loftline").click();
  await page.getByRole("menuitemradio", { name: /Kestrel/ }).click();
  await scope("Kestrel").waitFor();
  await ready(false);
  await page.reload();
  await ready(false);
  await save(true, () => toggle.press("Space"));
  await page.reload();
  await ready(true);

  const permissions = page.getByRole("dialog", { name: "Orchestrator permissions", exact: true });
  const openPermissions = () =>
    page.getByRole("button", { name: "Manage existing workers" }).click();
  const mode = permissions.getByLabel("New worker permissions", { exact: true });
  const setMode = async (label: RegExp, runtimeMode: string) => {
    await mode.click();
    const [response] = await Promise.all([
      page.waitForResponse(
        (result) =>
          result.url().endsWith("/api/echo/rpc") &&
          result.request().method() === "POST" &&
          result.request().postDataJSON()?.method === "echo.policy.update",
      ),
      page.getByRole("option", { name: label }).click(),
    ]);
    assert.equal(response.request().postDataJSON().payload.spaceId, spaceId);
    assert.deepEqual(response.request().postDataJSON().payload.patch, {
      threadRuntimeMode: runtimeMode,
    });
    const { ok, result, error } = await response.json();
    assert(ok, JSON.stringify(error));
    assert.equal(result.threadRuntimeMode, runtimeMode);
    await permissions.getByRole("button", { name: "Done", disabled: false }).click();
  };
  await openPermissions();
  await permissions.getByRole("switch", { name, checked: true }).waitFor();
  await setMode(/^Supervised/, "approval-required");
  await page.reload();
  await ready(true);
  await openPermissions();
  assert.match(await mode.innerText(), /Supervised/);
  await setMode(/^Auto\b(?!-)/, "auto");

  const session = "**/api/auth/session*";
  await page.route(session, async (route) => {
    const response = await route.fetch();
    const current = await response.json();
    const withoutWrite = (scope: string) => scope !== "settings:write";
    await route.fulfill({
      response,
      json: {
        ...current,
        scopes: current.scopes.filter(withoutWrite),
        permissions: current.permissions.filter(withoutWrite),
      },
    });
  });
  try {
    await page.reload();
    await rules.getByText(/You need permission to edit settings/).waitFor();
    await rules.getByRole("switch", { name, checked: true, disabled: true }).waitFor();
  } finally {
    await page.unroute(session);
  }

  // The initial snapshot still succeeds when only live updates are unavailable.
  const events = "**/api/echo/events*";
  await page.route(events, (route) => route.abort());
  try {
    await page.reload();
    await rules.getByText(/Reconnect to the Master/).waitFor();
    await rules.getByRole("switch", { name, checked: true, disabled: true }).waitFor();
  } finally {
    await page.unroute(events);
  }
  await ready(true);
  console.log(
    "Verified fixed approvals, automation rollback, keyboard, Space isolation, persistence, read-only access and reconnect.",
  );
}

/** Use the linked Project as the reference for the selected Space at both breakpoints. */
export async function settingsDetailLayout(page: Page, kind: "Space" | "Project") {
  const settings = page.locator("[data-settings-page-scroll]");
  const noun = kind.toLowerCase();
  await settings.getByRole("textbox", { name: kind + " name", exact: true }).waitFor();
  await settings
    .getByRole("button", { name: "Choose a " + noun + " icon file", exact: true })
    .waitFor();
  await settings.evaluate(async (element) => {
    await document.fonts.ready;
    element.scrollTop = 0;
  });
  const measure = async (compact: boolean) => {
    await shot(page, "09-" + noun + "-details" + (compact ? "-compact-light" : ""));
    return settings.evaluate(
      (element, { kind, noun, compact }) => {
        const required = (selector: string, root: Element = element) => {
          const node = root.querySelector(selector);
          if (!node) throw new Error(kind + " settings missing " + selector);
          return node;
        };
        const rect = (node: Element) => node.getBoundingClientRect();
        const scope = required('button[aria-label^="' + kind + ' scope:"]');
        const environment = element.querySelector('button[aria-label^="Environment scope:"]');
        if (Boolean(environment) !== (kind === "Project")) {
          throw new Error("Only native Projects should have an environment selector");
        }
        const detail = kind === "Space" ? required("[data-space-settings-id]") : element;
        const notice = required('[data-slot="alert"][data-variant="info"]', detail);
        if (kind === "Space" && !notice.textContent?.includes("Master")) {
          throw new Error("Space settings should explain Master ownership");
        }
        const group = required('[data-slot="settings-group"]', detail);
        const rows = [...group.querySelectorAll('[data-slot="settings-row"]')].slice(0, 4);
        const labels = rows.map((row) => required("h3", row).textContent?.trim());
        if (labels.join() !== ["Name", kind + " icon", "Pin", "Archive"].join()) {
          throw new Error("Unexpected " + kind + " settings order: " + labels.join());
        }
        const input = required('[data-slot="input-control"]', rows[0]);
        const choose = required('button[aria-label="Choose a ' + noun + ' icon"]', rows[1]);
        const file = required('button[aria-label="Choose a ' + noun + ' icon file"]', rows[1]);
        const preview = [...choose.parentElement!.children].find(
          (item) => item !== choose && item !== file && rect(item).width > 0,
        );
        if (!preview) throw new Error("Missing " + kind + " icon preview");
        const pin = required('[aria-label="Pin ' + noun + '"]', rows[2]);
        const archive = required("button", rows[3]);
        if (archive.textContent?.trim() !== "Archive") throw new Error("Missing Archive control");
        const controls = [input, preview, choose, file, pin, archive];
        for (const item of [scope, ...(environment ? [environment] : []), notice, ...controls]) {
          const box = rect(item);
          if (!box.height || !box.width || box.left < 0 || box.right > innerWidth + 1) {
            throw new Error(
              kind + " settings control hidden or clipped: " + item.outerHTML.slice(0, 120),
            );
          }
        }
        // The Project name, descriptions and notice wrap differently on phones.
        const sentence = rect(scope.closest("p")!);
        return {
          scope: [
            rect(scope).height,
            ...(compact ? [] : [rect(scope).left - rect(group).left]),
          ].map(Math.round),
          notice: [
            rect(notice).width,
            rect(notice).left - rect(group).left,
            rect(notice).top - sentence.bottom,
            rect(group).top - rect(notice).bottom,
            ...(compact ? [] : [rect(notice).height]),
          ].map(Math.round),
          rows: rows.map((row) => {
            const title = rect(required("h3", row));
            const description = rect(required("p", row));
            return [
              title.left - rect(row).left,
              title.top - rect(row).top,
              description.top - title.bottom,
              ...(compact ? [] : [rect(row).height]),
            ].map(Math.round);
          }),
          controls: controls.map((item) => {
            const box = rect(item);
            const row = rect(item.closest('[data-slot="settings-row"]')!);
            return [box.width, box.height, row.right - box.right, row.bottom - box.bottom].map(
              Math.round,
            );
          }),
        };
      },
      { kind, noun, compact },
    );
  };
  const desktop = await measure(false);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  const compact = await measure(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  return { desktop, compact };
}

export async function verifySpaceDirectory(
  { page, narrow }: DemoSession,
  { settings, choices, environment, palette }: WorkspaceControls,
): Promise<void> {
  await choices.nth(5).waitFor();
  await page
    .locator('[data-slot="toast-title"]')
    .filter({ hasText: "Project linked" })
    .first()
    .waitFor({ state: "hidden" });
  await shot(page, "09-your-spaces");
  await settings.getByRole("button", { name: "Add space", exact: true }).click();
  const creation = page.getByRole("dialog", { name: "New Space", exact: true });
  const name = creation.getByLabel("Name", { exact: true });
  const addFolder = creation.getByRole("button", { name: "Add folder", exact: true });
  const repository = creation.getByRole("checkbox", { name: /EchoRendererTest/ });
  await name.fill("Folder from settings");
  await addFolder.click();
  // T3 renders the arrow inside the autocomplete's aria-hidden leading icon.
  await palette.locator('button[aria-label="Back"]').click();
  await palette.waitFor({ state: "hidden" });
  await creation.waitFor();
  assert.equal(await name.inputValue(), "Folder from settings");
  assert(!(await repository.isChecked()));
  const folder = await creation
    .locator("label")
    .filter({ hasText: "EchoRendererTest" })
    .locator("span[title]")
    .getAttribute("title");
  assert(folder);
  await addFolder.click();
  const path = palette.getByPlaceholder("Choose a folder for the new Space");
  await path.fill(folder);
  await path.press("Enter");
  await palette.waitFor({ state: "hidden" });
  assert(await repository.isChecked());
  assert.equal(await name.inputValue(), "Folder from settings");
  await creation.getByRole("button", { name: "Cancel" }).click();
  await creation.waitFor({ state: "hidden" });
  await settings.getByRole("button", { name: "Add space", exact: true }).click();
  assert.equal(await name.inputValue(), "", "Cancelling New Space must discard the draft");
  assert(!(await repository.isChecked()));
  await creation.getByRole("button", { name: "Cancel" }).click();
  await creation.waitFor({ state: "hidden" });
  assert.equal(await environment.count(), 0, "The Space overview must only select a Space");
  await narrow("09-compact-spaces");
}

/** Returns the Kestrel settings address and the scoped Space and Project addresses it was reached through. */
export async function verifyScopedSettings(
  { page, go }: DemoSession,
  { picker, chooseSpace, section, linked, choices, environment }: WorkspaceControls,
) {
  // T3 retains native settings scope between pages. Even a removed machine must
  // leave the Master's full directory and linked Projects accessible.
  const staleMachine = "env_removed_from_demo";
  await go("/settings/spaces?machine=" + staleMachine);
  await choices.nth(5).waitFor();
  assert.equal(await choices.count(), 6);
  assert.equal(await environment.count(), 0);
  await picker.click();
  await page.getByRole("menuitemradio", { name: "All spaces", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("menuitemradio").count(),
    7,
    "A machine hid Spaces from the picker",
  );
  await page.keyboard.press("Escape");
  await chooseSpace("Kestrel");
  await page.reload();
  await linked.waitFor();
  const scopedUrl = new URL(page.url());
  assert.equal(
    scopedUrl.searchParams.get("machine"),
    staleMachine,
    "Choosing a Space reset the native scope",
  );
  const selectedSpaceId = scopedUrl.searchParams.get("spaceId");
  assert(selectedSpaceId);
  const settingsPath = "/settings/spaces?spaceId=" + encodeURIComponent(selectedSpaceId);
  const spaceDetail = await settingsDetailLayout(page, "Space");
  const settingsSearch = page.getByRole("combobox", { name: "Search settings" });
  await settingsSearch.fill("Space accent color");
  await page.locator("#settings-search-result-space-accent").click();
  await page.waitForFunction(() => {
    return !location.hash && document.activeElement?.id === "space-accent";
  });
  assert.deepEqual(
    Object.fromEntries(new URL(page.url()).searchParams),
    Object.fromEntries(scopedUrl.searchParams),
    "Searching Space settings changed the scope",
  );
  await settingsSearch.fill("");
  await linked.waitFor();
  await section
    .getByRole("button", { name: "Project settings for EchoRendererTest", exact: true })
    .click();
  const projectDetail = await settingsDetailLayout(page, "Project");
  const projectUrl = new URL(page.url());
  assert(projectUrl.searchParams.get("project"));
  assert(
    projectUrl.searchParams.get("machine") &&
      projectUrl.searchParams.get("machine") !== staleMachine,
    "Opening a linked Project should target its own machine",
  );
  await environment.click();
  await page.getByRole("menuitemradio", { name: "All environments", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(
    spaceDetail,
    projectDetail,
    "Selected Space settings should match native Project controls and spacing",
  );
  return { settingsPath, scopedUrl, projectUrl };
}

const modelRoles = {
  orchestrator: ["Orchestrator model", "Simulated agent"],
  worker: ["Worker model", "Use Project settings"],
  review: ["Review model", "Use Orchestrator model"],
  action: ["Action questions", "Use Orchestrator model"],
  widget: ["Widget Studio model", "Use Orchestrator model"],
} as const;

/** Pin all of the scope's roles together, then restore their individual defaults. */
async function verifyModelPickers(page: Page, spaceId: string | null) {
  const scope = spaceId ? "space" : "root";
  const target = spaceId ?? "root";
  const roles: (keyof typeof modelRoles)[] = spaceId
    ? ["orchestrator", "worker", "review", "action"]
    : ["orchestrator", "action", "widget"];
  const original = await savedModels(page);
  const expected = { ...original };
  const rows = roles.map((role) => {
    const [title, fallback] = modelRoles[role];
    const row = page.locator(`#${scope}-${role}-model`);
    const picker = row.getByRole("button", { name: title, exact: true, disabled: false });
    const reset = row.getByRole("button", { name: /^Reset / });
    const verify = async (pinned: boolean) => {
      await picker.filter({ hasText: pinned ? "Simulated agent" : fallback }).waitFor();
      await reset.waitFor({ state: pinned ? "visible" : "detached" });
      // The demo model advertises no traits, so it has no effort or fast mode menu.
      assert.equal(await row.locator("[data-composer-control-label]").count(), 0, title);
    };
    const change = async (pin: boolean) => {
      const profile = role === "orchestrator";
      const method = spaceId
        ? "echo.policy.update"
        : profile
          ? "echo.orchestrator.setProfile"
          : "echo.orchestrator.setRootModel";
      const key = profile ? "orchestratorProfile" : `${role}ModelSelection`;
      const value = profile
        ? pin
          ? { provider: "codex", model: "echo-offline", options: [] }
          : { provider: "", model: "" }
        : pin
          ? { instanceId: "codex", model: "echo-offline" }
          : null;
      // Base UI keeps the previous popup mounted during its exit transition.
      // Only the open picker should contain the one ready provider.
      const menu = page.locator(
        '[data-slot="popover-popup"][data-open] [data-model-picker-content]',
      );
      if (pin) {
        await picker.click();
        await menu.locator('[data-model-picker-provider="codex"]').waitFor();
        assert.equal(
          await menu.getByRole("button", { name: /^(Open provider setup|Set up )/ }).count(),
          0,
        );
      }
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/api/echo/rpc") &&
            response.request().method() === "POST" &&
            response.request().postDataJSON()?.method === method,
        ),
        pin ? menu.getByRole("option", { name: /Simulated agent/i }).click() : reset.click(),
      ]);
      const { payload } = response.request().postDataJSON();
      if (spaceId) {
        assert.equal(payload.spaceId, spaceId);
        assert.deepEqual(payload.patch, { [key]: value });
      } else if (profile) {
        assert.equal(payload.spaceId, null);
        assert.deepEqual(payload.profile, value);
      } else {
        assert.deepEqual(payload.override, { role, selection: value });
      }
      const { ok, error } = await response.json();
      assert(ok, JSON.stringify(error));
      if (pin) await menu.waitFor({ state: "detached" });
      await verify(pin);
      expected[target] = { ...expected[target], [key]: value };
      assert.deepEqual(
        await savedModels(page),
        expected,
        `${scope} ${title} changed other model settings`,
      );
    };
    return { change, verify };
  });
  for (const row of rows) await row.verify(false);
  for (const pin of [true, false]) {
    for (const row of rows) await row.change(pin);
    await page.reload();
    for (const row of rows) await row.verify(pin);
  }
  assert.deepEqual(await savedModels(page), original, "Reset did not restore the original models");
}

export async function verifyOrchestratorModelSetting(
  { page, go }: DemoSession,
  { settings }: WorkspaceControls,
  scopedUrl: URL,
  projectUrl: URL,
): Promise<void> {
  // The offline demo has a single ready provider on the Master. Only an
  // unconfigured provider should offer setup instead of that model.
  await go(scopedUrl.pathname + scopedUrl.search);
  const orchestratorModel = settings.locator('[data-slot="settings-row"]').filter({
    has: page.getByRole("heading", { name: "Orchestrator model", exact: true }),
  });
  const configure = orchestratorModel.getByRole("button", { name: "Configure providers" });
  const modelPicker = orchestratorModel.getByRole("button", { name: "Orchestrator model" });
  await configure.or(modelPicker).waitFor();
  const needsSetup = await configure.isVisible();
  if (needsSetup) {
    await configure.click();
    await page.waitForURL((url) => url.pathname === "/settings/providers");
    assert.equal(
      new URL(page.url()).searchParams.get("machine"),
      projectUrl.searchParams.get("machine"),
      "Orchestrator provider setup should select the demo Master",
    );
  } else {
    assert.match(await modelPicker.innerText(), /Simulated agent/i);
  }
  const spaceId = scopedUrl.searchParams.get("spaceId");
  assert(spaceId);
  await go("/settings/spaces?spaceId=" + encodeURIComponent(spaceId) + "#space-models");
  await verifyModelPickers(page, spaceId);
  await go("/settings/spaces#root-models");
  await verifyModelPickers(page, null);
  console.log(
    "Verified seven native model pickers, persisted selections, scope isolation and resets.",
  );
}

async function verifySpaceLimits(page: Page) {
  const limits = page.locator("#space-budgets");
  await limits.getByRole("heading", { name: "Automation limits", exact: true }).waitFor();
  const reset = limits.getByRole("button", { name: "Turn all off" });
  const rounds = limits.locator("input#echo-policy-review-rounds");
  const followUps = limits.locator("input#echo-budget-maxAutoFollowUpsWithoutProgress");
  const ready = (name: string, checked: boolean) =>
    limits.getByRole("switch", { name, checked, disabled: false }).waitFor();
  await ready("Limit Review rounds", false);
  assert.equal(await rounds.inputValue(), "5");
  assert.equal(await followUps.inputValue(), "5");
  await limits.getByRole("button", { name: "Increase Review rounds" }).click();
  assert(await reset.isDisabled());
  await limits.getByRole("switch", { name: "Limit Review rounds" }).click();
  await ready("Limit Review rounds", true);
  assert(await reset.isEnabled(), "A review limit alone should enable Turn all off");
  await limits.getByRole("switch", { name: "Limit Automatic follow-ups" }).click();
  await ready("Limit Automatic follow-ups", true);
  await reset.click();
  await ready("Limit Review rounds", false);
  await ready("Limit Automatic follow-ups", false);
  await page.reload();
  await ready("Limit Review rounds", false);
  assert.equal(await rounds.inputValue(), "6");
  assert.equal(await limits.getByRole("switch", { checked: false }).count(), 5);
  assert(await reset.isDisabled());
}

export async function verifySpaceAutomationSettings(
  { page, go }: DemoSession,
  { linked }: WorkspaceControls,
  settingsPath: string,
): Promise<void> {
  await go(settingsPath);
  await linked.waitFor();
  await verifyWorkerAutomation(page);
  await verifySpaceLimits(page);
  console.log(
    "Verified Master-owned Spaces, native Project scope and shared settings layout on desktop and compact screens.",
  );
}
