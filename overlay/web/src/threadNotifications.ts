import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";
import * as notificationMedia from "./echo/notifications/notificationMedia";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg({ context: "notification setting, no notifications or sound" })`Off`,
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string | Msg>;

export {
  hasNotificationSound,
  hasDesktopNotifications,
} from "./echo/notifications/notificationMedia";

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  sequence?: number,
): string {
  const key = `${environmentId}:${threadId}`;
  return notificationMedia.hashNotificationTag(sequence === undefined ? key : key + ":" + sequence);
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const safeCount = notificationMedia.normalizeBadgeCount(count);
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (safeCount > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const context = canvas.getContext("2d");
      if (context) {
        context.fillStyle = "#e5484d";
        context.beginPath();
        context.arc(32, 32, 30, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = "white";
        context.font = `700 ${safeCount > 9 ? 34 : 44}px "Segoe UI", sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(safeCount > 9 ? "9+" : String(safeCount), 32, 34);
        image = notificationMedia.validateBadgeImage(canvas.toDataURL("image/png"));
      }
    } catch {
      // The desktop shell can still draw its fallback overlay without canvas.
    }
  }
  if (!bridge) {
    notificationMedia.syncWebAppBadge(safeCount);
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.setAttribute("sizes", "64x64");
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count: safeCount, image }).catch(() => undefined);
}

let audioContext: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<string, number>();

function loadNotificationBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then(notificationMedia.readAudioResponseBuffer)
      .then((data) => context.decodeAudioData(data))
      .catch((error: unknown) => {
        if (buffers.get(url) === buffer) buffers.delete(url);
        throw error;
      });
    buffers.set(url, buffer);
  }
  return buffer;
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio() {
  // Firefox's dom.webaudio.enabled=false removes AudioContext.
  if (typeof AudioContext === "undefined") return;
  audioContext = notificationMedia.resetClosedAudioContext(audioContext, buffers, playingUntil);
  const firstUnlock = audioContext === undefined;
  try {
    audioContext ??= new AudioContext();
    void notificationMedia.resumeAudioContextBounded(audioContext);
  } catch {
    return;
  }
  if (!firstUnlock) return;
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  for (const url of [completionUrl, inputUrl]) {
    void loadNotificationBuffer(audioContext, url).catch(() => undefined);
  }
}

export async function playNotificationSound(
  kind: "completion" | "input",
  shouldPlay: () => boolean,
) {
  const url = kind === "completion" ? completionUrl : inputUrl;
  const context = await notificationMedia.prepareNotificationAudioContext(
    audioContext,
    (next) => {
      audioContext = next;
      buffers.clear();
      playingUntil.clear();
    },
    shouldPlay,
  );
  if (!context) {
    await notificationMedia.playFallbackNotificationAudio(url, shouldPlay);
    return;
  }
  try {
    const decoded = await loadNotificationBuffer(context, url);
    if (!shouldPlay()) return;
    if (context.state !== "running") {
      await notificationMedia.playFallbackNotificationAudio(url, shouldPlay);
      return;
    }
    // Coalesce same-sound bursts after decode to avoid clipping; input and completion alerts keep separate slots.
    if (context.currentTime < (playingUntil.get(url) ?? 0)) return;
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start();
    playingUntil.set(url, context.currentTime + decoded.duration);
    notificationMedia.recordNotificationSoundPlayed(url, decoded.duration);
  } catch {
    // A failed load is retried on the next alert.
    await notificationMedia.playFallbackNotificationAudio(url, shouldPlay);
  }
}
