/**
 * Deterministic performance benchmark for Echo's Orbit engine.
 *
 * Runs directly on Node 26+ against the production `overlay/web/src/echo/orbit/orbitEngine.ts`
 * implementation with zero external services or real user data.
 *
 * Usage:
 *   node scripts/performance/orbit.ts [--out <path>] [--sizes small,medium,large] [--samples <n>] [--warmup <n>]
 */
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { fileURLToPath } from "node:url";
import type { OrbitLaidResult } from "../../overlay/web/src/echo/orbit/orbitTypes.ts";
import { loadOrbitModules } from "./orbit/engine.ts";
import { createOrbitFixture, FIXTURE_SPECS, type FixtureSize } from "./orbit/fixtures.ts";
import { createDragSweep, runPerFrameGeometry, runSpaceView } from "./orbit/geometry.ts";
import { hashValue, measureScenario, type ScenarioMetrics } from "./orbit/measure.ts";
import { writeReport } from "./shared/report.ts";

export { ensureOrbitModuleHooks, loadOrbitModules } from "./orbit/engine.ts";
export {
  createOrbitFixture,
  type FixtureSize,
  type OrbitBenchmarkFixture,
} from "./orbit/fixtures.ts";
export type { TimingStats, ScenarioMetrics } from "./orbit/measure.ts";

export interface BenchmarkReport {
  readonly schemaVersion: 1;
  readonly benchmark: "orbit-engine";
  readonly timestamp: string;
  readonly runtime: {
    readonly nodeVersion: string;
    readonly v8Version: string;
    readonly platform: string;
    readonly arch: string;
    readonly cpuModel: string;
    readonly cpuCount: number;
    readonly totalMemoryBytes: number;
  };
  readonly fixtures: Readonly<Record<FixtureSize, string>>;
  readonly scenarios: ReadonlyArray<ScenarioMetrics>;
  readonly parityHash: string;
  readonly coldParityHash: string;
  readonly cacheParityOk: boolean;
}

function summarizeLaid(laid: OrbitLaidResult): unknown {
  return {
    unitCount: laid.unitCount,
    frame: laid.frame,
    lod: laid.lod,
    solo: laid.solo,
    rings: laid.rings,
    lost: laid.lost,
    focusedUnitId: laid.focusedUnitId,
    focusedSpaceId: laid.focusedSpaceId,
    units: laid.units.map((u) => ({
      id: u.id,
      kind: u.kind,
      memberIds: u.memberIds,
      overflowCount: u.overflowCount,
      overflowIds: u.overflowIds,
      orbitRadius: u.orbitRadius,
      anchorWorld: u.anchorWorld,
      anchorScreen: u.anchorScreen,
      headScreen: u.headScreen,
      plusScreen: u.plusScreen,
      arcStartAngle: u.arcStartAngle,
      arcEndAngle: u.arcEndAngle,
      free: u.free,
      sidestepped: u.sidestepped,
      box: u.box,
      feet: u.feet,
      dim: u.dim,
      focused: u.focused,
      visibleMembers: u.visibleMembers,
    })),
  };
}

export interface RunOptions {
  readonly sizes?: ReadonlyArray<FixtureSize>;
  readonly samplesOverride?: number | undefined;
  readonly warmupOverride?: number | undefined;
}

