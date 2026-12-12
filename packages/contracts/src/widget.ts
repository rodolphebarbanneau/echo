import { ProjectIconOverride, TrimmedString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { BuiltinWidgetSlug, WidgetSize } from "./board.ts";
import {
  ActionId,
  BoardId,
  SpaceId,
  GoalId,
  IsoDateTime,
  NonNegativeInt,
  ScopedThreadRef,
  ThreadId,
  TrimmedNonEmptyString,
  WidgetId,
  WidgetSlug,
} from "./ids.ts";

export const WIDGET_LIMITS = {
  readCpuMs: 2_000,
  readWallMs: 10_000,
  renderMs: 200,
  memoryBytes: 32 * 1024 * 1024,
  dataBytes: 256 * 1024,
  treeBytes: 128 * 1024,
  treeNodes: 2_000,
  minRefreshSeconds: 30,
  defaultRefreshSeconds: 300,
  maxConcurrentRefreshes: 4,
  maxTitleLength: 100,
  maxDescriptionLength: 300,
  maxImportFiles: 50,
  maxImportBytes: 1024 * 1024,
} as const;

export const WidgetTone = Schema.Literals([
  "neutral",
  "ok",
  "run",
  "warn",
  "bad",
  "muted",
]);
export type WidgetTone = typeof WidgetTone.Type;

export const SafeHttpUrl = Schema.String.check(
  Schema.makeFilter(
    (value: string) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
      } catch {
        return false;
      }
    },
    { expected: "an http: or https: URL" },
  ),
);
export type SafeHttpUrl = typeof SafeHttpUrl.Type;

export const WidgetNavAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("open_thread"),
    threadRef: ScopedThreadRef,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_action"),
    actionId: ActionId,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_goal"),
    spaceId: SpaceId,
    goalId: GoalId,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_url"),
    url: SafeHttpUrl,
  }),
  Schema.Struct({
    kind: Schema.Literal("refresh"),
  }),
  Schema.Struct({
    kind: Schema.Literal("ask_orchestrator"),
    prompt: TrimmedNonEmptyString,
  }),
]);
export type WidgetNavAction = typeof WidgetNavAction.Type;

export const WidgetBadgeNode = Schema.Struct({
  type: Schema.Literal("badge"),
  label: Schema.String,
  tone: WidgetTone,
});
export type WidgetBadgeNode = typeof WidgetBadgeNode.Type;

export const WidgetStatNode = Schema.Struct({
  type: Schema.Literal("stat"),
  value: Schema.String,
  label: Schema.String,
  delta: Schema.optionalKey(Schema.String),
  tone: Schema.optionalKey(WidgetTone),
});
export type WidgetStatNode = typeof WidgetStatNode.Type;

export const WidgetKvNode = Schema.Struct({
  type: Schema.Literal("kv"),
  items: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      value: Schema.String,
      tone: Schema.optionalKey(WidgetTone),
    }),
  ),
});
export type WidgetKvNode = typeof WidgetKvNode.Type;

export const WidgetListNode = Schema.Struct({
  type: Schema.Literal("list"),
  items: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      subtitle: Schema.optionalKey(Schema.String),
      badge: Schema.optionalKey(WidgetBadgeNode),
      meta: Schema.optionalKey(Schema.String),
      onPress: Schema.optionalKey(WidgetNavAction),
    }),
  ),
});
export type WidgetListNode = typeof WidgetListNode.Type;

export const WidgetTableNode = Schema.Struct({
  type: Schema.Literal("table"),
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
});
export type WidgetTableNode = typeof WidgetTableNode.Type;

export const WidgetTimelineNode = Schema.Struct({
  type: Schema.Literal("timeline"),
  items: Schema.Array(
    Schema.Struct({
      time: Schema.String,
      title: Schema.String,
      subtitle: Schema.optionalKey(Schema.String),
      tone: Schema.optionalKey(WidgetTone),
      onPress: Schema.optionalKey(WidgetNavAction),
    }),
  ),
});
export type WidgetTimelineNode = typeof WidgetTimelineNode.Type;

export const WidgetChartNode = Schema.Struct({
  type: Schema.Literal("chart"),
  variant: Schema.Literals(["sparkline", "line", "bar"]),
  values: Schema.Array(Schema.Finite),
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  unit: Schema.optionalKey(Schema.String),
});
export type WidgetChartNode = typeof WidgetChartNode.Type;

