// oxlint-disable effecttsgo/node-builtin-import -- Archive validation and Git imports require native byte, path and process APIs.
// oxlint-disable effecttsgo/global-timers -- A Git child process needs a native kill deadline and a transfer-size watchdog.
import * as Schema from "effect/Schema";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import {
  WIDGET_LIMITS,
  WIDGET_IMPORT_BUNDLE_MAX_BYTES,
  type WidgetManifest,
  type WidgetSlug,
} from "@echo/contracts";
import { terminateProcessTree } from "../terminateProcessTree.ts";
import { widgetGitEnvironment } from "./widgetGit.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { isBuiltinWidgetSlug } from "./widgetIdentity.ts";
import {
  decodeWidgetManifest,
  decodeUtf8Strict,
  isWellFormedText,
  portableWidgetPathProblem,
  WidgetFilePaths,
} from "./WidgetFiles.ts";
import { resolveAllowedHttpTarget, type PinnedAddress } from "./WidgetSandbox.ts";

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
  /** Identifies exactly these files. See `assertPreviewedImport`. */
  readonly contentDigest: string;
  /** The commit the files were read from, for Git imports. */
  readonly gitCommitSha?: string;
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

function assertWellFormedContent(name: string, content: unknown): asserts content is string {
  if (typeof content !== "string" || !isWellFormedText(content)) {
    throw new Error(`Invalid file content for "${name}": expected valid UTF-8 text.`);
  }
}

/** Base64 characters needed for the largest accepted archive. */
const MAX_ZIP_BASE64_CHARS = 4 * Math.ceil(WIDGET_IMPORT_BUNDLE_MAX_BYTES / 3);
/** Directory entries hold no files, so they are bounded apart from the file limit. */
const MAX_ZIP_ENTRIES = WIDGET_LIMITS.maxImportFiles * 4;

/**
 * Exports widget files into a deterministic `.echo-widget.zip` base64 archive.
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
  const paths = new WidgetFilePaths({ portable: true });
  for (const [name, content] of sortedEntries) {
    const cleanName = paths.add(name);
    assertWellFormedContent(cleanName, content);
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
  const paths = new WidgetFilePaths({ portable: true });
  let totalBytes = 0;
  for (const [name, content] of sortedEntries) {
    const cleanName = paths.add(name);
    assertWellFormedContent(cleanName, content);
    totalBytes += Buffer.byteLength(content, "utf8");
    if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(`Widget bundle exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`);
    }
    cleanFiles[cleanName] = content;
  }

  const payload: WidgetJsonBundlePayload = {
    format: WIDGET_JSON_BUNDLE_FORMAT,
    slug,
    files: cleanFiles,
  };
  const json = JSON.stringify(payload, null, 2);
  if (Buffer.byteLength(json, "utf8") > WIDGET_IMPORT_BUNDLE_MAX_BYTES) {
    throw new Error(
      `Encoded widget JSON bundle exceeds the ${WIDGET_IMPORT_BUNDLE_MAX_BYTES}-byte limit.`,
    );
  }
  return json;
}

/**
 * Parses and validates a `.echo-widget.json` portable bundle.
 * Enforces the exact same path-traversal, file-count, byte-size, and manifest validation rules as `.echo-widget.zip`.
 */
