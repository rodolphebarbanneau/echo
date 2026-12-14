interface PlatformHint {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

interface Platform {
  os: "win" | "mac" | "linux" | "unknown";
  arch: "arm64" | "x64" | null;
  label: string;
}

// macOS browsers often report Intel even on Apple Silicon. Offer both installers
// when the browser can't reliably identify the architecture.
export function detectPlatform({
  userAgent = "",
  platform = "",
  maxTouchPoints = 0,
}: PlatformHint): Platform {
  const raw = `${userAgent} ${platform}`.toLowerCase();
  const unknown: Platform = { os: "unknown", arch: null, label: "Choose an installer" };
  if (
    /android|iphone|ipad|ipod|mobile|cros/.test(raw) ||
    (raw.includes("mac") && maxTouchPoints > 1)
  ) {
    return unknown;
  }
  if (/windows|win32|win64/.test(raw)) {
    const arch = /arm|aarch/.test(raw)
      ? "arm64"
      : /x64|x86_64|amd64|win64/.test(raw)
        ? "x64"
        : null;
    return { os: "win", arch, label: "Download for Windows" };
  }
  if (raw.includes("mac")) {
    return { os: "mac", arch: null, label: "Download for macOS" };
  }
  if (raw.includes("linux")) {
    const arch = /aarch64|arm64/.test(raw) ? "arm64" : /x86_64|amd64|x64/.test(raw) ? "x64" : null;
    return { os: "linux", arch, label: "Download for Linux" };
  }
  return unknown;
}

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export function installerUrls(assets: readonly ReleaseAsset[]) {
  const find = (pattern: RegExp) =>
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

export type InstallerUrls = ReturnType<typeof installerUrls>;

export function primaryInstaller(urls: InstallerUrls, { os, arch }: Pick<Platform, "os" | "arch">) {
  if (arch === null || os === "unknown") return "#download";
  if (os === "win") return (arch === "x64" && urls["win-x64-exe"]) || "#download";
  if (os === "mac") return urls[`mac-${arch}-dmg`] || "#download";
  return urls[`linux-${arch}-appimage`] || "#download";
}