export const WidgetProgressNode = Schema.Struct({
  type: Schema.Literal("progress"),
  label: Schema.String,
  value: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  detail: Schema.optionalKey(Schema.String),
});
export type WidgetProgressNode = typeof WidgetProgressNode.Type;

export const WidgetAlertNode = Schema.Struct({
  type: Schema.Literal("alert"),
  tone: WidgetTone,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type WidgetAlertNode = typeof WidgetAlertNode.Type;

export const WidgetEmptyNode = Schema.Struct({
  type: Schema.Literal("empty"),
  message: Schema.String,
});
export type WidgetEmptyNode = typeof WidgetEmptyNode.Type;

export const WidgetButtonNode = Schema.Struct({
  type: Schema.Literal("button"),
  label: Schema.String,
  variant: Schema.optionalKey(Schema.Literals(["default", "outline", "ghost"])),
  onPress: WidgetNavAction,
});
export type WidgetButtonNode = typeof WidgetButtonNode.Type;

export const WidgetAudioStation = Schema.Struct({
  label: TrimmedNonEmptyString,
  streamUrl: SafeHttpUrl,
});
export type WidgetAudioStation = typeof WidgetAudioStation.Type;

export const WidgetAudioNode = Schema.Struct({
  type: Schema.Literal("audio"),
  title: TrimmedNonEmptyString,
  subtitle: Schema.optionalKey(Schema.String),
  streamUrl: SafeHttpUrl,
  stations: Schema.optionalKey(Schema.Array(WidgetAudioStation)),
});
export type WidgetAudioNode = typeof WidgetAudioNode.Type;

export const WidgetLeafNode = Schema.Union([
  WidgetBadgeNode,
  WidgetStatNode,
  WidgetKvNode,
  WidgetListNode,
  WidgetTableNode,
  WidgetTimelineNode,
  WidgetChartNode,
  WidgetProgressNode,
  WidgetAlertNode,
  WidgetEmptyNode,
  WidgetButtonNode,
  WidgetAudioNode,
]);
export type WidgetLeafNode = typeof WidgetLeafNode.Type;

export interface WidgetStackNode {
  readonly type: "stack";
  readonly direction: "vertical" | "horizontal";
  readonly gap?: "sm" | "md";
  readonly children: ReadonlyArray<WidgetUiNode>;
}

export type WidgetUiNode = WidgetLeafNode | WidgetStackNode;

export interface WidgetStackNodeEncoded {
  readonly type: "stack";
  readonly direction: "vertical" | "horizontal";
  readonly gap?: "sm" | "md";
  readonly children: ReadonlyArray<WidgetUiNodeEncoded>;
}

export type WidgetUiNodeEncoded = (typeof WidgetLeafNode)["Encoded"] | WidgetStackNodeEncoded;

export const WidgetUiNode: Schema.Codec<WidgetUiNode, WidgetUiNodeEncoded> = Schema.suspend(() =>
  Schema.Union([
    WidgetLeafNode,
    Schema.Struct({
      type: Schema.Literal("stack"),
      direction: Schema.Literals(["vertical", "horizontal"]),
      gap: Schema.optionalKey(Schema.Literals(["sm", "md"])),
      children: Schema.Array(WidgetUiNode),
    }),
  ]),
);

export const WidgetExecSpec = Schema.Struct({
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String),
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 30_000 })),
  maxOutputBytes: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 256 * 1024 })),
});
export type WidgetExecSpec = typeof WidgetExecSpec.Type;

export const WidgetMcpToolSpec = Schema.Struct({
  server: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
});
export type WidgetMcpToolSpec = typeof WidgetMcpToolSpec.Type;

export const WidgetCapabilities = Schema.Struct({
  t3Read: Schema.optionalKey(Schema.Boolean),
  echoRead: Schema.optionalKey(Schema.Boolean),
  http: Schema.optionalKey(Schema.Array(SafeHttpUrl)),
  mcp: Schema.optionalKey(Schema.Array(WidgetMcpToolSpec)),
  exec: Schema.optionalKey(Schema.Array(WidgetExecSpec)),
});
export type WidgetCapabilities = typeof WidgetCapabilities.Type;

