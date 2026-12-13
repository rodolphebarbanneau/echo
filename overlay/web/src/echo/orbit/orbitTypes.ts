import type {
  Action,
  ActionId,
  ActionKind,
  DerivedCheckActivity,
  Space,
  SpaceId,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  ThreadId,
} from "@echo/contracts";

/** Special synthetic id for Echo's "No space" loose-threads node (matches mockup `__loose__`). */
export const ORBIT_LOOSE_SPACE_ID = "__loose__" as const;

export type OrbitSpaceNodeId = SpaceId | typeof ORBIT_LOOSE_SPACE_ID;

/** Layout mode in Orbit Root / Cluster views: `""` = Free, `"needs"` = Needs you first, `"order"` = In order. */
export type OrbitLayoutMode = "" | "needs" | "order";

/** Orbit navigation level. */
export type OrbitLevel = "root" | "cluster" | "space" | "goal" | "action" | "loose";

/** Orbit surface face: `"orbit"` (Overview galaxy/canvas) or `"board"` (Echo Board embedded under Orbit chrome). */
export type OrbitFace = "orbit" | "board";

/** Tabs on the right-hand list inside Space View. */
export type OrbitSpaceTab = "actions" | "goals" | "threads";

/** Ring segment tone matching mockup `SEG_RANK` and CSS `.s-ok`, `.s-run`, `.s-you`, `.s-bad`, `.s-wait`. */
export type OrbitRingTone = "ok" | "run" | "you" | "bad" | "wait";

/** Visual tone for an Action mark / badge. */
export type OrbitActionTone = "ask" | "bad" | "ok" | "wait";

/** World coordinates in landscape units (U); portrait (`turn`) rotates 90° CW automatically. */
export interface OrbitWorldPoint {
  readonly x: number;
  readonly y: number;
}

/** Screen-space pixel point `[x, y]`. */
export type OrbitScreenPoint = readonly [number, number];

/** User-defined cluster of Spaces (persisted per master environment). */
export interface OrbitCluster {
  readonly id: string;
  readonly name: string;
  /** Omitted for root groups. Parents precede children in the world model. */
  readonly parentId?: string | undefined;
  /** All descendant Spaces, in sidebar order, including those in subgroups. */
  readonly spaces: ReadonlyArray<SpaceId>;
  /** World anchor in landscape units `U` (optional; computed if absent). */
  readonly at?: OrbitWorldPoint | undefined;
  /** Last touched timestamp (ms) for newest-wins settlement priority. */
  readonly t?: number | undefined;
}

/** Stored hand-placed coordinate for a space or cluster unit. */
export interface OrbitPlace {
  readonly x: number;
  readonly y: number;
  /** Timestamp (ms) when placed; newer placements take priority during collision settlement. */
  readonly t: number;
}

/** Viewport metrics derived from the Orbit canvas container size. */
export interface OrbitMetrics {
  readonly W: number;
  readonly H: number;
  /** Portrait orientation (`H > W * 1.05`): rotates world 90° CW. */
  readonly turn: boolean;
  /** Small viewport (`Math.min(W, H) < 620`): enables solo focus and compact chrome. */
  readonly small: boolean;
  /** Responsive unit size in px (`--u`). */
  readonly u: number;
  /** Placement scale factor (`0.5 .. 1.0`) when viewport is tighter than virtual reference. */
  readonly k: number;
}

/** Camera frame for mapping world coordinates to screen pixels. */
export interface OrbitFrame {
  /** Center point in screen pixels. */
  readonly c: OrbitScreenPoint;
  /** Zoom multiplier (`1` at rest, `1.0 .. 1.18` on focus). */
  readonly z: number;
}

/** Axis-aligned bounding box in screen pixels. */
export interface OrbitRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** Normalized Action item inside Orbit. */
export interface OrbitActionModel {
  readonly id: ActionId;
  readonly action: Action;
  readonly spaceId: SpaceId | null;
  readonly spaceNodeId: OrbitSpaceNodeId;
  readonly checkId: GoalCheckId | null;
  readonly goalId: GoalId | null;
  readonly kind: ActionKind;
  readonly tone: OrbitActionTone;
  readonly ask: string;
  readonly summary: string;
  /** Urgency rank (lower is more urgent; failed/approval highest). */
  readonly urgency: number;
  readonly recommendedOptionId: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly createdAt: string;
}

