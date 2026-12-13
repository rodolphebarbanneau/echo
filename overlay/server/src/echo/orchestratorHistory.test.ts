import { orchestratorUserPrompt } from "@echo/contracts";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { readOrchestratorHistory } from "./orchestratorHistory.ts";

const projectId = ProjectId.make("echo_internal_root");
const otherProject = ProjectId.make("echo_internal_space");
const current = ThreadId.make("thr_echo_live");

function session(name: string, created: number, messages: readonly object[] = []) {
  const id = ThreadId.make("thr_echo_" + name);
  return {
    id,
    projectId,
    creationSource: "server",
    createdBy: "user",
    lineage: {
      rootThreadId: id,
      parentThreadId: null as ThreadId | null,
      sideChat: false,
    },
    forkedFrom: null,
    deletedAt: null as DateTime.Utc | null,
    createdAt: DateTime.makeUnsafe(created),
    updatedAt: DateTime.makeUnsafe(created + 1),
    messages: messages.map((message) => ({
      threadId: id,
      role: "user",
      createdBy: "user",
      ...message,
    })),
  };
}

function history(
  threads: ReturnType<typeof session>[],
  archivedThreads: ReturnType<typeof session>[],
) {
  const reads: ThreadId[] = [];
  const projections = {
    getShellSnapshot: (options: unknown) => {
      expect(options).toEqual({ projectId });
      return Effect.succeed({ threads, archivedThreads });
    },
    getThreadRecords: (id: ThreadId, fields: unknown, filter: unknown) => {
      expect(fields).toEqual(["messages"]);
      expect(filter).toEqual({ messageRoles: ["user", "assistant"], recentMessageLimit: 8 });
      reads.push(id);
      const thread = [...threads, ...archivedThreads].find((item) => item.id === id)!;
      return Effect.succeed({ thread, messages: thread.messages });
    },
  } as unknown as ProjectionStoreV2Shape;
  return {
    reads,
    page: (cursor: string | null = null) =>
      Effect.runPromise(readOrchestratorHistory(projections, projectId, current, cursor)),
  };
}

describe("Orchestrator history", () => {
  it("reads only previous top-level Echo conversations in this workspace, including archives", async () => {
    const archived = session("archived", 1, [{ text: "Question from the archive" }]);
    const previous = session("previous", 2, [{ text: "Last question" }]);
    const outsider = { ...session("other", 3), projectId: otherProject };
    const { reads, page } = history(
      [
        session("live", 4),
        previous,
        { ...session("personal", 4), id: ThreadId.make("personal") },
        { ...session("manual", 5), creationSource: "web" },
        { ...session("agent", 5), createdBy: "agent" },
        {
          ...session("child", 6),
          lineage: { rootThreadId: previous.id, parentThreadId: previous.id, sideChat: true },
        },
      ],
      [archived, outsider, { ...session("gone", 7), deletedAt: DateTime.makeUnsafe(9) }],
    );
    expect(await page(outsider.id)).toEqual({ conversations: [], nextCursor: null });
    expect(reads).toEqual([]);
    expect(await page()).toEqual({
      conversations: [previous, archived].map((thread) => ({
        threadId: thread.id,
        createdAt: DateTime.formatIso(thread.createdAt),
        updatedAt: DateTime.formatIso(thread.updatedAt),
        preview: thread === archived ? "Question from the archive" : "Last question",
      })),
      nextCursor: null,
    });
    expect(reads).toEqual([previous.id, archived.id]);
  });

  it("reads bounded pages without duplicating conversations when a newer one rotates", async () => {
    const sessions = Array.from({ length: 22 }, (_, i) => session(String(i), i));
    const { reads, page } = history(sessions, []);
    const first = await page();
    expect(first.nextCursor).toBe(sessions[2]!.id);
    expect(reads).toHaveLength(20);
    sessions.push(session("new", 23));
    const next = await page(first.nextCursor);
    expect(next.conversations.map((item) => item.threadId)).toEqual([
      sessions[1]!.id,
      sessions[0]!.id,
    ]);
    expect(next.nextCursor).toBeNull();
    expect(new Set(reads).size).toBe(22);
  });

  it("uses visible text while dropping hidden context, wake bodies, IDs and foreign messages", async () => {
    const { page } = history(
      [
        session("question", 4, [
          { text: orchestratorUserPrompt("Plan\nour release", "private context") },
          { text: "Assistant reply", role: "assistant", createdBy: "agent" },
          { text: "From another thread", threadId: current },
        ]),
        session("notification", 3, [
          {
            text: "# Wake Update\nprivate",
            createdBy: "agent",
            notification: { summary: "Build complete" },
          },
        ]),
        session("automation", 2, [
          { text: "# Wake Packet\nprivate" },
          { text: "[Context]\nmissing marker" },
          { text: "Agent question", createdBy: "agent" },
          { text: "Send to thread:project:abc:xyz", role: "assistant" },
          { text: "See thr_clarification_123" },
          { text: "Bearer echo_session_test" },
        ]),
        session("reply", 1, [{ text: "a".repeat(300), role: "assistant", createdBy: "agent" }]),
      ],
      [],
    );
    const { conversations } = await page();
    expect(conversations.map((item) => item.preview)).toEqual([
      "Plan our release",
      "Build complete",
      null,
      "a".repeat(159) + "…",
    ]);
  });
});
