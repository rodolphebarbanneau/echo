/** The Orchestrator conversation: its header, details, Orbit panel and behaviour while offline. */
import assert from "node:assert/strict";
import type { EchoSnapshot } from "../../packages/contracts/src/rpc.ts";
import { shot, type Locator, type Page } from "./support.ts";

/** Read the paired server's model choices independently of optimistic Settings updates. */
export async function savedModels(page: Page): Promise<Record<string, object>> {
  const response = await page.request.post(new URL("/api/echo/rpc", page.url()).href, {
    data: { method: "echo.sync.snapshot", payload: {} },
  });
  try {
    assert(response.ok(), `Model snapshot failed with HTTP ${response.status()}`);
    const { result }: { result: EchoSnapshot } = await response.json();
    assert(result.rootModels, "Missing Root model settings");
    const models: Record<string, object> = { root: result.rootModels };
    for (const policy of result.policies) {
      models[policy.spaceId] = {
        orchestratorProfile: policy.orchestratorProfile,
        workerModelSelection: policy.workerModelSelection,
        reviewModelSelection: policy.reviewModelSelection ?? null,
        actionModelSelection: policy.actionModelSelection ?? null,
      };
    }
    return models;
  } finally {
    await response.dispose();
  }
}

/** A stopped host also disconnects T3. The native composer owns that retry. */
export async function verifyOrchestratorHostLoss(
  page: Page,
  base: string,
  stop: () => Promise<void>,
) {
  await page.goto(base + "/echo/orchestrator");
  const chat = page.locator("[data-echo-orchestrator-chat]");
  await chat.waitFor();
  await page.getByRole("button", { name: /waiting on you/ }).waitFor();
  await stop();
  const retry = /^(Retry now|Reconnect)$/;
  await chat
    .locator('[data-slot="composer-banner"]')
    .getByRole("button", { name: retry })
    .waitFor();
  assert.equal(await page.getByRole("button", { name: retry }).count(), 1);
  assert.equal(await page.locator("[data-echo-workspace-disconnected]:visible").count(), 0);
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /Offline fixture|Failed to fetch|Attention required|Configure providers/i,
  );
}

export async function verifyRootBudgets(page: Page, base: string) {
  await page.goto(base + "/settings/spaces#root-budgets");
  const section = page.locator("#root-budgets");
  const name = "Limit Root Wakes / hour";
  const hourly = section.getByRole("switch", { name, exact: true });
  const input = section.locator("input#echo-root-budget-orchestratorRunsPerHour");
  const reset = section.getByRole("button", { name: "Turn all off" });
  await section.getByRole("heading", { name: "Root automation limits" }).waitFor();
  await section.getByRole("switch", { name, checked: false, disabled: false }).waitFor();
  assert.equal(await input.inputValue(), "120");
  await section.getByRole("button", { name: "Increase Root Wakes / hour" }).click();
  assert.equal(await input.inputValue(), "121");
  assert(await reset.isDisabled());
  await hourly.click();
  await section.getByRole("button", { name: "Turn all off", disabled: false }).waitFor();
  await page.reload();
  await section.getByRole("switch", { name, checked: true, disabled: false }).waitFor();
  assert.equal(await input.inputValue(), "121");
  await reset.click();
  await section.getByRole("switch", { name, checked: false, disabled: false }).waitFor();
  await page.reload();
  await section.getByRole("switch", { name, checked: false, disabled: false }).waitFor();
  assert.equal(await input.inputValue(), "121");
}

