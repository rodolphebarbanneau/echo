import { ProjectIconOverride } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  SpacePolicyPatch,
  profileFromSelection,
  SpaceStatus,
  type SpaceId,
  type EnvironmentId,
  type LearnedRuleId,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import type { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import type { ReviewLoop } from "../engine/ReviewLoop.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canGrantFileAccess, inspectMember } from "../inspection/access.ts";
import { createFileAccessHandlers } from "./fileAccessRpc.ts";
import { normalizeSpaceImage } from "./spaceImage.ts";
import {
  requireActiveSpace,
  requireSpace,
  requireRpcString,
  requireRpcBoolean,
  requireScope,
  type RpcHandlers,
  type ApplyOrchestratorProfile,
} from "./rpc.ts";

const decodeSpacePolicyPatch = Schema.decodeUnknownSync(SpacePolicyPatch);
const decodeAppearance = Schema.decodeUnknownSync(Schema.NullOr(ProjectIconOverride));
const isSpaceStatus = Schema.is(SpaceStatus);

function spaceDescription(value: unknown): string {
  if (typeof value !== "string" || value.length > 4_000) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Description must be at most 4,000 characters.",
    });
  }
  return value.trim();
}

function spaceIcon(value: unknown) {
  try {
    return decodeAppearance(value);
  } catch {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space icon." });
  }
}

interface SpaceServices {
  readonly store: OrchestrationStore;
  readonly gateway: T3Gateway;
  readonly host: EchoHost;
  readonly orchestratorThreads: OrchestratorThreads;
  readonly wakeDispatcher: WakeDispatcher;
  readonly threadStarts: { delete(spaceId: SpaceId): boolean };
  readonly reviewLoop: ReviewLoop;
  readonly applyOrchestratorProfile: ApplyOrchestratorProfile;
}

