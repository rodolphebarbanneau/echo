import { emptyEchoState, type EchoClientState } from "@echo/client-runtime/sync";
import type {
  Action,
  ActionId,
  EchoProject,
  EchoProjectId,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ProjectId,
  ProjectMember,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
} from "@echo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SidebarT3Project, SidebarThreadShell } from "../sidebar/EchoSidebar.logic";
import {
  ORBIT_LAYOUT_STORAGE_KEY,
  readPersistedOrbitLayout,
  useOrbitLayoutStore,
} from "../stores/orbitLayoutStore";
import {
  buildClusterHeadline,
  buildGoalHeadline,
  buildLooseHeadline,
  buildMergedRingSegments,
  buildOrbitWorldModel,
  buildProjectHeadline,
  truncateActionLabel,
} from "./orbitSelectors";
import {
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitCheckModel,
  type OrbitCluster,
} from "./orbitTypes";

const ENV_MASTER = "env_master" as EnvironmentId;
const PROJ_A = "proj_alpha" as EchoProjectId;
const PROJ_B = "proj_beta" as EchoProjectId;
const PROJ_IDLE = "proj_idle" as EchoProjectId;
const PROJ_ARCHIVED = "proj_archived" as EchoProjectId;
const REPO_A = "t3_repo_a" as ProjectId;
const REPO_B = "t3_repo_b" as ProjectId;
const REPO_LOOSE = "t3_repo_loose" as ProjectId;
const REPO_ARCHIVED = "t3_repo_archived" as ProjectId;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeProject(
  id: EchoProjectId,
  name: string,
  overrides: Partial<EchoProject> = {},
): EchoProject {
  return {
    id,
    name,
    color: "#3d7bff",
    status: "active",
    orchestratorThreadId: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    ...overrides,
  };
}

