import type { Action } from "@echo/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { useEcho } from "../EchoProvider";
import { useEnvironmentScopeDenied } from "../t3";
import { canAskAboutAction, canSaveActionRule } from "./ActionView.logic";

/** Persistent permissions and learned rules use the workspace host's settings scope,
 * even when a remote worker is asking. One-time replies have their own scope. */
export function useActionPermissions(action: Action | null) {
  const { activeHostEnvironmentId } = useEcho();
  const denied = useEnvironmentScopeDenied(activeHostEnvironmentId, AuthSettingsWriteScope);
  return {
    canAsk: canAskAboutAction(action),
    canSaveRule: !denied && action !== null && canSaveActionRule(action),
    canSavePermission: !denied,
  };
}
