import assert from "node:assert/strict";
import test from "node:test";
import { detectPlatform, installerUrls, primaryInstaller, resolvePlatform } from "../downloads.ts";
import { artifacts, bundled, publishedRelease } from "../lib/releases.ts";

const tag = "v0.1.0-beta.1";
const release = {
  tag_name: tag,
  prerelease: false,
  draft: false,
  assets: artifacts(tag).map((file) => ({ ...file, state: "uploaded", size: 100 })),
};

test("only complete, published releases in Echo's public channel replace the offline links", () => {
  assert.equal(publishedRelease(release)?.tag, tag);
  for (const changes of [
    { draft: true },
    { prerelease: true },
    { tag_name: "nightly" },
    { assets: release.assets.slice(0, -1) },
    {
      assets: release.assets.map((file) => ({
        ...file,
        browser_download_url: "https://example.com/file",
      })),
    },
    { assets: release.assets.map((file) => ({ ...file, size: 0 })) },
    { assets: [null, ...release.assets.slice(1)] },
  ]) {
    assert.equal(publishedRelease({ ...release, ...changes }), null);
  }
  assert.equal(publishedRelease(null), null);
  assert.ok(Object.values(bundled.urls).every(Boolean));
});

test("a missing installer never falls back to another platform or architecture", () => {
  const urls = installerUrls(artifacts(tag).filter((file) => file.name.endsWith("arm64.AppImage")));
  assert.equal(primaryInstaller(urls, { os: "linux", arch: "x64" }), null);
  assert.equal(primaryInstaller(urls, { os: "win", arch: "arm64" }), null);
  assert.equal(primaryInstaller(urls, { os: "mac", arch: "arm64" }), null);
  assert.equal(
    primaryInstaller(urls, { os: "linux", arch: "arm64" }),
    urls["linux-arm64-appimage"],
  );
});

test("unknown and emulated architectures have a manual choice", () => {
  for (const platform of [
    "MacIntel",
    "Win32",
    "Windows ARM64",
    "Windows NT 10.0; Win64; ARM",
    "Linux i686",
    "Android x86_64",
    "",
  ]) {
    assert.equal(primaryInstaller(bundled.urls, detectPlatform({ platform })), null);
  }
  assert.equal(
    primaryInstaller(bundled.urls, detectPlatform({ platform: "Linux aarch64" })),
    bundled.urls["linux-arm64-appimage"],
  );
});

test("the primary download follows the reported processor even behind a reduced user agent", async () => {
  for (const [platform, architecture, expected] of [
    ["MacIntel", "arm", bundled.urls["mac-arm64-dmg"]],
    ["MacIntel", "x86", bundled.urls["mac-x64-dmg"]],
    ["MacIntel", "arm64", bundled.urls["mac-arm64-dmg"]],
    ["Linux x86_64", "x86_64", bundled.urls["linux-x64-appimage"]],
    ["Windows NT 10.0; Win64; x64", "arm", null],
    ["Windows NT 10.0; Win64; x64", "x86", bundled.urls["win-x64-exe"]],
    ["Linux x86_64", "arm", bundled.urls["linux-arm64-appimage"]],
    ["Linux x86_64", "x86", bundled.urls["linux-x64-appimage"]],
    ["Linux x86_64", "riscv", null],
  ] as const) {
    const detected = await resolvePlatform({
      platform,
      userAgentData: {
        getHighEntropyValues: async () => ({ architecture, bitness: "64" }),
      },
    });
    assert.equal(primaryInstaller(bundled.urls, detected), expected, platform + " " + architecture);
  }
});

test("blocked, incomplete and 32-bit hints keep the manual choice", async () => {
  for (const getHighEntropyValues of [
    async () => ({}),
    async () => ({ architecture: "x86", bitness: "32" }),
    async () => ({ architecture: "arm" }),
    async () => {
      throw new Error("Client hints are disabled");
    },
  ]) {
    const platform = await resolvePlatform({
      userAgent: "Windows NT 10.0; Win64; x64",
      userAgentData: { getHighEntropyValues },
    });
    assert.equal(primaryInstaller(bundled.urls, platform), null);
  }
});

test("iPads and phones never receive desktop downloads or processor queries", async () => {
  let queried = false;
  for (const device of [
    { platform: "MacIntel", maxTouchPoints: 5 },
    { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel)" },
    { platform: "Linux x86_64", mobile: true },
  ]) {
    const platform = await resolvePlatform({
      ...device,
      userAgentData: {
        mobile: device.mobile ?? false,
        getHighEntropyValues: async () => {
          queried = true;
          return { architecture: "arm", bitness: "64" };
        },
      },
    });
    assert.equal(primaryInstaller(bundled.urls, platform), null);
  }
  assert.equal(queried, false);
});
