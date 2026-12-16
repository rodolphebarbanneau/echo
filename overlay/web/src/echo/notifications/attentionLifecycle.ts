import type { EchoClientState } from "@echo/client/sync";
import {
  assistanceExpiresAt,
  type Action,
  type ActionId,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import { internalProjectKeys, projectKey } from "../sidebar/internalProjects";
import { internalThreadPredicate } from "../sidebar/scope";

export type NotificationSoundKind = "completion" | "input";

export interface NativeProjectLike {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly isScratch?: boolean;
}

export interface NativeThreadSnapshot {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly visitedAtMs: number;
  readonly attention: string | null;
  readonly settled: boolean;
  readonly snoozed: boolean;
}

export interface EchoVisibilityContext {
  readonly projects: ReadonlyArray<NativeProjectLike>;
  readonly hiddenThreadKeys: ReadonlySet<string>;
  readonly inProjectScope: (environmentId: EnvironmentId, projectId: string) => boolean;
  readonly getNativeThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => NativeThreadSnapshot | null;
}

export interface NativePendingRecord {
  readonly canonicalKey: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly kind: NotificationSoundKind;
  readonly attention: string | null;
  readonly visitedAtMs: number;
  readonly closeNotification: () => void;
}

export interface ActionPendingRecord {
  readonly canonicalKey: string;
  readonly workspaceKey: string;
  readonly actionId: ActionId;
  readonly expiresAtMs: number | null;
  readonly linkedThread: LinkedNativeAttention | null;
  readonly closeNotification: () => void;
}

interface LinkedNativeAttention {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly kind: "request" | "failed" | "waiting";
  readonly ref: string | null;
}

interface PendingAttentionEntry {
  native?: NativePendingRecord;
  action?: ActionPendingRecord;
}

interface ActionMirror {
  readonly actionId: ActionId;
  readonly linked: LinkedNativeAttention;
  /** null until T3 has observed this exact request, including when Echo arrives first. */
  observedVisit: number | null;
}

interface PreviousActionState {
  readonly status: Action["status"];
  readonly canonicalKey: string;
  eligible: boolean;
  readonly expiresAtMs: number | null;
}

export interface EchoSnapshotEffect {
  readonly alerts: ReadonlyArray<Action>;
  readonly closedActionIds: ReadonlyArray<ActionId>;
  readonly badgeCount: number;
  readonly badgeChanged: boolean;
  readonly workspaceSwitched: boolean;
}

export interface ExpirationSweepEffect {
  readonly expiredActionIds: ReadonlyArray<ActionId>;
  readonly badgeCount: number;
  readonly badgeChanged: boolean;
}

function nativeThreadKey(environmentId: string, threadId: string): string {
  // Matches `@t3tools/client-runtime/state/entities` `threadKey`.
  return `${environmentId}\u0000${threadId}`;
}

export function isMirroredNativeKey(canonicalKey: string): boolean {
  return (
    canonicalKey.startsWith("request:") ||
    canonicalKey.startsWith("failed:") ||
    canonicalKey.startsWith("waiting:")
  );
}

export function actionSoundKind(action: Pick<Action, "kind">): NotificationSoundKind {
  return action.kind === "review" ? "completion" : "input";
}

export function actionExpirationDeadlineMs(action: Action): number | null {
  const deadlines: number[] = [];
  const assistanceDeadline = assistanceExpiresAt(action);
  if (assistanceDeadline !== null) {
    deadlines.push(assistanceDeadline);
  }
  const explicitExpiresAt = (action as { readonly expiresAt?: string | null }).expiresAt;
  if (typeof explicitExpiresAt === "string" && explicitExpiresAt.length > 0) {
    const parsed = Date.parse(explicitExpiresAt);
    if (Number.isFinite(parsed)) {
      deadlines.push(parsed);
    } else {
      return Number.NEGATIVE_INFINITY;
    }
  }
  return deadlines.length > 0 ? Math.min(...deadlines) : null;
}

export function isActionExpiredAt(action: Action, now: number): boolean {
  if (action.status === "expired") return true;
  // Only the server can distinguish clock rollback from message latency.
  const deadline = actionExpirationDeadlineMs(action);
  return deadline !== null && !(now < deadline);
}

export function canonicalNativeAttentionKey(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly kind: NotificationSoundKind;
  readonly status: string;
  readonly requestId: string | null;
  readonly runId: string | null;
}): string {
  if (input.kind === "input") {
    if (input.requestId) {
      return `request:${JSON.stringify([input.environmentId, input.threadId, input.requestId])}`;
    }
    // T3 labels usage-limit failures separately, while Echo mirrors the failed run.
    if ((input.status === "failed" || input.status === "limited") && input.runId) {
      return `failed:${JSON.stringify([input.environmentId, input.threadId, input.runId])}`;
    }
    if (input.status === "approval" || input.status === "input" || input.status === "request") {
      return `waiting:${JSON.stringify([input.environmentId, input.threadId, input.runId ?? "unknown"])}`;
    }
  }
  return `thread:${JSON.stringify([input.environmentId, input.threadId])}`;
}

