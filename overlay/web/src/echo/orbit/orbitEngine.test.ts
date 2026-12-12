import type {
  Action,
  ActionId,
  EchoProject,
  EchoProjectId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  OB_HUES,
  ORBIT_TONE_COLORS,
  ORBIT_TONE_INK_VARS,
  SEG_RANK,
  actionKindToTone,
  checkActivityToRingTone,
  obVivid,
  resolveOrbitProjectColor,
} from "./orbitColors";
import {
  CLUSTER_PAGE_SIZE,
  OB_BACK,
  OB_BEADS,
  OB_BIG,
  OB_DIM,
  OB_GRID,
  OB_SLOTS,
  ORBITS,
  SPRING,
  buildClusterArcSegments,
  buildRingSegmentArcs,
  computeActionCornerGeometry,
  computeActionFanPlacements,
  computeHomeCenter,
  computeHomeGoalRings,
  computeOrbitLayout,
  computeOrbitMetrics,
  computeProjectDiscSize,
  computeProjectViewGeometry,
  describeArcPath,
  evaluateCarryDrop,
  findNearestPlacedMember,
  findSpatialNeighbor,
  obAt,
  obPx,
  obRide,
  obSnap,
  stepSpring,
} from "./orbitEngine";
import { buildMergedRingSegments } from "./orbitSelectors";
import {
  ORBIT_IDLE_UNIT_ID,
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitGoalModel,
  type OrbitPlace,
  type OrbitPlacedUnit,
  type OrbitProjectModel,
  type OrbitProjectNodeId,
  type OrbitRect,
  type OrbitWorldModel,
} from "./orbitTypes";

function makeAction(
  id: string,
  projectNodeId: OrbitProjectNodeId,
  overrides: Partial<OrbitActionModel> = {},
): OrbitActionModel {
  const kind = overrides.kind ?? "approval";
  const rawAction: Action = {
    id: id as ActionId,
    echoProjectId: projectNodeId === ORBIT_LOOSE_PROJECT_ID ? null : (projectNodeId as EchoProjectId),
    checkId: overrides.checkId ?? null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `dedupe:${id}`,
    kind,
    rank: 1,
    ask: overrides.ask ?? `Action ${id}`,
    summary: overrides.summary ?? "Summary",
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
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
  };
  return {
    id: id as ActionId,
    action: rawAction,
    echoProjectId: rawAction.echoProjectId,
    projectNodeId,
    checkId: overrides.checkId ?? null,
    goalId: overrides.goalId ?? null,
    kind,
    tone: actionKindToTone(kind),
    ask: rawAction.ask,
    summary: rawAction.summary,
    urgency: overrides.urgency ?? 1001,
    recommendedOptionId: null,
    environmentId: null,
    threadId: null,
    createdAt: rawAction.createdAt,
  };
}

function makeGoal(
  id: string,
  projectId: EchoProjectId,
  checkTones: ReadonlyArray<OrbitCheckModel["tone"]>,
  status: Goal["status"] = "active",
): OrbitGoalModel {
  const rawGoal: Goal = {
    id: id as GoalId,
    echoProjectId: projectId,
    title: `Goal ${id}`,
    dueAt: null,
    closeMode: "all_checks",
    status,
    loopEnabled: false,
    loopSchedule: null,
    createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
    achievedAt: null,
  };
  const checks: Array<OrbitCheckModel> = checkTones.map((tone, idx) => {
    const activity =
      tone === "ok"
        ? "met"
        : tone === "run"
          ? "working"
          : tone === "you"
            ? "waiting_you"
            : tone === "bad"
              ? "stopped"
              : "open";
    const rawCheck: GoalCheck = {
      id: `${id}_chk_${idx}` as GoalCheckId,
      goalId: rawGoal.id,
      text: `Check ${idx + 1}`,
      position: idx,
      status: "active",
      decider: "echo",
      verifierKind: "none",
      verifierConfig: { kind: "none" },
      verifierApprovalDigest: null,
      expectedProof: null,
      met: tone === "ok",
      heldOpen: false,
      proofKind: null,
      proofText: null,
      proofBy: null,
      proofAt: null,
      lastVerifiedAt: null,
    };
    return {
      id: rawCheck.id,
      check: rawCheck,
      goalId: rawGoal.id,
      text: rawCheck.text,
      activity,
      tone,
      met: rawCheck.met,
      proofText: null,
      proofBy: null,
      actionId: null,
      linkedThreadIds: [],
    };
  });
  return {
    id: rawGoal.id,
    goal: rawGoal,
    echoProjectId: projectId,
    title: rawGoal.title,
    status,
    dueAt: null,
    loopEnabled: false,
    loopSchedule: null,
    checks,
    segments: buildMergedRingSegments(checks),
    metCount: checks.filter((c) => c.met).length,
    totalCount: checks.length,
    openActionCount: 0,
    hasWorking: checks.some((c) => c.activity === "working"),
    hasWaiting: checks.some((c) => c.activity === "waiting_you"),
    hasFailed: checks.some((c) => c.activity === "stopped"),
  };
}

