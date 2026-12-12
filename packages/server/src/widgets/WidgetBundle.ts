// oxlint-disable effecttsgo/node-builtin-import -- Archive validation and Git imports require native byte, path and process APIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import {
  WIDGET_LIMITS,
  type WidgetManifest,
  type WidgetSlug,
} from "@echo/contracts";
import { isBuiltinWidgetSlug } from "../persistence/OrchestrationStore.ts";
import { decodeWidgetManifest, normalizeWidgetPath, WidgetFilePaths } from "./WidgetFiles.ts";
import { assertAllowedHttpUrl } from "./WidgetSandbox.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const WIDGET_JSON_BUNDLE_FORMAT = "echo-widget-bundle/v1" as const;

export interface WidgetJsonBundlePayload {
  readonly format: typeof WIDGET_JSON_BUNDLE_FORMAT;
  readonly slug: string;
  readonly files: Readonly<Record<string, string>>;
}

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
  if (sortedEntries.length > WIDGET_LIMITS.maxImportFiles) {
    throw new Error(
      `Widget archive contains ${sortedEntries.length} entries, exceeding the ${WIDGET_LIMITS.maxImportFiles}-file limit.`,
    );
  }

  let totalRawBytes = 0;
  const paths = new WidgetFilePaths();
  for (const [name, content] of sortedEntries) {
    const cleanName = paths.add(name);
    const nameBuf = Buffer.from(cleanName, "utf8");
    const rawBuf = Buffer.from(content, "utf8");
    totalRawBytes += rawBuf.length;
    if (totalRawBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget archive uncompressed size exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
      );
    }
    const compressed = NodeZlib.deflateRawSync(rawBuf);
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
 * Exports widget files into a deterministic, human-readable `.echo-widget.json` portable bundle.
 */
