/** Actions: the pending queue at every size, the reply composer, the pager and multi-step answers. */
import assert from "node:assert/strict";
import { verifyComposerGlass } from "./composer.ts";
import { shot, type DemoSession, type Locator, type Page } from "./support.ts";

async function verifyRootActionInOrbit(page: Page, base: string) {
  await page.goto(base + "/echo/orbit");
  const root = page.locator('[data-orbit-space-id="__loose__"]');
  await root.getByText("Root", { exact: true }).waitFor();
  const disc = root.getByRole("button", { name: "Open Root", exact: true });
  await disc.locator("svg.lucide-folder-root").waitFor();
  await shot(page, "01-orbit-root-folder");
  await disc.click();
  const decision = page.locator("[data-orbit-loose-view]").getByText("Decision 1", { exact: true });
  await decision.waitFor();
  const path = page.getByRole("navigation", { name: "Orbit path" });
  const breadcrumb = path.getByRole("button", { name: "Root", exact: true });
  await breadcrumb.locator("svg.lucide-folder-root").waitFor();
  await shot(page, "01-orbit-root-work");
  await decision.click();
  await page.locator("[data-orbit-action-stage]").waitFor();
  await breadcrumb.click();
  await decision.waitFor();
}

/** Render large queues through the real snapshot decoder and native scroll viewport.
 * These synthetic rows exist only in the browser, never in the demo database. */
