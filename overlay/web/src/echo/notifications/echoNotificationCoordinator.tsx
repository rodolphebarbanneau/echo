import type { EchoClientState } from "@echo/client/sync";
import type { Action, ActionId, EnvironmentId, ThreadId } from "@echo/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { collectOrchestratorThreadIds, extractActionIdFromPath } from "../sidebar/scope";
import {
  actionExpirationDeadlineMs,
  actionSoundKind,
  canonicalActionAttentionKey,
  canonicalNativeAttentionKey,
  createUnifiedNotificationTracker,
  isEchoActionEligible,
  isHiddenNativeThread,
  linkedNativeAttentionForAction,
  type EchoVisibilityContext,
  type NativeProjectLike,
  type NativeThreadSnapshot,
  type NotificationSoundKind,
} from "./attentionLifecycle";
import {
  getEchoNotificationSnapshot,
  subscribeEchoNotificationSnapshot,
  type EchoNotificationSnapshot,
} from "./echoNotificationStore";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  hashNotificationTag,
} from "./notificationMedia";

const MAX_TIMEOUT_MS = 2_147_483_647;

type NotificationMode = "off" | "notifications" | "sound" | "notifications-and-sound";

interface EchoToastOptions {
  readonly onRemove?: () => void;
  readonly type?: "success" | "error" | "warning" | "info";
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  readonly data?: {
    readonly hideCopyButton?: boolean;
    readonly leadingIcon?: ReactNode;
  };
  readonly actionProps?: {
    readonly children: ReactNode;
    readonly onClick: () => void;
  };
}

interface ToastManagerLike {
  readonly add: (options: EchoToastOptions) => string;
  readonly close: (id: string) => void;
}

export interface NativeThreadStateLike {
  readonly thread: {
    readonly id: ThreadId;
    readonly projectId: string;
    readonly archivedAt: string | null;
    readonly deletedAt: string | null;
    readonly lastVisitedAt?: string | null | undefined;
    readonly latestRun: { readonly runId: string } | null;
  };
  readonly status: string;
  readonly attention: string | null;
  readonly requestId: string | null;
  readonly settled: boolean;
  readonly completedAt: number | null;
}

export interface AttachEchoNotificationsOptions<
  TState extends NativeThreadStateLike = NativeThreadStateLike,
> {
  readonly router: AnyRouter;
  readonly getClientSettings: () => {
    readonly notificationMode: NotificationMode;
    readonly inAppNotificationsEnabled: boolean;
  };
  readonly setNotificationBadge: (count: number) => void;
  readonly playNotificationSound: (
    kind: NotificationSoundKind,
    shouldPlay: () => boolean,
  ) => Promise<void>;
  readonly toastManager: ToastManagerLike;
  readonly isWindowsPlatform: () => boolean;
  readonly getProjects: () => ReadonlyArray<NativeProjectLike>;
  readonly getHiddenThreadKeys: () => ReadonlySet<string>;
  readonly inProjectScope: (environmentId: EnvironmentId, projectId: string) => boolean;
  readonly getWatchedThread: (environmentId: EnvironmentId, threadId: ThreadId) => TState | null;
  readonly isSnoozed: (state: TState, now: number) => boolean;
  readonly onWorkspaceSwitch: () => void;
}

function actionNotificationTitle(action: Action): string {
  switch (action.kind) {
    case "approval":
      return "Approval needed";
    case "input":
      return "Input needed";
    case "failed":
      return "Action failed";
    case "review":
      return "Review ready";
  }
}

function actionToastType(action: Action): "success" | "error" | "warning" {
  if (action.kind === "review") return "success";
  if (action.kind === "failed") return "error";
  return "warning";
}

function actionLeadingIcon(action: Action): ReactNode {
  switch (action.kind) {
    case "review":
      return <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />;
    case "approval":
      return <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />;
    case "failed":
      return <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />;
    case "input":
      return <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />;
  }
}