export function createWidgetJsonBundle(
  slug: WidgetSlug | string,
  files: Readonly<Record<string, string>>,
): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(slug)) {
    throw new Error(`Invalid widget slug for JSON bundle: "${slug}"`);
  }
  const sortedEntries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
  if (sortedEntries.length > WIDGET_LIMITS.maxImportFiles) {
    throw new Error(
      `Widget bundle contains ${sortedEntries.length} files, exceeding the ${WIDGET_LIMITS.maxImportFiles}-file limit.`,
    );
  }
  const cleanFiles: Record<string, string> = {};
  const paths = new WidgetFilePaths();
  let totalBytes = 0;
  for (const [name, content] of sortedEntries) {
    const cleanName = paths.add(name);
    totalBytes += Buffer.byteLength(content, "utf8");
    if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget bundle exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
      );
    }
    cleanFiles[cleanName] = content;
  }

  const payload: WidgetJsonBundlePayload = {
    format: WIDGET_JSON_BUNDLE_FORMAT,
    slug,
    files: cleanFiles,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parses and validates a `.echo-widget.json` portable bundle.
 * Enforces the exact same path-traversal, file-count, byte-size, and manifest validation rules as `.echo-widget.zip`.
 */
export function parseWidgetJsonBundle(rawJson: string): ImportedWidgetPreview {
  if (Buffer.byteLength(rawJson, "utf8") > WIDGET_LIMITS.maxImportBytes * 4) {
    throw new Error(
      `Widget JSON bundle payload exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `Invalid widget JSON bundle: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid widget JSON bundle: expected a JSON object.");
  }
  const record = parsed as Record<string, unknown>;
  if (record.format !== WIDGET_JSON_BUNDLE_FORMAT) {
    throw new Error(
      `Unsupported widget JSON bundle format: expected "${WIDGET_JSON_BUNDLE_FORMAT}".`,
    );
  }
  if (record.slug !== undefined) {
    if (typeof record.slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(record.slug)) {
      throw new Error(`Invalid widget slug in JSON bundle: "${String(record.slug)}"`);
    }
  }
  if (record.files === null || typeof record.files !== "object" || Array.isArray(record.files)) {
    throw new Error("Invalid widget JSON bundle: missing files map.");
  }

  const rawFiles = record.files as Record<string, unknown>;
  const entries = Object.entries(rawFiles);
  if (entries.length > WIDGET_LIMITS.maxImportFiles) {
    throw new Error(
      `Widget bundle contains ${entries.length} entries, exceeding the ${WIDGET_LIMITS.maxImportFiles}-file limit.`,
    );
  }

  const files: Record<string, string> = {};
  const paths = new WidgetFilePaths();
  let totalBytes = 0;
  for (const [rawName, rawContent] of entries) {
    const cleanName = paths.add(rawName);
    if (typeof rawContent !== "string") {
      throw new Error(`Invalid file content for "${cleanName}": expected a UTF-8 string.`);
    }
    totalBytes += Buffer.byteLength(rawContent, "utf8");
    if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget bundle uncompressed size exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
      );
    }
    files[cleanName] = rawContent;
  }

  const preview = validateImportedFiles(files);
  if (record.slug !== undefined && record.slug !== preview.manifest.id) {
    throw new Error(
      `Widget JSON bundle slug "${record.slug}" does not match widget.json id "${preview.manifest.id}".`,
    );
  }
  return preview;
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

  if (
    centralOffset > eocdOffset ||
    centralOffset + centralSize > eocdOffset ||
    centralOffset + centralSize > buf.length
  ) {
    throw new Error("Corrupted widget zip central directory bounds.");
  }

  const files: Record<string, string> = {};
  const paths = new WidgetFilePaths();
  let totalDeclaredUncompressed = 0;
  let totalActualUncompressed = 0;
  let cursor = centralOffset;
  const end = centralOffset + centralSize;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > end || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupted widget zip central directory.");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > end || cursor + 46 + nameLen > buf.length) {
      throw new Error("Corrupted widget zip central directory entry bounds.");
    }

    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error("Widget archive contains a symlink, which is forbidden.");
    }

    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor = nextCursor;

    if (rawName.endsWith("/")) continue; // directory entry
    const cleanName = paths.add(rawName);

    totalDeclaredUncompressed += uncompressedSize;
    if (totalDeclaredUncompressed > WIDGET_LIMITS.maxImportBytes) {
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
    if (dataStart > buf.length || dataStart + compressedSize > buf.length) {
      throw new Error(`Corrupted widget zip entry bounds for ${cleanName}.`);
    }
    const dataSlice = buf.subarray(dataStart, dataStart + compressedSize);

    let extracted: Buffer;
    if (method === 0) {
      extracted = dataSlice;
    } else if (method === 8) {
      extracted = NodeZlib.inflateRawSync(dataSlice, { maxOutputLength: WIDGET_LIMITS.maxImportBytes });
    } else {
      throw new Error(`Unsupported zip compression method (${method}) for ${cleanName}.`);
    }

    if (extracted.length !== uncompressedSize) {
      throw new Error(
        `Widget zip entry size mismatch for ${cleanName}: declared ${uncompressedSize}, actual ${extracted.length}.`,
      );
    }
    const actualCrc = crc32(extracted);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `Widget zip CRC-32 mismatch for ${cleanName}: expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}.`,
      );
    }

    totalActualUncompressed += extracted.length;
    if (totalActualUncompressed > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget archive uncompressed size exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`,
      );
    }

    files[cleanName] = extracted.toString("utf8");
  }

  return validateImportedFiles(files);
}

/**
 * Shallow-clones a widget from an `https://` Git URL and validates every file before committing (Spec 8.4).
 * Enforces SSRF private/loopback IP blocking and disables `file://` git transport and interactive prompts.
 */
export async function previewWidgetFromGitUrl(gitUrl: string): Promise<ImportedWidgetPreview> {
  let parsed: URL;
  try {
    parsed = new URL(gitUrl);
  } catch {
    throw new Error(`Invalid Git URL: ${gitUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// Git URLs are allowed for widget import.");
  }

  await assertAllowedHttpUrl(parsed.toString(), [parsed.origin]);

  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-git-"));
  try {
    await execFileAsync(
      "git",
      [
        "-c",
        "protocol.file.allow=never",
        "clone",
        "--depth",
        "1",
        "--no-recurse-submodules",
        "--",
        parsed.toString(),
        tmpDir,
      ],
      {
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );

    const files: Record<string, string> = {};
    const paths = new WidgetFilePaths();
    let totalBytes = 0;

    const walk = (dir: string, relBase: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git") continue;
        const abs = NodePath.join(dir, entry.name);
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
          const clean = paths.add(rel);
          if (NodeFS.statSync(abs).size > WIDGET_LIMITS.maxImportBytes - totalBytes) {
            throw new Error(`Widget Git repo exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`);
          }
          const content = NodeFS.readFileSync(abs);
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
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function validateBundleEntryPath(rawPath: string): string {
  return normalizeWidgetPath(rawPath, "Rejected unsafe bundle path");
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
  const manifest = decodeWidgetManifest(parsedJson);
  if (isBuiltinWidgetSlug(manifest.id)) {
    throw new Error(`Built-in widget slug "${manifest.id}" is reserved and cannot be imported.`);
  }
  if (!manifest.sizes.includes(manifest.defaultSize)) {
    throw new Error(
      `Invalid widget.json: defaultSize "${manifest.defaultSize}" must be included in sizes.`,
    );
  }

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
