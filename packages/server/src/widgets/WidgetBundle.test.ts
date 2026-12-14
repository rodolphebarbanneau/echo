// oxlint-disable effecttsgo/node-builtin-import -- These tests exercise real archive bytes, Git process trees and disposable directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { widgetGitEnvironment } from "./widgetGit.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  WIDGET_IMPORT_BUNDLE_MAX_BYTES,
  WIDGET_LIMITS,
  type WidgetManifest,
  type WidgetSlug,
} from "@echo/contracts";
import {
  MAX_CONCURRENT_GIT_IMPORTS,
  WIDGET_JSON_BUNDLE_FORMAT,
  WidgetImportChangedError,
  assertPreviewedImport,
  createWidgetJsonBundle,
  createWidgetZipBase64,
  gitImportConfigArgs,
  parseGitBlobBatch,
  parseGitTreeListing,
  parseWidgetGitUrl,
  parseWidgetJsonBundle,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
  runBoundedCommand,
  widgetImportContentDigest,
  withGitImportSlot,
} from "./WidgetBundle.ts";

const VALID_MANIFEST: WidgetManifest = {
  schemaVersion: 1,
  id: "deploy-monitor" as WidgetSlug,
  title: "Deploy Monitor",
  description: "Tracks latest deploys",
  icon: "activity",
  sizes: ["s", "l", "xl"],
  defaultSize: "l",
  refreshSeconds: 60,
  capabilities: {
    echoRead: true,
    http: ["https://status.example.com"],
    mcp: [{ server: "github", tool: "list_deployments" }],
    exec: [{ command: "git", args: ["status", "--short"], timeoutMs: 2000, maxOutputBytes: 4096 }],
  },
};

const VALID_FILES: Record<string, string> = {
  "widget.json": JSON.stringify(VALID_MANIFEST, null, 2),
  "index.ts": `
    import { defineWidget, ui } from "@echo/widget-sdk";
    import { formatLabel } from "./lib/format";
    export default defineWidget({
      async read() { return { count: 2 }; },
      render(data) { return ui.stat(String(data.count), formatLabel("Deploys")); },
    });
  `,
  "lib/format.ts": `export function formatLabel(name: string): string { return name.toUpperCase(); }`,
};

function buildRawZipWithEntry(rawEntryName: string, content: string, unixMode = 0o100644): string {
  const nameBuf = Buffer.from(rawEntryName, "utf8");
  const rawBuf = Buffer.from(content, "utf8");
  const compressed = NodeZlib.deflateRawSync(rawBuf);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0x0800, 6);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(0x0314, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0x0800, 8);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(rawBuf.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38);
  centralHeader.writeUInt32LE(0, 42);

  const centralOffset = localHeader.length + nameBuf.length + compressed.length;
  const centralSize = centralHeader.length + nameBuf.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([localHeader, nameBuf, compressed, centralHeader, nameBuf, eocd]).toString(
    "base64",
  );
}

interface RawZipEntry {
  readonly name: string | Buffer;
  readonly data?: string | Buffer;
  /** Size written in the headers, when it should differ from the real one. */
  readonly declaredSize?: number;
}

/** A well-formed archive (real CRC-32 values) of arbitrary names and bytes. */
function buildRawZip(entries: ReadonlyArray<RawZipEntry>): string {
  const local: Array<Buffer> = [];
  const central: Array<Buffer> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const compressed = NodeZlib.deflateRawSync(data);
    const size = entry.declaredSize ?? data.length;
    const crc = NodeZlib.crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(name.length, 26);
    local.push(localHeader, name, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    central.push(centralHeader, name);
    offset += localHeader.length + name.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuf, eocd]).toString("base64");
}

const VALID_ZIP_ENTRIES: ReadonlyArray<RawZipEntry> = Object.entries(VALID_FILES).map(
  ([name, data]) => ({ name, data }),
);