/** User presentation overrides are independent of builder-owned files and capability grants. */
export const WidgetAppearance = Schema.Struct({
  icon: Schema.optionalKey(ProjectIconOverride),
  title: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(WIDGET_LIMITS.maxTitleLength)),
  ),
  description: Schema.optionalKey(
    TrimmedString.check(Schema.isMaxLength(WIDGET_LIMITS.maxDescriptionLength)),
  ),
});
export type WidgetAppearance = typeof WidgetAppearance.Type;

export const WidgetManifest = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: WidgetSlug,
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  icon: Schema.Union([Schema.String, ProjectIconOverride]),
  sizes: Schema.Array(WidgetSize),
  defaultSize: WidgetSize,
  refreshSeconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(WIDGET_LIMITS.minRefreshSeconds),
  ),
  capabilities: WidgetCapabilities,
});
export type WidgetManifest = typeof WidgetManifest.Type;

export const WidgetKind = Schema.Literals(["builtin", "custom"]);
export type WidgetKind = typeof WidgetKind.Type;

export const WidgetOrigin = Schema.Literals(["local", "imported"]);
export type WidgetOrigin = typeof WidgetOrigin.Type;

export const WidgetStatus = Schema.Literals([
  "building",
  "ok",
  "needs_approval",
  "invalid",
  "disabled",
]);
export type WidgetStatus = typeof WidgetStatus.Type;

export const AnyWidgetSlug = Schema.Union([WidgetSlug, BuiltinWidgetSlug]);
export type AnyWidgetSlug = typeof AnyWidgetSlug.Type;

export const WidgetRecord = Schema.Struct({
  id: WidgetId,
  kind: WidgetKind,
  slug: AnyWidgetSlug,
  origin: WidgetOrigin,
  status: WidgetStatus,
  manifest: Schema.NullOr(WidgetManifest),
  appearance: Schema.optionalKey(Schema.NullOr(WidgetAppearance)),
  manifestDigest: Schema.String,
  codeDigest: Schema.String,
  gitCommitSha: Schema.NullOr(Schema.String),
  builderThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  pendingBoardId: Schema.optionalKey(Schema.NullOr(BoardId)),
  buildPrompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  updatedAt: IsoDateTime,
});
export type WidgetRecord = typeof WidgetRecord.Type;

export function widgetDisplayTitle(widget: WidgetRecord): string {
  return widget.appearance?.title ?? widget.manifest?.title ?? widget.slug;
}

export const WidgetApproval = Schema.Struct({
  widgetId: WidgetId,
  capabilitiesDigest: Schema.String,
  codeDigest: Schema.NullOr(Schema.String),
  approvedBySessionId: Schema.String,
  approvedAt: IsoDateTime,
  revokedAt: Schema.NullOr(IsoDateTime),
});
export type WidgetApproval = typeof WidgetApproval.Type;

export const WidgetSnapshot = Schema.Struct({
  widgetId: WidgetId,
  size: WidgetSize,
  configDigest: Schema.String,
  tree: Schema.NullOr(WidgetUiNode),
  data: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  refreshedAt: IsoDateTime,
  durationMs: NonNegativeInt,
});
export type WidgetSnapshot = typeof WidgetSnapshot.Type;

export const WidgetHistoryEntry = Schema.Struct({
  commitSha: Schema.String,
  message: Schema.String,
  at: IsoDateTime,
});
export type WidgetHistoryEntry = typeof WidgetHistoryEntry.Type;

export const WidgetCheckResult = Schema.Struct({
  ok: Schema.Boolean,
  errors: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  sizesChecked: Schema.Array(WidgetSize),
});
export type WidgetCheckResult = typeof WidgetCheckResult.Type;

export function countWidgetTreeNodes(node: WidgetUiNode): number {
  if (node.type === "stack") {
    let total = 1;
    for (const child of node.children) {
      total += countWidgetTreeNodes(child);
    }
    return total;
  }
  return 1;
}

export function capabilitiesRequireApproval(capabilities: WidgetCapabilities): {
  readonly needsSettingsWrite: boolean;
  readonly needsTerminalOperate: boolean;
  readonly bindsCodeDigest: boolean;
} {
  const hasHttp = (capabilities.http?.length ?? 0) > 0;
  const hasMcp = (capabilities.mcp?.length ?? 0) > 0;
  const hasExec = (capabilities.exec?.length ?? 0) > 0;
  return {
    needsSettingsWrite: hasHttp || hasMcp,
    needsTerminalOperate: hasExec,
    bindsCodeDigest: hasHttp || hasMcp || hasExec,
  };
}
