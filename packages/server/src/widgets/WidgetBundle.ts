import { execFileSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Zlib from "node:zlib";
import { WIDGET_LIMITS, type WidgetManifest, type WidgetSlug } from "@echo/contracts";
import * as Schema from "effect/Schema";
import { WidgetManifest as WidgetManifestSchema } from "@echo/contracts";

export interface ImportedWidgetPreview {
  readonly slug: WidgetSlug;
  readonly manifest: WidgetManifest;
  readonly files: Record<string, string>;
  readonly warnings: ReadonlyArray<string>;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Exports widget files into a deterministic `.echo-widget.zip` base64 archive (Spec 8.4).
 */
export function createWidgetZipBase64(files: Readonly<Record<string, string>>): string {
  const localParts: Array<Buffer> = [];
  const centralParts: Array<Buffer> = [];
  let offset = 0;

  const sortedEntries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
  for (const [name, content] of sortedEntries) {
    const cleanName = validateBundleEntryPath(name);
    const nameBuf = Buffer.from(cleanName, "utf8");
    const rawBuf = Buffer.from(content, "utf8");
    const compressed = Zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // Unix
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sortedEntries.length, 8);
  eocd.writeUInt16LE(sortedEntries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]).toString("base64");
}

/**
 * Parses and validates a `.echo-widget.zip` archive (Spec 8.4).
 * Rejects path traversal (`..`), absolute paths, symlinks, > 50 files, > 1 MB uncompressed.
 */
export function parseWidgetZipBase64(zipBase64: string): ImportedWidgetPreview {
  const buf = Buffer.from(zipBase64, "base64");
  if (buf.length < 22) {
    throw new Error("Invalid widget zip archive: too small.");
  }

  // Locate End of Central Directory (EOCD)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid widget zip archive: missing central directory.");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralSize = buf.readUInt32LE(eocdOffset + 12);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > WIDGET_LIMITS.maxImportFiles) {
    throw new Error(
      `Widget archive contains ${totalEntries} entries, exceeding the ${WIDGET_LIMITS.maxImportFiles}-file limit.`,
    );
  }

  const files: Record<string, string> = {};
  let totalUncompressed = 0;
  let cursor = centralOffset;
  const end = centralOffset + centralSize;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > end || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupted widget zip central directory.");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error("Widget archive contains a symlink, which is forbidden.");
    }

    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith("/")) continue; // directory entry
    const cleanName = validateBundleEntryPath(rawName);

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget archive uncompressed size exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
      );
    }

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted local header for ${cleanName}.`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataSlice = buf.subarray(dataStart, dataStart + compressedSize);

    let extracted: Buffer;
    if (method === 0) {
      extracted = dataSlice;
    } else if (method === 8) {
      extracted = Zlib.inflateRawSync(dataSlice, { maxOutputLength: WIDGET_LIMITS.maxImportBytes });
    } else {
      throw new Error(`Unsupported zip compression method (${method}) for ${cleanName}.`);
    }

    files[cleanName] = extracted.toString("utf8");
  }

  return validateImportedFiles(files);
}

/**
 * Shallow-clones a widget from an `https://` Git URL and validates every file before committing (Spec 8.4).
 */
export function previewWidgetFromGitUrl(gitUrl: string): ImportedWidgetPreview {
  let parsed: URL;
  try {
    parsed = new URL(gitUrl);
  } catch {
    throw new Error(`Invalid Git URL: ${gitUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// Git URLs are allowed for widget import.");
  }

  const tmpDir = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-widget-git-"));
  try {
    execFileSync(
      "git",
      ["clone", "--depth", "1", "--no-recurse-submodules", parsed.toString(), tmpDir],
      {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
      },
    );

    const files: Record<string, string> = {};
    let totalBytes = 0;

    const walk = (dir: string, relBase: string) => {
      for (const entry of Fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const abs = Path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) {
          throw new Error(`Widget Git repo contains a symlink (${rel}), which is forbidden.`);
        }
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (entry.isFile()) {
          if (Object.keys(files).length >= WIDGET_LIMITS.maxImportFiles) {
            throw new Error(`Widget Git repo exceeds the ${WIDGET_LIMITS.maxImportFiles}-file limit.`);
          }
          const clean = validateBundleEntryPath(rel);
          const content = Fs.readFileSync(abs);
          totalBytes += content.length;
          if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
            throw new Error(`Widget Git repo exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`);
          }
          files[clean] = content.toString("utf8");
        }
      }
    };

    walk(tmpDir, "");
    return validateImportedFiles(files);
  } finally {
    Fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function validateBundleEntryPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.includes("\0") ||
    normalized.split("/").some((seg) => seg === ".." || seg === ".")
  ) {
    throw new Error(`Rejected unsafe bundle path: "${rawPath}"`);
  }
  return normalized;
}

export function validateImportedFiles(files: Record<string, string>): ImportedWidgetPreview {
  const manifestRaw = files["widget.json"];
  if (!manifestRaw) {
    throw new Error("Widget bundle is missing required widget.json manifest.");
  }
  const hasEntry = Boolean(
    files["index.ts"] ||
      files["index.tsx"] ||
      files["index.js"] ||
      files["widget.tsx"] ||
      files["widget.ts"] ||
      files["widget.js"],
  );
  if (!hasEntry) {
    throw new Error("Widget bundle is missing index.ts / widget.tsx entry file.");
  }

  const parsedJson = JSON.parse(manifestRaw) as unknown;
  const manifest = Schema.decodeUnknownSync(WidgetManifestSchema)(parsedJson);

  const warnings: Array<string> = [];
  if ((manifest.capabilities.http?.length ?? 0) > 0) {
    warnings.push(
      `Requests outbound HTTP access to: ${manifest.capabilities.http!.join(", ")}`,
    );
  }
  if ((manifest.capabilities.mcp?.length ?? 0) > 0) {
    warnings.push(
      `Requests MCP tools: ${manifest.capabilities.mcp!.map((m) => `${m.server}:${m.tool}`).join(", ")}`,
    );
  }
  if ((manifest.capabilities.exec?.length ?? 0) > 0) {
    warnings.push(
      `Requests local exec commands (requires terminal.operate approval): ${manifest.capabilities.exec!.map((e) => e.command).join(", ")}`,
    );
  }

  return {
    slug: manifest.id,
    manifest,
    files,
    warnings,
  };
}
