import {
  applyProposal,
  assistanceProposalExpired,
  assistanceTaskSummary,
} from "../engine/ActionProposals.ts";
import { clarificationContext } from "../engine/prompts.ts";
import { isUserDenial } from "../AutomationDispatches.ts";
import { nowIso } from "../time.ts";
import { recentInspectionFailure } from "../inspection/recentFailure.ts";
import { readPullRequestEvidence } from "../evidence/EvidenceResolver.ts";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ActionResolution,
  acceptsRecoveryChoice,
  isRecoveryChoice,
  isRouteRecovery,
  isWorkerRecovery,
  assistanceExpiresAt,
  effectClassOf,
  isManualSetupAction,
  isProjectPicker,
  isOperationApproval,
  isTargetGuidance,
  isIssueDraftAction,
  isReportDecision,
  manualHandoffCopy,
  reportDecisionContext,
  allowsReportStop,
  isTerminalRecovery,
  ECHO_RPC_METHODS,
  EchoRpcError,
  acceptsStepAnswer,
  type Action,
  type ActionId,
  type SpaceId,
  type EffectPayload,
  type GoalId,
  type IsoDateTime,
  type RunId,
} from "@echo/contracts";
import type { DecisionDelivery } from "../engine/DecisionDelivery.ts";
import { syncUnsentApproval } from "../engine/WorkerApproval.ts";
import { assertWorkerLaunchMode, prepareWorkerEffect } from "../engine/workerDispatch.ts";
import type { EffectExecutor } from "../engine/EffectExecutor.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import {
  cancelLaunch,
  selectLaunchProject,
  launchCheckInfo,
  recheckLaunch,
} from "../mcp/launchProject.ts";
import { machineProblem, verifyCheckout } from "../mcp/launchTargets.ts";
import { resolveIssueDraftAction } from "../mcp/issueDraftAction.ts";
import { issueProgress, reviewIssues } from "../engine/IssueDelivery.ts";
import { githubCliIssues, type GitHubIssues } from "../engine/GitHubIssues.ts";
import type { PublicGitHubIssueVerifier } from "../mcp/publicGitHubIssueVerify.ts";
import type { WorkerOperations } from "../mcp/WorkerOperations.ts";
import type { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex, newId } from "../recordIdentity.ts";
import { workerAnswerTargets, workerQuestionContext } from "../engine/WorkerQuestionHistory.ts";
import { recordConversationText, resolveServerActionLocale } from "../engine/conversationLocale.ts";
import {
  requireGoal,
  requireCheck,
  requireActiveSpace,
  requireRpcString,
  type RpcHandlers,
  type RpcRequest,
  type EnsureOrchestratorThread,
} from "./rpc.ts";

const isActionResolution = Schema.is(ActionResolution);

function proposedGoalIdForAction(action: Action): GoalId | null {
  // Worker request IDs are opaque and can have the same prefix as internal actions.
  if (
    action.source !== "orchestrator" ||
    action.sourceRef !== action.dedupeKey ||
    !action.dedupeKey.startsWith("goal_proposal:")
  )
    return null;
  return action.dedupeKey.slice("goal_proposal:".length) as GoalId;
}

function formatResolutionForForwarding(
  action: Action,
  resolution: ActionResolution,
  targets: ReadonlyMap<string, string>,
): string | null {
  const parts: Array<string> = [];
  if (resolution.optionId) {
    const opt = action.options.find((o) => o.id === resolution.optionId);
    parts.push(`Selected option: ${opt?.label ?? resolution.optionId}`);
  }
  if (resolution.note && resolution.note.trim().length > 0) {
    const label =
      resolution.answers && action.dedupeKey.startsWith("report-question:")
        ? "Additional note"
        : "User response";
    parts.push(`${label}: ${resolution.note.trim()}`);
  }
  if (resolution.answers && Object.keys(resolution.answers).length > 0) {
    const answers = resolution.answers;
    const formattedAnswers = action.steps
      .map((step) => {
        const value = answers[step.id];
        const choice = step.choices?.find((option) => (option.value ?? option.label) === value);
        const key = targets.get(step.id);
        return `- ${key ? "[" + key + "] " : ""}${step.question} ${choice?.label ?? value}`;
      })
      .join("\n");
    parts.push(`Answers:\n${formattedAnswers}`);
  }
  if (resolution.sideChatNote && resolution.sideChatNote.trim().length > 0) {
    parts.push(`Side-chat note: ${resolution.sideChatNote.trim()}`);
  }
  if (parts.length === 0) return null;
  return `Response to Action "${action.ask}":\n${parts.join("\n")}`;
}

interface ActionServices {
  readonly operations: WorkerOperations;
  readonly store: OrchestrationStore;
  readonly host: EchoHost;
  readonly ensureOrchestratorThread: EnsureOrchestratorThread;
  readonly mirror: FleetMirror;
  readonly wakeDispatcher: WakeDispatcher;
  readonly gateway: T3Gateway;
  readonly database: OrchestrationDatabase;
  readonly deliveries: DecisionDelivery;
  readonly metrics: { wakesEnqueued: number };
  readonly executor: EffectExecutor;
  readonly verifyPublicGitHubIssue?: PublicGitHubIssueVerifier;
  readonly githubIssues?: GitHubIssues;
}

