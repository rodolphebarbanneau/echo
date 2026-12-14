import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";

/** Match SidebarThreadRow, including its quiet state for a read completion. */
export function spaceStatus(
  thread: ThreadListRowStatusInput & { readonly goal?: { readonly status: string } | null },
  pendingSync: boolean,
) {
  if (pendingSync) return "pending";
  const status = resolveThreadListRowStatus(thread);
  if (status === "ready") return hasUnseenCompletion(thread) ? "done" : null;
  return status === "working" && thread.goal?.status === "active" ? "goal" : status;
}

export type SpaceStatus = NonNullable<ReturnType<typeof spaceStatus>>;
