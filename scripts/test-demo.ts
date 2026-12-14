/** Validate the same seeded workspace users get from npm run demo, with a disposable profile. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { seedAndPairDemo } from "./demo.ts";
import { launchFixture } from "./fixture-provider.ts";
import { verifyFixtureTurns } from "./fixture-turns.ts";
import { offlineEnvironment } from "./offline-environment.ts";
import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type {
  Browser,
  Page,
  Locator,
} from "../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { findBrowserExecutable, offlineBrowserArgs } from "./test-browser.ts";
import { getFreePort } from "./server-process.ts";

const { chromium } = createRequire(
  new URL("../.build/t3code/apps/desktop/package.json", import.meta.url),
)("playwright-core");
const port = await getFreePort();
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-check-"));
const artifacts = Path.resolve(process.env.ECHO_E2E_SHOTS_DIR || ".build/demo-check");
Fs.mkdirSync(artifacts, { recursive: true });
const launchDemo = () => launchFixture(home, port);
let server = launchDemo();
const stopServer = () => server.finish();
let browser: Browser | undefined;
let page: Page | undefined;
const errors: string[] = [];
const shot = async (label: string) => {
  await page!.screenshot({ path: Path.join(artifacts, label + ".png"), animations: "disabled" });
};
// Hold the two real startup boundaries so even a fast local build paints each state.
async function verifyStartup(page: Page, base: string, view: "board" | "orbit") {
  const script = Promise.withResolvers<void>();
  const snapshot = Promise.withResolvers<void>();
  const js = "**/*.js";
  const rpc = "**/api/echo/rpc";
  await page.route(js, async (route) => {
    await script.promise;
    await route.continue();
  });
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method === "echo.sync.snapshot") await snapshot.promise;
    await route.continue();
  });
  try {
    await page.goto(base + (view === "board" ? "/echo" : "/echo/orbit"), { waitUntil: "commit" });
    const tile = page.locator("#boot-shell-card");
    await tile.waitFor();
    assert(
      await tile.evaluate((el) => {
        const card = el.getBoundingClientRect();
        const mark = el.querySelector("#boot-shell-logo")!.getBoundingClientRect();
        const style = getComputedStyle(el);
        return (
          card.width === 80 && card.height === 80 && parseFloat(style.borderRadius) > 0 &&
          style.borderWidth === "0px" && style.boxShadow === "none" &&
          style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          mark.width === 52 && mark.height === 52 &&
          card.left + card.right === innerWidth && card.top + card.bottom === innerHeight &&
          mark.left + mark.right === innerWidth && mark.top + mark.bottom === innerHeight
        );
      }),
      "Splash should center the 52px Echo mark inside an 80px borderless, rounded tile",
    );
    await shot("00-" + view + "-splash");
    const frames = await page.evaluateHandle(() => {
      const state = { repeatedLogo: false, frame: 0 };
      const sample = () => {
        const splash = document.querySelector("#boot-shell");
        const largeMark = [...document.querySelectorAll('svg[viewBox="17 17 86 86"]')].some(
          (el) => !splash?.contains(el) && el.getBoundingClientRect().width > 40,
        );
        state.repeatedLogo ||= largeMark || Boolean(splash && document.querySelector("[data-app-sidebar]"));
        state.frame = requestAnimationFrame(sample);
      };
      sample();
      return state;
    });
    script.resolve();
    const pending = page.locator(view === "board" ? "[data-board-loading]" : "[data-orbit-loading]");
    await pending.getByRole("status").waitFor();
    assert.equal(await page.locator("#boot-shell").count(), 0);
    if (view === "board") {
      const sidebar = page.locator("[data-app-sidebar]");
      await sidebar.waitFor();
      assert.equal(await sidebar.locator('[data-sidebar-section="spaces"]').count(), 0);
      assert.equal(await page.getByRole("button", { name: "Edit the board" }).count(), 0);
    }
    await shot("00-" + view + "-loading");
    snapshot.resolve();
    await pending.waitFor({ state: "detached" });
    await page.locator(view === "board" ? "[data-board-grid]" : "[data-orbit-canvas]").waitFor();
    const repeated = await frames.evaluate((state) => {
      cancelAnimationFrame(state.frame);
      return state.repeatedLogo;
    });
    await frames.dispose();
    assert(!repeated, "Echo logo flashed again while loading " + view);
  } finally {
    script.resolve();
    snapshot.resolve();
    await page.unroute(js);
    await page.unroute(rpc);
  }
}

/** Render large queues through the real snapshot decoder and native scroll viewport.
 * These synthetic rows exist only in the browser, never in the demo database. */
async function verifyQueueSizes(page: Page, base: string) {
  const rpc = "**/api/echo/rpc";
  const digest = "a".repeat(64);
  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  let imageRequests = 0;
  let size = 0;
  await page.route(rpc, async (route) => {
    const request = route.request().postDataJSON();
    if (request?.method === "echo.spaces.getImage" && request.payload?.digest === digest) {
      imageRequests++;
      // Exercise both an interrupted read and a payload the browser cannot decode.
      const result = imageRequests === 1 ? null : { pngBase64: imageRequests === 2 ? "AA==" : pngBase64 };
      return route.fulfill({ json: { ok: true, result } });
    }
    if (request?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    if (size === 1) body.result.spaces[0].icon = { kind: "image", digest };
    const source = body.result.actions.find(
      (action: { status: string }) => action.status === "open",
    );
    body.result.actions = Array.from({ length: size }, (_, i) => ({
      ...source,
      id: "act_queue_" + String(i).padStart(3, "0"),
      ask: "Decision " + (i + 1),
    }));
    await route.fulfill({ response, json: body });
  });
  const sidebar = page.locator("[data-app-sidebar]");
  const queue = sidebar.locator('[data-sidebar-section="actions"]');
  const rows = queue.locator('li[data-echo-outline-key]:not([inert]) [data-sidebar-row^="action:"]');
  const header = queue.locator('[data-sidebar-row="section:actions"]');
  try {
    for (size of [0, 1, 8, 50, 500]) {
      await page.goto(base + "/echo");
      await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
      if (size === 1) {
        await page.waitForFunction(() =>
          document.querySelector<HTMLImageElement>(
            '[data-app-sidebar] [data-sidebar-section="spaces"] [data-space-icon="image"] img',
          )?.naturalWidth === 256,
        );
        assert.equal(imageRequests, 3, "Space icons should share retries and recover after a decode failure");
      }
      assert.equal(await rows.count(), size, "All open Actions should be reachable in one list");
      if (!size) {
        assert.equal(await queue.count(), 0);
        continue;
      }
      assert.equal((await header.innerText()).replace(/\D/g, ""), String(size));
      assert.equal(
        await queue.getByRole("listitem").last().getAttribute("aria-posinset"),
        String(size),
      );
      if (size < 50) continue;
      const middle = rows.nth(size / 2);
      await middle.evaluate((button) => button.scrollIntoView({ block: "start" }));
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const position = await middle.boundingBox();
      assert(position && position.y >= 0);
      assert(
        await header.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
        "The pending header must stay clickable during scrolling",
      );
      if (size === 500) await shot("01-queue-mid");
      await header.click();
      await rows.first().waitFor({ state: "detached" });
      const spaces = await sidebar.locator('[data-sidebar-row="section:spaces"]').boundingBox();
      assert(spaces && spaces.y >= 0 && spaces.y < 440, "Collapsing should reveal Spaces");
      if (size === 500) await shot("01-queue-collapsed");
      await header.click();
      await middle.waitFor();
      const restored = await middle.boundingBox();
      assert(
        restored && Math.abs(restored.y - position.y) < 4,
        `Queue anchor changed from ${position.y} to ${restored?.y} at ${size} rows`,
      );
      await rows.last().scrollIntoViewIfNeeded();
      assert.match(await rows.last().innerText(), new RegExp("Decision " + size));
    }
  } finally {
    await page.unroute(rpc);
    await page.goto(base + "/echo");
  }
  await rows.nth(6).waitFor();
  const ids = await rows.evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-sidebar-row")!.slice(7)),
  );
  const search = sidebar.locator('input[type="search"]');
  await search.fill("Zero-downtime canary");
  await sidebar
    .locator('[data-sidebar-row^="goal:"]')
    .filter({ hasText: "Kestrel" })
    .first()
    .waitFor();
  assert.equal(await sidebar.getByText("No results", { exact: true }).count(), 0);
  await search.fill("");
  await search.fill("Publish @loftline");
  await rows.nth(1).waitFor({ state: "detached" });
  await rows.first().click();
  const pager = (index: number) =>
    page.getByRole("group", { name: `Action ${index} of ${ids.length} · Root` });
  await pager(1).waitFor();
  assert.equal(await rows.count(), ids.length);
  assert.equal(await search.inputValue(), "");
  assert(await pager(1).getByRole("button", { name: "Previous action" }).isDisabled());
  await page.goBack();
  await sidebar.locator('[data-sidebar-section="actions"]').waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>('[data-app-sidebar] input[type="search"]')?.value ===
      "Publish @loftline",
  );
  await search.fill("");
  await rows.nth(1).waitFor();
  await rows.first().click();
  await pager(1).waitFor();
  await page.keyboard.press("j");
  await pager(2).waitFor();
  assert.equal(new URL(page.url()).pathname, "/echo/actions/" + ids[1]);
  await page.reload();
  await pager(2).waitFor();
  assert.equal(await rows.count(), ids.length);
  await shot("01-root-queue-detail");
  await page.keyboard.press("k");
  await pager(1).waitFor();
  await page.keyboard.press("e");
  await page.getByRole("menuitem").first().click();
  await page.waitForURL((url) => url.pathname === "/echo/actions/" + ids[1]);
  await page.getByRole("group", { name: `Action 1 of ${ids.length - 1} · Root` }).waitFor();
  assert.equal(await rows.count(), ids.length - 1);
  assert.equal(await sidebar.locator('[data-sidebar-section="snoozed"]').count(), 0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await pager(1).waitFor();
  assert.equal(new URL(page.url()).pathname, "/echo/actions/" + ids[0]);
  assert.equal(await rows.count(), ids.length);
  const inlineSnooze = async (position: number) => {
    const row = queue.getByRole("listitem").nth(position);
    await row.hover();
    await row.getByRole("button", { name: "Snooze action", exact: true }).click();
    await page.getByRole("menuitem").first().click();
  };
  await page.getByRole("button", { name: "Undo", exact: true }).waitFor({ state: "detached" });
  await inlineSnooze(0);
  await page.waitForURL((url) => url.pathname === "/echo/actions/" + ids[1]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await pager(1).waitFor();
  await inlineSnooze(1);
  await page.getByRole("group", { name: `Action 1 of ${ids.length - 1} · Root` }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/echo/actions/" + ids[0]);
  const woke = await page.evaluate(async (id) => {
    const response = await fetch("/api/echo/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        method: "echo.actions.wake",
        payload: { mutationId: crypto.randomUUID(), actionId: id },
      }),
    });
    return (await response.json()).ok;
  }, ids[1]);
  assert(woke);
  await pager(1).waitFor();
  console.log(
    "Verified keyboard and inline snooze, cross-Space auto-advance, sibling stability and Undo.",
  );
  await page.goto(base + "/echo");
  await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
  console.log(
    "Verified global queue position across search, return, different Spaces, J/K and reload.",
  );
  console.log(
    "Verified 0, 1, 8, 50 and 500 Actions, sticky header, collapse and scroll restoration.",
  );
}

// T3 paints glass on the card with attached options and on the shell or host
// pseudo-element otherwise. A hidden pseudo-element can still report a blur.
async function verifyComposerGlass(content: Locator) {
  assert(await content.evaluate((element) => {
    const shell = element.closest('[data-slot="composer-shell"]');
    if (!shell) return false;
    for (let node: Element | null = element; node; node = node.parentElement) {
      for (const pseudo of [null, "::before"]) {
        const style = getComputedStyle(node, pseudo);
        if (style.display !== "none" && (!pseudo || style.content !== "none") &&
            style.backdropFilter.includes("blur(")) return true;
      }
      if (node === shell) break;
    }
    return false;
  }), "The composer should paint T3's glass surface over the content");
}

async function verifyMinimizedComposer(page: Page, variant: "board" | "orbit") {
  const pill = page.locator("[data-echo-floating-composer-pill]:visible");
  await verifyComposerGlass(pill);
  const attributes = variant === "orbit"
    ? "[data-orbit-conv-toggle]"
    : "[data-board-orchestrator-open][data-board-orchestrator-input]";
  const trigger = pill.locator("button[data-echo-floating-composer-trigger]" + attributes);
  await trigger.waitFor();
  assert(await trigger.isEnabled(), "The compact composer must open the conversation");
  assert.equal(await pill.locator("[data-echo-floating-composer-trigger]").count(), 1);
  assert.equal(await pill.locator('[contenteditable="true"], textarea, [aria-label="Send message"]').count(), 0);
  await trigger.locator("[data-echo-composer-status]").filter({ hasText: /\S/ }).waitFor();
  assert(await pill.evaluate((element) => {
    const mic = element.querySelector("[data-echo-floating-composer-mic]");
    const arrow = element.querySelector("[data-echo-composer-arrow]");
    if (!mic || !arrow) return false;
    const bounds = mic.getBoundingClientRect();
    const target = arrow.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return element.getBoundingClientRect().width <= 30 * rem &&
      bounds.width > 0 && bounds.width === bounds.height &&
      bounds.width === target.width && bounds.height === target.height &&
      parseFloat(getComputedStyle(mic).borderTopLeftRadius) >= bounds.width / 2;
  }), "The compact pill should have a round microphone matching the conversation arrow");
  return trigger;
}

// The evidence border must fade out before the rounded reply meets the
// controls. Measure the actual corner, including wrapped or expanded controls.
async function verifyActionReplyCorners(page: Page) {
  await page.waitForFunction(() => {
    const viewport = document.querySelector('[data-action-scroll] > [data-slot="scroll-area-viewport"]');
    const reply = document.querySelector("[data-action-footer] [data-action-reply]");
    if (!viewport || !reply) return false;
    const mask = getComputedStyle(viewport).maskImage;
    const stop = Number(mask.match(/([\d.]+)px/)?.[1]);
    const radius = parseFloat(getComputedStyle(reply).borderBottomLeftRadius);
    const gap = viewport.getBoundingClientRect().bottom - reply.getBoundingClientRect().bottom;
    return mask.includes("linear-gradient") && Math.abs(stop - (gap + radius)) <= 1;
  }, undefined, { timeout: 5000 });
}

