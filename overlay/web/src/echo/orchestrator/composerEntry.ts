import type { EnvironmentId, SpaceId } from "@echo/contracts";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../t3";
import { sessionKey } from "./threadSession";
import type { VoiceHold } from "./useHoldToTalk";

/** A transient gesture, never part of history or a persisted draft. A subsequent
 * interaction cancels it so a slow route cannot steal focus or start recording later. */
let entry: { key: string; voice: boolean | VoiceHold; cancel: () => void } | undefined;

export function requestComposerEntry(
  masterId: EnvironmentId | null,
  spaceId: SpaceId | null,
  voice: boolean | VoiceHold = false,
) {
  // A maximized surface or mobile sheet would cover the requested editor.
  const panels = useOrchestratorPanelStore.getState();
  const scope = spaceId ?? "root";
  const panel = panels.hostEnvironmentId === masterId ? panels.panelsByScope[scope] : null;
  if (panel?.open) {
    if (window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches)
      panels.closeScopePanel(scope);
    else if (panel.maximized) panels.setScopeMaximized(scope, false);
  }
  const key = sessionKey(masterId, spaceId);
  entry?.cancel();
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    window.clearTimeout(timer);
    entry = undefined;
  };
  const timer = window.setTimeout(cancel, 5000);
  const options = { signal: controller.signal, capture: true };
  for (const event of ["blur", "popstate"]) {
    window.addEventListener(event, cancel, { signal: controller.signal });
  }
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.repeat) cancel();
    },
    options,
  );
  entry = { key, voice, cancel };
}

export function takeComposerEntry(key: string, checkingVoice = false) {
  if (entry?.key !== key) return null;
  // Keep the original deadline and cancellation listeners while T3 probes a
  // configured transcription destination. Text input never waits for the probe.
  if (entry.voice && checkingVoice) return null;
  const { voice, cancel } = entry;
  cancel();
  return { voice };
}
