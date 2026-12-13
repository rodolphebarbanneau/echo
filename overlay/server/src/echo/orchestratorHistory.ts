import {
  orchestratorHistoryUserText,
  type OrchestratorHistoryItem,
  type OrchestratorHistoryPage,
} from "@echo/contracts";
import {
  isDelegatedAppThread,
  isListedThreadLineage,
  type OrchestrationV2ConversationMessage,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";

const PAGE_SIZE = 20;
const PREVIEW_LENGTH = 160;

function previewText(text: string): string | null {
  const body = orchestratorHistoryUserText(text);
  if (
    !body ||
    /# Wake (?:Packet|Update)\b|<UNTRUSTED_WORKER_OUTPUT>|\b(?:thr_echo_|thr_clarification_|echo_internal_|echo_mcp_|echo_session_|thread:[\w-]+:)/iu.test(
      body,
    )
  ) {
    return null;
  }
  const line = body.replace(/\s+/gu, " ");
  if (line.length <= PREVIEW_LENGTH) return line;
  return (
    line
      .slice(0, PREVIEW_LENGTH - 1)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .trimEnd() + "…"
  );
}

function conversationPreview(
  threadId: ThreadId,
  messages: readonly OrchestrationV2ConversationMessage[],
): string | null {
  let answer: string | null = null;
  let notification: string | null = null;
  for (const message of messages.toReversed()) {
    if (message.threadId !== threadId || message.workflowScript || message.streaming) continue;
    if (message.notification) {
      notification ??= previewText(message.notification.summary);
    } else if (message.role === "assistant") {
      answer ??= previewText(message.text);
    } else if (
      message.role === "user" &&
      message.createdBy === "user" &&
      !message.scheduledTaskId
    ) {
      const request = previewText(message.text);
      if (request) return request;
    }
  }
  return answer ?? notification;
}

/** Project-scoped metadata includes archived conversations that never reach the active sidebar. */
export const readOrchestratorHistory = Effect.fn("Echo.readOrchestratorHistory")(function* (
  projections: Pick<ProjectionStoreV2Shape, "getShellSnapshot" | "getThreadRecords">,
  projectId: ProjectId,
  currentThreadId: ThreadId | null,
  cursor: string | null,
) {
  const snapshot = yield* projections.getShellSnapshot({ projectId });
  const sessions = [...snapshot.threads, ...snapshot.archivedThreads]
    .filter(
      (thread) =>
        thread.projectId === projectId &&
        thread.id !== currentThreadId &&
        thread.id.startsWith("thr_echo_") &&
        thread.creationSource === "server" &&
        thread.createdBy === "user" &&
        isListedThreadLineage(thread.lineage) &&
        !isDelegatedAppThread(thread) &&
        thread.lineage.rootThreadId === thread.id &&
        thread.lineage.parentThreadId === null &&
        thread.forkedFrom === null &&
        thread.deletedAt === null,
    )
    .sort(
      (a, b) =>
        DateTime.toEpochMillis(b.createdAt) - DateTime.toEpochMillis(a.createdAt) ||
        b.id.localeCompare(a.id),
    );
  // A stale or foreign cursor must never become an arbitrary thread lookup.
  const start = cursor === null ? 0 : sessions.findIndex((thread) => thread.id === cursor) + 1;
  if (cursor !== null && start === 0) return { conversations: [], nextCursor: null };
  const page = sessions.slice(start, start + PAGE_SIZE);
  const entries = yield* Effect.forEach(
    page,
    (shell) =>
      Effect.gen(function* () {
        const { thread, messages } = yield* projections.getThreadRecords(shell.id, ["messages"], {
          messageRoles: ["user", "assistant"],
          recentMessageLimit: 8,
        });
        if (thread.id !== shell.id || thread.projectId !== projectId || thread.deletedAt !== null) {
          return null;
        }
        return {
          threadId: thread.id,
          createdAt: DateTime.formatIso(thread.createdAt),
          updatedAt: DateTime.formatIso(thread.updatedAt),
          preview: conversationPreview(thread.id, messages),
        } satisfies OrchestratorHistoryItem;
      }).pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
        }),
      ),
    { concurrency: 4 },
  );
  return {
    conversations: entries.filter((entry) => entry !== null),
    nextCursor: start + page.length < sessions.length ? (page.at(-1)?.id ?? null) : null,
  } satisfies OrchestratorHistoryPage;
});
