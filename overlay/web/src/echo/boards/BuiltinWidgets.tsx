import {
  selectHandledForYouActions,
  selectOpenActions,
  selectPastActions,
} from "@echo/client-runtime/state/actions";
import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { selectGoalProgress, selectLeadGoal } from "@echo/client-runtime/state/goals";
import { selectProjectPolicy, selectProjectRules } from "@echo/client-runtime/state/policy";
import {
  selectActiveProjects,
  selectEchoProjectForT3Project,
  selectProjectMembers,
} from "@echo/client-runtime/state/projects";
import type { EchoClientState } from "@echo/client-runtime/sync";
import {
  DEFAULT_PROJECT_BUDGETS,
  ECHO_RPC_METHODS,
  type ActionId,
  type BuiltinWidgetSlug,
  type EchoProject,
  type EchoProjectId,
  type EffectRecord,
  type Goal,
  type GoalId,
  type ThreadId,
  type WidgetSize,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  CheckCheckIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  GaugeIcon,
  GitBranchIcon,
  LayoutGridIcon,
  LoaderCircleIcon,
  PlusIcon,
  RepeatIcon,
  ServerIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  SunIcon,
  TargetIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import {
  ECHO_PROJECT_COLORS,
  EchoMark,
  GoalMeter,
  ProjectMonogram,
  formatShortDate,
  isPastDue,
  shortAge,
} from "../components/EchoBrand";
import { isEditableOrModalActive } from "../echoKeys";
import {
  buildScratchRootsByEnvironment,
  isT3ProjectScratch,
  useEchoNewThread,
} from "../hooks/useEchoNewThread";
import { useBoardEditStore } from "../stores/boardEditStore";
import {
  useOrchestratorPanelStore,
  type ActionsSurfaceFilter,
} from "../stores/orchestratorPanelStore";
import {
  Badge,
  Button,
  Kbd,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  openCommandPalette,
  toastManager,
  useT3Projects,
  useT3ServerConfigs,
  useT3ThreadShells,
} from "../t3";

export interface BuiltinWidgetMeta {
  readonly title: string;
  readonly description: string;
  readonly defaultSize: WidgetSize;
  readonly scopes: "both" | "home" | "project";
  readonly bare?: boolean;
}

export const BUILTIN_WIDGET_META: Record<BuiltinWidgetSlug, BuiltinWidgetMeta> = {
  brief: {
    title: "Brief",
    description: "What waits, what landed, and where to start",
    defaultSize: "xl",
    scopes: "both",
    bare: true,
  },
  by_project: {
    title: "By project",
    description: "Each project in one line: waiting actions, active threads, and lead goal",
    defaultSize: "xl",
    scopes: "home",
  },
  goals: {
    title: "Goals",
    description: "Every goal, check progress, due dates, and continuous loops",
    defaultSize: "xl",
    scopes: "project",
  },
  in_progress: {
    title: "In progress",
    description: "Live work threads running across your fleet",
    defaultSize: "l",
    scopes: "both",
  },
  landed: {
    title: "Landed",
    description: "Completed pull requests merged by you or within your rules",
    defaultSize: "l",
    scopes: "both",
  },
  handled_for_you: {
    title: "Recent decisions",
    description: "Actions decided by you or handled automatically by Echo, each auditable and undoable",
    defaultSize: "l",
    scopes: "both",
  },
  pull_requests: {
    title: "Pull requests",
    description: "Tracked pull requests and PR-linked checks",
    defaultSize: "l",
    scopes: "both",
  },
  builds: {
    title: "Builds & checks",
    description: "CI and command verifiers across your goals",
    defaultSize: "l",
    scopes: "both",
  },
  usage_and_limits: {
    title: "Usage & limits",
    description: "Fleet connectivity, wake budgets, and project capacity",
    defaultSize: "l",
    scopes: "home",
  },
  where_it_works: {
    title: "Where it works",
    description: "Connected environments, roles, and linked repositories",
    defaultSize: "s",
    scopes: "both",
  },
  rules: {
    title: "Project rules",
    description: "How far the orchestrator goes by itself in this project",
    defaultSize: "s",
    scopes: "project",
  },
};

export const BUILTIN_WIDGET_TITLES: Record<BuiltinWidgetSlug, string> = {
  brief: BUILTIN_WIDGET_META.brief.title,
  by_project: BUILTIN_WIDGET_META.by_project.title,
  goals: BUILTIN_WIDGET_META.goals.title,
  in_progress: BUILTIN_WIDGET_META.in_progress.title,
  landed: BUILTIN_WIDGET_META.landed.title,
  handled_for_you: BUILTIN_WIDGET_META.handled_for_you.title,
  pull_requests: BUILTIN_WIDGET_META.pull_requests.title,
  builds: BUILTIN_WIDGET_META.builds.title,
  usage_and_limits: BUILTIN_WIDGET_META.usage_and_limits.title,
  where_it_works: BUILTIN_WIDGET_META.where_it_works.title,
  rules: BUILTIN_WIDGET_META.rules.title,
};

function useClockMs(intervalMs = 30_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return nowMs;
}

function formatBriefKickerDateTime(nowMs: number): string {
  const date = new Date(nowMs);
  const parts = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const weekday = pick("weekday");
  const day = pick("day");
  const month = pick("month");
  const hour = pick("hour");
  const minute = pick("minute");
  return `${weekday} ${day} ${month}, ${hour}:${minute}`;
}

export interface OrbitBoardEmbedContextValue {
  readonly embeddedInOrbit: boolean;
  readonly onAskOrchestrator?: (() => void) | undefined;
}

export const OrbitBoardEmbedContext = createContext<OrbitBoardEmbedContextValue>({
  embeddedInOrbit: false,
});

function useBoardNavigation(overrides?: {
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
  readonly echoProjectId?: EchoProjectId | null | undefined;
}) {
  const navigate = useNavigate();
  const embed = useContext(OrbitBoardEmbedContext);
  const embeddedInOrbit = overrides?.embeddedInOrbit ?? embed.embeddedInOrbit;
  const onAskOrchestrator = overrides?.onAskOrchestrator ?? embed.onAskOrchestrator;
  const targetProjectId = overrides?.echoProjectId ?? null;

  const openAction = (actionId: ActionId) => {
    if (embeddedInOrbit) {
      void navigate({
        to: "/echo/orbit/actions/$actionId",
        params: { actionId },
      });
    } else {
      void navigate({
        to: "/echo/actions/$actionId",
        params: { actionId },
      });
    }
  };

  const openProject = (projectId: EchoProjectId) => {
    if (embeddedInOrbit) {
      void navigate({
        to: "/echo/orbit/projects/$projectId",
        params: { projectId },
      });
    } else {
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId },
      });
    }
  };

  const openGoal = (projectId: EchoProjectId, goalId: GoalId) => {
    if (embeddedInOrbit) {
      void navigate({
        to: "/echo/orbit/projects/$projectId/goals/$goalId",
        params: { projectId, goalId },
      });
    } else {
      void navigate({
        to: "/echo/projects/$projectId/goals/$goalId",
        params: { projectId, goalId },
      });
    }
  };

  const openOrchestratorRoute = () => {
    if (targetProjectId) {
      void navigate({
        to: "/echo/projects/$projectId/orchestrator",
        params: { projectId: targetProjectId },
      });
    } else {
      void navigate({ to: "/echo/orchestrator" });
    }
  };

  const askOrchestrator = () => {
    if (embeddedInOrbit && onAskOrchestrator) {
      onAskOrchestrator();
    } else {
      openOrchestratorRoute();
      useOrchestratorPanelStore.getState().requestFocusComposer();
    }
  };

  const openActionsSurface = (filter: ActionsSurfaceFilter = "all") => {
    if (embeddedInOrbit) {
      if (targetProjectId) {
        void navigate({
          to: "/echo/orbit/projects/$projectId",
          params: { projectId: targetProjectId },
        });
      } else if (onAskOrchestrator) {
        onAskOrchestrator();
      }
      return;
    }
    const scopeKey = targetProjectId ?? "home";
    useOrchestratorPanelStore.getState().openScopePanel(scopeKey, {
      surface: { id: "actions", kind: "actions" },
      actionsFilter: filter,
    });
    openOrchestratorRoute();
  };

  return {
    navigate,
    embeddedInOrbit,
    openAction,
    openProject,
    openGoal,
    askOrchestrator,
    openActionsSurface,
  };
}