export function linkedNativeAttentionForAction(
  action: Pick<
    Action,
    "source" | "sourceRef" | "dedupeKey" | "kind" | "environmentId" | "threadId"
  >,
): LinkedNativeAttention | null {
  if (!action.environmentId || !action.threadId) return null;
  if (action.source === "t3_request" || action.source === "t3_workflow") {
    if (action.sourceRef?.startsWith("waiting:")) {
      return {
        environmentId: action.environmentId,
        threadId: action.threadId,
        kind: "waiting",
        ref: action.sourceRef.slice("waiting:".length),
      };
    }
    if (action.sourceRef) {
      return {
        environmentId: action.environmentId,
        threadId: action.threadId,
        kind: "request",
        ref: action.sourceRef,
      };
    }
  }
  if (
    action.source === "engine" &&
    action.kind === "failed" &&
    action.dedupeKey.startsWith("failed:") &&
    action.sourceRef
  ) {
    return {
      environmentId: action.environmentId,
      threadId: action.threadId,
      kind: "failed",
      ref: action.sourceRef,
    };
  }
  return null;
}

export function canonicalActionAttentionKey(
  workspaceKey: string,
  action: Pick<
    Action,
    "id" | "source" | "sourceRef" | "dedupeKey" | "kind" | "environmentId" | "threadId"
  >,
): string {
  const linked = linkedNativeAttentionForAction(action);
  if (linked) {
    return `${linked.kind}:${JSON.stringify([linked.environmentId, linked.threadId, linked.ref])}`;
  }
  return `action:${JSON.stringify([workspaceKey, action.id])}`;
}

// The native store and Echo publish immutable snapshots. Build each visibility
// index once per snapshot, even during a large reconnect or shell hydration.
const projectIndexes = new WeakMap<ReadonlyArray<NativeProjectLike>, ReadonlySet<string>>();
const threadIndexes = new WeakMap<EchoClientState, ReturnType<typeof internalThreadPredicate>>();
function hiddenThread(state: EchoClientState) {
  const cached = threadIndexes.get(state);
  if (cached) return cached;
  const hidden = internalThreadPredicate(state);
  threadIndexes.set(state, hidden);
  return hidden;
}

export function isHiddenNativeThread(
  echoState: EchoClientState | null,
  projects: ReadonlyArray<NativeProjectLike>,
  thread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: string;
    readonly archivedAt?: string | null;
    readonly deletedAt?: string | null;
  },
  hiddenThreadKeys?: ReadonlySet<string>,
): boolean {
  if (thread.archivedAt !== null && thread.archivedAt !== undefined) return true;
  if (thread.deletedAt !== null && thread.deletedAt !== undefined) return true;
  if (hiddenThreadKeys?.has(nativeThreadKey(thread.environmentId, thread.id))) return true;
  let internalProjects = projectIndexes.get(projects);
  if (!internalProjects) {
    internalProjects = internalProjectKeys(projects);
    projectIndexes.set(projects, internalProjects);
  }
  if (internalProjects.has(projectKey(thread.environmentId, thread.projectId))) return true;
  if (
    echoState &&
    hiddenThread(echoState)({
      environmentId: thread.environmentId,
      id: thread.id,
    })
  ) {
    return true;
  }
  return false;
}

