import { ECHO_RPC_METHODS, type OrchestratorWork, type SpaceId } from "@echo/contracts";
import { useEffect, useEffectEvent, useState } from "react";
import { useEcho } from "../EchoProvider";
import { sessionKey } from "./threadSession";

/** Poll only a visible scope. Fleet status can change without a new Action or native subscription. */
export function useOrchestratorWork(spaceId: SpaceId | null, background: boolean) {
  const { activeHostEnvironmentId, rpc, status, state } = useEcho();
  const key = sessionKey(activeHostEnvironmentId, spaceId);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    work: OrchestratorWork | null;
    error: boolean;
  } | null>(null);
  const read = useEffectEvent(() =>
    rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, { spaceId }),
  );
  const limits = spaceId === null ? state.rootBudgets : state.policies.get(spaceId)?.budgets;
  const currentSources = useEffectEvent(() => [
    state.actions,
    state.threadAssignments,
    state.managedThreads,
    state.checks,
    limits,
  ]);
  const connected = !!activeHostEnvironmentId && status === "connected" && !background;
  useEffect(() => {
    if (!connected) return;
    // Drop a response if an accepted mutation changed its authority or
    // contents between the RPC and the next effect cleanup.
    const sources = [
      state.actions,
      state.threadAssignments,
      state.managedThreads,
      state.checks,
      limits,
    ];
    let disposed = false;
    let timer: number | undefined;
    let running = false;
    const refresh = async () => {
      if (disposed || running || document.hidden) return;
      running = true;
      try {
        const work = await read();
        if (!disposed && currentSources().every((value, i) => value === sources[i]))
          setSnapshot({ key, work, error: false });
      } catch {
        if (!disposed) setSnapshot({ key, work: null, error: true });
      } finally {
        running = false;
        if (!disposed) timer = window.setTimeout(() => void refresh(), 8000);
      }
    };
    const visible = () => {
      window.clearTimeout(timer);
      if (!document.hidden) void refresh();
    };
    timer = window.setTimeout(() => void refresh(), 120);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [
    connected,
    key,
    state.actions,
    state.threadAssignments,
    state.managedThreads,
    state.checks,
    limits,
  ]);
  return connected && snapshot?.key === key
    ? snapshot
    : { work: null, error: status === "unavailable" };
}