export function parseWidgetJsonBundle(rawJson: string): ImportedWidgetPreview {
  if (typeof rawJson !== "string") throw new Error("Invalid widget JSON bundle: expected text.");
  // A string never holds more characters than its UTF-8 bytes, so this needs no second pass.
  if (
    rawJson.length > WIDGET_IMPORT_BUNDLE_MAX_BYTES ||
    Buffer.byteLength(rawJson, "utf8") > WIDGET_IMPORT_BUNDLE_MAX_BYTES
  ) {
    throw new Error(
      `Widget JSON bundle payload exceeds the ${WIDGET_IMPORT_BUNDLE_MAX_BYTES}-byte limit.`,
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
      `Widget bundle contains ${entries.length} files, exceeding the ${WIDGET_LIMITS.maxImportFiles}-file limit.`,
    );
  }

  const files: Record<string, string> = {};
  const paths = new WidgetFilePaths({ portable: true });
  let totalBytes = 0;
  for (const [rawName, rawContent] of entries) {
    const cleanName = paths.add(rawName);
    assertWellFormedContent(cleanName, rawContent);
    totalBytes += Buffer.byteLength(rawContent, "utf8");
    if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(
        `Widget bundle files exceed the ${WIDGET_LIMITS.maxImportBytes}-byte limit in total.`,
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
 * Parses and validates a `.echo-widget.zip` archive.
 * Rejects unsafe or nonportable paths, symlinks, text that is not UTF-8, and archives over
 * `WIDGET_IMPORT_BUNDLE_MAX_BYTES` encoded or over the `WIDGET_LIMITS` file count and total size.
 */
export function parseWidgetZipBase64(zipBase64: string): ImportedWidgetPreview {
  if (typeof zipBase64 !== "string") throw new Error("Invalid widget ZIP archive: expected text.");
  // Checked on the encoded text, before any of it is decoded into memory.
  const tooLarge = `Widget ZIP archive exceeds the ${WIDGET_IMPORT_BUNDLE_MAX_BYTES}-byte limit for an encoded archive.`;
  if (zipBase64.length > MAX_ZIP_BASE64_CHARS) throw new Error(tooLarge);
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(zipBase64)) {
    throw new Error("Invalid widget ZIP archive: not base64.");
  }
  const buf = Buffer.from(zipBase64, "base64");
  if (buf.length > WIDGET_IMPORT_BUNDLE_MAX_BYTES) throw new Error(tooLarge);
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

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `Widget archive lists ${totalEntries} entries, exceeding the ${MAX_ZIP_ENTRIES}-entry limit.`,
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
  const paths = new WidgetFilePaths({ portable: true });
  const archiveTooLarge = `Widget archive uncompressed size exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`;
  let fileCount = 0;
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

    const rawName = widgetText(buf.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor = nextCursor;

    if (rawName.endsWith("/")) continue; // directory entry
    fileCount++;
    if (fileCount > WIDGET_LIMITS.maxImportFiles) {
      throw new Error(`Widget archive exceeds the ${WIDGET_LIMITS.maxImportFiles}-file limit.`);
    }
    const cleanName = paths.add(rawName);

    totalDeclaredUncompressed += uncompressedSize;
    if (totalDeclaredUncompressed > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(archiveTooLarge);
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
      try {
        extracted = NodeZlib.inflateRawSync(dataSlice, {
          maxOutputLength: WIDGET_LIMITS.maxImportBytes,
        });
      } catch (error) {
        // Report the import limit, not the size of an internal buffer.
        throw new Error(
          (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE"
            ? archiveTooLarge
            : `Corrupted compressed data for ${cleanName}.`,
          { cause: error },
        );
      }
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
      throw new Error(archiveTooLarge);
    }

    files[cleanName] = widgetText(extracted);
  }

  return validateImportedFiles(files);
}

/** Imported bytes become text only when they are exact UTF-8: nothing is replaced on the way. */
function widgetText(bytes: Uint8Array): string {
  const value = decodeUtf8Strict(bytes);
  if (value === null) throw new Error("Widget files and names must be valid UTF-8.");
  return value;
}

const GIT_IMPORT_TIMEOUT_MS = 20_000;
const GIT_LOCAL_TIMEOUT_MS = 10_000;
/** How long a stopped command may take to exit before its caller is answered anyway. */
const GIT_KILL_GRACE_MS = 5_000;
/** Each import runs Git processes and holds a download on disk, so few may run at once. */
export const MAX_CONCURRENT_GIT_IMPORTS = 2;
/** A depth-1 pack for at most 1 MiB of files is far smaller than this. */
const GIT_IMPORT_MAX_TRANSFER_BYTES = WIDGET_LIMITS.maxImportBytes * 8;
/** `http.curloptResolve`, which pins the connection to the checked addresses, needs Git 2.37. */
const GIT_MIN_VERSION: readonly [number, number] = [2, 37];
const MAX_GIT_URL_CHARS = 2_048;

/**
 * TLS trust settings that are copied from the system-level Git config, which only an
 * administrator can write. Git for Windows keeps its CA bundle there, so dropping them would
 * break certificate verification. Nothing else from any Git config file is used.
 */
const GIT_SYSTEM_TLS_KEYS: ReadonlyArray<{
  readonly key: string;
  readonly kind: "backend" | "path" | "bool";
}> = [
  { key: "http.sslBackend", kind: "backend" },
  { key: "http.sslCAInfo", kind: "path" },
  { key: "http.sslCAPath", kind: "path" },
  { key: "http.schannelCheckRevoke", kind: "bool" },
  { key: "http.schannelUseSSLCAInfo", kind: "bool" },
];

export interface GitImportPin {
  readonly host: string;
  readonly port: number;
  readonly addresses: ReadonlyArray<PinnedAddress>;
}

/** The source changed between preview and import, or no preview was presented. */
export class WidgetImportChangedError extends Schema.TaggedError<WidgetImportChangedError>()(
  "WidgetImportChangedError",
  { message: Schema.String },
) {}

/**
 * Digest of every imported path and its content. It identifies exactly what a preview showed,
 * so an import can be refused if the source produced anything else in the meantime.
 */
export function widgetImportContentDigest(files: Readonly<Record<string, string>>): string {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256Hex(JSON.stringify(entries));
}

/** Refuses an import whose content is not exactly what the given preview digest describes. */
export function assertPreviewedImport(
  preview: Pick<ImportedWidgetPreview, "contentDigest">,
  expectedContentDigest: unknown,
): void {
  if (typeof expectedContentDigest !== "string" || !/^[a-f0-9]{64}$/u.test(expectedContentDigest)) {
    throw new WidgetImportChangedError({ message: "Preview the widget before importing it." });
  }
  if (preview.contentDigest !== expectedContentDigest) {
    throw new WidgetImportChangedError({
      message:
        "The widget source changed after it was previewed. Inspect it again before importing.",
    });
  }
}

/** Accepts only a plain `https://host[:port]/path` URL. */
export function parseWidgetGitUrl(gitUrl: string): URL {
  const raw = typeof gitUrl === "string" ? gitUrl.trim() : "";
  if (raw.length === 0 || raw.length > MAX_GIT_URL_CHARS || /[\s\0-\x1f\x7f]/u.test(raw)) {
    throw new Error("Invalid Git URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid Git URL: ${raw}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// Git URLs are allowed for widget import.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Git URLs must not contain credentials.");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("Git URLs must not contain a query string or fragment.");
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    throw new Error("Invalid Git URL.");
  }
  // An encoded line break would otherwise reach Git's credential and transport protocols.
  if (/[\0-\x1f\x7f]/u.test(decodedPath)) {
    throw new Error("Invalid Git URL.");
  }
  return parsed;
}

/**
 * `-c` settings for every Git command of an import. Command-line config wins over any file, and
 * the files are disabled as well (see `widgetGitEnvironment`).
 */
export function gitImportConfigArgs(input: {
  readonly pin: GitImportPin | null;
  readonly hooksDir: string;
  readonly tls?: ReadonlyArray<readonly [string, string]>;
}): Array<string> {
  const settings: Array<readonly [string, string]> = [
    // Transport: https only, so no ssh, file, git, ext:: or other remote helper can be reached.
    ["protocol.allow", "never"],
    ["protocol.https.allow", "always"],
    // The checked host is the only one contacted: a redirect would leave it.
    ["http.followRedirects", "false"],
    ["http.proxy", ""],
    ["http.sslVerify", "true"],
    ["http.extraHeader", ""],
    ["http.cookieFile", ""],
    ["http.saveCookies", "false"],
    ["http.lowSpeedLimit", "1024"],
    ["http.lowSpeedTime", "10"],
    // No stored or prompted credentials.
    ["credential.helper", ""],
    ["credential.interactive", "false"],
    ["core.askPass", ""],
    // Nothing from the repository is executed or checked out.
    ["core.hooksPath", input.hooksDir],
    ["core.fsmonitor", "false"],
    ["core.symlinks", "false"],
    ["core.protectNTFS", "true"],
    ["core.protectHFS", "true"],
    ["fetch.fsckObjects", "true"],
    ["transfer.fsckObjects", "true"],
    ["fetch.recurseSubmodules", "false"],
    ["submodule.recurse", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ...(input.tls ?? []),
  ];
  if (input.pin !== null && input.pin.addresses.length > 0) {
    const addresses = input.pin.addresses
      .map((entry) => (entry.family === 6 ? `[${entry.address}]` : entry.address))
      .join(",");
    // The addresses that passed the SSRF check are the ones Git connects to.
    settings.push(["http.curloptResolve", `${input.pin.host}:${input.pin.port}:${addresses}`]);
  }
  return settings.flatMap(([key, value]) => ["-c", `${key}=${value}`]);
}

export interface GitTreeEntry {
  readonly path: string;
  readonly objectId: string;
  readonly size: number;
}

/**
 * Validates `git ls-tree -r -z --long` output before any file content is read. Only regular
 * files are accepted: symlinks and submodules are refused, as are unsafe or conflicting paths
 * and trees over the file-count or byte limits.
 */
export function parseGitTreeListing(listing: string): Array<GitTreeEntry> {
  const entries: Array<GitTreeEntry> = [];
  const paths = new WidgetFilePaths({ portable: true });
  let totalBytes = 0;
  for (const record of listing.split("\0")) {
    if (record.length === 0) continue;
    const match = /^(\d{6}) ([a-z]+) ([0-9a-f]{40,64}) +(-|\d+)\t([\s\S]+)$/u.exec(record);
    if (!match) {
      throw new Error("Widget Git repo returned an unreadable file listing.");
    }
    const [, mode = "", type = "", objectId = "", rawSize = "", rawPath = ""] = match;
    if (mode === "120000") {
      throw new Error(`Widget Git repo contains a symlink (${rawPath}), which is forbidden.`);
    }
    if (mode === "160000" || type === "commit") {
      throw new Error(`Widget Git repo contains a submodule (${rawPath}), which is forbidden.`);
    }
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new Error(`Widget Git repo contains an unsupported entry (${rawPath}).`);
    }
    if (entries.length >= WIDGET_LIMITS.maxImportFiles) {
      throw new Error(`Widget Git repo exceeds the ${WIDGET_LIMITS.maxImportFiles}-file limit.`);
    }
    const path = paths.add(rawPath);
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`Widget Git repo returned an invalid size for ${path}.`);
    }
    totalBytes += size;
    if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
      throw new Error(`Widget Git repo exceeds the ${WIDGET_LIMITS.maxImportBytes}-byte limit.`);
    }
    entries.push({ path, objectId, size });
  }
  return entries;
}