export async function runOrbitBenchmarks(options: RunOptions = {}): Promise<BenchmarkReport> {
  const { engine, colors, placement } = await loadOrbitModules();
  const sizes: ReadonlyArray<FixtureSize> = options.sizes ?? ["small", "medium", "large"];
  const clearCaches = () => {
    placement.NEARBY_CACHE.clear();
  };

  const fixtureDescriptions: Record<FixtureSize, string> = {
    small: FIXTURE_SPECS.small.description,
    medium: FIXTURE_SPECS.medium.description,
    large: FIXTURE_SPECS.large.description,
  };

  const scenarios: Array<ScenarioMetrics> = [];
  const quickMode = options.samplesOverride !== undefined && options.samplesOverride <= 2;

  for (const size of sizes) {
    const fixture = createOrbitFixture(size, engine, colors);
    const resolveWarmup = (base: number): number =>
      options.warmupOverride ?? (quickMode ? 1 : base);
    const resolveSamples = (base: number): number => options.samplesOverride ?? base;
    const resolveColdSamples = (base: number): number =>
      options.samplesOverride !== undefined ? Math.min(options.samplesOverride, base) : base;

    const layoutWarmSamples = resolveSamples(size === "large" ? 15 : size === "medium" ? 21 : 25);
    const layoutColdSamples = resolveColdSamples(
      size === "large" ? 9 : size === "medium" ? 11 : 15,
    );
    const layoutWarmup = resolveWarmup(size === "large" ? 3 : size === "medium" ? 4 : 5);
    const layoutMaxInner = quickMode
      ? size === "small"
        ? 4
        : 1
      : size === "small"
        ? 40
        : size === "medium"
          ? 8
          : 4;

    const geomWarmSamples = resolveSamples(size === "large" ? 21 : size === "medium" ? 25 : 31);
    const geomColdSamples = resolveColdSamples(size === "small" ? 11 : 9);
    const geomWarmup = resolveWarmup(size === "large" ? 4 : 5);

    const measureRootLayout = (scenario: string, runLayout: () => OrbitLaidResult) => {
      const measured = measureScenario({
        fixture: size,
        scenario,
        warmSamples: layoutWarmSamples,
        coldSamples: layoutColdSamples,
        warmupIterations: layoutWarmup,
        minInnerIterations: size === "small" ? 4 : 1,
        maxInnerIterations: layoutMaxInner,
        clearCaches,
        runOne: () => runLayout(),
        extractParity: (result) => summarizeLaid(result as OrbitLaidResult),
      });
      scenarios.push(measured.metrics);
      return measured.paritySample as OrbitLaidResult;
    };

    // 1. layout_free
    const runFree = () =>
      engine.computeOrbitLayout({
        world: fixture.world,
        metrics: fixture.metrics,
        level: "root",
        layoutMode: "",
        places: fixture.places,
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: fixture.kept,
      });
    const baseFreeLaid = measureRootLayout("layout_free", runFree);

    // 2. layout_needs
    const runNeeds = () =>
      engine.computeOrbitLayout({
        world: fixture.world,
        metrics: fixture.metrics,
        level: "root",
        layoutMode: "needs",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: fixture.kept,
      });
    measureRootLayout("layout_needs", runNeeds);

    // 3. layout_order
    const runOrder = () =>
      engine.computeOrbitLayout({
        world: fixture.world,
        metrics: fixture.metrics,
        level: "root",
        layoutMode: "order",
        places: {},
        order: fixture.order,
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: fixture.kept,
      });
    measureRootLayout("layout_order", runOrder);

    // 4. layout_focus (desktop focus camera + focused re-settlement)
    const runFocus = () =>
      engine.computeOrbitLayout({
        world: fixture.world,
        metrics: fixture.metrics,
        level: "root",
        layoutMode: "",
        places: fixture.places,
        order: [],
        focusedUnitId: fixture.focusTarget.unitId,
        focusedSpaceId: fixture.focusTarget.spaceId,
        kept: fixture.kept,
      });
    measureRootLayout("layout_focus", runFocus);

    // 5. layout_cluster_zoom
    const runClusterZoom = () =>
      engine.computeOrbitLayout({
        world: fixture.world,
        metrics: fixture.metrics,
        level: "cluster",
        clusterId: fixture.clusterZoomId,
        clusterPage: 0,
        layoutMode: "",
        places: {},
        order: [],
        focusedUnitId: null,
        focusedSpaceId: null,
        kept: fixture.kept,
      });
    const clusterZoomMinInner = size === "small" ? 6 : 2;
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "layout_cluster_zoom",
        warmSamples: geomWarmSamples,
        coldSamples: resolveColdSamples(size === "large" ? 11 : size === "medium" ? 13 : 15),
        warmupIterations: geomWarmup,
        minInnerIterations: clusterZoomMinInner,
        maxInnerIterations: quickMode
          ? clusterZoomMinInner
          : size === "small"
            ? 80
            : size === "medium"
              ? 40
              : 20,
        clearCaches,
        runOne: () => runClusterZoom(),
        extractParity: (r) => summarizeLaid(r as OrbitLaidResult),
      }).metrics,
    );

    // 6. drag_carry_sweep (live pointermove drag evaluation: space drag, join hover, tear-out drag, cluster drag)
    const runDragSweep = createDragSweep(engine, fixture, baseFreeLaid);
    const dragWarmSamples = resolveSamples(size === "large" ? 9 : size === "medium" ? 11 : 15);
    const dragColdSamples = resolveColdSamples(size === "large" ? 5 : size === "medium" ? 7 : 9);
    const dragWarmup = resolveWarmup(size === "small" ? 3 : 2);
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "drag_carry_sweep",
        warmSamples: dragWarmSamples,
        coldSamples: dragColdSamples,
        warmupIterations: dragWarmup,
        minInnerIterations: 1,
        maxInnerIterations: 1,
        clearCaches,
        runOne: (sampleIdx) => runDragSweep(sampleIdx),
      }).metrics,
    );

    // 7. per_frame_geometry (60fps render tick: springs, obPx, root goal rings, SVG ring arcs, action fans, cluster arcs, hit tests)
    const perFrameMinInner = size === "small" ? 25 : size === "medium" ? 12 : 6;
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "per_frame_geometry",
        warmSamples: geomWarmSamples,
        coldSamples: geomColdSamples,
        warmupIterations: geomWarmup,
        minInnerIterations: perFrameMinInner,
        maxInnerIterations: quickMode
          ? perFrameMinInner
          : size === "small"
            ? 200
            : size === "medium"
              ? 100
              : 80,
        clearCaches,
        runOne: () => runPerFrameGeometry(engine, fixture, baseFreeLaid),
      }).metrics,
    );

    // 8. space_view_geometry (Space View tabs + Goal View + ring segment arcs + Action Corner)
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "space_view_geometry",
        warmSamples: geomWarmSamples,
        coldSamples: geomColdSamples,
        warmupIterations: geomWarmup,
        minInnerIterations: 20,
        maxInnerIterations: quickMode ? 20 : size === "small" ? 200 : size === "medium" ? 100 : 80,
        clearCaches,
        runOne: () => runSpaceView(engine, fixture),
      }).metrics,
    );
  }

  const cpus = Os.cpus();
  const parityHash = hashValue(scenarios.map((s) => [s.fixture, s.scenario, s.outputHash]));
  const coldParityHash = hashValue(
    scenarios.map((s) => [s.fixture, s.scenario, s.cold.outputHash]),
  );
  const cacheParityOk = scenarios.every((s) => s.cacheParityOk);

  return {
    schemaVersion: 1,
    benchmark: "orbit-engine",
    timestamp: new Date().toISOString(),
    runtime: {
      nodeVersion: Process.version,
      v8Version: Process.versions.v8,
      platform: Process.platform,
      arch: Process.arch,
      cpuModel: cpus[0]?.model ?? "unknown",
      cpuCount: cpus.length,
      totalMemoryBytes: Os.totalmem(),
    },
    fixtures: fixtureDescriptions,
    scenarios,
    parityHash,
    coldParityHash,
    cacheParityOk,
  };
}