async function verifyActionComposerScroll(page: Page) {
  const selector = '[data-action-scroll] [data-slot="scroll-area-viewport"]';
  const viewport = page.locator(selector).first();
  const reply = page.locator("[data-action-reply]");
  const editor = reply.locator("textarea");
  const waitForEnd = () => page.waitForFunction((selector) => {
    const view = document.querySelector(selector);
    return view && view.scrollHeight > view.clientHeight &&
      view.scrollHeight - view.scrollTop - view.clientHeight <= 1;
  }, selector);
  const options = page.getByRole("group", { name: "Action options" });
  await options.waitFor();
  await verifyComposerGlass(reply);
  await waitForEnd();
  assert(await reply.evaluate((element) => element.closest(".chat-composer-lane") !== null));
  assert(await viewport.evaluate((view) =>
    view.scrollHeight > view.clientHeight && view.getBoundingClientRect().bottom >= innerHeight - 1
  ), "Approval evidence should scroll behind the composer to the bottom of the window");

  // Neither the short options list nor the empty editor should absorb wheel events.
  for (const target of [options, editor]) {
    await target.hover();
    await viewport.evaluate((view) => { view.scrollTop = 0; });
    await page.mouse.wheel(0, 100);
    await page.waitForFunction((selector) => (document.querySelector(selector)?.scrollTop ?? 0) > 0, selector);
  }
  await page.mouse.wheel(0, 3000);
  await waitForEnd();
  const end = await page.locator("[data-action-side-chat]").boundingBox();
  const footer = await page.locator("[data-action-footer]").boundingBox();
  assert(end && footer && end.y + end.height <= footer.y + 1, "The composer covers the final Action controls");
  await verifyActionReplyCorners(page);
  await shot("10-action-composer-end");
  const rule = page.locator("[data-action-footer]").getByRole("checkbox", { name: /Do this yourself next time/ });
  await rule.click();
  await page.locator("[data-action-controls]").getByRole("textbox").waitFor();
  await verifyActionReplyCorners(page);
  await rule.click();
  await verifyActionReplyCorners(page);

  // Growing the composer should follow the end. A scrollable draft then owns
  // wheel input until it runs out of room in the direction of travel.
  await editor.fill("One more line\n".repeat(18));
  await page.waitForFunction(() => {
    const field = document.querySelector("[data-action-reply] textarea");
    return field && field.scrollHeight > field.clientHeight;
  });
  await waitForEnd();
  await editor.hover();
  await editor.evaluate((field) => { field.scrollTop = field.scrollHeight; });
  const position = await viewport.evaluate((view) => view.scrollTop);
  await page.mouse.wheel(0, -60);
  await page.waitForFunction(() => {
    const field = document.querySelector("[data-action-reply] textarea");
    return field && field.scrollTop + field.clientHeight < field.scrollHeight - 1;
  });
  assert.equal(await viewport.evaluate((view) => view.scrollTop), position,
    "Scrolling a long draft also scrolled the evidence");
  await editor.fill("");
  await viewport.evaluate((view) => { view.scrollTop = 0; });
}

async function verifyHoverControl(target: Locator, label: string) {
  await target.hover();
  assert(
    await target.evaluate((row, label) => {
      const card = row.parentElement;
      if (!card) return false;
      const control = card.querySelector(`button[aria-label="${label}"]`);
      if (!control) return false;
      const rect = card.getBoundingClientRect();
      const button = control.getBoundingClientRect();
      return (
        button.width > 0 &&
        button.left >= rect.left &&
        button.right <= rect.right &&
        button.top >= rect.top &&
        button.bottom <= rect.bottom
      );
    }, label),
    label + " should stay inside its card",
  );
}

async function scopePickerLayout(popup: Locator, count = 2) {
  return popup.evaluate((element, count) => {
    const rect = element.getBoundingClientRect();
    const search = element.querySelector("input")!.getBoundingClientRect();
    const rows = [...element.querySelectorAll('[role="option"]')]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    const options = rows.slice(0, count).map((row) => {
      const box = row.getBoundingClientRect();
      const label = row.querySelector('[data-slot="combobox-item-content"] > span.truncate')!;
      return {
        top: Math.round(box.top - rect.top),
        height: Math.round(box.height),
        indent: Math.round(label.getBoundingClientRect().left - rect.left),
        selected: row.getAttribute("aria-selected") === "true",
        badge: Boolean(row.querySelector("svg.lucide-check")),
      };
    });
    return {
      width: Math.round(rect.width),
      inputHeight: Math.round(search.height),
      inputInset: Math.round(search.left - rect.left),
      options,
    };
  }, count);
}

/** Starts and finishes in the seeded Kestrel Space settings with automation on. */
async function verifyWorkerAutomation(page: Page) {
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
  assert.equal(await rules.getByRole("switch").count(), 1, "Fixed approvals must not look editable");
  await rules.getByText("Always requires approval", { exact: true }).waitFor();
  await rules.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot("09-worker-automation");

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
      page.waitForResponse((response) =>
        response.url().endsWith("/api/echo/rpc") && response.request().method() === "POST" &&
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
  console.log("Verified fixed approvals, automation rollback, keyboard, Space isolation, persistence, read-only access and reconnect.");
}

/** Use the linked Project as the reference for the selected Space at both breakpoints. */
async function settingsDetailLayout(page: Page, kind: "Space" | "Project") {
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
    await shot("09-" + noun + "-details" + (compact ? "-compact-light" : ""));
    return settings.evaluate((element, { kind, noun, compact }) => {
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
          throw new Error(kind + " settings control hidden or clipped: " + item.outerHTML.slice(0, 120));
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
          return [box.width, box.height, row.right - box.right, row.bottom - box.bottom].map(Math.round);
        }),
      };
    }, { kind, noun, compact });
  };
  const desktop = await measure(false);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  const compact = await measure(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  return { desktop, compact };
}

/** A lost event stream leaves the snapshot usable. Only the visible conversation shows the warning. */
async function verifyOrchestratorOffline(page: Page, base: string) {
  const events = "**/api/echo/events*";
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
  } finally {
    await page.unroute(events);
  }
  await banner.waitFor({ state: "hidden" });
  await conversation.locator("[data-echo-orchestrator-chat]").waitFor();
  console.log("Verified a single stale-data warning in standard and Orbit conversations and reconnect.");
}

async function verifyOrchestratorHeader(header: Locator) {
  const status = header.getByRole("button", { name: /waiting on you/ });
  await status.waitFor();
  assert(await status.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const next = node.nextElementSibling;
    const end = next ? next.getBoundingClientRect().left : node.parentElement!.getBoundingClientRect().right;
    return rect.width > 0 && end - rect.right >= 0 && end - rect.right < 40;
  }), "Status should sit at the trailing edge of the conversation, beside the controls");
}

