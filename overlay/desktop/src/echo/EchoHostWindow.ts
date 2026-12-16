import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { readRegistry, type Registry } from "./EchoHostRegistry.ts";
import {
  readCloseBehavior,
  requestWindowPrompt,
  saveCloseBehavior,
  sendWindowEvent,
  type CloseBehavior,
} from "./EchoWindowPrompts.ts";
import {
  composeBadgedTrayIcon,
  getNotificationBadgeState,
  subscribeNotificationBadge,
  trayTooltipForBadge,
  type DesktopNotificationBadgeState,
} from "./EchoNotificationBadge.ts";

export function activeServices(registry: Registry | null) {
  const count = registry?.hosts.filter((host) => host.running).length ?? 0;
  const hosts = count === 1 ? "one workspace" : count > 1 ? count + " workspaces" : null;
  return [hosts, registry?.workerEnabled ? "local execution" : null].filter(Boolean).join(" and ");
}

type HostTray = Pick<Electron.Tray, "isDestroyed" | "setToolTip" | "setImage" | "destroy">;

interface TrayHost {
  loadIcon(path: string): Electron.NativeImage;
  createFromBitmap(buffer: Buffer, size: Electron.Size): Electron.NativeImage;
  createTray(
    icon: Electron.NativeImage,
    open: () => void,
    navigate: (target: "workspaces" | "settings") => void,
  ): HostTray;
}

const desktopTray: TrayHost = {
  loadIcon: (path) => Electron.nativeImage.createFromPath(path).resize({ width: 32, height: 32 }),
  createFromBitmap: (buffer, size) => Electron.nativeImage.createFromBitmap(buffer, size),
  createTray(icon, open, navigate) {
    const menu = Electron.Menu.buildFromTemplate([
      { label: "Open Echo", click: open },
      { type: "separator" },
      { label: "Workspaces…", click: () => navigate("workspaces") },
      { label: "Settings…", click: () => navigate("settings") },
      { type: "separator" },
      { label: "Quit Echo and stop local services", click: () => Electron.app.quit() },
    ]);
    const tray = new Electron.Tray(icon);
    try {
      tray.setContextMenu(menu);
      tray.on("click", open);
      return tray;
    } catch (error) {
      tray.destroy();
      throw error;
    }
  },
};

// Keep the app and its native supervisor alive together. A tray never takes
// ownership of a child process. Full Quit still follows T3's normal shutdown.
export function showTray(
  window: Pick<
    Electron.BrowserWindow,
    "isDestroyed" | "isMinimized" | "restore" | "show" | "focus"
  >,
  iconPath: string | undefined,
  host: TrayHost = desktopTray,
  navigate: (target: "workspaces" | "settings") => void = () => {},
) {
  if (!iconPath) return null;
  let tray: HostTray | undefined;
  let unsubscribeBadge: (() => void) | undefined;
  try {
    const baseIcon = host.loadIcon(iconPath);
    if (baseIcon.isEmpty()) return null;
    let badgedIcon: Electron.NativeImage | null = null;
    let hasBadge = false;
    const open = () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    };
    tray = host.createTray(baseIcon, open, (target) => {
      if (window.isDestroyed()) return;
      open();
      navigate(target);
    });
    const syncBadge = (badge: DesktopNotificationBadgeState) => {
      if (!tray || tray.isDestroyed()) return;
      tray.setToolTip(trayTooltipForBadge(badge.count));
      const unread = badge.count > 0;
      if (unread === hasBadge) return;
      if (unread) {
        badgedIcon ??= composeBadgedTrayIcon(baseIcon, host.createFromBitmap);
        tray.setImage(badgedIcon);
      } else {
        tray.setImage(baseIcon);
      }
      hasBadge = unread;
    };
    syncBadge(getNotificationBadgeState());
    unsubscribeBadge = subscribeNotificationBadge(syncBadge);
    return {
      destroy: () => {
        unsubscribeBadge?.();
        unsubscribeBadge = undefined;
        tray?.destroy();
        tray = undefined;
      },
    };
  } catch {
    unsubscribeBadge?.();
    tray?.destroy();
    return null;
  }
}

