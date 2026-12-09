const REPO = "rodolphebarbanneau/echo";
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=10`;
const REPO_API = `https://api.github.com/repos/${REPO}`;

function detectPlatform() {
  const ua = navigator.userAgent || "";
  const platform = navigator.platform || "";
  const lower = `${ua} ${platform}`.toLowerCase();

  if (lower.includes("win")) {
    return { os: "win", arch: "x64", label: "Download for Windows" };
  }
  if (lower.includes("mac") && !lower.includes("iphone") && !lower.includes("ipad")) {
    return { os: "mac", arch: "arm64", label: "Download for macOS" };
  }
  if (lower.includes("linux") && !lower.includes("android")) {
    const isArm = lower.includes("aarch64") || lower.includes("arm64");
    return { os: "linux", arch: isArm ? "arm64" : "x64", label: "Download for Linux" };
  }
  return { os: "mac", arch: "arm64", label: "Download Echo" };
}

function findAssetUrl(assets, predicate) {
  const match = assets.find((a) => typeof a?.name === "string" && predicate(a.name));
  return match?.browser_download_url ?? null;
}

function pickPrimaryAsset(assets, plat) {
  if (plat.os === "win") {
    return findAssetUrl(assets, (n) => n.endsWith("-x64.exe") || n.endsWith(".exe"));
  }
  if (plat.os === "mac") {
    return (
      findAssetUrl(assets, (n) => n.endsWith("-arm64.dmg")) ||
      findAssetUrl(assets, (n) => n.endsWith(".dmg"))
    );
  }
  if (plat.os === "linux") {
    const archNeedle = plat.arch === "arm64" ? "arm64" : "x64";
    return (
      findAssetUrl(assets, (n) => n.endsWith(".AppImage") && n.includes(archNeedle)) ||
      findAssetUrl(assets, (n) => n.endsWith(".AppImage"))
    );
  }
  return null;
}

function wireShowcaseTabs() {
  const tabs = Array.from(document.querySelectorAll("[data-showcase-tab]"));
  const images = Array.from(document.querySelectorAll("[data-showcase-img]"));
  const titleEl = document.getElementById("showcase-chrome-title");
  const captionEl = document.getElementById("showcase-caption");
  if (tabs.length === 0) return;

  const activate = (key) => {
    for (const tab of tabs) {
      const selected = tab.getAttribute("data-showcase-tab") === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) {
        if (titleEl) titleEl.textContent = tab.getAttribute("data-chrome") || "Echo";
        if (captionEl) captionEl.textContent = tab.getAttribute("data-caption") || "";
      }
    }
    for (const img of images) {
      img.classList.toggle("is-active", img.getAttribute("data-showcase-img") === key);
    }
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activate(tab.getAttribute("data-showcase-tab")));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const next = (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      const target = tabs[next];
      target.focus();
      activate(target.getAttribute("data-showcase-tab"));
    });
  });
}

function wireCopyButtons() {
  for (const btn of document.querySelectorAll("[data-copy-text]")) {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy-text") || "";
      const label = btn.querySelector("[data-copy-label]");
      try {
        await navigator.clipboard.writeText(text);
        btn.classList.add("is-copied");
        if (label) label.textContent = "Copied";
        window.setTimeout(() => {
          btn.classList.remove("is-copied");
          if (label) label.textContent = "Copy";
        }, 1800);
      } catch {
        // Clipboard permission unavailable
      }
    });
  }
}

function wireReveal() {
  const nodes = Array.from(document.querySelectorAll("[data-reveal]"));
  if (nodes.length === 0) return;

  if (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    !("IntersectionObserver" in window)
  ) {
    for (const el of nodes) el.classList.add("is-visible");
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" },
  );

  for (const el of nodes) observer.observe(el);
}

async function hydrateGitHubData(plat) {
  const heroBtn = document.getElementById("hero-download-btn");
  const heroLabel = document.getElementById("hero-download-label");
  const ctaBtn = document.getElementById("cta-download-btn");
  const ctaLabel = document.getElementById("cta-download-label");

  document.documentElement.dataset.platform = plat.os;
  if (heroLabel) heroLabel.textContent = plat.label;
  if (ctaLabel) ctaLabel.textContent = plat.label;

  // Hydrate latest GitHub release assets (including prereleases like v0.1.0-alpha.1)
  try {
    const res = await fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" } });
    if (res.ok) {
      const releases = await res.json();
      const latest = Array.isArray(releases)
        ? releases.find((r) => !r.draft && Array.isArray(r.assets) && r.assets.length > 0) ||
          releases.find((r) => !r.draft)
        : null;

      if (latest) {
        const tag = latest.tag_name || "v0.1.0-alpha.1";
        for (const el of document.querySelectorAll("[data-release-version]")) {
          el.textContent = tag;
        }
        const assets = latest.assets || [];
        const primaryUrl = pickPrimaryAsset(assets, plat) || latest.html_url || RELEASES_PAGE;
        if (heroBtn) heroBtn.setAttribute("href", primaryUrl);
        if (ctaBtn) ctaBtn.setAttribute("href", primaryUrl);

        const assetMap = {
          "mac-arm64-dmg": findAssetUrl(assets, (n) => n.endsWith("-arm64.dmg")),
          "mac-x64-dmg": findAssetUrl(assets, (n) => n.endsWith("-x64.dmg")),
          "win-x64-exe": findAssetUrl(assets, (n) => n.endsWith("-x64.exe") || n.endsWith(".exe")),
          "linux-x64-appimage": findAssetUrl(
            assets,
            (n) => n.endsWith(".AppImage") && (n.includes("x64") || n.includes("x86_64")),
          ),
          "linux-x64-deb": findAssetUrl(
            assets,
            (n) => n.endsWith(".deb") && (n.includes("amd64") || n.includes("x64")),
          ),
          "linux-arm64-appimage": findAssetUrl(
            assets,
            (n) => n.endsWith(".AppImage") && n.includes("arm64"),
          ),
          "linux-arm64-deb": findAssetUrl(
            assets,
            (n) => n.endsWith(".deb") && n.includes("arm64"),
          ),
          checksums: findAssetUrl(assets, (n) => n === "SHA256SUMS.txt"),
        };

        for (const [key, url] of Object.entries(assetMap)) {
          const link = document.querySelector(`[data-asset="${key}"]`);
          if (link && url) {
            link.setAttribute("href", url);
          }
        }
      }
    }
  } catch {
    // Keep clean fallback links to GitHub Releases
  }

  // Optional live GitHub star badge
  try {
    const repoRes = await fetch(REPO_API, { headers: { Accept: "application/vnd.github+json" } });
    if (repoRes.ok) {
      const repo = await repoRes.json();
      const stars = Number(repo?.stargazers_count ?? 0);
      const starsWrap = document.getElementById("nav-stars");
      const starsVal = document.getElementById("nav-stars-count");
      if (stars > 0 && starsWrap && starsVal) {
        starsVal.textContent = new Intl.NumberFormat("en").format(stars);
        starsWrap.hidden = false;
      }
    }
  } catch {
    // Non-fatal
  }
}

wireShowcaseTabs();
wireCopyButtons();
wireReveal();
void hydrateGitHubData(detectPlatform());
