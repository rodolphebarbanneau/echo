import { emptyEchoState, type EchoClientState } from "@echo/client-runtime/sync";
import type {
  Action,
  ActionId,
  Board,
  BoardId,
  BoardSlug,
  EchoProject,
  EchoProjectId,
  EffectId,
  EffectRecord,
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
  formatProjectSettleHoldReason,
  formatRepoSummary,
  isInternalEchoT3Project,
  partitionHomeProjects,
  partitionSidebarThreads,
  resolveEffectiveEchoProjectId,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "./EchoSidebar.logic";

const ENV_MASTER = "env_master" as EnvironmentId;
const ENV_WORKER = "env_worker" as EnvironmentId;
const PROJ_A = "proj_alpha" as EchoProjectId;
const PROJ_B = "proj_beta" as EchoProjectId;
const PROJ_C = "proj_gamma" as EchoProjectId;
const REPO_A = "t3_repo_a" as ProjectId;
const REPO_B = "t3_repo_b" as ProjectId;
const REPO_C = "t3_repo_c" as ProjectId;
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

function makeFleetEnv(
  environmentId: EnvironmentId,
  name: string,
  overrides: Partial<FleetEnvironment> = {},
): FleetEnvironment {
  return {
    environmentId,
    name: name as FleetEnvironment["name"],
    role: "master",
    endpointUrl: "http://127.0.0.1:3773",
    sessionSecretRef: "sec",
    scopes: [],
    status: "connected",
    t3Version: "1.0.0",
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
    ...overrides,
  };
}

function makeMergePrEffect(
  overrides: Partial<EffectRecord> & {
    readonly id: EffectId;
    readonly environmentId?: EnvironmentId;
    readonly projectId?: ProjectId;
    readonly threadId?: ThreadId;
    readonly pullRequestNumber?: number;
  },
): EffectRecord {
  const {
    id,
    environmentId = ENV_MASTER,
    projectId = REPO_A,
    threadId,
    pullRequestNumber = 42,
    ...rest
  } = overrides;
  return {
    id,
    actionId: null,
    wakeId: null,
    effectClass: "land",
    kind: "merge_pr",
    payload: {
      kind: "merge_pr",
      environmentId,
      projectId,
      ...(threadId ? { threadId } : {}),
      pullRequestNumber,
      targetBranch: "main",
      expectedHeadSha: "abc1234",
      method: "squash",
    },
    payloadDigest: "digest",
    gateVerdict: "allow",
    gateReason: "rule",
    status: "done",
    t3CommandId: "cmd_1",
    attempts: 1,
    createdAt: "2026-01-10T10:00:00.000Z" as IsoDateTime,
    finishedAt: "2026-01-10T10:05:00.000Z" as IsoDateTime,
    ...rest,
  };
}

describe("EchoSidebar.logic", () => {
  describe("collectOrchestratorThreadIds", () => {
    it("collects Home, Project, Wake orchestrator, and Widget builder thread IDs", () => {
      const homeOrch = "thr_home_orch" as ThreadId;
      const projOrch = "thr_proj_orch" as ThreadId;
      const wakeOrch = "thr_wake_orch" as ThreadId;
      const widgetBuilder = "thr_widget_builder" as ThreadId;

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

      const widget: WidgetRecord = {
        id: "wid_builder" as WidgetId,
        slug: "fip-radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "building",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId: widgetBuilder,
        pendingBoardId: null,
        buildPrompt: "French FIP radio",
        updatedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      };

      const state = makeState({
        homeOrchestratorThreadId: homeOrch,
        projects: new Map([
          [PROJ_A, makeProject({ id: PROJ_A, name: "Alpha", orchestratorThreadId: projOrch })],
        ]),
        wakes: new Map([[wake.id, wake]]),
        widgets: new Map([[widget.id, widget]]),
      });

      const ids = collectOrchestratorThreadIds(state);
      expect(ids.has(homeOrch)).toBe(true);
      expect(ids.has(projOrch)).toBe(true);
      expect(ids.has(wakeOrch)).toBe(true);
      expect(ids.has(widgetBuilder)).toBe(true);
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

    it("excludes dedicated widget builder threads from both Home and Project thread lists", () => {
      const builderThreadId = "thr_widget_fip" as ThreadId;
      const member: ProjectMember = {
        echoProjectId: PROJ_A,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_A,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const widget: WidgetRecord = {
        id: "wid_fip" as WidgetId,
        slug: "fip-radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "building",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId,
        updatedAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
      };
      const state = makeState({
        projects: new Map([[PROJ_A, makeProject({ id: PROJ_A, name: "Alpha" })]]),
        members: [member],
        widgets: new Map([[widget.id, widget]]),
      });

      const threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({
          id: builderThreadId,
          projectId: REPO_LOOSE,
          title: "Build FIP radio widget",
          runtime: { status: "running", lastError: null },
        }),
        makeThread({
          id: "thr_loose_real",
          projectId: REPO_LOOSE,
          title: "Real loose thread",
        }),
        makeThread({
          id: "thr_proj_real",
          projectId: REPO_A,
          title: "Real Alpha thread",
        }),
      ];

      const homeBuckets = partitionSidebarThreads(state, threads, t3Projects, null, "", "recent", nowMs);
      expect(homeBuckets.active).toEqual([]);
      expect(homeBuckets.idle.map((t) => t.id)).toEqual(["thr_loose_real"]);

      const projBuckets = partitionSidebarThreads(state, threads, t3Projects, PROJ_A, "", "recent", nowMs);
      expect(projBuckets.active).toEqual([]);
      expect(projBuckets.idle.map((t) => t.id)).toEqual(["thr_proj_real"]);
    });

    it("excludes internal orchestrator and widget-builder threads even before Echo state hydrates", () => {
      const emptyState = makeState();
      const internalProjects: ReadonlyArray<SidebarT3Project> = [
        ...t3Projects,
        {
          environmentId: ENV_MASTER,
          id: "t3p_widget_builder",
          title: "Widget · fip-radio",
          workspaceRoot: "/home/user/.echo/widget-builders/fip-radio",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3p_home_orch",
          title: "Echo Home Orchestrator",
          workspaceRoot: "/home/user/.echo/orchestrators/home",
        },
      ];
      const threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({
          id: "thr_builder_unhydrated",
          projectId: "t3p_widget_builder",
          title: "Widget · fip-radio",
          runtime: { status: "running", lastError: null },
        }),
        makeThread({
          id: "thr_home_orch_unhydrated",
          projectId: "t3p_home_orch",
          title: "Echo Home Orchestrator",
        }),
        makeThread({
          id: "thr_orphan_title_only",
          projectId: "t3p_missing_project",
          title: "Widget · weather",
        }),
        makeThread({
          id: "thr_loose_real",
          projectId: REPO_LOOSE,
          title: "Real loose thread",
        }),
      ];

      const buckets = partitionSidebarThreads(
        emptyState,
        threads,
        internalProjects,
        null,
        "",
        "recent",
        nowMs,
      );
      expect(buckets.active).toEqual([]);
      expect(buckets.idle.map((t) => t.id)).toEqual(["thr_loose_real"]);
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
      // Resets to Home on /echo and /echo/orchestrator
      expect(resolveEffectiveEchoProjectId("/echo", PROJ_A, state, threads)).toBeNull();
      expect(resolveEffectiveEchoProjectId("/echo/orchestrator", PROJ_A, state, threads)).toBeNull();
      expect(resolveEffectiveEchoProjectId("/echo/boards/custom", PROJ_A, state, threads)).toBeNull();
    });
  });

  describe("filterWorkT3Projects", () => {
    it("excludes archived projects, Master orchestrator, and widget-builder workspaces while keeping work repos", () => {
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
      const widgetBuilderThreadId = "thr_widget_builder" as ThreadId;
      const widget: WidgetRecord = {
        id: "wid_1" as WidgetId,
        slug: "radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "ok",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId: widgetBuilderThreadId,
        updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const state = makeState({
        homeOrchestratorThreadId: homeOrchThreadId,
        environments: new Map([
          [ENV_MASTER, makeEnv(ENV_MASTER, "master")],
          [ENV_WORKER, makeEnv(ENV_WORKER, "worker")],
        ]),
        widgets: new Map([[widget.id, widget]]),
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
          id: "t3_widget_by_thread",
          title: "radio",
          workspaceRoot: "/var/echo/custom-widget-dir",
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
          id: "t3_widget_posix",
          title: "fip-radio",
          workspaceRoot: "/home/dev/.echo/widget-builders/fip-radio",
        },
        {
          environmentId: ENV_MASTER,
          id: "t3_widget_win",
          title: "fip-radio",
          workspaceRoot: "C:\\Users\\dev\\.echo\\widget-builders\\fip-radio",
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
        makeThread({
          environmentId: ENV_MASTER,
          id: widgetBuilderThreadId,
          projectId: "t3_widget_by_thread",
        }),
      ];

      const filtered = filterWorkT3Projects(state, t3Projects, t3Threads);
      expect(filtered.map((p) => p.id)).toEqual([REPO_A, "t3_worker_repo"]);
    });

    it("identifies internal .echo home, orchestrator, and widget-builder workspaces without matching user repos named echo", () => {
      expect(
        isInternalEchoT3Project({
          title: "local",
          workspaceRoot: "C:\\Users\\rodol\\.echo\\local",
        }),
      ).toBe(true);
      expect(
        isInternalEchoT3Project({
          title: "Echo Home Orchestrator",
          workspaceRoot: "/tmp/anything",
        }),
      ).toBe(true);
      expect(
        isInternalEchoT3Project({
          title: "Echo Orchestrator — Test",
          workspaceRoot: "/tmp/anything",
        }),
      ).toBe(true);
      expect(
        isInternalEchoT3Project({
          title: "Widget · FIP Radio",
          workspaceRoot: "/tmp/anything",
        }),
      ).toBe(true);
      expect(
        isInternalEchoT3Project({
          title: "echo",
          workspaceRoot: "C:\\GitHub\\rodolphebarbanneau\\echo",
        }),
      ).toBe(false);
    });
  });

  describe("formatRepoSummary", () => {
    it("formats repo counts with environment names, goal counts, or 'No repos linked' and never returns 'Echo project'", () => {
      expect(formatRepoSummary(0)).toBe("No repos linked");
      expect(formatRepoSummary(0, 0)).toBe("No repos linked");
      expect(formatRepoSummary(0, 1)).toBe("1 goal");
      expect(formatRepoSummary(0, 3)).toBe("3 goals");
      expect(formatRepoSummary(0, 2, ["MacBook Pro"])).toBe("2 goals");
      expect(formatRepoSummary(1)).toBe("1 repo");
      expect(formatRepoSummary(2, 4)).toBe("2 repos");
      expect(formatRepoSummary(1, 0, ["MacBook Pro"])).toBe("1 repo · MacBook Pro");
      expect(formatRepoSummary(3, 1, ["MacBook Pro", "Linux Box", "MacBook Pro"])).toBe(
        "3 repos · MacBook Pro, Linux Box",
      );
      expect(formatRepoSummary(2, 0, ["", "  "])).toBe("2 repos");
      expect(formatRepoSummary(0)).not.toContain("Echo project");
    });
  });

  describe("formatProjectSettleHoldReason", () => {
    it("returns null when idle and formats concise hold reasons when active", () => {
      expect(
        formatProjectSettleHoldReason({
          workingCount: 0,
          failedCount: 0,
          waitingCount: 0,
          openActionCount: 0,
        }),
      ).toBeNull();

      expect(
        formatProjectSettleHoldReason({
          workingCount: 1,
          failedCount: 0,
          waitingCount: 0,
          openActionCount: 1,
        }),
      ).toBe("Can't settle yet: 1 thread working, 1 waiting on you");

      expect(
        formatProjectSettleHoldReason({
          workingCount: 2,
          failedCount: 1,
          waitingCount: 3,
          openActionCount: 2,
        }),
      ).toBe("Can't settle yet: 2 threads working, 1 thread failed, 3 waiting, 2 waiting on you");

      expect(
        formatProjectSettleHoldReason({
          workingCount: 0,
          failedCount: 2,
          waitingCount: 0,
          openActionCount: 0,
        }),
      ).toBe("Can't settle yet: 2 threads failed");
    });
  });

  describe("partitionHomeProjects (unified Home partitioning, repoSummary env names, landedTodayCount, settleHold)", () => {
    it("partitions active, idle, and archived/settled projects alongside loose threads and enriches project metadata", () => {
      const nowMs = Date.parse("2026-01-10T15:00:00.000Z");

      const state = makeState({
        environments: new Map([
          [ENV_MASTER, makeFleetEnv(ENV_MASTER, "MacBook Pro", { role: "master" })],
          [ENV_WORKER, makeFleetEnv(ENV_WORKER, "Linux Worker", { role: "worker" })],
        ]),
        projects: new Map([
          [
            PROJ_A,
            makeProject({
              id: PROJ_A,
              name: "Alpha Active",
              status: "active",
              createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
            }),
          ],
          [
            PROJ_B,
            makeProject({
              id: PROJ_B,
              name: "Beta Idle",
              status: "active",
              createdAt: "2026-01-09T00:00:00.000Z" as IsoDateTime,
            }),
          ],
          [
            PROJ_C,
            makeProject({
              id: PROJ_C,
              name: "Gamma Archived",
              status: "archived",
              createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
            }),
          ],
        ]),
        members: [
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_MASTER,
            t3ProjectId: REPO_A,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_WORKER,
            t3ProjectId: REPO_B,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_MASTER,
            t3ProjectId: "t3_repo_a2" as ProjectId,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
          {
            echoProjectId: PROJ_B,
            environmentId: ENV_WORKER,
            t3ProjectId: REPO_C,
            addedAt: "2026-01-09T00:00:00.000Z" as IsoDateTime,
          },
        ],
        actions: new Map([
          [
            "act_alpha" as ActionId,
            makeAction({
              id: "act_alpha" as ActionId,
              echoProjectId: PROJ_A,
              ask: "Approve production deploy",
              createdAt: "2026-01-10T11:00:00.000Z" as IsoDateTime,
            }),
          ],
        ]),
        effects: new Map([
          [
            "eff_today_1" as EffectId,
            makeMergePrEffect({
              id: "eff_today_1" as EffectId,
              environmentId: ENV_MASTER,
              projectId: REPO_A,
              finishedAt: "2026-01-10T12:00:00.000Z" as IsoDateTime,
            }),
          ],
          [
            "eff_today_2" as EffectId,
            makeMergePrEffect({
              id: "eff_today_2" as EffectId,
              environmentId: ENV_WORKER,
              projectId: REPO_C,
              finishedAt: "2026-01-10T13:30:00.000Z" as IsoDateTime,
            }),
          ],
          // Should be ignored: yesterday
          [
            "eff_yesterday" as EffectId,
            makeMergePrEffect({
              id: "eff_yesterday" as EffectId,
              environmentId: ENV_WORKER,
              projectId: REPO_C,
              createdAt: "2026-01-08T10:00:00.000Z" as IsoDateTime,
              finishedAt: "2026-01-08T11:00:00.000Z" as IsoDateTime,
            }),
          ],
          // Should be ignored: failed merge_pr
          [
            "eff_failed" as EffectId,
            makeMergePrEffect({
              id: "eff_failed" as EffectId,
              environmentId: ENV_WORKER,
              projectId: REPO_C,
              status: "failed",
              finishedAt: "2026-01-10T14:00:00.000Z" as IsoDateTime,
            }),
          ],
          // Should be ignored: non-merge_pr effect
          [
            "eff_open_pr" as EffectId,
            {
              ...makeMergePrEffect({
                id: "eff_open_pr" as EffectId,
                environmentId: ENV_MASTER,
                projectId: REPO_A,
              }),
              kind: "open_pr",
              effectClass: "publish",
              payload: {
                kind: "open_pr",
                environmentId: ENV_MASTER,
                projectId: REPO_A,
                threadId: "thr_alpha_work" as ThreadId,
                branch: "feat/x",
                baseBranch: "main",
                title: "Open PR",
                body: "",
              },
            },
          ],
        ]),
      });

      const threads: ReadonlyArray<SidebarThreadShell> = [
        makeThread({
          id: "thr_alpha_work",
          environmentId: ENV_MASTER,
          projectId: REPO_A,
          title: "Run integration tests",
          runtime: { status: "running", lastError: null },
          updatedAt: "2026-01-10T14:30:00.000Z",
        }),
        makeThread({
          id: "thr_loose_active",
          environmentId: ENV_MASTER,
          projectId: REPO_LOOSE,
          title: "Loose active scratch",
          runtime: { status: "running", lastError: null },
        }),
        makeThread({
          id: "thr_loose_idle",
          environmentId: ENV_MASTER,
          projectId: REPO_LOOSE,
          title: "Loose idle scratch",
        }),
        makeThread({
          id: "thr_loose_settled",
          environmentId: ENV_MASTER,
          projectId: REPO_LOOSE,
          title: "Loose settled scratch",
          settledAt: "2026-01-09T10:00:00.000Z",
        }),
      ];

      const t3Projects: ReadonlyArray<SidebarT3Project> = [
        { environmentId: ENV_MASTER, id: REPO_A, title: "alpha-web", workspaceRoot: "/repos/a" },
        { environmentId: ENV_WORKER, id: REPO_B, title: "alpha-api", workspaceRoot: "/repos/b" },
        { environmentId: ENV_WORKER, id: REPO_C, title: "beta-core", workspaceRoot: "/repos/c" },
        {
          environmentId: ENV_MASTER,
          id: REPO_LOOSE,
          title: "scratch",
          workspaceRoot: "/repos/scratch",
        },
      ];

      const homeProjects = partitionHomeProjects(state, threads, "", "recent", nowMs, t3Projects);
      const looseBuckets = partitionSidebarThreads(
        state,
        threads,
        t3Projects,
        null,
        "",
        "recent",
        nowMs,
      );

      // Active Home group: Alpha Active + loose active thread
      expect(homeProjects.active.map((s) => s.project.id)).toEqual([PROJ_A]);
      expect(looseBuckets.active.map((t) => t.id)).toEqual(["thr_loose_active"]);

      const alpha = homeProjects.active[0]!;
      expect(alpha.repoSummary).toBe("3 repos · MacBook Pro, Linux Worker");
      expect(alpha.workingCount).toBe(1);
      expect(alpha.openActionCount).toBe(1);
      expect(alpha.landedTodayCount).toBe(1);
      expect(alpha.settleHoldReason).toBe(
        "Can't settle yet: 1 thread working, 1 waiting on you",
      );

      // Idle Home group: Beta Idle (even with a PR landed today) + loose idle thread
      expect(homeProjects.idle.map((s) => s.project.id)).toEqual([PROJ_B]);
      expect(looseBuckets.idle.map((t) => t.id)).toEqual(["thr_loose_idle"]);

      const beta = homeProjects.idle[0]!;
      expect(beta.repoSummary).toBe("1 repo · Linux Worker");
      expect(beta.landedTodayCount).toBe(1);
      expect(beta.isActive).toBe(false);
      expect(beta.settleHoldReason).toBeNull();
      expect(beta.latestActivityAt).toBe("2026-01-10T13:30:00.000Z");

      // Settled Home group: Gamma Archived + loose settled thread
      expect(homeProjects.settled.map((s) => s.project.id)).toEqual([PROJ_C]);
      expect(looseBuckets.settled.map((t) => t.id)).toEqual(["thr_loose_settled"]);
      expect(homeProjects.settled[0]?.repoSummary).toBe("No repos linked");

      // Search filters across settled projects as well
      const searchArchived = partitionHomeProjects(
        state,
        threads,
        "gamma",
        "recent",
        nowMs,
        t3Projects,
      );
      expect(searchArchived.active).toEqual([]);
      expect(searchArchived.idle).toEqual([]);
      expect(searchArchived.settled.map((s) => s.project.id)).toEqual([PROJ_C]);
    });

    it("falls back to plain repo count when linked environment is missing or removed", () => {
      const state = makeState({
        environments: new Map([
          [ENV_WORKER, makeFleetEnv(ENV_WORKER, "Old Box", { role: "worker", status: "removed" })],
        ]),
        projects: new Map([[PROJ_A, makeProject({ id: PROJ_A, name: "Fallback Project" })]]),
        members: [
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_MASTER,
            t3ProjectId: REPO_A,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_WORKER,
            t3ProjectId: REPO_B,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
        ],
      });

      const { idle } = partitionHomeProjects(state, [], "", "recent");
      expect(idle).toHaveLength(1);
      expect(idle[0]?.repoSummary).toBe("2 repos");
    });

    it("respects sortBy ('recent' vs 'created') inside idle projects", () => {
      const nowMs = Date.parse("2026-01-10T15:00:00.000Z");
      const state = makeState({
        projects: new Map([
          [
            PROJ_A,
            makeProject({
              id: PROJ_A,
              name: "Older Created Recent Land",
              createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
            }),
          ],
          [
            PROJ_B,
            makeProject({
              id: PROJ_B,
              name: "Newer Created Quiet",
              createdAt: "2026-01-09T00:00:00.000Z" as IsoDateTime,
            }),
          ],
        ]),
        members: [
          {
            echoProjectId: PROJ_A,
            environmentId: ENV_MASTER,
            t3ProjectId: REPO_A,
            addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
          },
        ],
        effects: new Map([
          [
            "eff_recent" as EffectId,
            makeMergePrEffect({
              id: "eff_recent" as EffectId,
              environmentId: ENV_MASTER,
              projectId: REPO_A,
              finishedAt: "2026-01-10T14:00:00.000Z" as IsoDateTime,
            }),
          ],
        ]),
      });

      const byRecent = partitionHomeProjects(state, [], "", "recent", nowMs);
      expect(byRecent.idle.map((s) => s.project.id)).toEqual([PROJ_A, PROJ_B]);

      const byCreated = partitionHomeProjects(state, [], "", "created", nowMs);
      expect(byCreated.idle.map((s) => s.project.id)).toEqual([PROJ_B, PROJ_A]);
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
      expect(describeEchoRouteContext("/settings/widgets", state)).toEqual({
        kind: "widget",
        label: "Widgets",
      });
      expect(describeEchoRouteContext("/settings/widgets/", state)).toEqual({
        kind: "widget",
        label: "Widgets",
      });
      expect(describeEchoRouteContext("/settings/widgets/pull_requests", state)).toEqual({
        kind: "widget",
        label: "Pull requests",
      });

      const customWidget: WidgetRecord = {
        id: "wid_custom" as WidgetId,
        slug: "fip-radio" as WidgetSlug,
        kind: "custom",
        origin: "local",
        status: "ok",
        manifest: {
          schemaVersion: 1,
          id: "fip-radio" as WidgetSlug,
          title: "FIP Radio",
          icon: "radio",
          sizes: ["l"],
          defaultSize: "l",
          refreshSeconds: 60,
          capabilities: {},
        },
        manifestDigest: "m",
        codeDigest: "c",
        gitCommitSha: null,
        updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
      const stateWithCustom = makeState({
        widgets: new Map([[customWidget.id, customWidget]]),
      });
      expect(describeEchoRouteContext("/settings/widgets/fip-radio", stateWithCustom)).toEqual({
        kind: "widget",
        label: "FIP Radio",
      });
    });
  });
});