export function isEchoActionEligible(
  state: EchoClientState,
  action: Action,
  visibility: EchoVisibilityContext,
  now: number,
): boolean {
  if (action.status !== "open") return false;
  if (isActionExpiredAt(action, now)) return false;
  if (action.spaceId !== null) {
    const space = state.spaces.get(action.spaceId);
    if (space && space.status !== "active") return false;
  }
  if (action.environmentId !== null && state.otherWorkspaceHosts?.has(action.environmentId)) {
    return false;
  }
  const linked = linkedNativeAttentionForAction(action);
  if (linked) {
    if (visibility.hiddenThreadKeys.has(nativeThreadKey(linked.environmentId, linked.threadId))) {
      return false;
    }
    const nativeThread = visibility.getNativeThread(linked.environmentId, linked.threadId);
    if (!nativeThread) {
      // The Echo snapshot can identify an internal thread before T3 has its shell.
      return !hiddenThread(state)({
        environmentId: linked.environmentId,
        id: linked.threadId,
      });
    }
    return (
      !nativeThread.snoozed &&
      visibility.inProjectScope(linked.environmentId, nativeThread.projectId) &&
      !isHiddenNativeThread(state, visibility.projects, { ...nativeThread, id: linked.threadId })
    );
  }
  return true;
}

function closeEntryHandles(entry: PendingAttentionEntry): void {
  entry.native?.closeNotification();
  entry.action?.closeNotification();
}

function matchesLinkedNativeAttention(
  linked: LinkedNativeAttention,
  thread: NativeThreadSnapshot,
): boolean {
  if (thread.attention === null) return false;
  if (linked.kind === "request" && linked.ref) {
    return thread.attention.slice(thread.attention.indexOf(":") + 1) === linked.ref;
  }
  if (linked.kind === "failed" && linked.ref) {
    return (
      thread.attention === `${linked.ref}:failed` || thread.attention === `${linked.ref}:limited`
    );
  }
  return ["input", "approval", "request"].some(
    (status) => thread.attention === `${linked.ref === "unknown" ? "" : linked.ref}:${status}`,
  );
}

/**
 * Single source of truth for unified native T3 + Echo Action unread badge entries,
 * cross-surface deduplication, snooze/expire/resolve clearing, and workspace switching.
 */
