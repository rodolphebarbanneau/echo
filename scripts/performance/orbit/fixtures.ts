import type {
  IsoDateTime,
  Space,
  SpaceId,
  ActionKind,
} from "../../../packages/contracts/src/index.ts";
import type {
  OrbitActionModel,
  OrbitCluster,
  OrbitGoalModel,
  OrbitMetrics,
  OrbitPlace,
  OrbitRect,
  OrbitRingTone,
  OrbitSpaceModel,
  OrbitSpaceNodeId,
  OrbitWorldModel,
} from "../../../overlay/web/src/echo/orbit/orbitTypes.ts";
import type { OrbitColorsModule, OrbitEngineModule } from "./engine.ts";
import { makeSyntheticAction, makeSyntheticGoal } from "./models.ts";

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

export const FIXTURE_SPECS: Readonly<Record<FixtureSize, FixtureSpec>> = {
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
