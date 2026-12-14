import type {
  Action,
  ActionId,
  Space,
  SpaceId,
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
  resolveOrbitSpaceColor,
} from "./orbitColors";
import {
  CLUSTER_PAGE_SIZE,
  OB_BACK,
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
  computeRootCenter,
  computeRootGoalRings,
  computeOrbitLayout,
  computeOrbitMetrics,
  computeSpaceDiscSize,
  computeSpaceViewGeometry,
  describeArcPath,
  evaluateCarryDrop,
  findNearestPlacedMember,
  findSpatialNeighbor,
  orbitOrderAfterDrop,
  orbitUnitIds,
  rootLayoutOrder,
  obAt,
  obPx,
  obRide,
  obSnap,
  stepSpring,
} from "./orbitEngine";
import { buildMergedRingSegments } from "./orbitSelectors";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitGoalModel,
  type OrbitPlace,
  type OrbitPlacedUnit,
  type OrbitSpaceModel,
  type OrbitSpaceNodeId,
  type OrbitRect,
  type OrbitWorldModel,
} from "./orbitTypes";

function makeAction(
  id: string,
  spaceNodeId: OrbitSpaceNodeId,
  overrides: Partial<OrbitActionModel> = {},
): OrbitActionModel {
  const kind = overrides.kind ?? "approval";
  const rawAction: Action = {
    id: id as ActionId,
    spaceId: spaceNodeId === ORBIT_LOOSE_SPACE_ID ? null : (spaceNodeId as SpaceId),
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
    spaceId: rawAction.spaceId,
    spaceNodeId,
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
  spaceId: SpaceId,
  checkTones: ReadonlyArray<OrbitCheckModel["tone"]>,
  status: Goal["status"] = "active",
): OrbitGoalModel {
  const rawGoal: Goal = {
    id: id as GoalId,
    spaceId,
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
      lastCommandResult: null,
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
    spaceId,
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

function makeSpaceNode(
  id: OrbitSpaceNodeId,
  name: string,
  options: {
    readonly actions?: ReadonlyArray<OrbitActionModel>;
    readonly goals?: ReadonlyArray<OrbitGoalModel>;
    readonly workingCount?: number;
  } = {},
): OrbitSpaceModel {
  const isLoose = id === ORBIT_LOOSE_SPACE_ID;
  const openActions = options.actions ?? [];
  const goals = options.goals ?? [];
  const workingCount = options.workingCount ?? 0;
  const record: Space | null = isLoose
    ? null
    : {
        id: id as SpaceId,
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
      };
  return {
    id,
    isLoose,
    record,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    color: isLoose ? "#71717a" : "#3d7bff",
    vividColor: isLoose ? "#71717a" : obVivid("#3d7bff"),
    statusLine:
      openActions.length > 0
        ? `${openActions.length} waiting`
        : workingCount > 0
          ? `${workingCount} working`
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
    minUrgency: openActions.length > 0 ? Math.min(...openActions.map((a) => a.urgency)) : Infinity,
    latestActivityAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeWorld(
  spaces: ReadonlyArray<OrbitSpaceModel>,
  clusters: ReadonlyArray<OrbitCluster> = [],
): OrbitWorldModel {
  const spacesById = new Map<OrbitSpaceNodeId, OrbitSpaceModel>(spaces.map((p) => [p.id, p]));
  const openActions = spaces.flatMap((p) => p.openActions);
  const looseSpace = spaces.find((p) => p.isLoose) ?? null;
  return {
    spaces,
    spacesById,
    looseSpace,
    clusters,
    openActions,
    snoozedActions: [],
    pastActions: [],
    totalWorkingThreads: spaces.reduce((acc, p) => acc + p.workingCount, 0),
    totalOpenActions: openActions.length,
    totalSnoozedActions: 0,
    isEmptyRoot: spaces.length === 0,
    hostName: "MacBook",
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

    // Grey space gets deterministic vivid OB_HUES color; loose stays neutral
    const greyProjColor = resolveOrbitSpaceColor("proj_grey", "Grey", "#9ca3af", false);
    expect(greyProjColor).not.toBe("#9ca3af");
    expect(resolveOrbitSpaceColor(ORBIT_LOOSE_SPACE_ID, "No space", "#71717a", true)).toBe(
      "#71717a",
    );
  });
});

describe("orbitEngine coordinates & grid", () => {
  it("round-trips obPx and obAt in both landscape and portrait (turn) orientations", () => {
    const landscape = computeOrbitMetrics(1440, 900);
    expect(landscape.turn).toBe(false);
    expect(landscape.small).toBe(false);
    const frameL = { c: computeRootCenter(landscape), z: 1.12 };
    const worldPt = { x: -29.5, y: 14.2 };
    const pxL = obPx(worldPt, frameL, landscape);
    const backL = obAt(pxL, frameL, landscape);
    expect(backL.x).toBeCloseTo(worldPt.x, 5);
    expect(backL.y).toBeCloseTo(worldPt.y, 5);

    const portrait = computeOrbitMetrics(390, 844);
    expect(portrait.turn).toBe(true);
    expect(portrait.small).toBe(true);
    const frameP = { c: computeRootCenter(portrait), z: 1 };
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
    const p1 = makeSpaceNode("p1" as SpaceId, "Loftline", {
      actions: [makeAction("a1", "p1" as SpaceId, { urgency: 1001 })],
      goals: [makeGoal("g1", "p1" as SpaceId, ["ok", "run", "you"])],
      workingCount: 2,
    });
    const p2 = makeSpaceNode("p2" as SpaceId, "Banter", {
      actions: [
        makeAction("a2", "p2" as SpaceId, { urgency: 1002 }),
        makeAction("a3", "p2" as SpaceId, { urgency: 2001, kind: "input" }),
      ],
      goals: [makeGoal("g2", "p2" as SpaceId, ["ok", "you", "wait"])],
    });
    const p3 = makeSpaceNode("p3" as SpaceId, "Accounting", {
      actions: [makeAction("a4", "p3" as SpaceId, { urgency: 5, kind: "failed" })],
    });
    const p4 = makeSpaceNode("p4" as SpaceId, "Trip", {
      workingCount: 1,
    });
    const loose = makeSpaceNode(ORBIT_LOOSE_SPACE_ID, "No space", {
      workingCount: 1,
    });
    const quiet1 = makeSpaceNode("quiet1" as SpaceId, "Archive A");
    const quiet2 = makeSpaceNode("quiet2" as SpaceId, "Archive B");
    const cluster: OrbitCluster = {
      id: "g-apps",
      name: "Apps",
      spaces: ["p1" as SpaceId, "p2" as SpaceId],
    };
    return makeWorld([p1, p2, p3, p4, loose, quiet1, quiet2], [cluster]);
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
        level: "root",
        layoutMode: mode,
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      });

      expect(laid.units.length).toBeGreaterThan(0);
      assertZeroUnitFootprintOverlaps(laid.units);
      for (const unit of laid.units) {
        expect(isOnGrid(unit.orbitRadius)).toBe(true);
        expect(unit.free).toBe(true);
      }
      if (mode === "needs" && w === 1440) {
        for (const unit of laid.units) {
          expect(ORBITS.some((r) => Math.abs(r - unit.orbitRadius) < 0.05)).toBe(true);
        }
      }
    }
  });

  it("keeps named groups from one member through overflow and promotes focused members", () => {
    const metrics = computeOrbitMetrics(1440, 900);

    for (const count of [1, 2, 3, 4, 5, 10]) {
      const members = Array.from({ length: count }, (_, idx) =>
        makeSpaceNode(`c_${idx}` as SpaceId, `Client ${idx}`, { workingCount: 1 }),
      );
      const cluster: OrbitCluster = {
        id: "g-clients",
        name: "Clients",
        spaces: members.map((m) => m.id as SpaceId),
      };
      const world = makeWorld(members, [cluster]);
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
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
      makeSpaceNode(`m_${idx}` as SpaceId, `App ${idx}`, { workingCount: 1 }),
    );
    const bigCluster: OrbitCluster = {
      id: "g-big",
      name: "Big",
      spaces: tenMembers.map((m) => m.id as SpaceId),
    };
    const bigWorld = makeWorld(tenMembers, [bigCluster]);
    const focused = computeOrbitLayout({
      world: bigWorld,
      metrics,
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "g-big",
      focusedSpaceId: "m_8" as SpaceId,
    });
    const bigUnit = focused.units.find((u) => u.id === "g-big")!;
    expect(bigUnit.visibleMembers).toHaveLength(3);
    expect(bigUnit.visibleMembers.some((m) => m.spaceId === "m_8")).toBe(true);
    expect(bigUnit.overflowCount).toBe(7);
    expect(bigUnit.overflowIds.includes("m_8" as SpaceId)).toBe(false);
    expect(bigUnit.visibleMembers.find((m) => m.spaceId === "m_8")!.scale).toBe(OB_BIG);
  });

  it.each([1, 12, 72])("keeps all %i quiet Spaces reachable exactly once", (count) => {
    const spaces = Array.from({ length: count }, (_, i) =>
      makeSpaceNode(String(i) as SpaceId, "Quiet " + i),
    );
    const cluster = {
      id: "g-quiet",
      name: "Idle",
      spaces: spaces.slice(0, 5).map((s) => s.id as SpaceId),
    };
    const world = makeWorld(spaces, count < 5 ? [] : [cluster]);
    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });
    const ids = [...laid.units.flatMap((unit) => unit.memberIds), ...laid.lost];
    expect(ids.sort()).toEqual(spaces.map((s) => s.id).sort());
    assertZeroUnitFootprintOverlaps(laid.units);
    if (count >= 5)
      expect(laid.units.find((unit) => unit.id === cluster.id)?.memberIds).toEqual(cluster.spaces);
  });

  it("keeps activity changes out of free layout and preserves manual cluster order", () => {
    const spaces = ["A", "B", "C", "D"].map((id) => makeSpaceNode(id as SpaceId, id));
    const cluster = { id: "g-team", name: "Team", spaces: ["B" as SpaceId, "C" as SpaceId] };
    const quiet = makeWorld(spaces, [cluster]);
    const working = makeWorld(
      spaces.map((s) => (s.id === "D" ? { ...s, workingCount: 1 } : s)),
      [cluster],
    );
    const positions = (world: OrbitWorldModel) =>
      computeOrbitLayout({
        world,
        metrics: computeOrbitMetrics(1440, 900),
        level: "root",
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      }).units.map((unit) => [unit.id, unit.anchorWorld]);
    expect(positions(working)).toEqual(positions(quiet));
    expect(rootLayoutOrder(working, ["D", "g-team", "A"])).toEqual(["D", "g-team", "A"]);
    expect(rootLayoutOrder(quiet, [])).toEqual(["A", "g-team", "D"]);
  });

  it("sidesteps older units without mutating saved places", () => {
    const pA = makeSpaceNode("pA" as SpaceId, "Alpha", { workingCount: 1 });
    const pB = makeSpaceNode("pB" as SpaceId, "Beta", { workingCount: 1 });
    const world = makeWorld([pA, pB]);
    const places: Record<string, OrbitPlace> = {
      pA: { x: 29.5, y: 0, t: 1000 },
      pB: { x: 29.5, y: 0, t: 2000 }, // newer placement at identical coordinates
    };
    const snapshot = JSON.stringify(places);

    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "root",
      layoutMode: "",
      places,
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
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

  it("progresses LOD and collects lost[] when too many spaces crowd a tiny viewport", () => {
    const many = Array.from({ length: 28 }, (_, idx) =>
      makeSpaceNode(`crowd_${idx}` as SpaceId, `Space Number ${idx}`, {
        actions: [makeAction(`ca_${idx}`, `crowd_${idx}` as SpaceId)],
      }),
    );
    const world = makeWorld(many);
    const laid = computeOrbitLayout({
      world,
      metrics: computeOrbitMetrics(390, 844),
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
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
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "p3",
      focusedSpaceId: "p3" as SpaceId,
    });
    expect(phoneLaid.solo).toBe(true);
    expect(phoneLaid.focusedSpaceId).toBe("p3");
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
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "g-apps",
      focusedSpaceId: "p1" as SpaceId,
    });
    expect(desktopLaid.solo).toBe(false);
    expect(desktopLaid.frame.z).toBeGreaterThanOrEqual(1);
    const appsUnit = desktopLaid.units.find((u) => u.id === "g-apps")!;
    expect(appsUnit.visibleMembers.find((m) => m.spaceId === "p1")!.scale).toBe(OB_BIG);
    expect(appsUnit.visibleMembers.find((m) => m.spaceId === "p2")!.dim).toBe(OB_DIM[0]);
    const p3Unit = desktopLaid.units.find((u) => u.id === "p3")!;
    expect(p3Unit.dim).toBe(OB_DIM[1]);
    expect(p3Unit.visibleMembers[0]!.scale).toBe(OB_BACK);
  });

  it("projects only direct groups and their own leaves, including one-member subgroups", () => {
    const ids = ["a", "b", "c", "d", "e"] as [SpaceId, SpaceId, SpaceId, SpaceId, SpaceId];
    const [a, b, c, d, e] = ids;
    const world = makeWorld(
      ids.map((id) => makeSpaceNode(id, id)),
      [
        { id: "team", name: "Team", spaces: [a, b, c, d] },
        { id: "apps", parentId: "team", name: "Apps", spaces: [b, c, c] },
        { id: "sub", parentId: "apps", name: "Sub", spaces: [c] },
        { id: "other", parentId: "team", name: "Other", spaces: [c, d, e] },
        { id: "other", parentId: "team", name: "Duplicate", spaces: [a] },
        { id: "stale", name: "Already claimed", spaces: [a, c] },
      ],
    );
    expect(orbitUnitIds(world, null)).toEqual(["team", e]);
    expect(orbitUnitIds(world, "team")).toEqual([a, "apps", "other"]);
    expect(orbitUnitIds(world, "apps")).toEqual([b, "sub"]);
    expect(orbitUnitIds(world, "sub")).toEqual([c]);
    const input = {
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "cluster",
      clusterId: "team",
      layoutMode: "",
      places: { apps: { x: 38, y: 0, t: 4 } },
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    } as const;
    const zoom = computeOrbitLayout(input);
    expect(zoom.units.map((unit) => unit.memberIds)).toEqual([[a], [b, c], [d]]);
    expect(zoom.units[1]!.headScreen).toBeDefined();
    expect(zoom.units[2]!.headScreen).toBeDefined();
    assertZeroUnitFootprintOverlaps(zoom.units);
    const preview = computeOrbitLayout({ ...input, excludedSpaceId: c });
    const survivor = preview.units.find((unit) => unit.id === "apps")!;
    expect(survivor.memberIds).toEqual([b]);
    expect(survivor.headScreen).toBeDefined();
    expect(survivor.anchorWorld).toEqual(zoom.units[1]!.anchorWorld);
    expect(preview.units.flatMap((unit) => unit.memberIds)).toEqual([a, b, c, d]);
    expect(preview.unitCount).toBe(3);
    const last = computeOrbitLayout({ ...input, excludedSpaceId: d });
    expect(last.units.map((unit) => unit.id)).toEqual([a, "apps", d]);
  });

  it("orders whole child units before paging and keeps off-page placements on reorder", () => {
    const ids = Array.from({ length: 16 }, (_, index) => `site_${index}` as SpaceId);
    const world = makeWorld(
      ids.map((id) => makeSpaceNode(id, id)),
      [
        { id: "team", name: "Team", spaces: ids },
        { id: "child", parentId: "team", name: "Sites", spaces: ids.slice(0, 3) },
      ],
    );
    const order = orbitUnitIds(world, "team", ids.slice(3));
    expect(order).toEqual([...ids.slice(3), "child"]);
    const input = {
      world,
      metrics: computeOrbitMetrics(1440, 900),
      level: "cluster",
      clusterId: "team",
      clusterPage: 1,
      layoutMode: "order",
      places: {},
      order,
      focusedUnitId: null,
      focusedSpaceId: null,
    } as const;
    const laid = computeOrbitLayout(input);
    expect(laid.unitCount).toBe(14);
    expect(laid.units.map((unit) => unit.id)).toEqual([ids[15], "child"]);
    const drag = evaluateCarryDrop({
      ...input,
      laid,
      dragKind: "cluster",
      unitId: "child",
      spaceId: null,
      fromClusterId: null,
      startScreen: laid.units[1]!.headScreen!,
      pointerScreen: laid.units[0]!.anchorScreen,
    });
    expect(orbitOrderAfterDrop(order, laid.units, { ...drag, orderInsertIndex: 0 })).toEqual([
      ...ids.slice(3, 15),
      "child",
      ids[15],
    ]);
    const join = evaluateCarryDrop({
      ...input,
      laid,
      dragKind: "space",
      unitId: ids[15]!,
      spaceId: ids[15]!,
      fromClusterId: null,
      startScreen: laid.units[0]!.anchorScreen,
      pointerScreen: laid.units[1]!.visibleMembers[0]!.screen,
    });
    expect(join.joinTarget).toMatchObject({ kind: "cluster", clusterId: "child" });
  });

  it("offers a subgroup in zoom without exceeding the sidebar depth or flattening descendants", () => {
    const ids = ["a", "b"] as SpaceId[];
    const world = makeWorld(
      ids.map((id) => makeSpaceNode(id, id)),
      [
        { id: "one", name: "One", spaces: ids },
        { id: "two", parentId: "one", name: "Two", spaces: ids },
        { id: "three", parentId: "two", name: "Three", spaces: ids },
        { id: "four", parentId: "three", name: "Four", spaces: ids },
      ],
    );
    const drop = (group: string) => {
      const options = {
        world,
        metrics: computeOrbitMetrics(1440, 900),
        level: "cluster",
        clusterId: group,
        layoutMode: "order",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      } as const;
      const laid = computeOrbitLayout(options);
      const first = laid.units[0]!;
      return evaluateCarryDrop({
        ...options,
        laid,
        dragKind: "space",
        unitId: first.id,
        spaceId: ids[0]!,
        fromClusterId: first.clusterId ?? null,
        startScreen: first.visibleMembers[0]!.screen,
        pointerScreen: laid.units.flatMap((unit) => unit.visibleMembers)[1]!.screen,
      });
    };
    expect(drop("one")).toMatchObject({ blockedJoin: "nested-member", willSnapBack: true });
    expect(drop("three").joinTarget).toMatchObject({ kind: "cluster", clusterId: "four" });
    expect(drop("four")).toMatchObject({ blockedJoin: "depth-limit", willSnapBack: true });
  });

  it("paginates cluster zoom view by 12 spaces per page around an open center (>= 15.5u)", () => {
    const members = Array.from({ length: 20 }, (_, idx) =>
      makeSpaceNode(`cl_${idx}` as SpaceId, `Site ${idx}`, { workingCount: 1 }),
    );
    const cluster: OrbitCluster = {
      id: "g-sites",
      name: "Sites",
      spaces: members.map((m) => m.id as SpaceId),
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
      focusedSpaceId: null,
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
      focusedSpaceId: null,
    });
    expect(page1.units.length + page1.lost.length).toBe(8);
  });

  it("evaluates carry drop: join-space, join-cluster, loose prohibition, snapback, and order insert", () => {
    const metrics = computeOrbitMetrics(1440, 900);
    const laid = computeOrbitLayout({
      world: sampleWorld,
      metrics,
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });

    const p3Unit = laid.units.find((u) => u.id === "p3")!;
    const p4Unit = laid.units.find((u) => u.id === "p4")!;
    const appsUnit = laid.units.find((u) => u.id === "g-apps")!;

    // Join standalone space p3 by dropping p4 slightly above vs below it
    const p3Screen = p3Unit.visibleMembers[0]!.screen;
    const joinProjAbove = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
      fromClusterId: null,
      pointerScreen: [p3Screen[0], p3Screen[1] - 4],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(joinProjAbove.joinTarget).toEqual({
      kind: "space",
      spaceId: "p3",
      screen: p3Screen,
      insertAfter: false,
    });
    expect(joinProjAbove.willSnapBack).toBe(false);

    const joinProjBelow = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
      fromClusterId: null,
      pointerScreen: [p3Screen[0], p3Screen[1] + 6],
      startScreen: p4Unit.visibleMembers[0]!.screen,
      layoutMode: "",
      places: {},
    });
    expect(joinProjBelow.joinTarget).toEqual({
      kind: "space",
      spaceId: "p3",
      screen: p3Screen,
      insertAfter: true,
    });
    expect(joinProjBelow.willSnapBack).toBe(false);

    // Join cluster g-apps by dropping p4 above p1 -> slot opens cleanly outside disc (not overlapping)
    const p1Screen = appsUnit.visibleMembers[0]!.screen;
    const joinCluster = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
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

    // Loose space NEVER joins another space or cluster
    const looseDrop = evaluateCarryDrop({
      laid,
      world: sampleWorld,
      dragKind: "space",
      unitId: ORBIT_LOOSE_SPACE_ID,
      spaceId: ORBIT_LOOSE_SPACE_ID,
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
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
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
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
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
      dragKind: "space",
      unitId: "p4",
      spaceId: "p4" as SpaceId,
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
      makeSpaceNode(`cz_${idx}` as SpaceId, `Cluster Space ${idx}`, { workingCount: 1 }),
    );
    const cluster: OrbitCluster = {
      id: "g-zoom",
      name: "ZoomGroup",
      spaces: members.map((m) => m.id as SpaceId),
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
      focusedSpaceId: null,
    });

    const first = clusterLaid.units[0]!;
    // Drag cz_0 to a clear open spot on the outer right orbit inside Cluster Zoom
    const dropPx = obPx({ x: 38, y: 12 }, clusterLaid.frame, metrics);
    const drop = evaluateCarryDrop({
      laid: clusterLaid,
      world,
      dragKind: "space",
      unitId: first.id,
      spaceId: first.id as SpaceId,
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

  it("tears a space out of a cluster using single-space footprint and excludes it from source cluster", () => {
    const m0 = makeSpaceNode("t0" as SpaceId, "Tear Zero", { workingCount: 1 });
    const m1 = makeSpaceNode("t1" as SpaceId, "Tear One", { workingCount: 1 });
    const m2 = makeSpaceNode("t2" as SpaceId, "Tear Two", { workingCount: 1 });
    const cluster: OrbitCluster = {
      id: "g-tear",
      name: "Trio",
      spaces: [m0.id as SpaceId, m1.id as SpaceId, m2.id as SpaceId],
      at: { x: -29.5, y: 0 },
    };
    const world = makeWorld([m0, m1, m2], [cluster]);
    const metrics = computeOrbitMetrics(1440, 900);

    // Passing excludedSpaceId shrinks the source cluster to 2 members and emits t1 standalone
    const shrunk = computeOrbitLayout({
      world,
      metrics,
      level: "root",
      layoutMode: "",
      places: { "g-tear": { x: -29.5, y: 0, t: 100 } },
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
      excludedSpaceId: m1.id,
      heldUnitId: m1.id,
      heldWorld: { x: 29.5, y: 6 },
    });
    const shrunkCluster = shrunk.units.find((u) => u.id === "g-tear")!;
    expect(shrunkCluster.memberIds).toEqual(["t0", "t2"]);
    expect(shrunk.units.some((u) => u.id === "t1" && u.kind === "space")).toBe(true);

    // Base layout before tear-out
    const baseLaid = computeOrbitLayout({
      world,
      metrics,
      level: "root",
      layoutMode: "",
      places: { "g-tear": { x: -29.5, y: 0, t: 100 } },
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });
    const baseCluster = baseLaid.units.find((u) => u.id === "g-tear")!;
    const t1Start = baseCluster.visibleMembers.find((m) => m.spaceId === "t1")!.screen;

    // Tear t1 out onto open right orbit (even if unitId is passed as the cluster id)
    const openRightPx = obPx({ x: 32.33, y: 8 }, baseLaid.frame, metrics);
    const tearDrop = evaluateCarryDrop({
      laid: baseLaid,
      world,
      dragKind: "space",
      unitId: "g-tear",
      spaceId: "t1" as SpaceId,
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

  it("computes Root fan/rings, Space View geometry, Action Corner, navigation, spring, and SVG arcs", () => {
    const metrics = computeOrbitMetrics(1440, 900);
    const projId = "proj_pv" as SpaceId;
    const goals = Array.from({ length: 10 }, (_, idx) =>
      makeGoal(`g_${idx}`, projId, ["ok", "ok", "run", "you", "wait"]),
    );
    const actions = Array.from({ length: 5 }, (_, idx) =>
      makeAction(`act_${idx}`, projId, {
        goalId: goals[0]!.id,
        checkId: idx === 0 ? goals[0]!.checks[3]!.id : null,
      }),
    );
    const space = makeSpaceNode(projId, "Loftline", { actions, goals, workingCount: 2 });

    const discSize = computeSpaceDiscSize(metrics);
    expect(discSize).toBeCloseTo(4.6 * metrics.u, 3);

    const rootRings = computeRootGoalRings(space, discSize, metrics, 1);
    expect(rootRings).toHaveLength(3);
    expect(rootRings[1]!.radius).toBeGreaterThan(rootRings[0]!.radius);

    const fan = computeActionFanPlacements(space, [300, 450], discSize, metrics, 1, false, 0);
    expect(fan.marks).toHaveLength(2);
    expect(fan.overflowCount).toBe(3);
    expect(fan.pillSide).toBe(1);

    const fanLod2 = computeActionFanPlacements(space, [300, 450], discSize, metrics, 1, false, 2);
    expect(fanLod2.marks).toHaveLength(0);
    expect(fanLod2.overflowCount).toBe(5);

    // Explicit isLeft prevents fan from flipping onto label when panned past screen center
    const pannedLeftFan = computeActionFanPlacements(
      space,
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
    const pvActions = computeSpaceViewGeometry(space, metrics, "actions", 0, null);
    const pvGoals = computeSpaceViewGeometry(space, metrics, "goals", 0, null);
    const pvThreads = computeSpaceViewGeometry(space, metrics, "threads", 0, null);
    const pvFocusedGoal = computeSpaceViewGeometry(space, metrics, "goals", 0, goals[0]!.id);
    // Center stays rock-steady across all tabs and Goal View so the right column never shifts.
    expect(pvActions.center).toEqual(pvGoals.center);
    expect(pvGoals.center).toEqual(pvThreads.center);
    expect(pvGoals.center).toEqual(pvFocusedGoal.center);
    // Each tab emphasizes its own marks while retaining the same center.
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

    const pv = computeSpaceViewGeometry(space, metrics, "goals", 0, goals[9]!.id);
    expect(pv.visibleGoalCount).toBe(8);
    expect(pv.visibleGoalWindowStart).toBe(2); // auto-windowed to show goal index 9
    expect(pv.actions).toHaveLength(5);

    const cornerL = computeActionCornerGeometry(metrics, goals[0]!, goals[0]!.checks[3]!.id);
    expect(cornerL.showCorner).toBe(true);
    expect(cornerL.center).toEqual([0, 900]);
    const cornerP = computeActionCornerGeometry(computeOrbitMetrics(390, 844), goals[0]!, null);
    expect(cornerP.showCorner).toBe(false);

    // Spatial neighbor and nearest member measured from outerRadius.
    const laid = computeOrbitLayout({
      world: sampleWorld,
      metrics,
      level: "root",
      layoutMode: "order",
      places: {},
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });
    const activeUnit = laid.units[0]!;
    const activeMember = activeUnit.visibleMembers[0]!;
    const hit = findNearestPlacedMember(laid.units, activeMember.screen, 20);
    expect(hit?.unit.id).toBe(activeUnit.id);
    // Clicking 3u outside the outer goal rings still hits the space reliably
    const outsideRingPx: readonly [number, number] = [
      activeMember.screen[0] + (activeMember.outerRadius ?? activeMember.size / 2) + 3 * metrics.u,
      activeMember.screen[1],
    ];
    expect(findNearestPlacedMember(laid.units, outsideRingPx, 4 * metrics.u)?.member.spaceId).toBe(
      activeMember.spaceId,
    );
    expect(findNearestPlacedMember(laid.units, [-9999, -9999], 20)).toBeNull();

    const quiet = laid.units.find((unit) => unit.id === "quiet1")!;
    expect(findNearestPlacedMember([quiet], quiet.visibleMembers[0]!.screen, 40)?.unit.id).toBe(
      "quiet1",
    );

    const rightNeighbor = findSpatialNeighbor(laid.units, activeUnit.id, 1, 0);
    const downNeighbor = findSpatialNeighbor(laid.units, activeUnit.id, 0, 1);
    expect(rightNeighbor !== null || downNeighbor !== null).toBe(true);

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
