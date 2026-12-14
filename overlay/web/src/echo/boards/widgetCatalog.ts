import {
  BUILTIN_WIDGET_DEFS,
  type BuiltinWidgetSlug,
  type WidgetSize,
  widgetDisplayTitle,
  type WidgetRecord,
} from "@echo/contracts";

interface BuiltinWidgetMeta {
  readonly title: string;
  readonly description: string;
  readonly defaultSize: WidgetSize;
  readonly scopes: "both" | "root" | "space";
  readonly bare?: boolean;
}

const builtinPresentation: Record<BuiltinWidgetSlug, Omit<BuiltinWidgetMeta, "defaultSize">> = {
  brief: {
    title: "Brief",
    description: "What waits, what landed, and where to start",
    scopes: "both",
    bare: true,
  },
  by_space: {
    title: "By space",
    description: "Each space in one line: waiting actions, active threads, and lead goal",
    scopes: "root",
  },
  goals: {
    title: "Goals",
    description: "Every goal, check progress, due dates, and continuous loops",
    scopes: "space",
  },
  in_progress: {
    title: "In progress",
    description: "Live work threads running across your fleet",
    scopes: "both",
  },
  landed: {
    title: "Landed",
    description: "Completed pull requests merged by you or within your rules",
    scopes: "both",
  },
  handled_for_you: {
    title: "Recent decisions",
    description:
      "Actions decided by you or handled automatically by Echo, each auditable and undoable",
    scopes: "both",
  },
  pull_requests: {
    title: "Pull requests",
    description: "Tracked pull requests and PR-linked checks",
    scopes: "both",
  },
  builds: {
    title: "Builds & checks",
    description: "CI and command verifiers across your goals",
    scopes: "both",
  },
  usage_and_limits: {
    title: "Usage & limits",
    description: "AI provider limits, reset times, token usage, and estimated cost",
    scopes: "root",
  },
  where_it_works: {
    title: "Where it works",
    description: "Connected environments, roles, and linked repositories",
    scopes: "both",
  },
  rules: {
    title: "Space rules",
    description: "How far the orchestrator goes by itself in this space",
    scopes: "space",
  },
};

export const BUILTIN_WIDGET_META = Object.fromEntries(
  BUILTIN_WIDGET_DEFS.map(({ slug, defaultSize }) => [
    slug,
    { ...builtinPresentation[slug], defaultSize },
  ]),
) as Record<BuiltinWidgetSlug, BuiltinWidgetMeta>;

export function getWidgetTitle(widget: WidgetRecord) {
  return widget.kind === "builtin" ? getBuiltinTitle(widget.slug) : widgetDisplayTitle(widget);
}
export function getBuiltinTitle(slug: string): string {
  return BUILTIN_WIDGET_META[slug as BuiltinWidgetSlug]?.title ?? slug;
}

/** Availability differs from the default board template. A Space default
 * can also be added by hand to a Root board. */
export function supportsWidgetScope(
  widget: Pick<WidgetRecord, "kind" | "slug">,
  scope: "root" | "space",
): boolean {
  if (widget.kind !== "builtin") return true;
  const meta = BUILTIN_WIDGET_META[widget.slug as BuiltinWidgetSlug];
  return !meta || meta.scopes === "both" || meta.scopes === scope;
}
export function getActionableStatusBadge(
  status: WidgetRecord["status"],
): { readonly label: string; readonly variant: "warning" | "error" | "secondary" } | null {
  switch (status) {
    case "needs_approval":
      return { label: "Needs approval", variant: "warning" };
    case "invalid":
      return { label: "Error", variant: "error" };
    case "disabled":
      return { label: "Disabled", variant: "secondary" };
    case "building":
    case "ok":
      return null;
  }
}
