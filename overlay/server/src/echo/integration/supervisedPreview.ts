import * as NodeAsyncHooks from "node:async_hooks";
import { isSupervisedBrowserThread } from "@echo/server";
import {
  OrchestratorMcpFailure,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRequest,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";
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
type Frame = { readonly expires: number };
type Display = { epoch: symbol | null; pending: Set<Frame> };
const streams = new WeakMap<object, Viewer>();
const displays = new WeakMap<Viewer, Display>();
const FRAME_ACK_TIMEOUT_MS = 10_000;

// An idle page may never repaint. Only an outstanding image can time out.
function activeDisplay(viewer: Viewer) {
  const display = displays.get(viewer);
  if (!viewer.canOperate || viewer.paused || !display?.epoch) return null;
  const oldest = display.pending.values().next().value;
  return oldest && performance.now() > oldest.expires ? null : display.epoch;
}

export function bindSupervisedViewer(output: object, viewer: Viewer) {
  streams.set(output, viewer);
}

// The stream's frame ACK is separate from the local Chromium release and
// the zero-byte latency probe. An ACK from before a pause cannot reopen access.
export function supervisedFrameAck(output: object) {
  const viewer = streams.get(output);
  if (!viewer || !viewer.canOperate || viewer.paused) return;
  const display: Display = displays.get(viewer) ?? { epoch: null, pending: new Set<Frame>() };
  displays.set(viewer, display);
  const frame = { expires: performance.now() + FRAME_ACK_TIMEOUT_MS };
  display.pending.add(frame);
  return () => {
    if (viewer.paused || displays.get(viewer) !== display || !display.pending.delete(frame)) return;
    // A recovered stream admits fresh requests only. Even if no call noticed
    // the stall, a queued or running operation cannot span the interruption.
    if (!display.epoch || performance.now() > frame.expires) display.epoch = Symbol();
  };
}
type Tab = {
  readonly threadId: string;
  readonly tabId: string;
  readonly closing: boolean;
  readonly dialog?: unknown;
  readonly viewers: ReadonlySet<Viewer>;
  readonly control: {
    readonly controller: string | null;
    readonly generation: number;
    readonly agentId: string | null;
  };
};

const hidden =
  "No active display for this tab. Choose Open shared browser on the approved Action and keep that tab visible.";
export function invalidateViewer(viewer: Viewer) {
  displays.delete(viewer);
}
function reject(message: string): never {
  throw new BrowserControlInterrupted({ message });
}

// Status remains available for reconnects. Never include a hidden page's URL,
// title, dialogs, downloads, credentials or other sessions' tabs.
function status(owned: Tab[], selected: Tab | undefined): PreviewAutomationStatus {
  const metadata = (tab: Tab) => ({
    tabId: tab.tabId as PreviewTabId,
    visible: [...tab.viewers].some(activeDisplay),
    owner: tab.control.controller === null ? ("agent" as const) : ("human" as const),
    ownedByCaller: true,
    url: null,
  });
  const visible = selected ? metadata(selected).visible : false;
  return {
    available: true,
    visible,
    ...(selected && !visible ? { notVisibleReason: hidden } : {}),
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

/** Bind a call to one agent, one tab and a continuous viewer. A queued call
 * cannot inherit a replacement viewer or cross a human handoff. */
export function withSupervision(tabs: ReadonlyMap<string, Tab>, execute: Execute): Execute {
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
    if (operation === "status") return status(current, selected);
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
      const next = owned();
      return status(
        next,
        next.find((tab) => tab.tabId === result.tabId),
      );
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
        reject(hidden);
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
