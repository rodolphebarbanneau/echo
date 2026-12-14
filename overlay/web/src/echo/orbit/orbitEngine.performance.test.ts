import type {
  Action,
  ActionId,
  ActionKind,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  Space,
  SpaceId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import { SEG_RANK, actionKindToTone, obVivid } from "./orbitColors";
import {
  OB_ASIDE,
  OB_GRID,
  ORBITS,
  buildClusterArcSegments,
  buildRingSegmentArcs,
  computeActionFanPlacements,
  computeOrbitLayout,
  computeOrbitMetrics,
  computeRootGoalRings,
  computeSpaceDiscSize,
  computeSpaceViewGeometry,
  describeArcPath,
  evaluateCarryDrop,
  obPx,
  obRide,
} from "./orbitEngine";
import { NEARBY_CACHE, firstNearbyPoint, nearbyCacheKey, obNearby } from "./orbitPlacement";
import { RectIndex } from "./orbitSpatialIndex";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitGoalModel,
  type OrbitPlace,
  type OrbitPlacedUnit,
  type OrbitRect,
  type OrbitRingSegment,
  type OrbitRingTone,
  type OrbitSpaceModel,
  type OrbitSpaceNodeId,
  type OrbitWorldModel,
} from "./orbitTypes";

const CREATED_AT = "2026-01-01T00:00:00.000Z" as IsoDateTime;

