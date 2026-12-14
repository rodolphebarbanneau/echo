import type { ActionId, SpaceId } from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

// A decision must have reached the intended worker before it unlocks related work.
export function decisionState(
  store: OrchestrationStore,
  spaceId: SpaceId,
  reference: string | undefined,
) {
  const action = reference && store.actions.getAction(reference as ActionId);
  if (
    !action ||
    action.spaceId !== spaceId ||
    (action.threadId &&
      (!action.environmentId ||
        store.resolveThreadSpace(action.environmentId, action.threadId) !== spaceId))
  )
    return "review";
  if (action.status === "open" || action.status === "snoozed") return "waiting";
  if (action.status === "dismissed") return "stopped";
  if (action.status !== "resolved") return "review";
  const option = action.resolution?.optionId;
  const label = action.options.find((item) => item.id === option)?.label;
  if (
    [option, label, action.resolution?.note].some(
      (value) =>
        value &&
        /^(?:no|reject|decline|dismiss|blocked|cancel|stop|non|refuser|annuler|arrêter)(?:[.! ]*)$/iu.test(
          value.trim(),
        ),
    )
  )
    return "stopped";
  const delivery = store.database.db
    .prepare("SELECT id,state FROM action_delivery WHERE action_id=? ORDER BY rowid DESC LIMIT 1")
    .get(action.id);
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
  const handoff = store.actions.findActionByDedupeKey("handoff:" + action.id);
  if (handoff && (handoff.status !== "resolved" || handoff.resolution?.optionId !== "ready"))
    return handoff.status === "open" || handoff.status === "snoozed" ? "waiting" : "stopped";
  if (!action.resolution && !delivery) return "review";
  return "ready";
}
