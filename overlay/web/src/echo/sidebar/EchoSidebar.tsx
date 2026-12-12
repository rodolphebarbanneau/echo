import { managedThreadKey } from "@echo/client-runtime/sync";
import {
  ECHO_RPC_METHODS,
  type Action,
  type EchoProject,
  type EnvironmentId,
  type ThreadId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  AlertCircleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BrainIcon,
  CalendarIcon,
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
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SquarePenIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import type { SnoozePreset } from "../actions/ActionView.logic";
import { SnoozeMenu } from "../actions/SnoozeMenu";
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
import { isT3ProjectScratch, useEchoNewThread } from "../hooks/useEchoNewThread";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  CollapsibleSectionHeader,
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarChromeFooter,
  SidebarHeaderIconButton,
  SidebarInput,
  SidebarTrigger,
  Spinner,
  cn,
  composerDraftHasUserContent,
  discardComposerDraft,
  draftTerminalLabel,
  isElectron,
  navigateHistory,
  openCommandPalette,
  pickT3SnoozePreset,
  requestCustomSnooze,
  resolveT3SnoozePresets,
  scopeThreadRef,
  toastManager,
  useCanNavigateHistory,
  useClientSettings,
  useComposerDraftStore,
  useDraftTerminalLabels,
  useSidebarMobile,
  useT3Projects,
  useT3ThreadShells,
  useThreadActions,
  type DraftId,
  type DraftSessionState,
  type SidebarRouteReveal,
} from "../t3";
import {
  countOpenActionsForGoal,
  extractEchoProjectIdFromPath,
  filterProjectGoals,
  filterSnoozedActions,
  filterVisibleActions,
  findGoalForAction,
  formatSnoozeWake,
  hasRunningWake,
  isEchoHomePath,
  isThreadSettled,
  isThreadSnoozed,
  partitionHomeProjects,
  partitionSidebarThreads,
  resolveEffectiveEchoProjectId,
  threadVisualStatus,
  type PartitionedHomeProjects,
  type ProjectCardSummary,
  type SidebarSortMode,
  type SidebarThreadShell,
  type ThreadPulseSquare,
} from "./EchoSidebar.logic";
import { ProjectSwitcher } from "./ProjectSwitcher";

const IDLE_INITIAL_CAP = 8;
const SETTLED_INITIAL_CAP = 10;
const MAX_LANDED_SQUARES = 6;

const EMPTY_HOME_PROJECTS: PartitionedHomeProjects = {
  active: [],
  idle: [],
  settled: [],
};

