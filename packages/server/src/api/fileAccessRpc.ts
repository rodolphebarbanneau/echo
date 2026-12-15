import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  type SpaceId,
  type EnvironmentId,
  type ProjectId,
  type ProjectAccess,
} from "@echo/contracts";
import {
  classifyInspectionError,
  inspectFileAccess,
  inspectFileSource,
  noFileAccess,
  userAccess,
  validPolicy,
} from "../inspection/access.ts";
import { isInspectionError } from "../inspection/types.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { requireActiveSpace, requireRpcString, type RpcHandlers } from "./rpc.ts";

export function createFileAccessHandlers(store: OrchestrationStore, gateway: T3Gateway) {
  function targetFor(payload: Record<string, unknown>) {
    const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
    const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
    const projectId = requireRpcString(payload, "projectId") as ProjectId;
    requireActiveSpace(store, spaceId);
    if (!store.hasSpaceProject(spaceId, environmentId, projectId))
      throw new EchoRpcError({
        code: "not_found",
        reason: "The Project is not linked to this Space.",
      });
    return { spaceId, environmentId, projectId };
  }
  return {
    async [ECHO_RPC_METHODS.spacesInspectAccess]({ user, payload }): Promise<ProjectAccess> {
      const target = targetFor(payload);
      if (payload.relativePath !== undefined && typeof payload.relativePath !== "string")
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Expected a Project-relative path.",
        });
      const source = await inspectFileSource(store, gateway, target).catch(classifyInspectionError);
      targetFor(payload);
      const rights = userAccess(user);
      const { grant, policy, explicit, machine, orchestrator } = inspectFileAccess(
        store,
        target,
        source,
        payload.relativePath,
      );
      return {
        workspaceRoot: isInspectionError(source) ? null : source.project.workspaceRoot,
        projectCreatedAt: isInspectionError(source) ? null : source.createdAt,
        approvedRoot: rights.canManage ? (grant?.workspaceRoot ?? null) : null,
        revision: rights.canManage ? (grant?.revision ?? null) : null,
        policy: rights.canManage ? policy : noFileAccess,
        ...(rights.canManage
          ? { source: explicit ? ("explicit" as const) : ("default" as const) }
          : {}),
        user: rights,
        machine,
        orchestrator,
      };
    },
    async [ECHO_RPC_METHODS.spacesSetFileAccess]({ user, actor, payload, commit }) {
      const target = targetFor(payload);
      const { spaceId, environmentId, projectId } = target;
      const { policy, expectedRevision } = payload;
      if (
        !validPolicy(
          policy,
          typeof payload.workspaceRoot === "string" ? payload.workspaceRoot.trim() : undefined,
        ) ||
        !(expectedRevision === null || typeof expectedRevision === "string")
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason:
            "Choose the whole Project or up to 32 distinct relative files and folders. Protected, absolute and parent paths are excluded.",
        });
      const granting = policy.wholeProject || policy.locations.length > 0;
      let projectCreatedAt: string | null = null;
      const root = granting ? requireRpcString(payload, "workspaceRoot") : null;
      if (granting) {
        for (const scope of [AuthOrchestrationReadScope, AuthFilesystemReadScope]) {
          if (!user.scopes.includes(scope))
            throw new EchoRpcError({
              code: "insufficient_scope",
              requiredScope: scope,
              reason: "Granting file access requires Project and file read permissions.",
            });
        }
        const source = await inspectFileSource(store, gateway, target).catch(
          classifyInspectionError,
        );
        if (isInspectionError(source))
          throw new EchoRpcError({ code: "unavailable", reason: source.message });
        if (source.fileSupportError)
          throw new EchoRpcError({ code: "unavailable", reason: source.fileSupportError.message });
        if (!inspectFileAccess(store, target, source).machine.canReadFiles)
          throw new EchoRpcError({
            code: "forbidden",
            reason: "The machine must allow Read project files in Settings → Environments.",
          });
        if (source.project.workspaceRoot !== root || source.createdAt !== payload.projectCreatedAt)
          throw new EchoRpcError({
            code: "conflict",
            reason:
              "The Project or its folder changed. Reload access and review the current Project.",
          });
        source.ensureCurrent();
        projectCreatedAt = source.createdAt;
      }
      return commit(() =>
        store.setFileAccess(
          actor,
          spaceId,
          environmentId,
          projectId,
          expectedRevision,
          root,
          projectCreatedAt,
          policy,
        ),
      );
    },
  } satisfies Partial<RpcHandlers>;
}
