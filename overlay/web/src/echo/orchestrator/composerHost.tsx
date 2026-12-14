import type { DictationSource } from "./useHoldToTalk";
import type { TextFieldSpeech } from "../t3";
import type { OrchestratorDetailsSlot } from "./OrchestratorDetails";
import type { ModelSelection } from "@t3tools/contracts";
import { createContext, useContext, useEffect, type ReactNode } from "react";

export interface ComposerControls {
  readonly focus: () => void;
  readonly voice: DictationSource | "checking" | null;
}

/** Embedded composer slots. Outside a provider, ChatView retains native behavior. */
interface Host {
  readonly register?: (controls: ComposerControls) => void;
  readonly setModel?: (model: ModelSelection) => Promise<unknown>;
  readonly details?: OrchestratorDetailsSlot | undefined;
  readonly emptyState?: ReactNode;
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

type DetailsArgs = Parameters<OrchestratorDetailsSlot["render"]>;

export function renderComposerContent(
  host: Host | null,
  thread: DetailsArgs[0] | null,
  controls: DetailsArgs[1],
) {
  if (!host) return null;
  return (
    <>
      {host.emptyState}
      {thread && host.details?.render(thread, controls)}
    </>
  );
}

/** Connect through the native composer lifecycle, including asynchronously mounted editors. */
export function useComposerControls(
  focus: () => void,
  speech: DictationSource &
    Pick<TextFieldSpeech, "available" | "checkingAvailability" | "busyElsewhere" | "state">,
  disabled: boolean,
) {
  const register = useComposerHost()?.register;
  const voice =
    disabled || speech.busyElsewhere || speech.state.phase !== "idle"
      ? null
      : speech.checkingAvailability
        ? "checking"
        : speech.available
          ? speech
          : null;
  useEffect(() => register?.({ focus, voice }), [register, focus, voice]);
}
