// oxlint-disable effecttsgo/node-builtin-import -- Synchronous desktop close decisions and the renderer acknowledgement deadline.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as Electron from "electron";
import type { DesktopBridge } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { atomicWrite } from "./EchoHostRegistry.ts";

const Behavior = Schema.Literals(["ask", "background", "quit"]);
const Response = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("shown"), id: Schema.Int }),
  Schema.Struct({
    kind: Schema.Literal("answer"),
    id: Schema.Int,
    choice: Schema.Int,
    remember: Schema.Boolean,
  }),
]);
export type CloseBehavior = typeof Behavior.Type;
type WindowEvent = Parameters<
  Parameters<NonNullable<DesktopBridge["echoWindow"]>["onEvent"]>[0]
>[0];
type Prompt = Omit<Extract<WindowEvent, { kind: "dialog" }>, "kind" | "id">;

class WindowPreferenceError extends Schema.TaggedError<WindowPreferenceError>()(
  "WindowPreferenceError",
  { message: Schema.String },
) {}
const preferenceError = () =>
  new WindowPreferenceError({
    message: "Echo could not save the window preference on this device.",
  });
const decodePreference = Schema.decodeUnknownSync(Schema.Struct({ onClose: Behavior }));

const pathFor = (dir: string) => NodePath.join(dir, "echo-window.json");
export function readCloseBehavior(dir: string): CloseBehavior {
  try {
    const value: unknown = JSON.parse(NodeFS.readFileSync(pathFor(dir), "utf8"));
    return decodePreference(value).onClose;
  } catch {
    // A damaged or missing preference must never silently quit the host.
    return "ask";
  }
}
export function saveCloseBehavior(dir: string, value: CloseBehavior) {
  atomicWrite(pathFor(dir), JSON.stringify({ onClose: value }) + "\n");
}

export function sendWindowEvent(window: Electron.BrowserWindow, event: WindowEvent) {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
  try {
    window.webContents.send("echo:window-event", event);
    return true;
  } catch {
    return false;
  }
}

// Only the trusted main frame can respond, and only to its own outstanding
// request. A stale response must never accept a later Quit or Restart.
type Pending = {
  id: number;
  cancel: () => void;
  answer: (response: typeof Response.Type) => boolean;
  closeWindow: boolean;
};
const pending = new Map<number, Pending>();
let nextId = 0;

export function respondToWindowPrompt(senderId: number, response: typeof Response.Type) {
  return pending.get(senderId)?.answer(response) ?? false;
}

export function requestWindowPrompt(
  window: Electron.BrowserWindow,
  prompt: Prompt,
  signal: AbortSignal,
  remember?: (behavior: CloseBehavior) => void,
): Promise<number | null> {
  const { cancelId } = prompt;
  if (signal.aborted || window.isDestroyed()) return Promise.resolve(cancelId);
  const contents = window.webContents;
  if (contents.isDestroyed() || contents.isCrashed()) return Promise.resolve(null);
  const senderId = contents.id;
  const previous = pending.get(senderId);
  if (previous?.closeWindow) return Promise.resolve(cancelId);
  previous?.cancel();
  const id = ++nextId;
  return new Promise((resolve) => {
    let shown = false;
    const finish = (choice: number | null) => {
      if (pending.get(senderId)?.id !== id) return;
      pending.delete(senderId);
      deadline.removeEventListener("abort", unavailable);
      signal.removeEventListener("abort", cancel);
      contents.removeListener("destroyed", cancel);
      contents.removeListener("render-process-gone", cancel);
      contents.removeListener("did-start-loading", cancel);
      sendWindowEvent(window, { kind: "dismiss", id });
      resolve(choice);
    };
    const cancel = () => finish(cancelId);
    // Fall back to an OS dialog only for an unavailable or custom frontend.
    // Once mounted, the user has as long as they need to decide.
    const deadline = AbortSignal.timeout(2500);
    const unavailable = () => finish(null);
    deadline.addEventListener("abort", unavailable, { once: true });
    pending.set(senderId, {
      id,
      closeWindow: prompt.closeWindow,
      cancel,
      answer(response) {
        if (response.id !== id) return false;
        if (response.kind === "shown") {
          shown = true;
          deadline.removeEventListener("abort", unavailable);
          return true;
        }
        const { choice } = response;
        if (!shown || choice < 0 || choice >= prompt.buttons.length) return false;
        if (prompt.closeWindow && response.remember && choice !== cancelId)
          remember?.(choice === 0 ? "background" : "quit");
        finish(choice);
        return true;
      },
    });
    contents.once("destroyed", cancel);
    contents.once("render-process-gone", cancel);
    contents.once("did-start-loading", cancel);
    signal.addEventListener("abort", cancel, { once: true });
    if (!sendWindowEvent(window, { kind: "dialog", id, ...prompt })) finish(null);
  });
}

export const registerWindowIpc = Effect.gen(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const windows = yield* ElectronWindow.ElectronWindow;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: "echo:window-response",
      payload: Response,
      result: Schema.Boolean,
      handler: (response, event) =>
        Effect.try({
          try: () => event !== undefined && respondToWindowPrompt(event.sender.id, response),
          catch: preferenceError,
        }),
    }),
  );
  if (env.platform === "darwin") return;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: "echo:get-close-behavior",
      payload: Schema.Undefined,
      result: Behavior,
      handler: () => Effect.sync(() => readCloseBehavior(env.stateDir)),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: "echo:set-close-behavior",
      payload: Behavior,
      result: Schema.Void,
      handler: Effect.fn("echo.window.setCloseBehavior")(function* (behavior) {
        yield* Effect.try({
          try: () => saveCloseBehavior(env.stateDir, behavior),
          catch: preferenceError,
        });
        const main = yield* windows.main;
        if (Option.isSome(main)) sendWindowEvent(main.value, { kind: "preference", behavior });
      }),
    }),
  );
});
