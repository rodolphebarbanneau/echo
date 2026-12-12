import type { DictationSource } from "./useHoldToTalk";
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
