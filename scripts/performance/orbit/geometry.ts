import type {
  OrbitLaidResult,
  OrbitScreenPoint,
} from "../../../overlay/web/src/echo/orbit/orbitTypes.ts";
import type { OrbitEngineModule } from "./engine.ts";
import type { OrbitBenchmarkFixture } from "./fixtures.ts";

function buildDragSweepPoints(
  laid: OrbitLaidResult,
  fixture: OrbitBenchmarkFixture,
  engine: OrbitEngineModule,
  count: number,
  phaseOffset: number,
): ReadonlyArray<OrbitScreenPoint> {
  const pts: Array<OrbitScreenPoint> = [];
  const center = laid.frame.c;
  const u = fixture.metrics.u;
  // Sweep across open orbits, crowded units, and cluster arcs.
  for (let i = 0; i < count; i += 1) {
    const t = i / count;
    const angle = -Math.PI * 0.85 + t * Math.PI * 1.7 + phaseOffset;
    const radiusU = 18 + ((i * 11 + Math.round(phaseOffset * 100)) % 52);
    const screen = engine.obPx(
      { x: Math.cos(angle) * radiusU, y: Math.sin(angle) * radiusU },
      laid.frame,
      fixture.metrics,
    );
    // Clamp inside visible canvas so landing trials run real settlement instead of trivial offscreen rejection.
    const sx = Math.max(4 * u, Math.min(fixture.metrics.W - 4 * u, screen[0]));
    const sy = Math.max(16 * u, Math.min(fixture.metrics.H - 16 * u, screen[1]));
    pts.push([sx, sy]);
  }
  // Include a near-target hit on the first unit so joinTarget path is exercised too.
  const targetMember = laid.units[0]?.visibleMembers[0];
  if (targetMember) {
    pts.push([
      targetMember.screen[0] + Math.cos(phaseOffset) * 2,
      targetMember.screen[1] + Math.sin(phaseOffset) * 2,
    ]);
  } else {
    pts.push([center[0] + 22 * u, center[1]]);
  }
  return pts;
}

export function createDragSweep(
  engine: OrbitEngineModule,
  fixture: OrbitBenchmarkFixture,
  baseFreeLaid: OrbitLaidResult,
) {
  const draggedUnit =
    baseFreeLaid.units.find((u) => u.id === fixture.dragTargetSpaceId) ??
    baseFreeLaid.units.find((u) => u.kind === "space") ??
    baseFreeLaid.units[0]!;
  const startScreen = draggedUnit.visibleMembers[0]?.screen ?? draggedUnit.anchorScreen;
  return (phaseIndex: number) => {
    // Unique deterministic phase offset per sample ensures each sample tests a distinct pointer position.
    const phase = 0.017 * (phaseIndex + 500);
    const pts = buildDragSweepPoints(baseFreeLaid, fixture, engine, 1, phase);
    const results = [];
    for (const pointerScreen of pts) {
      results.push(
        engine.evaluateCarryDrop({
          laid: baseFreeLaid,
          world: fixture.world,
          dragKind: "space",
          unitId: draggedUnit.id,
          spaceId: draggedUnit.visibleMembers[0]?.spaceId ?? fixture.dragTargetSpaceId,
          fromClusterId: null,
          pointerScreen,
          startScreen,
          layoutMode: "",
          places: fixture.places,
          kept: fixture.kept,
        }),
      );
    }
    // Exercise cluster tear-out drag and cluster-head drag.
    results.push(
      engine.evaluateCarryDrop({
        laid: baseFreeLaid,
        world: fixture.world,
        dragKind: "space",
        unitId: fixture.tearOutSource.clusterId,
        spaceId: fixture.tearOutSource.spaceId,
        fromClusterId: fixture.tearOutSource.clusterId,
        pointerScreen: [pts[0]![0] + 18, pts[0]![1] - 12],
        startScreen,
        layoutMode: "",
        places: fixture.places,
        kept: fixture.kept,
      }),
    );
    results.push(
      engine.evaluateCarryDrop({
        laid: baseFreeLaid,
        world: fixture.world,
        dragKind: "cluster",
        unitId: fixture.dragClusterId,
        spaceId: null,
        fromClusterId: null,
        pointerScreen: [pts[0]![0] - 14, pts[0]![1] + 16],
        startScreen,
        layoutMode: "",
        places: fixture.places,
        kept: fixture.kept,
      }),
    );
    return results;
  };
}