function buildSegments(checks: ReadonlyArray<OrbitCheckModel>): ReadonlyArray<OrbitRingSegment> {
  if (checks.length === 0) return [];
  const ordered = [...checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
  const total = ordered.length;
  const out: Array<OrbitRingSegment> = [];
  let startIndex = 0;
  while (startIndex < total) {
    const tone = ordered[startIndex]!.tone;
    const checkIds: Array<GoalCheckId> = [ordered[startIndex]!.id];
    let end = startIndex + 1;
    while (end < total && ordered[end]!.tone === tone) {
      checkIds.push(ordered[end]!.id);
      end += 1;
    }
    out.push({ tone, startIndex, count: end - startIndex, total, checkIds });
    startIndex = end;
  }
  return out;
}

function makeAction(
  id: string,
  spaceNodeId: OrbitSpaceNodeId,
  opts: {
    readonly kind?: ActionKind;
    readonly urgency?: number;
    readonly goalId?: GoalId | null;
    readonly checkId?: GoalCheckId | null;
    readonly ask?: string;
  } = {},
): OrbitActionModel {
  const kind = opts.kind ?? "approval";
  const ask = opts.ask ?? `Action ${id}`;
  const raw: Action = {
    id: id as ActionId,
    spaceId: spaceNodeId === ORBIT_LOOSE_SPACE_ID ? null : (spaceNodeId as SpaceId),
    checkId: opts.checkId ?? null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `perf:${id}`,
    kind,
    rank: 1,
    ask,
    summary: `Summary for ${ask}`,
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
    createdAt: CREATED_AT,
    resolvedAt: null,
  };
  return {
    id: raw.id,
    action: raw,
    spaceId: raw.spaceId,
    spaceNodeId,
    checkId: raw.checkId,
    goalId: opts.goalId ?? null,
    kind,
    tone: actionKindToTone(kind),
    ask,
    summary: raw.summary,
    urgency: opts.urgency ?? 1000,
    recommendedOptionId: null,
    environmentId: null,
    threadId: null,
    createdAt: CREATED_AT,
  };
}

function makeGoal(
  id: string,
  spaceId: SpaceId,
  tones: ReadonlyArray<OrbitRingTone>,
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
    createdAt: CREATED_AT,
    achievedAt: status === "achieved" ? CREATED_AT : null,
  };
  const checks: Array<OrbitCheckModel> = tones.map((tone, idx) => {
    const rawCheck: GoalCheck = {
      id: `${id}_chk_${idx}` as GoalCheckId,
      goalId: rawGoal.id,
      text: `Check ${idx}`,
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
    segments: buildSegments(checks),
    metCount: checks.filter((c) => c.met).length,
    totalCount: checks.length,
    openActionCount: 0,
    hasWorking: checks.some((c) => c.activity === "working"),
    hasWaiting: checks.some((c) => c.activity === "waiting_you"),
    hasFailed: checks.some((c) => c.activity === "stopped"),
  };
}

function makeSpace(
  id: OrbitSpaceNodeId,
  name: string,
  opts: {
    readonly goals?: ReadonlyArray<OrbitGoalModel>;
    readonly actions?: ReadonlyArray<OrbitActionModel>;
    readonly workingCount?: number;
    readonly color?: string;
  } = {},
): OrbitSpaceModel {
  const isLoose = id === ORBIT_LOOSE_SPACE_ID;
  const color = opts.color ?? "#3d7bff";
  const openActions = opts.actions ?? [];
  const goals = opts.goals ?? [];
  const workingCount = opts.workingCount ?? 0;
  const record: Space | null = isLoose
    ? null
    : {
        id: id as SpaceId,
        name,
        color,
        status: "active",
        orchestratorThreadId: null,
        description: "",
        icon: null,
        pinned: false,
        position: 0,
        updatedAt: CREATED_AT,
        createdAt: CREATED_AT,
      };
  return {
    id,
    isLoose,
    record,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    color,
    vividColor: isLoose ? color : obVivid(color),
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
    failedCount: openActions.filter((a) => a.kind === "failed").length,
    waitingCount: openActions.filter((a) => a.kind === "approval" || a.kind === "input").length,
    idleThreadCount: 0,
    minUrgency:
      openActions.length > 0
        ? Math.min(...openActions.map((a) => a.urgency))
        : Number.POSITIVE_INFINITY,
    latestActivityAt: CREATED_AT,
    createdAt: CREATED_AT,
  };
}

function makeWorld(
  spaces: ReadonlyArray<OrbitSpaceModel>,
  clusters: ReadonlyArray<OrbitCluster> = [],
): OrbitWorldModel {
  const spacesById = new Map<OrbitSpaceNodeId, OrbitSpaceModel>(spaces.map((s) => [s.id, s]));
  const openActions = spaces.flatMap((s) => s.openActions);
  return {
    spaces,
    spacesById,
    looseSpace: spaces.find((s) => s.isLoose) ?? null,
    clusters,
    openActions,
    snoozedActions: [],
    pastActions: [],
    totalWorkingThreads: spaces.reduce((acc, s) => acc + s.workingCount, 0),
    totalOpenActions: openActions.length,
    totalSnoozedActions: 0,
    isEmptyRoot: spaces.length === 0,
    hostName: "TestHost",
    headline: "Orbit Performance Parity",
    headlineSub: null,
    headlineLinks: [],
  };
}

function rectsOverlap(a: OrbitRect, b: OrbitRect, pad = 0): boolean {
  return (
    a.left < b.right + pad &&
    b.left < a.right + pad &&
    a.top < b.bottom + pad &&
    b.top < a.bottom + pad
  );
}

function assertNoUnitOverlaps(units: ReadonlyArray<OrbitPlacedUnit>): void {
  for (let i = 0; i < units.length; i += 1) {
    const u1 = units[i]!;
    if (!u1.free) continue;
    const f1 = u1.feet ?? [u1.box];
    for (let j = i + 1; j < units.length; j += 1) {
      const u2 = units[j]!;
      if (!u2.free) continue;
      const f2 = u2.feet ?? [u2.box];
      for (const r1 of f1) {
        for (const r2 of f2) {
          expect(rectsOverlap(r1, r2, -1e-6)).toBe(false);
        }
      }
    }
  }
}

function buildCrowdedWorld(
  spaceCount: number,
  clusterSizes: ReadonlyArray<number>,
): OrbitWorldModel {
  const spaces: Array<OrbitSpaceModel> = [];
  for (let i = 0; i < spaceCount; i += 1) {
    const id = `sp_${i}` as SpaceId;
    const goals =
      i % 2 === 0
        ? [
            makeGoal(`g_${i}_0`, id, ["ok", "run", "you"]),
            makeGoal(`g_${i}_1`, id, ["wait", "bad", "ok"]),
          ]
        : [];
    const actions =
      i % 3 === 0
        ? [
            makeAction(`a_${i}_0`, id, {
              kind: i % 6 === 0 ? "failed" : "approval",
              urgency: i % 6 === 0 ? 10 + i : 1000 + i,
            }),
            makeAction(`a_${i}_1`, id, { kind: "input", urgency: 2000 + i }),
          ]
        : [];
    spaces.push(makeSpace(id, `Project ${i}`, { goals, actions, workingCount: i % 3 }));
  }
  const clusters: Array<OrbitCluster> = [];
  let cursor = 0;
  for (let ci = 0; ci < clusterSizes.length; ci += 1) {
    const size = clusterSizes[ci]!;
    const memberIds = spaces.slice(cursor, cursor + size).map((s) => s.id as SpaceId);
    cursor += size;
    clusters.push({
      id: `grp_${ci}`,
      name: ci === 0 ? "Very Long Cluster Name For Width Clamping Verification" : `Cluster ${ci}`,
      spaces: memberIds,
    });
  }
  return makeWorld(spaces, clusters);
}

describe("orbitEngine performance optimizations & exact invariants", () => {
  it("matches naive linear OB_GRID snapping in obRide across all midpoints, bounds, and NaN/Infinity", () => {
    const naiveObRide = (radius: number, least = 0): number => {
      let best: number = OB_GRID[OB_GRID.length - 1]!;
      for (const v of OB_GRID) {
        if (v >= least - 0.01 && Math.abs(v - radius) < Math.abs(best - radius)) {
          best = v;
        }
      }
      return best;
    };

    const radii: Array<number> = [
      -100,
      -0.001,
      0,
      5,
      10.99,
      11,
      104, // exact midpoint between 101 and 107 (must tie-break to 107)
      107,
      107.01,
      500,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (let i = 0; i < OB_GRID.length - 1; i += 1) {
      const a = OB_GRID[i]!;
      const b = OB_GRID[i + 1]!;
      const mid = (a + b) / 2;
      radii.push(a - 0.0001, a, mid - 1e-6, mid, mid + 1e-6, b);
    }

    const leasts = [
      -10,
      0,
      10.99,
      11,
      11.01,
      15.5,
      38,
      73,
      101,
      106.99,
      107,
      107.01,
      107.02,
      200,
      Number.NaN,
    ];

    for (const least of leasts) {
      for (const r of radii) {
        expect(obRide(r, least)).toBe(naiveObRide(r, least));
      }
    }
  });

  it("produces bit-for-bit identical layouts across interleaved calls (reusable RectIndex & caches stay pure)", () => {
    const worldA = buildCrowdedWorld(34, [6, 4, 3, 2]);
    const worldB = buildCrowdedWorld(18, [5, 3]);
    const desktop = computeOrbitMetrics(1440, 900);
    const portrait = computeOrbitMetrics(390, 844);
    const placesA: Record<string, OrbitPlace> = {
      grp_0: { x: 29.5, y: -4, t: 5000 },
      grp_1: { x: 29.5, y: -4, t: 4000 }, // intentional overlap
      sp_18: { x: -38, y: 12, t: 3000 },
    };

    const runA = (mode: "" | "needs" | "order") =>
      computeOrbitLayout({
        world: worldA,
        metrics: desktop,
        level: "root",
        layoutMode: mode,
        places: mode === "" ? placesA : {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      });

    const firstFree = runA("");
    const firstNeeds = runA("needs");
    const firstOrder = runA("order");

    // Interleave completely different viewports, portrait rotation, focus, and worlds to stress shared index resets.
    const portraitLaid = computeOrbitLayout({
      world: worldB,
      metrics: portrait,
      level: "root",
      layoutMode: "",
      places: {},
      order: [],
      focusedUnitId: "grp_0",
      focusedSpaceId: "sp_1" as SpaceId,
    });
    assertNoUnitOverlaps(portraitLaid.units);

    const focusedDesktop = computeOrbitLayout({
      world: worldA,
      metrics: desktop,
      level: "root",
      layoutMode: "",
      places: placesA,
      order: [],
      focusedUnitId: "grp_0",
      focusedSpaceId: "sp_4" as SpaceId, // overflow member promotion
    });
    assertNoUnitOverlaps(focusedDesktop.units);

    expect(runA("")).toEqual(firstFree);
    expect(runA("needs")).toEqual(firstNeeds);
    expect(runA("order")).toEqual(firstOrder);
    assertNoUnitOverlaps(firstFree.units);
    assertNoUnitOverlaps(firstNeeds.units);
    assertNoUnitOverlaps(firstOrder.units);
  });

  it("handles cluster bounds, overflow pills, and spatial-grid collisions cleanly on landscape, portrait, and scaled k < 1 viewports", () => {
    const world = buildCrowdedWorld(46, [12, 7, 5, 4, 3, 2]);
    const viewports = [
      computeOrbitMetrics(1440, 900), // landscape k = 1
      computeOrbitMetrics(1024, 640), // compact landscape k < 1
      computeOrbitMetrics(768, 1024), // tablet portrait turn = true
      computeOrbitMetrics(390, 844), // phone portrait turn = true, small = true
    ];

    for (const metrics of viewports) {
      for (const layoutMode of ["", "needs", "order"] as const) {
        const laid = computeOrbitLayout({
          world,
          metrics,
          level: "root",
          layoutMode,
          places: {},
          order: [],
          focusedUnitId: null,
          focusedSpaceId: null,
        });
        assertNoUnitOverlaps(laid.units);
        const accounted = [...laid.units.flatMap((u) => u.memberIds), ...laid.lost].sort();
        expect(accounted).toEqual(world.spaces.map((s) => s.id).sort());
        for (const unit of laid.units) {
          if (unit.kind === "cluster") {
            expect(unit.headScreen).toBeDefined();
            for (const member of unit.visibleMembers) {
              expect(Math.hypot(member.world.x, member.world.y)).toBeCloseTo(unit.orbitRadius, 2);
            }
          }
        }
      }
    }
  });

  it("evaluates carry drops with crowded clusters, lost units (virtual seeding), tear-outs, and k < 1 scaling deterministically", () => {
    const world = buildCrowdedWorld(54, [14, 8, 5, 4, 3, 2]);
    const places: Record<string, OrbitPlace> = {
      grp_0: { x: -38, y: 0, t: 9000 },
      grp_1: { x: 38, y: 4, t: 8000 },
      sp_40: { x: -22, y: 10, t: 7000 },
    };

    for (const metrics of [computeOrbitMetrics(1440, 900), computeOrbitMetrics(1024, 640)]) {
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      });

      const standalone = laid.units.find((u) => u.kind === "space")!;
      const cluster = laid.units.find((u) => u.kind === "cluster")!;
      const targetPt = obPx({ x: 52, y: -14 }, laid.frame, metrics);

      // 1. Standalone space drop near crowded layout (exercises baseWithoutTarget + virtualSetup + scoreCutoff).
      const spaceDrop1 = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: standalone.id,
        spaceId: standalone.visibleMembers[0]!.spaceId,
        fromClusterId: null,
        pointerScreen: targetPt,
        startScreen: standalone.anchorScreen,
        layoutMode: "",
        places,
      });
      const spaceDrop2 = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: standalone.id,
        spaceId: standalone.visibleMembers[0]!.spaceId,
        fromClusterId: null,
        pointerScreen: targetPt,
        startScreen: standalone.anchorScreen,
        layoutMode: "",
        places,
      });
      expect(spaceDrop2).toEqual(spaceDrop1);

      if (!spaceDrop1.willSnapBack && spaceDrop1.landWorld) {
        // Verify committing the resolved landing spot keeps the dropped unit placed without exceeding OB_ASIDE[1].
        const k = metrics.k || 1;
        const committedPlaces: Record<string, OrbitPlace> = { ...places };
        for (const u of laid.units) {
          if (!committedPlaces[u.id] && u.id !== standalone.id) {
            committedPlaces[u.id] = { x: u.anchorWorld.x / k, y: u.anchorWorld.y / k, t: 0 };
          }
        }
        committedPlaces[standalone.id] = {
          x: spaceDrop1.landWorld.x / k,
          y: spaceDrop1.landWorld.y / k,
          t: Number.MAX_SAFE_INTEGER - 1,
        };
        const afterDrop = computeOrbitLayout({
          world,
          metrics,
          level: "root",
          layoutMode: "",
          places: committedPlaces,
          order: [],
          focusedUnitId: null,
          focusedSpaceId: null,
          fixedLod: laid.lod,
        });
        const placed = afterDrop.units.find((u) => u.id === standalone.id)!;
        expect(placed.free).toBe(true);
        expect(
          Math.hypot(
            placed.anchorWorld.x - spaceDrop1.landWorld.x,
            placed.anchorWorld.y - spaceDrop1.landWorld.y,
          ),
        ).toBeLessThanOrEqual(1.2);
        for (const prev of laid.units) {
          if (prev.id === standalone.id || !prev.free) continue;
          const next = afterDrop.units.find((u) => u.id === prev.id)!;
          expect(next.free).toBe(true);
          expect(
            Math.hypot(
              next.anchorWorld.x - prev.anchorWorld.x,
              next.anchorWorld.y - prev.anchorWorld.y,
            ),
          ).toBeLessThanOrEqual(OB_ASIDE[1] + 1e-6);
        }
      }

      // 2. Cluster drag & tear-out drag stay deterministic and consistent.
      const clusterDrop = evaluateCarryDrop({
        laid,
        world,
        dragKind: "cluster",
        unitId: cluster.id,
        spaceId: null,
        fromClusterId: null,
        pointerScreen: [metrics.W * 0.72, metrics.H * 0.48],
        startScreen: cluster.headScreen ?? cluster.anchorScreen,
        layoutMode: "",
        places,
      });
      expect(clusterDrop.willSnapBack).toBe(clusterDrop.landWorld === null);

      const tearOut = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: cluster.id,
        spaceId: cluster.visibleMembers[0]!.spaceId,
        fromClusterId: cluster.id,
        pointerScreen: [metrics.W * 0.25, metrics.H * 0.6],
        startScreen: cluster.visibleMembers[0]!.screen,
        layoutMode: "",
        places,
      });
      expect(tearOut.willSnapBack).toBe(tearOut.joinTarget === null && tearOut.landWorld === null);
    }
  });

  it("preserves exact check-to-action tying in computeSpaceViewGeometry for both <= 32 and > 32 open actions", () => {
    const spaceId = "sp_many_actions" as SpaceId;
    // Goal 0 has 18 checks in unsorted tone order (exercises > 16 sort path),
    // Goal 1 has 6 checks in unsorted tone order (exercises <= 16 insertion-sort path).
    const unsortedManyTones: Array<OrbitRingTone> = [
      "wait",
      "bad",
      "ok",
      "you",
      "run",
      "wait",
      "ok",
      "bad",
      "run",
      "you",
      "ok",
      "wait",
      "bad",
      "run",
      "you",
      "ok",
      "wait",
      "bad",
    ];
    const g0 = makeGoal("g0", spaceId, unsortedManyTones);
    const g1 = makeGoal("g1", spaceId, ["wait", "ok", "bad", "run", "you", "ok"]);

    // 40 open actions (> 32 indexed threshold): mix direct checkId matches and goalId fallback actions.
    const actions: Array<OrbitActionModel> = [];
    for (let i = 0; i < 40; i += 1) {
      const targetGoal = i % 2 === 0 ? g0 : g1;
      const directCheck = i % 3 === 0 ? targetGoal.checks[i % targetGoal.checks.length]!.id : null;
      actions.push(
        makeAction(`act_${i}`, spaceId, {
          kind: i % 4 === 0 ? "failed" : "approval",
          urgency: 100 + i,
          goalId: targetGoal.id,
          checkId: directCheck,
        }),
      );
    }

    const space = makeSpace(spaceId, "Dense Actions", { goals: [g0, g1], actions });
    const metrics = computeOrbitMetrics(1440, 900);

    // Reference tying using the exact original `every.find(...)` specification.
    const expectedTied = new Map<
      string,
      { readonly ringIndex: number; readonly checkId: GoalCheckId }
    >();
    [g0, g1].forEach((goal, k) => {
      const ordered = [...goal.checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
      ordered.forEach((check) => {
        const match = actions.find((x) => {
          if (expectedTied.has(x.id)) return false;
          if (x.checkId !== null) return x.checkId === check.id;
          return x.goalId === goal.id && !check.met;
        });
        if (match) expectedTied.set(match.id, { ringIndex: k, checkId: check.id });
      });
    });

    const geomGoals = computeSpaceViewGeometry(space, metrics, "goals", 0, null);
    const geomActions = computeSpaceViewGeometry(space, metrics, "actions", 0, null);
    const geomThreads = computeSpaceViewGeometry(space, metrics, "threads", 0, null);

    expect(geomGoals.center).toEqual(geomActions.center);
    expect(geomActions.center).toEqual(geomThreads.center);

    for (const placed of geomGoals.actions) {
      const exp = expectedTied.get(placed.action.id);
      if (exp) {
        expect(placed.ringIndex).toBe(exp.ringIndex);
        expect(placed.tiedCheckId).toBe(exp.checkId);
      } else {
        expect(placed.ringIndex).toBeNull();
        expect(placed.tiedCheckId).toBeNull();
      }
    }

    // Untied checks on the Goals tab produce ticks, and tied checks do not.
    const tiedCheckIds = new Set([...expectedTied.values()].map((v) => v.checkId));
    const expectedTickCount =
      g0.checks.filter((c) => !tiedCheckIds.has(c.id)).length +
      g1.checks.filter((c) => !tiedCheckIds.has(c.id)).length;
    expect(geomGoals.ticks).toHaveLength(expectedTickCount);
  });

  it("keeps root goal rings, action fan outer radius, and SVG arc builders consistent across goal states", () => {
    const metrics = computeOrbitMetrics(1440, 900);
    const discSize = computeSpaceDiscSize(metrics, 1, 1);
    const sid = "sp_rings" as SpaceId;

    // Mix of achieved and open goals: open goals win (capped at 3).
    const mixed = makeSpace(sid, "Mixed", {
      goals: [
        makeGoal("g_ach", sid, ["ok", "ok"], "achieved"),
        makeGoal("g_o1", sid, ["ok", "run"], "active"),
        makeGoal("g_o2", sid, ["you", "wait"], "active"),
        makeGoal("g_o3", sid, ["bad", "ok"], "active"),
        makeGoal("g_o4", sid, ["run", "run"], "active"),
      ],
      actions: [
        makeAction("a1", sid),
        makeAction("a2", sid),
        makeAction("a3", sid),
        makeAction("a4", sid),
      ],
    });
    const mixedRings = computeRootGoalRings(mixed, discSize, metrics, 1);
    expect(mixedRings.map((r) => r.goal.id)).toEqual(["g_o1", "g_o2", "g_o3"]);

    // All achieved: falls back to first 3 achieved goals.
    const allAchieved = makeSpace(sid, "Done", {
      goals: [
        makeGoal("a_0", sid, ["ok"], "achieved"),
        makeGoal("a_1", sid, ["ok"], "achieved"),
        makeGoal("a_2", sid, ["ok"], "achieved"),
        makeGoal("a_3", sid, ["ok"], "achieved"),
      ],
      actions: [makeAction("a1", sid)],
    });
    const achievedRings = computeRootGoalRings(allAchieved, discSize, metrics, 1);
    expect(achievedRings.map((r) => r.goal.id)).toEqual(["a_0", "a_1", "a_2"]);

    // Action fan outer clearance matches last ring radius + reach exactly.
    const center = [300, 450] as const;
    const fan = computeActionFanPlacements(
      mixed,
      center,
      discSize,
      metrics,
      1,
      false,
      0,
      true,
      [720, 450],
    );
    expect(fan.marks).toHaveLength(2);
    expect(fan.overflowCount).toBe(2);
    const expectedR = mixedRings[2]!.radius + 4.6 * metrics.u;
    for (const m of fan.marks) {
      expect(Math.hypot(m.offset[0], m.offset[1])).toBeCloseTo(expectedR, 6);
    }

    // SVG arc builders format radii consistently across single-segment full circles and multi-segment rings.
    const fullCircle = buildRingSegmentArcs(100, 200, 42.5, allAchieved.goals[0]!.segments, 15, 6);
    expect(fullCircle).toHaveLength(1);
    expect(fullCircle[0]!.isFullCircle).toBe(true);
    expect(fullCircle[0]!.d).toBe(
      describeArcPath(
        100,
        200,
        42.5,
        -Math.PI / 2 + (15 * Math.PI) / 180,
        -Math.PI / 2 + (15 * Math.PI) / 180 + Math.PI * 2,
      ),
    );

    const clusterArcs = buildClusterArcSegments([720, 450], ORBITS[2] * metrics.u, [
      { screen: [720 + ORBITS[2] * metrics.u, 450], gap: 14 },
      {
        screen: [
          720 + ORBITS[2] * metrics.u * Math.cos(0.4),
          450 + ORBITS[2] * metrics.u * Math.sin(0.4),
        ],
        gap: 20,
      },
    ]);
    expect(clusterArcs).toHaveLength(1);
    expect(clusterArcs[0]).toContain(
      `A ${(ORBITS[2] * metrics.u).toFixed(2)} ${(ORBITS[2] * metrics.u).toFixed(2)}`,
    );
  });

  it("preserves copied <=32 rects and metrics in RectIndex.copyFrom when an active grid later surpasses the threshold", () => {
    const src = new RectIndex(1440, 900, 7);
    const srcRects: Array<OrbitRect> = [];
    for (let i = 0; i < 20; i += 1) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const rect: OrbitRect = {
        left: 60 + col * 260,
        top: 60 + row * 190,
        right: 110 + col * 260,
        bottom: 100 + row * 190,
      };
      srcRects.push(rect);
      src.addRect(rect.left, rect.top, rect.right, rect.bottom);
    }

    // Activate dst's spatial grid (> 32 rects) with unrelated boxes, then copy <= 32 grid-less src.
    const dst = new RectIndex(1440, 900, 7);
    for (let i = 0; i < 40; i += 1) {
      const x = 180 + (i % 8) * 140;
      const y = 140 + Math.floor(i / 8) * 150;
      dst.addRect(x, y, x + 15, y + 15);
    }
    dst.copyFrom(src);
    expect(dst.rectCount).toBe(20);

    // Grow dst past the 32-rect linear threshold so overlaps() switches to the spatial grid.
    const extraRects: Array<OrbitRect> = [];
    for (let i = 0; i < 20; i += 1) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const rect: OrbitRect = {
        left: 165 + col * 260,
        top: 135 + row * 190,
        right: 205 + col * 260,
        bottom: 165 + row * 190,
      };
      extraRects.push(rect);
      dst.addRect(rect.left, rect.top, rect.right, rect.bottom);
    }
    expect(dst.rectCount).toBe(40);

    const reference = new RectIndex(1440, 900, 7);
    reference.addRects(srcRects);
    reference.addRects(extraRects);

    // Every single rect originally copied from src (and every added rect) must remain indexed.
    for (const r of [...srcRects, ...extraRects]) {
      expect(dst.overlaps(r.left + 2, r.top + 2, r.right - 2, r.bottom - 2)).toBe(true);
      expect(dst.overlaps(r.right + 6.5, r.top, r.right + 10, r.bottom)).toBe(true);
    }
    for (let gx = 0; gx < 12; gx += 1) {
      for (let gy = 0; gy < 10; gy += 1) {
        const l = gx * 120;
        const t = gy * 90;
        expect(dst.overlaps(l, t, l + 24, t + 24)).toBe(reference.overlaps(l, t, l + 24, t + 24));
      }
    }

    // Verify copyFrom copies pad, padMargin, invCellW, and invCellH for both linear and grid sources.
    const wideLinear = new RectIndex(3000, 2000, 18);
    wideLinear.addRect(2600, 1700, 2640, 1740);
    for (let i = 0; i < 9; i += 1) {
      wideLinear.addRect(100 + i * 80, 100, 120 + i * 80, 120);
    }

    const wideGrid = new RectIndex(3000, 2000, 18);
    wideGrid.addRect(2600, 1700, 2640, 1740);
    for (let i = 0; i < 38; i += 1) {
      wideGrid.addRect(
        100 + (i % 10) * 80,
        100 + Math.floor(i / 10) * 80,
        120 + (i % 10) * 80,
        120 + Math.floor(i / 10) * 80,
      );
    }

    for (const source of [wideLinear, wideGrid]) {
      const dstDifferentMetrics = new RectIndex(400, 300, 0);
      for (let i = 0; i < 36; i += 1) {
        dstDifferentMetrics.addRect(i * 10, 10, i * 10 + 5, 15);
      }
      dstDifferentMetrics.copyFrom(source);
      expect(dstDifferentMetrics.pad).toBe(source.pad);
      expect(dstDifferentMetrics.padMargin).toBe(source.padMargin);
      expect(dstDifferentMetrics.invCellW).toBe(source.invCellW);
      expect(dstDifferentMetrics.invCellH).toBe(source.invCellH);

      if (dstDifferentMetrics.rectCount <= 32) {
        for (let i = 0; i < 25; i += 1) {
          dstDifferentMetrics.addRect(50 + i * 30, 500, 60 + i * 30, 510);
        }
      }
      // 12px away from (2640, 1740): overlaps with copied pad=18, would fail with old pad=0 or old 400x300 grid.
      expect(dstDifferentMetrics.overlaps(2652, 1710, 2660, 1720)).toBe(true);
      expect(dstDifferentMetrics.overlaps(2660, 1710, 2670, 1720)).toBe(false);
    }

    // End-to-end carry regression: virtual-desktop baseIndex has <= 32 rects (4 saved spaces = 12 rects)
    // while trial missing units push trialIndex past 32 rects across multiple landing trials.
    const world = buildCrowdedWorld(16, []);
    const metrics = computeOrbitMetrics(1440, 900);
    const places: Record<string, OrbitPlace> = {
      sp_0: { x: 29.5, y: 0, t: 4000 },
      sp_1: { x: -29.5, y: 0, t: 3000 },
      sp_2: { x: 29.5, y: 14, t: 2000 },
      sp_3: { x: -29.5, y: -14, t: 1000 },
    };
    const laid = computeOrbitLayout({
      world,
      metrics,
      level: "root",
      layoutMode: "",
      places,
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });
    const targetUnit = laid.units.find((u) => u.id === "sp_10")!;
    const blockedUnit = laid.units.find((u) => u.id === "sp_0")!;
    const carry = evaluateCarryDrop({
      laid,
      world,
      dragKind: "space",
      unitId: targetUnit.id,
      spaceId: targetUnit.id as SpaceId,
      fromClusterId: null,
      pointerScreen: blockedUnit.anchorScreen,
      startScreen: targetUnit.anchorScreen,
      layoutMode: "",
      places,
    });
    if (!carry.willSnapBack && carry.landWorld) {
      const k = metrics.k || 1;
      const nextPlaces: Record<string, OrbitPlace> = { ...places };
      for (const u of laid.units) {
        if (!nextPlaces[u.id] && u.id !== targetUnit.id) {
          nextPlaces[u.id] = { x: u.anchorWorld.x / k, y: u.anchorWorld.y / k, t: 0 };
        }
      }
      nextPlaces[targetUnit.id] = {
        x: carry.landWorld.x / k,
        y: carry.landWorld.y / k,
        t: Number.MAX_SAFE_INTEGER - 1,
      };
      const committed = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places: nextPlaces,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        fixedLod: laid.lod,
      });
      assertNoUnitOverlaps(committed.units);
    }
  });

  it("eliminates toFixed(2) first-insert dependence in NEARBY_CACHE and keeps obNearby pure", () => {
    const pA = { x: 29.501, y: -4.001 };
    const pB = { x: 29.504, y: -4.004 };
    expect(pA.x.toFixed(2)).toBe(pB.x.toFixed(2));
    expect(pA.y.toFixed(2)).toBe(pB.y.toFixed(2));

    expect(nearbyCacheKey(pA, 0)).not.toBe(nearbyCacheKey(pB, 0));
    expect(nearbyCacheKey(pA, 15.501)).not.toBe(nearbyCacheKey(pA, 15.504));
    expect(nearbyCacheKey({ x: 29.5, y: -0 }, 0)).not.toBe(nearbyCacheKey({ x: 29.5, y: 0 }, 0));

    NEARBY_CACHE.clear();
    const coldB = Array.from(obNearby(pB, 0));

    NEARBY_CACHE.clear();
    const warmA = Array.from(obNearby(pA, 0));
    const warmB = Array.from(obNearby(pB, 0));

    expect(warmB).toEqual(coldB);
    expect(warmB.slice(0, 18)).not.toEqual(warmA.slice(0, 18));

    for (const pt of [pA, pB, { x: 29.5, y: -0 }]) {
      const full = obNearby(pt, 0);
      const first = firstNearbyPoint(pt, 0);
      expect(first).not.toBeNull();
      expect(first!.x).toBe(full[0]);
      expect(first!.y).toBe(full[1]);
    }

    const world = buildCrowdedWorld(6, []);
    const metrics = computeOrbitMetrics(1440, 900);
    const places: Record<string, OrbitPlace> = {
      sp_0: { x: pB.x, y: pB.y, t: 2000 },
      sp_1: { x: pB.x, y: pB.y, t: 1000 },
    };

    NEARBY_CACHE.clear();
    const coldLayout = computeOrbitLayout({
      world,
      metrics,
      level: "root",
      layoutMode: "",
      places,
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });

    NEARBY_CACHE.clear();
    obNearby(pA, 0);
    const primedLayout = computeOrbitLayout({
      world,
      metrics,
      level: "root",
      layoutMode: "",
      places,
      order: [],
      focusedUnitId: null,
      focusedSpaceId: null,
    });

    expect(primedLayout).toEqual(coldLayout);
  });

  it("never serves stale carry landing results across kept, t, dragKind, excludedSpaceId, free/lost, footprints, or sub-0.01 coordinates", () => {
    const metrics = computeOrbitMetrics(1440, 900);

    // 1. kept change
    {
      const world = buildCrowdedWorld(3, []);
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: [],
      });
      const dragged = laid.units.find((u) => u.id === "sp_0")!;
      const targetPx = obPx({ x: 48, y: 0 }, laid.frame, metrics);
      const openDrop = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: dragged.id,
        spaceId: dragged.id as SpaceId,
        fromClusterId: null,
        pointerScreen: targetPx,
        startScreen: dragged.anchorScreen,
        layoutMode: "",
        places: {},
        kept: [],
      });
      expect(openDrop.willSnapBack).toBe(false);
      expect(openDrop.landWorld).not.toBeNull();

      const blockingKept: ReadonlyArray<OrbitRect> = [
        { left: 0, top: 0, right: metrics.W, bottom: metrics.H },
      ];
      const blockedDrop = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: dragged.id,
        spaceId: dragged.id as SpaceId,
        fromClusterId: null,
        pointerScreen: targetPx,
        startScreen: dragged.anchorScreen,
        layoutMode: "",
        places: {},
        kept: blockingKept,
      });
      expect(blockedDrop.willSnapBack).toBe(true);
      expect(blockedDrop.landWorld).toBeNull();
    }

    // 2. places[k].t priority change (same x/y and laid anchors, swapped timestamps)
    {
      const world = buildCrowdedWorld(9, [4, 4]);
      const placesAB: Record<string, OrbitPlace> = {
        grp_0: { x: 29.5, y: 0, t: 5000 },
        grp_1: { x: 29.5, y: 0, t: 1000 },
      };
      const placesBA: Record<string, OrbitPlace> = {
        grp_0: { x: 29.5, y: 0, t: 1000 },
        grp_1: { x: 29.5, y: 0, t: 5000 },
      };
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places: placesAB,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
      });
      const solo = laid.units.find((u) => u.id === "sp_8")!;
      const dropPx = obPx({ x: -48, y: 0 }, laid.frame, metrics);

      const dropSameOrder = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: solo.id,
        spaceId: solo.id as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: solo.anchorScreen,
        layoutMode: "",
        places: placesAB,
      });
      const dropSwappedT = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: solo.id,
        spaceId: solo.id as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: solo.anchorScreen,
        layoutMode: "",
        places: placesBA,
      });
      expect(dropSameOrder.willSnapBack).toBe(false);
      expect(dropSwappedT.willSnapBack).toBe(true);
      expect(dropSwappedT.landWorld).toBeNull();
    }

    // 3. dragKind change with identical unitId/spaceId/fromClusterId
    {
      const world = buildCrowdedWorld(4, [3]);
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
      const cluster = laid.units.find((u) => u.id === "grp_0")!;
      const dropPx = obPx({ x: 48, y: 0 }, laid.frame, metrics);

      const asCluster = evaluateCarryDrop({
        laid,
        world,
        dragKind: "cluster",
        unitId: cluster.id,
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: cluster.anchorScreen,
        layoutMode: "",
        places: {},
      });
      const asSpace = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: cluster.id,
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: cluster.anchorScreen,
        layoutMode: "",
        places: {},
      });
      expect(asCluster.willSnapBack).toBe(false);
      expect(asCluster.landWorld).not.toBeNull();
      expect(asSpace.willSnapBack).toBe(true);
      expect(asSpace.landWorld).toBeNull();
    }

    // 4. excludedSpaceId change
    {
      const world = buildCrowdedWorld(4, [3]);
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
      const cluster = laid.units.find((u) => u.id === "grp_0")!;
      const dropPx = obPx({ x: 48, y: 0 }, laid.frame, metrics);

      const withoutExclude = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: cluster.id,
        spaceId: "sp_0" as SpaceId,
        fromClusterId: cluster.id,
        excludedSpaceId: null,
        pointerScreen: dropPx,
        startScreen: cluster.visibleMembers[0]!.screen,
        layoutMode: "",
        places: {},
      });
      const withExclude = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: cluster.id,
        spaceId: "sp_0" as SpaceId,
        fromClusterId: cluster.id,
        excludedSpaceId: "sp_0" as SpaceId,
        pointerScreen: dropPx,
        startScreen: cluster.visibleMembers[0]!.screen,
        layoutMode: "",
        places: {},
      });
      expect(withoutExclude.willSnapBack).toBe(true);
      expect(withExclude.willSnapBack).toBe(false);
      expect(withExclude.landWorld).not.toBeNull();
    }

    // 5. free / lost flag changes on identical anchors & memberIds
    {
      const sp0 = makeSpace("sp_0" as SpaceId, "A");
      const sp1 = makeSpace("sp_1" as SpaceId, "B");
      const world = makeWorld([sp0, sp1]);
      const places: Record<string, OrbitPlace> = {
        sp_0: { x: -38, y: 0, t: 1000 },
        sp_1: { x: 38, y: 0, t: 2000 },
      };
      const baseLaid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: [],
      });
      const sp1Unit = baseLaid.units.find((u) => u.id === "sp_1")!;
      // Keep only a tight pocket around sp_1's box (using top=1 / bottom=H-1 so no edge skirts are added)
      // that fits a single space but cannot hold both sp_0 and sp_1 simultaneously.
      const pad = 16;
      const pocketKept: ReadonlyArray<OrbitRect> = [
        { left: 0, top: 1, right: sp1Unit.box.left - pad, bottom: metrics.H - 1 },
        { left: sp1Unit.box.right + pad, top: 1, right: metrics.W, bottom: metrics.H - 1 },
        { left: 0, top: 1, right: metrics.W, bottom: sp1Unit.box.top - pad },
        { left: 0, top: sp1Unit.box.bottom + pad, right: metrics.W, bottom: metrics.H - 1 },
      ];
      // Place pointer outside join reach of sp_1 yet inside the pocket so landing displaces sp_1.
      const pointerPx = obPx({ x: 38, y: 5.5 }, baseLaid.frame, metrics);
      const sp0Unit = baseLaid.units.find((u) => u.id === "sp_0")!;

      const laidWithFree = baseLaid;
      const laidWithUnfree = {
        ...baseLaid,
        units: baseLaid.units.map((u) => (u.id === "sp_1" ? { ...u, free: false } : u)),
      };
      const laidWithLost = {
        ...baseLaid,
        units: baseLaid.units.filter((u) => u.id !== "sp_1"),
        lost: ["sp_1" as SpaceId],
      };

      const dropWhenFree = evaluateCarryDrop({
        laid: laidWithFree,
        world,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: pointerPx,
        startScreen: sp0Unit.anchorScreen,
        layoutMode: "",
        places,
        kept: pocketKept,
      });
      const dropWhenUnfree = evaluateCarryDrop({
        laid: laidWithUnfree,
        world,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: pointerPx,
        startScreen: sp0Unit.anchorScreen,
        layoutMode: "",
        places,
        kept: pocketKept,
      });
      const dropWhenLost = evaluateCarryDrop({
        laid: laidWithLost,
        world,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: pointerPx,
        startScreen: sp0Unit.anchorScreen,
        layoutMode: "",
        places,
        kept: pocketKept,
      });

      expect(dropWhenFree.joinTarget).toBeNull();
      expect(dropWhenFree.willSnapBack).toBe(true);
      expect(dropWhenUnfree.willSnapBack).toBe(false);
      expect(dropWhenUnfree.landWorld).not.toBeNull();
      expect(dropWhenLost.willSnapBack).toBe(false);
      expect(dropWhenLost.landWorld).not.toBeNull();
    }

    // 6. Footprint change (same ids, anchors, places, kept; spaces gain goals/actions/long name)
    {
      const smallNeighbor = makeSpace("sp_1" as SpaceId, "N");
      const compactDragged = makeSpace("sp_0" as SpaceId, "D");
      const compactWorld = makeWorld([compactDragged, smallNeighbor]);
      const places: Record<string, OrbitPlace> = {
        sp_0: { x: -38, y: 0, t: 1000 },
        sp_1: { x: -59.5, y: 0, t: 2000 },
      };
      const laid = computeOrbitLayout({
        world: compactWorld,
        metrics,
        level: "root",
        layoutMode: "",
        places,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: [],
      });
      const sp0Unit = laid.units.find((u) => u.id === "sp_0")!;
      const dropWorld = { x: 38, y: 0 };
      const dropPx = obPx(dropWorld, laid.frame, metrics);
      // Place a wall just past compact sp_0's right label edge (~158px) so compact sp_0 lands at dropWorld,
      // while an expanded sp_0 (long name + 3 goal rings + 3 actions, ~415px wide) overlaps the wall and must shift.
      const wallKept: ReadonlyArray<OrbitRect> = [
        { left: dropPx[0] + 180, top: 1, right: metrics.W, bottom: metrics.H - 1 },
      ];
      const compactDrop = evaluateCarryDrop({
        laid,
        world: compactWorld,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: sp0Unit.anchorScreen,
        layoutMode: "",
        places,
        kept: wallKept,
      });

      const expandedDragged = makeSpace(
        "sp_0" as SpaceId,
        "Very Long Space Name With Much Wider Footprint",
        {
          goals: [
            makeGoal("g0", "sp_0" as SpaceId, ["ok", "run"]),
            makeGoal("g1", "sp_0" as SpaceId, ["you", "bad"]),
            makeGoal("g2", "sp_0" as SpaceId, ["wait", "ok"]),
          ],
          actions: [
            makeAction("a0", "sp_0" as SpaceId),
            makeAction("a1", "sp_0" as SpaceId),
            makeAction("a2", "sp_0" as SpaceId),
          ],
        },
      );
      const expandedWorld = makeWorld([expandedDragged, smallNeighbor]);
      const expandedDrop = evaluateCarryDrop({
        laid,
        world: expandedWorld,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: dropPx,
        startScreen: sp0Unit.anchorScreen,
        layoutMode: "",
        places,
        kept: wallKept,
      });
      expect(compactDrop.willSnapBack).toBe(false);
      expect(compactDrop.landWorld).not.toBeNull();
      expect(
        Math.hypot(compactDrop.landWorld!.x - dropWorld.x, compactDrop.landWorld!.y - dropWorld.y),
      ).toBeLessThan(1.2);
      expect(expandedDrop.landWorld).not.toEqual(compactDrop.landWorld);
    }

    // 7. Sub-0.01 coordinate precision (previously collapsed by toFixed(2) rounding)
    {
      const world = buildCrowdedWorld(2, []);
      const laid = computeOrbitLayout({
        world,
        metrics,
        level: "root",
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: [],
      });
      const sp0 = laid.units.find((u) => u.id === "sp_0")!;
      const pxA = obPx({ x: 48, y: 0.001 }, laid.frame, metrics);
      const pxB = obPx({ x: 48, y: 0.004 }, laid.frame, metrics);

      const dropA = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: pxA,
        startScreen: sp0.anchorScreen,
        layoutMode: "",
        places: {},
        kept: [],
      });
      const dropB = evaluateCarryDrop({
        laid,
        world,
        dragKind: "space",
        unitId: "sp_0",
        spaceId: "sp_0" as SpaceId,
        fromClusterId: null,
        pointerScreen: pxB,
        startScreen: sp0.anchorScreen,
        layoutMode: "",
        places: {},
        kept: [],
      });
      expect(dropA.world.y.toFixed(2)).toBe(dropB.world.y.toFixed(2));
      expect(dropA.world.y).not.toBe(dropB.world.y);
      expect(dropA.landWorld).not.toBeNull();
      expect(dropB.landWorld).not.toBeNull();
      expect(dropB.landWorld!.y).not.toBe(dropA.landWorld!.y);
    }
  });
});
