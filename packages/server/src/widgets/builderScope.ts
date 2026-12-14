import type { BoardId, SpaceId, WidgetRecord, WidgetSlug } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

export type WidgetBuildRequester =
  | { readonly scope: "root" }
  | { readonly scope: "space"; readonly spaceId: SpaceId };

// Widget code is shared across placements. A hidden placement or an outstanding
// placement request still makes a change visible outside the originating Space.
export function assertSpaceWidgetAccess(
  store: OrchestrationStore,
  spaceId: SpaceId,
  widget: WidgetRecord | null,
  target?: BoardId | null,
) {
  const owns = (id: BoardId) => store.boards.getBoard(id)?.spaceId === spaceId;
  if (store.getSpace(spaceId)?.status !== "active" || (target && !owns(target))) {
    throw new Error("Scope violation: Choose a board in an active Space.");
  }
  if (!widget) return;
  const delegated = store.boards.getBuilderSpace(widget.id);
  const placements = store.boards.listPlacements(widget.id);
  if (
    (delegated && delegated !== spaceId) ||
    (!delegated && !placements.length && !widget.pendingBoardId) ||
    (widget.pendingBoardId && !owns(widget.pendingBoardId)) ||
    placements.some((placement) => !owns(placement.boardId))
  ) {
    throw new Error("Scope violation: Ask Root to edit a shared or unplaced widget.");
  }
}

export function requireBuilderAccess(
  store: OrchestrationStore,
  slug: WidgetSlug,
  target?: BoardId | null,
) {
  const widget = store.boards.getWidgetBySlug(slug);
  const spaceId = widget && store.boards.getBuilderSpace(widget.id);
  if (spaceId) assertSpaceWidgetAccess(store, spaceId, widget, target);
  return spaceId;
}
