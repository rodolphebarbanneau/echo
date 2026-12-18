import {
  acceptsStepAnswer,
  isOperationApproval,
  type ActionId,
  type ActionStep,
  type SpaceId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { isActionThreadCurrentInSpace } from "./ReportDecision.ts";
import { itemKey } from "./WorkerReport.ts";

// Prose omits choice labels, which are part of the structured step ID. The
// wording alone can identify a step only if it occurs once in this form.
export function replayedChoice(steps: readonly ActionStep[], itemId: string) {
  const matches = steps.filter((step) => itemKey("decision", step.question) === itemId);
  return matches.length === 1 ? matches[0] : undefined;
}

// A decision must have reached the intended worker before it unlocks related work.
export function decisionState(
  store: OrchestrationStore,
  spaceId: SpaceId,
  reference: string | undefined,
  itemId?: string,
) {
  const action = reference && store.actions.getAction(reference as ActionId);
  if (
    !action ||
    action.spaceId !== spaceId ||
    !isActionThreadCurrentInSpace(store, action, spaceId)
  )
    return "review";
  if (action.status === "open" || action.status === "snoozed") return "waiting";
  const coordinatorQuestion =
    action.source === "orchestrator" &&
    !action.effect &&
    !action.options.some((option) => option.effect);
  if (action.status === "dismissed") return coordinatorQuestion ? "review" : "stopped";
  if (action.status !== "resolved") return "review";
  const option = action.resolution?.optionId;
  // Only the explicit choice authorizes an operation. Older written-only
  // responses cannot release work, and notes cannot veto an approved command.
  const operation = isOperationApproval(action);
  if (operation && option !== "approve") return "stopped";
  const label = action.options.find((item) => item.id === option)?.label;
  const answers = action.resolution?.answers;
  const answerId =
    answers &&
    itemId &&
    !Object.hasOwn(answers, itemId) &&
    action.dedupeKey.startsWith("report-question:")
      ? replayedChoice(action.steps, itemId)?.id
      : itemId;
  if (
    itemId &&
    action.steps.length &&
    action.source === "engine" &&
    action.dedupeKey.startsWith("report-question:")
  ) {
    // Never use a sibling's answer or a partial form to release a dependent task.
    if (
      !answers ||
      !answerId ||
      !action.steps.some((step) => step.id === answerId) ||
      action.steps.some(
        (step) => !Object.hasOwn(answers, step.id) || !acceptsStepAnswer(step, answers[step.id]!),
      )
    )
      return "review";
  }
  const relevantAnswers =
    answers && answerId && Object.hasOwn(answers, answerId)
      ? [answers[answerId]]
      : Object.values(answers ?? {});
  // A coordinator can choose any wording or option ID. Only the user's
  // explicit item selection can stop a task linked to one of these reviews.
  if (
    !coordinatorQuestion &&
    !operation &&
    [
      option,
      label,
      ...(itemId && answers ? [] : [action.resolution?.note]),
      ...relevantAnswers,
    ].some(
      (value) =>
        value &&
        /^(?:no|reject|decline|dismiss|blocked|cancel|stop|non|refuser|annuler|arrêter|nein)(?:[.! ]*)$/iu.test(
          value.trim(),
        ),
    )
  )
    return "stopped";
  const delivery = store.database.db
    .prepare("SELECT id,state FROM action_delivery WHERE action_id=? ORDER BY rowid DESC LIMIT 1")
    .get(action.id);
  if (operation && !delivery) return "review";
  if (delivery?.state === "stopped") return "stopped";
  if (delivery?.state === "retired") return "review";
  if (delivery?.state === "needs_attention") {
    const recovery = store.actions.findActionByDedupeKey("delivery:" + String(delivery.id));
    if (recovery?.status === "dismissed" || recovery?.resolution?.optionId === "dismiss")
      return "stopped";
    if (!recovery || recovery.status === "resolved" || recovery.status === "expired")
      return "review";
  }
  if (delivery && delivery.state !== "completed") return "waiting";
  if (
    option === "manual" &&
    action.effect?.kind === "launch_thread" &&
    action.effect.supervisedAssistance
  ) {
    const handoff = store.actions.findActionByDedupeKey("handoff:" + action.id);
    if (!handoff || handoff.spaceId !== spaceId || handoff.sourceRef !== action.id)
      return "stopped";
    if (handoff.status === "open" || handoff.status === "snoozed") return "waiting";
    if (handoff.status !== "resolved" || handoff.resolution?.optionId !== "ready") return "stopped";
  }
  if (!action.resolution && !delivery) return "review";
  return "ready";
}
