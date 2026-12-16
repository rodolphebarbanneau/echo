import type { EchoClientState } from "@echo/client/sync";
import { selectManagedThread, selectThreadAssignment } from "@echo/client/state/spaces";
import {
  canPublishActionStep,
  type Action,
  type ActionStep,
  type ActionStepChoice,
  type WorkerQuestionContext,
} from "@echo/contracts";
import { AuthOrchestrationReadScope } from "@t3tools/contracts";

export function isWorkerQuestion(action: Action | null): action is Action {
  return (
    !!action &&
    action.source === "engine" &&
    action.kind === "input" &&
    action.dedupeKey.startsWith("report-question:")
  );
}

// This only decides when to discard a local answer and ask the host again.
// The host still checks the exact report, run and source on every request.
export function workerQuestionAccess(state: EchoClientState, target: Action) {
  const { environmentId, threadId, spaceId } = target;
  if (!spaceId || !environmentId || !threadId || target.status === "expired") return null;
  const assignment = selectThreadAssignment(state, environmentId, threadId);
  const machine = state.environments.get(environmentId);
  if (
    assignment?.spaceId !== spaceId ||
    state.spaces.get(spaceId)?.status !== "active" ||
    machine?.status !== "connected" ||
    (machine.role === "worker" && !machine.scopes.includes(AuthOrchestrationReadScope)) ||
    (state.hello?.permissions && !state.hello.permissions.includes(AuthOrchestrationReadScope))
  )
    return null;

  const managed = selectManagedThread(state, environmentId, threadId);
  const role = managed?.managed && managed.spaceId === spaceId ? managed.purpose : "linked";
  const work = [];
  for (const link of state.links.values()) {
    if (
      link.environmentId !== environmentId ||
      link.threadId !== threadId ||
      link.status !== "linked" ||
      link.role !== "works_for"
    )
      continue;
    const check = state.checks.get(link.checkId);
    if (check?.status !== "active") continue;
    const goal = state.goals.get(check.goalId);
    if (goal?.status === "active" && goal.spaceId === spaceId)
      work.push([link.id, check.id, goal.id]);
  }
  if (role === "linked" && !work.length) return null;

  // A prior answer can be reopened or expire independently of this question.
  // Limit invalidation to that worker, without copying private answer text.
  const history = [];
  for (const action of state.actions.values()) {
    if (
      action.spaceId === spaceId &&
      action.environmentId === environmentId &&
      action.threadId === threadId &&
      isWorkerQuestion(action)
    ) {
      history.push([
        action.id,
        action.sourceRef,
        action.status,
        action.resolvedAt,
        action.undo?.undoneAt,
      ]);
    }
  }
  return JSON.stringify([
    spaceId,
    environmentId,
    threadId,
    assignment.revision,
    role,
    work,
    history,
  ]);
}

// Preserve a long identifier or URL instead of truncating back to the first
// word. Iteration by code point avoids splitting a surrogate pair.
export function workerFactPreview(fact: string) {
  const text = Array.from(fact);
  if (text.length <= 210) return fact;
  const excerpt = text.slice(0, 200).join("");
  const wholeWords = excerpt.replace(/\s+\S*$/u, "");
  return (wholeWords.length >= 150 ? wholeWords : excerpt).trimEnd() + "…";
}

export function quickWorkerStep(action: Action | null): ActionStep | undefined {
  if (
    !isWorkerQuestion(action) ||
    action.status !== "open" ||
    action.effect ||
    action.steps.length !== 1
  )
    return;
  const step = action.steps[0];
  return step?.kind === "choice" && step.choices?.length && canPublishActionStep(step)
    ? step
    : undefined;
}

export function workerChoiceNotes(choice: ActionStepChoice, context?: WorkerQuestionContext) {
  const effect = context?.consequences.find((entry) => entry.label === choice.label)?.detail.trim();
  const hint = choice.hint?.trim();
  const unique = (text?: string) => (text && text !== choice.label.trim() ? text : undefined);
  const consequence = unique(effect);
  const description = hint !== consequence ? unique(hint) : undefined;
  return { consequence, description, rationale: !!(description && choice.recommended && context) };
}