function makeThread(
  id: string,
  overrides: Partial<SidebarThreadShell> = {},
): SidebarThreadShell {
  return {
    environmentId: ENV_MASTER,
    id,
    projectId: REPO_LOOSE,
    title: `Thread ${id}`,
    branch: "main",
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

function makeAction(
  id: string,
  overrides: Partial<Action> = {},
): Action {
  return {
    id: id as ActionId,
    echoProjectId: null,
    checkId: null,
    environmentId: ENV_MASTER,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `dedupe:${id}`,
    kind: "approval",
    rank: 1,
    ask: `Ask for ${id}`,
    summary: `Summary for ${id}`,
    options: [{ id: "opt_1", label: "Approve", recommended: true }],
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
    createdAt: "2026-01-03T00:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

function makeGoal(id: string, echoProjectId: EchoProjectId, title: string): Goal {
  return {
    id: id as GoalId,
    echoProjectId,
    title,
    dueAt: null,
    closeMode: "all_checks",
    status: "active",
    loopEnabled: false,
    loopSchedule: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    achievedAt: null,
  };
}

function makeCheck(
  id: string,
  goalId: GoalId,
  position: number,
  overrides: Partial<GoalCheck> = {},
): GoalCheck {
  return {
    id: id as GoalCheckId,
    goalId,
    text: `Check ${position + 1}`,
    position,
    status: "active",
    decider: "echo",
    verifierKind: "none",
    verifierConfig: { kind: "none" },
    verifierApprovalDigest: null,
    expectedProof: null,
    met: false,
    heldOpen: false,
    proofKind: null,
    proofText: null,
    proofBy: null,
    proofAt: null,
    lastVerifiedAt: null,
    ...overrides,
  };
}

function makeBaseState(): EchoClientState {
  const base = emptyEchoState();
  const masterEnv: FleetEnvironment = {
    environmentId: ENV_MASTER,
    name: "Studio Mac",
    role: "master",
    endpointUrl: "http://127.0.0.1:3773",
    sessionSecretRef: "local",
    scopes: [],
    status: "connected",
    t3Version: "1.0.0",
    capabilities: [],
    versionWarning: null,
    lastSeenAt: "2026-01-05T00:00:00.000Z" as IsoDateTime,
  };
  return {
    ...base,
    environments: new Map([[ENV_MASTER, masterEnv]]),
  };
}

describe("buildMergedRingSegments", () => {
  it("sorts by SEG_RANK and merges only consecutive ok checks", () => {
    const mk = (id: string, tone: OrbitCheckModel["tone"]): OrbitCheckModel => ({
      id: id as GoalCheckId,
      check: makeCheck(id, "g1" as GoalId, 0, { met: tone === "ok" }),
      goalId: "g1" as GoalId,
      text: id,
      activity:
        tone === "ok"
          ? "met"
          : tone === "run"
            ? "working"
            : tone === "you"
              ? "waiting_you"
              : tone === "bad"
                ? "stopped"
                : "open",
      tone,
      met: tone === "ok",
      proofText: null,
      proofBy: null,
      actionId: null,
      linkedThreadIds: [],
    });

    const checks: ReadonlyArray<OrbitCheckModel> = [
      mk("c_wait1", "wait"),
      mk("c_ok1", "ok"),
      mk("c_bad", "bad"),
      mk("c_ok2", "ok"),
      mk("c_run1", "run"),
      mk("c_run2", "run"),
      mk("c_you", "you"),
      mk("c_ok3", "ok"),
    ];

    const segs = buildMergedRingSegments(checks);
    expect(segs).toEqual([
      {
        tone: "ok",
        startIndex: 0,
        count: 3,
        total: 8,
        checkIds: ["c_ok1", "c_ok2", "c_ok3"],
      },
      { tone: "run", startIndex: 3, count: 1, total: 8, checkIds: ["c_run1"] },
      { tone: "run", startIndex: 4, count: 1, total: 8, checkIds: ["c_run2"] },
      { tone: "you", startIndex: 5, count: 1, total: 8, checkIds: ["c_you"] },
      { tone: "bad", startIndex: 6, count: 1, total: 8, checkIds: ["c_bad"] },
      { tone: "wait", startIndex: 7, count: 1, total: 8, checkIds: ["c_wait1"] },
    ]);
    expect(buildMergedRingSegments([])).toEqual([]);
  });
});

describe("buildOrbitWorldModel", () => {
  const t3Projects: ReadonlyArray<SidebarT3Project> = [
    { environmentId: ENV_MASTER, id: REPO_A, title: "alpha-repo", workspaceRoot: "/alpha" },
    { environmentId: ENV_MASTER, id: REPO_B, title: "beta-repo", workspaceRoot: "/beta" },
    { environmentId: ENV_MASTER, id: REPO_LOOSE, title: "scratch", workspaceRoot: "/scratch" },
  ];

  it("handles empty home with master environment name", () => {
    const state = makeBaseState();
    const world = buildOrbitWorldModel(state, [], t3Projects, []);
    expect(world.isEmptyHome).toBe(true);
    expect(world.masterEnvName).toBe("Studio Mac");
    expect(world.headline).toBe("Echo is ready on Studio Mac.");
    expect(world.looseProject).toBeNull();
    expect(world.headlineLinks).toEqual([]);
  });

  it("classifies active vs idle projects, sorts actions by urgency, and filters clusters", () => {
    const base = makeBaseState();
    const gA = makeGoal("goal_a", PROJ_A, "Ship v1");
    const chkA1 = makeCheck("chk_a1", gA.id, 0, { met: true });
    const chkA2 = makeCheck("chk_a2", gA.id, 1);
    const linkA: ThreadLink = {
      id: "lnk_1" as ThreadLinkId,
      checkId: chkA2.id,
      environmentId: ENV_MASTER,
      threadId: "thr_a_work" as ThreadId,
      role: "works_for",
      status: "linked",
      createdBy: "echo",
      createdAt: "2026-01-02T00:00:00.000Z" as IsoDateTime,
    };

    const actReview = makeAction("act_rev", { echoProjectId: PROJ_A, kind: "review", rank: 1 });
    const actFailed = makeAction("act_fail", { echoProjectId: PROJ_B, kind: "failed", rank: 5 });
    const actApproval = makeAction("act_app", {
      echoProjectId: PROJ_A,
      kind: "approval",
      rank: 2,
      checkId: chkA2.id,
    });
    const actInput = makeAction("act_in", { echoProjectId: PROJ_B, kind: "input", rank: 1 });

    const members: ReadonlyArray<ProjectMember> = [
      {
        echoProjectId: PROJ_A,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_A,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
      {
        echoProjectId: PROJ_B,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_B,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
      {
        echoProjectId: PROJ_ARCHIVED,
        environmentId: ENV_MASTER,
        t3ProjectId: REPO_ARCHIVED,
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
    ];

    const state: EchoClientState = {
      ...base,
      homeOrchestratorThreadId: "thr_orch_home" as ThreadId,
      projects: new Map([
        [PROJ_A, makeProject(PROJ_A, "Alpha Engine")],
        [PROJ_B, makeProject(PROJ_B, "Beta")],
        [PROJ_IDLE, makeProject(PROJ_IDLE, "Quiet Archive")],
        [PROJ_ARCHIVED, makeProject(PROJ_ARCHIVED, "Archived", { status: "archived" })],
      ]),
      members,
      goals: new Map([[gA.id, gA]]),
      checks: new Map([
        [chkA1.id, chkA1],
        [chkA2.id, chkA2],
      ]),
      links: new Map([[linkA.id, linkA]]),
      actions: new Map([
        [actReview.id, actReview],
        [actFailed.id, actFailed],
        [actApproval.id, actApproval],
        [actInput.id, actInput],
      ]),
    };

    const threads: ReadonlyArray<SidebarThreadShell> = [
      // Orchestrator thread must be excluded
      makeThread("thr_orch_home", { projectId: REPO_LOOSE, runtime: { status: "running", lastError: null } }),
      // Active working thread in PROJ_A
      makeThread("thr_a_work", { projectId: REPO_A, runtime: { status: "running", lastError: null } }),
      // Archived project thread must NOT leak into __loose__
      makeThread("thr_arch", { projectId: REPO_ARCHIVED, runtime: { status: "running", lastError: null } }),
    ];

    const clusters: ReadonlyArray<OrbitCluster> = [
      { id: "g-good", name: "Core", projects: [PROJ_A, PROJ_B] },
      // Only 1 active Echo project (PROJ_IDLE is idle) -> must dissolve in derived world!
      { id: "g-dissolve", name: "Mixed", projects: [PROJ_A, PROJ_IDLE] },
    ];

    const world = buildOrbitWorldModel(state, threads, t3Projects, clusters);

    expect(world.activeProjects.map((p) => p.id)).toEqual([PROJ_A, PROJ_B]);
    expect(world.idleProjects.map((p) => p.id)).toEqual([PROJ_IDLE]);
    expect(world.looseProject).toBeNull();
    expect(world.clusters.map((c) => c.id)).toEqual(["g-good"]);

    // Actions sorted by urgency: failed < approval < input < review
    expect(world.openActions.map((a) => a.id)).toEqual([
      "act_fail",
      "act_app",
      "act_in",
      "act_rev",
    ]);
    // Headline links capped at 3
    expect(world.headlineLinks).toHaveLength(3);
    expect(world.headlineLinks[0]!.actionId).toBe("act_fail");
    expect(world.headline).toBe("Four things wait on you.");
    expect(world.headlineSub).toBe("1 thread working");

    const alpha = world.projectsById.get(PROJ_A)!;
    expect(alpha.initials).toBe("AE");
    expect(alpha.goals).toHaveLength(1);
    expect(alpha.goals[0]!.metCount).toBe(1);
    expect(alpha.goals[0]!.totalCount).toBe(2);
    expect(alpha.goals[0]!.openActionCount).toBe(1);

    // Headlines & consistent status copy
    expect(alpha.statusLine).toBe("2 waiting · 1 working");
    expect(buildProjectHeadline(alpha)).toContain("Two things wait on you");
    expect(buildGoalHeadline(alpha.goals[0]!)).toBe("One thing waits on you.");
    expect(buildGoalHeadline(alpha.goals[0]!)).not.toContain("Ship v1");
    expect(buildClusterHeadline(world.clusters[0]!, [alpha, world.projectsById.get(PROJ_B)!])).toContain(
      "Core",
    );
    expect(buildLooseHeadline(null)).toBe("No loose threads.");
  });

  it("filters internal Echo .echo/orchestrator/widget-builder threads from 'No project' loose node", () => {
    const base = makeBaseState();
    const internalRepoDotEcho = "t3_internal_echo" as ProjectId;
    const internalRepoWidget = "t3_internal_widget" as ProjectId;
    const projectsWithInternal: ReadonlyArray<SidebarT3Project> = [
      ...t3Projects,
      {
        environmentId: ENV_MASTER,
        id: internalRepoDotEcho,
        title: "Echo Home Orchestrator",
        workspaceRoot: "/Users/dev/.echo/orchestrators/home",
      },
      {
        environmentId: ENV_MASTER,
        id: internalRepoWidget,
        title: "Widget · Sprint Health",
        workspaceRoot: "/Users/dev/.echo/widget-builders/w1",
      },
    ];
    const threads: ReadonlyArray<SidebarThreadShell> = [
      makeThread("thr_internal_1", {
        projectId: internalRepoDotEcho,
        runtime: { status: "idle", lastError: null },
      }),
      makeThread("thr_internal_2", {
        projectId: internalRepoWidget,
        runtime: { status: "running", lastError: null },
      }),
    ];

    const world = buildOrbitWorldModel(base, threads, projectsWithInternal, []);
    expect(world.looseProject).toBeNull();
    expect(world.idleProjects).toHaveLength(0);
    expect(world.activeProjects).toHaveLength(0);
  });

  it("truncates headline action labels on word boundaries and weaves nearest due date into Home headline", () => {
    expect(truncateActionLabel("Fix Redis connection timeout in prod", 20)).toBe("Fix Redis…");
    expect(truncateActionLabel("Publish @loftline/viewer-core v2", 22)).toBe("Publish…");
    expect(truncateActionLabel("Approve deploy to staging now", 18)).toBe("Approve deploy to…");
    expect(truncateActionLabel("Short ask", 28)).toBe("Short ask");

    const base = makeBaseState();
    const nowMs = Date.parse("2026-05-10T12:00:00.000Z");
    const goalDueTomorrow: Goal = {
      ...makeGoal("goal_due", PROJ_A, "Release v2"),
      dueAt: "2026-05-11T18:00:00.000Z" as IsoDateTime,
    };
    const chkDue = makeCheck("chk_due", goalDueTomorrow.id, 0);
    const act1 = makeAction("act_due_1", {
      echoProjectId: PROJ_A,
      checkId: chkDue.id,
      ask: "Approve Redis connection pool expansion for cluster",
    });
    const act2 = makeAction("act_due_2", {
      echoProjectId: PROJ_A,
      ask: "Review @loftline/viewer-core dependency update",
    });
    const state: EchoClientState = {
      ...base,
      projects: new Map([[PROJ_A, makeProject(PROJ_A, "Alpha")]]),
      goals: new Map([[goalDueTomorrow.id, goalDueTomorrow]]),
      checks: new Map([[chkDue.id, chkDue]]),
      actions: new Map([
        [act1.id, act1],
        [act2.id, act2],
      ]),
    };

    const world = buildOrbitWorldModel(state, [], t3Projects, [], nowMs);
    expect(world.headline).toBe("Two things wait on you, one due tomorrow.");
    expect(world.headlineLinks[0]!.label).toBe("Approve Redis connection…");
    expect(world.headlineLinks[1]!.label).toBe("Review…");
  });

  it("handles the synthetic 'No project' (__loose__) lifecycle: omitted, idle, and active", () => {
    const base = makeBaseState();

    // 1. Omitted when all loose threads are settled
    const settledOnly = buildOrbitWorldModel(
      base,
      [makeThread("t_settled", { settledAt: "2026-01-03T00:00:00.000Z" })],
      t3Projects,
      [],
    );
    expect(settledOnly.looseProject).toBeNull();

    // 2. Idle when only quiet open loose threads exist
    const idleLoose = buildOrbitWorldModel(
      base,
      [makeThread("t_quiet", { runtime: { status: "idle", lastError: null } })],
      t3Projects,
      [],
    );
    expect(idleLoose.looseProject).not.toBeNull();
    expect(idleLoose.looseProject!.id).toBe(ORBIT_LOOSE_PROJECT_ID);
    expect(idleLoose.looseProject!.isIdle).toBe(true);
    expect(idleLoose.looseProject!.isActive).toBe(false);
    expect(idleLoose.idleProjects.some((p) => p.id === ORBIT_LOOSE_PROJECT_ID)).toBe(true);
    expect(buildLooseHeadline(idleLoose.looseProject)).toBe("1 thread with no project.");

    // 3. Active when a loose thread is working
    const activeByThread = buildOrbitWorldModel(
      base,
      [makeThread("t_run", { runtime: { status: "running", lastError: null } })],
      t3Projects,
      [],
    );
    expect(activeByThread.looseProject!.isActive).toBe(true);
    expect(activeByThread.activeProjects.some((p) => p.id === ORBIT_LOOSE_PROJECT_ID)).toBe(true);

    // 4. Active when a project-less open action exists (even with zero threads)
    const actLoose = makeAction("act_loose", { echoProjectId: null, kind: "input" });
    const activeByAction = buildOrbitWorldModel(
      { ...base, actions: new Map([[actLoose.id, actLoose]]) },
      [],
      t3Projects,
      [],
    );
    expect(activeByAction.looseProject!.isActive).toBe(true);
    expect(activeByAction.looseProject!.openActions).toHaveLength(1);
    expect(buildLooseHeadline(activeByAction.looseProject)).toBe(
      "One thing waits on you with no project.",
    );
  });

  it("includes snoozedActions and pastActions per project without cluttering Home headlineSub", () => {
    const base = makeBaseState();
    const openAct = makeAction("act_open", { echoProjectId: PROJ_A, status: "open" });
    const snoozedAct = makeAction("act_snz", {
      echoProjectId: PROJ_A,
      status: "snoozed",
      snoozedUntil: "2026-06-01T09:00:00.000Z" as IsoDateTime,
    });
    const pastAct = makeAction("act_past", {
      echoProjectId: PROJ_A,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-05-09T12:00:00.000Z" as IsoDateTime,
    });

    const state: EchoClientState = {
      ...base,
      projects: new Map([[PROJ_A, makeProject(PROJ_A, "Alpha")]]),
      actions: new Map([
        [openAct.id, openAct],
        [snoozedAct.id, snoozedAct],
        [pastAct.id, pastAct],
      ]),
    };

    const world = buildOrbitWorldModel(state, [], t3Projects, []);
    expect(world.totalSnoozedActions).toBe(1);
    expect(world.snoozedActions.map((a) => a.id)).toEqual(["act_snz"]);
    expect(world.pastActions.map((a) => a.id)).toEqual(["act_past"]);
    expect(world.headlineSub).toBeNull();

    const alpha = world.projectsById.get(PROJ_A)!;
    expect(alpha.snoozedActions.map((a) => a.id)).toEqual(["act_snz"]);
    expect(alpha.pastActions.map((a) => a.id)).toEqual(["act_past"]);
  });
});

describe("orbitLayoutStore", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage });
    useOrbitLayoutStore.getState().resetAll();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      vi.unstubAllGlobals();
    } else {
      vi.stubGlobal("window", originalWindow);
    }
  });

  it("persists layoutMode, places, order, and cluster mutations to localStorage", () => {
    const store = useOrbitLayoutStore.getState();

    store.setLayoutMode("needs");
    store.setPlace("home", PROJ_A, { x: 22.126, y: -11.444, t: 500 });
    store.setOrder("home", [PROJ_A, PROJ_B]);

    const raw = window.localStorage.getItem(ORBIT_LAYOUT_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const hydrated = readPersistedOrbitLayout();
    expect(hydrated.layoutMode).toBe("needs");
    expect(hydrated.placesByScope.home?.[PROJ_A]).toEqual({ x: 22.13, y: -11.44, t: 500 });
    expect(hydrated.orderByScope.home).toEqual([PROJ_A, PROJ_B]);

    store.clearPlaces("home");
    expect(useOrbitLayoutStore.getState().placesByScope.home).toBeUndefined();
    expect(useOrbitLayoutStore.getState().orderByScope.home).toBeUndefined();
  });

  it("creates, edits, forbids __loose__, and auto-dissolves clusters when < 2 remain", () => {
    const store = useOrbitLayoutStore.getState();

    // Never allows __loose__ inside a cluster
    const invalid = store.createCluster([
      PROJ_A,
      ORBIT_LOOSE_PROJECT_ID as unknown as EchoProjectId,
    ]);
    expect(invalid).toBeNull();
    expect(useOrbitLayoutStore.getState().clusters).toHaveLength(0);

    // Valid cluster creation
    const c1 = store.createCluster([PROJ_A, PROJ_B], { at: { x: -29.5, y: 4 } });
    expect(c1).not.toBeNull();
    expect(c1!.name).toBe("Group 1");
    expect(c1!.projects).toEqual([PROJ_A, PROJ_B]);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[c1!.id]?.x).toBe(-29.5);

    // Blocking add of __loose__
    store.addProjectToCluster(c1!.id, ORBIT_LOOSE_PROJECT_ID as unknown as EchoProjectId);
    expect(useOrbitLayoutStore.getState().clusters[0]!.projects).toEqual([PROJ_A, PROJ_B]);

    // Adding third project & renaming & moving
    const PROJ_C = "proj_gamma" as EchoProjectId;
    store.addProjectToCluster(c1!.id, PROJ_C, 1);
    expect(useOrbitLayoutStore.getState().clusters[0]!.projects).toEqual([PROJ_A, PROJ_C, PROJ_B]);

    store.renameCluster(c1!.id, "Apps");
    expect(useOrbitLayoutStore.getState().clusters[0]!.name).toBe("Apps");

    store.moveCluster(c1!.id, { x: -38, y: -6 });
    expect(useOrbitLayoutStore.getState().clusters[0]!.at).toEqual({ x: -38, y: -6 });
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[c1!.id]?.x).toBe(-38);

    // Removing one leaves 2 -> cluster survives, dropped project gets dropPlace
    store.removeProjectFromCluster(c1!.id, PROJ_C, "home", { x: 48, y: 12 });
    expect(useOrbitLayoutStore.getState().clusters).toHaveLength(1);
    expect(useOrbitLayoutStore.getState().clusters[0]!.projects).toEqual([PROJ_A, PROJ_B]);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[PROJ_C]?.x).toBe(48);

    // Removing another leaves 1 -> cluster auto-dissolves & ALWAYS overwrites survivor's old pre-cluster place
    store.setPlace("home", PROJ_A, { x: 11, y: 11, t: 50 }); // stale pre-cluster place
    store.removeProjectFromCluster(c1!.id, PROJ_B, "home", { x: 22, y: 18 });
    expect(useOrbitLayoutStore.getState().clusters).toHaveLength(0);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[c1!.id]).toBeUndefined();
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[PROJ_A]?.x).toBe(-38);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[PROJ_B]?.x).toBe(22);

    // Prune clusters safely preserves clusters when validProjectIds is empty, and prunes when populated
    const c2 = store.createCluster([PROJ_A, PROJ_B], { name: "Work", at: { x: 29.5, y: 5 } });
    expect(c2).not.toBeNull();
    store.pruneClusters([]);
    expect(useOrbitLayoutStore.getState().clusters).toHaveLength(1);
    store.pruneClusters([PROJ_A]);
    expect(useOrbitLayoutStore.getState().clusters).toHaveLength(0);
  });

  it("snapshots untouched places with t=0, bumps cluster priority on join, and resets cluster.at on clearPlaces", () => {
    const store = useOrbitLayoutStore.getState();
    store.setPlace("home", PROJ_A, { x: 22, y: 4, t: 999 });

    // snapshotPlaces saves untouched entries with t=0 without overwriting existing saved places
    store.snapshotPlaces("home", [
      { id: PROJ_A, world: { x: -50, y: -50 } },
      { id: PROJ_B, world: { x: -29.5, y: 6.234 } },
    ]);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[PROJ_A]).toEqual({
      x: 22,
      y: 4,
      t: 999,
    });
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[PROJ_B]).toEqual({
      x: -29.5,
      y: 6.23,
      t: 0,
    });

    // addProjectToCluster bumps placesByScope.home[clusterId].t for settlement priority
    const PROJ_C = "proj_gamma" as EchoProjectId;
    const c = store.createCluster([PROJ_A, PROJ_B], { at: { x: -38, y: 2 } })!;
    store.setPlace("home", c.id, { x: -38, y: 2, t: 100 });
    store.addProjectToCluster(c.id, PROJ_C);
    expect(useOrbitLayoutStore.getState().placesByScope.home?.[c.id]?.t).toBeGreaterThan(100);

    // clearPlaces("home") clears both placesByScope.home AND cluster.at / cluster.t
    store.clearPlaces("home");
    expect(useOrbitLayoutStore.getState().placesByScope.home).toBeUndefined();
    const resetCluster = useOrbitLayoutStore.getState().clusters.find((x) => x.id === c.id)!;
    expect(resetCluster.at).toBeUndefined();
    expect(resetCluster.t).toBeUndefined();
  });
});
