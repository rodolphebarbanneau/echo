import {
  isProjectPicker,
  type Action,
  type ActionId,
  type EffectId,
  type ExtractionReview,
  type RecoveryItemPreview,
  type SpaceId,
} from "@echo/contracts";
import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { workerApprovalKey } from "./WorkerApproval.ts";
import { itemKey, type ReportItem } from "./WorkerReport.ts";
import { isReportedCopy, isSimulatedOrRubricContext, isUiControlLabel } from "./WorkerQuestions.ts";

const plain = (value: string) => value.replace(/\*\*/gu, "").replace(/\s+/gu, " ").trim();
const comparable = (value: string) => plain(value).normalize("NFKC").toLowerCase();

export type CorrectionCandidate = {
  resultId: string;
  itemId: string;
  revision: number;
  reason: string;
};

/** Validate direct tool calls too. No caller-supplied source, scope or approval. */
export function correctionCandidates(input: unknown): CorrectionCandidate[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 64)
    throw new Error("Choose between 1 and 64 items for human review.");
  const seen = new Set<string>();
  return input.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Provide one reason for each report item.");
    const { resultId, itemId, revision, reason } = value as Record<string, unknown>;
    const key = JSON.stringify([resultId, itemId]);
    if (
      Object.keys(value).some(
        (name) => !["resultId", "itemId", "revision", "reason"].includes(name),
      ) ||
      typeof resultId !== "string" ||
      !resultId.trim() ||
      typeof itemId !== "string" ||
      !itemId.trim() ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      typeof reason !== "string" ||
      reason.trim().length < 12 ||
      reason.length > 500 ||
      seen.has(key)
    )
      throw new Error(
        "Identify each item once with its current revision and a reason of 12 to 500 characters.",
      );
    seen.add(key);
    return { resultId, itemId, revision, reason: reason.trim() };
  });
}

