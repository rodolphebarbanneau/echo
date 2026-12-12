// macOS browsers often report Intel even on Apple Silicon. Offer both installers
// when the browser can't reliably identify the architecture.
export function detectPlatform({ userAgent = "", platform = "", maxTouchPoints = 0 }) {
  const raw = `${userAgent} ${platform}`.toLowerCase();
  const unknown = { os: "unknown", arch: null, label: "Choose an installer", shortcut: "Ctrl ⏎" };
  if (/android|iphone|ipad|ipod|mobile|cros/.test(raw) || (raw.includes("mac") && maxTouchPoints > 1)) {
    return unknown;
  }
  if (/windows|win32|win64/.test(raw)) {
    return { os: "win", arch: "x64", label: "Download for Windows", shortcut: "Ctrl ⏎" };
  }
  if (raw.includes("mac")) {
    return { os: "mac", arch: null, label: "Download for macOS", shortcut: "⌘⏎" };
  }
  if (raw.includes("linux")) {
    const arch = /aarch64|arm64/.test(raw) ? "arm64" : /x86_64|amd64|x64/.test(raw) ? "x64" : null;
    return { os: "linux", arch, label: "Download for Linux", shortcut: "Ctrl ⏎" };
  }
  return unknown;
}

export function installerUrls(assets) {
  const find = (pattern) =>
    assets.find((asset) => typeof asset?.name === "string" && pattern.test(asset.name))
      ?.browser_download_url ?? null;
  return {
    "mac-arm64-dmg": find(/-arm64\.dmg$/i),
    "mac-x64-dmg": find(/-x64\.dmg$/i),
    "win-x64-exe": find(/-x64\.exe$/i),
    "linux-x64-appimage": find(/[-_](?:x64|x86_64)\.AppImage$/i),
    "linux-x64-deb": find(/[-_](?:amd64|x64)\.deb$/i),
    "linux-arm64-appimage": find(/[-_](?:arm64|aarch64)\.AppImage$/i),
    "linux-arm64-deb": find(/[-_](?:arm64|aarch64)\.deb$/i),
    checksums: find(/^SHA256SUMS\.txt$/),
  };
}

export function primaryInstaller(urls, { os, arch }) {
  const extension = { win: "exe", mac: "dmg", linux: "appimage" }[os];
  return urls[`${os}-${arch}-${extension}`] || "#download";
}
