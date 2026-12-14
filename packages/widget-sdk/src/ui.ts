import type {
  WidgetAlertNode,
  WidgetAudioNode,
  WidgetAudioStation,
  WidgetBadgeNode,
  WidgetButtonNode,
  WidgetChartNode,
  WidgetEmptyNode,
  WidgetKvNode,
  WidgetListNode,
  WidgetNavAction,
  WidgetProgressNode,
  WidgetStackNode,
  WidgetStatNode,
  WidgetTableNode,
  WidgetTimelineNode,
  WidgetTone,
  WidgetUiNode,
} from "@echo/contracts";

export const ui = {
  badge(label: string, tone: WidgetTone = "neutral"): WidgetBadgeNode {
    return { type: "badge", label, tone };
  },
  stat(
    value: string,
    label: string,
    options?: { readonly delta?: string; readonly tone?: WidgetTone },
  ): WidgetStatNode {
    return {
      type: "stat",
      value,
      label,
      ...(options?.delta === undefined ? {} : { delta: options.delta }),
      ...(options?.tone === undefined ? {} : { tone: options.tone }),
    };
  },
  kv(items: WidgetKvNode["items"]): WidgetKvNode {
    return { type: "kv", items };
  },
  list(items: WidgetListNode["items"]): WidgetListNode {
    return { type: "list", items };
  },
  table(
    columns: ReadonlyArray<string>,
    rows: ReadonlyArray<ReadonlyArray<string>>,
  ): WidgetTableNode {
    return { type: "table", columns: [...columns], rows: rows.map((row) => [...row]) };
  },
  timeline(items: WidgetTimelineNode["items"]): WidgetTimelineNode {
    return { type: "timeline", items };
  },
  chart(
    variant: WidgetChartNode["variant"],
    values: ReadonlyArray<number>,
    options?: { readonly labels?: ReadonlyArray<string>; readonly unit?: string },
  ): WidgetChartNode {
    return {
      type: "chart",
      variant,
      values: [...values],
      ...(options?.labels === undefined ? {} : { labels: [...options.labels] }),
      ...(options?.unit === undefined ? {} : { unit: options.unit }),
    };
  },
  progress(label: string, value: number, detail?: string): WidgetProgressNode {
    return {
      type: "progress",
      label,
      value: Math.max(0, Math.min(100, value)),
      ...(detail === undefined ? {} : { detail }),
    };
  },
  alert(tone: WidgetTone, title: string, description?: string): WidgetAlertNode {
    return {
      type: "alert",
      tone,
      title,
      ...(description === undefined ? {} : { description }),
    };
  },
  empty(message: string): WidgetEmptyNode {
    return { type: "empty", message };
  },
  button(
    label: string,
    onPress: WidgetNavAction,
    variant?: WidgetButtonNode["variant"],
  ): WidgetButtonNode {
    return {
      type: "button",
      label,
      onPress,
      ...(variant === undefined ? {} : { variant }),
    };
  },
  audio(input: {
    readonly title: string;
    readonly subtitle?: string;
    readonly streamUrl: string;
    readonly stations?: ReadonlyArray<WidgetAudioStation>;
  }): WidgetAudioNode {
    return {
      type: "audio",
      title: input.title,
      streamUrl: input.streamUrl as WidgetAudioNode["streamUrl"],
      ...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
      ...(input.stations === undefined
        ? {}
        : {
            stations: input.stations.map((s) => ({
              label: s.label,
              streamUrl: s.streamUrl,
            })),
          }),
    };
  },
  stack(
    children: ReadonlyArray<WidgetUiNode>,
    options?: { readonly direction?: "vertical" | "horizontal"; readonly gap?: "sm" | "md" },
  ): WidgetStackNode {
    return {
      type: "stack",
      direction: options?.direction ?? "vertical",
      ...(options?.gap === undefined ? {} : { gap: options.gap }),
      children: [...children],
    };
  },
  row(children: ReadonlyArray<WidgetUiNode>, gap?: "sm" | "md"): WidgetStackNode {
    return {
      type: "stack",
      direction: "horizontal",
      ...(gap === undefined ? {} : { gap }),
      children: [...children],
    };
  },
} as const;
