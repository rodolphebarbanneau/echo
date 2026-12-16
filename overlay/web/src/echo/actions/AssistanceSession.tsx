import {
  assistanceExpiresAt,
  type Action,
  type EffectId,
  type ManagedThread,
  type ScopedThreadRef,
} from "@echo/contracts";
import { managedThreadKey, type EchoClientState } from "@echo/client/sync";
import { AuthPreviewOperateScope } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MonitorIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  Button,
  dockFloatingPreviewInPanel,
  readThreadPreviewState,
  scopeThreadRef,
  setActivePreviewTab,
  toastManager,
  useEnvironmentScope,
  usePreviewAvailable,
  usePreviewSession,
  useRightPanelStore,
  useThreadPreviewState,
} from "../t3";
import {
  approvedAssistance,
  assistanceWorker,
  type PreviewState,
  sharedTabs,
} from "./sharedBrowser";

export function AssistanceSession({ action }: { action: Action }) {
  const { state } = useEcho();
  const worker = assistanceWorker(action, state.managedThreads.values());
  if (worker) return <WorkerBrowser worker={worker} />;
  return <AssistanceNotice action={action} state={state} />;
}

function deliveryIssue(action: Action, state: Pick<EchoClientState, "effects" | "actions">) {
  if (action.deliveryId && approvedAssistance(action)) {
    const delivery = state.effects.get(action.deliveryId as EffectId);
    // A restart can leave the launch planned but marked for attention.
    // Only the engine's exact failure receipt is relevant to this approval.
    for (const notice of state.actions.values()) {
      if (
        notice.kind === "failed" &&
        notice.source === "engine" &&
        notice.spaceId === action.spaceId &&
        notice.sourceRef === action.id &&
        notice.dedupeKey === "delivery:" + action.deliveryId
      ) {
        return notice.summary;
      }
    }
    if (delivery?.actionId === action.id && delivery.status === "failed")
      return "Echo couldn’t confirm the browser started. Check the worker before requesting fresh approval.";
  }
  return null;
}

export function AssistanceNotice({
  action,
  state,
}: {
  action: Action;
  state: Pick<EchoClientState, "effects" | "actions">;
}) {
  const expires = assistanceExpiresAt(action);
  if (expires === null) return null;
  if (action.status === "expired" || !Number.isFinite(expires))
    return (
      <p className="my-2 text-sm text-muted-foreground">
        This approval expired. Ask the Orchestrator for a fresh request to start a browser.
      </p>
    );
  if (action.status === "open" || action.status === "snoozed")
    return (
      <p className="my-2 text-xs text-muted-foreground">
        Approval expires at{" "}
        <time dateTime={new Date(expires).toISOString()}>
          {new Date(expires).toLocaleTimeString()}
        </time>{" "}
        (15 minutes after the request).
      </p>
    );
  if (!approvedAssistance(action)) return null;
  const failure = deliveryIssue(action, state);
  if (failure)
    return (
      <p role="status" className="my-2 text-sm text-warning-foreground">
        {failure}
      </p>
    );
  return (
    <p className="my-2 text-sm text-muted-foreground">
      No shared browser is linked yet. The link appears here when the helper starts.
    </p>
  );
}

