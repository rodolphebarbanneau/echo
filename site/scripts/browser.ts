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
import navigation from "../../docs/meta.json" with { type: "json" };
import { repositoryApi } from "../lib/stars.ts";
import { artifacts, bundled, latestRelease, repository } from "../lib/releases.ts";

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

async function openSite(
  t: TestContext,
  {
    mobile = false,
    javaScriptEnabled = true,
    stars = 1234 as number | null,
    desktop = { platform: "Windows NT 10.0; Win64; x64", architecture: "x86" },
    latestTag = "",
  } = {},
) {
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
  if (!mobile) {
    // Keep host OS and browser defaults out of the platform selection, including in Linux CI.
    await context.addInitScript(({ platform, architecture }) => {
      Object.defineProperties(navigator, {
        platform: { value: platform },
        userAgent: { value: navigator.userAgent.replace(/\([^)]*\)/, "(" + platform + ")") },
        userAgentData: {
          value: { getHighEntropyValues: async () => ({ architecture, bitness: "64" }) },
        },
      });
    }, desktop);
  }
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
    if (url.href === repositoryApi && javaScriptEnabled) {
      return route.fulfill({
        status: stars === null ? 503 : 200,
        headers: { "Access-Control-Allow-Origin": origin },
        json: { stargazers_count: stars },
      });
    }
    if (url.href === latestRelease && javaScriptEnabled) {
      const headers = { "Access-Control-Allow-Origin": origin };
      if (!latestTag) return route.fulfill({ status: 503, headers });
      return route.fulfill({
        headers,
        json: {
          tag_name: latestTag,
          draft: false,
          prerelease: false,
          assets: artifacts(latestTag).map((file) => ({ ...file, state: "uploaded", size: 100 })),
        },
      });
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
      page.waitForResponse(
        (r) => r.url() === latestRelease && r.status() === (latestTag ? 200 : 503),
      ),
    page.goto("/"),
  ]);
  return page;
}

async function checkWidth(page: Page) {
  const layout = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = [
      ...document.querySelectorAll(
        "h1, article, header nav a, .hero a, .tour label, #harnesses a, .installers a",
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

async function checkTheme(page: Page) {
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(page.locator(".site-header")).toHaveCSS("background-color", "rgba(0, 0, 0, 0.75)");
  const mark = page.locator(".site-header").getByRole("link", { name: "Echo home" }).locator("img");
  await expect(mark).toHaveAttribute("src", "/brand/echo-tab-icon.svg");
  await expect(mark).toHaveCSS("color-scheme", "dark");
  await expect(mark).toBeVisible();
  await expect(page.locator(".site-header").getByText(/download/i)).toHaveCount(0);
  const stars = page.locator(".site-header .nav-stars");
  await expect(stars).toHaveAttribute("href", repository);
  await expect(stars.locator("svg")).toBeVisible();
  await expect(stars.locator("strong")).toBeVisible();
  await expect(stars.locator("strong")).toHaveText(/^[0-9][0-9,]*$/);
}
async function guide(page: Page, slug: string, title: string) {
  await expect(page).toHaveURL(origin + "/docs/" + (slug ? slug + "/" : ""));
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
  await checkWidth(page);
  await checkTheme(page);
}

async function checkDownloads(page: Page, match?: string) {
  await expect(page).toHaveURL(origin + "/download/");
  await expect(page.getByRole("heading", { name: /Download Echo/i, level: 1 })).toBeVisible();
  await checkWidth(page);
  await checkTheme(page);
  for (const url of Object.values(bundled.urls)) {
    await expect(page.locator('main a[href="' + url + '"]:visible').first()).toBeVisible();
  }
  const recommended = page.locator(".installers .solid");
  if (match) await expect(recommended).toHaveAttribute("href", match);
  else await expect(recommended).toHaveCount(0);
}

// Inspect destinations without requesting any binaries, even for a simulated release.
async function checkHeroDownload(page: Page, href: string, label?: string) {
  const link = page.locator("#download-btn");
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", href);
  if (label) await expect(link).toHaveAccessibleName(label);
}

test("The header stays aligned across routes and the docs use the home page gutters", async (t) => {
  const page = await openSite(t);
  const widths = [1440, 1150, 768, 390, 375];
  async function frames() {
    const result = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 960 });
      await checkWidth(page);
      result.push(
        await page.locator(".site-header").evaluate((header) => ({
          width: innerWidth,
          left: header.querySelector(".echo-brand")!.getBoundingClientRect().left,
          right: header.querySelector("nav")!.getBoundingClientRect().right,
        })),
      );
    }
    return result;
  }
  const home = await frames();
  await page.goto("/download/");
  assert.deepEqual(await frames(), home);
  await page.goto("/docs/");
  assert.deepEqual(await frames(), home);
  for (const { width, left } of home) {
    await page.setViewportSize({ width, height: 960 });
    const start = page.locator(width < 768 ? "#nd-page h1" : "#nd-sidebar a").first();
    const inset = await start.evaluate((element) => element.getBoundingClientRect().left);
    // At 375px only the navigation compresses. The guide keeps the page gutter.
    assert.ok(Math.abs(inset - (width <= 375 ? 20 : left)) <= 1, "Docs inset at " + width);
  }
});