/** Splits `git cat-file --batch` output into file contents, checking each header as it goes. */
export function parseGitBlobBatch(
  output: Buffer,
  entries: ReadonlyArray<GitTreeEntry>,
): Record<string, string> {
  const files: Record<string, string> = {};
  let cursor = 0;
  for (const entry of entries) {
    const headerEnd = output.indexOf(0x0a, cursor);
    if (headerEnd === -1) {
      throw new Error(`Widget Git repo is missing content for ${entry.path}.`);
    }
    const header = output.subarray(cursor, headerEnd).toString("utf8");
    if (header !== `${entry.objectId} blob ${entry.size}`) {
      throw new Error(`Widget Git repo returned unexpected content for ${entry.path}.`);
    }
    const start = headerEnd + 1;
    const end = start + entry.size;
    if (end + 1 > output.length || output[end] !== 0x0a) {
      throw new Error(`Widget Git repo returned truncated content for ${entry.path}.`);
    }
    files[entry.path] = widgetText(output.subarray(start, end));
    cursor = end + 1;
  }
  if (cursor !== output.length) {
    throw new Error("Widget Git repo returned unexpected extra content.");
  }
  return files;
}

function directorySize(dir: string): number {
  let total = 0;
  const pending = [dir];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries: Array<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = NodePath.join(current, entry.name);
      if (entry.isDirectory()) pending.push(abs);
      else if (entry.isFile()) total += NodeFS.statSync(abs, { throwIfNoEntry: false })?.size ?? 0;
    }
  }
  return total;
}