// Embedded worker chats do not own a native Browser panel. Offer an explicit
// handoff here as well, without switching tabs while the user is typing.
export function HelperBrowser({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { state } = useEcho();
  const worker = state.managedThreads.get(
    managedThreadKey(threadRef.environmentId, threadRef.threadId),
  );
  if (!worker?.assistanceActionId || !worker.managed || worker.purpose !== "helper") return null;
  return (
    <div className="shrink-0 px-3">
      <WorkerBrowser worker={worker} embedded />
    </div>
  );
}

function WorkerBrowser({
  worker,
  embedded = false,
}: {
  worker: ManagedThread;
  embedded?: boolean;
}) {
  const allowed = useEnvironmentScope(worker.environmentId, AuthPreviewOperateScope);
  const available = usePreviewAvailable(worker.environmentId);
  return (
    <BrowserAccess allowed={allowed} available={available}>
      <SharedBrowser worker={worker} embedded={embedded} />
    </BrowserAccess>
  );
}

export function BrowserAccess({
  allowed,
  available,
  children,
}: {
  allowed: boolean;
  available: boolean;
  children: ReactNode;
}) {
  if (!allowed || !available)
    return (
      <p className="my-2 text-sm text-muted-foreground">
        Open this Action on a device with browser access to the helper’s machine.
      </p>
    );
  return children;
}

// Only existing-tab operations belong here. Opening a new tab would silently
// detach the user from the browser the helper is waiting for.
export interface SharedBrowserNavigation {
  read: (ref: ScopedThreadRef) => PreviewState;
  activate: (ref: ScopedThreadRef, tabId: string) => void;
  openBrowser: (ref: ScopedThreadRef, tabId: string) => void;
  dock: (ref: ScopedThreadRef) => void;
  warn: (message: string) => void;
  navigate: (options: {
    to: "/$environmentId/$threadId";
    params: ScopedThreadRef;
    state: ReturnType<typeof threadRouteState>;
  }) => void;
}

function SharedBrowser({ worker, embedded }: { worker: ManagedThread; embedded: boolean }) {
  const navigate = useNavigate();
  const ref = scopeThreadRef(worker.environmentId, worker.threadId);
  usePreviewSession(ref);
  const state = useThreadPreviewState(ref);
  return (
    <SharedBrowserView
      worker={worker}
      embedded={embedded}
      state={state}
      navigation={{
        read: readThreadPreviewState,
        activate: setActivePreviewTab,
        openBrowser: (target, tabId) => useRightPanelStore.getState().openBrowser(target, tabId),
        dock: dockFloatingPreviewInPanel,
        warn: (title) => toastManager.add({ type: "warning", title }),
        navigate: (options) => void navigate(options),
      }}
    />
  );
}

export function SharedBrowserView({
  worker,
  embedded,
  state,
  navigation,
}: {
  worker: ManagedThread;
  embedded: boolean;
  state: PreviewState;
  navigation: SharedBrowserNavigation;
}) {
  const { environmentId, threadId } = worker;
  const ref = scopeThreadRef(environmentId, threadId);
  const tabs = sharedTabs(state, ref, state.serverEpoch);
  if (embedded && tabs.length === 0) return null;

  function open(tab?: (typeof tabs)[number]) {
    if (tab) {
      const { tabId, automationOwner } = tab;
      // The list can change between render and click. Never open a replacement
      // blank tab or infer that navigating attached a viewer.
      if (
        !sharedTabs(navigation.read(ref), ref, state.serverEpoch).some(
          (current) => current.tabId === tabId && current.automationOwner === automationOwner,
        )
      ) {
        navigation.warn("This shared tab is no longer available.");
        return;
      }
      navigation.activate(ref, tabId);
      navigation.openBrowser(ref, tabId);
      navigation.dock(ref);
    }
    navigation.navigate({
      to: "/$environmentId/$threadId",
      state: threadRouteState(worker.spaceId),
      params: ref,
    });
  }
  return (
    <section aria-label="Supervised browser" className="my-3 flex flex-wrap items-center gap-2">
      {tabs.map((tab) => (
        <Button key={tab.tabId} variant="outline" size="sm" onClick={() => open(tab)}>
          <MonitorIcon className="size-3.5" />
          {tabs.length === 1 ? (
            "Open shared browser"
          ) : (
            <span className="truncate">
              Open{" "}
              {tab.navStatus._tag === "Idle" ? "shared tab" : tab.navStatus.title || "shared tab"} ·{" "}
              {tab.tabId.slice(-6)}
            </span>
          )}
        </Button>
      ))}
      {!embedded && (
        <Button size="sm" variant="ghost" onClick={() => open()}>
          Open helper thread
        </Button>
      )}
      <p className="basis-full text-xs text-muted-foreground">
        {tabs.length
          ? "Keep this tab visible. The helper can continue once the shared browser is on screen."
          : state.listLoaded
            ? "No shared tab is available. Check the helper thread for its latest update."
            : "Checking for the helper’s shared tab…"}
      </p>
    </section>
  );
}