type HomeListItem =
  | { readonly kind: "project"; readonly summary: ProjectCardSummary }
  | { readonly kind: "thread"; readonly thread: SidebarThreadShell };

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
  const { pathname: shownPathname, modalOpen } = useShownWorkspacePathname();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();
  const { startNewThread: launchEchoThread, scratchRootsByEnv } = useEchoNewThread();
  const threadActions = useThreadActions();
  const draftThreadsByThreadKey = useComposerDraftStore((s) => s.draftThreadsByThreadKey);
  const draftsByThreadKey = useComposerDraftStore((s) => s.draftsByThreadKey);
  const draftTerminalLabels = useDraftTerminalLabels();
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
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

  // Per-section fold state: Goals, Threads, Idle start OPEN; Snoozed & Settled start CLOSED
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
  const [mutatingProjectId, setMutatingProjectId] = useState<string | null>(null);

  const activeProjectId = resolveEffectiveEchoProjectId(
    shownPathname,
    stickyProjectId,
    state,
    t3Threads,
  );

  // Persist active project scope across Action / Goal / Thread routes; reset on Home routes
  useEffect(() => {
    if (modalOpen) return;
    const urlProjectId = extractEchoProjectIdFromPath(shownPathname);
    if (urlProjectId !== null) {
      if (stickyProjectId !== urlProjectId) {
        setActiveProjectId(urlProjectId);
      }
      return;
    }
    if (isEchoHomePath(shownPathname)) {
      if (stickyProjectId !== null) {
        clearScope();
      }
      return;
    }
    if (activeProjectId !== null && activeProjectId !== stickyProjectId) {
      setActiveProjectId(activeProjectId);
    }
  }, [modalOpen, shownPathname, activeProjectId, stickyProjectId, setActiveProjectId, clearScope]);

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const scopeKey = activeProjectId ?? "home";
  const isSearching = search.trim().length > 0;

  const anyWakeRunning = hasRunningWake(state);

  const t3ThreadByKey = new Map(t3Threads.map((t) => [`${t.environmentId}:${t.id}`, t]));
  const t3ProjectByKey = new Map(t3Projects.map((p) => [`${p.environmentId}:${p.id}`, p]));

  const openActions = filterVisibleActions(state, activeProjectId, search);
  const snoozedActions = filterSnoozedActions(state, activeProjectId, search);
  const projectGoals = activeProjectId
    ? filterProjectGoals(state, activeProjectId, search)
    : [];

  const homeProjects: PartitionedHomeProjects =
    activeProjectId === null
      ? partitionHomeProjects(state, t3Threads, search, sortBy, undefined, t3Projects)
      : EMPTY_HOME_PROJECTS;

  const threadBuckets = partitionSidebarThreads(
    state,
    t3Threads,
    t3Projects,
    activeProjectId,
    search,
    sortBy,
  );

  const startNewThread = (openPicker = false) => {
    closeMobile();
    void launchEchoThread({ echoProjectId: activeProjectId, openPicker });
  };

  // Visible unsent draft threads (active route draft OR drafts with user prompt/attachments/terminal)
  const activeDraftIdFromRoute = (() => {
    const match = /^\/draft\/([^/]+)\/?$/.exec(shownPathname);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  })();

  const memberEchoProjectByRepoKey = new Map(
    state.members.map((m) => [`${m.environmentId}:${m.t3ProjectId}`, m.echoProjectId] as const),
  );

  const visibleDrafts: ReadonlyArray<{
    readonly draftId: DraftId;
    readonly session: DraftSessionState;
    readonly preview: string;
    readonly isActive: boolean;
  }> = Object.entries(draftThreadsByThreadKey)
    .flatMap(([rawDraftId, session]) => {
      if (session.promotedTo != null) return [];
      const draftId = rawDraftId as DraftId;
      const composer = draftsByThreadKey[rawDraftId];
      const termLabel = draftTerminalLabel(session, draftTerminalLabels);
      const isActive = activeDraftIdFromRoute === rawDraftId;
      const hasContent =
        (composer !== undefined && composerDraftHasUserContent(composer)) || termLabel !== null;
      if (!isActive && !hasContent) return [];

      const draftEchoProjectId =
        memberEchoProjectByRepoKey.get(`${session.environmentId}:${session.projectId}`) ?? null;
      if (activeProjectId !== null) {
        if (!isActive && draftEchoProjectId !== activeProjectId) return [];
      } else if (!isActive && draftEchoProjectId !== null) {
        return [];
      }

      const promptLine = composer?.prompt.trim().split("\n", 1)[0] ?? "";
      const preview = promptLine || termLabel || "New thread";
      if (isSearching) {
        const repo = t3ProjectByKey.get(`${session.environmentId}:${session.projectId}`);
        const hay = `${preview} ${repo?.title ?? ""}`.toLowerCase();
        if (!hay.includes(search.trim().toLowerCase())) return [];
      }

      return [{ draftId, session, preview, isActive }];
    })
    .sort((a, b) => b.session.createdAt.localeCompare(a.session.createdAt));

  const handleSnoozeAction = async (action: Action, preset: SnoozePreset) => {
    if (mutatingActionId === action.id) return;
    setMutatingActionId(action.id);
    try {
      await mutate(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil: preset.snoozedUntil,
      });
      const toastId = toastManager.add({
        title: `Snoozed (${preset.label.toLowerCase()})`,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
          },
        },
      });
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

  const handleSettleProject = async (project: EchoProject) => {
    if (mutatingProjectId === project.id) return;
    setMutatingProjectId(project.id);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        status: "archived",
      });
      if (stickyProjectId === project.id) {
        clearScope();
      }
      const toastId = toastManager.add({
        title: `Settled "${project.name}"`,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
              echoProjectId: project.id,
              status: "active",
            })
              .then(() => {
                toastManager.add({ title: `Restored "${project.name}"`, type: "success" });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Could not restore project",
                  description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                  type: "error",
                });
              });
          },
        },
      });
    } catch (err) {
      toastManager.add({
        title: "Could not settle project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setMutatingProjectId(null);
    }
  };

  const handleUnsettleProject = async (project: EchoProject) => {
    if (mutatingProjectId === project.id) return;
    setMutatingProjectId(project.id);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        status: "active",
      });
      toastManager.add({ title: `Restored "${project.name}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not restore project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setMutatingProjectId(null);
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
    const isActive = shownPathname === `/echo/actions/${action.id}`;
    const hasDue = Boolean(goal?.dueAt);
    const pastDue = isPastDue(goal?.dueAt);

    return (
      <div
        key={action.id}
        data-active={isActive ? "true" : undefined}
        className={cn(
          "group/card relative rounded-lg border text-sidebar-foreground transition-colors",
          isActive
            ? cn("border-transparent", ACTIVE_CARD_CLASS)
            : snoozed
              ? "border-transparent hover:bg-sidebar-row-hover"
              : "border-sidebar-border bg-sidebar-control-surface hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          onClick={() => openActionRoute(action.id)}
          className="flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
        >
          {/* Line 1: origin + concise borderless kind + age (or snooze wake) */}
          <div
            className={cn(
              "flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground",
              snoozed &&
                "[@media(hover:none)]:pr-14 [@media(hover:hover)]:group-hover/card:pr-14 [@media(hover:hover)]:group-focus-within/card:pr-14",
            )}
          >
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
              <span className="hidden shrink-0 items-center gap-1 text-2xs font-medium text-info-foreground tabular-nums [@media(hover:hover)]:inline-flex [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden">
                <AlarmClockIcon className="size-3 shrink-0" />
                <span>{formatSnoozeWake(action.snoozedUntil)}</span>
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

          {/* Line 3: thread / orchestrator source + due flag */}
          <div
            className={cn(
              "mt-0.5 flex h-4 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground",
              !snoozed &&
                "[@media(hover:none)]:pr-16 [@media(hover:hover)]:group-hover/card:pr-16 [@media(hover:hover)]:group-focus-within/card:pr-16",
            )}
          >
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

            {!snoozed && hasDue ? (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 text-2xs font-medium [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden",
                  pastDue ? "text-destructive-foreground" : "text-warning-foreground",
                )}
              >
                <FlagIcon className="size-2.5 shrink-0" />
                <span>{formatShortDate(goal?.dueAt)}</span>
              </span>
            ) : null}
          </div>
        </button>

        {snoozed ? (
          <button
            type="button"
            disabled={mutatingActionId === action.id}
            onClick={() => void handleWakeAction(action)}
            className="absolute top-2 right-2.5 z-10 inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs font-medium text-info-foreground transition-colors hover:bg-info/16 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:pointer-events-auto [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:pointer-events-auto [@media(hover:hover)]:group-focus-within/card:opacity-100"
          >
            <AlarmClockIcon className="size-3 shrink-0" />
            <span>Wake</span>
          </button>
        ) : (
          <div className="absolute right-2.5 bottom-2 z-10 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:pointer-events-auto [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:pointer-events-auto [@media(hover:hover)]:group-focus-within/card:opacity-100 [&:has([data-popup-open])]:pointer-events-auto [&:has([data-popup-open])]:opacity-100">
            <SnoozeMenu
              disabled={mutatingActionId === action.id}
              dueAt={goal?.dueAt}
              environmentId={action.environmentId}
              side="bottom"
              align="end"
              showShortcut={false}
              stopTriggerPropagation
              onSelectPreset={(preset) => void handleSnoozeAction(action, preset)}
              triggerRender={
                <button
                  type="button"
                  disabled={mutatingActionId === action.id}
                  aria-label="Snooze Action"
                  className="inline-flex h-4 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                >
                  <AlarmClockIcon className="size-3 shrink-0" />
                  <span>Snooze</span>
                </button>
              }
            />
          </div>
        )}
      </div>
    );
  };

  const renderProjectCard = (summary: ProjectCardSummary) => {
    const isSettled = summary.project.status === "archived";
    const isHeld = !isSettled && summary.settleHoldReason !== null;
    const isMutating = mutatingProjectId === summary.project.id;
    const visibleLandedCount = Math.min(summary.landedTodayCount, MAX_LANDED_SQUARES);
    const hasPulseRow = summary.pulseSquares.length > 0 || visibleLandedCount > 0;
    const showLine3 = summary.leadGoal !== null || hasPulseRow;
    const isActiveRoute =
      shownPathname === `/echo/projects/${summary.project.id}` ||
      shownPathname.startsWith(`/echo/projects/${summary.project.id}/`);

    const openProject = () => {
      closeMobile();
      setActiveProjectId(summary.project.id);
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId: summary.project.id },
      });
    };

    const settleButton = (
      <button
        type="button"
        aria-disabled={isHeld || isMutating ? "true" : undefined}
        onClick={() => {
          if (isHeld || isMutating) return;
          void handleSettleProject(summary.project);
        }}
        className={cn(
          "absolute top-2 right-2.5 z-10 hidden h-5 items-center gap-1 rounded px-1.5 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:inline-flex [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:pointer-events-auto [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:pointer-events-auto [@media(hover:hover)]:group-focus-within/card:opacity-100",
          isHeld
            ? "cursor-not-allowed text-sidebar-muted-foreground/45"
            : "cursor-pointer text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          isMutating && "opacity-50",
        )}
      >
        <CheckIcon className="size-3 shrink-0" />
        <span>Settle</span>
      </button>
    );

    return (
      <div
        key={summary.project.id}
        data-active={isActiveRoute ? "true" : undefined}
        className={cn(
          "group/card relative rounded-lg text-sidebar-foreground transition-colors",
          isActiveRoute ? ACTIVE_CARD_CLASS : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          onClick={openProject}
          className="flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
        >
          {/* Line 1: monogram + repo summary + live status or age (swaps for Settle / Unsettle on hover) */}
          <div
            className={cn(
              "flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground",
              isSettled
                ? "[@media(hover:none)]:pr-16 [@media(hover:hover)]:group-hover/card:pr-16 [@media(hover:hover)]:group-focus-within/card:pr-16"
                : "[@media(hover:hover)]:group-hover/card:pr-14 [@media(hover:hover)]:group-focus-within/card:pr-14",
            )}
          >
            <ProjectMonogram
              name={summary.project.name}
              color={summary.project.color}
              size="sm"
              {...(isSettled ? { className: "opacity-60" } : {})}
            />
            <span className="min-w-0 flex-1 truncate">{summary.repoSummary}</span>

            {isSettled ? (
              <span className="hidden shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums [@media(hover:hover)]:inline-flex [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden">
                {shortAge(summary.latestActivityAt)}
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center [@media(hover:hover)]:group-hover/card:hidden [@media(hover:hover)]:group-focus-within/card:hidden">
                {summary.workingCount > 0 ? (
                  <span className="inline-flex items-center gap-1 text-2xs font-medium text-info-foreground tabular-nums">
                    <Spinner size="xs" />
                    <span>{summary.workingCount} working</span>
                  </span>
                ) : summary.failedCount > 0 ? (
                  <span className="inline-flex items-center gap-1 text-2xs font-medium text-destructive-foreground tabular-nums">
                    <AlertCircleIcon className="size-3 shrink-0" />
                    <span>{summary.failedCount} failed</span>
                  </span>
                ) : summary.waitingCount > 0 ? (
                  <span className="text-2xs text-sidebar-muted-foreground tabular-nums">
                    {summary.waitingCount} waiting
                  </span>
                ) : (
                  <span className="text-2xs text-sidebar-muted-foreground tabular-nums">
                    {shortAge(summary.latestActivityAt)}
                  </span>
                )}
              </span>
            )}
          </div>

          {/* Line 2: project name + open action count pill */}
          <div className="mt-0.5 flex items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5 font-medium",
                isSettled ? "text-sidebar-muted-foreground" : "text-sidebar-foreground",
              )}
            >
              {summary.project.name}
            </span>
            {summary.openActionCount > 0 ? (
              <SharedTooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning-foreground tabular-nums" />
                }
                label={`${summary.openActionCount} ${summary.openActionCount === 1 ? "waits" : "wait"} on you`}
                side="bottom"
              >
                <InboxIcon className="size-2.5 shrink-0" />
                <span>{summary.openActionCount}</span>
              </SharedTooltipTrigger>
            ) : null}
          </div>

          {/* Line 3 (optional): lead goal meter + colored thread pulse squares + landed-today squares */}
          {showLine3 ? (
            <div className="mt-1 flex h-4 items-center justify-between gap-2 text-xs text-sidebar-muted-foreground">
              {summary.leadGoal ? (
                <SharedTooltipTrigger
                  render={
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs text-sidebar-muted-foreground tabular-nums" />
                  }
                  label={
                    summary.leadGoal.closeMode === "standing"
                      ? `${summary.leadGoal.title} · Kept true`
                      : summary.leadGoal.title
                  }
                  side="bottom"
                >
                  {summary.leadGoal.closeMode === "standing" ? (
                    <RefreshCwIcon className="size-3 shrink-0" />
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

              {hasPulseRow ? (
                <span
                  aria-label={[
                    summary.pulseSquares.length > 0
                      ? `${summary.pulseSquares.length} open ${summary.pulseSquares.length === 1 ? "thread" : "threads"}`
                      : null,
                    summary.landedTodayCount > 0
                      ? `${summary.landedTodayCount} landed today`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  className={cn(
                    "flex min-w-0 shrink-0 items-center gap-[3px] overflow-hidden",
                    isSettled && "opacity-60",
                  )}
                >
                  {summary.pulseSquares.map((sq) => (
                    <SharedTooltipTrigger
                      key={sq.key}
                      render={
                        <span
                          className={cn(
                            "inline-block size-2 shrink-0 rounded-[2px]",
                            pulseSquareToneClass(sq.tone),
                          )}
                        />
                      }
                      label={`${sq.title} · ${pulseSquareToneLabel(sq.tone)}`}
                      side="bottom"
                    />
                  ))}

                  {summary.pulseSquares.length > 0 && visibleLandedCount > 0 ? (
                    <span
                      aria-hidden="true"
                      className="mx-0.5 h-2 w-px shrink-0 bg-sidebar-border"
                    />
                  ) : null}

                  {Array.from({ length: visibleLandedCount }, (_, idx) => (
                    <SharedTooltipTrigger
                      key={`landed-${idx}`}
                      render={
                        <span className="inline-block size-2 shrink-0 rounded-[2px] bg-success" />
                      }
                      label={
                        summary.landedTodayCount > MAX_LANDED_SQUARES
                          ? `Landed today (${summary.landedTodayCount} total)`
                          : "Landed today"
                      }
                      side="bottom"
                    />
                  ))}
                </span>
              ) : null}
            </div>
          ) : null}
        </button>

        {isSettled ? (
          <button
            type="button"
            disabled={isMutating}
            onClick={() => void handleUnsettleProject(summary.project)}
            className="absolute top-2 right-2.5 z-10 inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:pointer-events-auto [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:pointer-events-auto [@media(hover:hover)]:group-focus-within/card:opacity-100"
          >
            <RotateCcwIcon className="size-3 shrink-0" />
            <span>Unsettle</span>
          </button>
        ) : isHeld && summary.settleHoldReason ? (
          <SharedTooltipTrigger
            render={settleButton}
            label={summary.settleHoldReason}
            side="bottom"
          />
        ) : (
          settleButton
        )}
      </div>
    );
  };

  const renderDraftCard = (draft: {
    readonly draftId: DraftId;
    readonly session: DraftSessionState;
    readonly preview: string;
    readonly isActive: boolean;
  }) => {
    const repo = t3ProjectByKey.get(`${draft.session.environmentId}:${draft.session.projectId}`) ?? null;
    const isScratch = repo !== null && isT3ProjectScratch(repo, scratchRootsByEnv);

    return (
      <div key={`draft:${draft.draftId}`} className="group/card relative">
        <button
          type="button"
          data-active={draft.isActive ? "true" : undefined}
          onClick={() => {
            closeMobile();
            void navigate({
              to: "/draft/$draftId",
              params: { draftId: draft.draftId },
            });
          }}
          className={cn(
            "flex w-full cursor-pointer flex-col rounded-lg px-2.5 py-2 pr-8 text-left text-sidebar-foreground transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
            draft.isActive ? ACTIVE_CARD_CLASS : "hover:bg-sidebar-row-hover",
          )}
        >
          <div className="flex h-5 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
            <SquarePenIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
            <span className="min-w-0 flex-1 truncate">
              {repo && !isScratch ? repo.title : "No project"}
            </span>
            <span className="shrink-0 text-2xs font-medium text-sidebar-muted-foreground">
              Draft
            </span>
          </div>
          <div className="mt-0.5 truncate text-sm leading-5 font-medium text-sidebar-foreground">
            {draft.preview}
          </div>
        </button>

        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label="Discard draft"
              onClick={(event) => {
                event.stopPropagation();
                discardComposerDraft(draft.draftId);
                if (draft.isActive) {
                  if (activeProjectId !== null) {
                    void navigate({
                      to: "/echo/projects/$projectId",
                      params: { projectId: activeProjectId },
                    });
                  } else {
                    void navigate({ to: "/echo" });
                  }
                }
              }}
              className="absolute top-2 right-1.5 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:pointer-events-auto [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:pointer-events-auto [@media(hover:hover)]:group-focus-within/card:opacity-100"
            />
          }
          label="Discard draft"
          side="bottom"
        >
          <XIcon className="size-3" />
        </SharedTooltipTrigger>
      </div>
    );
  };

  const renderThreadCard = (
    thread: SidebarThreadShell,
    options?: { readonly muted?: boolean; readonly snoozed?: boolean },
  ) => {
    const muted = options?.muted ?? false;
    const snoozed = options?.snoozed ?? false;
    const repo = t3ProjectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    const isScratch = repo !== null && isT3ProjectScratch(repo, scratchRootsByEnv);
    const env = state.environments.get(thread.environmentId as EnvironmentId) ?? null;
    const managed = state.managedThreads.get(managedThreadKey(thread.environmentId, thread.id));
    const isManagedFullAccess =
      Boolean(managed?.managed) && thread.runtimeMode === "full-access";
    const visualStatus = threadVisualStatus(thread);
    const isActiveRoute = shownPathname === `/${thread.environmentId}/${thread.id}`;
    const showEnvBadge = Boolean(env?.name) && state.environments.size > 1;
    const hasMeta = Boolean(thread.branch) || showEnvBadge || isManagedFullAccess;
    const threadRef = scopeThreadRef(thread.environmentId as EnvironmentId, thread.id as ThreadId);
    const threadSettled = isThreadSettled(thread);
    const threadSnoozed = isThreadSnoozed(thread);
    const threadArchived = thread.archivedAt !== null;

    return (
      <div key={`${thread.environmentId}:${thread.id}`} className="group/card relative">
        <button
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
          <div className="flex h-5 items-center gap-1.5 pr-6 text-xs text-sidebar-muted-foreground">
            {repo && !isScratch ? (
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

        <div className="absolute top-2 right-1.5 z-10 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:opacity-100 [&:has([data-popup-open])]:opacity-100">
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={`Thread actions for ${thread.title || "Untitled thread"}`}
                  onClick={(event) => event.stopPropagation()}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                />
              }
            >
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" sideOffset={4} className="w-44">
              {!threadArchived ? (
                threadSettled ? (
                  <MenuItem onClick={() => void threadActions.unsettleThread(threadRef)}>
                    <RotateCcwIcon className="size-3.5" />
                    <span>Unsettle</span>
                  </MenuItem>
                ) : (
                  <MenuItem onClick={() => void threadActions.settleThread(threadRef)}>
                    <CheckIcon className="size-3.5" />
                    <span>Settle</span>
                  </MenuItem>
                )
              ) : null}

              {!threadArchived ? (
                <>
                  {threadSnoozed ? (
                    <MenuItem onClick={() => void threadActions.unsnoozeThread(threadRef)}>
                      <AlarmClockIcon className="size-3.5" />
                      <span>Unsnooze</span>
                    </MenuItem>
                  ) : null}
                  <MenuSub>
                    <MenuSubTrigger>
                      <AlarmClockIcon className="size-3.5" />
                      <span>{threadSnoozed ? "Change snooze" : "Snooze until"}</span>
                    </MenuSubTrigger>
                    <MenuSubPopup className="w-56">
                      {(() => {
                        const envId = thread.environmentId as EnvironmentId;
                        const presets = resolveT3SnoozePresets(new Date(), timestampFormat, envId);
                        return presets.map((preset) => (
                          <MenuItem
                            key={preset.id}
                            onClick={() => {
                              const picked = pickT3SnoozePreset(
                                presets,
                                preset.id,
                                timestampFormat,
                                envId,
                              );
                              if (picked) {
                                void threadActions.snoozeThread(threadRef, picked.snoozedUntil);
                              }
                            }}
                          >
                            <span className="truncate">{preset.label}</span>
                            <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                          </MenuItem>
                        ));
                      })()}
                      <MenuSeparator />
                      <MenuItem
                        onClick={() => {
                          void requestCustomSnooze().then((choice) => {
                            if (choice) {
                              void threadActions.snoozeThread(threadRef, choice.snoozedUntil);
                            }
                          });
                        }}
                      >
                        <CalendarIcon className="size-3.5" />
                        <span>Custom date &amp; time…</span>
                      </MenuItem>
                    </MenuSubPopup>
                  </MenuSub>
                </>
              ) : null}

              {threadArchived ? (
                <MenuItem onClick={() => void threadActions.unarchiveThread(threadRef)}>
                  <RotateCcwIcon className="size-3.5" />
                  <span>Unarchive</span>
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void threadActions.archiveThread(threadRef)}>
                  <ArchiveIcon className="size-3.5" />
                  <span>Archive</span>
                </MenuItem>
              )}

              <MenuSeparator />

              <MenuItem
                variant="destructive"
                onClick={() =>
                  void threadActions.confirmAndDeleteThread(threadRef, thread.title || undefined)
                }
              >
                <Trash2Icon className="size-3.5" />
                <span>Delete thread</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
    );
  };

  // Unified Home lists: active/idle/settled projects paired with loose (no-project) threads + drafts
  const homeActiveCount =
    visibleDrafts.length + homeProjects.active.length + threadBuckets.active.length;

  const homeIdleItems: ReadonlyArray<HomeListItem> = [
    ...homeProjects.idle.map((summary): HomeListItem => ({ kind: "project", summary })),
    ...threadBuckets.idle.map((thread): HomeListItem => ({ kind: "thread", thread })),
  ];
  const idleTotalCount =
    activeProjectId === null ? homeIdleItems.length : threadBuckets.idle.length;
  const idleExpandedAll = isSearching || expandedIdleScopes.has(scopeKey);
  const idleVisibleLimit = idleExpandedAll ? idleTotalCount : IDLE_INITIAL_CAP;
  const idleHiddenCount = Math.max(0, idleTotalCount - idleVisibleLimit);

  const snoozedTotalCount = snoozedActions.length + threadBuckets.snoozed.length;

  const homeSettledItems: ReadonlyArray<HomeListItem> = [
    ...homeProjects.settled.map((summary): HomeListItem => ({ kind: "project", summary })),
    ...threadBuckets.settled.map((thread): HomeListItem => ({ kind: "thread", thread })),
  ];
  const settledTotalCount =
    activeProjectId === null ? homeSettledItems.length : threadBuckets.settled.length;
  const settledExpandedAll = isSearching || expandedSettledScopes.has(scopeKey);
  const settledVisibleLimit = settledExpandedAll ? settledTotalCount : SETTLED_INITIAL_CAP;
  const settledHiddenCount = Math.max(0, settledTotalCount - settledVisibleLimit);

  const effectiveGoalsOpen = isSearching || goalsOpen;
  const effectiveThreadsOpen = isSearching || threadsOpen;
  const effectiveIdleOpen = isSearching || idleOpen;
  const effectiveSnoozedOpen = (isSearching && snoozedTotalCount > 0) || snoozedOpen;
  const effectiveSettledOpen = (isSearching && settledTotalCount > 0) || settledOpen;

  const isHomeEmpty =
    state.hydrated &&
    activeProjectId === null &&
    !isSearching &&
    visibleDrafts.length === 0 &&
    homeProjects.active.length === 0 &&
    homeProjects.idle.length === 0 &&
    threadBuckets.active.length === 0 &&
    threadBuckets.idle.length === 0 &&
    openActions.length === 0;

  const totalVisibleMatches =
    activeProjectId === null
      ? openActions.length +
        homeActiveCount +
        (showIdleSection ? homeIdleItems.length : 0) +
        (showSnoozedSection ? snoozedTotalCount : 0) +
        (showSettledSection ? homeSettledItems.length : 0)
      : openActions.length +
        projectGoals.length +
        visibleDrafts.length +
        threadBuckets.active.length +
        (showIdleSection ? threadBuckets.idle.length : 0) +
        (showSnoozedSection ? snoozedTotalCount : 0) +
        (showSettledSection ? threadBuckets.settled.length : 0);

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
            label="Home"
            side="bottom"
          >
            <EchoWordmark working={anyWakeRunning} />
          </SharedTooltipTrigger>

          <div className="hidden items-center [-webkit-app-region:no-drag] md:flex">
            <SidebarHeaderIconButton
              label="Go back"
              disabled={!canGoBack}
              className="[-webkit-app-region:no-drag]"
              onClick={() => navigateHistory("back")}
            >
              <ArrowLeftIcon className="size-3.5" />
            </SidebarHeaderIconButton>
            <SidebarHeaderIconButton
              label="Go forward"
              disabled={!canGoForward}
              className="[-webkit-app-region:no-drag]"
              onClick={() => navigateHistory("forward")}
            >
              <ArrowRightIcon className="size-3.5" />
            </SidebarHeaderIconButton>
          </div>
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
                <MenuCheckboxItem
                  checked={showIdleSection}
                  closeOnClick={false}
                  onCheckedChange={(checked) => {
                    setShowIdleSection(checked);
                    if (checked) setIdleOpen(true);
                  }}
                >
                  Idle
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showSnoozedSection}
                  closeOnClick={false}
                  onCheckedChange={(checked) => {
                    setShowSnoozedSection(checked);
                    if (checked) setSnoozedOpen(true);
                  }}
                >
                  Snoozed
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showSettledSection}
                  closeOnClick={false}
                  onCheckedChange={(checked) => {
                    setShowSettledSection(checked);
                    if (checked) setSettledOpen(true);
                  }}
                >
                  Settled
                </MenuCheckboxItem>
              </MenuGroup>
            </MenuPopup>
          </Menu>

          {/* Add repository / New project menu */}
          <Menu>
            <MenuTrigger
              render={<SidebarHeaderIconButton label="Add repository or project" />}
            >
              <FolderPlusIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end" sideOffset={4} className="w-52">
              <MenuGroup>
                <MenuItem
                  onClick={() => {
                    closeMobile();
                    openCommandPalette({ open: "add-project" });
                  }}
                >
                  <FolderPlusIcon className="size-3.5" />
                  <span>Add repository folder</span>
                </MenuItem>
                <MenuItem onClick={() => setCreateProjectOpen(true)}>
                  <PlusIcon className="size-3.5" />
                  <span>New Echo project</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => startNewThread(true)}>
                  <SquarePenIcon className="size-3.5" />
                  <span>New thread in…</span>
                </MenuItem>
              </MenuGroup>
            </MenuPopup>
          </Menu>

          {/* New thread (click starts immediately, Shift+click opens project picker) */}
          <SidebarHeaderIconButton
            label="New thread"
            onClick={(event) => startNewThread(event.shiftKey)}
          >
            <SquarePenIcon className="size-4" />
          </SidebarHeaderIconButton>
        </div>
      </div>

      {/* 4. Scrollable List (fade edges, no divider hairlines, no uppercase headers) */}
      <ScrollArea
        hideScrollbars
        scrollFade
        scrollFadePadding={false}
        viewportTabIndex={-1}
        className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
      >
        <div className="flex min-h-full flex-col pb-1">
          {/* 4.1 Open Actions (unlabelled, non-collapsible, right under Search) */}
          {openActions.length > 0 ? (
            <section aria-label="Actions waiting on you" className="space-y-1.5 px-2 pt-0.5 pb-2">
              {openActions.map((action) => renderActionCard(action, false))}
            </section>
          ) : null}

          {/* 4.1b Pinned Orchestrator Thread Row (Home & Project scope) */}
          {!isSearching || "orchestrator".includes(search.trim().toLowerCase()) ? (() => {
            const expectedPath = activeProjectId
              ? `/echo/projects/${activeProjectId}/orchestrator`
              : "/echo/orchestrator";
            const isActiveOrchestrator = shownPathname === expectedPath;
            const scopeWakeRunning = hasRunningWake(state, activeProjectId);
            return (
              <div className="px-2 pb-1">
                <button
                  type="button"
                  data-sidebar-orchestrator-row=""
                  data-active={isActiveOrchestrator ? "true" : undefined}
                  onClick={() => {
                    closeMobile();
                    if (activeProjectId) {
                      void navigate({
                        to: "/echo/projects/$projectId/orchestrator",
                        params: { projectId: activeProjectId },
                      });
                    } else {
                      void navigate({ to: "/echo/orchestrator" });
                    }
                  }}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                    isActiveOrchestrator
                      ? ACTIVE_CARD_CLASS
                      : "text-sidebar-foreground hover:bg-sidebar-row-hover",
                  )}
                >
                  <BrainIcon
                    className={cn(
                      "size-4 shrink-0",
                      scopeWakeRunning ? "text-info" : "text-(--sidebar-icon-color)",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">Orchestrator</span>
                  {scopeWakeRunning ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-info-foreground">
                      <Spinner size="xs" />
                      <span>Thinking</span>
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })() : null}

          {/* 4.2 HOME: Calm empty state with instant actions when fresh */}
          {isHomeEmpty ? (
            <div className="space-y-2 px-3 py-3">
              <p className="text-xs leading-5 text-sidebar-muted-foreground">
                Start a thread right away, or add a repository folder.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  onClick={() => startNewThread(false)}
                >
                  <SquarePenIcon className="size-3.5" />
                  <span>New thread</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    closeMobile();
                    openCommandPalette({ open: "add-project" });
                  }}
                >
                  <FolderPlusIcon className="size-3.5" />
                  <span>Add repo</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => setCreateProjectOpen(true)}
                >
                  <PlusIcon className="size-3.5" />
                  <span>New project</span>
                </Button>
              </div>
            </div>
          ) : null}

          {/* 4.3 HOME: Unified Threads fold (unsent drafts + active Echo projects + active loose threads) */}
          {activeProjectId === null && homeActiveCount > 0 ? (
            <section aria-label="Threads" className="mt-1">
              <SectionFoldRow
                label="Threads"
                count={homeActiveCount}
                open={effectiveThreadsOpen}
                onToggle={() => setThreadsOpen((v) => !v)}
              />

              {effectiveThreadsOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {visibleDrafts.map((draft) => renderDraftCard(draft))}
                  {homeProjects.active.map((summary) => renderProjectCard(summary))}
                  {threadBuckets.active.map((thread) => renderThreadCard(thread))}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* 4.4 HOME: Unified Idle fold (idle Echo projects + idle loose threads, starts OPEN, capped at 8) */}
          {activeProjectId === null && showIdleSection && homeIdleItems.length > 0 ? (
            <section aria-label="Idle" className="mt-1.5">
              <SectionFoldRow
                label="Idle"
                count={homeIdleItems.length}
                open={effectiveIdleOpen}
                onToggle={() => setIdleOpen((v) => !v)}
              />

              {effectiveIdleOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {homeIdleItems
                    .slice(0, idleVisibleLimit)
                    .map((item) =>
                      item.kind === "project"
                        ? renderProjectCard(item.summary)
                        : renderThreadCard(item.thread),
                    )}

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
                        shownPathname ===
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

          {/* 4.5 PROJECT: Active Work Threads & Unsent Drafts */}
          {activeProjectId !== null && (visibleDrafts.length > 0 || threadBuckets.active.length > 0) ? (
            <section aria-label="Threads" className="mt-1.5">
              <SectionFoldRow
                label="Threads"
                count={visibleDrafts.length + threadBuckets.active.length}
                open={effectiveThreadsOpen}
                onToggle={() => setThreadsOpen((v) => !v)}
                trailing={
                  <SharedTooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label="New thread"
                        onClick={() => startNewThread(false)}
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
                  {visibleDrafts.map((draft) => renderDraftCard(draft))}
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

          {/* 4.7 Snoozed (Actions + Snoozed Threads, starts CLOSED, pinned to bottom like T3 Code) */}
          {showSnoozedSection && snoozedTotalCount > 0 ? (
            <section
              aria-label="Snoozed"
              data-sidebar-shelf="snoozed"
              className={cn(isSearching ? "mt-1.5" : "mt-auto pt-3")}
            >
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

          {/* 4.8 Settled (archived projects + settled threads, pinned to bottom like T3 Code) */}
          {showSettledSection && settledTotalCount > 0 ? (
            <section
              aria-label="Settled"
              data-sidebar-shelf="settled"
              className={cn(
                !isSearching && !(showSnoozedSection && snoozedTotalCount > 0)
                  ? "mt-auto pt-3"
                  : "mt-0.5",
              )}
            >
              <SectionFoldRow
                label="Settled"
                count={settledTotalCount}
                open={effectiveSettledOpen}
                onToggle={() => setSettledOpen((v) => !v)}
              />

              {effectiveSettledOpen ? (
                <div className="space-y-0.5 px-2 pt-0.5 pb-1">
                  {activeProjectId === null
                    ? homeSettledItems
                        .slice(0, settledVisibleLimit)
                        .map((item) =>
                          item.kind === "project"
                            ? renderProjectCard(item.summary)
                            : renderThreadCard(item.thread, { muted: true }),
                        )
                    : threadBuckets.settled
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
