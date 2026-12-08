import type {
  ActionId,
  EchoProjectId,
  GoalId,
  SafeHttpUrl,
  ScopedThreadRef,
  WidgetNavAction,
} from "@echo/contracts";

function assertSafeHttpUrl(url: string): SafeHttpUrl {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Widget URLs must use http: or https:, received: ${parsed.protocol}`);
  }
  return url as SafeHttpUrl;
}

export const nav = {
  openThread(threadRef: ScopedThreadRef): WidgetNavAction {
    return { kind: "open_thread", threadRef };
  },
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
} as const;
