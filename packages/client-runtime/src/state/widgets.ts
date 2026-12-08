import type {
  WidgetApproval,
  WidgetId,
  WidgetRecord,
  WidgetSize,
  WidgetSnapshot,
} from "@echo/contracts";
import { widgetSnapshotKey, type EchoClientState } from "../sync/changeFeed.ts";

export function selectAllWidgets(state: EchoClientState): ReadonlyArray<WidgetRecord> {
  return [...state.widgets.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

export function selectWidgetById(
  state: EchoClientState,
  widgetId: WidgetId,
): WidgetRecord | null {
  return state.widgets.get(widgetId) ?? null;
}

export function selectWidgetSnapshot(
  state: EchoClientState,
  widgetId: WidgetId,
  size: WidgetSize,
  configDigest = "default",
): WidgetSnapshot | null {
  return state.widgetSnapshots.get(widgetSnapshotKey(widgetId, size, configDigest)) ?? null;
}

export function selectWidgetApproval(
  state: EchoClientState,
  widgetId: WidgetId,
): WidgetApproval | null {
  return state.widgetApprovals.find((a) => a.widgetId === widgetId && a.revokedAt === null) ?? null;
}
