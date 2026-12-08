import type {
  WidgetApproval,
  WidgetId,
  WidgetRecord,
  WidgetSize,
  WidgetSnapshot,
} from "@echo/contracts";
import { widgetSnapshotKey, type EchoClientState } from "../sync/changeFeed.ts";

// SHA-256 hex digest of canonical JSON "{}" used by WidgetRunner for default empty config.
const EMPTY_CONFIG_DIGEST =
  "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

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
  configDigest?: string,
): WidgetSnapshot | null {
  if (configDigest !== undefined) {
    const exact = state.widgetSnapshots.get(widgetSnapshotKey(widgetId, size, configDigest));
    if (exact) return exact;
  }

  const defaultMatch =
    state.widgetSnapshots.get(widgetSnapshotKey(widgetId, size, EMPTY_CONFIG_DIGEST)) ??
    state.widgetSnapshots.get(widgetSnapshotKey(widgetId, size, "default"));
  if (defaultMatch) return defaultMatch;

  let fallback: WidgetSnapshot | null = null;
  for (const snapshot of state.widgetSnapshots.values()) {
    if (snapshot.widgetId !== widgetId || snapshot.size !== size) continue;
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
