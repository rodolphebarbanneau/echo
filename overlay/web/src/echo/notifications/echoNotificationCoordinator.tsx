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
  composeActionNotification,
  nativeAttentionCopy,
  subscribeDesktopNotificationPreview,
  type ActionDesktopNotificationPreview,
  type NotificationThreadSource,
} from "./actionNotificationPresentation";
import {
  actionExpirationDeadlineMs,
  actionSoundKind,
  canonicalActionAttentionKey,
  canonicalNativeAttentionKey,
  createUnifiedNotificationTracker,
  isEchoActionEligible,
  isHiddenNativeThread,
  isMirroredNativeKey,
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
    readonly title?: string | null | undefined;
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
    readonly language?: string | undefined;
    readonly desktopNotificationPreview?: ActionDesktopNotificationPreview | undefined;
  };
  readonly getLocale?: () => string | undefined;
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
  readonly isNativeThreadFocused?: (environmentId: EnvironmentId, threadId: ThreadId) => boolean;
  readonly getWatchedThread: (environmentId: EnvironmentId, threadId: ThreadId) => TState | null;
  readonly isSnoozed: (state: TState, now: number) => boolean;
  readonly onWorkspaceSwitch: () => void;
}

function nativeKey(
  environmentId: EnvironmentId,
  state: NativeThreadStateLike,
  kind: NotificationSoundKind,
) {
  return canonicalNativeAttentionKey({
    environmentId,
    threadId: state.thread.id,
    kind,
    status: state.status,
    requestId: state.requestId,
    runId: state.thread.latestRun?.runId ?? null,
  });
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
  const openActionToasts = new Map<
    ActionId,
    Array<{ readonly id: string; readonly isCurrent: () => boolean }>
  >();
  const openActionDesktopGuards = new Map<
    string,
    { readonly close: () => void; readonly isCurrent: () => boolean }
  >();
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
  const closeStaleActionToasts = () => {
    if (!openActionToasts.size) return;
    const { inAppNotificationsEnabled } = options.getClientSettings();
    for (const [actionId, entries] of openActionToasts) {
      const remaining = [];
      for (const entry of entries) {
        if (inAppNotificationsEnabled && entry.isCurrent()) {
          remaining.push(entry);
        } else {
          options.toastManager.close(entry.id);
        }
      }
      if (remaining.length === 0) openActionToasts.delete(actionId);
      else openActionToasts.set(actionId, remaining);
    }
  };
  const closeStaleActionDesktop = () => {
    if (!openActionDesktopGuards.size) return;
    for (const [key, entry] of openActionDesktopGuards) {
      if (entry.isCurrent()) continue;
      openActionDesktopGuards.delete(key);
      entry.close();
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

  const threadSourceFor = (action: Action, now: number): NotificationThreadSource | null => {
    if (!action.environmentId || !action.threadId) return null;
    const watched = options.getWatchedThread(action.environmentId, action.threadId);
    if (!watched) return null;
    return {
      id: watched.thread.id,
      projectId: watched.thread.projectId,
      title: watched.thread.title,
      archivedAt: watched.thread.archivedAt,
      deletedAt: watched.thread.deletedAt,
      snoozed: options.isSnoozed(watched, now),
    };
  };

  const composeForAction = (state: EchoClientState, action: Action, now: number) => {
    const settings = options.getClientSettings();
    return composeActionNotification({
      state,
      action,
      visibility: buildVisibility(now),
      thread: threadSourceFor(action, now),
      language: settings.language,
      explicitLocale: options.getLocale?.(),
      desktopPreview: settings.desktopNotificationPreview,
    });
  };

  const forgetActionToast = (actionId: ActionId, toastId: string) => {
    const remaining = (openActionToasts.get(actionId) ?? []).filter(
      (entry) => entry.id !== toastId,
    );
    if (remaining.length === 0) openActionToasts.delete(actionId);
    else openActionToasts.set(actionId, remaining);
  };

  const closeActionToasts = (actionIds: Iterable<ActionId>) => {
    for (const actionId of actionIds) {
      const entries = openActionToasts.get(actionId);
      if (!entries) continue;
      for (const entry of entries) options.toastManager.close(entry.id);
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
    if (opened !== null) {
      closeActionToasts([opened]);
      closeStaleNativeToasts();
    }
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
        closeStaleNativeToasts();
      }
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
      scheduleExpirationSweep();
    }, delay);
  };

  const presentAction = (action: Action, workspaceKey: string) => {
    const snapshotState = latestSnapshot?.state ?? null;
    if (!snapshotState) return;
    const { notificationMode: mode, inAppNotificationsEnabled } = options.getClientSettings();
    const soundKind = actionSoundKind(action);
    const presentation = composeForAction(snapshotState, action, Date.now());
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
    const currentPresentedAction = (channel: "inApp" | "desktop") => {
      const candidate = currentAction();
      if (!candidate || !latestSnapshot) return null;
      if (
        candidate.spaceId !== action.spaceId ||
        candidate.kind !== action.kind ||
        candidate.threadId !== action.threadId ||
        candidate.environmentId !== action.environmentId ||
        candidate.checkId !== action.checkId
      )
        return null;
      if (channel === "desktop" && !presentation.desktop.isRich) return candidate;
      const livePresentation = composeForAction(latestSnapshot.state, candidate, Date.now());
      if (livePresentation.contentKey !== presentation.contentKey) return null;
      const displayedSubject = presentation.subjectKeys[0];
      if (displayedSubject && !livePresentation.subjectKeys.includes(displayedSubject)) return null;
      if (channel === "desktop" && !livePresentation.desktop.isRich) return null;
      return candidate;
    };

    if (hasNotificationSound(mode)) {
      void options.playNotificationSound(
        soundKind,
        () =>
          hasNotificationSound(options.getClientSettings().notificationMode) &&
          currentAction() !== null,
      );
    }

    if (
      linkedThread &&
      options.isNativeThreadFocused?.(linkedThread.environmentId, linkedThread.threadId)
    )
      return;
    const visibleAndFocused = document.visibilityState === "visible" && document.hasFocus();
    if (visibleAndFocused) {
      if (inAppNotificationsEnabled && activeActionId() !== action.id) {
        const isToastCurrent = () => currentPresentedAction("inApp") !== null;
        const toastId = options.toastManager.add({
          onRemove: () => forgetActionToast(action.id, toastId),
          type: actionToastType(action),
          title: presentation.inApp.title,
          description: presentation.inApp.description,
          data: {
            hideCopyButton: true,
            leadingIcon: actionLeadingIcon(action),
          },
          actionProps: {
            children: presentation.inApp.actionLabel,
            onClick: () => {
              if (!openActionToasts.get(action.id)?.some((entry) => entry.id === toastId)) return;
              options.toastManager.close(toastId);
              const target = currentPresentedAction("inApp");
              if (target) openActionRoute(target.id);
            },
          },
        });
        openActionToasts.set(action.id, [
          ...(openActionToasts.get(action.id) ?? []),
          { id: toastId, isCurrent: isToastCurrent },
        ]);
      }
      return;
    }

    if (!hasDesktopNotifications(mode)) return;

    let notification: Notification | null = null;
    let desktopClosed = false;
    const isDesktopCurrent = () => currentPresentedAction("desktop") !== null;
    const desktopKey = `${canonicalKey}\u0000${action.id}\u0000${(actionSequence += 1)}`;
    const closeDesktop = () => {
      if (desktopClosed) return;
      desktopClosed = true;
      openActionDesktopGuards.delete(desktopKey);
      notification?.close();
    };
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const windows = options.isWindowsPlatform();
      const tag = hashNotificationTag(
        JSON.stringify(["echo", workspaceKey, action.id, windows ? actionSequence : null]),
      );
      try {
        notification = new Notification(presentation.desktop.title, {
          body: presentation.desktop.body,
          tag,
          silent: true,
          requireInteraction: soundKind === "completion" && windows,
        });
        notification.addEventListener("click", () => {
          if (desktopClosed) return;
          const target = currentPresentedAction("desktop");
          if (!target) return;
          closeDesktop();
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          openActionRoute(target.id);
        });
        openActionDesktopGuards.set(desktopKey, {
          close: closeDesktop,
          isCurrent: isDesktopCurrent,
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
        closeNotification: closeDesktop,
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
      closeStaleActionDesktop();
    }
    closeStaleActionToasts();
    closeStaleActionDesktop();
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
  const unsubscribePreviews = subscribeDesktopNotificationPreview(closeStaleActionDesktop);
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
      return tracker.shouldPresentNative(nativeKey(environmentId, state, kind));
    },

    nativeAttentionPreview(kind: NotificationSoundKind) {
      if (kind !== "input") return null;
      // A thread shell doesn't classify private inputs. Never send its title to
      // the OS. Standalone T3 without a mounted Echo workspace keeps its heading.
      const copy = nativeAttentionCopy(options.getClientSettings().language, options.getLocale?.());
      return { ...copy, title: latestSnapshot ? copy.title : undefined };
    },

    /** True when the click belongs to Echo, including an unavailable mirror.
     * Only the exact native request may redirect an alert to a decision. */
    openMirroredAction(
      environmentId: EnvironmentId,
      state: NativeThreadStateLike,
      kind: NotificationSoundKind,
      desktop: boolean,
    ): boolean {
      const key = nativeKey(environmentId, state, kind);
      if (!isMirroredNativeKey(key)) return false;
      if (disposed || tracker.isSuppressed(key)) return true;
      const id = tracker.currentActionId(key);
      if (!id) return false;
      const action = latestSnapshot?.state.actions.get(id);
      if (
        !latestSnapshot?.state.hydrated ||
        !action ||
        canonicalActionAttentionKey(latestSnapshot.workspaceId ?? "default", action) !== key ||
        !isEchoActionEligible(latestSnapshot.state, action, buildVisibility(Date.now()), hostNow())
      )
        return true;
      if (desktop) {
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
      }
      openActionRoute(action.id);
      return true;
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
      const generation = actionGeneration;
      const canonicalKey = nativeKey(environmentId, state, kind);
      // A failed/denied OS notification still earns a badge, but it does not
      // count as presenting the request. A separate sound/foreground toast does.
      const announced = !trackPending || notification !== null;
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
        { trackPending, announced },
      );
      if (result.badgeChanged) {
        options.setNotificationBadge(result.badgeCount);
      }
      // Playback can finish decoding after the request was answered. Keep the
      // same guard for toast clicks, including Windows Notification Center.
      return () => {
        if (
          disposed ||
          generation !== actionGeneration ||
          (owner && owner !== latestSnapshot?.sessionToken) ||
          (!trackPending && activeActionId() === tracker.currentActionId(canonicalKey)) ||
          (announced &&
            isMirroredNativeKey(canonicalKey) &&
            !tracker.hasNativeAnnouncement(canonicalKey)) ||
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
      closeStaleActionToasts();
      closeStaleActionDesktop();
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
      openActionDesktopGuards.clear();
      tracker.clearPending();
      options.setNotificationBadge(0);
    },

    dispose(): void {
      disposed = true;
      closeStaleNativeToasts();
      clearExpirationTimer();
      unsubscribeEcho();
      unsubscribePreviews();
      unsubscribeRoute();
      if (tracker.clearPending().badgeChanged) options.setNotificationBadge(0);
      openActionDesktopGuards.clear();
      closeAllActionToasts();
    },
  };
}
