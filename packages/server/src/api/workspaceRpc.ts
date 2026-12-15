import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import { is } from "effect/Schema";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts";
import {
  ECHO_API_VERSION,
  ECHO_RPC_METHODS,
  ECHO_SERVER_VERSION,
  EchoRpcError,
  MachineOptionalScope,
  MachineOptionalScopes,
  type DeviceId,
  type EchoHello,
  type EchoSnapshot,
  type EnvironmentId,
} from "@echo/contracts";
import type { FleetEnrolment } from "../fleet/FleetEnrolment.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import type { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { epochMillis } from "../time.ts";
import { requireRpcString, requireRpcBoolean, type RpcHandlers } from "./rpc.ts";

const isOptionalScopes = is(MachineOptionalScopes);

function machineGrantOptions(user: EchoAuthenticatedUser): MachineOptionalScopes {
  if (
    user.subject.startsWith("echo-device:") ||
    !user.scopes.includes(AuthAccessWriteScope) ||
    !user.scopes.includes(AuthOrchestrationReadScope) ||
    !user.scopes.includes(AuthOrchestrationOperateScope)
  )
    return [];
  return MachineOptionalScope.literals.filter((scope) => user.scopes.includes(scope));
}

function workspaceText(payload: Record<string, unknown>, key: string, limit: number): string {
  const value = requireRpcString(payload, key);
  if ([...value].length > limit || /\p{Cc}/u.test(value))
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Enter a ${key} of at most ${limit} characters.`,
    });
  return value;
}

interface WorkspaceServices {
  readonly feedEpoch: string;
  readonly store: OrchestrationStore;
  readonly host: EchoHost;
  readonly enrolment: FleetEnrolment;
  readonly database: OrchestrationDatabase;
  readonly mirror: FleetMirror;
  readonly enrolmentReplies: Map<string, Awaited<ReturnType<FleetEnrolment["enrolDevice"]>>>;
}

export function createWorkspaceHandlers({
  feedEpoch,
  store,
  host,
  enrolment,
  database,
  mirror,
  enrolmentReplies,
}: WorkspaceServices) {
  return {
    [ECHO_RPC_METHODS.hello]({ user }) {
      store.actions.expireAssistance();
      const workspace = store.getMeta<{ name: string; icon: string | null }>("workspace.display");
      const hello: EchoHello = {
        serverVersion: ECHO_SERVER_VERSION,
        serverTimeMs: epochMillis(),
        apiVersion: ECHO_API_VERSION,
        feedEpoch,
        capabilities: [
          "actions.inbox",
          "actions.ask_first",
          "goals.core",
          "orchestration.core",
          "boards.core",
          "boards.layout.rows",
          "widgets.custom",
          "fleet.enrol",
          "verifier.command",
          "widget.exec",
        ],
        masterEnvironmentId: host.masterEnvironmentId,
        workspaceName: workspace?.name ?? (host.masterName?.trim() || "Echo"),
        ...(workspace?.icon ? { workspaceIcon: workspace.icon } : {}),
        permissions: user.scopes,
        machineGrantOptions: machineGrantOptions(user),
        supportsProjectFileAccess: true,
        canAddMachine:
          user.scopes.includes(AuthOrchestrationReadScope) &&
          user.scopes.includes(AuthOrchestrationOperateScope) &&
          (user.scopes.includes(AuthAccessWriteScope) || !!enrolment.delegatedDevice(user.subject)),
        revision: database.getRevision(),
      };
      return hello;
    },

    [ECHO_RPC_METHODS.syncSnapshot]() {
      return store.getSnapshot() satisfies EchoSnapshot;
    },

    [ECHO_RPC_METHODS.workspaceUpdate]({ commit, actor, payload }) {
      const workspace = {
        name: workspaceText(payload, "name", 120),
        icon: payload.icon === null ? null : workspaceText(payload, "icon", 32),
      };
      return commit(() =>
        store.setMeta(actor, "workspace.display", workspace, {
          kind: "workspace",
          value: workspace,
        }),
      );
    },

    async [ECHO_RPC_METHODS.fleetAddMachine]({ actor, payload, user }) {
      const delegated = user.scopes.includes(AuthAccessWriteScope)
        ? undefined
        : enrolment.delegatedDevice(user.subject);
      if (!user.scopes.includes(AuthAccessWriteScope) && !delegated)
        throw new EchoRpcError({
          code: "forbidden",
          reason: "You need permission to add a machine.",
        });
      const pairingUrl = requireRpcString(payload, "pairingUrl");
      const expectedId =
        payload.expectedEnvironmentId === undefined
          ? undefined
          : (requireRpcString(payload, "expectedEnvironmentId") as EnvironmentId);
      const additionalScopes =
        payload.additionalScopes === undefined ? [] : payload.additionalScopes;
      if (
        !isOptionalScopes(additionalScopes) ||
        new Set(additionalScopes).size !== additionalScopes.length ||
        (payload.expectedSessionSecretRef !== undefined && !expectedId)
      )
        throw new EchoRpcError({ code: "invalid_input", reason: "Invalid machine permissions." });
      const allowed = machineGrantOptions(user);
      if (additionalScopes.some((scope) => !allowed.includes(scope)))
        throw new EchoRpcError({
          code: "forbidden",
          reason: "A workspace administrator with the selected permissions must authorize them.",
        });
      if (!URL.canParse(pairingUrl))
        throw new EchoRpcError({ code: "invalid_input", reason: "Enter a valid pairing link." });
      const hostname = normalizeHostname(new URL(pairingUrl).hostname);
      const localTarget =
        isLocalLoopbackHost(hostname) ||
        hostname.endsWith(".localhost") ||
        hostname === "0.0.0.0" ||
        hostname === "::" ||
        /^::ffff:(?:7f[\da-f]{2}:|0:0$)/u.test(hostname);
      if (localTarget && (delegated || !user.directLoopback || !expectedId))
        throw new EchoRpcError({
          code: "forbidden",
          reason:
            "A local machine requires a local workspace administrator and verified machine identity.",
        });
      const worker = await enrolment.addWorker(
        actor,
        pairingUrl,
        payload.name === undefined ? undefined : workspaceText(payload, "name", 120),
        expectedId,
        delegated,
        {
          additionalScopes,
          ...(payload.expectedSessionSecretRef === undefined
            ? {}
            : { expectedSessionSecretRef: requireRpcString(payload, "expectedSessionSecretRef") }),
        },
      );
      mirror.forgetEnvironment(worker.environmentId);
      return worker;
    },

    async [ECHO_RPC_METHODS.fleetRemoveMachine]({ actor, payload }) {
      const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
      const removed = await enrolment.removeWorker(
        actor,
        environmentId,
        payload.expectedSessionSecretRef === undefined
          ? undefined
          : requireRpcString(payload, "expectedSessionSecretRef"),
      );
      const pending = store.fleet.getEnvironment(environmentId)?.status === "revocation_pending";
      if (removed || pending) mirror.forgetEnvironment(environmentId);
      return { removed, pending };
    },

    async [ECHO_RPC_METHODS.fleetEnrolDevice]({ actor, method, payload, user }) {
      const selected = payload.environmentIds ?? [];
      if (
        !Array.isArray(selected) ||
        selected.some(
          (id) =>
            typeof id !== "string" ||
            !id.trim() ||
            store.fleet.getEnvironment(id as EnvironmentId)?.role !== "worker",
        )
      )
        throw new EchoRpcError({ code: "invalid_input", reason: "Select registered machines." });
      const reply = await enrolment.enrolDevice({
        actor,
        label: workspaceText(payload, "label", 80),
        environmentIds: selected,
        allowExecution:
          payload.allowExecution !== undefined && requireRpcBoolean(payload, "allowExecution"),
        callerScopes: user.scopes,
        ...(user.requestOrigin ? { publicBaseUrl: user.requestOrigin } : {}),
      });
      // Pairing URLs are credentials. Keep a bounded replay window in memory only.
      if (typeof payload.mutationId === "string" && payload.mutationId) {
        const key = store.mutations.mutationCacheKey(payload.mutationId, method, actor);
        enrolmentReplies.set(key, reply);
        if (enrolmentReplies.size > 64) {
          const oldest = enrolmentReplies.keys().next().value;
          if (oldest) enrolmentReplies.delete(oldest);
        }
      }
      return reply;
    },

    async [ECHO_RPC_METHODS.fleetRevokeDevice]({ actor, payload, user }) {
      const res = await enrolment.revokeDevice(
        actor,
        requireRpcString(payload, "deviceId") as DeviceId,
        { excludeSessionId: user.sessionId },
      );
      for (const [key, reply] of enrolmentReplies) {
        if (reply.device.id === res.device.id) enrolmentReplies.delete(key);
      }
      return { revoked: res.device.revokedAt !== null, failedWorkerIds: res.failedWorkerIds };
    },
  } satisfies Partial<RpcHandlers>;
}
