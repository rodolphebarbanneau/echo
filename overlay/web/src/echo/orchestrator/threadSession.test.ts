import type { EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  appendDraft,
  conversationStatus,
  ensureSession,
  hostProviderReady,
  pendingConversationRequest,
  sessionKey,
  sessionStartError,
  useConnectingDrafts,
} from "./threadSession";

const environment = "master" as EnvironmentId;
const space = "space" as SpaceId;
const rootKey = sessionKey(environment, null);
const spaceKey = sessionKey(environment, space);

describe("Orchestrator provider discovery", () => {
  const provider = {
    instanceId: "personal",
    driver: "codex",
    installed: true,
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [{ slug: "model" }],
  };
  const otherHost = "worker" as EnvironmentId;

  it("only skips startup after the active host reports no compatible account", () => {
    const providers = new Map<EnvironmentId, (typeof provider)[]>([[otherHost, [provider]]]);
    expect(hostProviderReady(providers, null)).toBeUndefined();
    expect(sessionStartError(hostProviderReady(providers, environment), null)).toBeNull();
    providers.set(environment, []);
    expect(sessionStartError(hostProviderReady(providers, environment), null)).toContain(
      "Providers",
    );
    providers.set(environment, [
      { ...provider, enabled: false },
      { ...provider, auth: { status: "unauthenticated" } },
      { ...provider, driver: "unsupported" },
      { ...provider, models: [] },
    ]);
    expect(hostProviderReady(providers, environment)).toBe(false);
    providers.set(environment, [provider]);
    expect(sessionStartError(hostProviderReady(providers, environment), null)).toBeNull();
  });

  it("allows explicit retries and recovers when the first account becomes ready", () => {
    const failure = { error: "Host unavailable", startedReady: false };
    expect(sessionStartError(false, { retry: true })).toBeNull();
    expect(sessionStartError(false, failure)).toBe(failure.error);
    expect(sessionStartError(undefined, failure)).toBe(failure.error);
    expect(sessionStartError(true, failure)).toBeNull();
    expect(sessionStartError(true, { ...failure, startedReady: true })).toBe(failure.error);
  });
});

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
    expect(pendingConversationRequest({ ...idle, pendingSubagentRequest: "user_input" })).toBe(
      "input",
    );
  });

  it("gives approvals precedence over questions, including child requests", () => {
    expect(pendingConversationRequest({ ...idle, hasPendingApprovals: true })).toBe("approval");
    expect(
      pendingConversationRequest({ hasPendingApprovals: true, hasPendingUserInput: true }),
    ).toBe("approval");
    expect(pendingConversationRequest({ ...idle, pendingSubagentRequest: "approval" })).toBe(
      "approval",
    );
  });
});

describe("Orchestrator conversation status", () => {
  const idle = {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    latestRun: null,
  };
  it("only bridges the gap between a delivered wake and native status", () => {
    expect(conversationStatus(null, false)).toBe("connecting");
    expect(conversationStatus(null, true)).toBe("working");
    expect(conversationStatus(idle, false)).toBe("ready");
    expect(conversationStatus(idle, true)).toBe("working");
    expect(conversationStatus({ ...idle, remoteWorking: true }, false)).toBe("working");
    expect(conversationStatus({ ...idle, pendingSubagentRequest: "approval" }, true)).toBe(
      "approval",
    );
    expect(conversationStatus({ ...idle, hasPendingUserInput: true }, true)).toBe("input");
  });

  it("does not claim the Orchestrator is working or idle while the master is unreachable", () => {
    expect(conversationStatus(idle, true, "disconnected")).toBe("offline");
    expect(conversationStatus(idle, false, "unavailable")).toBe("offline");
    expect(conversationStatus(null, false, "connected", true)).toBe("unavailable");
  });

  it("preserves native connection and blocked states during a delivered wake", () => {
    // T3 only tracks the connection phase on threads with an active runtime or background work.
    const running = {
      ...idle,
      runtime: {
        status: "running",
        activeRunId: RunId.make("active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T10:00:00Z",
      },
    } as const;
    expect(conversationStatus({ ...running, connectionPhase: "reconnecting" }, true)).toBe(
      "reconnecting",
    );
    expect(conversationStatus({ ...running, connectionPhase: "offline" }, true)).toBe("offline");
    expect(conversationStatus({ ...running, blockedOnThreadWait: true }, true)).toBe("waiting");
  });

  it("reports paused when workspace automation is paused without hiding active turns or requests", () => {
    const running = {
      ...idle,
      runtime: {
        status: "running",
        activeRunId: RunId.make("active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T10:00:00Z",
      },
    } as const;
    expect(conversationStatus(idle, false, "connected", false, true)).toBe("paused");
    expect(conversationStatus(null, false, "connected", false, true)).toBe("paused");
    expect(conversationStatus(running, false, "connected", false, true)).toBe("working");
    expect(
      conversationStatus({ ...idle, hasPendingApprovals: true }, false, "connected", false, true),
    ).toBe("approval");
    expect(
      conversationStatus({ ...idle, hasPendingUserInput: true }, false, "connected", false, true),
    ).toBe("input");
    expect(conversationStatus(idle, false, "unavailable", false, true)).toBe("offline");
  });
});
