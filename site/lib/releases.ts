import { installerUrls, type InstallerUrls } from "../downloads.ts";

export const repository = "https://github.com/rodolphebarbanneau/echo";
export const latestRelease = "https://api.github.com/repos/rodolphebarbanneau/echo/releases/latest";

// Keep the fallback tied to a published, complete set, even on an offline build.
const fallbackTag = "v0.1.0-alpha.10";
const formats = {
  "mac-arm64-dmg": "arm64.dmg",
  "mac-x64-dmg": "x64.dmg",
  "win-x64-exe": "x64.exe",
  "linux-x64-deb": "amd64.deb",
  "linux-arm64-deb": "arm64.deb",
  "linux-x64-appimage": "x86_64.AppImage",
  "linux-arm64-appimage": "arm64.AppImage",
} as const satisfies Record<Exclude<keyof InstallerUrls, "checksums">, string>;

export function artifacts(tag: string) {
  const base = repository + "/releases/download/" + tag + "/";
  return [
    ...Object.values(formats).map(
      (suffix) => "Echo-" + (suffix.endsWith("AppImage") ? "" : tag.slice(1) + "-") + suffix,
    ),
    "SHA256SUMS.txt",
  ].map((name) => ({ name, browser_download_url: base + name }));
}

function complete(urls: InstallerUrls): urls is Record<keyof InstallerUrls, string> {
  return Object.values(urls).every(Boolean);
}

function release(tag: string, files = artifacts(tag)) {
  const urls = installerUrls(files);
  if (!complete(urls)) throw new Error("Missing installer for " + tag);
  return { tag, urls };
}

export const bundled = release(fallbackTag);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function publishedRelease(input: unknown) {
  if (!isRecord(input)) return null;
  const { tag_name: tag, draft, prerelease, assets } = input;
  if (
    typeof tag !== "string" ||
    !/^v\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/.test(tag) ||
    draft !== false ||
    prerelease !== false ||
    !Array.isArray(assets)
  )
    return null;
  // Never offer a partially uploaded release or follow an arbitrary API-supplied link.
  const allowed = artifacts(tag);
  const uploaded = assets.filter(isRecord);
  if (
    !allowed.every((file) =>
      uploaded.some(
        (asset) =>
          asset.name === file.name &&
          asset.browser_download_url === file.browser_download_url &&
          asset.state === "uploaded" &&
          typeof asset.size === "number" &&
          asset.size > 0,
      ),
    )
  )
    return null;
  return release(tag, allowed);
}
