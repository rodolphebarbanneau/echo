import { resolveGoalWindowStart, selectSpaceTabs } from "./spacePresentation";
import { emptyEchoState, threadAssignmentKey, type EchoClientState } from "@echo/client/sync";
import type {
  Action,
  ActionId,
  Space,
  SpaceId,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ProjectId,
  SpaceProject,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
} from "@echo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SidebarT3Project, SidebarThreadShell } from "../sidebar/scope";
import {
  orbitLayoutStorageKey,
  readPersistedOrbitLayout,
  createOrbitLayoutStore,
} from "../stores/orbitLayoutStore";
import {
  buildClusterHeadline,
  buildGoalHeadline,
  buildLooseHeadline,
  buildMergedRingSegments,
  buildOrbitWorldModel,
  buildSpaceHeadline,
  truncateActionLabel,
} from "./orbitSelectors";
import { ORBIT_LOOSE_SPACE_ID, type OrbitCheckModel, type OrbitCluster } from "./orbitTypes";
import { sidebarOutlineKey } from "../stores/spaceGroups";

const ENV_MASTER = "env_master" as EnvironmentId;
const SPACE_A = "proj_alpha" as SpaceId;
const SPACE_B = "proj_beta" as SpaceId;
const SPACE_QUIET = "space_quiet" as SpaceId;
const SPACE_ARCHIVED = "proj_archived" as SpaceId;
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

function makeSpace(id: SpaceId, name: string, overrides: Partial<Space> = {}): Space {
  return {
    id,
    name,
    color: "#3d7bff",
    status: "active",
    orchestratorThreadId: null,
    description: "",
    icon: null,
    pinned: false,
    position: 0,
    updatedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    ...overrides,
  };
}

