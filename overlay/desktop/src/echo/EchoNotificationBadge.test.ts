import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { showTray } from "./EchoHostWindow.ts";
import {
  composeBadgedTrayIcon,
  FALLBACK_WINDOWS_BADGE_DATA_URL,
  getNotificationBadgeState,
  installNotificationBadge,
  notificationBadgeDescription,
  subscribeNotificationBadge,
  trayTooltipForBadge,
  type DesktopNotificationBadgeState,
} from "./EchoNotificationBadge.ts";

const sampleBadge = {
  count: 2,
  image:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};

function createWindow() {
  return Object.assign(new NodeEvents.EventEmitter(), {
    setOverlayIcon: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  });
}

function makeBadgeHost() {
  const windows = [createWindow()];
  return {
    windows,
    getAllWindows: () => windows as unknown as Electron.BrowserWindow[],
    getFocusedWindow: vi.fn().mockReturnValue(null),
    setBadgeCount: vi.fn(),
    createFromDataURL: vi.fn().mockImplementation((url: string) => ({
      url,
      isEmpty: () => false,
    })),
    listeners: new Map<string, (...args: readonly unknown[]) => void>(),
  };
}

function makeTrayHost() {
  const bitmap = Buffer.alloc(32 * 32 * 4);
  const baseIcon = {
    isEmpty: () => false,
    getSize: () => ({ width: 32, height: 32 }),
    toBitmap: () => bitmap,
  } as unknown as Electron.NativeImage;
  const tray = {
    setToolTip: vi.fn(),
    setImage: vi.fn(),
    destroy: vi.fn(),
    isDestroyed: () => false,
  };
  return {
    bitmap,
    baseIcon,
    tray,
    loadIcon: () => baseIcon,
    createTray: vi.fn(
      (
        _icon: Electron.NativeImage,
        _open: () => void,
        _navigate: (target: "workspaces" | "settings") => void,
      ) => tray,
    ),
    createFromBitmap: vi.fn().mockImplementation((buffer: Buffer, size: Electron.Size) => ({
      buffer,
      size,
      isEmpty: () => false,
    })),
  };
}

function makeIpcLayer(
  handlers: Map<string, DesktopIpc.DesktopIpcHandleListener>,
  listeners: ReturnType<typeof makeBadgeHost>["listeners"],
) {
  return Layer.merge(
    Layer.succeed(ElectronApp.ElectronApp, {
      ...ElectronApp.make,
      on: (event, listener) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            listeners.set(event, listener as unknown as (...args: readonly unknown[]) => void);
          }),
          () =>
            Effect.sync(() => {
              listeners.delete(event);
            }),
        ),
    } satisfies ElectronApp.ElectronApp["Service"]),
    DesktopIpc.layerTest({
      handle: (channel, handler) => {
        handlers.set(channel, handler);
      },
      removeHandler: (channel) => {
        handlers.delete(channel);
      },
      on: vi.fn(),
      removeAllListeners: vi.fn(),
    }),
  );
}

