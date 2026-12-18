import {
  acceptsStepAnswer,
  workerThreadTitle,
  type ActionId,
  type McpEffectResult,
  type SpaceId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { archiveWorkerTitle, workerActionTitles } from "../engine/actionTitles.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import type { EffectRequestResult } from "../engine/EffectExecutor.ts";
import { redactCredentials } from "../redaction.ts";
import { launchWorker } from "./launchProject.ts";
import { machineProblem, targetGuidance } from "./launchTargets.ts";
import { truncateChars } from "./mcpResponseBudget.ts";
import {
  assertMemberInSpace,
  assertThreadInSpace,
  requireSpaceScope,
  requireNonEmptyString,
  requireString,
  requireInteger,
  requireEnum,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

function formatEffectResult(res: {
  readonly outcome: "executed" | "needs_approval" | "refused";
  readonly effect: { readonly id: string };
  readonly action?: { readonly id: ActionId };
  readonly threadId?: ThreadId;
  readonly reason: string;
}): McpEffectResult {
  return {
    outcome: res.outcome,
    effectId: res.effect.id,
    ...(res.action ? { actionId: res.action.id } : {}),
    ...(res.threadId ? { threadId: res.threadId } : {}),
    reason: res.reason,
  };
}

export function createWorkerEffectTools(services: ToolServices) {
  const { store, mirror, executor } = services;
  function writeResult(spaceId: SpaceId, result: EffectRequestResult): McpEffectResult {
    const reason = truncateChars(redactCredentials(result.reason), 1000);
    const receipt = { ...formatEffectResult(result), reason };
    if (
      result.outcome !== "refused" ||
      result.action ||
      store.getSpace(spaceId)?.status !== "active"
    )
      return receipt;
    // Machine permissions can change while the gateway is checking the target.
    // A generic failure (including a timeout or stale PR) says nothing about
    // remote write access. Only attach guidance for a known blocker.
    const problem =
      result.failure === "limit"
        ? "limit"
        : (machineProblem(store, result.effect.payload.environmentId, true) ?? result.failure);
    if (!problem) return receipt;
    const guidance = targetGuidance(store, spaceId, problem, result.effect.id);
    return {
      ...guidance,
      effectId: result.effect.id,
      reason: reason + " " + guidance.reason,
    };
  }
  function checkWrite(
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    operationId: string | undefined,
  ) {
    const problem = machineProblem(store, environmentId, true);
    return problem && operationId ? targetGuidance(store, spaceId, problem, operationId) : null;
  }
  return {
    async echo_archive_thread({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const worker = store.getManagedThread(environmentId, threadId);
      if (!worker?.managed || !worker.launchedByEcho || worker.spaceId !== scopeId) {
        throw new Error("Only Echo workers managed by this Space can be archived.");
      }
      const shell = mirror?.getThreadShell(environmentId, threadId);
      if (
        !shell?.latestRunId ||
        shell.status !== "completed" ||
        shell.hasPendingWork ||
        shell.settled ||
        shell.pendingRequests.length
      ) {
        throw new Error("Wait for a completed worker with no pending work before archiving.");
      }
      const locale = resolveServerActionLocale(store, { spaceId: scopeId });
      return formatEffectResult(
        await executor.proposeAutomatedEffect({
          operationId,
          actor,
          spaceId: scopeId,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "settle_thread",
            environmentId,
            threadId,
            expectedLatestRunId: shell.latestRunId,
          },
          askTitle: archiveWorkerTitle(workerThreadTitle(shell.title, threadId), locale),
          summary:
            locale === "fr"
              ? "Déplacer ce worker terminé vers Settled dans T3. La conversation restera accessible. T3 peut annuler les exécutions automatiques en attente."
              : "Move this completed worker to Settled in T3. The conversation remains available. Native settlement may cancel queued automatic runs.",
        }),
      );
    },

    echo_launch_thread: (call) => launchWorker(services, call),

    async echo_send_message({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const message = requireNonEmptyString(args, "message");
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      const shell = mirror?.getThreadShell(environmentId, threadId);
      const locale = resolveServerActionLocale(store, {
        spaceId: scopeId,
        primaryTexts: [message],
        preferLiveConversation: true,
      });
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "send_message",
          environmentId,
          threadId,
          message,
        },
        ...workerActionTitles("send_message", workerThreadTitle(shell?.title, threadId), locale),
        summary: message.slice(0, 300),
      });
      return formatEffectResult(res);
    },

    async echo_answer_input({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const requestId = requireNonEmptyString(args, "requestId");
      const answer = requireNonEmptyString(args, "answer");
      const rationale = requireNonEmptyString(args, "rationale");
      const undoInstruction = requireNonEmptyString(args, "undoInstruction");
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      const shell = mirror?.getThreadShell(environmentId, threadId);
      const request = shell?.pendingRequests.find((r) => r.requestId === requestId);
      if (
        !request ||
        request.userOnly ||
        request.nativeOnly ||
        request.incomplete ||
        request.kind !== "input" ||
        request.source !== "t3_request"
      ) {
        throw new Error(
          "Only a current, non-private worker question can be answered automatically.",
        );
      }
      const questions = request.steps ?? [];
      const question = questions[0];
      if (questions.length > 1 || (question && !acceptsStepAnswer(question, answer))) {
        throw new Error("This answer cannot resolve the requested form. Use the existing Action.");
      }
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "answer_request",
          environmentId,
          threadId,
          requestId,
          source: "t3_request",
          ...(question ? { answers: { [question.id]: answer } } : { text: answer }),
        },
        ...workerActionTitles("answer_request", workerThreadTitle(shell?.title, threadId)),
        summary: answer,
        rationale,
        undoInstruction,
      });
      return formatEffectResult(res);
    },

    async echo_publish_branch({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const branch = requireNonEmptyString(args, "branch");
      if (args.force !== undefined && typeof args.force !== "boolean") {
        throw new Error('Invalid argument "force" (expected boolean).');
      }
      assertMemberInSpace(store, scopeId, environmentId, projectId);
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      const guidance = checkWrite(scopeId, environmentId, operationId);
      if (guidance) return guidance;
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "publish_branch",
          environmentId,
          projectId,
          threadId,
          branch,
          force: args.force === true,
        },
        askTitle: `Push branch "${branch}"${args.force ? " (force)" : ""}?`,
        summary: `Publish branch ${branch} on project ${projectId}.`,
      });
      return writeResult(scopeId, res);
    },

    async echo_open_pr({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const branch = requireNonEmptyString(args, "branch");
      const baseBranch = requireNonEmptyString(args, "baseBranch");
      const title = requireNonEmptyString(args, "title");
      const body = requireString(args, "body");
      assertMemberInSpace(store, scopeId, environmentId, projectId);
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      const guidance = checkWrite(scopeId, environmentId, operationId);
      if (guidance) return guidance;
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "open_pr",
          environmentId,
          projectId,
          threadId,
          branch,
          baseBranch,
          title,
          body,
          ...(typeof args.draft === "boolean" ? { draft: args.draft } : {}),
        },
        askTitle: `Open pull request "${title}"?`,
        summary: `Open PR from ${branch} into ${baseBranch}.`,
      });
      return writeResult(scopeId, res);
    },

    async echo_merge_pr({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
      const pullRequestNumber = requireInteger(args, "pullRequestNumber");
      const targetBranch = requireNonEmptyString(args, "targetBranch");
      const expectedHeadSha = requireNonEmptyString(args, "expectedHeadSha");
      const method = requireEnum(args, "method", ["merge", "squash", "rebase"] as const);
      const threadId =
        typeof args.threadId === "string" && args.threadId.trim()
          ? (args.threadId.trim() as ThreadId)
          : undefined;
      assertMemberInSpace(store, scopeId, environmentId, projectId);
      if (threadId !== undefined) {
        assertThreadInSpace(store, scopeId, environmentId, threadId);
      }
      const guidance = checkWrite(scopeId, environmentId, operationId);
      if (guidance) return guidance;
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "merge_pr",
          environmentId,
          projectId,
          ...(threadId !== undefined ? { threadId } : {}),
          pullRequestNumber,
          targetBranch,
          expectedHeadSha,
          method,
        },
        askTitle: `Merge PR #${pullRequestNumber} into ${targetBranch}?`,
        handledTitle: `Merged PR #${pullRequestNumber} into ${targetBranch}`,
        summary: `Merge PR #${pullRequestNumber} (head ${expectedHeadSha.slice(0, 7)}) into ${targetBranch}.`,
      });
      return writeResult(scopeId, res);
    },
  } satisfies Partial<ToolHandlers>;
}
