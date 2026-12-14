import type { ActionId, GoalCheckId, GoalId } from "@echo/contracts";
import { useRef, useState } from "react";
import type { OrbitCheckModel } from "./orbitTypes";
import type { SpaceBodyProps } from "./spacePresentation";

interface GoalScopedUiState {
  readonly scopeKey: string;
  readonly hoveredCheckId: GoalCheckId | null;
  readonly ringHoverTip: {
    readonly goalId: GoalId;
    readonly x: number;
    readonly y: number;
  } | null;
  readonly hoveredTickTip: {
    readonly goalId: GoalId;
    readonly check: OrbitCheckModel;
    readonly x: number;
    readonly y: number;
  } | null;
  readonly editingGoalTitleId: GoalId | null;
  readonly newCheckText: string;
}

function createEmptyGoalScopedUiState(scopeKey: string): GoalScopedUiState {
  return {
    scopeKey,
    hoveredCheckId: null,
    ringHoverTip: null,
    hoveredTickTip: null,
    editingGoalTitleId: null,
    newCheckText: "",
  };
}

export function useSpaceSelection({ level, goal, space }: SpaceBodyProps) {
  const goalScopeKey = `${level}\0${goal?.id ?? ""}`;

  const [hoveredGoalId, setHoveredGoalId] = useState<GoalId | null>(null);
  const [hoveredActionId, setHoveredActionId] = useState<ActionId | null>(null);
  const [hoveredThreadKey, setHoveredThreadKey] = useState<string | null>(null);
  const [goalScopedUi, setGoalScopedUi] = useState<GoalScopedUiState>(() =>
    createEmptyGoalScopedUiState(goalScopeKey),
  );
  const [goalTitleDraft, setGoalTitleDraft] = useState("");
  const [createGoalOpen, setCreateGoalOpen] = useState(false);
  const [snoozedFoldOpen, setSnoozedFoldOpen] = useState(() => space.openActions.length === 0);
  const [recentFoldOpen, setRecentFoldOpen] = useState(
    () => space.openActions.length === 0 && space.snoozedActions.length === 0,
  );
  const activeGoalUi =
    goalScopedUi.scopeKey === goalScopeKey
      ? goalScopedUi
      : createEmptyGoalScopedUiState(goalScopeKey);
  const updateGoalScopedUi = (
    updater: (prev: GoalScopedUiState) => Partial<Omit<GoalScopedUiState, "scopeKey">>,
  ) => {
    setGoalScopedUi((prev) => {
      const base =
        prev.scopeKey === goalScopeKey ? prev : createEmptyGoalScopedUiState(goalScopeKey);
      return { ...base, ...updater(base) };
    });
  };

  const setHoveredCheckId = (
    value: GoalCheckId | null | ((prev: GoalCheckId | null) => GoalCheckId | null),
  ) =>
    updateGoalScopedUi((prev) => ({
      hoveredCheckId: typeof value === "function" ? value(prev.hoveredCheckId) : value,
    }));
  const setRingHoverTip = (
    value:
      | GoalScopedUiState["ringHoverTip"]
      | ((prev: GoalScopedUiState["ringHoverTip"]) => GoalScopedUiState["ringHoverTip"]),
  ) =>
    updateGoalScopedUi((prev) => ({
      ringHoverTip: typeof value === "function" ? value(prev.ringHoverTip) : value,
    }));
  const setHoveredTickTip = (
    value:
      | GoalScopedUiState["hoveredTickTip"]
      | ((prev: GoalScopedUiState["hoveredTickTip"]) => GoalScopedUiState["hoveredTickTip"]),
  ) =>
    updateGoalScopedUi((prev) => ({
      hoveredTickTip: typeof value === "function" ? value(prev.hoveredTickTip) : value,
    }));
  const setEditingGoalTitleId = (value: GoalId | null) =>
    updateGoalScopedUi(() => ({ editingGoalTitleId: value }));
  const setNewCheckText = (value: string) => updateGoalScopedUi(() => ({ newCheckText: value }));
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());

  // A completed request for a previous Goal must not clear a newer draft.
  const clearSubmittedCheck = (submitted: string) => {
    setGoalScopedUi((prev) =>
      prev.scopeKey === goalScopeKey && prev.newCheckText === submitted
        ? { ...prev, newCheckText: "" }
        : prev,
    );
  };
  return {
    ...activeGoalUi,
    rowRefs,
    hoveredGoalId,
    setHoveredGoalId,
    hoveredActionId,
    setHoveredActionId,
    hoveredThreadKey,
    setHoveredThreadKey,
    setHoveredCheckId,
    setRingHoverTip,
    setHoveredTickTip,
    setEditingGoalTitleId,
    setNewCheckText,
    clearSubmittedCheck,
    goalTitleDraft,
    setGoalTitleDraft,
    createGoalOpen,
    setCreateGoalOpen,
    snoozedFoldOpen,
    setSnoozedFoldOpen,
    recentFoldOpen,
    setRecentFoldOpen,
  };
}
export type SpaceSelection = ReturnType<typeof useSpaceSelection>;
