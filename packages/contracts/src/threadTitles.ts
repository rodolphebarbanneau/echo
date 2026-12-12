/** Native Project and thread titles share the same scope-specific convention. */
export const ROOT_ORCHESTRATOR_TITLE = "Echo Orchestrator";
export const SPACE_ORCHESTRATOR_PREFIX = "Echo Orchestrator - ";
export const WIDGET_BUILDER_PREFIX = "Echo Widget - ";

export function orchestratorTitle(spaceName: string | null): string {
  return spaceName === null ? ROOT_ORCHESTRATOR_TITLE : SPACE_ORCHESTRATOR_PREFIX + spaceName.trim();
}

export function widgetBuilderTitle(title: string): string {
  return WIDGET_BUILDER_PREFIX + title.trim();
}
