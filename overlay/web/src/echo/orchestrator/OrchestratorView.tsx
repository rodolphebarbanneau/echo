import { pendingActionCounts } from "../sidebar/spacePicker";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectGoalProgress, selectSpaceGoals } from "@echo/client/state/goals";
import { type ActionId, type GoalId, type SpaceId } from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  BotIcon,
  ActivityIcon,
  MessagesSquareIcon,
  HistoryIcon,
  InboxIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightIcon,
  PlusIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useEcho } from "../EchoProvider";
import { ActionDetailSurface, ActionsSurface } from "../actions/ActionsSurface";
import { GoalMeter, formatShortDate } from "../components/EchoBrand";
import { WorkspaceTools } from "../components/PageHeader";
import { isEditableOrModalActive } from "../echoKeys";
import { resolveEchoRouteTarget } from "../routes/echoRoutes";
import {
  DEFAULT_SCOPE_PANEL_STATE,
  ORCHESTRATOR_PANEL_MIN_WIDTH,
  clampOrchestratorWidth,
  getOrchestratorMaxWidth,
  useIsOrchestratorDesktop,
  useOrchestratorPanelStore,
  type OrchestratorRightSurface,
} from "../stores/orchestratorPanelStore";
import {
  Badge,
  Button,
  COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
  Kbd,
  Menu,
  MenuItem,
  MenuPopup,
  MenuShortcut,
  MenuTrigger,
  PanelTabCloseButton,
  RightPanelResizeHandle,
  ScrollArea,
  SharedTooltipTrigger,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  SidebarInset,
  Toggle,
  WorkspacePageHeader,
  cn,
  isElectron,
  observeResize,
  useResizeDrag,
} from "../t3";
import { EchoOrchestratorBody } from "./OrchestratorPanel";
import { OrchestratorBreadcrumb } from "./OrchestratorSpaceSwitcher";
import { OrchestratorHistory } from "./OrchestratorHistory";
import { OrchestratorDetails } from "./OrchestratorDetails";
import { ActivitySurface, WorkerConversationSurface, WorkersSurface } from "./OrchestratorWork";
import { useWorkerNavigation, type WorkerTarget } from "./workerNavigation";
import { OrchestratorSideChat } from "./OrchestratorSideChat";
import { useOrchestratorWork } from "./useOrchestratorWork";
import { resolveOrchestratorThreadId, hasRunningWake } from "../sidebar/scope";
import { scopeThreadRef, useQuietThreadShell } from "../t3";
import { conversationBadges, conversationStatus, sessionKey } from "./threadSession";

