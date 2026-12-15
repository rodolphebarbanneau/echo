import { boundedWorkerRead } from "./WorkerOperations.ts";
import {
  ActionStep,
  EvidenceReference,
  ReportItemSelection,
  isReportDecision,
  VerifierConfig,
  type Action,
  type ActionId,
  type ActionOption,
  type ActionRecommendation,
  type SpaceId,
  type EnvironmentId,
  type EvidenceBlock,
  type GoalCheckId,
  type GoalId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import {
  proposeAssistance,
  proposeCheckDecision,
  proposeGoalChange,
  proposeRule,
} from "../engine/ActionProposals.ts";
import { enforceEvidenceByteCap } from "../evidence/EvidenceResolver.ts";
import { newId, canonicalJson, sha256Hex } from "../recordIdentity.ts";
import {
  assertCheckInSpace,
  assertMemberInSpace,
  assertThreadInSpace,
  requireSpaceScope,
  requireNonEmptyString,
  requireString,
  requireEnum,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

/**
 * Strips any `effect` payload from orchestrator-supplied ActionOption entries so an orchestrator
 * can never smuggle un-gated side effects onto user option buttons.
 */
function sanitizeOrchestratorOptions(raw: unknown): Array<ActionOption> {
  if (!Array.isArray(raw)) return [];
  const out: Array<ActionOption> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    if (!id || !label) continue;
    out.push({
      id,
      label,
      ...(typeof obj.hint === "string" ? { hint: obj.hint } : {}),
      ...(typeof obj.recommended === "boolean" ? { recommended: obj.recommended } : {}),
      ...(typeof obj.replyTemplate === "string" ? { replyTemplate: obj.replyTemplate } : {}),
    });
  }
  return out;
}

const isActionSteps = Schema.is(Schema.Array(ActionStep));
const isBlockedItems = Schema.is(
  Schema.Array(
    Schema.Struct({
      ...ReportItemSelection.fields,
      reason: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(500)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(80)),
);
const isEvidenceReferences = Schema.is(Schema.Array(EvidenceReference));
const isVerifierConfig = Schema.is(VerifierConfig);

function readActionSteps(raw: unknown): ReadonlyArray<ActionStep> {
  if (raw === undefined) return [];
  if (
    !isActionSteps(raw) ||
    new Set(raw.map((step) => step.id)).size !== raw.length ||
    raw.some(
      (step) =>
        step.kind === "native" ||
        (step.kind === "choice" && step.allowCustomAnswer === false && !step.choices?.length),
    )
  ) {
    throw new Error("Expected valid Action steps with unique IDs.");
  }
  return raw;
}

function sanitizeActionRecommendation(raw: unknown): ActionRecommendation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.rationale !== "string") return null;
  const optionId = typeof obj.optionId === "string" ? obj.optionId : undefined;
  const suggestedRule =
    typeof obj.suggestedRule === "string" && obj.suggestedRule.trim().length > 0
      ? obj.suggestedRule.trim()
      : undefined;
  return {
    ...(optionId === undefined ? {} : { optionId }),
    rationale: obj.rationale,
    ...(suggestedRule === undefined ? {} : { suggestedRule }),
  };
}

export function createProposalTools({
  store,
  dispatcher,
  evidence,
  actionFactory,
  ensureHelperProject,
  mirror,
  threads,
}: Pick<
  ToolServices,
  | "store"
  | "dispatcher"
  | "evidence"
  | "actionFactory"
  | "ensureHelperProject"
  | "mirror"
  | "threads"
>) {
  function requireEditableAction(scopeId: SpaceId, actionId: ActionId): Action {
    const action = store.actions.getAction(actionId);
    if (!action || action.spaceId !== scopeId) {
      throw new Error(`Scope violation: Action "${actionId}" is outside space scope "${scopeId}".`);
    }
    if (action.status !== "open" && action.status !== "snoozed") {
      throw new Error(`Action "${actionId}" is already ${action.status}.`);
    }
    if (
      action.proposal ||
      action.effect?.kind === "launch_thread" ||
      action.effect?.kind === "settle_thread" ||
      action.steps.some((step) => step.kind === "secret" || step.kind === "native")
    ) {
      throw new Error("This protected Action cannot be edited by an orchestrator.");
    }
    return action;
  }

  function readActionTarget(scopeId: SpaceId, args: Record<string, unknown>) {
    const checkId =
      args.checkId === undefined ? null : (requireNonEmptyString(args, "checkId") as GoalCheckId);
    if (checkId) assertCheckInSpace(store, scopeId, checkId);
    if (args.environmentId === undefined && args.threadId === undefined) {
      return { checkId, environmentId: null, threadId: null };
    }
    const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
    const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
    assertThreadInSpace(store, scopeId, environmentId, threadId);
    return { checkId, environmentId, threadId };
  }

  function readProposedCheck(scopeId: SpaceId, args: Record<string, unknown>) {
    const text = requireNonEmptyString(args, "text");
    const decider = requireEnum(args, "decider", ["echo", "human"] as const);
    const verifierConfig = args.verifierConfig ?? { kind: "none" };
    if (!isVerifierConfig(verifierConfig)) throw new Error("Invalid verifierConfig.");
    if (verifierConfig.kind !== "none") {
      assertMemberInSpace(store, scopeId, verifierConfig.environmentId, verifierConfig.projectId);
    } else if (decider === "echo") {
      throw new Error("An Echo-decided check requires a verifier.");
    }
    if (args.expectedProof != null && typeof args.expectedProof !== "string")
      throw new Error("Expected text for expectedProof.");
    return {
      text,
      decider,
      verifierConfig,
      expectedProof: args.expectedProof ?? null,
    };
  }

  function readEvidenceRefs(scopeId: SpaceId, raw: unknown, token: string) {
    if (raw === undefined) raw = [];
    if (!isEvidenceReferences(raw))
      throw new Error(
        "Invalid evidence reference in evidenceRefs. For a worker reply supply kind thread_excerpt, environmentId, threadId and optionally runId.",
      );
    const refs = raw;
    const checks = refs.map((ref) => {
      if (ref.kind === "thread_diff" || ref.kind === "thread_excerpt") {
        const { environmentId, threadId } = ref;
        const owner = store.getThreadAssignment(environmentId, threadId);
        let observedRunId: RunId | undefined;
        return (actualRunId?: RunId) => {
          const shell = mirror?.getThreadShell(environmentId, threadId) ?? null;
          if (actualRunId) observedRunId = actualRunId;
          const runId = observedRunId || ref.runId || shell?.latestRunId || null;
          if (
            !owner ||
            owner.spaceId !== scopeId ||
            !store.workerCapture.canReadRun(owner, runId, shell)
          ) {
            throw new Error("Scope violation: Cannot use evidence from this worker run.");
          }
        };
      }
      if (ref.kind === "pull_request_checks")
        return () => assertMemberInSpace(store, scopeId, ref.environmentId, ref.projectId);
      return null;
    });
    // Keep the original assignment revision across remote reads, even if a
    // worker moves away and back to the same Space before a response arrives.
    const assertCurrent = (index?: number, runId?: RunId) => {
      if (!threads.resolveMcpToken(token) || store.getSpace(scopeId)?.status !== "active")
        throw new Error("Scope violation: Space access changed while reading evidence.");
      if (index === undefined) {
        for (const check of checks) check?.();
      } else {
        checks[index]?.(runId);
      }
    };
    return { refs, assertCurrent };
  }

  return {
    async echo_create_action({ binding, args, actor, activeWake, commit }) {
      const scopeId = requireSpaceScope(binding);
      const kind = requireEnum(args, "kind", ["approval", "input", "review", "failed"] as const);
      const ask = requireNonEmptyString(args, "ask");
      const summary = requireString(args, "summary");
      const steps = readActionSteps(args.steps);
      const { refs, assertCurrent } = readEvidenceRefs(scopeId, args.evidenceRefs, binding.token);
      const evidenceBlocks = await boundedWorkerRead(evidence.resolve(refs, assertCurrent));
      assertCurrent();
      const target = readActionTarget(scopeId, args);
      const rawDedupe = typeof args.dedupeKey === "string" ? args.dedupeKey.trim() : "";
      const origin =
        rawDedupe ||
        (typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
          ? "idempotent:" + sha256Hex(args.idempotencyKey.trim())
          : "");
      const dedupeKey = origin ? `${scopeId}:${origin}` : `orch:${scopeId}:${newId("key")}`;
      return commit(() => {
        const action = store.actions.upsertAction(actor, {
          spaceId: scopeId,
          ...target,
          source: "orchestrator",
          sourceRef: activeWake?.id ?? null,
          dedupeKey,
          kind,
          rank: actionFactory.computeRank({
            kind,
            blocked: kind === "approval" || kind === "failed",
          }),
          ask,
          summary,
          options: sanitizeOrchestratorOptions(args.options),
          steps,
          recommendation: sanitizeActionRecommendation(args.recommendation),
          evidence: [...evidenceBlocks],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });
        // Publish the review and the proposed dependencies together, so the
        // user can inspect the complete selection before answering.
        const blocked = args.blockedItems;
        if (blocked !== undefined) {
          if (
            !isBlockedItems(blocked) ||
            !isReportDecision(action) ||
            action.status === "resolved" ||
            new Set(blocked.map((entry) => entry.resultId)).size !== blocked.length
          )
            throw new Error(
              "Provide pending tasks or blockers and a review or input with choices.",
            );
          for (const { resultId, revision, itemIds, reason } of blocked) {
            const report = dispatcher.inbox.read(scopeId, resultId);
            if (
              !itemIds.every((id) =>
                report.items.some(
                  (item) => item.id === id && (item.kind === "task" || item.kind === "blocker"),
                ),
              )
            )
              throw new Error("Select only tasks or blockers in this report.");
            dispatcher.inbox.account(
              scopeId,
              resultId,
              itemIds[0]!,
              "blocked",
              reason,
              action.id,
              revision,
              itemIds.slice(1),
            );
          }
        }
        return { actionId: action.id, status: action.status };
      });
    },

    async echo_update_action({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const actionId = requireNonEmptyString(args, "actionId") as ActionId;
      let existing = requireEditableAction(scopeId, actionId);
      let extraEvidence: ReadonlyArray<EvidenceBlock> | null = null;
      if (args.evidenceRefs !== undefined) {
        const { refs, assertCurrent } = readEvidenceRefs(scopeId, args.evidenceRefs, binding.token);
        extraEvidence = await boundedWorkerRead(evidence.resolve(refs, assertCurrent));
        assertCurrent();
        existing = requireEditableAction(scopeId, actionId);
      }
      // Provider questions and engine decisions can trigger work through
      // their option IDs alone. Only an orchestrator owns its question steps.
      const fixedQuestions = existing.source !== "orchestrator";
      const fixedOptions =
        fixedQuestions ||
        existing.effect !== null ||
        existing.options.some((option) => option.effect !== undefined) ||
        existing.sourceRef?.startsWith("goal_proposal:") ||
        existing.sourceRef?.startsWith("verifier:");
      const mergedEvidence = extraEvidence
        ? [...enforceEvidenceByteCap([...existing.evidence, ...extraEvidence])]
        : existing.evidence;
      return commit(() => {
        const updated = store.actions.updateAction(actor, {
          ...existing,
          summary: typeof args.summary === "string" ? args.summary : existing.summary,
          options:
            !fixedOptions && Array.isArray(args.options)
              ? sanitizeOrchestratorOptions(args.options)
              : existing.options,
          steps:
            args.steps === undefined || fixedQuestions
              ? existing.steps
              : readActionSteps(args.steps),
          recommendation:
            args.recommendation === undefined
              ? existing.recommendation
              : sanitizeActionRecommendation(args.recommendation),
          evidence: mergedEvidence,
        });
        return { actionId: updated.id, status: updated.status };
      });
    },

    echo_propose_goal_change({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const goal = store.goals.getGoal(requireNonEmptyString(args, "goalId") as GoalId);
      return commit(() => {
        return proposeGoalChange(
          store,
          actor,
          scopeId,
          goal,
          requireEnum(args, "operation", ["pause", "resume", "delete"] as const),
          requireNonEmptyString(args, "reason"),
        );
      });
    },

    echo_propose_rule({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const kind = requireEnum(args, "kind", [
        "preference",
        "ask_before_steering",
        "ask_before_merging",
        "protect_branch",
      ] as const);
      const text = requireNonEmptyString(args, "text");
      return commit(() => {
        return proposeRule(
          store,
          actor,
          scopeId,
          kind === "preference"
            ? { kind, text }
            : kind === "protect_branch"
              ? { kind, branch: requireNonEmptyString(args, "branch") }
              : { kind },
          text,
        );
      });
    },

    async echo_request_assistance({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const empty = store.listSpaceProjects(scopeId).length === 0;
      const isolated = empty && args.environmentId === undefined && args.projectId === undefined;
      const target = isolated
        ? await ensureHelperProject?.(scopeId)
        : {
            environmentId: requireNonEmptyString(args, "environmentId") as EnvironmentId,
            projectId: requireNonEmptyString(args, "projectId") as ProjectId,
          };
      if (!target) throw new Error("No isolated helper workspace is available.");
      const { environmentId, projectId } = target;
      if (!isolated) assertMemberInSpace(store, scopeId, environmentId, projectId);
      else if (store.listSpaceProjects(scopeId).length > 0)
        throw new Error("The Space changed. Choose a linked Project for this step.");
      const checkId =
        args.checkId === undefined
          ? undefined
          : (requireNonEmptyString(args, "checkId") as GoalCheckId);
      if (checkId) assertCheckInSpace(store, scopeId, checkId);
      return commit(() => {
        return proposeAssistance(
          store,
          actor,
          scopeId,
          environmentId,
          projectId,
          requireNonEmptyString(args, "task"),
          checkId,
        );
      });
    },

    echo_note({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const text = requireNonEmptyString(args, "text");
      const target = readActionTarget(scopeId, args);
      return commit(() => {
        store.commit(
          actor,
          "orchestrator.note",
          "space",
          scopeId,
          { text, ...target },
          () => undefined,
        );
        return { recorded: true };
      });
    },

    echo_propose_goal({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const title = requireNonEmptyString(args, "title");
      if (!Array.isArray(args.checks)) {
        throw new Error('Invalid or missing required argument "checks" (expected array).');
      }
      const checksInput = args.checks.map((item: unknown, i) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new Error(`Invalid check entry at checks[${i}].`);
        }
        return readProposedCheck(scopeId, item as Record<string, unknown>);
      });

      // A paused Goal, its exact consent receipt and the decision must all
      // survive a restart together. None counts as active progress yet.
      return commit(() => {
        const goal = store.goals.createGoal({
          actor,
          spaceId: scopeId,
          title,
          loopEnabled: true,
          status: "paused",
        });
        const createdChecks = checksInput.map((c) =>
          store.goals.createCheck({
            actor,
            goalId: goal.id,
            status: "proposed",
            ...c,
          }),
        );

        store.database.db
          .prepare("INSERT INTO goal_consent(goal_id,checks_json) VALUES(?,?)")
          .run(
            goal.id,
            JSON.stringify(createdChecks.map((c) => [c.id, sha256Hex(canonicalJson(c))])),
          );
        const proposalAction = store.actions.upsertAction(actor, {
          spaceId: scopeId,
          checkId: createdChecks[0]?.id ?? null,
          environmentId: null,
          threadId: null,
          source: "orchestrator",
          sourceRef: `goal_proposal:${goal.id}`,
          dedupeKey: `goal_proposal:${goal.id}`,
          kind: "input",
          rank: actionFactory.computeRank({ kind: "input", blocked: false }),
          ask: `Accept proposed goal "${title}"?`,
          summary:
            createdChecks.length > 0
              ? `Proposed goal with ${createdChecks.length} check(s):\n${createdChecks.map((c) => `- ${c.text}`).join("\n")}`
              : `Proposed goal "${title}" awaits your approval before becoming active.`,
          options: [
            { id: "accept_goal", label: "Accept goal and checks", recommended: true },
            { id: "dismiss_goal", label: "Dismiss proposal" },
          ],
          steps: [],
          recommendation: {
            optionId: "accept_goal",
            rationale: "Activates the goal and its proposed checks.",
          },
          evidence: [],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        return {
          goalId: goal.id,
          status: goal.status,
          checkIds: createdChecks.map((c) => c.id),
          actionId: proposalAction.id,
        };
      });
    },

    echo_propose_check({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const goalId = requireNonEmptyString(args, "goalId") as GoalId;
      const goal = store.goals.getGoal(goalId);
      if (!goal || goal.spaceId !== scopeId) {
        throw new Error(`Scope violation: Goal "${goalId}" is outside space scope "${scopeId}".`);
      }
      return commit(() => {
        const check = store.goals.createCheck({
          actor,
          goalId,
          status: "proposed",
          ...readProposedCheck(scopeId, args),
        });
        const decision = proposeCheckDecision(store, actor, goal, check);
        return { checkId: check.id, status: check.status, actionId: decision.actionId };
      });
    },

    echo_suggest_link({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const checkId = requireNonEmptyString(args, "checkId") as GoalCheckId;
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const role = requireEnum(args, "role", ["works_for", "proof"] as const);
      assertCheckInSpace(store, scopeId, checkId);
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      return commit(() => {
        const link = store.goals.upsertThreadLink({
          actor,
          checkId,
          environmentId,
          threadId,
          role,
          status: "suggested",
          createdBy: "echo",
        });
        if (!link) {
          return { suggested: false, reason: "Previously dismissed by user." };
        }
        return { suggested: true, linkId: link.id };
      });
    },
  } satisfies Partial<ToolHandlers>;
}