function makeThread(id: string, overrides: Partial<SidebarThreadShell> = {}): SidebarThreadShell {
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

function makeAction(id: string, overrides: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    spaceId: null,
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

function makeGoal(id: string, spaceId: SpaceId, title: string): Goal {
  return {
    id: id as GoalId,
    spaceId,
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
    lastCommandResult: null,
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

  it("handles empty root with master environment name", () => {
    const state = makeBaseState();
    const world = buildOrbitWorldModel(state, [], t3Projects, []);
    expect(world.isEmptyRoot).toBe(true);
    expect(world.hostName).toBe("Studio Mac");
    expect(world.headline).toBe("Echo is ready on Studio Mac.");
    expect(world.looseSpace).toBeNull();
    expect(world.headlineLinks).toEqual([]);
  });

  it("includes quiet Spaces, respects archived membership, sorts actions and resolves overlapping clusters", () => {
    const base = makeBaseState();
    const gA = makeGoal("goal_a", SPACE_A, "Ship v1");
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

    const actReview = makeAction("act_rev", { spaceId: SPACE_A, kind: "review", rank: 1 });
    const actFailed = makeAction("act_fail", { spaceId: SPACE_B, kind: "failed", rank: 5 });
    const actApproval = makeAction("act_app", {
      spaceId: SPACE_A,
      kind: "approval",
      rank: 2,
      checkId: chkA2.id,
    });
    const actInput = makeAction("act_in", { spaceId: SPACE_B, kind: "input", rank: 1 });

    const members: ReadonlyArray<SpaceProject> = [
      {
        spaceId: SPACE_A,
        project: { environmentId: ENV_MASTER, projectId: REPO_A },
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
      {
        spaceId: SPACE_B,
        project: { environmentId: ENV_MASTER, projectId: REPO_B },
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
      {
        spaceId: SPACE_ARCHIVED,
        project: { environmentId: ENV_MASTER, projectId: REPO_ARCHIVED },
        addedAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      },
    ];

    const state: EchoClientState = {
      ...base,
      rootOrchestratorThreadId: "thr_orch_root" as ThreadId,
      spaces: new Map([
        [SPACE_A, makeSpace(SPACE_A, "Alpha Engine")],
        [SPACE_B, makeSpace(SPACE_B, "Beta")],
        [SPACE_QUIET, makeSpace(SPACE_QUIET, "Quiet Archive")],
        [SPACE_ARCHIVED, makeSpace(SPACE_ARCHIVED, "Archived", { status: "archived" })],
      ]),
      members,
      threadAssignments: new Map(
        [
          ["thr_a_work", SPACE_A],
          ["thr_arch", SPACE_ARCHIVED],
        ].map(([id, space]) => [
          threadAssignmentKey(ENV_MASTER, id!),
          {
            environmentId: ENV_MASTER,
            threadId: id as ThreadId,
            spaceId: space as SpaceId,
            source: "bind",
            revision: 1,
          },
        ]),
      ),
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
      makeThread("thr_orch_root", {
        projectId: REPO_LOOSE,
        runtime: { status: "running", lastError: null },
      }),
      // Active working thread in SPACE_A
      makeThread("thr_a_work", {
        projectId: REPO_A,
        runtime: { status: "running", lastError: null },
      }),
      // Archived space thread must NOT leak into __loose__
      makeThread("thr_arch", {
        projectId: REPO_ARCHIVED,
        runtime: { status: "running", lastError: null },
      }),
    ];

    const clusters: ReadonlyArray<OrbitCluster> = [
      { id: "g-good", name: "Core", spaces: [SPACE_A, SPACE_B] },
      // A stale duplicate must never draw a Space twice.
      { id: "g-dissolve", name: "Mixed", spaces: [SPACE_A, SPACE_QUIET] },
    ];

    const world = buildOrbitWorldModel(state, threads, t3Projects, clusters);

    expect(new Set(world.spaces.map((s) => s.id))).toEqual(
      new Set([SPACE_A, SPACE_B, SPACE_QUIET]),
    );
    const quietWorld = buildOrbitWorldModel(
      { ...state, actions: new Map() },
      [],
      t3Projects,
      clusters,
    );
    expect(quietWorld.clusters).toEqual([clusters[0], { ...clusters[1], spaces: [SPACE_QUIET] }]);
    expect(quietWorld.spaces).toHaveLength(3);
    expect(world.looseSpace).toBeNull();
    expect(world.clusters.map((c) => c.id)).toEqual(["g-good", "g-dissolve"]);

    // The same rank, age and ID order as the global sidebar.
    expect(world.openActions.map((a) => a.id)).toEqual([
      "act_in",
      "act_rev",
      "act_app",
      "act_fail",
    ]);
    // Headline links capped at 3
    expect(world.headlineLinks).toHaveLength(3);
    expect(world.headlineLinks[0]!.actionId).toBe("act_in");
    expect(world.headline).toBe("Four things wait on you.");
    expect(world.headlineSub).toBe("1 thread working");

    const alpha = world.spacesById.get(SPACE_A)!;
    expect(alpha.initials).toBe("AE");
    expect(alpha.goals).toHaveLength(1);
    expect(alpha.goals[0]!.metCount).toBe(1);
    expect(alpha.goals[0]!.totalCount).toBe(2);
    expect(alpha.goals[0]!.openActionCount).toBe(1);

    // Headlines & consistent status copy
    expect(alpha.statusLine).toBe("2 waiting · 1 working");
    expect(buildSpaceHeadline(alpha)).toContain("Two things wait on you");
    expect(buildGoalHeadline(alpha.goals[0]!)).toBe("One thing waits on you.");
    expect(buildGoalHeadline(alpha.goals[0]!)).not.toContain("Ship v1");
    expect(
      buildClusterHeadline(world.clusters[0]!, [alpha, world.spacesById.get(SPACE_B)!]),
    ).toContain("Core");
    expect(buildLooseHeadline(null)).toBe("Root");
  });

  it("keeps internal Echo threads out of the Root folder", () => {
    const base = makeBaseState();
    const internalRepoDotEcho = "t3_internal_echo" as ProjectId;
    const internalRepoWidget = "t3_internal_widget" as ProjectId;
    const projectsWithInternal: ReadonlyArray<SidebarT3Project> = [
      ...t3Projects,
      {
        environmentId: ENV_MASTER,
        id: internalRepoDotEcho,
        title: "Echo Orchestrator",
        workspaceRoot: "/Users/dev/.echo/orchestrators/root",
      },
      {
        environmentId: ENV_MASTER,
        id: internalRepoWidget,
        title: "Echo Widget - Sprint Health",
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
    expect(world.looseSpace).toBeNull();
    expect(world.spaces).toHaveLength(0);
  });

  it("truncates headline action labels on word boundaries and weaves nearest due date into Root headline", () => {
    expect(truncateActionLabel("Fix Redis connection timeout in prod", 20)).toBe("Fix Redis…");
    expect(truncateActionLabel("Publish @loftline/viewer-core v2", 22)).toBe("Publish…");
    expect(truncateActionLabel("Approve deploy to staging now", 18)).toBe("Approve deploy to…");
    expect(truncateActionLabel("Short ask", 28)).toBe("Short ask");

    const base = makeBaseState();
    const nowMs = Date.parse("2026-05-10T12:00:00.000Z");
    const goalDueTomorrow: Goal = {
      ...makeGoal("goal_due", SPACE_A, "Release v2"),
      dueAt: "2026-05-11T18:00:00.000Z" as IsoDateTime,
    };
    const chkDue = makeCheck("chk_due", goalDueTomorrow.id, 0);
    const act1 = makeAction("act_due_1", {
      spaceId: SPACE_A,
      checkId: chkDue.id,
      ask: "Approve Redis connection pool expansion for cluster",
    });
    const act2 = makeAction("act_due_2", {
      spaceId: SPACE_A,
      ask: "Review @loftline/viewer-core dependency update",
    });
    const state: EchoClientState = {
      ...base,
      spaces: new Map([[SPACE_A, makeSpace(SPACE_A, "Alpha")]]),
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

  it("shows Root for unassigned work and preserves the saved layout key", () => {
    const base = makeBaseState();

    // 1. Omitted when all loose threads are settled
    const settledOnly = buildOrbitWorldModel(
      base,
      [makeThread("t_settled", { settledAt: "2026-01-03T00:00:00.000Z" })],
      t3Projects,
      [],
    );
    expect(settledOnly.looseSpace).toBeNull();

    // 2. Present when only quiet open loose threads exist
    const quietLoose = buildOrbitWorldModel(
      base,
      [makeThread("t_quiet", { runtime: { status: "idle", lastError: null } })],
      t3Projects,
      [],
    );
    expect(quietLoose.looseSpace).toMatchObject({
      id: "__loose__",
      isLoose: true,
      name: "Root",
      initials: "RO",
    });
    expect(quietLoose.spaces.map((s) => s.id)).toEqual([ORBIT_LOOSE_SPACE_ID]);
    expect(buildLooseHeadline(quietLoose.looseSpace)).toBe("1 thread at Root.");

    const mixed = buildOrbitWorldModel(
      base,
      [
        makeThread("t_quiet", { runtime: { status: "idle", lastError: null } }),
        makeThread("t_settled", { settledAt: "2026-01-03T00:00:00.000Z" }),
      ],
      t3Projects,
      [],
    );
    expect(mixed.looseSpace?.activeThreads).toHaveLength(1);
    expect(buildLooseHeadline(mixed.looseSpace)).toBe("2 threads at Root.");

    // 3. Active when a loose thread is working
    const activeByThread = buildOrbitWorldModel(
      base,
      [makeThread("t_run", { runtime: { status: "running", lastError: null } })],
      t3Projects,
      [],
    );
    expect(activeByThread.looseSpace!.workingCount).toBe(1);
    expect(buildLooseHeadline(activeByThread.looseSpace)).toBe("1 thread is working at Root.");

    // 4. Active when a space-less open action exists (even with zero threads)
    const actLoose = makeAction("act_loose", { spaceId: null, kind: "input" });
    const activeByAction = buildOrbitWorldModel(
      { ...base, actions: new Map([[actLoose.id, actLoose]]) },
      [],
      t3Projects,
      [],
    );
    expect(activeByAction.looseSpace!.openActions).toHaveLength(1);
    expect(activeByAction.headlineLinks[0]?.spaceName).toBe("Root");
    expect(buildLooseHeadline(activeByAction.looseSpace)).toBe("One thing waits on you at Root.");
  });

  it("includes snoozedActions and pastActions per space without cluttering Root headlineSub", () => {
    const base = makeBaseState();
    const openAct = makeAction("act_open", { spaceId: SPACE_A, status: "open" });
    const snoozedAct = makeAction("act_snz", {
      spaceId: SPACE_A,
      status: "snoozed",
      snoozedUntil: "2026-06-01T09:00:00.000Z" as IsoDateTime,
    });
    const pastAct = makeAction("act_past", {
      spaceId: SPACE_A,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-05-09T12:00:00.000Z" as IsoDateTime,
    });

    const state: EchoClientState = {
      ...base,
      spaces: new Map([[SPACE_A, makeSpace(SPACE_A, "Alpha")]]),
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

    const alpha = world.spacesById.get(SPACE_A)!;
    expect(alpha.snoozedActions.map((a) => a.id)).toEqual(["act_snz"]);
    expect(alpha.pastActions.map((a) => a.id)).toEqual(["act_past"]);
  });
});

describe("Orbit Space navigation", () => {
  it("keeps decisions accessible without counting snoozed actions as open", () => {
    const action = makeAction("later", { spaceId: SPACE_A, status: "snoozed" });
    const world = buildOrbitWorldModel(
      {
        ...makeBaseState(),
        spaces: new Map([[SPACE_A, makeSpace(SPACE_A, "Alpha")]]),
        actions: new Map([[action.id, action]]),
      },
      [],
      [],
      [],
    );
    const space = world.spacesById.get(SPACE_A)!;
    expect(selectSpaceTabs(space, "threads")).toEqual({
      hasAnySpaceActions: true,
      visibleTabs: [
        { id: "actions", label: "Actions", count: 0 },
        { id: "goals", label: "Goals", count: 0 },
      ],
      effectiveSpaceTab: "actions",
    });
    expect(selectSpaceTabs({ ...space, snoozedActions: [] }, "actions").effectiveSpaceTab).toBe(
      "goals",
    );
  });

  it("reveals a focused goal with the smallest shift, clamping after removals", () => {
    const goals = Array.from({ length: 12 }, (_, i) => ({ id: String(i) as GoalId }));
    expect(resolveGoalWindowStart(goals, 0, goals[10]!.id)).toEqual({
      maxWindowStart: 4,
      effectiveGoalWindowStart: 3,
    });
    expect(resolveGoalWindowStart(goals, 4, goals[2]!.id).effectiveGoalWindowStart).toBe(2);
    expect(
      resolveGoalWindowStart(goals.slice(0, 5), 4, goals[11]!.id).effectiveGoalWindowStart,
    ).toBe(0);
  });
});

describe("orbitLayoutStore", () => {
  const originalWindow = globalThis.window;
  let layoutStore: ReturnType<typeof createOrbitLayoutStore>;

  beforeEach(() => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage });
    layoutStore = createOrbitLayoutStore(ENV_MASTER);
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      vi.unstubAllGlobals();
    } else {
      vi.stubGlobal("window", originalWindow);
    }
  });

  it("keeps both migration sources if storage silently discards a layout", () => {
    const storage = window.localStorage;
    const source = JSON.stringify({ layoutMode: "order", clusters: [] });
    const scope = JSON.stringify([ENV_MASTER, null, "spaces"]);
    const outline = JSON.stringify({ [scope]: [SPACE_A] });
    storage.setItem("echo_orbit_layout_v1", source);
    storage.setItem(sidebarOutlineKey, outline);
    storage.setItem = () => {};
    const migrated = readPersistedOrbitLayout(orbitLayoutStorageKey(ENV_MASTER));
    expect(migrated.layoutMode).toBe("order");
    expect(migrated.spaceOutline).toEqual([SPACE_A]);
    expect(storage.getItem("echo_orbit_layout_v1")).toBe(source);
    expect(storage.getItem(sidebarOutlineKey)).toBe(outline);
  });

  it("migrates manual layouts once, retaining a user cluster named Idle and removing synthetic entries", () => {
    const storage = window.localStorage;
    storage.removeItem(orbitLayoutStorageKey(ENV_MASTER));
    const SPACE_C = "space_gamma" as SpaceId;
    const position = { x: 32, y: 1, t: 17 };
    storage.setItem(
      "echo_orbit_layout_v1",
      JSON.stringify({
        layoutMode: "order",
        placesByScope: {
          home: { "g-idle": position, "g-user": position },
          "cluster:g-idle": {},
          "cluster:g-user": { [SPACE_A]: position },
        },
        orderByScope: { home: ["g-idle", "g-user", SPACE_C], "cluster:g-idle": [SPACE_C] },
        clusters: [{ id: "g-user", name: "Idle", projects: [SPACE_A, SPACE_B] }],
      }),
    );
    const migrated = readPersistedOrbitLayout(orbitLayoutStorageKey(ENV_MASTER));
    expect(migrated.spaceOutline).toEqual([
      { id: "group:g-user", name: "Idle", children: [SPACE_A, SPACE_B], collapsed: false },
    ]);
    expect(migrated.orderByScope).toEqual({ root: ["g-user", SPACE_C] });
    expect(migrated.placesByScope).toEqual({
      root: { "g-user": position },
      "cluster:g-user": { [SPACE_A]: position },
    });
    expect(migrated.layoutMode).toBe("order");
    expect(readPersistedOrbitLayout(orbitLayoutStorageKey(ENV_MASTER))).toEqual(migrated);
    expect(storage.getItem("echo_orbit_layout_v1")).toBeNull();
  });

  it("moves only the selected Master's scope keys and keeps existing root edits", () => {
    const storage = window.localStorage;
    const key = orbitLayoutStorageKey(ENV_MASTER);
    const other = orbitLayoutStorageKey("another");
    const position = { x: 32, y: 1, t: 17 };
    const saved = JSON.stringify({
      placesByScope: { home: { home: position }, "cluster:home": { [SPACE_A]: position } },
      orderByScope: { home: [SPACE_A], root: [SPACE_B] },
      clusters: [{ id: "home", name: "Home", spaces: [SPACE_A, SPACE_B] }],
    });
    storage.setItem(key, saved);
    storage.setItem(other, saved);
    const layout = readPersistedOrbitLayout(key);
    expect(layout.orderByScope).toEqual({ root: [SPACE_B] });
    expect(layout.placesByScope).toEqual({
      root: { home: position },
      "cluster:home": { [SPACE_A]: position },
    });
    expect(layout.spaceOutline).toEqual([
      { id: "group:home", name: "Home", children: [SPACE_A, SPACE_B], collapsed: false },
    ]);
    expect(JSON.parse(storage.getItem(key)!)).toEqual(layout);
    expect(storage.getItem(other)).toBe(saved);
  });

  it("keeps an unrelated Master from claiming or pruning another layout", () => {
    window.localStorage.setItem(
      "echo_orbit_layout_v1",
      JSON.stringify({
        clusters: [{ id: "g-team", name: "Team", projects: [SPACE_A, SPACE_B] }],
      }),
    );
    const second = createOrbitLayoutStore("another", new Set([SPACE_QUIET]));
    expect(second.getState().clusters).toEqual([]);
    second.getState().setLayoutMode("needs");
    const first = createOrbitLayoutStore(ENV_MASTER, new Set([SPACE_A, SPACE_B]));
    expect(first.getState().clusters[0]?.spaces).toEqual([SPACE_A, SPACE_B]);
    expect(first.getState().layoutMode).toBe("");
    second.getState().pruneClusters(new Set([SPACE_QUIET]));
    expect(createOrbitLayoutStore(ENV_MASTER).getState().clusters).toHaveLength(1);
    expect(createOrbitLayoutStore("another").getState().layoutMode).toBe("needs");
  });

  it("adopts an Orbit-only manual order at the root and inside each group", () => {
    window.localStorage.setItem(
      orbitLayoutStorageKey(ENV_MASTER),
      JSON.stringify({
        clusters: [{ id: "g-team", name: "Team", spaces: [SPACE_A, SPACE_B] }],
        orderByScope: { root: [SPACE_QUIET, "g-team"], "cluster:g-team": [SPACE_B, SPACE_A] },
      }),
    );
    const ids = new Set([SPACE_A, SPACE_B, SPACE_QUIET]);
    const first = createOrbitLayoutStore(ENV_MASTER, ids);
    first.getState().pruneClusters(ids);
    expect(first.getState().spaceOutline).toEqual([
      SPACE_QUIET,
      { id: "group:g-team", name: "Team", children: [SPACE_B, SPACE_A], collapsed: false },
    ]);
    expect(createOrbitLayoutStore(ENV_MASTER, ids).getState().spaceOutline).toEqual(
      first.getState().spaceOutline,
    );
  });

  it("migrates only this Master's groups once and keeps shared ids, anchors and collapse", () => {
    const storage = window.localStorage;
    const key = orbitLayoutStorageKey(ENV_MASTER);
    const scope = JSON.stringify([ENV_MASTER, null, "spaces"]);
    const other = JSON.stringify(["other", null, "spaces"]);
    const actions = JSON.stringify([ENV_MASTER, null, "actions"]);
    const group = {
      id: "group:sidebar",
      name: "Team",
      children: [SPACE_A, SPACE_B],
      collapsed: true,
    };
    storage.setItem(
      sidebarOutlineKey,
      JSON.stringify({ [scope]: [group, SPACE_QUIET], [other]: [group], [actions]: ["action"] }),
    );
    storage.setItem(
      key,
      JSON.stringify({
        clusters: [
          { id: "g-user", name: "Old", spaces: [SPACE_B, SPACE_A], at: { x: 12, y: 14 }, t: 7 },
          { id: "g-second", name: "Other", spaces: [SPACE_QUIET, SPACE_A] },
        ],
      }),
    );
    const first = createOrbitLayoutStore(ENV_MASTER);
    expect(first.getState().spaceOutline).toEqual([
      { ...group, id: "group:g-user" },
      { id: "group:g-second", name: "Other", children: [SPACE_QUIET], collapsed: false },
    ]);
    expect(first.getState().clusters[0]).toMatchObject({
      name: "Team",
      id: "g-user",
      at: { x: 12, y: 14 },
    });
    expect(JSON.parse(storage.getItem(sidebarOutlineKey)!)).toEqual({
      [other]: [group],
      [actions]: ["action"],
    });
    expect(JSON.parse(storage.getItem(key)!)).not.toHaveProperty("clusters");
    first.getState().setSpaceOutline([]);
    expect(createOrbitLayoutStore(ENV_MASTER).getState().spaceOutline).toEqual([]);
  });

  it("round trips subgroups and sibling order without changing a different Master or losing positions", () => {
    const store = layoutStore.getState();
    const ids = new Set([SPACE_A, SPACE_B, SPACE_QUIET]);
    store.pruneClusters(ids);
    store.setSpaceOutline([
      { id: "group:work", name: "Work", collapsed: true, children: [SPACE_A, SPACE_B] },
      SPACE_QUIET,
    ]);
    store.moveCluster("work", { x: 10, y: 15 });
    const subgroup = store.createCluster([SPACE_A], { name: "Apps", scope: "cluster:work" })!;
    expect(subgroup.parentId).toBe("work");
    store.renameCluster(subgroup.id, "Release");
    store.addSpaceToCluster(subgroup.id, SPACE_QUIET);
    store.setOrder("cluster:work", [SPACE_B, subgroup.id]);
    const next = createOrbitLayoutStore(ENV_MASTER, ids);
    expect(next.getState().spaceOutline).toEqual([
      {
        id: "group:work",
        name: "Work",
        collapsed: true,
        children: [
          SPACE_B,
          {
            id: "group:" + subgroup.id,
            name: "Release",
            collapsed: false,
            children: [SPACE_A, SPACE_QUIET],
          },
        ],
      },
    ]);
    expect(next.getState().clusters[0]).toMatchObject({
      id: "work",
      spaces: [SPACE_B, SPACE_A, SPACE_QUIET],
      at: { x: 10, y: 15 },
    });
    expect(createOrbitLayoutStore("other").getState().clusters).toEqual([]);
    next.getState().removeSpaceFromCluster(subgroup.id, SPACE_A);
    expect(next.getState().clusters[1]?.spaces).toEqual([SPACE_QUIET]);
    next.getState().dissolveCluster(subgroup.id);
    store.reload();
    expect(layoutStore.getState().clusters).toHaveLength(1);
    expect(layoutStore.getState().clusters[0]?.spaces).toEqual([SPACE_B, SPACE_QUIET, SPACE_A]);
  });

  it("persists layoutMode, places, order, and cluster mutations to localStorage", () => {
    const store = layoutStore.getState();

    store.setLayoutMode("needs");
    store.setPlace("root", SPACE_A, { x: 22.126, y: -11.444, t: 500 });
    store.setOrder("root", [SPACE_A, SPACE_B]);

    const raw = window.localStorage.getItem(orbitLayoutStorageKey(ENV_MASTER));
    expect(raw).not.toBeNull();
    const hydrated = readPersistedOrbitLayout(orbitLayoutStorageKey(ENV_MASTER));
    expect(hydrated.layoutMode).toBe("needs");
    expect(hydrated.placesByScope.root?.[SPACE_A]).toEqual({ x: 22.13, y: -11.44, t: 500 });
    expect(hydrated.orderByScope.root).toEqual([SPACE_A, SPACE_B]);

    store.clearPlaces("root");
    expect(layoutStore.getState().placesByScope.root).toBeUndefined();
    expect(layoutStore.getState().orderByScope.root).toBeUndefined();
  });

  it("anchors Orbit drops to visible neighbors across archived Spaces and subgroups", () => {
    const store = layoutStore.getState();
    const ids = new Set([SPACE_ARCHIVED, SPACE_A, SPACE_B, SPACE_QUIET]);
    store.pruneClusters(ids);
    const group = store.createCluster([SPACE_ARCHIVED, SPACE_A, SPACE_B])!;
    store.addSpaceToCluster(group.id, SPACE_QUIET, SPACE_B);
    expect(layoutStore.getState().clusters[0]?.spaces).toEqual([
      SPACE_ARCHIVED,
      SPACE_A,
      SPACE_QUIET,
      SPACE_B,
    ]);

    const nested = store.createCluster([SPACE_B], { scope: "cluster:" + group.id })!;
    store.addSpaceToCluster(group.id, SPACE_A, SPACE_B);
    const saved = createOrbitLayoutStore(ENV_MASTER, ids).getState();
    expect(saved.orderByScope["cluster:" + group.id]).toEqual([
      SPACE_ARCHIVED,
      SPACE_QUIET,
      SPACE_A,
      nested.id,
    ]);
    expect(saved.clusters[1]?.spaces).toEqual([SPACE_B]);
  });

  it("keeps single-member groups until the last Space leaves, excluding __loose__", () => {
    const store = layoutStore.getState();

    // Never allows __loose__ inside a cluster
    const invalid = store.createCluster([SPACE_A, ORBIT_LOOSE_SPACE_ID as unknown as SpaceId]);
    expect(invalid).toBeNull();
    expect(layoutStore.getState().clusters).toHaveLength(0);

    // Valid cluster creation
    const c1 = store.createCluster([SPACE_A, SPACE_B], { at: { x: -29.5, y: 4 } });
    expect(c1).not.toBeNull();
    expect(c1!.name).toBe("Group 1");
    expect(c1!.spaces).toEqual([SPACE_A, SPACE_B]);
    expect(layoutStore.getState().placesByScope.root?.[c1!.id]?.x).toBe(-29.5);

    // Blocking add of __loose__
    store.addSpaceToCluster(c1!.id, ORBIT_LOOSE_SPACE_ID as unknown as SpaceId);
    expect(layoutStore.getState().clusters[0]!.spaces).toEqual([SPACE_A, SPACE_B]);

    // Adding third space & renaming & moving
    const SPACE_C = "proj_gamma" as SpaceId;
    store.addSpaceToCluster(c1!.id, SPACE_C, SPACE_B);
    expect(layoutStore.getState().clusters[0]!.spaces).toEqual([SPACE_A, SPACE_C, SPACE_B]);

    store.renameCluster(c1!.id, "Apps");
    expect(layoutStore.getState().clusters[0]!.name).toBe("Apps");

    store.moveCluster(c1!.id, { x: -38, y: -6 });
    expect(layoutStore.getState().clusters[0]!.at).toEqual({ x: -38, y: -6 });
    expect(layoutStore.getState().placesByScope.root?.[c1!.id]?.x).toBe(-38);

    // Removing one leaves 2 -> cluster survives, dropped space gets dropPlace
    store.removeSpaceFromCluster(c1!.id, SPACE_C, "root", { x: 48, y: 12 });
    expect(layoutStore.getState().clusters).toHaveLength(1);
    expect(layoutStore.getState().clusters[0]!.spaces).toEqual([SPACE_A, SPACE_B]);
    expect(layoutStore.getState().placesByScope.root?.[SPACE_C]?.x).toBe(48);

    // The remaining Space keeps its named group, position and deep link.
    store.setPlace("root", SPACE_A, { x: 11, y: 11, t: 50 });
    store.removeSpaceFromCluster(c1!.id, SPACE_B, "root", { x: 22, y: 18 });
    expect(layoutStore.getState().clusters[0]?.spaces).toEqual([SPACE_A]);
    expect(layoutStore.getState().placesByScope.root?.[c1!.id]?.x).toBe(-38);
    store.removeSpaceFromCluster(c1!.id, SPACE_A);
    expect(layoutStore.getState().clusters).toHaveLength(0);
    expect(layoutStore.getState().placesByScope.root?.[c1!.id]).toBeUndefined();
    expect(layoutStore.getState().placesByScope.root?.[SPACE_A]?.x).toBe(11);
    expect(layoutStore.getState().placesByScope.root?.[SPACE_B]?.x).toBe(22);

    // Prune clusters safely preserves clusters when validSpaceIds is empty, and prunes when populated
    const c2 = store.createCluster([SPACE_A, SPACE_B], { name: "Work", at: { x: 29.5, y: 5 } });
    expect(c2).not.toBeNull();
    store.pruneClusters([]);
    expect(layoutStore.getState().clusters).toHaveLength(1);
    store.pruneClusters([SPACE_A]);
    expect(layoutStore.getState().clusters[0]?.spaces).toEqual([SPACE_A]);
    store.pruneClusters([SPACE_C]);
    expect(layoutStore.getState().clusters).toHaveLength(0);
  });

  it("snapshots untouched places with t=0, bumps cluster priority on join, and resets cluster.at on clearPlaces", () => {
    const store = layoutStore.getState();
    store.setPlace("root", SPACE_A, { x: 22, y: 4, t: 999 });

    // snapshotPlaces saves untouched entries with t=0 without overwriting existing saved places
    store.snapshotPlaces("root", [
      { id: SPACE_A, world: { x: -50, y: -50 } },
      { id: SPACE_B, world: { x: -29.5, y: 6.234 } },
    ]);
    expect(layoutStore.getState().placesByScope.root?.[SPACE_A]).toEqual({
      x: 22,
      y: 4,
      t: 999,
    });
    expect(layoutStore.getState().placesByScope.root?.[SPACE_B]).toEqual({
      x: -29.5,
      y: 6.23,
      t: 0,
    });

    // addSpaceToCluster bumps placesByScope.root[clusterId].t for settlement priority
    const SPACE_C = "proj_gamma" as SpaceId;
    const c = store.createCluster([SPACE_A, SPACE_B], { at: { x: -38, y: 2 } })!;
    store.setPlace("root", c.id, { x: -38, y: 2, t: 100 });
    store.addSpaceToCluster(c.id, SPACE_C);
    expect(layoutStore.getState().placesByScope.root?.[c.id]?.t).toBeGreaterThan(100);

    // clearPlaces("root") clears both placesByScope.root AND cluster.at / cluster.t
    store.clearPlaces("root");
    expect(layoutStore.getState().placesByScope.root).toBeUndefined();
    const resetCluster = layoutStore.getState().clusters.find((x) => x.id === c.id)!;
    expect(resetCluster.at).toBeUndefined();
    expect(resetCluster.t).toBeUndefined();
  });
});
