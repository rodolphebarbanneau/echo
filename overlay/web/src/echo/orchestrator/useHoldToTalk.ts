import { useEffect, useEffectEvent } from "react";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import type { TextFieldSpeech } from "../t3";

export type DictationSource = Pick<TextFieldSpeech, "start" | "bindRecording">;
export type VoiceHold = ReturnType<typeof createVoiceHold>;

/** A key can be released before the editor mounts or while native dictation starts. */
export function createVoiceHold() {
  let released = false;
  let finish: (() => Promise<void>) | undefined;
  return {
    start(source: DictationSource) {
      if (released || finish) return;
      const recording = source.bindRecording();
      const starting = source.start();
      finish = () => starting.then(() => recording.stop());
    },
    async release() {
      if (released) return;
      released = true;
      await finish?.();
    },
  };
}

export function useHoldToTalk(
  scope: string | null,
  onPress: (hold: VoiceHold) => void,
  enabled = true,
) {
  const canStart = useEffectEvent(() => enabled);
  const start = useEffectEvent(onPress);
  useEffect(() => {
    if (scope === null) return;
    let active: VoiceHold | null = null;
    const press = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (active) {
        event.preventDefault();
        return;
      }
      if (
        !canStart() ||
        shouldIgnoreEchoKey(event) ||
        isEditableOrModalActive(event.target) ||
        isInteractiveEnterTarget(event.target) ||
        document.querySelector(
          '[role="dialog"]:not([aria-modal="false"]):not([data-slot="toast-popup"]):not([data-closed]):not([hidden])',
        )
      ) {
        return;
      }
      event.preventDefault();
      active = createVoiceHold();
      start(active);
    };
    const stop = () => {
      void active?.release();
      active = null;
    };
    const release = (event: KeyboardEvent) => {
      if (event.code === "Space") stop();
    };
    window.addEventListener("keydown", press);
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", press);
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [scope]);
}
