import { supervisedBrowserThreadId } from "@echo/server";
import { ThreadId, type PreviewAutomationRequest } from "@t3tools/contracts";
import type { Page } from "playwright-core";
import { expect, it, vi } from "vite-plus/test";
import * as ServerBrowserPage from "../../preview/ServerBrowserPage.ts";
import { BrowserControlInterrupted, SessionControl } from "../../preview/SessionControl.ts";
import {
  bindSupervisedViewer,
  inspectSupervisedBrowser,
  invalidateViewer,
  previewControlsDenied,
  readLiveSupervisedBrowserStatus,
  registerLegacyAssistance,
  releaseSupervisedTabs,
  supervised,
  supervisedDisplay,
  withSupervision,
} from "./supervisedPreview.ts";

const threadId = ThreadId.make(supervisedBrowserThreadId("open-shared-browser"));
const agentSessionId = "helper-session";
const deadline = 12345;
const snapshot: PreviewAutomationRequest = {
  requestId: "read-page",
  operation: "snapshot",
  threadId,
  agentSessionId,
  timeoutMs: 10000,
  input: {},
};

function supervisedFrameAck(output: object) {
  const display = supervisedDisplay(output);
  const sequence = display?.sent();
  return sequence && display ? () => display.receive({ type: "echoPainted", sequence }) : undefined;
}

function visibleViewer(
  tab: Parameters<typeof bindSupervisedViewer>[2] & {
    viewers: Set<{ paused: boolean; canOperate: boolean }>;
  },
  viewer = { paused: false, canOperate: true },
) {
  const output = {};
  tab.viewers.add(viewer);
  bindSupervisedViewer(output, viewer, tab);
  supervisedFrameAck(output)?.();
}
function makeTab(tabId: string, agent: string | null = agentSessionId) {
  const viewer = { paused: false, canOperate: true };
  const tab = {
    threadId,
    tabId,
    control: new SessionControl(agent),
    closing: false,
    viewers: new Set([viewer]),
    viewer,
  };
  visibleViewer(tab, viewer);
  return tab;
}

type TestTab = ReturnType<typeof makeTab>;
const key = (tab: TestTab) => tab.threadId + "\u0000" + tab.tabId;
const tabMap = (...tabs: TestTab[]) => new Map(tabs.map((tab) => [key(tab), tab]));

