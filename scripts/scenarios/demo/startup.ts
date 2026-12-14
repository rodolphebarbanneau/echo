/** Cold loads: the splash, the loading state and the first real frame. */
import assert from "node:assert/strict";
import { shot, type DemoSession, type Page } from "./support.ts";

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
          card.width === 80 &&
          card.height === 80 &&
          parseFloat(style.borderRadius) > 0 &&
          style.borderWidth === "0px" &&
          style.boxShadow === "none" &&
          style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          mark.width === 52 &&
          mark.height === 52 &&
          card.left + card.right === innerWidth &&
          card.top + card.bottom === innerHeight &&
          mark.left + mark.right === innerWidth &&
          mark.top + mark.bottom === innerHeight
        );
      }),
      "Splash should center the 52px Echo mark inside an 80px borderless, rounded tile",
    );
    await shot(page, "00-" + view + "-splash");
    const frames = await page.evaluateHandle(() => {
      const state = { repeatedLogo: false, frame: 0 };
      const sample = () => {
        const splash = document.querySelector("#boot-shell");
        const largeMark = [...document.querySelectorAll('svg[viewBox="17 17 86 86"]')].some(
          (el) => !splash?.contains(el) && el.getBoundingClientRect().width > 40,
        );
        state.repeatedLogo ||=
          largeMark || Boolean(splash && document.querySelector("[data-app-sidebar]"));
        state.frame = requestAnimationFrame(sample);
      };
      sample();
      return state;
    });
    script.resolve();
    const pending = page.locator(
      view === "board" ? "[data-board-loading]" : "[data-orbit-loading]",
    );
    await pending.getByRole("status").waitFor();
    assert.equal(await page.locator("#boot-shell").count(), 0);
    if (view === "board") {
      const sidebar = page.locator("[data-app-sidebar]");
      await sidebar.waitFor();
      assert.equal(await sidebar.locator('[data-sidebar-section="spaces"]').count(), 0);
      assert.equal(await page.getByRole("button", { name: "Edit the board" }).count(), 0);
    }
    await shot(page, "00-" + view + "-loading");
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

export async function verifyColdStartup({ page, base }: DemoSession): Promise<void> {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await verifyStartup(page, base, "orbit");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await verifyStartup(page, base, "board");
  console.log("Verified a single splash through cold Orbit and Board loads.");
}
