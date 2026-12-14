/**
 * Self-contained deterministic performance benchmark for Echo's Orbit engine.
 *
 * Runs directly on Node 26+ against the production `overlay/web/src/echo/orbit/orbitEngine.ts`
 * implementation with zero external services or real user data.
 *
 * Usage:
 *   node scripts/performance/orbit.ts [--out <path>] [--sizes small,medium,large] [--samples <n>] [--warmup <n>]
 */
import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Module from "node:module";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { pathToFileURL, fileURLToPath } from "node:url";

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
} from "../../packages/contracts/src/index.ts";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitCluster,
  OrbitGoalModel,
  OrbitLaidResult,
  OrbitMetrics,
  OrbitPlace,
  OrbitRect,
  OrbitRingSegment,
  OrbitRingTone,
  OrbitScreenPoint,
  OrbitSpaceModel,
  OrbitSpaceNodeId,
  OrbitWorldModel,
} from "../../overlay/web/src/echo/orbit/orbitTypes.ts";

type OrbitEngineModule = typeof import("../../overlay/web/src/echo/orbit/orbitEngine.ts");
type OrbitColorsModule = typeof import("../../overlay/web/src/echo/orbit/orbitColors.ts");
type OrbitPlacementModule = typeof import("../../overlay/web/src/echo/orbit/orbitPlacement.ts");

const REPO_ROOT = Path.resolve(import.meta.dirname, "..", "..");
const OVERLAY_ECHO_ROOT = Path.join(REPO_ROOT, "overlay", "web", "src", "echo");

let hooksRegistered = false;

/**
 * Registers a minimal Node 26 resolve hook so extensionless relative imports inside
 * `overlay/web/src/echo` (e.g. `./orbitTypes`, `./orbitGeometry`, `../sidebar/outline`)
 * resolve directly to their `.ts` source files without a build step.
 */