for (const mobile of [false, true]) {
  test(
    (mobile ? "Mobile" : "Desktop") + " navigation, release API outage and offline search",
    async (t) => {
      const page = await openSite(t, { mobile });
      await checkWidth(page);
      await checkTheme(page);
      await expect(page.locator(".nav-stars-count")).toHaveText("1,234");
      const installer = mobile ? "/download/" : bundled.urls["win-x64-exe"];
      await checkHeroDownload(page, installer, mobile ? undefined : "Download for Windows");
      await expect(page.locator(".hero a[href='/download/']:visible")).toHaveCount(1);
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
          scale: "css",
        });
      }
      const nav = page.getByRole("navigation", { name: "Main" });
      const download = page.locator("#download-btn");
      if (mobile) {
        await expect(nav.getByRole("link", { name: "Product" })).toBeHidden();
        await download.tap();
      } else {
        await expect(nav.getByRole("link", { name: "Product" })).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await expect(download).toBeFocused();
        const other = page.locator(".hero").getByRole("link", { name: "Other platforms" });
        await expect(other).toHaveAttribute("href", "/download/");
        await other.press("Enter");
      }
      await checkDownloads(page, mobile ? undefined : installer);
      if (capture)
        await page.screenshot({
          path: join(capture, mobile ? "download-mobile.png" : "download-desktop.png"),
          fullPage: true,
          scale: "css",
        });

      await page.locator(".site-header").getByRole("link", { name: "Echo home" }).click();
      await expect(page).toHaveURL(origin + "/");
      const providers = page.locator("#harnesses");
      await expect(providers.locator(".provider-list strong")).toHaveText([
        "Claude Code",
        "Codex CLI",
        "OpenCode",
        "Grok Build",
        "Muse Code",
        "Antigravity",
      ]);
      await expect(providers.locator('a[href="/docs/providers/"]').first()).toBeVisible();
      if (capture) {
        await providers.evaluate(async (section) => {
          section.scrollIntoView();
          await document.fonts.ready;
          await Promise.all([...section.querySelectorAll("img")].map((image) => image.decode()));
        });
        await providers.screenshot({
          path: join(capture, mobile ? "harnesses-mobile.png" : "harnesses-desktop.png"),
          animations: "disabled",
          scale: "css",
        });
      }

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

      const full = tour.getByRole("link", { name: "Open full image of Spaces" });
      await full.click();
      const dialog = page.getByRole("dialog", { name: "Spaces" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Zoom in" }).click();
      await expect(dialog.getByRole("button", { name: "Fit to window" })).toBeVisible();
      if (mobile) await dialog.getByRole("button", { name: "Close preview" }).tap();
      else await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(full).toBeFocused();
      await nav.getByRole("link", { name: "Docs" }).click();
      await guide(page, "", "Echo documentation");
      await expect(page.locator(".nav-stars-count")).toHaveText("1,234");
      if (capture) {
        await page.screenshot({
          path: join(capture, mobile ? "docs-mobile.png" : "docs-desktop.png"),
          animations: "disabled",
          scale: "css",
        });
      }
      if (mobile) {
        const toc = page.locator("[data-toc-popover]");
        const trigger = toc.locator("[data-toc-popover-trigger]");
        await trigger.tap();
        await expect(toc.getByRole("link", { name: "Where to start" })).toBeVisible();
        await trigger.tap();
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
      }
      const article = page.getByRole("article");
      const guideImage = article.locator(".guide-shot").first();
      await guideImage.click();
      await page.getByRole("button", { name: "Close preview" }).click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await article.getByRole("link", { name: "set your first goal" }).click();
      await guide(page, "getting-started", "Your first goal");
      await expect(article.locator("#prepare-a-research-brief")).toBeAttached();
      await expect(article.locator("#try-the-release-demo")).toBeAttached();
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
      await expect(search).toBeFocused();
      await expect(search).toHaveCSS("outline-style", "none");
      await expect(search).toHaveCSS("border-width", "0px");
      await expect(search).toHaveCSS("box-shadow", "none");
      await expect(search.locator("..")).toHaveCSS("box-shadow", /inset/);
      if (!mobile) {
        await page.emulateMedia({ forcedColors: "active" });
        await expect(search).toHaveCSS("outline-style", "solid");
        await page.emulateMedia({ forcedColors: "none" });
      }
      if (mobile) await result.tap();
      else await search.press("Enter");
      await guide(page, "shortcuts", "Keyboard shortcuts");
      await expect(search).toBeHidden();
    },
  );
}

