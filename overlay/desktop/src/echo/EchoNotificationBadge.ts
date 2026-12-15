import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { SET_NOTIFICATION_BADGE_CHANNEL } from "../ipc/channels.ts";

/** A 16x16 red dot for Windows when the renderer cannot supply a count image. */
export const FALLBACK_WINDOWS_BADGE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAbElEQVR42mN46uHLQAnGJij31MO386mH7+WnHr6/oPgyVEyOkAEpUA3/ceBfUDVYDUjBoxEdp6AbIEfAZmwukUM2oJMEzTDciWzAZTIMuIxswC8yDPhFVQMo9gLFgUhxNFKckKiSlKmSmUjGAHnpFDNgnDlLAAAAAElFTkSuQmCC";

const PNG_PREFIX = "data:image/png;base64,";
const PNG_HEADER = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

// Bound the decoded bitmap as well as the IPC payload before passing it to Electron.
// The notification renderer uses a 64x64 canvas.
function isBadgePng(value: string) {
  if (value.length > 16_384 || !value.startsWith(PNG_PREFIX)) return false;
  const encoded = value.slice(PNG_PREFIX.length);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 33 || bytes.toString("base64") !== encoded) return false;
  if (!bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) return false;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && width <= 64 && height > 0 && height <= 64;
}

const NotificationBadge = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  image: Schema.NullOr(Schema.String.check(Schema.makeFilter(isBadgePng))),
});

export type DesktopNotificationBadgeState = typeof NotificationBadge.Type;

interface BadgeHost {
  getAllWindows(): readonly Electron.BrowserWindow[];
  getFocusedWindow(): Electron.BrowserWindow | null;
  setBadgeCount(count: number): void;
  createFromDataURL(url: string): Electron.NativeImage;
}

const desktopBadges: BadgeHost = {
  getAllWindows: () => Electron.BrowserWindow.getAllWindows(),
  getFocusedWindow: () => Electron.BrowserWindow.getFocusedWindow(),
  setBadgeCount: (count) => Electron.app.setBadgeCount(count),
  createFromDataURL: (url) => Electron.nativeImage.createFromDataURL(url),
};

const EMPTY_BADGE: DesktopNotificationBadgeState = { count: 0, image: null };
const badgeListeners = new Set<(state: DesktopNotificationBadgeState) => void>();
let currentBadge: DesktopNotificationBadgeState = EMPTY_BADGE;

function publishBadgeState(next: DesktopNotificationBadgeState): void {
  if (currentBadge.count === next.count && currentBadge.image === next.image) return;
  currentBadge = next;
  for (const listener of badgeListeners) {
    try {
      listener(currentBadge);
    } catch {
      // A tray listener error must never break OS badge updates.
    }
  }
}

export function getNotificationBadgeState(): DesktopNotificationBadgeState {
  return currentBadge;
}

export function subscribeNotificationBadge(
  listener: (state: DesktopNotificationBadgeState) => void,
): () => void {
  badgeListeners.add(listener);
  return () => {
    badgeListeners.delete(listener);
  };
}

export function notificationBadgeDescription(count: number): string {
  if (count <= 0) return "";
  return `${count} ${count === 1 ? "unread notification" : "unread notifications"}`;
}

export function trayTooltipForBadge(count: number): string {
  return count > 0
    ? `Echo: ${notificationBadgeDescription(count)}`
    : "Echo is running in the background";
}

/**
 * Composites a crisp red indicator dot onto the bottom-right corner of a 32x32 BGRA tray bitmap.
 * Falls back to the base icon if the native image cannot be converted.
 */
export function composeBadgedTrayIcon(
  baseIcon: Electron.NativeImage,
  createFromBitmap: (buffer: Buffer, size: Electron.Size) => Electron.NativeImage,
): Electron.NativeImage {
  try {
    if (baseIcon.isEmpty()) return baseIcon;
    const { width, height } = baseIcon.getSize();
    if (width < 12 || height < 12) return baseIcon;
    const raw = baseIcon.toBitmap();
    if (raw.length !== width * height * 4) return baseIcon;
    const buffer = Buffer.from(raw);
    const radius = Math.max(4, Math.round(Math.min(width, height) * 0.22));
    const border = 1.25;
    const cx = width - radius - 1;
    const cy = height - radius - 1;

    for (let y = Math.max(0, Math.floor(cy - radius - border - 1)); y < height; y += 1) {
      for (let x = Math.max(0, Math.floor(cx - radius - border - 1)); x < width; x += 1) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (dist > radius + border + 0.5) continue;
        const idx = (y * width + x) * 4;
        const innerAlpha =
          dist <= radius - 0.5 ? 1 : dist >= radius + 0.5 ? 0 : radius + 0.5 - dist;
        const outerAlpha =
          dist <= radius + border - 0.5
            ? 1
            : dist >= radius + border + 0.5
              ? 0
              : radius + border + 0.5 - dist;
        // Electron NativeImage bitmaps use BGRA byte order on Windows and Linux.
        const fgB = Math.round(0x4d * innerAlpha + 0x12 * (1 - innerAlpha));
        const fgG = Math.round(0x48 * innerAlpha + 0x12 * (1 - innerAlpha));
        const fgR = Math.round(0xe5 * innerAlpha + 0x12 * (1 - innerAlpha));
        const inv = 1 - outerAlpha;
        buffer[idx] = Math.round(fgB * outerAlpha + (buffer[idx] ?? 0) * inv);
        buffer[idx + 1] = Math.round(fgG * outerAlpha + (buffer[idx + 1] ?? 0) * inv);
        buffer[idx + 2] = Math.round(fgR * outerAlpha + (buffer[idx + 2] ?? 0) * inv);
        buffer[idx + 3] = Math.round(255 * outerAlpha + (buffer[idx + 3] ?? 0) * inv);
      }
    }
    const composed = createFromBitmap(buffer, { width, height });
    return composed.isEmpty() ? baseIcon : composed;
  } catch {
    return baseIcon;
  }
}

