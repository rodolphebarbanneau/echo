import assert from "node:assert/strict";
import test from "node:test";
import { detectPlatform, installerUrls, primaryInstaller } from "../downloads.ts";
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
  assert.equal(primaryInstaller(urls, { os: "linux", arch: "x64" }), "#download");
  assert.equal(primaryInstaller(urls, { os: "win", arch: "arm64" }), "#download");
  assert.equal(primaryInstaller(urls, { os: "mac", arch: "arm64" }), "#download");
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
    "Linux i686",
    "Android x86_64",
    "",
  ]) {
    assert.equal(primaryInstaller(bundled.urls, detectPlatform({ platform })), "#download");
  }
  assert.match(
    primaryInstaller(bundled.urls, detectPlatform({ platform: "Linux aarch64" })),
    /arm64\.AppImage$/,
  );
});
