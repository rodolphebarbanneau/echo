// Replaces the fixed reply of T3's recording adapter with the story's scripted
// replies. Turns still run through T3's real session manager and never reach a CLI.
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as Stream from "../../../.build/t3code/apps/server/node_modules/effect/dist/Stream.js";
import { makeCapturingCodexAdapter as record } from "../../../.build/t3code/apps/server/src/orchestration-v2/testkit/CapturingCodexAdapter.ts";
import type { OrchestrationV2ProviderThread } from "../../../.build/t3code/packages/contracts/src/index.ts";
import { rolloutWake, type RolloutWake } from "./rollout.ts";
import { storyReply, type StoryDiff, type StoryReport } from "./script.ts";
export type { CapturedTurn } from "../../../.build/t3code/apps/server/src/orchestration-v2/testkit/CapturingCodexAdapter.ts";

type FollowUp = (
  thread: OrchestrationV2ProviderThread,
  wake: RolloutWake,
) => Promise<string | undefined>;
let followUp: FollowUp | undefined;
export function bindStoryFollowUp(handler: FollowUp) {
  followUp = handler;
}

const replies = new Map<string, string>();
const diffs = new Map<string, StoryDiff>();
const reports = new Map<string, StoryReport>();

/** The structured report a story worker returned for one of its runs, if it has one. */
export const storyReport = (threadId: string, ordinal: number) =>
  reports.get(threadId + ":" + ordinal);

/** The sample change a story worker described, if its thread has one. */
export function storyDiff(threadId: string) {
  const diff = diffs.get(threadId);
  if (!diff) return null;
  const files = diff.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  }));
  return {
    repository: diff.repository,
    fromBranch: diff.branch,
    toBranch: "main",
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    files,
    patch: diff.files.map((file) => file.patch).join("\n"),
    truncated: false,
  };
}

export const makeCapturingCodexAdapter: typeof record = (captured, options) => {
  const base = record(captured, options);
  return {
    ...base,
    openSession: (input) =>
      Effect.map(base.openSession(input), (session) => ({
        ...session,
        events: Stream.map(session.events, (event) => {
          if (event.type !== "turn_item.updated" || event.turnItem.type !== "assistant_message") {
            return event;
          }
          const text = replies.get(event.turnItem.id);
          if (text === undefined) return event;
          replies.delete(event.turnItem.id);
          return { ...event, turnItem: { ...event.turnItem, text } };
        }),
        startTurn: (turn) => {
          const reply = storyReply({
            threadId: turn.threadId,
            text: turn.message.text,
            fromAgent: turn.message.createdBy === "agent",
          });
          const id = "turn-item:" + turn.threadId + ":" + turn.runOrdinal + ":assistant";
          replies.set(id, reply.text);
          const wake = turn.message.createdBy === "agent" && rolloutWake(turn.message.text);
          const handle = followUp;
          if (wake && handle && turn.providerThread.appThreadId === turn.threadId) {
            return Effect.flatMap(
              Effect.promise(async () => {
                try {
                  const text = await handle(turn.providerThread, wake);
                  if (text) replies.set(id, text);
                } catch (error) {
                  const detail = error instanceof Error ? error.message : "";
                  const tool = /^MCP (echo_\w+) failed \((\d+)\)/u.exec(detail)?.[0];
                  console.error("[story] Rehearsal failed", tool ?? "during session preparation");
                  replies.set(
                    id,
                    "I could not verify the offline rehearsal. Check the worker and its report in this Space. No production traffic changed.",
                  );
                }
              }),
              () => session.startTurn(turn),
            );
          }
          if (reply.diff) diffs.set(turn.threadId, reply.diff);
          if (reply.report) reports.set(turn.threadId + ":" + turn.runOrdinal, reply.report);
          return session.startTurn(turn);
        },
      })),
  };
};