for (const [platform, architecture, name, suffix] of [
  ["MacIntel", "arm", "macOS", "-arm64.dmg"],
  ["MacIntel", "x86", "macOS", "-x64.dmg"],
  ["Linux x86_64", "arm", "Linux", "-arm64.AppImage"],
  ["Linux x86_64", "x86", "Linux", "-x86_64.AppImage"],
  ["Win32", "x86", "Windows", "-x64.exe"],
  ["Win32", "arm", "Windows", null],
] as const) {
  test(name + " " + architecture + " uses the right asset after a release update", async (t) => {
    const latestTag = "v1.2.3";
    const page = await openSite(t, { desktop: { platform, architecture }, latestTag });
    await expect(page.locator(".hero [data-release-version]")).toContainText(latestTag);
    if (!suffix) {
      await checkHeroDownload(page, "/download/");
      return;
    }
    const asset = artifacts(latestTag).find((file) => file.name.endsWith(suffix));
    assert.ok(asset);
    await checkHeroDownload(page, asset.browser_download_url, "Download for " + name);
    await page.goto("/download/");
    await expect(page.locator(".installers .solid")).toHaveAttribute(
      "href",
      asset.browser_download_url,
    );
  });
}

test("Mac browsers that conceal the chip offer both DMGs in place", async (t) => {
  const page = await openSite(t, { desktop: { platform: "MacIntel", architecture: "" } });
  const picker = page.getByRole("dialog", { name: "Download for macOS" });
  const trigger = page.locator("#download-btn");
  for (const close of ["escape", "button"]) {
    await expect(trigger).toHaveAccessibleName("Download for macOS");
    await trigger.click();
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("link", { name: "Apple silicon" })).toHaveAttribute(
      "href",
      bundled.urls["mac-arm64-dmg"],
    );
    await expect(picker.getByRole("link", { name: "Intel" })).toHaveAttribute(
      "href",
      bundled.urls["mac-x64-dmg"],
    );
    if (close === "escape") await page.keyboard.press("Escape");
    else await picker.getByRole("button", { name: "Close" }).click();
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(origin + "/");
  }
  await expect(page.getByRole("link", { name: "Other platforms" })).toHaveAttribute(
    "href",
    "/download/",
  );
});

test("existing installer bookmarks reach the download page", async (t) => {
  const page = await openSite(t);
  await page.goto("/docs/");
  await page.goto("/#download");
  await checkDownloads(page, bundled.urls["win-x64-exe"]);
});

test("The download button, installers and installation guide work with JavaScript disabled", async (t) => {
  const page = await openSite(t, { javaScriptEnabled: false });
  await checkTheme(page);
  await checkHeroDownload(page, "/download/");
  await page.getByText("Hold the release", { exact: true }).click();
  await expect(page.getByText("The update stays in testing", { exact: true })).toBeVisible();
  await page.locator("#download-btn").click();
  await checkDownloads(page);
  await page
    .getByRole("link", { name: /Installation guide/i })
    .first()
    .click();
  await guide(page, "installation", "Install Echo");
  await page.getByRole("link", { name: "Choose your installer" }).click();
  await checkDownloads(page);
});

test("The repository link survives a GitHub outage on the homepage and 404", async (t) => {
  const page = await openSite(t, { stars: null });
  await checkTheme(page);
  await page.goto("/404.html");
  await expect(page.getByRole("heading", { name: "This orbit is empty." })).toBeVisible();
  await checkTheme(page);
  await page.getByRole("link", { name: "Back to Echo" }).click();
  await expect(page).toHaveURL(origin + "/");
});

