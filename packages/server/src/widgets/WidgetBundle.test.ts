import * as NodeZlib from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { WIDGET_LIMITS, type WidgetManifest, type WidgetSlug } from "@echo/contracts";
import {
  WIDGET_JSON_BUNDLE_FORMAT,
  createWidgetJsonBundle,
  createWidgetZipBase64,
  parseWidgetJsonBundle,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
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

function buildRawZipWithEntry(
  rawEntryName: string,
  content: string,
  unixMode = 0o100644,
): string {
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

describe("WidgetBundle (.echo-widget.zip & .echo-widget.json)", () => {
  it("validates structured icons before importing a widget", () => {
    const read = (icon: unknown) => parseWidgetZipBase64(createWidgetZipBase64({
      ...VALID_FILES,
      "widget.json": JSON.stringify({ ...VALID_MANIFEST, icon }),
    }));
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
    expect(() => parseWidgetJsonBundle(wrongFormat)).toThrow(/Unsupported widget JSON bundle format/);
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
      expect(() => createWidgetJsonBundle("deploy-monitor", files)).toThrow(/conflicting widget path/i);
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
    expect(() => createWidgetJsonBundle("deploy-monitor", oversizedFiles)).toThrow(/1048576-byte limit/);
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
    await expect(previewWidgetFromGitUrl("https://169.254.169.254/latest/meta-data")).rejects.toThrow(
      /SSRF protection blocked/i,
    );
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
    expect(() => parseWidgetZipBase64(corruptedCrcBuf.toString("base64"))).toThrow(/CRC-32 mismatch/i);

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
    expect(() => parseWidgetJsonBundle(builtinSpoof)).toThrow(/Built-in widget slug "brief" is reserved/i);
  });
});
