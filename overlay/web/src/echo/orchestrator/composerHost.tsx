import type { DictationSource } from "./useHoldToTalk";
import type { ModelSelection } from "@t3tools/contracts";
import { createContext, useContext, useEffect, type ReactNode } from "react";

export interface ComposerControls {
  readonly focus: () => void;
  readonly voice: DictationSource | null;
}

/** Embedded composer slots. Outside a provider, ChatView retains native behavior. */
interface Host {
  readonly floating: boolean;
  readonly action: ReactNode;
  readonly register?: (controls: ComposerControls) => () => void;
  readonly onSent?: (text: string) => void;
  readonly setModel?: (model: ModelSelection) => Promise<unknown>;
}

export function coordinatorProfile(selection: ModelSelection) {
  const effort = selection.options?.find(
    ({ id }) => id === "reasoningEffort" || id === "effort",
  )?.value;
  return {
    provider: selection.instanceId,
    model: selection.model,
    ...(typeof effort === "string" && effort ? { effort } : {}),
  };
}

export const ComposerHost = createContext<Host | null>(null);

export function useComposerHost(): Host | null {
  return useContext(ComposerHost);
}

/** Connect through the native composer lifecycle, including asynchronously mounted editors. */
export function useComposerControls(focus: () => void, voice: DictationSource | null) {
  const register = useComposerHost()?.register;
  useEffect(() => register?.({ focus, voice }), [register, focus, voice]);
}

export function ConversationAction() {
  return useComposerHost()?.action ?? null;
}
