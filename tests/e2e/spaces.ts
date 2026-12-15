/** Spaces: their first Board, their Orchestrator and their page in native Settings. */
import type { CdpPage } from "./browser.ts";
import { chooseThreadDestination } from "./navigation.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

const defaultBoardReady = `!document.querySelector('[data-board-setup]') &&
  document.querySelectorAll('[data-board-grid] [data-board-tile]').length === 9 &&
  document.querySelector('[data-board-grid]')?.innerText.includes('Viewer review')`;

export async function verifySpaceSettingsOverview(page: CdpPage, baseUrl: string, spaceId: string) {
  const scopeLayout = async (target: "Project" | "Space") => {
    const first = `button[aria-label="${target} scope: All ${target.toLowerCase()}s"]`;
    const environment = '[data-settings-page-scroll] button[aria-label^="Environment scope:"]';
    assert(await page.waitFor(`document.querySelector('${first}')`), `Missing ${target} selector`);
    assert(
      (await page.eval<boolean>(`Boolean(document.querySelector('${environment}'))`)) ===
        (target === "Project"),
      "The environment selector belongs only on native Project settings",
    );
    return page.eval<string>(`(async () => {
      await document.fonts.ready;
      const owner = document.querySelector('${first}');
      const a = owner.getBoundingClientRect();
      const style = getComputedStyle(owner);
      return JSON.stringify([Math.round(a.x), Math.round(a.y), a.height,
        style.fontSize, style.fontWeight, style.borderRadius]);
    })()`);
  };
  await page.goto(baseUrl + "/settings/projects");
  const projects = await scopeLayout("Project");
  await page.goto(baseUrl + "/settings/spaces");
  const spaces = await scopeLayout("Space");
  assert(
    spaces === projects,
    `Space scope controls differ from Projects: ${spaces} vs ${projects}`,
  );

  const row = `[data-space-settings-choice="${spaceId}"]`;
  const overview = `document.querySelector('${row}')?.innerText.includes('Loftline') &&
    !document.querySelector('[data-space-settings-id]') && !new URLSearchParams(location.search).has('spaceId')`;
  assert(
    await page.waitFor(overview),
    "Unscoped Space settings should list Spaces without selecting one",
  );
  assert(
    await page.eval(`(() => {
    const content = document.querySelector('[data-settings-page-scroll]');
    return ['Choose a space', 'Add space', 'Your spaces'].every(label => content.innerText.includes(label)) &&
      content.querySelector('[data-slot="empty-media"]') && content.querySelector('${row} [data-space-icon]') &&
      content.querySelector('${row} svg.lucide-chevron-right') !== null;
  })()`),
    "Missing Space chooser, creation action, or list row affordances",
  );
  await page.shot("e2e-05c-settings-spaces");

  await page.eval(`document.querySelector('${row}').click()`);
  const details = `document.querySelector('[data-space-settings-id="${spaceId}"]') &&
    new URLSearchParams(location.search).get('spaceId') === '${spaceId}'`;
  assert(await page.waitFor(details), "Choosing a row did not open that Space");
  await page.eval(`document.querySelector('button[aria-label="Space scope: Loftline"]').click()`);
  const options = `Array.from(document.querySelectorAll('[role="menuitemradio"], [role="option"]'))`;
  const all = `${options}.find(el => el.textContent.trim() === 'All spaces')`;
  assert(await page.waitFor(all), "Missing All spaces option");
  const labels = await page.eval<string>(`${options}.map(el => el.textContent).join(' ')`);
  assert(
    labels.includes("Loftline") && !/Echo Orchestrator|Echo Widget - /u.test(labels),
    `Unexpected Space scope choices: ${labels}`,
  );
  await page.eval(`${all}.click()`);
  assert(await page.waitFor(overview), "All spaces did not return to the Space chooser");

  // A stale native scope must survive a round trip through Master-owned Space settings.
  const nativeScope = {
    project: "old-project",
    checkout: "old-checkout",
    machine: "old-environment",
  };
  await page.goto(baseUrl + "/settings/spaces?" + new URLSearchParams(nativeScope));
  assert(await page.waitFor(overview), "An unavailable native checkout hid the Space directory");
  await page.eval(`document.querySelector('${row}').click()`);
  assert(
    await page.waitFor(`${details} && document.querySelector('[aria-label="Space name"]:enabled')`),
    "An unavailable native checkout blocked Space editing",
  );
  await page.eval(`document.querySelector('[data-settings-section="/settings/projects"]').click()`);
  assert(
    await page.waitFor(`location.pathname === '/settings/projects' &&
    document.querySelector('button[aria-label="Environment scope: Unavailable environment"]') &&
    Object.entries(${JSON.stringify(nativeScope)}).every(([key, value]) => new URLSearchParams(location.search).get(key) === value)`),
    "Navigating through a Space changed the native Project, environment or checkout scope",
  );

  // A settings search can target a section before the user has chosen a Space.
  await page.goto(baseUrl + "/settings/spaces#space-boards");
  assert(await page.waitFor(overview), "Unscoped settings target bypassed the Space chooser");
  await page.eval(`document.querySelector('${row}').click()`);
  assert(
    await page.waitFor(`${details} && !location.hash &&
    document.querySelector('#space-boards')?.getBoundingClientRect().top < innerHeight - 80`),
    "Selecting a Space lost the requested Boards section",
  );
}

