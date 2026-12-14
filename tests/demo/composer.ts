/** The glass surface and the minimized state of the Orchestrator composer. */
import assert from "node:assert/strict";
import { type Locator, type Page } from "./support.ts";

// T3 paints glass on the card with attached options and on the shell or host
// pseudo-element otherwise. A hidden pseudo-element can still report a blur.
export async function verifyComposerGlass(content: Locator) {
  assert(
    await content.evaluate((element) => {
      const shell = element.closest('[data-slot="composer-shell"]');
      if (!shell) return false;
      for (let node: Element | null = element; node; node = node.parentElement) {
        for (const pseudo of [null, "::before"]) {
          const style = getComputedStyle(node, pseudo);
          if (
            style.display !== "none" &&
            (!pseudo || style.content !== "none") &&
            style.backdropFilter.includes("blur(")
          )
            return true;
        }
        if (node === shell) break;
      }
      return false;
    }),
    "The composer should paint T3's glass surface over the content",
  );
}

export async function verifyMinimizedComposer(page: Page, variant: "board" | "orbit") {
  const pill = page.locator("[data-echo-floating-composer-pill]:visible");
  await verifyComposerGlass(pill);
  const attributes =
    variant === "orbit"
      ? "[data-orbit-conv-toggle]"
      : "[data-board-orchestrator-open][data-board-orchestrator-input]";
  const trigger = pill.locator("button[data-echo-floating-composer-trigger]" + attributes);
  await trigger.waitFor();
  assert(await trigger.isEnabled(), "The compact composer must open the conversation");
  assert.equal(await pill.locator("[data-echo-floating-composer-trigger]").count(), 1);
  assert.equal(
    await pill.locator('[contenteditable="true"], textarea, [aria-label="Send message"]').count(),
    0,
  );
  await trigger.locator("[data-echo-composer-status]").filter({ hasText: /\S/ }).waitFor();
  assert(
    await pill.evaluate((element) => {
      const mic = element.querySelector("[data-echo-floating-composer-mic]");
      const arrow = element.querySelector("[data-echo-composer-arrow]");
      if (!mic || !arrow) return false;
      const bounds = mic.getBoundingClientRect();
      const target = arrow.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return (
        element.getBoundingClientRect().width <= 30 * rem &&
        bounds.width > 0 &&
        bounds.width === bounds.height &&
        bounds.width === target.width &&
        bounds.height === target.height &&
        parseFloat(getComputedStyle(mic).borderTopLeftRadius) >= bounds.width / 2
      );
    }),
    "The compact pill should have a round microphone matching the conversation arrow",
  );
  return trigger;
}
