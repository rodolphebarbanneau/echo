import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { expect, it } from "vite-plus/test";
import { activeServices, guardHostWindow } from "./EchoHostWindow.ts";

function harness(withTray = true, behavior: "ask" | "background" | "quit" = "ask", main = true) {
  const calls: string[] = [];
  const events = Object.assign(new NodeEvents.EventEmitter(), {
    hide: () => calls.push("hide"),
    minimize: () => calls.push("minimize"),
    isDestroyed: () => false,
    isVisible: () => false,
  });
  let summary = "one workspace";
  let answer = Promise.withResolvers<number>();
  const dispose = guardHostWindow(
    events as unknown as Electron.BrowserWindow,
    () => summary,
    (services, signal) => {
      calls.push(services);
      signal.addEventListener("abort", () => calls.push("aborted"));
      return answer.promise;
    },
    () => (withTray ? { destroy: () => calls.push("destroy tray") } : null),
    () => calls.push("quit"),
    () => behavior,
    () => main,
  );
  return {
    calls,
    events,
    dispose,
    disable: () => {
      summary = "";
    },
    close() {
      let blocked = false;
      events.emit("close", {
        preventDefault: () => {
          blocked = true;
        },
      });
      return blocked;
    },
    async respond(value: number) {
      answer.resolve(value);
      await answer.promise;
      answer = Promise.withResolvers<number>();
    },
  };
}

it("only guards a locally hosted workspace or an enabled local execution service", () => {
  const client = { version: 1, workerEnabled: false, workerAutoStart: false, hosts: [] } as const;
  expect(activeServices(client)).toBe("");
  expect(activeServices(null)).toBe("");
  expect(activeServices({ ...client, workerEnabled: true })).toBe("local execution");
  const host = {
    id: "one",
    environmentId: "test",
    name: "One",
    primary: false,
    running: true,
    autoStart: false,
    archived: false,
    backupAt: null,
  };
  expect(activeServices({ ...client, hosts: [{ ...host, running: false }] })).toBe("");
  expect(activeServices({ ...client, hosts: [host] })).toBe("one workspace");
  expect(
    activeServices({ ...client, workerEnabled: true, hosts: [host, { ...host, id: "two" }] }),
  ).toBe("2 workspaces and local execution");
});

it("coalesces repeated window closes and keeps a supervised host running until explicit quit", async () => {
  const app = harness();
  expect(app.close()).toBe(true);
  expect(app.close()).toBe(true);
  await app.respond(0);
  expect(app.calls).toEqual(["one workspace", "hide"]);
  app.events.emit("show");
  expect(app.calls.at(-1)).toBe("hide");
  expect(app.close()).toBe(true);
  await app.respond(2);
  expect(app.calls.at(-1)).toBe("one workspace");
  expect(app.close()).toBe(true);
  await app.respond(1);
  expect(app.calls.at(-1)).toBe("quit");
});

it("leaves a recoverable taskbar window without a tray and bypasses inactive or quitting services", async () => {
  const app = harness(false);
  expect(app.close()).toBe(true);
  await app.respond(0);
  expect(app.calls).toEqual(["one workspace", "minimize"]);
  app.disable();
  expect(app.close()).toBe(false);
});

it("never intercepts OS shutdown or acts on an answer after window destruction", async () => {
  for (const event of ["session-end", "closed"]) {
    const app = harness();
    expect(app.close()).toBe(true);
    app.events.emit(event);
    await app.respond(0);
    expect(app.close()).toBe(false);
    expect(app.calls).toEqual(["one workspace", "aborted"]);
  }
});

it("disposes the background tray and listeners when the host registration ends", async () => {
  const app = harness();
  expect(app.close()).toBe(true);
  await app.respond(0);
  app.dispose();
  app.events.emit("show");
  app.events.emit("closed");
  expect(app.calls).toEqual(["one workspace", "hide", "destroy tray"]);
  expect(app.events.eventNames()).toEqual([]);
  expect(app.close()).toBe(false);
});

it("applies remembered choices to the main window only and keeps the tray after restore", () => {
  const app = harness(true, "background");
  app.events.emit("show");
  expect(app.close()).toBe(true);
  app.events.emit("show");
  expect(app.close()).toBe(true);
  app.dispose();
  expect(app.calls).toEqual(["hide", "hide", "destroy tray"]);
  const quit = harness(true, "quit");
  expect(quit.close()).toBe(true);
  expect(quit.calls).toEqual(["quit"]);
  const child = harness(true, "background", false);
  child.events.emit("show");
  expect(child.close()).toBe(false);
  child.dispose();
  expect(child.calls).toEqual([]);
});

it("keeps the guard if the system cancels shutdown", async () => {
  const app = harness();
  expect(app.close()).toBe(true);
  app.events.emit("query-session-end");
  await app.respond(1);
  expect(app.calls).toEqual(["one workspace", "aborted"]);
  expect(app.close()).toBe(true);
  await app.respond(0);
  expect(app.calls.at(-1)).toBe("hide");
});
