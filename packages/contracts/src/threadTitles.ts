/** Native Project and thread titles share the same scope-specific convention. */
export const ROOT_ORCHESTRATOR_TITLE = "Echo Orchestrator";
export const SPACE_ORCHESTRATOR_PREFIX = "Echo Orchestrator - ";
export const WIDGET_BUILDER_PREFIX = "Echo Widget - ";

export function orchestratorTitle(spaceName: string | null): string {
  return spaceName === null
    ? ROOT_ORCHESTRATOR_TITLE
    : SPACE_ORCHESTRATOR_PREFIX + spaceName.trim();
}

export function widgetBuilderTitle(title: string): string {
  return WIDGET_BUILDER_PREFIX + title.trim();
}

// Native titles can be absent, or be a scoped identifier supplied as a fallback.
// Keep identifiers for routing and never substitute them for a worker's name.
const threadReference = /\bthread:[\w-]+:\S+/iu;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;

export function workerThreadTitle(
  title: string | null | undefined,
  threadId: string | null | undefined,
): string | null {
  const name = title?.trim().replace(/\s+/gu, " ");
  if (
    !name ||
    name === threadId ||
    name === "Untitled thread" ||
    name === "New thread" ||
    threadReference.test(name) ||
    uuid.test(name)
  ) {
    return null;
  }
  return name;
}
