import {
  assistanceExpiresAt,
  type Action,
  type EffectId,
  type ManagedThread,
  type ScopedThreadRef,
} from "@echo/contracts";
import { managedThreadKey, type EchoClientState } from "@echo/client/sync";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  type PreviewListResult,
} from "@t3tools/contracts";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { MonitorIcon, RefreshCwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  Button,
  appAtomRegistry,
  dockFloatingPreviewInPanel,
  isAppModalPage,
  previewEnvironment,
  readThreadPreviewState,
  scopeThreadRef,
  setActivePreviewTab,
  type ThreadPreviewState,
  toastManager,
  useAtomValue,
  useEnvironment,
  useEnvironmentScope,
  useEnvironmentSupportsServerBrowser,
  usePreviewSession,
  useQuietThreadShell,
  useRightPanelStore,
  useThreadPreviewState,
} from "../t3";
import { AssistanceViewer } from "./AssistanceViewer";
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
      Waiting for the helper to start. Return to this approval under Actions → By you to open the
      shared browser.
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
  if (
    !worker?.assistanceActionId ||
    !worker.managed ||
    !worker.launchedByEcho ||
    worker.purpose !== "helper"
  )
    return null;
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
  const canRead = useEnvironmentScope(worker.environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(worker.environmentId, AuthPreviewOperateScope);
  const available = useEnvironmentSupportsServerBrowser(worker.environmentId);
  const machine = useEnvironment(worker.environmentId);
  const navigate = useNavigate();
  return (
    <BrowserAccess
      allowed={canRead && canOperate}
      available={available}
      offline={!!machine && machine.connection.phase !== "connected"}
      {...(!embedded && canRead
        ? {
            openHelper: () =>
              void navigate({
                to: "/$environmentId/$threadId",
                state: threadRouteState(worker.spaceId),
                params: scopeThreadRef(worker.environmentId, worker.threadId),
              }),
          }
        : {})}
    >
      <SharedBrowser worker={worker} embedded={embedded} />
    </BrowserAccess>
  );
}

export function BrowserAccess({
  allowed,
  available,
  offline = false,
  openHelper,
  children,
}: {
  allowed: boolean;
  available: boolean;
  offline?: boolean;
  openHelper?: () => void;
  children: ReactNode;
}) {
  if (offline || !allowed || !available)
    return (
      <div className="my-2 flex flex-wrap items-center gap-2">
        <p role="status" className="text-sm text-muted-foreground">
          {offline
            ? "Waiting for the helper’s machine to reconnect before checking its tabs."
            : "Open this Action on a device with browser access to the helper’s machine."}
        </p>
        {openHelper && (
          <Button size="sm" variant="ghost" onClick={openHelper}>
            Open helper thread
          </Button>
        )}
      </div>
    );
  return children;
}

type PreviewIndex = Pick<PreviewListResult, "serverEpoch" | "revision">;
type PreviewMirror = PreviewState & Pick<ThreadPreviewState, "serverRevision">;

// The list RPC follows the live connection. The native mirror can still have
// the previous process's tabs, or already be ahead of this list via events.
function reconciledEpoch(state: PreviewMirror, index: PreviewIndex | null) {
  return index && state.serverEpoch === index.serverEpoch && state.serverRevision >= index.revision
    ? index.serverEpoch
    : null;
}

// Only existing-tab operations belong here. Opening a new tab would silently
// detach the user from the browser the helper is waiting for.
export interface SharedBrowserNavigation {
  read: (ref: ScopedThreadRef) => { state: PreviewMirror; index: PreviewIndex } | null;
  refresh: () => void;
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
  const background = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const ref = scopeThreadRef(worker.environmentId, worker.threadId);
  const shell = useQuietThreadShell(ref);
  const status = shell && resolveThreadListStatus(shell);
  const turnEnded =
    !!shell?.latestRun?.completedAt &&
    (status === "ready" || status === "failed" || status === "limited") &&
    !backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);
  usePreviewSession(ref);
  const state = useThreadPreviewState(ref);
  // Subscribe to the same list as the native session sync. A failed list otherwise
  // looks indistinguishable from an indefinitely pending or previously cached one.
  const list = previewEnvironment.list({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId },
  });
  const lookup = useAtomValue(list);
  if (background) return null;
  return (
    <SharedBrowserView
      key={JSON.stringify([
        worker.environmentId,
        worker.threadId,
        worker.spaceId,
        worker.assistanceActionId,
      ])}
      worker={worker}
      embedded={embedded}
      turnEnded={turnEnded}
      state={state}
      index={lookup._tag === "Success" ? lookup.value : null}
      lookup={
        lookup.waiting || lookup._tag === "Initial"
          ? "loading"
          : lookup._tag === "Failure"
            ? "failed"
            : "ready"
      }
      navigation={{
        read: (target) => {
          const current = appAtomRegistry.get(list);
          if (current.waiting || current._tag !== "Success") return null;
          return { state: readThreadPreviewState(target), index: current.value };
        },
        refresh: () => appAtomRegistry.refresh(list),
        activate: setActivePreviewTab,
        openBrowser: (target, tabId) => useRightPanelStore.getState().openBrowser(target, tabId),
        dock: dockFloatingPreviewInPanel,
        warn: (title) => toastManager.add({ type: "warning", title }),
        navigate: (options) => void navigate(options),
      }}
    />
  );
}

type TabLookup = "loading" | "ready" | "failed";

// Show the same short ID the helper can quote. The suffix identifies the
// server process and is identical across all its tabs.
function tabLabel(tabId: string, position: number) {
  return /^(tab_[a-z0-9]{1,24})(?:_|$)/iu.exec(tabId)?.[1] ?? `tab ${position + 1}`;
}