async function verifyOrchestratorDetails(
  page: Page,
  header: Locator,
  screenshot: string,
  expected?: "inline" | "popover",
) {
  const toggle = header.locator("[data-orchestrator-details]")
    .getByRole("button", { name: "Toggle thread details panel", exact: true });
  await toggle.waitFor();
  const card = page.locator('[data-thread-details-panel] [data-thread-details-card]:visible');
  // T3 defaults to an open inline card on a wide canvas. The popover starts closed.
  if (expected === "inline") await page.locator('[data-thread-details-panel="inline"]').waitFor();
  const initiallyOpen = await toggle.getAttribute("aria-pressed") === "true";
  if (!initiallyOpen) await toggle.click();
  await card.getByText("Choose what to show", { exact: true }).waitFor();
  const mode = await card.evaluate((element) =>
    element.closest("[data-thread-details-panel]")?.getAttribute("data-thread-details-panel"));
  assert(mode === "inline" || mode === "popover");
  if (expected) assert.equal(mode, expected);
  const bounds = await header.boundingBox();
  assert(bounds);
  await page.waitForFunction(({ header, mode }) => {
    const element = document.querySelector(`[data-thread-details-panel="${mode}"] [data-thread-details-card]`);
    if (!element) return false;
    const box = element.getBoundingClientRect();
    const inset = header.x + header.width - box.right;
    return box.width > 220 && box.left >= header.x && inset >= 0 && inset < 32 &&
      box.height > 100 && box.top >= header.y + header.height - 1 && box.bottom <= innerHeight + 1;
  }, { header: bounds, mode });
  await shot(screenshot);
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
async function verifyOrbitOrchestratorPanel(page: Page) {
  const desktop = page.viewportSize()!;
  const header = page.locator("[data-orbit-topbar]");
  const chat = page.locator("[data-orbit-conversation-canvas] [data-echo-orchestrator-chat]");
  const panel = page.locator("[data-echo-orchestrator-right-panel]");
  const bar = panel.locator("[data-right-panel-tabbar]");
  const divider = page.getByRole("separator", { name: "Resize surface panel" });
  const toggle = "[data-right-panel-toggle]";
  const fullscreen = "[data-orbit-fullscreen-btn]";
  const verifyTools = async (owner: Locator) => {
    for (const selector of [toggle, fullscreen, "[data-orbit-exit-btn]", "[data-echo-corner-menu]"]) {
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
  await verifyTools(bar);
  await verifyOrchestratorHeader(header);
  await verifyOrchestratorDetails(page, header, "02-orbit-details-docked");
  assert.equal((await bar.locator(corner).boundingBox())!.x, closedCorner!.x, "Window controls moved");
  const assertNeutralDivider = async () => {
    await page.waitForFunction(() => {
      const handle = document.querySelector('[aria-label="Resize surface panel"]');
      const panel = handle?.closest("aside");
      return handle?.firstElementChild && panel &&
        getComputedStyle(handle.firstElementChild).backgroundColor === getComputedStyle(panel).borderLeftColor;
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
  assert(Math.abs(path.y + path.height / 2 - (tabs.y + tabs.height / 2)) <= 1, "Misaligned headers");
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
  assert((await bar.boundingBox())!.width > tabs.width, "Keyboard resize did not widen Orbit panel");
  await divider.press("Home");
  assert.equal((await bar.boundingBox())!.width, tabs.width);
  await assertNeutralDivider();
  await shot("02-orbit-panel-docked");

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

async function verifyTitleMenus(page: Page, base: string) {
  const title = page.locator('[aria-current="page"] [data-echo-title-switcher]');
  const popup = page.locator("[data-breadcrumb-picker]");
  const options = popup.getByRole("option");
  async function switchTo(from: string, search: string, expectedCount?: number) {
    await title.filter({ hasText: from }).click();
    await options.first().waitFor();
    if (expectedCount !== undefined) assert.equal(await options.count(), expectedCount);
    await popup.locator("input").fill(search);
    await options.filter({ hasText: search }).first().waitFor();
    await popup.locator("input").press("Enter");
    await title.filter({ hasText: search }).waitFor();
    await popup.waitFor({ state: "hidden" });
  }
  const sidebar = page.locator("[data-app-sidebar]");
  const rows = sidebar.locator('[data-sidebar-row^="action:"]');
  const row = rows.filter({ hasText: "Publish @loftline" }).first();
  const actionId = (await row.getAttribute("data-sidebar-row"))!.slice("action:".length);
  const spaceId = await sidebar
    .locator('button[data-space-id][title="Loftline"]')
    .getAttribute("data-space-id");
  assert(spaceId);
  const count = await rows.count();
  await row.click();
  await switchTo("Publish @loftline", "Configure staging canary", count);
  await page
    .getByRole("group", { name: new RegExp("of " + count + " · Root$") })
    .first()
    .waitFor();
  await page.goBack();
  await title.filter({ hasText: "Publish @loftline" }).waitFor();
  await page.goto(base + "/echo/orbit/actions/" + actionId);
  await switchTo("Publish @loftline", "Drop WebGL", 4);
  await page.goto(base + "/echo/spaces/" + spaceId);
  const goal = sidebar
    .locator('[data-sidebar-row^="goal:"]')
    .filter({ hasText: "Zero-allocation" })
    .first();
  const goalId = (await goal.getAttribute("data-sidebar-row"))!.slice("goal:".length);
  await goal.click();
  await switchTo("Zero-allocation", "Viewer review", 2);
  await page.goto(base + "/echo/orbit/spaces/" + spaceId + "/goals/" + goalId);
  await switchTo("Zero-allocation", "Viewer review", 2);

  await page.goto(base + "/echo/orbit");
  await page.locator(".ob-root").waitFor();
  const launcher = await verifyMinimizedComposer(page, "orbit");
  await launcher.press("Enter");
  const conversation = page.locator("[data-orbit-conversation-canvas]");
  const chat = conversation.locator("[data-echo-orchestrator-chat]");
  const editor = chat.locator('[contenteditable="true"]');
  await editor.click();
  const rootThread = await chat.getAttribute("data-side-chat-pane");
  assert(rootThread);
  await page.keyboard.insertText("Unsent Root message");
  await editor.filter({ hasText: "Unsent Root message" }).waitFor();
  await title.click();
  await page
    .locator("[data-orchestrator-scope-picker]")
    .getByRole("option")
    .filter({ hasText: "Loftline" })
    .click();
  await page.waitForURL("**/echo/orbit/spaces/" + spaceId);
  // The URL changes before React commits the new conversation. Check the
  // destination editor immediately on mount, including its thread identity.
  await conversation.and(page.locator(`[data-echo-orch-scope="${spaceId}"]`)).waitFor();
  await editor.waitFor();
  const spaceThread = await chat.getAttribute("data-side-chat-pane");
  assert(spaceThread && spaceThread !== rootThread, "A Space must open its own Orchestrator thread");
  assert.equal((await editor.innerText()).trim(), "");
  await editor.click();
  await page.keyboard.insertText("Unsent Loftline message");
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await verifyOrbitOrchestratorPanel(page);
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await page.locator('[data-orbit-history] button[aria-label="Back"]').click();
  await editor.filter({ hasText: "Unsent Root message" }).waitFor();
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");
  await page.locator('[data-orbit-history] button[aria-label="Forward"]').click();
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  // Both presentation switches must carry the Space, draft and active surface.
  await page.locator("[data-orbit-topbar] [data-right-panel-toggle]").click();
  const bar = page.locator("[data-right-panel-tabbar]");
  const activeHistory = bar.getByRole("tab", { name: "History", selected: true });
  await activeHistory.waitFor();
  await bar.locator("[data-orbit-exit-btn]").click();
  await page.locator("[data-echo-orchestrator-view] [data-echo-orchestrator-history]").waitFor();
  await activeHistory.waitFor();
  await bar.locator("[data-echo-overview-trigger]").click();
  await editor.filter({ hasText: "Unsent Loftline message" }).waitFor();
  await activeHistory.waitFor();
  await bar.locator("[data-right-panel-toggle]").click();
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");
  const orbitPath = page.getByRole("navigation", { name: "Orbit path" });
  const openDefaultBoard = async (id: string | null) => {
    await orbitPath.locator(`[data-echo-workspace="${id ?? "root"}"]`).click();
    const path = id ? "/echo/orbit/spaces/" + id : "/echo/orbit";
    await page.waitForURL((url) => url.pathname === path && url.search === "?face=board");
    await conversation.waitFor({ state: "hidden" });
    await page.locator("[data-orbit-board-face]").waitFor();
    await page.locator("[data-orbit-faces]").getByRole("button", {
      name: "Board", pressed: true, exact: true,
    }).waitFor();
  };
  await openDefaultBoard(spaceId);
  // Opening the conversation over this same board must still let the scope dismiss it.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await launcher.click();
  await chat.locator('[contenteditable="true"]:focus').waitFor();
  await orbitPath.locator(`[data-echo-workspace="${spaceId}"] [data-space-icon]`).waitFor();
  await shot("02-orbit-space-return-phone");
  await orbitPath.locator(`[data-echo-workspace="${spaceId}"]`).click();
  await conversation.waitFor({ state: "hidden" });
  await page.locator("[data-orbit-board-face]").waitFor();
  await page.setViewportSize(viewport);
  await launcher.click();
  await chat.locator('[contenteditable="true"]:focus').waitFor();
  await openDefaultBoard(spaceId);
  await openDefaultBoard(null);
  await page.goto(base + "/echo");
  await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
  console.log(
    "Verified title search, queue and Space boundaries, Orbit History and draft restoration.",
  );
}

/** Switch live conversations with a pinned Space, unsent drafts and an open Actions panel. */
async function verifyOrchestratorSwitcher(page: Page) {
  const sidebar = page.locator("[data-app-sidebar]");
  const rows = sidebar.locator("button[data-space-id]");
  await rows.first().filter({ hasText: "Kestrel" }).waitFor();
  const spaces = await rows.evaluateAll((items) =>
    items.map((item) => ({
      id: item.getAttribute("data-space-id")!,
      name: item.getAttribute("title")!,
      pending: Number(item.querySelector('[aria-label^="Pending actions:"]')?.textContent ?? 0),
    })),
  );
  const root = {
    id: "root",
    name: "Root",
    pending: await sidebar.locator('[data-sidebar-row^="action:"]').count(),
  };
  const kestrel = spaces[0]!;
  const loftline = spaces.find((space) => space.name === "Loftline")!;
  const view = page.locator("[data-echo-orchestrator-view]");
  const switcher = view.locator("[data-echo-orchestrator-switcher]");
  const popup = page.locator("[data-orchestrator-scope-picker]");
  const search = popup.getByPlaceholder("Search spaces...");
  const options = popup.getByRole("option");
  const option = (name: string) => options.filter({ has: page.getByText(name, { exact: true }) });
  const chat = view.locator("[data-echo-orchestrator-chat]");
  const editor = chat.locator('[contenteditable="true"]');
  const panel = view.locator("[data-echo-orchestrator-right-panel]");
  const openActions = async (count: number) => {
    await view.locator("[data-right-panel-toggle]").click();
    const actions = panel.locator('[data-echo-surface-option="actions"]');
    await actions.locator(`[aria-label="${count} waiting"]`).waitFor();
    await panel.locator('[data-echo-surface-option="history"]').waitFor();
    await actions.click();
    await panel.getByRole("tab", {name: /^Open/}).click();
  };
  const filter = panel.getByLabel("Search actions and decisions", { exact: true });
  const board = page.getByRole("navigation", { name: "Board path" });

  const verifyScope = async ({ name, id }: typeof root, draft = "") => {
    const path = id === "root" ? "/echo/orchestrator" : `/echo/spaces/${id}/orchestrator`;
    await page.waitForURL((url) => url.pathname === path);
    await popup.waitFor({ state: "hidden" });
    await view.locator(`[data-echo-workspace="${id}"]`).waitFor();
    await view.locator('[aria-current="page"] [data-echo-orchestrator-switcher]').waitFor();
    const sidebarScope = id === "root"
      ? '[data-sidebar-section="spaces"]'
      : `[data-space-switcher][aria-label*="${name}"]`;
    await sidebar.locator(sidebarScope).waitFor();
    assert.equal(await view.locator("header [data-echo-orch-waiting-badge]").count(), 0);
    await editor.waitFor();
    if (draft) await editor.filter({ hasText: draft }).waitFor();
    assert.equal((await editor.innerText()).trim(), draft, `Unexpected draft in ${name}`);
    const thread = await chat.getAttribute("data-side-chat-pane");
    assert(thread, `Missing ${name} Orchestrator thread`);
    return thread;
  };
  const clearDraftAndPanel = async () => {
    await filter.waitFor();
    await view.locator("[data-right-panel-toggle]").click();
    await panel.waitFor({ state: "hidden" });
    await editor.press("ControlOrMeta+a");
    await editor.press("Backspace");
  };

  await board.getByRole("button", { name: "Root", exact: true }).waitFor();
  const launcher = await verifyMinimizedComposer(page, "board");
  await launcher.click();
  const rootThread = await verifyScope(root);
  const rootDraft = "Unsent Root question";
  await editor.focus();
  await page.keyboard.insertText(rootDraft);
  await editor.filter({ hasText: rootDraft }).waitFor();
  await openActions(root.pending);
  const bar = panel.locator("[data-right-panel-tabbar]");
  await bar.getByRole("button", { name: "Add panel surface" }).click();
  await page.getByRole("menuitem", { name: /^Side chat/ }).click();
  await panel.getByRole("button", { name: "Start side chat" }).waitFor();
  await verifyOrchestratorDetails(page, view.locator("header:has([data-orchestrator-details])"), "03-root-side-chat-details");
  await bar.getByRole("tab", { name: /^Actions/ }).click();
  await filter.fill("Publish @loftline");
  await switcher.click();
  await option("Root").locator("svg.lucide-check").waitFor();
  await option("Harbor Docs").waitFor();
  assert.equal(await options.count(), spaces.length + 1, "Only Root and active Spaces belong here");
  assert.equal(
    await popup.locator('[title^="Space settings for"], [title^="Pin "], [title^="Unpin "]').count(),
    0,
    "The Orchestrator picker should only switch conversations",
  );
  assert.equal(await options.first().locator("svg.lucide-folder-root").count(), 1);
  assert.equal(await options.first().locator("[data-orchestrator-pending]").count(), 0);
  for (const [index, space] of spaces.entries()) {
    const row = options.nth(index + 1);
    assert.equal(await row.getByText(space.name, { exact: true }).count(), 1, "Pinned order changed");
    assert.equal(await row.locator("[data-space-icon]").count(), 1);
    assert.deepEqual(
      await row.locator("[data-orchestrator-pending]").allTextContents(),
      space.pending ? [String(space.pending)] : [],
      `Unexpected pending count for ${space.name}`,
    );
  }
  await shot("03-root-orchestrator-switcher");
  await search.fill("  KesTREl ");
  await option("Root").waitFor({ state: "hidden" });
  await search.press("Enter");
  const kestrelThread = await verifyScope(kestrel);
  assert.notEqual(kestrelThread, rootThread);
  assert.equal(await panel.count(), 0, "Root's open right panel followed the conversation");
  await openActions(kestrel.pending);
  await filter.waitFor();
  assert.equal(await filter.inputValue(), "", "Kestrel inherited Root's search");
  assert.equal(await panel.locator("[data-action-surface-row]").count(), kestrel.pending);
  const spaceDraft = "Unsent Kestrel question";
  await editor.focus();
  await page.keyboard.insertText(spaceDraft);
  await editor.filter({ hasText: spaceDraft }).waitFor();
  await switcher.click();
  await option(kestrel.name).locator("svg.lucide-check").waitFor();
  assert.equal(await search.inputValue(), "");
  assert.equal(await options.count(), spaces.length + 1, "Space shortcuts leaked into the conversation picker");
  await shot("03-space-orchestrator-switcher");
  await option(loftline.name).click();
  const loftlineThread = await verifyScope(loftline);
  assert.equal(new Set([rootThread, kestrelThread, loftlineThread]).size, 3);
  assert.equal(await panel.count(), 0);
  await openActions(loftline.pending);
  await filter.fill("Publish @loftline");
  await sidebar.getByRole("button", { name: "Go back", exact: true }).click();
  assert.equal(await verifyScope(kestrel, spaceDraft), kestrelThread);
  assert.equal(await filter.inputValue(), "", "Back leaked Loftline's panel search into Kestrel");
  await clearDraftAndPanel();
  await sidebar.getByRole("button", { name: "Go forward", exact: true }).click();
  assert.equal(await verifyScope(loftline), loftlineThread);
  assert.equal(await filter.inputValue(), "Publish @loftline", "Forward lost Loftline's filter");
  await view.locator("[data-right-panel-toggle]").click();
  await switcher.click();
  await option("Root").click();
  assert.equal(await verifyScope(root, rootDraft), rootThread);
  await clearDraftAndPanel();
  await view.locator('[data-echo-workspace="root"]').click();
  await page.waitForURL((url) => url.pathname === "/echo");
  await board.waitFor();
  console.log("Verified Orchestrator picker order, counts, keyboard search, scoped drafts, panels and history.");
}

async function verifyGoalSwitcher(page: Page) {
  const sidebar = page.locator("[data-app-sidebar]");
  const trigger = sidebar.locator("[data-goal-switcher]");
  const popup = page.locator("[data-goal-scope-picker]");
  const input = popup.getByPlaceholder("Search goals...");
  const options = popup.getByRole("option");
  const option = (title: string) => options.filter({ has: page.getByText(title, { exact: true }) });
  const boardUrl = page.url();
  const spacePath = new URL(boardUrl).pathname.split("/boards/")[0]!;
  const title = "Zero-allocation camera spring pipeline";
  const row = sidebar.locator(`[data-sidebar-row^="goal:"][title="${title}"]`);
  const goalId = (await row.getAttribute("data-sidebar-row"))!.slice("goal:".length);
  const restingBackground = async () => {
    await popup.waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
    return trigger.evaluate((button) => getComputedStyle(button).backgroundColor);
  };
  const boardBackground = await restingBackground();
  const open = async () => {
    await popup.waitFor({ state: "hidden" });
    await trigger.click();
    await input.and(popup.locator(":focus")).waitFor();
    await option(title).waitFor();
    assert.equal(await input.inputValue(), "", "Goal search should reset between openings");
  };
  await open();
  await option("Viewer review: every finding fixed").waitFor();
  assert.equal(await options.count(), 4, "Only Loftline’s two goals and the two commands belong here");
  assert.deepEqual(
    (await options.allTextContents()).slice(0, 2).map((text) => text.trim()),
    ["Add goal", "All goals"],
  );
  const layout = await scopePickerLayout(popup);
  assert(layout.options[1]?.selected && layout.options[1].badge, "The board should select All goals");
  await shot("03-goals");
  await input.fill("no-such-goal-76952");
  await popup.getByText("No matching goals.", { exact: true }).waitFor();
  await input.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await sidebar.locator("[data-goal-switcher]:focus").waitFor();

  await open();
  await option("Add goal").click();
  const dialog = page.getByRole("dialog", { name: "New goal", exact: true });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(page.url(), boardUrl, "Cancel should leave the current board open");

  await open();
  await input.fill("  CaMeRa  ");
  await option("All goals").waitFor({ state: "hidden" });
  await option(title).waitFor();
  assert.equal(await options.count(), 1);
  await input.press("Enter");
  await page.waitForURL((url) => url.pathname === spacePath + "/goals/" + goalId);
  await row.and(sidebar.locator('[aria-current="page"]')).waitFor();
  assert.equal(await restingBackground(), boardBackground, "Selecting a goal must not highlight the closed picker");
  await shot("03-selected-goal-closed");
  await open();
  await option(title).locator("svg.lucide-check").waitFor();
  assert.equal(await option(title).getAttribute("aria-selected"), "true");
  assert.equal(await popup.locator("svg.lucide-check").count(), 1);
  await shot("03-selected-goal");
  await input.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await sidebar.getByRole("button", { name: "Go back", exact: true }).click();
  await page.waitForURL(boardUrl);
  await open();
  await option("All goals").locator("svg.lucide-check").waitFor();
  await option(title).click();
  await page.waitForURL((url) => url.pathname === spacePath + "/goals/" + goalId);
  assert.equal(await restingBackground(), boardBackground, "Mouse selection must leave the picker at rest");
  await open();
  await option("All goals").click();
  await page.waitForURL((url) => url.pathname === spacePath);
  await page.getByRole("navigation", { name: "Board path" }).waitFor();
  return layout;
}

async function verifySpaceSwitcher(page: Page, spaces: Locator, projects: Locator) {
  const popup = page.locator("[data-space-scope-picker]");
  const input = popup.getByPlaceholder("Search spaces...");
  const option = (name: string) => popup.getByRole("option", { name, exact: true });
  const verifyScopedOrder = async (...boards: string[]) => {
    const expected = [
      "Orchestrator", ...boards, "New goal", "Space settings", "Search spaces...", "Add space", "Root",
    ];
    const visible = await popup.evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      const rows = [...menu.querySelectorAll('input, [role="option"]')]
        .map((node) => ({
          label: node instanceof HTMLInputElement ? node.placeholder : node.textContent?.trim(),
          rect: node.getBoundingClientRect(),
        }))
        .sort((a, b) => a.rect.top - b.rect.top);
      return rows
        .filter(
          ({ rect }, index) =>
            rect.height > 0 && rect.top >= Math.max(0, bounds.top) &&
            rect.bottom <= Math.min(innerHeight, bounds.bottom) + 1 &&
            (!index || rect.top >= rows[index - 1]!.rect.bottom - 1),
        )
        .map((row) => row.label);
    });
    assert.deepEqual(
      visible.slice(0, expected.length), expected, "Search should separate shortcuts and Spaces",
    );
    assert.equal(await popup.getByText("Spaces", { exact: true }).count(), 0, "Redundant Spaces heading");
    assert(await input.evaluate((field) => document.activeElement === field), "Search should have focus");
  };
  const searchShortcut = async (term: string, name: string) => {
    await input.fill(term);
    await option("Loftline").waitFor({ state: "hidden" });
    assert.equal(await popup.getByRole("option").count(), 1);
    const result = await option(name).boundingBox();
    const search = await input.boundingBox();
    assert(search && result && result.y >= search.y + search.height, "Place matching shortcuts below search");
    await page.keyboard.press("Enter");
  };
  const visitOrchestrator = async (via: "click" | "search") => {
    const boardUrl = page.url();
    const spaceId = new URL(boardUrl).pathname.split("/")[3];
    assert(spaceId, "Expected a Space board");
    if (via === "click") {
      await option("Orchestrator").click();
    } else {
      await searchShortcut("ORCH", "Orchestrator");
    }
    await popup.waitFor({ state: "hidden" });
    await page.locator(`[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId}"]`).waitFor();
    await page.locator("[data-app-sidebar]").getByRole("button", { name: "Go back", exact: true }).click();
    await page.waitForURL(boardUrl);
    await page.getByRole("navigation", { name: "Board path" }).waitFor();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await page.locator("[data-space-switcher]:focus").waitFor();
  };
  await spaces.click();
  await input.waitFor();
  await option("Root").waitFor();
  await shot("03-spaces");
  const layout = await scopePickerLayout(popup);
  assert(layout.options[1]?.selected && layout.options[1].badge, "Root needs the native check badge");
  assert.equal(await popup.getByRole("option").count(), 8, "Unexpected commands in Space picker");
  await input.fill("no-such-space-76952");
  await popup.getByText("No matching spaces.", { exact: true }).waitFor();
  await input.fill("  KesTREl ");
  await option("Kestrel").waitFor();
  assert.equal(await popup.getByRole("option").count(), 1);
  await close();
  await spaces.click();
  await option("Add space").waitFor();
  assert.equal(await input.inputValue(), "", "Space search survived closing the picker");
  await option("Add space").click();
  const dialog = page.getByRole("dialog", { name: "New Space" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });

  await spaces.click();
  const kestrel = option("Kestrel");
  await kestrel.hover();
  await kestrel.locator('[title^="Pin Kestrel"]').click();
  await kestrel.locator('[title^="Unpin Kestrel"]').waitFor();
  await input.focus();
  await close();
  await verifyOrchestratorSwitcher(page);
  await spaces.click();
  await kestrel.hover();
  await kestrel.locator('[title^="Unpin Kestrel"]').click();
  await kestrel.locator('[title^="Pin Kestrel"]').waitFor();
  await input.fill("kestrel");
  await kestrel.waitFor();
  await input.press("Enter");
  await spaces.filter({ hasText: "Kestrel" }).waitFor();
  await page.setViewportSize({ width: 1100, height: 410 });
  await spaces.click();
  await kestrel.locator("svg.lucide-check").waitFor();
  await option("Board").waitFor();
  assert.equal(await option("Releases").count(), 0, "Loftline's board leaked into Kestrel");
  const settings = option("Space settings");
  await shot("03-kestrel-short-menu");
  await verifyScopedOrder("Board");
  await option("Harbor Docs").scrollIntoViewIfNeeded();
  await shot("03-kestrel-scrolled-menu");
  assert(
    await input.evaluate((field) => {
      const box = field.getBoundingClientRect();
      return document.activeElement === field &&
        document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === field;
    }),
    "Scrolling to the last Space should keep search visible and focused",
  );
  await close();
  await spaces.click();
  await visitOrchestrator("click");
  await spaces.click();
  await settings.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Space scope: Kestrel", exact: true }).waitFor();
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await spaces.filter({ hasText: "Kestrel" }).click();
  await input.fill("a");
  await option("Atlas API").waitFor();
  await input.press("ArrowDown");
  await option("Northstar").and(popup.locator("[data-highlighted]")).waitFor();
  await input.press("Enter");
  await spaces.filter({ hasText: "Northstar" }).waitFor();
  await spaces.click();
  await option("Loftline").click();
  const loftline = spaces.filter({ hasText: "Loftline" });
  const tabs = page.locator("[data-echo-board-tabs]");
  await loftline.click();
  await popup.getByText("Boards", { exact: true }).waitFor();
  await option("Releases").waitFor();
  await option("New goal").waitFor();
  await option("Space settings").waitFor();
  assert.equal(await option("Operations").count(), 0, "Root's board leaked into Loftline");
  await shot("03-loftline-menu");
  await verifyScopedOrder("Board", "Releases");
  assert(
    await popup.evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      return [...menu.querySelectorAll('[role="option"]')].every((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
      });
    }),
    "The Space dropdown hides shortcuts even though there is room on screen",
  );
  await searchShortcut("relea", "Releases");
  await tabs.getByRole("button", { name: "Releases", exact: true, pressed: true }).waitFor();
  await loftline.click();
  await visitOrchestrator("search");
  await tabs.getByRole("button", { name: "Releases", exact: true, pressed: true }).waitFor();
  await page.getByRole("navigation", { name: "Board path" })
    .getByRole("button", { name: "Loftline", exact: true }).click();
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  await loftline.click();
  await option("New goal").click();
  const goal = page.getByRole("dialog", { name: "New goal", exact: true });
  await goal.getByRole("button", { name: "Cancel" }).click();
  await goal.waitFor({ state: "hidden" });
  await loftline.click();
  await option("Board").click();
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  const goalLayout = await verifyGoalSwitcher(page);
  await loftline.click();
  await option("Root").click();
  await page.getByRole("navigation", { name: "Board path" }).getByRole("button", { name: "Root", exact: true }).waitFor();
  assert.equal(await page.locator("[data-goal-switcher]").count(), 0, "Goals stayed in the Root toolbar");
  await projects.click();
  const native = page.locator('[data-slot="combobox-popup"]').filter({
    has: page.getByPlaceholder("Search projects..."),
  });
  await native.getByRole("option", { name: "All projects" }).waitFor();
  await shot("04-project-menu");
  const projectLayout = await scopePickerLayout(native);
  assert.deepEqual(layout, projectLayout, "Space and Project picker geometry or selection differs");
  assert.deepEqual(goalLayout, projectLayout, "Goal and Project picker geometry or selection differs");
  console.log("Verified native Goal picker layout, Space isolation, search, selection, creation dialog and navigation.");
  console.log("Verified native Space picker layout, search, pins, scoped Orchestrator shortcuts, boards, goal creation and settings.");
}

async function verifyLongPickers(page: Page, spaceUrl: string) {
  const rpc = "**/api/echo/rpc";
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    for (let i = 1; i <= 80; i++) {
      body.result.spaces.push({
        ...body.result.spaces[0], id: "space_picker_" + i, name: "Sample " + i, position: 100 + i,
      });
      body.result.goals.push({
        ...body.result.goals[0], id: "goal_picker_" + i, title: "Milestone " + i, spaceId,
        status: i === 80 ? "achieved" : "paused",
        achievedAt: i === 80 ? body.result.goals[0].createdAt : null,
      });
    }
    await route.fulfill({ response, json: body });
  });
  try {
    await page.goto(spaceUrl);
    await page.locator("[data-space-switcher]").filter({ hasText: "Kestrel" }).click();
    const popup = page.locator("[data-space-scope-picker]");
    const search = popup.getByPlaceholder("Search spaces...");
    await popup.getByRole("option", { name: "Add space", exact: true }).waitFor();
    assert((await popup.getByRole("option").count()) < 80, "The Space picker should virtualize long lists");
    await search.press("ArrowUp");
    const highlighted = popup.locator('[role="option"][data-highlighted]');
    await highlighted.filter({ hasText: "Sample" }).waitFor();
    await page.waitForFunction(() => {
      const menu = document.querySelector("[data-space-scope-picker]");
      const last = menu?.querySelector('[role="option"][data-highlighted]');
      return menu && last && last.getAttribute("aria-posinset") === last.getAttribute("aria-setsize") &&
        last.getBoundingClientRect().bottom <= menu.getBoundingClientRect().bottom;
    });
    await shot("17-long-space-menu");
    await search.fill("Sample 78");
    await popup.getByRole("option", { name: "Sample 78", exact: true }).waitFor();
    await search.fill("");
    await popup.getByRole("option", { name: "Orchestrator", exact: true }).waitFor();
    await search.press("Escape");
    await popup.waitFor({ state: "hidden" });
    const goalTrigger = page.locator("[data-goal-switcher]");
    await goalTrigger.click();
    const goals = page.locator("[data-goal-scope-picker]");
    const field = goals.getByPlaceholder("Search goals...");
    await goals.getByRole("option", { name: /Milestone 1\s*Paused/ }).first().waitFor();
    assert((await goals.getByRole("option").count()) < 80, "Virtualize long goal lists");
    await field.fill("Milestone 80");
    await goals.getByRole("option", { name: /Milestone 80\s*Achieved/ }).waitFor();
    await field.press("Enter");
    await page.waitForURL((url) => url.pathname.endsWith("/goals/goal_picker_80"));
    // The router can update the URL before committing the new goal. The
    // virtualized list reads the selected goal when the popup opens.
    await page.getByRole("heading", { name: "Milestone 80", level: 1, exact: true }).waitFor();
    await goals.waitFor({ state: "hidden" });
    await goalTrigger.click();
    const selected = goals.getByRole("option", { name: /Milestone 80/, selected: true });
    await selected.waitFor();
    await page.waitForFunction(() => {
      const popup = document.querySelector("[data-goal-scope-picker]");
      const row = popup?.querySelector('[aria-selected="true"]');
      return popup && row && row.getBoundingClientRect().bottom <= popup.getBoundingClientRect().bottom + 1;
    });
    await shot("18-long-goal-menu");
    await field.press("Escape");
  } finally {
    await page.unroute(rpc);
  }
}

async function verifyBoardLayoutCapability(page: Page, base: string) {
  const rpc = "**/api/echo/rpc";
  await page.route(rpc, async (route) => {
    if (route.request().postDataJSON()?.method !== "echo.hello") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    assert(body.result.capabilities.includes("boards.layout.rows"));
    body.result.capabilities = body.result.capabilities.filter((name: string) => name !== "boards.layout.rows");
    await route.fulfill({ response, json: body });
  });
  try {
    await page.goto(base + "/echo");
    await page.locator("[data-board-grid]").waitFor();
    await page.getByRole("button", { name: "Edit the board" }).click();
    await page.getByText(/Update or restart the Echo Master/).first().waitFor();
    assert.equal(await page.locator("[data-board-layout-toolbar], [data-board-drag]").count(), 0);
    await page.goto(base + "/settings/widgets");
    const width = page.locator('[aria-label="Widget width for Brief"]');
    await width.waitFor();
    assert.equal(await width.getAttribute("role"), null, "Widths must be read-only on an older Master");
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

async function verifyBoardLayout(page: Page, base: string) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const grid = page.locator("[data-board-grid]");
  const selector = '[data-board-grid] > article[data-board-tile="bw_root_brief"]';
  const brief = page.locator(selector);
  const at = (column: number, width: number) =>
    page.locator(`${selector}[data-row="0"][data-column="${column}"][data-width="${width}"]`).waitFor();
  const save = async (edit: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse((response) =>
        response.url().endsWith("/api/echo/rpc") && response.request().method() === "POST" &&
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
    await page.mouse.move(x + columns * board.width / 12, y + dy, { steps: 8 });
  };
  const layoutOptions = button("Layout options");
  const layoutItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const layoutCommand = async (name: string) => {
    await layoutOptions.click();
    await save(() => layoutItem(name).click());
  };
  const widthSelect = page.getByRole("combobox", { name: "Set widget width" });
  const widthOption = (columns: number) => page.getByRole("option", {
    name: Math.round(columns / 12 * 100) + "% " + columns + " columns", exact: true,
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
    await toolbar.locator('[data-board-height-value]').filter({ hasText: expected.at(-1)! }).waitFor();
    const values = await toolbar.evaluate((root) => {
      const bounds = root.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>('[data-slot="select-value"], [data-board-height-value]')].map((value) => {
        const trigger = value.closest("button")!;
        const box = trigger.getBoundingClientRect();
        return {
          text: value.innerText.trim(),
          fits: value.scrollWidth <= value.clientWidth && trigger.scrollWidth <= trigger.clientWidth &&
            box.left >= bounds.left && box.right <= bounds.right,
        };
      });
    });
    assert.deepEqual(values, expected.map((text) => ({ text, fits: true })),
      "The toolbar must show each complete size and unit");
  };

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(base + "/echo");
  await at(0, 12);
  await button("Edit the board").click();
  const grip = brief.locator("[data-board-drag]");
  const second = grid.locator(':scope > article[aria-label="By space"]');
  await page.locator('[data-board-layout-toolbar] [data-slot="settings-group"]').waitFor();
  const from = await grip.boundingBox();
  const to = await second.boundingBox();
  assert(from && to);
  const columnBackdrop = grid.locator(":scope > .grid.grid-cols-12");
  assert.equal(await columnBackdrop.count(), 0, "Keep empty space clear in the board editor");
  await startDrag(grip, 0, to.y + 24 - (from.y + from.height / 2));
  const indicator = grid.locator("[data-board-drop-target]");
  await indicator.waitFor();
  const dragLabel = page.locator("[data-drag-overlay-widget]");
  const dragBox = await dragLabel.boundingBox();
  assert(dragBox && dragBox.height < 50 && dragBox.width <= 256, "The preview must leave its destination visible");
  await page.mouse.move(30, 180);
  await dragLabel.filter({ hasText: "Release to cancel" }).waitFor();
  await indicator.waitFor({ state: "hidden" });
  await page.mouse.up();
  await dragLabel.waitFor({ state: "detached" });
  assert(await button("Undo layout change").isDisabled(), "Releasing over the sidebar must cancel the move");
  await at(0, 12);
  await startDrag(grip, 0, to.y + 24 - (from.y + from.height / 2));
  await indicator.waitFor();
  assert.equal(await columnBackdrop.count(), 0, "Only highlight the drop destination while moving");
  const marker = await indicator.boundingBox();
  const duringDrag = await second.boundingBox();
  assert(marker && duringDrag && Math.abs(marker.y - to.y) < 1 &&
    Math.abs(duringDrag.y - to.y) < 1, "The drop target must stay under the pointer");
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
  await shot("19-board-full-width");
  const viewport = page.viewportSize()!;
  const margin = viewport.width - await grid.evaluate((node) => node.clientWidth);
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
  assert.equal(await grid.locator('[data-board-resize="left"], [data-board-resize] svg').count(), 0);
  const progress = grid.locator('article[aria-label="In progress"]');
  const landed = grid.locator('article[aria-label="Landed"]');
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
  const landedGrip = landed.locator("[data-board-drag]");
  const gripBox = await landedGrip.boundingBox();
  const sharedRow = await progress.boundingBox();
  assert(gripBox && sharedRow);
  const gapY = sharedRow.y - 10;
  await startDrag(landedGrip, 0, gapY - gripBox.y - gripBox.height / 2);
  await indicator.waitFor();
  const line = await indicator.boundingBox();
  assert(line && line.height <= 3 && Math.abs(line.y + line.height / 2 - gapY) < 1,
    "Dropping between rows should show a single insertion line in that gap");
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
  assert(firstRow && secondRow && Math.abs(secondRow.y - firstRow.y - firstRow.height - 40) < 1,
    "One extra space should give a 40px editing gap");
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
    layoutRows.every((row) => row.centered && row.fits &&
      row.height === layoutRows[0]!.height && row.labelStart === layoutRows[0]!.labelStart),
    "Layout commands should have aligned icons and complete, single-line labels",
  );
  await shot("19-board-layout-options");
  await save(() => layoutItem("Remove gap above row").click());
  assert.equal(await second.getAttribute("data-row"), "1");
  await at(0, 9);
  await brief.click();
  await setHeight(0);
  await page.locator(selector + '[data-height="0"]').waitFor();
  await save(() => button("Undo layout change").click());
  await shot("19-board-layout");
  await button("Hide Brief from board").click();
  await brief.waitFor({ state: "detached" });
  await page.getByRole("button", { name: /Brief.*Restore/ }).click();
  await page.locator(selector + ":focus").waitFor();
  await at(0, 9);
  assert.equal(Number(await brief.getAttribute("data-height")), height, "Restore retains manual size");
  await button("Done").click();
  await page.reload();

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
    return tiles.length > 1 && tiles.every((tile) => {
      const box = tile.getBoundingClientRect();
      const fits = Math.abs(box.width - board.width) <= 1 && box.top >= bottom - 1 &&
        box.left >= -1 && box.right <= window.innerWidth + 1;
      bottom = box.bottom;
      return fits;
    });
  });
  await shot("20-board-layout-phone");
  await button("Edit the board").click();
  await verifyBoardTouch(page, brief);
  const phoneStart = await brief.boundingBox();
  await startDrag(brief.locator('[data-board-resize="right"]'), 0, 48);
  await save(() => page.mouse.up());
  const phoneEnd = await brief.boundingBox();
  assert(phoneStart && phoneEnd && Math.abs(phoneStart.y - phoneEnd.y) < 1 &&
    phoneEnd.height === phoneStart.height + 48, "First phone resize must not move the grid");
  await save(() => button("Undo layout change").click());
  await brief.click();
  await save(() => brief.press("ArrowDown"));
  await page.locator(selector + '[data-row="1"]').waitFor();
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  await page.waitForFunction(() => {
    const tile = document.querySelector('[data-board-tile="bw_root_brief"]');
    const toolbar = document.querySelector("[data-board-layout-toolbar]");
    return tile && toolbar && tile.getBoundingClientRect().top >= toolbar.getBoundingClientRect().bottom;
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await brief.focus();
  await button("Move Brief").click();
  await save(() => page.getByRole("menuitem", { name: "Move down", exact: true }).click());
  await page.locator(selector + '[data-row="1"]').waitFor();
  await save(() => button("Undo layout change").click());
  await at(0, 12);
  assert.equal(await layoutOptions.count(), 0, "A phone should not reset a hidden desktop arrangement");
  await checkSizeControls([height + " rows"]);
  const rename = page.locator("[data-board-rename-input]");
  assert(await rename.evaluate((element) => {
    const tabs = element.closest("[data-echo-board-tabs]")?.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return tabs && box.width >= 60 && box.left >= tabs.left - 1 && box.right <= tabs.right + 1;
  }), "The board name should fit beside phone edit controls");
  await button("Board tools").click();
  await page.getByRole("menuitem", { name: "Add a widget" }).waitFor();
  await page.keyboard.press("Escape");
  await button("Done").waitFor();
  await shot("20-board-edit-phone");
  assert(await page.evaluate(() => {
    const controls = document.querySelectorAll('[aria-label="Board layout"] button, [data-board-grid] article');
    return [...controls].every((el) => {
      const rect = el.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= innerWidth + 1;
    });
  }), "The editor should fit a small phone");
  await button("Done").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkDesktop();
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
  assert.equal(await page.locator("[data-echo-board-composer]").count(), 0, "Edit mode should leave the canvas clear");
  assert.equal(await page.locator("[data-orbit-footer-chrome]").count(), 0, "Orbit utilities must not cover resize handles");
  await shot("21-orbit-board-layout");
  await save(() => button("Undo layout change").click());
  await at(0, 9);
  await button("Done").click();
  await page.locator("[data-orbit-footer-chrome]").waitFor();
  await page.goto(base + "/settings/widgets");
  const libraryWidth = page.locator('[aria-label="Widget width for Brief"]');
  await libraryWidth.filter({ hasText: "75%" }).click();
  const eight = widthOption(8);
  await eight.waitFor();
  await shot("22-board-library-width");
  await save(() => eight.click());
  await libraryWidth.filter({ hasText: "67%" }).waitFor();
  await page.goto(base + "/echo");
  await at(0, 8);
  assert.equal(Number(await brief.getAttribute("data-height")), height, "Library width must preserve height");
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
  assert(quarter && third && third.width > quarter.width + 40,
    "Tablet editing must use the same columns as the width control");
  await layoutCommand("Reset layout");
  await at(0, 12);
  await page.setViewportSize({ width: 1440, height: 900 });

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
  assert(tall && short && drag && Math.abs(tall.y - short.y) < 1 &&
    short.x > tall.x && tall.height > short.height + 80, "Tall and short cards should share a row");
  await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
  await page.mouse.down();
  await page.mouse.move(short.x + short.width / 2, short.y + short.height + 48, { steps: 8 });
  const stackTarget = grid.locator("[data-board-stack-target]");
  await stackTarget.waitFor();
  const preview = await stackTarget.boundingBox();
  assert(preview && preview.x >= short.x - 1 && preview.x + preview.width <= short.x + short.width + 1 &&
    preview.y > short.y + short.height - 1, "Stack preview belongs only to the shorter column");
  await shot("23-board-stack-target");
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
    assert(side && upper && lower && side.height === tall.height && upper.x > side.x + side.width &&
      Math.abs(side.y - upper.y) < 1 && Math.abs(upper.x - lower.x) < 1 &&
      Math.abs(upper.width - lower.width) < 1 && lower.y > upper.y + upper.height &&
      lower.y + lower.height <= side.y + side.height + 1, "Both widgets must fit alongside Brief");
  };
  await checkStack(6);
  await save(() => button("Undo layout change").click());
  assert.equal(await landed.getAttribute("data-row"), "2");
  await save(() => button("Redo layout change").click());
  await checkStack(6);
  await save(() => brief.press("Shift+ArrowLeft"));
  await checkStack(5);
  await shot("23-board-stacked-widgets");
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
  assert(phoneGrid && phoneCards.every((box, i) => box && Math.abs(box.width - phoneGrid.width) < 1 &&
    (!i || box.y > phoneCards[i - 1]!.y + phoneCards[i - 1]!.height)),
    "Phone layout should flatten the stack in reading order");
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkStack(5);
  await button("Edit the board").click();
  await layoutCommand("Reset layout");
  await save(() => brief.press("ArrowUp"));
  await layoutCommand("Reset layout");
  await button("Done").click();
  await page.reload();
  await at(0, 12);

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
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height + 30, { steps: 8 });
  await stackTarget.waitFor();
  await dragLabel.filter({ hasText: "Stack below" }).waitFor();
  await save(() => page.mouse.up());
  const stacked = progress.and(grid.locator('[data-row="0"][data-column="3"][data-width="7"][data-stack="1"]'));
  await stacked.waitFor();
  await shot("23-board-partial-stack");
  await button("Done").click();
  await page.reload();
  await stacked.waitFor();
  await at(0, 3);
  assert.equal(await landed.getAttribute("data-column"), "0", "The source row closes up after stacking");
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
  await shot("24-board-move-menu");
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
  await shot("24-board-move-result");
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
    const [left, right, wide] = await Promise.all([landed, progress, bySpace].map((tile) => tile.boundingBox()));
    assert(left && right && wide && Math.abs(left.y - right.y) < 1 &&
      right.x > left.x + left.width && Math.abs(wide.x - left.x) < 1 &&
      wide.width > right.width && wide.y > left.y + left.height,
      "The upper cards should sit side by side above the independently sized lower card");
    return right;
  };
  const dropped = await checkMixed();
  assert(slot && Math.abs(slot.x - dropped.x) < 1 && Math.abs(slot.width - dropped.width) < 1,
    "The drop preview must match the saved slot");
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
  await shot("24-board-mixed-stack");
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
  console.log("Verified board editing, cancellation, history, responsive gaps, mixed-width stacks, edge resizing and saved layout reset.");
}

