import {
  isWorkerRecovery,
  type Action,
  type ActionLocale,
  type RecoveryPage,
} from "@echo/contracts";
import { useEffect, useId, useSyncExternalStore } from "react";
import { useOptionalEcho } from "../EchoProvider";
import {
  detectRecoveryPageLocale,
  getObservedRecoveryLocale,
  recoveryLocaleKey,
  resolveClientActionLocale,
  setObservedRecoveryLocale,
  subscribeObservedRecoveryLocale,
  type ActionLocaleStateSlice,
  type ResolvedClientActionLocale,
} from "./actionLocale";
import { useRecoveryLanguage } from "./recoverySubjects";

/** Publish the confirmed locale of an access-scoped RecoveryPage so sibling decision
 * controls (such as ActionDecisionPanel) stay aligned without storing any report text. */
export function usePublishRecoveryPageLocale(
  action: Action | null | undefined,
  page: RecoveryPage | null | undefined,
): void {
  const ownerToken = useId();
  const key = action && isWorkerRecovery(action) ? recoveryLocaleKey(action) : null;
  const detected = key && page ? detectRecoveryPageLocale(page) : null;
  useEffect(() => {
    if (!key) return;
    setObservedRecoveryLocale(key, ownerToken, detected);
    return () => {
      setObservedRecoveryLocale(key, ownerToken, null);
    };
  }, [key, ownerToken, detected]);
}

/** Resolve the effective decision locale for an Action in React components:
 * confirmed conversation locale (Action text / RecoveryPage / Space state) →
 * app language fallback (General → Language) → default ("en"). */
export function useActionDecisionLocale(
  action: Action | null | undefined,
  options?: {
    readonly recoveryPage?: RecoveryPage | null | undefined;
    readonly state?: ActionLocaleStateSlice | null | undefined;
    readonly overrideLocale?: ActionLocale | undefined;
  },
): ResolvedClientActionLocale {
  const echo = useOptionalEcho();
  const appLanguage = useRecoveryLanguage();
  const key = action && isWorkerRecovery(action) ? recoveryLocaleKey(action) : null;
  const observedRecoveryLocale = useSyncExternalStore(
    subscribeObservedRecoveryLocale,
    () => (key ? getObservedRecoveryLocale(key) : null),
    () => null,
  );
  const resolved = resolveClientActionLocale(action, {
    state: options?.state ?? echo?.state,
    recoveryPage: options?.recoveryPage,
    observedRecoveryLocale,
    appLanguage,
  });
  if (options?.overrideLocale) {
    return {
      locale: options.overrideLocale,
      confirmedConversationLocale: resolved.confirmedConversationLocale,
    };
  }
  return resolved;
}
