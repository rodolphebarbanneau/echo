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
import { describe, expect, it, vi } from "vite-plus/test";
import {
  actionExpirationDeadlineMs,
  actionSoundKind,
  canonicalActionAttentionKey,
  canonicalNativeAttentionKey,
  createUnifiedNotificationTracker,
  isActionExpiredAt,
  isHiddenNativeThread,
  linkedNativeAttentionForAction,
  type EchoVisibilityContext,
  type NativeProjectLike,
  type NativeThreadSnapshot,
} from "./attentionLifecycle";

const T0 = Date.parse("2026-09-13T07:00:00.000Z");
const ENV_A = "env_a" as EnvironmentId;
const ENV_B = "env_b" as EnvironmentId;
const THR_1 = "thr_1" as ThreadId;
const THR_2 = "thr_2" as ThreadId;
const SPACE_1 = "space_1" as SpaceId;

function makeSpace(id: SpaceId, status: Space["status"] = "active"): Space {
  return {
    id,
    name: `Space ${id}`,
    description: "",
    status,
    orchestratorThreadId: null,
    createdAt: new Date(T0).toISOString() as IsoDateTime,
    updatedAt: new Date(T0).toISOString() as IsoDateTime,
  } as Space;
}

function makeAction(
  id: string,
  overrides: Partial<Action> & { readonly expiresAt?: string | null } = {},
): Action {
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
    ask: `Ask ${id}`,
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

function makeEchoState(
  input: {
    readonly hydrated?: boolean;
    readonly actions?: ReadonlyArray<Action>;
    readonly spaces?: ReadonlyArray<Space>;
    readonly rootOrchestratorThreadId?: ThreadId | null;
    readonly otherWorkspaceHosts?: ReadonlySet<string>;
    readonly masterEnvironmentId?: EnvironmentId;
  } = {},
): EchoClientState {
  const base = emptyEchoState();
  return {
    ...base,
    hydrated: input.hydrated ?? true,
    status: "connected",
    hello: input.masterEnvironmentId
      ? ({ masterEnvironmentId: input.masterEnvironmentId } as EchoClientState["hello"])
      : null,
    rootOrchestratorThreadId: input.rootOrchestratorThreadId ?? null,
    spaces: new Map((input.spaces ?? [makeSpace(SPACE_1)]).map((s) => [s.id, s])),
    actions: new Map((input.actions ?? []).map((a) => [a.id, a])),
    ...(input.otherWorkspaceHosts ? { otherWorkspaceHosts: input.otherWorkspaceHosts } : {}),
  };
}

function makeVisibility(overrides: Partial<EchoVisibilityContext> = {}): EchoVisibilityContext {
  return {
    projects: [
      {
        environmentId: ENV_A,
        id: "proj_work",
        title: "Work Repo",
        workspaceRoot: "/repos/work",
      },
    ],
    hiddenThreadKeys: new Set(),
    inProjectScope: () => true,
    getNativeThread: () => null,
    ...overrides,
  };
}

function makeNativeThread(overrides: Partial<NativeThreadSnapshot> = {}): NativeThreadSnapshot {
  return {
    environmentId: ENV_A,
    threadId: THR_1,
    projectId: "proj_work",
    archivedAt: null,
    deletedAt: null,
    visitedAtMs: Number.NEGATIVE_INFINITY,
    attention: null,
    settled: false,
    snoozed: false,
    ...overrides,
  };
}

describe("attentionLifecycle canonical keys and expiration", () => {
  it("unifies mirrored native requests, diagnostic waits, and failed runs with Echo Actions", () => {
    expect(
      canonicalNativeAttentionKey({
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        status: "approval",
        requestId: "req-1",
        runId: "run-1",
      }),
    ).toBe(
      canonicalActionAttentionKey(
        ENV_A,
        makeAction("act-1", {
          source: "t3_request",
          sourceRef: "req-1",
          environmentId: ENV_A,
          threadId: THR_1,
        }),
      ),
    );

    expect(
      canonicalNativeAttentionKey({
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        status: "input",
        requestId: null,
        runId: "run-1",
      }),
    ).toBe(
      canonicalActionAttentionKey(
        ENV_A,
        makeAction("act-wait", {
          source: "t3_workflow",
          sourceRef: "waiting:run-1",
          environmentId: ENV_A,
          threadId: THR_1,
        }),
      ),
    );

    expect(
      canonicalNativeAttentionKey({
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        status: "failed",
        requestId: null,
        runId: "run-9",
      }),
    ).toBe(
      canonicalActionAttentionKey(
        ENV_A,
        makeAction("act-fail", {
          source: "engine",
          kind: "failed",
          sourceRef: "run-9",
          dedupeKey: `failed:["${ENV_A}","${THR_1}"]:run-9`,
          environmentId: ENV_A,
          threadId: THR_1,
        }),
      ),
    );

    expect(actionSoundKind(makeAction("a", { kind: "review" }))).toBe("completion");
    expect(actionSoundKind(makeAction("b", { kind: "approval" }))).toBe("input");
    expect(actionSoundKind(makeAction("c", { kind: "input" }))).toBe("input");
    expect(actionSoundKind(makeAction("d", { kind: "failed" }))).toBe("input");
  });

  it("handles server expired status, supervised assistance 15-min TTL, and optional explicit expiresAt", () => {
    const assist = makeAction("assist", {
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
    expect(actionExpirationDeadlineMs(assist)).toBe(T0 + ASSISTANCE_TTL_MS);
    expect(isActionExpiredAt(assist, T0 + ASSISTANCE_TTL_MS - 1)).toBe(false);
    expect(isActionExpiredAt(assist, T0 + ASSISTANCE_TTL_MS)).toBe(true);
    // A client clock behind the host must still show a just-created request.
    expect(isActionExpiredAt(assist, T0 - 1)).toBe(false);

    const explicit = makeAction("exp", {
      expiresAt: new Date(T0 + 60_000).toISOString(),
    });
    expect(actionExpirationDeadlineMs(explicit)).toBe(T0 + 60_000);
    expect(isActionExpiredAt(explicit, T0 + 59_999)).toBe(false);
    expect(isActionExpiredAt(explicit, T0 + 60_000)).toBe(true);

    expect(isActionExpiredAt(makeAction("done", { status: "expired" }), T0)).toBe(true);
  });

  it("isolates structured request identities and diagnostic waits from different runs", () => {
    const request = {
      environmentId: ENV_A,
      threadId: THR_1,
      kind: "input" as const,
      status: "approval",
      requestId: "suffix:req",
      runId: "run-1",
    };
    expect(canonicalNativeAttentionKey(request)).not.toBe(
      canonicalNativeAttentionKey({
        ...request,
        threadId: `${THR_1}:suffix` as ThreadId,
        requestId: "req",
      }),
    );
    const waiting = { ...request, requestId: null };
    expect(canonicalNativeAttentionKey(waiting)).not.toBe(
      canonicalNativeAttentionKey({ ...waiting, runId: "run-2" }),
    );
  });
});

describe("createUnifiedNotificationTracker lifecycle", () => {
  it("establishes silent startup baseline and alerts once for new Actions without replay on reconnect", () => {
    const tracker = createUnifiedNotificationTracker();
    const session = Symbol("wsA");
    const existing = makeAction("existing");

    // Initial hydration: silent baseline, no alerts.
    const first = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [existing] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    expect(first.alerts).toEqual([]);
    expect(first.badgeCount).toBe(0);

    // Brand new open Action arrives.
    const added = makeAction("added", { kind: "review" });
    const second = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [existing, added] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 1_000,
    });
    expect(second.alerts.map((a) => a.id)).toEqual(["added"]);

    const closeAction = vi.fn();
    const recorded = tracker.recordActionPresented(
      {
        canonicalKey: canonicalActionAttentionKey(ENV_A, added),
        workspaceKey: ENV_A,
        actionId: added.id,
        expiresAtMs: null,
        linkedThread: null,
        closeNotification: closeAction,
      },
      { trackPending: true },
    );
    expect(recorded.badgeCount).toBe(1);

    // Reconnect with same snapshot does not replay sound/alert or double-count.
    const reconnected = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [existing, added] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 2_000,
    });
    expect(reconnected.alerts).toEqual([]);
    expect(reconnected.badgeCount).toBe(1);

    // Resolving Action clears badge and closes OS notification immediately.
    const resolved = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({
        actions: [existing, makeAction("added", { kind: "review", status: "resolved" })],
      }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 3_000,
    });
    expect(resolved.closedActionIds).toEqual(["added"]);
    expect(resolved.badgeCount).toBe(0);
    expect(resolved.badgeChanged).toBe(true);
    expect(closeAction).toHaveBeenCalledTimes(1);
  });

  it("deduplicates mirrored native request + Echo Action in BOTH arrival orders and handles refreshNativeApproval", () => {
    // Order A: Native first -> Echo Action second.
    const trackerA = createUnifiedNotificationTracker();
    const sessionA = Symbol("wsA");
    trackerA.observeEchoSnapshot({
      sessionToken: sessionA,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });

    const nativeKey = canonicalNativeAttentionKey({
      environmentId: ENV_A,
      threadId: THR_1,
      kind: "input",
      status: "approval",
      requestId: "req-1",
      runId: "run-1",
    });
    expect(trackerA.shouldPresentNative(nativeKey)).toBe(true);
    const closeNative = vi.fn();
    expect(
      trackerA.recordNativePresented(
        {
          canonicalKey: nativeKey,
          environmentId: ENV_A,
          threadId: THR_1,
          kind: "input",
          attention: "approval:req-1",
          visitedAtMs: Number.NEGATIVE_INFINITY,
          closeNotification: closeNative,
        },
        { trackPending: true },
      ).badgeCount,
    ).toBe(1);

    const mirrored = makeAction("act-req-1", {
      source: "t3_request",
      sourceRef: "req-1",
      environmentId: ENV_A,
      threadId: THR_1,
    });
    const echoAfterNative = trackerA.observeEchoSnapshot({
      sessionToken: sessionA,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 100,
    });
    // No duplicate alert, badge remains 1!
    expect(echoAfterNative.alerts).toEqual([]);
    expect(echoAfterNative.badgeCount).toBe(1);

    // Atomic refreshNativeApproval (act-req-1 -> expired, act-req-1b -> open with same sourceRef) keeps badge at 1 with no re-alert!
    const refreshed = trackerA.observeEchoSnapshot({
      sessionToken: sessionA,
      workspaceKey: ENV_A,
      state: makeEchoState({
        actions: [
          makeAction("act-req-1", {
            source: "t3_request",
            sourceRef: "req-1",
            environmentId: ENV_A,
            threadId: THR_1,
            status: "expired",
          }),
          makeAction("act-req-1b", {
            source: "t3_request",
            sourceRef: "req-1",
            environmentId: ENV_A,
            threadId: THR_1,
            status: "open",
          }),
        ],
      }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 200,
    });
    expect(refreshed.alerts).toEqual([]);
    expect(refreshed.badgeCount).toBe(1);
    expect(closeNative).not.toHaveBeenCalled();

    // Order B: Echo Action first -> Native second.
    const trackerB = createUnifiedNotificationTracker();
    const sessionB = Symbol("wsB");
    trackerB.observeEchoSnapshot({
      sessionToken: sessionB,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    const echoFirst = trackerB.observeEchoSnapshot({
      sessionToken: sessionB,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 100,
    });
    expect(echoFirst.alerts.map((a) => a.id)).toEqual(["act-req-1"]);
    trackerB.recordActionPresented(
      {
        canonicalKey: canonicalActionAttentionKey(ENV_A, mirrored),
        workspaceKey: ENV_A,
        actionId: mirrored.id,
        expiresAtMs: null,
        linkedThread: linkedNativeAttentionForAction(mirrored),
        closeNotification: vi.fn(),
      },
      { trackPending: true },
    );
    // Native arrives next for the exact same request -> suppressed!
    expect(trackerB.shouldPresentNative(nativeKey)).toBe(false);
    expect(trackerB.pendingCount()).toBe(1);
  });

  it.each(["native", "Echo"])(
    "counts a usage-limit failure once when %s arrives first and clears it on retry",
    (first) => {
      const tracker = createUnifiedNotificationTracker();
      const ref = { environmentId: ENV_A, threadId: THR_1 };
      const action = makeAction("quota", {
        ...ref,
        source: "engine",
        kind: "failed",
        sourceRef: "run-9",
        dedupeKey: `failed:["${ENV_A}","${THR_1}"]:run-9`,
      });
      const nativeKey = canonicalNativeAttentionKey({
        ...ref,
        kind: "input",
        status: "limited",
        requestId: null,
        runId: "run-9",
      });
      const context = {
        sessionToken: Symbol(),
        workspaceKey: ENV_A,
        visibility: makeVisibility(),
        enabled: true,
        now: T0,
      };
      tracker.observeEchoSnapshot({ ...context, state: makeEchoState() });
      const closeNotification = vi.fn();
      const attention = "run-9:limited";
      if (first === "native") {
        tracker.recordNativePresented(
          {
            ...ref,
            canonicalKey: nativeKey,
            kind: "input",
            attention,
            visitedAtMs: T0,
            closeNotification,
          },
          { trackPending: true },
        );
      }
      const echoState = makeEchoState({ actions: [action] });
      const { alerts } = tracker.observeEchoSnapshot({ ...context, state: echoState });
      expect(alerts).toEqual(first === "native" ? [] : [action]);
      if (first === "Echo") {
        tracker.recordActionPresented(
          {
            canonicalKey: canonicalActionAttentionKey(ENV_A, action),
            workspaceKey: ENV_A,
            actionId: action.id,
            expiresAtMs: null,
            linkedThread: linkedNativeAttentionForAction(action),
            closeNotification,
          },
          { trackPending: true },
        );
      }
      expect(tracker.shouldPresentNative(nativeKey)).toBe(false);
      const observe = (thread: NativeThreadSnapshot) =>
        tracker.reconcileNativeEnvironment({
          environmentId: ENV_A,
          liveThreads: new Map([[THR_1, thread]]),
          echoState,
          visibility: context.visibility,
        });
      expect(observe(makeNativeThread({ attention, visitedAtMs: T0 })).badgeCount).toBe(1);
      expect(observe(makeNativeThread({ visitedAtMs: T0 })).badgeCount).toBe(0);
      expect(closeNotification).toHaveBeenCalledOnce();
    },
  );

  it("clears badge on Action snooze while suppressing native re-alert, then alerts once on wake", () => {
    const tracker = createUnifiedNotificationTracker();
    const session = Symbol("wsA");
    const mirrored = makeAction("act-snooze", {
      source: "t3_request",
      sourceRef: "req-7",
      environmentId: ENV_A,
      threadId: THR_1,
    });
    const key = canonicalActionAttentionKey(ENV_A, mirrored);

    tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    const opened = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 100,
    });
    expect(opened.alerts).toHaveLength(1);
    const closeNotif = vi.fn();
    tracker.recordActionPresented(
      {
        canonicalKey: key,
        workspaceKey: ENV_A,
        actionId: mirrored.id,
        expiresAtMs: null,
        linkedThread: linkedNativeAttentionForAction(mirrored),
        closeNotification: closeNotif,
      },
      { trackPending: true },
    );
    expect(tracker.pendingCount()).toBe(1);

    // User snoozes the Action -> badge drops to 0 and native request stays suppressed.
    const snoozed = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [{ ...mirrored, status: "snoozed" }] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 200,
    });
    expect(snoozed.badgeCount).toBe(0);
    expect(snoozed.closedActionIds).toEqual(["act-snooze"]);
    expect(closeNotif).toHaveBeenCalledTimes(1);
    expect(tracker.shouldPresentNative(key)).toBe(false);

    // Snooze expires -> Action wakes up and alerts once.
    const woken = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [{ ...mirrored, status: "open" }] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 60_000,
    });
    expect(woken.alerts.map((a) => a.id)).toEqual(["act-snooze"]);
  });

  it("clears a native-first badge if the first hydrated Echo snapshot has already snoozed it", () => {
    const tracker = createUnifiedNotificationTracker();
    const action = makeAction("snoozed", {
      source: "t3_request",
      sourceRef: "req",
      environmentId: ENV_A,
      threadId: THR_1,
      status: "snoozed",
    });
    const canonicalKey = canonicalActionAttentionKey(ENV_A, action);
    const closeNotification = vi.fn();
    tracker.recordNativePresented(
      {
        canonicalKey,
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        attention: "approval:req",
        visitedAtMs: T0,
        closeNotification,
      },
      { trackPending: true },
    );
    const context = {
      sessionToken: Symbol("ws"),
      workspaceKey: ENV_A,
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    };
    const first = tracker.observeEchoSnapshot({
      ...context,
      state: makeEchoState({ actions: [action] }),
    });
    expect(first.alerts).toEqual([]);
    expect(first.badgeCount).toBe(0);
    expect(closeNotification).toHaveBeenCalledOnce();
    tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_1, makeNativeThread()]]),
      echoState: null,
      visibility: context.visibility,
    });
    expect(tracker.shouldPresentNative(canonicalKey)).toBe(false);
    const awake = { ...action, status: "open" as const };
    expect(
      tracker.observeEchoSnapshot({
        ...context,
        state: makeEchoState({ actions: [awake] }),
      }).alerts,
    ).toEqual([awake]);
  });

  it("sweeps client-side TTL-expired Actions on deadline and ignores already-expired open Actions", () => {
    const tracker = createUnifiedNotificationTracker();
    const session = Symbol("wsA");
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
    const staleAssist = makeAction("act-old-assist", {
      createdAt: new Date(T0 - ASSISTANCE_TTL_MS - 1_000).toISOString() as IsoDateTime,
      effect: assist.effect,
    });

    tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    const arrived = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [assist, staleAssist] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 1_000,
    });
    // Already-expired Action is ignored; fresh assistance Action alerts once.
    expect(arrived.alerts.map((a) => a.id)).toEqual(["act-assist"]);

    const closeNotif = vi.fn();
    tracker.recordActionPresented(
      {
        canonicalKey: canonicalActionAttentionKey(ENV_A, assist),
        workspaceKey: ENV_A,
        actionId: assist.id,
        expiresAtMs: actionExpirationDeadlineMs(assist),
        linkedThread: null,
        closeNotification: closeNotif,
      },
      { trackPending: true },
    );
    expect(tracker.nextExpirationDeadlineMs(T0 + 1_000)).toBe(T0 + ASSISTANCE_TTL_MS);

    const swept = tracker.expireDueActions(T0 + ASSISTANCE_TTL_MS);
    expect(swept.expiredActionIds).toEqual(["act-assist"]);
    expect(swept.badgeCount).toBe(0);
    expect(swept.badgeChanged).toBe(true);
    expect(closeNotif).toHaveBeenCalledTimes(1);
    expect(tracker.nextExpirationDeadlineMs(T0 + ASSISTANCE_TTL_MS)).toBeNull();
  });

  it("clears stale native badges when answered, restarted, visited, snoozed, archived, deleted, or replaced", () => {
    const tracker = createUnifiedNotificationTracker();
    const close1 = vi.fn();
    const key1 = canonicalNativeAttentionKey({
      environmentId: ENV_A,
      threadId: THR_1,
      kind: "input",
      status: "approval",
      requestId: "req-1",
      runId: "run-1",
    });
    tracker.recordNativePresented(
      {
        canonicalKey: key1,
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        attention: "approval:req-1",
        visitedAtMs: T0,
        closeNotification: close1,
      },
      { trackPending: true },
    );

    // Same-thread second request replaces the first and keeps badge at 1.
    const close2 = vi.fn();
    const key2 = canonicalNativeAttentionKey({
      environmentId: ENV_A,
      threadId: THR_1,
      kind: "input",
      status: "approval",
      requestId: "req-2",
      runId: "run-1",
    });
    const replaced = tracker.recordNativePresented(
      {
        canonicalKey: key2,
        environmentId: ENV_A,
        threadId: THR_1,
        kind: "input",
        attention: "approval:req-2",
        visitedAtMs: T0,
        closeNotification: close2,
      },
      { trackPending: true },
    );
    expect(close1).toHaveBeenCalledTimes(1);
    expect(replaced.badgeCount).toBe(1);

    // Answered externally (`attention` becomes null) -> clears badge without needing a visit.
    const answered = tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_1, makeNativeThread({ attention: null })]]),
      echoState: null,
      visibility: makeVisibility(),
    });
    expect(answered.badgeCount).toBe(0);
    expect(answered.badgeChanged).toBe(true);
    expect(close2).toHaveBeenCalledTimes(1);

    // Completion badge clears when thread starts running again (`settled: false`) or is snoozed.
    const closeComp = vi.fn();
    const compKey = canonicalNativeAttentionKey({
      environmentId: ENV_A,
      threadId: THR_2,
      kind: "completion",
      status: "ready",
      requestId: null,
      runId: "run-2",
    });
    tracker.recordNativePresented(
      {
        canonicalKey: compKey,
        environmentId: ENV_A,
        threadId: THR_2,
        kind: "completion",
        attention: null,
        visitedAtMs: T0,
        closeNotification: closeComp,
      },
      { trackPending: true },
    );
    expect(tracker.pendingCount()).toBe(1);

    const restarted = tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_2, makeNativeThread({ threadId: THR_2, settled: false })]]),
      echoState: null,
      visibility: makeVisibility(),
    });
    expect(restarted.badgeCount).toBe(0);
    expect(closeComp).toHaveBeenCalledTimes(1);
  });

  it("avoids cross-transport SSE-before-WS flicker while still clearing once native observes and resolves", () => {
    const tracker = createUnifiedNotificationTracker();
    const session = Symbol("wsA");
    const mirrored = makeAction("act-race", {
      source: "t3_request",
      sourceRef: "req-race",
      environmentId: ENV_A,
      threadId: THR_1,
    });
    const key = canonicalActionAttentionKey(ENV_A, mirrored);

    tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 50,
    });
    tracker.recordActionPresented(
      {
        canonicalKey: key,
        workspaceKey: ENV_A,
        actionId: mirrored.id,
        expiresAtMs: null,
        linkedThread: linkedNativeAttentionForAction(mirrored),
        closeNotification: vi.fn(),
      },
      { trackPending: true },
    );

    // Native WS has not received req-race yet (still attention: null) -> badge MUST NOT flicker to 0.
    const beforeWs = tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_1, makeNativeThread({ attention: null })]]),
      echoState: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
    });
    expect(beforeWs.badgeCount).toBe(1);
    expect(tracker.shouldPresentNative(key)).toBe(false);

    // Native WS receives req-race -> observed.
    const duringWs = tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_1, makeNativeThread({ attention: "approval:req-race" })]]),
      echoState: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
    });
    expect(duringWs.badgeCount).toBe(1);

    // Native WS resolves req-race externally -> clears badge immediately.
    const afterResolve = tracker.reconcileNativeEnvironment({
      environmentId: ENV_A,
      liveThreads: new Map([[THR_1, makeNativeThread({ attention: null })]]),
      echoState: makeEchoState({ actions: [mirrored] }),
      visibility: makeVisibility(),
    });
    expect(afterResolve.badgeCount).toBe(0);
    expect(afterResolve.badgeChanged).toBe(true);
  });

  it("clears an Echo-first reminder on a newer native visit after seeing the exact request", () => {
    const tracker = createUnifiedNotificationTracker();
    const action = makeAction("visit", {
      source: "t3_request",
      sourceRef: "req",
      environmentId: ENV_A,
      threadId: THR_1,
    });
    const visibility = makeVisibility();
    const echoState = makeEchoState({ actions: [action] });
    const context = {
      sessionToken: Symbol(),
      workspaceKey: ENV_A,
      visibility,
      enabled: true,
      now: T0,
    };
    tracker.observeEchoSnapshot({ ...context, state: makeEchoState() });
    tracker.observeEchoSnapshot({ ...context, state: echoState });
    const closeNotification = vi.fn();
    tracker.recordActionPresented(
      {
        canonicalKey: canonicalActionAttentionKey(ENV_A, action),
        workspaceKey: ENV_A,
        actionId: action.id,
        expiresAtMs: null,
        linkedThread: linkedNativeAttentionForAction(action),
        closeNotification,
      },
      { trackPending: true },
    );
    const observe = (attention: string | null, visitedAtMs: number) =>
      tracker.reconcileNativeEnvironment({
        environmentId: ENV_A,
        liveThreads: new Map([[THR_1, makeNativeThread({ attention, visitedAtMs })]]),
        echoState,
        visibility,
      });
    expect(observe("approval:other:req", T0).badgeCount).toBe(1);
    expect(observe(null, T0).badgeCount).toBe(1);
    expect(observe("approval:req", T0).badgeCount).toBe(1);
    expect(observe("approval:req", T0 + 1).badgeCount).toBe(0);
    expect(closeNotification).toHaveBeenCalledOnce();
  });

  it("hides internal Echo projects, orchestrator threads, archived spaces, tag-filtered threads, and other workspaces", () => {
    const internalProjects: NativeProjectLike[] = [
      {
        environmentId: ENV_A,
        id: "echo_internal_root",
        title: "Root Orchestrator",
        workspaceRoot: "/home/.echo/orchestrators/root",
      },
      {
        environmentId: ENV_A,
        id: "proj_work",
        title: "Work Repo",
        workspaceRoot: "/repos/work",
      },
    ];
    const echoState = makeEchoState({
      masterEnvironmentId: ENV_A,
      rootOrchestratorThreadId: THR_1,
      otherWorkspaceHosts: new Set([ENV_B]),
      spaces: [makeSpace(SPACE_1, "archived")],
    });

    // Internal project hidden.
    expect(
      isHiddenNativeThread(echoState, internalProjects, {
        environmentId: ENV_A,
        id: THR_2,
        projectId: "echo_internal_root",
      }),
    ).toBe(true);
    // Orchestrator thread on master hidden.
    expect(
      isHiddenNativeThread(echoState, internalProjects, {
        environmentId: ENV_A,
        id: THR_1,
        projectId: "proj_work",
      }),
    ).toBe(true);
    // Other workspace host hidden.
    expect(
      isHiddenNativeThread(echoState, internalProjects, {
        environmentId: ENV_B,
        id: THR_2,
        projectId: "proj_work",
      }),
    ).toBe(true);
    // Tag-filtered thread key (using T3 `\u0000` separator) hidden.
    expect(
      isHiddenNativeThread(
        echoState,
        internalProjects,
        { environmentId: ENV_A, id: THR_2, projectId: "proj_work" },
        new Set([`${ENV_A}\u0000${THR_2}`]),
      ),
    ).toBe(true);

    // Actions in archived Spaces or targeting otherWorkspaceHosts or tag-filtered threads do not alert.
    const tracker = createUnifiedNotificationTracker();
    const session = Symbol("wsA");
    tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: echoState,
      visibility: makeVisibility({
        projects: internalProjects,
        hiddenThreadKeys: new Set([`${ENV_A}\u0000${THR_2}`]),
      }),
      enabled: true,
      now: T0,
    });
    const filtered = tracker.observeEchoSnapshot({
      sessionToken: session,
      workspaceKey: ENV_A,
      state: makeEchoState({
        masterEnvironmentId: ENV_A,
        otherWorkspaceHosts: new Set([ENV_B]),
        spaces: [makeSpace(SPACE_1, "archived")],
        actions: [
          makeAction("archived-space", { spaceId: SPACE_1 }),
          makeAction("other-host", { spaceId: null, environmentId: ENV_B }),
          makeAction("tag-hidden", {
            spaceId: null,
            source: "t3_request",
            sourceRef: "req-h",
            environmentId: ENV_A,
            threadId: THR_2,
          }),
        ],
      }),
      visibility: makeVisibility({
        projects: internalProjects,
        hiddenThreadKeys: new Set([`${ENV_A}\u0000${THR_2}`]),
      }),
      enabled: true,
      now: T0 + 1_000,
    });
    expect(filtered.alerts).toEqual([]);
  });

  it("clears previous workspace badges on workspace switch and establishes a fresh silent baseline", () => {
    const tracker = createUnifiedNotificationTracker();
    const sessionA = Symbol("wsA");
    const sessionB = Symbol("wsB");

    tracker.observeEchoSnapshot({
      sessionToken: sessionA,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0,
    });
    const actA = makeAction("act-a");
    tracker.observeEchoSnapshot({
      sessionToken: sessionA,
      workspaceKey: ENV_A,
      state: makeEchoState({ actions: [actA] }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 100,
    });
    const closeA = vi.fn();
    tracker.recordActionPresented(
      {
        canonicalKey: canonicalActionAttentionKey(ENV_A, actA),
        workspaceKey: ENV_A,
        actionId: actA.id,
        expiresAtMs: null,
        linkedThread: null,
        closeNotification: closeA,
      },
      { trackPending: true },
    );
    expect(tracker.pendingCount()).toBe(1);

    // Switch to workspace B (where ENV_A is now in otherWorkspaceHosts, and act-b already existed).
    const switched = tracker.observeEchoSnapshot({
      sessionToken: sessionB,
      workspaceKey: ENV_B,
      state: makeEchoState({
        actions: [makeAction("act-b")],
        otherWorkspaceHosts: new Set([ENV_A]),
      }),
      visibility: makeVisibility(),
      enabled: true,
      now: T0 + 200,
    });
    expect(switched.workspaceSwitched).toBe(true);
    expect(switched.closedActionIds).toEqual(["act-a"]);
    expect(switched.badgeCount).toBe(0);
    expect(switched.alerts).toEqual([]);
    expect(closeA).toHaveBeenCalledTimes(1);
  });
});
