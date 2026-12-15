type NotificationMode = "off" | "notifications" | "sound" | "notifications-and-sound";
export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows limits toast tags to 16 characters. */
export function hashNotificationTag(key: string): string {
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

const BADGE_IMAGE_PATTERN = /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i;
const MAX_BADGE_IMAGE_LENGTH = 16_384;
const MAX_BADGE_COUNT = 2_147_483_647;
const DEFAULT_RESUME_TIMEOUT_MS = 250;
const DEFAULT_FALLBACK_SOUND_MS = 700;
const MIN_FALLBACK_SOUND_MS = 250;

interface NavigatorWithBadging {
  readonly setAppBadge?: (contents?: number) => Promise<void> | void;
  readonly clearAppBadge?: () => Promise<void> | void;
}

const fallbackPlayingUntil = new Map<string, number>();

export function normalizeBadgeCount(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(MAX_BADGE_COUNT, Math.floor(count));
}

export function validateBadgeImage(dataUrl: string | null | undefined): string | null {
  if (!dataUrl || dataUrl.length > MAX_BADGE_IMAGE_LENGTH) return null;
  return BADGE_IMAGE_PATTERN.test(dataUrl) ? dataUrl : null;
}

export function syncWebAppBadge(count: number): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as Navigator & NavigatorWithBadging;
  try {
    if (count > 0 && typeof nav.setAppBadge === "function") {
      void Promise.resolve(nav.setAppBadge(count)).catch(() => undefined);
    } else if (count === 0 && typeof nav.clearAppBadge === "function") {
      void Promise.resolve(nav.clearAppBadge()).catch(() => undefined);
    }
  } catch {
    // Badging API is optional and may reject in restricted contexts.
  }
}

export function readAudioResponseBuffer(
  response: Pick<Response, "arrayBuffer"> & {
    readonly ok?: boolean;
    readonly status?: number;
  },
): Promise<ArrayBuffer> {
  // Check `=== false` explicitly so mocks that omit `ok` remain valid.
  if (response.ok === false) {
    return Promise.reject(
      new Error(`Failed to fetch notification sound (${response.status ?? "error"})`),
    );
  }
  return response.arrayBuffer();
}

export function isAudioContextClosed(context: AudioContext | undefined): boolean {
  return context !== undefined && context.state === "closed";
}

export function resetClosedAudioContext(
  context: AudioContext | undefined,
  buffers: Map<string, Promise<AudioBuffer>>,
  playingUntil: Map<string, number>,
): AudioContext | undefined {
  if (!isAudioContextClosed(context)) return context;
  buffers.clear();
  playingUntil.clear();
  return undefined;
}

export async function resumeAudioContextBounded(
  context: AudioContext,
  timeoutMs = DEFAULT_RESUME_TIMEOUT_MS,
): Promise<boolean> {
  const running = () => context.state === "running";
  if (running()) return true;
  if (context.state === "closed") return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(context.resume()).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return running();
}

function hasDesktopBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as { readonly desktopBridge?: unknown }).desktopBridge)
  );
}

/**
 * Ensures an unlocked, running AudioContext when Web Audio can recover (including after
 * Windows sleep, audio output switches, background throttling, or a closed context).
 */
export async function prepareNotificationAudioContext(
  current: AudioContext | undefined,
  onReplace: (next: AudioContext | undefined) => void,
  shouldPlay: () => boolean,
  options?: { readonly resumeTimeoutMs?: number },
): Promise<AudioContext | null> {
  if (!shouldPlay() || typeof AudioContext === "undefined") return null;
  let context = current;
  const wasClosed = isAudioContextClosed(context);
  if (wasClosed) {
    context = undefined;
    onReplace(undefined);
  }
  if (!context) {
    // Only allocate lazily when running in Electron or recovering a previously closed context;
    // ungestured browser tabs fall through to HTMLAudioElement without leaking suspended contexts.
    if (!wasClosed && !hasDesktopBridge()) return null;
    try {
      context = new AudioContext();
      onReplace(context);
    } catch {
      return null;
    }
  }
  if (context.state !== "running") {
    const resumed = await resumeAudioContextBounded(context, options?.resumeTimeoutMs);
    if (!resumed) return null;
  }
  if (!shouldPlay() || context.state !== "running") return null;
  return context;
}

export function recordNotificationSoundPlayed(
  url: string,
  durationSeconds: number,
  now = Date.now(),
): void {
  const durationMs =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.max(MIN_FALLBACK_SOUND_MS, Math.round(durationSeconds * 1000))
      : DEFAULT_FALLBACK_SOUND_MS;
  const until = now + durationMs;
  if (until > (fallbackPlayingUntil.get(url) ?? 0)) {
    fallbackPlayingUntil.set(url, until);
  }
}

/**
 * HTMLAudioElement fallback used when Web Audio is unavailable, suspended/blocked on Windows
 * or Web, or fails decode/playback. Coalesces rapid bursts per sound URL.
 */
export async function playFallbackNotificationAudio(
  url: string,
  shouldPlay: () => boolean,
  now = Date.now(),
): Promise<boolean> {
  if (!shouldPlay() || typeof Audio === "undefined") return false;
  const previousUntil = fallbackPlayingUntil.get(url) ?? 0;
  if (now < previousUntil) return false;
  const tentativeUntil = now + DEFAULT_FALLBACK_SOUND_MS;
  fallbackPlayingUntil.set(url, tentativeUntil);
  try {
    const element = new Audio(url);
    element.preload = "auto";
    await element.play();
    if (!shouldPlay()) {
      element.pause();
      if (fallbackPlayingUntil.get(url) === tentativeUntil) {
        if (previousUntil > 0) fallbackPlayingUntil.set(url, previousUntil);
        else fallbackPlayingUntil.delete(url);
      }
      return false;
    }
    const duration =
      Number.isFinite(element.duration) && element.duration > 0
        ? element.duration
        : DEFAULT_FALLBACK_SOUND_MS / 1000;
    recordNotificationSoundPlayed(url, duration, now);
    return true;
  } catch {
    if (fallbackPlayingUntil.get(url) === tentativeUntil) {
      if (previousUntil > 0) fallbackPlayingUntil.set(url, previousUntil);
      else fallbackPlayingUntil.delete(url);
    }
    return false;
  }
}