export async function verifyWorkspacePause(page: Page, base: string) {
  await page.goto(base + "/echo/orchestrator");
  await page.getByRole("button", { name: "Orchestrator permissions", exact: true }).click();
  const permissions = page.getByRole("dialog", { name: "Orchestrator permissions" });
  await permissions.getByLabel("Space", { exact: true }).click();
  await page.getByRole("option", { name: "Loftline", exact: true }).click();
  await permissions.getByRole("switch", { name: "Automate routine worker tasks" }).waitFor();
  await permissions.getByLabel("New worker permissions", { exact: true }).click();
  await page.getByRole("option", { name: /^Supervised/ }).waitFor();
  await page.keyboard.press("Escape");
  await permissions.getByRole("button", { name: "Done" }).click();
  await permissions.waitFor({ state: "hidden" });
  const control = page.locator("[data-echo-automation-control]:visible");
  await control.click();
  await page.locator('[data-echo-automation-action="pause"]').click();
  const paused = page.locator('[role="status"][data-echo-automation-paused]:visible');
  await paused.waitFor();
  await page.goto(base + "/echo/orbit");
  await paused.waitFor();
  await paused.getByRole("button", { name: "Stop all", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await paused.getByRole("button", { name: "Resume", exact: true }).click();
  await paused.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator("[data-orbit-topbar]").waitFor();
  assert.equal(await paused.count(), 0);
  console.log(
    "Verified workspace pause from the Orchestrator, persistent state in Orbit, Stop all confirmation and resume.",
  );
}

/** A lost event stream leaves the snapshot usable. Only the visible conversation shows the warning. */
export async function verifyOrchestratorOffline(page: Page, base: string) {
  const events = "**/api/echo/events*";
  const rpc = "**/api/echo/rpc";
  const banner = page.getByRole("status").filter({ hasText: "Live updates paused" });
  const conversation = page.locator("[data-orbit-conversation-canvas]");
  await page.goto(base + "/echo/orchestrator");
  await page.locator("[data-echo-orchestrator-chat]").waitFor();
  await page.route(events, (route) => route.abort());
  try {
    await page.reload();
    await banner.first().waitFor();
    assert.equal(await banner.count(), 1);
    await page.goto(base + "/echo/orbit");
    await banner.first().waitFor();
    await page.keyboard.press("c");
    await conversation.locator("[data-echo-orchestrator-chat]").waitFor();
    await conversation.getByText("Live updates paused. Reconnecting…").waitFor();
    assert.equal(await banner.count(), 1, "Orbit and the conversation must not both show a banner");

    // Drop the next handshake too. The retained conversation should have one
    // connection notice, without a second alert in the header or a provider setup prompt.
    await page.route(rpc, (route) =>
      route.request().postDataJSON()?.method === "echo.hello" ? route.abort() : route.continue(),
    );
    const disconnected = page.locator("[data-echo-workspace-disconnected]:visible");
    await disconnected.getByText("Showing data from the last sync.").waitFor();
    assert.equal(await disconnected.count(), 1);
    assert.doesNotMatch(
      await conversation.innerText(),
      /Failed to fetch|is offline|Attention required|Configure providers/i,
    );
    await disconnected.getByRole("button", { name: "Retry now" }).click();
    await disconnected.getByText("Check that the workspace host is running.").waitFor();
  } finally {
    await page.unroute(rpc);
    await page.unroute(events);
  }
  await page.locator("[data-echo-workspace-disconnected]").first().waitFor({ state: "hidden" });
  await banner.waitFor({ state: "hidden" });
  await conversation.locator("[data-echo-orchestrator-chat]").waitFor();
  await conversation.getByRole("button", { name: /waiting on you/ }).waitFor();
  console.log(
    "Verified a single stale-data warning in standard and Orbit conversations and reconnect.",
  );
}

export async function verifyOrchestratorHeader(header: Locator) {
  await header.getByRole("button", { name: "Orchestrator permissions", exact: true }).waitFor();
  const status = header.getByRole("button", { name: /waiting on you/ });
  await status.waitFor();
  assert(
    await status.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const next = node.nextElementSibling;
      const end = next
        ? next.getBoundingClientRect().left
        : node.parentElement!.getBoundingClientRect().right;
      return rect.width > 0 && end - rect.right >= 0 && end - rect.right < 40;
    }),
    "Status should sit at the trailing edge of the conversation, beside the controls",
  );
}

/** Both headers should show the same provider label as the native model picker. */
export async function verifyOrchestratorModelLabel(card: Locator) {
  const row = card.getByText("Model", { exact: true }).locator("..");
  await row.getByText("Simulated agent", { exact: true }).waitFor();
}