/** Presentation clues only. These labels never authorize or dismiss work. */
export function recoveryPreview(
  item: ReportItem,
  items: readonly ReportItem[],
  review: ExtractionReview | undefined,
): RecoveryItemPreview {
  const inferred = item.origin === "prose" || item.origin === "analysis";
  const text = plain(item.text);
  const example =
    inferred &&
    (isUiControlLabel(text.replace(/^[“"'«]+|[”"'»]+$/gu, "").trim()) ||
      isReportedCopy(text) ||
      isSimulatedOrRubricContext(text, true) ||
      /(?:^|[^\p{L}])(?:simulation|simulated|simulée?s?|ficti(?:f|ve|onal)|example|exemple|critère d[’']acceptation|acceptance criterion)(?!\p{L})/iu.test(
        text,
      ));
  const context =
    item.kind === "review" && !inferred
      ? "observation"
      : example
        ? "possible_example"
        : inferred
          ? "inferred"
          : "reported";
  return {
    itemId: item.id,
    kind: item.kind,
    context,
    ...(review
      ? {
          correction: {
            excerpt: review.excerpt,
            ...(item.disposition?.proposedCorrection
              ? { proposedReason: item.disposition.reason }
              : {}),
            ...(review.blockedBy ? { blockedBy: review.blockedBy } : {}),
            prerequisites: (item.dependsOn ?? []).map(
              (id) => items.find((other) => other.id === id)?.text ?? "",
            ),
            dependents: items
              .filter((other) => other.dependsOn?.includes(item.id))
              .map((other) => other.text),
          },
        }
      : {}),
  };
}

/** Keep attempted work protected. Offer navigation only when the exact
 * reservation still owns its open picker or independently bound approval. */
export function extractionOperations(
  store: OrchestrationStore,
  row: { id: string; space_id: SpaceId; assignment_revision: number; run_id: string },
  accessible: (id: string) => Action | null,
) {
  const operations = new Map<string, ActionId | null>();
  const records = store.database.db
    .prepare(`
    SELECT o.id,o.item_id,o.state,o.space_id,o.owner_revision,o.prior_run_id,
      CASE WHEN o.state='needs_project' AND json_valid(o.response_json)
        THEN json_extract(o.response_json,'$.actionId')
        WHEN o.state='needs_approval' THEN p.action_id END AS action_id
    FROM worker_operation o LEFT JOIN effect_row p ON p.id=o.id AND p.gate_verdict='ask'
      AND p.space_id=o.space_id AND p.status='planned'
    WHERE o.result_id=? AND NOT (o.state='refused' AND o.effect_id IS o.id
      AND NOT EXISTS (SELECT 1 FROM effect_row WHERE id=o.id)
      AND NOT EXISTS (SELECT 1 FROM worker_command_receipt WHERE effect_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM action WHERE source='orchestrator' AND source_ref=o.id))`)
    .all(row.id);
  for (const op of records) {
    const itemId = String(op.item_id);
    if (!operations.has(itemId)) operations.set(itemId, null);
    if (
      op.space_id !== row.space_id ||
      op.owner_revision !== row.assignment_revision ||
      op.prior_run_id !== row.run_id ||
      typeof op.action_id !== "string"
    )
      continue;
    const action = accessible(op.action_id);
    if (!action || action.sourceRef !== op.id) continue;
    if (
      op.state === "needs_project"
        ? isProjectPicker(action)
        : action.source === "orchestrator" &&
          action.dedupeKey === workerApprovalKey(store, op.id as EffectId)
    )
      operations.set(itemId, action.id);
  }
  return operations;
}

/** Match the saved offset even when a newer parser correctly skips this line.
 * The parser collapses repeated prose into one item. Do not let a reviewer
 * discard a real occurrence by confirming only the example next to it. */
export function extractionReviews(
  source: string,
  items: readonly ReportItem[],
  operations: ReadonlyMap<string, ActionId | null>,
  handled: boolean,
  pendingRecovery: (item: ReportItem) => boolean,
) {
  const reviews = new Map<string, ExtractionReview>();
  const body = comparable(source);
  for (const item of items) {
    const { id, kind, origin, offset, disposition } = item;
    // Older analyzers sometimes saved an unclassified line beside a false
    // blocker. Let the user correct that exact observation separately. Never
    // expose synthetic reviews, receipts, pending choices or native evidence.
    const observation =
      kind === "review" &&
      origin === "analysis" &&
      !item.suggestedKind &&
      !item.options?.length &&
      id === itemKey("review", item.text);
    if (
      (kind !== "task" && kind !== "blocker" && !observation) ||
      (origin !== "prose" && origin !== "analysis") ||
      offset === undefined ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (disposition && !["deferred", "blocked", "action", "waiting"].includes(disposition.kind))
    )
      continue;
    // Grouping stalled items marks a report handled, but only the items
    // still attached to its pending recovery notice remain reviewable.
    const recovering = disposition?.kind === "action" && pendingRecovery(item);
    if (handled && !recovering) continue;
    const excerpt = cutUtf16Safe(source.slice(offset), 1040).split(/[\r\n]/u, 1)[0]!;
    const text = plain(item.text);
    if (!text || !plain(excerpt).startsWith(text)) continue;
    const key = comparable(text).replace(/[.?!]+$/u, "");
    let blockedBy: ExtractionReview["blockedBy"];
    if (operations.has(id)) blockedBy = "operation";
    else if (
      (disposition?.kind === "action" && !recovering) ||
      disposition?.kind === "blocked" ||
      item.userDecisions?.length
    )
      blockedBy = "decision";
    else if (disposition?.kind === "waiting") blockedBy = "run";
    else if (item.dependsOn?.length || items.some((other) => other.dependsOn?.includes(id)))
      blockedBy = "dependency";
    else if (!key || body.indexOf(key) !== body.lastIndexOf(key)) blockedBy = "ambiguous";
    const operationActionId = operations.get(id);
    reviews.set(id, {
      excerpt,
      ...(blockedBy ? { blockedBy } : {}),
      ...(operationActionId ? { operationActionId } : {}),
    });
  }
  return reviews;
}
