import {
  EchoRpcError,
  type Action,
  type EnvironmentId,
  type ProjectId,
  type RecoveryPage,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import type { ReportItem } from "./WorkerReport.ts";
import { recoveryPreview } from "./WorkerExtraction.ts";

// Keep the receipt on the host. A resolved Action can outlive a worker's
// assignment. Even its original details require a current read grant.
export interface RecoveryMember {
  readonly resultId: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly projectId: ProjectId | null;
  readonly assignment: number;
  readonly proposedItems?: readonly string[];
  readonly title: string;
  readonly summary: string;
  readonly review?: string;
  readonly items: readonly Pick<
    ReportItem,
    "id" | "kind" | "text" | "options" | "dependsOn" | "origin"
  >[];
  readonly unavailable: boolean;
}

function recoveryConflict() {
  return new EchoRpcError({
    code: "conflict",
    reason: "The unfinished work changed. Review the current list and choose again.",
  });
}

export function recoveryVersion(action: Action, members: readonly RecoveryMember[]) {
  // Availability and read times can change while a reviewer is deciding.
  // Sort by stable result ID in the query, never by the latest activity.
  return sha256Hex(
    canonicalJson([
      action.id,
      action.spaceId,
      action.options,
      members.map((member) => ({ ...member, unavailable: undefined })),
    ]),
  );
}

export function recordRecovery(
  store: OrchestrationStore,
  action: Action,
  members: readonly RecoveryMember[],
  expectedVersion: unknown,
) {
  const version = recoveryVersion(action, members);
  if (!members.length || version !== expectedVersion) throw recoveryConflict();
  store.database.db
    .prepare("INSERT INTO worker_recovery_receipt(action_id,version,reports_json) VALUES (?,?,?)")
    .run(action.id, version, JSON.stringify(members));
}

export function readRecovery(
  store: OrchestrationStore,
  action: Action,
  current: readonly RecoveryMember[],
  offset: number,
  preview?: (
    member: RecoveryMember,
  ) => Pick<RecoveryPage["reports"][number], "previews" | "correctionSource">,
): RecoveryPage {
  const saved =
    action.status === "resolved"
      ? store.database.db
          .prepare("SELECT version,reports_json FROM worker_recovery_receipt WHERE action_id=?")
          .get(action.id)
      : null;
  const members: readonly RecoveryMember[] = saved
    ? JSON.parse(String(saved.reports_json))
    : current;
  const reports: RecoveryPage["reports"][number][] = [];
  const visibleIds: string[] = [];
  let unavailable = 0;
  let itemCount = 0;
  let next: number | null = null;
  for (const member of members) {
    const { environmentId, threadId, runId, assignment, projectId, title, summary, items, review } =
      member;
    const owner = store.getThreadAssignment(environmentId, threadId);
    itemCount += items.length || (review ? 1 : 0);
    if (
      !owner ||
      !action.spaceId ||
      owner.spaceId !== action.spaceId ||
      owner.revision !== assignment ||
      !store.workerCapture.ownsReport(owner, runId, projectId ?? undefined)
    ) {
      unavailable++;
      continue;
    }
    visibleIds.push(member.resultId);
    if (visibleIds.length <= offset) continue;
    // Keep an oversized group out of the sync stream and bound every page.
    if (reports.length >= 5) {
      next = offset + reports.length;
      continue;
    }
    reports.push({
      key: sha256Hex(canonicalJson([action.id, member.resultId])),
      environmentId,
      threadId: store.canAccessWorkerResult(
        environmentId,
        threadId,
        action.spaceId,
        assignment,
        runId,
      )
        ? threadId
        : null,
      title,
      summary,
      items: items.length ? items.map((item) => item.text) : review ? [review] : [],
      ...(saved
        ? {
            previews: (items.length
              ? items
              : review
                ? [{ id: "review", kind: "review" as const, text: review }]
                : []
            ).map((item) => recoveryPreview(item, [], undefined)),
          }
        : preview?.(member)),
    });
  }
  return {
    version: saved ? String(saved.version) : recoveryVersion(action, members),
    visibility: sha256Hex(canonicalJson([action.id, visibleIds])),
    status: action.status,
    reportCount: members.length,
    itemCount,
    unavailable,
    ...(saved
      ? { unavailableAtDecision: members.filter((member) => member.unavailable).length }
      : {}),
    reports,
    next,
  };
}
