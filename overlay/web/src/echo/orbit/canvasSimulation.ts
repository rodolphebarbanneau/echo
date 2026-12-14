import type { Dispatch, SetStateAction } from "react";
import { SPRING, stepSpring } from "./orbitEngine";
import type { OrbitFrame, OrbitSpaceNodeId, OrbitThreadModel } from "./orbitTypes";

export interface SpringTargetEntry {
  readonly x: number;
  readonly y: number;
  readonly s: number;
  readonly immediate: boolean;
}

export interface SpringSnapshotMember {
  readonly x: number;
  readonly y: number;
  readonly s: number;
}

export interface SpringRenderSnapshot {
  readonly viewportKey: string;
  readonly frame: OrbitFrame;
  readonly members: ReadonlyMap<string, SpringSnapshotMember>;
}

const SPRING_EPS = 0.02;

interface SpringPointState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  s: number;
  vs: number;
}

interface SpringFrameState {
  cx: number;
  cy: number;
  z: number;
  vcx: number;
  vcy: number;
  vz: number;
}

export interface OrbitDotEntry {
  readonly key: string;
  readonly unitId: string;
  readonly spaceId: OrbitSpaceNodeId;
  readonly thread: OrbitThreadModel;
  readonly centerX: number;
  readonly centerY: number;
  readonly orbitRadius: number;
  readonly dotRadius: number;
  readonly speed: number;
  readonly phase: number;
  readonly dim: number;
}

export interface OrbitSimState {
  viewportKey: string;
  publishedViewportKey: string;
  frame: SpringFrameState;
  targetFrame: OrbitFrame;
  members: Map<string, SpringPointState>;
  targetMembers: ReadonlyMap<string, SpringTargetEntry>;
  dots: ReadonlyArray<OrbitDotEntry>;
  reducedMotion: boolean;
  orbitElapsed: number;
  rafId: number;
  lastTs: number;
  hadActiveSpring: boolean;
  needsPublishSnapshot: boolean;
}

function createSnapshotFromSim(sim: OrbitSimState): SpringRenderSnapshot {
  const members = new Map<string, SpringSnapshotMember>();
  for (const [id, s] of sim.members) {
    members.set(id, { x: s.x, y: s.y, s: s.s });
  }
  return {
    viewportKey: sim.viewportKey,
    frame: { c: [sim.frame.cx, sim.frame.cy], z: sim.frame.z },
    members,
  };
}

function isSimSpringActive(sim: OrbitSimState): boolean {
  if (sim.reducedMotion) return false;
  const f = sim.frame;
  const tf = sim.targetFrame;
  if (
    Math.abs(f.cx - tf.c[0]) > SPRING_EPS ||
    Math.abs(f.cy - tf.c[1]) > SPRING_EPS ||
    Math.abs(f.z - tf.z) > 0.002 ||
    Math.abs(f.vcx) > SPRING_EPS ||
    Math.abs(f.vcy) > SPRING_EPS ||
    Math.abs(f.vz) > 0.002
  ) {
    return true;
  }
  for (const [id, tgt] of sim.targetMembers) {
    const cur = sim.members.get(id);
    if (!cur) continue;
    if (
      Math.abs(cur.x - tgt.x) > SPRING_EPS ||
      Math.abs(cur.y - tgt.y) > SPRING_EPS ||
      Math.abs(cur.s - tgt.s) > SPRING_EPS ||
      Math.abs(cur.vx) > SPRING_EPS ||
      Math.abs(cur.vy) > SPRING_EPS ||
      Math.abs(cur.vs) > SPRING_EPS
    ) {
      return true;
    }
  }
  return false;
}