function resolveWindowsOverlayImage(
  host: BadgeHost,
  state: DesktopNotificationBadgeState,
): Electron.NativeImage | null {
  if (state.count <= 0) return null;
  for (const url of [state.image, FALLBACK_WINDOWS_BADGE_DATA_URL]) {
    if (!url) continue;
    try {
      const icon = host.createFromDataURL(url);
      if (!icon.isEmpty()) return icon;
    } catch {
      // Some image decoders throw instead of returning an empty native image.
    }
  }
  return null;
}

function hasFocusedWindow(host: BadgeHost): boolean {
  const window = host.getFocusedWindow();
  return !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

function forEachLiveWindow(
  windows: readonly Electron.BrowserWindow[],
  update: (window: Electron.BrowserWindow) => void,
): void {
  for (const window of windows) {
    try {
      if (!window.isDestroyed()) update(window);
    } catch {
      // A closing window may lose its taskbar handle or web contents before the others.
    }
  }
}

function applyNotificationBadge(
  host: BadgeHost,
  platform: NodeJS.Platform,
  badge: DesktopNotificationBadgeState,
  windows?: readonly Electron.BrowserWindow[],
): void {
  try {
    if (platform === "win32") {
      const overlay = resolveWindowsOverlayImage(host, badge);
      const description = notificationBadgeDescription(badge.count);
      forEachLiveWindow(windows ?? host.getAllWindows(), (window) => {
        window.setOverlayIcon(overlay, description);
      });
    } else if (platform === "darwin" || platform === "linux") {
      host.setBadgeCount(badge.count);
    }
  } catch (error) {
    Effect.runSync(Effect.logWarning("Could not update notification badge", error));
  }
}

export const installNotificationBadge = Effect.fn("desktop.ipc.installNotificationBadge")(
  function* (host: BadgeHost = desktopBadges) {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const platform = yield* HostProcess.Platform;
    const windowCleanups = new Map<Electron.BrowserWindow, () => void>();
    const attachWindow = (window: Electron.BrowserWindow) => {
      if (window.isDestroyed() || windowCleanups.has(window)) return;
      const onReveal = () => {
        if (currentBadge.count > 0 && !hasFocusedWindow(host)) {
          applyNotificationBadge(host, platform, currentBadge, [window]);
        }
      };
      const detach = () => {
        windowCleanups.delete(window);
        window.removeListener("show", onReveal);
        window.removeListener("restore", onReveal);
        window.removeListener("closed", detach);
      };
      window.on("show", onReveal);
      window.on("restore", onReveal);
      window.once("closed", detach);
      windowCleanups.set(window, detach);
      onReveal();
    };

    const clear = () => {
      publishBadgeState(EMPTY_BADGE);
      applyNotificationBadge(host, platform, EMPTY_BADGE);
      forEachLiveWindow(host.getAllWindows(), (window) => {
        window.webContents.send(SET_NOTIFICATION_BADGE_CHANNEL);
      });
    };

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const detach of windowCleanups.values()) detach();
        clear();
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_NOTIFICATION_BADGE_CHANNEL,
        payload: NotificationBadge,
        result: Schema.Void,
        handler: (badge) =>
          Effect.sync(() => {
            if (badge.count > 0 && hasFocusedWindow(host)) {
              clear();
            } else {
              const next = badge.count > 0 ? badge : EMPTY_BADGE;
              publishBadgeState(next);
              applyNotificationBadge(host, platform, next);
            }
          }),
      }),
    );
    yield* app.on("browser-window-focus", clear);
    if (platform === "win32") {
      for (const window of host.getAllWindows()) attachWindow(window);
      yield* app.on(
        "browser-window-created",
        (_event: Electron.Event, window: Electron.BrowserWindow) => {
          attachWindow(window);
        },
      );
    }
    yield* app.on("before-quit", clear);
  },
);
