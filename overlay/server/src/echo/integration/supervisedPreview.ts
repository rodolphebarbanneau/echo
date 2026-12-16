import * as NodeAsyncHooks from "node:async_hooks";
import {
  isSupervisedBrowserThread,
  nowIso,
  SHARED_BROWSER_GUIDANCE,
  shortAssistanceTabLabel,
  unavailableAssistanceStatus,
  type AssistanceBrowserStatus,
  type AssistanceViewState,
} from "@echo/server";
import {
  OrchestratorMcpFailure,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRequest,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { BrowserControlInterrupted } from "../../preview/SessionControl.ts";

// Before guarded thread IDs, a helper's launch receipt was its only marker.
// Each server process can mount and dispose its own workspace independently.
const legacy = new Set<ReadonlySet<string>>();

export function registerLegacyAssistance(ids: readonly string[]) {
  const threads = new Set(ids);
  legacy.add(threads);
  return () => {
    legacy.delete(threads);
  };
}

export function supervised(threadId: string) {
  if (isSupervisedBrowserThread(threadId)) return true;
  for (const threads of legacy) if (threads.has(threadId)) return true;
  return false;
}

export function previewControlsDenied() {
  return new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Use preview_status in the supervised helper. Only its shared browser is available.",
  });
}

type Viewer = { readonly paused: boolean; readonly canOperate: boolean };
type Display = { epoch: symbol | null; pending: Map<number, number> };
const streams = new WeakMap<object, { viewer: Viewer; tab: Tab; sequence: number }>();
const displays = new WeakMap<Viewer, Display>();
const waitingForFrame = new WeakMap<Tab, Set<() => void>>();
const FRAME_ACK_TIMEOUT_MS = 10_000;
let liveTabs: ReadonlyMap<string, Tab> | null = null;

// An idle page may never repaint. Only an outstanding image can time out.
function activeDisplay(viewer: Viewer) {
  const display = displays.get(viewer);
  if (!viewer.canOperate || viewer.paused || !display?.epoch) return null;
  const oldest = display.pending.values().next().value;
  return oldest !== undefined && performance.now() > oldest ? null : display.epoch;
}

export function bindSupervisedViewer(output: object, viewer: Viewer, tab: Tab) {
  streams.set(output, { viewer, tab, sequence: 0 });
}

// An explicit check immediately after reveal often beats the first painted
// frame. Wait for the canvas to report a draw, never for a focus or control change.
// Untargeted status/list calls and all input checks remain immediate.
async function waitForDisplay(tab: Tab, deadline: number, maxWait = FRAME_ACK_TIMEOUT_MS) {
  const timeout = Math.min(maxWait, deadline - performance.now() - 500);
  if (timeout <= 0 || tab.control.controller !== null || [...tab.viewers].some(activeDisplay))
    return;
  const listeners = waitingForFrame.get(tab) ?? new Set<() => void>();
  const frame = Promise.withResolvers<void>();
  listeners.add(frame.resolve);
  waitingForFrame.set(tab, listeners);
  try {
    await Effect.runPromise(
      Effect.promise(() => frame.promise).pipe(Effect.timeoutOption(timeout)),
    );
  } finally {
    listeners.delete(frame.resolve);
    if (!listeners.size) waitingForFrame.delete(tab);
  }
}

// Transport ACKs only measure receipt. The canvas can drop intermediate JPEGs,
// so painting one frame also retires all earlier frames on this connection.
export function supervisedDisplay(output: object) {
  const stream = streams.get(output);
  if (!stream?.viewer.canOperate) return;
  const { viewer, tab } = stream;
  return {
    sent() {
      const sequence = ++stream.sequence;
      if (viewer.paused || !viewer.canOperate) return;
      const display = displays.get(viewer) ?? { epoch: null, pending: new Map<number, number>() };
      // Bound the backlog if a connected client never decodes an image.
      if (display.pending.size >= 1024) {
        display.pending.clear();
        display.epoch = null;
      }
      display.pending.set(sequence, performance.now() + FRAME_ACK_TIMEOUT_MS);
      displays.set(viewer, display);
      return sequence;
    },
    receive(message: unknown) {
      if (
        !message ||
        typeof message !== "object" ||
        !("type" in message) ||
        message.type !== "echoPainted"
      )
        return false;
      const sequence = "sequence" in message ? message.sequence : null;
      const display = displays.get(viewer);
      if (
        typeof sequence !== "number" ||
        viewer.paused ||
        !viewer.canOperate ||
        !tab.viewers.has(viewer) ||
        !display?.pending.has(sequence)
      )
        return true;
      // A stalled display can recover only for new calls, never in-flight input.
      if (!activeDisplay(viewer)) display.epoch = Symbol();
      for (const issued of display.pending.keys()) {
        if (issued > sequence) break;
        display.pending.delete(issued);
      }
      const listeners = waitingForFrame.get(tab);
      if (listeners && activeDisplay(viewer)) for (const notify of listeners) notify();
      return true;
    },
  };
}
type Tab = {
  readonly threadId: string;
  readonly tabId: string;
  readonly closing: boolean;
  readonly reveal?: boolean;
  readonly dialog?: unknown;
  readonly viewers: ReadonlySet<Viewer>;
  readonly control: {
    readonly controller: string | null;
    readonly generation: number;
    readonly agentId: string | null;
  };
};

