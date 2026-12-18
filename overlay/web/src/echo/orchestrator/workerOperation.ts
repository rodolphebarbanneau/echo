import type { EchoClientState } from "@echo/client/sync";
import {
  isOperationApproval,
  type Action,
  type EffectId,
  type WorkerResult,
} from "@echo/contracts";
import { currentOwner, reportHistoryAction, workerKey } from "./work";

type Receipts = Pick<EchoClientState, "actions" | "effects">;
type WorkState = Parameters<typeof reportHistoryAction>[0];
type Item = WorkerResult["items"][number];

function approved(action: Action) {
  return (
    action.status === "resolved" &&
    action.resolvedBy === "user" &&
    action.resolution?.optionId === "approve"
  );
}

// The proposal stays planned even after approval. Only the exact delivery
// reserved for that decision can attest to the worker accepting the command.
function delivery(state: Receipts, action: Action) {
  if (
    !approved(action) ||
    !isOperationApproval(action) ||
    !action.dedupeKey.startsWith("effect:operation:task:") ||
    !action.sourceRef ||
    !action.payloadDigest ||
    !action.deliveryId ||
    action.deliveryId === action.sourceRef
  )
    return null;
  const record = state.effects.get(action.deliveryId as EffectId);
  return record?.id === action.deliveryId &&
    record.actionId === action.id &&
    record.kind === action.effect?.kind &&
    record.gateVerdict === "allow" &&
    record.payloadDigest === action.payloadDigest
    ? record
    : null;
}

export function taskApprovalHistory(state: Receipts, action: Action, fr: boolean) {
  const steps: { label: string; at: string | null }[] = [
    { label: fr ? "Approbation demandée" : "Approval requested", at: action.createdAt },
  ];
  const add = (label: string, at: string | null = null) => steps.push({ label, at });
  let note: string | null = null;
  if (approved(action)) {
    add(fr ? "Demande approuvée" : "Request approved", action.resolvedAt);
    const record = delivery(state, action);
    // A restart can leave a planned command alongside a delivery warning.
    const attention =
      (record?.status === "planned" || record?.status === "executing") &&
      Array.from(state.actions.values()).some(
        (notice) =>
          notice.source === "engine" &&
          notice.kind === "failed" &&
          notice.spaceId === action.spaceId &&
          notice.sourceRef === action.id &&
          notice.dedupeKey === "delivery:" + record.id,
      );
    if (record?.status === "done" && record.finishedAt) {
      add(fr ? "Commande acceptée" : "Command accepted", record.finishedAt);
      note = fr
        ? "Ce reçu confirme uniquement la réception de la commande. Vérifiez le résultat dans le rapport de l’agent et auprès du service concerné."
        : "This receipt confirms only that the command was accepted. Check the worker report and the destination service for the result.";
    } else if (record?.status === "planned" && !attention) {
      add(fr ? "Envoi prévu" : "Dispatch planned", record.createdAt);
    } else if (record?.status === "executing" && !attention) {
      add(fr ? "Envoi en cours" : "Sending command");
    } else {
      add(fr ? "Envoi non confirmé" : "Delivery unconfirmed", record?.finishedAt);
      note = fr
        ? "Vérifiez l’activité de l’agent et le résultat attendu avant de renouveler la demande."
        : "Check worker activity and the expected result before repeating the request.";
    }
  } else if (action.status === "snoozed") {
    add(fr ? "Décision reportée" : "Decision postponed");
  } else if (action.status === "expired") {
    add(fr ? "Demande expirée" : "Request expired", action.resolvedAt);
  } else if (
    action.status === "dismissed" ||
    (action.status === "resolved" && action.resolution?.optionId === "dismiss")
  ) {
    add(fr ? "Demande écartée" : "Request dismissed", action.resolvedAt);
  } else if (action.status === "resolved") {
    add(fr ? "Décision enregistrée" : "Decision recorded", action.resolvedAt);
  }
  return { steps, note };
}

export function delegatedApproval(state: WorkState, report: WorkerResult, item: Item) {
  const ref = item.disposition?.kind === "delegated" && item.disposition.reference;
  if (!ref || item.kind !== "task") return null;
  const record = state.effects.get(ref as EffectId);
  if (!record?.actionId || record.status !== "done" || !record.finishedAt) return null;
  const action = reportHistoryAction(state, report, record.actionId);
  return action && delivery(state, action)?.id === ref ? action : null;
}

// A newer run in the same thread, even with an identical title, is unrelated.
export function delegatedReport(
  state: WorkState,
  report: WorkerResult,
  item: Item,
  results: readonly WorkerResult[],
) {
  const run = item.execution;
  if (
    !run ||
    item.disposition?.kind !== "delegated" ||
    state.spaces?.get(report.spaceId)?.status !== "active" ||
    state.environments?.get(run.environmentId)?.status === "removed" ||
    !currentOwner(state, report)
  )
    return null;
  return (
    results.find(
      (result) =>
        result.spaceId === report.spaceId &&
        result.runId === run.runId &&
        workerKey(result) === workerKey(run) &&
        result.coverage !== "missing" &&
        result.coverage !== "unavailable" &&
        result.coverage !== "empty" &&
        result.assignmentRevision !== undefined &&
        currentOwner(state, result),
    ) ?? null
  );
}