describe("WidgetBundle (.echo-widget.zip & .echo-widget.json)", () => {
  it("validates structured icons before importing a widget", () => {
    const read = (icon: unknown) =>
      parseWidgetZipBase64(
        createWidgetZipBase64({
          ...VALID_FILES,
          "widget.json": JSON.stringify({ ...VALID_MANIFEST, icon }),
        }),
      );
    const emoji = { kind: "emoji", emoji: "\u{1f469}\u200d\u{1f4bb}" };
    expect(read(emoji).manifest.icon).toEqual(emoji);
    expect(() => read({ kind: "monogram", text: "XYZ", color: "blue" })).toThrow(/two characters/);
    expect(() => read({ kind: "lucide", name: "bad name", color: "blue" })).toThrow();
  });

  it("round-trips .echo-widget.zip cleanly with nested helpers and capability warnings", () => {
    const zipBase64 = createWidgetZipBase64(VALID_FILES);
    const preview = parseWidgetZipBase64(zipBase64);
    expect(preview.slug).toBe("deploy-monitor");
    expect(preview.manifest.title).toBe("Deploy Monitor");
    expect(Object.keys(preview.files).sort()).toEqual(["index.ts", "lib/format.ts", "widget.json"]);
    expect(preview.files["lib/format.ts"]).toContain("formatLabel");
    expect(preview.warnings.some((w) => w.includes("HTTP"))).toBe(true);
    expect(preview.warnings.some((w) => w.includes("MCP"))).toBe(true);
    expect(preview.warnings.some((w) => w.includes("exec"))).toBe(true);
  });

  it("round-trips .echo-widget.json portable bundles cleanly", () => {
    const rawJson = createWidgetJsonBundle("deploy-monitor", VALID_FILES);
    const decoded = JSON.parse(rawJson) as {
      format: string;
      slug: string;
      files: Record<string, string>;
    };
    expect(decoded.format).toBe(WIDGET_JSON_BUNDLE_FORMAT);
    expect(decoded.slug).toBe("deploy-monitor");

    const preview = parseWidgetJsonBundle(rawJson);
    expect(preview.slug).toBe("deploy-monitor");
    expect(preview.manifest.defaultSize).toBe("l");
    expect(preview.files).toEqual(VALID_FILES);
    expect(preview.warnings.length).toBe(3);
  });

  it("rejects zip-slip, absolute paths, Windows drive paths, and symlinks in .echo-widget.zip", () => {
    const zipSlip = buildRawZipWithEntry("../outside.txt", "pwned");
    expect(() => parseWidgetZipBase64(zipSlip)).toThrow(/unsafe bundle path/i);

    const absUnix = buildRawZipWithEntry("/etc/passwd", "pwned");
    expect(() => parseWidgetZipBase64(absUnix)).toThrow(/unsafe bundle path/i);

    const absWin = buildRawZipWithEntry("C:/Windows/evil.txt", "pwned");
    expect(() => parseWidgetZipBase64(absWin)).toThrow(/unsafe bundle path/i);

    const symlinkZip = buildRawZipWithEntry("index.ts", "/etc/passwd", 0o120777);
    expect(() => parseWidgetZipBase64(symlinkZip)).toThrow(/symlink/i);
  });

  it("rejects path traversal, absolute paths, and malformed formats in .echo-widget.json", () => {
    const withTraversal = JSON.stringify({
      format: WIDGET_JSON_BUNDLE_FORMAT,
      slug: "deploy-monitor",
      files: {
        ...VALID_FILES,
        "sub/../../escape.ts": "bad",
      },
    });
    expect(() => parseWidgetJsonBundle(withTraversal)).toThrow(/unsafe bundle path/i);

    const withAbsPath = JSON.stringify({
      format: WIDGET_JSON_BUNDLE_FORMAT,
      slug: "deploy-monitor",
      files: {
        ...VALID_FILES,
        "/root/secret.ts": "bad",
      },
    });
    expect(() => parseWidgetJsonBundle(withAbsPath)).toThrow(/unsafe bundle path/i);

    const wrongFormat = JSON.stringify({
      format: "unknown/v99",
      slug: "deploy-monitor",
      files: VALID_FILES,
    });
    expect(() => parseWidgetJsonBundle(wrongFormat)).toThrow(
      /Unsupported widget JSON bundle format/,
    );
  });

  it("rejects ambiguous normalized names and file/directory conflicts in portable bundles", () => {
    for (const extra of [
      { "lib\\format.ts": "duplicate helper" },
      { "INDEX.ts": "case conflict" },
      { lib: "file and directory" },
      { "index.ts/child": "file and directory" },
    ]) {
      const files = { ...VALID_FILES, ...extra };
      expect(() => createWidgetZipBase64(files)).toThrow(/conflicting widget path/i);
      expect(() => createWidgetJsonBundle("deploy-monitor", files)).toThrow(
        /conflicting widget path/i,
      );
      const raw = JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files });
      expect(() => parseWidgetJsonBundle(raw)).toThrow(/conflicting widget path/i);
    }
    expect(() => createWidgetZipBase64({ ".git/config": "x" })).toThrow(/unsafe bundle path/i);
  });

  it("enforces the 50-file and 1 MB limits on both zip and json bundles", () => {
    const tooManyFiles: Record<string, string> = {
      "widget.json": VALID_FILES["widget.json"]!,
      "index.ts": VALID_FILES["index.ts"]!,
    };
    for (let i = 0; i < WIDGET_LIMITS.maxImportFiles; i++) {
      tooManyFiles[`extra/file-${i}.ts`] = `export const n = ${i};`;
    }
    expect(() => createWidgetZipBase64(tooManyFiles)).toThrow(/50-file limit/);
    expect(() => createWidgetJsonBundle("deploy-monitor", tooManyFiles)).toThrow(/50-file limit/);
    expect(() =>
      parseWidgetJsonBundle(
        JSON.stringify({
          format: WIDGET_JSON_BUNDLE_FORMAT,
          slug: "deploy-monitor",
          files: tooManyFiles,
        }),
      ),
    ).toThrow(/50-file limit/);

    const oversizedFiles: Record<string, string> = {
      "widget.json": VALID_FILES["widget.json"]!,
      "index.ts": VALID_FILES["index.ts"]!,
      "huge.txt": "x".repeat(WIDGET_LIMITS.maxImportBytes + 128),
    };
    expect(() => createWidgetZipBase64(oversizedFiles)).toThrow(/1048576-byte limit/);
    expect(() => createWidgetJsonBundle("deploy-monitor", oversizedFiles)).toThrow(
      /1048576-byte limit/,
    );
    expect(() =>
      parseWidgetJsonBundle(
        JSON.stringify({
          format: WIDGET_JSON_BUNDLE_FORMAT,
          slug: "deploy-monitor",
          files: oversizedFiles,
        }),
      ),
    ).toThrow(/1048576-byte limit/);
  });

  it("rejects non-https git URLs, private/loopback SSRF git URLs, and invalid manifests missing defaultSize in sizes", async () => {
    await expect(previewWidgetFromGitUrl("http://github.com/org/repo.git")).rejects.toThrow(
      /Only https:\/\/ Git URLs/,
    );
    await expect(previewWidgetFromGitUrl("file:///tmp/repo")).rejects.toThrow(
      /Only https:\/\/ Git URLs/,
    );
    await expect(previewWidgetFromGitUrl("https://127.0.0.1/org/repo.git")).rejects.toThrow(
      /SSRF protection blocked/i,
    );
    await expect(
      previewWidgetFromGitUrl("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow(/SSRF protection blocked/i);
    await expect(previewWidgetFromGitUrl("https://localhost/org/repo.git")).rejects.toThrow(
      /SSRF protection blocked/i,
    );

    const badDefaultSize = JSON.stringify({
      format: WIDGET_JSON_BUNDLE_FORMAT,
      slug: "deploy-monitor",
      files: {
        "widget.json": JSON.stringify({ ...VALID_MANIFEST, sizes: ["s"], defaultSize: "xl" }),
        "index.ts": VALID_FILES["index.ts"]!,
      },
    });
    expect(() => parseWidgetJsonBundle(badDefaultSize)).toThrow(/defaultSize/);
  });

  it("verifies zip CRC-32 checksums, central directory bounds, JSON slug consistency, and built-in slug rejection", () => {
    // 1. Corrupt CRC-32 inside valid zip central directory
    const validZipBuf = Buffer.from(createWidgetZipBase64(VALID_FILES), "base64");
    const cdOffset = validZipBuf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdOffset).toBeGreaterThan(0);
    const corruptedCrcBuf = Buffer.from(validZipBuf);
    corruptedCrcBuf.writeUInt32LE(0xdeadbeef, cdOffset + 16);
    expect(() => parseWidgetZipBase64(corruptedCrcBuf.toString("base64"))).toThrow(
      /CRC-32 mismatch/i,
    );

    // 2. Corrupt central directory offset beyond buffer bounds
    const eocdOffset = validZipBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const corruptedBoundsBuf = Buffer.from(validZipBuf);
    corruptedBoundsBuf.writeUInt32LE(validZipBuf.length + 500, eocdOffset + 16);
    expect(() => parseWidgetZipBase64(corruptedBoundsBuf.toString("base64"))).toThrow(
      /central directory bounds/i,
    );

    // 3. JSON bundle where envelope slug mismatches widget.json manifest.id
    const mismatchedSlug = JSON.stringify({
      format: WIDGET_JSON_BUNDLE_FORMAT,
      slug: "other-slug",
      files: VALID_FILES,
    });
    expect(() => parseWidgetJsonBundle(mismatchedSlug)).toThrow(/does not match widget\.json id/i);

    // 4. Reject importing a widget claiming a built-in widget slug ("brief")
    const builtinSpoof = JSON.stringify({
      format: WIDGET_JSON_BUNDLE_FORMAT,
      slug: "brief",
      files: {
        "widget.json": JSON.stringify({ ...VALID_MANIFEST, id: "brief" }),
        "index.ts": VALID_FILES["index.ts"]!,
      },
    });
    expect(() => parseWidgetJsonBundle(builtinSpoof)).toThrow(
      /Built-in widget slug "brief" is reserved/i,
    );
  });
});

