import type { ProjectIconOverride } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { cn, LucideLookup, NativeMonogram, projectIconColorClassName } from "../t3";

/** Shared rendering for the native icon picker's three kinds of selection. */
export function IdentityGlyph({
  icon,
  size,
  fallback,
}: {
  readonly icon: ProjectIconOverride;
  readonly size: number;
  readonly fallback: ReactNode;
}) {
  switch (icon.kind) {
    case "emoji":
      return <span style={{ fontSize: size * 0.84 }}>{icon.emoji}</span>;
    case "monogram":
      return <NativeMonogram text={icon.text} color={icon.color} className="size-full" />;
    case "lucide": {
      const className = cn("size-full", projectIconColorClassName(icon.color));
      return (
        <LucideLookup name={icon.name} fallback={fallback}>
          {(glyph) => (glyph ? createElement(glyph, { className }) : fallback)}
        </LucideLookup>
      );
    }
  }
}