async function verifyBlankSpaceBoard(page: Page, base: string) {
  await page.goto(base + "/echo");
  await page.locator("[data-app-sidebar] [data-space-switcher]").click();
  await page.getByRole("option", { name: "Add space", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Space", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Blank workspace");
  await dialog.getByRole("button", { name: "Create Space", exact: true }).click();
  const setup = page.locator("[data-board-setup]");
  const blank = setup.getByRole("button", { name: "Start with blank canvas", exact: true });
  const standard = setup.getByRole("button", { name: "Create default board", exact: true });
  await blank.waitFor();
  await standard.waitFor();
  const spaceUrl = page.url();
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  assert(spaceId, "New Space should open on its own board setup");
  assert.equal(await page.locator("[data-board-tile]").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const button of [standard, blank]) {
    await button.click({ trial: true });
    const box = await button.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 390, "Board choice clipped on a phone");
  }
  await shot("25-board-setup-phone");
  await page.setViewportSize({ width: 1440, height: 900 });

  // Leaving setup undecided keeps the same choice available in Orbit.
  await page.goto(base + "/echo/orbit/spaces/" + spaceId + "?face=board");
  await page.locator("[data-orbit-board-face] [data-board-setup]").waitFor();
  await shot("25-board-setup-orbit");
  await blank.click();
  const empty = page.getByText("This board is empty", { exact: true });
  await empty.waitFor();
  await page.getByRole("button", { name: "Browse widgets", exact: true }).waitFor();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto(spaceUrl);
  await empty.waitFor();
  assert.equal(await setup.count(), 0, "A saved blank canvas must not reopen setup");
  assert.equal(await page.locator("[data-board-tile]").count(), 0);
  await shot("25-board-blank");

  await page.getByRole("button", { name: "Add a widget", exact: true }).click();
  const gallery = page.getByRole("dialog", { name: "Add a widget", exact: true });
  await gallery.getByLabel("Find a widget").fill("Brief");
  await gallery.getByRole("button", { name: "Add", exact: true }).click();
  const tiles = page.locator("[data-board-grid] [data-board-tile]");
  await tiles.first().waitFor();
  await page.reload();
  await tiles.first().waitFor();
  assert.deepEqual(await tiles.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))), ["Brief"]);
  console.log("Verified first-board setup, Orbit blank canvas, persistence and adding a single widget.");
}

