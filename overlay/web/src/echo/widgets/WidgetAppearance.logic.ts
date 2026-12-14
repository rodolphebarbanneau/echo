import type { WidgetAppearance, WidgetRecord } from "@echo/contracts";

export function normalizeWidgetAppearance(input: WidgetAppearance | null): WidgetAppearance | null {
  const title = input?.title?.trim();
  const description = input?.description?.trim();
  // An explicitly empty description hides the default. Missing fields follow future builds.
  if (!input?.icon && !title && description === undefined) return null;
  return {
    ...(input?.icon ? { icon: input.icon } : {}),
    ...(title ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

export function widgetDescription(
  widget: Pick<WidgetRecord, "appearance" | "manifest" | "buildPrompt">,
) {
  return (
    widget.appearance?.description ??
    widget.manifest?.description ??
    (widget.manifest ? "" : (widget.buildPrompt ?? ""))
  );
}
