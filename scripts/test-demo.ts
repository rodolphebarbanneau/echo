/** Validate the same seeded workspace users get from npm run demo, with a disposable profile. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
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
import { findBrowserExecutable } from "./test-browser.ts";
import { getFreePort } from "./server-process.ts";

const { chromium } = createRequire(
  new URL("../.build/t3code/apps/desktop/package.json", import.meta.url),
)("playwright-core");
const port = await getFreePort();
const home = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-demo-check-"));
const artifacts = Path.resolve(process.env.ECHO_E2E_SHOTS_DIR || ".build/demo-check");
Fs.mkdirSync(artifacts, { recursive: true });
function launchDemo() {
  return spawn(process.execPath, ["scripts/demo.ts", "--no-browser", "--port", String(port)], {
    windowsHide: true,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: Path.join(home, "config"),
      LOCALAPPDATA: Path.join(home, "local"),
      XDG_CONFIG_HOME: Path.join(home, "config"),
      XDG_DATA_HOME: Path.join(home, "data"),
      XDG_CACHE_HOME: Path.join(home, "cache"),
      ECHO_DEMO_HOST: "127.0.0.1",
      GIT_AUTHOR_NAME: "Echo demo test",
      GIT_COMMITTER_NAME: "Echo demo test",
      GIT_AUTHOR_EMAIL: "demo@example.invalid",
      GIT_COMMITTER_EMAIL: "demo@example.invalid",
      ECHO_DEMO_DATA_DIR: Path.join(home, ".echo", "demo"),
      CODEX_HOME: Path.join(home, ".codex"),
      CLAUDE_CONFIG_DIR: Path.join(home, ".claude"),
      T3CODE_TELEMETRY_ENABLED: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}
let server = launchDemo();
async function stopServer() {
  if (server.pid && server.exitCode === null) {
    const exited = once(server, "exit");
    let stopError: unknown;
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else {
        server.kill("SIGTERM");
      }
    } catch (error) {
      // The process may have exited between the liveness check and taskkill.
      stopError = error;
    }
    await Promise.race([exited, delay(5000, undefined, { ref: false })]);
    if (server.exitCode === null && server.signalCode === null) {
      throw stopError ?? new Error("Demo server did not stop");
    }
  }
}
let logs = "";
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
  const rows = queue.locator('[data-sidebar-row^="action:"]');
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
  const waiting = view.locator("[data-echo-orch-waiting-badge]");
  const panel = view.locator("[data-echo-orchestrator-right-panel]");
  const filter = panel.getByLabel("Search actions and decisions", { exact: true });
  const board = page.getByRole("navigation", { name: "Board path" });

  const verifyScope = async ({ name, id, pending }: typeof root, draft = "") => {
    const path = id === "root" ? "/echo/orchestrator" : `/echo/spaces/${id}/orchestrator`;
    await page.waitForURL((url) => url.pathname === path);
    await popup.waitFor({ state: "hidden" });
    await switcher.and(page.locator(`[data-echo-workspace="${id}"]`)).waitFor();
    const sidebarScope = id === "root"
      ? '[data-sidebar-section="spaces"]'
      : `[data-space-switcher][aria-label*="${name}"]`;
    await sidebar.locator(sidebarScope).waitFor();
    assert.equal(await waiting.getAttribute("aria-label"), `${pending} waiting on you`);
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

  await board.getByRole("button", { name: "Root", exact: true }).click();
  const rootThread = await verifyScope(root);
  const rootDraft = "Unsent Root question";
  await editor.focus();
  await page.keyboard.insertText(rootDraft);
  await editor.filter({ hasText: rootDraft }).waitFor();
  await waiting.click();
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
  await waiting.click();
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
  await waiting.click();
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
  await view.locator('[data-board-orchestrator-open][aria-pressed="true"]').click();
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
  await page.getByRole("toolbar", { name: "Arrange Brief" }).waitFor();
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
            return box.height === 28 && (!previous || Math.abs(box.left - previous.right - 6) <= 0.6);
          });
      }),
      "Board, Operations and the add control should align with even gaps and consistent hover styling",
    );
    const settings = page.getByRole("button", { name: /^Space settings for / });
    assert.equal(await settings.count(), 0, "Root has no Space settings");
  }
  await scope.click();
  const orchestrator = page.locator(
    `[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId ?? "all"}"]`,
  );
  const conversation = orchestrator.getByRole("navigation", { name: "Orchestrator path" });
  const workspace = conversation.locator("[data-echo-orchestrator-switcher]");
  await workspace.locator("svg.lucide-chevron-down").waitFor();
  assert.equal(await workspace.getAttribute("aria-label"), "Switch Orchestrator");
  assert.equal(await workspace.getAttribute("data-echo-workspace"), spaceId ?? "root");
  if (spaceId) await workspace.getByText(name, { exact: true }).waitFor();
  else assert.equal((await workspace.innerText()).trim(), "", "Root must stay icon-only");
  const current = conversation.locator('[aria-current="page"]');
  await current.getByText("Orchestrator", { exact: true }).waitFor();
  assert.equal(await current.locator("svg").count(), 0, "Thread titles must be text-only");
  await page.mouse.move(0, 0);
  await shot(spaceId ? "10-space-orchestrator" : "01-root-orchestrator");
  for (const width of [1440, 390, 320]) {
    if (width !== 1440) await page.setViewportSize({ width, height: 844 });
    const spacing = await workspace.evaluate((button) => {
      const nav = button.closest("nav")!;
      const content = button.querySelector("[data-echo-switcher-label]")!.getBoundingClientRect();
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
  await workspace.click();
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
  await workspace.and(page.locator(":focus")).waitFor();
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
  await back.click();
  await scope.waitFor();
  if (!spaceId) {
    await page.setViewportSize({ width: 1440, height: 900 });
    return;
  }
  console.log("Verified sidebar Back and Forward on Root and Space Boards at normal and minimum widths.");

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
  const cards = (kind: string) => sidebar.locator(`[data-sidebar-row^="${kind}:"]`);
  const identities = (kind: string) => cards(kind).evaluateAll(
    (rows) => rows.map((row) => row.getAttribute("data-sidebar-row")!),
  );
  const reset = async (card: Locator) => {
    await card.click({button:"right"});
    await page.getByText("Reset order and groups", {exact:true}).last().click();
  };
  const drag = async (from: Locator, to: Locator, group?: string, cancel = false) => {
    await to.scrollIntoViewIfNeeded();
    const a = await from.boundingBox();
    const b = await to.boundingBox();
    assert(a && b);
    await page.mouse.move(a.x+35,a.y+a.height/2);
    await page.mouse.down();
    await page.mouse.move(b.x+(group ? 100 : 35),b.y+b.height*(group ? 0.5 : 0.9),{steps:8});
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    if (group) {
      await page.getByRole("textbox",{name:"Group name"}).fill(group);
      await page.getByRole("button",{name:"Create group",exact:true}).click();
      await sidebar.getByText(group,{exact:true}).waitFor();
    }
  };
  const actions = cards("action");
  await actions.nth(2).waitFor();
  const original = await identities("action");
  await drag(actions.first(),actions.nth(1),undefined,true);
  assert.deepEqual(await identities("action"),original,"Escape must cancel the drag");
  await drag(actions.first(),actions.nth(1));
  assert.equal((await identities("action"))[0],original[1],"Action drag should reorder without opening");
  await page.reload();
  await actions.nth(2).waitFor();
  assert.equal((await identities("action"))[0],original[1],"Manual order should survive reload");
  await page.getByRole("button",{name:/^Start with the first/}).click();
  await page.waitForURL((url) => url.pathname.endsWith("/"+original[1]!.slice(7)));
  await page.goBack();
  await actions.first().waitFor();
  await reset(actions.first());
  assert.deepEqual(await identities("action"),original);
  const queue = sidebar.locator('[data-sidebar-row="section:actions"]');
  await queue.click();
  const spaces = cards("space");
  const spaceOrder = await identities("space");
  await drag(spaces.nth(1),spaces.nth(2),"Delivery");
  await drag(spaces.nth(1),spaces.nth(2),"Launch");
  const groups = cards("group");
  assert.equal(await groups.count(),2);
  assert.equal(await groups.nth(1).getAttribute("data-sidebar-parent"),await groups.first().getAttribute("data-sidebar-row"));
  await groups.first().click();
  assert.equal(await spaces.count(),spaceOrder.length-2);
  await groups.first().click();
  await shot("01-sidebar-groups");
  await reset(groups.first());
  assert.deepEqual(await identities("space"),spaceOrder);
  await queue.click();
  await sidebar.locator('button[data-space-id][title="Loftline"]').click();
  const goals = cards("goal");
  await goals.nth(1).waitFor();
  const goalOrder = await identities("goal");
  await drag(goals.first(),goals.nth(1));
  assert.equal((await identities("goal"))[0],goalOrder[1]);
  const firstGoal = await goals.first().getAttribute("title");
  await sidebar.locator("[data-goal-switcher]").click();
  const picker = page.locator("[data-goal-scope-picker]");
  const firstChoice = picker.getByRole("option").nth(2);
  await firstChoice.waitFor();
  assert.equal(await firstChoice.innerText(), firstGoal, "The picker should follow manual Goal order");
  await picker.getByPlaceholder("Search goals...").press("Escape");
  await picker.waitFor({ state: "hidden" });
  await goals.first().press("Alt+ArrowDown");
  assert.deepEqual(await identities("goal"),goalOrder);
  await reset(goals.first());
  await page.goto(base+"/echo");
  await actions.nth(2).waitFor();
  console.log("Verified drag cancellation, persistent triage order, nested Space groups, collapse, keyboard Goal moves and reset.");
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
  const item = page.getByText(space ? "Space settings" : "New group…", { exact: true }).last();
  await row.click({ button: "right" });
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
  await row.press("Shift+F10");
  await item.waitFor();
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden" });
}

async function waitForPairingLink() {
  logs = "";
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      logs = (logs + chunk.toString()).slice(-12_000);
    });
  }
  const deadline = Date.now() + 150_000;
  while (
    !logs.includes("Press Ctrl+C to stop the demo server.") &&
    server.exitCode === null &&
    Date.now() < deadline
  ) {
    await delay(150);
  }
  const link = logs.match(/http:\/\/127\.0\.0\.1:\d+\/pair#token=[\w.-]+/)?.[0];
  assert(link, "Demo did not start. " + logs.replace(/token=[\w.-]+/g, "token=[redacted]"));
  return link;
}
try {
  const link = await waitForPairingLink();
  browser = await chromium.launch({ executablePath: findBrowserExecutable(), headless: true });
  page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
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
  await verifySidebarControls(page, "spaces");
  await verifySidebarGrouping(page, base);
  await verifyQueueSizes(page,base);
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
  const conversation = page.locator(
    "button[data-board-orchestrator-open]:not([data-echo-conversation-request])",
  );
  assert(
    await conversation.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(button).borderTopLeftRadius);
      return rect.width > 0 && rect.width === rect.height && radius < rect.width / 2;
    }),
    "The conversation button should match the other square controls",
  );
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
  // This demo has one Master and no configured providers. Entering setup from
  // the Orchestrator must override the stale settings target on purpose.
  await go(scopedUrl.pathname + scopedUrl.search);
  const orchestratorModel = settings.locator('[data-slot="settings-row"]').filter({
    has: page.getByRole("heading", { name: "Orchestrator model", exact: true }),
  });
  const configure = orchestratorModel.getByRole("button", { name: "Configure providers" });
  const modelPicker = orchestratorModel.getByRole("button", { name: "Orchestrator model" });
  await configure.or(modelPicker).waitFor();
  if (await configure.isVisible()) {
    await configure.click();
  } else {
    await modelPicker.click();
    await page.getByRole("button", { name: /^(Open provider setup|Set up )/ }).first().click();
  }
  await page.waitForURL((url) => url.pathname === "/settings/providers");
  assert.equal(
    new URL(page.url()).searchParams.get("machine"),
    projectUrl.searchParams.get("machine"),
    "Orchestrator provider setup should select the demo Master",
  );
  await go(settingsPath);
  await linked.waitFor();
  console.log("Verified Master-owned Spaces, native Project scope and shared settings layout on desktop and compact screens.");
  await page.setViewportSize({ width: 390, height: 844 });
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
    const provider = page.locator("[data-chat-composer-footer-controls] [data-chat-provider-unavailable]");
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
      "Provider setup overlaps the attachment or send controls at " + width + "px",
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await newInProject.click();
  await threadPath.getByText("New thread", { exact: true }).waitFor();
  await threadScope.click();
  await page.locator(`[data-echo-orchestrator-view][data-echo-orch-scope="${spaceId}"]`).waitFor();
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
  await page.setViewportSize({ width: 320, height: 720 });
  await page.locator("article").getByRole("group", { name: /^Action [0-9]+ of/ }).waitFor();
  const optionsToggle = page.getByRole("button", { name: /Show 3 options/ });
  await optionsToggle.waitFor();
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
  execFileSync("git", ["init", "--bare", "--quiet", source], { windowsHide: true });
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
  assert.deepEqual(errors, [], "Renderer errors");
} catch (error) {
  if (page) {
    await shot("failure").catch(() => undefined);
    console.error("At", new URL(page.url()).pathname);
  }
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  await stopServer();
  await Fs.promises.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
