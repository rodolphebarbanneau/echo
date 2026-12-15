import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  EchoRpcError,
  RuntimeMode,
  scopedThreadIdentityKey,
  type EnvironmentId,
  type FleetEnvironment,
  type ManagedThread,
  type SpaceId,
  type ThreadId,
} from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { requireActiveSpace, requireRpcString, type RpcRequest } from "./rpc.ts";

const isMode = Schema.is(RuntimeMode);

/** Changing a worker's native permissions is an explicit human setting. A policy edit
 * alone never broadens the rights of an existing thread, even on a later wake. */
export function workerPermissions(
  store: OrchestrationStore,
  mirror: FleetMirror,
  gateway: T3Gateway,
) {
  const pending = new Set<string>();

  function eligible(user: EchoAuthenticatedUser, shell: GatewayThreadShell) {
    return (
      !!gateway.setWorkerRuntimeMode &&
      user.scopes.includes(AuthSettingsWriteScope) &&
      user.scopes.includes(AuthOrchestrationOperateScope) &&
      !!shell.runtimeMode &&
      !!shell.projectId &&
      !shell.projectId.startsWith("echo_internal_") &&
      !shell.projectId.startsWith("echo_helper_") &&
      !shell.parentThreadId &&
      !shell.settled
    );
  }

  function machineEligible(machine: FleetEnvironment | null) {
    return (
      machine?.status === "connected" &&
      (machine.role === "master" || machine.scopes.includes(AuthOrchestrationOperateScope))
    );
  }

  // The work view has already joined workers to their active Spaces and assignments.
  // Preload destinations once for this read, never cache them across a command.
  function forWork(user: EchoAuthenticatedUser, scope: SpaceId | null) {
    const machines = new Set(
      store.fleet
        .listEnvironments()
        .filter(machineEligible)
        .map((m) => m.environmentId),
    );
    const projects = new Set(
      store
        .listSpaceProjects(scope)
        .map(({ spaceId, project }) =>
          JSON.stringify([spaceId, project.environmentId, project.projectId]),
        ),
    );
    return (worker: ManagedThread & { modeEditable: boolean }, shell: GatewayThreadShell) =>
      worker.modeEditable &&
      eligible(user, shell) &&
      machines.has(shell.environmentId) &&
      projects.has(JSON.stringify([worker.spaceId, shell.environmentId, shell.projectId]));
  }

  function canChange(
    user: EchoAuthenticatedUser,
    spaceId: SpaceId,
    shell: GatewayThreadShell,
    revision: number,
    machine: FleetEnvironment,
  ) {
    const { environmentId, threadId, projectId } = shell;
    return (
      eligible(user, shell) &&
      machineEligible(machine) &&
      !mirror.isArchived(environmentId, threadId) &&
      !!projectId &&
      store.hasSpaceProject(spaceId, environmentId, projectId) &&
      store.canChangeWorkerMode(spaceId, environmentId, threadId, revision)
    );
  }

  async function setMode({ user, payload, actor, commit }: RpcRequest) {
    const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
    const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
    const threadId = requireRpcString(payload, "threadId") as ThreadId;
    const mutationId = requireRpcString(payload, "mutationId");
    const { assignmentRevision, expectedRuntimeMode, runtimeMode } = payload;
    if (
      !isMode(runtimeMode) ||
      !isMode(expectedRuntimeMode) ||
      typeof assignmentRevision !== "number" ||
      !Number.isSafeInteger(assignmentRevision) ||
      assignmentRevision < 0
    )
      throw new EchoRpcError({
        code: "invalid_input",
        reason: "Choose a valid worker and permission mode.",
      });
    if (!user.scopes.includes(AuthOrchestrationOperateScope))
      throw new EchoRpcError({
        code: "insufficient_scope",
        requiredScope: AuthOrchestrationOperateScope,
        reason: "You need permission to operate workers on this workspace.",
      });
    requireActiveSpace(store, spaceId);
    const key = scopedThreadIdentityKey(environmentId, threadId);
    const prior = mirror.getThreadShell(environmentId, threadId);
    const session = store.fleet.getEnvironment(environmentId);
    const stale = () =>
      new EchoRpcError({
        code: "conflict",
        reason: "Worker permissions or ownership changed. Refresh and try again.",
      });
    if (
      pending.has(key) ||
      !gateway.setWorkerRuntimeMode ||
      !prior ||
      !session ||
      !canChange(user, spaceId, prior, assignmentRevision, session)
    )
      throw stale();

    pending.add(key);
    try {
      const current = await gateway.pollShellDelta(environmentId, 0, undefined, threadId);
      const shell = current.threads.find(
        (t) => t.environmentId === environmentId && t.threadId === threadId,
      );
      requireActiveSpace(store, spaceId);
      // Re-pairing can replace the server while the old session's poll is in flight.
      const machine = store.fleet.getEnvironment(environmentId);
      if (
        !shell ||
        shell.projectId !== prior.projectId ||
        !machine ||
        machine.endpointUrl !== session.endpointUrl ||
        machine.sessionSecretRef !== session.sessionSecretRef ||
        !canChange(user, spaceId, shell, assignmentRevision, machine)
      )
        throw stale();
      if (shell.runtimeMode === runtimeMode) return { runtimeMode };
      if (shell.runtimeMode !== expectedRuntimeMode) throw stale();
      const commandId =
        "cmd_echo_permissions_" +
        sha256Hex(
          JSON.stringify([actor, mutationId, spaceId, key, assignmentRevision, runtimeMode]),
        );
      await gateway.setWorkerRuntimeMode(shell, runtimeMode, commandId);
      return commit(() =>
        store.commit(
          actor,
          "worker.permissions_changed",
          "managed_thread",
          key,
          {
            spaceId,
            environmentId,
            threadId,
            assignmentRevision,
            previous: expectedRuntimeMode,
            runtimeMode,
          },
          () => ({ runtimeMode }),
        ),
      );
    } finally {
      pending.delete(key);
      void mirror.pollEnvironment(environmentId);
    }
  }
  return { forWork, setMode };
}
