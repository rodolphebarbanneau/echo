import {
  ECHO_RPC_METHODS,
  PENDING_REPORT_PAGE_SIZE,
  type Action,
  type OrchestratorWork,
  type PendingReportCursor,
  type WorkerResult,
} from "@echo/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { useReportAccess } from "./recoverySubjects";

export type ReportClient = Pick<
  EchoContextValue,
  "activeHostEnvironmentId" | "status" | "state" | "rpc" | "mutate"
> &
  Partial<Pick<EchoContextValue, "refreshSnapshot" | "retryConnection">>;

export function useDecisionReports(
  client: ReportClient,
  action: Action | null,
  {
    includePending = false,
    pendingCursor,
    selectedPendingId,
    revision = 0,
  }: {
    readonly includePending?: boolean;
    readonly pendingCursor?: PendingReportCursor | undefined;
    readonly selectedPendingId?: string | undefined;
    readonly revision?: number;
  } = {},
) {
  const { activeHostEnvironmentId, rpc, status } = client;
  const connected = status === "connected" && !!activeHostEnvironmentId;
  const access = useReportAccess(client.state, connected ? action : null);
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{
    key: string;
    access: typeof access;
    results: readonly WorkerResult[] | null;
    selected?: WorkerResult | undefined;
    next?: PendingReportCursor | null | undefined;
  }>();
  const actionId = action?.id;
  const spaceId = action?.spaceId;
  // Checking an item must not trigger a new lookup. Revalidate it with the
  // next page refresh or reconnect, even when it has moved past the cursor.
  const readSelection = useEffectEvent(() => (includePending ? selectedPendingId : undefined));
  const key = JSON.stringify([
    activeHostEnvironmentId,
    spaceId,
    actionId,
    action?.status,
    action?.createdAt,
    action?.resolvedAt,
    action?.resolution?.optionId,
    action?.resolution?.stopItems,
    includePending,
    pendingCursor,
    revision,
    version,
  ]);
  useEffect(() => {
    if (!spaceId || !actionId || !connected) return;
    let disposed = false;
    const selectedId = readSelection();
    void rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, {
      spaceId,
      actionId,
      ...(includePending ? { includePending: true } : {}),
      ...(pendingCursor ? { pendingCursor } : {}),
      ...(selectedId ? { selectedPendingId: selectedId } : {}),
    }).then(
      ({ results, nextPendingCursor, selectedPendingReport }) => {
        if (disposed) return;
        const selected =
          selectedPendingReport &&
          selectedPendingReport.id === selectedId &&
          !results.some((report) => report.id === selectedId)
            ? selectedPendingReport
            : undefined;
        setData({ key, access, results, next: nextPendingCursor, selected });
      },
      () => {
        if (!disposed) setData({ key, access, results: null });
      },
    );
    return () => {
      disposed = true;
    };
  }, [access, actionId, connected, includePending, key, pendingCursor, rpc, spaceId]);
  const results =
    connected && data?.key === key && data.access === access ? data.results : undefined;
  return {
    connected,
    results: results ?? [],
    selected:
      results && includePending && data?.selected?.id === selectedPendingId
        ? data?.selected
        : undefined,
    next: results && data?.next,
    olderHost:
      includePending && data?.next === undefined && results?.length === PENDING_REPORT_PAGE_SIZE,
    loading: !!action && (connected || status === "connecting") && results === undefined,
    error: !!action && status !== "connecting" && (!connected || results === null),
    retry: () => {
      if (!connected) void client.retryConnection?.();
      else setVersion((previous) => previous + 1);
    },
    reload: () => setVersion((previous) => previous + 1),
  };
}