export function BuiltinWidgetIcon({
  slug,
  spinning = false,
  className,
}: {
  readonly slug: BuiltinWidgetSlug;
  readonly spinning?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const iconClass = cn("size-3.5 shrink-0 text-muted-foreground", className);
  switch (slug) {
    case "brief":
      return <SunIcon className={iconClass} />;
    case "by_project":
      return <LayoutGridIcon className={iconClass} />;
    case "goals":
      return <TargetIcon className={iconClass} />;
    case "in_progress":
      return (
        <LoaderCircleIcon className={cn(iconClass, spinning && "text-info")} />
      );
    case "landed":
      return <CheckIcon className={iconClass} />;
    case "handled_for_you":
      return <CheckCheckIcon className={iconClass} />;
    case "pull_requests":
      return <GitBranchIcon className={iconClass} />;
    case "builds":
      return <ActivityIcon className={iconClass} />;
    case "usage_and_limits":
      return <GaugeIcon className={iconClass} />;
    case "where_it_works":
      return <ServerIcon className={iconClass} />;
    case "rules":
      return <SlidersHorizontalIcon className={iconClass} />;
  }
}

type ThreadShell = ReturnType<typeof useT3ThreadShells>[number];

const MASTER_ORCHESTRATOR_WORKSPACE_PATTERN = /(?:^|[\\/])(?:orchestrators|widget-builders)(?:[\\/]|$)/;

function isMasterOrchestratorWorkspace(
  state: EchoClientState,
  repo: { readonly environmentId: string; readonly workspaceRoot: string },
): boolean {
  if (!MASTER_ORCHESTRATOR_WORKSPACE_PATTERN.test(repo.workspaceRoot)) return false;
  const masterEnvId = state.hello?.masterEnvironmentId ?? null;
  if (masterEnvId !== null) {
    return repo.environmentId === masterEnvId;
  }
  const env = [...state.environments.values()].find((e) => e.environmentId === repo.environmentId);
  return !env || env.role === "master";
}

function collectOrchestratorIds(state: EchoClientState): ReadonlySet<ThreadId> {
  const ids = new Set<ThreadId>();
  if (state.homeOrchestratorThreadId) {
    ids.add(state.homeOrchestratorThreadId);
  }
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId) ids.add(project.orchestratorThreadId);
  }
  for (const wake of state.wakes.values()) {
    if (wake.orchestratorThreadId) ids.add(wake.orchestratorThreadId);
  }
  for (const widget of state.widgets.values()) {
    if (widget.builderThreadId) ids.add(widget.builderThreadId);
  }
  return ids;
}

function isThreadRunning(thread: ThreadShell): boolean {
  if (thread.remoteWorking) return true;
  const status = thread.runtime?.status;
  return (
    status === "running" ||
    status === "starting" ||
    status === "preparing" ||
    status === "queued"
  );
}

function isThreadWaiting(thread: ThreadShell): boolean {
  return (
    thread.runtime?.status === "waiting" ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput
  );
}

function isThreadFailed(thread: ThreadShell): boolean {
  return (
    thread.runtime?.status === "failed" ||
    thread.latestRun?.status === "failed" ||
    Boolean(thread.runtime?.lastError)
  );
}

function isThreadWorking(thread: ThreadShell): boolean {
  return isThreadRunning(thread) || isThreadWaiting(thread);
}

function isThreadLiveInProgress(thread: ThreadShell): boolean {
  return isThreadRunning(thread) || isThreadWaiting(thread) || isThreadFailed(thread);
}

function memberKeySetForProject(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): ReadonlySet<string> {
  const set = new Set<string>();
  for (const m of state.members) {
    if (m.echoProjectId === echoProjectId) {
      set.add(`${m.environmentId}:${m.t3ProjectId}`);
    }
  }
  return set;
}