export function guardHostWindow(
  window: Electron.BrowserWindow,
  active: () => string,
  prompt: (summary: string, signal: AbortSignal) => Promise<number>,
  makeTray: () => Pick<Electron.Tray, "destroy"> | null,
  quit: () => void,
  behavior: () => CloseBehavior = () => "ask",
  isMain: () => boolean = () => true,
) {
  let pending: AbortController | undefined;
  let tray: ReturnType<typeof makeTray> = null;
  let ending = false;
  const ensureTray = () => {
    if (!ending && !window.isDestroyed() && isMain()) tray ??= makeTray();
  };
  const background = () => {
    ensureTray();
    // A missing icon or unsupported tray must never strand a hidden app.
    if (tray) window.hide();
    else window.minimize();
  };
  const cancel = () => pending?.abort();
  const shutdown = () => {
    ending = true;
    pending?.abort();
    window.removeListener("close", onClose);
    window.removeListener("show", ensureTray);
    window.removeListener("query-session-end", cancel);
    window.removeListener("session-end", shutdown);
    window.removeListener("closed", shutdown);
    tray?.destroy();
    tray = null;
  };
  const choose = async (summary: string) => {
    const controller = new AbortController();
    pending = controller;
    try {
      const response = await prompt(summary, controller.signal);
      if (controller.signal.aborted || ending || window.isDestroyed() || !isMain()) return;
      if (response === 1) return quit();
      if (response !== 0) return;
      background();
    } catch {
      // If the renderer and native dialog both fail, leave the window open.
    } finally {
      pending = undefined;
    }
  };
  const onClose = (event: Electron.Event) => {
    if (ending || event.defaultPrevented || !isMain()) return;
    const preference = behavior();
    if (preference === "quit") {
      event.preventDefault();
      quit();
      return;
    }
    const summary = preference === "ask" ? active() : "";
    if (!summary && preference !== "background") return;
    event.preventDefault();
    if (pending) return;
    if (preference === "background") background();
    else void choose(summary);
  };
  window.on("close", onClose);
  window.on("show", ensureTray);
  if (window.isVisible()) ensureTray();
  window.on("query-session-end", cancel);
  window.once("session-end", shutdown);
  window.once("closed", shutdown);
  return shutdown;
}

export const registerHostWindows = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  // Service-only runtimes have no desktop assets or native window events.
  // Closing a macOS window already leaves its application and Dock item running.
  const assets = yield* Effect.serviceOption(DesktopAssets.DesktopAssets);
  if (environment.platform === "darwin" || Option.isNone(assets)) return;
  const windows = yield* ElectronWindow.ElectronWindow;
  const state = yield* DesktopState.DesktopState;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const icons = yield* assets.value.iconPaths;
  const icon = Option.getOrUndefined(Option.orElse(icons.png, () => icons.ico));
  const guards = new WeakMap<Electron.BrowserWindow, () => void>();
  const attach = (window: Electron.BrowserWindow) => {
    if (window.isDestroyed() || guards.has(window)) return;
    const dispose = guardHostWindow(
      window,
      () => activeServices(readRegistry(environment.stateDir)),
      async (summary, signal) => {
        const title = "Keep Echo running in the background?";
        const description =
          "You can reopen Echo from the system tray. Quitting stops " +
          summary +
          " on this computer and may disconnect other devices.";
        const buttons = ["Keep running", "Quit Echo", "Cancel"];
        const remember = (behavior: CloseBehavior) => {
          saveCloseBehavior(environment.stateDir, behavior);
          sendWindowEvent(window, { kind: "preference", behavior });
        };
        const result = await requestWindowPrompt(
          window,
          { title, description, buttons, cancelId: 2, closeWindow: true },
          signal,
          remember,
        );
        if (result !== null) return result;
        if (signal.aborted || window.isDestroyed()) return 2;
        const answer = await Electron.dialog.showMessageBox(window, {
          type: "question",
          message: title,
          detail: description,
          buttons,
          checkboxLabel: "Remember my choice",
          defaultId: 0,
          cancelId: 2,
          signal,
        });
        if (answer.checkboxChecked && answer.response !== 2 && !signal.aborted)
          remember(answer.response === 0 ? "background" : "quit");
        return answer.response;
      },
      () => showTray(window, icon, desktopTray, (kind) => sendWindowEvent(window, { kind })),
      () => Electron.app.quit(),
      () => readCloseBehavior(environment.stateDir),
      () => {
        const main = runSync(windows.main);
        return !runSync(Ref.get(state.quitting)) && Option.isSome(main) && main.value === window;
      },
    );
    guards.set(window, dispose);
  };
  for (const window of Electron.BrowserWindow.getAllWindows()) attach(window);
  const onCreated = (_event: Electron.Event, window: Electron.BrowserWindow) => attach(window);
  Electron.app.on("browser-window-created", onCreated);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Electron.app.removeListener("browser-window-created", onCreated);
      for (const window of Electron.BrowserWindow.getAllWindows()) guards.get(window)?.();
    }),
  );
});