export async function verifySpaceAppearance(
  page: CdpPage,
  baseUrl: string,
  spaceId: string,
): Promise<void> {
  const description = "Desktop rendering and release readiness";
  const editor = '[aria-label="Space description"]';
  const button = (label: string) =>
    `Array.from(document.querySelectorAll('[data-space-settings-id] button')).find((b) => b.innerText.trim() === '${label}' && !b.disabled)`;
  const name = `document.querySelector('input[aria-label="Space name"]')`;
  const rename = async (value: string, enter: boolean) => {
    await page.eval(`${name}.focus(); ${name}.select()`);
    await page.insertText(value);
    await page.eval(
      enter
        ? `${name}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`
        : `${name}.blur()`,
    );
    assert(
      await page.waitFor(
        `document.querySelector('button[aria-label="Space scope: ${value}"]') && !${name}.disabled`,
      ),
      "Space name was not saved on " + (enter ? "Enter" : "blur"),
    );
  };
  await rename("Loftline Labs", true);
  await rename("Loftline", false);
  await page.eval(
    `document.querySelector('${editor}').focus(); document.querySelector('${editor}').select()`,
  );
  await page.insertText(description);
  await page.eval(`document.querySelector('${editor}').blur()`);
  assert(
    await page.waitFor(
      `document.querySelector('${editor}')?.defaultValue === '${description}' && !document.querySelector('${editor}').disabled`,
    ),
    "Space description was not saved on blur",
  );
  await page.eval(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 384;
    const context = canvas.getContext('2d');
    // Leave the center transparent so a tint behind the artwork is visible in screenshots.
    context.strokeStyle = '#628dff';
    context.lineWidth = 56;
    context.strokeRect(48, 48, canvas.width - 96, canvas.height - 96);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'space.png', {type:'image/png'}));
    const input = document.querySelector('[data-space-image]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  assert(
    await page.waitFor(
      `${button("Save image")} && document.querySelector('img[alt="New Space image preview"]')`,
    ),
    "Space image preview failed",
  );
  await page.eval(`${button("Save image")}.click()`);
  const loaded = `document.querySelector('[data-space-settings-id] [data-space-icon="image"] img')?.naturalWidth === 256`;
  assert(await page.waitFor(loaded), "Space image did not resolve at the stored size");
  await page.goto(baseUrl + "/settings/spaces?spaceId=" + spaceId);
  assert(
    await page.waitFor(
      `${loaded} && document.querySelector('${editor}')?.value === '${description}'`,
    ),
    "Image or description did not survive reload",
  );
  await page.shot("e2e-05-space-image");
  const color = `document.querySelector('button[aria-label="Choose an accent color"]')`;
  await page.eval(`${color}.click()`);
  const swatch = `document.querySelector('button[aria-label="Use color #ec4899"]')`;
  assert(await page.waitFor(swatch), "Space accent palette did not open");
  await page.eval(`${swatch}.click()`);
  assert(
    await page.waitFor(
      `${color}.textContent.includes('#EC4899') && !${color}.disabled && ${loaded}`,
    ),
    "Changing the Space accent did not preserve the image",
  );
  await page.eval(
    `document.querySelector('button[aria-label="Reset accent color to default"]').click()`,
  );
  assert(
    await page.waitFor(
      `${color}.textContent.includes('#6366F1') && !${color}.disabled && ${loaded}`,
    ),
    "Resetting the accent did not preserve the image",
  );
  await page.goto(baseUrl + "/echo/spaces/" + spaceId);
  const settings = 'button[data-echo-space-settings="' + spaceId + '"]';
  assert(
    await page.waitFor(`document.querySelector('${settings}')`),
    "Space header has no settings entry",
  );
  await page.eval(`document.querySelector('${settings}').click()`);
  const search = '[role="combobox"][aria-label="Search settings"]';
  assert(
    await page.waitFor(
      `document.querySelector('${search}') && document.querySelector('[data-space-settings-id]')?.dataset.spaceSettingsId === '${spaceId}'`,
    ),
    "Space header opened the wrong settings",
  );
  await page.eval(`document.querySelector('${search}').focus()`);
  await page.insertText("Space boards");
  const result = "#settings-search-result-space-boards";
  assert(
    await page.waitFor(`document.querySelector('${result}')`),
    "Space boards is missing from native settings search",
  );
  await page.eval(`document.querySelector('${result}').click()`);
  const sectionOpened =
    await page.waitFor(`!location.hash && new URLSearchParams(location.search).get("spaceId") === '${spaceId}' &&
    document.querySelector('#space-boards')?.getBoundingClientRect().top < innerHeight - 80`);
  if (!sectionOpened) {
    await page.shot("settings-search-failure");
    const path = await page.eval("location.pathname + location.search + location.hash");
    throw new Error("Native search lost the Space or did not scroll to its boards at " + path);
  }
  const dailyToggle = '[role="switch"][aria-label="Limit Wakes / day"]:not([data-disabled])';
  const dailyLimit = "input#echo-budget-orchestratorRunsPerDay";
  assert(
    await page.waitFor(
      `document.querySelector('${dailyToggle}')?.getAttribute('aria-checked') === 'false' &&
      document.querySelector('${dailyLimit}:enabled')?.value.replace(/[^0-9]/g, "") === "1000"`,
    ),
    "Daily wake limit should preview 1,000 while off",
  );
  await page.eval(`document.querySelector('${dailyToggle}').click()`);
  assert(
    await page.waitFor(`document.querySelector('${dailyLimit}:enabled')?.clientWidth > 0`),
    "Daily wake limit field should remain editable after opting in",
  );
  await page.shot("e2e-05-search-boards");
  const budget = await page.eval<{ available: number; required: number } | null>(`(() => {
    const input = document.querySelector('${dailyLimit}');
    if (!input) return null;
    const style = getComputedStyle(input);
    const context = document.createElement('canvas').getContext('2d');
    context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const available = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { available, required: context.measureText((1000000).toLocaleString()).width };
  })()`);
  assert(budget, "Daily wake budget field is missing");
  assert(
    budget.available >= budget.required,
    "Daily wake budget clips large values " + JSON.stringify(budget),
  );
  assert(
    await page.waitFor(
      `document.querySelector('${dailyToggle}')?.getAttribute('aria-checked') === 'true'`,
    ),
    "Daily wake budget was not saved",
  );
  await page.eval(`document.querySelector('${dailyToggle}').click()`);
  assert(
    await page.waitFor(
      `document.querySelector('${dailyToggle}')?.getAttribute('aria-checked') === 'false'`,
    ),
    "Daily wake budget did not turn back off",
  );
}

