import assert from "node:assert/strict";
import * as Os from "node:os";
import type { Page } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { Capture } from "./catalog.ts";

/** Waits until fonts are loaded, nothing reports that it is loading and the layout has stopped moving. */
export async function settle(page: Page) {
  // The event stream stays open for the entire session. Each catalog entry
  // waits for its own content, then we check the visible frame before saving it.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // A progress bar with a value is a measurement. One without a value is a spinner.
  await page.waitForFunction(
    () => {
      // Settings dialogs can cover a still-mounted background route. Inspect the active surface.
      const root =
        document.querySelector<HTMLElement>('[role="dialog"]:not([inert])') ?? document.body;
      const indicators = root.querySelectorAll(
        '[aria-busy="true"], [data-slot="skeleton"], [data-loading="true"], [role="progressbar"]:not([aria-valuenow])',
      );
      const visible = (node: Element) => {
        if (
          node.closest("[inert]") ||
          !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
        )
          return false;
        const box = node.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.right > 0 &&
          box.bottom > 0 &&
          box.left < innerWidth &&
          box.top < innerHeight
        );
      };
      return (
        document.fonts.status === "loaded" &&
        ![...indicators].some(visible) &&
        !/\bLoading\b/u.test(root.innerText) &&
        // Stored Space images and lazy icons can briefly show initials before their
        // image or SVG exists. Wait for the selected artwork on every visible card.
        [...root.querySelectorAll('[data-space-icon="image"]')].every(
          (slot) => !visible(slot) || slot.querySelector("img") !== null,
        ) &&
        [...root.querySelectorAll('[data-space-icon="lucide"]')].every(
          (slot) => !visible(slot) || slot.querySelector("svg") !== null,
        ) &&
        [...root.querySelectorAll("img")].every(
          (image) => !visible(image) || (image.complete && image.naturalWidth > 0),
        ) &&
        root
          .getAnimations({ subtree: true })
          .every(
            (animation) =>
              animation.playState !== "running" ||
              animation.effect?.getComputedTiming().iterations === Infinity,
          )
      );
    },
    undefined,
    { timeout: 20_000 },
  );
  let previous = "";
  for (let attempt = 0; attempt < 12; attempt++) {
    const layout = await page.evaluate(
      () =>
        [
          ...document.querySelectorAll(
            "main, [data-app-sidebar], [role='dialog'], h1, h2, [data-board-grid] > *, [data-orbit-space-id] .ob-disc, [data-orbit-action-pill]",
          ),
        ]
          .map((node) => {
            const box = node.getBoundingClientRect();
            return [box.x, box.y, box.width, box.height].map(Math.round).join(",");
          })
          .join(";") +
        "|" +
        document.body.innerText.length,
    );
    if (layout === previous) return;
    previous = layout;
    await page.waitForTimeout(350);
  }
  throw new Error("The layout did not settle.");
}

// Playwright serializes this whole function into the browser. Inspect one layout snapshot.
function readFrame() {
  // Settings also renders project folders far above the scrolled viewport. Inspect
  // every text range that can reach the frame, including labels, input values and
  // partially clipped lines. Never redact or rewrite anything in the captured UI.
  const visible: string[] = [];
  const intersects = (rect: DOMRect, element: Element | null) => {
    let left = Math.max(0, rect.left);
    let top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right);
    let bottom = Math.min(innerHeight, rect.bottom);
    // A scrolled-out item can still have window-relative coordinates inside
    // the page. Intersect each enclosing scrollport, separately on each axis.
    for (let parent = element; parent; parent = parent.parentElement) {
      if (right <= left || bottom <= top) return false;
      const style = getComputedStyle(parent);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (style.overflowY !== "visible") {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    return right > left && bottom > top;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    if (intersects(range.getBoundingClientRect(), node.parentElement))
      visible.push(node.textContent);
  }
  for (const input of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input,textarea",
  )) {
    if (intersects(input.getBoundingClientRect(), input.parentElement))
      visible.push(input.value, input.placeholder);
  }

  return {
    text: document.body.innerText,
    rendered: visible.join("\n"),
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    // A dialog or menu that leaves the viewport would be cut off in the image.
    clipped: [
      ...document.querySelectorAll('[role="dialog"], [role="menu"], [data-slot="popover-content"]'),
    ]
      .filter(
        (node) =>
          (node as HTMLElement).offsetParent !== null ||
          getComputedStyle(node).position === "fixed",
      )
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .some(
        (box) =>
          box.left < 0 ||
          box.top < 0 ||
          box.right > window.innerWidth + 1 ||
          box.bottom > window.innerHeight + 1,
      ),
    qr: document.querySelectorAll(
      'canvas[aria-label*="QR" i], svg[aria-label*="QR" i], img[alt*="QR" i], [data-qr]',
    ).length,
  };
}

export function assertSafeText(
  rendered: string,
  capture: Pick<Capture, "name" | "loopback">,
  home: string,
) {
  const user = Os.userInfo().username;
  // Loopback is the same address on every machine. Any other private range is refused.
  const shown = capture.loopback
    ? rendered.replace(/\b127\.0\.0\.1(?::\d{2,5})?\b/gu, "loopback")
    : rendered;
  const forbidden: ReadonlyArray<readonly [string, RegExp | string]> = [
    // The story runs on its own clock. Today's real date means some part ignored it.
    ["the real date instead of the story's", new Date().toISOString().slice(0, 10)],
    ["the operating system user name", user],
    ["the computer name", Os.hostname()],
    [
      "a private network address",
      /\b(?:10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b|\b(?:fe[89ab][\da-f]|f[cd][\da-f]{2}):[\da-f:]+/iu,
    ],
    ["a home directory", Os.homedir()],
    ["the capture's own directory", home],
    ["a filesystem path", /(?:[A-Za-z]:\\|\/(?:Users|home)\/)[^\s]*/u],
    ["a pairing link or token", /\/pair#|token=|pairing code/iu],
    ["a test fixture label", /Fixture answer|Offline fixture|echo-offline/u],
    ["an engine recovery prompt", /How should Echo continue|Resume coordination/u],
    ["an error message", /Something went wrong|Unexpected error|Failed to load|failed to start/iu],
    ["a loading state", /\bLoading\b|Reconnecting|Connecting…/u],
  ];
  for (const [what, pattern] of forbidden) {
    const found =
      typeof pattern === "string"
        ? shown.toLowerCase().includes(pattern.toLowerCase())
        : pattern.test(shown);
    assert(!found, capture.name + " shows " + what + ".");
  }
}

/** Apply privacy checks to every frame, including local diagnostics. */
export async function readSafeFrame(page: Page, capture: Capture, home: string) {
  const frame = await page.evaluate(readFrame);
  assertSafeText(frame.rendered, capture, home);
  assert(!frame.qr, capture.name + " shows a pairing QR code.");
  return frame;
}

/** Require the story content and check for clipping before publishing. */
export async function inspect(page: Page, capture: Capture, home: string) {
  const frame = await readSafeFrame(page, capture, home);
  for (const expected of capture.shows) {
    assert(frame.text.includes(expected), capture.name + " does not show “" + expected + "”.");
  }
  assert(!frame.overflow, capture.name + " overflows sideways.");
  assert(!frame.clipped, capture.name + " has a dialog or menu that leaves the viewport.");
}
