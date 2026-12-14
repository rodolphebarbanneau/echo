/** Geometry checks reused across the Orbit presentation. */
import type { CdpPage } from "../browser.ts";
import { assert } from "../support.ts";

export const orbitSpaceSelector = (spaceId: string) => `[data-orbit-space-id="${spaceId}"]`;

// Measure rendered targets, not just container widths. A reset on a button can erase
// its space around the label while the rest of the navigation still fits perfectly.
export async function measureBoardTabs(page: CdpPage, selector: string) {
  const result = await page.eval<{ issues: string[]; style: string }>(`(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    const buttons = [...row.querySelectorAll("button")];
    const active = row.querySelector('button[aria-pressed="true"]');
    const plus = row.querySelector('button[aria-label="New board"]');
    if (!active || !plus || buttons.at(-1) !== plus) throw Error("Missing selected board tab or add control");
    const bounds = row.getBoundingClientRect();
    const issues = [];
    const near = (a, b) => Math.abs(a - b) <= 0.6;
    const gap = parseFloat(getComputedStyle(row).columnGap);
    const tools = row.hasAttribute("data-orbit-faces")
      ? document.querySelector(".ob-top-right")
      : document.querySelector("[data-echo-overview-trigger]")?.parentElement;
    if (!tools || !near(gap, parseFloat(getComputedStyle(tools).columnGap)))
      issues.push("tab gap differs from header controls " + gap);
    buttons.forEach((button, index) => {
      const box = button.getBoundingClientRect();
      const label = button.getAttribute("aria-label") ?? button.textContent;
      if (!near(box.height, 28) || !near(box.top + box.height / 2, bounds.top + bounds.height / 2))
        issues.push("misaligned " + label);
      if (index && !near(box.left - buttons[index - 1].getBoundingClientRect().right, gap))
        issues.push("uneven gap before " + label);
      if (button === plus) {
        if (!near(box.width, box.height) || !near(box.right, bounds.right)) issues.push("misplaced add button");
      } else {
        const text = button.querySelector('span').getBoundingClientRect();
        if (!near(text.left - box.left, 10) || !near(box.right - text.right, 10))
          issues.push("incorrect label insets for " + label);
      }
    });
    const css = getComputedStyle(active);
    if (css.backgroundColor === "rgba(0, 0, 0, 0)") issues.push("missing active background");
    return {
      issues,
      style: [css.backgroundColor, css.color, css.fontSize, css.fontWeight, css.borderRadius, gap].join("|"),
    };
  })()`);
  assert(!result.issues.length, `Invalid board tabs in ${selector}. ${result.issues.join(", ")}`);
  return result.style;
}

// Orbit uses frame-driven springs. A resize or selected tab can be committed
// while the markers still have their phone or previous-tab dimensions.
export async function waitForOrbitFocus(page: CdpPage, view: "space" | "goal"): Promise<void> {
  const settled = await page.eval<boolean>(`new Promise(resolve => {
    let previous, frames = 0, since = 0;
    const deadline = performance.now() + 4000;
    const sample = now => {
      const root = document.querySelector('[data-orbit-${view}-view]');
      const segment = root?.querySelector('.ob-dial-seg');
      const stroke = Number(segment?.getAttribute('stroke-width'));
      const geometry = segment?.getAttribute('r') ?? segment?.getAttribute('d');
      const size = root?.querySelector('.ob-act-mark')?.getBoundingClientRect().width;
      const current = [geometry, stroke, size].join('/');
      if (!geometry || !stroke || !size || previous !== current) {
        previous = current;
        frames = 0;
        since = now;
      } else if (++frames >= 4 && now - since >= 100) {
        return resolve(true);
      }
      if (now >= deadline) return resolve(false);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  })`);
  assert(settled, `Orbit ${view} ring and marker sizes did not settle`);
}

