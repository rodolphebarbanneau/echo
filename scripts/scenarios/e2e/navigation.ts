/** Ways of moving around a workspace that several features share: destinations, paths and the Space picker. */
import type { CdpPage } from "./browser.ts";
import { verifyActionFooter } from "./composer.ts";
import { assert } from "./support.ts";

export async function chooseThreadDestination(
  page: CdpPage,
  title: "Orchestrator" | "No project",
): Promise<void> {
  const selector = '[data-command-palette] [data-slot="command-item"]';
  await page.eval(
    `document.querySelector('[data-app-sidebar] button[aria-label="New thread"]')?.click()`,
  );
  // Scratch depends on the native environment becoming ready, independently of Project rows.
  assert(
    await page.waitFor(
      `Array.from(document.querySelectorAll('${selector}')).some((el) => el.innerText.includes("No project"))`,
      15_000,
    ),
    "New thread picker did not offer scratch on the connected environment",
  );

  const items = await page.eval<string[]>(
    `Array.from(document.querySelectorAll('${selector}'), (el) => el.innerText.trim())`,
  );
  assert(
    items[0]?.includes("Orchestrator") &&
      items[1]?.includes("No project") &&
      !items.some((item) => /Echo Orchestrator|Echo Widget - /.test(item)),
    `Wrong order or internal project leaked into New thread: ${JSON.stringify(items)}`,
  );
  await page.shot(title === "Orchestrator" ? "e2e-02-picker" : "e2e-03-picker");
  await page.eval(
    `document.querySelectorAll('${selector}')[${title === "Orchestrator" ? 0 : 1}].click()`,
  );
}

export async function verifySpacePath(
  page: CdpPage,
  kind: "Goal" | "Action",
  spaceId: string,
  icon: string,
) {
  const valid = await page.waitFor(`(() => {
    const nav = document.querySelector('nav[aria-label="${kind} path"]');
    return nav?.querySelector('[data-echo-workspace="${spaceId}"] [data-space-icon]') &&
      nav.querySelectorAll('li[aria-hidden]').length === 1 &&
      Boolean(nav.querySelector('[aria-current="page"] svg[class*="${icon}"]')) &&
      Boolean(nav.closest('header')?.querySelector('button[data-echo-space-settings="${spaceId}"]'));
  })()`);
  assert(valid, kind + " path must have its Space, kind icon, title and scoped settings");
}

export async function verifyCompactWorkspacePath(
  page: CdpPage,
  title: "Action" | "Orchestrator",
): Promise<void> {
  await page.resize(320, 720, true);
  if (title === "Action") await verifyActionFooter(page, "Compact reply");
  const readable = await page.eval<boolean>(`(() => {
    const nav = document.querySelector('nav[aria-label="${title} path"]');
    const current = nav?.querySelector('[aria-current="page"] [data-slot="workspace-breadcrumb-text"]');
    if (!current) return false;
    const label = current.getBoundingClientRect();
    const header = nav.closest('header').getBoundingClientRect();
    return label.width >= 32 && label.right <= header.right && label.top >= header.top &&
      label.bottom <= header.bottom && nav.scrollWidth <= nav.clientWidth + 1;
  })()`);
  await page.shot("e2e-compact-" + title.toLowerCase());
  assert(readable, title + " header lost the current page on a small phone");
  await page.resize(1440, 900, false);
}

export async function verifySpacePicker(
  page: CdpPage,
  spaces: readonly string[],
  shot: string,
): Promise<void> {
  const trigger = "[data-app-sidebar] [data-space-switcher]";
  const picker = "[data-space-scope-picker]";
  const input = `${picker} input[aria-label="Search spaces"]`;
  const options = `${picker} [role="option"]`;
  const expected = [
    "Orchestrator",
    "Board",
    "New goal",
    "Space settings",
    "Add space",
    "Root",
    ...spaces,
  ];
  await page.eval(`document.querySelector('${trigger}').focus(); document.activeElement.click()`);
  assert(
    await page.waitFor(
      `document.querySelector('${input}:focus') && document.querySelectorAll('${options}').length === ${expected.length}`,
    ),
    "Space picker did not focus its search field and show all destinations",
  );
  // Compare visual order even when a long list recycles nodes.
  const rows = await page.eval<Array<{ label: string; selected: boolean; badge: boolean }>>(`
    Array.from(document.querySelectorAll('${options}'))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map(row => {
        const label = row.cloneNode(true);
        label.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove());
        return {
          label: label.textContent.trim(),
          selected: row.getAttribute('aria-selected') === 'true',
          badge: Boolean(row.querySelector('[data-space-icon]')?.parentElement.querySelector('svg.lucide-check')),
        };
      })`);
  assert(
    rows.length === expected.length &&
      rows.every(
        ({ label, selected, badge }, index) =>
          label === expected[index] && selected === (label === "Loftline") && badge === selected,
      ),
    `Unexpected Space picker order or selection: ${JSON.stringify(rows)}`,
  );
  assert(
    await page.waitFor(`(() => {
      const popup = document.querySelector('${picker}');
      const search = popup.querySelector("input").getBoundingClientRect();
      const rows = Array.from(popup.querySelectorAll('[role="option"]'));
      const board = rows.find(row => row.textContent.trim() === 'Board');
      const heading = board?.previousElementSibling;
      const settings = rows.find(row => row.textContent.trim() === 'Space settings');
      const addSpace = rows.find(row => row.textContent.trim() === 'Add space');
      const bounds = popup.getBoundingClientRect();
      return heading?.textContent.trim() === 'Boards' &&
        addSpace?.previousElementSibling?.textContent.trim() !== 'Spaces' &&
        settings.getBoundingClientRect().bottom <= search.top + 1 &&
        addSpace.getBoundingClientRect().top >= search.bottom - 1 &&
        heading.getBoundingClientRect().top >= rows[0].getBoundingClientRect().bottom - 1 &&
        heading.getBoundingClientRect().bottom <= board.getBoundingClientRect().top + 1 &&
        rows.every(row => {
          const rect = row.getBoundingClientRect();
          return rect.height > 0 && rect.top >= Math.max(0, bounds.top) - 1 &&
            rect.bottom <= Math.min(innerHeight, bounds.bottom) + 1;
        });
    })()`),
    "Show Space shortcuts above search and destinations below it without clipping",
  );
  await page.shot(shot);
  await page.pressEscape();
  assert(
    await page.waitFor(
      `!document.querySelector('${picker}') && document.querySelector('${trigger}:focus')`,
    ),
    "Escape did not dismiss the Space picker and return focus to its trigger",
  );
}
