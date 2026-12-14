import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  chromium,
  devices,
  expect as playwrightExpect,
  type Browser,
  type Page,
} from "playwright/test";
import { bundled, latestRelease } from "../lib/releases.ts";

const expect = playwrightExpect.configure({ timeout: 15_000 });
const out = fileURLToPath(new URL("../out/", import.meta.url));
const origin = "https://echo.invalid";
let browser: Browser;

before(async () => {
  browser = await chromium.launch({
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
});
after(async () => browser?.close());

async function openSite(t: TestContext, { mobile = false, javaScriptEnabled = true } = {}) {
  const device = devices[mobile ? "Pixel 7" : "Desktop Chrome"];
  assert.ok(device, "Missing browser device profile");
  const context = await browser.newContext({
    ...device,
    viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 960 },
    baseURL: origin,
    locale: "en-US",
    reducedMotion: "reduce",
    offline: true,
    serviceWorkers: "block",
    javaScriptEnabled,
  });
  const errors = new Set<string>();
  t.after(async () => {
    await context.close();
    assert.deepEqual([...errors], [], "Unexpected requests or browser errors");
  });

  // Match a plain static host, including Next's client-side navigation payloads.
  // A missing file must never silently receive the home page.
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === latestRelease && javaScriptEnabled) {
      return route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": origin } });
    }
    if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) {
      errors.add("Blocked " + request.method() + " " + request.url());
      return route.abort();
    }
    const path = resolve(out, "." + decodeURIComponent(url.pathname));
    if (path !== resolve(out) && !path.startsWith(out)) {
      errors.add("Outside export " + url.pathname);
      return route.abort();
    }
    const file = statSync(path, { throwIfNoEntry: false })?.isDirectory()
      ? join(path, "index.html")
      : path;
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
      errors.add("Missing " + url.pathname);
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({ path: file });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => errors.add(error.message));
  await Promise.all([
    javaScriptEnabled &&
      page.waitForResponse((r) => r.url() === latestRelease && r.status() === 503),
    page.goto("/"),
  ]);
  return page;
}

async function checkWidth(page: Page) {
  const layout = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = [
      ...document.querySelectorAll(
        "h1, article, header nav a, .hero a, .tour label, .installers a",
      ),
    ]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width && (rect.left < -1 || rect.right > width + 1);
      })
      .map((element) => element.textContent?.slice(0, 60));
    return { width, scrollWidth: document.documentElement.scrollWidth, clipped };
  });
  const viewport = page.viewportSize();
  assert.ok(viewport);
  assert.equal(layout.width, viewport.width, page.url());
  assert.equal(layout.scrollWidth, layout.width, "Horizontal overflow on " + page.url());
  assert.deepEqual(layout.clipped, [], "Clipped controls on " + page.url());
}

async function guide(page: Page, slug: string, title: string) {
  await expect(page).toHaveURL(origin + "/docs/" + (slug ? slug + "/" : ""));
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
  await checkWidth(page);
}

async function checkDownloads(page: Page) {
  await expect(page).toHaveURL(origin + "/#download");
  await expect(page.locator("#download")).toBeInViewport();
  for (const url of Object.values(bundled.urls)) {
    await expect(page.locator('#download a[href="' + url + '"]')).toBeVisible();
  }
}

for (const mobile of [false, true]) {
  test(
    (mobile ? "Mobile" : "Desktop") + " navigation, release API outage and offline search",
    async (t) => {
      const page = await openSite(t, { mobile });
      await checkWidth(page);
      const capture = process.env.ECHO_SITE_SHOTS_DIR;
      if (capture) {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            [...document.images]
              .filter((image) => image.loading !== "lazy")
              .map((image) => image.decode()),
          );
        });
        await page.screenshot({
          path: join(capture, mobile ? "mobile.png" : "desktop.png"),
          animations: "disabled",
        });
      }
      const nav = page.getByRole("navigation", { name: "Main" });
      const download = page.getByRole("link", { name: "Download Echo", exact: true });
      if (mobile) {
        await expect(nav.getByRole("link", { name: "Product" })).toBeHidden();
        await download.tap();
        await expect(page.locator(".installers .solid")).toHaveCount(0);
      } else {
        await expect(nav.getByRole("link", { name: "Product" })).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await expect(download).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.locator(".installers .solid")).toHaveAttribute(
          "href",
          bundled.urls["win-x64-exe"],
        );
      }
      await checkDownloads(page);

      const tour = page.getByRole("group", { name: "Explore the workspace" });
      if (mobile) {
        await tour.getByText("Spaces", { exact: true }).tap();
      } else {
        await tour.getByRole("radio", { name: "Orbit" }).focus();
        await page.keyboard.press("ArrowRight");
      }
      await expect(tour.getByRole("radio", { name: "Spaces" })).toBeChecked();
      await expect(tour.getByRole("link", { name: "Open full image of Spaces" })).toBeVisible();
      await expect(tour.getByRole("link", { name: "Open full image of Orbit" })).toBeHidden();

      await nav.getByRole("link", { name: "Docs" }).click();
      await guide(page, "", "Echo documentation");
      const article = page.getByRole("article");
      await article.getByRole("link", { name: "walk through your first release" }).click();
      await guide(page, "getting-started", "Your first release");
      await article.getByRole("link", { name: "install Echo Desktop" }).click();
      await guide(page, "installation", "Install Echo");

      if (mobile) await page.getByRole("button", { name: "Open Sidebar" }).tap();
      const sidebar = page.locator(mobile ? "#nd-sidebar-mobile" : "#nd-sidebar");
      await sidebar.getByRole("link", { name: "Actions", exact: true }).click();
      await guide(page, "actions", "Actions");
      if (mobile) await expect(sidebar).toBeHidden();

      const search = page.getByRole("combobox", { name: "Search" });
      await Promise.all([
        page.waitForResponse((r) => r.url() === origin + "/search.json" && r.ok()),
        mobile
          ? page.getByRole("button", { name: "Open Search" }).tap()
          : page.keyboard.press("ControlOrMeta+k"),
        search.fill("Keyboard shortcuts"),
      ]);
      const result = page.getByRole("option", { name: /Keyboard shortcuts$/ }).first();
      await expect(result).toBeVisible();
      if (mobile) await result.tap();
      else await search.press("Enter");
      await guide(page, "shortcuts", "Keyboard shortcuts");
      await expect(search).toBeHidden();
    },
  );
}

test("The download button, installers and installation guide work with JavaScript disabled", async (t) => {
  const page = await openSite(t, { javaScriptEnabled: false });
  await page.getByRole("link", { name: "Download Echo", exact: true }).click();
  await checkDownloads(page);
  await page.getByRole("link", { name: /Installation guide/ }).click();
  await guide(page, "installation", "Install Echo");
});