/** Normalized Goal Check item inside Orbit. */
export interface OrbitCheckModel {
  readonly id: GoalCheckId;
  readonly check: GoalCheck;
  readonly goalId: GoalId;
  readonly text: string;
  readonly activity: DerivedCheckActivity;
  readonly tone: OrbitRingTone;
  readonly met: boolean;
  readonly proofText: string | null;
  readonly proofBy: string | null;
  readonly actionId: ActionId | null;
  readonly linkedThreadIds: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  }>;
}

/** Merged consecutive arc run on a goal ring. */
export interface OrbitRingSegment {
  readonly tone: OrbitRingTone;
  readonly startIndex: number;
  readonly count: number;
  readonly total: number;
  readonly checkIds: ReadonlyArray<GoalCheckId>;
}

/** Normalized Goal item inside Orbit. */
export interface OrbitGoalModel {
  readonly id: GoalId;
  readonly goal: Goal;
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly status: Goal["status"];
  readonly dueAt: string | null;
  readonly loopEnabled: boolean;
  readonly loopSchedule: string | null;
  readonly checks: ReadonlyArray<OrbitCheckModel>;
  readonly segments: ReadonlyArray<OrbitRingSegment>;
  readonly metCount: number;
  readonly totalCount: number;
  readonly openActionCount: number;
  readonly hasWorking: boolean;
  readonly hasWaiting: boolean;
  readonly hasFailed: boolean;
}

/** Normalized work thread inside Orbit. */
export interface OrbitThreadModel {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly spaceId: SpaceId | null;
  readonly spaceNodeId: OrbitSpaceNodeId;
  readonly title: string;
  readonly branch: string | null;
  readonly repoTitle: string | null;
  readonly status: "working" | "waiting" | "failed" | "idle";
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly managed: boolean;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly goalIds: ReadonlyArray<GoalId>;
  readonly checkIds: ReadonlyArray<GoalCheckId>;
  readonly actionId: ActionId | null;
  /** Deterministic orbital seed phase (radians). */
  readonly phase: number;
}

/** Normalized Space node (real Space OR synthetic `__loose__` "No space" node). */
export interface OrbitSpaceModel {
  readonly id: OrbitSpaceNodeId;
  readonly isLoose: boolean;
  readonly record: Space | null;
  readonly name: string;
  readonly initials: string;
  /** Base brand color hex (or muted neutral for loose). */
  readonly color: string;
  /** Vivid OKLab-boosted color hex for dark/light readability on the galaxy canvas. */
  readonly vividColor: string;
  /** Short status subtitle shown in tooltips/pickers. */
  readonly statusLine: string;
  readonly openActions: ReadonlyArray<OrbitActionModel>;
  readonly snoozedActions: ReadonlyArray<OrbitActionModel>;
  readonly pastActions: ReadonlyArray<OrbitActionModel>;
  readonly goals: ReadonlyArray<OrbitGoalModel>;
  readonly activeThreads: ReadonlyArray<OrbitThreadModel>;
  readonly allThreads: ReadonlyArray<OrbitThreadModel>;
  readonly workingCount: number;
  readonly failedCount: number;
  readonly waitingCount: number;
  readonly idleThreadCount: number;
  /** Lowest urgency rank across open actions (`Infinity` when no open actions). */
  readonly minUrgency: number;
  readonly latestActivityAt: string;
  readonly createdAt: string;
}

/** Quick-link item shown below the Root headline (`.ob-then`). */
export interface OrbitHeadlineLink {
  readonly id: string;
  readonly actionId: ActionId;
  readonly spaceNodeId: OrbitSpaceNodeId;
  readonly spaceName: string;
  readonly label: string;
  readonly tone: OrbitActionTone;
}

