import { EchoRpcError, type EnvironmentId, type ThreadId } from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { T3Gateway, GatewayThreadShell } from "../fleet/T3Gateway.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { newId, sha256Hex } from "../recordIdentity.ts";
import { requireRpcString, type RpcRequest } from "./rpc.ts";

interface AutomationServices {
  readonly store: OrchestrationStore;
  readonly host: EchoHost;
  readonly gateway: T3Gateway;
  readonly hold: (interrupt: boolean) => void;
  readonly onOrchestratorStopped: (threadId: ThreadId) => void;
  readonly resume: () => void;
}

function active(shell: GatewayThreadShell) {
  return (
    shell.status === "working" ||
    shell.status === "waiting" ||
    shell.activeRunId ||
    shell.hasPendingWork ||
    shell.hasStopTargets ||
    shell.pendingRequests.length > 0 ||
    shell.runningSubagentCount
  );
}

// Capture ownership before discovery. A reassignment, even away and back to
// the same Space, invalidates the target while a remote request is in flight.
async function interruptWorkspace(
  { store, host, gateway, onOrchestratorStopped }: AutomationServices,
  actor: string,
  pauseId: string,
) {
  const failures: string[] = [];
  // Allow in-flight launch receipts to register so a worker accepted just
  // before the pause is not missed. A stalled machine cannot block all others.
  if (!(await store.automationDispatches.drain(5000)))
    failures.push("Some commands are still being confirmed. Retry Stop all.");
  const targets = new Map<EnvironmentId, Map<ThreadId, number | null>>();
  targets.set(
    host.masterEnvironmentId,
    new Map([...store.internalThreadIds()].map((id) => [id, null])),
  );
  for (const worker of store.listManagedThreads()) {
    if (!worker.managed) continue;
    const owner = store.getThreadAssignment(worker.environmentId, worker.threadId);
    if (!owner || owner.spaceId !== worker.spaceId) continue;
    const group = targets.get(worker.environmentId) ?? new Map<ThreadId, number | null>();
    group.set(worker.threadId, owner.revision);
    targets.set(worker.environmentId, group);
  }

  let interrupted = 0;
  await Promise.all(
    [...targets].map(async ([environmentId, group]) => {
      const machineInfo = store.fleet.getEnvironment(environmentId);
      if (machineInfo?.status === "removed" || machineInfo?.status === "revocation_pending") return;
      const machine = machineInfo?.name ?? "Worker machine";
      let threads: readonly GatewayThreadShell[];
      try {
        // One fresh snapshot per machine. A stale mirror can miss a newly started turn.
        threads = (await gateway.pollShellDelta(environmentId, 0)).threads;
      } catch {
        failures.push(machine + " couldn’t be reached. Check the connection and stop again.");
        return;
      }
      // A coordinator rotated during a turn can still own native background work.
      const internal = (shell: GatewayThreadShell) =>
        environmentId === host.masterEnvironmentId && shell.projectId?.startsWith("echo_internal_");
      if (environmentId === host.masterEnvironmentId) {
        for (const thread of threads) if (internal(thread)) group.set(thread.threadId, null);
      }
      // Stop live work first. T3 hides held runs from shell status after thread.stop.
      const pending = threads
        .filter(
          (s) =>
            s.environmentId === environmentId &&
            group.has(s.threadId) &&
            (active(s) ||
              (s.mayHaveHeldRuns ??
                (s.latestRunStopRequested || s.status === "idle" || s.status === "cancelled"))),
        )
        .sort((a, b) => Number(Boolean(active(a))) - Number(Boolean(active(b))));
      const drain = async () => {
        for (let shell = pending.pop(); shell; shell = pending.pop()) {
          const target = shell;
          const { threadId, title } = target;
          const revision = group.get(threadId);
          const current = () => {
            if (!store.database.db.isOpen || store.automationPause !== pauseId) return false;
            if (revision === null)
              return internal(target) || store.internalThreadIds().has(threadId);
            const worker = store.getManagedThread(environmentId, threadId);
            const owner = store.getThreadAssignment(environmentId, threadId);
            return (
              !!worker?.managed && owner?.spaceId === worker.spaceId && owner?.revision === revision
            );
          };
          const checkOwner = () => {
            if (!current()) throw new Error("Worker ownership changed.");
          };
          try {
            if (!current()) continue;
            if (!gateway.stopManagedThread) throw new Error("Stop unavailable");
            const commandId =
              "cmd_echo_stop_" + sha256Hex(JSON.stringify([pauseId, environmentId, threadId]));
            const heldOnly = !active(target);
            const cancelled = await gateway.stopManagedThread(target, commandId, checkOwner, {
              heldOnly,
              polledSession: machineInfo,
            });
            if (heldOnly && !cancelled) continue;
            interrupted++;
            if (revision === null && current()) onOrchestratorStopped(threadId);
            const runId =
              target.activeRunId ??
              (target.status === "working" || target.status === "waiting"
                ? target.latestRunId
                : null);
            if (runId && revision !== null && current())
              store.recordWorkerStop(environmentId, threadId, runId, actor);
          } catch {
            if (current()) failures.push(machine + " · " + (title || "Untitled thread"));
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(pending.length, 6) }, drain));
    }),
  );
  return { paused: true, pauseId, interrupted, failures };
}

export function automationControl(services: AutomationServices) {
  const { store } = services;
  const { automationDispatches } = store;
  return async ({ actor, payload, commit }: RpcRequest) => {
    const operation = requireRpcString(payload, "operation");
    requireRpcString(payload, "mutationId");
    if (automationDispatches.stopping)
      throw new EchoRpcError({ code: "conflict", reason: "Stop all is still in progress." });
    if (operation === "resume") {
      const expectedPause = requireRpcString(payload, "pauseId");
      if (!store.automationPause || expectedPause !== store.automationPause)
        throw new EchoRpcError({
          code: "conflict",
          reason: "The pause changed. Refresh before resuming.",
        });
      const result = commit(() => {
        store.setAutomationPause(actor, null);
        return { paused: false, pauseId: null, interrupted: 0, failures: [] };
      });
      services.resume();
      return result;
    }
    if (operation !== "pause" && operation !== "stop")
      throw new EchoRpcError({ code: "invalid_input", reason: "Choose pause, stop or resume." });
    const pauseId = newId("pause");
    if (operation === "pause") {
      const result = commit(() => {
        if (!store.automationPause) store.setAutomationPause(actor, pauseId);
        return { paused: true, pauseId: store.automationPause, interrupted: 0, failures: [] };
      });
      services.hold(false);
      return result;
    }
    // Persist the hold before any I/O. A failed stop or a host restart must
    // never turn automation back on. Only an explicit resume can do that.
    automationDispatches.stopping = true;
    try {
      store.setAutomationPause(actor, pauseId);
      services.hold(true);
      return await interruptWorkspace(services, actor, pauseId);
    } finally {
      automationDispatches.stopping = false;
    }
  };
}