async function verifyWidgetBuildDraft(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const brief = button("Options for Brief");
  await page.locator("[data-board-grid] h1").hover();
  await page.waitForFunction(() => {
    const menu = document.querySelector('button[aria-label="Options for Brief"]');
    return menu && getComputedStyle(menu).opacity === "1";
  });
  const box = await brief.boundingBox();
  const next = await button("Options for By space").boundingBox();
  assert(box && next && box.width === next.width && box.height === next.height &&
    Math.abs(box.x - next.x) <= 1, "Brief and By space menus should align");
  await shot("01-brief-hover");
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
  await shot("01-build-widget-phone");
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
  assert.equal(await title.inputValue(), "", "Closing the builder should discard unsaved appearance");
  await shot("01-build-widget");
  await page.keyboard.press("Escape");
  await fields.waitFor({ state: "hidden" });
  await button("Done").click();
  console.log("Verified native widget monograms, emoji, description, independent resets and draft cancellation.");
}

async function verifyUsageWidget(page: Page) {
  const tile = page.locator('[data-board-tile="bw_root_usage_and_limits"]');
  const link = tile.getByRole("link", { name: "View usage" });
  await link.scrollIntoViewIfNeeded();
  assert.doesNotMatch(await tile.innerText(), /fleet connected|hourly wakes|daily wakes|active spaces/i);
  const origin = page.url();
  await link.click();
  await page.waitForURL((url) => url.pathname === "/usage");
  await page.locator('[data-app-modal] button[aria-label="Close"]').click();
  await page.waitForURL(origin);
  await link.waitFor();
  await page.locator('[data-board-tile="bw_root_brief"]').scrollIntoViewIfNeeded();
}

async function verifyBoardHeader(page: Page, name: string, spaceId: string | null) {
  const path = page.getByRole("navigation", { name: "Board path" });
  const scope = path.getByRole("button", { name, exact: true });
  await scope.locator(spaceId ? "[data-space-icon]" : "svg.lucide-folder-root").waitFor();
  if (!spaceId) assert.equal((await scope.innerText()).trim(), "", "Root must be icon-only");
  const tabs = path.locator("[data-echo-board-tabs]");
  await tabs.getByText("Board", { exact: true }).waitFor();
  assert.equal(await path.getByText("/", { exact: true }).count(), 0, "Board tabs are not path segments");
  const identity = await (spaceId ? scope : scope.locator("svg.lucide-folder-root")).boundingBox();
  const row = await tabs.boundingBox();
  assert(
    identity && row && Math.abs(row.x - (identity.x + identity.width) - 16) <= 1,
    "Expected a 16px gap between the visible workspace and Board tabs",
  );
  if (!spaceId) {
    const operations = tabs.getByRole("button", { name: "Operations", exact: true });
    await operations.hover();
    assert(
      await tabs.evaluate((element) => {
        const active = element.querySelector('button[aria-pressed="true"]');
        const hovered = element.querySelector('button[aria-pressed="false"]:hover');
        if (!active || !hovered) return false;
        const selected = getComputedStyle(active);
        const highlight = getComputedStyle(hovered);
        const buttons = [...element.querySelectorAll("button")];
        return selected.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          selected.backgroundColor === highlight.backgroundColor &&
          selected.color === highlight.color &&
          buttons.every((button, index) => {
            const box = button.getBoundingClientRect();
            const previous = buttons[index - 1]?.getBoundingClientRect();
            return box.height === 28 && (!previous || Math.abs(box.left - previous.right - 4) <= 0.6);
          });
      }),
      "Board, Operations and the add control should align with even gaps and consistent hover styling",
    );
    const settings = page.getByRole("button", { name: /^Space settings for / });
    assert.equal(await settings.count(), 0, "Root has no Space settings");
    await operations.click();
    await tabs.getByRole("button", { name: "Operations", exact: true, pressed: true }).waitFor();
  }
  await scope.click();
  const boardPath = spaceId ? "/echo/spaces/" + spaceId : "/echo";
  await page.waitForURL((url) => url.pathname === boardPath);
  await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  const launcher = await verifyMinimizedComposer(page, "board");
  await launcher.click();
  const orchestrator = page.locator(
    `[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId ?? "all"}"]`,
  );
  await orchestrator.locator("[data-echo-orchestrator-chat]").waitFor();
  assert.equal(await orchestrator.locator("[data-board-orchestrator-open]").count(), 0,
    "The full conversation should not repeat the compact launcher");
  const conversation = orchestrator.getByRole("navigation", { name: "Orchestrator path" });
  const workspace = conversation.locator("[data-echo-workspace]");
  const switcher = conversation.locator('[aria-current="page"] [data-echo-orchestrator-switcher]');
  await switcher.locator("svg.lucide-chevron-down").waitFor();
  assert.equal(await switcher.getAttribute("aria-label"), "Switch Orchestrator");
  assert.equal(await workspace.locator("svg.lucide-chevron-down").count(), 0);
  assert.equal(await workspace.getAttribute("data-echo-workspace"), spaceId ?? "root");
  if (spaceId) await workspace.getByText(name, { exact: true }).waitFor();
  else assert.equal((await workspace.innerText()).trim(), "", "Root must stay icon-only");
  const current = conversation.locator('[aria-current="page"]');
  await current.getByText("Orchestrator", { exact: true }).waitFor();
  assert.equal(await current.locator("svg").count(), 1, "Only the menu chevron belongs on the title");
  await page.mouse.move(0, 0);
  await shot(spaceId ? "10-space-orchestrator" : "01-root-orchestrator");
  for (const width of [1440, 390, 320]) {
    if (width !== 1440) await page.setViewportSize({ width, height: 844 });
    const spacing = await workspace.evaluate((button) => {
      const nav = button.closest("nav")!;
      const content = (button.querySelector(".lucide-folder-root") ?? button).getBoundingClientRect();
      const slash = nav.querySelector('li[aria-hidden="true"]')!.getBoundingClientRect();
      const title = nav.querySelector('[aria-current="page"]')!.getBoundingClientRect();
      const target = button.getBoundingClientRect();
      return {
        inset: content.left - nav.getBoundingClientRect().left,
        before: slash.left - content.right,
        after: title.left - slash.right,
        target: Math.min(target.width, target.height),
      };
    });
    assert(
      Math.abs(spacing.inset) <= 1 && spacing.before > 0 && Math.abs(spacing.before - spacing.after) <= 1,
      `${name} breadcrumb at ${width}px has uneven spacing: ${JSON.stringify(spacing)}`,
    );
    if (!spaceId) assert(spacing.target >= (width < 640 ? 32 : 28), "Root click target shrank");
  }
  const popup = page.locator("[data-orchestrator-scope-picker]");
  await switcher.click();
  await popup.getByRole("option").filter({ has: page.getByText(name, { exact: true }) })
    .locator("svg.lucide-check").waitFor();
  await shot(spaceId ? "10-compact-orchestrator-switcher" : "01-compact-orchestrator-switcher");
  assert(
    await popup.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
    }),
    `${name} Orchestrator picker exceeds the phone viewport`,
  );
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await switcher.and(page.locator(":focus")).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.locator("[data-app-sidebar]");
  const brand = sidebar.getByRole("link", { name: "Echo", exact: true });
  const back = sidebar.getByRole("button", { name: "Go back", exact: true });
  const forward = sidebar.getByRole("button", { name: "Go forward", exact: true });
  await back.waitFor();
  await forward.waitFor();
  assert(await forward.isDisabled(), "Forward must start disabled on a fresh navigation");
  await back.click();
  await scope.waitFor();
  if (!spaceId) {
    // At 800px the desktop sidebar is clamped to its minimum width.
    await page.setViewportSize({ width: 800, height: 900 });
    await shot("01-root-history");
  }
  const [sidebarBox, logo, previous, next] = await Promise.all(
    [sidebar, brand, back, forward].map((element) => element.boundingBox()),
  );
  assert(
    sidebarBox && logo && previous && next &&
      previous.x >= logo.x + logo.width && next.x >= previous.x + previous.width &&
      next.x + next.width <= sidebarBox.x + sidebarBox.width &&
      Math.abs(previous.y - next.y) <= 1 && Math.abs(logo.y - previous.y) <= 1,
    "Back and Forward must fit beside the Echo wordmark on one line",
  );
  await forward.click();
  await workspace.waitFor();
  assert(await forward.isDisabled(), "Forward stayed enabled at the end of history");
  await workspace.click();
  await page.waitForURL((url) => url.pathname === boardPath);
  await scope.waitFor();
  if (!spaceId) {
    await page.setViewportSize({ width: 1440, height: 900 });
    return;
  }
  console.log("Verified sidebar Back and Forward on Root and Space Boards at normal and minimum widths.");

  // The startup route restores the last Space. Clicking Echo must bypass it.
  const rootBoard = async () => {
    await page.waitForURL((url) => url.pathname === "/echo" && !url.search);
    await path.locator('[data-echo-workspace="root"]').waitFor();
    await tabs.getByRole("button", { name: "Board", exact: true, pressed: true }).waitFor();
  };
  const spaceSwitcher = sidebar.locator(`[data-space-switcher][aria-label*="${name}"]`);
  await spaceSwitcher.waitFor();
  assert.equal(await brand.getAttribute("href"), "/echo");
  await brand.click();
  await rootBoard();
  await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
  await page.goBack();
  await scope.waitFor();
  await spaceSwitcher.waitFor();
  await page.goForward();
  await rootBoard();
  await back.click();
  await scope.waitFor();
  await spaceSwitcher.waitFor();

  const toggle = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
  await toggle.click();
  await page.locator('[data-sidebar-control] [aria-pressed="false"]').waitFor();
  await shot("10-collapsed-board");
  const trigger = await toggle.boundingBox();
  const label = await scope.getByText(name, { exact: true }).boundingBox();
  assert(
    trigger && label && label.width > 1 && trigger.x + trigger.width <= label.x,
    "The workspace name must stay visible beside the sidebar toggle",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("10-compact-board");
  assert(
    await path.evaluate((nav) => {
      const box = nav.getBoundingClientRect();
      const workspace = nav.querySelector("[data-echo-workspace]")!.getBoundingClientRect();
      const tabs = nav.querySelector("[data-echo-board-tabs]")!.getBoundingClientRect();
      const header = nav.closest("header")!;
      return (
        workspace.width > 0 && workspace.left >= 0 && workspace.right <= tabs.left &&
        tabs.width > 0 && tabs.right <= box.right + 1 &&
        header.scrollWidth <= header.clientWidth + 1 &&
        [...header.querySelectorAll("button")].every((button) => {
          const rect = button.getBoundingClientRect();
          return !rect.width || nav.contains(button) || rect.left >= box.right;
        })
      );
    }),
    "Compact Board path overlaps the tabs or header controls",
  );
  await toggle.click();
  await spaceSwitcher.waitFor();
  await brand.click();
  await sidebar.waitFor({ state: "hidden" });
  await rootBoard();
  await page.goBack();
  await scope.waitFor();
  console.log("Verified Echo opens the Root board from a Space, closes the mobile sidebar and preserves history.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Space settings for " + name, exact: true }).click();
  await page.locator(`[data-space-settings-id="${spaceId}"]`).waitFor();
  await page.getByRole("button", { name: "Space scope: " + name, exact: true }).waitFor();
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await scope.waitFor();
  await toggle.click();
  await page.locator('[data-sidebar-control] [aria-pressed="true"]').waitFor();
}