function tabGuidance(lookup: TabLookup, tabCount: number, turnEnded: boolean, embedded: boolean) {
  if (lookup === "failed")
    return embedded
      ? "Couldn’t check the helper’s shared-view status. Retry when the machine is connected."
      : "Couldn’t check the helper’s shared-view status. Open the helper thread for its last update, or retry when the machine is connected.";
  if (lookup === "loading") return "Checking for the helper’s shared tab…";
  if (tabCount > 1) {
    return turnEnded
      ? embedded
        ? "Several shared tabs are open. The last helper turn ended. Choose the helper’s exact tab by its short ID, then choose Open in helper thread to continue."
        : "Several shared tabs are open. The last helper turn ended. Choose the helper’s exact tab by its short ID, then choose Open in helper thread to continue, or open the helper thread to check its reply."
      : embedded
        ? "Several shared tabs are open. Choose the helper’s exact tab by its short ID and keep it visible."
        : "Several shared tabs are open. Choose the helper’s exact tab by its short ID and keep it visible, or open the helper thread to check which tab it is using.";
  }
  if (tabCount === 1) {
    return turnEnded
      ? "The last helper turn ended. Open the shared browser, then choose Open in helper thread to continue."
      : "Keep the shared browser visible. You don’t need to take control to connect.";
  }
  if (embedded) return "No shared tab is available. A new tab won’t reconnect the helper.";
  return turnEnded
    ? "No shared tab is available. The last helper turn ended. Check its reply before starting another session."
    : "No shared tab is available. Open the helper thread to check its progress. There’s no control to hand back.";
}

export function SharedBrowserView({
  worker,
  embedded,
  state,
  index,
  navigation,
  lookup: listStatus = "ready",
  turnEnded = false,
}: {
  worker: ManagedThread;
  embedded: boolean;
  state: PreviewMirror;
  index: PreviewIndex | null;
  navigation: SharedBrowserNavigation;
  lookup?: TabLookup;
  turnEnded?: boolean;
}) {
  const { environmentId, threadId } = worker;
  const ref = scopeThreadRef(environmentId, threadId);
  const epoch = reconciledEpoch(state, index);
  const lookup = listStatus === "ready" && state.listLoaded && !epoch ? "failed" : listStatus;
  const tabs = lookup === "failed" ? [] : sharedTabs(state, ref, epoch);
  type Tab = (typeof tabs)[number];
  const [selected, setSelected] = useState<{
    epoch: string | null;
    tabId: string;
    automationOwner: Tab["automationOwner"];
    attempt: number;
  }>();
  const active =
    selected && selected.epoch === epoch
      ? tabs.find(
          (tab) => tab.tabId === selected.tabId && tab.automationOwner === selected.automationOwner,
        )
      : undefined;
  // A later reveal or reconnect must not silently restore supervision.
  if (selected && !active) setSelected(undefined);

  function open(tab?: Tab, inThread = false) {
    if (tab) {
      const { tabId, automationOwner } = tab;
      const current = navigation.read(ref);
      // The list can change between render and click. Never open a replacement
      // blank tab or infer that navigating attached a viewer.
      if (
        !current ||
        reconciledEpoch(current.state, current.index) !== epoch ||
        !sharedTabs(current.state, ref, epoch).some(
          (candidate) => candidate.tabId === tabId && candidate.automationOwner === automationOwner,
        )
      ) {
        setSelected(undefined);
        navigation.warn("This shared tab is no longer available.");
        navigation.refresh();
        return;
      }
      if (!inThread) {
        setSelected({
          epoch,
          tabId,
          automationOwner,
          attempt: (selected?.attempt ?? 0) + 1,
        });
        return;
      }
      navigation.activate(ref, tabId);
      navigation.openBrowser(ref, tabId);
      navigation.dock(ref);
    }
    setSelected(undefined);
    navigation.navigate({
      to: "/$environmentId/$threadId",
      state: threadRouteState(worker.spaceId),
      params: ref,
    });
  }
  return (
    <section aria-label="Supervised browser" className="my-3 flex flex-wrap items-center gap-2">
      {tabs.map((tab, position) => (
        <Button
          key={tab.tabId}
          variant="outline"
          size="sm"
          className="max-w-full"
          disabled={lookup === "loading"}
          aria-haspopup="dialog"
          onClick={() => open(tab)}
        >
          <MonitorIcon className="size-3.5" />
          {tabs.length === 1 ? (
            "Open shared browser"
          ) : (
            <span className="truncate">
              Open {tabLabel(tab.tabId, position)} ·{" "}
              {tab.navStatus._tag === "Idle" ? "Blank tab" : tab.navStatus.title || "Shared tab"}
            </span>
          )}
        </Button>
      ))}
      {!embedded && (
        <Button size="sm" variant="ghost" onClick={() => open()}>
          Open helper thread
        </Button>
      )}
      {!tabs.length && (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={lookup === "loading"}
          onClick={navigation.refresh}
        >
          <RefreshCwIcon className="size-3.5" />
          {lookup === "failed" ? "Retry" : "Check again"}
        </Button>
      )}
      <p role="status" className="basis-full text-xs text-muted-foreground">
        {tabGuidance(
          lookup === "ready" && !state.listLoaded ? "loading" : lookup,
          tabs.length,
          turnEnded,
          embedded,
        )}
      </p>
      {active && selected && (
        <AssistanceViewer
          target={ref}
          tab={active}
          turnEnded={turnEnded}
          attempt={selected.attempt}
          reconnect={() => open(active)}
          close={() => setSelected(undefined)}
          openInThread={() => open(active, true)}
        />
      )}
    </section>
  );
}
