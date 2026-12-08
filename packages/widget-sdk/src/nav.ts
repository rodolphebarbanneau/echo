import type {
  ActionId,
  EchoProjectId,
  EnvironmentId,
  GoalId,
  SafeHttpUrl,
  ScopedThreadRef,
  ThreadId,
  WidgetNavAction,
} from "@echo/contracts";

function assertSafeHttpUrl(url: string): SafeHttpUrl {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Widget URLs must use http: or https:, received: ${parsed.protocol}`);
  }
  return url as SafeHttpUrl;
}

export interface WidgetNavHelpers {
  openThread(threadRef: ScopedThreadRef): WidgetNavAction;
  openThread(environmentId: EnvironmentId, threadId: ThreadId): WidgetNavAction;
  openAction(actionId: ActionId): WidgetNavAction;
  openGoal(echoProjectId: EchoProjectId, goalId: GoalId): WidgetNavAction;
  openUrl(url: string): WidgetNavAction;
  refresh(): WidgetNavAction;
  askOrchestrator(prompt: string): WidgetNavAction;
}

function openThread(threadRef: ScopedThreadRef): WidgetNavAction;
function openThread(environmentId: EnvironmentId, threadId: ThreadId): WidgetNavAction;
function openThread(
  threadRefOrEnvId: ScopedThreadRef | EnvironmentId,
  maybeThreadId?: ThreadId,
): WidgetNavAction {
  if (typeof threadRefOrEnvId === "string") {
    if (!maybeThreadId) {
      throw new Error("nav.openThread(environmentId, threadId) requires threadId");
    }
    return {
      kind: "open_thread",
      threadRef: { environmentId: threadRefOrEnvId, threadId: maybeThreadId },
    };
  }
  return { kind: "open_thread", threadRef: threadRefOrEnvId };
}

export const nav: WidgetNavHelpers = Object.freeze({
  openThread,
  openAction(actionId: ActionId): WidgetNavAction {
    return { kind: "open_action", actionId };
  },
  openGoal(echoProjectId: EchoProjectId, goalId: GoalId): WidgetNavAction {
    return { kind: "open_goal", echoProjectId, goalId };
  },
  openUrl(url: string): WidgetNavAction {
    return { kind: "open_url", url: assertSafeHttpUrl(url) };
  },
  refresh(): WidgetNavAction {
    return { kind: "refresh" };
  },
  askOrchestrator(prompt: string): WidgetNavAction {
    const trimmed = prompt.trim();
    if (trimmed.length === 0) {
      throw new Error("askOrchestrator prompt must be non-empty");
    }
    return { kind: "ask_orchestrator", prompt: trimmed };
  },
});
