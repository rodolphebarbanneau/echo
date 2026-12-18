import { useOrderedActions } from "../sidebar/useSidebarOutline";
import type { MouseEvent } from "react";
import { toastManager } from "../t3";
import { resolveActionLocale, type Action, type ActionId, type SpaceId } from "@echo/contracts";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useEcho, useOptionalEcho } from "../EchoProvider";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { extractThreadRouteRef } from "../sidebar/scope";
import { threadRouteState } from "../sidebar/threadRouteState";
import { boardDestination, resolveEchoRouteTarget } from "../routes/echoRoutes";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { detectSpaceConversationLocale } from "./actionLocale";
import { useRecoveryLanguage } from "./recoverySubjects";
import { canBeginAction, getNextActionAfterRemoval, type SnoozePreset } from "./ActionView.logic";
import {
  actionOriginForLink,
  conversationReturn,
  createReportRestartReview,
  isEligibleReportRestartAction,
  parseConversationActionHref,
  readActionEntry,
  readActiveReportRestartReview,
  resolveConversationActionTarget,
  selectActionQueue,
  sourceEntry,
  stampReportRestartReview,
  stepsToOrigin,
  type ActionCollection,
  type ActionEntry,
  type ActionOrigin,
  type ActiveReportRestartReview,
  type ReportRestartReviewIntent,
} from "./actionOrigin";

export { createReportRestartReview, resolveConversationActionTarget };
export type { ActiveReportRestartReview, ReportRestartReviewIntent };

declare module "@tanstack/react-router" {
  interface HistoryState {
    echoAction?: ActionEntry;
  }
}

export function useActionOrigin(): ActionOrigin | null {
  const { activeHostEnvironmentId } = useEcho();
  const entry = readActionEntry(useLocation());
  return entry && entry.origin.masterId === activeHostEnvironmentId ? entry.origin : null;
}

/** Read a validated restart-review deep-link request for `actionId` on the active host.
 * Safe when rendered outside EchoProvider or RouterProvider (returns null). */
export function useActionReportReview(
  actionId: ActionId | null | undefined,
  activeHostEnvironmentId?: string | null,
): ActiveReportRestartReview | null {
  const echo = useOptionalEcho();
  const hostId =
    activeHostEnvironmentId !== undefined
      ? activeHostEnvironmentId
      : (echo?.activeHostEnvironmentId ?? null);
  const router = useRouter({ warn: false });
  const location = useSyncExternalStore(
    (notify) => (router ? router.subscribe("onResolved", notify) : () => {}),
    () => router?.state.location ?? null,
    () => null,
  );
  if (!actionId || !location) return null;
  return readActiveReportRestartReview(location, actionId, hostId);
}

function useSourceClusters(origin: ActionOrigin) {
  const grouped = origin.collection.kind === "cluster";
  return useOrbitLayoutStore((layout) => (grouped ? layout.clusters : undefined));
}

/** A sidebar card starts a workspace queue. During triage it mirrors the
 * collection that was opened, even when it came from a worker or a Goal. */
export function useOpenActionQueue(spaceId: SpaceId | null) {
  const { state, activeHostEnvironmentId } = useEcho();
  const entry = useActionOrigin();
  const origin: ActionOrigin =
    entry && entry.collection.kind !== "history"
      ? entry
      : {
          presentation: "standard",
          spaceId,
          collection: { kind: "workspace" },
          masterId: activeHostEnvironmentId,
          returnTo: null,
        };
  const queue = selectActionQueue(state, origin, useSourceClusters(origin));
  return {
    ...queue,
    actions: useOrderedActions(queue.actions, origin.spaceId),
    collection: origin.collection,
  };
}

export function useNavigateAction() {
  const navigate = useNavigate();
  return (
    id: ActionId,
    origin: ActionOrigin,
    replace = false,
    reportReview?: ReportRestartReviewIntent | null,
  ) => {
    const entry: ActionEntry = reportReview ? { id, origin, reportReview } : { id, origin };
    void navigate({
      to:
        origin.presentation === "orbit"
          ? "/echo/orbit/actions/$actionId"
          : "/echo/actions/$actionId",
      params: { actionId: id },
      state: { echoAction: entry },
      replace,
    });
  };
}