describe("EchoNotificationBadge", () => {
  it.effect("validates IPC and clears on focus, quit, and scope disposal on Linux/macOS", () =>
    Effect.gen(function* () {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const native = makeBadgeHost();
      const observed: DesktopNotificationBadgeState[] = [];
      const unsubscribe = subscribeNotificationBadge((state) => observed.push(state));
      try {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* installNotificationBadge(native);
            const handler = handlers.get("desktop:set-notification-badge")!;
            const event = { sender: { id: 1 } };
            const tooWide = Buffer.from(sampleBadge.image.split(",")[1]!, "base64");
            tooWide.writeUInt32BE(65, 16);

            for (const invalid of [
              { ...sampleBadge, count: -1 },
              { ...sampleBadge, count: 0.5 },
              { ...sampleBadge, count: Number.POSITIVE_INFINITY },
              { ...sampleBadge, count: 2_147_483_648 },
              { ...sampleBadge, image: "data:image/png;base64,aGVsbG8=" },
              { ...sampleBadge, image: `data:image/png;base64,${tooWide.toString("base64")}` },
              { ...sampleBadge, image: "https://example.com/icon.png" },
              { ...sampleBadge, image: `data:image/png;base64,${"a".repeat(16_384)}` },
            ]) {
              yield* Effect.promise(() => expect(handler(event, invalid)).rejects.toBeDefined());
            }
            expect(native.setBadgeCount).not.toHaveBeenCalled();

            yield* Effect.promise(() => Promise.resolve(handler(event, sampleBadge)));
            expect(native.setBadgeCount).toHaveBeenLastCalledWith(2);
            expect(getNotificationBadgeState()).toEqual(sampleBadge);

            native.listeners.get("browser-window-focus")!();
            expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
            expect(getNotificationBadgeState()).toEqual({ count: 0, image: null });
            expect(native.windows[0]!.webContents.send).toHaveBeenCalledWith(
              "desktop:set-notification-badge",
            );

            native.getFocusedWindow.mockReturnValue(native.windows[0]!);
            yield* Effect.promise(() => Promise.resolve(handler(event, sampleBadge)));
            expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
            expect(native.windows[0]!.webContents.send).toHaveBeenCalledTimes(2);

            yield* Effect.promise(() => Promise.resolve(handler(event, { count: 0, image: null })));
            expect(native.windows[0]!.webContents.send).toHaveBeenCalledTimes(2);

            native.getFocusedWindow.mockReturnValue(null);
            yield* Effect.promise(() => Promise.resolve(handler(event, sampleBadge)));
            native.listeners.get("before-quit")!();
            expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
          }),
        ).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provide(makeIpcLayer(handlers, native.listeners)),
        );
      } finally {
        unsubscribe();
      }
      expect(observed.map((entry) => entry.count)).toEqual([2, 0, 2, 0]);
      expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
      expect(native.listeners.size).toBe(0);
      expect(handlers.size).toBe(0);
    }),
  );

  it.effect(
    "uses fallback PNG on Windows when image is missing/empty and reapplies on show, restore, and window creation",
    () =>
      Effect.gen(function* () {
        const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
        const native = makeBadgeHost();
        const mainWindow = native.windows[0]!;
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* installNotificationBadge(native);
            const handler = handlers.get("desktop:set-notification-badge")!;
            const event = { sender: { id: 1 } };

            // Null image still applies a visible fallback overlay icon on Windows.
            yield* Effect.promise(() => Promise.resolve(handler(event, { count: 1, image: null })));
            expect(native.createFromDataURL).toHaveBeenLastCalledWith(
              FALLBACK_WINDOWS_BADGE_DATA_URL,
            );
            expect(mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(
              expect.objectContaining({ url: FALLBACK_WINDOWS_BADGE_DATA_URL }),
              "1 unread notification",
            );

            // Empty decoded image from renderer also falls back cleanly.
            native.createFromDataURL.mockImplementation((url: string) => ({
              url,
              isEmpty: () => url !== FALLBACK_WINDOWS_BADGE_DATA_URL,
            }));
            yield* Effect.promise(() => Promise.resolve(handler(event, sampleBadge)));
            expect(mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(
              expect.objectContaining({ url: FALLBACK_WINDOWS_BADGE_DATA_URL }),
              "2 unread notifications",
            );

            mainWindow.setOverlayIcon.mockClear();
            native.createFromDataURL.mockImplementationOnce(() => {
              throw new Error("Image decode failed");
            });
            yield* Effect.promise(() => Promise.resolve(handler(event, sampleBadge)));
            expect(mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(
              expect.objectContaining({ url: FALLBACK_WINDOWS_BADGE_DATA_URL }),
              "2 unread notifications",
            );

            // Re-showing or restoring an unfocused window (e.g. from Windows tray) re-applies the overlay.
            mainWindow.setOverlayIcon.mockClear();
            mainWindow.emit("show");
            expect(mainWindow.setOverlayIcon).toHaveBeenCalledTimes(1);
            mainWindow.emit("restore");
            expect(mainWindow.setOverlayIcon).toHaveBeenCalledTimes(2);

            // Newly created unfocused windows immediately receive the active badge.
            const secondWindow = createWindow();
            native.windows.push(secondWindow);
            native.listeners.get("browser-window-created")!({}, secondWindow);
            expect(secondWindow.setOverlayIcon).toHaveBeenCalledWith(
              expect.objectContaining({ url: FALLBACK_WINDOWS_BADGE_DATA_URL }),
              "2 unread notifications",
            );

            // Focused windows never re-apply stale badges on show/restore.
            native.getFocusedWindow.mockReturnValue(mainWindow);
            mainWindow.setOverlayIcon.mockClear();
            mainWindow.emit("show");
            expect(mainWindow.setOverlayIcon).not.toHaveBeenCalled();

            // Clearing resets all windows to null overlay.
            native.getFocusedWindow.mockReturnValue(null);
            yield* Effect.promise(() => Promise.resolve(handler(event, { count: 0, image: null })));
            expect(mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(null, "");
            expect(secondWindow.setOverlayIcon).toHaveBeenLastCalledWith(null, "");
            secondWindow.emit("closed");
            expect(secondWindow.listenerCount("show")).toBe(0);
            expect(secondWindow.listenerCount("restore")).toBe(0);
          }),
        ).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provide(makeIpcLayer(handlers, native.listeners)),
        );
        expect(mainWindow.listenerCount("show")).toBe(0);
        expect(mainWindow.listenerCount("restore")).toBe(0);
        expect(native.listeners.size).toBe(0);
      }),
  );

  it.effect("keeps the Windows tray current until the hidden host regains focus", () =>
    Effect.gen(function* () {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const native = makeBadgeHost();
      const trayHost = makeTrayHost();
      const { setImage, setToolTip, destroy } = trayHost.tray;
      const host = native.windows[0]!;
      const closing = createWindow();
      native.windows.unshift(closing);
      host.isVisible.mockReturnValue(false);
      host.isMinimized.mockReturnValue(true);
      native.getFocusedWindow.mockReturnValue(host);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* installNotificationBadge(native);
          const handler = handlers.get("desktop:set-notification-badge")!;
          const update = (count: number) =>
            Effect.promise(() =>
              Promise.resolve(handler({ sender: { id: 1 } }, { ...sampleBadge, count })),
            );
          yield* update(2);
          expect(host.setOverlayIcon).toHaveBeenLastCalledWith(
            expect.objectContaining({ url: sampleBadge.image }),
            "2 unread notifications",
          );
          const navigate = vi.fn();
          const tray = showTray(host, "echo.ico", trayHost, navigate);
          if (!tray) throw new Error("Missing Echo tray");
          try {
            expect(setToolTip).toHaveBeenLastCalledWith("Echo: 2 unread notifications");
            expect(setImage).toHaveBeenLastCalledWith(
              expect.objectContaining({ size: { width: 32, height: 32 } }),
            );
            yield* update(3);
            expect(setToolTip).toHaveBeenLastCalledWith("Echo: 3 unread notifications");
            expect(setImage).toHaveBeenCalledTimes(1);
            yield* update(0);
            expect(setImage).toHaveBeenLastCalledWith(trayHost.baseIcon);
            yield* update(1);
            expect(trayHost.createFromBitmap).toHaveBeenCalledTimes(1);

            host.show.mockImplementation(() => host.emit("show"));
            const [, open, goTo] = trayHost.createTray.mock.calls[0]!;
            open();
            expect(host.restore).toHaveBeenCalledOnce();
            expect(host.show).toHaveBeenCalledOnce();
            expect(host.focus).toHaveBeenCalledOnce();
            expect(destroy).not.toHaveBeenCalled();
            goTo("workspaces");
            goTo("settings");
            expect(navigate.mock.calls).toEqual([["workspaces"], ["settings"]]);
            expect(host.focus).toHaveBeenCalledTimes(3);

            host.isVisible.mockReturnValue(true);
            host.isMinimized.mockReturnValue(false);
            closing.setOverlayIcon.mockImplementationOnce(() => {
              throw new Error("No taskbar handle");
            });
            closing.webContents.send.mockImplementationOnce(() => {
              throw new Error("Renderer closed");
            });
            native.listeners.get("browser-window-focus")!({}, host);
            expect(host.setOverlayIcon).toHaveBeenLastCalledWith(null, "");
            expect(host.webContents.send).toHaveBeenCalledWith("desktop:set-notification-badge");
            expect(getNotificationBadgeState().count).toBe(0);
            expect(setToolTip).toHaveBeenLastCalledWith("Echo");
          } finally {
            tray.destroy();
          }
        }),
      ).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide(makeIpcLayer(handlers, native.listeners)),
      );
      expect(destroy).toHaveBeenCalledOnce();
    }),
  );

  it("formats accessible badge descriptions, tray tooltips, and composites tray badge dots", () => {
    expect(notificationBadgeDescription(0)).toBe("");
    expect(notificationBadgeDescription(1)).toBe("1 unread notification");
    expect(notificationBadgeDescription(5)).toBe("5 unread notifications");
    expect(trayTooltipForBadge(0)).toBe("Echo");
    expect(trayTooltipForBadge(1)).toBe("Echo: 1 unread notification");
    expect(trayTooltipForBadge(3)).toBe("Echo: 3 unread notifications");

    const { bitmap, baseIcon, createFromBitmap } = makeTrayHost();
    const badged = composeBadgedTrayIcon(baseIcon, createFromBitmap) as unknown as {
      readonly buffer: Buffer;
      readonly size: { width: number; height: number };
    };
    expect(badged.size).toEqual({ width: 32, height: 32 });
    // Center of bottom-right indicator dot has solid red #e5484d in BGRA order.
    const dotCenterIdx = (24 * 32 + 24) * 4;
    expect(badged.buffer[dotCenterIdx]).toBe(0x4d);
    expect(badged.buffer[dotCenterIdx + 1]).toBe(0x48);
    expect(badged.buffer[dotCenterIdx + 2]).toBe(0xe5);
    expect(badged.buffer[dotCenterIdx + 3]).toBe(255);
    expect(bitmap[dotCenterIdx + 3]).toBe(0);
    // Top-left corner stays untouched.
    expect(badged.buffer[3]).toBe(0);
  });
});
