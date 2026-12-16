// oxlint-disable effecttsgo/node-builtin-import -- Test the synchronous desktop preference file in a disposable profile.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";
import {
  readCloseBehavior,
  saveCloseBehavior,
  requestWindowPrompt,
  respondToWindowPrompt,
} from "./EchoWindowPrompts.ts";

const prompt = {
  title: "Close",
  description: "Background",
  buttons: ["Keep running", "Quit Echo", "Cancel"],
  cancelId: 2,
  closeWindow: true,
};
function windowFixture() {
  const controller = new AbortController();
  const remember = vi.fn();
  const send = vi.fn();
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    id: 72,
    isDestroyed: () => false,
    isCrashed: (): boolean => false,
    send,
  });
  const window = {
    webContents: contents,
    isDestroyed: () => false,
  } as unknown as Electron.BrowserWindow;
  const start = (closeWindow = true) =>
    requestWindowPrompt(window, { ...prompt, closeWindow }, controller.signal, remember);
  return {
    controller,
    remember,
    contents,
    start,
    id: () => Number(send.mock.calls.at(-1)?.[1]?.id),
  };
}

it("persists only validated per-device behavior and recovers from damaged preferences", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-close-"));
  try {
    expect(readCloseBehavior(dir)).toBe("ask");
    for (const choice of ["background", "quit", "ask"] as const) {
      saveCloseBehavior(dir, choice);
      expect(readCloseBehavior(dir)).toBe(choice);
    }
    for (const corrupt of ['{"onClose":"exit"}', "{"]) {
      NodeFS.writeFileSync(NodePath.join(dir, "echo-window.json"), corrupt);
      expect(readCloseBehavior(dir)).toBe("ask");
    }
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

it("requires a mounted main-frame prompt, a matching window and an offered button", async () => {
  const f = windowFixture();
  const result = f.start();
  const id = f.id();
  const attempt = { kind: "answer", id, choice: 1, remember: true } as const;
  expect(respondToWindowPrompt(72, attempt)).toBe(false);
  expect(respondToWindowPrompt(72, { kind: "shown", id })).toBe(true);
  expect(respondToWindowPrompt(32, attempt)).toBe(false);
  expect(respondToWindowPrompt(72, { ...attempt, id: id - 1 })).toBe(false);
  expect(respondToWindowPrompt(72, { ...attempt, choice: 3 })).toBe(false);
  expect(await f.start(false)).toBe(2);
  expect(f.remember).not.toHaveBeenCalled();
  expect(respondToWindowPrompt(72, attempt)).toBe(true);
  expect(await result).toBe(1);
  expect(respondToWindowPrompt(72, attempt)).toBe(false);
  expect(f.remember).toHaveBeenCalledExactlyOnceWith("quit");
  expect(f.contents.eventNames()).toEqual([]);
});

it("leaves choices available if saving fails and never remembers Cancel", async () => {
  const f = windowFixture();
  const result = f.start();
  const id = f.id();
  respondToWindowPrompt(72, { kind: "shown", id });
  f.remember.mockImplementationOnce(() => {
    throw new Error("Cannot write");
  });
  expect(() =>
    respondToWindowPrompt(72, { kind: "answer", id, choice: 0, remember: true }),
  ).toThrow("Cannot write");
  expect(respondToWindowPrompt(72, { kind: "answer", id, choice: 2, remember: true })).toBe(true);
  expect(await result).toBe(2);
  expect(f.remember).toHaveBeenCalledExactlyOnceWith("background");
});

it("cancels a superseded update, navigation, renderer loss and shutdown without saving", async () => {
  for (const event of ["did-start-loading", "render-process-gone", "destroyed", "abort"]) {
    const f = windowFixture();
    const update = f.start(false);
    const old = f.id();
    const close = f.start();
    expect(await update).toBe(2);
    expect(respondToWindowPrompt(72, { kind: "shown", id: old })).toBe(false);
    if (event === "abort") f.controller.abort();
    else f.contents.emit(event);
    expect(await close).toBe(2);
    expect(f.remember).not.toHaveBeenCalled();
    expect(f.contents.eventNames()).toEqual([]);
  }
});

it("falls back only for an unresponsive or unavailable renderer", async () => {
  const f = windowFixture();
  f.contents.isCrashed = () => true;
  expect(await f.start()).toBeNull();
  f.contents.isCrashed = () => false;
  expect(await f.start()).toBeNull();
  expect(f.contents.eventNames()).toEqual([]);
});
