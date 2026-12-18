import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  DismissExtraction,
  DismissExtractions,
  ECHO_RPC_METHODS,
  EchoRpcError,
  ReportItemSelection,
  ReportRestartSelections,
  isReportDecision,
  OrchestratorProfile,
  PendingReportCursor,
  RootBudgets,
  RootModelOverride,
  profileFromSelection,
  orchestratorUserPrompt,
  type ActionId,
  type SpaceId,
  type EnvironmentId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import type { Budgets } from "../engine/Budgets.ts";
import { isAutomationPausedError } from "../AutomationDispatches.ts";
import type { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import type { ReviewLoop } from "../engine/ReviewLoop.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import type { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { recordConversationText } from "../engine/conversationLocale.ts";
import { isActionThreadCurrentInSpace } from "../engine/ReportDecision.ts";
import { workerPermissions } from "./workerPermissions.ts";
import {
  requireActiveSpace,
  requireRpcString,
  requireScope,
  type RpcHandlers,
  type EnsureOrchestratorThread,
  type ApplyOrchestratorProfile,
} from "./rpc.ts";

const decodeOrchestratorProfile = Schema.decodeUnknownSync(OrchestratorProfile);
const decodeRootModel = Schema.decodeUnknownSync(RootModelOverride);
const decodeRootBudgets = Schema.decodeUnknownSync(RootBudgets);
const isReportItemSelection = Schema.is(ReportItemSelection);
const isDismissExtraction = Schema.is(DismissExtraction);
const isDismissExtractions = Schema.is(DismissExtractions);
const isReportRestartSelections = Schema.is(ReportRestartSelections);
const isPendingCursor = Schema.is(PendingReportCursor);

interface OrchestratorServices {
  readonly gateway: T3Gateway;
  readonly host: EchoHost;
  readonly store: OrchestrationStore;
  readonly mirror: FleetMirror;
  readonly reviewLoop: ReviewLoop;
  readonly wakeDispatcher: WakeDispatcher;
  readonly database: OrchestrationDatabase;
  readonly budgets: Budgets;
  readonly orchestratorThreads: OrchestratorThreads;
  readonly ensureOrchestratorThread: EnsureOrchestratorThread;
  readonly applyOrchestratorProfile: ApplyOrchestratorProfile;
}

export function createOrchestratorHandlers({
  gateway,
  host,
  store,
  mirror,
  reviewLoop,
  wakeDispatcher,
  database,
  budgets,
  orchestratorThreads,
  ensureOrchestratorThread,
  applyOrchestratorProfile,
}: OrchestratorServices) {
  const permissions = workerPermissions(store, mirror, gateway);

  function requireSavedDecision(payload: Record<string, unknown>) {
    const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
    const actionId = requireRpcString(payload, "actionId") as ActionId;
    const optionId = requireRpcString(payload, "optionId");
    requireActiveSpace(store, spaceId);
    const action = store.actions.getAction(actionId);
    const resolution = action?.resolution;
    if (action?.spaceId !== spaceId || resolution?.optionId !== optionId)
      throw new EchoRpcError({
        code: "conflict",
        reason: "The decision changed. Refresh and choose a current decision.",
      });
    return { action, resolution };
  }

  function remoteWorkerControls(
    user: EchoAuthenticatedUser,
    spaceId: SpaceId,
    shell: GatewayThreadShell | null,
  ): Array<"guidance" | "archive" | "stop"> {
    if (
      !user.scopes.includes(AuthOrchestrationOperateScope) ||
      !gateway.controlRemoteWorker ||
      !shell?.latestRunId ||
      shell.environmentId === host.masterEnvironmentId ||
      shell.parentThreadId
    )
      return [];
    const { environmentId, threadId } = shell;
    const env = store.fleet.getEnvironment(environmentId);
    const worker = store.getManagedThread(environmentId, threadId);
    if (
      !env ||
      env.status !== "connected" ||
      env.role !== "worker" ||
      !env.scopes.includes(AuthOrchestrationOperateScope) ||
      mirror.isArchived(environmentId, threadId) ||
      !worker?.managed ||
      worker.spaceId !== spaceId ||
      store.resolveThreadSpace(environmentId, threadId) !== spaceId
    )
      return [];
    const operations: Array<"guidance" | "archive" | "stop"> = [];
    if (
      worker.purpose !== "review" &&
      shell.pendingRequestsComplete &&
      !shell.pendingRequests.length
    )
      operations.push("guidance");
    if (
      shell.activeRunId === shell.latestRunId &&
      (shell.status === "working" || shell.status === "waiting")
    )
      operations.push("stop");
    if (
      shell.status === "completed" &&
      !shell.hasPendingWork &&
      shell.pendingRequestsComplete &&
      !shell.pendingRequests.length &&
      !reviewLoop.ownsReview(environmentId, threadId)
    )
      operations.push("archive");
    return operations;
  }

  return {
    [ECHO_RPC_METHODS.orchestratorSetWorkerRuntimeMode]: permissions.setMode,
    async [ECHO_RPC_METHODS.orchestratorControlWorker]({ actor, payload, user }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
      const threadId = requireRpcString(payload, "threadId") as ThreadId;
      const runId = requireRpcString(payload, "runId");
      const operation = requireRpcString(payload, "operation");
      const mutationId = requireRpcString(payload, "mutationId");
      if (operation !== "guidance" && operation !== "stop" && operation !== "archive") {
        throw new EchoRpcError({ code: "invalid_input", reason: "Unknown worker operation." });
      }
      const message = operation === "guidance" ? requireRpcString(payload, "message") : undefined;
      if (message && message.length > 16_000) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Keep guidance under 16,000 characters.",
        });
      }
      requireActiveSpace(store, spaceId);
      const stale = () =>
        new EchoRpcError({
          code: "conflict",
          reason: "Worker changed or is no longer available. Refresh and retry.",
        });
      const prior = mirror.getThreadShell(environmentId, threadId);
      const revision = store.getThreadAssignment(environmentId, threadId)?.revision;
      if (
        !gateway.controlRemoteWorker ||
        prior?.latestRunId !== runId ||
        !remoteWorkerControls(user, spaceId, prior).includes(operation)
      )
        throw stale();
      // Check the exact native execution again after the network round trip.
      // An old UI tab must never stop its successor or act across a transfer.
      const current = await gateway.pollShellDelta(environmentId, 0, undefined, threadId);
      const shell = current.threads.find(
        (t) => t.environmentId === environmentId && t.threadId === threadId,
      );
      requireActiveSpace(store, spaceId);
      if (
        !shell ||
        shell.latestRunId !== runId ||
        shell.projectId !== prior.projectId ||
        store.getThreadAssignment(environmentId, threadId)?.revision !== revision ||
        !remoteWorkerControls(user, spaceId, shell).includes(operation)
      )
        throw stale();
      const commandId =
        "cmd_echo_worker_" +
        sha256Hex(
          JSON.stringify([actor, mutationId, spaceId, environmentId, threadId, runId, operation]),
        );
      if (operation === "guidance") {
        const paused = () =>
          new EchoRpcError({
            code: "conflict",
            reason: "Automation is paused. Resume it before sending guidance.",
          });
        if (store.automationPause) throw paused();
        const release = store.automationDispatches.begin();
        try {
          await gateway.controlRemoteWorker(shell, operation, commandId, message);
        } catch (error) {
          if (isAutomationPausedError(error)) throw paused();
          throw error;
        } finally {
          release();
        }
      } else {
        await gateway.controlRemoteWorker(shell, operation, commandId, message);
      }
      // A rejected or stale command is not evidence that a worker was stopped.
      if (
        operation === "stop" &&
        store.getThreadAssignment(environmentId, threadId)?.revision === revision
      )
        store.recordWorkerStop(environmentId, threadId, runId as RunId, actor);
      void mirror.pollEnvironment(environmentId);
      return { accepted: true };
    },

    [ECHO_RPC_METHODS.orchestratorControlReportItems]({ actor, commit, payload }) {
      const operation = requireRpcString(payload, "operation");
      const selection = {
        resultId: payload.resultId,
        revision: payload.revision,
        itemIds: payload.itemIds,
      };
      if (!isReportItemSelection(selection) || (operation !== "stop" && operation !== "restart"))
        throw new EchoRpcError({ code: "invalid_input", reason: "Select current report items." });
      // Older clients confirm just one restart. Require the dedicated batch
      // request for a larger selection rather than broadening that contract.
      if (operation === "restart" && selection.itemIds.length !== 1)
        throw new EchoRpcError({
          code: "conflict",
          reason: "Select one item or confirm a group restart.",
        });
      const inbox = wakeDispatcher.inbox;
      const result = commit(() => {
        const { action, resolution } = requireSavedDecision(payload);
        const receipt = inbox.applyReportDecision(actor, action, selection, operation);
        if (operation === "stop") {
          // Keep the original reply and timestamp. Record the links added
          // later so the decision remains visible after a restart.
          const stopItems = [...(resolution.stopItems ?? []), selection];
          store.actions.updateAction(actor, {
            ...action,
            resolution: { ...resolution, stopItems },
          });
        }
        return receipt;
      });
      if (operation === "restart") inbox.recover();
      return result;
    },

    [ECHO_RPC_METHODS.orchestratorDismissExtraction]({ actor, commit, payload }) {
      if (!isDismissExtraction(payload))
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Confirm one extraction error with a reason of 12 to 500 characters.",
        });
      return commit(() => {
        requireActiveSpace(store, payload.spaceId);
        return wakeDispatcher.inbox.dismissExtraction(actor, payload);
      });
    },

    [ECHO_RPC_METHODS.orchestratorDismissExtractions]({ actor, commit, payload }) {
      if (!isDismissExtractions(payload))
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Confirm the selection from the current correction review.",
        });
      return commit(() => {
        requireActiveSpace(store, payload.spaceId);
        return wakeDispatcher.inbox.dismissExtractions(actor, payload);
      });
    },

    [ECHO_RPC_METHODS.orchestratorRestartReportItems]({ actor, commit, payload }) {
      const { selections } = payload;
      if (
        !isReportRestartSelections(selections) ||
        new Set(selections.map((report) => report.resultId)).size !== selections.length
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Group selected items once per current report.",
        });
      const inbox = wakeDispatcher.inbox;
      const result = commit(() => {
        const { action } = requireSavedDecision(payload);
        let restarted = 0;
        // All item, ownership, revision and last-decision checks run in the
        // same transaction as the audit entries and the retry receipt.
        for (const selection of selections) {
          inbox.applyReportDecision(actor, action, selection, "restart");
          restarted += selection.itemIds.length;
        }
        return { restarted };
      });
      // Only resume coordination. No worker operation is replayed here.
      inbox.recover();
      return result;
    },

    [ECHO_RPC_METHODS.orchestratorWork]({ payload, user }) {
      const spaceId = requireScope(payload);
      if (spaceId) requireActiveSpace(store, spaceId);
      const policy = spaceId ? store.getPolicy(spaceId) : { budgets: store.getRootBudgets() };
      const inbox = wakeDispatcher.inbox;
      const action =
        payload.actionId === undefined
          ? undefined
          : store.actions.getAction(requireRpcString(payload, "actionId") as ActionId);
      const { pendingCursor } = payload;
      const selectedPendingId =
        payload.selectedPendingId === undefined
          ? undefined
          : requireRpcString(payload, "selectedPendingId");
      const resultId =
        payload.resultId === undefined ? undefined : requireRpcString(payload, "resultId");
      if (
        action === null ||
        (action &&
          (spaceId === null ||
            action.spaceId !== spaceId ||
            !isReportDecision(action) ||
            !isActionThreadCurrentInSpace(store, action, spaceId) ||
            resultId !== undefined)) ||
        (payload.includePending !== undefined && typeof payload.includePending !== "boolean") ||
        (selectedPendingId !== undefined && payload.includePending !== true) ||
        (payload.includePending === true && action?.status !== "resolved") ||
        (pendingCursor !== undefined &&
          (payload.includePending !== true ||
            !isPendingCursor(pendingCursor) ||
            pendingCursor.spaceId !== spaceId ||
            pendingCursor.actionId !== action?.id))
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose a report decision in this Space.",
        });
      const { results, nextPendingCursor, selectedPendingReport } = inbox.activityPage(
        spaceId,
        resultId,
        action,
        payload.includePending === true,
        pendingCursor,
        selectedPendingId,
        user.scopes.includes(AuthOrchestrationOperateScope),
      );
      const canChangeMode = permissions.forWork(user, spaceId);
      const workers = store.activeWorkers(spaceId).flatMap((t) => {
        if (mirror.isArchived(t.environmentId, t.threadId)) return [];
        const shell = mirror.getThreadShell(t.environmentId, t.threadId);
        const latest = results.find(
          (r) => r.environmentId === t.environmentId && r.threadId === t.threadId,
        );
        return [
          {
            environmentId: t.environmentId,
            threadId: t.threadId,
            spaceId: t.spaceId,
            remoteControls: remoteWorkerControls(user, t.spaceId, shell),
            ...(shell?.runtimeMode
              ? { runtimeMode: shell.runtimeMode, canChangeRuntimeMode: canChangeMode(t, shell) }
              : {}),
            managed: t.managed,
            launchedByEcho: t.launchedByEcho,
            title: shell?.title || latest?.title || "Worker",
            projectId: shell?.projectId ?? null,
            assignmentRevision: t.assignmentRevision,
            ...store.workerCapture.diagnostics(
              t.environmentId,
              t.threadId,
              t.spaceId,
              shell?.projectId,
            ),
            status: t.connected ? (shell?.status ?? "offline") : "offline",
            latestRunId: shell?.latestRunId ?? latest?.runId ?? null,
            startedAt: shell?.startedAt ?? null,
            updatedAt: shell?.updatedAt ?? latest?.completedAt ?? "",
            runningSubagentCount: shell?.runningSubagentCount ?? 0,
            hasPendingWork: !!shell?.hasPendingWork,
            settled: !!shell?.settled,
          },
        ];
      });
      const pendingOperations = Number(
        database.db
          .prepare(
            "SELECT COUNT(*) AS n FROM worker_operation WHERE finished_at IS NULL AND (? IS NULL OR space_id=?)",
          )
          .get(spaceId, spaceId)?.n,
      );
      return {
        workers,
        results,
        ...(payload.includePending === true ? { nextPendingCursor } : {}),
        ...(selectedPendingId !== undefined ? { selectedPendingReport } : {}),
        ...(action?.status === "open" || action?.status === "snoozed"
          ? inbox.reportDecisionSnapshot(action, results)
          : {}),
        ...(policy ? budgets.workSummary(spaceId, policy) : { budget: null }),
        pendingOperations,
        pendingReports: inbox.pendingCount(spaceId),
        pendingReviews: workers.filter((w) => reviewLoop.ownsReview(w.environmentId, w.threadId))
          .length,
      };
    },

    async [ECHO_RPC_METHODS.orchestratorHistory]({ payload }) {
      const spaceId = requireScope(payload);
      const currentThreadId =
        spaceId === null
          ? orchestratorThreads.getRootThreadId()
          : requireActiveSpace(store, spaceId).orchestratorThreadId;
      const cursor = payload.cursor === undefined ? null : requireRpcString(payload, "cursor");
      const workspacePath = orchestratorThreads.orchestratorWorkspacePath(spaceId);
      if (!host.listMasterOrchestratorHistory) {
        throw new EchoRpcError({
          code: "unavailable",
          reason: "History is unavailable on this Master.",
        });
      }
      try {
        return await host.listMasterOrchestratorHistory({
          workspacePath,
          currentThreadId,
          cursor,
        });
      } catch {
        throw new EchoRpcError({
          code: "unavailable",
          reason: "Could not load Orchestrator history.",
        });
      }
    },

    async [ECHO_RPC_METHODS.orchestratorEnsureThread]({ actor, payload }) {
      const spaceId = requireScope(payload);
      const ensured = await ensureOrchestratorThread(actor, spaceId);
      return {
        environmentId: ensured.environmentId,
        threadId: ensured.threadId,
      };
    },

    async [ECHO_RPC_METHODS.orchestratorSend]({ actor, payload }) {
      const spaceId = requireScope(payload);
      const message = requireRpcString(payload, "message");
      recordConversationText(store, spaceId, message);
      const contextNote =
        typeof payload.contextNote === "string" && payload.contextNote.trim().length > 0
          ? payload.contextNote.trim()
          : null;

      const ensured = await ensureOrchestratorThread(actor, spaceId);
      const prompt = orchestratorUserPrompt(message, contextNote);

      const release = store.automationDispatches.begin();
      try {
        const sent = await gateway.sendMasterOrchestratorWake({
          orchestratorThreadId: ensured.threadId,
          workspacePath: ensured.workspacePath,
          title: ensured.title,
          provider: ensured.provider,
          model: ensured.model,
          ...(ensured.options ? { options: ensured.options } : {}),
          ...(ensured.effort === undefined ? {} : { effort: ensured.effort }),
          prompt,
        });
        orchestratorThreads.recordWakeDelivered(spaceId, sent.threadId);
        return {
          environmentId: ensured.environmentId,
          threadId: sent.threadId,
          runId: sent.runId ?? null,
        };
      } catch (err) {
        throw new EchoRpcError({
          code: "unavailable",
          reason: err instanceof Error ? err.message : String(err),
        });
      } finally {
        release();
      }
    },

    async [ECHO_RPC_METHODS.orchestratorSetProfile]({ commit, actor, payload }) {
      const spaceId = requireScope(payload);
      let decoded: OrchestratorProfile;
      try {
        decoded = decodeOrchestratorProfile(payload.profile);
      } catch (err) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: `Invalid orchestrator profile: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      const profile = await applyOrchestratorProfile(spaceId, decoded);
      return commit(() => {
        if (spaceId) store.updatePolicy(actor, spaceId, { orchestratorProfile: profile });
        else store.setRootOrchestratorProfile(actor, profile);
        return profile;
      });
    },

    async [ECHO_RPC_METHODS.orchestratorSetRootModel]({ commit, actor, payload }) {
      let override: RootModelOverride;
      try {
        override = decodeRootModel(payload.override);
      } catch {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose a valid model for Action questions or Widget Studio.",
        });
      }
      if (override.selection)
        await host.resolveOrchestratorProfile?.(profileFromSelection(override.selection));
      return commit(() => store.setRootModel(actor, override));
    },

    [ECHO_RPC_METHODS.orchestratorSetRootBudgets]({ commit, actor, payload }) {
      let decoded: RootBudgets;
      try {
        decoded = decodeRootBudgets(payload.budgets);
      } catch (err) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: `Invalid Root budgets: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      const saved = commit(() => store.setRootBudgets(actor, decoded));
      wakeDispatcher.budgetsChanged(null);
      return saved;
    },
  } satisfies Partial<RpcHandlers>;
}
