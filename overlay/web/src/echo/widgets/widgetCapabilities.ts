import { WidgetManifest, type WidgetCapabilities } from "@echo/contracts";
import * as Schema from "effect/Schema";

export interface CapabilityChip {
  readonly key: string;
  readonly label: string;
  readonly variant: "secondary" | "warning" | "error";
}

export interface ParsedManifestPreview {
  readonly manifest: WidgetManifest;
  readonly chips: ReadonlyArray<CapabilityChip>;
}

export const WIDGET_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function isValidWidgetSlug(slug: string): boolean {
  return WIDGET_SLUG_PATTERN.test(slug);
}

/**
 * Extracts human-readable capability badges with trust severity tiers:
 * - local read (`t3Read`, `echoRead`): secondary
 * - network / MCP (`http`, `mcp`): warning
 * - host execution (`exec`): error
 */
export function extractCapabilityChips(
  caps: WidgetCapabilities | undefined,
): ReadonlyArray<CapabilityChip> {
  if (!caps) return [];
  const chips: Array<CapabilityChip> = [];
  if (caps.t3Read) {
    chips.push({ key: "t3Read", label: "t3Read", variant: "secondary" });
  }
  if (caps.echoRead) {
    chips.push({ key: "echoRead", label: "echoRead", variant: "secondary" });
  }
  for (const url of caps.http ?? []) {
    let host = url;
    try {
      host = new URL(url).host || url;
    } catch {
      // Keep original URL string if malformed
    }
    chips.push({ key: `http:${url}`, label: `http: ${host}`, variant: "warning" });
  }
  for (const mcp of caps.mcp ?? []) {
    chips.push({
      key: `mcp:${mcp.server}:${mcp.tool}`,
      label: `mcp: ${mcp.server}.${mcp.tool}`,
      variant: "warning",
    });
  }
  for (const exec of caps.exec ?? []) {
    chips.push({
      key: `exec:${exec.command}`,
      label: `exec: ${exec.command}`,
      variant: "error",
    });
  }
  return chips;
}

const decodeManifest = Schema.decodeUnknownSync(WidgetManifest);

/** A malformed preview must never look like a widget with no privileged capabilities. */
export function parseManifestPreview(manifestJson: string): ParsedManifestPreview | null {
  try {
    const manifest = decodeManifest(JSON.parse(manifestJson));
    return { manifest, chips: extractCapabilityChips(manifest.capabilities) };
  } catch {
    return null;
  }
}
