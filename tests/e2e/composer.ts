/** Placement and behaviour of the Orchestrator and Action composers, wherever they are docked. */
import type { CdpPage } from "./browser.ts";
import { assert } from "./support.ts";

// Match the native chat stack spacer at each breakpoint. The tests use an
// emulated viewport without device cutouts, so the safe-area inset is zero.
const nativeComposerInset = `parseFloat(getComputedStyle(document.documentElement).fontSize) *
  (matchMedia("(min-width: 40rem)").matches ? 1.25 : 1)`;

export async function verifyComposerDock(page: CdpPage, name: string, board = false) {
  const ready = await page.waitFor(
    `(() => {
    const host = document.querySelector('[data-echo-floating-composer]');
    if (!host) return false;
    const box = host.getBoundingClientRect();
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (!box.height || !near(innerHeight - box.bottom, ${nativeComposerInset})) return false;
    if (!${board}) return true;
    const dock = host.closest('[data-echo-board-composer]');
    const scroll = document.querySelector('[data-board-scroll]');
    if (!dock || !scroll) return false;
    const bounds = dock.getBoundingClientRect();
    const view = scroll.getBoundingClientRect();
    const pane = scroll.querySelector('[data-slot="scroll-area-viewport"]');
    return near(bounds.bottom, view.bottom) && near(bounds.left, view.left) &&
      near(bounds.right, view.right) && getComputedStyle(dock).backgroundImage === "none" &&
      pane && parseFloat(getComputedStyle(pane).scrollPaddingBottom) >= bounds.height - 1;
  })()`,
    4000,
  );
  assert(ready, name + " lost native bottom spacing or full-width Board coverage");
}

export async function verifyActionFooter(page: CdpPage, name: string) {
  const ready = await page.waitFor(
    `(() => {
    const view = document.querySelector('[data-action-scroll] [data-slot="scroll-area-viewport"]');
    const footer = document.querySelector('[data-action-footer]');
    const strip = footer?.querySelector('[data-slot="composer-context-strip"]');
    if (!view || !footer || !strip) return false;
    const viewport = view.getBoundingClientRect();
    const dock = footer.getBoundingClientRect();
    const article = view.querySelector('article')?.getBoundingClientRect();
    const shell = footer.querySelector('[data-slot="composer-shell"]')?.getBoundingClientRect();
    return viewport.height > 0 && Math.abs(viewport.bottom - dock.bottom) <= 1 &&
      Math.abs(innerHeight - dock.bottom) <= 1 &&
      Math.abs(parseFloat(getComputedStyle(strip).paddingBottom) - (${nativeComposerInset})) <= 1 &&
      parseFloat(getComputedStyle(view).scrollPaddingBottom) >= dock.height - 1 &&
      article && shell && Math.abs(article.left - shell.left) < 1 && Math.abs(article.right - shell.right) < 1 &&
      strip.scrollWidth <= strip.clientWidth + 1;
  })()`,
    4000,
  );
  assert(
    ready,
    name + " should scroll behind the aligned Action composer with room for its controls",
  );
}

export async function verifyComposerEntry(
  page: CdpPage,
  variant: "board" | "orbit",
): Promise<void> {
  const orbit = variant === "orbit";
  await verifyComposerDock(page, variant, !orbit);
  const stage = orbit ? "[data-orbit-conversation-canvas]" : "[data-echo-orchestrator-view]";
  const editor = stage + ' [data-echo-orchestrator-chat] [contenteditable="true"]';
  const trigger = "[data-echo-floating-composer-trigger]";
  const draft = "Keep this unsent " + variant + " draft";
  const before = await page.eval<string>("location.href");
  const open = async () => {
    assert(
      await page.waitFor(`(() => {
      const button = document.querySelector('${trigger}');
      const host = button?.closest('[data-echo-floating-composer-state="collapsed"]');
      const badge = host?.querySelector('[data-echo-composer-status]');
      return host && !host.querySelector('textarea,[contenteditable="true"]') &&
        badge?.textContent.trim() && badge.getBoundingClientRect().width > 0;
    })()`),
      variant + " should show the compact composer with live status",
    );
    await page.eval(`document.querySelector('${trigger}').click()`);
    assert(
      await page.waitFor(
        `(() => {
      const input = document.querySelector('${editor}');
      return input && input.contains(document.activeElement) &&
        !document.querySelector('[data-echo-floating-composer-state="expanded"]') &&
        !document.querySelector('${stage} [data-board-orchestrator-open], ${stage} [data-orbit-conv-toggle]');
    })()`,
        10000,
      ),
      variant + " should open the full conversation and focus its native composer",
    );
  };
  const back = async () => {
    await page.eval(
      orbit ? "document.querySelector('[data-orbit-chat-back]').click()" : "history.back()",
    );
    assert(
      await page.waitFor(
        `location.href === ${JSON.stringify(before)} && !document.querySelector('${stage}') && document.querySelector('${trigger}')`,
      ),
      "Conversation did not restore " + before,
    );
  };
  await open();
  if (orbit) {
    assert(
      await page.waitFor(`(() => {
      const current = document.querySelector('[data-orbit-topbar] [aria-current="page"]');
      return current?.textContent.trim() === 'Orchestrator' && Boolean(current.querySelector('[data-echo-orchestrator-switcher] .lucide-chevron-down'));
    })()`),
      "Orbit should use the shared Orchestrator title switcher",
    );
  }
  await page.insertText(draft);
  assert(
    await page.waitFor(`document.querySelector('${editor}')?.innerText.trim() === '${draft}'`),
    "Draft did not reach the full composer",
  );
  await page.shot("e2e-" + variant + "-conversation-open");
  await back();
  assert(
    await page.waitFor(
      `document.querySelector('${trigger}')?.textContent.includes('Continue draft')`,
    ),
    "The compact composer should acknowledge an unsent draft",
  );
  await open();
  assert(
    await page.waitFor(`document.querySelector('${editor}')?.innerText.trim() === '${draft}'`),
    "Returning lost the unsent draft",
  );
  await page.eval(`(() => {
    const input = document.querySelector('${editor}');
    getSelection().selectAllChildren(input);
    document.execCommand('delete');
  })()`);
  assert(
    await page.waitFor(`!document.querySelector('${editor}')?.innerText.trim()`),
    "Could not clear the test draft",
  );
  await back();
}