describe("Widget Git import isolation and preview binding", () => {
  const OBJECT_A = "a".repeat(40);
  const OBJECT_B = "b".repeat(40);
  const treeLine = (mode: string, type: string, objectId: string, size: string, path: string) =>
    `${mode} ${type} ${objectId} ${size.padStart(7)}\t${path}\0`;

  it("accepts only plain https Git URLs", () => {
    expect(parseWidgetGitUrl("  https://git.example/org/widget.git  ").toString()).toBe(
      "https://git.example/org/widget.git",
    );
    expect(parseWidgetGitUrl("https://git.example:8443/org/widget").port).toBe("8443");
    for (const [url, reason] of [
      ["https://user:token@git.example/org/widget.git", /must not contain credentials/],
      ["https://token@git.example/org/widget.git", /must not contain credentials/],
      ["https://git.example/org/widget.git?ref=main", /query string or fragment/],
      ["https://git.example/org/widget.git#main", /query string or fragment/],
      ["https://git.example/org/widget%0Ahost=other.example", /Invalid Git URL/],
      ["https://git.example/org/wid get.git", /Invalid Git URL/],
      ["ssh://git@git.example/org/widget.git", /Only https:\/\/ Git URLs/],
      ["git://git.example/org/widget.git", /Only https:\/\/ Git URLs/],
      ["ext::sh -c 'true'", /Invalid Git URL/],
      ["git@git.example:org/widget.git", /Invalid Git URL/],
      [`https://git.example/${"a".repeat(3_000)}`, /Invalid Git URL/],
      ["", /Invalid Git URL/],
    ] as const) {
      expect(() => parseWidgetGitUrl(url), url).toThrow(reason);
    }
  });

  it("gives Git an empty home and none of the host's credentials, proxies or Git overrides", () => {
    const env = widgetGitEnvironment("/isolated/home", {
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      HOME: "/home/someone",
      USERPROFILE: "C:\\Users\\someone",
      XDG_CONFIG_HOME: "/home/someone/.config",
      GH_TOKEN: "not-for-git",
      GITHUB_TOKEN: "not-for-git",
      GIT_ASKPASS: "/usr/local/bin/askpass",
      SSH_ASKPASS: "/usr/local/bin/ssh-askpass",
      SSH_AUTH_SOCK: "/run/agent.sock",
      GIT_SSH_COMMAND: "ssh -i /home/someone/.ssh/id",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "url.ssh://git@internal/.insteadOf",
      GIT_CONFIG_VALUE_0: "https://git.example/",
      GIT_CONFIG_PARAMETERS: "'credential.helper=store'",
      GIT_SSL_NO_VERIFY: "1",
      GIT_PROXY_COMMAND: "/usr/local/bin/proxy",
      GIT_DIR: "/home/someone/project/.git",
      GIT_EXEC_PATH: "/home/someone/git-core",
      HTTPS_PROXY: "http://proxy.internal:3128",
      https_proxy: "http://proxy.internal:3128",
      ALL_PROXY: "socks5://proxy.internal:1080",
      NODE_OPTIONS: "--require /home/someone/hook.js",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.SystemRoot).toBe("C:\\Windows");
    for (const key of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "APPDATA", "TMP", "TEMP"]) {
      expect(env[key], key).toBe("/isolated/home");
    }
    expect(env).toMatchObject({
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      SSH_ASKPASS: "",
      GCM_INTERACTIVE: "never",
      GIT_ALLOW_PROTOCOL: "https",
    });
    expect(env.GIT_CONFIG_GLOBAL).toBe(env.GIT_CONFIG_SYSTEM);
    expect(env.GIT_CONFIG_GLOBAL?.replaceAll("\\", "/")).toBe("/isolated/home/gitconfig");
    for (const key of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "SSH_AUTH_SOCK",
      "GIT_SSH_COMMAND",
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_KEY_0",
      "GIT_CONFIG_VALUE_0",
      "GIT_CONFIG_PARAMETERS",
      "GIT_SSL_NO_VERIFY",
      "GIT_PROXY_COMMAND",
      "GIT_DIR",
      "GIT_EXEC_PATH",
      "HTTPS_PROXY",
      "https_proxy",
      "ALL_PROXY",
      "NODE_OPTIONS",
    ]) {
      expect(env[key], key).toBeUndefined();
    }
  });

  it("locks Git to the checked https endpoint without redirects, helpers or prompts", () => {
    const args = gitImportConfigArgs({
      pin: {
        host: "git.example",
        port: 443,
        addresses: [
          { address: "93.184.216.34", family: 4 },
          { address: "2606:4700:4700::1111", family: 6 },
        ],
      },
      hooksDir: "/isolated/hooks",
      tls: [["http.sslCAInfo", "/etc/ssl/certs/ca.crt"]],
    });
    const settings = new Map<string, string>();
    for (let i = 0; i < args.length; i += 2) {
      expect(args[i]).toBe("-c");
      const setting = args[i + 1]!;
      settings.set(setting.slice(0, setting.indexOf("=")), setting.slice(setting.indexOf("=") + 1));
    }
    expect(Object.fromEntries(settings)).toMatchObject({
      "protocol.allow": "never",
      "protocol.https.allow": "always",
      "http.followRedirects": "false",
      "http.sslVerify": "true",
      "http.proxy": "",
      "http.extraHeader": "",
      "credential.helper": "",
      "core.askPass": "",
      "core.hooksPath": "/isolated/hooks",
      "core.symlinks": "false",
      "fetch.recurseSubmodules": "false",
      "http.sslCAInfo": "/etc/ssl/certs/ca.crt",
      "http.curloptResolve": "git.example:443:93.184.216.34,[2606:4700:4700::1111]",
    });
    // Only https is ever enabled, and certificate checks are never switched off.
    expect([...settings.keys()].filter((key) => /^protocol\..+\.allow$/u.test(key))).toEqual([
      "protocol.https.allow",
    ]);
    expect(args.join(" ")).not.toMatch(/sslVerify=false/i);

    const unpinned = gitImportConfigArgs({ pin: null, hooksDir: "/isolated/hooks" });
    expect(unpinned.some((arg) => arg.startsWith("http.curloptResolve="))).toBe(false);
    expect(unpinned).toContain("protocol.allow=never");
  });

  it("validates the repository tree before reading any file", () => {
    const listing =
      treeLine("100644", "blob", OBJECT_A, "12", "widget.json") +
      treeLine("100755", "blob", OBJECT_B, "0", "lib/run me.ts");
    expect(parseGitTreeListing(listing)).toEqual([
      { path: "widget.json", objectId: OBJECT_A, size: 12 },
      { path: "lib/run me.ts", objectId: OBJECT_B, size: 0 },
    ]);
    expect(parseGitTreeListing("")).toEqual([]);

    const rejects = (tree: string, reason: RegExp) =>
      expect(() => parseGitTreeListing(tree)).toThrow(reason);
    rejects(
      treeLine("120000", "blob", OBJECT_A, "11", "index.ts"),
      /contains a symlink \(index\.ts\)/,
    );
    rejects(
      treeLine("160000", "commit", OBJECT_A, "-", "vendor/lib"),
      /contains a submodule \(vendor\/lib\)/,
    );
    rejects(treeLine("040000", "tree", OBJECT_A, "-", "lib"), /unsupported entry/);
    rejects(treeLine("100644", "blob", OBJECT_A, "4", "../outside.ts"), /unsafe bundle path/i);
    rejects(treeLine("100644", "blob", OBJECT_A, "4", ".git/config"), /unsafe bundle path/i);
    rejects(treeLine("100644", "blob", OBJECT_A, "4", "C:/Windows/x.ts"), /unsafe bundle path/i);
    rejects(
      treeLine("100644", "blob", OBJECT_A, "4", "Index.ts") +
        treeLine("100644", "blob", OBJECT_B, "4", "index.ts"),
      /conflicting widget path/i,
    );
    rejects(
      treeLine("100644", "blob", OBJECT_A, String(WIDGET_LIMITS.maxImportBytes + 1), "huge.bin"),
      /1048576-byte limit/,
    );
    rejects(
      Array.from({ length: WIDGET_LIMITS.maxImportFiles + 1 }, (_, i) =>
        treeLine("100644", "blob", OBJECT_A, "1", `file-${i}.ts`),
      ).join(""),
      /50-file limit/,
    );
    rejects("not a tree listing\0", /unreadable file listing/);
  });

  it("reads file contents only when every blob matches the validated tree", () => {
    const entries = [
      { path: "widget.json", objectId: OBJECT_A, size: 2 },
      { path: "index.ts", objectId: OBJECT_B, size: 7 },
      { path: "empty.ts", objectId: OBJECT_A, size: 0 },
    ];
    const batch = (...parts: Array<string>) => Buffer.from(parts.join(""), "utf8");
    const good = batch(
      `${OBJECT_A} blob 2\n{}\n`,
      `${OBJECT_B} blob 7\nline\n2\n\n`,
      `${OBJECT_A} blob 0\n\n`,
    );
    expect(parseGitBlobBatch(good, entries)).toEqual({
      "widget.json": "{}",
      "index.ts": "line\n2\n",
      "empty.ts": "",
    });

    const first = entries.slice(0, 1);
    expect(() => parseGitBlobBatch(batch(`${OBJECT_A} missing\n`), first)).toThrow(
      /unexpected content/,
    );
    expect(() => parseGitBlobBatch(batch(`${OBJECT_A} blob 3\n{}x\n`), first)).toThrow(
      /unexpected content/,
    );
    expect(() => parseGitBlobBatch(batch(`${OBJECT_A} tree 2\n{}\n`), first)).toThrow(
      /unexpected content/,
    );
    expect(() => parseGitBlobBatch(batch(`${OBJECT_A} blob 2\n{`), first)).toThrow(
      /truncated content/,
    );
    expect(() => parseGitBlobBatch(batch(`${OBJECT_A} blob 2\n{}\nextra`), first)).toThrow(
      /extra content/,
    );
    expect(() => parseGitBlobBatch(batch(""), first)).toThrow(/missing content/);
  });

  it.each([
    "aux.ts",
    "CoM1.md",
    "LPT².log",
    "bad?.ts",
    "nested/a|b",
    "invalid\u0001.ts",
    "x".repeat(181),
  ])("refuses nonportable paths before writing %s", (path) => {
    const files = { ...VALID_FILES, [path]: "source" };
    expect(() =>
      parseWidgetJsonBundle(JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files })),
    ).toThrow(/unsafe bundle path/);
    expect(() =>
      parseGitTreeListing("100644 blob " + OBJECT_A + "       6\t" + path + "\0"),
    ).toThrow(/unsafe bundle path/);
  });

  it("rejects malformed text before computing a digest and bounds the encoded archive", () => {
    const files = { ...VALID_FILES, "index.ts": "\udc00" };
    expect(() =>
      parseWidgetJsonBundle(JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files })),
    ).toThrow(/UTF-8/);
    const entries = parseGitTreeListing("100644 blob " + OBJECT_A + "       1\tindex.ts\0");
    const bytes = Buffer.concat([Buffer.from(OBJECT_A + " blob 1\n"), Buffer.from([255, 10])]);
    expect(() => parseGitBlobBatch(bytes, entries)).toThrow(/UTF-8/);
    expect(() => parseWidgetZipBase64("A".repeat(6 * 1024 * 1024))).toThrow(
      /4194304-byte limit for an encoded archive/,
    );
  });

  it("refuses ZIP names and contents that are not exact UTF-8", () => {
    // The helper itself produces an importable archive.
    expect(parseWidgetZipBase64(buildRawZip(VALID_ZIP_ENTRIES)).files).toEqual(VALID_FILES);

    // Overlong, truncated, CESU-8 surrogate and Latin-1 bytes: all would decode to U+FFFD.
    for (const bad of [[0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xff], [0xe9]]) {
      const bytes = Buffer.from(bad);
      expect(() =>
        parseWidgetZipBase64(
          buildRawZip([
            ...VALID_ZIP_ENTRIES,
            { name: "lib/data.ts", data: Buffer.concat([Buffer.from("// "), bytes]) },
          ]),
        ),
      ).toThrow(/must be valid UTF-8/);
      expect(() =>
        parseWidgetZipBase64(
          buildRawZip([
            ...VALID_ZIP_ENTRIES,
            { name: Buffer.concat([Buffer.from("lib/"), bytes, Buffer.from(".ts")]), data: "x" },
          ]),
        ),
      ).toThrow(/must be valid UTF-8/);
    }

    // Valid text survives byte for byte, including a BOM, CRLF and astral characters.
    const exact = "\uFEFFline one\r\nline two \u{1F600} \u00e9\n";
    const preview = parseWidgetZipBase64(
      buildRawZip([...VALID_ZIP_ENTRIES, { name: "lib/exact.ts", data: exact }]),
    );
    expect(preview.files["lib/exact.ts"]).toBe(exact);
    expect(parseWidgetZipBase64(createWidgetZipBase64(preview.files)).files).toEqual(preview.files);
  });

  it("refuses to export text that cannot be written as UTF-8", () => {
    const files = { ...VALID_FILES, "lib/broken.ts": "const s = '\ud83d';" };
    expect(() => createWidgetZipBase64(files)).toThrow(/expected valid UTF-8 text/);
    expect(() => createWidgetJsonBundle("deploy-monitor", files)).toThrow(
      /expected valid UTF-8 text/,
    );
  });

  it("bounds the encoded ZIP before decoding it and names the limit that was hit", () => {
    const maxChars = 4 * Math.ceil(WIDGET_IMPORT_BUNDLE_MAX_BYTES / 3);
    expect(() => parseWidgetZipBase64("A".repeat(maxChars + 4))).toThrow(
      new RegExp(`${WIDGET_IMPORT_BUNDLE_MAX_BYTES}-byte limit for an encoded archive`),
    );
    // Rounding up to whole base64 groups admits two bytes too many: the decoded size is checked too.
    expect(() => parseWidgetZipBase64("A".repeat(maxChars))).toThrow(
      /limit for an encoded archive/,
    );
    // At the limit the size check passes and the content is judged instead.
    expect(() =>
      parseWidgetZipBase64("A".repeat(4 * Math.floor(WIDGET_IMPORT_BUNDLE_MAX_BYTES / 3))),
    ).toThrow(/missing central directory/);
    for (const notBase64 of [
      "broken!",
      "AAAA AAAA",
      "AAAA\nAAAA",
      "AA==AA",
      "",
      "\u00e9\u00e9\u00e9\u00e9",
    ]) {
      expect(() => parseWidgetZipBase64(notBase64), notBase64).toThrow(/not base64/);
    }
    expect(() => parseWidgetZipBase64(42 as unknown as string)).toThrow(/expected text/);
    expect(() => parseWidgetJsonBundle(42 as unknown as string)).toThrow(/expected text/);
    expect(() => parseWidgetJsonBundle(" ".repeat(WIDGET_IMPORT_BUNDLE_MAX_BYTES + 1))).toThrow(
      new RegExp(`${WIDGET_IMPORT_BUNDLE_MAX_BYTES}-byte limit`),
    );
  });

  it("reports the file and size limits of a ZIP, not incidental ones", () => {
    // Directory entries are not files: 50 files stay importable next to them.
    const fillers: Array<RawZipEntry> = [];
    for (let i = 0; fillers.length + VALID_ZIP_ENTRIES.length < WIDGET_LIMITS.maxImportFiles; i++) {
      fillers.push({ name: `extra/file-${i}.ts`, data: `export const n = ${i};` });
    }
    const directories: Array<RawZipEntry> = [{ name: "lib/" }, { name: "extra/" }, { name: "a/" }];
    const full = parseWidgetZipBase64(
      buildRawZip([...directories, ...VALID_ZIP_ENTRIES, ...fillers]),
    );
    expect(Object.keys(full.files)).toHaveLength(WIDGET_LIMITS.maxImportFiles);

    expect(() =>
      parseWidgetZipBase64(
        buildRawZip([...VALID_ZIP_ENTRIES, ...fillers, { name: "one-more.ts", data: "x" }]),
      ),
    ).toThrow(/exceeds the 50-file limit/);
    expect(() =>
      parseWidgetZipBase64(
        buildRawZip(
          Array.from({ length: WIDGET_LIMITS.maxImportFiles * 4 + 1 }, (_, i) => ({
            name: `dir-${i}/`,
          })),
        ),
      ),
    ).toThrow(/lists 201 entries, exceeding the 200-entry limit/);

    // A small declared size cannot hide a large file, and the error names the import limit.
    const bomb = buildRawZip([
      ...VALID_ZIP_ENTRIES,
      {
        name: "bomb.txt",
        data: Buffer.alloc(WIDGET_LIMITS.maxImportBytes + 1, 0x61),
        declaredSize: 8,
      },
    ]);
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(() => parseWidgetZipBase64(bomb)).toThrow(
      /uncompressed size exceeds the 1048576-byte limit/,
    );
    expect(() =>
      parseWidgetZipBase64(
        buildRawZip([...VALID_ZIP_ENTRIES, { name: "short.txt", data: "abc", declaredSize: 2 }]),
      ),
    ).toThrow(/size mismatch for short\.txt: declared 2, actual 3/);

    const corrupted = Buffer.from(
      buildRawZip([{ name: "index.ts", data: Buffer.alloc(4_096, 0x61) }]),
      "base64",
    );
    corrupted.fill(0xff, 30 + "index.ts".length, 30 + "index.ts".length + 4);
    expect(() => parseWidgetZipBase64(corrupted.toString("base64"))).toThrow(
      /Corrupted compressed data for index\.ts/,
    );
  });

  it("refuses names that only some systems can store or tell apart", () => {
    const importing = (extra: Record<string, string>) => () =>
      parseWidgetJsonBundle(
        JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files: { ...VALID_FILES, ...extra } }),
      );
    for (const name of [
      "NUL",
      "nul.txt",
      "lib/con .ts",
      "com0.tar.gz",
      "CONOUT$",
      "lib/prn/helper.ts",
      "GIT~1/config",
      " leading.ts",
      "lib/\ttab.ts",
      "zero\u200bwidth.ts",
      "bidi\u202eoverride.ts",
      "line\u2028break.ts",
      "private\ue000use.ts",
      "new\nline.ts",
      'quote".ts',
      "less<than.ts",
      "star*.ts",
      "lone\ud800surrogate.ts",
      `${"d".repeat(60)}/${"e".repeat(60)}/${"f".repeat(60)}.ts`,
      "\u00e9".repeat(91),
    ]) {
      expect(importing({ [name]: "x" }), JSON.stringify(name)).toThrow(/unsafe bundle path/i);
    }
    for (const [a, b] of [
      ["Stra\u00dfe.ts", "STRASSE.ts"],
      ["caf\u00e9.ts", "cafe\u0301.ts"],
      ["\u0130.ts", "i\u0307.ts"],
      ["lib/extra.ts", "LIB/other.ts"],
      ["data/a.ts", "Data/nested/b.ts"],
    ] as const) {
      expect(importing({ [a]: "x", [b]: "y" }), `${a} / ${b}`).toThrow(/conflicting widget path/i);
    }
    // Ordinary names stay importable, non-ASCII ones included.
    const kept = {
      "lib/console.ts": "1",
      "lib/aux-helpers.ts": "2",
      "com.ts": "3",
      "docs/R\u00e9sum\u00e9 notes.md": "4",
      "\u65e5\u672c\u8a9e/\u30d5\u30a1\u30a4\u30eb.ts": "5",
      ".gitignore": "6",
      "lib/a.b.c.ts": "7",
      "lib/format.test.ts": "8",
      ["p".repeat(180)]: "9",
    };
    expect(Object.keys(importing(kept)().files).sort()).toEqual(
      Object.keys({ ...VALID_FILES, ...kept }).sort(),
    );
  });

  it("refuses a widget id that Windows cannot use as a directory name", () => {
    for (const id of ["aux", "con", "nul", "prn", "com1", "lpt9"]) {
      const files = {
        ...VALID_FILES,
        "widget.json": JSON.stringify({ ...VALID_MANIFEST, id }),
      };
      expect(
        () => parseWidgetJsonBundle(JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files })),
        id,
      ).toThrow(/reserved name on Windows/);
    }
    const files = { ...VALID_FILES, "widget.json": "{ not json" };
    expect(() =>
      parseWidgetJsonBundle(JSON.stringify({ format: WIDGET_JSON_BUNDLE_FORMAT, files })),
    ).toThrow(/Invalid widget\.json: not valid JSON/);
  });

  it("binds an import to the exact content that was previewed", () => {
    const fromJson = parseWidgetJsonBundle(createWidgetJsonBundle("deploy-monitor", VALID_FILES));
    const fromZip = parseWidgetZipBase64(createWidgetZipBase64(VALID_FILES));
    expect(fromJson.contentDigest).toMatch(/^[a-f0-9]{64}$/);
    // The digest describes the files, not the container they arrived in.
    expect(fromZip.contentDigest).toBe(fromJson.contentDigest);
    expect(widgetImportContentDigest({ b: "2", a: "1" })).toBe(
      widgetImportContentDigest({ a: "1", b: "2" }),
    );
    expect(() => assertPreviewedImport(fromZip, fromJson.contentDigest)).not.toThrow();

    const changed = (files: Record<string, string>) =>
      parseWidgetJsonBundle(createWidgetJsonBundle("deploy-monitor", files));
    const variants = [
      // Same manifest, different code: what a repository that changes after the preview looks like.
      changed({ ...VALID_FILES, "index.ts": `${VALID_FILES["index.ts"]}\n// changed` }),
      changed({ ...VALID_FILES, "lib/extra.ts": "export const added = true;" }),
      changed({
        ...VALID_FILES,
        "widget.json": JSON.stringify(
          { ...VALID_MANIFEST, capabilities: { echoRead: true } },
          null,
          2,
        ),
      }),
      changed({ ...VALID_FILES, "lib/format.ts": `${VALID_FILES["lib/format.ts"]} ` }),
    ];
    for (const variant of variants) {
      expect(variant.contentDigest).not.toBe(fromJson.contentDigest);
      expect(() => assertPreviewedImport(variant, fromJson.contentDigest)).toThrow(
        WidgetImportChangedError,
      );
      expect(() => assertPreviewedImport(variant, fromJson.contentDigest)).toThrow(
        /changed after it was previewed/,
      );
    }

    // An import without the digest of a preview is not accepted.
    for (const missing of [
      undefined,
      null,
      "",
      "latest",
      42,
      fromJson.contentDigest.toUpperCase(),
    ]) {
      expect(() => assertPreviewedImport(fromJson, missing)).toThrow(
        /Preview the widget before importing/,
      );
    }
  });

  it("rejects unsafe Git URLs before any network or Git activity", async () => {
    await expect(
      previewWidgetFromGitUrl("https://user:token@127.0.0.1/org/repo.git"),
    ).rejects.toThrow(/must not contain credentials/);
    await expect(previewWidgetFromGitUrl("https://[::1]/org/repo.git")).rejects.toThrow(
      /SSRF protection blocked/i,
    );
    await expect(previewWidgetFromGitUrl("https://10.1.2.3:8443/org/repo.git")).rejects.toThrow(
      /SSRF protection blocked/i,
    );
    await expect(previewWidgetFromGitUrl("https://widgets.localhost/org/repo.git")).rejects.toThrow(
      /SSRF protection blocked/i,
    );
  });
});

