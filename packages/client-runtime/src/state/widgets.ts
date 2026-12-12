import {
  EMPTY_WIDGET_CONFIG_DIGEST,
  type WidgetApproval,
  type WidgetId,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSnapshot,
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
  configDigest = EMPTY_WIDGET_CONFIG_DIGEST,
): WidgetSnapshot | null {
  return state.widgetSnapshots.get(widgetSnapshotKey(widgetId, size, configDigest)) ?? null;
}

/** A different size can stand in during resize. A different configuration
 * can refer to an entirely different Space or Project. */
export function selectWidgetDisplaySnapshot(
  state: EchoClientState,
  widgetId: WidgetId,
  size: WidgetSize,
  configDigest = EMPTY_WIDGET_CONFIG_DIGEST,
): WidgetSnapshot | null {
  const exact = selectWidgetSnapshot(state, widgetId, size, configDigest);
  if (exact) return exact;
  let fallback: WidgetSnapshot | null = null;
  for (const snapshot of state.widgetSnapshots.values()) {
    if (snapshot.widgetId !== widgetId || snapshot.configDigest !== configDigest) continue;
    if (!fallback || snapshot.refreshedAt > fallback.refreshedAt) {
      fallback = snapshot;
    }
  }
  return fallback;
}

export function selectWidgetApproval(
  state: EchoClientState,
  widgetId: WidgetId,
): WidgetApproval | null {
  return state.widgetApprovals.find((a) => a.widgetId === widgetId && a.revokedAt === null) ?? null;
}
