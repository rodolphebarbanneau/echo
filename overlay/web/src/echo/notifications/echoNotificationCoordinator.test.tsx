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
    onClick?: () => void;
    onRemove?: () => void;
  }> = [];
  const closedToasts: string[] = [];
  const revealWindow = vi.fn(() => Promise.resolve());
  const focusWindow = vi.fn();
  const onWorkspaceSwitch = vi.fn();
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
    getClientSettings: () => ({ notificationMode: mode, inAppNotificationsEnabled: inApp }),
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
    getWatchedThread: (_, id) => watched.get(id) ?? null,
    isSnoozed: () => false,
    onWorkspaceSwitch,
  });

  return {
    owner,
    watched,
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
      expect(notif.title).toBe("Review ready");
      expect(notif.options.body).toBe("Review PR #42");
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
});