export function createUnifiedNotificationTracker() {
  const pending = new Map<string, PendingAttentionEntry>();
  // A native announcement belongs to the currently observed T3 request. An Echo mirror
  // belongs to the Echo snapshot and can precede (or outlive) that native observation.
  const nativeAnnouncements = new Map<
    string,
    Pick<NativePendingRecord, "environmentId" | "threadId" | "attention">
  >();
  let mirrors = new Map<string, ActionMirror>();
  let suppressed = new Set<string>();
  let activeSessionToken: symbol | null = null;
  let activeWorkspaceKey: string | null = null;
  let echoBaselineReady = false;
  let previousActions = new Map<ActionId, PreviousActionState>();

  const removeEntry = (key: string) => {
    const entry = pending.get(key);
    if (!entry) return;
    closeEntryHandles(entry);
    pending.delete(key);
  };

  return {
    pendingCount: () => pending.size,

    currentActionId(canonicalKey: string): ActionId | undefined {
      return mirrors.get(canonicalKey)?.actionId;
    },

    hasNativeAnnouncement(canonicalKey: string): boolean {
      return nativeAnnouncements.has(canonicalKey);
    },

    isSuppressed(canonicalKey: string): boolean {
      return suppressed.has(canonicalKey);
    },

    shouldPresentNative(canonicalKey: string): boolean {
      return (
        !nativeAnnouncements.has(canonicalKey) &&
        !mirrors.has(canonicalKey) &&
        !suppressed.has(canonicalKey)
      );
    },

    recordNativePresented(
      record: NativePendingRecord,
      options: { readonly trackPending: boolean; readonly announced?: boolean },
    ): { readonly badgeCount: number; readonly badgeChanged: boolean } {
      const { canonicalKey, environmentId, threadId, attention } = record;
      if (options.announced !== false && isMirroredNativeKey(canonicalKey)) {
        nativeAnnouncements.set(canonicalKey, { environmentId, threadId, attention });
      }
      if (options.trackPending) {
        for (const [key, entry] of pending) {
          if (entry.native?.environmentId !== environmentId || entry.native.threadId !== threadId)
            continue;
          entry.native.closeNotification();
          if (entry.action) delete entry.native;
          else pending.delete(key);
          if (key !== canonicalKey) nativeAnnouncements.delete(key);
        }
        pending.set(canonicalKey, { ...pending.get(canonicalKey), native: record });
      }
      return { badgeCount: pending.size, badgeChanged: options.trackPending };
    },

    recordActionPresented(
      record: ActionPendingRecord,
      options: { readonly trackPending: boolean },
    ): { readonly badgeCount: number; readonly badgeChanged: boolean } {
      const { canonicalKey, linkedThread, actionId } = record;
      if (linkedThread && !mirrors.has(canonicalKey)) {
        mirrors.set(canonicalKey, { actionId, linked: linkedThread, observedVisit: null });
      }
      if (options.trackPending) {
        const existing = pending.get(canonicalKey);
        existing?.action?.closeNotification();
        pending.set(canonicalKey, { ...existing, action: record });
      }
      return { badgeCount: pending.size, badgeChanged: options.trackPending };
    },

    observeEchoSnapshot(input: {
      readonly sessionToken: symbol | null;
      readonly workspaceKey: string | null;
      readonly state: EchoClientState | null;
      readonly visibility: EchoVisibilityContext;
      readonly enabled: boolean;
      readonly now: number;
    }): EchoSnapshotEffect {
      const before = pending.size;
      const closed = new Set<ActionId>();
      const alerts: Action[] = [];
      const { state, sessionToken, workspaceKey } = input;
      // Access revocation or a rejected host identity drops hydration without
      // remounting the provider. A temporary outage keeps the hydrated snapshot.
      const scopeChanged =
        sessionToken !== activeSessionToken ||
        workspaceKey !== activeWorkspaceKey ||
        (echoBaselineReady && !state?.hydrated);
      const workspaceSwitched = activeSessionToken !== null && scopeChanged;
      const effect = (): EchoSnapshotEffect => ({
        alerts,
        closedActionIds: [...closed],
        badgeCount: pending.size,
        badgeChanged: pending.size !== before,
        workspaceSwitched,
      });

      if (scopeChanged || state === null) {
        for (const [key, entry] of pending) {
          if (!entry.action) continue;
          closed.add(entry.action.actionId);
          entry.action.closeNotification();
          if (entry.native) delete entry.action;
          else pending.delete(key);
        }
        activeSessionToken = sessionToken;
        activeWorkspaceKey = workspaceKey;
        echoBaselineReady = false;
        previousActions.clear();
        mirrors.clear();
        suppressed.clear();
        if (state === null) return effect();
      }

      if (state.otherWorkspaceHosts?.size) {
        for (const [key, entry] of pending) {
          const envId = entry.native?.environmentId ?? entry.action?.linkedThread?.environmentId;
          if (!envId || !state.otherWorkspaceHosts.has(envId)) continue;
          if (entry.action) closed.add(entry.action.actionId);
          removeEntry(key);
        }
        for (const [key, record] of nativeAnnouncements) {
          if (state.otherWorkspaceHosts.has(record.environmentId)) nativeAnnouncements.delete(key);
        }
      }
      if (!state.hydrated) return effect();

      const nextActions = new Map<ActionId, PreviousActionState>();
      const nextMirrors = new Map<string, ActionMirror>();
      const nextSuppressed = new Set<string>();
      const eligibleByKey = new Map<string, Action>();
      for (const action of state.actions.values()) {
        const key = canonicalActionAttentionKey(workspaceKey ?? "default", action);
        const eligible = isEchoActionEligible(state, action, input.visibility, input.now);
        nextActions.set(action.id, {
          status: action.status,
          canonicalKey: key,
          eligible,
          expiresAtMs: eligible ? actionExpirationDeadlineMs(action) : null,
        });
        if (eligible && !eligibleByKey.has(key)) {
          eligibleByKey.set(key, action);
        } else if (isMirroredNativeKey(key) && !eligible) {
          nextSuppressed.add(key);
        }
      }

      for (const [id, prev] of previousActions) {
        if (!prev.eligible) continue;
        const next = nextActions.get(id);
        if (next?.eligible && next.canonicalKey === prev.canonicalKey) continue;
        closed.add(id);
        // Keep the OS handle for a replacement approval with the same request ID.
        if (!eligibleByKey.has(prev.canonicalKey)) {
          removeEntry(prev.canonicalKey);
          nativeAnnouncements.delete(prev.canonicalKey);
        }
      }

      for (const [key, action] of eligibleByKey) {
        nextSuppressed.delete(key);
        const previous = previousActions.get(action.id);
        const linked = linkedNativeAttentionForAction(action);
        const entry = pending.get(key);
        if (linked) {
          const thread = input.visibility.getNativeThread(linked.environmentId, linked.threadId);
          const observedVisit =
            mirrors.get(key)?.observedVisit ??
            entry?.native?.visitedAtMs ??
            (thread && matchesLinkedNativeAttention(linked, thread) ? thread.visitedAtMs : null);
          nextMirrors.set(key, { actionId: action.id, linked, observedVisit });
        }

        // Bind a native-first notification to its Echo owner, even during initial hydration.
        if (entry) {
          entry.action = {
            canonicalKey: key,
            workspaceKey: workspaceKey ?? "default",
            actionId: action.id,
            expiresAtMs: actionExpirationDeadlineMs(action),
            linkedThread: linked,
            closeNotification: entry.action?.closeNotification ?? (() => {}),
          };
        }
        // Visibility changes, reconnects and atomic approval refreshes are silent. A real
        // wake or reopen is a new alert even though the Action ID is unchanged.
        if (
          !echoBaselineReady ||
          !input.enabled ||
          mirrors.has(key) ||
          nativeAnnouncements.has(key)
        )
          continue;
        if (previous?.status === "open" && previous.canonicalKey === key) continue;
        alerts.push(action);
      }

      // The Echo decision can arrive before a stale native request, even on first sync.
      for (const key of nextSuppressed) {
        removeEntry(key);
        nativeAnnouncements.delete(key);
      }
      previousActions = nextActions;
      mirrors = nextMirrors;
      suppressed = nextSuppressed;
      echoBaselineReady = true;
      return effect();
    },

    reconcileNativeEnvironment(input: {
      readonly environmentId: EnvironmentId;
      readonly liveThreads: Pick<ReadonlyMap<ThreadId, NativeThreadSnapshot>, "get">;
      readonly echoState: EchoClientState | null;
      readonly visibility: EchoVisibilityContext;
    }) {
      const before = pending.size;
      const closed = new Set<ActionId>();
      const hidden = (thread: NativeThreadSnapshot) =>
        thread.snoozed ||
        !input.visibility.inProjectScope(thread.environmentId, thread.projectId) ||
        isHiddenNativeThread(
          input.echoState,
          input.visibility.projects,
          { ...thread, id: thread.threadId },
          input.visibility.hiddenThreadKeys,
        );

      for (const [key, entry] of pending) {
        const native = entry.native;
        if (!native || native.environmentId !== input.environmentId) continue;
        const thread = input.liveThreads.get(native.threadId);
        if (
          !thread ||
          hidden(thread) ||
          thread.visitedAtMs > native.visitedAtMs ||
          (native.kind === "input" ? thread.attention !== native.attention : !thread.settled)
        ) {
          if (entry.action) closed.add(entry.action.actionId);
          removeEntry(key);
        }
      }

      // Reconcile foreground toasts too. An earlier native snapshot has no matching
      // request yet, so wait for an exact observation before treating absence as an answer.
      for (const [key, mirror] of mirrors) {
        const { linked } = mirror;
        if (linked.environmentId !== input.environmentId) continue;
        const thread = input.liveThreads.get(linked.threadId);
        if (thread && hidden(thread)) {
          closed.add(mirror.actionId);
          removeEntry(key);
          continue;
        }
        if (thread && matchesLinkedNativeAttention(linked, thread)) {
          mirror.observedVisit ??= thread.visitedAtMs;
          if (thread.visitedAtMs <= mirror.observedVisit) continue;
        }
        if (mirror.observedVisit !== null) {
          closed.add(mirror.actionId);
          removeEntry(key);
        }
      }

      for (const [key, announced] of nativeAnnouncements) {
        if (announced.environmentId !== input.environmentId) continue;
        const thread = input.liveThreads.get(announced.threadId);
        if (!thread || thread.attention !== announced.attention) nativeAnnouncements.delete(key);
      }
      return {
        badgeCount: pending.size,
        badgeChanged: pending.size !== before,
        closedActionIds: [...closed],
      };
    },

    reconcileHidden(input: {
      readonly shouldCloseNativeKey: (threadKey: string) => boolean;
      readonly echoState: EchoClientState | null;
      readonly visibility: EchoVisibilityContext;
      readonly now: number;
    }) {
      const before = pending.size;
      const closed = new Set<ActionId>();
      for (const [key, entry] of pending) {
        if (
          entry.native &&
          input.shouldCloseNativeKey(
            nativeThreadKey(entry.native.environmentId, entry.native.threadId),
          )
        ) {
          if (entry.action) closed.add(entry.action.actionId);
          removeEntry(key);
        }
      }
      for (const [key, { linked, actionId }] of mirrors) {
        const state = input.echoState;
        const action = state?.actions.get(actionId);
        if (
          input.shouldCloseNativeKey(nativeThreadKey(linked.environmentId, linked.threadId)) ||
          (state?.hydrated &&
            (!action || !isEchoActionEligible(state, action, input.visibility, input.now)))
        ) {
          closed.add(actionId);
          removeEntry(key);
        }
      }
      return {
        badgeCount: pending.size,
        badgeChanged: pending.size !== before,
        closedActionIds: [...closed],
      };
    },

    pruneRemovedEnvironments(activeIds: ReadonlySet<EnvironmentId>) {
      const before = pending.size;
      const closedActionIds: ActionId[] = [];
      for (const [key, entry] of pending) {
        if (entry.native && !activeIds.has(entry.native.environmentId)) removeEntry(key);
      }
      for (const [key, mirror] of mirrors) {
        if (activeIds.has(mirror.linked.environmentId)) continue;
        closedActionIds.push(mirror.actionId);
        removeEntry(key);
        mirrors.delete(key);
      }
      for (const [key, announced] of nativeAnnouncements) {
        if (!activeIds.has(announced.environmentId)) nativeAnnouncements.delete(key);
      }
      return { badgeCount: pending.size, badgeChanged: pending.size !== before, closedActionIds };
    },

    expireDueActions(now: number): ExpirationSweepEffect {
      const before = pending.size;
      const expiredActionIds: ActionId[] = [];
      for (const [actionId, prev] of previousActions) {
        if (!prev.eligible || prev.expiresAtMs === null || now < prev.expiresAtMs) continue;
        prev.eligible = false;
        expiredActionIds.push(actionId);
        removeEntry(prev.canonicalKey);
        mirrors.delete(prev.canonicalKey);
        nativeAnnouncements.delete(prev.canonicalKey);
        if (isMirroredNativeKey(prev.canonicalKey)) suppressed.add(prev.canonicalKey);
      }
      for (const [key, entry] of pending) {
        if (
          entry.action?.expiresAtMs !== null &&
          entry.action?.expiresAtMs !== undefined &&
          now >= entry.action.expiresAtMs
        ) {
          if (!expiredActionIds.includes(entry.action.actionId)) {
            expiredActionIds.push(entry.action.actionId);
          }
          removeEntry(key);
          mirrors.delete(key);
          nativeAnnouncements.delete(key);
          if (isMirroredNativeKey(key)) suppressed.add(key);
        }
      }
      return {
        expiredActionIds,
        badgeCount: pending.size,
        badgeChanged: pending.size !== before,
      };
    },

    nextExpirationDeadlineMs(now: number): number | null {
      let earliest: number | null = null;
      for (const prev of previousActions.values()) {
        if (!prev.eligible || prev.expiresAtMs === null) continue;
        if (prev.expiresAtMs <= now) return now;
        if (earliest === null || prev.expiresAtMs < earliest) {
          earliest = prev.expiresAtMs;
        }
      }
      for (const entry of pending.values()) {
        const deadline = entry.action?.expiresAtMs;
        if (deadline === null || deadline === undefined) continue;
        if (deadline <= now) return now;
        if (earliest === null || deadline < earliest) {
          earliest = deadline;
        }
      }
      return earliest;
    },

    clearPending(): { readonly badgeCount: number; readonly badgeChanged: boolean } {
      const hadEntries = pending.size > 0;
      for (const entry of pending.values()) {
        closeEntryHandles(entry);
      }
      pending.clear();
      return { badgeCount: 0, badgeChanged: hadEntries };
    },
  };
}