async function verifySidebarGrouping(page: Page, base: string) {
  const sidebar = page.locator("[data-app-sidebar]");
  // T3 briefly keeps an inert copy of a removed row for the exit animation.
  const cards = (kind: string) =>
    sidebar.locator(`li[data-echo-outline-key]:not([inert]) [data-sidebar-row^="${kind}:"]`);
  const identities = (kind: string) => cards(kind).evaluateAll(
    (rows) => rows.map((row) => row.getAttribute("data-sidebar-row")!),
  );
  const reset = async (card: Locator) => {
    await card.click({ button: "right" });
    await page.getByText("Reset order and groups", { exact: true }).last().click();
  };
  const createGroup = async (name: string) => {
    const dialog = page.getByRole("dialog", { name: "Add to group" });
    await dialog.getByRole("textbox", { name: "Group name" }).fill(name);
    await dialog.getByRole("button", { name: "Create group", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const lifted = sidebar.locator("li[data-echo-outline-key][data-echo-dragging]");
  const drag = async (from: Locator, to: Locator, inspect?: () => Promise<void>) => {
    await to.scrollIntoViewIfNeeded();
    const a = await from.boundingBox();
    const b = await to.boundingBox();
    assert(a && b);
    const x = a.x + 35;
    await page.mouse.move(x, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, b.y + b.height / 2, { steps: 8 });
    await lifted.waitFor();
    await inspect?.();
    await page.mouse.up();
    await lifted.waitFor({ state: "detached" });
  };
  const actions = cards("action");
  await actions.nth(2).waitFor();
  const original = await identities("action");
  await drag(actions.first(), actions.nth(1), async () => {
    // Both the grabbed card and its sibling must move before release.
    await page.waitForFunction(() => {
      const source = document.querySelector("[data-echo-dragging]");
      const sibling = source?.nextElementSibling;
      return source && sibling &&
        sibling.getBoundingClientRect().bottom <= source.getBoundingClientRect().top + 2;
    });
    assert.equal(await lifted.locator("[data-sidebar-row]").getAttribute("data-sidebar-row"), original[0]);
    await page.keyboard.press("Escape");
  });
  assert.deepEqual(await identities("action"), original, "Escape must cancel the drag");
  await drag(actions.first(), actions.nth(1));
  assert.equal((await identities("action"))[0], original[1], "Action drag should reorder without opening");
  await page.reload();
  await actions.nth(2).waitFor();
  assert.equal((await identities("action"))[0], original[1], "Manual order should survive reload");
  await page.getByRole("button", { name: /^Start with the first/ }).click();
  await page.waitForURL((url) => url.pathname.endsWith("/" + original[1]!.slice(7)));
  await page.goBack();
  await actions.first().waitFor();
  await reset(actions.first());
  assert.deepEqual(await identities("action"), original);
  const queue = sidebar.locator('[data-sidebar-row="section:actions"]');
  await queue.click();
  const spaces = cards("space");
  const spaceOrder = await identities("space");
  const groups = cards("group");
  await spaces.nth(1).click({ button: "right" });
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Delivery");
  await groups.first().filter({ hasText: "Delivery" }).waitFor();
  const delivery = await groups.first().getAttribute("data-sidebar-row");
  assert(delivery);
  await drag(spaces.nth(2), spaces.nth(1));
  assert.equal(await spaces.nth(1).getAttribute("data-sidebar-parent"), delivery);
  assert.equal(await spaces.nth(2).getAttribute("data-sidebar-parent"), delivery);
  assert.deepEqual((await identities("space")).slice(1, 3), [spaceOrder[2], spaceOrder[1]]);

  // The leading edge of the entire group, not just its heading, crosses the next Space.
  const heading = groups.first();
  const start = await heading.boundingBox();
  const next = await spaces.nth(3).boundingBox();
  assert(start && next);
  const x = start.x + 35;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + next.height, { steps: 8 });
  await lifted.waitFor();
  const carried = sidebar.locator("li[data-echo-carried]");
  assert.equal(await carried.count(), 2);
  await page.waitForFunction((distance) => {
    const block = document.querySelectorAll("li[data-echo-dragging], li[data-echo-carried]");
    return block.length === 3 && [...block].every((row) => {
      const { transform } = getComputedStyle(row);
      return transform !== "none" && Math.abs(new DOMMatrixReadOnly(transform).m42 - distance) < 2;
    });
  }, next.height);
  await shot("01-sidebar-group-drag");
  // Select a child as soon as the dragged group lands, before the next paint.
  // Delayed focus restoration must not redirect Alt+Right to the heading.
  await lifted.evaluate((row, id) => {
    const list = row.parentElement!;
    const release = new MutationObserver(() => {
      if (row.hasAttribute("data-echo-dragging")) return;
      release.disconnect();
      list.querySelector<HTMLElement>(`li:not([inert]) [data-sidebar-row="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true });
    });
    release.observe(row, { attributeFilter: ["data-echo-dragging"] });
  }, spaceOrder[1]!);
  await page.mouse.up();
  await carried.first().waitFor({ state: "detached" });
  assert.deepEqual((await identities("space")).slice(1, 4), [spaceOrder[3], spaceOrder[2], spaceOrder[1]]);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-sidebar-row")),
    spaceOrder[1], "A completed group drag must not steal focus from the next selection");
  await page.keyboard.press("Alt+ArrowRight");
  assert.equal(await page.getByRole("textbox", { name: "Group name" }).inputValue(), "");
  await createGroup("Launch");
  await groups.nth(1).filter({ hasText: "Launch" }).waitFor();
  assert.equal(await groups.count(), 2);
  assert.equal(await groups.nth(1).getAttribute("data-sidebar-parent"), delivery);
  await groups.first().click();
  assert.equal(await spaces.count(), spaceOrder.length - 2);
  await groups.first().click();
  await shot("01-sidebar-groups");
  const launch = await groups.nth(1).getAttribute("data-sidebar-row");
  assert(launch);
  const groupedOrder = await identities("space");
  const members = groupedOrder.slice(2, 4).map((id) => id.slice("space:".length));
  const clusterHead = (group: string) =>
    page.locator(`[data-orbit-cluster-head="${group.slice("group:".length)}"]`);
  const path = page.getByRole("navigation", { name: "Orbit path" });
  // Cold loads in each view must restore the same group IDs, nesting and members.
  await page.goto(base + "/echo/orbit");
  await clusterHead(delivery).filter({ hasText: "Delivery" }).waitFor();
  assert.equal(await clusterHead(launch).count(), 0, "A subgroup must not leak into Root");
  await clusterHead(delivery).click();
  await path.getByText("Delivery", { exact: true }).waitFor();
  await clusterHead(launch).filter({ hasText: "Launch" }).click();
  await path.getByText("Launch", { exact: true }).click();
  const rename = path.getByRole("textbox", { name: "Group name" });
  await rename.fill("Release");
  await rename.press("Enter");
  await path.getByText("Release", { exact: true }).waitFor();
  await page.reload();
  await path.getByText("Release", { exact: true }).waitFor();
  const nodes = page.locator("[data-orbit-canvas] [data-orbit-space-id]");
  await nodes.nth(1).waitFor({ state: "attached" });
  assert.deepEqual(
    (await nodes.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-orbit-space-id")))).sort(),
    members.toSorted(),
    "Orbit should show exactly the Spaces nested in the sidebar subgroup",
  );
  await page.goto(base + "/echo");
  await groups.nth(1).filter({ hasText: "Release" }).waitFor();
  assert.match(await groups.first().innerText(), /Delivery/);
  assert.deepEqual(await identities("group"), [delivery, launch]);
  assert.equal(await groups.nth(1).getAttribute("data-sidebar-parent"), delivery);
  assert.deepEqual(await identities("space"), groupedOrder);
  for (const index of [2, 3]) assert.equal(await spaces.nth(index).getAttribute("data-sidebar-parent"), launch);
  await reset(spaces.nth(2));
  assert.deepEqual(await identities("space"), spaceOrder);
  assert.equal(await groups.count(), 0);

  // The keyboard/touch path in Orbit can seed a single-member group. Dropping
  // another Space onto its collapsed heading must keep the group closed.
  await page.goto(base + "/echo/orbit");
  await page.locator("[data-orbit-layout-trigger]").click();
  await page.getByText("Arrange Spaces…", { exact: true }).click();
  const arrange = page.getByRole("dialog", { name: "Arrange Spaces" });
  await arrange.getByRole("button", { name: "Change group" }).click();
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Operations");
  await arrange.getByRole("button", { name: "Change group" }).filter({ hasText: "Operations" }).waitFor();
  await arrange.getByRole("button", { name: "Done" }).click();
  await page.locator("[data-orbit-cluster-head]").filter({ hasText: "Operations" }).waitFor();
  await page.goto(base + "/echo");
  await heading.filter({ hasText: "Operations" }).click();
  assert.equal(await spaces.count(), spaceOrder.length - 1);
  const addition = await spaces.first().getAttribute("data-sidebar-row");
  await drag(spaces.first(), heading);
  assert.equal(await heading.getAttribute("aria-expanded"), "false");
  assert.equal(await spaces.count(), spaceOrder.length - 2);
  await heading.click();
  const operations = await heading.getAttribute("data-sidebar-row");
  const membersInGroup = sidebar.locator(`li[data-echo-outline-key]:not([inert]) [data-sidebar-parent="${operations}"]`);
  assert.equal(await membersInGroup.count(), 2);
  assert.equal(await membersInGroup.first().getAttribute("data-sidebar-row"), addition);
  await reset(membersInGroup.first());
  assert.deepEqual(await identities("space"), spaceOrder);
  await queue.click();
  await sidebar.locator('button[data-space-id][title="Loftline"]').click();
  const goals = cards("goal");
  await goals.nth(1).waitFor();
  const goalOrder = await identities("goal");
  await drag(goals.first(), goals.nth(1));
  assert.equal((await identities("goal"))[0], goalOrder[1]);
  const firstGoal = await goals.first().getAttribute("title");
  await sidebar.locator("[data-goal-switcher]").click();
  const picker = page.locator("[data-goal-scope-picker]");
  const firstChoice = picker.getByRole("option").nth(2);
  await firstChoice.waitFor();
  assert.equal(await firstChoice.innerText(), firstGoal, "The picker should follow manual Goal order");
  await picker.getByPlaceholder("Search goals...").press("Escape");
  await picker.waitFor({ state: "hidden" });
  await goals.first().press("Alt+ArrowDown");
  assert.deepEqual(await identities("goal"), goalOrder);
  await reset(goals.first());

  // A pause is a status change, including in manually arranged groups.
  const review = goals.filter({ hasText: "Viewer review" });
  await review.click({ button: "right" });
  await page.getByText("Add to group…", { exact: true }).last().click();
  await createGroup("Reviews");
  const reviews = groups.filter({ hasText: "Reviews" });
  await reviews.waitFor();
  const parent = await reviews.getAttribute("data-sidebar-row");
  const groupedGoalOrder = await identities("goal");
  await review.click();
  await page.getByRole("button", { name: "Pause goal", exact: true }).click();
  await review.getByText("Paused · Loop", { exact: true }).waitFor();
  await page.getByText("Loop is paused", { exact: true }).waitFor();
  assert.equal(await sidebar.locator('[data-sidebar-section="paused"]').count(), 0);
  assert.equal(await sidebar.locator('[data-sidebar-row="section:goals"] > span:last-of-type').innerText(), "2");
  assert.match(await sidebar.locator("[data-space-switcher]").innerText(), /2 goals/);
  await review.locator('[aria-label="Pending actions: 1"]').waitFor();
  await review.getByText("1/3", { exact: true }).waitFor();
  assert.equal(await review.getAttribute("data-sidebar-parent"), parent);
  assert.deepEqual(await identities("goal"), groupedGoalOrder);
  await shot("01-paused-goal");
  await page.getByRole("button", { name: "Resume goal", exact: true }).click();
  await review.getByText("Loop", { exact: true }).waitFor();
  await page.getByText("Loop is active", { exact: true }).waitFor();
  assert.equal(await review.getAttribute("data-sidebar-parent"), parent);
  assert.deepEqual(await identities("goal"), groupedGoalOrder);
  await reset(review);
  await page.goto(base + "/echo");
  await actions.nth(2).waitFor();
  console.log("Verified sidebar drags, triage order, nested Orbit groups, rename persistence, collapse, keyboard Goal moves and reset.");
}

async function verifyNewThreadHover(page: Page) {
  const palette = page.locator("[data-command-palette]");
  const items = palette.locator('[data-slot="command-item"]');
  const first = items.first();
  await palette.getByText("No project", { exact: true }).waitFor();
  assert.match(await first.innerText(), /Orchestrator/);
  const background = () => first.evaluate((row) => getComputedStyle(row).backgroundColor);
  const idle = await background();
  await first.hover();
  const hovered = await background();
  assert.notEqual(hovered, idle, "The first hover should highlight Orchestrator");
  await page.keyboard.press("ArrowDown");
  await items.nth(1).and(palette.locator("[data-active]")).waitFor();
  assert.equal(await background(), idle, "Keyboard navigation should move the hover highlight");
  await page.keyboard.press("ArrowUp");
  await first.and(palette.locator("[data-active]")).waitFor();
  assert.equal(await background(), hovered, "Mouse and keyboard highlights should match");
  await page.keyboard.press("ArrowUp");
  await items.last().and(palette.locator("[data-active]")).waitFor();
  await page.keyboard.press("ArrowDown");
  await first.and(palette.locator("[data-active]")).waitFor();
}

async function verifySidebarControls(page: Page, group: "spaces" | "goals") {
  const sidebar = page.locator("[data-app-sidebar]");
  const pending = sidebar.locator('[data-sidebar-row="section:actions"]');
  assert(
    await pending.evaluate((row) => {
      const sticky = row.closest(".sticky");
      const surface = row.closest('[data-sidebar="sidebar"]');
      if (!sticky || !surface) return false;
      const bar = getComputedStyle(sticky);
      const native = getComputedStyle(surface);
      return bar.position === "sticky" && bar.backgroundColor === native.backgroundColor &&
        bar.backgroundImage === native.backgroundImage && bar.backgroundSize === native.backgroundSize;
    }),
    "The sticky queue header must match the native sidebar color and grain",
  );
  const header = sidebar.locator(`[data-sidebar-row="section:${group}"]`);
  const space = group === "spaces";
  const section = sidebar.locator(`[data-sidebar-section="${group}"]`);
  const items = section.locator(`[data-sidebar-row^="${space ? "space" : "goal"}:"]`);
  const picker = sidebar.locator(space ? "[data-space-switcher]" : "[data-goal-switcher]");
  const projects = sidebar.locator('button[aria-label^="Projects"]').first();
  const newThread = sidebar.getByRole("button", { name: "New thread", exact: true });
  assert.equal(await picker.getAttribute("aria-label"), space ? "Spaces" : "Goals");
  assert.equal(await sidebar.locator("[data-goal-switcher]").count(), space ? 0 : 1);
  assert.equal(await section.locator('svg.lucide-plus, [data-sidebar-action-for^="section:"]').count(), 0);
  const title = header.locator(":scope > span:first-child");
  const count = header.locator(":scope > span:last-of-type");
  const chevron = header.locator(":scope > svg:last-child");
  await items.first().waitFor();
  const total = await items.count();
  assert.equal(await count.innerText(), String(total));
  const positions = () => Promise.all([title, count, chevron].map((item) =>
    item.evaluate((el) => {
      if (!el.checkVisibility({ checkOpacity: true })) throw new Error("Hidden section control");
      const { left, right, top, height } = el.getBoundingClientRect();
      const row = el.closest("[data-sidebar-section]")!.getBoundingClientRect();
      return { left, right, center: top + height / 2 - row.top };
    }),
  ));
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(width / 2, 40);
    const [scope, folder, compose] = await Promise.all(
      [picker, projects, newThread].map((button) => button.boundingBox()),
    );
    assert(
      scope && folder && compose &&
        scope.y === folder.y && scope.height === folder.height && scope.width === folder.width &&
        Math.abs(scope.x + scope.width - folder.x) <= 1 &&
        Math.abs(folder.x + folder.width - compose.x) <= 1,
      `Expected ${group}, Projects and New thread side by side at ${width}px`,
    );
    await header.scrollIntoViewIfNeeded();
    const idle = await positions();
    const [label, number, arrow] = idle;
    const reference = await pending.locator(":scope > svg:last-child").boundingBox();
    assert(
      reference && label && number && arrow && label.right < number.left &&
        number.right <= arrow.left && arrow.left - number.right <= 10 &&
        Math.abs(reference.x - arrow.left) <= 1 &&
        idle.every((item) => Math.abs(item.center - label.center) <= 1),
      `Misaligned ${group} controls at ${width}px: ${JSON.stringify(idle)}`,
    );
    await header.hover();
    assert.deepEqual(await positions(), idle, "Hover should preserve the count and layout");
    await page.mouse.move(width / 2, 40);
    await header.focus();
    assert.deepEqual(await positions(), idle, "Keyboard focus should preserve the count and layout");
  }
  await header.press("Enter");
  assert.equal(await header.getAttribute("aria-expanded"), "false");
  assert.equal(await count.innerText(), String(total), "The count must remain when collapsed");
  await items.first().waitFor({ state: "hidden" });
  await chevron.click();
  assert.equal(await header.getAttribute("aria-expanded"), "true");
  await items.first().waitFor();
  assert.equal(await items.count(), total);
  await header.blur();
  const row = space
    ? sidebar.locator('button[data-space-id][title="Loftline"]')
    : sidebar.locator('[data-sidebar-section="goals"] button[data-sidebar-row^="goal:"]').first();
  await row.scrollIntoViewIfNeeded();
  assert.equal(
    await sidebar.locator('[data-sidebar-action-for^="space:"], [data-sidebar-action-for^="goal:"]').count(),
    0,
    "Space and Goal rows should not have a separate menu button",
  );
  const badge = row.locator('[aria-label^="Pending actions:"]');
  const badgeBox = space || (await badge.count()) ? await badge.boundingBox() : null;
  if (space) {
    assert(
      await row.evaluate((button) => {
        const style = getComputedStyle(button);
        return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderWidth === "0px";
      }),
      "Idle Space rows should be transparent and borderless like native threads",
    );
    const card = await row.boundingBox();
    const inset = await row.evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineEnd));
    assert(
      badgeBox && card && Math.abs(card.x + card.width - inset - badgeBox.x - badgeBox.width) <= 1,
      "The pending count should use the Space row's full trailing edge",
    );
  }
  await row.hover();
  assert(
    await row.evaluate((button) => getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)"),
    "Hover should highlight the entire row",
  );
  if (badgeBox) {
    assert.deepEqual(await badge.boundingBox(), badgeBox, "Hover should keep the pending count in place");
    assert(await badge.evaluate((el) => el.checkVisibility({ checkOpacity: true })));
  }
  const item = page.getByText(space ? "Space settings" : "Add to group…", { exact: true }).last();
  await row.click({ button: "right" });
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
  await row.press("Shift+F10");
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
}

let fixtureCookie = "";
async function waitForPairingLink() {
  const { browserLaunchUrl, sessionCookie } = await seedAndPairDemo(server, home, port);
  fixtureCookie = sessionCookie;
  return browserLaunchUrl;
}
try {
  const link = await waitForPairingLink();
  browser = await chromium.launch({
    executablePath: findBrowserExecutable(), headless: true,
    env: offlineEnvironment(Path.join(home, "browser")), args: offlineBrowserArgs,
  });
  page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  page.context().on("request", (request) => server.browserRequest(request.url()));
  page.on("websocket", (socket) => server.browserRequest(socket.url()));
  page.setDefaultTimeout(18_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(link);
  await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  const base = "http://127.0.0.1:" + port;
  const go = async (path: string) => {
    await page!.goto(base + path, { waitUntil: "domcontentloaded" });
  };
  const narrow = async (label: string) => {
    await page!.setViewportSize({ width: 390, height: 844 });
    await shot(label);
    assert(
      await page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      "Unexpected page overflow in " + label,
    );
    await page!.setViewportSize({ width: 1440, height: 900 });
  };
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await verifyStartup(page, base, "orbit");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await verifyStartup(page, base, "board");
  console.log("Verified a single splash through cold Orbit and Board loads.");
  await page.getByText("Kestrel", { exact: true }).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await shot("01-root");
  await verifyMinimizedComposer(page, "board");
  await verifyUsageWidget(page);
  await verifySidebarControls(page, "spaces");
  await verifySidebarGrouping(page, base);
  await verifyQueueSizes(page,base);
  await verifyTitleMenus(page, base);
  await verifyBoardHeader(page, "Root", null);
  await verifyWidgetBuildDraft(page);
  const sidebar = page.locator("[data-app-sidebar]");
  const projects = sidebar.locator('button[aria-label^="Projects"]').first();
  const spaces = sidebar.locator("[data-space-switcher]");
  const action = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Configure staging canary" })
    .first();
  const actionId = (await action.getAttribute("data-sidebar-row"))!.slice("action:".length);
  assert(!(await sidebar.getByText("Root", { exact: true }).count()), "Redundant Root selector");
  assert(
    !(await sidebar.getByText("No projects yet", { exact: true }).count()),
    "Empty Projects footer",
  );
  assert(!(await page.locator(".sidebar-stage-backdrop").count()), "Unexpected channel artwork");
  assert(!(await page.title()).includes("Nightly"));
  const firstAction = sidebar.locator('[data-sidebar-row^="action:"]').first();
  const queuedAction = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Publish @loftline" })
    .first();
  const queuedId = (await queuedAction.getAttribute("data-sidebar-row"))!.slice("action:".length);
  await verifyHoverControl(firstAction, "Snooze action");
  await shot("02-hover");
  await sidebar.locator('button[data-space-id][title="Loftline"]').hover();
  await shot("02-space-hover");
  await verifySpaceSwitcher(page, spaces, projects);
  const add = page.getByText("Add project", { exact: true }).last();
  await add.click();
  await page.getByText("New project", { exact: true }).first().click();
  const field = page.getByPlaceholder("Project name");
  await field.fill("EchoRendererTest");
  await field.press("Enter");
  const threadPath = page.getByRole("navigation", { name: "Thread breadcrumb" });
  const newInProject = threadPath.getByRole("button", {
    name: "New thread in EchoRendererTest",
    exact: true,
  });
  await newInProject.waitFor();
  const draftTitle = threadPath.locator("[data-echo-title-switcher]");
  const draftInput = page.locator('[contenteditable="true"]:visible').last();
  await draftInput.click();
  await page.keyboard.insertText("Unsent project draft");
  await draftInput.filter({ hasText: "Unsent project draft" }).waitFor();
  await newInProject.click();
  await draftInput.filter({hasText: "Unsent project draft"}).waitFor({state: "hidden"});
  await draftTitle.click();
  await page.locator("[data-breadcrumb-picker]").getByText("Unsent project draft").click();
  await draftInput.filter({hasText: "Unsent project draft"}).waitFor();
  await draftInput.press("ControlOrMeta+a");
  await draftInput.press("Backspace");
  assert.equal(
    await threadPath.locator("[data-echo-workspace]").count(),
    0,
    "Unassigned Project acquired a Space",
  );
  await shot("05-created");
  assert.equal(await page.locator('[data-stage-art="nightly"]').count(), 0, "Nightly Send artwork");
  await projects.click();
  const option = page.getByRole("option", { name: /EchoRendererTest/ }).first();
  await option.waitFor();
  assert.equal(
    await page.getByRole("option", { name: "demo", exact: true }).count(),
    0,
    "Demo storage root appeared as a project",
  );
  await shot("06-projects");
  const projectLayout = await scopePickerLayout(page.locator('[data-slot="combobox-popup"]'), 3);
  await page.keyboard.press("Escape");
  await spaces.click();
  const spacePopup = page.locator("[data-space-scope-picker]");
  const loftline = spacePopup.getByRole("option", { name: "Loftline", exact: true });
  await loftline.hover();
  await shot("06-space-row");
  assert.deepEqual(
    await scopePickerLayout(spacePopup, 3),
    projectLayout,
    "The first Space row should align with the first native Project row",
  );
  await loftline.locator('[title="Space settings for Loftline"]').click();
  await page.getByRole("button", { name: "Space scope: Loftline", exact: true }).waitFor();
  const picker = page.locator('button[aria-label^="Space scope:"]');
  await picker.waitFor();
  await page.locator("#space-appearance")
    .getByRole("button", { name: "Choose a space icon", exact: true })
    .waitFor();
  await shot("07-focus");
  const chooseSpace = async (name: "All spaces" | "Kestrel" | "Loftline", screenshot?: string) => {
    await picker.click();
    const choice = page!.getByRole("menuitemradio", { name: new RegExp(name) });
    await choice.waitFor();
    if (screenshot) await shot(screenshot);
    await choice.click();
    await page!.getByRole("button", { name: "Space scope: " + name, exact: true }).waitFor();
  };
  const section = page.locator("#space-projects");
  const addProject = section.getByRole("button", { name: "Add project", exact: true });
  const linked = section.getByRole("button", { name: /^Unlink .*EchoRendererTest/ });
  const palette = page.locator("[data-command-palette]");
  const existing = palette.getByText("EchoRendererTest", { exact: true });
  const search = palette.getByRole("combobox");
  const create = palette.getByText("Create new project…", { exact: true });
  const checkmark = palette.locator('[aria-label="Already linked"]');
  await chooseSpace("Kestrel", "08-picker");
  assert.equal(await section.getByText("EchoRendererTest", { exact: true }).count(), 0);
  await addProject.click();
  await existing.waitFor();
  await create.waitFor();
  await palette.getByText("Open local folder…", { exact: true }).waitFor();
  await palette.getByText("Clone repository…", { exact: true }).waitFor();
  await shot("08-project-picker");
  await narrow("08-compact-project-picker");
  await search.fill("no-such-project-76952");
  await existing.waitFor({ state: "hidden" });
  await search.fill("renderertest");
  await existing.click();
  await palette.waitFor({ state: "hidden" });
  await linked.waitFor();
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot("09-linked");
  await addProject.click();
  await existing.waitFor();
  await checkmark.waitFor();
  assert.equal(
    await palette.locator('[data-slot="command-item"]').filter({ hasText: "EchoRendererTest" }).count(),
    0,
    "Already-linked Projects should not be selectable again",
  );
  await shot("09-already-linked");
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden" });
  await chooseSpace("Loftline");
  assert.equal(await section.getByText("EchoRendererTest", { exact: true }).count(), 0);
  await addProject.click();
  await existing.click();
  await palette.waitFor({ state: "hidden" });
  await linked.waitFor();
  await chooseSpace("All spaces");
  const settings = page.locator("[data-settings-page-scroll]");
  const choices = settings.locator("[data-space-settings-choice]");
  const environment = settings.locator('button[aria-label^="Environment scope:"]');
  await choices.nth(5).waitFor();
  await page.locator('[data-slot="toast-title"]').filter({ hasText: "Project linked" }).first().waitFor({ state: "hidden" });
  await shot("09-your-spaces");
  await settings.getByRole("button", { name: "Add space", exact: true }).click();
  const creation = page.getByRole("dialog", { name: "New Space", exact: true });
  await creation.getByRole("button", { name: "Cancel" }).click();
  await creation.waitFor({ state: "hidden" });
  assert.equal(await environment.count(), 0, "The Space overview must only select a Space");
  await narrow("09-compact-spaces");
  // T3 retains native settings scope between pages. Even a removed machine must
  // leave the Master's full directory and linked Projects accessible.
  const staleMachine = "env_removed_from_demo";
  await go("/settings/spaces?machine=" + staleMachine);
  await choices.nth(5).waitFor();
  assert.equal(await choices.count(), 6);
  assert.equal(await environment.count(), 0);
  await picker.click();
  await page.getByRole("menuitemradio", { name: "All spaces", exact: true }).waitFor();
  assert.equal(await page.getByRole("menuitemradio").count(), 7, "A machine hid Spaces from the picker");
  await page.keyboard.press("Escape");
  await chooseSpace("Kestrel");
  await page.reload();
  await linked.waitFor();
  const scopedUrl = new URL(page.url());
  assert.equal(scopedUrl.searchParams.get("machine"), staleMachine, "Choosing a Space reset the native scope");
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
  assert(projectUrl.searchParams.get("machine") && projectUrl.searchParams.get("machine") !== staleMachine,
    "Opening a linked Project should target its own machine");
  await environment.click();
  await page.getByRole("menuitemradio", { name: "All environments", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(
    spaceDetail,
    projectDetail,
    "Selected Space settings should match native Project controls and spacing",
  );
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
    assert.match(await modelPicker.innerText(), /Offline fixture|echo-offline/i);
    await modelPicker.click();
    await page.locator('[data-model-picker-provider="codex"]').waitFor();
    assert.equal(await page.getByRole("button", { name: /^(Open provider setup|Set up )/ }).count(), 0);
    await page.keyboard.press("Escape");
  }
  await go(settingsPath);
  await linked.waitFor();
  await verifyWorkerAutomation(page);
  console.log("Verified Master-owned Spaces, native Project scope and shared settings layout on desktop and compact screens.");
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.locator("#space-rules").evaluate((el) => el.scrollWidth <= el.clientWidth),
    "Automation and approvals overflow the settings section on a phone");
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  assert(await section.evaluate((element) => element.scrollWidth <= element.clientWidth),
    "Linked Projects overflow the settings section on a phone");
  await narrow("09-compact-settings");
  await page.getByRole("button", { name: "Open Space", exact: true }).click();
  await sidebar.locator('[data-space-switcher][aria-label*="Kestrel"]').waitFor();
  assert.equal(await sidebar.getByRole("button", { name: "Root", exact: true }).count(), 0);
  await sidebar.locator("[data-space-switcher]").click();
  await page.getByRole("option", { name: "Root", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await shot("10-space");
  await verifySidebarControls(page, "goals");
  const spaceUrl = page.url();
  const spaceId = new URL(spaceUrl).pathname.split("/")[3];
  assert(spaceId, "Missing Space route");
  await verifyBoardHeader(page, "Kestrel", spaceId);
  console.log("Verified Root and Space Board paths, Orchestrator navigation and collapsed-sidebar settings.");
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
  const openSharedProject = async () => {
    await sidebar.getByRole("button", { name: "New thread", exact: true }).click();
    await palette.locator('[data-slot="command-item"]').filter({ hasText: "EchoRendererTest" }).click();
    await palette.waitFor({ state: "hidden" });
    await newInProject.waitFor();
  };
  await openSharedProject();
  const threadScope = threadPath.locator("[data-echo-workspace]").filter({ hasText: "Kestrel" });
  await threadScope.waitFor();
  const threadSettings = page.locator("[data-workspace-titlebar-controls] [data-echo-space-settings]");
  await threadSettings.waitFor();
  assert.equal(await threadSettings.getAttribute("data-echo-space-settings"), spaceId);
  for (const [width, label] of [
    [1440, "10-shared-project-thread"],
    [390, "10-compact-thread"],
    [320, "10-narrow-thread"],
  ] as const) {
    await page.setViewportSize({ width, height: width < 400 ? 844 : 900 });
    await shot(label);
    assert(
      await threadPath.evaluate((nav) => {
        const controls = document.querySelector("[data-workspace-titlebar-controls]")!;
        const settings = controls.querySelector("[data-echo-space-settings]")!;
        const rect = settings.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const path = [...nav.querySelectorAll("li")].map((item) => item.getBoundingClientRect());
        const current = path.at(-1)!;
        return (
          path.length === 5 && current.width >= 32 &&
          path.every((item, index) => !index || item.left >= path[index - 1]!.right + 3) &&
          settings.contains(hit) && nav.getBoundingClientRect().right <= rect.left + 1 &&
          [...controls.querySelectorAll("button")].every((button) => {
            if (button === settings || button.closest("[inert]")) return true;
            const other = button.getBoundingClientRect();
            return !other.width || other.left >= rect.right;
          })
        );
      }),
      "Space settings overlaps the thread path or panel controls at " + width + "px",
    );
    const provider = page.locator("[data-chat-composer-footer-controls] :is([data-chat-provider-model-picker], [data-chat-provider-unavailable])");
    await provider.waitFor();
    assert(
      await provider.evaluate((button) => {
        const bounds = button.getBoundingClientRect();
        const lane = button.closest("[data-chat-composer-footer-controls]")!.getBoundingClientRect();
        return (
          bounds.left >= lane.left - 1 && bounds.right <= lane.right + 1 &&
          button.scrollWidth <= button.clientWidth + 1 && button.scrollHeight <= button.clientHeight + 1
        );
      }),
      "Provider control overlaps the attachment or send controls at " + width + "px",
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await newInProject.click();
  await threadPath.getByText("New thread", { exact: true }).waitFor();
  await threadScope.click();
  await page.getByRole("navigation", { name: "Board path" }).locator(`[data-echo-workspace="${spaceId}"]`).waitFor();
  await go("/echo");
  await page.getByRole("navigation", { name: "Board path" }).getByRole("button", { name: "Root", exact: true }).waitFor();
  await openSharedProject();
  assert.equal(
    await threadPath.locator("[data-echo-workspace]").count(),
    0,
    "A Project shared by two Spaces was assigned an arbitrary breadcrumb from Root",
  );
  assert.equal(await threadSettings.count(), 0, "An ambiguous Project exposed Space settings");
  console.log("Verified scoped and unscoped native thread paths and titlebar controls down to 320px.");
  // A Space with several Actions exposes the pager, which must not displace the path.
  await go("/echo/actions/" + queuedId);
  const pager = page.getByRole("group", { name: /^Action [0-9]+ of [0-9]+ · / });
  await pager.waitFor();
  await verifyActionComposerScroll(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.locator("article").getByRole("group", { name: /^Action [0-9]+ of/ }).waitFor();
  const optionsToggle = page.getByRole("button", { name: /Show 3 options/ });
  await optionsToggle.waitFor();
  await verifyActionReplyCorners(page);
  await shot("10-compact-pager");
  const questionBox = await page.locator("article h1").boundingBox();
  const trayBox = await optionsToggle.boundingBox();
  assert(
    questionBox && trayBox && questionBox.y + questionBox.height <= trayBox.y,
    "The options tray obscures the Action title",
  );
  await optionsToggle.click();
  await page.getByRole("group", { name: "Action options" }).waitFor();
  assert(
    await page.locator('nav[aria-label="Action path"]').evaluate((nav) => {
      const current = nav.querySelector('[aria-current="page"] [data-slot="workspace-breadcrumb-text"]');
      const items = Array.from(nav.querySelectorAll("li"));
      return (
        current && current.getBoundingClientRect().width >= 32 &&
        items.every((item) => item.getBoundingClientRect().width > 0) &&
        nav.scrollWidth <= nav.clientWidth + 1
      );
    }),
    "Action pager crowded out the path on a small phone",
  );
  assert.equal(await pager.getByRole("button").count(), 2);
  // A short window must leave the evidence scrollable and the context row visible.
  await page.setViewportSize({ width: 695, height: 348 });
  await page.locator("article").getByRole("group", { name: "Action options" }).waitFor();
  await page.waitForFunction(() => {
    const footer = document.querySelector("[data-action-footer]");
    const strip = footer?.querySelector('[data-slot="composer-context-strip"]');
    return footer && strip && footer.getBoundingClientRect().top > 100 &&
      strip.getBoundingClientRect().bottom <= innerHeight + 1;
  });
  await shot("10-landscape-action");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("header").getByRole("group", { name: /^Action [0-9]+ of/ }).waitFor();
  await go("/echo/orbit/actions/" + actionId);
  const wizard = page.locator("[data-step-wizard-orbit]");
  await wizard.waitFor();
  const answer = page.locator('[data-action-composer-mode="answer"]');
  const ask = page.locator('[data-action-composer-mode="ask"]');
  const reply = page.locator("[data-action-reply] textarea");
  const focusedReply = reply.and(page.locator(":focus"));
  const split = wizard.getByRole("tab", { name: /Initial canary traffic/, selected: true });
  const suggested = wizard.getByRole("radio", { name: /25% traffic/ });
  await answer.waitFor();
  await verifyComposerGlass(page.locator("[data-action-reply]"));
  assert(await page.locator("[data-action-reply]").evaluate((field) => {
    const column = document.querySelector(".ob-stage-left > div")!.getBoundingClientRect();
    const card = field.getBoundingClientRect();
    return Math.abs(card.left - column.left) < 1 && Math.abs(card.right - column.right) < 1;
  }), "The Orbit reply should line up with the evidence column");
  await page.keyboard.press("r");
  await focusedReply.waitFor();
  // Real keystrokes exercise both the composer's key handler and the wizard shortcuts.
  await page.keyboard.type("15% traffic");
  await page.keyboard.press("Shift+Enter");
  assert.equal(await reply.inputValue(), "15% traffic\n");
  await page.keyboard.press("Backspace");
  await split.waitFor();
  assert.equal(await wizard.getByRole("radio", { checked: true }).count(), 0);
  await shot("11-answer");
  assert.equal(await page.getByText("Open in dashboard", { exact: true }).count(), 0);
  await page.locator("[data-echo-corner-menu]").click();
  await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).waitFor();
  assert.equal(await page.getByRole("menuitem", { name: /Dashboard/i }).count(), 0);
  await page.keyboard.press("Escape");
  await answer.click();
  await ask.waitFor();
  await reply.fill("Test question");
  await shot("12-ask");
  await ask.click();
  await answer.waitFor();
  assert.equal(await reply.inputValue(), "15% traffic");
  await answer.click();
  await ask.waitFor();
  await focusedReply.waitFor();
  assert.equal(await reply.inputValue(), "Test question");
  await page.keyboard.press("Escape");
  await answer.waitFor();
  await focusedReply.waitFor();
  assert.equal(await reply.inputValue(), "15% traffic");
  await reply.fill("");
  await suggested.click();
  // Step two contains a suggested value. The wizard advances to the unanswered confirmation.
  await wizard.getByRole("tab", { name: /Auto-promotion/, selected: true }).waitFor();
  assert.equal(await reply.count(), 0, "A confirmation requires an explicit decision");
  await wizard.getByRole("tab", { name: /Soak window/ }).click();
  const response = page.getByPlaceholder("e.g. 20m");
  assert.equal(await response.inputValue(), "20m");
  assert.equal(await reply.inputValue(), "20m", "The value field belongs in the shared composer");
  await response.fill("30m");
  await answer.click();
  await ask.click();
  await answer.waitFor();
  assert.equal(
    await response.inputValue(),
    "30m",
    "Switching modes dropped the current wizard answer",
  );
  await wizard.getByRole("tab", { name: /Initial canary traffic/ }).click();
  assert.equal(await suggested.getAttribute("aria-checked"), "true");
  await reply.fill("12% traffic");
  await reply.fill("");
  assert.equal(
    await suggested.getAttribute("aria-checked"),
    "true",
    "Clearing a custom answer lost the selected option",
  );
  await reply.fill("15% traffic");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("[data-orbit-action-stage][data-stacked]").waitFor();
  await reply.blur();
  await reply.focus();
  assert(await reply.evaluate((field) => {
    const question = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    const bounds = question?.getBoundingClientRect();
    return bounds && bounds.top >= 0 && bounds.bottom < field.getBoundingClientRect().top &&
      document.documentElement.scrollWidth <= window.innerWidth;
  }), "The active question must be readable above the focused composer on a phone");
  await shot("12-compact-action");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("[data-orbit-exit-btn]").click();
  await page.waitForURL((url) => url.pathname === "/echo/actions/" + actionId);
  await page.getByRole("navigation", { name: "Action path" }).waitFor();
  const questions = page.getByRole("group", { name: "Answer questions", exact: true });
  await questions.waitFor();
  assert.equal(await reply.inputValue(), "15% traffic", "Leaving Orbit lost the current answer");
  await reply.fill("");
  await questions.focus();
  await page.keyboard.press("r");
  await focusedReply.waitFor();
  await page.keyboard.type("15% traffic");
  await verifyActionReplyCorners(page);
  await shot("12-standard-answer");
  await page.keyboard.press("Enter");
  const decline = questions.getByRole("radio", { name: /Decline/ });
  await decline.waitFor();
  assert.equal(await reply.count(), 0);
  await decline.click();
  const [submitted] = await Promise.all([
    page.waitForResponse((response) => {
      if (!response.url().endsWith("/api/echo/rpc") || response.request().method() !== "POST") return false;
      const { method, payload } = response.request().postDataJSON();
      return method === "echo.actions.resolve" && payload.actionId === actionId;
    }),
    questions.getByRole("button", { name: "Submit all 3 answers" }).click(),
  ]);
  const saved = await submitted.json();
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  assert.deepEqual(saved.result.resolution, {
    answers: { split: "15% traffic", soak_minutes: "30m", auto_promote: "no" },
  });
  console.log("Verified Orbit and standard custom answers and the saved response for all three steps.");
  await go("/echo/orbit");
  await page.locator("[data-orbit-layout-trigger]").click();
  await page.locator("[data-orbit-layout-menu]").getByText("Arrange Spaces").click();
  const arrange = page.getByRole("dialog", { name: "Arrange Spaces" });
  await arrange.waitFor();
  await arrange.locator('button[aria-label^="Space scope:"]').click();
  const kestrel = page.getByRole("menuitemradio", { name: /Kestrel/ }).first();
  await kestrel.waitFor();
  assert(
    await kestrel.evaluate((row) => {
      const icon = row.querySelector("[data-space-icon]")?.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (!icon || !icon.width) return false;
      const range = document.createRange();
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent?.includes("Kestrel")) continue;
        range.selectNodeContents(walker.currentNode);
        const label = range.getBoundingClientRect();
        return (
          icon.right + 4 <= label.left &&
          label.right <= bounds.right &&
          Math.abs((icon.top + icon.bottom - label.top - label.bottom) / 2) <= 3
        );
      }
      return false;
    }),
    "The Space icon and label need a gap and a common center line",
  );
  await shot("13-arrange");
  console.log("Verified Ask, Back to answer, restored draft, Escape, Arrange Spaces.");
  await page.goto("about:blank");
  await stopServer();
  server = launchDemo();
  const restartLink = await waitForPairingLink();
  await page.context().clearCookies();
  await page.goto(restartLink);
  await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
  await go(settingsPath);
  await linked.waitFor();
  const scopedProject = section.getByRole("button", { name: /^Unlink .*EchoKestrelOnly/ });
  await scopedProject.waitFor();
  await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot("14-restarted");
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
  console.log("Both Space memberships survived restart. Unlinking from Loftline preserved Kestrel.");

  await addProject.click();
  await palette.getByText("Clone repository…", { exact: true }).click();
  await palette.getByText("Git URL", { exact: true }).waitFor();
  assert.equal(await palette.getByText("Local folder", { exact: true }).count(), 0);
  await shot("15-clone-sources");
  // Exercise the real clone registration without depending on a forge or credentials.
  const source = Path.join(home, "origin.git");
  const destination = Path.join(home, "EchoClone");
  execFileSync("git", ["init", "--bare", "--quiet", source], { windowsHide: true, env: offlineEnvironment(home) });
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
  assert.equal(Fs.readFileSync(Path.join(folder, "notes.txt"), "utf8"), "A folder without a Git repository.");
  assert(!Fs.existsSync(Path.join(folder, ".git")), "Opening a folder initialized Git");
  await chooseSpace("Loftline");
  await openFolder();
  await addProject.click();
  await search.fill(folder);
  const notes = palette.getByText("Echo notes", { exact: true });
  await notes.waitFor();
  assert.equal(await notes.count(), 1);
  await checkmark.waitFor();
  await shot("16-folder-search");
  console.log("Verified native clone sources, folder registration, path search and reuse across Spaces.");
  await verifyLongPickers(page, spaceUrl);
  await verifyBoardLayoutCapability(page, base);
  await verifyBoardLayout(page, base);
  await verifyBlankSpaceBoard(page, base);
  await verifyOrchestratorOffline(page, base);
  assert.deepEqual(errors, [], "Renderer errors");
  await verifyFixtureTurns(server, base, fixtureCookie);
} catch (error) {
  if (page) {
    await shot("failure").catch(() => undefined);
    console.error("At", new URL(page.url()).pathname);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  try {
    await stopServer();
  } finally {
    await Fs.promises.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}