function hiddenReason(tab: Tab) {
  const viewers = [...tab.viewers];
  const detail = viewers.some((viewer) => viewer.canOperate && !viewer.paused)
    ? "The interactive viewer has not displayed a current frame. Reconnect or update the viewer."
    : viewers.some((viewer) => viewer.canOperate)
      ? "The interactive viewer is paused. Bring it back on screen."
      : viewers.length
        ? "This viewer is read-only. Use a device with browser access."
        : "No viewer is connected.";
  return `No active display for this tab. ${detail} ${SHARED_BROWSER_GUIDANCE} Do not poll, open a second browser or request a handoff. Report the blocker if the display remains unavailable.`;
}
export function invalidateViewer(viewer: Viewer) {
  displays.delete(viewer);
}
function reject(message: string): never {
  throw new BrowserControlInterrupted({ message });
}

// Status remains available for reconnects. Never include a hidden page's URL,
// title, dialogs, downloads, credentials or other sessions' tabs.
function status(
  owned: Tab[],
  selected: Tab | undefined,
  requested = false,
): PreviewAutomationStatus {
  const metadata = (tab: Tab) => ({
    tabId: tab.tabId as PreviewTabId,
    visible: [...tab.viewers].some(activeDisplay),
    owner: tab.control.controller === null ? ("agent" as const) : ("human" as const),
    ownedByCaller: true,
    url: null,
  });
  const visible = selected ? metadata(selected).visible : false;
  const unavailable = requested
    ? "The requested tab is no longer available to this helper. Do not substitute another tab or request a handoff. Check the helper thread for its last update."
    : owned.length > 1
      ? "Several tabs are open. Check the exact helper tab by its ID with preview_status before reporting a display blocker. Do not ask the user to diagnose controls."
      : "This helper has no shared tab. A control handoff cannot connect a missing tab.";
  return {
    available: true,
    visible,
    ...(!visible ? { notVisibleReason: selected ? hiddenReason(selected) : unavailable } : {}),
    tabId: (selected?.tabId as PreviewTabId | undefined) ?? null,
    url: null,
    title: null,
    loading: false,
    ...(selected
      ? {
          control: {
            owner: metadata(selected).owner,
            ownedByCaller: true,
            generation: selected.control.generation,
          },
        }
      : {}),
    tabs: owned.map(metadata),
  };
}

type Execute = (
  request: PreviewAutomationRequest,
  deadline: number,
  check?: (tab: Tab) => void,
) => Promise<unknown>;

// Keep each Playwright operation's original permission across awaits, including
// concurrent operations on different tabs and the wait for the control queue.
const inputCheck = new NodeAsyncHooks.AsyncLocalStorage<() => void>();
export function checkSupervisedInput() {
  inputCheck.getStore()?.();
}

/**
 * Inspects live supervised viewer state for one exact helper thread without reading
 * page URLs, titles, dialog text, downloads, credentials, or other threads' tabs.
 */
export function inspectSupervisedBrowser(
  tabs: ReadonlyMap<string, Tab>,
  threadId: string,
  checkedAt: string = nowIso(),
): AssistanceBrowserStatus {
  if (!supervised(threadId)) {
    return unavailableAssistanceStatus(
      "This thread is not a supervised browser helper.",
      [],
      checkedAt,
    );
  }
  const matching = [...tabs.values()].filter(
    (tab) =>
      !tab.closing &&
      tab.reveal !== false &&
      tab.threadId === threadId &&
      tab.control.agentId !== null,
  );
  if (matching.length === 0) {
    return {
      state: "missing",
      visible: false,
      tabLabels: [],
      controlOwner: null,
      checkedAt,
    };
  }
  const tabLabels = matching
    .slice(0, 16)
    .map((tab, position) => shortAssistanceTabLabel(tab.tabId, position));
  if (matching.length > 1) {
    return {
      state: "ambiguous",
      visible: matching.some((tab) => [...tab.viewers].some(activeDisplay)),
      tabLabels,
      controlOwner: null,
      checkedAt,
    };
  }
  const tab = matching[0]!;
  const viewers = [...tab.viewers];
  const visible = viewers.some(activeDisplay);
  const controlOwner = tab.control.controller === null ? ("agent" as const) : ("human" as const);
  let state: AssistanceViewState;
  if (visible) {
    state = controlOwner === "human" ? "human_control" : tab.dialog ? "dialog" : "active";
  } else if (viewers.some((viewer) => viewer.canOperate && !viewer.paused)) {
    state = "stalled";
  } else if (viewers.some((viewer) => viewer.canOperate)) {
    state = "paused";
  } else if (viewers.length > 0) {
    state = "read_only";
  } else {
    state = "disconnected";
  }
  return {
    state,
    visible,
    tabLabels,
    controlOwner,
    checkedAt,
  };
}

