import { useOrderedActions } from "../sidebar/useSidebarOutline";
import type { Action, ActionId, SpaceId } from "@echo/contracts";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import { extractThreadRouteRef } from "../sidebar/scope";
import { threadRouteState } from "../sidebar/threadRouteState";
import { boardDestination, resolveEchoRouteTarget } from "../routes/echoRoutes";
import { orbitLayoutStorageKey, readPersistedOrbitLayout } from "../stores/orbitLayoutStore";
import { canBeginAction, getNextActionAfterRemoval, type SnoozePreset } from "./ActionView.logic";
import {
  actionOriginForLink,
  readActionEntry,
  selectActionQueue,
  sourceEntry,
  stepsToOrigin,
  type ActionCollection,
  type ActionEntry,
  type ActionOrigin,
} from "./actionOrigin";

declare module "@tanstack/react-router" {
  interface HistoryState {
    echoAction?: ActionEntry;
  }
}

export function useActionOrigin(): ActionOrigin | null {
  const { activeMasterEnvironmentId } = useEcho();
  const entry = readActionEntry(useLocation());
  return entry && entry.origin.masterId === activeMasterEnvironmentId ? entry.origin : null;
}

function savedClustersFor(origin: ActionOrigin) {
  return origin.collection.kind === "cluster" && origin.masterId
    ? readPersistedOrbitLayout(orbitLayoutStorageKey(origin.masterId)).clusters
    : [];
}

/** A sidebar card starts a workspace queue. During triage it mirrors the
 * collection that was opened, even when it came from a worker or a Goal. */
export function useOpenActionQueue(spaceId: SpaceId | null) {
  const { state, activeMasterEnvironmentId } = useEcho();
  const entry = useActionOrigin();
  const origin: ActionOrigin =
    entry && entry.collection.kind !== "history"
      ? entry
      : {
          presentation: "standard",
          spaceId,
          collection: { kind: "workspace" },
          masterId: activeMasterEnvironmentId,
          returnTo: null,
        };
  const queue = selectActionQueue(state, origin, savedClustersFor(origin));
  return {
    ...queue,
    actions: useOrderedActions(queue.actions, origin.spaceId),
    collection: origin.collection,
  };
}

export function useNavigateAction() {
  const navigate = useNavigate();
  return (id: ActionId, origin: ActionOrigin, replace = false) => {
    void navigate({
      to:
        origin.presentation === "orbit"
          ? "/echo/orbit/actions/$actionId"
          : "/echo/actions/$actionId",
      params: { actionId: id },
      state: { echoAction: { id, origin } },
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
  const { state, activeMasterEnvironmentId } = useEcho();
  const router = useRouter();
  const go = useNavigateAction();
  return (
    id: ActionId,
    options: {
      readonly spaceId: SpaceId | null;
      readonly collection?: ActionCollection;
      readonly fromPanel?: boolean;
      readonly presentation?: ActionOrigin["presentation"];
    },
  ) => {
    const source = router.state.location;
    const route = resolveEchoRouteTarget(source.pathname);
    const previous = readActionEntry(source)?.origin;
    const action = state.actions.get(id);
    const target =
      previous && previous.masterId === activeMasterEnvironmentId
        ? previous.returnTo
        : sourceEntry(source);
    const panel =
      options.fromPanel && route?.kind === "orchestrator"
        ? useOrchestratorPanelStore.getState().panelsByScope[options.spaceId ?? "root"]
        : null;
    go(id, {
      spaceId: board ? board.origin.spaceId : options.spaceId,
      masterId: activeMasterEnvironmentId,
      collection:
        action && action.status !== "open"
          ? { kind: "history" }
          : (options.collection ?? board?.origin.collection ?? { kind: "workspace" }),
      presentation: options.presentation ?? (route?.kind === "orbit" ? "orbit" : "standard"),
      returnTo:
        target && panel
          ? { ...target, panel: { actionId: id, filter: panel.actionsFilter } }
          : target,
    });
  };
}

export function useLeaveAction() {
  const router = useRouter();
  const navigate = useNavigate();
  return (origin: ActionOrigin, unavailable = false) => {
    const target = unavailable ? null : origin.returnTo;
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
          state: threadRouteState(origin.spaceId),
          replace: true,
        });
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
  const { state, activeMasterEnvironmentId } = useEcho();
  const router = useRouter();
  const location = useLocation();
  const stored = useActionOrigin();
  const [direct] = useState(() =>
    actionOriginForLink(state, action, presentation, activeMasterEnvironmentId),
  );
  const origin = stored ?? direct;
  const source = selectActionQueue(state, origin, clusters ?? savedClustersFor(origin));
  const queue = {...source, actions: useOrderedActions(source.actions, origin.spaceId)};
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
