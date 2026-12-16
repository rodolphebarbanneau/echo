import type { ScopedThreadRef } from "@echo/contracts";
import { useRouterState } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import {
  scopeThreadRef,
  scopedThreadKey,
  useQuietThreadProjection,
  useQuietThreadShell,
  useRightPanelStore,
} from "../t3";
import {
  isSideChatOf,
  orchestratorThreadDestination,
  orchestratorThreadEntry,
} from "./orchestratorThread";

/** Native links can point at the child itself or open a tab and then point
 * at its parent. Replace that one history entry, leaving ordinary routes alone. */
export function useOrchestratorRedirect(target: ScopedThreadRef | null) {
  const { activeHostEnvironmentId: host, state, isInitialLoading } = useEcho();
  const navigating = useRouterState({ select: (s) => target !== null && s.isLoading });
  const ref = target?.environmentId === host ? target : null;
  const shell = useQuietThreadShell(ref);
  const detail = useQuietThreadProjection(shell ? null : ref);
  const thread = shell ?? detail?.projection.thread;
  const entry = ref && orchestratorThreadEntry(state, host, ref, thread?.lineage);
  const panelThreadId = useRightPanelStore((s) => {
    if (!entry || entry.sideChatId) return null;
    const panel = s.byThreadKey[scopedThreadKey(entry)];
    const active = panel?.isOpen && panel.surfaces.find((tab) => tab.id === panel.activeSurfaceId);
    return active && active.kind === "thread" ? active.threadId : null;
  });
  const child = useQuietThreadShell(
    entry && panelThreadId ? scopeThreadRef(entry.environmentId, panelThreadId) : null,
  );
  // Keep the native project header out of the first frame on a cold link.
  // Reserved IDs only delay rendering until Echo can confirm ownership.
  if (
    ref &&
    isInitialLoading &&
    (thread?.projectId?.startsWith("echo_internal_") ||
      ref.threadId.startsWith("thr_clarification_") ||
      ref.threadId.startsWith("thr_echo_"))
  )
    return "pending";
  if (!entry) return null;
  if (navigating) return "pending";
  if (
    panelThreadId &&
    !child &&
    [...state.actions.values()].some(
      (action) => action.spaceId === entry.spaceId && action.sideChatThreadId === panelThreadId,
    )
  )
    return orchestratorThreadDestination({ ...entry, sideChatId: panelThreadId });
  return orchestratorThreadDestination(
    child && isSideChatOf(child.lineage, entry.threadId)
      ? { ...entry, sideChatId: child.id }
      : entry,
  );
}