it("guards reserved helpers before registration and leaves ordinary previews untouched", async () => {
  const ordinary = { ...snapshot, threadId: ThreadId.make("ordinary"), agentSessionId: undefined };
  const execute = vi.fn().mockResolvedValue("normal preview");
  const dispatch = withSupervision(tabMap(), execute);
  expect(supervised(threadId)).toBe(true);
  expect(supervised(ordinary.threadId)).toBe(false);
  await expect(dispatch(snapshot, deadline)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  await expect(dispatch(ordinary, deadline)).resolves.toBe("normal preview");
  expect(execute).toHaveBeenCalledExactlyOnceWith(ordinary, deadline);
  expect(previewControlsDenied()).toMatchObject({ code: "orchestration_error" });
});

it("keeps a legacy helper guarded until the last workspace unregisters it", async () => {
  const legacy = { ...snapshot, threadId: ThreadId.make("legacy-helper") };
  const first = registerLegacyAssistance([legacy.threadId]);
  const second = registerLegacyAssistance([legacy.threadId]);
  const execute = vi.fn().mockResolvedValue("ordinary");
  const dispatch = withSupervision(tabMap(), execute);
  try {
    first();
    await expect(dispatch(legacy, deadline)).rejects.toBeInstanceOf(BrowserControlInterrupted);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    first();
    second();
  }
  await expect(dispatch(legacy, deadline)).resolves.toBe("ordinary");
  expect(supervised(threadId)).toBe(true);
});

it("pins the only owned tab and requires an explicit target when there are several", async () => {
  const first = makeTab("first");
  const second = makeTab("second");
  const tabs = tabMap(first, makeTab("another-session", "different-agent"));
  const dispatch = withSupervision(tabs, async (request, receivedDeadline, check) => {
    expect(receivedDeadline).toBe(deadline);
    const tab = request.tabId === first.tabId ? first : second;
    check?.(tab);
    return request.tabId;
  });
  await expect(dispatch(snapshot, deadline)).resolves.toBe(first.tabId);
  tabs.set(key(second), second);
  const selected = { ...snapshot, tabId: second.tabId };
  await expect(dispatch(selected, deadline)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  await expect(dispatch({ ...selected, tabIdExplicit: true }, deadline)).resolves.toBe(
    second.tabId,
  );
});

it("checks the exact viewer, thread, agent and human control before calling the adapter", async () => {
  const target = makeTab("target");
  const foreign = { ...makeTab("foreign"), threadId: ThreadId.make("different-thread") };
  const tabs = tabMap(target, foreign, makeTab("other-agent", "other"), makeTab("unclaimed", null));
  const execute = vi.fn();
  const dispatch = withSupervision(tabs, execute);
  const select = (tabId: string) => dispatch({ ...snapshot, tabId, tabIdExplicit: true }, deadline);
  for (const id of ["missing", "foreign", "other-agent", "unclaimed"]) {
    await expect(select(id)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  }
  await expect(
    dispatch({ ...snapshot, agentSessionId: undefined }, deadline),
  ).rejects.toBeInstanceOf(BrowserControlInterrupted);
  target.viewers.clear();
  await expect(select(target.tabId)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  target.viewers.add(target.viewer);
  target.viewer.paused = true;
  await expect(select(target.tabId)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  target.viewer.paused = false;
  target.viewer.canOperate = false;
  await expect(select(target.tabId)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  await expect(
    dispatch({ ...snapshot, operation: "status", tabId: target.tabId }, deadline),
  ).resolves.toMatchObject({ visible: false });
  target.viewer.canOperate = true;
  target.closing = true;
  await expect(select(target.tabId)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  target.closing = false;
  await target.control.take("human");
  await expect(select(target.tabId)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  expect(execute).not.toHaveBeenCalled();
});

it("reports hidden status without looking up the page or disclosing other sessions", async () => {
  const tab = makeTab("mine");
  tab.viewer.paused = true;
  const execute = vi.fn();
  const dispatch = withSupervision(
    tabMap(tab, makeTab("private", "other-agent"), { ...makeTab("closed"), closing: true }),
    execute,
  );
  await expect(dispatch({ ...snapshot, operation: "status" }, deadline)).resolves.toEqual({
    available: true,
    visible: false,
    notVisibleReason: expect.stringContaining("Open shared browser"),
    tabId: tab.tabId,
    url: null,
    title: null,
    loading: false,
    control: { owner: "agent", ownedByCaller: true, generation: 0 },
    tabs: [{ tabId: tab.tabId, url: null, owner: "agent", ownedByCaller: true, visible: false }],
  });
  expect(execute).not.toHaveBeenCalled();
});

it("distinguishes a missing or ambiguous tab from a disconnected display", async () => {
  const tabs = tabMap(makeTab("other-user", "another-session"));
  const dispatch = withSupervision(tabs, vi.fn());
  const request = { ...snapshot, operation: "status" } as const;
  await expect(dispatch(request, deadline)).resolves.toMatchObject({
    tabs: [],
    visible: false,
    notVisibleReason: expect.stringContaining("no shared tab"),
  });
  for (const id of ["first", "second"]) {
    const tab = makeTab(id);
    tabs.set(key(tab), tab);
  }
  await expect(dispatch(request, deadline)).resolves.toMatchObject({
    tabId: null,
    visible: false,
    notVisibleReason: expect.stringContaining("Several tabs"),
  });
  await expect(
    dispatch({ ...request, tabIdExplicit: true, tabId: "gone" }, deadline),
  ).resolves.toMatchObject({
    tabId: null,
    visible: false,
    notVisibleReason: expect.stringContaining("no longer available"),
  });
});

it("waits for the exact tab's first interactive frame on an explicit check", async () => {
  const tab = makeTab("target");
  tab.viewers.clear();
  const other = makeTab("other");
  const execute = vi.fn();
  const dispatch = withSupervision(tabMap(tab, other), execute);
  const request = {
    ...snapshot,
    operation: "status",
    tabId: tab.tabId,
    tabIdExplicit: true,
  } as const;
  const settled = vi.fn();
  vi.useFakeTimers();
  try {
    const pending = dispatch(request, performance.now() + 15_000).then(settled);
    visibleViewer(other);
    const viewer = { canOperate: false, paused: false };
    const stream = {};
    tab.viewers.add(viewer);
    bindSupervisedViewer(stream, viewer, tab);
    expect(supervisedFrameAck(stream)).toBeUndefined();
    viewer.canOperate = true;
    const stale = supervisedFrameAck(stream);
    invalidateViewer(viewer);
    stale?.();
    const acknowledge = supervisedFrameAck(stream);
    await expect(dispatch({ ...request, tabIdExplicit: false }, deadline)).resolves.toMatchObject({
      visible: false,
      notVisibleReason: expect.stringContaining("Actions → By you"),
    });
    expect(settled).not.toHaveBeenCalled();
    acknowledge?.();
    await pending;
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ visible: true, tabId: tab.tabId }),
    );
    expect(execute).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("bounds the wait and revalidates the original tab and session before reporting visibility", async () => {
  vi.useFakeTimers();
  try {
    const tab = makeTab("target");
    tab.viewers.clear();
    const tabs = tabMap(tab);
    const dispatch = withSupervision(tabs, vi.fn());
    const request = {
      ...snapshot,
      operation: "status",
      tabId: tab.tabId,
      tabIdExplicit: true,
    } as const;
    const waiting = dispatch(request, performance.now() + 15_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(waiting).resolves.toMatchObject({
      visible: false,
      notVisibleReason: expect.stringContaining("No viewer is connected"),
    });
    const disconnected = dispatch(request, performance.now() + 1_000);
    tabs.set(key(tab), makeTab("target", "other-session"));
    await vi.advanceTimersByTimeAsync(500);
    await expect(disconnected).resolves.toMatchObject({ visible: false, tabId: null, tabs: [] });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("opens only a blank revealed tab and redacts the adapter's page data until a viewer connects", async () => {
  const tabs = tabMap();
  const tab = makeTab("new");
  tab.viewers.clear();
  const execute = vi.fn<Parameters<typeof withSupervision>[1]>(async () => {
    tabs.set(key(tab), tab);
    return {
      tabId: tab.tabId,
      visible: true,
      url: "https://private.example",
      title: "Private page",
      dialog: { message: "Private prompt" },
      downloads: [{ path: "private-file" }],
    };
  });
  const dispatch = withSupervision(tabs, execute);
  const open = { ...snapshot, operation: "open" } as const;
  await expect(
    dispatch({ ...open, input: { url: "https://example.test" } }, deadline),
  ).rejects.toBeInstanceOf(BrowserControlInterrupted);
  await expect(
    dispatch({ ...open, tabId: "missing", tabIdExplicit: true }, deadline),
  ).rejects.toBeInstanceOf(BrowserControlInterrupted);
  const result = await dispatch(
    { ...open, input: { url: "about:blank", open: false, show: false } },
    deadline,
  );
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    { ...open, input: { open: true, show: true } },
    deadline,
  );
  expect(result).toMatchObject({ tabId: tab.tabId, visible: false, url: null, title: null });
  expect(result).not.toHaveProperty("dialog");
  expect(result).not.toHaveProperty("downloads");
  await expect(dispatch(snapshot, deadline)).rejects.toBeInstanceOf(BrowserControlInterrupted);
  expect(execute).toHaveBeenCalledOnce();
});

it("refuses recording even with an active display", async () => {
  const execute = vi.fn();
  const dispatch = withSupervision(tabMap(makeTab("mine")), execute);
  for (const operation of ["recordingStart", "recordingStop"] as const) {
    await expect(dispatch({ ...snapshot, operation }, deadline)).rejects.toThrow(/recording/i);
  }
  expect(execute).not.toHaveBeenCalled();
});

it("keeps a continuously visible viewer and strips native page data from navigation status", async () => {
  const tab = makeTab("mine");
  visibleViewer(tab);
  const dispatch = withSupervision(tabMap(tab), async (_request, _deadline, check) => {
    tab.viewers.delete(tab.viewer);
    check?.(tab);
    return { title: "Private page", url: "https://private.example", dialog: "Private prompt" };
  });
  const result = await dispatch(
    { ...snapshot, operation: "navigate", input: { url: "https://example.test" } },
    deadline,
  );
  expect(result).toMatchObject({ visible: true, tabId: tab.tabId, title: null, url: null });
  expect(result).not.toHaveProperty("dialog");
});

it.each(["replacement tab", "human handoff", "reconnect", "pause and resume"])(
  "cancels a queued operation before page access after a %s",
  async (change) => {
    const tab = makeTab("mine");
    const queued = Promise.withResolvers<void>();
    const read = vi.fn();
    const dispatch = withSupervision(tabMap(tab), async (_request, _deadline, check) => {
      check?.(tab);
      await queued.promise;
      check?.(change === "replacement tab" ? makeTab(tab.tabId) : tab);
      return read();
    });
    const result = dispatch(snapshot, deadline);
    if (change === "human handoff") {
      await tab.control.take("viewer");
      await tab.control.release("viewer");
    } else if (change === "reconnect") {
      tab.viewers.delete(tab.viewer);
      visibleViewer(tab);
    } else if (change === "pause and resume") {
      invalidateViewer(tab.viewer);
      tab.viewer.paused = true;
      tab.viewer.paused = false;
    }
    queued.resolve();
    await expect(result).rejects.toBeInstanceOf(BrowserControlInterrupted);
    expect(read).not.toHaveBeenCalled();
  },
);

it.each(["result", "error"])(
  "withholds a late page %s after the user takes and returns control",
  async (outcome) => {
    const tab = makeTab("mine");
    const response = Promise.withResolvers<string>();
    const dispatch = withSupervision(tabMap(tab), () => response.promise);
    const result = dispatch(snapshot, deadline);
    await tab.control.take("human");
    await tab.control.release("human");
    if (outcome === "error") response.reject(new Error("Private page text"));
    else response.resolve("Private page text");
    await expect(result).rejects.toBeInstanceOf(BrowserControlInterrupted);
  },
);

it("requires a fresh call after a disconnect even when the new viewer is already active", async () => {
  const tab = makeTab("mine");
  const response = Promise.withResolvers<string>();
  const execute = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValue("fresh page");
  const dispatch = withSupervision(tabMap(tab), execute);
  const first = dispatch(snapshot, deadline);
  tab.viewers.clear();
  visibleViewer(tab);
  response.resolve("Previous viewer's page");
  await expect(first).rejects.toBeInstanceOf(BrowserControlInterrupted);
  await expect(dispatch(snapshot, deadline)).resolves.toBe("fresh page");
});

it("accepts a newer painted image when the decoder drops older frames and ignores replay", async () => {
  const tab = makeTab("one");
  tab.viewers.clear();
  const viewer = { canOperate: true, paused: false };
  tab.viewers.add(viewer);
  const stream = {};
  bindSupervisedViewer(stream, viewer, tab);
  const display = supervisedDisplay(stream)!;
  const dispatch = withSupervision(tabMap(tab), async () => "shown");
  const first = display.sent();
  const second = display.sent();
  expect(display.receive({ type: "ack" })).toBe(false);
  display.receive({ type: "echoPainted", sequence: 3 });
  await expect(dispatch(snapshot, deadline)).rejects.toThrow(/active display/);
  display.receive({ type: "echoPainted", sequence: second });
  await expect(dispatch(snapshot, deadline)).resolves.toBe("shown");
  invalidateViewer(viewer);
  display.sent();
  for (const sequence of [first, second]) display.receive({ type: "echoPainted", sequence });
  await expect(dispatch(snapshot, deadline)).rejects.toThrow(/active display/);
});

it("waits for the first real frame and ignores late acknowledgements across pause", async () => {
  const tab = makeTab("one");
  const viewer = { canOperate: true, paused: false };
  tab.viewers.clear();
  tab.viewers.add(viewer);
  const stream = {};
  bindSupervisedViewer(stream, viewer, tab);
  const dispatch = withSupervision(tabMap(tab), async () => "visible");
  const before = supervisedFrameAck(stream);
  await expect(dispatch(snapshot, deadline)).rejects.toThrow(/active display/);
  invalidateViewer(viewer);
  before?.();
  await expect(dispatch(snapshot, deadline)).rejects.toThrow(/active display/);
  supervisedFrameAck(stream)?.();
  await expect(dispatch(snapshot, deadline)).resolves.toBe("visible");
  expect(supervisedFrameAck({})).toBeUndefined();
});

it("keeps a static display live, blocks stalled frames and recovers only for new calls", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    const tab = makeTab("one");
    const stream = {};
    bindSupervisedViewer(stream, tab.viewer, tab);
    const response = Promise.withResolvers<string>();
    const execute = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValue("fresh");
    const dispatch = withSupervision(tabMap(tab), execute);
    const status = () => dispatch({ ...snapshot, operation: "status" }, deadline);
    now.mockReturnValue(60_000);
    await expect(status()).resolves.toMatchObject({ visible: true });
    const running = dispatch(snapshot, deadline);
    const first = supervisedFrameAck(stream);
    const second = supervisedFrameAck(stream);
    now.mockReturnValue(70_001);
    await expect(status()).resolves.toMatchObject({ visible: false });
    await expect(dispatch(snapshot, deadline)).rejects.toThrow(/active display/);
    first?.();
    await expect(status()).resolves.toMatchObject({ visible: false });
    second?.();
    response.resolve("stale");
    await expect(running).rejects.toThrow(/active display/);
    await expect(dispatch(snapshot, deadline)).resolves.toBe("fresh");
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});

it.each(["click", "hover", "drag"] as const)(
  "stops %s after the viewer switches during cursor movement",
  async (operation) => {
    const tab = makeTab("one");
    const send = vi.fn();
    const page = {
      mouse: { click: send, move: send },
      locator: () => ({
        scrollIntoViewIfNeeded: async () => {},
        boundingBox: async () => ({ x: 1, y: 1, width: 10, height: 10 }),
        dragTo: send,
      }),
    } as unknown as Page;
    const pointer = vi.fn(async () => {
      tab.viewers.delete(tab.viewer);
      visibleViewer(tab);
    });
    const dispatch = withSupervision(tabMap(tab), () =>
      tab.control.agent(agentSessionId, async () => {
        if (operation === "drag")
          return ServerBrowserPage.drag(page, { source: "#item", target: "#list" }, pointer);
        return ServerBrowserPage[operation](page, { x: 8, y: 2 }, pointer);
      }),
    );
    await expect(dispatch({ ...snapshot, operation }, deadline)).rejects.toThrow(/active display/);
    expect(pointer).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(["focus", "select all", "first chunk", "field lookup"] as const)(
  "stops typing after a control handoff during %s",
  async (stage) => {
    const tab = makeTab("one");
    const handoff = async () => {
      await tab.control.take("human");
      await tab.control.release("human");
    };
    const press = vi.fn(handoff);
    const type = vi.fn(handoff);
    const fill = vi.fn();
    const page = {
      evaluate: async () => {
        if (stage === "focus") await handoff();
        return true;
      },
      keyboard: { press, type },
      locator: () => ({ evaluate: handoff, fill }),
    } as unknown as Page;
    const dispatch = withSupervision(tabMap(tab), () =>
      ServerBrowserPage.type(page, {
        text: "a".repeat(90),
        clear: stage === "select all" || stage === "field lookup",
        ...(stage === "field lookup" ? { locator: "#field" } : {}),
      }),
    );
    await expect(dispatch({ ...snapshot, operation: "type" }, deadline)).rejects.toThrow(
      /control changed/,
    );
    expect(fill).not.toHaveBeenCalled();
    expect(press).toHaveBeenCalledTimes(stage === "select all" ? 1 : 0);
    expect(type).toHaveBeenCalledTimes(stage === "first chunk" ? 1 : 0);
  },
);

it("recovers only implicit status and reopen from a closed remembered tab", async () => {
  const tab = makeTab("remaining");
  const execute = vi.fn().mockResolvedValue({ tabId: tab.tabId });
  const dispatch = withSupervision(tabMap(tab), execute);
  const stale = { ...snapshot, tabId: "closed", tabIdExplicit: false };
  await expect(dispatch({ ...stale, operation: "status" }, deadline)).resolves.toMatchObject({
    visible: true,
    tabId: tab.tabId,
  });
  await expect(dispatch(stale, deadline)).rejects.toThrow(/exact shared tab/);
  await expect(
    dispatch({ ...stale, operation: "open", tabIdExplicit: true }, deadline),
  ).rejects.toThrow(/own tab/);
  await dispatch({ ...stale, operation: "open" }, deadline);
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ tabId: tab.tabId }),
    deadline,
  );
});

it("directs a human to a pending dialog without exposing its contents", async () => {
  const tab = { ...makeTab("one"), dialog: { message: "Private" } };
  const execute = vi.fn();
  const dispatch = withSupervision(tabMap(tab), execute);
  await expect(dispatch(snapshot, deadline)).rejects.toThrow(/user to handle the dialog/);
  expect(execute).not.toHaveBeenCalled();
});

it("inspects live viewer states for one helper without leaking page details or other threads", async () => {
  const checkedAt = "2026-04-01T12:00:00.000Z";
  const serverEpoch = "8f8956e5-3d05-4800-9b07-5aa00b199038";
  const foreign = { ...makeTab(`tab_9_${serverEpoch}`), threadId: ThreadId.make("other-thread") };
  const unclaimed = makeTab(`tab_8_${serverEpoch}`, null);
  const closing = { ...makeTab(`tab_7_${serverEpoch}`), closing: true };

  expect(
    inspectSupervisedBrowser(tabMap(foreign, unclaimed, closing), threadId, checkedAt),
  ).toEqual({
    state: "missing",
    visible: false,
    tabLabels: [],
    controlOwner: null,
    checkedAt,
  });

  const activeTab = Object.assign(makeTab(`tab_3_${serverEpoch}`), {
    url: "https://secret-user:pw@private.example/account?token=xyz",
    title: "Private Account",
  });
  const tabs = tabMap(activeTab, foreign, unclaimed, closing);
  const activeStatus = inspectSupervisedBrowser(tabs, threadId, checkedAt);
  expect(activeStatus).toEqual({
    state: "active",
    visible: true,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });
  const serializedActive = JSON.stringify(activeStatus);
  expect(serializedActive).not.toContain(serverEpoch);
  expect(serializedActive).not.toContain("private.example");
  expect(serializedActive).not.toContain("Private Account");
  expect(serializedActive).not.toContain(agentSessionId);
  expect(serializedActive).not.toContain("tab_9");

  await activeTab.control.take("human");
  expect(inspectSupervisedBrowser(tabs, threadId, checkedAt)).toEqual({
    state: "human_control",
    visible: true,
    tabLabels: ["tab_3"],
    controlOwner: "human",
    checkedAt,
  });
  await activeTab.control.release("human");

  const dialogTab = { ...activeTab, dialog: { message: "Secret OTP 918273" } };
  const dialogStatus = inspectSupervisedBrowser(tabMap(dialogTab), threadId, checkedAt);
  expect(dialogStatus).toEqual({
    state: "dialog",
    visible: true,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });
  expect(JSON.stringify(dialogStatus)).not.toContain("Secret OTP 918273");

  invalidateViewer(activeTab.viewer);
  expect(inspectSupervisedBrowser(tabs, threadId, checkedAt)).toEqual({
    state: "stalled",
    visible: false,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });

  activeTab.viewer.paused = true;
  expect(inspectSupervisedBrowser(tabs, threadId, checkedAt)).toEqual({
    state: "paused",
    visible: false,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });

  activeTab.viewer.paused = false;
  activeTab.viewer.canOperate = false;
  expect(inspectSupervisedBrowser(tabs, threadId, checkedAt)).toEqual({
    state: "read_only",
    visible: false,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });

  activeTab.viewers.clear();
  expect(inspectSupervisedBrowser(tabs, threadId, checkedAt)).toEqual({
    state: "disconnected",
    visible: false,
    tabLabels: ["tab_3"],
    controlOwner: "agent",
    checkedAt,
  });

  const secondTab = makeTab(`tab_1a_${serverEpoch}`);
  const ambiguous = inspectSupervisedBrowser(
    tabMap(activeTab, secondTab, foreign),
    threadId,
    checkedAt,
  );
  expect(ambiguous).toEqual({
    state: "ambiguous",
    visible: true,
    tabLabels: ["tab_3", "tab_1a"],
    controlOwner: null,
    checkedAt,
  });
  expect(JSON.stringify(ambiguous)).not.toContain(serverEpoch);

  expect(inspectSupervisedBrowser(tabs, ThreadId.make("ordinary-thread"), checkedAt)).toMatchObject(
    {
      state: "unavailable",
      visible: false,
      tabLabels: [],
      controlOwner: null,
      checkedAt,
    },
  );

  withSupervision(tabMap(secondTab), vi.fn());
  expect(readLiveSupervisedBrowserStatus(threadId, checkedAt)).toEqual({
    state: "active",
    visible: true,
    tabLabels: ["tab_1a"],
    controlOwner: "agent",
    checkedAt,
  });
  expect(
    readLiveSupervisedBrowserStatus(ThreadId.make("ordinary-thread"), checkedAt),
  ).toMatchObject({
    state: "unavailable",
    visible: false,
  });
});

it("ignores tabs before reveal and drops only the closing server's live viewer", () => {
  const hidden = { ...makeTab("tab_A_early"), reveal: false };
  const initial = tabMap(hidden);
  const next = tabMap(makeTab("tab_B_current"));
  withSupervision(initial, vi.fn());
  expect(readLiveSupervisedBrowserStatus(threadId).state).toBe("missing");
  withSupervision(next, vi.fn());
  releaseSupervisedTabs(initial);
  expect(readLiveSupervisedBrowserStatus(threadId).tabLabels).toEqual(["tab_B"]);
  releaseSupervisedTabs(next);
  expect(readLiveSupervisedBrowserStatus(threadId).state).toBe("unavailable");
});
