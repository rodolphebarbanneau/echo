import { managedThreadKey } from "@echo/client-runtime/sync";
import {
  ECHO_RPC_METHODS,
  type Action,
  type EnvironmentId,
  type IsoDateTime,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlagIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  GitBranchIcon,
  HelpCircleIcon,
  InboxIcon,
  LayoutDashboardIcon,
  ListFilterIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SquarePenIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import {
  EchoWordmark,
  GoalMeter,
  ProjectMonogram,
  formatShortDate,
  isPastDue,
  shortAge,
} from "../components/EchoBrand";
import { isEditableOrModalActive } from "../echoKeys";
import {
  Button,
  Kbd,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarChromeFooter,
  SidebarTrigger,
  Spinner,
  cn,
  navigateHistory,
  toastManager,
  useSidebarMobile,
  useT3Projects,
  useT3ThreadShells,
  type SidebarRouteReveal,
} from "../t3";
import {
  buildProjectCardSummaries,
  countElsewhereOpenActions,
  countOpenActionsForGoal,
  extractEchoProjectIdFromPath,
  filterProjectGoals,
  filterSnoozedActions,
  filterVisibleActions,
  findGoalForAction,
  formatSnoozeWake,
  hasRunningWake,
  partitionSidebarThreads,
  threadVisualStatus,
  type ProjectCardSummary,
  type SidebarSortMode,
  type SidebarThreadShell,
  type ThreadPulseSquare,
} from "./EchoSidebar.logic";
import { ProjectSwitcher } from "./ProjectSwitcher";

const IDLE_INITIAL_CAP = 8;
const SETTLED_INITIAL_CAP = 10;

function actionKindMeta(kind: Action["kind"]): {
  readonly label: string;
  readonly className: string;
  readonly icon: ReactNode;
} {
  switch (kind) {
    case "approval":
      return {
        label: "Approval",
        className: "bg-warning/14 text-warning-foreground",
        icon: <ShieldAlertIcon className="size-3 shrink-0" />,
      };
    case "input":
      return {
        label: "Needs input",
        className: "bg-info/14 text-info-foreground",
        icon: <HelpCircleIcon className="size-3 shrink-0" />,
      };
    case "review":
      return {
        label: "Review",
        className: "bg-success/14 text-success-foreground",
        icon: <CheckCircle2Icon className="size-3 shrink-0" />,
      };
    case "failed":
      return {
        label: "Failed",
        className: "bg-destructive/14 text-destructive-foreground",
        icon: <AlertCircleIcon className="size-3 shrink-0" />,
      };
  }
}

function pulseSquareToneClass(tone: ThreadPulseSquare["tone"]): string {
  switch (tone) {
    case "ask":
      return "bg-warning";
    case "working":
      return "bg-info motion-safe:animate-status-pulse";
    case "failed":
      return "bg-destructive";
    case "waiting":
      return "bg-transparent ring-1 ring-inset ring-muted-foreground/70";
    case "idle":
      return "bg-foreground/20";
  }
}

function pulseSquareToneLabel(tone: ThreadPulseSquare["tone"]): string {
  switch (tone) {
    case "ask":
      return "Waiting on you";
    case "working":
      return "Working";
    case "failed":
      return "Failed";
    case "waiting":
      return "Waiting";
    case "idle":
      return "Idle";
  }
}

function SidebarFoldHeader({
  label,
  count,
  open,
  onToggle,
  trailing,
}: {
  readonly label: string;
  readonly count?: number;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex h-[30px] items-center justify-between gap-1 px-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        {open ? (
          <ChevronDownIcon className="size-3 shrink-0" />
        ) : (
          <ChevronRightIcon className="size-3 shrink-0" />
        )}
        <span className="truncate">{label}</span>
        {count !== undefined && count > 0 ? (
          <span className="text-muted-foreground/75 tabular-nums">{count}</span>
        ) : null}
      </button>
      {trailing}
    </div>
  );
}

export function EchoSidebar({
  routeReveal: _routeReveal,
}: {
  readonly routeReveal?: SidebarRouteReveal;
}) {
  const { state, status, mutate } = useEcho();
  const location = useLocation();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SidebarSortMode>("recent");
  const [showIdleSection, setShowIdleSection] = useState(true);
  const [showSnoozedSection, setShowSnoozedSection] = useState(true);
  const [showSettledSection, setShowSettledSection] = useState(false);

  // Per-section fold state: Goals, Active, Idle start OPEN; Snoozed & Settled start CLOSED
  const [goalsOpen, setGoalsOpen] = useState(true);
  const [activeSectionOpen, setActiveSectionOpen] = useState(true);
  const [idleOpen, setIdleOpen] = useState(true);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);

  // Expansion state for capped lists, keyed by scope so switching projects resets cleanly
  const [expandedIdleScopes, setExpandedIdleScopes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expandedSettledScopes, setExpandedSettledScopes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createGoalOpen, setCreateGoalOpen] = useState(false);
  const [mutatingActionId, setMutatingActionId] = useState<string | null>(null);

  // Focus sidebar search on `/` while on `/echo/*` routes and outside inputs/dialogs
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!location.pathname.startsWith("/echo")) return;
      if (isEditableOrModalActive(event.target)) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [location.pathname]);

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const activeProjectId = extractEchoProjectIdFromPath(location.pathname);
  const scopeKey = activeProjectId ?? "home";
  const isSearching = search.trim().length > 0;

  const anyWakeRunning = hasRunningWake(state);
  const elsewhereCount = countElsewhereOpenActions(state, activeProjectId);

  const t3ThreadByKey = new Map(t3Threads.map((t) => [`${t.environmentId}:${t.id}`, t]));
  const t3ProjectByKey = new Map(t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p]));

  const openActions = filterVisibleActions(state, activeProjectId, search);
  const snoozedActions = filterSnoozedActions(state, activeProjectId, search);
  const projectGoals = activeProjectId
    ? filterProjectGoals(state, activeProjectId, search)
    : [];

  const allProjectCards =
    activeProjectId === null
      ? buildProjectCardSummaries(state, t3Threads, search, sortBy)
      : [];
  const activeProjectCards = allProjectCards.filter((p) => p.isActive);
  const idleProjectCards = allProjectCards.filter((p) => !p.isActive);

  const threadBuckets = partitionSidebarThreads(
    state,
    t3Threads,
    t3Projects,
    activeProjectId,
    search,
    sortBy,
  );

  const handleQuickSnooze = async (action: Action) => {
    if (mutatingActionId === action.id) return;
    setMutatingActionId(action.id);
    try {
      const snoozedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString() as IsoDateTime;
      await mutate(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil,
      });
      toastManager.add({ title: "Snoozed for 1h" });
    } catch (err) {
      toastManager.add({
        title: "Could not snooze Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setMutatingActionId(null);
    }
  };

  const handleWakeAction = async (action: Action) => {
    if (mutatingActionId === action.id) return;
    setMutatingActionId(action.id);
    try {
      await mutate(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
      toastManager.add({ title: "Action woken", type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not wake Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setMutatingActionId(null);
    }
  };

  const openActionRoute = (actionId: Action["id"]) => {
    closeMobile();
    void navigate({
      to: "/echo/actions/$actionId",
      params: { actionId },
    });
  };

  const openThreadRoute = (thread: SidebarThreadShell) => {
    closeMobile();
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: thread.environmentId,
        threadId: thread.id,
      },
    });
  };

  const onCardKeyDown = (event: KeyboardEvent<HTMLDivElement>, activate: () => void) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  };

  const renderActionCard = (action: Action, snoozed: boolean) => {
    const project = action.echoProjectId
      ? (state.projects.get(action.echoProjectId) ?? null)
      : null;
    const thread =
      action.environmentId && action.threadId
        ? (t3ThreadByKey.get(`${action.environmentId}:${action.threadId}`) ?? null)
        : null;
    const threadRepo = thread
      ? (t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null)
      : null;
    const goal = findGoalForAction(state, action);
    const kind = actionKindMeta(action.kind);
    const isActive = location.pathname === `/echo/actions/${action.id}`;
    const hasDue = Boolean(goal?.dueAt);
    const pastDue = isPastDue(goal?.dueAt);

    return (
      <div
        key={action.id}
        role="button"
        tabIndex={0}
        data-active={isActive ? "true" : undefined}
        onClick={() => openActionRoute(action.id)}
        onKeyDown={(e) => onCardKeyDown(e, () => openActionRoute(action.id))}
        className={cn(
          "group/card relative flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          snoozed
            ? "hover:bg-sidebar-row-hover data-[active=true]:bg-accent"
            : "bg-foreground/[0.03] hover:bg-foreground/[0.06] data-[active=true]:bg-accent",
        )}
      >
        {/* Line 1: origin + kind pill + age (or snooze wake) */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {activeProjectId === null ? (
              project ? (
                <>
                  <ProjectMonogram name={project.name} color={project.color} size="sm" />
                  <span className="truncate">{project.name}</span>
                </>
              ) : (
                <>
                  <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">Echo</span>
                </>
              )
            ) : goal ? (
              <>
                <TargetIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{goal.title}</span>
              </>
            ) : threadRepo ? (
              <>
                <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{threadRepo.title}</span>
              </>
            ) : thread ? (
              <>
                <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{thread.title || "Untitled thread"}</span>
              </>
            ) : (
              <>
                <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">Orchestrator</span>
              </>
            )}
          </span>

          {snoozed ? (
            <span className="flex shrink-0 items-center">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-info-foreground tabular-nums group-hover/card:hidden">
                <AlarmClockIcon className="size-3 shrink-0" />
                <span>{formatSnoozeWake(action.snoozedUntil)}</span>
              </span>
              <button
                type="button"
                disabled={mutatingActionId === action.id}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleWakeAction(action);
                }}
                className="hidden cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-info-foreground transition-colors hover:bg-info/16 group-hover/card:inline-flex"
              >
                <AlarmClockIcon className="size-3 shrink-0" />
                <span>Wake</span>
              </button>
            </span>
          ) : (
            <span className="flex shrink-0 items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium",
                  kind.className,
                )}
              >
                {kind.icon}
                <span>{kind.label}</span>
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {shortAge(action.createdAt)}
              </span>
            </span>
          )}
        </div>

        {/* Line 2: ask */}
        <div className="mt-1 truncate text-[13.5px] leading-5 font-medium text-foreground">
          {action.ask}
        </div>

        {/* Line 3: thread / orchestrator source + due flag / hover Snooze */}
        <div className="mt-0.5 flex h-4 items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            {thread ? (
              <>
                <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground/80" />
                <span className="truncate">{thread.title || "Untitled thread"}</span>
              </>
            ) : activeProjectId === null && goal ? (
              <>
                <TargetIcon className="size-3 shrink-0 text-muted-foreground/80" />
                <span className="truncate">{goal.title}</span>
              </>
            ) : (
              <>
                <SparklesIcon className="size-3 shrink-0 text-muted-foreground/80" />
                <span className="truncate">From orchestrator</span>
              </>
            )}
          </span>

          {!snoozed ? (
            <span className="flex shrink-0 items-center">
              {hasDue ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-[11px] font-medium group-hover/card:hidden",
                    pastDue ? "text-destructive-foreground" : "text-warning-foreground",
                  )}
                >
                  <FlagIcon className="size-2.5 shrink-0" />
                  <span>{formatShortDate(goal?.dueAt)}</span>
                </span>
              ) : null}
              <button
                type="button"
                disabled={mutatingActionId === action.id}
                aria-label="Snooze 1 hour"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleQuickSnooze(action);
                }}
                className="hidden cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground group-hover/card:inline-flex"
              >
                <AlarmClockIcon className="size-3 shrink-0" />
                <span>Snooze</span>
              </button>
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  const renderProjectCard = (summary: ProjectCardSummary) => {
    const showLine3 = summary.leadGoal !== null || summary.pulseSquares.length > 0;
    const isActiveRoute =
      location.pathname === `/echo/projects/${summary.project.id}` ||
      location.pathname.startsWith(`/echo/projects/${summary.project.id}/`);

    return (
      <button
        key={summary.project.id}
        type="button"
        data-active={isActiveRoute ? "true" : undefined}
        onClick={() => {
          closeMobile();
          void navigate({
            to: "/echo/projects/$projectId",
            params: { projectId: summary.project.id },
          });
        }}
        className="flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none data-[active=true]:bg-sidebar-row-active"
      >
        {/* Line 1: monogram + repo summary + live status or age */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
          <ProjectMonogram
            name={summary.project.name}
            color={summary.project.color}
            size="sm"
          />
          <span className="min-w-0 flex-1 truncate">{summary.repoSummary}</span>
          {summary.workingCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-info-foreground tabular-nums">
              <Spinner size="xs" />
              <span>{summary.workingCount} working</span>
            </span>
          ) : summary.failedCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-destructive-foreground tabular-nums">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span>{summary.failedCount} failed</span>
            </span>
          ) : summary.waitingCount > 0 ? (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {summary.waitingCount} waiting
            </span>
          ) : (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {shortAge(summary.latestActivityAt)}
            </span>
          )}
        </div>

        {/* Line 2: project name + open action count pill */}
        <div className="mt-0.5 flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[13.5px] leading-5 font-medium text-foreground">
            {summary.project.name}
          </span>
          {summary.openActionCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-[11px] leading-none font-semibold text-warning-foreground tabular-nums">
              <InboxIcon className="size-2.5 shrink-0" />
              <span>{summary.openActionCount}</span>
            </span>
          ) : null}
        </div>

        {/* Line 3 (optional): lead goal meter + thread pulse squares */}
        {showLine3 ? (
          <div className="mt-1 flex h-4 items-center justify-between gap-2 text-xs text-muted-foreground">
            {summary.leadGoal ? (
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums" />
                }
                label={summary.leadGoal.title}
                side="bottom"
              >
                {summary.leadGoal.closeMode === "standing" ? (
                  <>
                    <RefreshCwIcon className="size-2.5 shrink-0" />
                    <span className="truncate">Kept true</span>
                  </>
                ) : summary.leadGoalProgress ? (
                  <>
                    <GoalMeter
                      met={summary.leadGoalProgress.met}
                      total={summary.leadGoalProgress.total}
                      widthClass="w-10"
                    />
                    <span>
                      {summary.leadGoalProgress.met}/{summary.leadGoalProgress.total}
                    </span>
                  </>
                ) : null}
              </SharedTooltipTrigger>
            ) : (
              <span />
            )}

            {summary.pulseSquares.length > 0 ? (
              <span
                aria-label={`${summary.pulseSquares.length} active threads`}
                className="flex shrink-0 items-center gap-[3px]"
              >
                {summary.pulseSquares.map((sq) => (
                  <span
                    key={sq.key}
                    title={`${sq.title} · ${pulseSquareToneLabel(sq.tone)}`}
                    className={cn(
                      "inline-block size-2 rounded-[2px]",
                      pulseSquareToneClass(sq.tone),
                    )}
                  />
                ))}
              </span>
            ) : null}
          </div>
        ) : null}
      </button>
    );
  };

  const renderThreadCard = (thread: SidebarThreadShell, muted = false) => {
    const repo = t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    const env = state.environments.get(thread.environmentId as EnvironmentId) ?? null;
    const managed = state.managedThreads.get(managedThreadKey(thread.environmentId, thread.id));
    const isManagedFullAccess =
      Boolean(managed?.managed) && thread.runtimeMode === "full-access";
    const visualStatus = threadVisualStatus(thread);
    const isActiveRoute = location.pathname === `/${thread.environmentId}/${thread.id}`;
    const hasMeta = Boolean(thread.branch) || Boolean(env?.name) || isManagedFullAccess;

    return (
      <button
        key={`${thread.environmentId}:${thread.id}`}
        type="button"
        data-active={isActiveRoute ? "true" : undefined}
        onClick={() => openThreadRoute(thread)}
        className={cn(
          "flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none data-[active=true]:bg-sidebar-row-active",
          muted && "opacity-75",
        )}
      >
        {/* Line 1: repo or No project + status / age */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
          {repo ? (
            <>
              <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground/80" />
              <span className="min-w-0 flex-1 truncate">{repo.title}</span>
            </>
          ) : (
            <>
              <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
              <span className="min-w-0 flex-1 truncate">No project</span>
            </>
          )}

          {visualStatus === "working" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-info-foreground">
              <Spinner size="xs" />
              <span>Working</span>
            </span>
          ) : visualStatus === "failed" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-destructive-foreground">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span>Failed</span>
            </span>
          ) : visualStatus === "waiting" ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">Waiting</span>
          ) : (
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {shortAge(thread.updatedAt)}
            </span>
          )}
        </div>

        {/* Line 2: thread title */}
        <div className="mt-0.5 truncate text-[13.5px] leading-5 font-medium text-foreground">
          {thread.title || "Untitled thread"}
        </div>

        {/* Line 3: branch / machine + full-access warning marker */}
        {hasMeta ? (
          <div className="mt-0.5 flex h-4 items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5">
              {thread.branch ? (
                <>
                  <GitBranchIcon className="size-3 shrink-0 text-muted-foreground/80" />
                  <span className="truncate font-mono text-[11px]">{thread.branch}</span>
                </>
              ) : env ? (
                <>
                  <ServerIcon className="size-3 shrink-0 text-muted-foreground/80" />
                  <span className="truncate">{env.name}</span>
                </>
              ) : null}
            </span>

            {isManagedFullAccess ? (
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-warning-foreground" />
                }
                label="Managed thread running with full-access"
                side="bottom"
              >
                <ShieldAlertIcon className="size-3 shrink-0" />
              </SharedTooltipTrigger>
            ) : null}
          </div>
        ) : null}
      </button>
    );
  };

  // Assemble Home vs Project list counts for Idle & Active sections
  const activeItemsCount =
    activeProjectId === null
      ? activeProjectCards.length + threadBuckets.active.length
      : threadBuckets.active.length;

  const idleTotalCount =
    activeProjectId === null
      ? idleProjectCards.length + threadBuckets.idle.length
      : threadBuckets.idle.length;

  const idleExpandedAll = isSearching || expandedIdleScopes.has(scopeKey);
  const idleVisibleLimit = idleExpandedAll ? idleTotalCount : IDLE_INITIAL_CAP;
  const idleHiddenCount = Math.max(0, idleTotalCount - idleVisibleLimit);

  const settledTotalCount = threadBuckets.settled.length;
  const settledExpandedAll = isSearching || expandedSettledScopes.has(scopeKey);
  const settledVisibleLimit = settledExpandedAll ? settledTotalCount : SETTLED_INITIAL_CAP;
  const settledHiddenCount = Math.max(0, settledTotalCount - settledVisibleLimit);

  const effectiveGoalsOpen = isSearching || goalsOpen;
  const effectiveActiveOpen = isSearching || activeSectionOpen;
  const effectiveIdleOpen = isSearching || idleOpen;
  const effectiveSnoozedOpen = (isSearching && snoozedActions.length > 0) || snoozedOpen;
  const effectiveSettledOpen = (isSearching && settledTotalCount > 0) || settledOpen;

  const totalVisibleMatches =
    openActions.length +
    snoozedActions.length +
    projectGoals.length +
    activeItemsCount +
    idleTotalCount +
    (showSettledSection ? settledTotalCount : 0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      {/* 1. Borderless Top-Left Sidebar Chrome */}
      <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pr-2.5">
        <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
          <SidebarTrigger
            variant="ghost"
            className="relative top-auto translate-y-0"
            aria-label="Toggle sidebar"
          />
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1 md:ml-[var(--workspace-titlebar-content-left)]">
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label="Echo Home"
                onClick={() => {
                  closeMobile();
                  void navigate({ to: "/echo" });
                }}
                className="inline-flex h-7 cursor-pointer items-center rounded-md px-1.5 text-foreground transition-colors hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
              />
            }
            label={
              elsewhereCount > 0
                ? `Home · ${elsewhereCount} more waiting on you`
                : "Home"
            }
            side="bottom"
          >
            <EchoWordmark elsewhereCount={elsewhereCount} working={anyWakeRunning} />
          </SharedTooltipTrigger>

          <div className="flex items-center gap-0.5">
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label="Back"
                  onClick={() => navigateHistory("back")}
                />
              }
              label="Back"
              side="bottom"
            >
              <ArrowLeftIcon className="size-3.5" />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label="Forward"
                  onClick={() => navigateHistory("forward")}
                />
              }
              label="Forward"
              side="bottom"
            >
              <ArrowRightIcon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
        </div>

        {status !== "connected" ? (
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={
                  status === "connecting" ? "Syncing with Echo Master" : "Echo Master offline"
                }
                onClick={() => {
                  closeMobile();
                  void navigate({ to: "/echo/fleet" });
                }}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent/70"
              />
            }
            label={
              status === "connecting"
                ? "Syncing with Echo Master..."
                : "Offline — open Fleet & Devices"
            }
            side="bottom"
          >
            <span
              className={cn(
                "size-2 rounded-full motion-safe:animate-status-pulse",
                status === "connecting" ? "bg-warning" : "bg-destructive",
              )}
            />
          </SharedTooltipTrigger>
        ) : null}
      </div>

      {/* 2. Project Switcher (Project scope ONLY) */}
      {activeProjectId !== null ? (
        <ProjectSwitcher
          activeProjectId={activeProjectId}
          onOpenCreateGoal={() => setCreateGoalOpen(true)}
          onOpenCreateProject={() => setCreateProjectOpen(true)}
        />
      ) : null}

      {/* 3. Search & Quick Actions Row (.sb-find-row) */}
      <div className="flex shrink-0 items-center gap-1 px-2.5 pb-1.5">
        <label className="group/search relative flex h-8 min-w-0 flex-1 cursor-text items-center gap-1.5 rounded-lg bg-transparent px-2 text-sm text-foreground transition-colors hover:bg-accent/50 focus-within:bg-accent/60">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                e.currentTarget.blur();
              }
            }}
            placeholder="Search"
            aria-label="Filter actions, goals, and threads"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
          />
          {search ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearch("");
                searchInputRef.current?.focus();
              }}
              className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          ) : (
            <Kbd className="h-4 min-w-4 px-1 text-[10px] opacity-0 transition-opacity group-focus-within/search:opacity-0 group-hover/search:opacity-100">
              /
            </Kbd>
          )}
        </label>

        {/* Filter / view menu */}
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label="Filter and view options"
                  />
                }
              />
            }
            label="Filter & view"
            side="bottom"
          >
            <ListFilterIcon className="size-3.5" />
          </SharedTooltipTrigger>
          <MenuPopup align="end" sideOffset={4} className="w-52">
            <MenuGroup>
              <MenuGroupLabel>Sort by</MenuGroupLabel>
              <MenuRadioGroup
                value={sortBy}
                onValueChange={(value) => {
                  if (value === "recent" || value === "created") setSortBy(value);
                }}
              >
                <MenuRadioItem value="recent">
                  <span className="flex items-center justify-between gap-2">
                    <span>Last activity</span>
                    {sortBy === "recent" ? (
                      <CheckIcon className="size-3.5 text-primary" />
                    ) : null}
                  </span>
                </MenuRadioItem>
                <MenuRadioItem value="created">
                  <span className="flex items-center justify-between gap-2">
                    <span>Created</span>
                    {sortBy === "created" ? (
                      <CheckIcon className="size-3.5 text-primary" />
                    ) : null}
                  </span>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>

            <MenuSeparator />

            <MenuGroup>
              <MenuGroupLabel>Sections</MenuGroupLabel>
              <MenuItem
                closeOnClick={false}
                onClick={() => setShowIdleSection((v) => !v)}
              >
                <CheckIcon
                  className={cn(
                    "size-3.5",
                    showIdleSection ? "text-primary opacity-100" : "opacity-0",
                  )}
                />
                <span className="flex-1">Idle</span>
              </MenuItem>
              <MenuItem
                closeOnClick={false}
                onClick={() => setShowSnoozedSection((v) => !v)}
              >
                <CheckIcon
                  className={cn(
                    "size-3.5",
                    showSnoozedSection ? "text-primary opacity-100" : "opacity-0",
                  )}
                />
                <span className="flex-1">Snoozed</span>
              </MenuItem>
              <MenuItem
                closeOnClick={false}
                onClick={() => {
                  setShowSettledSection((prev) => {
                    const next = !prev;
                    if (next) setSettledOpen(true);
                    return next;
                  });
                }}
              >
                <CheckIcon
                  className={cn(
                    "size-3.5",
                    showSettledSection ? "text-primary opacity-100" : "opacity-0",
                  )}
                />
                <span className="flex-1">Settled</span>
              </MenuItem>
            </MenuGroup>

            <MenuSeparator />

            <MenuGroup>
              <MenuItem
                onClick={() => {
                  closeMobile();
                  void navigate({ to: "/echo/board" });
                }}
              >
                <LayoutDashboardIcon className="size-3.5" />
                <span className="flex-1">Home Board</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  closeMobile();
                  void navigate({ to: "/echo/fleet" });
                }}
              >
                <ServerIcon className="size-3.5" />
                <span className="flex-1">Fleet &amp; Devices</span>
              </MenuItem>
            </MenuGroup>
          </MenuPopup>
        </Menu>

        {/* New project */}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label="New project"
              onClick={() => setCreateProjectOpen(true)}
            />
          }
          label="New project"
          side="bottom"
        >
          <FolderPlusIcon className="size-3.5" />
        </SharedTooltipTrigger>

        {/* New thread */}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label="New thread"
              onClick={() => {
                closeMobile();
                void navigate({ to: "/new" });
              }}
            />
          }
          label="New thread"
          side="bottom"
        >
          <SquarePenIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>

      {/* 4. Scrollable List (fade edges, no divider hairlines, no uppercase headers) */}
      <ScrollArea
        scrollFade
        hideScrollbars
        scrollFadePadding={false}
        viewportTabIndex={-1}
        className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
      >
        <div className="flex flex-col pb-3">
          {/* 4.1 Open Actions (unlabelled, non-collapsible, right under Search) */}
          {openActions.length > 0 ? (
            <section aria-label="Actions waiting on you" className="space-y-1.5 px-2 pt-0.5 pb-2">
              {openActions.map((action) => renderActionCard(action, false))}
            </section>
          ) : null}

          {/* 4.2 Goals (Project scope ONLY, starts OPEN) */}
          {activeProjectId !== null ? (
            <section aria-label="Goals" className="mt-1">
              <SidebarFoldHeader
                label="Goals"
                count={projectGoals.length}
                open={effectiveGoalsOpen}
                onToggle={() => setGoalsOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="New goal"
                        onClick={() => setCreateGoalOpen(true)}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                    label="New goal"
                    side="bottom"
                  >
                    <PlusIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                }
              />

              {effectiveGoalsOpen ? (
                projectGoals.length === 0 ? (
                  !isSearching ? (
                    <div className="px-2 pt-0.5 pb-2">
                      <button
                        type="button"
                        onClick={() => setCreateGoalOpen(true)}
                        className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <PlusIcon className="size-3.5 shrink-0" />
                        <span>Add a goal</span>
                      </button>
                    </div>
                  ) : null
                ) : (
                  <div className="space-y-1.5 px-2 pt-0.5 pb-2">
                    {projectGoals.map(({ goal, checks }) => {
                      const met = checks.filter((c) => c.met).length;
                      const total = checks.length;
                      const goalActionCount = countOpenActionsForGoal(state, goal.id);
                      const isActiveGoal =
                        location.pathname ===
                        `/echo/projects/${activeProjectId}/goals/${goal.id}`;
                      const kindLabel = goal.loopEnabled
                        ? "Loop"
                        : goal.closeMode === "standing"
                          ? "Standing goal"
                          : "Goal";

                      return (
                        <button
                          key={goal.id}
                          type="button"
                          data-active={isActiveGoal ? "true" : undefined}
                          onClick={() => {
                            closeMobile();
                            void navigate({
                              to: "/echo/projects/$projectId/goals/$goalId",
                              params: { projectId: activeProjectId, goalId: goal.id },
                            });
                          }}
                          className="flex w-full cursor-pointer flex-col rounded-lg bg-foreground/[0.03] px-2.5 py-2 text-left transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none data-[active=true]:bg-accent"
                        >
                          {/* Line 1: kind + meter/fraction */}
                          <div className="flex h-4.5 items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              {goal.loopEnabled ? (
                                <RefreshCwIcon className="size-3 shrink-0 text-info-foreground" />
                              ) : (
                                <TargetIcon className="size-3 shrink-0" />
                              )}
                              <span className="truncate">{kindLabel}</span>
                            </span>

                            {goal.closeMode === "standing" ? (
                              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                                <RefreshCwIcon className="size-2.5 shrink-0" />
                                <span>Kept true</span>
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                                <GoalMeter met={met} total={total} widthClass="w-9" />
                                <span>{total > 0 ? `${met} of ${total}` : "No checks"}</span>
                              </span>
                            )}
                          </div>

                          {/* Line 2: goal title + open action count */}
                          <div className="mt-1 flex items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-[13.5px] leading-5 font-medium text-foreground">
                              {goal.title}
                            </span>
                            {goalActionCount > 0 ? (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-[11px] leading-none font-semibold text-warning-foreground tabular-nums">
                                <InboxIcon className="size-2.5 shrink-0" />
                                <span>{goalActionCount}</span>
                              </span>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )
              ) : null}
            </section>
          ) : null}

          {/* 4.3 Active Projects + Active Loose Threads (Home) OR Active Work Threads (Project) */}
          {activeItemsCount > 0 ? (
            <section
              aria-label={activeProjectId === null ? "Projects" : "Threads"}
              className="mt-1.5"
            >
              <SidebarFoldHeader
                label={activeProjectId === null ? "Projects" : "Threads"}
                count={activeItemsCount}
                open={effectiveActiveOpen}
                onToggle={() => setActiveSectionOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={activeProjectId === null ? "New project" : "New thread"}
                        onClick={() => {
                          if (activeProjectId === null) {
                            setCreateProjectOpen(true);
                          } else {
                            closeMobile();
                            void navigate({ to: "/new" });
                          }
                        }}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                    label={activeProjectId === null ? "New project" : "New thread"}
                    side="bottom"
                  >
                    <PlusIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                }
              />

              {effectiveActiveOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {activeProjectId === null
                    ? activeProjectCards.map((summary) => renderProjectCard(summary))
                    : null}
                  {threadBuckets.active.map((thread) => renderThreadCard(thread))}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.4 Idle (starts OPEN, capped at 8 with "Show N more") */}
          {showIdleSection && idleTotalCount > 0 ? (
            <section aria-label="Idle" className="mt-1.5">
              <SidebarFoldHeader
                label="Idle"
                count={idleTotalCount}
                open={effectiveIdleOpen}
                onToggle={() => setIdleOpen((v) => !v)}
              />

              {effectiveIdleOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {(() => {
                    if (activeProjectId === null) {
                      const shownProjects = idleProjectCards.slice(0, idleVisibleLimit);
                      const remaining = Math.max(0, idleVisibleLimit - shownProjects.length);
                      const shownLoose = threadBuckets.idle.slice(0, remaining);
                      return (
                        <>
                          {shownProjects.map((summary) => renderProjectCard(summary))}
                          {shownLoose.map((thread) => renderThreadCard(thread))}
                        </>
                      );
                    }
                    return threadBuckets.idle
                      .slice(0, idleVisibleLimit)
                      .map((thread) => renderThreadCard(thread));
                  })()}

                  {idleHiddenCount > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedIdleScopes((prev) => {
                          const next = new Set(prev);
                          next.add(scopeKey);
                          return next;
                        })
                      }
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
                    >
                      <ChevronDownIcon className="size-3.5 shrink-0" />
                      <span>Show {idleHiddenCount} more</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.5 Snoozed (starts CLOSED, hidden if 0) */}
          {showSnoozedSection && snoozedActions.length > 0 ? (
            <section aria-label="Snoozed" className="mt-1.5">
              <SidebarFoldHeader
                label="Snoozed"
                count={snoozedActions.length}
                open={effectiveSnoozedOpen}
                onToggle={() => setSnoozedOpen((v) => !v)}
              />

              {effectiveSnoozedOpen ? (
                <div className="space-y-1 px-2 pt-0.5 pb-1">
                  {snoozedActions.map((action) => renderActionCard(action, true))}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.6 Settled (optional via Filter menu, starts CLOSED, hidden if 0) */}
          {showSettledSection && settledTotalCount > 0 ? (
            <section aria-label="Settled" className="mt-1.5">
              <SidebarFoldHeader
                label="Settled"
                count={settledTotalCount}
                open={effectiveSettledOpen}
                onToggle={() => setSettledOpen((v) => !v)}
              />

              {effectiveSettledOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {threadBuckets.settled
                    .slice(0, settledVisibleLimit)
                    .map((thread) => renderThreadCard(thread, true))}

                  {settledHiddenCount > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedSettledScopes((prev) => {
                          const next = new Set(prev);
                          next.add(scopeKey);
                          return next;
                        })
                      }
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
                    >
                      <ChevronDownIcon className="size-3.5 shrink-0" />
                      <span>Show {settledHiddenCount} more</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Quiet empty states */}
          {isSearching && totalVisibleMatches === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">
              Nothing matches &ldquo;{search.trim()}&rdquo;.
            </p>
          ) : !isSearching && activeProjectId === null && allProjectCards.length === 0 && openActions.length === 0 && threadBuckets.active.length === 0 && threadBuckets.idle.length === 0 ? (
            <div className="flex flex-col items-start gap-2 px-4 py-5">
              <p className="text-xs text-muted-foreground">No projects yet.</p>
              <button
                type="button"
                onClick={() => setCreateProjectOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <PlusIcon className="size-3.5" />
                <span>New project</span>
              </button>
            </div>
          ) : null}
        </div>
      </ScrollArea>

      {/* 5. Quiet native T3 Code footer */}
      <SidebarChromeFooter />

      {/* Modals */}
      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
      />
      {activeProjectId !== null ? (
        <CreateGoalDialog
          echoProjectId={activeProjectId}
          open={createGoalOpen}
          onOpenChange={setCreateGoalOpen}
        />
      ) : null}
    </div>
  );
}
