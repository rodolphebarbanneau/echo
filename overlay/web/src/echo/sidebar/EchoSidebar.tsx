import { selectProjectMembers } from "@echo/client-runtime/state/projects";
import { managedThreadKey } from "@echo/client-runtime/sync";
import {
  ECHO_RPC_METHODS,
  type Action,
  type EnvironmentId,
  type IsoDateTime,
} from "@echo/contracts";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  FlagIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  GitBranchIcon,
  HelpCircleIcon,
  InboxIcon,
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
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  CollapsibleSectionHeader,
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
  SidebarHeaderIconButton,
  SidebarInput,
  SidebarTrigger,
  Spinner,
  cn,
  isElectron,
  navigateHistory,
  scopeProjectRef,
  toastManager,
  useCanNavigateHistory,
  useHandleNewThread,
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
  filterWorkT3Projects,
  findGoalForAction,
  formatSnoozeWake,
  hasRunningWake,
  isEchoHomePath,
  partitionSidebarThreads,
  resolveEffectiveEchoProjectId,
  threadVisualStatus,
  type ProjectCardSummary,
  type SidebarSortMode,
  type SidebarThreadShell,
  type ThreadPulseSquare,
} from "./EchoSidebar.logic";
import { ProjectSwitcher } from "./ProjectSwitcher";

const IDLE_INITIAL_CAP = 8;
const SETTLED_INITIAL_CAP = 10;

const ACTIVE_CARD_CLASS =
  "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70";

function actionKindMeta(kind: Action["kind"]): {
  readonly label: string;
  readonly className: string;
  readonly icon: ReactNode;
} {
  switch (kind) {
    case "approval":
      return {
        label: "Approval",
        className: "text-warning-foreground",
        icon: <ShieldAlertIcon className="size-3 shrink-0" />,
      };
    case "input":
      return {
        label: "Input",
        className: "text-info-foreground",
        icon: <HelpCircleIcon className="size-3 shrink-0" />,
      };
    case "review":
      return {
        label: "Review",
        className: "text-success-foreground",
        icon: <CheckCircle2Icon className="size-3 shrink-0" />,
      };
    case "failed":
      return {
        label: "Failed",
        className: "text-destructive-foreground",
        icon: <AlertCircleIcon className="size-3 shrink-0" />,
      };
  }
}