export async function verifyOrchestratorDetails(
  page: Page,
  header: Locator,
  screenshot: string,
  expected?: "inline" | "popover",
) {
  const toggle = header
    .locator("[data-orchestrator-details]")
    .getByRole("button", { name: "Toggle thread details panel", exact: true });
  await toggle.waitFor();
  const card = page.locator("[data-thread-details-panel] [data-thread-details-card]:visible");
  // T3 defaults to an open inline card on a wide canvas. The popover starts closed.
  if (expected === "inline") await page.locator('[data-thread-details-panel="inline"]').waitFor();
  const initiallyOpen = (await toggle.getAttribute("aria-pressed")) === "true";
  if (!initiallyOpen) await toggle.click();
  await card.getByText("Choose what to show", { exact: true }).waitFor();
  await verifyOrchestratorModelLabel(card);
  const mode = await card.evaluate((element) =>
    element.closest("[data-thread-details-panel]")?.getAttribute("data-thread-details-panel"),
  );
  assert(mode === "inline" || mode === "popover");
  if (expected) assert.equal(mode, expected);
  const bounds = await header.boundingBox();
  assert(bounds);
  await page.waitForFunction(
    ({ header, mode }) => {
      const element = document.querySelector(
        `[data-thread-details-panel="${mode}"] [data-thread-details-card]`,
      );
      if (!element) return false;
      const box = element.getBoundingClientRect();
      const inset = header.x + header.width - box.right;
      return (
        box.width > 220 &&
        box.left >= header.x &&
        inset >= 0 &&
        inset < 32 &&
        box.height > 100 &&
        box.top >= header.y + header.height - 1 &&
        box.bottom <= innerHeight + 1
      );
    },
    { header: bounds, mode },
  );
  await shot(page, screenshot);
  if (mode === "popover") await page.keyboard.press("Escape");
  else await toggle.click();
  await card.waitFor({ state: "hidden" });
  await page.keyboard.press("ControlOrMeta+Shift+b");
  await card.waitFor();
  if (!initiallyOpen) {
    await toggle.click();
    await card.waitFor({ state: "hidden" });
  }
}

