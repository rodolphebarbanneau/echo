import {
  ASSISTANCE_TTL_MS,
  assistanceExpiresAt,
  assistanceWindowClosed,
  EchoRpcError,
  type Action,
  type ActionProposal,
  type EffectPayload,
  type EnvironmentId,
  type Goal,
  type GoalCheckId,
  type GoalCheck,
  type ProjectId,
  type SpaceId,
} from "@echo/contracts";
import { redactCredentials } from "../redaction.ts";
import { SHARED_BROWSER_GUIDANCE } from "./assistanceThread.ts";
import { prepareWorkerEffect } from "./workerDispatch.ts";
import { epochMillis, isoAt } from "../time.ts";
import { canonicalJson, newId, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

function goalDigest(store: OrchestrationStore, goal: Goal): string {
  return sha256Hex(canonicalJson({ goal, checks: store.goals.listChecksForGoal(goal.id) }));
}

export function proposeGoalChange(
  store: OrchestrationStore,
  actor: string,
  spaceId: SpaceId,
  goal: Goal | null,
  operation: "pause" | "resume" | "delete",
  reason: string,
) {
  if (!goal || goal.spaceId !== spaceId) throw new Error("Choose a Goal in this Space.");
  const pending = store.actions.findActionByDedupeKey(`goal_proposal:${goal.id}`);
  if (pending && (pending.status === "open" || pending.status === "snoozed")) {
    throw new Error("Resolve the pending Goal proposal first.");
  }
  if (
    (operation === "pause" && goal.status !== "active") ||
    (operation === "resume" && goal.status !== "paused")
  ) {
    throw new Error(`Cannot ${operation} a ${goal.status} Goal.`);
  }
  const verb = { pause: "Pause", resume: "Resume", delete: "Delete" }[operation];
  return createProposal(store, actor, spaceId, {
    proposal: { kind: "goal", goalId: goal.id, operation, expectedDigest: goalDigest(store, goal) },
    ask: `${verb} “${goal.title}”?`,
    summary:
      operation === "delete"
        ? `This permanently removes the Goal, its checks and their links. Worker threads are kept.\n\n${reason}`
        : reason,
    confirm: `${verb} Goal`,
  });
}

export function proposeCheckDecision(
  store: OrchestrationStore,
  actor: string,
  goal: Goal,
  check: GoalCheck,
) {
  const proposal: ActionProposal = {
    kind: "check",
    checkId: check.id,
    expectedDigest: sha256Hex(canonicalJson(check)),
  };
  return createProposal(store, actor, goal.spaceId, {
    proposal,
    ask: `Add this check to “${goal.title}”?`,
    summary: [
      check.text,
      check.expectedProof,
      check.verifierKind === "command"
        ? "The command needs separate approval before it can run."
        : check.decider === "human"
          ? "You decide when this check is met."
          : `Verified by Echo using ${check.verifierKind.replaceAll("_", " ")}.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    confirm: "Add check",
  });
}

export function proposeRule(
  store: OrchestrationStore,
  actor: string,
  spaceId: SpaceId,
  rule: Exclude<ActionProposal, { kind: "goal" | "check" }>,
  reason: string,
) {
  if (rule.kind === "protect_branch" && /[\s\u0000-\u001f]/u.test(rule.branch)) {
    throw new Error("Choose a valid branch or branch pattern.");
  }
  const ask =
    rule.kind === "preference"
      ? "Save this Space preference?"
      : rule.kind === "protect_branch"
        ? `Protect branch “${rule.branch}” in this Space?`
        : rule.kind === "ask_before_steering"
          ? "Require approval before Echo starts or steers workers?"
          : "Require approval before Echo merges pull requests?";
  return createProposal(store, actor, spaceId, {
    proposal: rule,
    ask,
    summary:
      rule.kind === "preference"
        ? `${rule.text}\n\nThis guides the orchestrator. It cannot change permissions.`
        : `This changes the enforced Space policy.\n\n${reason}`,
    confirm: rule.kind === "preference" ? "Save preference" : "Apply restriction",
  });
}

export function requireAssistanceTarget(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
) {
  const machine = store.fleet.getEnvironment(environmentId);
  const policy = store.getPolicy(spaceId);
  const helper = machine?.role === "master" && projectId === "echo_helper_" + spaceId;
  if (
    !machine ||
    machine.status !== "connected" ||
    !policy ||
    (policy.machines.length && !policy.machines.includes(environmentId)) ||
    (helper &&
      store.database.db
        .prepare("SELECT 1 FROM space_project WHERE space_id = ? LIMIT 1")
        .get(spaceId)) ||
    (!helper && !store.hasSpaceProject(spaceId, environmentId, projectId)) ||
    projectId.startsWith("echo_internal_") ||
    (!helper && projectId.startsWith("echo_helper_")) ||
    store.getSpace(spaceId)?.status !== "active"
  ) {
    throw new Error("Choose a connected machine and a current Project in this Space.");
  }
  return machine;
}

export function assistanceProposalExpired(action: Pick<Action, "createdAt">): boolean {
  return assistanceWindowClosed(Date.parse(action.createdAt) + ASSISTANCE_TTL_MS, epochMillis());
}

export function assistanceTiming(action: Action) {
  const deadline = assistanceExpiresAt(action);
  return deadline !== null && Number.isFinite(deadline) ? { expiresAt: isoAt(deadline) } : {};
}

export function proposalReceipt(action: Action) {
  return { actionId: action.id, status: action.status, ...assistanceTiming(action) };
}

const assistanceFooter =
  "\n\nAfter approval, open the shared browser here and keep that tab visible. Handle sign-in and private details yourself.";

/** Manual handoff needs the task, without instructions for an approved browser session. */
export function assistanceTaskSummary(summary: string) {
  if (summary.endsWith(assistanceFooter)) return summary.slice(0, -assistanceFooter.length);
  // Older approvals also persisted a machine and project identifier in the footer.
  return summary.replace(
    /\n\nMachine: [^\n]+ · Project: [^\n]+\nA supervised worker will use the available browser tools for this task\.[^\n]*$/u,
    "",
  );
}

export function proposeAssistance(
  store: OrchestrationStore,
  actor: string,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  task: string,
  checkId?: GoalCheckId,
) {
  const machine = requireAssistanceTarget(store, spaceId, environmentId, projectId);
  if (redactCredentials(task) !== task)
    throw new Error(
      "Keep private values out of the task. Complete sign-in directly in the browser.",
    );
  if (task.length > 1000) throw new Error("Describe one task in 1,000 characters or fewer.");
  const effect = prepareWorkerEffect({
    kind: "launch_thread",
    purpose: "helper",
    supervisedAssistance: true,
    environmentId,
    projectId,
    runtimeMode: "approval-required",
    ...(checkId ? { checkId } : {}),
    title: "Supervised assistance",
    prompt: [
      "Help the user with this one task on this machine through the native, visible browser tools, if available.",
      "Open one blank shared tab in this helper thread with preview_open, open: true and no URL. Use preview_status with its tab ID to confirm visibility and agent control before using preview_navigate or reading the page.",
      "If no display is attached, check preview_status for this helper first and give directions once in the user's language matching only the controls available for that state. " +
        SHARED_BROWSER_GUIDANCE,
      "After prompting, check preview_status once for that same tab. If still hidden or unavailable, record the display issue under blockers (never decisions) naming the affected task, last verified state and one available next step, then finish the turn. Never ask the user to confirm visibility or diagnose viewer controls such as whether a reconnect button or shared tab is shown, and never poll. If the person returns later, check the existing tab first.",
      "Reserve decisions for genuine user choices (such as completing the task manually or keeping it on hold, with their consequences) or user-only facts outside the shared view.",
      "A chat reply, a different browser tab or a change of control is not proof of visibility. Recheck the same tab before reading or acting. Do not retry in a loop, launch another browser or request a handoff to fix visibility.",
      "Ask for approval before any external change. Never request, read or report secrets, cookies or authentication codes.",
      "For sign-in, tokens or two-factor authentication, hand control to the user in the browser. Wait for them to finish.",
      "If browser access is unavailable, stop and report the blocker. Return a short result and verification without sensitive values.",
      "Task approved by the user:",
      task,
    ].join("\n"),
  });
  return createProposal(store, actor, spaceId, {
    effect,
    ask: `Open a supervised browser on ${machine.name}?`,
    summary: task + assistanceFooter,
    confirm: "Start supervised assistance",
  });
}

function createProposal(
  store: OrchestrationStore,
  actor: string,
  spaceId: SpaceId,
  input: { ask: string; summary: string; confirm: string } & (
    | { proposal: ActionProposal; effect?: never }
    | { effect: Extract<EffectPayload, { kind: "launch_thread" }>; proposal?: never }
  ),
) {
  const sourceRef = `proposal:${spaceId}:${sha256Hex(canonicalJson(input.proposal ?? input.effect))}`;
  // A later pause after a resume needs fresh consent and its own history.
  const prior = store.actions.findPendingProposal(spaceId, sourceRef);
  if (prior) return proposalReceipt(prior);
  const checkId =
    input.proposal?.kind === "check" ? input.proposal.checkId : (input.effect?.checkId ?? null);
  const dedupeKey =
    input.proposal?.kind === "check"
      ? `check_proposal:${checkId}`
      : `${sourceRef}:${newId("request")}`;
  const action = store.actions.upsertAction(actor, {
    spaceId,
    checkId,
    environmentId: input.effect?.environmentId ?? null,
    threadId: null,
    source: "engine",
    sourceRef,
    dedupeKey,
    kind: "approval",
    rank: 15,
    ask: input.ask,
    summary: input.summary,
    ...(input.proposal ? { proposal: input.proposal } : {}),
    options: [
      { id: "approve", label: input.confirm, ...(input.effect ? { effect: input.effect } : {}) },
      ...(input.effect ? [{ id: "manual", label: "I’ll do it myself" }] : []),
      { id: "decline", label: "Decline" },
    ],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: input.effect ?? null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    resolvedAt: null,
  });
  return proposalReceipt(action);
}

export function applyProposal(store: OrchestrationStore, actor: string, action: Action) {
  const { spaceId, proposal } = action;
  if (
    !proposal ||
    !spaceId ||
    action.source !== "engine" ||
    store.getSpace(spaceId)?.status !== "active"
  ) {
    throw new EchoRpcError({ code: "conflict", reason: "This proposal is no longer available." });
  }
  switch (proposal.kind) {
    case "check": {
      const check = store.goals.getCheck(proposal.checkId);
      if (
        !check ||
        check.status !== "proposed" ||
        store.goals.getGoal(check.goalId)?.spaceId !== spaceId ||
        sha256Hex(canonicalJson(check)) !== proposal.expectedDigest
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Review the current check before deciding.",
        });
      }
      store.goals.updateCheck(actor, "user", check.id, { status: "active" });
      break;
    }
    case "goal": {
      const goal = store.goals.getGoal(proposal.goalId);
      if (
        !goal ||
        goal.spaceId !== spaceId ||
        goalDigest(store, goal) !== proposal.expectedDigest
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "The Goal or its checks changed. Review the current Goal before proceeding.",
        });
      }
      if (proposal.operation === "delete") store.goals.deleteGoal(actor, goal.id);
      else
        store.goals.updateGoal(actor, goal.id, {
          status: proposal.operation === "pause" ? "paused" : "active",
        });
      break;
    }
    case "preference":
      store.addLearnedRule(actor, spaceId, proposal.text, action.id);
      break;
    case "ask_before_steering":
      store.updatePolicy(actor, spaceId, { handleSmallThings: false });
      break;
    case "ask_before_merging":
      store.updatePolicy(actor, spaceId, { landingMode: "ask" });
      break;
    case "protect_branch": {
      const branches = store.getPolicy(spaceId)?.protectedBranches ?? [];
      store.updatePolicy(actor, spaceId, {
        protectedBranches: [...new Set([...branches, proposal.branch])],
      });
      break;
    }
  }
}