function makeProjectNode(
  id: OrbitProjectNodeId,
  name: string,
  options: {
    readonly actions?: ReadonlyArray<OrbitActionModel>;
    readonly goals?: ReadonlyArray<OrbitGoalModel>;
    readonly workingCount?: number;
    readonly isIdle?: boolean;
  } = {},
): OrbitProjectModel {
  const isLoose = id === ORBIT_LOOSE_PROJECT_ID;
  const openActions = options.actions ?? [];
  const goals = options.goals ?? [];
  const workingCount = options.workingCount ?? 0;
  const isIdle = options.isIdle ?? (openActions.length === 0 && workingCount === 0);
  const echoProject: EchoProject | null = isLoose
    ? null
    : {
        id: id as EchoProjectId,
        name,
        color: "#3d7bff",
        status: "active",
        orchestratorThreadId: null,
        createdAt: "2026-01-01T00:00:00.000Z" as IsoDateTime,
      };
  return {
    id,
    isLoose,
    echoProject,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    color: isLoose ? "#71717a" : "#3d7bff",
    vividColor: isLoose ? "#71717a" : obVivid("#3d7bff"),
    statusLine:
      openActions.length > 0
        ? `${openActions.length} waiting`
        : workingCount > 0
          ? `${workingCount} working`
          : isIdle
            ? "Idle"
            : "Nothing waiting",
    openActions,
    snoozedActions: [],
    pastActions: [],
    goals,
    activeThreads: [],
    allThreads: [],
    workingCount,
    failedCount: 0,
    waitingCount: 0,
    idleThreadCount: 0,
    isActive: !isIdle,
    isIdle,
    minUrgency: openActions.length > 0 ? Math.min(...openActions.map((a) => a.urgency)) : Infinity,
    latestActivityAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeWorld(
  projects: ReadonlyArray<OrbitProjectModel>,
  clusters: ReadonlyArray<OrbitCluster> = [],
): OrbitWorldModel {
  const projectsById = new Map<OrbitProjectNodeId, OrbitProjectModel>(
    projects.map((p) => [p.id, p]),
  );
  const activeProjects = projects.filter((p) => p.isActive);
  const idleProjects = projects.filter((p) => p.isIdle);
  const openActions = projects.flatMap((p) => p.openActions);
  const looseProject = projects.find((p) => p.isLoose) ?? null;
  return {
    projects,
    projectsById,
    activeProjects,
    idleProjects,
    looseProject,
    clusters,
    openActions,
    snoozedActions: [],
    pastActions: [],
    totalWorkingThreads: projects.reduce((acc, p) => acc + p.workingCount, 0),
    totalOpenActions: openActions.length,
    totalSnoozedActions: 0,
    isEmptyHome: projects.length === 0,
    masterEnvName: "MacBook",
    headline: "Test headline",
    headlineSub: null,
    headlineLinks: [],
  };
}

function rectsOverlap(a: OrbitRect, b: OrbitRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function assertZeroUnitFootprintOverlaps(units: ReadonlyArray<OrbitPlacedUnit>): void {
  for (let i = 0; i < units.length; i += 1) {
    for (let j = i + 1; j < units.length; j += 1) {
      const a = units[i]!;
      const b = units[j]!;
      const feetA = a.feet ?? [a.box];
      const feetB = b.feet ?? [b.box];
      for (const fa of feetA) {
        for (const fb of feetB) {
          expect(
            rectsOverlap(fa, fb),
            `Expected no per-feet overlap between ${a.id} and ${b.id}`,
          ).toBe(false);
        }
      }
    }
  }
}

function isOnGrid(r: number): boolean {
  return OB_GRID.some((v) => Math.abs(v - r) < 0.05);
}

describe("orbitColors", () => {
  it("provides 12 vivid hues, exact SEG_RANK, tone mappers, and OKLab obVivid", () => {
    expect(OB_HUES).toHaveLength(12);
    expect(SEG_RANK).toEqual({ ok: 0, run: 1, you: 2, bad: 3, wait: 4 });
    expect(actionKindToTone("approval")).toBe("ask");
    expect(actionKindToTone("failed")).toBe("bad");
    expect(actionKindToTone("review")).toBe("ok");
    expect(actionKindToTone("input")).toBe("wait");
    expect(checkActivityToRingTone("met")).toBe("ok");
    expect(checkActivityToRingTone("working")).toBe("run");
    expect(checkActivityToRingTone("waiting_you")).toBe("you");
    expect(checkActivityToRingTone("stopped")).toBe("bad");
    expect(checkActivityToRingTone("open")).toBe("wait");
    expect(checkActivityToRingTone("finished_unproven")).toBe("wait");
    expect(ORBIT_TONE_COLORS).toEqual({
      ask: "#ffb000",
      you: "#ffb000",
      bad: "#ff4322",
      ok: "#10d67a",
      run: "currentColor",
      wait: "#3d7bff",
    });
    expect(ORBIT_TONE_INK_VARS).toEqual({
      ask: "var(--ob-amber-ink)",
      you: "var(--ob-amber-ink)",
      bad: "var(--ob-red-ink)",
      ok: "var(--ob-green-ink)",
      wait: "var(--ob-blue-ink)",
      run: "var(--ob-fg)",
    });

    // Grey stays grey
    expect(obVivid("#808080")).toBe("#808080");
    expect(obVivid("#a1a1a1")).toBe("#a1a1a1");

    // Muted color gets boosted to valid vivid 6-digit hex with higher channel spread
    const muted = "#3b4c6b";
    const vivid = obVivid(muted);
    expect(vivid).toMatch(/^#[0-9a-f]{6}$/);
    expect(vivid).not.toBe(muted);
    // Caching returns exact same string
    expect(obVivid(muted)).toBe(vivid);

    // Grey project gets deterministic vivid OB_HUES color; loose stays neutral
    const greyProjColor = resolveOrbitProjectColor("proj_grey", "Grey", "#9ca3af", false);
    expect(greyProjColor).not.toBe("#9ca3af");
    expect(resolveOrbitProjectColor(ORBIT_LOOSE_PROJECT_ID, "No project", "#71717a", true)).toBe(
      "#71717a",
    );
  });
});

describe("orbitEngine coordinates & grid", () => {
  it("round-trips obPx and obAt in both landscape and portrait (turn) orientations", () => {
    const landscape = computeOrbitMetrics(1440, 900);
    expect(landscape.turn).toBe(false);
    expect(landscape.small).toBe(false);
    const frameL = { c: computeHomeCenter(landscape), z: 1.12 };
    const worldPt = { x: -29.5, y: 14.2 };
    const pxL = obPx(worldPt, frameL, landscape);
    const backL = obAt(pxL, frameL, landscape);
    expect(backL.x).toBeCloseTo(worldPt.x, 5);
    expect(backL.y).toBeCloseTo(worldPt.y, 5);

    const portrait = computeOrbitMetrics(390, 844);
    expect(portrait.turn).toBe(true);
    expect(portrait.small).toBe(true);
    const frameP = { c: computeHomeCenter(portrait), z: 1 };
    const pxP = obPx(worldPt, frameP, portrait);
    // Left on wide page (x < 0) sits above center on portrait (screenY < c[1])
    expect(pxP[1]).toBeLessThan(frameP.c[1]);
    // Right on wide page (x > 0) sits below center on portrait (screenY > c[1])
    expect(obPx({ x: 22, y: 0 }, frameP, portrait)[1]).toBeGreaterThan(frameP.c[1]);
    const backP = obAt(pxP, frameP, portrait);
    expect(backP.x).toBeCloseTo(worldPt.x, 5);
    expect(backP.y).toBeCloseTo(worldPt.y, 5);
  });

  it("snaps radii and world points cleanly to OB_GRID via obRide and obSnap", () => {
    expect(obRide(0)).toBe(11);
    expect(obRide(15.2)).toBe(15.5);
    expect(obRide(12, 15.5)).toBe(15.5);
    expect(obRide(150)).toBe(107);

    const snapped = obSnap({ x: 20, y: 20 });
    expect(isOnGrid(Math.hypot(snapped.x, snapped.y))).toBe(true);
    expect(Math.atan2(snapped.y, snapped.x)).toBeCloseTo(Math.PI / 4, 5);

    const originSnap = obSnap({ x: 0, y: 0 }, 15.5);
    expect(originSnap).toEqual({ x: 15.5, y: 0 });
  });
});

describe("orbitEngine layouts & invariants", () => {
  const sampleWorld = (() => {
    const p1 = makeProjectNode("p1" as EchoProjectId, "Loftline", {
      actions: [makeAction("a1", "p1" as EchoProjectId, { urgency: 1001 })],
      goals: [makeGoal("g1", "p1" as EchoProjectId, ["ok", "run", "you"])],
      workingCount: 2,
    });
    const p2 = makeProjectNode("p2" as EchoProjectId, "Banter", {
      actions: [
        makeAction("a2", "p2" as EchoProjectId, { urgency: 1002 }),
        makeAction("a3", "p2" as EchoProjectId, { urgency: 2001, kind: "input" }),
      ],
      goals: [makeGoal("g2", "p2" as EchoProjectId, ["ok", "you", "wait"])],
    });
    const p3 = makeProjectNode("p3" as EchoProjectId, "Accounting", {
      actions: [makeAction("a4", "p3" as EchoProjectId, { urgency: 5, kind: "failed" })],
    });
    const p4 = makeProjectNode("p4" as EchoProjectId, "Trip", {
      workingCount: 1,
    });
    const loose = makeProjectNode(ORBIT_LOOSE_PROJECT_ID, "No project", {
      workingCount: 1,
    });
    const idle1 = makeProjectNode("idle1" as EchoProjectId, "Archive A", { isIdle: true });
    const idle2 = makeProjectNode("idle2" as EchoProjectId, "Archive B", { isIdle: true });
    const cluster: OrbitCluster = {
      id: "g-apps",
      name: "Apps",
      projects: ["p1" as EchoProjectId, "p2" as EchoProjectId],
    };
    return makeWorld([p1, p2, p3, p4, loose, idle1, idle2], [cluster]);
  })();

  it.each([
    ["desktop 1440x900", 1440, 900],
    ["tablet portrait 768x1024", 768, 1024],
    ["phone 390x844", 390, 844],
  ] as const)("has zero AABB overlaps in free, needs, and order layouts on %s", (_label, w, h) => {
    const metrics = computeOrbitMetrics(w, h);
    for (const mode of ["", "needs", "order"] as const) {
      const laid = computeOrbitLayout({
        world: sampleWorld,
        metrics,
        level: "home",
        layoutMode: mode,
        places: {},
        order: [],
        focusedUnitId: null,
        focusedProjectId: null,
      });

      expect(laid.units.length).toBeGreaterThan(0);
      assertZeroUnitFootprintOverlaps(laid.units);
      for (const unit of laid.units) {
        expect(isOnGrid(unit.orbitRadius)).toBe(true);
        expect(unit.free).toBe(true);
      }
      if (mode === "needs" && w === 1440) {
        for (const unit of laid.units) {
          if (unit.kind === "idle") continue;
          expect(ORBITS.some((r) => Math.abs(r - unit.orbitRadius) < 0.05)).toBe(true);
        }
      }
    }
  });

  it("handles cluster 2/3/4/5+ member slots and promotes focused overflow member", () => {
    const metrics = computeOrbitMetrics(1440, 900);

    for (const count of [2, 3, 4, 5, 10]) {
      const members = Array.from({ length: count }, (_, idx) =>
        makeProjectNode(`c_${idx}` as EchoProjectId, `Client ${idx}`, { workingCount: 1 }),
      );
      const cluster: OrbitCluster = {
        id: "g-clients",
        name: "Clients",
        projects: members.map((m) => m.id as EchoProjectId),
      };
      const world = makeWorld(members, [cluster]);
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "home",
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedProjectId: null,
      });

      const unit = laid.units.find((u) => u.id === "g-clients")!;
      expect(unit).toBeDefined();
      if (count <= OB_SLOTS) {
        expect(unit.visibleMembers).toHaveLength(count);
        expect(unit.overflowCount).toBe(0);
        expect(unit.plusScreen).toBeUndefined();
      } else {
        expect(unit.visibleMembers).toHaveLength(OB_SLOTS - 1);
        expect(unit.overflowCount).toBe(count - (OB_SLOTS - 1));
        expect(unit.overflowIds).toHaveLength(count - (OB_SLOTS - 1));
        expect(unit.plusScreen).toBeDefined();
      }
      expect(unit.headScreen).toBeDefined();
      // Every member rides the exact same orbit radius
      for (const m of unit.visibleMembers) {
        expect(Math.hypot(m.world.x, m.world.y)).toBeCloseTo(unit.orbitRadius, 2);
      }
    }

    // Focusing an overflow member promotes it into the 3 visible slots
    const tenMembers = Array.from({ length: 10 }, (_, idx) =>
      makeProjectNode(`m_${idx}` as EchoProjectId, `App ${idx}`, { workingCount: 1 }),
    );
    const bigCluster: OrbitCluster = {
      id: "g-big",
      name: "Big",
      projects: tenMembers.map((m) => m.id as EchoProjectId),
    };
    const bigWorld = makeWorld(tenMembers, [bigCluster]);
    const focused = computeOrbitLayout({
      world: bigWorld,
      metrics,
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "g-big",
      focusedProjectId: "m_8" as EchoProjectId,
    });
    const bigUnit = focused.units.find((u) => u.id === "g-big")!;
    expect(bigUnit.visibleMembers).toHaveLength(3);
    expect(bigUnit.visibleMembers.some((m) => m.projectId === "m_8")).toBe(true);
    expect(bigUnit.overflowCount).toBe(7);
    expect(bigUnit.overflowIds.includes("m_8" as EchoProjectId)).toBe(false);
    expect(bigUnit.visibleMembers.find((m) => m.projectId === "m_8")!.scale).toBe(OB_BIG);
  });

  it("caps idle bead string at OB_BEADS (7) with overflow count", () => {
    const idles = Array.from({ length: 12 }, (_, idx) =>
      makeProjectNode(`i_${idx}` as EchoProjectId, `Idle ${idx}`, { isIdle: true }),
    );
    const world = makeWorld(idles);
    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });
    const idleUnit = laid.units.find((u) => u.id === ORBIT_IDLE_UNIT_ID)!;
    expect(idleUnit.kind).toBe("idle");
    expect(idleUnit.visibleMembers).toHaveLength(OB_BEADS);
    expect(idleUnit.overflowCount).toBe(5);
    expect(idleUnit.plusScreen).toBeDefined();
  });

  it("sidesteps older units without mutating saved places", () => {
    const pA = makeProjectNode("pA" as EchoProjectId, "Alpha", { workingCount: 1 });
    const pB = makeProjectNode("pB" as EchoProjectId, "Beta", { workingCount: 1 });
    const world = makeWorld([pA, pB]);
    const places: Record<string, OrbitPlace> = {
      pA: { x: 29.5, y: 0, t: 1000 },
      pB: { x: 29.5, y: 0, t: 2000 }, // newer placement at identical coordinates
    };
    const snapshot = JSON.stringify(places);

    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "home",
      layoutMode: "",
      places,
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });

    // places object was not mutated
    expect(JSON.stringify(places)).toBe(snapshot);
    assertZeroUnitFootprintOverlaps(laid.units);

    const unitA = laid.units.find((u) => u.id === "pA")!;
    const unitB = laid.units.find((u) => u.id === "pB")!;
    // Newer pB holds the spot; older pA sidesteps
    expect(Math.hypot(unitB.anchorWorld.x - 29.5, unitB.anchorWorld.y)).toBeLessThan(0.2);
    expect(unitA.sidestepped).toBe(true);
    expect(Math.hypot(unitA.anchorWorld.x - 29.5, unitA.anchorWorld.y)).toBeGreaterThan(2);
  });

  it("progresses LOD and collects lost[] when too many projects crowd a tiny viewport", () => {
    const many = Array.from({ length: 28 }, (_, idx) =>
      makeProjectNode(`crowd_${idx}` as EchoProjectId, `Project Number ${idx}`, {
        actions: [makeAction(`ca_${idx}`, `crowd_${idx}` as EchoProjectId)],
      }),
    );
    const world = makeWorld(many);
    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(390, 844),
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });

    expect(laid.lod).toBeGreaterThan(0);
    expect(laid.lost.length).toBeGreaterThan(0);
    expect(laid.units.length + laid.lost.length).toBe(28);
    assertZeroUnitFootprintOverlaps(laid.units);
  });

  it("activates Solo Focus on small screens and Focus Camera on desktop", () => {
    // Small screen -> Solo Focus
    const phoneLaid = computeOrbitLayout({
      world: sampleWorld,
      metrics: computeOrbitMetrics(390, 844),
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "p3",
      focusedProjectId: "p3" as EchoProjectId,
    });
    expect(phoneLaid.solo).toBe(true);
    expect(phoneLaid.focusedProjectId).toBe("p3");
    const phoneP3 = phoneLaid.units.find((u) => u.id === "p3")!;
    expect(phoneP3.focused).toBe(true);
    expect(phoneP3.orbitRadius).toBeGreaterThanOrEqual(13.25);
    expect(phoneP3.orbitRadius).toBeLessThanOrEqual(17.75);
    const phoneOther = phoneLaid.units.find((u) => u.id === "p4")!;
    expect(phoneOther.dim).toBe(0);

    // Desktop -> Focus Camera (non-solo)
    const desktopLaid = computeOrbitLayout({
      world: sampleWorld,
      metrics: computeOrbitMetrics(1440, 900),
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "g-apps",
      focusedProjectId: "p1" as EchoProjectId,
    });
    expect(desktopLaid.solo).toBe(false);
    expect(desktopLaid.frame.z).toBeGreaterThanOrEqual(1);
    const appsUnit = desktopLaid.units.find((u) => u.id === "g-apps")!;
    expect(appsUnit.visibleMembers.find((m) => m.projectId === "p1")!.scale).toBe(OB_BIG);
    expect(appsUnit.visibleMembers.find((m) => m.projectId === "p2")!.dim).toBe(OB_DIM[0]);
    const p3Unit = desktopLaid.units.find((u) => u.id === "p3")!;
    expect(p3Unit.dim).toBe(OB_DIM[1]);
    expect(p3Unit.visibleMembers[0]!.scale).toBe(OB_BACK);
  });

  it("paginates cluster zoom view by 12 projects per page around an open center (>= 15.5u)", () => {
    const members = Array.from({ length: 20 }, (_, idx) =>
      makeProjectNode(`cl_${idx}` as EchoProjectId, `Site ${idx}`, { workingCount: 1 }),
    );
    const cluster: OrbitCluster = {
      id: "g-sites",
      name: "Sites",
      projects: members.map((m) => m.id as EchoProjectId),
    };
    const world = makeWorld(members, [cluster]);
    const metrics = computeOrbitMetrics(1440, 900);

    const page0 = computeOrbitLayout({
      world,
      metrics,
      level: "cluster",
      clusterId: "g-sites",
      clusterPage: 0,
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });
    expect(page0.units.length + page0.lost.length).toBe(CLUSTER_PAGE_SIZE);
    const center = page0.frame.c;
    const pagerKeepout: OrbitRect = {
      left: center[0] - 11 * metrics.u,
      right: center[0] + 11 * metrics.u,
      top: center[1] - 3.6 * metrics.u,
      bottom: center[1] + 8.5 * metrics.u,
    };
    for (const unit of page0.units) {
      expect(unit.orbitRadius).toBeGreaterThanOrEqual(ORBITS[0]);
      for (const foot of unit.feet ?? [unit.box]) {
        expect(rectsOverlap(foot, pagerKeepout)).toBe(false);
      }
    }

    const page1 = computeOrbitLayout({
      world,
      metrics,
      level: "cluster",
      clusterId: "g-sites",
      clusterPage: 1,
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });
    expect(page1.units.length + page1.lost.length).toBe(8);
  });

  it("evaluates carry drop: join-project, join-cluster, loose prohibition, snapback, and order insert", () => {
    const metrics = computeOrbitMetrics(1440, 900);
    const laid = computeOrbitLayout({
      world: sampleWorld,
      metrics,
      level: "home",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });

    const p3Unit = laid.units.find((u) => u.id === "p3")!;
    const p4Unit = laid.units.find((u) => u.id === "p4")!;
    const appsUnit = laid.units.find((u) => u.id === "g-apps")!;

    // Join standalone project p3 by dropping p4 slightly above vs below it
    const p3Screen = p3Unit.visibleMembers[0]!.screen;
    const joinProjAbove = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [p3Screen[0], p3Screen[1] - 4],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(joinProjAbove.joinTarget).toEqual({
      kind: "project",
      projectId: "p3",
      screen: p3Screen,
      insertAfter: false,
    });
    expect(joinProjAbove.willSnapBack).toBe(false);

    const joinProjBelow = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [p3Screen[0], p3Screen[1] + 6],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(joinProjBelow.joinTarget).toEqual({
      kind: "project",
      projectId: "p3",
      screen: p3Screen,
      insertAfter: true,
    });
    expect(joinProjBelow.willSnapBack).toBe(false);

    // Join cluster g-apps by dropping p4 above p1 -> slot opens cleanly outside disc (not overlapping)
    const p1Screen = appsUnit.visibleMembers[0]!.screen;
    const joinCluster = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [p1Screen[0], p1Screen[1] - 4],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(joinCluster.joinTarget?.kind).toBe("cluster");
    if (joinCluster.joinTarget?.kind === "cluster") {
      expect(joinCluster.joinTarget.clusterId).toBe("g-apps");
      const slotDist = Math.hypot(
        joinCluster.joinTarget.slotScreen[0] - p1Screen[0],
        joinCluster.joinTarget.slotScreen[1] - p1Screen[1],
      );
      expect(slotDist).toBeGreaterThan(appsUnit.visibleMembers[0]!.size);
    }

    // Loose project NEVER joins another project or cluster
    const looseDrop = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: ORBIT_LOOSE_PROJECT_ID,
      projectId: ORBIT_LOOSE_PROJECT_ID,
      fromClusterId: null,
      pointerScreen: p3Unit.visibleMembers[0]!.screen,
      startScreen: [100, 100],
      layoutMode: "",
      places: {},
    });
    expect(looseDrop.joinTarget).toBeNull();

    // Needs mode snaps back when dropped on open canvas and keeps orbitRadius = 0
    const needsSnap = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [120, 450],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "needs",
      places: {},
    });
    expect(needsSnap.willSnapBack).toBe(true);
    expect(needsSnap.orbitRadius).toBe(0);
    expect(needsSnap.landWorld).toBeNull();

    // Off-screen free drop snaps back
    const offscreenSnap = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [-2000, -2000],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(offscreenSnap.willSnapBack).toBe(true);
    expect(offscreenSnap.landWorld).toBeNull();

    // Order mode computes orderInsertIndex and keeps orbitRadius = 0
    const orderDrop = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "project",
      unitId: "p4",
      projectId: "p4" as EchoProjectId,
      fromClusterId: null,
      pointerScreen: [120, 450],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "order",
      places: {},
    });
    expect(orderDrop.orderInsertIndex).not.toBeNull();
    expect(orderDrop.willSnapBack).toBe(false);
    expect(orderDrop.orbitRadius).toBe(0);
  });

  it("supports Cluster Zoom drag drops without false snapback and respects >= 15.5u center clearance", () => {
    const members = Array.from({ length: 5 }, (_, idx) =>
      makeProjectNode(`cz_${idx}` as EchoProjectId, `Cluster Proj ${idx}`, { workingCount: 1 }),
    );
    const cluster: OrbitCluster = {
      id: "g-zoom",
      name: "ZoomGroup",
      projects: members.map((m) => m.id as EchoProjectId),
    };
    const world = makeWorld(members, [cluster]);
    const metrics = computeOrbitMetrics(1440, 900);

    const clusterLaid = computeOrbitLayout({
      world,
      metrics,
      level: "cluster",
      clusterId: "g-zoom",
      clusterPage: 0,
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });

    const first = clusterLaid.units[0]!;
    // Drag cz_0 to a clear open spot on the outer right orbit inside Cluster Zoom
    const dropPx = obPx({ x: 38, y: 12 }, clusterLaid.frame, metrics);
    const drop = evaluateCarryDrop({
      laid: clusterLaid,
      world,
      dragKind: "project",
      unitId: first.id,
      projectId: first.id as EchoProjectId,
      fromClusterId: null,
      pointerScreen: dropPx,
      startScreen: first.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
      level: "cluster",
      clusterId: "g-zoom",
      clusterPage: 0,
    });

    expect(drop.willSnapBack).toBe(false);
    expect(drop.joinTarget).toBeNull();
    expect(drop.landWorld).not.toBeNull();
    expect(drop.orbitRadius).toBeGreaterThanOrEqual(ORBITS[0]);
  });

  it("tears a project out of a cluster using single-project footprint and excludes it from source cluster", () => {
    const m0 = makeProjectNode("t0" as EchoProjectId, "Tear Zero", { workingCount: 1 });
    const m1 = makeProjectNode("t1" as EchoProjectId, "Tear One", { workingCount: 1 });
    const m2 = makeProjectNode("t2" as EchoProjectId, "Tear Two", { workingCount: 1 });
    const cluster: OrbitCluster = {
      id: "g-tear",
      name: "Trio",
      projects: [m0.id as EchoProjectId, m1.id as EchoProjectId, m2.id as EchoProjectId],
      at: { x: -29.5, y: 0 },
    };
    const world = makeWorld([m0, m1, m2], [cluster]);
    const metrics = computeOrbitMetrics(1440, 900);

    // Passing excludedProjectId shrinks the source cluster to 2 members and emits t1 standalone
    const shrunk = computeOrbitLayout({
      world,
      metrics,
      level: "home",
      layoutMode: "",
      places: { "g-tear": { x: -29.5, y: 0, t: 100 } },
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
      excludedProjectId: m1.id,
      heldUnitId: m1.id,
      heldWorld: { x: 29.5, y: 6 },
    });
    const shrunkCluster = shrunk.units.find((u) => u.id === "g-tear")!;
    expect(shrunkCluster.memberIds).toEqual(["t0", "t2"]);
    expect(shrunk.units.some((u) => u.id === "t1" && u.kind === "project")).toBe(true);

    // Base layout before tear-out
    const baseLaid = computeOrbitLayout({
      world,
      metrics,
      level: "home",
      layoutMode: "",
      places: { "g-tear": { x: -29.5, y: 0, t: 100 } },
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });
    const baseCluster = baseLaid.units.find((u) => u.id === "g-tear")!;
    const t1Start = baseCluster.visibleMembers.find((m) => m.projectId === "t1")!.screen;

    // Tear t1 out onto open right orbit (even if unitId is passed as the cluster id)
    const openRightPx = obPx({ x: 32.33, y: 8 }, baseLaid.frame, metrics);
    const tearDrop = evaluateCarryDrop({
      laid: baseLaid,
      world,
      dragKind: "project",
      unitId: "g-tear",
      projectId: "t1" as EchoProjectId,
      fromClusterId: "g-tear",
      pointerScreen: openRightPx,
      startScreen: t1Start,
      layoutMode: "",
      places: { "g-tear": { x: -29.5, y: 0, t: 100 } },
    });

    expect(tearDrop.joinTarget).toBeNull();
    expect(tearDrop.willSnapBack).toBe(false);
    expect(tearDrop.landWorld).not.toBeNull();
    // world stays under the user's hand directly
    expect(Math.hypot(tearDrop.world.x - 32.33, tearDrop.world.y - 8)).toBeLessThan(2);
  });

  it("computes Home fan/rings, Project View geometry, Action Corner, navigation, spring, and SVG arcs", () => {
    const metrics = computeOrbitMetrics(1440, 900);
    const projId = "proj_pv" as EchoProjectId;
    const goals = Array.from({ length: 10 }, (_, idx) =>
      makeGoal(`g_${idx}`, projId, ["ok", "ok", "run", "you", "wait"]),
    );
    const actions = Array.from({ length: 5 }, (_, idx) =>
      makeAction(`act_${idx}`, projId, {
        goalId: goals[0]!.id,
        checkId: idx === 0 ? goals[0]!.checks[3]!.id : null,
      }),
    );
    const project = makeProjectNode(projId, "Loftline", { actions, goals, workingCount: 2 });

    const discSize = computeProjectDiscSize(metrics);
    expect(discSize).toBeCloseTo(4.6 * metrics.u, 3);

    const homeRings = computeHomeGoalRings(project, discSize, metrics, 1);
    expect(homeRings).toHaveLength(3);
    expect(homeRings[1]!.radius).toBeGreaterThan(homeRings[0]!.radius);

    const fan = computeActionFanPlacements(project, [300, 450], discSize, metrics, 1, false, 0);
    expect(fan.marks).toHaveLength(2);
    expect(fan.overflowCount).toBe(3);
    expect(fan.pillSide).toBe(1);

    const fanLod2 = computeActionFanPlacements(project, [300, 450], discSize, metrics, 1, false, 2);
    expect(fanLod2.marks).toHaveLength(0);
    expect(fanLod2.overflowCount).toBe(5);

    // Explicit isLeft prevents fan from flipping onto label when panned past screen center
    const pannedLeftFan = computeActionFanPlacements(
      project,
      [820, 450],
      discSize,
      metrics,
      1.12,
      true,
      0,
      true,
      [880, 450],
    );
    expect(pannedLeftFan.pillSide).toBe(1);
    for (const mark of pannedLeftFan.marks) {
      expect(mark.offset[0]).toBeGreaterThan(0);
    }

    // Zero ring radius / thickness / center jump across actions, goals, threads, and Goal View
    const pvActions = computeProjectViewGeometry(project, metrics, "actions", 0, null);
    const pvGoals = computeProjectViewGeometry(project, metrics, "goals", 0, null);
    const pvThreads = computeProjectViewGeometry(project, metrics, "threads", 0, null);
    const pvFocusedGoal = computeProjectViewGeometry(project, metrics, "goals", 0, goals[0]!.id);
    // Center stays rock-steady across all tabs and Goal View so the right column never shifts.
    expect(pvActions.center).toEqual(pvGoals.center);
    expect(pvGoals.center).toEqual(pvThreads.center);
    expect(pvGoals.center).toEqual(pvFocusedGoal.center);
    // Mockup focal shift: Goals tab expands & thickens rings; Actions tab enlarges action marks; Threads tab enlarges thread dots.
    expect(pvGoals.rings[0]!.radius).toBeGreaterThan(pvActions.rings[0]!.radius);
    expect(pvGoals.rings[0]!.width).toBeGreaterThan(pvActions.rings[0]!.width);
    expect(pvActions.actions[0]!.size).toBeGreaterThan(pvGoals.actions[0]!.size);
    expect(pvThreads.threadDotRadius).toBeGreaterThan(pvActions.threadDotRadius);
    expect(pvGoals.ticks.length).toBeGreaterThan(0);
    // Goal View keeps the focused ring's exact Goals-tab radius & width (zero jump) while thinning siblings to 0.4x.
    expect(pvFocusedGoal.rings[0]!.radius).toBeCloseTo(pvGoals.rings[0]!.radius, 3);
    expect(pvFocusedGoal.rings[0]!.width).toBeCloseTo(pvGoals.rings[0]!.width, 3);
    expect(pvFocusedGoal.rings[1]!.width).toBeCloseTo(pvGoals.rings[1]!.width * 0.4, 3);
    expect(pvFocusedGoal.rings[0]!.opacity).toBe(1);
    expect(pvFocusedGoal.rings[1]!.opacity).toBe(0.32);

    const pv = computeProjectViewGeometry(project, metrics, "goals", 0, goals[9]!.id);
    expect(pv.visibleGoalCount).toBe(8);
    expect(pv.visibleGoalWindowStart).toBe(2); // auto-windowed to show goal index 9
    expect(pv.actions).toHaveLength(5);

    const cornerL = computeActionCornerGeometry(metrics, goals[0]!, goals[0]!.checks[3]!.id);
    expect(cornerL.showCorner).toBe(true);
    expect(cornerL.center).toEqual([0, 900]);
    const cornerP = computeActionCornerGeometry(computeOrbitMetrics(390, 844), goals[0]!, null);
    expect(cornerP.showCorner).toBe(false);

    // Spatial neighbor & nearest member (skipping idle units & measuring from outerRadius)
    const laid = computeOrbitLayout({
      world: sampleWorld,
      metrics,
      level: "home",
      layoutMode: "order",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedProjectId: null,
    });
    const activeUnit = laid.units.find((u) => u.kind !== "idle")!;
    const activeMember = activeUnit.visibleMembers[0]!;
    const hit = findNearestPlacedMember(laid.units, activeMember.screen, 20);
    expect(hit?.unit.id).toBe(activeUnit.id);
    // Clicking 3u outside the outer goal rings still hits the project reliably
    const outsideRingPx: readonly [number, number] = [
      activeMember.screen[0] + (activeMember.outerRadius ?? activeMember.size / 2) + 3 * metrics.u,
      activeMember.screen[1],
    ];
    expect(findNearestPlacedMember(laid.units, outsideRingPx, 4 * metrics.u)?.member.projectId).toBe(
      activeMember.projectId,
    );
    expect(findNearestPlacedMember(laid.units, [-9999, -9999], 20)).toBeNull();

    // Idle units are never focused by nearest member or arrow spatial navigation
    const idleOnlyUnit = laid.units.find((u) => u.kind === "idle")!;
    expect(findNearestPlacedMember([idleOnlyUnit], idleOnlyUnit.visibleMembers[0]!.screen, 40)).toBeNull();
    expect(findSpatialNeighbor([idleOnlyUnit], null, 1, 0)).toBeNull();

    const rightNeighbor = findSpatialNeighbor(laid.units, activeUnit.id, 1, 0);
    const downNeighbor = findSpatialNeighbor(laid.units, activeUnit.id, 0, 1);
    expect(rightNeighbor !== null || downNeighbor !== null).toBe(true);
    if (rightNeighbor) expect(rightNeighbor.kind).not.toBe("idle");
    if (downNeighbor) expect(downNeighbor.kind).not.toBe("idle");

    // Critically damped spring settles smoothly without overshoot explosion
    let val = 0;
    let vel = 0;
    let settled = false;
    for (let step = 0; step < 120; step += 1) {
      const next = stepSpring(val, vel, 100, 0.016, SPRING);
      val = next.value;
      vel = next.velocity;
      settled = next.settled;
      if (settled) break;
    }
    expect(settled).toBe(true);
    expect(val).toBe(100);

    // SVG arcs & stroke-width-aware cap separation
    const arc = describeArcPath(50, 50, 30, 0, Math.PI / 2);
    expect(arc).toContain("M 80.00 50.00 A 30.00 30.00");
    const segArcs = buildRingSegmentArcs(50, 50, 30, goals[0]!.segments, 0, 4);
    expect(segArcs).toHaveLength(4); // two 'ok' merged into 1 + run + you + wait
    expect(segArcs[0]!.tone).toBe("ok");
    expect(segArcs[0]!.isFullCircle).toBe(false);

    // Large strokeWidth produces wider inter-segment gap so rounded caps never collide
    const parseEndpoints = (d: string): readonly [number, number, number, number] => {
      const m = /^M ([-\d.]+) ([-\d.]+) A [-\d.]+ [-\d.]+ 0 \d \d ([-\d.]+) ([-\d.]+)$/.exec(d)!;
      return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    };
    const thinArcs = buildRingSegmentArcs(0, 0, 80, goals[0]!.segments, 0, 2);
    const thickArcs = buildRingSegmentArcs(0, 0, 80, goals[0]!.segments, 0, 14);
    const [, , thinEndX, thinEndY] = parseEndpoints(thinArcs[0]!.d);
    const [thinNextX, thinNextY] = parseEndpoints(thinArcs[1]!.d);
    const [, , thickEndX, thickEndY] = parseEndpoints(thickArcs[0]!.d);
    const [thickNextX, thickNextY] = parseEndpoints(thickArcs[1]!.d);
    const thinGapPx = Math.hypot(thinNextX - thinEndX, thinNextY - thinEndY);
    const thickGapPx = Math.hypot(thickNextX - thickEndX, thickNextY - thickEndY);
    expect(thickGapPx).toBeGreaterThan(thinGapPx);
    // Facing round caps need > strokeWidth center-to-center distance to avoid colliding
    expect(thickGapPx).toBeGreaterThan(14);

    const allOkGoal = makeGoal("all_ok", projId, ["ok", "ok", "ok"]);
    const fullArcs = buildRingSegmentArcs(50, 50, 30, allOkGoal.segments, 0, 12);
    expect(fullArcs).toHaveLength(1);
    expect(fullArcs[0]!.isFullCircle).toBe(true);

    // Cluster arcs straddling the ±π left-side seam (e.g. -168° -> +168°) MUST take the short 24° arc, never largeArc=1 (~336°)!
    const R = 300;
    const cx = 720;
    const cy = 450;
    const ptAt = (deg: number): readonly [number, number] => {
      const rad = (deg * Math.PI) / 180;
      return [cx + R * Math.cos(rad), cy + R * Math.sin(rad)];
    };
    const seamArcs = buildClusterArcSegments([cx, cy], R, [
      { screen: ptAt(-152), gap: 14 },
      { screen: ptAt(-168), gap: 28 },
      { screen: ptAt(168), gap: 28 },
    ]);
    expect(seamArcs).toHaveLength(2);
    for (const d of seamArcs) {
      const m = /A [\d.]+ [\d.]+ 0 (\d) (\d)/.exec(d);
      expect(m).not.toBeNull();
      expect(m![1]).toBe("0"); // NEVER largeArc=1!
    }
  });
});