function parseCliArgs(argv: ReadonlyArray<string>): {
  readonly outPath: string | null;
  readonly sizes: ReadonlyArray<FixtureSize>;
  readonly samplesOverride: number | undefined;
  readonly warmupOverride: number | undefined;
} {
  let outPath: string | null = null;
  let sizes: ReadonlyArray<FixtureSize> = ["small", "medium", "large"];
  let samplesOverride: number | undefined;
  let warmupOverride: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--out" && argv[i + 1]) {
      outPath = argv[i + 1]!;
      i += 1;
    } else if (arg === "--sizes" && argv[i + 1]) {
      const parsed = argv[i + 1]!.split(",")
        .map((s) => s.trim())
        .filter((s): s is FixtureSize => s === "small" || s === "medium" || s === "large");
      if (parsed.length > 0) sizes = parsed;
      i += 1;
    } else if (arg === "--samples" && argv[i + 1]) {
      const n = Number.parseInt(argv[i + 1]!, 10);
      if (Number.isFinite(n) && n > 0) samplesOverride = n;
      i += 1;
    } else if (arg === "--warmup" && argv[i + 1]) {
      const n = Number.parseInt(argv[i + 1]!, 10);
      if (Number.isFinite(n) && n >= 0) warmupOverride = n;
      i += 1;
    }
  }
  return { outPath, sizes, samplesOverride, warmupOverride };
}

const isMain =
  Process.argv[1] !== undefined &&
  Path.resolve(Process.argv[1]) === Path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const opts = parseCliArgs(Process.argv.slice(2));
  const report = await runOrbitBenchmarks({
    sizes: opts.sizes,
    samplesOverride: opts.samplesOverride,
    warmupOverride: opts.warmupOverride,
  });
  const formatted = writeReport(opts.outPath ? Path.resolve(opts.outPath) : null, report);
  Process.stdout.write(formatted);
}