export interface BoundedCommandOptions {
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly input?: string;
  /** Stops the command once this directory holds more than `maxBytes`. */
  readonly watch?: { readonly dir: string; readonly maxBytes: number };
  /** For tests. Defaults to `GIT_KILL_GRACE_MS`. */
  readonly killGraceMs?: number;
}
type GitRunOptions = BoundedCommandOptions;

/** Commands that have not exited yet, so that none is left behind when this process ends. */
const runningCommands = new Set<NodeChildProcess.ChildProcess>();
let exitHookInstalled = false;

function killCommandTree(child: NodeChildProcess.ChildProcess): void {
  const exited = child.exitCode !== null || child.signalCode !== null;
  terminateProcessTree(child);
  // `terminateProcessTree` leaves an exited command alone, but a transport helper it started can
  // outlive it. Such a helper is still in the command's process group.
  if (exited && process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
  }
}

function trackCommand(child: NodeChildProcess.ChildProcess): void {
  runningCommands.add(child);
  child.once("exit", () => runningCommands.delete(child));
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const running of runningCommands) killCommandTree(running);
  });
}

/**
 * Runs a command within a time, output and disk limit. When a limit is hit, the command and
 * everything it started are killed, and the promise rejects once the command has exited or after
 * `killGraceMs` at the latest: the caller can then delete the working directory without racing a
 * live process, and never waits on one that will not die.
 */