export async function verifySpaceBoardSetup(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // A Space can have real work before its first board is created.
  await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}`, 1000);
  const setupAction = (name: string) =>
    `Array.from(document.querySelectorAll('[data-board-setup] button')).find(b => b.textContent.trim() === '${name}' && !b.disabled)`;
  const chooseDefault = setupAction("Create default board");
  assert(
    await page.waitFor(
      `${chooseDefault} && ${setupAction("Start with blank canvas")} && !document.querySelector('[data-board-tile]')`,
    ),
    "A new Space should offer both board choices before placing any widgets",
  );
  await page.shot("e2e-04-space-board-setup");
  await page.eval(`${chooseDefault}.click()`);
  assert(
    await page.waitFor(defaultBoardReady),
    "The default board should include the existing goal and all nine Space widgets",
  );
  // Scope, tabs and settings stay visible without adding a separate settings tab.
  await page.shot("e2e-04-space-board");
  const spaceBoardCheck = await page.eval<{
    hasGoal: boolean;
    headerText: string;
  }>(`(() => ({
    hasGoal: document.body.innerText.includes('Viewer review'),
    headerText: document.querySelector('nav[aria-label="Board path"]')?.innerText ?? '',
  }))()`);
  assert(spaceBoardCheck.hasGoal, "Space board missing created goal");
  assert(
    !spaceBoardCheck.headerText.includes("Settings and rules") &&
      spaceBoardCheck.headerText.includes("Loftline") &&
      !spaceBoardCheck.headerText.includes("/"),
    `Expected Space identity followed by board tabs: ${JSON.stringify(spaceBoardCheck)}`,
  );
}

export async function verifySpaceOrchestrator(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  await chooseThreadDestination(page, "Orchestrator");
  const spaceOrchReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-view][data-echo-orch-scope="${seeded.spaceId}"] [contenteditable="true"]'))`,
    12_000,
  );
  assert(spaceOrchReady, "Native picker did not resolve the Space Orchestrator");
  await page.eval(`(() => {
    const toggle = document.querySelector('[data-right-panel-toggle]');
    if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
  })()`);
  await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-surface-launcher], [data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`,
    5_000,
  );
  await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
  await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`,
    5_000,
  );
  await sleep(250);
  const spaceOrchCheck = await page.eval<{
    hasBackBoardBtn: boolean;
    hasThreadCrumb: boolean;
    headerTop: number;
    tabbarTop: number;
    headerHeight: number;
    tabbarHeight: number;
  }>(`(() => {
    const view = document.querySelector('[data-echo-orchestrator-view]');
    const header = view?.querySelector('header');
    const current = header?.querySelector('nav[aria-label="Orchestrator path"] [aria-current="page"]');
    const tabbar = view?.querySelector('[data-right-panel-tabbar]');
    const hr = header?.getBoundingClientRect();
    const tr = tabbar?.getBoundingClientRect();
    return {
      hasBackBoardBtn: Array.from(header?.querySelectorAll('button') ?? []).some((b) => (b.textContent ?? '').trim() === 'Board'),
      hasThreadCrumb: current?.textContent.trim() === 'Orchestrator' && Boolean(current.querySelector('[data-echo-orchestrator-switcher] .lucide-chevron-down')),
      headerTop: Math.round(hr?.top ?? -1),
      tabbarTop: Math.round(tr?.top ?? -1),
      headerHeight: Math.round(hr?.height ?? -1),
      tabbarHeight: Math.round(tr?.height ?? -1),
    };
  })()`);
  assert(
    !spaceOrchCheck.hasBackBoardBtn &&
      spaceOrchCheck.hasThreadCrumb &&
      spaceOrchCheck.headerTop === spaceOrchCheck.tabbarTop &&
      Math.abs(spaceOrchCheck.headerHeight - spaceOrchCheck.tabbarHeight) <= 1,
    `Space OrchestratorView header check failed: ${JSON.stringify(spaceOrchCheck)}`,
  );
  await page.shot("e2e-04c-space-orchestrator");
  // Return to Space Board for remaining space board checks
  await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}`, 800);
  assert(
    await page.waitFor(defaultBoardReady),
    "Reopening the Space should keep the selected default board",
  );
}

export async function verifySpaceRulesInSettings(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // Space rules belong to the native Settings page alongside the rest of the Space configuration.
  await page.goto(`${baseUrl}/settings/spaces?spaceId=${seeded.spaceId}`);
  assert(
    await page.waitFor(
      `document.querySelector('[data-app-modal] [data-space-settings-id="${seeded.spaceId}"]')`,
    ),
    "The selected Space did not finish loading in Settings",
  );
  await page.shot("e2e-05-rules");
  const spaceSettingsInfo = await page.eval<{
    pathname: string;
    inSettingsModal: boolean;
    breadcrumbText: string;
    text: string;
  }>(`(() => ({
    pathname: location.pathname,
    inSettingsModal: Boolean(document.querySelector('[data-app-modal]')),
    breadcrumbText: document.querySelector('[data-app-modal] header nav')?.textContent ?? '',
    text: document.querySelector('[data-app-modal]')?.innerText ?? '',
  }))()`);
  assert(
    spaceSettingsInfo.pathname === "/settings/spaces" &&
      spaceSettingsInfo.inSettingsModal &&
      spaceSettingsInfo.breadcrumbText.includes("Spaces") &&
      (await page.eval<boolean>(
        `Boolean(document.querySelector('[data-space-settings-id="${seeded.spaceId}"]'))`,
      )),
    `Space rules did not open inside Settings -> Spaces overlay: ${JSON.stringify(spaceSettingsInfo)}`,
  );
  await page.eval(`(() => {
    const vp = document.querySelector('[data-app-modal] [data-settings-page-scroll]');
    if (vp) vp.scrollTop = vp.scrollHeight;
  })()`);
  await sleep(300);
  await page.shot("e2e-05b-rules-bottom");
  assert(
    !spaceSettingsInfo.text.includes("ActionGate"),
    "Rules in Settings -> Spaces still leaks 'ActionGate' jargon!",
  );
  assert(
    spaceSettingsInfo.text.includes("Automate routine worker tasks") &&
      spaceSettingsInfo.text.includes("Always requires approval") &&
      (await page.eval<boolean>(
        `document.querySelectorAll('#space-rules [role="switch"]').length === 1`,
      )),
    "Settings should distinguish editable worker automation from mandatory approvals",
  );
  assert(
    spaceSettingsInfo.text.includes("Always run typecheck before proposing a merge"),
    "Manually created rule missing in Settings -> Spaces",
  );
}
