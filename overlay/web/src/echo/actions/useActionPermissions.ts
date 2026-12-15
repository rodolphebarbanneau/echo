import { managedThreadKey } from "@echo/client/sync";
import { isReportDecision, type Action } from "@echo/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { useAutomationControlStore } from "../orchestrator/automationControl";
import { useEcho } from "../EchoProvider";
import { useEnvironmentScopeDenied } from "../t3";
import { canAskAboutAction, canSaveActionRule, type ActionAutomation } from "./ActionView.logic";

/** Persistent permissions and learned rules use the workspace host's settings scope,
 * even when a remote worker is asking. One-time replies have their own scope. */
export function useActionPermissions(action: Action | null) {
  const { activeHostEnvironmentId, state } = useEcho();
  const stopping = useAutomationControlStore(
    (value) => value.hostEnvironmentId === activeHostEnvironmentId && value.pending === "stop",
  );
  const automation: ActionAutomation = stopping
    ? "stopping"
    : state.automationPause
      ? "paused"
      : "running";
  const denied = useEnvironmentScopeDenied(activeHostEnvironmentId, AuthSettingsWriteScope);
  const managed =
    action?.environmentId &&
    action.threadId &&
    state.managedThreads.get(managedThreadKey(action.environmentId, action.threadId))?.managed;
  const sendsReply =
    action?.kind === "input" &&
    (action.source === "t3_request" ||
      action.source === "t3_workflow" ||
      (managed && !action.effect && !isReportDecision(action)));
  return {
    replyHeld: Boolean(sendsReply && automation !== "running"),
    automation,
    canAsk: canAskAboutAction(action),
    canSaveRule: !denied && action !== null && canSaveActionRule(action),
    canSavePermission: !denied,
  };
}
