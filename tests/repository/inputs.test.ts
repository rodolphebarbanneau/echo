import assert from "node:assert/strict";
import { test } from "node:test";
import * as Path from "node:path";
import * as Fs from "node:fs";
import { generateEchoDesktopArtifactScript } from "../../scripts/desktop/artifact.ts";
import type { OverlayManifest } from "../../scripts/overlay/inventory.ts";
import { resolveEchoStage } from "../../overlay/branding/release.ts";
import { detectPlatform, installerUrls, primaryInstaller } from "../../site/downloads.ts";

test("the Docker context allowlist includes every individually copied overlay file", () => {
  const root = new URL("../../", import.meta.url);
  const manifest: OverlayManifest = JSON.parse(
    Fs.readFileSync(new URL("overlay/manifest.json", root), "utf8"),
  );
  const allowlist = Fs.readFileSync(new URL(".dockerignore", root), "utf8")
    .split(/\r?\n/)
    .filter((rule) => rule.startsWith("!"))
    .map((rule) => rule.slice(1));
  // The Docker build runs the overlay CLI before installing any dependencies.
  const tools = allowlist.filter((file) => file.startsWith("scripts/"));
  assert.ok(tools.includes("scripts/overlay/cli.ts"));
  assert.ok(tools.includes("scripts/desktop/artifact.ts"));
  for (const file of tools) {
    const source = Fs.readFileSync(new URL(file, root), "utf8");
    for (const [, specifier] of source.matchAll(/from "(\.[^"]+\.ts)"/g)) {
      const target = Path.posix.join(Path.posix.dirname(file), specifier!);
      assert.ok(tools.includes(target), "Missing Docker tool dependency: " + target);
    }
  }
  // The server image applies the complete overlay before building the server subset.
  for (const { from } of manifest.copies) {
    if (Fs.statSync(new URL(from, root)).isDirectory()) continue;
    assert.ok(
      allowlist.some((glob) => Path.posix.matchesGlob(from, glob)),
      `Missing Docker input: ${from}`,
    );
  }
});

test("the shell's open-thread family hook follows the pinned native thread route", () => {
  function readHook(file: string) {
    const source = Fs.readFileSync(new URL(file, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
    const hook = source.match(/^export function useOpenThreadFamily\([\s\S]*?^\}/m);
    assert.ok(hook, `Missing useOpenThreadFamily in ${file}`);
    return hook[0];
  }
  assert.equal(
    readHook("../../overlay/web/src/echo/t3.ts"),
    readHook("../../upstream/t3code/apps/web/src/components/ThreadRouteView.tsx"),
  );
});

test("local Windows packaging leaves the running development monitor alone", () => {
  const source = Fs.readFileSync(
    new URL("../../upstream/t3code/scripts/build-desktop-artifact.ts", import.meta.url),
    "utf8",
  );
  const target = '"native/resource-monitor/target"';
  const built = generateEchoDesktopArtifactScript(source);
  assert.ok(built.includes(target));
  assert.equal(
    generateEchoDesktopArtifactScript(source, true),
    built.replace(target, '"native/resource-monitor/target/packaging"'),
  );
});

test("the pinned packager signs Echo independently of optional macOS passkey entitlements", () => {
  const source = Fs.readFileSync(
    new URL("../../upstream/t3code/scripts/build-desktop-artifact.ts", import.meta.url),
    "utf8",
  );
  const built = generateEchoDesktopArtifactScript(source);
  assert.ok(built.includes('const DESKTOP_APP_ID = "com.echo.desktop"'));
  assert.ok(
    built.includes("options.signed && process.env.T3CODE_MACOS_PROVISIONING_PROFILE?.trim()"),
  );
  assert.match(
    built,
    /sign: path\.join\(repoRoot, "scripts\/sign-macos\.ts"\),\s+notarize: true,\s+hardenedRuntime: true,/,
  );
  assert.match(
    built,
    /!macPasskeySigning \? \{\s+entitlements: path\.join\(repoRoot, "apps\/desktop\/resources\/entitlements\.mac\.plist"\)/,
  );
  assert.ok(built.includes("entitlements: macPasskeySigning.entitlementsPath"));
  const base = Fs.readFileSync(
    new URL("../../overlay/desktop/resources/entitlements.mac.plist", import.meta.url),
    "utf8",
  );
  const keys = (plist: string) =>
    [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]!).sort();
  const upstream = source.slice(
    source.indexOf("export function renderMacPasskeyEntitlements("),
    source.indexOf("export function resolveFffNativeDependencies("),
  );
  assert.deepEqual(
    keys(base),
    keys(upstream).filter((key) => key.startsWith("com.apple.security.")),
  );
  assert.ok(keys(base).includes("com.apple.security.device.audio-input"));
  assert.doesNotMatch(
    base,
    /associated-domains|application-identifier|team-identifier|keychain-access-groups|browser\.public-key-credential/,
  );
  assert.ok(built.includes('platform === "mac" && !signed'));
  assert.ok(built.includes("...(signed ? {} : { verifyUpdateCodeSignature: false })"));
});

test("downloads select only the requested platform and architecture", () => {
  const assets = [
    "Echo-1.0-arm64.dmg",
    "Echo-1.0-x64.dmg",
    "Echo-1.0-x64.exe",
    "Echo-arm64.AppImage",
    "Echo-x86_64.AppImage",
    "Echo-1.0-amd64.deb",
  ].map((name) => ({ name, browser_download_url: name }));
  const urls = installerUrls(assets);
  const pick = (platform: string) => primaryInstaller(urls, detectPlatform({ platform }));
  assert.equal(pick("Win32"), null);
  assert.equal(pick("Windows ARM64"), null);
  assert.equal(pick("Win64 x64"), "Echo-1.0-x64.exe");
  assert.equal(pick("Linux x86_64"), "Echo-x86_64.AppImage");
  assert.equal(pick("Linux aarch64"), "Echo-arm64.AppImage");
  assert.equal(urls["linux-x64-deb"], "Echo-1.0-amd64.deb");
  assert.equal(urls["mac-x64-dmg"], "Echo-1.0-x64.dmg");
  assert.equal(pick("MacIntel"), null);
  assert.equal(pick("Linux armv7l"), null);
  assert.equal(pick("Android"), null);
  assert.equal(pick(""), null);
  const armOnly = installerUrls(assets.filter((asset) => asset.name.includes("arm64")));
  assert.equal(primaryInstaller(armOnly, { os: "linux", arch: "x64" }), null);
});

test("Echo controls web and desktop stage identity independently of the server version", () => {
  assert.equal(resolveEchoStage("0.1.0-alpha.5", false), "Alpha");
  assert.equal(resolveEchoStage("0.1.0-nightly.20261212.1", false), "Nightly");
  assert.equal(resolveEchoStage("0.1.0-preview.20261212.2", false), "Nightly");
  assert.equal(resolveEchoStage("0.1.0-nightly.20261212.1", true), "Dev");
  assert.equal(resolveEchoStage("0.1.0", false), "Beta");
});