/** Top-level derived world model built from `EchoClientState` + T3 threads + `orbitLayoutStore`. */
export interface OrbitWorldModel {
  readonly spaces: ReadonlyArray<OrbitSpaceModel>;
  readonly spacesById: ReadonlyMap<OrbitSpaceNodeId, OrbitSpaceModel>;
  readonly looseSpace: OrbitSpaceModel | null;
  readonly clusters: ReadonlyArray<OrbitCluster>;
  readonly openActions: ReadonlyArray<OrbitActionModel>;
  readonly snoozedActions: ReadonlyArray<OrbitActionModel>;
  readonly pastActions: ReadonlyArray<OrbitActionModel>;
  readonly totalWorkingThreads: number;
  readonly totalOpenActions: number;
  readonly totalSnoozedActions: number;
  readonly isEmptyRoot: boolean;
  readonly masterEnvName: string;
  readonly headline: string;
  readonly headlineSub: string | null;
  readonly headlineLinks: ReadonlyArray<OrbitHeadlineLink>;
}

/** Layout unit placed on the Orbit canvas (single space or cluster). */
export type OrbitUnitKind = "space" | "cluster";

export interface OrbitPlacedMember {
  readonly spaceId: OrbitSpaceNodeId;
  /** Angle around the cluster orbit (radians). */
  readonly angle: number;
  /** World position in landscape units. */
  readonly world: OrbitWorldPoint;
  /** Screen position `[px, py]`. */
  readonly screen: OrbitScreenPoint;
  /** Screen disc diameter in px. */
  readonly size: number;
  /** Outer hit radius in px (disc radius including any rendered goal rings). */
  readonly outerRadius?: number | undefined;
  /** Dim opacity multiplier (`1`, `0.8`, or `0.42`). */
  readonly dim: number;
  /** Scale multiplier (`1`, `1.6` focused, `0.8` stepped back). */
  readonly scale: number;
}

export interface OrbitPlacedUnit {
  readonly id: string;
  readonly kind: OrbitUnitKind;
  readonly label: string;
  /** Space IDs represented by this unit (all members for cluster, single for space). */
  readonly memberIds: ReadonlyArray<OrbitSpaceNodeId>;
  /** Visible members rendered as discs on screen (max 3 + overflow for 5+ clusters). */
  readonly visibleMembers: ReadonlyArray<OrbitPlacedMember>;
  /** Overflow count (`> 0` renders `+N` pill). */
  readonly overflowCount: number;
  /** Overflow space IDs opened in `OrbitClusterPicker`. */
  readonly overflowIds: ReadonlyArray<OrbitSpaceNodeId>;
  /** Cluster arc geometry when `kind === "cluster"`. */
  readonly clusterId?: string | undefined;
  readonly orbitRadius: number;
  readonly anchorWorld: OrbitWorldPoint;
  readonly anchorScreen: OrbitScreenPoint;
  readonly headScreen?: OrbitScreenPoint | undefined;
  readonly plusScreen?: OrbitScreenPoint | undefined;
  readonly arcStartAngle?: number | undefined;
  readonly arcEndAngle?: number | undefined;
  /** True when the unit successfully found non-overlapping room. */
  readonly free: boolean;
  /** True when displaced from its saved position by a higher-priority unit. */
  readonly sidestepped: boolean;
  /** Bounding box in screen pixels. */
  readonly box: OrbitRect;
  /** Individual component footprint rectangles used for exact collision checks. */
  readonly feet?: ReadonlyArray<OrbitRect> | undefined;
  /** Dimming opacity (`1`, `0.8`, or `0.42`). */
  readonly dim: number;
  /** True when this unit is focused. */
  readonly focused: boolean;
}

