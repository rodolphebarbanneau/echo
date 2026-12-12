import { WidgetManifest, WidgetAppearance } from "@echo/contracts";
import { countProjectMonogramGraphemes } from "@t3tools/shared/projectMonogram";
import * as Schema from "effect/Schema";
import { canonicalJson, sha256Hex } from "../persistence/OrchestrationStore.ts";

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
    if ((!pictograph && !flag && !keycap) || Array.from(iconSegmenter.segment(emoji)).length !== 1) {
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
    path.split("/").some(
      (part) => !part || /[. ]$/u.test(part) || part.toLowerCase() === ".git",
    )
  ) {
    throw new Error(`${label}: "${raw}"`);
  }
  return path;
}

/** Detect duplicates and file/directory conflicts before any widget files are replaced. */
export class WidgetFilePaths {
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();

  add(raw: string, label = "Rejected unsafe bundle path"): string {
    const path = normalizeWidgetPath(raw, label);
    const key = path.normalize("NFC").toLowerCase();
    if (this.files.has(key) || this.directories.has(key)) {
      throw new Error(`Conflicting widget path: "${raw}"`);
    }
    let slash = key.indexOf("/");
    while (slash !== -1) {
      const directory = key.slice(0, slash);
      if (this.files.has(directory)) throw new Error(`Conflicting widget path: "${raw}"`);
      this.directories.add(directory);
      slash = key.indexOf("/", slash + 1);
    }
    this.files.add(key);
    return path;
  }
}

export function widgetFileDigests(files: Readonly<Record<string, string>>) {
  const { "widget.json": manifest = "", ...code } = files;
  return { manifestDigest: sha256Hex(manifest), codeDigest: sha256Hex(canonicalJson(code)) };
}