function threadVisitedAtMs(lastVisitedAt: string | null | undefined): number {
  const parsed = Date.parse(lastVisitedAt ?? "");
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function nativeVisibilityChanged(
  previous: EchoClientState | undefined,
  next: EchoClientState,
): boolean {
  if (!previous) return true;
  if (previous === next) return false;
  if (next.otherWorkspaceHosts) {
    for (const id of next.otherWorkspaceHosts) {
      if (!previous.otherWorkspaceHosts?.has(id)) return true;
    }
  }
  if (
    previous.rootOrchestratorThreadId !== next.rootOrchestratorThreadId ||
    previous.hello?.masterEnvironmentId !== next.hello?.masterEnvironmentId
  )
    return true;
  if (
    previous.spaces !== next.spaces ||
    previous.wakes !== next.wakes ||
    previous.widgets !== next.widgets
  ) {
    const hidden = collectOrchestratorThreadIds(previous);
    for (const id of collectOrchestratorThreadIds(next)) {
      if (!hidden.has(id)) return true;
    }
  }
  return false;
}

function toNativeThreadSnapshot(
  environmentId: EnvironmentId,
  state: NativeThreadStateLike,
  snoozed: boolean,
): NativeThreadSnapshot {
  return {
    environmentId,
    threadId: state.thread.id,
    projectId: state.thread.projectId,
    archivedAt: state.thread.archivedAt,
    deletedAt: state.thread.deletedAt,
    visitedAtMs: threadVisitedAtMs(state.thread.lastVisitedAt),
    attention: state.attention,
    settled: state.settled,
    snoozed,
  };
}

/**
 * Unifies Echo Action notifications, cross-surface deduplication, stale-badge reconciliation,
 * internal-thread hiding, and multi-workspace isolation with T3's native thread coordinator.
 */
export function attachEchoNotifications<
  TState extends NativeThreadStateLike = NativeThreadStateLike,
>(options: AttachEchoNotificationsOptions<TState>) {
  const tracker = createUnifiedNotificationTracker();
  const openActionToasts = new Map<ActionId, Array<string>>();
  const nativeToastGuards = new Map<string, () => boolean>();
  const closeStaleNativeToasts = () => {
    if (!nativeToastGuards.size) return;
    const { inAppNotificationsEnabled } = options.getClientSettings();
    for (const [id, current] of nativeToastGuards) {
      if (inAppNotificationsEnabled && current()) continue;
      nativeToastGuards.delete(id);
      options.toastManager.close(id);
    }
  };
  let latestSnapshot: EchoNotificationSnapshot | null = getEchoNotificationSnapshot();
  let actionSequence = 0;
  let actionGeneration = 0;
  let expirationTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const hostNow = () => Date.now() + (latestSnapshot?.serverOffsetMs ?? 0);
  const currentEchoState = (): EchoClientState | null => latestSnapshot?.state ?? null;

  const buildVisibility = (now: number): EchoVisibilityContext => ({
    projects: options.getProjects(),
    hiddenThreadKeys: options.getHiddenThreadKeys(),
    inProjectScope: options.inProjectScope,
    getNativeThread: (environmentId, threadId) => {
      const state = options.getWatchedThread(environmentId, threadId);
      return state
        ? toNativeThreadSnapshot(environmentId, state, options.isSnoozed(state, now))
        : null;
    },
  });

  const forgetActionToast = (actionId: ActionId, toastId: string) => {
    const remaining = (openActionToasts.get(actionId) ?? []).filter((id) => id !== toastId);
    if (remaining.length === 0) openActionToasts.delete(actionId);
    else openActionToasts.set(actionId, remaining);
  };

  const closeActionToasts = (actionIds: Iterable<ActionId>) => {
    for (const actionId of actionIds) {
      const toastIds = openActionToasts.get(actionId);
      if (!toastIds) continue;
      for (const toastId of toastIds) options.toastManager.close(toastId);
      openActionToasts.delete(actionId);
    }
  };

  const closeAllActionToasts = () => {
    closeActionToasts([...openActionToasts.keys()]);
  };

  const currentPathname = (): string => {
    const location = (
      options.router.state as { readonly location?: { readonly pathname?: string } }
    ).location;
    return typeof location?.pathname === "string" ? location.pathname : "";
  };

  const activeActionId = (): ActionId | null => extractActionIdFromPath(currentPathname());

  const closeOpenedActionToasts = () => {
    const opened = activeActionId();
    if (opened !== null) closeActionToasts([opened]);
  };

  const openActionRoute = (actionId: ActionId) => {
    const inOrbit = currentPathname().startsWith("/echo/orbit");
    void options.router.navigate({
      to: inOrbit ? "/echo/orbit/actions/$actionId" : "/echo/actions/$actionId",
      params: { actionId },
    });
  };

  const clearExpirationTimer = () => {
    if (expirationTimer !== null) {
      clearTimeout(expirationTimer);
      expirationTimer = null;
    }
  };

  const scheduleExpirationSweep = () => {
    clearExpirationTimer();
    if (disposed) return;
    const now = hostNow();
    const deadline = tracker.nextExpirationDeadlineMs(now);
    if (deadline === null) return;
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, deadline - now));
    expirationTimer = setTimeout(() => {
      expirationTimer = null;
      if (disposed) return;
      const result = tracker.expireDueActions(hostNow());
      if (result.expiredActionIds.length > 0) {
        closeActionToasts(result.expiredActionIds);
      }
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
      scheduleExpirationSweep();
    }, delay);
  };

  const presentAction = (action: Action, workspaceKey: string) => {
    const { notificationMode: mode, inAppNotificationsEnabled } = options.getClientSettings();
    const soundKind = actionSoundKind(action);
    const title = actionNotificationTitle(action);
    const canonicalKey = canonicalActionAttentionKey(workspaceKey, action);
    const linkedThread = linkedNativeAttentionForAction(action);
    const expiresAtMs = actionExpirationDeadlineMs(action);
    // Reauthorization can restore the same workspace and Action IDs while an old
    // click or audio decode is still in flight.
    const generation = actionGeneration;
    const currentAction = () => {
      if (disposed || !latestSnapshot || generation !== actionGeneration) return null;
      const { state } = latestSnapshot;
      const now = Date.now();
      const candidate = state.actions.get(tracker.currentActionId(canonicalKey) ?? action.id);
      return candidate &&
        canonicalActionAttentionKey(workspaceKey, candidate) === canonicalKey &&
        isEchoActionEligible(state, candidate, buildVisibility(now), hostNow())
        ? candidate
        : null;
    };

    if (hasNotificationSound(mode)) {
      void options.playNotificationSound(
        soundKind,
        () =>
          hasNotificationSound(options.getClientSettings().notificationMode) &&
          currentAction() !== null,
      );
    }

    const visibleAndFocused = document.visibilityState === "visible" && document.hasFocus();
    if (visibleAndFocused) {
      if (inAppNotificationsEnabled && activeActionId() !== action.id) {
        const toastId = options.toastManager.add({
          onRemove: () => forgetActionToast(action.id, toastId),
          type: actionToastType(action),
          title,
          description: action.ask,
          data: {
            hideCopyButton: true,
            leadingIcon: actionLeadingIcon(action),
          },
          actionProps: {
            children: "Open action",
            onClick: () => {
              if (!openActionToasts.get(action.id)?.includes(toastId)) return;
              options.toastManager.close(toastId);
              const target = currentAction();
              if (target) openActionRoute(target.id);
            },
          },
        });
        openActionToasts.set(action.id, [...(openActionToasts.get(action.id) ?? []), toastId]);
      }
      return;
    }

    if (!hasDesktopNotifications(mode)) return;

    let notification: Notification | null = null;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const windows = options.isWindowsPlatform();
      const tag = hashNotificationTag(
        JSON.stringify(["echo", workspaceKey, action.id, windows ? (actionSequence += 1) : null]),
      );
      try {
        notification = new Notification(title, {
          body: action.ask,
          tag,
          silent: true,
          requireInteraction: soundKind === "completion" && windows,
        });
        notification.addEventListener("click", () => {
          const target = currentAction();
          if (!target) return;
          notification?.close();
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          openActionRoute(target.id);
        });
      } catch {
        notification = null;
      }
    }

    const tracked = tracker.recordActionPresented(
      {
        canonicalKey,
        workspaceKey,
        actionId: action.id,
        expiresAtMs,
        linkedThread,
        closeNotification: () => notification?.close(),
      },
      { trackPending: true },
    );
    if (tracked.badgeChanged) {
      options.setNotificationBadge(tracked.badgeCount);
    }
  };

  const syncEchoSnapshot = (snapshot: EchoNotificationSnapshot | null) => {
    if (disposed) return;
    const previous = latestSnapshot;
    latestSnapshot = snapshot;
    const { notificationMode, inAppNotificationsEnabled } = options.getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    const workspaceKey = snapshot?.workspaceId ?? (snapshot ? "default" : null);
    const now = Date.now();
    const effect = tracker.observeEchoSnapshot({
      sessionToken: snapshot?.sessionToken ?? null,
      workspaceKey,
      state: snapshot?.state ?? null,
      visibility: buildVisibility(now),
      enabled,
      now: hostNow(),
    });
    if (effect.closedActionIds.length > 0) {
      closeActionToasts(effect.closedActionIds);
    }
    if (effect.badgeChanged) {
      options.setNotificationBadge(effect.badgeCount);
    }
    if (effect.workspaceSwitched) {
      actionGeneration += 1;
      closeAllActionToasts();
    }
    closeStaleNativeToasts();
    if (
      effect.workspaceSwitched ||
      (snapshot && nativeVisibilityChanged(previous?.state, snapshot.state))
    ) {
      options.onWorkspaceSwitch();
    }
    for (const action of effect.alerts) {
      presentAction(action, workspaceKey ?? "default");
    }
    scheduleExpirationSweep();
  };

  const unsubscribeEcho = subscribeEchoNotificationSnapshot(syncEchoSnapshot);
  const unsubscribeRoute = options.router.subscribe("onResolved", closeOpenedActionToasts);
  syncEchoSnapshot(latestSnapshot);

  return {
    isHiddenNativeThread(
      environmentId: EnvironmentId,
      thread: {
        readonly id: ThreadId;
        readonly projectId: string;
        readonly archivedAt?: string | null;
        readonly deletedAt?: string | null;
      },
    ): boolean {
      return isHiddenNativeThread(currentEchoState(), options.getProjects(), {
        environmentId,
        id: thread.id,
        projectId: thread.projectId,
        archivedAt: thread.archivedAt ?? null,
        deletedAt: thread.deletedAt ?? null,
      });
    },

    shouldPresentNative(
      environmentId: EnvironmentId,
      state: NativeThreadStateLike,
      kind: NotificationSoundKind,
    ): boolean {
      if (
        isHiddenNativeThread(
          currentEchoState(),
          options.getProjects(),
          {
            environmentId,
            id: state.thread.id,
            projectId: state.thread.projectId,
            archivedAt: state.thread.archivedAt,
            deletedAt: state.thread.deletedAt,
          },
          options.getHiddenThreadKeys(),
        )
      ) {
        return false;
      }
      const key = canonicalNativeAttentionKey({
        environmentId,
        threadId: state.thread.id,
        kind,
        status: state.status,
        requestId: state.requestId,
        runId: state.thread.latestRun?.runId ?? null,
      });
      return tracker.shouldPresentNative(key);
    },

    trackNativeToast(id: string, current: () => boolean): void {
      nativeToastGuards.set(id, current);
    },

    forgetNativeToast(id: string): void {
      nativeToastGuards.delete(id);
    },

    recordNativePresented(
      environmentId: EnvironmentId,
      state: NativeThreadStateLike,
      kind: NotificationSoundKind,
      notification: Notification | null,
      trackPending: boolean,
    ): () => boolean {
      const owner = latestSnapshot?.sessionToken;
      const canonicalKey = canonicalNativeAttentionKey({
        environmentId,
        threadId: state.thread.id,
        kind,
        status: state.status,
        requestId: state.requestId,
        runId: state.thread.latestRun?.runId ?? null,
      });
      const result = tracker.recordNativePresented(
        {
          canonicalKey,
          environmentId,
          threadId: state.thread.id,
          kind,
          attention: state.attention,
          visitedAtMs: threadVisitedAtMs(state.thread.lastVisitedAt),
          closeNotification: () => notification?.close(),
        },
        { trackPending },
      );
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
      // Playback can finish decoding after the request was answered. Keep the
      // same guard for toast clicks, including Windows Notification Center.
      return () => {
        if (
          disposed ||
          (owner && owner !== latestSnapshot?.sessionToken) ||
          tracker.isSuppressed(canonicalKey)
        )
          return false;
        const live = options.getWatchedThread(environmentId, state.thread.id);
        if (
          !live ||
          !options.inProjectScope(environmentId, live.thread.projectId) ||
          options.isSnoozed(live, Date.now()) ||
          isHiddenNativeThread(
            currentEchoState(),
            options.getProjects(),
            {
              ...live.thread,
              environmentId,
            },
            options.getHiddenThreadKeys(),
          )
        )
          return false;
        return kind === "input"
          ? live.attention !== null && live.attention === state.attention
          : live.settled &&
              live.completedAt === state.completedAt &&
              live.thread.latestRun?.runId === state.thread.latestRun?.runId;
      };
    },

    reconcileNativeEnvironment(
      environmentId: EnvironmentId,
      liveThreads: ReadonlyMap<ThreadId, TState>,
      now: number,
    ): void {
      // Only queued alerts and mirrored Actions need reconciliation. Avoid walking
      // the entire environment or reading every thread's snooze state on each event.
      closeStaleNativeToasts();
      const result = tracker.reconcileNativeEnvironment({
        environmentId,
        liveThreads: {
          get(threadId) {
            const state = liveThreads.get(threadId);
            return (
              state && toNativeThreadSnapshot(environmentId, state, options.isSnoozed(state, now))
            );
          },
        },
        echoState: currentEchoState(),
        visibility: buildVisibility(now),
      });
      if (result.closedActionIds.length > 0) {
        closeActionToasts(result.closedActionIds);
      }
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
    },

    reconcileHidden(shouldCloseNativeKey: (threadKey: string) => boolean): void {
      const now = Date.now();
      const result = tracker.reconcileHidden({
        shouldCloseNativeKey,
        echoState: currentEchoState(),
        visibility: buildVisibility(now),
        now: hostNow(),
      });
      if (result.closedActionIds.length > 0) {
        closeActionToasts(result.closedActionIds);
      }
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
    },

    pruneRemovedEnvironments(activeIds: ReadonlySet<EnvironmentId>): void {
      const result = tracker.pruneRemovedEnvironments(activeIds);
      if (result.closedActionIds.length > 0) {
        closeActionToasts(result.closedActionIds);
      }
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
    },

    syncSettings(): void {
      const { notificationMode, inAppNotificationsEnabled } = options.getClientSettings();
      if (!inAppNotificationsEnabled) {
        closeAllActionToasts();
      }
      if (!hasDesktopNotifications(notificationMode) && tracker.clearPending().badgeChanged) {
        options.setNotificationBadge(0);
      }
      syncEchoSnapshot(latestSnapshot);
    },

    clearPending(): void {
      tracker.clearPending();
      options.setNotificationBadge(0);
    },

    dispose(): void {
      disposed = true;
      closeStaleNativeToasts();
      clearExpirationTimer();
      unsubscribeEcho();
      unsubscribeRoute();
      if (tracker.clearPending().badgeChanged) options.setNotificationBadge(0);
      closeAllActionToasts();
    },
  };
}