export function ensureOrbitModuleHooks(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;
  Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !Path.extname(specifier) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentPath = fileURLToPath(context.parentURL);
        if (parentPath.startsWith(OVERLAY_ECHO_ROOT)) {
          const candidate = Path.resolve(Path.dirname(parentPath), `${specifier}.ts`);
          if (Fs.existsSync(candidate)) {
            return {
              url: pathToFileURL(candidate).href,
              shortCircuit: true,
            };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

export async function loadOrbitModules(): Promise<{
  readonly engine: OrbitEngineModule;
  readonly colors: OrbitColorsModule;
  readonly placement: OrbitPlacementModule;
}> {
  ensureOrbitModuleHooks();
  const engineUrl = pathToFileURL(Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitEngine.ts")).href;
  const colorsUrl = pathToFileURL(Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitColors.ts")).href;
  const placementUrl = pathToFileURL(
    Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitPlacement.ts"),
  ).href;
  const [engine, colors, placement] = (await Promise.all([
    import(engineUrl),
    import(colorsUrl),
    import(placementUrl),
  ])) as [OrbitEngineModule, OrbitColorsModule, OrbitPlacementModule];
  return { engine, colors, placement };
}

// ---------------------------------------------------------------------------
// Deterministic PRNG & Synthetic Fixture Builders
// ---------------------------------------------------------------------------

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRingSegments(
  checks: ReadonlyArray<OrbitCheckModel>,
  segRank: Readonly<Record<OrbitRingTone, number>>,
): ReadonlyArray<OrbitRingSegment> {
  if (checks.length === 0) return [];
  const ordered = [...checks].sort((a, b) => segRank[a.tone] - segRank[b.tone]);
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
    out.push({
      tone,
      startIndex,
      count: end - startIndex,
      total,
      checkIds,
    });
    startIndex = end;
  }
  return out;
}

const ACTION_KINDS: ReadonlyArray<ActionKind> = ["approval", "failed", "review", "input"];
const RING_TONES: ReadonlyArray<OrbitRingTone> = ["ok", "run", "you", "bad", "wait"];
const SPACE_COLORS: ReadonlyArray<string> = [
  "#ff6b3d",
  "#ffb000",
  "#10d67a",
  "#00b3ff",
  "#3d7bff",
  "#a64dff",
  "#ff3da6",
  "#14d1c4",
  "#84cc16",
  "#f43f5e",
];

const FIXTURE_SPACE_NAMES: ReadonlyArray<string> = [
  "Loftline",
  "Banter",
  "Accounting",
  "Wayfinder",
  "Harbor",
  "Kestrel",
  "Marigold",
  "Vesper",
  "Telemetry Core",
  "Checkout API",
  "Release Train",
  "Design System",
  "Billing Ledger",
  "Search Index",
  "Sync Engine",
  "Field Notes",
];

const ACTION_PROMPTS: ReadonlyArray<string> = [
  "Approve production database migration plan",
  "Review failing smoke check on macOS bundle",
  "Confirm API rate-limit threshold update",
  "Unblock deployment credentials check",
  "Validate workspace sync retry window",
  "Approve schema backfill batch size",
];

function makeSyntheticAction(
  id: string,
  spaceNodeId: OrbitSpaceNodeId,
  kind: ActionKind,
  ask: string,
  urgency: number,
  goalId: GoalId | null,
  checkId: GoalCheckId | null,
  colors: OrbitColorsModule,
): OrbitActionModel {
  const createdAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;
  const rawAction: Action = {
    id: id as ActionId,
    spaceId: spaceNodeId === "__loose__" ? null : (spaceNodeId as SpaceId),
    checkId,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `bench:${id}`,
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
    createdAt,
    resolvedAt: null,
  };
  return {
    id: id as ActionId,
    action: rawAction,
    spaceId: rawAction.spaceId,
    spaceNodeId,
    checkId,
    goalId,
    kind,
    tone: colors.actionKindToTone(kind),
    ask,
    summary: rawAction.summary,
    urgency,
    recommendedOptionId: null,
    environmentId: null,
    threadId: null,
    createdAt,
  };
}

function makeSyntheticGoal(
  id: string,
  spaceId: SpaceId,
  checkTones: ReadonlyArray<OrbitRingTone>,
  status: Goal["status"],
  colors: OrbitColorsModule,
): OrbitGoalModel {
  const createdAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;
  const rawGoal: Goal = {
    id: id as GoalId,
    spaceId,
    title: `Goal ${id}`,
    dueAt: null,
    closeMode: "all_checks",
    status,
    loopEnabled: false,
    loopSchedule: null,
    createdAt,
    achievedAt: status === "achieved" ? createdAt : null,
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
    segments: buildRingSegments(checks, colors.SEG_RANK),
    metCount: checks.filter((c) => c.met).length,
    totalCount: checks.length,
    openActionCount: 0,
    hasWorking: checks.some((c) => c.activity === "working"),
    hasWaiting: checks.some((c) => c.activity === "waiting_you"),
    hasFailed: checks.some((c) => c.activity === "stopped"),
  };
}

export type FixtureSize = "small" | "medium" | "large";

export interface OrbitBenchmarkFixture {
  readonly size: FixtureSize;
  readonly description: string;
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly portraitMetrics: OrbitMetrics;
  readonly places: Readonly<Record<string, OrbitPlace>>;
  readonly order: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<OrbitRect>;
  readonly focusTarget: { readonly unitId: string; readonly spaceId: OrbitSpaceNodeId };
  readonly clusterZoomId: string;
  readonly spaceViewSpace: OrbitSpaceModel;
  readonly dragTargetSpaceId: SpaceId;
  readonly dragClusterId: string;
  readonly tearOutSource: { readonly clusterId: string; readonly spaceId: SpaceId };
}

interface FixtureSpec {
  readonly size: FixtureSize;
  readonly description: string;
  readonly seed: number;
  readonly spaceCount: number;
  readonly clusterSizes: ReadonlyArray<number>;
  readonly nestedSubgroupSpec: ReadonlyArray<{
    readonly parentClusterIdx: number;
    readonly startOffset: number;
    readonly count: number;
  }>;
  readonly savedPlaceFraction: number;
}

const FIXTURE_SPECS: Readonly<Record<FixtureSize, FixtureSpec>> = {
  small: {
    size: "small",
    description: "8 spaces (1 cluster of 3, 4 standalone, 1 loose)",
    seed: 101,
    spaceCount: 7,
    clusterSizes: [3],
    nestedSubgroupSpec: [],
    savedPlaceFraction: 0.55,
  },
  medium: {
    size: "medium",
    description: "28 spaces (5 root clusters incl. 9-member overflow + 2 nested subgroups)",
    seed: 202,
    spaceCount: 27,
    clusterSizes: [9, 4, 3, 2, 2],
    nestedSubgroupSpec: [
      { parentClusterIdx: 0, startOffset: 1, count: 3 },
      { parentClusterIdx: 0, startOffset: 5, count: 2 },
    ],
    savedPlaceFraction: 0.65,
  },
  large: {
    size: "large",
    description:
      "76 spaces (10 root clusters incl. 18-member paged group + nested subgroups, LOD/lost stress)",
    seed: 303,
    spaceCount: 75,
    clusterSizes: [18, 9, 6, 5, 4, 4, 3, 3, 2, 2],
    nestedSubgroupSpec: [
      { parentClusterIdx: 0, startOffset: 2, count: 4 },
      { parentClusterIdx: 0, startOffset: 8, count: 3 },
      { parentClusterIdx: 1, startOffset: 1, count: 3 },
    ],
    savedPlaceFraction: 0.5,
  },
};

export function createOrbitFixture(
  size: FixtureSize,
  engine: OrbitEngineModule,
  colors: OrbitColorsModule,
): OrbitBenchmarkFixture {
  const spec = FIXTURE_SPECS[size];
  const rand = createPrng(spec.seed);
  const createdAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;

  const spaces: Array<OrbitSpaceModel> = [];
  for (let i = 0; i < spec.spaceCount; i += 1) {
    const id = `sp_${size}_${i}` as SpaceId;
    const baseName = FIXTURE_SPACE_NAMES[i % FIXTURE_SPACE_NAMES.length]!;
    const name = i < FIXTURE_SPACE_NAMES.length ? baseName : `${baseName} ${i}`;
    const goalCount = i === 0 ? 10 : Math.floor(rand() * 5);
    const goals: Array<OrbitGoalModel> = [];
    for (let g = 0; g < goalCount; g += 1) {
      const checkCount = 3 + Math.floor(rand() * 5);
      const tones: Array<OrbitRingTone> = [];
      for (let c = 0; c < checkCount; c += 1) {
        tones.push(RING_TONES[Math.floor(rand() * RING_TONES.length)]!);
      }
      const status = g === goalCount - 1 && goalCount > 3 && rand() < 0.25 ? "achieved" : "active";
      goals.push(makeSyntheticGoal(`g_${size}_${i}_${g}`, id, tones, status, colors));
    }

    const actionCount = i === 0 ? 11 : rand() < 0.65 ? 1 + Math.floor(rand() * 4) : 0;
    const openActions: Array<OrbitActionModel> = [];
    for (let a = 0; a < actionCount; a += 1) {
      const kind = ACTION_KINDS[Math.floor(rand() * ACTION_KINDS.length)]!;
      const ask = ACTION_PROMPTS[(i + a) % ACTION_PROMPTS.length]!;
      const urgency =
        kind === "failed" ? 5 + a : kind === "approval" ? 1000 + i * 7 + a : 2000 + i * 7 + a;
      const goal = goals.length > 0 ? goals[a % goals.length]! : null;
      const check =
        goal && goal.checks.length > 0 && a % 2 === 0 ? goal.checks[a % goal.checks.length]! : null;
      openActions.push(
        makeSyntheticAction(
          `act_${size}_${i}_${a}`,
          id,
          kind,
          ask,
          urgency,
          goal ? goal.id : null,
          check ? check.id : null,
          colors,
        ),
      );
    }

    const workingCount = rand() < 0.55 ? 1 + Math.floor(rand() * 3) : 0;
    const color = SPACE_COLORS[i % SPACE_COLORS.length]!;
    const record: Space = {
      id,
      name,
      color,
      status: "active",
      orchestratorThreadId: null,
      description: "",
      icon: null,
      pinned: i < 2,
      position: i,
      updatedAt: createdAt,
      createdAt,
    };

    spaces.push({
      id,
      isLoose: false,
      record,
      name,
      initials: name.slice(0, 2).toUpperCase(),
      color,
      vividColor: colors.obVivid(color),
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
        openActions.length > 0 ? Math.min(...openActions.map((a) => a.urgency)) : Infinity,
      latestActivityAt: createdAt,
      createdAt,
    });
  }

  // Add synthetic loose space node matching production OrbitWorldModel
  const looseSpace: OrbitSpaceModel = {
    id: "__loose__",
    isLoose: true,
    record: null,
    name: "No space",
    initials: "NS",
    color: "#71717a",
    vividColor: "#71717a",
    statusLine: "1 working",
    openActions: [
      makeSyntheticAction(
        `act_${size}_loose_0`,
        "__loose__",
        "input",
        "Clarify loose scratchpad task",
        2500,
        null,
        null,
        colors,
      ),
    ],
    snoozedActions: [],
    pastActions: [],
    goals: [],
    activeThreads: [],
    allThreads: [],
    workingCount: 1,
    failedCount: 0,
    waitingCount: 1,
    idleThreadCount: 0,
    minUrgency: 2500,
    latestActivityAt: createdAt,
    createdAt,
  };
  spaces.push(looseSpace);

  const clusters: Array<OrbitCluster> = [];
  let cursor = 0;
  spec.clusterSizes.forEach((count, idx) => {
    const memberSpaces = spaces.slice(cursor, cursor + count).map((s) => s.id as SpaceId);
    cursor += count;
    clusters.push({
      id: `grp_${size}_${idx}`,
      name: idx === 0 ? "Core Platform" : `Group ${idx + 1}`,
      spaces: memberSpaces,
    });
  });

  spec.nestedSubgroupSpec.forEach((sub, idx) => {
    const parent = clusters[sub.parentClusterIdx];
    if (!parent) return;
    const subSpaces = parent.spaces.slice(sub.startOffset, sub.startOffset + sub.count);
    if (subSpaces.length === 0) return;
    clusters.push({
      id: `sub_${size}_${idx}`,
      parentId: parent.id,
      name: `Subgroup ${idx + 1}`,
      spaces: subSpaces,
    });
  });

  const spacesById = new Map<OrbitSpaceNodeId, OrbitSpaceModel>(spaces.map((s) => [s.id, s]));
  const allOpenActions = spaces.flatMap((s) => s.openActions);
  const world: OrbitWorldModel = {
    spaces,
    spacesById,
    looseSpace,
    clusters,
    openActions: allOpenActions,
    snoozedActions: [],
    pastActions: [],
    totalWorkingThreads: spaces.reduce((acc, s) => acc + s.workingCount, 0),
    totalOpenActions: allOpenActions.length,
    totalSnoozedActions: 0,
    isEmptyRoot: false,
    hostName: "Benchmark",
    headline: "Synthetic Orbit Benchmark",
    headlineSub: null,
    headlineLinks: [],
  };

  const metrics = engine.computeOrbitMetrics(1440, 900);
  const portraitMetrics = engine.computeOrbitMetrics(390, 844);
  const kept: ReadonlyArray<OrbitRect> = [
    {
      left: metrics.W / 2 - 38 * metrics.u,
      top: 0,
      right: metrics.W / 2 + 38 * metrics.u,
      bottom: 14 * metrics.u,
    },
    {
      left: metrics.W / 2 - 32 * metrics.u,
      top: metrics.H - 14 * metrics.u,
      right: metrics.W / 2 + 32 * metrics.u,
      bottom: metrics.H,
    },
  ];

  const unitIds = engine.orbitUnitIds(world, null, []);
  const order = [...unitIds].reverse();

  // Deterministic saved places including deliberate overlaps to exercise sidestepping.
  const places: Record<string, OrbitPlace> = {};
  const orbitChoices = engine.ORBITS;
  for (let idx = 0; idx < unitIds.length; idx += 1) {
    if (rand() > spec.savedPlaceFraction) continue;
    const uid = unitIds[idx]!;
    const orbitIdx = Math.min(orbitChoices.length - 1, 1 + (idx % 5));
    const r = orbitChoices[orbitIdx]!;
    const side = idx % 2 === 0 ? -1 : 1;
    // Deliberately cluster every 5th placement near a shared y to trigger collision settlement.
    const ySlot = idx % 5 === 0 ? 0 : (rand() - 0.5) * 1.4 * r;
    const x = side * Math.sqrt(Math.max(0, r * r - ySlot * ySlot));
    places[uid] = {
      x: Math.round(x * 100) / 100,
      y: Math.round(ySlot * 100) / 100,
      t: 1_700_000_000_000 + idx * 1000,
    };
  }

  const firstCluster = clusters[0]!;
  const standaloneSpace =
    spaces.find((s) => !s.isLoose && !clusters.some((c) => c.spaces.includes(s.id as SpaceId))) ??
    spaces[spaces.length - 2]!;

  return {
    size,
    description: spec.description,
    world,
    metrics,
    portraitMetrics,
    places,
    order,
    kept,
    focusTarget: {
      unitId: firstCluster.id,
      spaceId: firstCluster.spaces[Math.min(1, firstCluster.spaces.length - 1)]!,
    },
    clusterZoomId: firstCluster.id,
    spaceViewSpace: spaces[0]!,
    dragTargetSpaceId: standaloneSpace.id as SpaceId,
    dragClusterId: firstCluster.id,
    tearOutSource: {
      clusterId: firstCluster.id,
      spaceId: firstCluster.spaces[0]!,
    },
  };
}

// ---------------------------------------------------------------------------
// Statistics & Hashing Helpers
// ---------------------------------------------------------------------------

export interface TimingStats {
  readonly samples: number;
  readonly innerIterations: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly meanMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly iqrMs: number;
  readonly stddevMs: number;
  readonly opsPerSec: number;
  readonly outputHash: string;
}

export interface ScenarioMetrics {
  readonly fixture: FixtureSize;
  readonly scenario: string;
  // Top-level timing fields remain warm steady-state metrics for direct
  // schema & comparison compatibility with .build/beta-orbit-before.json.
  readonly samples: number;
  readonly innerIterations: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly meanMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly opsPerSec: number;
  readonly outputHash: string;
  readonly warmupIterations: number;
  readonly iqrMs: number;
  readonly stddevMs: number;
  readonly firstCallMs: number;
  readonly cold: TimingStats;
  readonly coldToWarmRatio: number;
  readonly cacheParityOk: boolean;
}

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

const TARGET_WARM_SAMPLE_MS = 8;

function percentile(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  const weight = rank - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

function roundMs(ms: number): number {
  return Math.round(ms * 10000) / 10000;
}

function computeTimingStats(
  timingsMs: ReadonlyArray<number>,
  innerIterations: number,
  outputHash: string,
): TimingStats {
  const sorted = [...timingsMs].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const medianMs = percentile(sorted, 50);
  const p25Ms = percentile(sorted, 25);
  const p75Ms = percentile(sorted, 75);
  const p95Ms = percentile(sorted, 95);
  const meanMs = n > 0 ? sum / n : 0;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[n - 1] ?? 0;
  const variance =
    n > 1 ? sorted.reduce((acc, v) => acc + (v - meanMs) * (v - meanMs), 0) / (n - 1) : 0;
  const stddevMs = Math.sqrt(variance);
  return {
    samples: n,
    innerIterations,
    medianMs: roundMs(medianMs),
    p95Ms: roundMs(p95Ms),
    meanMs: roundMs(meanMs),
    minMs: roundMs(minMs),
    maxMs: roundMs(maxMs),
    iqrMs: roundMs(Math.max(0, p75Ms - p25Ms)),
    stddevMs: roundMs(stddevMs),
    opsPerSec: medianMs > 0 ? Math.round((1000 / medianMs) * 10) / 10 : 0,
    outputHash,
  };
}

function hashValue(value: unknown): string {
  const json = JSON.stringify(value, (_key, val: unknown) => {
    if (typeof val === "number") {
      if (Object.is(val, -0)) return 0;
      if (!Number.isFinite(val)) return String(val);
    }
    return val;
  });
  return Crypto.createHash("sha256").update(json).digest("hex").slice(0, 16);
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

interface MeasureScenarioInput {
  readonly fixture: FixtureSize;
  readonly scenario: string;
  readonly warmSamples: number;
  readonly coldSamples: number;
  readonly warmupIterations: number;
  readonly minInnerIterations: number;
  readonly maxInnerIterations: number;
  readonly clearCaches: () => void;
  readonly runOne: (sampleIndex: number, innerIndex: number) => unknown;
  readonly extractParity?: ((result: unknown) => unknown) | undefined;
}

function measureScenario(input: MeasureScenarioInput): {
  readonly metrics: ScenarioMetrics;
  readonly paritySample: unknown;
} {
  const {
    fixture,
    scenario,
    warmSamples,
    coldSamples,
    warmupIterations,
    minInnerIterations,
    maxInnerIterations,
    clearCaches,
    runOne,
    extractParity,
  } = input;

  // 1. Measure the very first un-warmed invocation with cleared caches.
  clearCaches();
  const firstStartNs = Process.hrtime.bigint();
  const firstResult = runOne(0, 0);
  const firstCallMs = Number(Process.hrtime.bigint() - firstStartNs) / 1e6;
  void firstResult;

  // 2. Warmup V8 JIT and estimate single-call latency for sub-ms batch calibration.
  let estimatedOpMs = firstCallMs;
  for (let w = 0; w < warmupIterations; w += 1) {
    const startNs = Process.hrtime.bigint();
    for (let i = 0; i < minInnerIterations; i += 1) {
      runOne(-(w + 1), i);
    }
    const elapsedMs = Number(Process.hrtime.bigint() - startNs) / 1e6;
    estimatedOpMs = elapsedMs / minInnerIterations;
  }

  const warmInnerIterations =
    maxInnerIterations <= minInnerIterations
      ? minInnerIterations
      : Math.max(
          minInnerIterations,
          Math.min(
            maxInnerIterations,
            Math.ceil(TARGET_WARM_SAMPLE_MS / Math.max(estimatedOpMs, 0.005)),
          ),
        );

  // 3. Cold-cache pass (JIT warm, module caches cleared outside the timer before each call).
  let coldParitySample: unknown = null;
  const coldTimingsMs: Array<number> = [];
  for (let c = 0; c < coldSamples; c += 1) {
    clearCaches();
    const startNs = Process.hrtime.bigint();
    const result = runOne(c, 0);
    const elapsedNs = Process.hrtime.bigint() - startNs;
    coldTimingsMs.push(Number(elapsedNs) / 1e6);
    if (c === 0) {
      coldParitySample = result;
    }
  }
  const coldOutputHash = hashValue(
    extractParity ? extractParity(coldParitySample) : coldParitySample,
  );
  const cold = computeTimingStats(coldTimingsMs, 1, coldOutputHash);

  // 4. Re-prime warm caches before measuring steady-state warm samples.
  runOne(-1, 0);

  // 5. Warm steady-state pass (reports top-level fields compatible with beta-orbit-before.json).
  let warmParitySample: unknown = null;
  const warmTimingsMs: Array<number> = [];
  for (let s = 0; s < warmSamples; s += 1) {
    const startNs = Process.hrtime.bigint();
    let lastResult: unknown = null;
    for (let i = 0; i < warmInnerIterations; i += 1) {
      lastResult = runOne(s, i);
      if (s === 0 && i === 0) {
        warmParitySample = lastResult;
      }
    }
    const elapsedNs = Process.hrtime.bigint() - startNs;
    warmTimingsMs.push(Number(elapsedNs) / 1e6 / warmInnerIterations);
    void lastResult;
  }

  const outputHash = hashValue(extractParity ? extractParity(warmParitySample) : warmParitySample);
  const warm = computeTimingStats(warmTimingsMs, warmInnerIterations, outputHash);
  const coldToWarmRatio =
    warm.medianMs > 0 ? Math.round((cold.medianMs / warm.medianMs) * 100) / 100 : 0;

  return {
    metrics: {
      fixture,
      scenario,
      samples: warm.samples,
      innerIterations: warm.innerIterations,
      medianMs: warm.medianMs,
      p95Ms: warm.p95Ms,
      meanMs: warm.meanMs,
      minMs: warm.minMs,
      maxMs: warm.maxMs,
      opsPerSec: warm.opsPerSec,
      outputHash: warm.outputHash,
      warmupIterations,
      iqrMs: warm.iqrMs,
      stddevMs: warm.stddevMs,
      firstCallMs: roundMs(firstCallMs),
      cold,
      coldToWarmRatio,
      cacheParityOk: cold.outputHash === warm.outputHash,
    },
    paritySample: warmParitySample,
  };
}

// ---------------------------------------------------------------------------
// Scenario Execution Suite
// ---------------------------------------------------------------------------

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
    const geomColdSamples = resolveColdSamples(size === "large" ? 9 : size === "medium" ? 9 : 11);
    const geomWarmup = resolveWarmup(size === "large" ? 4 : 5);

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
    const freeMeasured = measureScenario({
      fixture: size,
      scenario: "layout_free",
      warmSamples: layoutWarmSamples,
      coldSamples: layoutColdSamples,
      warmupIterations: layoutWarmup,
      minInnerIterations: size === "small" ? 4 : 1,
      maxInnerIterations: layoutMaxInner,
      clearCaches,
      runOne: () => runFree(),
      extractParity: (r) => summarizeLaid(r as OrbitLaidResult),
    });
    const baseFreeLaid = freeMeasured.paritySample as OrbitLaidResult;
    scenarios.push(freeMeasured.metrics);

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
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "layout_needs",
        warmSamples: layoutWarmSamples,
        coldSamples: layoutColdSamples,
        warmupIterations: layoutWarmup,
        minInnerIterations: size === "small" ? 4 : 1,
        maxInnerIterations: layoutMaxInner,
        clearCaches,
        runOne: () => runNeeds(),
        extractParity: (r) => summarizeLaid(r as OrbitLaidResult),
      }).metrics,
    );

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
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "layout_order",
        warmSamples: layoutWarmSamples,
        coldSamples: layoutColdSamples,
        warmupIterations: layoutWarmup,
        minInnerIterations: size === "small" ? 4 : 1,
        maxInnerIterations: layoutMaxInner,
        clearCaches,
        runOne: () => runOrder(),
        extractParity: (r) => summarizeLaid(r as OrbitLaidResult),
      }).metrics,
    );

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
    scenarios.push(
      measureScenario({
        fixture: size,
        scenario: "layout_focus",
        warmSamples: layoutWarmSamples,
        coldSamples: layoutColdSamples,
        warmupIterations: layoutWarmup,
        minInnerIterations: size === "small" ? 4 : 1,
        maxInnerIterations: layoutMaxInner,
        clearCaches,
        runOne: () => runFocus(),
        extractParity: (r) => summarizeLaid(r as OrbitLaidResult),
      }).metrics,
    );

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
    const draggedUnit =
      baseFreeLaid.units.find((u) => u.id === fixture.dragTargetSpaceId) ??
      baseFreeLaid.units.find((u) => u.kind === "space") ??
      baseFreeLaid.units[0]!;
    const startScreen = draggedUnit.visibleMembers[0]?.screen ?? draggedUnit.anchorScreen;
    const runDragSweep = (phaseIndex: number) => {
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
    const runPerFrameGeometry = () => {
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
    };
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
        runOne: () => runPerFrameGeometry(),
      }).metrics,
    );

    // 8. space_view_geometry (Space View tabs + Goal View + ring segment arcs + Action Corner)
    const runSpaceView = () => {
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
    };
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
        runOne: () => runSpaceView(),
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
  const formatted = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.outPath) {
    const resolved = Path.resolve(opts.outPath);
    Fs.mkdirSync(Path.dirname(resolved), { recursive: true });
    Fs.writeFileSync(resolved, formatted, "utf8");
  }
  Process.stdout.write(formatted);
}
