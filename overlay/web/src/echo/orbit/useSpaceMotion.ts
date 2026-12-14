import type { ActionId, GoalId } from "@echo/contracts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { buildRingSegmentArcs } from "./orbitEngine";
import type { OrbitGoalModel, OrbitThreadModel } from "./orbitTypes";

const ORBIT_THREAD_SPEED_RAD_PER_MS = 0.00017 * 0.33;
const SPACE_SPRING = 14;

interface RingSpring {
  r: number;
  vr: number;
  w: number;
  vw: number;
  o: number;
}

interface ActionSpring {
  x: number;
  vx: number;
  y: number;
  vy: number;
  s: number;
  vs: number;
  o: number;
}

interface ScalarSpring {
  v: number;
  vel: number;
}

interface SpaceSpringState {
  spaceId: string | null;
  discScale: ScalarSpring;
  threadOrbitR: ScalarSpring;
  rings: Map<GoalId, RingSpring>;
  actions: Map<ActionId, ActionSpring>;
  threadDots: Map<string, ScalarSpring>;
}

export interface SpaceSpringTargets {
  readonly spaceId: string;
  readonly center: readonly [number, number];
  readonly reducedMotion: boolean;
  readonly shouldAnimateThreads: boolean;
  readonly targetThreadOrbitR: number;
  readonly rings: ReadonlyArray<{
    readonly goalId: GoalId;
    readonly segments: OrbitGoalModel["segments"];
    readonly targetR: number;
    readonly targetW: number;
    readonly targetO: number;
  }>;
  readonly actions: ReadonlyArray<{
    readonly actionId: ActionId;
    readonly targetX: number;
    readonly targetY: number;
    readonly targetS: number;
    readonly targetO: number;
  }>;
  readonly ticks: ReadonlyArray<{
    readonly key: string;
    readonly goalId: GoalId;
    readonly angle: number;
  }>;
  readonly threads: ReadonlyArray<{
    readonly key: string;
    readonly status: OrbitThreadModel["status"];
    readonly basePhase: number;
    readonly targetDotR: number;
  }>;
}

function stepScalarSpring(spring: ScalarSpring, target: number, h: number): boolean {
  const delta = target - spring.v;
  if (Math.abs(delta) < 0.015 && Math.abs(spring.vel) < 0.08) {
    spring.v = target;
    spring.vel = 0;
    return false;
  }
  spring.vel += (SPACE_SPRING * SPACE_SPRING * delta - 2 * SPACE_SPRING * spring.vel) * h;
  spring.v += spring.vel * h;
  return true;
}

function stepCoord(
  val: number,
  vel: number,
  target: number,
  h: number,
): readonly [number, number, boolean] {
  const delta = target - val;
  if (Math.abs(delta) < 0.08 && Math.abs(vel) < 0.25) {
    return [target, 0, false];
  }
  const nextVel = vel + (SPACE_SPRING * SPACE_SPRING * delta - 2 * SPACE_SPRING * vel) * h;
  return [val + nextVel * h, nextVel, true];
}