function pulseSquareToneClass(tone: ThreadPulseSquare["tone"]): string {
  switch (tone) {
    case "ask":
      return "bg-warning";
    case "working":
      return "bg-info";
    case "failed":
      return "bg-destructive";
    case "waiting":
      return "bg-transparent ring-1 ring-inset ring-sidebar-muted-foreground/70";
    case "idle":
      return "bg-sidebar-foreground/20";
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

function SectionFoldRow({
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
    <div className="flex h-8 items-center gap-1 px-2">
      <div className="min-w-0 flex-1">
        <CollapsibleSectionHeader
          expanded={open}
          onClick={onToggle}
          tone="muted"
          accessory={
            <span className="shrink-0 text-2xs leading-none text-sidebar-muted-foreground/80 tabular-nums">
              {count !== undefined && count > 0 ? count : ""}
            </span>
          }
        >
          {label}
        </CollapsibleSectionHeader>
      </div>
      {trailing}
    </div>
  );
}

export function EchoSidebar({
  routeReveal: _routeReveal,
}: {
  readonly routeReveal?: SidebarRouteReveal;
}) {
  const { state, mutate } = useEcho();
  const location = useLocation();
  const navigate = useNavigate();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const canGoBack = useCanNavigateHistory("back");
  const canGoForward = useCanNavigateHistory("forward");

  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);
  const setActiveProjectId = useSidebarScopeStore((s) => s.setActiveProjectId);
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SidebarSortMode>("recent");
  const [showIdleSection, setShowIdleSection] = useState(true);
  const [showSnoozedSection, setShowSnoozedSection] = useState(true);
  const [showSettledSection, setShowSettledSection] = useState(true);

  // Per-section fold state: Projects, Goals, Threads, Idle start OPEN; Snoozed & Settled start CLOSED
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [goalsOpen, setGoalsOpen] = useState(true);
  const [threadsOpen, setThreadsOpen] = useState(true);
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

  const activeProjectId = resolveEffectiveEchoProjectId(
    location.pathname,
    stickyProjectId,
    state,
    t3Threads,
  );

  // Persist active project scope across Action / Goal / Thread routes; reset on Home routes
  useEffect(() => {
    const urlProjectId = extractEchoProjectIdFromPath(location.pathname);
    if (urlProjectId !== null) {
      if (stickyProjectId !== urlProjectId) {
        setActiveProjectId(urlProjectId);
      }
      return;
    }
    if (isEchoHomePath(location.pathname)) {
      if (stickyProjectId !== null) {
        clearScope();
      }
      return;
    }
    if (activeProjectId !== null && activeProjectId !== stickyProjectId) {
      setActiveProjectId(activeProjectId);
    }
  }, [location.pathname, activeProjectId, stickyProjectId, setActiveProjectId, clearScope]);

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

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
      ? buildProjectCardSummaries(state, t3Threads, search, sortBy, undefined, t3Projects)
      : [];

  const threadBuckets = partitionSidebarThreads(
    state,
    t3Threads,
    t3Projects,
    activeProjectId,
    search,
    sortBy,
  );

  const startNewThread = () => {
    closeMobile();
    const workRepos = filterWorkT3Projects(state, t3Projects, t3Threads);
    const liveRepoKeys = new Set(workRepos.map((p) => `${p.environmentId}:${p.id}`));
    let targetRef =
      defaultProjectRef &&
      liveRepoKeys.has(`${defaultProjectRef.environmentId}:${defaultProjectRef.projectId}`)
        ? defaultProjectRef
        : null;

    if (activeProjectId !== null) {
      const members = selectProjectMembers(state, activeProjectId);
      const primaryMember =
        members.find((m) => liveRepoKeys.has(`${m.environmentId}:${m.t3ProjectId}`)) ?? null;
      if (primaryMember) {
        targetRef = scopeProjectRef(primaryMember.environmentId, primaryMember.t3ProjectId);
      }
    }

    if (!targetRef) {
      const firstRepo = workRepos[0] ?? null;
      if (firstRepo) {
        targetRef = scopeProjectRef(firstRepo.environmentId, firstRepo.id);
      }
    }

    if (targetRef) {
      void handleNewThread(targetRef);
      return;
    }

    toastManager.add({
      title: "Add a repository first",
      description: "Add a folder in Settings → Projects to start a new thread.",
    });
    void router.navigate({ href: "/?draft=1" });
  };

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
          "group/card relative flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left text-sidebar-foreground transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          isActive
            ? ACTIVE_CARD_CLASS
            : snoozed
              ? "hover:bg-sidebar-row-hover"
              : "bg-zinc-100/90 hover:bg-zinc-200/70 dark:bg-white/[0.028] dark:hover:bg-white/[0.055]",
        )}
      >
        {/* Line 1: origin + concise borderless kind + age (or snooze wake / Wake action) */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {activeProjectId === null ? (
              project ? (
                <>
                  <ProjectMonogram name={project.name} color={project.color} size="sm" />
                  <span className="truncate">{project.name}</span>
                </>
              ) : (
                <>
                  <SparklesIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                  <span className="truncate">Echo</span>
                </>
              )
            ) : goal ? (
              <>
                <TargetIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">{goal.title}</span>
              </>
            ) : threadRepo ? (
              <>
                <FolderGit2Icon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">{threadRepo.title}</span>
              </>
            ) : thread ? (
              <>
                <MessageSquareIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">{thread.title || "Untitled thread"}</span>
              </>
            ) : (
              <>
                <SparklesIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">Orchestrator</span>
              </>
            )}
          </span>

          {snoozed ? (
            <span className="flex shrink-0 items-center gap-1">
              <span className="inline-flex items-center gap-1 text-2xs font-medium text-info-foreground tabular-nums [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden">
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
                className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium text-info-foreground transition-colors hover:bg-info/16 [@media(hover:hover)]:hidden [@media(hover:hover)]:group-hover/card:inline-flex [@media(hover:hover)]:group-focus-within/card:inline-flex"
              >
                <AlarmClockIcon className="size-3 shrink-0" />
                <span>Wake</span>
              </button>
            </span>
          ) : (
            <span className="flex shrink-0 items-center gap-1 text-2xs leading-none font-medium tabular-nums">
              <span className={cn("inline-flex items-center gap-1", kind.className)}>
                {kind.icon}
                <span>{kind.label}</span>
              </span>
              <span className="font-normal text-sidebar-muted-foreground">
                {shortAge(action.createdAt)}
              </span>
            </span>
          )}
        </div>

        {/* Line 2: ask */}
        <div className="mt-1 truncate text-sm leading-5 font-medium text-sidebar-foreground">
          {action.ask}
        </div>

        {/* Line 3: thread / orchestrator source + due flag / touch-friendly Snooze */}
        <div className="mt-0.5 flex h-4 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            {thread ? (
              <>
                <MessageSquareIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">{thread.title || "Untitled thread"}</span>
              </>
            ) : activeProjectId === null && goal ? (
              <>
                <TargetIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">{goal.title}</span>
              </>
            ) : (
              <>
                <SparklesIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                <span className="truncate">From orchestrator</span>
              </>
            )}
          </span>

          {!snoozed ? (
            <span className="flex shrink-0 items-center gap-1">
              {hasDue ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-2xs font-medium [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden",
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
                className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground [@media(hover:hover)]:hidden [@media(hover:hover)]:group-hover/card:inline-flex [@media(hover:hover)]:group-focus-within/card:inline-flex"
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
          setActiveProjectId(summary.project.id);
          void navigate({
            to: "/echo/projects/$projectId",
            params: { projectId: summary.project.id },
          });
        }}
        className={cn(
          "flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left text-sidebar-foreground transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          isActiveRoute ? ACTIVE_CARD_CLASS : "hover:bg-sidebar-row-hover",
        )}
      >
        {/* Line 1: monogram + repo summary + live status or age */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
          <ProjectMonogram
            name={summary.project.name}
            color={summary.project.color}
            size="sm"
          />
          <span className="min-w-0 flex-1 truncate">{summary.repoSummary}</span>
          {summary.workingCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-info-foreground tabular-nums">
              <Spinner size="xs" />
              <span>{summary.workingCount} working</span>
            </span>
          ) : summary.failedCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-destructive-foreground tabular-nums">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span>{summary.failedCount} failed</span>
            </span>
          ) : summary.waitingCount > 0 ? (
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
              {summary.waitingCount} waiting
            </span>
          ) : (
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
              {shortAge(summary.latestActivityAt)}
            </span>
          )}
        </div>

        {/* Line 2: project name + open action count pill */}
        <div className="mt-0.5 flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-sidebar-foreground">
            {summary.project.name}
          </span>
          {summary.openActionCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning-foreground tabular-nums">
              <InboxIcon className="size-2.5 shrink-0" />
              <span>{summary.openActionCount}</span>
            </span>
          ) : null}
        </div>

        {/* Line 3 (optional): lead goal meter + static thread pulse squares */}
        {showLine3 ? (
          <div className="mt-1 flex h-4 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground">
            {summary.leadGoal ? (
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs text-sidebar-muted-foreground tabular-nums" />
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

  const renderThreadCard = (
    thread: SidebarThreadShell,
    options?: { readonly muted?: boolean; readonly snoozed?: boolean },
  ) => {
    const muted = options?.muted ?? false;
    const snoozed = options?.snoozed ?? false;
    const repo = t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    const env = state.environments.get(thread.environmentId as EnvironmentId) ?? null;
    const managed = state.managedThreads.get(managedThreadKey(thread.environmentId, thread.id));
    const isManagedFullAccess =
      Boolean(managed?.managed) && thread.runtimeMode === "full-access";
    const visualStatus = threadVisualStatus(thread);
    const isActiveRoute = location.pathname === `/${thread.environmentId}/${thread.id}`;
    const showEnvBadge = Boolean(env?.name) && state.environments.size > 1;
    const hasMeta = Boolean(thread.branch) || showEnvBadge || isManagedFullAccess;

    return (
      <button
        key={`${thread.environmentId}:${thread.id}`}
        type="button"
        data-active={isActiveRoute ? "true" : undefined}
        onClick={() => openThreadRoute(thread)}
        className={cn(
          "flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left text-sidebar-foreground transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          isActiveRoute ? ACTIVE_CARD_CLASS : "hover:bg-sidebar-row-hover",
          muted && !isActiveRoute && "opacity-70",
        )}
      >
        {/* Line 1: repo or No project + status / snooze wake / age */}
        <div className="flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
          {repo ? (
            <>
              <FolderGit2Icon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
              <span className="min-w-0 flex-1 truncate">{repo.title}</span>
            </>
          ) : (
            <>
              <MessageSquareIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
              <span className="min-w-0 flex-1 truncate">No project</span>
            </>
          )}

          {snoozed ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-info-foreground tabular-nums">
              <AlarmClockIcon className="size-3 shrink-0" />
              <span>{formatSnoozeWake(thread.snoozedUntil)}</span>
            </span>
          ) : visualStatus === "working" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-info-foreground">
              <Spinner size="xs" />
              <span>Working</span>
            </span>
          ) : visualStatus === "failed" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-destructive-foreground">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span>Failed</span>
            </span>
          ) : visualStatus === "waiting" ? (
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground">Waiting</span>
          ) : (
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
              {shortAge(thread.updatedAt)}
            </span>
          )}
        </div>

        {/* Line 2: thread title */}
        <div className="mt-0.5 truncate text-sm leading-5 font-medium text-sidebar-foreground">
          {thread.title || "Untitled thread"}
        </div>

        {/* Line 3: branch / machine (only in multi-environment fleets) + full-access warning marker */}
        {hasMeta ? (
          <div className="mt-0.5 flex h-4 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5">
              {thread.branch ? (
                <>
                  <GitBranchIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                  <span className="truncate font-mono text-2xs">{thread.branch}</span>
                </>
              ) : showEnvBadge && env ? (
                <>
                  <ServerIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                  <span className="truncate text-2xs">{env.name}</span>
                </>
              ) : null}
            </span>

            {isManagedFullAccess ? (
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium text-warning-foreground" />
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

  // Loose threads on Home (active + optional idle); active/idle threads on Project scope
  const homeLooseIdleList = showIdleSection ? threadBuckets.idle : [];
  const homeLooseTotalCount = threadBuckets.active.length + homeLooseIdleList.length;

  const idleList = activeProjectId === null ? homeLooseIdleList : threadBuckets.idle;
  const idleExpandedAll = isSearching || expandedIdleScopes.has(scopeKey);
  const idleVisibleLimit = idleExpandedAll ? idleList.length : IDLE_INITIAL_CAP;
  const idleHiddenCount = Math.max(0, idleList.length - idleVisibleLimit);

  const snoozedTotalCount = snoozedActions.length + threadBuckets.snoozed.length;

  const settledTotalCount = threadBuckets.settled.length;
  const settledExpandedAll = isSearching || expandedSettledScopes.has(scopeKey);
  const settledVisibleLimit = settledExpandedAll ? settledTotalCount : SETTLED_INITIAL_CAP;
  const settledHiddenCount = Math.max(0, settledTotalCount - settledVisibleLimit);

  const effectiveProjectsOpen = isSearching || projectsOpen;
  const effectiveGoalsOpen = isSearching || goalsOpen;
  const effectiveThreadsOpen = isSearching || threadsOpen;
  const effectiveIdleOpen = isSearching || idleOpen;
  const effectiveSnoozedOpen = (isSearching && snoozedTotalCount > 0) || snoozedOpen;
  const effectiveSettledOpen = (isSearching && settledTotalCount > 0) || settledOpen;

  const totalVisibleMatches =
    openActions.length +
    (showSnoozedSection ? snoozedTotalCount : 0) +
    projectGoals.length +
    allProjectCards.length +
    threadBuckets.active.length +
    (showIdleSection ? threadBuckets.idle.length : 0) +
    (showSettledSection ? settledTotalCount : 0);

  return (
    <div className="flex h-full min-h-0 flex-col text-sidebar-foreground">
      {/* 1. Borderless Top-Left Sidebar Chrome (matches SidebarChromeHeader geometry) */}
      <div
        className={cn(
          "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
          isElectron && "drag-region",
        )}
      >
        <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center [-webkit-app-region:no-drag] md:hidden">
          <SidebarTrigger
            variant="ghost"
            className="relative top-auto translate-y-0"
            aria-label="Toggle sidebar"
          />
        </div>

        <div className="relative z-10 flex h-8 min-w-0 flex-1 items-center gap-1 py-0.5 md:ml-[var(--workspace-titlebar-content-left)]">
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label="Echo Home"
                onClick={() => {
                  closeMobile();
                  clearScope();
                  void navigate({ to: "/echo" });
                }}
                className="inline-flex h-7 cursor-pointer items-center rounded-md text-sidebar-foreground transition-opacity [-webkit-app-region:no-drag] hover:opacity-80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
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

          {isElectron ? (
            <div className="hidden items-center [-webkit-app-region:no-drag] md:flex">
              <SharedTooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Back"
                    disabled={!canGoBack}
                    className="text-(--sidebar-icon-color) hover:text-sidebar-foreground"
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
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Forward"
                    disabled={!canGoForward}
                    className="text-(--sidebar-icon-color) hover:text-sidebar-foreground"
                    onClick={() => navigateHistory("forward")}
                  />
                }
                label="Forward"
                side="bottom"
              >
                <ArrowRightIcon className="size-3.5" />
              </SharedTooltipTrigger>
            </div>
          ) : null}
        </div>
      </div>

      {/* 2. Project Switcher (Project scope ONLY) */}
      {activeProjectId !== null ? (
        <ProjectSwitcher
          activeProjectId={activeProjectId}
          onOpenCreateGoal={() => setCreateGoalOpen(true)}
          onOpenCreateProject={() => setCreateProjectOpen(true)}
        />
      ) : null}

      {/* 3. Search & Quick Actions Row (matches T3 Code SidebarThreadHeader) */}
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1.5">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <SidebarInput
            ref={searchInputRef}
            nativeInput
            type="search"
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                e.currentTarget.blur();
              }
            }}
            placeholder="Search"
            aria-label="Filter actions, goals, and threads"
            className="min-w-0 flex-1"
          />
          {search ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              className="shrink-0"
              aria-label="Clear search"
              onClick={() => {
                setSearch("");
                searchInputRef.current?.focus();
              }}
            >
              <XIcon className="size-3" />
            </Button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center">
          {/* Filter / view menu */}
          <Menu>
            <MenuTrigger
              render={<SidebarHeaderIconButton label="Filter & view" />}
            >
              <ListFilterIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end" sideOffset={4} className="w-52">
              <MenuGroup>
                <MenuGroupLabel>Sort by</MenuGroupLabel>
                <MenuRadioGroup
                  value={sortBy}
                  onValueChange={(value) => {
                    if (value === "recent" || value === "created") setSortBy(value);
                  }}
                >
                  <MenuRadioItem value="recent">Last activity</MenuRadioItem>
                  <MenuRadioItem value="created">Created</MenuRadioItem>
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
                  onClick={() => {
                    setShowSnoozedSection((prev) => {
                      const next = !prev;
                      if (next) setSnoozedOpen(true);
                      return next;
                    });
                  }}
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
            </MenuPopup>
          </Menu>

          {/* New project */}
          <SidebarHeaderIconButton
            label="New project"
            onClick={() => setCreateProjectOpen(true)}
          >
            <FolderPlusIcon className="size-4" />
          </SidebarHeaderIconButton>

          {/* New thread */}
          <SidebarHeaderIconButton label="New thread" onClick={startNewThread}>
            <SquarePenIcon className="size-4" />
          </SidebarHeaderIconButton>
        </div>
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

          {/* 4.2 HOME: Projects fold (always visible on Home when not searching; shows quiet "+ New project" when empty) */}
          {activeProjectId === null && (!isSearching || allProjectCards.length > 0) ? (
            <section aria-label="Projects" className="mt-1">
              <SectionFoldRow
                label="Projects"
                count={allProjectCards.length}
                open={effectiveProjectsOpen}
                onToggle={() => setProjectsOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="New project"
                        onClick={() => setCreateProjectOpen(true)}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--sidebar-icon-color) transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                    label="New project"
                    side="bottom"
                  >
                    <PlusIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                }
              />

              {effectiveProjectsOpen ? (
                allProjectCards.length === 0 ? (
                  <div className="px-2 pt-0.5 pb-1">
                    <button
                      type="button"
                      onClick={() => setCreateProjectOpen(true)}
                      className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <PlusIcon className="size-3.5 shrink-0" />
                      <span>New project</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                    {allProjectCards.map((summary) => renderProjectCard(summary))}
                  </div>
                )
              ) : null}
            </section>
          ) : null}

          {/* 4.3 HOME: Loose Threads fold (active + idle loose threads, idle capped at 8) */}
          {activeProjectId === null && homeLooseTotalCount > 0 ? (
            <section aria-label="Threads" className="mt-1.5">
              <SectionFoldRow
                label="Threads"
                count={homeLooseTotalCount}
                open={effectiveThreadsOpen}
                onToggle={() => setThreadsOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="New thread"
                        onClick={startNewThread}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--sidebar-icon-color) transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                    label="New thread"
                    side="bottom"
                  >
                    <PlusIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                }
              />

              {effectiveThreadsOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {threadBuckets.active.map((thread) => renderThreadCard(thread))}
                  {homeLooseIdleList
                    .slice(0, idleVisibleLimit)
                    .map((thread) => renderThreadCard(thread))}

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
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <ChevronDownIcon className="size-3.5 shrink-0" />
                      <span>Show {idleHiddenCount} more</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.4 PROJECT: Goals (Project scope ONLY, starts OPEN) */}
          {activeProjectId !== null ? (
            <section aria-label="Goals" className="mt-1">
              <SectionFoldRow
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
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--sidebar-icon-color) transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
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
                        className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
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
                          className={cn(
                            "flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left text-sidebar-foreground transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                            isActiveGoal ? ACTIVE_CARD_CLASS : "hover:bg-sidebar-row-hover",
                          )}
                        >
                          {/* Line 1: kind + meter/fraction */}
                          <div className="flex h-4.5 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground">
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              {goal.loopEnabled ? (
                                <RefreshCwIcon className="size-3 shrink-0 text-info-foreground" />
                              ) : (
                                <TargetIcon className="size-3 shrink-0 text-(--sidebar-icon-color)" />
                              )}
                              <span className="truncate">{kindLabel}</span>
                            </span>

                            {goal.closeMode === "standing" ? (
                              <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-sidebar-muted-foreground">
                                <RefreshCwIcon className="size-2.5 shrink-0" />
                                <span>Kept true</span>
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-sidebar-muted-foreground tabular-nums">
                                <GoalMeter met={met} total={total} widthClass="w-9" />
                                <span>{total > 0 ? `${met} of ${total}` : "No checks"}</span>
                              </span>
                            )}
                          </div>

                          {/* Line 2: goal title + open action count */}
                          <div className="mt-1 flex items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-sidebar-foreground">
                              {goal.title}
                            </span>
                            {goalActionCount > 0 ? (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning-foreground tabular-nums">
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

          {/* 4.5 PROJECT: Active Work Threads */}
          {activeProjectId !== null && threadBuckets.active.length > 0 ? (
            <section aria-label="Threads" className="mt-1.5">
              <SectionFoldRow
                label="Threads"
                count={threadBuckets.active.length}
                open={effectiveThreadsOpen}
                onToggle={() => setThreadsOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="New thread"
                        onClick={startNewThread}
                        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--sidebar-icon-color) transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                    label="New thread"
                    side="bottom"
                  >
                    <PlusIcon className="size-3.5" />
                  </SharedTooltipTrigger>
                }
              />

              {effectiveThreadsOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {threadBuckets.active.map((thread) => renderThreadCard(thread))}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.6 PROJECT: Idle Threads (starts OPEN, capped at 8 with "Show N more") */}
          {activeProjectId !== null && showIdleSection && threadBuckets.idle.length > 0 ? (
            <section aria-label="Idle" className="mt-1.5">
              <SectionFoldRow
                label="Idle"
                count={threadBuckets.idle.length}
                open={effectiveIdleOpen}
                onToggle={() => setIdleOpen((v) => !v)}
              />

              {effectiveIdleOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {threadBuckets.idle
                    .slice(0, idleVisibleLimit)
                    .map((thread) => renderThreadCard(thread))}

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
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <ChevronDownIcon className="size-3.5 shrink-0" />
                      <span>Show {idleHiddenCount} more</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.7 Snoozed (Actions + Snoozed Threads, starts CLOSED, hidden if 0) */}
          {showSnoozedSection && snoozedTotalCount > 0 ? (
            <section aria-label="Snoozed" className="mt-1.5">
              <SectionFoldRow
                label="Snoozed"
                count={snoozedTotalCount}
                open={effectiveSnoozedOpen}
                onToggle={() => setSnoozedOpen((v) => !v)}
              />

              {effectiveSnoozedOpen ? (
                <div className="space-y-1 px-2 pt-0.5 pb-1">
                  {snoozedActions.map((action) => renderActionCard(action, true))}
                  {threadBuckets.snoozed.map((thread) =>
                    renderThreadCard(thread, { snoozed: true }),
                  )}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.8 Settled (enabled by default, starts CLOSED, hidden if 0) */}
          {showSettledSection && settledTotalCount > 0 ? (
            <section aria-label="Settled" className="mt-1.5">
              <SectionFoldRow
                label="Settled"
                count={settledTotalCount}
                open={effectiveSettledOpen}
                onToggle={() => setSettledOpen((v) => !v)}
              />

              {effectiveSettledOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {threadBuckets.settled
                    .slice(0, settledVisibleLimit)
                    .map((thread) => renderThreadCard(thread, { muted: true }))}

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
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <ChevronDownIcon className="size-3.5 shrink-0" />
                      <span>Show {settledHiddenCount} more</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Quiet search empty state */}
          {isSearching && totalVisibleMatches === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-sidebar-muted-foreground">
              Nothing matches &ldquo;{search.trim()}&rdquo;.
            </p>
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
