import type { ActionId, SpaceId, EnvironmentId, GoalId, ThreadId } from "@echo/contracts";
import type { CSSProperties } from "react";
import { ORBIT_TONE_COLORS } from "./orbitColors";
import { computeSpaceViewGeometry } from "./orbitEngine";
import { buildSpaceHeadline } from "./orbitSelectors";
import type {
  OrbitCheckModel,
  OrbitGoalModel,
  OrbitMetrics,
  OrbitSpaceModel,
  OrbitSpaceTab,
  OrbitThreadModel,
  OrbitWorldModel,
} from "./orbitTypes";

export interface SpaceViewProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: "space" | "goal" | "loose";
  readonly space: OrbitSpaceModel | null;
  readonly goal: OrbitGoalModel | null;
  readonly tab: OrbitSpaceTab;
  readonly onTabChange: (tab: OrbitSpaceTab) => void;
  readonly selectedItemId: string | null;
  readonly onSelectItem: (id: string | null) => void;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenGoal: (spaceId: SpaceId, goalId: GoalId) => void;
  readonly onBackToSpace: (spaceId: SpaceId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

export type SpaceBodyProps = Omit<SpaceViewProps, "level" | "space"> & {
  readonly level: "space" | "goal";
  readonly space: OrbitSpaceModel;
};
export function formatCheckProofLabel(check: OrbitCheckModel): string {
  if (check.check.proofKind === "verifier" || check.proofBy === "verifier") {
    return "Met · Verifier evidence";
  }
  return check.check.proofKind === "attestation" ? "Met · Reviewer attestation" : "Met";
}

export function threadDotToneClass(
  thread: OrbitThreadModel,
): "dt-amber" | "dt-red" | "dt-dim" | "" {
  if (thread.actionId || thread.status === "waiting") return "dt-amber";
  if (thread.status === "failed") return "dt-red";
  if (thread.status === "working") return "";
  return "dt-dim";
}

export function threadDotFill(thread: OrbitThreadModel): string {
  if (thread.actionId || thread.status === "waiting") return ORBIT_TONE_COLORS["you"];
  if (thread.status === "failed") return ORBIT_TONE_COLORS["bad"];
  if (thread.status === "working") return "var(--ob-fg, var(--foreground))";
  return "color-mix(in srgb, var(--ob-fg, var(--foreground)) 34%, var(--ob-bg, var(--background)))";
}

function threadStatusRank(thread: OrbitThreadModel): number {
  if (thread.actionId) return 0;
  switch (thread.status) {
    case "failed":
      return 1;
    case "waiting":
      return 2;
    case "working":
      return 3;
    case "idle":
      return 4;
  }
}

export function sortThreadsForList(
  threads: ReadonlyArray<OrbitThreadModel>,
): ReadonlyArray<OrbitThreadModel> {
  return [...threads].sort(
    (a, b) => threadStatusRank(a) - threadStatusRank(b) || b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function describeThreadStatus(thread: OrbitThreadModel): string {
  if (thread.actionId) return "Waits on you";
  switch (thread.status) {
    case "working":
      return "Working";
    case "waiting":
      return "Waiting";
    case "failed":
      return "Failed";
    case "idle":
      return thread.settled ? "Settled" : "Idle";
  }
}

export function selectSpaceTabs(
  space: Pick<
    OrbitSpaceModel,
    "openActions" | "snoozedActions" | "pastActions" | "goals" | "allThreads"
  >,
  tab: OrbitSpaceTab,
) {
  // Dynamic visible tabs (keep Actions whenever open, snoozed, or past decisions exist)
  const hasAnySpaceActions =
    space.openActions.length > 0 || space.snoozedActions.length > 0 || space.pastActions.length > 0;
  const visibleTabs: ReadonlyArray<{
    readonly id: OrbitSpaceTab;
    readonly label: string;
    readonly count: number;
  }> = [
    ...(hasAnySpaceActions
      ? [{ id: "actions" as const, label: "Actions", count: space.openActions.length }]
      : []),
    { id: "goals" as const, label: "Goals", count: space.goals.length },
    ...(space.allThreads.length > 0
      ? [{ id: "threads" as const, label: "Threads", count: space.allThreads.length }]
      : []),
  ];
  const effectiveSpaceTab: OrbitSpaceTab = visibleTabs.some((item) => item.id === tab)
    ? tab
    : (visibleTabs[0]?.id ?? "goals");

  return { hasAnySpaceActions, visibleTabs, effectiveSpaceTab };
}

export function resolveGoalWindowStart(
  ringedGoals: readonly Pick<OrbitGoalModel, "id">[],
  goalWindowStart: number,
  focusedGoalId: GoalId | null,
) {
  const maxWindowStart = Math.max(0, ringedGoals.length - 8);
  let effectiveGoalWindowStart = Math.max(0, Math.min(goalWindowStart, maxWindowStart));
  if (focusedGoalId !== null) {
    const goalIdx = ringedGoals.findIndex((g) => g.id === focusedGoalId);
    if (goalIdx >= 0) {
      if (goalIdx < effectiveGoalWindowStart) {
        effectiveGoalWindowStart = goalIdx;
      } else if (goalIdx >= effectiveGoalWindowStart + 8) {
        effectiveGoalWindowStart = goalIdx - 7;
      }
    }
  }

  return { maxWindowStart, effectiveGoalWindowStart };
}

export function buildSpacePresentation(
  { world, metrics, level, space, goal, tab }: SpaceBodyProps,
  goalWindowStart: number,
) {
  const hideCanvasForSmallPortraitGoal = level === "goal" && metrics.turn && metrics.small;

  const spaceId = space.record?.id ?? null;
  const openGoals = space.goals.filter((g) => g.status !== "achieved");
  const achievedGoals = space.goals.filter((g) => g.status === "achieved");
  const ringedGoals =
    level === "goal" && goal?.status === "achieved"
      ? achievedGoals
      : openGoals.length > 0
        ? openGoals
        : space.goals;

  const tabs = selectSpaceTabs(space, tab);
  const { effectiveSpaceTab } = tabs;
  const effectiveTab: OrbitSpaceTab = level === "goal" ? "goals" : effectiveSpaceTab;
  // Pass focusedGoalId only in Goal View so hovering a ring in Space View never jumps geometry.
  const focusedGoalId: GoalId | null = level === "goal" ? (goal?.id ?? null) : null;

  const { maxWindowStart, effectiveGoalWindowStart } = resolveGoalWindowStart(
    ringedGoals,
    goalWindowStart,
    focusedGoalId,
  );
  const geom = computeSpaceViewGeometry(
    space,
    metrics,
    effectiveTab,
    effectiveGoalWindowStart,
    focusedGoalId,
  );

  // Compute safe non-overlapping bounds anchored to maxOuterExtent so the right-hand panel
  // and space caption stay rock-steady while left-side rings & actions breathe across tabs.
  const outerExtent = geom.maxOuterExtent;

  const u = metrics.u;
  const sideLeft = Math.max(
    Math.round(metrics.W * 0.44),
    Math.min(Math.round(metrics.W - 360), Math.round(geom.center[0] + outerExtent + u * 5.5)),
  );
  const sideTop = Math.round(Math.max(u * 19.5, Math.min(metrics.H * 0.25, 260)));
  const sideColumnStyle: CSSProperties = hideCanvasForSmallPortraitGoal
    ? {
        position: "absolute",
        left: `${Math.max(16, Math.round(u * 2.5))}px`,
        right: `${Math.max(16, Math.round(u * 2.5))}px`,
        top: "calc(var(--workspace-topbar-height, 52px) + 12px)",
        bottom: 0,
        zIndex: 4,
      }
    : metrics.turn
      ? {
          position: "absolute",
          left: `${Math.max(16, Math.round(u * 2.5))}px`,
          right: `${Math.max(16, Math.round(u * 2.5))}px`,
          top: `${Math.min(
            Math.round(metrics.H - 220),
            Math.max(Math.round(geom.center[1] + outerExtent + u * 8.5), 220),
          )}px`,
          bottom: 0,
          zIndex: 4,
        }
      : {
          position: "absolute",
          left: `${sideLeft}px`,
          right: `${Math.max(20, Math.round(u * 4.5))}px`,
          top: `${sideTop}px`,
          bottom: 0,
          zIndex: 4,
        };

  const goalLookup = new Map(space.goals.map((g) => [g.id, g]));
  const openActionLookup = new Map(world.openActions.map((a) => [a.id, a]));
  const spaceHeadline = buildSpaceHeadline(space);

  return {
    ...tabs,
    spaceId,
    openGoals,
    achievedGoals,
    ringedGoals,
    maxWindowStart,
    geom,
    u,
    sideLeft,
    outerExtent,
    sideColumnStyle,
    hideCanvasForSmallPortraitGoal,
    goalLookup,
    openActionLookup,
    spaceHeadline,
  };
}
export type SpacePresentation = ReturnType<typeof buildSpacePresentation>;
