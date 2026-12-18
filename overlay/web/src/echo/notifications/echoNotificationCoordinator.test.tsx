import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  ASSISTANCE_TTL_MS,
  type Action,
  type ActionId,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type Space,
  type SpaceId,
  type ThreadId,
} from "@echo/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { attachEchoNotifications, type NativeThreadStateLike } from "./echoNotificationCoordinator";
import { publishEchoNotificationSnapshot } from "./echoNotificationStore";

const T0 = Date.parse("2026-09-13T07:00:00.000Z");
const ENV_A = "env_a" as EnvironmentId;
const SPACE_1 = "space_1" as SpaceId;

class FakeNotification extends EventTarget {
  static permission: NotificationPermission = "granted";
  static shouldThrow = false;
  static sent: FakeNotification[] = [];
  close = vi.fn();

  constructor(
    readonly title: string,
    readonly options: NotificationOptions = {},
  ) {
    super();
    if (FakeNotification.shouldThrow) {
      throw new Error("desktop notification unavailable");
    }
    FakeNotification.sent.push(this);
  }
}

function makeSpace(id: SpaceId): Space {
  return {
    id,
    name: "Alpha",
    description: "",
    status: "active",
    orchestratorThreadId: null,
    createdAt: new Date(T0).toISOString() as IsoDateTime,
    updatedAt: new Date(T0).toISOString() as IsoDateTime,
  } as Space;
}

function makeAction(id: string, overrides: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    spaceId: SPACE_1,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `dk:${id}`,
    kind: "approval",
    rank: 1,
    ask: `Approve ${id}`,
    summary: "",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: new Date(T0).toISOString() as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  } as Action;
}

function nativeDecision(status: "approval" | "input" | "request" | "failed" | "limited") {
  const threadId = "worker" as ThreadId;
  const failed = status === "failed" || status === "limited";
  const state: NativeThreadStateLike = {
    thread: {
      id: threadId,
      title: "Private customer",
      projectId: "p",
      archivedAt: null,
      deletedAt: null,
      latestRun: { runId: "run" },
    },
    status,
    attention: failed ? `run:${status}` : `${status}:req`,
    requestId: failed ? null : "req",
    settled: false,
    completedAt: null,
  };
  const action = makeAction("mirror", {
    threadId,
    environmentId: ENV_A,
    kind: failed ? "failed" : "input",
    source: failed ? "engine" : "t3_request",
    sourceRef: failed ? "run" : "req",
    dedupeKey: failed ? "failed:run" : "request:req",
    steps: [
      { id: "private", kind: "secret", heading: "PIN", question: "Enter the verification code" },
    ],
  });
  return { state, action };
}

function makeState(actions: ReadonlyArray<Action>): EchoClientState {
  return {
    ...emptyEchoState(),
    hydrated: true,
    status: "connected",
    spaces: new Map([[SPACE_1, makeSpace(SPACE_1)]]),
    actions: new Map(actions.map((a) => [a.id, a])),
  };
}