function OrchestratorGoalsSurface({
  spaceId,
  onOpenGoal,
}: {
  readonly spaceId: SpaceId | null;
  readonly onOpenGoal: (spaceId: SpaceId, goalId: GoalId) => void;
}) {
  const { state } = useEcho();

  const goals =
    spaceId !== null
      ? selectSpaceGoals(state, spaceId)
      : [...state.goals.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
      {goals.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
          <TargetIcon className="size-6 text-muted-foreground/60" />
          <p className="mt-3 text-xs font-medium text-foreground">No goals in this scope yet</p>
          <p className="mt-1 max-w-[28ch] text-2xs leading-relaxed text-muted-foreground">
            Create a goal on a space board so Echo can track checks and progress.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border/70">
          {goals.map((goal) => {
            const spaceRecord = state.spaces.get(goal.spaceId) ?? null;
            const progress = selectGoalProgress(state, goal.id);
            return (
              <li key={goal.id}>
                <button
                  type="button"
                  onClick={() => onOpenGoal(goal.spaceId, goal.id)}
                  className="flex w-full cursor-pointer flex-col gap-1.5 px-3.5 py-3 text-left transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-foreground">
                      {goal.title}
                    </span>
                    <Badge variant={goal.status === "achieved" ? "success" : "secondary"} size="sm">
                      {goal.status === "achieved"
                        ? "Achieved"
                        : goal.status === "paused"
                          ? "Paused"
                          : "Active"}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground tabular-nums">
                    {spaceId === null && spaceRecord ? (
                      <span className="inline-flex items-center gap-1">
                        <SpaceIcon space={spaceRecord} size={16} />
                        <span>{spaceRecord.name}</span>
                      </span>
                    ) : null}
                    {goal.closeMode === "standing" ? (
                      <span>Standing</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <GoalMeter met={progress.met} total={progress.total} widthClass="w-12" />
                        <span>
                          {progress.met}/{progress.total}
                        </span>
                      </span>
                    )}
                    {goal.dueAt ? <span>Due {formatShortDate(goal.dueAt)}</span> : null}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </ScrollArea>
  );
}

const surfacesByKind = {
  actions: {
    surface: { id: "actions", kind: "actions" },
    label: "Actions",
    shortcut: "A",
    icon: InboxIcon,
  },
  goals: {
    surface: { id: "goals", kind: "goals" },
    label: "Goals",
    shortcut: "G",
    icon: TargetIcon,
  },
  workers: {
    surface: { id: "workers", kind: "workers" },
    label: "Workers",
    shortcut: "W",
    icon: BotIcon,
  },
  activity: {
    surface: { id: "activity", kind: "activity" },
    label: "Activity",
    shortcut: "V",
    icon: ActivityIcon,
  },
  "side-chat": {
    surface: { id: "side-chat", kind: "side-chat" },
    label: "Side chat",
    shortcut: "S",
    icon: MessagesSquareIcon,
  },
  history: {
    surface: { id: "history", kind: "history" },
    label: "History",
    shortcut: "H",
    icon: HistoryIcon,
  },
} as const;
const surfaceOptions = Object.values(surfacesByKind);

function revealActiveTab(tab: HTMLDivElement | null) {
  if (!tab) return;
  const reveal = () => tab.scrollIntoView({ block: "nearest", inline: "center" });
  reveal();
  const strip = tab.closest("[data-right-panel-tab-list]");
  if (strip) return observeResize([strip, tab], reveal);
}

function WaitingCount({ count }: { readonly count: number }) {
  return count > 0 ? (
    <span
      className="shrink-0 text-2xs tabular-nums text-muted-foreground"
      aria-label={`${count} waiting`}
    >
      {count}
    </span>
  ) : null;
}

function OrchestratorRightPanelEmptyState({
  open,
  waiting,
  onOpen,
  launcherRef,
}: {
  readonly open: boolean;
  readonly waiting: number;
  readonly onOpen: (surface: OrchestratorRightSurface) => void;
  readonly launcherRef: RefObject<HTMLDivElement | null>;
}) {
  const [highlight, setHighlight] = useState(-1);

  const handleGlobalShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!open || event.defaultPrevented || event.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableOrModalActive(event.target)) return;
    const key = event.key.toLowerCase();
    const matched = surfaceOptions.find((opt) => opt.shortcut.toLowerCase() === key);
    if (!matched) return;
    event.preventDefault();
    event.stopPropagation();
    onOpen(matched.surface);
  });

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => handleGlobalShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      !open ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    // The global shortcut handler deliberately ignores modal dialogs, including our own sheet.
    const option = surfaceOptions.find((entry) => entry.shortcut === event.key.toUpperCase());
    if (option) {
      event.preventDefault();
      event.stopPropagation();
      onOpen(option.surface);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setHighlight((prev) => (prev + 1) % surfaceOptions.length);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setHighlight((prev) =>
        prev <= 0
          ? surfaceOptions.length - 1
          : (prev - 1 + surfaceOptions.length) % surfaceOptions.length,
      );
      return;
    }
    if (event.key === "Enter" && event.target === event.currentTarget) {
      const target = surfaceOptions[highlight];
      if (!target) return;
      event.preventDefault();
      onOpen(target.surface);
    }
  };

  return (
    <div
      data-echo-surface-launcher=""
      ref={launcherRef}
      data-workspace-focus-default=""
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Open a surface"
      data-surface-launcher-keys={
        open ? surfaceOptions.map((option) => option.shortcut).join("") : undefined
      }
      className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-(--workspace-topbar-height) outline-none"
    >
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center text-sm font-medium text-foreground">Open a surface</h3>
        <div className="flex flex-col gap-0.5">
          {surfaceOptions.map((option, idx) => (
            <div
              key={option.surface.id}
              className="group relative"
              onMouseEnter={() => setHighlight(idx)}
              onMouseLeave={() => setHighlight((cur) => (cur === idx ? -1 : cur))}
            >
              <button
                type="button"
                data-echo-surface-option={option.surface.id}
                aria-keyshortcuts={option.shortcut}
                onClick={() => onOpen(option.surface)}
                className={cn(
                  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60",
                  highlight === idx && "bg-accent/60",
                )}
              >
                <option.icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.surface.kind === "actions" && <WaitingCount count={waiting} />}
                <Kbd>{option.shortcut}</Kbd>
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function OrchestratorPanelToggle({ spaceId }: { readonly spaceId: SpaceId | null }) {
  const scopeKey = spaceId ?? "root";
  const { activeHostEnvironmentId } = useEcho();
  const rightPanelOpen = useOrchestratorPanelStore(
    (s) => s.hostEnvironmentId === activeHostEnvironmentId && !!s.panelsByScope[scopeKey]?.open,
  );
  const toggleScopePanel = useOrchestratorPanelStore((s) => s.toggleScopePanel);
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label="Toggle right panel"
      side="bottom"
    >
      <Toggle
        variant="ghost"
        size="sm"
        pressed={rightPanelOpen}
        data-right-panel-toggle=""
        data-echo-orch-actions-toggle=""
        aria-label="Toggle right panel"
        className="shrink-0 [-webkit-app-region:no-drag]"
        onPressedChange={() => toggleScopePanel(scopeKey)}
      >
        <PanelRightIcon className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
  );
}

interface OrchestratorViewProps {
  readonly spaceId?: SpaceId | null;
  readonly background?: boolean;
  readonly orbit?: {
    readonly path: ReactNode;
    readonly tools: ReactNode;
    readonly footer: ReactNode;
    readonly onClose: () => void;
  };
}

/** Both presentations share the same split, tab strip and responsive sheet. */
export function OrchestratorView({
  spaceId = null,
  background = false,
  orbit,
}: OrchestratorViewProps) {
  const { state, status, activeHostEnvironmentId: hostEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const isDesktop = useIsOrchestratorDesktop();
  const router = useRouter();
  const scopeKey = spaceId ?? "root";
  const space = spaceId ? (state.spaces.get(spaceId) ?? null) : null;
  const pending = pendingActionCounts(state.actions.values());
  const waiting = pending.get(spaceId) ?? 0;
  const launcherRef = useRef<HTMLDivElement>(null);
  const [detailsHeader, setDetailsHeader] = useState<HTMLDivElement | null>(null);

  const panelState =
    useOrchestratorPanelStore((s) =>
      s.hostEnvironmentId === hostEnvironmentId ? s.panelsByScope[scopeKey] : undefined,
    ) ?? DEFAULT_SCOPE_PANEL_STATE;
  const widthPx = useOrchestratorPanelStore((s) => s.widthPx);
  const setWidthPx = useOrchestratorPanelStore((s) => s.setWidthPx);
  const resetWidth = useOrchestratorPanelStore((s) => s.resetWidth);
  const openScopePanel = useOrchestratorPanelStore((s) => s.openScopePanel);
  const closeScopePanel = useOrchestratorPanelStore((s) => s.closeScopePanel);
  const activateScopeSurface = useOrchestratorPanelStore((s) => s.activateScopeSurface);
  const openScopeActionDetail = useOrchestratorPanelStore((s) => s.openScopeActionDetail);
  const closeScopeSurface = useOrchestratorPanelStore((s) => s.closeScopeSurface);
  const setScopeMaximized = useOrchestratorPanelStore((s) => s.setScopeMaximized);
  const setScopeActionsFilter = useOrchestratorPanelStore((s) => s.setScopeActionsFilter);
  const prefillPrompt = useOrchestratorPanelStore((s) => s.prefillPrompt);

  const [rowWidth, setRowWidth] = useState<number>();
  const [headerMinimum, setHeaderMinimum] = useState(ORCHESTRATOR_PANEL_MIN_WIDTH);
  const maxWidthPx = getOrchestratorMaxWidth(rowWidth);
  const minWidthPx = Math.min(headerMinimum, maxWidthPx);
  const effectiveWidthPx = Math.max(minWidthPx, clampOrchestratorWidth(widthPx, rowWidth));
  const rightPanelOpen = panelState.open;
  const rightPanelMaximized = isDesktop && rightPanelOpen && panelState.maximized;
  const activeSurface: OrchestratorRightSurface | null =
    panelState.surfaces.find((s) => s.id === panelState.activeSurfaceId) ??
    panelState.surfaces[0] ??
    null;

  // Measure the split itself. A width chosen in Orbit must also fit alongside the sidebar.
  const observePanel = (host: HTMLElement | null) => {
    const row = host?.parentElement;
    if (!row) return;
    const measure = () => setRowWidth(row.clientWidth);
    measure();
    return observeResize(row, measure);
  };

  const observeBar = (bar: HTMLDivElement | null) => {
    const tools = bar?.lastElementChild;
    if (!bar || !tools) return;
    const measure = () => {
      // Reserve seven rem for the visible tab and 2.5rem for Add and its gutters.
      const padding = parseFloat(getComputedStyle(bar).paddingRight);
      const tabSpace = 9.5 * parseFloat(getComputedStyle(document.documentElement).fontSize);
      setHeaderMinimum(
        Math.max(ORCHESTRATOR_PANEL_MIN_WIDTH, Math.ceil(padding + tools.clientWidth + tabSpace)),
      );
    };
    measure();
    return observeResize([bar, tools], measure);
  };

  const drag = useResizeDrag<HTMLElement>((event) => {
    const panel = event.currentTarget.parentElement;
    if (!panel) return null;
    return {
      width: effectiveWidthPx,
      edge: "left",
      bounds: { min: minWidthPx, max: maxWidthPx },
      resize(width) {
        panel.style.width = `${width}px`;
        return width;
      },
      finish(width, moved) {
        if (moved) setWidthPx(width);
        panel.style.width = `${moved ? Math.round(width) : effectiveWidthPx}px`;
      },
    };
  });
  const { refresh } = drag;
  useLayoutEffect(() => {
    refresh({ min: minWidthPx, max: maxWidthPx });
  }, [refresh, minWidthPx, maxWidthPx]);
  const resizeHandlers = {
    ref: drag.ref,
    onPointerDown: drag.onPointerDown,
    onPointerMove: drag.onPointerMove,
    onPointerUp: drag.onPointerUp,
    onPointerCancel: drag.onPointerCancel,
    onLostPointerCapture: drag.onLostPointerCapture,
    onDoubleClick: resetWidth,
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWidthPx(Math.min(maxWidthPx, effectiveWidthPx + 24));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidthPx(Math.max(minWidthPx, effectiveWidthPx - 24));
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      resetWidth();
    }
  };

  const openGoal = (spaceId: SpaceId, goalId: GoalId) => {
    if (!isDesktop) closeScopePanel(scopeKey);
    const current = resolveEchoRouteTarget(router.state.location.pathname);
    if (orbit && current?.kind === "orbit" && current.goalId === goalId) {
      orbit.onClose();
      return;
    }
    void navigate({
      to: orbit
        ? "/echo/orbit/spaces/$spaceId/goals/$goalId"
        : "/echo/spaces/$spaceId/goals/$goalId",
      params: { spaceId, goalId },
    });
  };

  const handleDiscussInChat = (prompt: string) => {
    if (rightPanelMaximized) {
      setScopeMaximized(scopeKey, false);
    }
    if (!isDesktop) {
      closeScopePanel(scopeKey);
    }
    prefillPrompt(prompt, spaceId);
  };

  const inlineRightPanelOpen = isDesktop && rightPanelOpen;
  const { work, error: workError } = useOrchestratorWork(spaceId, background);
  const threadId = resolveOrchestratorThreadId(state, spaceId);
  const liveRef =
    threadId && hostEnvironmentId ? scopeThreadRef(hostEnvironmentId, threadId) : null;
  const shell = useQuietThreadShell(liveRef);
  const activity = conversationStatus(shell, hasRunningWake(state, spaceId), status);
  const thinking = activity === "preparing" || activity === "working";
  const running = work?.workers.filter((w) => w.status === "working").length ?? 0;
  const attention = workError || work?.workers.some((w) => w.status === "failed");
  const statusText =
    [
      activity !== "ready" && conversationBadges[activity][0],
      running > 0 && `${running} working`,
      waiting > 0 && `${waiting} waiting on you`,
      (work?.pendingReviews ?? 0) > 0 && "Waiting for checks",
      !thinking && (work?.pendingReports ?? 0) > 0 && "Results awaiting review",
      attention && "Attention required",
    ]
      .filter(Boolean)
      .join(" · ") ||
    (work && !work.pendingOperations ? "All caught up" : work ? "Dispatching" : "");
  const onOpenWorker = (threadRef: WorkerTarget) =>
    openScopePanel(scopeKey, {
      surface: {
        id: `worker:${JSON.stringify([threadRef.environmentId, threadRef.threadId])}`,
        kind: "worker",
        threadRef,
      },
    });
  useWorkerNavigation(background || rightPanelMaximized ? null : liveRef, onOpenWorker);
  const shared = {
    spaceId,
    work,
    onOpenWorker,
    onOpenGoal: openGoal,
    onOpenAction: (id: ActionId) => openScopeActionDetail(scopeKey, id),
  };
  const openKind = (kind: keyof typeof surfacesByKind) =>
    openScopePanel(scopeKey, { surface: surfacesByKind[kind].surface });
  // As in ChatView, only the window controls move to the docked surface.
  const windowControls = (
    <>
      <OrchestratorPanelToggle spaceId={spaceId} />
      {orbit?.tools ?? <WorkspaceTools space={space} />}
    </>
  );

  const renderRightPanelInner = (mode: "inline" | "sheet") => {
    const ownsDesktopTitleBar = isElectron && mode === "inline";
    return (
      <div
        key={sessionKey(hostEnvironmentId, spaceId)}
        data-echo-orchestrator-right-panel=""
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      >
        <div
          data-right-panel-tabbar=""
          ref={mode === "inline" ? observeBar : undefined}
          className={cn(
            "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pl-2 pr-(--echo-chrome-edge-end)",
            ownsDesktopTitleBar && "drag-region wco:pr-(--workspace-native-controls-inset)",
            mode === "inline" && rightPanelMaximized && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          <div className="flex h-full min-w-0 flex-1 items-center gap-1">
            <ScrollArea
              radius="none"
              hideScrollbars
              scrollFade
              className="w-auto min-w-0 shrink"
              data-drag-region-clipped-no-drag={ownsDesktopTitleBar ? "" : undefined}
              data-right-panel-tab-list=""
            >
              <div
                role="tablist"
                aria-label="Orchestrator surfaces"
                className="flex h-full w-max min-w-full items-center gap-1"
              >
                {panelState.surfaces.map((surface) => {
                  const isActive = activeSurface?.id === surface.id;
                  const { label: title, icon: Icon } =
                    surface.kind === "action"
                      ? {
                          label: state.actions.get(surface.actionId)?.ask ?? "Action",
                          icon: InboxIcon,
                        }
                      : surface.kind === "worker"
                        ? {
                            icon: BotIcon,
                            label:
                              work?.workers.find(
                                (w) =>
                                  w.environmentId === surface.threadRef.environmentId &&
                                  w.threadId === surface.threadRef.threadId,
                              )?.title ?? "Worker",
                          }
                        : surfacesByKind[surface.kind];
                  return (
                    <div
                      key={surface.id}
                      ref={isActive ? revealActiveTab : undefined}
                      data-active-tab={isActive}
                      onClick={(event) => {
                        if (event.target === event.currentTarget) {
                          activateScopeSurface(scopeKey, surface.id);
                        }
                      }}
                      className={cn(
                        "cursor-pointer group/tab relative isolate flex h-6 max-w-36 shrink-0 items-center gap-0.5 rounded-md pr-2 pl-1.5 text-xs [-webkit-app-region:no-drag]",
                        isActive
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      <PanelTabCloseButton
                        label={`Close ${title} tab`}
                        onClick={() => closeScopeSurface(scopeKey, surface.id)}
                      >
                        <Icon
                          className={cn(
                            "size-3 shrink-0",
                            surface.kind === "action" && "text-primary",
                          )}
                        />
                      </PanelTabCloseButton>

                      <SharedTooltipTrigger
                        render={
                          <button
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => activateScopeSurface(scopeKey, surface.id)}
                            className="cursor-pointer flex min-w-0 items-center before:absolute before:inset-0 before:-z-10 before:rounded-md focus-visible:outline-none"
                          >
                            <span className="truncate">{title}</span>
                            {surface.kind === "actions" && waiting > 0 && (
                              <span className="ml-1.5">
                                <WaitingCount count={waiting} />
                              </span>
                            )}
                          </button>
                        }
                        label={title}
                      />
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
            {/* Keep add accessible when the strip overflows. */}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label="Add panel surface"
                    data-echo-orch-add-surface=""
                    className="shrink-0 [-webkit-app-region:no-drag]"
                  />
                }
              >
                <PlusIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="start" side="bottom" sideOffset={6}>
                {surfaceOptions.map(({ surface, shortcut, icon: Icon, label }) => (
                  <MenuItem
                    key={surface.id}
                    aria-keyshortcuts={shortcut}
                    onClick={() => openScopePanel(scopeKey, { surface })}
                  >
                    <Icon className="size-3.5" />
                    <span>{label}</span>
                    {surface.kind === "actions" && <WaitingCount count={waiting} />}
                    <MenuShortcut>{shortcut}</MenuShortcut>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </div>

          {/* Right-side layout controls aligned on the single topbar row (mirrors ChatView) */}
          <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
            {mode === "inline" ? (
              <>
                <SharedTooltipTrigger
                  render={
                    <Toggle
                      variant="ghost"
                      size="sm"
                      pressed={rightPanelMaximized}
                      aria-label={rightPanelMaximized ? "Restore panel size" : "Maximize panel"}
                      className="shrink-0 [-webkit-app-region:no-drag]"
                      onPressedChange={() => setScopeMaximized(scopeKey, !rightPanelMaximized)}
                    >
                      {rightPanelMaximized ? (
                        <Minimize2Icon className="size-4" />
                      ) : (
                        <Maximize2Icon className="size-4" />
                      )}
                    </Toggle>
                  }
                  label={rightPanelMaximized ? "Restore panel size" : "Maximize panel"}
                  side="bottom"
                />
                {windowControls}
              </>
            ) : (
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label="Close right panel"
                onClick={() => closeScopePanel(scopeKey)}
              >
                <XIcon className="size-4" />
              </Button>
            )}
          </div>
        </div>

        {/* Active Surface Body (or T3-identical "Open a surface" launcher when no tabs are open) */}
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-right-panel-surface-content=""
        >
          {activeSurface === null ? (
            <OrchestratorRightPanelEmptyState
              launcherRef={launcherRef}
              open={rightPanelOpen && !background}
              waiting={waiting}
              onOpen={(surface) => openScopePanel(scopeKey, { surface })}
            />
          ) : activeSurface.kind === "actions" ? (
            <ActionsSurface
              spaceId={spaceId}
              filter={panelState.actionsFilter}
              onFilterChange={(next) => setScopeActionsFilter(scopeKey, next)}
              onSelectAction={(actionId: ActionId) => openScopeActionDetail(scopeKey, actionId)}
            />
          ) : activeSurface.kind === "action" ? (
            <ActionDetailSurface
              key={activeSurface.actionId}
              actionId={activeSurface.actionId}
              onOpenGoal={openGoal}
              onDiscussInChat={handleDiscussInChat}
            />
          ) : activeSurface.kind === "side-chat" ? (
            <OrchestratorSideChat
              key={threadId ?? "pending"}
              picked={panelState.sideChatId ?? null}
              onPick={(id) => useOrchestratorPanelStore.getState().pickSideChat(scopeKey, id)}
              parent={liveRef}
              spaceId={spaceId}
              onDiscuss={handleDiscussInChat}
              onOpenWorker={onOpenWorker}
              onOpenGoal={openGoal}
              work={work}
            />
          ) : activeSurface.kind === "worker" ? (
            <WorkerConversationSurface
              key={activeSurface.id}
              {...shared}
              threadRef={activeSurface.threadRef}
            />
          ) : workError &&
            (activeSurface.kind === "workers" || activeSurface.kind === "activity") ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              Couldn’t load work from the Master. Retrying…
            </p>
          ) : activeSurface.kind === "workers" ? (
            <WorkersSurface {...shared} />
          ) : activeSurface.kind === "activity" ? (
            <ActivitySurface {...shared} />
          ) : activeSurface.kind === "goals" ? (
            <OrchestratorGoalsSurface spaceId={spaceId} onOpenGoal={openGoal} />
          ) : activeSurface.kind === "history" ? (
            <OrchestratorHistory
              spaceId={spaceId}
              onReturnToLive={() => closeScopePanel(scopeKey)}
            />
          ) : null}
        </div>
      </div>
    );
  };

  const conversation = (
    <EchoOrchestratorBody
      key={sessionKey(hostEnvironmentId, spaceId)}
      overrideSpaceId={spaceId}
      details={
        detailsHeader && !background
          ? {
              rightPanelOpen: inlineRightPanelOpen,
              render: (threadRef, controls) => (
                <OrchestratorDetails
                  threadRef={threadRef}
                  controls={controls}
                  header={detailsHeader}
                  spaceId={spaceId}
                  work={work}
                  onOpenSurface={openKind}
                />
              ),
            }
          : undefined
      }
      background={background}
      wideLayout={!orbit}
      borderlessOrbit={!!orbit}
    />
  );

  const panelSheet =
    !background && !isDesktop ? (
      <Sheet
        open={rightPanelOpen}
        onOpenChange={(next) => (next ? openScopePanel(scopeKey) : closeScopePanel(scopeKey))}
      >
        <SheetPopup
          side="right"
          showCloseButton={false}
          initialFocus={activeSurface ? true : launcherRef}
          className="z-[60] w-[min(440px,calc(100vw-2rem))] max-w-none bg-background p-0 text-foreground"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Orchestrator surfaces</SheetTitle>
            <SheetDescription>
              Actions, goals, workers, activity, side chats and history for this Orchestrator.
            </SheetDescription>
          </SheetHeader>
          {renderRightPanelInner("sheet")}
        </SheetPopup>
      </Sheet>
    ) : null;

  const Frame = orbit ? "section" : SidebarInset;
  return (
    <Frame
      data-echo-orchestrator-view={orbit ? undefined : ""}
      data-orbit-conversation-canvas={orbit ? "" : undefined}
      aria-label={orbit ? "Orchestrator conversation" : undefined}
      data-echo-orch-scope={spaceId ?? "all"}
      className={cn(
        "flex min-h-0 min-w-0 flex-row overflow-hidden [background-image:none]",
        orbit ? "ob-chat-canvas-layer" : "h-dvh w-auto flex-1",
      )}
    >
      {/* Main Full-Stage Orchestrator Thread Column (mirrors T3 ChatView left column) */}
      {!rightPanelMaximized ? (
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            orbit && "ob-chat-column",
          )}
        >
          <WorkspacePageHeader
            data-orbit-topbar={orbit ? "" : undefined}
            electron={isElectron}
            reserveNativeControls={isElectron && !inlineRightPanelOpen}
            className={cn(
              "@container/orchestrator-header relative justify-between gap-2 !pr-(--echo-chrome-edge-end)",
              isElectron && !inlineRightPanelOpen && "wco:!pr-(--workspace-native-controls-inset)",
            )}
          >
            <div className="@container/header flex min-w-0 flex-1 items-center gap-2">
              {orbit ? orbit.path : <OrchestratorBreadcrumb spaceId={spaceId} />}
            </div>

            {/* Narrow columns keep status in Orchestrator details. Reserve the breadcrumb and panel controls. */}
            {statusText && (
              <button
                type="button"
                className={cn(
                  "hidden min-w-0 max-w-[42%] truncate rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent [-webkit-app-region:no-drag] @min-[32rem]/orchestrator-header:block",
                  attention && "text-warning",
                )}
                onClick={() => openKind(waiting ? "actions" : "workers")}
                title={statusText}
              >
                {statusText}
              </button>
            )}
            <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
              {!background && (
                <div
                  ref={setDetailsHeader}
                  data-orchestrator-details
                  className="flex h-full shrink-0 items-center empty:hidden"
                />
              )}
              {!inlineRightPanelOpen && windowControls}
            </div>
          </WorkspacePageHeader>

          {conversation}
          {orbit?.footer}
        </div>
      ) : null}

      {/* Full-Height Scope-Keyed Right Panel (Desktop Split — mirrors T3 ChatRightPanel) */}
      {inlineRightPanelOpen ? (
        <aside
          ref={observePanel}
          aria-label="Orchestrator surfaces"
          className={cn(
            "relative flex min-h-0 flex-col bg-background",
            rightPanelMaximized ? "flex-1" : "shrink-0 border-l border-sidebar-border",
          )}
          style={rightPanelMaximized ? undefined : { width: `${effectiveWidthPx}px` }}
        >
          {!rightPanelMaximized ? (
            <RightPanelResizeHandle
              handlers={resizeHandlers}
              className="echo-surface-resizer text-sidebar-border focus-visible:outline-none"
              label="Resize surface panel"
              aria-valuemin={minWidthPx}
              aria-valuemax={maxWidthPx}
              aria-valuenow={effectiveWidthPx}
              tabIndex={0}
              onKeyDown={handleResizeKeyDown}
            />
          ) : null}
          {renderRightPanelInner("inline")}
        </aside>
      ) : null}

      {panelSheet}
    </Frame>
  );
}