test("Tours and downloads fit narrow phones and the repository can show zero stars", async (t) => {
  const page = await openSite(t, { stars: 0 });
  await expect(page.locator(".nav-stars-count")).toHaveText("0");
  const widths = [320, 375, 441, 640, 731, 768, 1024, 1221, 1440];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await checkWidth(page);
    const clipped = await page
      .locator(".provider-list li")
      .evaluateAll((items) =>
        items.filter((item) => item.scrollWidth > item.clientWidth).map((item) => item.textContent),
      );
    assert.deepEqual(clipped, [], "Clipped provider login text at " + width);
  }
  for (const tour of await page.locator(".tour").all()) {
    for (const label of await tour.locator("label").all()) {
      await label.click();
      const image = tour.getByRole("link", {
        name: "Open full image of " + (await label.textContent()),
      });
      await expect(image).toBeVisible();
      await image.locator("img").evaluate((el: HTMLImageElement) => el.decode());
    }
  }
  await page.goto("/download/");
  await page.getByText("Verify your download").click();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await checkWidth(page);
  }
});

test("The phone frame keeps controls near the corners visible", async (t) => {
  const page = await openSite(t);
  const phone = page.getByRole("img", { name: "Rollout approval on a phone" });
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const cornersVisible = await phone.evaluate(async (image: HTMLImageElement) => {
      image.scrollIntoView({ block: "center", behavior: "instant" });
      await image.decode();
      const box = image.getBoundingClientRect();
      // Check the image itself, since its rectangular link can still receive clicks
      // where a large border radius clips the top bar and bottom shortcuts.
      const inset = box.width * 0.02;
      return [box.left + inset, box.right - inset].every((x) =>
        [box.top + inset, box.bottom - inset].every(
          (y) => document.elementFromPoint(x, y) === image,
        ),
      );
    });
    assert.ok(cornersVisible, "Clipped phone screenshot at " + width);
  }
});

test("Preview the consequences of a release decision", async (t) => {
  const page = await openSite(t);
  const capture = process.env.ECHO_SITE_SHOTS_DIR;
  const example = page.getByRole("group", { name: "Who should try the update first?" });
  const outcome = example.getByRole("heading", { level: 4 });
  await expect(example).toHaveAccessibleDescription(/One test failed under heavy use/);
  await expect(example.getByRole("radio", { name: "Try it on 10% of visits" })).toBeChecked();
  await expect(outcome).toHaveText("Your agent runs a small trial");
  if (capture) {
    await example.screenshot({ path: join(capture, "decision.png"), scale: "css" });
  }
  await example.getByText("Let the team test it first").click();
  await expect(outcome).toHaveText("Only your team gets the update");
  await page.keyboard.press("ArrowRight");
  await expect(outcome).toHaveText("The update stays in testing");
  await expect(example.getByRole("link", { name: "Open the demo guide" })).toHaveAttribute(
    "href",
    "/docs/getting-started/#try-the-release-demo",
  );
  if (capture) {
    for (const id of ["actions", "goals", "open"]) {
      await page.locator("#" + id).evaluate((el) => el.scrollIntoView());
      await page.evaluate(async () =>
        Promise.all(
          [...document.images]
            .filter(
              (el) =>
                el.getBoundingClientRect().width > 0 &&
                el.getBoundingClientRect().top < innerHeight &&
                el.getBoundingClientRect().bottom > 0,
            )
            .map((img) => img.decode()),
        ),
      );
      await page.screenshot({ path: join(capture, id + ".png"), scale: "css" });
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await example.getByText("Try it on 10% of visits").click();
  await expect(outcome).toHaveText("Your agent runs a small trial");
  if (capture) {
    await example.screenshot({ path: join(capture, "decision-mobile.png"), scale: "css" });
  }
});

test("Copy installation commands locally", async (t) => {
  const page = await openSite(t);
  function localClipboard() {
    let last = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          last = value;
        },
        readText: async () => last,
      },
    });
  }
  await page.evaluate(localClipboard);
  await page.getByRole("button", { name: "Copy clone command" }).click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "git clone --recurse-submodules " + repository + ".git",
  );
  await page.goto("/download/");
  await page.evaluate(localClipboard);
  await page.getByText("Verify your download").click();
  await page.getByRole("button", { name: "Copy checksum command" }).click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "sha256sum -c SHA256SUMS.txt --ignore-missing",
  );
});

test("Every guide uses the shared dark theme, navigation and responsive frame", async (t) => {
  const page = await openSite(t);
  for (const name of navigation.pages.filter((name) => !name.startsWith("---"))) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(name === "index" ? "/docs/" : "/docs/" + name + "/");
    await checkTheme(page);
    await expect(page.locator("#nd-sidebar")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    await expect(page.locator(".nav-stars-count")).toHaveText("1,234");
    await checkWidth(page);
    await page.setViewportSize({ width: 375, height: 900 });
    await checkWidth(page);
  }
});
