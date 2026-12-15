import { EchoRpcError, type ProjectId, type RunId, type ThreadId } from "@echo/contracts";
import type { GatewayThreadDigest } from "@echo/server";
import type { OrchestrationV2AppThread, OrchestrationV2RunStatus } from "@t3tools/contracts";

type Fork = Pick<OrchestrationV2AppThread, "id" | "projectId" | "archivedAt" | "deletedAt"> & {
  readonly lineage: Pick<OrchestrationV2AppThread["lineage"], "parentThreadId" | "sideChat">;
};

interface OpenClarification {
  readonly parentThreadId: ThreadId;
  readonly projectId: ProjectId;
  readonly actionId: string;
  readonly linkedThreadId: ThreadId | null;
  readonly isCurrent: () => boolean;
  readonly find: (threadId: ThreadId) => Promise<Fork | null>;
  readonly fork: (threadId: ThreadId) => Promise<void>;
  readonly newUuid: () => Promise<string>;
}

function unavailable() {
  return new EchoRpcError({
    code: "conflict",
    reason: "This clarification is no longer available.",
  });
}

const replacementSuffix = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Reuse the Action's verified fork. Deleted threads remain in native projections,
 * so a replacement needs its own id and must leave the original untouched. */
export function createClarificationOpener() {
  const opening = new Map<ThreadId, Promise<ThreadId>>();
  return async (input: OpenClarification): Promise<ThreadId> => {
    const base = `thr_clarification_${input.parentThreadId}_${input.actionId}` as ThreadId;
    const prefix = `${base}_`;
    const assertOwner = (thread: Fork, id: ThreadId) => {
      if (
        !input.isCurrent() ||
        thread.id !== id ||
        thread.projectId !== input.projectId ||
        thread.lineage.parentThreadId !== input.parentThreadId ||
        !thread.lineage.sideChat
      )
        throw unavailable();
    };
    const open = async () => {
      const linked = input.linkedThreadId;
      const id =
        linked?.startsWith(prefix) && replacementSuffix.test(linked.slice(prefix.length))
          ? linked
          : base;
      const previous = await input.find(id);
      if (previous) {
        assertOwner(previous, id);
        if (!previous.archivedAt && !previous.deletedAt) return id;
      }
      const target =
        previous || linked === id ? (`${prefix}${await input.newUuid()}` as ThreadId) : base;
      if (!input.isCurrent()) throw unavailable();
      await input.fork(target);
      return target;
    };
    // A simultaneous panel open and first question share a fork, never a turn.
    const pending = opening.get(base) ?? open();
    opening.set(base, pending);
    try {
      const id = await pending;
      const thread = await input.find(id);
      if (!thread || thread.archivedAt || thread.deletedAt) throw unavailable();
      assertOwner(thread, id);
      return id;
    } finally {
      if (opening.get(base) === pending) opening.delete(base);
    }
  };
}

type Reply = Pick<GatewayThreadDigest, "threadId" | "runId" | "latestReply">;

export function clarificationStatus(
  run: { status: OrchestrationV2RunStatus; rootNodeId: string | null } | undefined,
  requests: readonly { nodeId: string; kind: string; status: string }[],
) {
  if (
    run?.rootNodeId &&
    (run.status === "running" || run.status === "waiting") &&
    requests.some(
      (request) =>
        request.nodeId === run.rootNodeId &&
        request.status === "pending" &&
        request.kind !== "dynamic_tool_call",
    )
  )
    throw new EchoRpcError({
      code: "conflict",
      reason: "The agent needs your input. Open the side chat to respond.",
    });
  return run?.status;
}

/** Reading the run and its messages uses separate native projections. The
 * final message can become visible shortly after the completion event. */
export async function waitForClarificationReply(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly status: () => Promise<OrchestrationV2RunStatus | "timed_out" | "timeout" | undefined>;
  readonly read: () => Promise<Reply>;
  readonly sleep: (ms: number) => Promise<void>;
}) {
  // The client can leave after a minute. Keep collecting a late answer for
  // the Action, without treating a timeout as permission to cancel a turn.
  for (let attempt = 0; attempt < 300; attempt++) {
    const status = await input.status();
    if (status === "timed_out" || status === "timeout")
      throw new EchoRpcError({
        code: "unavailable",
        reason: "The agent timed out. Check the side chat before asking again.",
      });
    if (status === "interrupted" || status === "cancelled" || status === "rolled_back")
      throw new EchoRpcError({
        code: "conflict",
        reason: "The side chat was stopped before the agent replied.",
      });
    if (status === "failed")
      throw new EchoRpcError({
        code: "unavailable",
        reason: "The agent couldn’t answer. Open the side chat to check the provider error.",
      });
    if (status === "completed") {
      for (let read = 0; read < 16; read++) {
        if (read > 0) await input.sleep(350);
        const result = await input.read();
        if (result.threadId !== input.threadId || result.runId !== input.runId)
          throw new EchoRpcError({
            code: "conflict",
            reason: "The reply belongs to a different turn.",
          });
        if (result.latestReply.trim()) return result.latestReply.trim();
      }
      throw new EchoRpcError({
        code: "unavailable",
        reason: "The turn finished without a reply. Check the side chat before asking again.",
      });
    }
    await input.sleep(attempt < 20 ? 350 : 1_000);
  }
  throw new EchoRpcError({
    code: "unavailable",
    reason: "No reply yet. Check the side chat before asking again.",
  });
}
