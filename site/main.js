import { detectPlatform, installerUrls, primaryInstaller } from "./downloads.js";

const REPO_API = "https://api.github.com/repos/rodolphebarbanneau/echo";
const RELEASES_API = `${REPO_API}/releases/latest`;

function startScrollChrome() {
  const nav = document.querySelector(".nav");
  if (!nav) return;
  const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 12);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
}

function startHeroParallax() {
  const hero = document.querySelector(".hero");
  const field = document.querySelector(".hero-float");
  const caret = document.querySelector(".caret");
  if (!hero || !field) return;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const fine = window.matchMedia("(pointer: fine)");
  let frameId = 0;
  let pointer = null;

  const updateMotionState = () => {
    const active = !reduced.matches && document.visibilityState === "visible";
    if (caret) {
      caret.style.setProperty("--home-motion-state", active ? "running" : "paused");
    }
    const parallax = active && fine.matches;
    field.style.setProperty("--parallax-duration", parallax ? "0.7s" : "0s");
    if (!parallax) {
      field.style.setProperty("--px", "0px");
      field.style.setProperty("--py", "0px");
    }
  };

  hero.addEventListener("pointermove", (event) => {
    if (reduced.matches || !fine.matches) return;
    pointer = { x: event.clientX, y: event.clientY };
    if (frameId) return;
    frameId = requestAnimationFrame(() => {
      frameId = 0;
      if (!pointer) return;
      const bounds = hero.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      field.style.setProperty(
        "--px",
        `${(((pointer.x - bounds.left) / bounds.width - 0.5) * 36).toFixed(1)}px`,
      );
      field.style.setProperty(
        "--py",
        `${(((pointer.y - bounds.top) / bounds.height - 0.5) * 28).toFixed(1)}px`,
      );
    });
  });

  hero.addEventListener("pointerleave", () => {
    pointer = null;
    field.style.setProperty("--px", "0px");
    field.style.setProperty("--py", "0px");
  });

  document.addEventListener("visibilitychange", updateMotionState);
  reduced.addEventListener("change", updateMotionState);
  fine.addEventListener("change", updateMotionState);
  updateMotionState();
}

function wirePreviewSwitcher() {
  const tabs = Array.from(document.querySelectorAll("[data-preview-tab]"));
  const imgs = Array.from(document.querySelectorAll("[data-preview-img]"));
  const caption = document.getElementById("preview-caption");
  if (tabs.length === 0) return;

  const activate = (key) => {
    for (const tab of tabs) {
      const selected = tab.getAttribute("data-preview-tab") === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected && caption) {
        caption.textContent = tab.getAttribute("data-caption") || "";
      }
    }
    for (const img of imgs) {
      img.classList.toggle("is-active", img.getAttribute("data-preview-img") === key);
    }
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activate(tab.getAttribute("data-preview-tab")));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const next = tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      activate(next.getAttribute("data-preview-tab"));
    });
  });
}

function wireInteractiveActionCard() {
  const opts = Array.from(document.querySelectorAll("[data-demo-opt]"));
  const pillLabel = document.getElementById("action-commit-label");
  const askToggle = document.getElementById("demo-ask-toggle");
  const askDrawer = document.getElementById("demo-ask-drawer");

  for (const opt of opts) {
    opt.addEventListener("click", () => {
      for (const other of opts) {
        other.setAttribute("aria-checked", other === opt ? "true" : "false");
      }
      if (pillLabel) {
        pillLabel.textContent = opt.getAttribute("data-commit-label") || "Approve & squash merge";
      }
    });
  }

  if (askToggle && askDrawer) {
    askToggle.addEventListener("click", () => {
      const open = askToggle.getAttribute("aria-pressed") === "true";
      askToggle.setAttribute("aria-pressed", open ? "false" : "true");
      askDrawer.hidden = open;
    });
  }
}