function applySpaceSpringsToDom(
  springs: SpaceSpringState,
  targets: SpaceSpringTargets,
  elapsed: number,
  discScaleEl: HTMLDivElement | null,
  ringGroups: ReadonlyMap<GoalId, SVGGElement>,
  ringHits: ReadonlyMap<GoalId, SVGCircleElement>,
  tickButtons: ReadonlyMap<string, HTMLButtonElement>,
  actionWraps: ReadonlyMap<ActionId, HTMLDivElement>,
  actionButtons: ReadonlyMap<ActionId, HTMLButtonElement>,
  dotCircles: ReadonlyMap<string, SVGCircleElement>,
  dotButtons: ReadonlyMap<string, HTMLButtonElement>,
): void {
  const [cx, cy] = targets.center;

  if (discScaleEl) {
    discScaleEl.style.transform =
      Math.abs(springs.discScale.v - 1) < 0.001 ? "" : `scale(${springs.discScale.v.toFixed(4)})`;
  }

  for (const ring of targets.rings) {
    const sr = springs.rings.get(ring.goalId);
    if (!sr) continue;
    const g = ringGroups.get(ring.goalId);
    if (g) {
      g.style.opacity = sr.o.toFixed(3);
      const segEls = g.querySelectorAll<SVGElement>("[data-orbit-seg]");
      const arcs = buildRingSegmentArcs(cx, cy, sr.r, ring.segments, 0, sr.w);
      const strokeW = Math.max(0.5, sr.w).toFixed(2);
      for (let idx = 0; idx < arcs.length; idx += 1) {
        const segEl = segEls[idx];
        const arc = arcs[idx];
        if (!segEl || !arc) continue;
        segEl.setAttribute("stroke-width", strokeW);
        if (arc.isFullCircle) {
          segEl.setAttribute("r", Math.max(1, sr.r).toFixed(2));
        } else {
          segEl.setAttribute("d", arc.d);
        }
      }
    }
    const hit = ringHits.get(ring.goalId);
    if (hit) {
      hit.setAttribute("r", Math.max(1, sr.r).toFixed(2));
    }
  }

  for (const tick of targets.ticks) {
    const btn = tickButtons.get(tick.key);
    if (!btn) continue;
    const sr = springs.rings.get(tick.goalId);
    const r = sr ? sr.r : 0;
    const tx = cx + r * Math.cos(tick.angle);
    const ty = cy + r * Math.sin(tick.angle);
    btn.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
  }

  for (const action of targets.actions) {
    const sa = springs.actions.get(action.actionId);
    if (!sa) continue;
    const wrap = actionWraps.get(action.actionId);
    if (wrap) {
      wrap.style.transform = `translate3d(${sa.x.toFixed(1)}px, ${sa.y.toFixed(1)}px, 0)`;
      wrap.style.opacity = sa.o.toFixed(3);
    }
    const btn = actionButtons.get(action.actionId);
    if (btn) {
      const sz = Math.max(10, sa.s);
      btn.style.width = `${sz.toFixed(1)}px`;
      btn.style.height = `${sz.toFixed(1)}px`;
      btn.style.marginLeft = `${(-sz / 2).toFixed(1)}px`;
      btn.style.marginTop = `${(-sz / 2).toFixed(1)}px`;
    }
  }

  const threadR = springs.threadOrbitR.v;
  for (const thread of targets.threads) {
    const angle =
      thread.status === "working" && !targets.reducedMotion
        ? thread.basePhase + elapsed * ORBIT_THREAD_SPEED_RAD_PER_MS
        : thread.basePhase;
    const x = cx + threadR * Math.cos(angle);
    const y = cy + threadR * Math.sin(angle);
    const sd = springs.threadDots.get(thread.key);
    const dotR = sd ? sd.v : thread.targetDotR;

    const circle = dotCircles.get(thread.key);
    if (circle) {
      circle.setAttribute("cx", x.toFixed(1));
      circle.setAttribute("cy", y.toFixed(1));
      circle.setAttribute("r", Math.max(1, dotR).toFixed(2));
    }
    const btn = dotButtons.get(thread.key);
    if (btn) {
      btn.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
  }
}

export function useSpaceMotion(springTargets: SpaceSpringTargets, hidden: boolean) {
  const discScaleRef = useRef<HTMLDivElement | null>(null);
  const ringGroupRefs = useRef<Map<GoalId, SVGGElement>>(new Map());
  const ringHitRefs = useRef<Map<GoalId, SVGCircleElement>>(new Map());
  const tickButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const actionWrapRefs = useRef<Map<ActionId, HTMLDivElement>>(new Map());
  const actionButtonRefs = useRef<Map<ActionId, HTMLButtonElement>>(new Map());
  const dotCircleRefs = useRef<Map<string, SVGCircleElement>>(new Map());
  const dotButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const orbitElapsedRef = useRef(0);
  const springRafRef = useRef(0);
  const springLastTsRef = useRef(0);
  const springStateRef = useRef<SpaceSpringState>({
    spaceId: null,
    discScale: { v: 1, vel: 0 },
    threadOrbitR: { v: 0, vel: 0 },
    rings: new Map(),
    actions: new Map(),
    threadDots: new Map(),
  });
  const springTargetsRef = useRef<SpaceSpringTargets | null>(null);

  // Auto-sleeping critically-damped 60fps spring loop + DOM painter
  const startSpringLoop = useEffectEvent(() => {
    if (springRafRef.current !== 0) return;
    springLastTsRef.current = 0;

    const tick = (now: number) => {
      const targets = springTargetsRef.current;
      if (!targets) {
        springRafRef.current = 0;
        return;
      }
      const prevTs = springLastTsRef.current;
      const dt = prevTs > 0 ? Math.min(64, Math.max(1, now - prevTs)) : 16;
      springLastTsRef.current = now;
      const h = Math.min(0.034, dt / 1000);
      const fade = 1 - Math.exp(-dt / 130);
      const s = springStateRef.current;

      if (targets.shouldAnimateThreads) {
        orbitElapsedRef.current += dt;
      }

      let moving = targets.shouldAnimateThreads;
      if (stepScalarSpring(s.discScale, 1, h)) moving = true;
      if (stepScalarSpring(s.threadOrbitR, targets.targetThreadOrbitR, h)) moving = true;

      for (const ring of targets.rings) {
        const sr = s.rings.get(ring.goalId);
        if (!sr) continue;
        const [nr, nvr, mr] = stepCoord(sr.r, sr.vr, ring.targetR, h);
        const [nw, nvw, mw] = stepCoord(sr.w, sr.vw, ring.targetW, h);
        sr.r = nr;
        sr.vr = nvr;
        sr.w = nw;
        sr.vw = nvw;
        const doVal = ring.targetO - sr.o;
        if (Math.abs(doVal) > 0.008) {
          sr.o += doVal * fade;
          moving = true;
        } else {
          sr.o = ring.targetO;
        }
        if (mr || mw) moving = true;
      }

      for (const action of targets.actions) {
        const sa = s.actions.get(action.actionId);
        if (!sa) continue;
        const [nx, nvx, mx] = stepCoord(sa.x, sa.vx, action.targetX, h);
        const [ny, nvy, my] = stepCoord(sa.y, sa.vy, action.targetY, h);
        const [ns, nvs, ms] = stepCoord(sa.s, sa.vs, action.targetS, h);
        sa.x = nx;
        sa.vx = nvx;
        sa.y = ny;
        sa.vy = nvy;
        sa.s = ns;
        sa.vs = nvs;
        const doVal = action.targetO - sa.o;
        if (Math.abs(doVal) > 0.008) {
          sa.o += doVal * fade;
          moving = true;
        } else {
          sa.o = action.targetO;
        }
        if (mx || my || ms) moving = true;
      }

      for (const thread of targets.threads) {
        const sd = s.threadDots.get(thread.key);
        if (!sd) continue;
        if (stepScalarSpring(sd, thread.targetDotR, h)) moving = true;
      }

      applySpaceSpringsToDom(
        s,
        targets,
        orbitElapsedRef.current,
        discScaleRef.current,
        ringGroupRefs.current,
        ringHitRefs.current,
        tickButtonRefs.current,
        actionWrapRefs.current,
        actionButtonRefs.current,
        dotCircleRefs.current,
        dotButtonRefs.current,
      );

      if (moving) {
        springRafRef.current = window.requestAnimationFrame(tick);
      } else {
        springRafRef.current = 0;
        springLastTsRef.current = 0;
      }
    };

    springRafRef.current = window.requestAnimationFrame(tick);
  });

  // Synchronize spring state before paint so React re-renders never flash or snap geometry
  useLayoutEffect(() => {
    if (hidden) {
      if (springRafRef.current !== 0) {
        window.cancelAnimationFrame(springRafRef.current);
        springRafRef.current = 0;
      }
      return;
    }

    const s = springStateRef.current;
    const isFreshSpace = s.spaceId !== springTargets.spaceId;
    const [cx, cy] = springTargets.center;

    if (isFreshSpace) {
      s.spaceId = springTargets.spaceId;
      s.rings.clear();
      s.actions.clear();
      s.threadDots.clear();
      s.discScale = springTargets.reducedMotion ? { v: 1, vel: 0 } : { v: 0.84, vel: 0 };
      s.threadOrbitR = springTargets.reducedMotion
        ? { v: springTargets.targetThreadOrbitR, vel: 0 }
        : { v: springTargets.targetThreadOrbitR * 0.68, vel: 0 };
    }

    const activeRingIds = new Set(springTargets.rings.map((r) => r.goalId));
    for (const key of s.rings.keys()) {
      if (!activeRingIds.has(key)) s.rings.delete(key);
    }
    for (const ring of springTargets.rings) {
      const existing = s.rings.get(ring.goalId);
      if (!existing || springTargets.reducedMotion) {
        s.rings.set(
          ring.goalId,
          springTargets.reducedMotion
            ? { r: ring.targetR, vr: 0, w: ring.targetW, vw: 0, o: ring.targetO }
            : {
                r: ring.targetR * 0.62,
                vr: 0,
                w: ring.targetW * 0.72,
                vw: 0,
                o: 0.08,
              },
        );
      }
    }

    const activeActionIds = new Set(springTargets.actions.map((a) => a.actionId));
    for (const key of s.actions.keys()) {
      if (!activeActionIds.has(key)) s.actions.delete(key);
    }
    for (const action of springTargets.actions) {
      const existing = s.actions.get(action.actionId);
      if (!existing || springTargets.reducedMotion) {
        s.actions.set(
          action.actionId,
          springTargets.reducedMotion
            ? {
                x: action.targetX,
                vx: 0,
                y: action.targetY,
                vy: 0,
                s: action.targetS,
                vs: 0,
                o: action.targetO,
              }
            : {
                x: cx + (action.targetX - cx) * 0.45,
                vx: 0,
                y: cy + (action.targetY - cy) * 0.45,
                vy: 0,
                s: action.targetS * 0.55,
                vs: 0,
                o: 0.08,
              },
        );
      }
    }

    const activeThreadKeys = new Set(springTargets.threads.map((t) => t.key));
    for (const key of s.threadDots.keys()) {
      if (!activeThreadKeys.has(key)) s.threadDots.delete(key);
    }
    for (const thread of springTargets.threads) {
      const existing = s.threadDots.get(thread.key);
      if (!existing || springTargets.reducedMotion) {
        s.threadDots.set(
          thread.key,
          springTargets.reducedMotion
            ? { v: thread.targetDotR, vel: 0 }
            : { v: thread.targetDotR * 0.5, vel: 0 },
        );
      }
    }

    if (springTargets.reducedMotion) {
      s.discScale = { v: 1, vel: 0 };
      s.threadOrbitR = { v: springTargets.targetThreadOrbitR, vel: 0 };
    }

    springTargetsRef.current = springTargets;

    applySpaceSpringsToDom(
      s,
      springTargets,
      orbitElapsedRef.current,
      discScaleRef.current,
      ringGroupRefs.current,
      ringHitRefs.current,
      tickButtonRefs.current,
      actionWrapRefs.current,
      actionButtonRefs.current,
      dotCircleRefs.current,
      dotButtonRefs.current,
    );

    if (!springTargets.reducedMotion) {
      startSpringLoop();
    }
  });

  useEffect(() => {
    return () => {
      if (springRafRef.current !== 0) {
        window.cancelAnimationFrame(springRafRef.current);
        springRafRef.current = 0;
      }
    };
  }, []);

  return {
    discScaleRef,
    ringGroupRefs,
    ringHitRefs,
    tickButtonRefs,
    actionWrapRefs,
    actionButtonRefs,
    dotCircleRefs,
    dotButtonRefs,
  };
}
