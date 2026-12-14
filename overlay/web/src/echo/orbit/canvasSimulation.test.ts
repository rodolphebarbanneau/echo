import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createInitialSimState,
  snapshotAndSyncSim,
  stepOrStartSim,
  stopSimLoop,
  syncSimState,
} from "./canvasSimulation";
import { ORBIT_LOOSE_SPACE_ID, type OrbitFrame, type OrbitThreadModel } from "./orbitTypes";

const frame: OrbitFrame = { c: [100, 200], z: 1 };

function scene(x: number) {
  return {
    viewportKey: "viewport",
    targetFrame: frame,
    targetMembers: new Map([["one", { x, y: 2, s: 40, immediate: false }]]),
    dots: [],
    reducedMotion: false,
    isDragActive: false,
  };
}

function simulation() {
  const initial = scene(0);
  return createInitialSimState(initial.viewportKey, frame, initial.targetMembers, [], false);
}

describe("Orbit canvas motion", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("snaps on resize and removes departed members without mutating older renders", () => {
    const sim = simulation();
    const before = snapshotAndSyncSim(sim);
    const resized: OrbitFrame = { c: [200, 300], z: 2 };
    syncSimState(sim, { ...scene(10), viewportKey: "wider", targetFrame: resized });
    const after = snapshotAndSyncSim(sim);
    expect(before.frame).toEqual(frame);
    expect(before.members.get("one")?.x).toBe(0);
    expect(after.frame).toEqual(resized);
    expect(after.members.get("one")?.x).toBe(10);
    syncSimState(sim, { ...scene(20), targetMembers: new Map() });
    expect(snapshotAndSyncSim(sim).members.size).toBe(0);
    expect(after.members.size).toBe(1);
  });

  it("publishes the new positions when motion resumes with settled springs", () => {
    const requestAnimationFrame = vi.fn((_tick: FrameRequestCallback) => 42);
    vi.stubGlobal("window", { requestAnimationFrame });
    const sim = simulation();
    const publish = vi.fn();
    syncSimState(sim, { ...scene(90), reducedMotion: true });
    syncSimState(sim, scene(90));
    stepOrStartSim(sim, sim.viewportKey, new Map(), new Map(), publish);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    requestAnimationFrame.mock.calls[0]![0](16);
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ members: new Map([["one", { x: 90, y: 2, s: 40 }]]) }),
    );
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it("positions dots and hit targets before the first frame and skips unchanged SVG writes", () => {
    vi.stubGlobal("window", { requestAnimationFrame: () => 42 });
    const sim = simulation();
    const attrs = new Map<string, string>();
    const setAttribute = vi.fn((name: string, value: string) => {
      attrs.set(name, value);
    });
    const circle = {
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute,
    } as unknown as SVGCircleElement;
    const hit = { style: {} } as HTMLDivElement;
    const dots = new Map([["dot", circle]]);
    const hits = new Map([["dot", hit]]);
    syncSimState(sim, {
      ...scene(0),
      dots: [
        {
          key: "dot",
          unitId: "unit",
          spaceId: ORBIT_LOOSE_SPACE_ID,
          thread: {} as OrbitThreadModel,
          centerX: 5,
          centerY: 10,
          orbitRadius: 4,
          dotRadius: 1,
          speed: 1,
          phase: 0,
          dim: 1,
        },
      ],
    });
    const step = () => stepOrStartSim(sim, sim.viewportKey, dots, hits, vi.fn());
    step();
    expect(hit.style.transform).toBe("translate3d(9.0px, 10.0px, 0)");
    expect(Object.fromEntries(attrs)).toEqual({ cx: "9.0", cy: "10.0" });
    step();
    expect(setAttribute).toHaveBeenCalledTimes(2);
    sim.orbitElapsed = Math.PI;
    step();
    expect(hit.style.transform).toBe("translate3d(1.0px, 10.0px, 0)");
    expect(setAttribute).toHaveBeenCalledTimes(3);
  });

  it("owns one animation frame and cancels it when motion is reduced", () => {
    const requestAnimationFrame = vi.fn(() => 42);
    const cancelAnimationFrame = vi.fn();
    vi.stubGlobal("window", { requestAnimationFrame, cancelAnimationFrame });
    const sim = simulation();
    const step = () => stepOrStartSim(sim, sim.viewportKey, new Map(), new Map(), vi.fn());
    syncSimState(sim, scene(80));
    step();
    step();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    syncSimState(sim, { ...scene(80), reducedMotion: true });
    step();
    stopSimLoop(sim);
    expect(snapshotAndSyncSim(sim).members.get("one")?.x).toBe(80);
    expect(cancelAnimationFrame).toHaveBeenCalledExactlyOnceWith(42);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
  });
});