export async function verifyOrbitPath(page: CdpPage, context: string): Promise<void> {
  const issues = await page.eval<string[]>(`(() => {
    const nav = document.querySelector('[data-orbit-utility-header]') ?? document.querySelector('.ob-crumb');
    if (!nav) return ['missing path'];
    const errors = [];
    const row = nav.querySelector(':scope > ol') ?? nav;
    const rect = el => el.getBoundingClientRect();
    const visible = el => getComputedStyle(el).display !== 'none' && !el.classList.contains('sr-only');
    const items = Array.from(row.children).filter(visible);
    const bounds = rect(row);
    const center = r => (r.top + r.bottom) / 2;
    const near = (a, b) => Math.abs(a - b) <= 0.6;
    let edge = bounds.left;
    for (const item of items) {
      const target = item.querySelector('.ob-root-link, [data-orbit-history]') ?? item;
      const r = rect(target);
      const name = target.textContent.trim() || target.tagName;
      if (!r.width || !near(center(r), center(bounds)) || r.left < edge - 0.6 || r.right > bounds.right + 0.6)
        errors.push(name + ' outside path, misaligned or overlapping');
      if (target.matches('[data-orbit-history]')) {
        const arrows = Array.from(target.querySelectorAll('button')).map(rect);
        if (!near(r.left - edge, 8) || arrows.length !== 2 || !near(arrows[1].left - arrows[0].right, 2) ||
            arrows.some(a => a.width < 24 || !near(a.width, a.height) || !near(center(a), center(r))))
          errors.push('history geometry ' + JSON.stringify({ gap: r.left - edge, arrows }));
      } else if (target.matches('[aria-hidden="true"]')) {
        if (!near(r.width, 12) || !near(edge, r.left)) errors.push('uneven separator');
      } else {
        const css = getComputedStyle(target);
        if (css.paddingLeft !== '6px' || css.paddingRight !== '6px' || !near(edge, r.left) ||
            (target.matches('button') && !near(r.height, 28)))
          errors.push(name + ' target: ' + css.padding + ' at ' + (r.left - edge) + 'px gap, height ' + r.height);
        for (const label of target.querySelectorAll('.ob-crumb-label, h1, input:not([aria-hidden="true"]), [data-echo-title-switcher] [data-slot="workspace-breadcrumb-text"]')) {
          if (!visible(label)) continue;
          const box = rect(label);
          if (!box.width || box.left < r.left + 5.4 || box.right > r.right - 5.4)
            errors.push(name + ' label clipped or missing inset');
        }
      }
      edge = r.right;
    }
    const header = nav.closest('header');
    const history = row.querySelector('[data-orbit-history]');
    // The emulated mobile visual viewport can retain the previous zoom on
    // resize. Check the same layout breakpoints as OrbitNavigationControls.
    const chatBack = history?.querySelector('[data-orbit-chat-back]');
    const showHistory = row !== nav || matchMedia(chatBack ? '(min-width: 400px)' : '(min-width: 48rem)').matches;
    if (!history || (showHistory && !visible(history)))
      errors.push('missing history at ' + document.documentElement.clientWidth + ' CSS px');
    for (const control of header.querySelectorAll('input, button')) {
      if (!nav.contains(control) && rect(control).width && (rect(control).left < bounds.right || rect(control).right > innerWidth))
        errors.push('header control outside available area');
    }
    for (const control of header.querySelectorAll('[data-orbit-faces], .ob-top-right')) {
      if (rect(control).left < bounds.right + 7.4) errors.push('crowded header controls');
    }
    if (bounds.left < 0 || bounds.right > innerWidth || rect(header).right > innerWidth + 1)
      errors.push('header overflow');
    return errors;
  })()`);
  assert(!issues.length, `Invalid Orbit path in ${context}: ${issues.join(", ")}`);
}

export async function verifyOrbitImage(page: CdpPage, scope: string): Promise<void> {
  const selector = JSON.stringify(scope + ' .ob-disc > [data-space-icon="image"] > img');
  const ready = await page.waitFor(`(() => {
    const img = document.querySelector(${selector});
    if (img?.naturalWidth !== 256) return false;
    const disc = img.closest('.ob-disc');
    const target = disc.getBoundingClientRect();
    const image = img.getBoundingClientRect();
    const artwork = getComputedStyle(img);
    const frame = getComputedStyle(img.parentElement);
    return image.width > 0 && image.height > 0 &&
      Math.abs(target.width - target.height) <= 1 &&
      Math.abs(image.width - target.width) <= 1 &&
      Math.abs(image.height - target.height) <= 1 &&
      frame.borderRadius === "50%" && frame.overflow === "hidden" &&
      artwork.borderRadius === "50%" && artwork.objectFit === "cover" &&
      artwork.objectPosition === "50% 50%" &&
      Math.abs(image.left + image.right - target.left - target.right) <= 1 &&
      Math.abs(image.top + image.bottom - target.top - target.bottom) <= 1 &&
      [disc, img.parentElement, img].every(el => {
        const style = getComputedStyle(el);
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          style.backgroundImage === 'none' && style.boxShadow === 'none';
      });
  })()`);
  if (ready) return;
  await page.shot("orbit-image-failure");
  const detail = await page.eval(`(() => {
    const disc = document.querySelector(${JSON.stringify(scope + " .ob-disc")});
    const img = disc?.querySelector("img");
    return {
      path: location.pathname,
      icon: disc?.querySelector("[data-space-icon]")?.getAttribute("data-space-icon"),
      width: img?.naturalWidth,
      image: img?.getBoundingClientRect(),
      fit: img && getComputedStyle(img).objectFit,
      crop: img && getComputedStyle(img.parentElement).borderRadius,
      target: disc?.getBoundingClientRect(),
      background: disc && getComputedStyle(disc).backgroundColor,
    };
  })()`);
  throw new Error(
    `Expected a centered Orbit image filling a transparent circular disc in ${scope}. ${JSON.stringify(detail)}`,
  );
}