function applyOrbitCanvasDotsToDom(
  dots: ReadonlyArray<OrbitDotEntry>,
  springs: ReadonlyMap<string, SpringPointState>,
  elapsed: number,
  dotElMap: ReadonlyMap<string, SVGCircleElement>,
  dotHitMap: ReadonlyMap<string, HTMLDivElement>,
): void {
  for (const dot of dots) {
    const live = springs.get(dot.spaceId);
    const cx = live ? live.x : dot.centerX;
    const cy = live ? live.y : dot.centerY;
    const angle = dot.phase + elapsed * dot.speed;
    const dx = (cx + dot.orbitRadius * Math.cos(angle)).toFixed(1);
    const dy = (cy + dot.orbitRadius * Math.sin(angle)).toFixed(1);
    const el = dotElMap.get(dot.key);
    if (el) {
      if (el.getAttribute("cx") !== dx) el.setAttribute("cx", dx);
      if (el.getAttribute("cy") !== dy) el.setAttribute("cy", dy);
    }
    const hitEl = dotHitMap.get(dot.key);
    if (hitEl) {
      hitEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
  }
}

export function snapshotAndSyncSim(sim: OrbitSimState): SpringRenderSnapshot {
  const snap = createSnapshotFromSim(sim);
  sim.publishedViewportKey = snap.viewportKey;
  sim.needsPublishSnapshot = false;
  return snap;
}

export function stepOrStartSim(
  sim: OrbitSimState,
  currentViewportKey: string,
  dotElMap: ReadonlyMap<string, SVGCircleElement>,
  dotHitMap: ReadonlyMap<string, HTMLDivElement>,
  setSpringSnapshot: Dispatch<SetStateAction<SpringRenderSnapshot>>,
): void {
  // Own both positions from the first layout effect so a spring render never
  // resets moving dots and their hit targets to their starting phase.
  if (sim.dots.length > 0) {
    applyOrbitCanvasDotsToDom(
      sim.dots,
      sim.members,
      sim.reducedMotion ? 0 : sim.orbitElapsed,
      dotElMap,
      dotHitMap,
    );
  }

  if (sim.reducedMotion) {
    stopSimLoop(sim);
    return;
  }

  const activeSpring = isSimSpringActive(sim);
  const hasOrbitingDots = sim.dots.length > 0;
  const needsSync = sim.publishedViewportKey !== currentViewportKey || sim.needsPublishSnapshot;
  if (activeSpring) {
    sim.hadActiveSpring = true;
  }
  if (activeSpring || hasOrbitingDots || needsSync) {
    startSimLoop(sim, dotElMap, dotHitMap, setSpringSnapshot);
  }
}

export function stopSimLoop(sim: OrbitSimState): void {
  if (sim.rafId !== 0) {
    window.cancelAnimationFrame(sim.rafId);
    sim.rafId = 0;
    sim.lastTs = 0;
  }
}

export function syncSimState(
  sim: OrbitSimState,
  params: {
    readonly viewportKey: string;
    readonly targetFrame: OrbitFrame;
    readonly targetMembers: ReadonlyMap<string, SpringTargetEntry>;
    readonly dots: ReadonlyArray<OrbitDotEntry>;
    readonly reducedMotion: boolean;
    readonly isDragActive: boolean;
  },
): void {
  const isViewportResize = sim.viewportKey !== params.viewportKey;
  // Reduced motion renders target positions directly. If they changed while
  // paused there may be no moving spring to replace the last animated frame.
  if (sim.reducedMotion && !params.reducedMotion) sim.needsPublishSnapshot = true;
  sim.viewportKey = params.viewportKey;
  sim.targetFrame = params.targetFrame;
  sim.targetMembers = params.targetMembers;
  sim.dots = params.dots;
  sim.reducedMotion = params.reducedMotion;

  if (params.reducedMotion || params.isDragActive || isViewportResize) {
    sim.frame.cx = params.targetFrame.c[0];
    sim.frame.cy = params.targetFrame.c[1];
    sim.frame.z = params.targetFrame.z;
    sim.frame.vcx = 0;
    sim.frame.vcy = 0;
    sim.frame.vz = 0;
  }

  for (const [id, tgt] of params.targetMembers) {
    const existing = sim.members.get(id);
    if (!existing || tgt.immediate || params.reducedMotion || isViewportResize) {
      sim.members.set(id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0, s: tgt.s, vs: 0 });
      if (!existing || isViewportResize) {
        sim.needsPublishSnapshot = true;
      }
    }
  }

  for (const existingId of sim.members.keys()) {
    if (!params.targetMembers.has(existingId)) {
      sim.members.delete(existingId);
    }
  }
}