export function runPerFrameGeometry(
  engine: OrbitEngineModule,
  fixture: OrbitBenchmarkFixture,
  baseFreeLaid: OrbitLaidResult,
) {
  const frame = baseFreeLaid.frame;
  const metrics = fixture.metrics;
  let checksum = 0;
  const sampleOutput: Array<unknown> = [];

  const camX = engine.stepSpring(frame.c[0] - 8, 12, frame.c[0], 0.016, engine.SPRING);
  const camY = engine.stepSpring(frame.c[1] + 5, -9, frame.c[1], 0.016, engine.SPRING);
  const camZ = engine.stepSpring(1.06, -0.4, frame.z, 0.016, engine.SPRING);
  checksum += camX.value + camY.value + camZ.value;

  for (let ui = 0; ui < baseFreeLaid.units.length; ui += 1) {
    const unit = baseFreeLaid.units[ui]!;
    const stops: Array<{ readonly screen: OrbitScreenPoint; readonly gap: number }> = [];
    if (unit.headScreen) {
      stops.push({ screen: unit.headScreen, gap: 1.4 * metrics.u });
    }
    for (let mi = 0; mi < unit.visibleMembers.length; mi += 1) {
      const member = unit.visibleMembers[mi]!;
      const sx = engine.stepSpring(member.screen[0] - 2, 4, member.screen[0], 0.016);
      const sy = engine.stepSpring(member.screen[1] + 2, -4, member.screen[1], 0.016);
      const sc = engine.stepSpring(member.scale * 0.95, 0.2, member.scale, 0.016);
      const projected = engine.obPx(member.world, frame, metrics);
      const space = fixture.world.spacesById.get(member.spaceId);
      if (!space) continue;
      const rings = engine.computeRootGoalRings(space, member.size, metrics, member.scale);
      const ringArcs = rings.map((r) =>
        engine.buildRingSegmentArcs(
          projected[0],
          projected[1],
          r.radius,
          r.goal.segments,
          0,
          r.width,
        ),
      );
      const fan = engine.computeActionFanPlacements(
        space,
        projected,
        member.size,
        metrics,
        frame.z,
        unit.focused && mi === 0,
        baseFreeLaid.lod,
        member.world.x < 0,
        frame.c,
      );
      stops.push({ screen: projected, gap: member.outerRadius ?? member.size / 2 });
      checksum += sx.value + sy.value + sc.value + ringArcs.length + fan.marks.length;
      if (ui < 3) {
        sampleOutput.push({
          id: member.spaceId,
          rings: rings.map((r) => ({ id: r.goal.id, radius: r.radius, width: r.width })),
          ringArcs: ringArcs.map((list) => list.map((a) => a.d)),
          fan: {
            overflowCount: fan.overflowCount,
            pillSide: fan.pillSide,
            marks: fan.marks.map((m) => ({
              id: m.action.id,
              offset: m.offset,
              screen: m.screen,
              size: m.size,
              angle: m.angle,
            })),
          },
        });
      }
    }
    if (unit.plusScreen) {
      stops.push({ screen: unit.plusScreen, gap: 2.2 * metrics.u });
    }
    if (unit.kind === "cluster" && stops.length >= 2) {
      const clusterArcs = engine.buildClusterArcSegments(
        frame.c,
        unit.orbitRadius * metrics.u * frame.z,
        stops,
      );
      checksum += clusterArcs.length;
      if (ui < 3) sampleOutput.push({ clusterId: unit.id, clusterArcs });
    }
  }

  const probePt = baseFreeLaid.units[0]?.visibleMembers[0]?.screen ?? frame.c;
  const hit = engine.findNearestPlacedMember(
    baseFreeLaid.units,
    [probePt[0] + 6, probePt[1] - 4],
    4 * metrics.u,
  );
  const navR = engine.findSpatialNeighbor(
    baseFreeLaid.units,
    baseFreeLaid.units[0]?.id ?? null,
    1,
    0,
  );
  const navD = engine.findSpatialNeighbor(
    baseFreeLaid.units,
    baseFreeLaid.units[0]?.id ?? null,
    0,
    1,
  );

  return {
    checksum,
    hitId: hit?.member.spaceId ?? null,
    navR: navR?.id ?? null,
    navD: navD?.id ?? null,
    sampleOutput,
  };
}

export function runSpaceView(engine: OrbitEngineModule, fixture: OrbitBenchmarkFixture) {
  const space = fixture.spaceViewSpace;
  const metrics = fixture.metrics;
  const tabs = ["actions", "goals", "threads"] as const;
  const out = [];
  for (const tab of tabs) {
    const geom = engine.computeSpaceViewGeometry(space, metrics, tab, 0, null);
    const arcs = geom.rings.map((ring) =>
      engine.buildRingSegmentArcs(
        geom.center[0],
        geom.center[1],
        ring.radius,
        ring.goal.segments,
        0,
        ring.width,
      ),
    );
    out.push({
      tab,
      center: geom.center,
      discSize: geom.discSize,
      threadRadius: geom.threadRadius,
      threadDotRadius: geom.threadDotRadius,
      maxOuterExtent: geom.maxOuterExtent,
      rings: geom.rings.map((r) => ({ id: r.goal.id, r: r.radius, w: r.width, o: r.opacity })),
      arcs: arcs.map((list) => list.map((a) => a.d)),
      actions: geom.actions.map((a) => ({
        id: a.action.id,
        angle: a.angle,
        screen: a.screen,
        ringIndex: a.ringIndex,
        tiedCheckId: a.tiedCheckId,
      })),
      ticks: geom.ticks.map((t) => ({
        checkId: t.check.id,
        angle: t.angle,
        screen: t.screen,
      })),
    });
  }
  const focusGoal = space.goals[space.goals.length - 1] ?? null;
  const focusedGeom = engine.computeSpaceViewGeometry(
    space,
    metrics,
    "goals",
    0,
    focusGoal?.id ?? null,
  );
  const corner = engine.computeActionCornerGeometry(
    metrics,
    space.goals[0] ?? null,
    space.goals[0]?.checks[2]?.id ?? null,
  );
  return {
    out,
    focusedWindowStart: focusedGeom.visibleGoalWindowStart,
    focusedRingCount: focusedGeom.rings.length,
    corner,
  };
}