export const BoardActionContext = createContext<{
  readonly origin: ActionOrigin;
  readonly actions: readonly Action[];
} | null>(null);

export function useOpenAction() {
  const board = useContext(BoardActionContext);
  const { state, activeHostEnvironmentId } = useEcho();
  const router = useRouter();
  const go = useNavigateAction();
  return (
    id: ActionId,
    options: {
      readonly spaceId: SpaceId | null;
      readonly collection?: ActionCollection;
      readonly fromPanel?: boolean;
      readonly conversationSpaceId?: SpaceId | null;
      readonly presentation?: ActionOrigin["presentation"];
      readonly reportReview?: ReportRestartReviewIntent | null;
    },
  ) => {
    const source = router.state.location;
    const route = resolveEchoRouteTarget(source.pathname);
    const previous = readActionEntry(source)?.origin;
    const action = state.actions.get(id);
    const target =
      previous && previous.masterId === activeHostEnvironmentId
        ? previous.returnTo
        : sourceEntry(source);
    const panel =
      options.fromPanel && route?.kind === "orchestrator"
        ? useOrchestratorPanelStore.getState().panelsByScope[options.spaceId ?? "root"]
        : null;
    go(
      id,
      {
        spaceId: board ? board.origin.spaceId : options.spaceId,
        masterId: activeHostEnvironmentId,
        collection:
          action && action.status !== "open"
            ? { kind: "history" }
            : (options.collection ?? board?.origin.collection ?? { kind: "workspace" }),
        presentation: options.presentation ?? (route?.kind === "orbit" ? "orbit" : "standard"),
        returnTo:
          target && panel
            ? { ...target, panel: { actionId: id, filter: panel.actionsFilter } }
            : target && options.conversationSpaceId !== undefined
              ? { ...target, conversationSpaceId: options.conversationSpaceId }
              : target,
      },
      false,
      options.reportReview,
    );
  };
}

// ChatMarkdown treats a relative link as a new browser window. Resolve
// canonical Action links inside Echo, including hash-based desktop routes.
export function useConversationActionLink(spaceId: SpaceId | null) {
  const { state, getState } = useEcho();
  const appLanguage = useRecoveryLanguage();
  const router = useRouter();
  const openAction = useOpenAction();
  return (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!link || !event.currentTarget.contains(link)) return;
    const parsed = parseConversationActionHref(link.getAttribute("href") ?? "");
    if (!parsed) return;
    event.preventDefault();
    event.stopPropagation();
    const route = resolveEchoRouteTarget(router.state.location.pathname);
    const routeSpaceId = route && "spaceId" in route ? (route.spaceId ?? null) : null;
    const effectiveScope = spaceId ?? routeSpaceId;
    const liveState = getState?.() ?? state;
    const target = resolveConversationActionTarget(liveState, effectiveScope, parsed.actionId);
    if (!target) {
      const locale = resolveActionLocale({
        conversationLocale: detectSpaceConversationLocale(liveState, effectiveScope),
        appLanguage,
      });
      toastManager.add({
        type: "error",
        title:
          locale === "fr"
            ? "Cette décision n’est pas disponible dans cette conversation."
            : "This decision is unavailable in this conversation.",
      });
      return;
    }
    const reportReview =
      parsed.reportReview && isEligibleReportRestartAction(target.action)
        ? stampReportRestartReview(parsed.reportReview)
        : undefined;
    openAction(target.action.id, {
      spaceId: target.spaceId,
      conversationSpaceId: effectiveScope,
      ...(reportReview ? { reportReview } : {}),
    });
  };
}