export function runBoundedCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: BoundedCommandOptions,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      // Its own process group, so that the whole group can be killed.
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    trackCommand(child);
    const chunks: Array<Buffer> = [];
    let outputBytes = 0;
    let done = false;
    let stopped: Error | null = null;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const stopWatching = () => {
      clearTimeout(timer);
      if (watcher) clearInterval(watcher);
    };
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      stopWatching();
      if (grace) clearTimeout(grace);
      settle();
    };
    const stop = (reason: string) => {
      if (done || stopped) return;
      const failure = new Error(reason);
      stopped = failure;
      stopWatching();
      killCommandTree(child);
      // A helper that survives must not keep the pipes, and so this promise, open.
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.exitCode !== null || child.signalCode !== null) {
        finish(() => reject(failure));
        return;
      }
      grace = setTimeout(() => {
        // It could not be killed in time. Stop waiting, and do not keep this process alive for it.
        runningCommands.delete(child);
        child.unref();
        finish(() => reject(failure));
      }, options.killGraceMs ?? GIT_KILL_GRACE_MS);
    };
    const timer = setTimeout(
      () => stop(`Git did not finish within ${options.timeoutMs / 1000} seconds.`),
      options.timeoutMs,
    );
    const watch = options.watch;
    const watcher = watch
      ? setInterval(() => {
          try {
            if (directorySize(watch.dir) > watch.maxBytes) {
              stop(`Widget Git repo download exceeds the ${watch.maxBytes}-byte transfer limit.`);
            }
          } catch {
            stop("Could not verify the downloaded repository size.");
          }
        }, 250)
      : null;

    child.stdin?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > options.maxOutputBytes) {
        stop(`Git returned more than the ${options.maxOutputBytes} bytes expected of this step.`);
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.resume();
    child.on("error", (err) => {
      runningCommands.delete(child);
      finish(() =>
        reject(stopped ?? new Error(`Git could not be started: ${err.message}`, { cause: err })),
      );
    });
    child.on("exit", () => {
      const failure = stopped;
      if (failure) finish(() => reject(failure));
    });
    child.on("close", (code) =>
      finish(() => {
        if (stopped) reject(stopped);
        else if (code !== 0) reject(new Error("Git could not read this widget repository."));
        else resolve(Buffer.concat(chunks));
      }),
    );
    child.stdin?.end(options.input ?? "");
  });
}

function runGit(args: ReadonlyArray<string>, options: GitRunOptions): Promise<Buffer> {
  return runBoundedCommand("git", args, options);
}

let gitVersionCheck: Promise<void> | null = null;

