import { pendingActionCounts } from "../sidebar/spacePicker";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectGoalProgress, selectSpaceGoals } from "@echo/client-runtime/state/goals";
import { type ActionId, type SpaceId, type ThreadId } from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  ChevronDownIcon,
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
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { EchoOfflineBanner, useEcho } from "../EchoProvider";
import { ActionDetailSurface, ActionsSurface } from "../actions/ActionsSurface";
import { GoalMeter, formatShortDate, shortAge } from "../components/EchoBrand";
import { WorkspaceTools } from "../components/PageHeader";
import { Breadcrumb } from "../components/WorkspacePath";
import { isEditableOrModalActive } from "../echoKeys";
import { hasRunningWake, resolveOrchestratorThreadId } from "../sidebar/scope";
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
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuShortcut,
  MenuTrigger,
  PanelTabCloseButton,
  ScrollArea,
  SharedTooltipTrigger,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  SidebarInset,
  Spinner,
  Toggle,
  WorkspacePageHeader,
  cn,
  isElectron,
  useT3ThreadShells,
} from "../t3";
import { EchoOrchestratorBody } from "./OrchestratorPanel";
import { OrchestratorSpaceSwitcher } from "./OrchestratorSpaceSwitcher";

function OrchestratorGoalsSurface({ spaceId }: { readonly spaceId: SpaceId | null }) {
  const { state } = useEcho();
  const navigate = useNavigate();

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
                  onClick={() =>
                    void navigate({
                      to: "/echo/spaces/$spaceId/goals/$goalId",
                      params: { spaceId: goal.spaceId, goalId: goal.id },
                    })
                  }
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

function OrchestratorRightPanelEmptyState({
  open,
  hasOpenActions,
  onOpenActions,
  onOpenGoals,
}: {
  readonly open: boolean;
  readonly hasOpenActions: boolean;
  readonly onOpenActions: () => void;
  readonly onOpenGoals: () => void;
}) {
  const [highlight, setHighlight] = useState(-1);

  const surfaceOptions = [
    {
      id: "actions" as const,
      label: "Actions",
      shortcut: "A",
      onClick: onOpenActions,
    },
    {
      id: "goals" as const,
      label: "Goals",
      shortcut: "G",
      onClick: onOpenGoals,
    },
  ] as const;

  const handleGlobalShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!open || event.defaultPrevented || event.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableOrModalActive(event.target)) return;
    const key = event.key.toLowerCase();
    const matched = surfaceOptions.find((opt) => opt.shortcut.toLowerCase() === key);
    if (!matched) return;
    event.preventDefault();
    event.stopPropagation();
    matched.onClick();
  });

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => handleGlobalShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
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
      target.onClick();
    }
  };

  return (
    <div
      data-echo-surface-launcher=""
      data-workspace-focus-default=""
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Open a surface"
      data-surface-launcher-keys={open ? "AG" : undefined}
      className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-(--workspace-topbar-height) outline-none"
    >
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center text-sm font-medium text-foreground">Open a surface</h3>
        <div className="flex flex-col gap-0.5">
          {surfaceOptions.map((option, idx) => (
            <div
              key={option.id}
              className="group relative"
              onMouseEnter={() => setHighlight(idx)}
              onMouseLeave={() => setHighlight((cur) => (cur === idx ? -1 : cur))}
            >
              <button
                type="button"
                data-echo-surface-option={option.id}
                onClick={option.onClick}
                className={cn(
                  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60",
                  highlight === idx && "bg-accent/60",
                )}
              >
                <span className="relative inline-flex shrink-0">
                  {option.id === "actions" ? (
                    <>
                      <InboxIcon className="size-4" />
                      {hasOpenActions ? (
                        <span
                          className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
                          aria-hidden="true"
                        />
                      ) : null}
                    </>
                  ) : (
                    <TargetIcon className="size-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <Kbd>{option.shortcut}</Kbd>
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Full-stage Orchestrator thread view (`/echo/orchestrator` & `/echo/spaces/$spaceId/orchestrator`).
 * Treats the Orchestrator as a first-class conversation thread with a stable logical URL surviving
 * 24h/24-turn thread rotation, a subtle previous-sessions switcher, and a scope-keyed right panel
 * hosting the native `Actions` surface + closable peer Action detail tabs.
 */
export function OrchestratorView({
  spaceId = null,
  background = false,
}: {
  readonly spaceId?: SpaceId | null;
  readonly background?: boolean;
}) {
  const { state, activeMasterEnvironmentId: masterEnvId } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const isDesktop = useIsOrchestratorDesktop();

  const router = useRouter();
  const scopeKey = spaceId ?? "root";
  const space = spaceId ? (state.spaces.get(spaceId) ?? null) : null;
  const scopeWakeRunning = hasRunningWake(state, spaceId);
  const pending = pendingActionCounts(state.actions.values());
  const waiting = pending.get(spaceId) ?? 0;

  const panelState = useOrchestratorPanelStore(
    (s) => s.panelsByScope[scopeKey] ?? DEFAULT_SCOPE_PANEL_STATE,
  );
  const widthPx = useOrchestratorPanelStore((s) => s.widthPx);
  const setWidthPx = useOrchestratorPanelStore((s) => s.setWidthPx);
  const resetWidth = useOrchestratorPanelStore((s) => s.resetWidth);
  const openScopePanel = useOrchestratorPanelStore((s) => s.openScopePanel);
  const closeScopePanel = useOrchestratorPanelStore((s) => s.closeScopePanel);
  const toggleScopePanel = useOrchestratorPanelStore((s) => s.toggleScopePanel);
  const activateScopeSurface = useOrchestratorPanelStore((s) => s.activateScopeSurface);
  const openScopeActionDetail = useOrchestratorPanelStore((s) => s.openScopeActionDetail);
  const closeScopeSurface = useOrchestratorPanelStore((s) => s.closeScopeSurface);
  const setScopeMaximized = useOrchestratorPanelStore((s) => s.setScopeMaximized);
  const setScopeActionsFilter = useOrchestratorPanelStore((s) => s.setScopeActionsFilter);
  const prefillPrompt = useOrchestratorPanelStore((s) => s.prefillPrompt);

  const [selectedSessionByScope, setSelectedSessionByScope] = useState<
    Readonly<Record<string, ThreadId | null>>
  >({});
  const [dragging, setDragging] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" && typeof window.innerWidth === "number"
      ? window.innerWidth
      : 1440,
  );
  const dragOriginRef = useRef<{ readonly startX: number; readonly startWidth: number } | null>(
    null,
  );

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Discover current + previously rotated orchestrator sessions for this scope
  const liveThreadId = resolveOrchestratorThreadId(state, spaceId);

  const liveThreadShell =
    masterEnvId && liveThreadId
      ? (t3Threads.find((t) => t.environmentId === masterEnvId && t.id === liveThreadId) ?? null)
      : null;

  const sessionMap = new Map<
    ThreadId,
    { readonly threadId: ThreadId; readonly title: string; readonly updatedAt: string }
  >();
  if (liveThreadId) {
    sessionMap.set(liveThreadId, {
      threadId: liveThreadId,
      title: liveThreadShell?.title || "Current session",
      updatedAt: liveThreadShell?.updatedAt ?? "",
    });
  }
  if (masterEnvId && liveThreadShell) {
    for (const thread of t3Threads) {
      if (thread.deletedAt !== null) continue;
      if (thread.environmentId !== masterEnvId || thread.projectId !== liveThreadShell.projectId) {
        continue;
      }
      const tid = thread.id as ThreadId;
      if (!sessionMap.has(tid)) {
        sessionMap.set(tid, {
          threadId: tid,
          title: thread.title || `Session ${tid.slice(0, 6)}`,
          updatedAt: thread.updatedAt,
        });
      }
    }
  }
  for (const wake of state.wakes.values()) {
    if (wake.spaceId !== spaceId || !wake.orchestratorThreadId) continue;
    const tid = wake.orchestratorThreadId;
    if (!sessionMap.has(tid)) {
      const shell = masterEnvId
        ? t3Threads.find((t) => t.environmentId === masterEnvId && t.id === tid)
        : undefined;
      sessionMap.set(tid, {
        threadId: tid,
        title: shell?.title || `Session ${tid.slice(0, 6)}`,
        updatedAt: shell?.updatedAt ?? wake.createdAt,
      });
    }
  }

  const sessions = [...sessionMap.values()].sort((a, b) => {
    if (a.threadId === liveThreadId) return -1;
    if (b.threadId === liveThreadId) return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const selectedHistoricalThreadId = selectedSessionByScope[scopeKey] ?? null;
  const viewingHistorical =
    selectedHistoricalThreadId !== null && selectedHistoricalThreadId !== liveThreadId;

  const maxWidthPx = getOrchestratorMaxWidth(viewportWidth);
  const effectiveWidthPx = clampOrchestratorWidth(widthPx, viewportWidth);
  const rightPanelOpen = panelState.open;
  const rightPanelMaximized = isDesktop && rightPanelOpen && panelState.maximized;
  const activeSurface: OrchestratorRightSurface | null =
    panelState.surfaces.find((s) => s.id === panelState.activeSurfaceId) ??
    panelState.surfaces[0] ??
    null;

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = { startX: event.clientX, startWidth: effectiveWidthPx };
    setDragging(true);
  };

  const handleResizePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const delta = origin.startX - event.clientX;
    setWidthPx(origin.startWidth + delta);
  };

  const stopResize = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    dragOriginRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWidthPx(effectiveWidthPx + 24);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidthPx(effectiveWidthPx - 24);
    } else if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      resetWidth();
    }
  };

  const openBoard = () => {
    const source = router.state.location.state.fromBoard;
    if (source && source.spaceId === spaceId && /^\/echo(?:\/|\?|#|$)/.test(source.href)) {
      if (router.state.location.state.__TSR_index === source.index + 1) {
        router.history.back();
      } else {
        void navigate({ href: source.href, replace: true });
      }
      return;
    }
    if (spaceId) {
      void navigate({
        to: "/echo/spaces/$spaceId",
        params: { spaceId },
      });
    } else {
      void navigate({ to: "/echo" });
    }
  };

  const surfaceTabTitle = (surface: OrchestratorRightSurface): string => {
    if (surface.kind === "actions") return "Actions";
    if (surface.kind === "goals") return "Goals";
    const act = state.actions.get(surface.actionId);
    return act ? act.ask : `Action ${surface.actionId.slice(0, 6)}`;
  };

  const handleDiscussInChat = (prompt: string) => {
    if (viewingHistorical) {
      setSelectedSessionByScope((prev) => ({ ...prev, [scopeKey]: null }));
    }
    if (rightPanelMaximized) {
      setScopeMaximized(scopeKey, false);
    }
    if (!isDesktop) {
      closeScopePanel(scopeKey);
    }
    prefillPrompt(prompt, spaceId);
  };

  const inlineRightPanelOpen = isDesktop && rightPanelOpen;

  const rightPanelToggleControl = (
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

  const overviewAndCornerControls = <WorkspaceTools space={space} />;

  const renderRightPanelInner = (mode: "inline" | "sheet") => {
    const ownsDesktopTitleBar = isElectron && mode === "inline";
    return (
      <div
        key={scopeKey}
        data-echo-orchestrator-right-panel=""
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      >
        {/* Single borderless tab bar matching T3 Code's RightPanelTabs pixel-for-pixel */}
        <div
          data-right-panel-tabbar=""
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
              className="min-w-0 flex-1"
              data-right-panel-tab-list=""
            >
              <div
                role="tablist"
                aria-label="Orchestrator surfaces"
                className="flex h-full w-max min-w-full items-center gap-1"
              >
                {panelState.surfaces.map((surface) => {
                  const isActive = activeSurface?.id === surface.id;
                  const title = surfaceTabTitle(surface);
                  return (
                    <div
                      key={surface.id}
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
                        {surface.kind === "actions" ? (
                          <>
                            <InboxIcon className="size-3 shrink-0" />
                            {waiting > 0 ? (
                              <span
                                className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
                                aria-hidden="true"
                              />
                            ) : null}
                          </>
                        ) : surface.kind === "goals" ? (
                          <TargetIcon className="size-3 shrink-0" />
                        ) : (
                          <InboxIcon className="size-3 shrink-0 text-primary" />
                        )}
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
                          </button>
                        }
                        label={title}
                      />
                    </div>
                  );
                })}

                {/* Inline + Surface Picker (sits directly after tabs like T3 RightPanelTabs) */}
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
                    <MenuItem
                      aria-keyshortcuts="A"
                      onClick={() =>
                        openScopePanel(scopeKey, { surface: { id: "actions", kind: "actions" } })
                      }
                    >
                      <InboxIcon className="size-3.5" />
                      <span>Actions</span>
                      <MenuShortcut>A</MenuShortcut>
                    </MenuItem>
                    <MenuItem
                      aria-keyshortcuts="G"
                      onClick={() =>
                        openScopePanel(scopeKey, { surface: { id: "goals", kind: "goals" } })
                      }
                    >
                      <TargetIcon className="size-3.5" />
                      <span>Goals</span>
                      <MenuShortcut>G</MenuShortcut>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </div>
            </ScrollArea>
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
                {rightPanelToggleControl}
                {overviewAndCornerControls}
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
              open={rightPanelOpen}
              hasOpenActions={waiting > 0}
              onOpenActions={() =>
                openScopePanel(scopeKey, { surface: { id: "actions", kind: "actions" } })
              }
              onOpenGoals={() =>
                openScopePanel(scopeKey, { surface: { id: "goals", kind: "goals" } })
              }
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
              onDiscussInChat={handleDiscussInChat}
            />
          ) : activeSurface.kind === "goals" ? (
            <OrchestratorGoalsSurface spaceId={spaceId} />
          ) : null}
        </div>
      </div>
    );
  };

  const headerLeft = (
    <div className="flex min-w-0 items-center gap-2 @max-[16rem]/header:flex-wrap @max-[16rem]/header:gap-y-0">
      <Breadcrumb
        ariaLabel="Orchestrator path"
        className="@max-[16rem]/header:basis-full"
        workspace={
          (spaceId === null || space !== null) && (
            <OrchestratorSpaceSwitcher key={scopeKey} space={space} pending={pending} />
          )
        }
        label="Orchestrator"
      />

      {/* Inline status badges directly to the right of Orchestrator */}
      {scopeWakeRunning ? (
        <span
          data-echo-orch-thinking-badge=""
          role="status"
          aria-label="Thinking"
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-info/14 px-2 py-0.5 text-2xs font-medium text-info-foreground"
        >
          <Spinner size="xs" />
          <span className="hidden @lg/header:inline">Thinking…</span>
        </span>
      ) : null}

      {waiting > 0 ? (
        <button
          type="button"
          data-echo-orch-waiting-badge=""
          aria-label={`${waiting} waiting on you`}
          onClick={() =>
            openScopePanel(scopeKey, {
              surface: { id: "actions", kind: "actions" },
              actionsFilter: "open",
            })
          }
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-warning/14 px-2 py-0.5 text-2xs font-medium text-warning-foreground tabular-nums transition-colors hover:bg-warning/22 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <InboxIcon className="size-3 shrink-0" />
          <span>
            {waiting}
            <span className="hidden @lg/header:inline"> waiting on you</span>
          </span>
        </button>
      ) : (
        <Button
          variant="ghost-muted"
          size="xs"
          onClick={() =>
            openScopePanel(scopeKey, {
              surface: { id: "actions", kind: "actions" },
              actionsFilter: "snoozed",
            })
          }
        >
          <InboxIcon className="size-3.5" />
          Snoozed
        </Button>
      )}

      {/* Subtle rotated-session switcher dropdown */}
      {sessions.length > 1 ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost-muted"
                size="xs"
                data-echo-orch-sessions-trigger=""
                aria-label={viewingHistorical ? "Previous session" : "Sessions"}
                className="shrink-0 text-2xs @max-[16rem]/header:h-5"
              />
            }
          >
            <HistoryIcon className="size-3" />
            <span className="hidden @lg/header:inline">
              {viewingHistorical ? "Previous session" : "Sessions"}
            </span>
            <ChevronDownIcon className="size-3 opacity-60 @max-[16rem]/header:hidden" />
          </MenuTrigger>
          <MenuPopup align="start" sideOffset={4} className="w-64">
            <MenuGroup>
              <MenuGroupLabel>Orchestrator sessions</MenuGroupLabel>
              <MenuRadioGroup
                className="space-y-0.5"
                value={
                  viewingHistorical ? (selectedHistoricalThreadId ?? "") : (liveThreadId ?? "")
                }
                onValueChange={(nextThreadId) => {
                  const isLive = nextThreadId === liveThreadId;
                  setSelectedSessionByScope((prev) => ({
                    ...prev,
                    [scopeKey]: isLive ? null : (nextThreadId as ThreadId),
                  }));
                }}
              >
                {sessions.map((session) => {
                  const isLive = session.threadId === liveThreadId;
                  return (
                    <MenuRadioItem key={session.threadId} value={session.threadId} closeOnClick>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">
                          {isLive ? "Current live session" : session.title}
                        </span>
                        <MenuItemDetail className="ps-2 text-2xs">
                          {shortAge(session.updatedAt) || "Active"}
                        </MenuItemDetail>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  );
                })}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );

  return (
    <SidebarInset
      data-echo-orchestrator-view=""
      data-echo-orch-scope={spaceId ?? "all"}
      className="flex h-dvh min-h-0 w-auto flex-1 flex-row overflow-hidden [background-image:none]"
    >
      {/* Main Full-Stage Orchestrator Thread Column (mirrors T3 ChatView left column) */}
      {!rightPanelMaximized ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={isElectron && !inlineRightPanelOpen}
            className="justify-between gap-2"
          >
            <div className="@container/header flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
              {headerLeft}
            </div>

            {!inlineRightPanelOpen ? (
              <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
                {rightPanelToggleControl}
                {overviewAndCornerControls}
              </div>
            ) : null}
          </WorkspacePageHeader>

          <EchoOfflineBanner />

          {viewingHistorical ? (
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-muted/60 px-4 py-1.5 text-xs">
              <span className="text-muted-foreground">
                Viewing a previous rotated orchestrator session.
              </span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => setSelectedSessionByScope((prev) => ({ ...prev, [scopeKey]: null }))}
              >
                Return to live session
              </Button>
            </div>
          ) : null}

          <EchoOrchestratorBody
            key={scopeKey}
            overrideSpaceId={spaceId}
            onCloseConversation={openBoard}
            overrideThreadId={viewingHistorical ? selectedHistoricalThreadId : undefined}
            background={background}
            wideLayout
            hideStatusStrip
            onWaitingPillClick={() =>
              openScopePanel(scopeKey, {
                surface: { id: "actions", kind: "actions" },
                actionsFilter: "open",
              })
            }
          />
        </div>
      ) : null}

      {/* Full-Height Scope-Keyed Right Panel (Desktop Split — mirrors T3 ChatRightPanel) */}
      {inlineRightPanelOpen ? (
        <aside
          aria-label="Orchestrator surfaces"
          className={cn(
            "relative flex min-h-0 flex-col bg-background",
            rightPanelMaximized ? "flex-1" : "shrink-0 border-l border-sidebar-border",
          )}
          style={rightPanelMaximized ? undefined : { width: `${effectiveWidthPx}px` }}
        >
          {!rightPanelMaximized ? (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize surface panel"
              aria-valuemin={ORCHESTRATOR_PANEL_MIN_WIDTH}
              aria-valuemax={maxWidthPx}
              aria-valuenow={effectiveWidthPx}
              tabIndex={0}
              onPointerDown={handleResizePointerDown}
              onPointerMove={handleResizePointerMove}
              onPointerUp={stopResize}
              onPointerCancel={stopResize}
              onLostPointerCapture={stopResize}
              onDoubleClick={resetWidth}
              onKeyDown={handleResizeKeyDown}
              className="group absolute inset-y-0 -left-2 z-20 flex w-4 cursor-col-resize touch-none items-center justify-center select-none focus-visible:outline-none"
            >
              <div
                className={cn(
                  "h-full w-[2px] transition-colors",
                  dragging
                    ? "bg-sidebar-border opacity-100"
                    : "bg-transparent group-hover:bg-sidebar-border group-focus-visible:bg-ring",
                )}
              />
            </div>
          ) : null}
          {renderRightPanelInner("inline")}
        </aside>
      ) : null}

      {/* Narrow Viewport Sheet */}
      {!isDesktop ? (
        <Sheet
          open={rightPanelOpen}
          onOpenChange={(next) => (next ? openScopePanel(scopeKey) : closeScopePanel(scopeKey))}
        >
          <SheetPopup
            side="right"
            showCloseButton={false}
            className="z-[60] w-[min(440px,calc(100vw-2rem))] max-w-none bg-background p-0 text-foreground"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Orchestrator actions</SheetTitle>
              <SheetDescription>Actions and surfaces for this orchestrator scope.</SheetDescription>
            </SheetHeader>
            {renderRightPanelInner("sheet")}
          </SheetPopup>
        </Sheet>
      ) : null}
    </SidebarInset>
  );
}