export function createInitialSimState(
  viewportKey: string,
  targetFrame: OrbitFrame,
  targetMembers: ReadonlyMap<string, SpringTargetEntry>,
  dots: ReadonlyArray<OrbitDotEntry>,
  reducedMotion: boolean,
): OrbitSimState {
  const members = new Map<string, SpringPointState>();
  for (const [id, tgt] of targetMembers) {
    members.set(id, { x: tgt.x, y: tgt.y, vx: 0, vy: 0, s: tgt.s, vs: 0 });
  }
  return {
    viewportKey,
    publishedViewportKey: viewportKey,
    frame: {
      cx: targetFrame.c[0],
      cy: targetFrame.c[1],
      z: targetFrame.z,
      vcx: 0,
      vcy: 0,
      vz: 0,
    },
    targetFrame,
    members,
    targetMembers,
    dots,
    reducedMotion,
    orbitElapsed: 0,
    rafId: 0,
    lastTs: 0,
    hadActiveSpring: false,
    needsPublishSnapshot: false,
  };
}

function startSimLoop(
  sim: OrbitSimState,
  dotElMap: ReadonlyMap<string, SVGCircleElement>,
  dotHitMap: ReadonlyMap<string, HTMLDivElement>,
  setSpringSnapshot: Dispatch<SetStateAction<SpringRenderSnapshot>>,
): void {
  if (sim.rafId !== 0) return;
  sim.lastTs = 0;

  const tick = (now: number) => {
    sim.rafId = 0;
    const dtMs = sim.lastTs > 0 ? Math.min(64, Math.max(1, now - sim.lastTs)) : 16;
    const dtSec = Math.min(0.034, dtMs / 1000);
    sim.lastTs = now;

    let anySpringActive = false;

    // 1. Step camera frame spring
    const f = sim.frame;
    const tf = sim.targetFrame;
    const rx = stepSpring(f.cx, f.vcx, tf.c[0], dtSec, SPRING);
    const ry = stepSpring(f.cy, f.vcy, tf.c[1], dtSec, SPRING);
    const rz = stepSpring(f.z, f.vz, tf.z, dtSec, SPRING);
    f.cx = rx.value;
    f.vcx = rx.velocity;
    f.cy = ry.value;
    f.vcy = ry.velocity;
    f.z = rz.value;
    f.vz = rz.velocity;
    if (!rx.settled || !ry.settled || !rz.settled) {
      anySpringActive = true;
    }

    // 2. Step member discs, cluster heads, +N buttons, action marks & overflow marks
    for (const [id, tgt] of sim.targetMembers) {
      const s = sim.members.get(id);
      if (!s) continue;
      if (tgt.immediate) {
        s.x = tgt.x;
        s.y = tgt.y;
        s.s = tgt.s;
        s.vx = 0;
        s.vy = 0;
        s.vs = 0;
        continue;
      }
      const mx = stepSpring(s.x, s.vx, tgt.x, dtSec, SPRING);
      const my = stepSpring(s.y, s.vy, tgt.y, dtSec, SPRING);
      const ms = stepSpring(s.s, s.vs, tgt.s, dtSec, SPRING);
      s.x = mx.value;
      s.vx = mx.velocity;
      s.y = my.value;
      s.vy = my.velocity;
      s.s = ms.value;
      s.vs = ms.velocity;
      if (!mx.settled || !my.settled || !ms.settled) {
        anySpringActive = true;
      }
    }

    // 3. Advance orbiting working thread dots & hit wrappers via direct DOM updates (zero React re-renders)
    if (sim.dots.length > 0 && !sim.reducedMotion) {
      sim.orbitElapsed += dtMs * 0.33;
      applyOrbitCanvasDotsToDom(sim.dots, sim.members, sim.orbitElapsed, dotElMap, dotHitMap);
    }

    const shouldPublish =
      anySpringActive ||
      sim.hadActiveSpring ||
      sim.needsPublishSnapshot ||
      sim.publishedViewportKey !== sim.viewportKey;
    if (shouldPublish) {
      sim.hadActiveSpring = anySpringActive;
      sim.needsPublishSnapshot = false;
      sim.publishedViewportKey = sim.viewportKey;
      setSpringSnapshot(createSnapshotFromSim(sim));
    }

    if (anySpringActive || (sim.dots.length > 0 && !sim.reducedMotion)) {
      sim.rafId = window.requestAnimationFrame(tick);
    } else {
      sim.lastTs = 0;
    }
  };

  sim.rafId = window.requestAnimationFrame(tick);
}