export function useLeaveAction() {
  const router = useRouter();
  const navigate = useNavigate();
  return (origin: ActionOrigin, unavailable = false) => {
    const target = conversationReturn(origin, unavailable);
    if (target) {
      const path = target.href.split(/[?#]/, 1)[0]!;
      const route = resolveEchoRouteTarget(path);
      if (target.panel && route?.kind === "orchestrator" && route.spaceId === origin.spaceId) {
        const scope = origin.spaceId ?? "root";
        const store = useOrchestratorPanelStore.getState();
        store.openScopePanel(scope, {
          surface: { id: "actions", kind: "actions" },
          actionsFilter: target.panel.filter,
        });
        store.openScopeActionDetail(scope, target.panel.actionId);
      }
      const steps = stepsToOrigin(router.state.location, target);
      if (steps) router.history.go(-steps);
      else if (extractThreadRouteRef(path)) {
        void navigate({
          href: target.href,
          state: threadRouteState(
            target.conversationSpaceId === undefined ? origin.spaceId : target.conversationSpaceId,
          ),
          replace: true,
        });
      } else if (route?.kind === "orbit" && target.conversationSpaceId !== undefined) {
        void navigate({ href: target.href, state: { echoOrbitConversation: true }, replace: true });
      } else void navigate({ href: target.href, replace: true });
      return;
    }
    const spaceId = unavailable ? null : origin.spaceId;
    if (origin.presentation === "orbit") {
      if (spaceId)
        void navigate({ to: "/echo/orbit/spaces/$spaceId", params: { spaceId }, replace: true });
      else void navigate({ to: "/echo/orbit", replace: true });
    } else {
      void navigate({ ...boardDestination(spaceId, null), replace: true });
    }
  };
}

/** Mount once per decision. Keep the order seen at submission, then intersect
 * it with the latest feed when the server accepts the decision. */
export function useActionQueue(
  action: Action | null,
  presentation: ActionOrigin["presentation"],
  clusters?: Parameters<typeof selectActionQueue>[2],
) {
  const { state, activeHostEnvironmentId } = useEcho();
  const router = useRouter();
  const location = useLocation();
  const stored = useActionOrigin();
  const [direct] = useState(() =>
    actionOriginForLink(state, action, presentation, activeHostEnvironmentId),
  );
  const origin = stored ?? direct;
  const saved = useSourceClusters(origin);
  const source = selectActionQueue(state, origin, clusters ?? saved);
  const queue = { ...source, actions: useOrderedActions(source.actions, origin.spaceId) };
  const goTo = useNavigateAction();
  const leave = useLeaveAction();
  const key = location.state.__TSR_key;
  const latest = useRef<{ action: Action | null; queue: typeof queue } | null>(null);
  const submitting = useRef(false);
  const lastOrder = useRef(queue.actions);

  useLayoutEffect(() => {
    latest.current = { action, queue };
    if (
      !submitting.current &&
      action?.status === "open" &&
      queue.actions.some((item) => item.id === action.id)
    ) {
      lastOrder.current = queue.actions;
    }
    return () => {
      latest.current = null;
    };
  });

  function isCurrent() {
    return latest.current !== null && router.state.location.state.__TSR_key === key;
  }

  function begin(target: Action) {
    const current = latest.current?.action;
    if (!isCurrent() || !canBeginAction(current, target, submitting.current)) return false;
    submitting.current = true;
    return true;
  }

  function advance() {
    const current = latest.current?.queue;
    if (!current?.available || !isCurrent() || !action) return;
    const next = getNextActionAfterRemoval(lastOrder.current, action.id, current.actions);
    if (next) goTo(next, origin, true);
    else leave(origin);
  }

  return {
    ...queue,
    origin,
    begin,
    end: () => {
      submitting.current = false;
    },
    isCurrent,
    advance,
    go: (id: ActionId) => goTo(id, origin),
    leave: () => leave(origin, !queue.available),
  };
}

// The sidebar and detail use the same command for the displayed Action. This keeps
// the submission lock, Undo and automatic advancement with the active history entry.
type SnoozeCommand = (action: Action, preset: SnoozePreset) => Promise<void>;
const detailSnooze = new WeakMap<ReturnType<typeof useRouter>, SnoozeCommand>();

export function useRegisterDetailSnooze(command: SnoozeCommand) {
  const router = useRouter();
  useLayoutEffect(() => {
    detailSnooze.set(router, command);
    return () => {
      if (detailSnooze.get(router) === command) detailSnooze.delete(router);
    };
  }, [router, command]);
}

export function useDetailSnooze() {
  const router = useRouter();
  return (action: Action, preset: SnoozePreset) => detailSnooze.get(router)?.(action, preset);
}