export function createSpaceHandlers({
  store,
  gateway,
  host,
  orchestratorThreads,
  wakeDispatcher,
  threadStarts,
  reviewLoop,
  applyOrchestratorProfile,
}: SpaceServices) {
  function requireEligibleDestination(
    spaceId: SpaceId | null,
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
  ): void {
    if (spaceId === null) return;
    requireActiveSpace(store, spaceId);
    if (!projectId || !store.hasSpaceProject(spaceId, environmentId, projectId)) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Link the conversation’s Project to this Space first, or choose Outside Spaces.",
      });
    }
  }

  async function requireNativeWorker(environmentId: EnvironmentId, threadId: ThreadId) {
    const unavailable = () =>
      new EchoRpcError({
        code: "unavailable",
        reason:
          "The conversation could not be verified on its machine. Reconnect or wait for it to sync and retry.",
      });
    const environment = store.fleet.getEnvironment(environmentId);
    if (
      !environment ||
      environment.status === "removed" ||
      environment.status === "revocation_pending" ||
      environment.status === "auth_failed"
    )
      throw unavailable();
    const snapshot = await gateway
      .pollShellDelta(environmentId, 0, undefined, threadId)
      .catch(() => null);
    if (snapshot?.environmentId !== environmentId) throw unavailable();
    const matches = (item: { environmentId: EnvironmentId; threadId: ThreadId }) =>
      item.environmentId === environmentId && item.threadId === threadId;
    const candidates = snapshot.threads.filter(matches);
    const archived = snapshot.archivedThreads?.filter(matches) ?? [];
    if (candidates.length + archived.length !== 1) throw unavailable();
    const active = candidates[0];
    const thread = active ?? archived[0];
    if (!thread || thread.projectId === undefined) throw unavailable();
    if (
      thread.projectId?.startsWith("echo_internal_") ||
      thread.projectId?.startsWith("echo_helper_") ||
      (environmentId === host.masterEnvironmentId &&
        (orchestratorThreads.listOrchestratorThreadIds().has(threadId) ||
          (thread.projectId && (await host.isInternalProject?.(thread.projectId)))))
    ) {
      throw new EchoRpcError({
        code: "forbidden",
        reason: "Internal conversations cannot be assigned or managed.",
      });
    }
    const current = store.fleet.getEnvironment(environmentId);
    if (
      !current ||
      current.status === "removed" ||
      current.status === "revocation_pending" ||
      current.status === "auth_failed" ||
      current.endpointUrl !== environment.endpointUrl ||
      current.sessionSecretRef !== environment.sessionSecretRef
    ) {
      throw unavailable();
    }
    return {
      thread,
      latestRunId: active?.latestRunId ?? null,
      busy: Boolean(
        active &&
        (active.status === "working" ||
          active.status === "waiting" ||
          active.hasPendingWork ||
          active.pendingRequests.length),
      ),
    };
  }

  return {
    ...createFileAccessHandlers(store, gateway),
    [ECHO_RPC_METHODS.spacesCreate]({ commit, actor, payload }) {
      const name = requireRpcString(payload, "name");
      const color = requireRpcString(payload, "color");
      const description =
        payload.description === undefined ? "" : spaceDescription(payload.description);
      // Creation does not require the provider or an internal native Project to be available.
      return commit(() => store.createSpace({ actor, name, color, description }));
    },

    async [ECHO_RPC_METHODS.spacesUpdate]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const previous = requireSpace(store, spaceId);
      if (payload.status !== undefined && !isSpaceStatus(payload.status)) {
        throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space status." });
      }
      if (
        payload.position !== undefined &&
        (typeof payload.position !== "number" ||
          !Number.isSafeInteger(payload.position) ||
          payload.position < 0)
      ) {
        throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space position." });
      }
      if (payload.swapWith !== undefined) {
        const other = requireSpace(store, requireRpcString(payload, "swapWith") as SpaceId);
        if (
          previous.status !== "active" ||
          other.status !== "active" ||
          previous.pinned !== other.pinned ||
          previous.id === other.id ||
          Object.keys(payload).some(
            (key) => key !== "spaceId" && key !== "swapWith" && key !== "mutationId",
          )
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose two active Spaces in the same pin group.",
          });
        }
        return commit(() => store.swapSpacePositions(actor, previous, other));
      }
      const patch = {
        ...(payload.name === undefined ? {} : { name: requireRpcString(payload, "name") }),
        ...(payload.color === undefined ? {} : { color: requireRpcString(payload, "color") }),
        ...(payload.description === undefined
          ? {}
          : { description: spaceDescription(payload.description) }),
        ...(payload.pinned === undefined ? {} : { pinned: requireRpcBoolean(payload, "pinned") }),
        ...(payload.position === undefined ? {} : { position: payload.position }),
        ...(payload.icon === undefined ? {} : { icon: spaceIcon(payload.icon) }),
        ...(payload.status === undefined ? {} : { status: payload.status }),
      };
      const updated = commit(() => store.updateSpace(actor, spaceId, patch));
      if (updated.status === "archived") {
        wakeDispatcher.forgetSpace(spaceId);
        orchestratorThreads.revokeWorkspace({ spaceId });
        threadStarts.delete(spaceId);
      } else if (previous.name !== updated.name) {
        await orchestratorThreads.syncSpaceTitle(updated);
      }
      return updated;
    },

    [ECHO_RPC_METHODS.spacesSetImage]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      requireSpace(store, spaceId);
      const { digest, png } = normalizeSpaceImage(requireRpcString(payload, "pngBase64"));
      return commit(() =>
        store.updateSpace(actor, spaceId, { icon: { kind: "image", digest } }, png),
      );
    },

    [ECHO_RPC_METHODS.spacesGetImage]({ payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const digest = requireRpcString(payload, "digest");
      if (!/^[a-f0-9]{64}$/.test(digest)) {
        throw new EchoRpcError({ code: "invalid_input", reason: "Invalid image digest." });
      }
      const pngBase64 = store.getSpaceImage(spaceId, digest);
      return pngBase64 ? { pngBase64 } : null;
    },

    [ECHO_RPC_METHODS.spacesDelete]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const { removed } = commit(() => ({ removed: store.deleteSpace(actor, spaceId) }));
      if (removed) {
        threadStarts.delete(spaceId);
        wakeDispatcher.forgetSpace(spaceId);
        orchestratorThreads.revokeWorkspace({ spaceId });
      }
      return { removed };
    },

    async [ECHO_RPC_METHODS.spacesLinkProject]({ user, commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
      const projectId = requireRpcString(payload, "projectId") as ProjectId;
      if (
        projectId.startsWith("echo_internal_") ||
        projectId.startsWith("echo_helper_") ||
        (environmentId === host.masterEnvironmentId && (await host.isInternalProject?.(projectId)))
      ) {
        throw new EchoRpcError({
          code: "forbidden",
          reason: "Internal workspaces cannot be linked.",
        });
      }
      requireActiveSpace(store, spaceId);
      if (!store.fleet.getEnvironment(environmentId)) {
        throw new EchoRpcError({
          code: "not_found",
          reason: `Environment not found: ${environmentId}`,
        });
      }
      // Only callers authorized to grant project file access enable default read-only access on link.
      const defaultFileAccess = canGrantFileAccess(user);
      const existed = store.hasSpaceProject(spaceId, environmentId, projectId);
      const member = commit(() =>
        store.addSpaceProject(actor, spaceId, environmentId, projectId, { defaultFileAccess }),
      );
      if (!existed && defaultFileAccess) {
        const initial = store.getFileAccess(spaceId, environmentId, projectId);
        if (initial && !initial.explicit && initial.workspaceRoot === null) {
          const source = await inspectMember(store, gateway, {
            spaceId,
            environmentId,
            projectId,
          }).catch(() => null);
          // A protected folder still identifies the linked Project. A later move
          // must require review even when no files were eligible at link time.
          if (source) {
            store.pinDefaultFileAccess(
              spaceId,
              environmentId,
              projectId,
              initial.revision,
              source.project.workspaceRoot,
              source.createdAt,
            );
          }
        }
      }
      return member;
    },

    [ECHO_RPC_METHODS.spacesUnlinkProject]({ commit, actor, payload }) {
      return commit(() => ({
        removed: store.removeSpaceProject(
          actor,
          requireRpcString(payload, "spaceId") as SpaceId,
          requireRpcString(payload, "environmentId") as EnvironmentId,
          requireRpcString(payload, "projectId") as ProjectId,
        ),
      }));
    },

    async [ECHO_RPC_METHODS.spacesAssignThread]({ commit, actor, payload }) {
      const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
      const threadId = requireRpcString(payload, "threadId") as ThreadId;
      const projectId =
        payload.projectId === null ? null : (requireRpcString(payload, "projectId") as ProjectId);
      const spaceId = requireScope(payload);
      const { mode, expectedRevision } = payload;
      if (
        (mode !== "move" && mode !== "bind") ||
        (mode === "move" &&
          (typeof expectedRevision !== "number" ||
            !Number.isSafeInteger(expectedRevision) ||
            expectedRevision < 0))
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Specify a draft bind or a move with the current assignment revision.",
        });
      }
      const { thread, busy, latestRunId } = await requireNativeWorker(environmentId, threadId);
      if (thread.projectId !== projectId) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This conversation’s Project changed. Refresh and retry.",
        });
      }
      const current = store.getThreadAssignment(environmentId, threadId);
      if (current?.source === mode && current.spaceId === spaceId) return current;
      requireEligibleDestination(spaceId, environmentId, projectId);
      if (
        current?.spaceId !== spaceId &&
        ((busy && store.getManagedThread(environmentId, threadId)?.managed) ||
          reviewLoop.isReviewing(environmentId, threadId))
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason:
            "Wait for managed work or its pending requests to finish before moving this conversation.",
        });
      }
      return commit(() =>
        store.assignThread(actor, {
          environmentId,
          threadId,
          spaceId,
          mode,
          boundaryRunId: latestRunId,
          ...(typeof expectedRevision === "number" ? { expectedRevision } : {}),
        }),
      );
    },

    async [ECHO_RPC_METHODS.spacesSetThreadManaged]({ commit, actor, payload }) {
      const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
      const threadId = requireRpcString(payload, "threadId") as ThreadId;
      const spaceId = requireScope(payload);
      const managed = requireRpcBoolean(payload, "managed");
      const adoption = managed ? await requireNativeWorker(environmentId, threadId) : undefined;
      if (adoption) requireEligibleDestination(spaceId, environmentId, adoption.thread.projectId);
      return commit(() => {
        if (adoption) store.discoverThreads(environmentId, [adoption.thread]);
        const assignment = store.getThreadAssignment(environmentId, threadId);
        if (!assignment || assignment.spaceId !== spaceId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Move this conversation to the selected Space first.",
          });
        }
        const existing = store.getManagedThread(environmentId, threadId);
        return store.upsertManagedThread(
          actor,
          {
            environmentId,
            threadId,
            spaceId,
            launchedByEcho: existing?.spaceId === spaceId && existing.launchedByEcho,
            managed,
            purpose: existing?.purpose ?? "work",
            autoFollowUps: existing?.autoFollowUps ?? 0,
            reviewRound: existing?.reviewRound ?? 0,
          },
          existing?.managed ? undefined : adoption?.latestRunId,
        );
      });
    },

    async [ECHO_RPC_METHODS.policyUpdate]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      requireSpace(store, spaceId);
      let patch: SpacePolicyPatch;
      try {
        patch = decodeSpacePolicyPatch(payload.patch);
      } catch (err) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: `Invalid policy patch: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      if (patch.actionModelSelection) {
        await host.validateOrchestratorProfile?.(profileFromSelection(patch.actionModelSelection));
      }
      if (patch.orchestratorProfile) {
        patch = {
          ...patch,
          orchestratorProfile: await applyOrchestratorProfile(spaceId, patch.orchestratorProfile),
        };
      }
      const saved = commit(() => store.updatePolicy(actor, spaceId, patch));
      if (patch.budgets) wakeDispatcher.budgetsChanged(spaceId);
      return saved;
    },

    [ECHO_RPC_METHODS.rulesCreate]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const text = requireRpcString(payload, "text");
      requireSpace(store, spaceId);
      return commit(() => store.addLearnedRule(actor, spaceId, text, null));
    },

    [ECHO_RPC_METHODS.rulesToggle]({ commit, actor, payload }) {
      const ruleId = requireRpcString(payload, "ruleId") as LearnedRuleId;
      if (!store.getLearnedRule(ruleId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Rule not found: ${ruleId}` });
      }
      return commit(() =>
        store.toggleLearnedRule(actor, ruleId, requireRpcBoolean(payload, "enabled")),
      );
    },

    [ECHO_RPC_METHODS.rulesDelete]({ commit, actor, payload }) {
      return commit(() => ({
        removed: store.deleteLearnedRule(
          actor,
          requireRpcString(payload, "ruleId") as LearnedRuleId,
        ),
      }));
    },
  } satisfies Partial<RpcHandlers>;
}