export function createActionHandlers({
  operations,
  store,
  host,
  ensureOrchestratorThread,
  mirror,
  wakeDispatcher,
  gateway,
  database,
  deliveries,
  metrics,
  executor,
  verifyPublicGitHubIssue,
  githubIssues = githubCliIssues,
}: ActionServices) {
  function readAction(actionId: ActionId): Action {
    const action = store.actions.getAction(actionId);
    if (!action) {
      throw new EchoRpcError({ code: "not_found", reason: `Action not found: ${actionId}` });
    }
    return action;
  }

  function expiredAssistance() {
    return new EchoRpcError({
      code: "conflict",
      reason: "Assistance expired. Request a fresh supervised session.",
    });
  }

  function requireAction(actionId: ActionId): Action {
    const action = readAction(actionId);
    if (action.status === "expired" && assistanceExpiresAt(action) !== null)
      throw expiredAssistance();
    return action;
  }

  // Recheck the report link on the same connection and in the same transaction
  // as the mutation, even when the question has no additional context.
  function requireQuestionReport(action: Action) {
    const { environmentId, threadId, spaceId, sourceRef } = action;
    if (!environmentId || !threadId || !spaceId || !sourceRef)
      throw new EchoRpcError({ code: "conflict", reason: "The worker request changed." });
    // The persisted steps above define the form. Look up only the original
    // ownership and the choice restriction on older, step-less Actions.
    const report = database.db
      .prepare(`SELECT r.assignment_revision, r.run_id,
              max(json_extract(item.value,'$.allowCustom') = 0) AS closed
              FROM worker_result r, json_each(r.items_json) item
              WHERE r.id=? AND r.space_id=? AND r.environment_id=? AND r.thread_id=?
                AND json_extract(item.value,'$.disposition.reference')=?
              GROUP BY r.id`)
      .get(sourceRef, spaceId, environmentId, threadId, action.id);
    if (store.fleet.getEnvironment(environmentId)?.status === "retrying")
      throw new EchoRpcError({
        code: "unavailable",
        reason: "The worker machine is offline. Nothing was sent. Reconnect and try again.",
      });
    if (
      !report ||
      !store.canAccessWorkerResult(
        environmentId,
        threadId,
        spaceId,
        Number(report.assignment_revision),
        report.run_id as RunId,
      )
    )
      throw new EchoRpcError({
        code: "conflict",
        reason: "The worker or its access changed. Check the original request before retrying.",
      });

    return report;
  }

  function requireReopenAccess(action: Action) {
    if (action.spaceId && store.getSpace(action.spaceId)?.status !== "active")
      throw new EchoRpcError({ code: "conflict", reason: "This Space is no longer active." });
    const question = action.source === "engine" && action.dedupeKey.startsWith("report-question:");
    const sent = database.db
      .prepare("SELECT state FROM action_delivery WHERE action_id=? ORDER BY rowid DESC LIMIT 1")
      .get(action.id);
    // Retired can mean the worker moved after accepting an answer.
    if (sent && (question || sent.state !== "retired"))
      throw new EchoRpcError({
        code: "conflict",
        reason:
          "An answer has been saved for delivery. Check its outcome before requesting a new decision.",
      });
    if (question) requireQuestionReport(action);
  }

  function guardActionCommit(action: Action, commit: RpcRequest["commit"]): RpcRequest["commit"] {
    if (
      (action.status !== "open" && action.status !== "snoozed") ||
      assistanceExpiresAt(action) === null
    )
      return commit;
    return (write) => {
      try {
        return commit(() => {
          const result = write();
          // Consent must still be valid after reserving any delivery or handoff.
          if (assistanceProposalExpired(action)) throw expiredAssistance();
          return result;
        });
      } catch (error) {
        // A read inside the failed transaction can itself expire the Action.
        // Reconcile after rollback so that the expiry and its delta survive.
        store.actions.getAction(action.id);
        throw error;
      }
    };
  }

  function checkSideChatId(payload: RpcRequest["payload"], threadId: string) {
    if (payload.sideChatThreadId !== undefined && payload.sideChatThreadId !== threadId)
      throw new EchoRpcError({
        code: "invalid_input",
        reason: "This conversation does not belong to this Action.",
      });
  }

  // Only one turn can start in a native side chat at a time. A retry from the
  // UI may have a new mutation ID even while the original answer is on its way.
  const pendingQuestions = new Map<ActionId, { question: string; result: Promise<unknown> }>();
  async function clarifyAction(request: RpcRequest) {
    const action = readAction(requireRpcString(request.payload, "actionId") as ActionId);
    if ((request.payload.expectedReviewRevision ?? 0) !== (action.reviewRevision ?? 0)) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "The review changed. Read the updated question before asking about it.",
      });
    }
    if (isProjectPicker(action) || isTargetGuidance(action) || isIssueDraftAction(action)) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: isIssueDraftAction(action)
          ? "Issue draft reviews cannot be sent to a side chat."
          : "Project selection and setup details cannot be sent to a side chat.",
      });
    }
    if (action.status === "expired" && assistanceExpiresAt(action) !== null) {
      // History is a lookup only. Never ensure a parent, replace a fork, change
      // its model or send a question on the strength of expired consent.
      const threadId = action.sideChatThreadId;
      if (
        request.method !== ECHO_RPC_METHODS.actionsAttachSideChat ||
        !threadId ||
        !action.spaceId ||
        isManualSetupAction(action) ||
        action.steps.some((step) => step.kind === "secret") ||
        store.actions.findActionBySideChat(threadId)?.id !== action.id
      )
        throw expiredAssistance();
      checkSideChatId(request.payload, threadId);
      const parentThreadId = requireActiveSpace(store, action.spaceId).orchestratorThreadId;
      if (!parentThreadId) throw expiredAssistance();
      return { ...action, parentThreadId, sideChatEnvironmentId: host.masterEnvironmentId };
    }
    const context = clarificationContext(action);
    if (context === null) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: "Handle private setup directly on the worker.",
      });
    }
    if (request.method === ECHO_RPC_METHODS.actionsAttachSideChat)
      return runClarification(request, action, context);
    const question = requireRpcString(request.payload, "question");
    recordConversationText(store, action.spaceId, question);
    const current = pendingQuestions.get(action.id);
    if (current) {
      if (current.question === question) return current.result;
      throw new EchoRpcError({
        code: "conflict",
        reason: "A question is already in progress. Check the side chat before asking again.",
      });
    }
    const result = runClarification(request, action, context, question);
    pendingQuestions.set(action.id, { question, result });
    try {
      return await result;
    } finally {
      pendingQuestions.delete(action.id);
    }
  }

  async function runClarification(
    { commit: save, actor, payload }: RpcRequest,
    action: Action,
    context: string,
    question?: string,
  ) {
    if (!host.clarify) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "This Master cannot open a read-only clarification.",
      });
    }
    const commit = guardActionCommit(action, save);
    let linkedThreadId = action.sideChatThreadId ?? null;
    const currentAction = (replyThreadId?: string) => {
      const current = requireAction(action.id);
      if (
        current.spaceId !== action.spaceId ||
        current.environmentId !== action.environmentId ||
        current.threadId !== action.threadId ||
        current.sourceRef !== action.sourceRef ||
        current.payloadDigest !== action.payloadDigest ||
        current.reviewRevision !== action.reviewRevision ||
        clarificationContext(current) !== context
      )
        throw new EchoRpcError({
          code: "conflict",
          reason: "The request changed. Open the latest Action to ask about it.",
        });
      if (
        replyThreadId &&
        (current.sideChatThreadId ?? null) !== linkedThreadId &&
        current.sideChatThreadId !== replyThreadId
      )
        throw new EchoRpcError({
          code: "conflict",
          reason: "Open the current side chat to ask this question.",
        });
      return current;
    };
    const beforeDispatch = (threadId?: string) => {
      if (question && store.automationPause)
        throw new EchoRpcError({
          code: "conflict",
          reason: "Automation is paused. Resume it before asking a question.",
        });
      return currentAction(threadId);
    };
    beforeDispatch();
    const parent = await ensureOrchestratorThread(actor, action.spaceId);
    // An earlier question may have just replaced an archived fork.
    linkedThreadId = beforeDispatch().sideChatThreadId ?? null;
    const modelSelection = action.spaceId
      ? store.getPolicy(action.spaceId)?.actionModelSelection
      : store.getRootModels().actionModelSelection;
    const { threadId: replyThreadId, answer } = await host.clarify({
      ...(modelSelection ? { modelSelection } : {}),
      parentThreadId: parent.threadId,
      actionId: action.id,
      linkedThreadId,
      beforeFork: beforeDispatch,
      context,
      ...(question === undefined
        ? {}
        : {
            question,
            onReady: (threadId) => {
              const current = beforeDispatch(threadId);
              linkedThreadId = threadId;
              if (current.sideChatThreadId !== threadId) {
                store.actions.updateAction(
                  actor,
                  { ...current, sideChatThreadId: threadId },
                  "action.side_chat_linked",
                );
                beforeDispatch(threadId);
              }
              return store.automationDispatches.begin();
            },
          }),
    });
    if (question === undefined) {
      checkSideChatId(payload, replyThreadId);
      return commit(() => {
        const current = currentAction(replyThreadId);
        const updated =
          current.sideChatThreadId === replyThreadId
            ? current
            : store.actions.updateAction(
                actor,
                { ...current, sideChatThreadId: replyThreadId },
                "action.side_chat_linked",
              );
        return {
          ...updated,
          parentThreadId: parent.threadId,
          sideChatEnvironmentId: parent.environmentId,
        };
      });
    }
    if (!answer.trim())
      throw new EchoRpcError({
        code: "unavailable",
        reason: "The agent returned no reply. Check the side chat.",
      });
    const exchange = {
      id: newId("ask"),
      question,
      answer,
      createdAt: nowIso(),
    };
    // The user can resolve, dismiss or ask another question while the worker replies.
    const latest = currentAction(replyThreadId);
    const updatedAction: Action = {
      ...latest,
      sideChatThreadId: replyThreadId,
      askHistory: [...(latest.askHistory ?? []), exchange],
    };
    return commit(() => {
      store.actions.updateAction(actor, updatedAction, "action.asked");
      return { exchangeId: exchange.id, answer, sideChatThreadId: replyThreadId };
    });
  }

  return {
    // Opening the draft only reads local receipts. Account checks stay user initiated.
    [ECHO_RPC_METHODS.actionsIssueAttempts]({ payload }) {
      const action = requireAction(requireRpcString(payload, "actionId") as ActionId);
      if (
        !isIssueDraftAction(action) ||
        !action.spaceId ||
        store.getSpace(action.spaceId)?.status !== "active"
      )
        throw new EchoRpcError({ code: "conflict", reason: "Issue draft unavailable." });
      return issueProgress(store, action).uncertain.map(({ index, url }) => ({ index, url }));
    },
    [ECHO_RPC_METHODS.actionsIssueReview]({ payload, actor }) {
      return reviewIssues(store, githubIssues, wakeDispatcher, actor, payload, false);
    },
    [ECHO_RPC_METHODS.actionsIssueSubmit]({ payload, actor }) {
      return reviewIssues(store, githubIssues, wakeDispatcher, actor, payload, true);
    },
    [ECHO_RPC_METHODS.recentInspectionFailure]() {
      return recentInspectionFailure(store);
    },
    [ECHO_RPC_METHODS.actionsLaunchCheck]({ payload }) {
      return launchCheckInfo(
        { store, gateway, executor, mirror, dispatcher: wakeDispatcher },
        requireAction(requireRpcString(payload, "actionId") as ActionId),
      );
    },
    [ECHO_RPC_METHODS.actionsRecheckLaunch]({ payload, commit, actor }) {
      return recheckLaunch(
        { store, gateway, executor, mirror, dispatcher: wakeDispatcher },
        requireAction(requireRpcString(payload, "actionId") as ActionId),
        commit,
        actor,
      );
    },
    [ECHO_RPC_METHODS.actionsRecovery]({ payload, user }) {
      const action = readAction(requireRpcString(payload, "actionId") as ActionId);
      const offset = payload.offset ?? 0;
      if (
        !isWorkerRecovery(action) ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose a worker recovery request and a valid page.",
        });
      return wakeDispatcher.inbox.recoveryPage(
        action,
        offset,
        user.scopes.includes(AuthOrchestrationOperateScope),
      );
    },

    async [ECHO_RPC_METHODS.actionsResolve]({ actor, method, payload, user }) {
      const actionId = requireRpcString(payload, "actionId") as ActionId;
      const resolution = payload.resolution;
      if (!isActionResolution(resolution) || resolution.savedRule !== undefined) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: 'Missing or invalid required field "resolution".',
        });
      }
      const saveRuleText =
        typeof payload.saveRuleText === "string" ? payload.saveRuleText.trim() : "";
      if (saveRuleText && !user.scopes.includes(AuthSettingsWriteScope)) {
        throw new EchoRpcError({
          code: "insufficient_scope",
          requiredScope: AuthSettingsWriteScope,
          reason: "Saving a learned rule requires settings:write.",
        });
      }

      const action = requireAction(actionId);
      if (action.source === "orchestrator" && action.effect && !action.spaceId) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "The space for this approval was removed.",
        });
      }
      if (action.status !== "open" && action.status !== "snoozed") {
        throw new EchoRpcError({
          code: "conflict",
          reason: `Action "${actionId}" is already ${action.status} and cannot be resolved again.`,
        });
      }

      const selectedOption = resolution.optionId
        ? action.options.find((o) => o.id === resolution.optionId)
        : undefined;
      if (resolution.optionId !== undefined && !selectedOption) {
        throw new EchoRpcError({ code: "invalid_input", reason: "Unknown action option." });
      }
      const coordinatorChoice = isReportDecision(action);
      const command = payload.reportCommand;
      // Check the stored intent and an independent human command. Never decide
      // from an option ID, a label, a free-form reply or the client's preview.
      if (
        (command !== undefined &&
          (!coordinatorChoice ||
            !selectedOption ||
            command !== (resolution.stopItems ? "stop" : "answer"))) ||
        (resolution.stopItems &&
          (command !== "stop" ||
            !payload.reportVersion ||
            !allowsReportStop(selectedOption?.reportIntent))) ||
        (coordinatorChoice && selectedOption?.reportIntent && command === undefined)
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason:
            resolution.locale === "fr"
              ? "Vérifiez votre choix et les suivis actuels. Une reprise ne permet pas de confirmer des arrêts. Vous pouvez enregistrer la réponse seule."
              : "Review your choice and current follow-ups. A restart request cannot include stops. You can save the answer alone.",
        });
      }
      if (
        isOperationApproval(action) &&
        selectedOption?.id !== "approve" &&
        selectedOption?.id !== "dismiss"
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose an explicit response to the worker approval.",
        });
      }
      if (isProjectPicker(action) || isTargetGuidance(action)) {
        if (
          !selectedOption ||
          saveRuleText ||
          Object.keys(resolution).some((field) => field !== "optionId" && field !== "locale") ||
          payload.reportVersion !== undefined ||
          payload.expectedDecision !== undefined ||
          payload.expectedReviewRevision !== undefined ||
          payload.recoveryVersion !== undefined
        )
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose one of the listed options.",
          });
        if (isProjectPicker(action))
          return selectLaunchProject(
            { store, gateway, executor, mirror, dispatcher: wakeDispatcher, operations },
            action,
            actor,
            selectedOption.id,
            payload.mutationId,
            sha256Hex(canonicalJson(payload)),
            resolution.locale,
          );
      }
      if (isIssueDraftAction(action)) {
        return resolveIssueDraftAction(
          {
            store,
            wakeDispatcher,
            metrics,
            ...(verifyPublicGitHubIssue ? { verifyPublicGitHubIssue } : {}),
          },
          { action, actor, method, payload, resolution, saveRuleText },
        );
      }
      if (isRecoveryChoice(action) && (saveRuleText || !acceptsRecoveryChoice(action, resolution)))
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose whether to return the work for review or close the request.",
        });
      if (payload.recoveryVersion !== undefined && !isWorkerRecovery(action))
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Only worker recoveries have a recovery version.",
        });
      const reportVersion = payload.reportVersion;
      if (
        reportVersion !== undefined &&
        (!coordinatorChoice ||
          !selectedOption ||
          typeof reportVersion !== "string" ||
          !reportVersion.trim())
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Use a report version with a choice on a linked decision.",
        });
      if (
        resolution.stopItems &&
        (!selectedOption ||
          !coordinatorChoice ||
          resolution.stopItems.length > 80 ||
          new Set(resolution.stopItems.map((selection) => selection.resultId)).size !==
            resolution.stopItems.length)
      )
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Select one option and the linked tasks or blockers to stop.",
        });
      if (
        isManualSetupAction(action) &&
        (!selectedOption ||
          saveRuleText ||
          Object.keys(resolution).some((field) => field !== "optionId" && field !== "locale"))
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason:
            "Complete private setup on the worker. Choose a listed option without including private information.",
        });
      }
      const assisted =
        action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance;
      if (
        (action.proposal || assisted) &&
        (!selectedOption || saveRuleText || resolution.note || resolution.answers)
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose one of the explicit options for this proposal.",
        });
      }
      const nativeRequest = action.source === "t3_request" || action.source === "t3_workflow";
      if (
        nativeRequest &&
        action.steps.some((step) => step.kind === "secret" || step.kind === "native")
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Complete this step in the worker thread.",
        });
      }
      // A note cannot answer a native permission prompt. Closing it without
      // dispatching its decision would leave the worker waiting indefinitely.
      if (
        nativeRequest &&
        action.kind === "approval" &&
        (selectedOption?.effect?.kind !== "answer_request" ||
          selectedOption.effect.decision !== selectedOption.id ||
          resolution.note !== undefined ||
          resolution.answers !== undefined)
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose one of the permissions offered by the worker.",
        });
      }
      if (
        nativeRequest &&
        selectedOption?.effect?.kind === "answer_request" &&
        selectedOption.effect.decision === "acceptAlways" &&
        !user.scopes.includes(AuthSettingsWriteScope)
      ) {
        throw new EchoRpcError({
          code: "insufficient_scope",
          requiredScope: AuthSettingsWriteScope,
          reason: "Saving a permanent permission requires settings access.",
        });
      }
      if (
        action.proposal &&
        selectedOption?.id === "approve" &&
        action.proposal.kind !== "goal" &&
        action.proposal.kind !== "check" &&
        !user.scopes.includes(AuthSettingsWriteScope)
      ) {
        throw new EchoRpcError({
          code: "insufficient_scope",
          requiredScope: AuthSettingsWriteScope,
          reason: "Changing Space rules requires settings access.",
        });
      }
      const failedRun =
        action.source === "engine" &&
        action.kind === "failed" &&
        action.dedupeKey.startsWith("failed:");
      if (failedRun && (selectedOption?.id === "retry" || selectedOption?.id === "investigate")) {
        const worker =
          action.environmentId && action.threadId
            ? store.getManagedThread(action.environmentId, action.threadId)
            : null;
        const shell = worker && mirror.getThreadShell(worker.environmentId, worker.threadId);
        if (
          !worker?.managed ||
          worker.spaceId !== action.spaceId ||
          !shell ||
          shell.status !== "failed" ||
          shell.latestRunId !== action.sourceRef ||
          store.resolveThreadSpace(worker.environmentId, worker.threadId) !== action.spaceId
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "The worker changed since this failure. Check its current run before retrying.",
          });
        }
      }
      const answers = resolution.answers;
      if (action.kind === "input" && action.steps.length && (!selectedOption || answers)) {
        // One string per visible question. Never fan a note out to a whole
        // provider form, or let another client bypass a closed list of choices.
        const questions = action.steps.filter((step) => step.kind !== "secret");
        if (
          !answers ||
          Object.keys(answers).length !== questions.length ||
          questions.some(
            (step) =>
              !Object.hasOwn(answers, step.id) || !acceptsStepAnswer(step, answers[step.id]!),
          )
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Provide a valid answer for each question.",
          });
        }
      }
      if (
        answers &&
        action.steps.some((step) => step.kind === "secret" && Object.hasOwn(answers, step.id))
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Secret steps must be completed directly in the worker thread.",
        });
      }
      // A stored effect describes what was proposed. Only an explicit option
      // can authorize it, including on reviews and reopened automated actions.
      let effectToRun: EffectPayload | null = selectedOption?.effect ?? null;
      const expectedDigest =
        selectedOption?.id === "approve" && action.kind !== "input" ? action.payloadDigest : null;

      // If user answered a t3_request / t3_workflow input with freeform note or multi-question answers
      // (and did not pick an option with its own effect), send their actual input.
      const trimmedNote =
        typeof resolution.note === "string" && resolution.note.trim().length > 0
          ? resolution.note.trim()
          : undefined;
      const hasAnswers =
        resolution.answers !== undefined && Object.keys(resolution.answers).length > 0;
      if (
        !effectToRun &&
        action.kind === "input" &&
        nativeRequest &&
        action.environmentId &&
        action.threadId &&
        action.sourceRef &&
        (trimmedNote !== undefined || hasAnswers)
      ) {
        effectToRun = {
          kind: "answer_request",
          environmentId: action.environmentId,
          threadId: action.threadId,
          requestId: action.sourceRef,
          source: action.source,
          ...(trimmedNote !== undefined ? { text: trimmedNote } : {}),
          ...(hasAnswers ? { answers: resolution.answers } : {}),
        };
      }

      // An attached side-chat note is context, not a response to a worker.
      // Never resolve the Action while leaving its native request unanswered.
      if (
        nativeRequest &&
        action.kind === "input" &&
        (effectToRun?.kind !== "answer_request" ||
          (!effectToRun.text?.trim() &&
            !Object.values(effectToRun.answers ?? {}).some(
              (answer) => typeof answer === "string" && answer.trim(),
            )))
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose an option or enter an answer for the worker.",
        });
      }

      const secretStepsOnly =
        answers && action.steps.length > 0 && action.steps.every((s) => s.kind === "secret");
      if (
        !selectedOption &&
        !trimmedNote &&
        !hasAnswers &&
        !resolution.sideChatNote?.trim() &&
        !secretStepsOnly
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose an option or provide a response.",
        });
      }

      const ensureMachine = () => {
        if (!effectToRun) return;
        const write = effectClassOf(effectToRun.kind) !== "steer";
        if (!write && !(effectToRun.kind === "launch_thread" && action.source === "orchestrator"))
          return;
        const problem = machineProblem(store, effectToRun.environmentId, write);
        if (problem)
          throw new EchoRpcError({
            code: "unavailable",
            reason:
              problem === "source_control"
                ? "This machine needs source-control:write. In Settings → Environments, choose Edit permissions and enable “Write to source control”."
                : "Check the worker connection and orchestration permissions under Environments before approving.",
          });
      };
      let ensureCheckout: (() => void) | undefined;
      if (effectToRun?.kind === "launch_thread" && action.spaceId) {
        ensureMachine();
        if (effectToRun.checkoutDigest)
          ensureCheckout = await verifyCheckout(
            { store, gateway },
            action.spaceId,
            effectToRun,
            effectToRun.checkoutDigest,
          );
        assertWorkerLaunchMode(effectToRun, store.getPolicy(action.spaceId));
      }
      if (
        effectToRun &&
        "projectId" in effectToRun &&
        action.spaceId &&
        !(
          effectToRun.kind === "launch_thread" &&
          effectToRun.purpose === "helper" &&
          effectToRun.projectId === "echo_helper_" + action.spaceId
        ) &&
        !store.hasSpaceProject(action.spaceId, effectToRun.environmentId, effectToRun.projectId)
      )
        throw new EchoRpcError({
          code: "unavailable",
          reason: "The target Project is no longer linked to this Space.",
        });
      // Validate consequential targets before recording consent. Recheck at dispatch.
      if (effectToRun && effectClassOf(effectToRun.kind) !== "steer") {
        if (effectToRun.kind === "open_pr" && !user.scopes.includes(AuthOrchestrationReadScope))
          throw new EchoRpcError({
            code: "insufficient_scope",
            requiredScope: AuthOrchestrationReadScope,
            reason: "Opening a pull request from a thread requires orchestration:read.",
          });
        if (!user.scopes.includes(AuthSourceControlWriteScope))
          throw new EchoRpcError({
            code: "insufficient_scope",
            requiredScope: AuthSourceControlWriteScope,
            reason:
              "Approving branch pushes or pull request changes requires source-control:write.",
          });
        ensureMachine();
      }
      if (effectToRun?.kind === "merge_pr") {
        const pr = await readPullRequestEvidence(
          gateway,
          effectToRun.environmentId,
          effectToRun.projectId,
          effectToRun.pullRequestNumber,
        );
        if (
          !pr ||
          pr.state !== "open" ||
          pr.number !== effectToRun.pullRequestNumber ||
          !pr.headSha ||
          pr.headSha !== effectToRun.expectedHeadSha ||
          pr.baseBranch !== effectToRun.targetBranch
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "Refused merge_pr: the approved pull request target could not be verified.",
          });
      }
      const deliveryNotice =
        action.source === "engine" &&
        action.kind === "failed" &&
        action.sourceRef === action.dedupeKey &&
        action.dedupeKey.startsWith(`wake_delivery:${action.spaceId ?? "root"}:`);
      const atomic = guardActionCommit(action, (write) => store.atomic(write));
      const { saved, pending, delivery, resume, afterDeliveryDecision } = atomic(() => {
        ensureMachine();
        ensureCheckout?.();
        const current = requireAction(actionId);
        if (
          current.reviewRevision !== action.reviewRevision ||
          (payload.expectedReviewRevision ?? 0) !== (current.reviewRevision ?? 0) ||
          (payload.expectedDecision !== undefined &&
            (!isReportDecision(current) ||
              canonicalJson(payload.expectedDecision) !==
                canonicalJson(reportDecisionContext(current)))) ||
          current.status !== action.status ||
          current.source !== action.source ||
          current.sourceRef !== action.sourceRef ||
          current.dedupeKey !== action.dedupeKey ||
          current.payloadDigest !== action.payloadDigest ||
          canonicalJson(current.proposal) !== canonicalJson(action.proposal) ||
          canonicalJson(current.steps) !== canonicalJson(action.steps) ||
          canonicalJson(current.options) !== canonicalJson(action.options)
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "The request changed. Refresh before answering.",
          });
        if (current.source === "engine" && current.dedupeKey.startsWith("report-question:")) {
          const report = requireQuestionReport(current);
          if (
            (current.kind !== "input" && !selectedOption) ||
            (current.kind === "input" &&
              !current.steps.length &&
              (hasAnswers || (!selectedOption && report.closed === 1)))
          ) {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Choose one of the listed options.",
            });
          }
        }
        // The user may be answering an older projection. Record precisely what
        // they reviewed in the same transaction that changes the report queue.
        if (isWorkerRecovery(current))
          wakeDispatcher.inbox.recordRecoveryDecision(current, payload.recoveryVersion);
        // Check the whole set before saving a rule, answer, stop or wake. Per-row
        // checks below still guard every selected item, including on older clients.
        const reports =
          coordinatorChoice && current.spaceId
            ? wakeDispatcher.inbox.reportDecisionSnapshot(current)
            : undefined;
        if (reportVersion !== undefined && reportVersion !== reports?.reportVersion)
          throw new EchoRpcError({
            code: "conflict",
            reason: "Linked follow-ups changed. Review them before saving.",
          });
        let waitForWorker =
          effectToRun?.kind === "launch_thread" ||
          effectToRun?.kind === "send_message" ||
          effectToRun?.kind === "answer_request";
        if (action.proposal && selectedOption?.id === "approve")
          applyProposal(store, actor, action);

        if (action.proposal?.kind === "check" && selectedOption?.id === "decline") {
          const check = requireCheck(store, action.proposal.checkId);
          if (
            check.status !== "proposed" ||
            sha256Hex(canonicalJson(check)) !== action.proposal.expectedDigest ||
            requireGoal(store, check.goalId).spaceId !== action.spaceId
          ) {
            throw new EchoRpcError({
              code: "conflict",
              reason: "The check is no longer pending.",
            });
          }
          store.goals.updateCheck(actor, "user", check.id, { status: "removed" });
        }
        const pauseIdle =
          action.source === "engine" &&
          action.sourceRef &&
          action.dedupeKey === `stalled_goal:${action.sourceRef}` &&
          selectedOption?.id === "pause";
        if (pauseIdle) {
          const goal = store.goals.getGoal(action.sourceRef as GoalId);
          if (!goal || goal.spaceId !== action.spaceId || goal.status !== "active") {
            throw new EchoRpcError({ code: "conflict", reason: "The Goal is no longer active." });
          }
          store.goals.updateGoal(actor, goal.id, { status: "paused" });
        }

        // Special handling: verifier-ready human check Action
        if (
          action.source === "engine" &&
          action.checkId &&
          action.dedupeKey === `verifier_ready:${action.checkId}` &&
          action.sourceRef === `verifier:${action.checkId}` &&
          resolution.optionId === "mark_met"
        ) {
          const check = requireCheck(store, action.checkId, "active");
          if (
            check.heldOpen ||
            check.met ||
            check.decider !== "human" ||
            requireGoal(store, check.goalId).spaceId !== action.spaceId
          )
            throw new EchoRpcError({
              code: "conflict",
              reason: "Review the current check before deciding.",
            });
          store.goals.updateCheck(actor, "user", action.checkId, {
            met: true,
            heldOpen: false,
            proofKind: "attestation",
            proofText: resolution.note ?? "Confirmed after automated verifier check.",
            proofBy: user.subject,
            proofAt: nowIso(),
          });
        }

        // Special handling: proposed goal Action from echo_propose_goal
        const proposedGoalId = proposedGoalIdForAction(action);
        if (proposedGoalId) {
          const proposedGoal = store.goals.getGoal(proposedGoalId);
          if (proposedGoal?.status !== "paused" || proposedGoal.spaceId !== action.spaceId) {
            throw new EchoRpcError({
              code: "conflict",
              reason: "This goal proposal is no longer pending.",
            });
          }
          if (resolution.optionId === "accept_goal") {
            const receipt = database.db
              .prepare("SELECT checks_json FROM goal_consent WHERE goal_id=?")
              .get(proposedGoalId);
            const checks = store.goals.listChecksForGoal(proposedGoalId);
            // Old proposals only carried a visible list. Match that text exactly or
            // require a new proposal. Never approve a later check by association.
            const summaryWithoutReceipt = checks.length
              ? "Proposed goal with " +
                checks.length +
                " check(s):\n" +
                checks.map((c) => "- " + c.text).join("\n")
              : 'Proposed goal "' +
                proposedGoal.title +
                '" awaits your approval before becoming active.';
            const approved = receipt
              ? new Map<string, string>(JSON.parse(String(receipt.checks_json)))
              : new Map(checks.map((c) => [c.id, sha256Hex(canonicalJson(c))]));
            const selected = checks.filter((c) => approved.has(c.id));
            if (
              (!receipt && summaryWithoutReceipt !== action.summary) ||
              selected.length !== approved.size ||
              selected.some(
                (c) =>
                  c.status !== "proposed" || approved.get(c.id) !== sha256Hex(canonicalJson(c)),
              )
            )
              throw new EchoRpcError({
                code: "conflict",
                reason: "The proposed checks changed. Request a fresh review.",
              });
            store.atomic(() => {
              store.goals.updateGoal(actor, proposedGoalId, { status: "active" });
              for (const c of selected)
                store.goals.updateCheck(actor, "user", c.id, { status: "active" });
            });
          } else if (resolution.optionId === "dismiss_goal") {
            store.goals.deleteGoal(actor, proposedGoalId);
          }
        }

        // Manual inspection ends the handoff. Accepting a review informs the
        // Orchestrator only. Messaging the worker would start another review.
        const manualInspection =
          action.source === "engine" &&
          action.kind === "failed" &&
          selectedOption?.id === "dismiss";
        const reviewAccepted =
          action.source === "engine" &&
          action.kind === "review" &&
          selectedOption?.id === "approve_review";
        // A coordinator choice can carry both a new direction and explicit
        // stops. The thread identifies the context, not a worker to restart.
        const shouldContinue =
          (action.source === "orchestrator" || action.source === "engine") &&
          !action.steps.some((step) => step.kind === "secret") &&
          !manualInspection &&
          !deliveryNotice &&
          (coordinatorChoice || selectedOption?.id !== "dismiss") &&
          !(action.effect && ["dismiss", "decline", "reject"].includes(selectedOption?.id ?? "")) &&
          !pauseIdle &&
          !action.dedupeKey.startsWith("budget_daily:");
        if (
          shouldContinue &&
          !coordinatorChoice &&
          !reviewAccepted &&
          !(failedRun && selectedOption?.id === "investigate") &&
          !action.effect &&
          !action.proposal &&
          !proposedGoalId &&
          !action.dedupeKey.startsWith("delivery:") &&
          !isRecoveryChoice(action)
        ) {
          const targets = workerAnswerTargets(store, action);
          if (!targets)
            throw new EchoRpcError({
              code: "conflict",
              reason:
                "The source report is unavailable or has changed. Nothing was sent. Refresh the Action before trying again.",
            });
          const forwardedMessage = formatResolutionForForwarding(action, resolution, targets);
          if (forwardedMessage) {
            if (!waitForWorker && action.environmentId && action.threadId) {
              const managed = store.getManagedThread(action.environmentId, action.threadId);
              if (managed && managed.managed) {
                effectToRun = prepareWorkerEffect(
                  {
                    kind: "send_message",
                    environmentId: action.environmentId,
                    threadId: action.threadId,
                    message: forwardedMessage,
                  },
                  managed.purpose,
                );
                waitForWorker = true;
              }
            }
          }
        }

        if (saveRuleText && action.spaceId) {
          store.addLearnedRule(actor, action.spaceId, saveRuleText, action.id);
        }

        const latestAction = requireAction(actionId);
        const resolved: Action = {
          ...latestAction,
          status: "resolved",
          snoozedUntil: null,
          resolvedBy: "user",
          resolution: {
            ...resolution,
            ...(saveRuleText ? { savedRule: saveRuleText } : {}),
          },
          resolvedAt: nowIso(),
        };
        let continuation: { spaceId: SpaceId; reason: string; receipt: string } | null = null;
        const updated = store.actions.updateAction(actor, resolved, "action.resolved");
        for (const selection of resolution.stopItems ?? [])
          wakeDispatcher.inbox.applyReportDecision(actor, updated, selection, "stop", true);
        if (
          effectToRun &&
          store.automationPause &&
          (store.automationDispatches.stopping || !isUserDenial(updated, effectToRun))
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "Automation is paused. Resume it before sending this answer to a worker.",
          });
        const delivery = effectToRun
          ? deliveries.reserve(actor, updated, effectToRun, expectedDigest)
          : null;
        if (!delivery) syncUnsentApproval(store, updated);
        if (isRouteRecovery(current)) {
          if (selectedOption?.id === "retry") wakeDispatcher.inbox.routes.resumeRoute(current);
          else if (selectedOption?.id === "dismiss")
            wakeDispatcher.inbox.routes.acknowledge(
              current,
              "User elected to stop coordination here.",
            );
          else
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Choose how to handle the response.",
            });
        } else if (isWorkerRecovery(action)) {
          if (selectedOption?.id === "retry") wakeDispatcher.inbox.resume(action);
          else if (selectedOption?.id !== "dismiss")
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Choose whether to resume the remaining work.",
            });
        } else if (
          action.spaceId &&
          shouldContinue &&
          !waitForWorker &&
          !(assisted && resolution.optionId === "manual")
        ) {
          const relatedGoal =
            resolution.optionId === "accept_goal"
              ? proposedGoalId
              : action.proposal?.kind === "goal" &&
                  action.proposal.operation === "resume" &&
                  selectedOption?.id === "approve"
                ? action.proposal.goalId
                : action.dedupeKey.startsWith("stalled_goal:")
                  ? action.sourceRef
                  : action.checkId
                    ? store.goals.getCheck(action.checkId)?.goalId
                    : null;
          const stopped = resolution.stopItems?.flatMap(({ itemIds }) => itemIds);
          const stopNote = stopped?.length
            ? ` The user stopped ${stopped.length} report item(s), including [${stopped.slice(0, 5).join(", ")}]. Check reportRecovery in echo_read_action for subsequent restarts. Do not retry stopped items.`
            : reports?.reportItemCount
              ? " The user saved the answer only. No linked follow-ups were stopped. This is a completed decision, not a request for another review."
              : "";
          const reason =
            action.dedupeKey.startsWith("handoff:") && selectedOption?.id === "blocked"
              ? `Action [${action.id}] resolved by user. The user needs help with manual setup for Action [${action.sourceRef}]. Read the task and offer guidance. Setup is incomplete. Do not retry dependent work, start a browser or request private values.`
              : action.dedupeKey.startsWith("delivery:")
                ? `Check the delivery status for Action [${action.sourceRef}]. Inspect the current worker and receipt without resending the operation. Report the observed outcome or a specific blocker. No new execution is authorized.`
                : `Action [${action.id}] resolved by user.${stopNote}${relatedGoal ? " Continue Goal [" + relatedGoal + "]." : ""} Read echo_read_action for the decision and continue accordingly. Choice: ${selectedOption?.id ?? "written answer"}.`;
          continuation = {
            spaceId: action.spaceId,
            reason,
            receipt: store.queueWake(action.spaceId, reason, []),
          };
        }
        if (assisted && resolution.optionId === "manual" && action.spaceId) {
          const taskSummary = assistanceTaskSummary(action.summary);
          const handoffLocale =
            resolution.locale ??
            resolveServerActionLocale(store, {
              spaceId: action.spaceId,
              primaryTexts: [taskSummary],
              fallbackAction: action,
            });
          const handoff = manualHandoffCopy(taskSummary, handoffLocale);
          store.actions.upsertAction(actor, {
            spaceId: action.spaceId,
            checkId: action.checkId,
            environmentId: null,
            threadId: null,
            source: "engine",
            sourceRef: action.id,
            dedupeKey: `handoff:${action.id}`,
            kind: "input",
            rank: 20,
            ask: handoff.ask,
            summary: handoff.summary,
            options: handoff.options,
            steps: [],
            recommendation: null,
            evidence: [],
            effect: null,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolution: null,
            undo: null,
            resolvedAt: null,
          });
        }
        if (resolution.note || saveRuleText) {
          recordConversationText(store, action.spaceId, resolution.note, saveRuleText);
        }
        const receipt = delivery ? { ...updated, deliveryId: delivery } : updated;
        const unblocked = wakeDispatcher.inbox.recheckAction(receipt);
        if (typeof payload.mutationId === "string" && payload.mutationId)
          store.mutations.saveCachedMutation(payload.mutationId, method, actor, {
            requestDigest: sha256Hex(canonicalJson(payload)),
            receipt,
          });
        return {
          afterDeliveryDecision: deliveryNotice
            ? wakeDispatcher.decideDelivery(action.spaceId, action.dedupeKey, selectedOption?.id)
            : null,
          saved: receipt,
          delivery,
          pending: continuation,
          resume: unblocked || (isRecoveryChoice(action) && shouldContinue),
        };
      });
      if (delivery) void deliveries.dispatch(delivery);
      afterDeliveryDecision?.();
      if (resume || resolution.stopItems) wakeDispatcher.inbox.recover();
      if (pending) {
        wakeDispatcher.enqueueWake(pending);
        metrics.wakesEnqueued++;
      }
      return saved;
    },

    [ECHO_RPC_METHODS.actionsSnooze]({ commit, actor, payload }) {
      const action = requireAction(requireRpcString(payload, "actionId") as ActionId);
      if (action.status !== "open" && action.status !== "snoozed") {
        throw new EchoRpcError({
          code: "conflict",
          reason: `Action "${action.id}" is ${action.status} and cannot be snoozed.`,
        });
      }
      const snoozedUntil = requireRpcString(payload, "snoozedUntil") as IsoDateTime;
      const wakeAt = Date.parse(snoozedUntil);
      if (!Number.isFinite(wakeAt)) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: `Invalid ISO timestamp for "snoozedUntil": ${snoozedUntil}`,
        });
      }
      const deadline = assistanceExpiresAt(action);
      if (deadline !== null && wakeAt >= deadline)
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose a reminder before this assistance request expires.",
        });
      const save = guardActionCommit(action, commit);
      return save(() =>
        store.actions.updateAction(
          actor,
          {
            ...action,
            status: "snoozed",
            snoozedUntil,
          },
          "action.snoozed",
        ),
      );
    },

    [ECHO_RPC_METHODS.actionsUnsnooze]({ commit, actor, payload }) {
      const action = requireAction(requireRpcString(payload, "actionId") as ActionId);
      if (action.status !== "snoozed" && action.status !== "open") {
        throw new EchoRpcError({
          code: "conflict",
          reason: `Action "${action.id}" is ${action.status} and cannot be woken.`,
        });
      }
      const save = guardActionCommit(action, commit);
      return save(() =>
        store.actions.updateAction(
          actor,
          { ...action, status: "open", snoozedUntil: null },
          "action.woken",
        ),
      );
    },

    [ECHO_RPC_METHODS.actionsDismiss]({ commit, actor, payload }) {
      const action = requireAction(requireRpcString(payload, "actionId") as ActionId);
      if (isRecoveryChoice(action))
        throw new EchoRpcError({
          code: "conflict",
          reason: "Review the outstanding work and choose an option, or snooze this request.",
        });
      if (action.status !== "open" && action.status !== "snoozed") {
        throw new EchoRpcError({
          code: "conflict",
          reason: `Action "${action.id}" is already ${action.status} and cannot be dismissed.`,
        });
      }
      let unblocked = false;
      let cancellation: ReturnType<typeof cancelLaunch> | undefined;
      const save = guardActionCommit(action, commit);
      const dismissed = save(() => {
        if (isProjectPicker(action)) {
          // A stale dismissal of a refusal must never cancel the subsequent picker.
          if (
            payload.expectedLaunchKey !== action.dedupeKey &&
            store.database.db
              .prepare(
                "SELECT 1 FROM worker_operation WHERE id=? AND json_extract(project_request_json,'$.fromCheck')=1",
              )
              .get(action.sourceRef)
          )
            throw new EchoRpcError({
              code: "conflict",
              reason: "The project check finished. Review the current selection.",
            });
          cancellation = cancelLaunch(store, action);
        }
        const updated = store.actions.updateAction(
          actor,
          {
            ...action,
            status: "dismissed",
            snoozedUntil: null,
            resolvedBy: "user",
            resolvedAt: nowIso(),
          },
          "action.dismissed",
        );
        syncUnsentApproval(store, updated);
        unblocked = wakeDispatcher.inbox.recheckAction(updated);
        return updated;
      });
      if (cancellation) wakeDispatcher.enqueueWake(cancellation);
      if (unblocked) wakeDispatcher.inbox.recover();
      return dismissed;
    },

    async [ECHO_RPC_METHODS.actionsReopen]({ commit, actor, payload }) {
      const action = requireAction(requireRpcString(payload, "actionId") as ActionId);
      if (isOperationApproval(action))
        throw new EchoRpcError({
          code: "conflict",
          reason: "This operation is closed. Review its delivery before making a new request.",
        });
      if (isProjectPicker(action) || isTargetGuidance(action))
        throw new EchoRpcError({
          code: "conflict",
          reason: "This launch decision is closed. Review the current worker request.",
        });
      if (isIssueDraftAction(action))
        throw new EchoRpcError({
          code: "conflict",
          reason: "This issue draft decision is closed. Prepare a new draft if needed.",
        });
      if (isTerminalRecovery(action))
        throw new EchoRpcError({
          code: "conflict",
          reason: "This recovery decision already took effect.",
        });
      if (action.resolution?.stopItems?.length)
        throw new EchoRpcError({
          code: "conflict",
          reason: "Open Report items and stop history to review and restart selected items.",
        });
      if (action.status !== "resolved" && action.status !== "dismissed") {
        throw new EchoRpcError({
          code: "conflict",
          reason: `Cannot reopen an action that is ${action.status}.`,
        });
      }
      if (action.source === "orchestrator" && action.effect && !action.spaceId) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "The space for this approval was removed.",
        });
      }
      if (
        action.proposal ||
        (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance)
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Request a fresh proposal to review the current scope.",
        });
      }
      if (
        action.status === "resolved" &&
        action.source === "engine" &&
        action.dedupeKey.startsWith("wake_delivery:")
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This delivery decision already took effect.",
        });
      }
      requireReopenAccess(action);
      const goalId = proposedGoalIdForAction(action);
      if (
        goalId &&
        (action.resolution?.optionId === "accept_goal" ||
          store.goals.getGoal(goalId)?.status !== "paused")
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This goal proposal is no longer pending.",
        });
      }
      if (action.source === "engine" && action.sourceRef?.startsWith("verifier:")) {
        const check = action.checkId && store.goals.getCheck(action.checkId);
        if (
          !check ||
          check.status !== "active" ||
          check.decider !== "human" ||
          check.met ||
          check.heldOpen ||
          !check.lastVerifiedAt
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "This verifier confirmation is no longer pending.",
          });
        }
      }
      const sendUndo = payload.sendUndoToThread === true;
      if (sendUndo) {
        const undoInstruction = action.undo?.instruction?.trim();
        if (
          action.status !== "resolved" ||
          action.resolvedBy !== "echo" ||
          action.undo?.undoneAt ||
          !undoInstruction ||
          !action.environmentId ||
          !action.threadId
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "No undo instruction is available for this worker. Reopen the Action instead.",
          });
        // Bind the corrective turn to the destination and instruction the
        // user reviewed. Another device may already have resolved it again.
        const expected = {
          environmentId: action.environmentId,
          threadId: action.threadId,
          resolvedAt: action.resolvedAt,
          instruction: undoInstruction,
        };
        if (
          !payload.expectedUndo ||
          canonicalJson(payload.expectedUndo) !== canonicalJson(expected)
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Review the current worker and correction before sending.",
          });
        }
        const undoRes = await executor.executeUndoMessage({
          actor,
          action,
          ...(typeof payload.mutationId === "string" && payload.mutationId
            ? { mutationId: payload.mutationId }
            : {}),
          message: `Undo previous automated decision: ${undoInstruction}`,
        });
        if (undoRes.outcome === "refused") {
          throw new EchoRpcError({
            code: undoRes.effect.gateVerdict === "refuse" ? "gate_refused" : "unavailable",
            reason: undoRes.error ?? "Failed to send undo follow-up to thread.",
          });
        }
      }
      return commit(() => {
        const current = requireAction(action.id);
        if (
          current.status !== action.status ||
          current.resolvedAt !== action.resolvedAt ||
          current.deliveryId !== action.deliveryId ||
          current.resolution?.stopItems?.length
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "The decision changed. Refresh before reopening.",
          });
        requireReopenAccess(current);
        // Older versions allowed dismissing a recovery without a decision.
        // Reopen only when this notice still owns at least one report.
        if (
          isTerminalRecovery(current) ||
          (isWorkerRecovery(current) &&
            (current.status !== "dismissed" ||
              !wakeDispatcher.inbox.recoveryPage({ ...current, status: "open" }).reportCount))
        )
          throw new EchoRpcError({
            code: "conflict",
            reason: "This recovery request no longer has outstanding work.",
          });
        const reopened = store.actions.updateAction(
          actor,
          {
            ...current,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolvedAt: null,
            resolution: null,
            undo: sendUndo && action.undo ? { ...action.undo, undoneAt: nowIso() } : action.undo,
          },
          "action.reopened",
        );
        if (isReportDecision(reopened)) wakeDispatcher.inbox.restoreDecisionLinks(action);
        return reopened;
      });
    },

    [ECHO_RPC_METHODS.actionsAttachSideChat]: clarifyAction,

    [ECHO_RPC_METHODS.actionsWorkerContext]({ payload }) {
      return workerQuestionContext(
        store,
        readAction(requireRpcString(payload, "actionId") as ActionId),
      );
    },
    [ECHO_RPC_METHODS.actionsApprovalSource]({ payload }) {
      return wakeDispatcher.inbox.approvalSource(
        readAction(requireRpcString(payload, "actionId") as ActionId),
      );
    },
    [ECHO_RPC_METHODS.actionsAskFirst]: clarifyAction,
  } satisfies Partial<RpcHandlers>;
}