function wireInteractiveGoalCard() {
  const toggleCheck = document.getElementById("demo-goal-check");
  const checkDot = document.getElementById("demo-goal-check-dot");
  const checkState = document.getElementById("demo-goal-check-state");
  const progressText = document.getElementById("demo-goal-progress");
  const ringSeg3 = document.getElementById("demo-ring-seg-3");
  const loopSwitch = document.getElementById("demo-loop-switch");
  const loopText = document.getElementById("demo-loop-text");

  if (toggleCheck && checkDot && checkState && progressText && ringSeg3) {
    let met = false;
    toggleCheck.addEventListener("click", () => {
      met = !met;
      toggleCheck.classList.toggle("is-met", met);
      checkDot.className = met ? "check-dot check-dot--ok" : "check-dot check-dot--wait";
      checkDot.innerHTML = met
        ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
        : "";
      checkState.textContent = met ? "Met" : "Waits on you";
      checkState.className = met ? "goal-check-state" : "goal-check-state goal-check-state--wait";
      progressText.textContent = met ? "3 of 3 checks · Achieved" : "2 of 3 checks · 1 waits on you";
      ringSeg3.setAttribute("stroke", met ? "#10b981" : "#ffb000");
    });
  }

  if (loopSwitch && loopText) {
    loopSwitch.addEventListener("click", () => {
      const active = loopSwitch.getAttribute("aria-checked") === "true";
      loopSwitch.setAttribute("aria-checked", active ? "false" : "true");
      loopText.textContent = active ? "Loop paused" : "Continuous loop · Every 2 hours";
    });
  }
}

function wireCopyButtons() {
  for (const btn of document.querySelectorAll("[data-copy-text]")) {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy-text") || "";
      const original = btn.textContent || "Copy";
      try {
        await navigator.clipboard.writeText(text);
        btn.classList.add("is-copied");
        btn.textContent = "Copied";
        window.setTimeout(() => {
          btn.classList.remove("is-copied");
          btn.textContent = original;
        }, 1600);
      } catch {
        // Ignore clipboard denial
      }
    });
  }
}

async function hydrateGitHub(plat) {
  document.documentElement.dataset.platform = plat.os;

  const heroBtn = document.getElementById("download-btn");
  const heroLabel = document.getElementById("download-label");
  const ctaBtn = document.getElementById("cta-download-btn");
  const ctaLabel = document.getElementById("cta-download-label");
  const kbd = document.getElementById("action-commit-kbd");

  if (heroLabel) heroLabel.textContent = plat.label;
  if (ctaLabel) ctaLabel.textContent = plat.label;
  if (kbd) kbd.textContent = plat.shortcut;

  try {
    const res = await fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" } });
    if (res.ok) {
      const latest = await res.json();
      if (latest?.tag_name && Array.isArray(latest.assets)) {
        for (const el of document.querySelectorAll("[data-release-version]")) {
          el.textContent = latest.tag_name;
        }
        const assetMap = installerUrls(latest.assets);
        const primaryUrl = primaryInstaller(assetMap, plat);
        if (heroBtn) heroBtn.setAttribute("href", primaryUrl);
        if (ctaBtn) ctaBtn.setAttribute("href", primaryUrl);

        for (const [key, url] of Object.entries(assetMap)) {
          const link = document.querySelector(`[data-asset="${key}"]`);
          if (link && url) link.setAttribute("href", url);
        }
      }
    }
  } catch {
    // Keep the static installer list available when GitHub is unreachable.
  }

  try {
    const repoRes = await fetch(REPO_API, { headers: { Accept: "application/vnd.github+json" } });
    if (repoRes.ok) {
      const repo = await repoRes.json();
      const stars = Number(repo?.stargazers_count ?? 0);
      const countEl = document.getElementById("nav-stars-count");
      if (stars > 0 && countEl) {
        countEl.textContent = new Intl.NumberFormat("en").format(stars);
      }
    }
  } catch {
    // Non-fatal
  }
}

startScrollChrome();
startHeroParallax();
wirePreviewSwitcher();
wireInteractiveActionCard();
wireInteractiveGoalCard();
wireCopyButtons();
void hydrateGitHub(detectPlatform(navigator));