/** Refuses to import with a Git that would silently ignore the address pin. */
function assertSupportedGit(env: Record<string, string>, cwd: string): Promise<void> {
  gitVersionCheck ??= runGit(["--version"], {
    env,
    cwd,
    timeoutMs: GIT_LOCAL_TIMEOUT_MS,
    maxOutputBytes: 4_096,
  }).then((output) => {
    const match = /git version (\d+)\.(\d+)/u.exec(output.toString("utf8"));
    const major = Number(match?.[1] ?? 0);
    const minor = Number(match?.[2] ?? 0);
    if (
      major < GIT_MIN_VERSION[0] ||
      (major === GIT_MIN_VERSION[0] && minor < GIT_MIN_VERSION[1])
    ) {
      throw new Error(
        `Git ${GIT_MIN_VERSION[0]}.${GIT_MIN_VERSION[1]} or newer is required to import widgets from a Git URL.`,
      );
    }
  });
  // A failed check is retried on the next import instead of being remembered.
  gitVersionCheck.catch(() => {
    gitVersionCheck = null;
  });
  return gitVersionCheck;
}

/** Reads the allowlisted TLS trust settings from the system Git config, and nothing else. */
async function readSystemTlsSettings(
  env: Record<string, string>,
  cwd: string,
): Promise<Array<readonly [string, string]>> {
  const { GIT_CONFIG_NOSYSTEM: _noSystem, GIT_CONFIG_SYSTEM: _system, ...systemEnv } = env;
  const settings: Array<readonly [string, string]> = [];
  for (const { key, kind } of GIT_SYSTEM_TLS_KEYS) {
    let value: string;
    try {
      const output = await runGit(["config", "--system", "--get", key], {
        env: systemEnv,
        cwd,
        timeoutMs: GIT_LOCAL_TIMEOUT_MS,
        maxOutputBytes: 4_096,
      });
      value = output.toString("utf8").trim();
    } catch {
      continue; // not set
    }
    const accepted =
      kind === "backend"
        ? value === "openssl" || value === "schannel"
        : kind === "bool"
          ? value === "true" || value === "false"
          : value.length > 0 &&
            !/[\0-\x1f\x7f]/u.test(value) &&
            NodePath.isAbsolute(value) &&
            NodeFS.existsSync(value);
    if (accepted) settings.push([key, value]);
  }
  return settings;
}

/**
 * Fetches a widget from an `https://` Git URL without trusting anything on this machine or in
 * the repository:
 *
 * - the URL is https only, without credentials, and its host must resolve to public addresses;
 *   Git is pinned to those addresses and redirects are refused, so no other endpoint is reached;
 * - Git runs with an empty home and no user or system config, credential helper, askpass
 *   program, proxy or inherited `GIT_*` variable, and only the https transport is enabled;
 * - the repository is cloned bare and never checked out, so hooks, filters, attributes and
 *   symlinks in it are not acted on; files are read as blobs from the fetched commit;
 * - the tree is validated (regular files only, safe paths, count and size limits) before any
 *   content is read.
 *
 * The result carries `contentDigest` and `gitCommitSha`. Importing fetches again and must be
 * checked with `assertPreviewedImport`, which refuses anything but the previewed content.
 */
export async function previewWidgetFromGitUrl(gitUrl: string): Promise<ImportedWidgetPreview> {
  // Checked first: a malformed address needs no slot.
  parseWidgetGitUrl(gitUrl);
  return withGitImportSlot(() => readWidgetFromGit(gitUrl));
}

let activeGitImports = 0;

/**
 * Runs `task` unless `MAX_CONCURRENT_GIT_IMPORTS` are already running. Extra requests are
 * refused, not queued: a queue of slow repositories would hold memory, disk and callers.
 * The slot is held until the task settles, which `runBoundedCommand` ties to its processes.
 */
export async function withGitImportSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeGitImports >= MAX_CONCURRENT_GIT_IMPORTS) {
    throw new Error(
      `${MAX_CONCURRENT_GIT_IMPORTS} widget imports from Git are already in progress. Try again shortly.`,
    );
  }
  activeGitImports++;
  try {
    return await task();
  } finally {
    activeGitImports--;
  }
}

/** Deletes an import's working directory without masking the import outcome. */
async function removeGitWorkDir(dir: string): Promise<void> {
  const remove = () =>
    NodeFS.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  try {
    await remove();
  } catch {
    // A transport that is still terminating can hold Windows file handles a little longer.
    // One late attempt, which does not keep this process alive.
    setTimeout(() => void remove().catch(() => undefined), 10_000).unref();
  }
}