function createHarness(initialActions: readonly Action[] = []) {
  let focused = false;
  let visibility: DocumentVisibilityState = "visible";
  let mode: "off" | "notifications" | "sound" | "notifications-and-sound" =
    "notifications-and-sound";
  let inApp = true;
  let language: string | undefined = "en";
  let desktopPreview: "minimal" | "preview" | undefined;
  let pathname = "/echo";
  let windows = true;
  let toastSeq = 0;

  const routeListeners = new Set<() => void>();
  const navigate = vi.fn();
  const router = {
    state: {
      get location() {
        return { pathname };
      },
    },
    navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;

  const badges: number[] = [];
  const sounds: Array<"completion" | "input"> = [];
  const soundChecks: Array<() => boolean> = [];
  const addedToasts: Array<{
    id: string;
    title: unknown;
    description: unknown;
    actionLabel?: unknown;
    onClick?: () => void;
    onRemove?: () => void;
  }> = [];
  const closedToasts: string[] = [];
  const revealWindow = vi.fn(() => Promise.resolve());
  const focusWindow = vi.fn();
  const onWorkspaceSwitch = vi.fn();
  const nativeFocused = vi.fn(() => false);
  const watched = new Map<ThreadId, NativeThreadStateLike>();

  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("document", {
    get visibilityState() {
      return visibility;
    },
    hasFocus: () => focused,
  });
  vi.stubGlobal("window", {
    focus: focusWindow,
    desktopBridge: { revealWindow },
  });

  const owner = Symbol("test-session");
  publishEchoNotificationSnapshot(owner, {
    workspaceId: ENV_A,
    state: makeState(initialActions),
  });

  const coordinator = attachEchoNotifications({
    router,
    getClientSettings: () => ({
      notificationMode: mode,
      inAppNotificationsEnabled: inApp,
      ...(language !== undefined ? { language } : {}),
      ...(desktopPreview !== undefined ? { desktopNotificationPreview: desktopPreview } : {}),
    }),
    setNotificationBadge: (count) => {
      badges.push(count);
    },
    playNotificationSound: async (kind, shouldPlay) => {
      soundChecks.push(shouldPlay);
      if (shouldPlay()) sounds.push(kind);
    },
    toastManager: {
      add: (opts) => {
        const id = `toast-${(toastSeq += 1)}`;
        addedToasts.push({
          id,
          title: opts.title,
          description: opts.description,
          ...(opts.actionProps?.children !== undefined
            ? { actionLabel: opts.actionProps.children }
            : {}),
          ...(opts.actionProps?.onClick ? { onClick: opts.actionProps.onClick } : {}),
          ...(opts.onRemove ? { onRemove: opts.onRemove } : {}),
        });
        return id;
      },
      close: (id) => {
        closedToasts.push(id);
      },
    },
    isWindowsPlatform: () => windows,
    getProjects: () => [],
    getHiddenThreadKeys: () => new Set(),
    inProjectScope: () => true,
    isNativeThreadFocused: nativeFocused,
    getWatchedThread: (_, id) => watched.get(id) ?? null,
    isSnoozed: () => false,
    onWorkspaceSwitch,
  });

  return {
    owner,
    watched,
    nativeFocused,
    coordinator,
    badges,
    sounds,
    soundChecks,
    addedToasts,
    closedToasts,
    navigate,
    revealWindow,
    focusWindow,
    onWorkspaceSwitch,
    publish: (
      actions: ReadonlyArray<Action>,
      sessionOwner = owner,
      workspaceId = ENV_A,
      serverOffsetMs = 0,
    ) => {
      publishEchoNotificationSnapshot(sessionOwner, {
        workspaceId,
        serverOffsetMs,
        state: makeState(actions),
      });
    },
    publishState: (
      state: EchoClientState,
      sessionOwner = owner,
      workspaceId = ENV_A,
      serverOffsetMs = 0,
    ) => {
      publishEchoNotificationSnapshot(sessionOwner, {
        workspaceId,
        serverOffsetMs,
        state,
      });
    },
    setFocused: (value: boolean) => {
      focused = value;
    },
    setVisibility: (value: DocumentVisibilityState) => {
      visibility = value;
    },
    setMode: (next: typeof mode) => {
      mode = next;
      coordinator.syncSettings();
    },
    setInApp: (next: boolean) => {
      inApp = next;
      coordinator.syncSettings();
    },
    setLanguage: (next: string | undefined) => {
      language = next;
      coordinator.syncSettings();
    },
    setDesktopPreview: (next: "minimal" | "preview" | undefined) => {
      desktopPreview = next;
      coordinator.syncSettings();
    },
    setPath: (next: string) => {
      pathname = next;
      for (const listener of routeListeners) listener();
    },
    setWindows: (next: boolean) => {
      windows = next;
    },
    cleanup: () => {
      coordinator.dispose();
      publishEchoNotificationSnapshot(owner, null);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  FakeNotification.permission = "granted";
  FakeNotification.shouldThrow = false;
  FakeNotification.sent = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("echoNotificationCoordinator", () => {
  it("badges, chimes, and shows Windows silent OS notifications for new Actions and navigates on click", () => {
    const h = createHarness();
    try {
      const review = makeAction("act-review", { kind: "review", ask: "Review PR #42" });
      h.publish([review]);

      expect(h.sounds).toEqual(["completion"]);
      expect(h.badges).toEqual([1]);
      expect(FakeNotification.sent).toHaveLength(1);
      const notif = FakeNotification.sent[0]!;
      expect(notif.title).toBe("Echo");
      expect(notif.options.body).toBe("A review is ready");
      expect(notif.options.silent).toBe(true);
      expect(notif.options.tag).toHaveLength(16);
      expect(notif.options.requireInteraction).toBe(true);

      // Clicking notification focuses/reveals window and opens standard Action route.
      notif.dispatchEvent(new Event("click"));
      expect(h.focusWindow).toHaveBeenCalledTimes(1);
      expect(h.revealWindow).toHaveBeenCalledTimes(1);
      expect(h.navigate).toHaveBeenCalledWith({
        to: "/echo/actions/$actionId",
        params: { actionId: "act-review" },
      });

      // When currently in Orbit, clicking a new Action notification opens Orbit Action route.
      h.setPath("/echo/orbit");
      const approval = makeAction("act-appr", { kind: "approval", ask: "Run deploy" });
      h.publish([review, approval]);
      expect(h.sounds).toEqual(["completion", "input"]);
      expect(h.badges).toEqual([1, 2]);
      FakeNotification.sent[1]!.dispatchEvent(new Event("click"));
      expect(h.navigate).toHaveBeenLastCalledWith({
        to: "/echo/orbit/actions/$actionId",
        params: { actionId: "act-appr" },
      });
    } finally {
      h.cleanup();
    }
  });

  it("seeds silently before native setup and isolates delayed events across workspace changes", () => {
    const first = makeAction("existing");
    const h = createHarness([first]);
    try {
      expect(h.onWorkspaceSwitch).not.toHaveBeenCalled();
      expect(h.sounds).toEqual([]);
      const approval = makeAction("approval");
      h.publish([first, approval]);
      const notification = FakeNotification.sent[0]!;
      h.setFocused(true);
      const review = makeAction("review");
      h.publish([first, approval, review]);
      const toast = h.addedToasts[0]!;
      const envB = "env_b" as EnvironmentId;
      h.publish([approval, review, makeAction("existing-on-b")], h.owner, envB);
      expect(h.onWorkspaceSwitch).toHaveBeenCalledOnce();
      expect(h.badges).toEqual([1, 0]);
      expect(notification.close).toHaveBeenCalledOnce();
      expect(h.closedToasts).toEqual([toast.id]);
      expect(h.addedToasts).toHaveLength(1);
      expect(h.sounds).toHaveLength(2);
      expect(h.soundChecks.every((check) => !check())).toBe(true);
      notification.dispatchEvent(new Event("click"));
      toast.onClick?.();
      expect(h.navigate).not.toHaveBeenCalled();
      expect(h.focusWindow).not.toHaveBeenCalled();
    } finally {
      h.cleanup();
    }
  });

  it("retires Action alerts on access loss and silently rehydrates the same workspace", () => {
    const h = createHarness();
    try {
      const desktop = makeAction("desktop");
      const foreground = makeAction("foreground");
      h.publish([desktop]);
      const notification = FakeNotification.sent[0]!;
      h.setFocused(true);
      h.publish([desktop, foreground]);
      const toast = h.addedToasts[0]!;

      // An unavailable transport alone leaves the cached workspace accessible.
      publishEchoNotificationSnapshot(h.owner, {
        workspaceId: ENV_A,
        state: { ...makeState([desktop, foreground]), status: "unavailable", error: "Offline" },
      });
      expect(notification.close).not.toHaveBeenCalled();
      expect(h.closedToasts).toEqual([]);
      expect(h.badges).toEqual([1]);

      publishEchoNotificationSnapshot(h.owner, {
        workspaceId: ENV_A,
        state: { ...emptyEchoState(), status: "unavailable", error: "Access revoked" },
      });
      expect(notification.close).toHaveBeenCalledOnce();
      expect(h.closedToasts).toEqual([toast.id]);
      expect(h.badges).toEqual([1, 0]);

      const restored = [desktop, foreground, makeAction("during-revocation")];
      h.publish(restored);
      expect(h.addedToasts).toHaveLength(1);
      expect(h.sounds).toHaveLength(2);
      expect(h.soundChecks.every((check) => !check())).toBe(true);
      notification.dispatchEvent(new Event("click"));
      toast.onClick?.();
      expect(h.navigate).not.toHaveBeenCalled();
      expect(h.focusWindow).not.toHaveBeenCalled();

      h.publish([...restored, makeAction("new")]);
      expect(h.addedToasts).toHaveLength(2);
      expect(h.sounds).toHaveLength(3);
    } finally {
      h.cleanup();
    }
  });

  it("closes only the disabled channel and never replays existing Actions when re-enabled", () => {
    const h = createHarness();
    try {
      const desktop = makeAction("desktop");
      const foreground = makeAction("toast");
      h.publish([desktop]);
      h.setFocused(true);
      h.publish([desktop, foreground]);
      h.setInApp(false);
      expect(h.closedToasts).toEqual([h.addedToasts[0]!.id]);
      expect(h.badges).toEqual([1]);
      h.setMode("sound");
      expect(h.badges).toEqual([1, 0]);
      expect(FakeNotification.sent[0]!.close).toHaveBeenCalledOnce();
      h.setMode("off");
      h.publish([desktop, foreground, makeAction("while-off")]);
      h.setInApp(true);
      h.setMode("notifications-and-sound");
      expect(h.sounds).toHaveLength(2);
      expect(h.addedToasts).toHaveLength(1);
      expect(FakeNotification.sent).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it("reconciles newly private worker threads before the native shell is available", () => {
    const h = createHarness();
    try {
      const threadId = "orchestrator" as ThreadId;
      const action = makeAction("internal", {
        source: "t3_request",
        sourceRef: "req",
        environmentId: ENV_A,
        threadId,
      });
      publishEchoNotificationSnapshot(h.owner, {
        workspaceId: ENV_A,
        state: { ...makeState([action]), rootOrchestratorThreadId: threadId },
      });
      expect(h.onWorkspaceSwitch).toHaveBeenCalledOnce();
      expect(h.sounds).toEqual([]);
      expect(h.badges).toEqual([]);
      expect(FakeNotification.sent).toEqual([]);
    } finally {
      h.cleanup();
    }
  });

  it("keeps a single native approval alert and routes its click to the refreshed Action", () => {
    const h = createHarness();
    try {
      const first = makeAction("first", {
        source: "t3_request",
        sourceRef: "req",
        environmentId: ENV_A,
        threadId: "worker" as ThreadId,
      });
      h.publish([first]);
      const replacement = { ...first, id: "replacement" as ActionId };
      h.publish([{ ...first, status: "expired" }, replacement]);
      expect(h.badges).toEqual([1]);
      expect(FakeNotification.sent).toHaveLength(1);
      FakeNotification.sent[0]!.dispatchEvent(new Event("click"));
      expect(h.navigate).toHaveBeenCalledWith({
        to: "/echo/actions/$actionId",
        params: { actionId: replacement.id },
      });
    } finally {
      h.cleanup();
    }
  });

  it("removes mirrored foreground toasts on hidden threads or removed environments", () => {
    const h = createHarness();
    try {
      h.setFocused(true);
      const mirrored = makeAction("hidden", {
        source: "t3_request",
        sourceRef: "req",
        environmentId: ENV_A,
        threadId: "hidden" as ThreadId,
      });
      const other = { ...mirrored, id: "another" as ActionId, threadId: "other" as ThreadId };
      h.publish([mirrored, other, makeAction("unrelated")]);
      h.coordinator.reconcileHidden((key) => key === `${ENV_A}\u0000hidden`);
      expect(h.closedToasts).toEqual([h.addedToasts[0]!.id]);
      h.coordinator.pruneRemovedEnvironments(new Set());
      expect(h.closedToasts).toEqual([h.addedToasts[0]!.id, h.addedToasts[1]!.id]);
      publishEchoNotificationSnapshot(h.owner, null);
      expect(h.closedToasts).toEqual(h.addedToasts.map((toast) => toast.id));
    } finally {
      h.cleanup();
    }
  });

  it("still updates app icon badge when OS Notification permission is denied or constructor throws", () => {
    const h = createHarness();
    try {
      FakeNotification.permission = "denied";
      h.publish([makeAction("act-denied")]);
      expect(FakeNotification.sent).toHaveLength(0);
      expect(h.badges).toEqual([1]);

      FakeNotification.permission = "granted";
      FakeNotification.shouldThrow = true;
      h.publish([makeAction("act-denied"), makeAction("act-throws")]);
      expect(h.badges).toEqual([1, 2]);
    } finally {
      h.cleanup();
    }
  });

  it("preserves preference modes (off, sound, in-app) and active-Action focus suppression", () => {
    const h = createHarness();
    try {
      // Sound-only unfocused: plays sound, never badges or sends OS notification.
      h.setMode("sound");
      h.publish([makeAction("act-sound")]);
      expect(h.sounds).toEqual(["input"]);
      expect(h.badges).toEqual([]);
      expect(FakeNotification.sent).toHaveLength(0);

      // Focused with notificationMode="off" and inApp=true: shows in-app toast without sound/badge.
      h.setFocused(true);
      h.setMode("off");
      h.setInApp(true);
      const actToast = makeAction("act-toast");
      h.publish([makeAction("act-sound"), actToast]);
      expect(h.sounds).toEqual(["input"]);
      expect(h.badges).toEqual([]);
      expect(h.addedToasts).toHaveLength(1);

      // Navigating onto that Action automatically closes its open toast.
      h.setPath("/echo/actions/act-toast");
      expect(h.closedToasts).toContain(h.addedToasts[0]!.id);

      // Already viewing an Action suppresses its toast.
      h.setPath("/echo/orbit/actions/act-viewed");
      h.publish([makeAction("act-sound"), actToast, makeAction("act-viewed")]);
      expect(h.addedToasts).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  it.each(["resolved", "expired", "snoozed", "dismissed"] as const)(
    "retires delayed native sounds, clicks and toasts when Echo says %s first",
    (status) => {
      const h = createHarness();
      try {
        const id = "worker" as ThreadId;
        const state = {
          thread: { id, projectId: "p", archivedAt: null, deletedAt: null, latestRun: null },
          status: "approval",
          attention: "approval:req",
          requestId: "req",
          settled: false,
          completedAt: null,
        };
        h.watched.set(id, state);
        const coordinator = h.coordinator;
        const current = coordinator.recordNativePresented(ENV_A, state, "input", null, true);
        coordinator.trackNativeToast("native", current);
        expect(current()).toBe(true);
        h.publish([
          makeAction("mirror", {
            source: "t3_request",
            sourceRef: "req",
            threadId: id,
            environmentId: ENV_A,
            status,
          }),
        ]);
        expect(current()).toBe(false);
        expect(h.closedToasts).toEqual(["native"]);
        expect(h.badges).toEqual([1, 0]);
        expect(coordinator.shouldPresentNative(ENV_A, state, "input")).toBe(false);
        expect(
          coordinator.shouldPresentNative(
            ENV_A,
            { ...state, requestId: "next", attention: "approval:next" },
            "input",
          ),
        ).toBe(true);
      } finally {
        h.cleanup();
      }
    },
  );

  it.each([0, 3600000, -3600000])(
    "uses the host deadline to clear supervised alerts with clock offset %d",
    async (offset) => {
      vi.setSystemTime(T0 - offset);
      const h = createHarness();
      try {
        const assist = makeAction("act-assist", {
          createdAt: new Date(T0).toISOString() as IsoDateTime,
          effect: {
            kind: "launch_thread",
            environmentId: ENV_A,
            projectId: "proj_work" as ProjectId,
            prompt: "help",
            supervisedAssistance: true,
            purpose: "helper",
          },
        });
        h.publish([assist], h.owner, ENV_A, offset);
        expect(h.badges).toEqual([1]);
        expect(FakeNotification.sent).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(ASSISTANCE_TTL_MS - 1);
        expect(h.badges).toEqual([1]);

        await vi.advanceTimersByTimeAsync(1);
        expect(h.badges).toEqual([1, 0]);
        expect(FakeNotification.sent[0]!.close).toHaveBeenCalledTimes(1);
        expect(h.soundChecks[0]!()).toBe(false);
        FakeNotification.sent[0]!.dispatchEvent(new Event("click"));
        expect(h.navigate).not.toHaveBeenCalled();
      } finally {
        h.cleanup();
      }
    },
  );

  it.each(["approval", "input", "request", "failed", "limited"] as const)(
    "redacts a native-first %s even with previews enabled and redirects only its exact mirror",
    (status) => {
      const h = createHarness();
      try {
        h.setDesktopPreview("preview");
        h.setLanguage("fr-FR");
        const desktop = status !== "input" && status !== "request";
        h.setFocused(!desktop);
        if (!desktop) h.setPath("/echo/orbit");
        const { state, action } = nativeDecision(status);
        h.watched.set(state.thread.id, state);
        const { coordinator } = h;
        expect(coordinator.shouldPresentNative(ENV_A, state, "input")).toBe(true);
        const preview = coordinator.nativeAttentionPreview("input")!;
        expect(preview).toEqual({
          title: "Echo",
          body: "Une décision demande votre attention",
          open: "Ouvrir",
        });
        expect(coordinator.nativeAttentionPreview("completion")).toBeNull();
        const notification = desktop
          ? new Notification(preview.title!, { body: preview.body })
          : null;
        const current = coordinator.recordNativePresented(
          ENV_A,
          state,
          "input",
          notification,
          desktop,
        );
        if (!desktop) coordinator.trackNativeToast("native", current);
        expect(coordinator.openMirroredAction(ENV_A, state, "input", desktop)).toBe(false);
        h.publish([action]);
        expect(h.addedToasts).toHaveLength(0);
        expect(FakeNotification.sent).toHaveLength(desktop ? 1 : 0);
        expect(h.sounds).toEqual([]);
        expect(current()).toBe(true);
        expect(coordinator.openMirroredAction(ENV_A, state, "input", desktop)).toBe(true);
        expect(h.navigate).toHaveBeenCalledWith({
          to: desktop ? "/echo/actions/$actionId" : "/echo/orbit/actions/$actionId",
          params: { actionId: action.id },
        });
        expect(h.revealWindow).toHaveBeenCalledTimes(desktop ? 1 : 0);
        // An old click must not fall through to a worker after access disappears.
        h.publish([]);
        expect(current()).toBe(false);
        if (desktop) expect(FakeNotification.sent[0]!.close).toHaveBeenCalledTimes(1);
        else expect(h.closedToasts).toEqual(["native"]);
      } finally {
        h.cleanup();
      }
    },
  );

  it("does not suppress the first visible alert after a badge-only native update", () => {
    const h = createHarness();
    try {
      h.setMode("notifications");
      const { state, action } = nativeDecision("input");
      h.watched.set(state.thread.id, state);
      // The OS denied the notification. No sound or toast was presented.
      h.coordinator.recordNativePresented(ENV_A, state, "input", null, true);
      expect(h.badges).toEqual([1]);
      h.setFocused(true);
      h.publish([action]);
      expect(h.addedToasts).toHaveLength(1);
      expect(h.badges).toEqual([1]);
      expect(h.sounds).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("keeps the active native thread or popout quiet when the Action arrives first", () => {
    const h = createHarness();
    try {
      h.setMode("notifications");
      const { state, action } = nativeDecision("input");
      h.watched.set(state.thread.id, state);
      h.nativeFocused.mockReturnValue(true);
      h.publish([action]);
      expect(FakeNotification.sent).toHaveLength(0);
      expect(h.badges).toEqual([]);
      expect(h.coordinator.shouldPresentNative(ENV_A, state, "input")).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it.each([true, false])(
    "retains a visible decision through late thread hydration, then revokes it on archive (focused=%s)",
    (focused) => {
      const h = createHarness();
      try {
        h.setFocused(focused);
        h.setDesktopPreview("preview");
        const { state, action } = nativeDecision("input");
        const safe = { ...action, steps: [], ask: "Which day?" };
        h.publish([safe]);
        const desktop = FakeNotification.sent[0];
        const toast = h.addedToasts[0];
        expect(focused ? toast!.title : desktop!.title).toBe("Alpha");
        for (const title of ["Untitled thread", "Guide review", "Updated guide review"]) {
          h.watched.set(state.thread.id, { ...state, thread: { ...state.thread, title } });
          h.coordinator.reconcileNativeEnvironment(ENV_A, h.watched, T0);
        }
        expect(h.closedToasts).toEqual([]);
        if (desktop) expect(desktop.close).not.toHaveBeenCalled();
        expect(h.sounds).toEqual(["input"]);
        expect(FakeNotification.sent.length + h.addedToasts.length).toBe(1);

        h.watched.set(state.thread.id, {
          ...state,
          thread: { ...state.thread, archivedAt: new Date(T0).toISOString() },
        });
        h.coordinator.reconcileNativeEnvironment(ENV_A, h.watched, T0);
        if (desktop) {
          expect(desktop.close).toHaveBeenCalledTimes(1);
          desktop.dispatchEvent(new Event("click"));
        } else {
          expect(h.closedToasts).toEqual([toast!.id]);
          toast!.onClick?.();
        }
        expect(h.navigate).not.toHaveBeenCalled();
      } finally {
        h.cleanup();
      }
    },
  );

  it("shows distinct authorized subjects in focused toasts and minimal private desktop previews in background (#33)", () => {
    const h = createHarness();
    try {
      const guideThread = "thread_guide" as ThreadId;
      const glossaryThread = "thread_glossary" as ThreadId;
      h.watched.set(guideThread, {
        thread: {
          id: guideThread,
          projectId: "proj_1",
          title: "Guide review",
          archivedAt: null,
          deletedAt: null,
          latestRun: null,
        },
        status: "waiting",
        attention: "input:req_guide",
        requestId: "req_guide",
        settled: false,
        completedAt: null,
      });
      h.watched.set(glossaryThread, {
        thread: {
          id: glossaryThread,
          projectId: "proj_1",
          title: "Glossary draft",
          archivedAt: null,
          deletedAt: null,
          latestRun: null,
        },
        status: "waiting",
        attention: "input:req_glossary",
        requestId: "req_glossary",
        settled: false,
        completedAt: null,
      });

      const guideAction = makeAction("act-guide", {
        source: "t3_request",
        sourceRef: "req_guide",
        environmentId: ENV_A,
        threadId: guideThread,
        kind: "input",
        ask: "Which day?",
        evidence: [
          {
            kind: "excerpt",
            title: "Internal note",
            markdown: "Evidence secret phrase",
            provenance: { source: "t3_thread", readAt: new Date(T0).toISOString() as IsoDateTime },
          },
        ],
      });
      const glossaryAction = makeAction("act-glossary", {
        source: "t3_request",
        sourceRef: "req_glossary",
        environmentId: ENV_A,
        threadId: glossaryThread,
        kind: "input",
        ask: "Which day?",
      });

      // Focused: distinct authorized subjects + concise decision + "Open decision" CTA.
      h.setFocused(true);
      h.publish([guideAction, glossaryAction]);
      expect(h.addedToasts).toHaveLength(2);
      expect(h.addedToasts[0]).toMatchObject({
        title: "Guide review",
        description: "Which day?",
        actionLabel: "Open decision",
      });
      expect(h.addedToasts[1]).toMatchObject({
        title: "Glossary draft",
        description: "Which day?",
        actionLabel: "Open decision",
      });
      expect(String(h.addedToasts[0]!.description)).not.toContain("Evidence secret phrase");

      // Background: minimal private desktop preview leaks no question, source, evidence, answers, or IDs.
      h.setFocused(false);
      const grouped = makeAction("act-grouped", {
        source: "t3_request",
        sourceRef: "req_grouped",
        environmentId: ENV_A,
        threadId: guideThread,
        kind: "input",
        ask: "Guide review · Include guide examples? + 1 more",
        steps: [
          {
            id: "s1",
            kind: "choice",
            heading: "Question",
            question: "Include guide examples?",
            choices: [{ label: "Yes" }, { label: "No" }],
          },
          {
            id: "s2",
            kind: "choice",
            heading: "Question",
            question: "Share a preview?",
            choices: [{ label: "Yes" }, { label: "No" }],
          },
        ],
        resolution: { answers: { s1: "Yes" } },
      });
      h.publish([guideAction, glossaryAction, grouped]);
      expect(FakeNotification.sent).toHaveLength(1);
      const desktop = FakeNotification.sent[0]!;
      expect(desktop.title).toBe("Echo");
      expect(desktop.options.body).toBe("A decision needs your attention");
      const desktopText = `${desktop.title} ${desktop.options.body}`;
      for (const forbidden of [
        "Guide review",
        "Alpha",
        "Include guide examples",
        "Share a preview",
        "act-grouped",
        "thread_guide",
        "req_grouped",
        "Yes",
      ]) {
        expect(desktopText).not.toContain(forbidden);
      }

      // Focused grouped input shows subject + first label + count without duplicating subject.
      h.setFocused(true);
      const groupedFocused = makeAction("act-grouped-focused", {
        ...grouped,
        id: "act-grouped-focused" as ActionId,
        sourceRef: "req_grouped_2",
        dedupeKey: "dk:grouped_2",
      });
      h.publish([guideAction, glossaryAction, grouped, groupedFocused]);
      expect(h.addedToasts[2]).toMatchObject({
        title: "Guide review",
        description: "Include guide examples? + 1 more",
        actionLabel: "Open decision",
      });
    } finally {
      h.cleanup();
    }
  });

  it("localizes in-app and minimal desktop notifications in French, bounds 491-char prompts, and handles unidentified sources", () => {
    const h = createHarness();
    try {
      h.setLanguage("fr");
      const longPrompt =
        "Veuillez confirmer quelles sections du guide de publication doivent rester dans le résumé public alpha après avoir vérifié les permissions de l'espace, les compteurs de la barre latérale, les règles de confidentialité des notifications bureau, les libellés français, les raccourcis clavier et la mise en forme de l'historique enregistré sur ordinateur et navigateur afin que chaque relecteur puisse valider la portée exacte sans répéter les vérifications manuelles restantes avant sortie ?";
      expect(longPrompt.length).toBeGreaterThanOrEqual(480);

      // Unidentified source (no Space, no thread) in French while focused.
      h.setFocused(true);
      const longUnidentified = makeAction("act-long-fr", {
        spaceId: null,
        kind: "input",
        ask: longPrompt,
      });
      const groupedFr = makeAction("act-group-fr", {
        spaceId: null,
        source: "t3_request",
        kind: "input",
        ask: "Question",
        steps: [
          { id: "q1", kind: "text", heading: "Question", question: "Inclure des exemples ?" },
          { id: "q2", kind: "text", heading: "Question", question: "Partager un aperçu ?" },
        ],
      });
      h.publish([longUnidentified, groupedFr]);
      expect(h.addedToasts[0]).toMatchObject({
        title: "Décision requise",
        actionLabel: "Ouvrir la décision",
      });
      expect(String(h.addedToasts[0]!.description).length).toBeLessThanOrEqual(98);
      expect(String(h.addedToasts[0]!.description).endsWith("…")).toBe(true);
      expect(h.addedToasts[1]).toMatchObject({
        title: "Décision requise",
        description: "Inclure des exemples ? + 1 autre",
        actionLabel: "Ouvrir la décision",
      });

      // Background in French stays minimal and private even for the 491-char prompt.
      h.setFocused(false);
      h.publish([
        longUnidentified,
        groupedFr,
        makeAction("act-bg-fr", { spaceId: null, kind: "input", ask: longPrompt }),
      ]);
      expect(FakeNotification.sent).toHaveLength(1);
      expect(FakeNotification.sent[0]!.title).toBe("Echo");
      expect(FakeNotification.sent[0]!.options.body).toBe("Une décision demande votre attention");
    } finally {
      h.cleanup();
    }
  });

  it("keeps unpublished issue drafts and their destinations out of desktop previews", () => {
    const h = createHarness();
    try {
      h.setDesktopPreview("preview");
      h.publish([
        makeAction("act-draft", {
          source: "engine",
          kind: "review",
          dedupeKey: `issue-draft:${SPACE_1}:content:abc`,
          sourceRef: "github.com/example/project",
          ask: "Review GitHub issue draft for github.com/example/project",
          summary: "Private reproduction details",
        }),
      ]);
      expect(FakeNotification.sent).toHaveLength(1);
      expect(FakeNotification.sent[0]!.title).toBe("Echo");
      expect(FakeNotification.sent[0]!.options.body).toBe("A decision needs your attention");
    } finally {
      h.cleanup();
    }
  });

  it("keeps private and native-only Actions minimal on desktop even with opt-in previews, and closes stale rich alerts on change", () => {
    const h = createHarness();
    try {
      const threadId = "thread_priv" as ThreadId;
      h.watched.set(threadId, {
        thread: {
          id: threadId,
          projectId: "proj_1",
          title: "Deploy setup",
          archivedAt: null,
          deletedAt: null,
          latestRun: null,
        },
        status: "waiting",
        attention: "input:req_priv",
        requestId: "req_priv",
        settled: false,
        completedAt: null,
      });

      // Explicit opt-in enables richer desktop previews ONLY for safe public content.
      h.setDesktopPreview("preview");
      const safePublic = makeAction("act-safe", {
        source: "t3_request",
        sourceRef: "req_safe",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Choose the publication day",
      });
      const secretAction = makeAction("act-secret", {
        source: "t3_request",
        sourceRef: "req_priv",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Enter production token",
        steps: [
          { id: "sec", kind: "secret", heading: "Token", question: "Paste production API key" },
        ],
      });
      const nativeOnlyAction = makeAction("act-native", {
        source: "t3_request",
        sourceRef: "req_nat",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Continue in worker thread",
        steps: [
          { id: "nat", kind: "native", heading: "Native", question: "Internal native prompt" },
        ],
      });
      h.publish([safePublic, secretAction, nativeOnlyAction]);

      expect(FakeNotification.sent).toHaveLength(3);
      expect(FakeNotification.sent[0]!.title).toBe("Deploy setup");
      expect(FakeNotification.sent[0]!.options.body).toBe("Choose the publication day");
      expect(FakeNotification.sent[1]!.title).toBe("Echo");
      expect(FakeNotification.sent[1]!.options.body).toBe("A decision needs your attention");
      expect(FakeNotification.sent[2]!.title).toBe("Echo");
      expect(FakeNotification.sent[2]!.options.body).toBe("A decision needs your attention");

      // If the safe Action downgrades to a secret step before click, the rich desktop alert closes and refuses click.
      const downgraded = {
        ...safePublic,
        steps: [{ id: "sec", kind: "secret" as const, heading: "Token", question: "API key" }],
      };
      h.publish([downgraded, secretAction, nativeOnlyAction]);
      expect(FakeNotification.sent[0]!.close).toHaveBeenCalledTimes(1);
      FakeNotification.sent[0]!.dispatchEvent(new Event("click"));
      expect(h.navigate).not.toHaveBeenCalled();

      // Focused: private & native-only toasts show safe copy without leaking prompt text.
      h.setFocused(true);
      const focusedSecret = makeAction("act-focused-secret", {
        ...secretAction,
        id: "act-focused-secret" as ActionId,
        sourceRef: "req_priv_2",
        dedupeKey: "dk:priv_2",
      });
      const focusedPublic = makeAction("act-focused-edit", {
        source: "t3_request",
        sourceRef: "req_edit",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Ship on Tuesday?",
      });
      h.publish([downgraded, secretAction, nativeOnlyAction, focusedSecret, focusedPublic]);
      expect(h.addedToasts[0]).toMatchObject({
        title: "Deploy setup",
        description: "Private step in worker thread",
        actionLabel: "Open decision",
      });
      expect(String(h.addedToasts[0]!.description)).not.toContain("API key");
      expect(h.addedToasts[1]).toMatchObject({
        title: "Deploy setup",
        description: "Ship on Tuesday?",
      });

      // Editing the open Action in place closes the stale toast and blocks stale clicks.
      h.publish([
        downgraded,
        secretAction,
        nativeOnlyAction,
        focusedSecret,
        { ...focusedPublic, ask: "Ship on Friday?" },
      ]);
      expect(h.closedToasts).toContain(h.addedToasts[1]!.id);
      h.addedToasts[1]!.onClick?.();
      expect(h.navigate).not.toHaveBeenCalled();

      // Clicking a fresh focused toast inside Orbit routes to Orbit's Action page.
      h.setPath("/echo/orbit");
      const orbitToastAction = makeAction("act-orbit-toast", {
        source: "t3_request",
        sourceRef: "req_orbit_toast",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Confirm launch notes?",
      });
      h.publish([
        downgraded,
        secretAction,
        nativeOnlyAction,
        focusedSecret,
        { ...focusedPublic, ask: "Ship on Friday?" },
        orbitToastAction,
      ]);
      h.addedToasts[2]!.onClick?.();
      expect(h.navigate).toHaveBeenCalledWith({
        to: "/echo/orbit/actions/$actionId",
        params: { actionId: "act-orbit-toast" },
      });

      // Toggling desktop preview back to minimal closes an open rich desktop alert immediately.
      h.setFocused(false);
      const richDesktop = makeAction("act-rich-toggle", {
        source: "t3_request",
        sourceRef: "req_rich_toggle",
        environmentId: ENV_A,
        threadId,
        kind: "input",
        ask: "Approve release checklist?",
      });
      h.publish([
        downgraded,
        secretAction,
        nativeOnlyAction,
        focusedSecret,
        { ...focusedPublic, ask: "Ship on Friday?" },
        orbitToastAction,
        richDesktop,
      ]);
      const richNotif = FakeNotification.sent.at(-1)!;
      expect(richNotif.title).toBe("Deploy setup");
      expect(richNotif.options.body).toBe("Approve release checklist?");
      h.setDesktopPreview("minimal");
      expect(richNotif.close).toHaveBeenCalledTimes(1);
    } finally {
      h.cleanup();
    }
  });

  it("keeps hydrated recovery subjects and excerpts off the desktop under rich previews", () => {
    const h = createHarness();
    try {
      h.setFocused(false);
      h.setDesktopPreview("preview");
      h.publish([
        makeAction("recovery-desktop", {
          source: "engine",
          kind: "failed",
          dedupeKey: "worker-recovery:batch",
          ask: "Review unfinished work in PrivateExample?",
          summary: "PrivateExample excerpt.",
          options: [
            { id: "retry", label: "Return for review" },
            { id: "dismiss", label: "Close without another review" },
          ],
        }),
      ]);
      const notice = FakeNotification.sent.at(-1)!;
      expect(notice.title).toBe("Echo");
      expect(notice.options.body).not.toContain("PrivateExample");
    } finally {
      h.cleanup();
    }
  });

  it("localizes engine system asks in notifications across EN/FR app and conversation pairs while preserving provider wording", () => {
    const h = createHarness();
    try {
      h.setFocused(true);

      // 1. French app + neutral Space + English-stored worker recovery -> French chrome + French localized ask
      h.setLanguage("fr");
      const recovery = makeAction("act-rec-fr", {
        source: "engine",
        kind: "failed",
        dedupeKey: "worker-recovery:batch",
        ask: "Review unfinished work from 2 reports?",
        summary: "After two reviews, the Orchestrator still has unassigned work.",
        options: [
          { id: "retry", label: "Return for review" },
          { id: "dismiss", label: "Close without another review" },
        ],
      });
      h.publish([recovery]);
      expect(h.addedToasts[0]).toMatchObject({
        title: "Alpha",
        description: "Réexaminer les tâches en attente de 2 rapports ?",
        actionLabel: "Ouvrir la décision",
      });

      // 2. French app + English preference proposal & native provider request -> French chrome, English decision/provider text
      const enPref = makeAction("act-en-pref", {
        source: "engine",
        kind: "approval",
        dedupeKey: "proposal:pref:en",
        proposal: { kind: "preference", text: "Prefer short summaries." },
        ask: "Save this Space preference?",
        summary:
          "Prefer short summaries.\n\nThis guides the orchestrator. It cannot change permissions.",
      });
      const nativeEn = makeAction("act-native-en", {
        source: "t3_request",
        sourceRef: "req_native_en",
        kind: "input",
        ask: "Which target branch should we use?",
      });
      h.publish([recovery, enPref, nativeEn]);
      expect(h.addedToasts[1]).toMatchObject({
        title: "Alpha",
        description: "Save this Space preference?",
        actionLabel: "Ouvrir la décision",
      });
      expect(h.addedToasts[2]).toMatchObject({
        title: "Alpha",
        description: "Which target branch should we use?",
        actionLabel: "Ouvrir la décision",
      });

      // 3. English app + French preference proposal (legacy English-stored ask) -> English chrome + French decision text
      h.setLanguage("en");
      const frPref = makeAction("act-fr-pref", {
        source: "engine",
        kind: "approval",
        dedupeKey: "proposal:pref:fr",
        proposal: { kind: "preference", text: "Privilégier les résumés courts." },
        ask: "Save this Space preference?",
        summary:
          "Privilégier les résumés courts.\n\nThis guides the orchestrator. It cannot change permissions.",
      });
      h.publish([recovery, enPref, nativeEn, frPref]);
      expect(h.addedToasts[3]).toMatchObject({
        title: "Alpha",
        description: "Enregistrer cette préférence pour cet espace ?",
        actionLabel: "Open decision",
      });

      // Opt-in rich desktop preview also respects localized engine asks in a neutral Space
      h.setFocused(false);
      h.setLanguage("fr");
      h.setDesktopPreview("preview");
      const recoveryBg = makeAction("act-rec-bg", {
        ...recovery,
        id: "act-rec-bg" as ActionId,
        dedupeKey: "worker-recovery:bg",
      });
      h.publish([recovery, recoveryBg]);
      const desktopNotif = FakeNotification.sent.at(-1)!;
      expect(desktopNotif.title).toBe("Alpha");
      expect(desktopNotif.options.body).toBe("Réexaminer les tâches en attente de 2 rapports ?");
    } finally {
      h.cleanup();
    }
  });
});