/** Complete computed canvas layout for a single frame of Root or Cluster view. */
export interface OrbitLaidResult {
  /** Number of direct children of this scope, before paging or a drag preview. */
  readonly unitCount: number;
  readonly metrics: OrbitMetrics;
  readonly frame: OrbitFrame;
  /** Active progressive LOD level: `0` full, `1` compact, `2` dense. */
  readonly lod: 0 | 1 | 2;
  /** True when Solo Focus mode is active (focused space isolated near center). */
  readonly solo: boolean;
  /** Ridden orbit radii (in world units `U`) to draw as SVG `<circle class="dash">`. */
  readonly rings: ReadonlyArray<number>;
  /** Placed visible units. */
  readonly units: ReadonlyArray<OrbitPlacedUnit>;
  /** Units that could not fit even at LOD 2; surfaced via `.ob-lost` button. */
  readonly lost: ReadonlyArray<OrbitSpaceNodeId>;
  /** Focus camera center & zoom. */
  readonly focusedUnitId: string | null;
  readonly focusedSpaceId: OrbitSpaceNodeId | null;
}

/** Live drag ("carry") state during pointer interaction on the Orbit canvas. */
export interface OrbitDragState {
  readonly active: boolean;
  readonly kind: "space" | "cluster";
  /** Unit ID being carried (space ID or cluster ID). */
  readonly unitId: string;
  /** Space ID when dragging a space out of or into a cluster. */
  readonly spaceId: OrbitSpaceNodeId | null;
  /** Source cluster ID if dragged from a cluster. */
  readonly fromClusterId: string | null;
  /** Pointer start position (screen px). */
  readonly startScreen: OrbitScreenPoint;
  /** Current pointer position (screen px). */
  readonly pointerScreen: OrbitScreenPoint;
  /** Dragged anchor in world units directly under the user's hand (`carryWorld`). */
  readonly world: OrbitWorldPoint;
  /** Resolved fallback landing spot in world units (`null` when snapping back or joining). */
  readonly landWorld?: OrbitWorldPoint | null | undefined;
  /** Orbit radius currently ridden by the dragged item (`0` when unsnapped in `needs`/`order`). */
  readonly orbitRadius: number;
  /** Hover drop target if close enough to form/join a cluster. */
  readonly joinTarget:
    | {
        readonly kind: "space";
        readonly spaceId: SpaceId;
        readonly screen: OrbitScreenPoint;
        /** True when dropped below target (`[target, drag]`), false when above (`[drag, target]`). */
        readonly insertAfter?: boolean | undefined;
      }
    | {
        readonly kind: "cluster";
        readonly clusterId: string;
        readonly orbitRadius: number;
        readonly slotAngle: number;
        readonly slotScreen: OrbitScreenPoint;
      }
    | null;
  /** True if dropping here would collide or is disallowed in current layout mode (snaps back). */
  readonly willSnapBack: boolean;
  readonly blockedJoin?: "depth-limit" | "nested-member" | undefined;
  /** Reorder target index when in `"order"` layout mode. */
  readonly orderInsertIndex: number | null;
}

/** Action fan mark geometry rendered around a space disc. */
export interface OrbitActionMarkPlacement {
  readonly action: OrbitActionModel;
  /** Offset from space disc center in screen px `[dx, dy]`. */
  readonly offset: OrbitScreenPoint;
  /** Screen position `[px, py]`. */
  readonly screen: OrbitScreenPoint;
  /** Diameter in px. */
  readonly size: number;
  /** Angle in radians around the space disc. */
  readonly angle: number;
}

/** Action mark geometry inside Space View (up to 14 de-overlapped around the outer goal ring). */
export interface OrbitSpaceActionPlacement {
  readonly action: OrbitActionModel;
  readonly angle: number;
  readonly radius: number;
  readonly screen: OrbitScreenPoint;
  readonly size: number;
  /** Goal index (`0..7`) if linked to a visible goal ring, else `null`. */
  readonly ringIndex: number | null;
  /** Visible goal ID if linked to a goal ring, else `null`. */
  readonly tiedGoalId: GoalId | null;
  /** Specific check ID on that goal ring linked to this action, else `null`. */
  readonly tiedCheckId: GoalCheckId | null;
}

/** Interactive check tick rendered directly on a goal ring in Space View's Goals tab. */
export interface OrbitSpaceCheckTick {
  readonly goalId: GoalId;
  readonly check: OrbitCheckModel;
  readonly ringIndex: number;
  readonly angle: number;
  readonly radius: number;
  readonly screen: OrbitScreenPoint;
}
