import * as Schema from "effect/Schema";
import {
  WidgetSlug,
  EchoRpcError,
  BUILTIN_WIDGET_DEFS,
  EMPTY_WIDGET_CONFIG_DIGEST,
  type BoardWidget,
} from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";

export function widgetConfigDigest(config: BoardWidget["config"]): string {
  return Object.keys(config).length === 0
    ? EMPTY_WIDGET_CONFIG_DIGEST
    : sha256Hex(canonicalJson(config));
}
export const BUILTIN_WIDGET_SLUGS: ReadonlySet<string> = new Set<string>(
  BUILTIN_WIDGET_DEFS.map((d) => d.slug),
);

export function isBuiltinWidgetSlug(slug: string): boolean {
  return BUILTIN_WIDGET_SLUGS.has(slug);
}

const isWidgetSlug = Schema.is(WidgetSlug);
export function isCustomWidgetSlug(value: string): value is WidgetSlug {
  return isWidgetSlug(value) && !isBuiltinWidgetSlug(value);
}

export function assertCustomWidgetSlug(slug: string): WidgetSlug {
  if (isBuiltinWidgetSlug(slug)) {
    throw new EchoRpcError({
      code: "forbidden",
      reason: `Built-in widget slug "${slug}" is reserved and cannot be modified or deleted.`,
    });
  }
  if (!isWidgetSlug(slug)) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Invalid widget slug: "${slug}".`,
    });
  }
  return slug;
}