describe("Widget Git import process and concurrency limits", () => {
  const isAlive = (pid: number) => {
    // Killing the whole group can orphan a helper. In a container without a
    // reaping init, signal 0 still finds its PID long after it stopped executing.
    if (process.platform === "linux") {
      try {
        const status = NodeFS.readFileSync(`/proc/${pid}/status`, "utf8");
        if (/^State:\s+Z\b/mu.test(status)) return false;
      } catch {
        // The PID may have disappeared or procfs may be unavailable. Probe below.
      }
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return false;
      if (code === "EPERM") return true;
      throw error;
    }
  };
  const workDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-bounded-"));
  const removeDir = (dir: string) =>
    NodeFS.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const env = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && /^(?:PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(entry[0]),
      ),
    );
  /** A command that starts a helper, records both process ids, then never finishes. */
  const HANGING_WITH_HELPER = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "inherit",
    });
    fs.writeFileSync(process.argv[1], JSON.stringify({ command: process.pid, helper: helper.pid }));
    setInterval(() => {}, 1000);
  `;

  it("kills a command and the helpers it started when the time limit is reached", async () => {
    const dir = workDir();
    try {
      expect(isAlive(process.pid)).toBe(true);
      const pidFile = NodePath.join(dir, "pids.json");
      const startedAt = performance.now();
      await expect(
        runBoundedCommand(process.execPath, ["-e", HANGING_WITH_HELPER, pidFile], {
          env: env(),
          cwd: dir,
          timeoutMs: 4_000,
          maxOutputBytes: 1_024,
        }),
      ).rejects.toThrow(/did not finish within 4 seconds/);
      // Settled soon after the limit, not after the helper's own lifetime.
      expect(performance.now() - startedAt).toBeLessThan(12_000);
      const pids = JSON.parse(NodeFS.readFileSync(pidFile, "utf8")) as {
        command: number;
        helper: number;
      };
      await expect
        .poll(() => [isAlive(pids.command), isAlive(pids.helper)])
        .toEqual([false, false]);
    } finally {
      await removeDir(dir);
    }
  });

  it("stops a command that outgrows its output or download limit, with the limit in the error", async () => {
    const dir = workDir();
    try {
      const flood = `setInterval(() => process.stdout.write("x".repeat(4096)), 5);`;
      await expect(
        runBoundedCommand(process.execPath, ["-e", flood], {
          env: env(),
          cwd: dir,
          timeoutMs: 15_000,
          maxOutputBytes: 16_384,
        }),
      ).rejects.toThrow(/more than the 16384 bytes expected/);

      const download = NodePath.join(dir, "download");
      NodeFS.mkdirSync(download);
      const pidFile = NodePath.join(dir, "pid");
      const fill = `
        const fs = require("node:fs");
        fs.writeFileSync(process.argv[2], String(process.pid));
        fs.writeFileSync(require("node:path").join(process.argv[1], "pack"), Buffer.alloc(65536));
        setInterval(() => {}, 1000);
      `;
      await expect(
        runBoundedCommand(process.execPath, ["-e", fill, download, pidFile], {
          env: env(),
          cwd: dir,
          timeoutMs: 15_000,
          maxOutputBytes: 1_024,
          watch: { dir: download, maxBytes: 32_768 },
        }),
      ).rejects.toThrow(/exceeds the 32768-byte transfer limit/);
      const pid = Number(NodeFS.readFileSync(pidFile, "utf8"));
      await expect.poll(() => isAlive(pid)).toBe(false);
    } finally {
      await removeDir(dir);
    }
  });

  it("returns the output of a command that finishes, and reports one that fails or cannot start", async () => {
    const dir = workDir();
    try {
      const options = { env: env(), cwd: dir, timeoutMs: 15_000, maxOutputBytes: 1_024 };
      const echo = `process.stdin.on("data", (chunk) => process.stdout.write(chunk));`;
      const output = await runBoundedCommand(process.execPath, ["-e", echo], {
        ...options,
        input: "from stdin",
      });
      expect(output.toString("utf8")).toBe("from stdin");
      await expect(
        runBoundedCommand(process.execPath, ["-e", "process.exit(3)"], options),
      ).rejects.toThrow(/could not read this widget repository/);
      await expect(
        runBoundedCommand(NodePath.join(dir, "no-such-command"), [], options),
      ).rejects.toThrow(/could not be started/);
    } finally {
      await removeDir(dir);
    }
  });

  it("refuses Git imports beyond the concurrency cap and frees a slot when one settles", async () => {
    const release: Array<() => void> = [];
    const hold = () =>
      withGitImportSlot(
        () => new Promise<string>((resolve) => release.push(() => resolve("done"))),
      );
    const running = Array.from({ length: MAX_CONCURRENT_GIT_IMPORTS }, hold);
    try {
      let started = false;
      await expect(
        withGitImportSlot(async () => {
          started = true;
        }),
      ).rejects.toThrow(/2 widget imports from Git are already in progress/);
      expect(started).toBe(false);
      // The cap applies to a real preview as well, before any network or Git activity.
      await expect(previewWidgetFromGitUrl("https://git.example/org/widget.git")).rejects.toThrow(
        /already in progress/,
      );
      // An address that is refused anyway does not need a slot to say so.
      await expect(previewWidgetFromGitUrl("ssh://git.example/org/widget.git")).rejects.toThrow(
        /Only https:\/\/ Git URLs/,
      );

      release.shift()!();
      await expect(running[0]).resolves.toBe("done");
      await expect(withGitImportSlot(async () => "next")).resolves.toBe("next");
      // A failed import frees its slot too.
      await expect(
        withGitImportSlot(async () => {
          throw new Error("failed");
        }),
      ).rejects.toThrow("failed");
      await expect(withGitImportSlot(async () => "after failure")).resolves.toBe("after failure");
    } finally {
      for (const free of release) free();
      await Promise.all(running);
    }
  });
});
