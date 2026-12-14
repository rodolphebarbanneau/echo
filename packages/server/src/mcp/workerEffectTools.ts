import {
  acceptsStepAnswer,
  workerThreadTitle,
  type ActionId,
  type McpEffectResult,
  type SpaceId,
  type EnvironmentId,
  type GoalCheckId,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { archiveWorkerTitle, shortWorkerName, workerActionTitles } from "../engine/actionTitles.ts";
import { readWorkerOverride } from "../fleet/workerModel.ts";
import {
  assertCheckInSpace,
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

export function createWorkerEffectTools({
  store,
  mirror,
  executor,
  ensureHelperProject,
}: Pick<ToolServices, "store" | "mirror" | "executor" | "ensureHelperProject">) {
  /** Grouping is presentation only. Derive a native group from an already-authorized
   * worker, never accept a group ID as evidence of ownership or change the source. */
  function groupForLaunch(spaceId: SpaceId, environmentId: EnvironmentId, threadId: ThreadId) {
    const managed = store.getManagedThread(environmentId, threadId);
    if (!managed?.managed || managed.spaceId !== spaceId) {
      throw new Error("Choose a managed thread in this Space and environment to group with.");
    }
    const group = mirror?.getThreadShell(environmentId, threadId)?.group;
    if (!group) throw new Error("The selected thread has no available native Thread group.");
    return group;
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
          askTitle: archiveWorkerTitle(workerThreadTitle(shell.title, threadId)),
          summary:
            "Move this completed worker to Settled in T3. The conversation remains available. Native settlement may cancel queued automatic runs.",
        }),
      );
    },

    async echo_launch_thread({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const prompt = requireNonEmptyString(args, "prompt");
      const purpose = requireEnum(args, "purpose", ["work", "review", "helper"] as const);
      if (args.projectId !== undefined && args.environmentId !== undefined)
        assertMemberInSpace(
          store,
          scopeId,
          requireNonEmptyString(args, "environmentId") as EnvironmentId,
          requireNonEmptyString(args, "projectId") as ProjectId,
        );
      const members = store.listSpaceProjects(scopeId).map((m) => m.project);
      const isolated =
        purpose === "helper" &&
        !members.length &&
        args.environmentId === undefined &&
        args.projectId === undefined;
      const machines = store.getPolicy(scopeId)?.machines ?? [];
      const rank = (id: EnvironmentId) => {
        const index = machines.indexOf(id);
        return index === -1 ? machines.length : index;
      };
      const choices = members
        .filter(
          (m) =>
            (args.projectId === undefined || m.projectId === args.projectId) &&
            (args.environmentId === undefined
              ? store.fleet.getEnvironment(m.environmentId)?.status === "connected"
              : m.environmentId === args.environmentId),
        )
        .sort(
          (a, b) =>
            rank(a.environmentId) - rank(b.environmentId) ||
            a.environmentId.localeCompare(b.environmentId),
        );
      if (!isolated && !args.projectId && new Set(choices.map((m) => m.projectId)).size > 1)
        throw new Error("Choose a member projectId for this launch.");
      const target = isolated ? await ensureHelperProject?.(scopeId) : choices[0];
      if (!target)
        throw new Error(
          "Choose an available Project that is a member of this Space or use an isolated helper in an empty Space.",
        );
      const { environmentId, projectId } = target;
      if (!isolated) assertMemberInSpace(store, scopeId, environmentId, projectId);
      const group =
        args.groupWithThreadId === undefined
          ? null
          : groupForLaunch(
              scopeId,
              environmentId,
              requireNonEmptyString(args, "groupWithThreadId") as ThreadId,
            );
      if (args.checkId !== undefined) {
        assertCheckInSpace(store, scopeId, requireNonEmptyString(args, "checkId") as GoalCheckId);
      }
      const override = readWorkerOverride(args.provider, args.model);
      const policy = store.getPolicy(scopeId);
      const title = workerThreadTitle(typeof args.title === "string" ? args.title : null, null);
      const res = await executor.proposeAutomatedEffect({
        operationId,
        actor,
        spaceId: scopeId,
        wakeId: activeWake?.id ?? null,
        payload: {
          kind: "launch_thread",
          environmentId,
          projectId,
          prompt,
          ...(override ? { provider: override.instanceId, model: override.model } : {}),
          ...(group ? { group } : {}),
          ...(title ? { title } : {}),
          purpose,
          ...(args.checkId ? { checkId: args.checkId as GoalCheckId } : {}),
          ...(isolated
            ? { runtimeMode: "approval-required" as const }
            : policy
              ? { runtimeMode: policy.threadRuntimeMode }
              : {}),
          ...(typeof args.baseBranch === "string" ? { baseBranch: args.baseBranch } : {}),
          ...(typeof args.useWorktree === "boolean" ? { useWorktree: args.useWorktree } : {}),
        },
        askTitle: title ? `Start “${shortWorkerName(title)}”?` : "Start a new worker?",
        summary: prompt.slice(0, 300),
      });
      return formatEffectResult(res);
    },

    async echo_send_message({ binding, args, actor, operationId, activeWake }) {
      const scopeId = requireSpaceScope(binding);
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const message = requireNonEmptyString(args, "message");
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      const shell = mirror?.getThreadShell(environmentId, threadId);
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
        ...workerActionTitles("send_message", workerThreadTitle(shell?.title, threadId)),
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
      return formatEffectResult(res);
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
      return formatEffectResult(res);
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
      return formatEffectResult(res);
    },
  } satisfies Partial<ToolHandlers>;
}
