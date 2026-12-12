import type { EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { appendDraft, ensureSession, pendingConversationRequest, sessionKey, useConnectingDrafts } from "./threadSession";

const environment = "master" as EnvironmentId;
const space = "space" as SpaceId;
const rootKey = sessionKey(environment, null);
const spaceKey = sessionKey(environment, space);

describe("Orchestrator drafts", () => {
  it("isolates pending text, rejects stale sends and permits only one transfer", () => {
    const drafts = useConnectingDrafts.getState();
    drafts.edit(rootKey, "Root");
    drafts.edit(spaceKey, "Old");
    drafts.edit(spaceKey, "New");
    expect(drafts.take(spaceKey, "Old")).toBe(false);
    expect(drafts.take(spaceKey, "New")).toBe(true);
    expect(drafts.take(spaceKey, "New")).toBe(false);
    drafts.edit(spaceKey, "Stale edit");
    drafts.finish(spaceKey, false);
    const pending = () => useConnectingDrafts.getState().pending;
    expect(pending().get(spaceKey)).toEqual({ draft: "New", sending: false });
    expect(pending().get(rootKey)?.draft).toBe("Root");
    expect(pending().get(sessionKey("remote" as EnvironmentId, space))).toBeUndefined();
    expect(pending().get(sessionKey(environment, "another" as SpaceId))).toBeUndefined();
    expect(drafts.take(spaceKey, "New")).toBe(true);
    drafts.finish(spaceKey, true);
    expect(pending().has(spaceKey)).toBe(false);
    expect(pending().get(rootKey)?.draft).toBe("Root");
    drafts.edit(rootKey, "");
  });

  it("appends fallback text without overwriting the native draft or replaying an identical transfer", () => {
    expect(appendDraft(null, "New")).toBe("New");
    expect(appendDraft("Old", "New")).toBe("Old\n\nNew");
    expect(appendDraft("New", "New")).toBe("New");
  });

  it("coalesces concurrent initializations by master and scope, and releases failed requests", async () => {
    const identity = { threadId: "chat" as ThreadId, environmentId: environment };
    let calls = 0;
    const mutate = async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return identity;
    };
    const board = ensureSession(mutate, spaceKey, space);
    const conversation = ensureSession(mutate, spaceKey, space);
    expect(conversation).toBe(board);
    await expect(board).rejects.toThrow("offline");
    const retried = ensureSession(mutate, spaceKey, space);
    const root = ensureSession(mutate, rootKey, null);
    expect(root).not.toBe(retried);
    expect(await Promise.all([retried, root])).toEqual([identity, identity]);
    expect(calls).toBe(3);
  });
});

describe("Floating conversation entry", () => {
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false };

  it("allows prompts while connecting or idle, and opens native questions in context", () => {
    expect(pendingConversationRequest(null)).toBeNull();
    expect(pendingConversationRequest(idle)).toBeNull();
    expect(pendingConversationRequest({ ...idle, hasPendingUserInput: true })).toBe("input");
    expect(pendingConversationRequest({ ...idle, pendingSubagentRequest: "user_input" })).toBe("input");
  });

  it("gives approvals precedence over questions, including child requests", () => {
    expect(pendingConversationRequest({ ...idle, hasPendingApprovals: true })).toBe("approval");
    expect(pendingConversationRequest({ hasPendingApprovals: true, hasPendingUserInput: true })).toBe("approval");
    expect(pendingConversationRequest({ ...idle, pendingSubagentRequest: "approval" })).toBe("approval");
  });
});