/** Orbit should dock surfaces beside the live conversation and retain a sheet on phones. */
export async function verifyOrbitOrchestratorPanel(page: Page) {
  const desktop = page.viewportSize()!;
  const header = page.locator("[data-orbit-topbar]");
  const chat = page.locator("[data-orbit-conversation-canvas] [data-echo-orchestrator-chat]");
  const panel = page.locator("[data-echo-orchestrator-right-panel]");
  const bar = panel.locator("[data-right-panel-tabbar]");
  const divider = page.getByRole("separator", { name: "Resize surface panel" });
  const toggle = "[data-right-panel-toggle]";
  const fullscreen = "[data-orbit-fullscreen-btn]";
  const verifyTools = async (owner: Locator) => {
    for (const selector of [
      toggle,
      fullscreen,
      "[data-orbit-exit-btn]",
      "[data-echo-corner-menu]",
    ]) {
      await owner.locator(selector).waitFor();
      assert.equal(await page.locator(selector + ":visible").count(), 1, "Duplicate " + selector);
    }
  };
  await verifyTools(header);
  await verifyOrchestratorHeader(header);
  await verifyOrchestratorDetails(page, header, "02-orbit-details", "inline");
  const corner = "[data-echo-corner-menu]";
  const closedCorner = await header.locator(corner).boundingBox();
  await header.locator(toggle).click();
  await divider.waitFor();
  const dock = page.locator('aside[aria-label="Orchestrator surfaces"]');
  assert.equal((await dock.boundingBox())!.width, 540, "Use the native thread width in Orbit");
  assert.equal(await divider.getAttribute("aria-valuemin"), "360");
  assert.equal(
    Number(await divider.getAttribute("aria-valuemax")),
    Math.floor(desktop.width * 0.7),
  );
  await verifyTools(bar);
  await verifyOrchestratorHeader(header);
  await verifyOrchestratorDetails(page, header, "02-orbit-details-docked");
  assert.equal(
    (await bar.locator(corner).boundingBox())!.x,
    closedCorner!.x,
    "Window controls moved",
  );
  const assertNeutralDivider = async () => {
    await page.waitForFunction(() => {
      const handle = document.querySelector('[aria-label="Resize surface panel"]');
      const panel = handle?.closest("aside");
      return (
        handle?.firstElementChild &&
        panel &&
        getComputedStyle(handle.firstElementChild).backgroundColor ===
          getComputedStyle(panel).borderLeftColor
      );
    });
  };
  await divider.hover();
  await assertNeutralDivider();
  const [path, tabs, conversation] = await Promise.all([
    header.locator(".ob-crumb").boundingBox(),
    bar.boundingBox(),
    chat.boundingBox(),
  ]);
  assert(path && tabs && conversation);
  assert(path.x + path.width <= tabs.x + 1, "Orbit path overlaps panel tabs");
  assert(conversation.x + conversation.width <= tabs.x + 1, "Panel overlays Orbit chat");
  assert(
    Math.abs(path.y + path.height / 2 - (tabs.y + tabs.height / 2)) <= 1,
    "Misaligned headers",
  );
  assert(Math.abs(tabs.y + tabs.height - conversation.y) <= 1, "Panel adds a second header row");
  await panel.locator('[data-echo-surface-option="history"]').click();
  const history = panel.locator("[data-echo-orchestrator-history]");
  await history.getByText("No previous conversations yet.").waitFor();
  await bar.getByRole("button", { name: "Add panel surface" }).click();
  await page.getByRole("menuitem", { name: /^Actions/ }).click();
  await panel.locator("[data-echo-actions-surface]").waitFor();
  await bar.getByRole("tab", { name: "History" }).click();
  await history.waitFor();
  await divider.press("ArrowLeft");
  assert.equal((await dock.boundingBox())!.width, 564);
  assert(
    await chat.evaluate((element) => {
      const threadId = element.getAttribute("data-side-chat-pane");
      return (
        threadId &&
        Object.keys(localStorage).some(
          (key) =>
            key.startsWith("t3code:preview-panel-width:") &&
            key.endsWith(`:${threadId}`) &&
            localStorage.getItem(key) === "564",
        )
      );
    }),
    "The panel must save each Orchestrator thread's own width",
  );
  await bar.locator(toggle).click();
  await panel.waitFor({ state: "hidden" });
  await header.locator(toggle).click();
  await history.waitFor();
  assert.equal((await dock.boundingBox())!.width, 564, "Reopen at this thread's saved width");
  await divider.press("Home");
  assert.equal((await bar.boundingBox())!.width, tabs.width);
  await assertNeutralDivider();
  await shot(page, "02-orbit-panel-docked");

  await bar.getByLabel("Maximize panel", { exact: true }).click();
  await chat.waitFor({ state: "hidden" });
  assert(Math.abs((await panel.boundingBox())!.width - desktop.width) <= 1);
  await verifyTools(bar);
  await bar.locator(fullscreen + " .lucide-expand").waitFor();
  if (await page.evaluate(() => document.fullscreenEnabled)) {
    await bar.locator(fullscreen).click();
    await bar.locator(fullscreen + " .lucide-shrink").waitFor();
    await bar.locator(fullscreen).click();
    await bar.locator(fullscreen + " .lucide-expand").waitFor();
  }
  await bar.getByLabel("Restore panel size", { exact: true }).click();
  await chat.waitFor();
  await divider.waitFor();
  await page.setViewportSize({ width: 981, height: desktop.height });
  await page.waitForFunction(
    () =>
      document
        .querySelector('[aria-label="Resize surface panel"]')
        ?.getAttribute("aria-valuemax") === "621",
  );
  assert.equal((await dock.boundingBox())!.width, 540, "Still dock at 981px");
  await page.setViewportSize({ width: 980, height: desktop.height });
  await page.getByRole("dialog", { name: "Orchestrator surfaces" }).waitFor();
  await page.setViewportSize(desktop);
  await divider.waitFor();
  await bar.locator(toggle).click();
  await panel.waitFor({ state: "hidden" });
  await verifyTools(header);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-thread-details-panel="inline"]').waitFor({ state: "hidden" });
  await verifyOrchestratorDetails(page, header, "02-orbit-details-phone", "popover");
  await header.locator(toggle).click();
  await page.getByRole("dialog", { name: "Orchestrator surfaces" }).waitFor();
  await history.waitFor();
  assert.equal(await divider.count(), 0, "A mobile sheet cannot have a desktop divider");
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await chat.waitFor();
  await page.setViewportSize(desktop);
  await verifyTools(header);
  console.log("Verified Orbit panel docking, tabs, resize, maximize, fullscreen and mobile sheet.");
}