export async function verifyQueueSizes(page: Page, base: string) {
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
      const result =
        imageRequests === 1 ? null : { pngBase64: imageRequests === 2 ? "AA==" : pngBase64 };
      return route.fulfill({ json: { ok: true, result } });
    }
    if (request?.method !== "echo.sync.snapshot") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    if (size === 1) {
      const loftline = body.result.spaces.find(
        (space: { name: string }) => space.name === "Loftline",
      );
      assert(loftline, "Expected Loftline in the demo snapshot");
      loftline.icon = { kind: "image", digest };
    }
    const source = body.result.actions.find(
      (action: { status: string }) => action.status === "open",
    );
    body.result.actions = Array.from({ length: size }, (_, i) => ({
      ...source,
      // The one-item queue represents work outside all Spaces.
      ...(size === 1 ? { spaceId: null, checkId: null, threadId: null, environmentId: null } : {}),
      id: "act_queue_" + String(i).padStart(3, "0"),
      ask: "Decision " + (i + 1),
    }));
    await route.fulfill({ response, json: body });
  });
  const sidebar = page.locator("[data-app-sidebar]");
  const queue = sidebar.locator('[data-sidebar-section="actions"]');
  const rows = queue.locator(
    'li[data-echo-outline-key]:not([inert]) [data-sidebar-row^="action:"]',
  );
  const header = queue.locator('[data-sidebar-row="section:actions"]');
  try {
    for (size of [0, 1, 8, 50, 500]) {
      await page.goto(base + "/echo");
      await sidebar.locator('[data-sidebar-section="spaces"]').waitFor();
      if (size === 1) {
        await page.waitForFunction(
          () =>
            document.querySelector<HTMLImageElement>(
              '[data-app-sidebar] button[data-space-id][title="Loftline"] [data-space-icon="image"] img',
            )?.naturalWidth === 256,
        );
        assert.equal(
          imageRequests,
          3,
          "Space icons should share retries and recover after a decode failure",
        );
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
      if (size === 1) await verifyRootActionInOrbit(page, base);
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
      if (size === 500) await shot(page, "01-queue-mid");
      await header.click();
      await rows.first().waitFor({ state: "detached" });
      const spaces = await sidebar.locator('[data-sidebar-row="section:spaces"]').boundingBox();
      assert(spaces && spaces.y >= 0 && spaces.y < 440, "Collapsing should reveal Spaces");
      if (size === 500) await shot(page, "01-queue-collapsed");
      await header.click();
      await middle.waitFor();
      const restored = await middle.boundingBox();
      assert(
        restored && Math.abs(restored.y - position.y) < 4,
        `Queue anchor changed from ${position.y} to ${restored?.y} at ${size} rows`,
      );
      await rows.last().scrollIntoViewIfNeeded();
      assert.match(await rows.last().innerText(), new RegExp("Decision " + size));
      // A large jump must also attach the full card and drag controls, not just its title.
      await queue
        .locator(`li[data-echo-hydrated][aria-posinset="${size}"] [data-echo-row-surface]`)
        .waitFor();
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
  await shot(page, "01-root-queue-detail");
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

// The evidence border must fade out before the rounded reply meets the
// controls. Measure the actual corner, including wrapped or expanded controls.
export async function verifyActionReplyCorners(page: Page) {
  await page.waitForFunction(
    () => {
      const viewport = document.querySelector(
        '[data-action-scroll] > [data-slot="scroll-area-viewport"]',
      );
      const reply = document.querySelector("[data-action-footer] [data-action-reply]");
      if (!viewport || !reply) return false;
      const mask = getComputedStyle(viewport).maskImage;
      const stop = Number(mask.match(/([\d.]+)px/)?.[1]);
      const radius = parseFloat(getComputedStyle(reply).borderBottomLeftRadius);
      const gap = viewport.getBoundingClientRect().bottom - reply.getBoundingClientRect().bottom;
      return mask.includes("linear-gradient") && Math.abs(stop - (gap + radius)) <= 1;
    },
    undefined,
    { timeout: 5000 },
  );
}

async function verifyOptionColumns(options: Locator) {
  const rows = await options.evaluate((group) => {
    const banner = group.closest('[data-slot="composer-banner"]')!;
    const bounds = banner.getBoundingClientRect();
    const toggle = banner
      .querySelector('[data-slot="composer-banner-actions"]')
      ?.getBoundingClientRect();
    const title = banner
      .querySelector('[data-slot="composer-banner-content"] > span')
      ?.getBoundingClientRect();
    return Array.from(group.querySelectorAll("button[aria-pressed]"), (button) => {
      const radio = button.querySelector('[aria-hidden="true"]')!.getBoundingClientRect();
      const key = button.querySelector("kbd")!.getBoundingClientRect();
      return {
        insetDifference: radio.left - bounds.left - (bounds.right - key.right),
        titleOffset: title ? radio.left - title.left : 0,
        toggleOffset: toggle ? key.x + key.width / 2 - (toggle.x + toggle.width / 2) : 0,
        lineOffset: key.y + key.height / 2 - (radio.y + radio.height / 2),
      };
    });
  });
  assert(rows.length > 0);
  for (const row of rows) {
    for (const [name, offset] of Object.entries(row)) {
      assert(Math.abs(offset) < 1, `Action option ${name} was ${offset}px`);
    }
  }
}

export async function verifyActionComposerScroll(page: Page) {
  const selector = '[data-action-scroll] [data-slot="scroll-area-viewport"]';
  const viewport = page.locator(selector).first();
  const reply = page.locator("[data-action-reply]");
  const editor = reply.locator("textarea");
  const waitForEnd = () =>
    page.waitForFunction((selector) => {
      const view = document.querySelector(selector);
      return (
        view &&
        view.scrollHeight > view.clientHeight &&
        view.scrollHeight - view.scrollTop - view.clientHeight <= 1
      );
    }, selector);
  const options = page.getByRole("group", { name: "Action options" });
  await options.waitFor();
  await verifyOptionColumns(options);
  await verifyComposerGlass(reply);
  assert.equal(
    await viewport.evaluate((view) => view.scrollTop),
    0,
    "An Action must open at the question, even with a long evidence list",
  );
  assert(await reply.evaluate((element) => element.closest(".chat-composer-lane") !== null));
  assert(
    await viewport.evaluate(
      (view) =>
        view.scrollHeight > view.clientHeight &&
        view.getBoundingClientRect().bottom >= innerHeight - 1,
    ),
    "Approval evidence should scroll behind the composer to the bottom of the window",
  );

  // Neither the short options list nor the empty editor should absorb wheel events.
  for (const target of [options, editor]) {
    await target.hover();
    await viewport.evaluate((view) => {
      view.scrollTop = 0;
    });
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(
      (selector) => (document.querySelector(selector)?.scrollTop ?? 0) > 0,
      selector,
    );
  }
  await page.mouse.wheel(0, 3000);
  await waitForEnd();
  const end = await page.locator("[data-action-side-chat]").boundingBox();
  const footer = await page.locator("[data-action-footer]").boundingBox();
  assert(
    end && footer && end.y + end.height <= footer.y + 1,
    "The composer covers the final Action controls",
  );
  await verifyActionReplyCorners(page);
  await shot(page, "10-action-composer-end");
  const rule = page
    .locator("[data-action-footer]")
    .getByRole("checkbox", { name: /Do this yourself next time/ });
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
  await editor.evaluate((field) => {
    field.scrollTop = field.scrollHeight;
  });
  const position = await viewport.evaluate((view) => view.scrollTop);
  await page.mouse.wheel(0, -60);
  await page.waitForFunction(() => {
    const field = document.querySelector("[data-action-reply] textarea");
    return field && field.scrollTop + field.clientHeight < field.scrollHeight - 1;
  });
  assert.equal(
    await viewport.evaluate((view) => view.scrollTop),
    position,
    "Scrolling a long draft also scrolled the evidence",
  );
  await editor.fill("");
  await viewport.evaluate((view) => {
    view.scrollTop = 0;
  });
}

/** A delayed reply must never replace a newer answer or consume its draft. */
async function verifyAskFirstRecovery(page: Page) {
  const rpc = "**/api/echo/rpc";
  const question = "Que recommandes-tu, et pourquoi ?";
  const pending = Promise.withResolvers<void>();
  let attempts = 0;
  const intercept: Parameters<Page["route"]>[1] = async (route) => {
    const request = route.request().postDataJSON();
    if (request?.method !== "echo.actions.askFirst" || request.payload?.question !== question) {
      return route.fallback();
    }
    const attempt = ++attempts;
    if (attempt === 1) await pending.promise;
    if (attempt === 2) {
      return route.fulfill({
        json: { ok: false, error: { code: "conflict", reason: "Agent unavailable" } },
      });
    }
    return route.fulfill({
      json: {
        ok: true,
        result: {
          exchangeId: "ask_demo_" + attempt,
          answer: attempt === 1 ? "Stale reply" : "Verified reply",
        },
      },
    });
  };
  await page.route(rpc, intercept);
  try {
    await page.locator('[data-action-footer] [data-action-composer-mode="answer"]').click();
    const composer = page.getByRole("textbox", { name: "Question about this Action" });
    const sideChat = page.locator("[data-action-side-chat]");
    await composer.fill(question);
    const sent = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/echo/rpc") &&
        request.postDataJSON()?.payload?.question === question,
    );
    await composer.press("Enter");
    await sent;
    const stop = sideChat.getByRole("button", { name: "Stop waiting" });
    await stop.waitFor();
    assert.equal(
      await composer.inputValue(),
      "",
      "The pending question also appeared in the editor",
    );
    assert.equal(await sideChat.getByText(question, { exact: true }).count(), 1);
    await stop.click();
    const retry = sideChat.getByRole("button", { name: "Retry question" });
    await retry.waitFor();
    assert.equal(await composer.inputValue(), question, "Stopping lost the original question");
    await retry.click();
    await sideChat.getByText("Agent unavailable", { exact: true }).waitFor();
    await retry.click();
    await sideChat.getByText("Verified reply", { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), "", "The sent draft should be cleared on retry");
    await composer.fill("Next question");
    const late = page.waitForResponse(
      async (response) =>
        response.url().endsWith("/api/echo/rpc") &&
        (await response.json()).result?.exchangeId === "ask_demo_1",
    );
    pending.resolve();
    await late;
    assert.equal(await composer.inputValue(), "Next question");
    assert.equal(await sideChat.getByText("Stale reply").count(), 0);
    assert.equal(attempts, 3);
  } finally {
    pending.resolve();
    await page.unroute(rpc, intercept);
  }
}

export async function verifyActionPager(
  { page, go }: DemoSession,
  queuedId: string,
): Promise<void> {
  // A Space with several Actions exposes the pager, which must not displace the path.
  await go("/echo/actions/" + queuedId);
  const pager = page.getByRole("group", { name: /^Action [0-9]+ of [0-9]+ · / });
  await pager.waitFor();
  await verifyActionComposerScroll(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page
    .locator("article")
    .getByRole("group", { name: /^Action [0-9]+ of/ })
    .waitFor();
  const optionsToggle = page.getByRole("button", { name: /Show 3 options/ });
  await optionsToggle.waitFor();
  // A collapsed approval must never choose the first option implicitly.
  const consumed = await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return ["Enter", "1"].filter(
      (key) =>
        !document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        ),
    );
  });
  assert.deepEqual(consumed, [], "Collapsed options must ignore implicit picks");
  await verifyActionReplyCorners(page);
  await shot(page, "10-compact-pager");
  const questionBox = await page.locator("article h1").boundingBox();
  const trayBox = await optionsToggle.boundingBox();
  assert(
    questionBox && trayBox && questionBox.y + questionBox.height <= trayBox.y,
    "The options tray obscures the Action title",
  );
  await optionsToggle.click();
  const options = page.getByRole("group", { name: "Action options" });
  await options.waitFor();
  await verifyOptionColumns(options);
  assert(
    await page.locator('nav[aria-label="Action path"]').evaluate((nav) => {
      const current = nav.querySelector(
        '[aria-current="page"] [data-slot="workspace-breadcrumb-text"]',
      );
      const items = Array.from(nav.querySelectorAll("li"));
      return (
        current &&
        current.getBoundingClientRect().width >= 32 &&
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
  await verifyOptionColumns(options);
  await page.waitForFunction(() => {
    const footer = document.querySelector("[data-action-footer]");
    const strip = footer?.querySelector('[data-slot="composer-context-strip"]');
    return (
      footer &&
      strip &&
      footer.getBoundingClientRect().top > 100 &&
      strip.getBoundingClientRect().bottom <= innerHeight + 1
    );
  });
  await shot(page, "10-landscape-action");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .locator("header")
    .getByRole("group", { name: /^Action [0-9]+ of/ })
    .waitFor();
  await verifyAskFirstRecovery(page);
}

export async function verifyStepAnswers(
  { page, go }: DemoSession,
  actionId: string,
): Promise<void> {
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
  assert(
    await page.locator("[data-action-reply]").evaluate((field) => {
      const column = document.querySelector(".ob-stage-left > div")!.getBoundingClientRect();
      const card = field.getBoundingClientRect();
      return Math.abs(card.left - column.left) < 1 && Math.abs(card.right - column.right) < 1;
    }),
    "The Orbit reply should line up with the evidence column",
  );
  await page.keyboard.press("r");
  await focusedReply.waitFor();
  // Real keystrokes exercise both the composer's key handler and the wizard shortcuts.
  await page.keyboard.type("15% traffic");
  await page.keyboard.press("Shift+Enter");
  assert.equal(await reply.inputValue(), "15% traffic\n");
  await page.keyboard.press("Backspace");
  await split.waitFor();
  assert.equal(await wizard.getByRole("radio", { checked: true }).count(), 0);
  await shot(page, "11-answer");
  assert.equal(await page.getByText("Open in dashboard", { exact: true }).count(), 0);
  await page.locator("[data-echo-corner-menu]").click();
  await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).waitFor();
  assert.equal(await page.getByRole("menuitem", { name: /Dashboard/i }).count(), 0);
  await page.keyboard.press("Escape");
  await answer.click();
  await ask.waitFor();
  await reply.fill("Test question");
  await shot(page, "12-ask");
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
  await page.getByRole("button", { name: "Jump to questions" }).click();
  assert(
    await wizard.evaluate(
      (node) => node.closest('[aria-label="Answer questions"]') === document.activeElement,
    ),
    "Jump link must focus the question group",
  );
  await reply.blur();
  await reply.focus();
  assert(
    await reply.evaluate((field) => {
      const question = document.getElementById(field.getAttribute("aria-describedby") ?? "");
      const bounds = question?.getBoundingClientRect();
      return (
        bounds &&
        bounds.top >= 0 &&
        bounds.bottom < field.getBoundingClientRect().top &&
        document.documentElement.scrollWidth <= window.innerWidth
      );
    }),
    "The active question must be readable above the focused composer on a phone",
  );
  await shot(page, "12-compact-action");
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
  await shot(page, "12-standard-answer");
  await page.keyboard.press("Enter");
  const decline = questions.getByRole("radio", { name: /Decline/ });
  await decline.waitFor();
  assert.equal(await reply.count(), 0);
  await decline.click();
  const [submitted] = await Promise.all([
    page.waitForResponse((response) => {
      if (!response.url().endsWith("/api/echo/rpc") || response.request().method() !== "POST")
        return false;
      const { method, payload } = response.request().postDataJSON();
      return method === "echo.actions.resolve" && payload.actionId === actionId;
    }),
    questions.getByRole("button", { name: "Submit all 3 answers" }).click(),
  ]);
  const saved = await submitted.json();
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  assert.deepEqual(saved.result.resolution, {
    answers: { split: "15% traffic", soak_minutes: "30m", auto_promote: "no" },
    locale: "en",
  });
  console.log(
    "Verified Orbit and standard custom answers and the saved response for all three steps.",
  );
}
