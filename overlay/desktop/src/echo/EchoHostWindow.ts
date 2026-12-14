import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { readRegistry, type Registry } from "./EchoHostRegistry.ts";

export function activeServices(registry: Registry | null) {
  const count = registry?.hosts.filter((host) => host.running).length ?? 0;
  const hosts = count === 1 ? "one workspace" : count > 1 ? count + " workspaces" : null;
  return [hosts, registry?.workerEnabled ? "local execution" : null].filter(Boolean).join(" and ");
}

// Keep the app and its native supervisor alive together. A tray never takes
// ownership of a child process. Full Quit still follows T3's normal shutdown.
function showTray(window: Electron.BrowserWindow, iconPath: string | undefined) {
  if (!iconPath) return null;
  let tray: Electron.Tray | undefined;
  try {
    const icon = Electron.nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) return null;
    const open = () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    };
    tray = new Electron.Tray(icon.resize({ width: 32, height: 32 }));
    tray.setToolTip("Echo is running in the background");
    tray.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: "Open Echo", click: open },
        { type: "separator" },
        { label: "Quit Echo and stop local services", click: () => Electron.app.quit() },
      ]),
    );
    tray.on("click", open);
    return tray;
  } catch {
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
) {
  let pending: AbortController | undefined;
  let tray: ReturnType<typeof makeTray> = null;
  let ending = false;
  const clearTray = () => {
    tray?.destroy();
    tray = null;
  };
  const shutdown = () => {
    ending = true;
    pending?.abort();
    clearTray();
  };
  const choose = async (summary: string) => {
    pending = new AbortController();
    try {
      const response = await prompt(summary, pending.signal);
      if (ending || window.isDestroyed()) return;
      if (response === 1) return quit();
      if (response !== 0 || !active()) return;
      tray = makeTray();
      // A missing icon or unsupported tray must never strand a hidden app.
      if (tray) window.hide();
      else window.minimize();
    } catch {
      clearTray();
    } finally {
      pending = undefined;
    }
  };
  const onClose = (event: Electron.Event) => {
    if (ending || event.defaultPrevented) return;
    const summary = active();
    if (!summary) return;
    event.preventDefault();
    if (!pending && !tray) void choose(summary);
  };
  window.on("close", onClose);
  window.on("show", clearTray);
  window.once("query-session-end", shutdown);
  window.once("closed", shutdown);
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
  const attach = (window: Electron.BrowserWindow) => {
    guardHostWindow(
      window,
      () => {
        if (runSync(Ref.get(state.quitting))) return "";
        const main = runSync(windows.main);
        if (Option.isNone(main) || main.value !== window) return "";
        return activeServices(readRegistry(environment.stateDir));
      },
      async (summary, signal) => {
        const answer = await Electron.dialog.showMessageBox(window, {
          type: "question",
          message: "Keep Echo running in the background?",
          detail: "Quitting stops " + summary + " on this computer. Other devices may lose access.",
          buttons: ["Keep running", "Quit Echo", "Cancel"],
          defaultId: 0,
          cancelId: 2,
          signal,
        });
        return answer.response;
      },
      () => showTray(window, icon),
      () => Electron.app.quit(),
    );
  };
  for (const window of Electron.BrowserWindow.getAllWindows()) attach(window);
  const onCreated = (_event: Electron.Event, window: Electron.BrowserWindow) => attach(window);
  Electron.app.on("browser-window-created", onCreated);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Electron.app.removeListener("browser-window-created", onCreated);
    }),
  );
});
