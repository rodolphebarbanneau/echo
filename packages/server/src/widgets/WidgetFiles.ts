import { WidgetManifest, WidgetAppearance } from "@echo/contracts";
import { countProjectMonogramGraphemes } from "@t3tools/shared/projectMonogram";
import * as Schema from "effect/Schema";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";

const iconSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const decodeManifest = Schema.decodeUnknownSync(WidgetManifest);
const decodeAppearance = Schema.decodeUnknownSync(WidgetAppearance, { onExcessProperty: "error" });

function validateIcon(icon: WidgetManifest["icon"]) {
  if (typeof icon === "string") return;
  if (icon.kind === "monogram" && countProjectMonogramGraphemes(icon.text, iconSegmenter) > 2) {
    throw new Error("Widget monograms must contain at most two characters.");
  }
  if (icon.kind === "emoji") {
    const { emoji } = icon;
    const pictograph = /\p{Extended_Pictographic}/u.test(emoji);
    const flag = /^\p{Regional_Indicator}{2}$/u.test(emoji);
    const keycap = /^[#*0-9]\uFE0F?\u20E3$/u.test(emoji);
    if (
      (!pictograph && !flag && !keycap) ||
      Array.from(iconSegmenter.segment(emoji)).length !== 1
    ) {
      throw new Error("Choose one emoji for the widget.");
    }
  }
}

export function decodeWidgetManifest(value: unknown): WidgetManifest {
  const manifest = decodeManifest(value);
  validateIcon(manifest.icon);
  return manifest;
}

export function decodeWidgetAppearance(value: unknown): WidgetAppearance {
  const appearance = decodeAppearance(value);
  if (Object.keys(appearance).length === 0) throw new Error("Missing appearance settings.");
  if (appearance.icon) validateIcon(appearance.icon);
  return appearance;
}

/** Use the same portable paths for archive entries, repository files and approval digests. */
export function normalizeWidgetPath(raw: string, label: string): string {
  const path = raw.replace(/\\/gu, "/");
  if (
    path.includes("\0") ||
    path.includes(":") ||
    path === "__proto__" ||
    path.split("/").some((part) => !part || /[. ]$/u.test(part) || part.toLowerCase() === ".git")
  ) {
    throw new Error(`${label}: "${raw}"`);
  }
  return path;
}

/**
 * Longest relative path a new widget file may have, in UTF-8 bytes. It leaves room for the
 * widget directory itself under the 260-character path limit of Windows tools.
 */
export const MAX_PORTABLE_WIDGET_PATH_BYTES = 180;

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/iu;
const WINDOWS_RESERVED_CHARS = /[<>:"|?*]/u;
/** Control, invisible formatting, private-use and line-separator characters. */
const UNPRINTABLE_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** False for text with an unpaired surrogate, which cannot be written as UTF-8 without loss. */
export function isWellFormedText(value: string): boolean {
  return !LONE_SURROGATE.test(value);
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Decodes UTF-8 exactly. Returns null for bytes that are not valid UTF-8 instead of replacing them. */
export function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Says why an already normalized widget path cannot be used on every supported system, or null
 * when it can. Windows is the strictest: it reserves device names and some characters.
 */
export function portableWidgetPathProblem(path: string): string | null {
  if (!isWellFormedText(path)) return "it is not valid Unicode";
  if (Buffer.byteLength(path, "utf8") > MAX_PORTABLE_WIDGET_PATH_BYTES) {
    return `it is longer than ${MAX_PORTABLE_WIDGET_PATH_BYTES} bytes`;
  }
  for (const part of path.split("/")) {
    if (UNPRINTABLE_NAME_CHARS.test(part)) return "it contains control or invisible characters";
    if (WINDOWS_RESERVED_CHARS.test(part)) {
      return 'it contains a character Windows does not allow (< > : " | ? *)';
    }
    if (/^\s/u.test(part)) return "a name in it starts with a space";
    // Windows resolves "NUL.txt" and "nul .tar.gz" to the NUL device, whatever follows the name.
    const stem = (part.split(".")[0] ?? "").trimEnd();
    if (WINDOWS_RESERVED_NAME.test(stem)) return `"${stem}" is a reserved name on Windows`;
    if (/^git~\d+$/iu.test(part)) return "it is another name for the .git directory on Windows";
  }
  return null;
}

/** One key for names that a case-insensitive or Unicode-normalizing file system treats as equal. */
function portableCollisionKey(path: string): string {
  return path.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}

/** Detect duplicates and file/directory conflicts before any widget files are replaced. */
export class WidgetFilePaths {
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();
  /** Portable mode: the one spelling each directory may have. */
  private readonly directorySpellings = new Map<string, string>();
  private readonly portable: boolean;

  /**
   * `portable` is for files that arrive from elsewhere (an import): every path must then be
   * usable on Windows, macOS and Linux, and names those systems would merge are conflicts.
   */
  constructor(options: { readonly portable?: boolean } = {}) {
    this.portable = options.portable === true;
  }

  add(raw: string, label = "Rejected unsafe bundle path"): string {
    const path = normalizeWidgetPath(raw, label);
    if (this.portable) {
      const problem = portableWidgetPathProblem(path);
      if (problem !== null) throw new Error(`${label}: ${JSON.stringify(raw)} (${problem})`);
    }
    const key = this.portable ? portableCollisionKey(path) : path.normalize("NFC").toLowerCase();
    if (this.files.has(key) || this.directories.has(key)) {
      throw new Error(`Conflicting widget path: "${raw}"`);
    }
    const keyParts = key.split("/");
    const pathParts = path.split("/");
    // Folding keeps "/" in place, so both spellings name the same directories part by part.
    const sameShape = keyParts.length === pathParts.length;
    for (let depth = 1; depth < keyParts.length; depth++) {
      const directory = keyParts.slice(0, depth).join("/");
      if (this.files.has(directory)) throw new Error(`Conflicting widget path: "${raw}"`);
      if (this.portable && sameShape) {
        // "lib/a.ts" and "LIB/b.ts" are two directories on Linux and one on Windows and macOS.
        const spelling = pathParts.slice(0, depth).join("/");
        const known = this.directorySpellings.get(directory);
        if (known !== undefined && known !== spelling) {
          throw new Error(`Conflicting widget path: "${raw}"`);
        }
        this.directorySpellings.set(directory, spelling);
      }
      this.directories.add(directory);
    }
    this.files.add(key);
    return path;
  }
}

export function widgetFileDigests(files: Readonly<Record<string, string>>) {
  const { "widget.json": manifest = "", ...code } = files;
  return { manifestDigest: sha256Hex(manifest), codeDigest: sha256Hex(canonicalJson(code)) };
}
