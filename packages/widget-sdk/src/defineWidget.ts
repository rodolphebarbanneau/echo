import type { WidgetUiNode } from "@echo/contracts";
import type { WidgetContext, WidgetRenderOptions } from "./context.ts";

export interface WidgetDefinition<TData = unknown, TConfig = Record<string, unknown>> {
  readonly read: (ctx: WidgetContext<TConfig>) => Promise<TData> | TData;
  readonly render: (data: TData, options: WidgetRenderOptions<TConfig>) => WidgetUiNode;
}

export function defineWidget<TData, TConfig = Record<string, unknown>>(
  definition: WidgetDefinition<TData, TConfig>,
): WidgetDefinition<TData, TConfig> {
  return definition;
}
