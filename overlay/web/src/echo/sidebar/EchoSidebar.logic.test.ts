import { emptyEchoState, type EchoClientState } from "@echo/client-runtime/sync";
import type {
  Action,
  ActionId,
  Board,
  BoardId,
  BoardSlug,
  EchoProject,
  EchoProjectId,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalId,
  IsoDateTime,
  ProjectId,
  ProjectMember,
  ThreadId,
  WakeId,
  WakeRecord,
  WidgetId,
  WidgetRecord,
  WidgetSlug,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildProjectCardSummaries,
  collectOrchestratorThreadIds,
  describeEchoRouteContext,
  filterSnoozedActions,
  filterWorkT3Projects,
  formatRepoSummary,
  partitionSidebarThreads,
  resolveEffectiveEchoProjectId,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "./EchoSidebar.logic";

const ENV_MASTER = "env_master" as EnvironmentId;
const ENV_WORKER = "env_worker" as EnvironmentId;
const PROJ_A = "proj_alpha" as EchoProjectId;
const PROJ_B = "proj_beta" as EchoProjectId;
const REPO_A = "t3_repo_a" as ProjectId;
const REPO_LOOSE = "t3_repo_loose" as ProjectId;

function makeProject(overrides: Partial<EchoProject> & { readonly id: EchoProjectId }): EchoProject {
  return {
    name: "Project",
    color: "#3d7bff",
    status: "active",
    orchestratorThreadId: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<SidebarThreadShell> & { readonly id: string },
): SidebarThreadShell {
  return {
    environmentId: ENV_MASTER,
    projectId: REPO_LOOSE,
    title: "Work thread",
    branch: "feat/demo",
    runtimeMode: "auto-accept-edits",
    runtime: { status: "idle", lastError: null },
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeAction(overrides: Partial<Action> & { readonly id: ActionId }): Action {
  return {
    echoProjectId: null,
    checkId: null,
    environmentId: ENV_MASTER,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: "dedupe",
    kind: "approval",
    rank: 1,
    ask: "Approve deploy",
    summary: "Summary",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-01-05T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

function makeState(
  patch?: Partial<EchoClientState> & { readonly homeOrchestratorThreadId?: ThreadId | null },
): EchoClientState {
  return {
    ...emptyEchoState(),
    ...patch,
  } as EchoClientState;
}

describe("EchoSidebar.logic", () => {
  describe("collectOrchestratorThreadIds", () => {
    it("collects Home, Project, and Wake orchestrator thread IDs", () => {
      const homeOrch = "thr_home_orch" as ThreadId;
      const projOrch = "thr_proj_orch" as ThreadId;
      const wakeOrch = "thr_wake_orch" as ThreadId;

      const wake: WakeRecord = {
        id: "wake_1" as WakeId,
        echoProjectId: null,
        reason: "user_message",
        eventIds: [],
        status: "settled",
        orchestratorThreadId: wakeOrch,
        runId: null,
        toolCalls: 0,
        createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
        settledAt: null,
      };

      const state = makeState({
        homeOrchestratorThreadId: homeOrch,
        projects: new Map([
          [PROJ_A, makeProject({ id: PROJ_A, name: "Alpha", orchestratorThreadId: projOrch })],
        ]),
        wakes: new Map([[wake.id, wake]]),
      });

      const ids = collectOrchestratorThreadIds(state);
      expect(ids.has(homeOrch)).toBe(true);
      expect(ids.has(projOrch)).toBe(true);
      expect(ids.has(wakeOrch)).toBe(true);
      expect(ids.has("thr_work" as ThreadId)).toBe(false);
    });
  });

  describe("partitionSidebarThreads", () => {
    const nowMs = Date.parse("2026-01-10T12:00:00.000Z");
    const t3Projects: ReadonlyArray<SidebarT3Project> = [
      { environmentId: ENV_MASTER, id: REPO_A, title: "alpha-api", workspaceRoot: "/repos/alpha" },
      { environmentId: ENV_MASTER, id: REPO_LOOSE, title: "scratch", workspaceRoot: "/repos/scratch" },
    ];

    it("surfaces snoozed threads, excludes orchestrators, respects project scope, and sorts correctly", () => {
      const member: ProjectMember = {
        echoProjectId: PROJ_A,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_A,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };

      const state = makeState({
        homeOrchestratorThreadId: "thr_home_orch" as ThreadId,
        projects: new Map([
          [
            PROJ_A,
            makeProject({
              id: PROJ_A,
              name: "Alpha",
              orchestratorThreadId: "thr_proj_orch" as ThreadId,
            }),
          ],
        ]),
        members: [member],
      });

      const threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({ id: "thr_home_orch", title: "Home Orchestrator" }),
        makeThread({ id: "thr_proj_orch", projectId: REPO_A, title: "Alpha Orchestrator" }),
        makeThread({
          id: "thr_loose_working",
          title: "Loose active",
          runtime: { status: "running", lastError: null },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-09T00:00:00.000Z",
        }),
        makeThread({
          id: "thr_loose_idle_old",
          title: "Loose idle older update",
          createdAt: "2026-01-09T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
        }),
        makeThread({
          id: "thr_loose_idle_new",
          title: "Loose idle newer update",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-08T00:00:00.000Z",
        }),
        makeThread({
          id: "thr_loose_snoozed",
          title: "Loose snoozed thread",
          snoozedUntil: "2026-01-11T09:00:00.000Z",
          updatedAt: "2026-01-07T00:00:00.000Z",
        }),
        makeThread({
          id: "thr_loose_settled",
          title: "Loose settled thread",
          settledAt: "2026-01-06T00:00:00.000Z",
        }),
        makeThread({
          id: "thr_proj_a_working",
          projectId: REPO_A,
          title: "Alpha feature work",
          branch: "feat/billing",
          runtime: { status: "running", lastError: null },
        }),
        makeThread({
          id: "thr_proj_a_snoozed",
          projectId: REPO_A,
          title: "Alpha snoozed work",
          snoozedUntil: "2026-01-12T09:00:00.000Z",
        }),
      ];

      // Home scope: only loose threads, orchestrators excluded, snoozed surfaced
      const homeRecent = partitionSidebarThreads(state, threads, t3Projects, null, "", "recent", nowMs);
      expect(homeRecent.active.map((t) => t.id)).toEqual(["thr_loose_working"]);
      expect(homeRecent.idle.map((t) => t.id)).toEqual(["thr_loose_idle_new", "thr_loose_idle_old"]);
      expect(homeRecent.snoozed.map((t) => t.id)).toEqual(["thr_loose_snoozed"]);
      expect(homeRecent.settled.map((t) => t.id)).toEqual(["thr_loose_settled"]);

      // Created sort flips idle order
      const homeCreated = partitionSidebarThreads(state, threads, t3Projects, null, "", "created", nowMs);
      expect(homeCreated.idle.map((t) => t.id)).toEqual(["thr_loose_idle_old", "thr_loose_idle_new"]);

      // Project scope: only Alpha's threads, project orchestrator excluded, snoozed surfaced
      const projBuckets = partitionSidebarThreads(state, threads, t3Projects, PROJ_A, "", "recent", nowMs);
      expect(projBuckets.active.map((t) => t.id)).toEqual(["thr_proj_a_working"]);
      expect(projBuckets.snoozed.map((t) => t.id)).toEqual(["thr_proj_a_snoozed"]);
      expect(projBuckets.idle).toEqual([]);

      // Search filters by branch / repo / title
      const searchMatch = partitionSidebarThreads(state, threads, t3Projects, PROJ_A, "billing", "recent", nowMs);
      expect(searchMatch.active.map((t) => t.id)).toEqual(["thr_proj_a_working"]);
      expect(searchMatch.snoozed).toEqual([]);
    });
  });

  describe("buildProjectCardSummaries", () => {
    it("includes both active and calm projects and sorts active projects above calm ones", () => {
      const state = makeState({
        projects: new Map([
          [
            PROJ_A,
            makeProject({
              id: PROJ_A,
              name: "Calm New Project",
              createdAt: "2026-01-10T00:00:00.000Z" as IsoDateTime,
            }),
          ],
          [
            PROJ_B,
            makeProject({
              id: PROJ_B,
              name: "Active Project",
              createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
            }),
          ],
        ]),
        actions: new Map([
          [
            "act_1" as ActionId,
            makeAction({
              id: "act_1" as ActionId,
              echoProjectId: PROJ_B,
              ask: "Approve release",
            }),
          ],
        ]),
      });

      const summaries = buildProjectCardSummaries(state, [], "", "recent");
      expect(summaries).toHaveLength(2);
      expect(summaries[0]?.project.id).toBe(PROJ_B);
      expect(summaries[0]?.isActive).toBe(true);
      expect(summaries[1]?.project.id).toBe(PROJ_A);
      expect(summaries[1]?.isActive).toBe(false);
    });
  });

  describe("describeEchoRouteContext", () => {
    it("resolves real entity titles for Actions, Goals, Boards, Widgets, Rules, and Threads", () => {
      const actionId = "act_deploy" as ActionId;
      const goalId = "goal_launch" as GoalId;
      const boardHome: Board = {
        id: "brd_home" as BoardId,
        echoProjectId: null,
        slug: "overview" as BoardSlug,
        title: "Morning Brief",
        position: 0,
      };
      const boardProj: Board = {
        id: "brd_proj" as BoardId,
        echoProjectId: PROJ_A,
        slug: "metrics" as BoardSlug,
        title: "Latency & SLA",
        position: 1,
      };
      const goal: Goal = {
        id: goalId,
        echoProjectId: PROJ_A,
        title: "Ship v2 Checkout",
        dueAt: null,
        closeMode: "all_checks",
        status: "active",
        loopEnabled: false,
        loopSchedule: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
        achievedAt: null,
      };
      const widget: WidgetRecord = {
        id: "wid_1" as WidgetId,
        slug: "deploy_health" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "ok",
        manifest: {
          schemaVersion: 1,
          id: "deploy_health" as WidgetSlug,
          title: "Deploy Health",
          description: "Tracks deploy health",
          icon: "activity",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {},
        },
        manifestDigest: "sha_manifest",
        codeDigest: "sha_code",
        gitCommitSha: null,
        updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };

      const state = makeState({
        projects: new Map([
          [PROJ_A, makeProject({ id: PROJ_A, name: "Payments" })],
        ]),
        actions: new Map([
          [actionId, makeAction({ id: actionId, ask: "Merge PR #42 to main?" })],
        ]),
        goals: new Map([[goalId, goal]]),
        boards: new Map([
          [boardHome.id, boardHome],
          [boardProj.id, boardProj],
        ]),
        widgets: new Map([[widget.id, widget]]),
      });

      const threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({ id: "thr_99", title: "Fix webhook retries" }),
      ];

      expect(describeEchoRouteContext(`/echo/actions/${actionId}`, state, threads)).toEqual({
        kind: "action",
        label: "Merge PR #42 to main?",
      });
      expect(
        describeEchoRouteContext(`/echo/projects/${PROJ_A}/goals/${goalId}`, state, threads),
      ).toEqual({
        kind: "goal",
        label: "Ship v2 Checkout",
      });
      expect(
        describeEchoRouteContext(`/echo/projects/${PROJ_A}/boards/metrics`, state, threads),
      ).toEqual({
        kind: "board",
        label: "Latency & SLA",
      });
      expect(describeEchoRouteContext(`/echo/projects/${PROJ_A}/rules`, state, threads)).toEqual({
        kind: "rules",
        label: "Payments rules",
      });
      expect(describeEchoRouteContext(`/echo/widgets/deploy_health`, state, threads)).toEqual({
        kind: "widget",
        label: "Deploy Health",
      });
      expect(describeEchoRouteContext(`/${ENV_MASTER}/thr_99`, state, threads)).toEqual({
        kind: "thread",
        label: "Fix webhook retries",
      });
      expect(describeEchoRouteContext("/echo", state, threads)).toEqual({
        kind: "board",
        label: "Morning Brief",
      });
    });
  });

  describe("resolveEffectiveEchoProjectId", () => {
    it("persists sticky project scope on Action/Thread routes and resets on Home routes", () => {
      const member: ProjectMember = {
        echoProjectId: PROJ_A,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_A,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const state = makeState({
        projects: new Map([
          [PROJ_A, makeProject({ id: PROJ_A, name: "Alpha" })],
        ]),
        members: [member],
        actions: new Map([
          ["act_1" as ActionId, makeAction({ id: "act_1" as ActionId, echoProjectId: PROJ_A })],
        ]),
      });
      const threads = [makeThread({ id: "thr_a", projectId: REPO_A })];

      // Keeps sticky project on Action route
      expect(resolveEffectiveEchoProjectId("/echo/actions/act_1", PROJ_A, state, threads)).toBe(PROJ_A);
      // Resolves thread's project even if sticky scope was null
      expect(resolveEffectiveEchoProjectId(`/${ENV_MASTER}/thr_a`, null, state, threads)).toBe(PROJ_A);
      // Resets to Home on /echo
      expect(resolveEffectiveEchoProjectId("/echo", PROJ_A, state, threads)).toBeNull();
      expect(resolveEffectiveEchoProjectId("/echo/boards/custom", PROJ_A, state, threads)).toBeNull();
    });
  });

  describe("filterWorkT3Projects", () => {
    it("excludes archived projects and Master orchestrator workspaces while keeping work repos", () => {
      const makeEnv = (environmentId: EnvironmentId, role: "master" | "worker"): FleetEnvironment => ({
        environmentId,
        name: (role === "master" ? "Master" : "Linux Worker") as FleetEnvironment["name"],
        role,
        endpointUrl: "http://127.0.0.1:3773",
        sessionSecretRef: "sec",
        scopes: [],
        status: "connected",
        t3Version: "1.0.0",
        capabilities: [],
        versionWarning: null,
        lastSeenAt: null,
      });

      const homeOrchThreadId = "thr_home_orch" as ThreadId;
      const state = makeState({
        homeOrchestratorThreadId: homeOrchThreadId,
        environments: new Map([
          [ENV_MASTER, makeEnv(ENV_MASTER, "master")],
          [ENV_WORKER, makeEnv(ENV_WORKER, "worker")],
        ]),
      });

      const t3Projects: ReadonlyArray<SidebarT3Project> = [
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_by_thread",
          title: "home",
          workspaceRoot: "/var/echo/custom-orch-dir",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_posix",
          title: "proj_alpha",
          workspaceRoot: "/home/dev/.echo/orchestrators/proj_alpha",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_orch_win",
          title: "home",
          workspaceRoot: "C:\\Users\\dev\\.echo\\orchestrators\\home",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_archived",
          title: "old-repo",
          workspaceRoot: "/repos/old-repo",
          archivedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          environmentId: ENV_MASTER,
          id: REPO_A,
          title: "alpha-api",
          workspaceRoot: "/repos/alpha-api",
        },
        {
          environmentId: ENV_WORKER,
          id: "t3_worker_repo",
          title: "orchestrators-demo",
          workspaceRoot: "/srv/orchestrators/demo",
        },
      ];

      const t3Threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({
          environmentId: ENV_MASTER,
          id: homeOrchThreadId,
          projectId: "t3_orch_by_thread",
        }),
      ];

      const filtered = filterWorkT3Projects(state, t3Projects, t3Threads);
      expect(filtered.map((p) => p.id)).toEqual([REPO_A, "t3_worker_repo"]);
    });
  });

  describe("formatRepoSummary", () => {
    it("formats repo counts, goal counts, or 'No repos linked' and never returns 'Echo project'", () => {
      expect(formatRepoSummary(0)).toBe("No repos linked");
      expect(formatRepoSummary(0, 0)).toBe("No repos linked");
      expect(formatRepoSummary(0, 1)).toBe("1 goal");
      expect(formatRepoSummary(0, 3)).toBe("3 goals");
      expect(formatRepoSummary(1)).toBe("1 repo");
      expect(formatRepoSummary(2, 4)).toBe("2 repos");
      expect(formatRepoSummary(0)).not.toContain("Echo project");
    });
  });

  describe("search matching for snoozed actions and project cards", () => {
    it("matches snoozed actions by project name and project cards by repo or goal title", () => {
      const goal: Goal = {
        id: "goal_1" as GoalId,
        echoProjectId: PROJ_A,
        title: "Zero-downtime database migration",
        dueAt: null,
        closeMode: "all_checks",
        status: "active",
        loopEnabled: false,
        loopSchedule: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
        achievedAt: null,
      };
      const member: ProjectMember = {
        echoProjectId: PROJ_A,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_A,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const snoozedAction = makeAction({
        id: "act_snoozed" as ActionId,
        echoProjectId: PROJ_A,
        ask: "Approve staging cutover",
        status: "snoozed",
        snoozedUntil: "2026-01-12T10:00:00.000Z" as IsoDateTime,
      });

      const state = makeState({
        projects: new Map([
          [PROJ_A, makeProject({ id: PROJ_A, name: "Billing Core" })],
          [PROJ_B, makeProject({ id: PROJ_B, name: "Marketing Site" })],
        ]),
        members: [member],
        goals: new Map([[goal.id, goal]]),
        actions: new Map([[snoozedAction.id, snoozedAction]]),
      });

      const t3Projects: ReadonlyArray<SidebarT3Project> = [
        { environmentId: ENV_MASTER, id: REPO_A, title: "ledger-service", workspaceRoot: "/repos/ledger" },
      ];

      // Snoozed action matches by project name
      expect(filterSnoozedActions(state, null, "billing").map((a) => a.id)).toEqual(["act_snoozed"]);
      expect(filterSnoozedActions(state, null, "marketing")).toEqual([]);

      // Project card matches by goal title or repo title
      const fixedNowMs = Date.parse("2026-01-10T12:00:00.000Z");
      expect(
        buildProjectCardSummaries(state, [], "migration", "recent", fixedNowMs, t3Projects).map(
          (s) => s.project.id,
        ),
      ).toEqual([PROJ_A]);
      expect(
        buildProjectCardSummaries(state, [], "ledger", "recent", fixedNowMs, t3Projects).map(
          (s) => s.project.id,
        ),
      ).toEqual([PROJ_A]);
    });
  });

  describe("widget route context & built-in widget titles", () => {
    it("handles /echo/widgets and resolves built-in widget slugs to human titles", () => {
      const state = makeState();

      expect(describeEchoRouteContext("/echo/widgets", state)).toEqual({
        kind: "widget",
        label: "Widgets",
      });
      expect(describeEchoRouteContext("/echo/widgets/", state)).toEqual({
        kind: "widget",
        label: "Widgets",
      });
      expect(describeEchoRouteContext("/echo/widgets/by_project", state)).toEqual({
        kind: "widget",
        label: "By project",
      });
      expect(describeEchoRouteContext("/echo/widgets/in_progress", state)).toEqual({
        kind: "widget",
        label: "In progress",
      });
      expect(describeEchoRouteContext("/echo/widgets/handled_for_you", state)).toEqual({
        kind: "widget",
        label: "Handled for you",
      });
      expect(describeEchoRouteContext("/echo/widgets/pull_requests", state)).toEqual({
        kind: "widget",
        label: "Pull requests",
      });
      expect(describeEchoRouteContext("/echo/widgets/usage_and_limits", state)).toEqual({
        kind: "widget",
        label: "Usage & limits",
      });
      expect(describeEchoRouteContext("/echo/widgets/where_it_works", state)).toEqual({
        kind: "widget",
        label: "Where it works",
      });
      expect(describeEchoRouteContext("/echo/widgets/brief", state)).toEqual({
        kind: "widget",
        label: "Brief",
      });
      expect(describeEchoRouteContext("/echo/widgets/goals", state)).toEqual({
        kind: "widget",
        label: "Goals",
      });
      expect(describeEchoRouteContext("/echo/widgets/landed", state)).toEqual({
        kind: "widget",
        label: "Landed",
      });
      expect(describeEchoRouteContext("/echo/widgets/builds", state)).toEqual({
        kind: "widget",
        label: "Builds & checks",
      });
      expect(describeEchoRouteContext("/echo/widgets/rules", state)).toEqual({
        kind: "widget",
        label: "Project rules",
      });
    });
  });
});