export function selectScopedWorkThreads(
  state: EchoClientState,
  t3Threads: ReadonlyArray<ThreadShell>,
  echoProjectId: EchoProjectId | null,
): ReadonlyArray<ThreadShell> {
  const orchestratorIds = collectOrchestratorIds(state);
  const memberKeys = echoProjectId ? memberKeySetForProject(state, echoProjectId) : null;

  return t3Threads
    .filter((t) => {
      if (t.deletedAt !== null || t.archivedAt !== null) return false;
      if (orchestratorIds.has(t.id)) return false;
      if (!memberKeys) return true;
      if (memberKeys.has(`${t.environmentId}:${t.projectId}`)) return true;
      const managed = state.managedThreads.get(`${t.environmentId}:${t.id}`);
      return managed?.echoProjectId === echoProjectId;
    })
    .sort((a, b) => {
      const aRank = isThreadWorking(a) ? 2 : isThreadFailed(a) ? 1 : 0;
      const bRank = isThreadWorking(b) ? 2 : isThreadFailed(b) ? 1 : 0;
      if (aRank !== bRank) return bRank - aRank;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

function effectMatchesScope(
  state: EchoClientState,
  effect: EffectRecord,
  echoProjectId: EchoProjectId | null,
  memberKeys: ReadonlySet<string> | null,
): boolean {
  if (echoProjectId === null) return true;
  if (effect.actionId) {
    const act = state.actions.get(effect.actionId);
    if (act) return act.echoProjectId === echoProjectId;
  }
  if (effect.wakeId) {
    const wake = state.wakes.get(effect.wakeId);
    if (wake) return wake.echoProjectId === echoProjectId;
  }
  if ("projectId" in effect.payload && memberKeys) {
    return memberKeys.has(`${effect.payload.environmentId}:${effect.payload.projectId}`);
  }
  return false;
}

function selectScopedMergedEffects(
  state: EchoClientState,
  echoProjectId: EchoProjectId | null,
): ReadonlyArray<EffectRecord> {
  const memberKeys = echoProjectId ? memberKeySetForProject(state, echoProjectId) : null;
  const out: Array<EffectRecord> = [];
  for (const eff of state.effects.values()) {
    if (eff.kind !== "merge_pr" || eff.status !== "done") continue;
    if (!effectMatchesScope(state, eff, echoProjectId, memberKeys)) continue;
    out.push(eff);
  }
  return out.sort((a, b) =>
    (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
  );
}

export function getBuiltinWidgetHeaderCount(
  slug: BuiltinWidgetSlug,
  state: EchoClientState,
  echoProjectId: EchoProjectId | null,
  t3Threads: ReadonlyArray<ThreadShell>,
): { readonly count: number | null; readonly spinning: boolean } {
  switch (slug) {
    case "in_progress": {
      const scoped = selectScopedWorkThreads(state, t3Threads, echoProjectId);
      const live = scoped.filter(isThreadLiveInProgress);
      const working = scoped.filter(isThreadWorking).length;
      return { count: live.length > 0 ? live.length : null, spinning: working > 0 };
    }
    case "landed": {
      const merged = selectScopedMergedEffects(state, echoProjectId).length;
      return { count: merged > 0 ? merged : null, spinning: false };
    }
    case "handled_for_you": {
      const past = selectPastActions(state, echoProjectId).length;
      return { count: past > 0 ? past : null, spinning: false };
    }
    case "goals": {
      const goals = [...state.goals.values()].filter(
        (g) => echoProjectId === null || g.echoProjectId === echoProjectId,
      );
      return { count: goals.length > 0 ? goals.length : null, spinning: false };
    }
    default:
      return { count: null, spinning: false };
  }
}

/**
 * Calm first-run card shown on Home Board when the workspace has no projects, no open Actions,
 * and no work threads yet. Surfaces `+ New project`, 1-click import for detected T3 repositories,
 * and a compact link to connect a worker machine.
 */
export function HomeGettingStartedCard({
  state,
  embeddedInOrbit,
  onAskOrchestrator,
}: {
  readonly state: EchoClientState;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  const {
    navigate,
    embeddedInOrbit: isEmbedded,
    openProject,
  } = useBoardNavigation({ embeddedInOrbit, onAskOrchestrator });
  const { mutate } = useEcho();
  const { startNewThread } = useEchoNewThread();
  const t3Projects = useT3Projects();
  const serverConfigs = useT3ServerConfigs();
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const linkedKeys = new Set(state.members.map((m) => `${m.environmentId}:${m.t3ProjectId}`));
  const unlinkedRepos = t3Projects.filter(
    (repo) =>
      !linkedKeys.has(`${repo.environmentId}:${repo.id}`) &&
      !isMasterOrchestratorWorkspace(state, repo) &&
      !isT3ProjectScratch(repo, scratchRootsByEnv),
  );

  const handleQuickImportRepo = async (
    repo: (typeof t3Projects)[number],
    colorIndex: number,
  ) => {
    const key = `${repo.environmentId}:${repo.id}`;
    if (importingKey) return;
    setImportingKey(key);
    try {
      const color = ECHO_PROJECT_COLORS[colorIndex % ECHO_PROJECT_COLORS.length]!;
      const created = await mutate<EchoProject>(ECHO_RPC_METHODS.projectsCreate, {
        name: repo.title,
        color,
      });
      await mutate(ECHO_RPC_METHODS.projectsAddMember, {
        echoProjectId: created.id,
        environmentId: repo.environmentId,
        t3ProjectId: repo.id,
      });
      toastManager.add({
        title: `Created "${created.name}"`,
        description: "Linked repository and prepared its board.",
        type: "success",
      });
      openProject(created.id);
    } catch (err) {
      toastManager.add({
        title: "Could not import repository",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setImportingKey(null);
    }
  };

  return (
    <>
      <div className="space-y-4">
        <div className="rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-foreground">Get started</h2>
              <p className="max-w-[56ch] text-xs leading-relaxed text-muted-foreground">
                Group repositories, goals, and rules into a project so Echo can track progress and
                bring you only the Actions that need your call.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void startNewThread()}>
                <SquarePenIcon className="size-3.5" />
                <span>New thread</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openCommandPalette({ open: "add-project" })}
              >
                <FolderPlusIcon className="size-3.5" />
                <span>Add repository</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setCreateProjectOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>New project</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/connections" })}
              >
                <ServerIcon className="size-3.5" />
                <span>Master &amp; servers</span>
              </Button>
            </div>
          </div>

          {unlinkedRepos.length > 0 ? (
            <div className="mt-4 border-t border-border pt-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Detected repositories ready to import
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {unlinkedRepos.length}
                </span>
              </div>
              <ul className="divide-y divide-border rounded-xl border border-border bg-muted">
                {unlinkedRepos.slice(0, 5).map((repo, idx) => {
                  const key = `${repo.environmentId}:${repo.id}`;
                  const busy = importingKey === key;
                  return (
                    <li
                      key={key}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            {repo.title}
                          </p>
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {repo.workspaceRoot}
                          </p>
                        </div>
                      </div>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={importingKey !== null}
                        onClick={() => void handleQuickImportRepo(repo, idx)}
                      >
                        <PlusIcon className="size-3" />
                        <span>{busy ? "Importing…" : "Create project"}</span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      </div>

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        {...(isEmbedded ? { onCreated: (created) => openProject(created.id) } : {})}
      />
    </>
  );
}

/**
 * All 11 built-in reactive Board widgets (Spec 6.5).
 * Reads directly from Echo's reactive client state & T3 thread shells with zero sandbox overhead.
 */
export function BuiltinWidgetContent({
  slug,
  state,
  echoProjectId,
  hideNewProjectCta = false,
  embeddedInOrbit,
  onAskOrchestrator,
}: {
  readonly slug: BuiltinWidgetSlug;
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
  readonly hideNewProjectCta?: boolean | undefined;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  const parentEmbed = useContext(OrbitBoardEmbedContext);
  const content = (() => {
    switch (slug) {
      case "brief":
        return (
          <BriefWidget
            state={state}
            echoProjectId={echoProjectId}
            hideNewProjectCta={hideNewProjectCta}
          />
        );
      case "by_project":
        return <ByProjectWidget state={state} />;
      case "goals":
        return <GoalsWidget state={state} echoProjectId={echoProjectId} />;
      case "in_progress":
        return <InProgressWidget state={state} echoProjectId={echoProjectId} />;
      case "landed":
        return <LandedWidget state={state} echoProjectId={echoProjectId} />;
      case "handled_for_you":
        return <HandledForYouWidget state={state} echoProjectId={echoProjectId} />;
      case "pull_requests":
        return <PullRequestsWidget state={state} echoProjectId={echoProjectId} />;
      case "builds":
        return <BuildsWidget state={state} echoProjectId={echoProjectId} />;
      case "usage_and_limits":
        return <UsageAndLimitsWidget state={state} echoProjectId={echoProjectId} />;
      case "where_it_works":
        return <WhereItWorksWidget state={state} echoProjectId={echoProjectId} />;
      case "rules":
        return <RulesWidget state={state} echoProjectId={echoProjectId} />;
    }
  })();

  if (embeddedInOrbit === undefined && onAskOrchestrator === undefined) {
    return content;
  }

  const nextOnAsk = onAskOrchestrator ?? parentEmbed.onAskOrchestrator;
  return (
    <OrbitBoardEmbedContext
      value={{
        embeddedInOrbit: embeddedInOrbit ?? parentEmbed.embeddedInOrbit,
        ...(nextOnAsk ? { onAskOrchestrator: nextOnAsk } : {}),
      }}
    >
      {content}
    </OrbitBoardEmbedContext>
  );
}

/* ── 1. Brief (bare xl hero) ─────────────────────────────────────────────── */

function BriefWidget({
  state,
  echoProjectId,
  hideNewProjectCta = false,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
  readonly hideNewProjectCta?: boolean | undefined;
}) {
  const {
    navigate,
    embeddedInOrbit,
    openAction,
    openProject,
    openGoal,
    askOrchestrator,
  } = useBoardNavigation({ echoProjectId });
  const t3Threads = useT3ThreadShells();
  const editing = useBoardEditStore((s) => s.editing);
  const nowMs = useClockMs(30_000);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createGoalOpen, setCreateGoalOpen] = useState(false);

  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;
  const openActions = selectOpenActions(state, echoProjectId);
  const firstAction = openActions[0] ?? null;
  const scopedThreads = selectScopedWorkThreads(state, t3Threads, echoProjectId);
  const workingCount = scopedThreads.filter(isThreadWorking).length;
  const landedCount = selectScopedMergedEffects(state, echoProjectId).length;
  const handledCount = selectHandledForYouActions(state, echoProjectId).length;

  useEffect(() => {
    if (!firstAction || editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (isEditableOrModalActive(event.target)) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          "[data-orbit-conversation-sheet], [data-orbit-conversation-canvas]",
        ) !== null
      ) {
        return;
      }
      if (
        event.target instanceof HTMLButtonElement ||
        event.target instanceof HTMLAnchorElement ||
        (event.target instanceof Element && event.target.closest("button, a, [role='menuitem']"))
      ) {
        return;
      }
      event.preventDefault();
      if (embeddedInOrbit) {
        void navigate({
          to: "/echo/orbit/actions/$actionId",
          params: { actionId: firstAction.id },
        });
      } else {
        void navigate({
          to: "/echo/actions/$actionId",
          params: { actionId: firstAction.id },
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, embeddedInOrbit, firstAction, navigate]);

  const primaryLine =
    openActions.length === 0
      ? "Nothing waits on you."
      : `${openActions.length} ${openActions.length === 1 ? "thing waits" : "things wait"} on you.`;
  const secondaryParts: Array<string> = [];
  if (workingCount > 0) {
    secondaryParts.push(`${workingCount} working`);
  }
  if (landedCount > 0) {
    secondaryParts.push(`${landedCount} landed`);
  }
  if (handledCount > 0) {
    secondaryParts.push(`${handledCount} handled for you`);
  }
  const secondaryLine =
    secondaryParts.length > 0 ? `${secondaryParts.join(" · ")}.` : "Nothing is running.";
  const dateTimeLabel = formatBriefKickerDateTime(nowMs);
  const primaryActionLabel =
    openActions.length === 1 ? "See what waits" : "Start with the first";

  return (
    <div className="pb-1">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <EchoMark size={16} working={workingCount > 0} />
        {project ? (
          <>
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground/90">
              <ProjectMonogram name={project.name} color={project.color} size="xs" />
              <span>{project.name}</span>
            </span>
            <span aria-hidden="true" className="opacity-45">
              ·
            </span>
          </>
        ) : null}
        <span className="tabular-nums">{dateTimeLabel}</span>
      </div>

      <h1 className="mt-3.5 max-w-[26ch] text-[26px] leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground sm:text-[32px]">
        {primaryLine}{" "}
        <span className="block text-muted-foreground tabular-nums">{secondaryLine}</span>
      </h1>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {firstAction ? (
          <>
            <Button onClick={() => openAction(firstAction.id)}>
              <span>{primaryActionLabel}</span>
              <Kbd className="ml-1 hidden border-transparent bg-primary-foreground/15 text-primary-foreground sm:inline-flex">
                Enter
              </Kbd>
            </Button>
            <Button variant="outline" onClick={askOrchestrator}>
              <SquarePenIcon className="size-3.5" />
              <span>Ask for something new</span>
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={askOrchestrator}>
              <SquarePenIcon className="size-3.5" />
              <span>Ask for something new</span>
            </Button>
            {echoProjectId ? (
              <Button variant="outline" onClick={() => setCreateGoalOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>New goal</span>
              </Button>
            ) : !hideNewProjectCta ? (
              <Button variant="outline" onClick={() => setCreateProjectOpen(true)}>
                <PlusIcon className="size-3.5" />
                <span>New project</span>
              </Button>
            ) : null}
          </>
        )}
      </div>

      {!echoProjectId ? (
        <CreateProjectDialog
          open={createProjectOpen}
          onOpenChange={setCreateProjectOpen}
          {...(embeddedInOrbit ? { onCreated: (created) => openProject(created.id) } : {})}
        />
      ) : (
        <CreateGoalDialog
          echoProjectId={echoProjectId}
          open={createGoalOpen}
          onOpenChange={setCreateGoalOpen}
          {...(embeddedInOrbit
            ? { onCreated: (created) => openGoal(created.echoProjectId, created.id) }
            : {})}
        />
      )}
    </div>
  );
}

/* ── 2. By project (xl 5-column comparison Table + stacked mobile rows) ──── */

function ByProjectWidget({ state }: { readonly state: EchoClientState }) {
  const { embeddedInOrbit, openProject } = useBoardNavigation();
  const t3Threads = useT3ThreadShells();
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const projects = selectActiveProjects(state);

  if (projects.length === 0) {
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3">
          <p className="text-xs text-muted-foreground">
            No projects yet. Group repositories, goals, and rules into a project for Echo to track.
          </p>
          <Button size="xs" variant="outline" onClick={() => setCreateProjectOpen(true)}>
            <PlusIcon className="size-3.5" />
            <span>New project</span>
          </Button>
        </div>
        <CreateProjectDialog
          open={createProjectOpen}
          onOpenChange={setCreateProjectOpen}
          {...(embeddedInOrbit ? { onCreated: (created) => openProject(created.id) } : {})}
        />
      </>
    );
  }

  const rows = projects.map((p) => {
    const waitingCount = selectOpenActions(state, p.id).length;
    const workingCount = selectScopedWorkThreads(state, t3Threads, p.id).filter(
      isThreadWorking,
    ).length;
    const activeGoalCount = [...state.goals.values()].filter(
      (g) => g.echoProjectId === p.id && g.status === "active",
    ).length;
    const leadGoal = selectLeadGoal(state, p.id);
    const leadProgress = leadGoal ? selectGoalProgress(state, leadGoal.id) : null;
    return { p, waitingCount, workingCount, activeGoalCount, leadGoal, leadProgress };
  });

  return (
    <>
      {/* Mobile & narrow stacked rows (< 580px tile width) so columns never clip horizontally */}
      <ul className="divide-y divide-border border-t border-border @min-[580px]/tile:hidden">
        {rows.map(({ p, waitingCount, workingCount, leadGoal, leadProgress }) => (
          <li key={p.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer flex-col gap-1.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => openProject(p.id)}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <ProjectMonogram name={p.name} color={p.color} size="sm" />
                  <span className="truncate text-sm font-medium text-foreground">{p.name}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 tabular-nums">
                  {waitingCount > 0 ? (
                    <Badge variant="warning" size="sm">
                      {waitingCount} {waitingCount === 1 ? "waits" : "wait"}
                    </Badge>
                  ) : null}
                  {workingCount > 0 ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-info-foreground">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
                      <span>{workingCount} working</span>
                    </span>
                  ) : null}
                  <ChevronRightIcon className="size-3.5 text-muted-foreground/60" />
                </div>
              </div>

              {leadGoal ? (
                <div className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
                  {leadGoal.closeMode !== "standing" && leadProgress ? (
                    <GoalMeter met={leadProgress.met} total={leadProgress.total} widthClass="w-8" />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{leadGoal.title}</span>
                  <span className="shrink-0 tabular-nums">
                    {leadGoal.closeMode === "standing"
                      ? "Standing"
                      : leadProgress
                        ? `${leadProgress.met}/${leadProgress.total}`
                        : "0/0"}
                  </span>
                </div>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      {/* Desktop & tablet 5-column comparison table */}
      <div className="hidden @min-[580px]/tile:block">
        <Table>
          <TableHeader>
            <TableRow className="border-border hover:bg-transparent">
              <TableHead className="h-8 pl-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Project
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Waiting
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                In progress
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Goals
              </TableHead>
              <TableHead className="h-8 w-full pr-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Lead goal
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(
              ({ p, waitingCount, workingCount, activeGoalCount, leadGoal, leadProgress }) => (
                <TableRow
                  key={p.id}
                  tabIndex={0}
                  role="link"
                  className="cursor-pointer border-border transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  onClick={() => openProject(p.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openProject(p.id);
                    }
                  }}
                >
                  <TableCell className="py-2.5 pl-0 whitespace-nowrap">
                    <div className="flex items-center gap-2.5">
                      <ProjectMonogram name={p.name} color={p.color} size="sm" />
                      <span className="max-w-36 truncate text-sm font-medium text-foreground">
                        {p.name}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {waitingCount > 0 ? (
                      <span className="text-xs font-medium text-warning-foreground">
                        {waitingCount} {waitingCount === 1 ? "waits" : "wait"}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {workingCount > 0 ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-info-foreground">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
                        <span>{workingCount} working</span>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {activeGoalCount > 0 ? (
                      <span className="text-xs font-medium text-foreground">{activeGoalCount}</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="w-full max-w-0 py-2.5 pr-0">
                    {leadGoal ? (
                      <div className="flex min-w-0 items-center gap-2.5">
                        {leadGoal.closeMode !== "standing" && leadProgress ? (
                          <GoalMeter
                            met={leadProgress.met}
                            total={leadProgress.total}
                            widthClass="w-8"
                          />
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                          {leadGoal.title}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {leadGoal.closeMode === "standing"
                            ? "Standing"
                            : leadProgress
                              ? `${leadProgress.met}/${leadProgress.total}`
                              : "0/0"}
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">No goal</span>
                    )}
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

/* ── 3. Goals (xl stacked clickable rows) ────────────────────────────────── */

function GoalsWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const { embeddedInOrbit, openGoal } = useBoardNavigation();
  const nowMs = useClockMs(60_000);
  const [createGoalOpen, setCreateGoalOpen] = useState(false);

  const goals: Array<Goal> = [...state.goals.values()]
    .filter((g) => echoProjectId === null || g.echoProjectId === echoProjectId)
    .sort((a, b) => {
      const rank = (g: Goal) => (g.status === "active" ? 0 : g.status === "paused" ? 1 : 2);
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt);
      if (a.dueAt) return -1;
      if (b.dueAt) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });

  if (goals.length === 0) {
    return (
      <>
        {echoProjectId ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3">
            <p className="text-xs text-muted-foreground">
              No goals yet. A goal is a sentence and the checks that prove it is done.
            </p>
            <Button size="xs" variant="outline" onClick={() => setCreateGoalOpen(true)}>
              <PlusIcon className="size-3.5" />
              <span>New goal</span>
            </Button>
          </div>
        ) : (
          <p className="border-t border-border py-3 text-xs text-muted-foreground">No goals yet.</p>
        )}
        {echoProjectId ? (
          <CreateGoalDialog
            echoProjectId={echoProjectId}
            open={createGoalOpen}
            onOpenChange={setCreateGoalOpen}
            {...(embeddedInOrbit
              ? { onCreated: (created) => openGoal(created.echoProjectId, created.id) }
              : {})}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <ul className="divide-y divide-border border-t border-border">
        {goals.map((goal) => {
          const progress = selectGoalProgress(state, goal.id);
          const checkIds = new Set<string>();
          for (const c of state.checks.values()) {
            if (c.goalId === goal.id && c.status !== "removed") {
              checkIds.add(c.id);
            }
          }
          let waitingCount = 0;
          for (const action of state.actions.values()) {
            if (action.status === "open" && action.checkId && checkIds.has(action.checkId)) {
              waitingCount += 1;
            }
          }
          const proj = echoProjectId === null ? state.projects.get(goal.echoProjectId) : null;
          const pastDue = goal.status === "active" && isPastDue(goal.dueAt, nowMs);

          return (
            <li key={goal.id}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-4 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => openGoal(goal.echoProjectId, goal.id)}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{goal.title}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {proj ? (
                      <>
                        <span className="inline-flex items-center gap-1">
                          <ProjectMonogram name={proj.name} color={proj.color} size="xs" />
                          <span className="truncate">{proj.name}</span>
                        </span>
                        <span className="opacity-50">·</span>
                      </>
                    ) : null}
                    <span className="inline-flex items-center gap-1">
                      {goal.loopEnabled ? <RepeatIcon className="size-3 text-info" /> : null}
                      <span>{goal.loopEnabled ? "Loop" : "No loop"}</span>
                    </span>
                    {goal.dueAt ? (
                      <>
                        <span className="opacity-50">·</span>
                        <span
                          className={cn(
                            "font-medium tabular-nums",
                            pastDue ? "text-destructive-foreground" : "text-warning-foreground",
                          )}
                        >
                          due {formatShortDate(goal.dueAt)}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>

                <div className="hidden shrink-0 items-center gap-2.5 @min-[480px]/tile:flex">
                  {goal.closeMode === "standing" ? (
                    <span className="text-xs text-muted-foreground">Standing</span>
                  ) : (
                    <>
                      <GoalMeter
                        met={progress.met}
                        total={progress.total}
                        widthClass="w-24 @min-[640px]/tile:w-28"
                      />
                      <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">
                        {progress.met} of {progress.total}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex w-24 shrink-0 items-center justify-end gap-1.5">
                  {waitingCount > 0 ? (
                    <span className="text-xs font-medium text-warning-foreground tabular-nums">
                      {waitingCount} waiting
                    </span>
                  ) : goal.status === "achieved" ? (
                    <span className="text-xs font-medium text-success-foreground">Achieved</span>
                  ) : goal.status === "paused" ? (
                    <span className="text-xs text-muted-foreground">Paused</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">Moving</span>
                  )}
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {echoProjectId ? (
        <div className="mt-2.5">
          <Button size="xs" variant="ghost-muted" onClick={() => setCreateGoalOpen(true)}>
            <PlusIcon className="size-3.5" />
            <span>New goal</span>
          </Button>
          <CreateGoalDialog
            echoProjectId={echoProjectId}
            open={createGoalOpen}
            onOpenChange={setCreateGoalOpen}
            {...(embeddedInOrbit
              ? { onCreated: (created) => openGoal(created.echoProjectId, created.id) }
              : {})}
          />
        </div>
      ) : null}
    </>
  );
}

/* ── 4. In progress (l live threads list) ────────────────────────────────── */

function InProgressWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();
  const nowMs = useClockMs(60_000);

  const scoped = selectScopedWorkThreads(state, t3Threads, echoProjectId);
  const liveThreads = scoped.filter(isThreadLiveInProgress).slice(0, 7);

  if (liveThreads.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        Nothing is running right now.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {liveThreads.map((t) => {
        const running = isThreadRunning(t);
        const waiting = isThreadWaiting(t);
        const failed = isThreadFailed(t);
        const echoProj =
          echoProjectId === null
            ? selectEchoProjectForT3Project(state, t.environmentId, t.projectId)
            : null;
        const repoName =
          t3Projects.find(
            (p) => p.environmentId === t.environmentId && p.id === t.projectId,
          )?.title ?? null;

        return (
          <li key={`${t.environmentId}:${t.id}`}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: t.environmentId, threadId: t.id },
                })
              }
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 rounded-full",
                    waiting
                      ? "bg-warning"
                      : running
                        ? "bg-info"
                        : failed
                          ? "bg-destructive"
                          : "bg-muted-foreground/45",
                  )}
                />
              </span>

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm leading-snug font-medium text-foreground">
                  {t.title || "Untitled thread"}
                </p>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  {echoProj ? (
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <ProjectMonogram name={echoProj.name} color={echoProj.color} size="xs" />
                      <span className="truncate">{echoProj.name}</span>
                    </span>
                  ) : null}
                  {echoProj && (t.branch || repoName) ? (
                    <span className="opacity-50">·</span>
                  ) : null}
                  {t.branch ? (
                    <span className="truncate font-mono text-2xs">{t.branch}</span>
                  ) : repoName ? (
                    <span className="truncate font-mono text-2xs">{repoName}</span>
                  ) : null}
                </div>
              </div>

              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {shortAge(t.updatedAt, nowMs)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ── 5. Landed (l completed PRs / effects list) ──────────────────────────── */

function LandedWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const { navigate, openAction } = useBoardNavigation();
  const t3Threads = useT3ThreadShells();
  const nowMs = useClockMs(60_000);
  const mergedEffects = selectScopedMergedEffects(state, echoProjectId).slice(0, 6);

  if (mergedEffects.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        Nothing landed yet.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {mergedEffects.map((eff) => {
        const prNum = eff.payload.kind === "merge_pr" ? eff.payload.pullRequestNumber : null;
        const targetBranch = eff.payload.kind === "merge_pr" ? eff.payload.targetBranch : null;
        const threadId = eff.payload.kind === "merge_pr" ? eff.payload.threadId : undefined;
        const envId = eff.payload.environmentId;

        const linkedThread = threadId
          ? t3Threads.find((t) => t.environmentId === envId && t.id === threadId)
          : undefined;
        const matchingPrTitle =
          linkedThread?.pullRequests.find((pr) => pr.number === prNum)?.snapshot?.title ??
          linkedThread?.title ??
          (eff.actionId ? state.actions.get(eff.actionId)?.ask : null) ??
          (prNum !== null ? `Pull request #${prNum}` : "Pull request merged");

        const withinRules = eff.gateVerdict === "allow" && eff.actionId === null;
        const subtitleParts = [
          withinRules ? "merged · within rules" : "merged · your call",
          prNum !== null ? `#${prNum}` : null,
          targetBranch ? targetBranch : null,
        ].filter(Boolean);

        const handleOpen = () => {
          if (threadId) {
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: envId, threadId },
            });
          } else if (eff.actionId) {
            openAction(eff.actionId);
          }
        };

        const clickable = Boolean(threadId || eff.actionId);
        const content = (
          <div className="flex w-full items-center gap-2.5 py-2.5 text-left">
            <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success/16 text-success-foreground">
              <CheckIcon className="size-2.5 stroke-[2.75]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {matchingPrTitle}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {subtitleParts.join(" · ")}
              </p>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {shortAge(eff.finishedAt ?? eff.createdAt, nowMs)}
            </span>
          </div>
        );

        return (
          <li key={eff.id}>
            {clickable ? (
              <button
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={handleOpen}
              >
                {content}
              </button>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ── 6. Recent decisions (user-resolved, Echo-handled & dismissed Actions) ── */

function HandledForYouWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const { openAction, openActionsSurface } = useBoardNavigation({ echoProjectId });
  const { mutate } = useEcho();
  const nowMs = useClockMs(60_000);
  const [undoingId, setUndoingId] = useState<ActionId | null>(null);
  const [tab, setTab] = useState<"all" | "user" | "echo">("all");

  const allPast = selectPastActions(state, echoProjectId);
  const filtered = allPast
    .filter((act) => {
      if (tab === "user") return act.status === "resolved" && act.resolvedBy === "user";
      if (tab === "echo") return act.status === "resolved" && act.resolvedBy === "echo";
      return true;
    })
    .slice(0, 6);

  const handleUndo = async (actionId: ActionId) => {
    setUndoingId(actionId);
    try {
      await mutate(ECHO_RPC_METHODS.actionsReopen, {
        actionId,
        sendUndoToThread: true,
      });
      toastManager.add({
        title: "Action reopened",
        description: "Sent undo instruction to the thread.",
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not undo action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setUndoingId(null);
    }
  };

  if (allPast.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 border-t border-border py-3 text-xs text-muted-foreground">
        <span>No recent decisions yet.</span>
        <button
          type="button"
          onClick={() => openActionsSurface("all")}
          className="cursor-pointer font-medium text-foreground/80 transition-colors hover:text-foreground"
        >
          View all
        </button>
      </div>
    );
  }

  const tabs: ReadonlyArray<{ readonly id: "all" | "user" | "echo"; readonly label: string }> = [
    { id: "all", label: "All" },
    { id: "user", label: "By you" },
    { id: "echo", label: "By Echo" },
  ];

  const surfaceFilterForTab: ActionsSurfaceFilter =
    tab === "user" ? "by_you" : tab === "echo" ? "by_echo" : "all";

  return (
    <div className="border-t border-border">
      <div className="flex items-center justify-between gap-2 py-2">
        <div className="flex items-center gap-1">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                "cursor-pointer rounded-md px-2 py-0.5 text-2xs font-medium transition-colors",
                tab === item.id
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-recent-decisions-view-all=""
          onClick={() => openActionsSurface(surfaceFilterForTab)}
          className="inline-flex cursor-pointer items-center gap-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span>View all</span>
          <ChevronRightIcon className="size-3" />
        </button>
      </div>

      {filtered.length === 0 ? (
        <p className="py-3 text-xs text-muted-foreground">
          {tab === "echo"
            ? "Nothing handled automatically by Echo yet."
            : "No decisions by you yet."}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {filtered.map((act) => {
            const undone = Boolean(act.undo?.undoneAt);
            const isEchoHandled = act.status === "resolved" && act.resolvedBy === "echo";
            const isDismissed = act.status === "dismissed" || act.status === "expired";
            const pickedChoice = act.resolution?.optionId
              ? (act.options.find((o) => o.id === act.resolution?.optionId)?.label ?? null)
              : null;
            const rationale =
              pickedChoice ??
              act.resolution?.note ??
              act.resolution?.rationale ??
              act.recommendation?.rationale ??
              act.summary;

            return (
              <li key={act.id} className="flex items-center gap-2.5 py-2.5">
                {isEchoHandled ? (
                  <EchoMark size={14} className="shrink-0" />
                ) : (
                  <CheckCircle2Icon
                    className={cn(
                      "size-3.5 shrink-0",
                      isDismissed ? "text-muted-foreground" : "text-success",
                    )}
                  />
                )}
                <button
                  type="button"
                  className="group min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none"
                  onClick={() => openAction(act.id)}
                >
                  <p
                    className={cn(
                      "truncate text-sm leading-snug font-medium underline-offset-2 group-hover:underline",
                      undone ? "text-muted-foreground line-through" : "text-foreground",
                    )}
                  >
                    {act.ask}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="shrink-0 font-medium text-foreground/70">
                      {isEchoHandled ? "By Echo" : isDismissed ? "Dismissed" : "By you"}
                    </span>
                    {rationale ? (
                      <>
                        <span className="opacity-50">·</span>
                        <span className="truncate">{rationale}</span>
                      </>
                    ) : null}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  {act.resolvedAt ? (
                    <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
                      {shortAge(act.resolvedAt, nowMs)}
                    </span>
                  ) : null}
                  {undone ? (
                    <span className="text-xs text-muted-foreground">Undone</span>
                  ) : isEchoHandled ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={undoingId === act.id}
                      onClick={() => void handleUndo(act.id)}
                    >
                      {undoingId === act.id ? "Undoing…" : "Undo"}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── 7. Pull requests (l tracked PR effects, thread PRs & PR checks) ─────── */

interface PullRequestRow {
  readonly key: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badgeLabel: string;
  readonly badgeVariant: "success" | "info" | "warning" | "secondary";
  readonly timestamp: string | null;
  readonly onOpen?: (() => void) | undefined;
}

function PullRequestsWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const { navigate, openGoal } = useBoardNavigation();
  const t3Threads = useT3ThreadShells();
  const nowMs = useClockMs(60_000);
  const memberKeys = echoProjectId ? memberKeySetForProject(state, echoProjectId) : null;

  const rows: Array<PullRequestRow> = [];
  const seenRepoPrKeys = new Set<string>();
  const seenProjectPrKeys = new Set<string>();

  const normalizeRepo = (repo: string | null | undefined): string =>
    repo?.trim().toLowerCase() ?? "";

  // 1. Live pull requests attached to scoped T3 threads
  for (const thread of selectScopedWorkThreads(state, t3Threads, echoProjectId)) {
    for (const pr of thread.pullRequests) {
      const repoKey = normalizeRepo(pr.repository);
      const repoPrKey = repoKey ? `${repoKey}#${pr.number}` : null;
      const projectPrKey = `${thread.environmentId}:${thread.projectId}#${pr.number}`;
      if ((repoPrKey && seenRepoPrKeys.has(repoPrKey)) || seenProjectPrKeys.has(projectPrKey)) {
        continue;
      }
      if (repoPrKey) seenRepoPrKeys.add(repoPrKey);
      seenProjectPrKeys.add(projectPrKey);
      const prState = pr.snapshot?.state ?? "open";
      rows.push({
        key: `thread-pr:${repoPrKey ?? projectPrKey}`,
        title: pr.snapshot?.title ?? `Pull request #${pr.number}`,
        subtitle: `${pr.repository} #${pr.number}`,
        badgeLabel:
          prState === "merged" ? "Merged" : prState === "closed" ? "Closed" : "Open",
        badgeVariant:
          prState === "merged" ? "success" : prState === "closed" ? "secondary" : "info",
        timestamp: pr.snapshot?.updatedAt ?? pr.linkedAt,
        onOpen: () =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: thread.environmentId, threadId: thread.id },
          }),
      });
    }
  }

  // 2. Tracked PR effects (open_pr / merge_pr)
  const prEffects = [...state.effects.values()]
    .filter(
      (e) =>
        (e.kind === "open_pr" || e.kind === "merge_pr") &&
        effectMatchesScope(state, e, echoProjectId, memberKeys),
    )
    .sort((a, b) =>
      (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
    );

  for (const eff of prEffects) {
    if (eff.payload.kind === "merge_pr") {
      const num = eff.payload.pullRequestNumber;
      const projectPrKey = `${eff.payload.environmentId}:${eff.payload.projectId}#${num}`;
      if (seenProjectPrKeys.has(projectPrKey)) continue;
      seenProjectPrKeys.add(projectPrKey);
      const envId = eff.payload.environmentId;
      const threadId = eff.payload.threadId;
      rows.push({
        key: `eff:${eff.id}`,
        title: `Pull request #${num}`,
        subtitle: `into ${eff.payload.targetBranch}`,
        badgeLabel:
          eff.status === "done" ? "Merged" : eff.status === "failed" ? "Failed" : "Pending",
        badgeVariant:
          eff.status === "done" ? "success" : eff.status === "failed" ? "secondary" : "warning",
        timestamp: eff.finishedAt ?? eff.createdAt,
        ...(threadId
          ? {
              onOpen: () =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: envId, threadId },
                }),
            }
          : {}),
      });
    } else if (eff.payload.kind === "open_pr") {
      const envId = eff.payload.environmentId;
      const threadId = eff.payload.threadId;
      rows.push({
        key: `eff:${eff.id}`,
        title: eff.payload.title,
        subtitle: `${eff.payload.branch} -> ${eff.payload.baseBranch}`,
        badgeLabel:
          eff.status === "done" ? "Open" : eff.status === "failed" ? "Failed" : "Pending",
        badgeVariant:
          eff.status === "done" ? "info" : eff.status === "failed" ? "secondary" : "warning",
        timestamp: eff.finishedAt ?? eff.createdAt,
        onOpen: () =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: envId, threadId },
          }),
      });
    }
  }

  // 3. Goal checks with pr_merged verifier
  for (const check of state.checks.values()) {
    if (check.status === "removed" || check.verifierConfig.kind !== "pr_merged") continue;
    const goal = state.goals.get(check.goalId);
    if (!goal) continue;
    if (echoProjectId !== null && goal.echoProjectId !== echoProjectId) continue;
    const num = check.verifierConfig.pullRequestNumber;
    const repoKey = normalizeRepo(check.verifierConfig.repository);
    const repoPrKey = repoKey ? `${repoKey}#${num}` : null;
    const projectPrKey = `${check.verifierConfig.environmentId}:${check.verifierConfig.projectId}#${num}`;
    if ((repoPrKey && seenRepoPrKeys.has(repoPrKey)) || seenProjectPrKeys.has(projectPrKey)) {
      continue;
    }
    if (repoPrKey) seenRepoPrKeys.add(repoPrKey);
    seenProjectPrKeys.add(projectPrKey);
    rows.push({
      key: `check:${check.id}`,
      title: check.text,
      subtitle: check.verifierConfig.repository
        ? `${check.verifierConfig.repository} #${num}`
        : `PR #${num}`,
      badgeLabel: check.met ? "Merged" : "Pending",
      badgeVariant: check.met ? "success" : "warning",
      timestamp: check.lastVerifiedAt ?? check.proofAt,
      onOpen: () => openGoal(goal.echoProjectId, goal.id),
    });
  }

  const visible = rows.slice(0, 6);
  if (visible.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        No tracked pull requests yet.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {visible.map((row) => {
        const inner = (
          <div className="flex w-full items-center gap-2.5 py-2.5 text-left">
            <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {row.title}
              </p>
              <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                {row.subtitle}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Badge variant={row.badgeVariant} size="sm">
                {row.badgeLabel}
              </Badge>
              {row.timestamp ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {shortAge(row.timestamp, nowMs)}
                </span>
              ) : null}
            </div>
          </div>
        );

        return (
          <li key={row.key}>
            {row.onOpen ? (
              <button
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={row.onOpen}
              >
                {inner}
              </button>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ── 8. Builds & checks (l CI & command verifiers) ───────────────────────── */

function BuildsWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const { openGoal } = useBoardNavigation();
  const nowMs = useClockMs(60_000);

  const verifiable = [...state.checks.values()]
    .filter((c) => {
      if (c.status === "removed") return false;
      if (c.verifierKind !== "ci_green" && c.verifierKind !== "command") return false;
      if (echoProjectId === null) return true;
      const goal = state.goals.get(c.goalId);
      return goal?.echoProjectId === echoProjectId;
    })
    .slice(0, 6);

  if (verifiable.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        No CI or command verifiers configured.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {verifiable.map((check) => {
        const goal = state.goals.get(check.goalId);
        const needsApproval =
          check.verifierConfig.kind === "command" && !check.verifierApprovalDigest;
        const subtitle =
          check.verifierConfig.kind === "command"
            ? check.verifierConfig.command
            : check.verifierConfig.kind === "ci_green"
              ? check.verifierConfig.branch ??
                (check.verifierConfig.pullRequestNumber
                  ? `PR #${check.verifierConfig.pullRequestNumber}`
                  : (check.verifierConfig.repository ?? goal?.title ?? "CI check"))
              : (goal?.title ?? "");

        return (
          <li key={check.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => {
                if (!goal) return;
                openGoal(goal.echoProjectId, goal.id);
              }}
            >
              {check.met ? (
                <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
              ) : needsApproval ? (
                <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" />
              ) : (
                <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm leading-snug font-medium text-foreground">
                  {check.text}
                </p>
                {subtitle ? (
                  <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                    {subtitle}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={cn(
                    "text-xs font-medium",
                    check.met
                      ? "text-success-foreground"
                      : needsApproval
                        ? "text-warning-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {check.met ? "Passed" : needsApproval ? "Needs approval" : "Pending"}
                </span>
                {check.lastVerifiedAt ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {shortAge(check.lastVerifiedAt, nowMs)}
                  </span>
                ) : null}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ── 9. Usage & limits (s compact horizontal 5px progress bars) ──────────── */

function UsageBarRow({
  label,
  valueText,
  percent,
  tone = "default",
}: {
  readonly label: string;
  readonly valueText: string;
  readonly percent: number;
  readonly tone?: "default" | "success" | "warning" | "error" | undefined;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const fillClass =
    tone === "success"
      ? "bg-success"
      : tone === "warning"
        ? "bg-warning"
        : tone === "error"
          ? "bg-destructive"
          : "bg-foreground/75";

  return (
    <div className="space-y-1.5 py-2">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 font-medium text-foreground tabular-nums">{valueText}</span>
      </div>
      <div className="h-[5px] w-full overflow-hidden rounded-full bg-foreground/10">
        <div
          className={cn("h-full rounded-full transition-[width] duration-300 ease-out", fillClass)}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

function UsageAndLimitsWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const nowMs = useClockMs(60_000);
  const envs = selectFleetEnvironments(state);
  const connectedEnvs = envs.filter((e) => e.status === "connected").length;
  const fleetPct = envs.length > 0 ? (connectedEnvs / envs.length) * 100 : 0;

  const hourCutoff = nowMs - 60 * 60 * 1000;
  const dayCutoff = nowMs - 24 * 60 * 60 * 1000;

  let wakesLastHour = 0;
  let wakesLastDay = 0;
  for (const wake of state.wakes.values()) {
    if (echoProjectId !== null && wake.echoProjectId !== echoProjectId) continue;
    const ts = Date.parse(wake.createdAt);
    if (Number.isNaN(ts)) continue;
    if (ts >= dayCutoff) wakesLastDay += 1;
    if (ts >= hourCutoff) wakesLastHour += 1;
  }

  const activeProjects = selectActiveProjects(state);
  const policy = echoProjectId ? selectProjectPolicy(state, echoProjectId) : null;
  let hourlyBudget = policy?.budgets.orchestratorRunsPerHour ?? 0;
  let dailyBudget = policy?.budgets.orchestratorRunsPerDay ?? 0;
  if (!policy) {
    if (state.policies.size > 0) {
      for (const p of state.policies.values()) {
        hourlyBudget += p.budgets.orchestratorRunsPerHour;
        dailyBudget += p.budgets.orchestratorRunsPerDay;
      }
    } else {
      hourlyBudget = DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerHour;
      dailyBudget = DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerDay;
    }
  }

  const hourPct = hourlyBudget > 0 ? (wakesLastHour / hourlyBudget) * 100 : 0;
  const dayPct = dailyBudget > 0 ? (wakesLastDay / dailyBudget) * 100 : 0;

  return (
    <div className="divide-y divide-border border-t border-border">
      <UsageBarRow
        label="Fleet connected"
        valueText={`${connectedEnvs}/${envs.length}`}
        percent={fleetPct}
        tone={
          envs.length === 0
            ? "default"
            : connectedEnvs === envs.length
              ? "success"
              : connectedEnvs === 0
                ? "error"
                : "warning"
        }
      />
      <UsageBarRow
        label="Hourly wakes"
        valueText={`${wakesLastHour}/${hourlyBudget}`}
        percent={hourPct}
        tone={hourPct >= 95 ? "error" : hourPct >= 80 ? "warning" : "default"}
      />
      <UsageBarRow
        label="Daily wakes"
        valueText={`${wakesLastDay}/${dailyBudget}`}
        percent={dayPct}
        tone={dayPct >= 95 ? "error" : dayPct >= 80 ? "warning" : "default"}
      />
      {echoProjectId === null ? (
        <div className="flex items-center justify-between gap-2 py-2 text-xs">
          <span className="text-muted-foreground">Active projects</span>
          <span className="font-medium text-foreground tabular-nums">{activeProjects.length}</span>
        </div>
      ) : null}
    </div>
  );
}

/* ── 10. Where it works (s compact environment & repo list) ──────────────── */

function WhereItWorksWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const navigate = useNavigate();
  const t3Projects = useT3Projects();
  const allEnvs = selectFleetEnvironments(state);
  const members = echoProjectId ? selectProjectMembers(state, echoProjectId) : [];
  const policy = echoProjectId ? selectProjectPolicy(state, echoProjectId) : null;

  let envs = allEnvs;
  if (echoProjectId !== null) {
    const relevantEnvIds = new Set<string>();
    for (const member of members) {
      relevantEnvIds.add(member.environmentId);
    }
    for (const machineEnvId of policy?.machines ?? []) {
      relevantEnvIds.add(machineEnvId);
    }
    if (relevantEnvIds.size > 0) {
      envs = allEnvs.filter((env) => relevantEnvIds.has(env.environmentId));
    }
  }

  if (envs.length === 0 && members.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        No environments connected.
      </p>
    );
  }

  return (
    <div className="divide-y divide-border border-t border-border">
      {members.map((member) => {
        const t3Proj = t3Projects.find(
          (p) => p.environmentId === member.environmentId && p.id === member.t3ProjectId,
        );
        const env = state.environments.get(member.environmentId);
        return (
          <div
            key={`${member.environmentId}:${member.t3ProjectId}`}
            className="flex min-h-[34px] items-center gap-2 py-1.5 text-xs"
          >
            <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {t3Proj?.title ?? "Repository"}
            </span>
            {env ? <span className="shrink-0 text-muted-foreground">{env.name}</span> : null}
          </div>
        );
      })}

      {envs.map((env) => {
        const dotClass =
          env.status === "connected"
            ? "bg-success"
            : env.status === "retrying"
              ? "bg-warning"
              : env.status === "auth_failed"
                ? "bg-destructive"
                : "bg-muted-foreground/50";

        return (
          <button
            key={env.environmentId}
            type="button"
            className="flex min-h-[34px] w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => void navigate({ to: "/settings/connections" })}
          >
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {env.name}
            </span>
            <Badge variant="secondary" size="sm">
              {env.role}
            </Badge>
            {env.t3Version ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                v{env.t3Version.replace(/^v/, "")}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/* ── 11. Project rules (s compact KV summary + Change the rules button) ──── */

function RulesWidget({
  state,
  echoProjectId,
}: {
  readonly state: EchoClientState;
  readonly echoProjectId: EchoProjectId | null;
}) {
  const navigate = useNavigate();
  const policy = echoProjectId ? selectProjectPolicy(state, echoProjectId) : null;
  const rules = echoProjectId ? selectProjectRules(state, echoProjectId) : [];

  if (!echoProjectId || !policy) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        Open a project to view its rules.
      </p>
    );
  }

  const activeRuleCount = rules.filter((r) => r.enabled).length;

  return (
    <div>
      <dl className="divide-y divide-border border-t border-border text-xs">
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Small things</dt>
          <dd className="font-medium text-foreground">
            {policy.handleSmallThings ? "Handle small things itself" : "Asks you"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Landing</dt>
          <dd className="font-medium text-foreground">
            {policy.landingMode === "merge" ? "Auto-merge listed" : "Prepare, then ask"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Review</dt>
          <dd className="font-medium text-foreground tabular-nums">
            {policy.reviewEnabled ? `On · max ${policy.reviewMaxRounds}` : "Off"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Learned rules</dt>
          <dd className="font-medium text-foreground tabular-nums">{activeRuleCount} active</dd>
        </div>
      </dl>

      <Button
        size="xs"
        variant="outline"
        className="mt-3"
        onClick={() =>
          void navigate({
            to: "/settings/projects",
            search: { echoProject: echoProjectId },
          })
        }
      >
        <SlidersHorizontalIcon className="size-3.5" />
        <span>Change the rules</span>
      </Button>
    </div>
  );
}
