// oxlint-disable effecttsgo/global-fetch -- The native worker's point lookup distinguishes typed 404s from transport errors.
import {
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  type OrchestrationV2ShellStreamItem,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { GatewayDeletionProbe } from "./T3Gateway.ts";

const MAX_LOOKUPS = 4;
const LOOKUP_TIMEOUT_MS = 2500;

export interface WorkerSnapshot {
  readonly snapshotSequence?: number;
  readonly projects?: ReadonlyArray<Record<string, unknown>>;
  readonly threads?: ReadonlyArray<Record<string, unknown>>;
  readonly archivedThreads?: ReadonlyArray<Record<string, unknown>>;
}

function rowId(row: Record<string, unknown>, key: "threadId" | "projectId") {
  const id = row.id ?? row[key];
  return typeof id === "string" && id.length > 0 ? id : null;
}

function tombstones<Id extends string>(
  rows: ReadonlyArray<Record<string, unknown>>,
  key: "threadId" | "projectId",
) {
  const deleted = new Set<Id>();
  const visible = new Set<Id>();
  for (const row of rows) {
    const id = rowId(row, key) as Id | null;
    if (!id) continue;
    if (typeof row.deletedAt === "string" && Number.isFinite(Date.parse(row.deletedAt))) {
      deleted.add(id);
    } else {
      visible.add(id);
    }
  }
  for (const id of visible) deleted.delete(id);
  return { deleted, visible };
}

// The native bounded endpoint also serves archives, unlisted subagents and side chats.
// Reject proxy 404s, login redirects, malformed bodies and all generic read failures.
async function confirmsMissingThread(
  endpoint: string,
  token: string,
  id: ThreadId,
): Promise<boolean> {
  try {
    const response = await fetch(
      `${endpoint}/api/orchestration/threads/${encodeURIComponent(id)}/bounded`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        },
        redirect: "error",
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      },
    );
    if (response.status !== 404) {
      await response.body?.cancel();
      return false;
    }
    const error = (await response.json()) as { _tag?: unknown; reason?: unknown; code?: unknown };
    return (
      error?._tag === "EnvironmentResourceNotFoundError" &&
      error.code === "not_found" &&
      error.reason === "thread_not_found"
    );
  } catch {
    return false;
  }
}

/** Stock T3 omits deleted rows from active snapshots. Only its explicit answers allow pruning. */
export async function workerDeletions(
  snapshot: WorkerSnapshot,
  probe: GatewayDeletionProbe | undefined,
  endpoint: string,
  token: string,
  replay: (since: number) => Promise<ReadonlyArray<OrchestrationV2ShellStreamItem>>,
) {
  const projects = tombstones<ProjectId>(snapshot.projects ?? [], "projectId");
  const threads = tombstones<ThreadId>(
    [...(snapshot.threads ?? []), ...(snapshot.archivedThreads ?? [])],
    "threadId",
  );
  const missing =
    probe?.threadIds.filter((id) => !threads.visible.has(id) && !threads.deleted.has(id)) ?? [];
  const lookups = Array.from(
    { length: Math.min(MAX_LOOKUPS, missing.length) },
    (_, index) => missing[((probe?.offset ?? 0) * MAX_LOOKUPS + index) % missing.length]!,
  );
  const checkThreads = Promise.all(
    lookups.map(async (id) => {
      if (await confirmsMissingThread(endpoint, token, id)) threads.deleted.add(id);
    }),
  );
  let retryReplay = false;
  if (
    probe &&
    snapshot.snapshotSequence !== undefined &&
    snapshot.snapshotSequence > probe.afterSequence &&
    probe.projectIds.some((id) => !projects.visible.has(id) && !projects.deleted.has(id))
  ) {
    // thread.removed has ambiguous archive semantics and is never a tombstone.
    // project.removed is definitive. Ignore incomplete replays and superseded removals.
    try {
      const events = await replay(probe.afterSequence);
      const removed = new Set<ProjectId>();
      for (const item of events) {
        if (item.kind === "snapshot-required") break;
        if (item.kind === "project.removed") removed.add(item.projectId);
        if (item.kind === "project.updated") removed.delete(item.project.id);
        if (item.kind === "synchronized") {
          for (const id of removed) {
            if (!projects.visible.has(id) && probe.projectIds.includes(id))
              projects.deleted.add(id);
          }
          break;
        }
      }
    } catch {
      retryReplay = true;
    }
  }
  await checkThreads;
  return {
    deletions: { projectIds: [...projects.deleted], threadIds: [...threads.deleted] },
    retryReplay,
  };
}