async function readWidgetFromGit(gitUrl: string): Promise<ImportedWidgetPreview> {
  const parsed = parseWidgetGitUrl(gitUrl);
  const target = await resolveAllowedHttpTarget(parsed.toString(), [parsed.origin]);
  const pin: GitImportPin | null =
    NodeNet.isIP(parsed.hostname.replace(/^\[|\]$/gu, "")) === 0
      ? {
          host: parsed.hostname,
          port: parsed.port === "" ? 443 : Number(parsed.port),
          addresses: target.addresses,
        }
      : null;

  const workDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-widget-git-"));
  try {
    const home = NodePath.join(workDir, "home");
    const hooksDir = NodePath.join(workDir, "hooks");
    const repoDir = NodePath.join(workDir, "repo.git");
    NodeFS.mkdirSync(home);
    NodeFS.mkdirSync(hooksDir);
    NodeFS.writeFileSync(NodePath.join(home, "gitconfig"), "");
    const env = widgetGitEnvironment(home);

    await assertSupportedGit(env, home);
    const tls = await readSystemTlsSettings(env, home);
    const remoteConfig = gitImportConfigArgs({ pin, hooksDir, tls });
    const localConfig = gitImportConfigArgs({ pin: null, hooksDir });

    await runGit(
      [
        ...remoteConfig,
        "clone",
        "--bare",
        "--depth",
        "1",
        "--single-branch",
        "--no-tags",
        "--template=",
        "--",
        parsed.toString(),
        repoDir,
      ],
      {
        env,
        cwd: home,
        timeoutMs: GIT_IMPORT_TIMEOUT_MS,
        maxOutputBytes: 64 * 1024,
        watch: { dir: workDir, maxBytes: GIT_IMPORT_MAX_TRANSFER_BYTES },
      },
    );

    const local: GitRunOptions = {
      env,
      cwd: home,
      timeoutMs: GIT_LOCAL_TIMEOUT_MS,
      maxOutputBytes: 256 * 1024,
    };
    const gitDir = ["--git-dir", repoDir];
    const commitSha = (
      await runGit([...localConfig, ...gitDir, "rev-parse", "--verify", "HEAD^{commit}"], local)
    )
      .toString("utf8")
      .trim();
    if (!/^[0-9a-f]{40,64}$/u.test(commitSha)) {
      throw new Error("Widget Git repo has no readable commit.");
    }
    const listing = await runGit(
      [...localConfig, ...gitDir, "ls-tree", "-r", "-z", "--long", "--full-tree", commitSha],
      local,
    );
    const entries = parseGitTreeListing(widgetText(listing));
    const blobs = await runGit([...localConfig, ...gitDir, "cat-file", "--batch"], {
      ...local,
      maxOutputBytes: WIDGET_LIMITS.maxImportBytes + entries.length * 256 + 1_024,
      input: entries.map((entry) => `${entry.objectId}\n`).join(""),
    });
    return { ...validateImportedFiles(parseGitBlobBatch(blobs, entries)), gitCommitSha: commitSha };
  } finally {
    await removeGitWorkDir(workDir);
  }
}

export function validateBundleEntryPath(rawPath: string): string {
  return new WidgetFilePaths({ portable: true }).add(rawPath);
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

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(manifestRaw);
  } catch (error) {
    throw new Error("Invalid widget.json: not valid JSON.", { cause: error });
  }
  const manifest = decodeWidgetManifest(parsedJson);
  if (isBuiltinWidgetSlug(manifest.id)) {
    throw new Error(`Built-in widget slug "${manifest.id}" is reserved and cannot be imported.`);
  }
  // The id becomes the widget's directory name, so it follows the same rules as a file name.
  const idProblem = portableWidgetPathProblem(manifest.id);
  if (idProblem !== null) {
    throw new Error(`Widget id "${manifest.id}" cannot be imported: ${idProblem}.`);
  }
  if (!manifest.sizes.includes(manifest.defaultSize)) {
    throw new Error(
      `Invalid widget.json: defaultSize "${manifest.defaultSize}" must be included in sizes.`,
    );
  }

  const warnings: Array<string> = [];
  if ((manifest.capabilities.http?.length ?? 0) > 0) {
    warnings.push(`Requests outbound HTTP access to: ${manifest.capabilities.http!.join(", ")}`);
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
    contentDigest: widgetImportContentDigest(files),
  };
}