export function readLiveSupervisedBrowserStatus(
  threadId: string,
  checkedAt: string = nowIso(),
): AssistanceBrowserStatus {
  if (!supervised(threadId)) {
    return unavailableAssistanceStatus(
      "This thread is not a supervised browser helper.",
      [],
      checkedAt,
    );
  }
  if (!liveTabs) {
    return unavailableAssistanceStatus(
      "Echo couldn’t check this helper’s live shared-view status because the server browser has not initialized.",
      [],
      checkedAt,
    );
  }
  return inspectSupervisedBrowser(liveTabs, threadId, checkedAt);
}

export function releaseSupervisedTabs(tabs: ReadonlyMap<string, Tab>) {
  if (liveTabs === tabs) liveTabs = null;
}

/** Bind a call to one agent, one tab and a continuous viewer. A queued call
 * cannot inherit a replacement viewer or cross a human handoff. */
export function withSupervision(tabs: ReadonlyMap<string, Tab>, execute: Execute): Execute {
  liveTabs = tabs;
  return async (request, deadline) => {
    const { threadId, agentSessionId, operation, tabId } = request;
    if (!supervised(threadId)) return execute(request, deadline);
    if (!agentSessionId) return reject("Reconnect the helper before using this browser.");
    const owned = () =>
      [...tabs.values()].filter(
        (tab) =>
          !tab.closing && tab.threadId === threadId && tab.control.agentId === agentSessionId,
      );
    const current = owned();
    const selected =
      current.length === 1 &&
      (tabId === undefined ||
        (!request.tabIdExplicit && (operation === "status" || operation === "open")))
        ? current[0]
        : current.find((tab) => tab.tabId === tabId);
    if (operation === "status") {
      if (!selected || !request.tabIdExplicit)
        return status(current, selected, request.tabIdExplicit);
      await waitForDisplay(selected, deadline);
      const latest = owned();
      return status(latest, latest.includes(selected) ? selected : undefined, true);
    }
    if (operation === "recordingStart" || operation === "recordingStop")
      return reject("Recording is unavailable in a supervised session.");
    if (operation === "open") {
      const input = request.input as PreviewAutomationOpenInput;
      if (input.url && input.url !== "about:blank")
        return reject(
          "Open a blank shared tab first. Navigate only once preview_status confirms it is visible.",
        );
      if (tabId !== undefined && !selected && request.tabIdExplicit)
        return reject("Choose the helper’s own tab from preview_status.");
      if (selected?.control.controller) return reject("Wait until the user returns control.");
      const { url: _, ...options } = input;
      const result = (await execute(
        {
          ...request,
          ...(selected && options.reuseExistingTab !== false
            ? { tabId: selected.tabId as PreviewTabId }
            : {}),
          input: { ...options, open: true, show: true },
        },
        deadline,
      )) as PreviewAutomationStatus;
      const opened = owned().find((tab) => tab.tabId === result.tabId);
      if (opened?.viewers.size) await waitForDisplay(opened, deadline, 1_500);
      const next = owned();
      return status(next, opened && next.includes(opened) ? opened : undefined, true);
    }
    if (!selected || (current.length > 1 && !request.tabIdExplicit))
      return reject("Select the exact shared tab from preview_status.");
    const generation = selected.control.generation;
    const viewers = [...selected.viewers].map((viewer) => ({
      viewer,
      epoch: activeDisplay(viewer),
    }));
    function check(tab: Tab) {
      if (
        tab !== selected ||
        tab.closing ||
        tab.control.agentId !== agentSessionId ||
        tab.control.generation !== generation ||
        tab.control.controller !== null
      )
        reject(
          "Browser control changed. Wait for the user to return control and check preview_status.",
        );
      if (
        !viewers.some(
          ({ viewer, epoch }) =>
            epoch !== null && tab.viewers.has(viewer) && activeDisplay(viewer) === epoch,
        )
      )
        reject(hiddenReason(tab));
    }
    check(selected);
    if (selected.dialog && operation !== "close")
      reject("Ask the user to handle the dialog in the shared browser, then check preview_status.");
    try {
      const result = await inputCheck.run(
        () => check(selected),
        execute,
        { ...request, tabId: selected.tabId as PreviewTabId },
        deadline,
        check,
      );
      if (operation === "close") return result;
      check(selected);
      return operation === "navigate" || operation === "dialog"
        ? status(owned(), selected)
        : result;
    } catch (error) {
      // Errors can also carry page data. Revalidate before forwarding them.
      check(selected);
      throw error;
    }
  };
}
