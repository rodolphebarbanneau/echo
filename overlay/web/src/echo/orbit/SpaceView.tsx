import { useEffect, useEffectEvent, useState } from "react";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../t3";
import type { OrbitSpaceTab } from "./orbitTypes";
import { useReducedMotion } from "./useReducedMotion";
import {
  type SpaceViewProps,
  type SpaceBodyProps,
  buildSpacePresentation,
} from "./spacePresentation";
import { useSpaceSelection } from "./useSpaceSelection";
import { useSpaceMutations } from "./useSpaceMutations";
import { LooseThreadsView } from "./LooseThreadsView";
import { SpaceCanvas } from "./SpaceCanvas";
import { GoalDetails } from "./GoalDetails";
import { SpaceTabs } from "./SpaceTabs";

/**
 * Orbit inner views for Space (`level === "space"`), Goal (`level === "goal"`),
 * and Loose Threads (`level === "loose"`).
 *
 * Space View and Goal View share the exact left disc & concentric goal rings geometry
 * for a zero-motion "snap" transition when drilling into or leaving a Goal.
 */
export function SpaceView(props: SpaceViewProps) {
  if (props.level === "loose") {
    return (
      <LooseThreadsView
        world={props.world}
        metrics={props.metrics}
        space={props.space}
        selectedItemId={props.selectedItemId}
        onOpenAction={props.onOpenAction}
        onOpenThread={props.onOpenThread}
      />
    );
  }

  if (!props.space) {
    return (
      <section
        {...(props.level === "space"
          ? { "data-orbit-space-view": "" }
          : { "data-orbit-goal-view": "" })}
        className="absolute inset-0 flex items-center justify-center p-6"
      >
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Space not found</EmptyTitle>
            <EmptyDescription>
              This space may have been archived or removed. Return to Overview to pick another.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </section>
    );
  }

  return (
    <SpaceBody
      key={props.space.id}
      world={props.world}
      metrics={props.metrics}
      level={props.level}
      space={props.space}
      goal={props.goal}
      tab={props.tab}
      onTabChange={props.onTabChange}
      selectedItemId={props.selectedItemId}
      onSelectItem={props.onSelectItem}
      onOpenAction={props.onOpenAction}
      onOpenGoal={props.onOpenGoal}
      onBackToSpace={props.onBackToSpace}
      onOpenThread={props.onOpenThread}
    />
  );
}

function SpaceBody(view: SpaceBodyProps) {
  const { level, world, metrics, tab, onTabChange, selectedItemId, onOpenGoal } = view;
  const [goalWindowStart, setGoalWindowStart] = useState(0);
  const model = buildSpacePresentation(view, goalWindowStart);
  const {
    effectiveSpaceTab,
    spaceHeadline,
    sideColumnStyle,
    hideCanvasForSmallPortraitGoal,
    u,
    spaceId,
  } = model;
  const selection = useSpaceSelection(view);
  const { rowRefs, createGoalOpen, setCreateGoalOpen } = selection;
  const mutations = useSpaceMutations(selection);
  const reducedMotion = useReducedMotion();
  const fallbackSpaceTab =
    level === "space" && tab !== effectiveSpaceTab ? effectiveSpaceTab : null;
  const notifyTabFallback = useEffectEvent((nextTab: OrbitSpaceTab) => {
    onTabChange(nextTab);
  });

  useEffect(() => {
    if (fallbackSpaceTab !== null && fallbackSpaceTab !== tab) {
      notifyTabFallback(fallbackSpaceTab);
    }
  }, [fallbackSpaceTab, tab]);

  // Scroll selected item row into view inside #obList (including synced action -> check in Goal View)
  useEffect(() => {
    if (!selectedItemId) return;
    if (level === "space") {
      if (selectedItemId.startsWith("action:") && effectiveSpaceTab !== "actions") return;
      if (selectedItemId.startsWith("goal:") && effectiveSpaceTab !== "goals") return;
      if (selectedItemId.startsWith("thread:") && effectiveSpaceTab !== "threads") return;
    }
    let target = rowRefs.current.get(selectedItemId);
    if (!target && level === "goal" && selectedItemId.startsWith("action:")) {
      const aid = selectedItemId.slice("action:".length);
      const linked = world.openActions.find((a) => a.id === aid);
      if (linked?.checkId) {
        target = rowRefs.current.get(`check:${linked.checkId}`);
      }
    }
    if (!target) return;
    target.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [selectedItemId, effectiveSpaceTab, level, reducedMotion, rowRefs, world.openActions]);

  return (
    <section
      {...(level === "space" ? { "data-orbit-space-view": "" } : { "data-orbit-goal-view": "" })}
      className="absolute inset-0 overflow-hidden"
    >
      <SpaceCanvas view={view} model={model} selection={selection} reducedMotion={reducedMotion} />
      {level === "space" ? (
        <header className="ob-hd" data-orbit-headline="">
          <h1>{spaceHeadline}</h1>
        </header>
      ) : null}

      {/* Right Column: Space Tabbed List OR Active Goal Checks Panel */}
      <div
        data-orbit-space-side=""
        className="flex min-h-0 flex-col"
        style={{
          ...sideColumnStyle,
          ...(hideCanvasForSmallPortraitGoal || metrics.turn
            ? {}
            : { maxWidth: `${Math.round(u * 74)}px` }),
        }}
      >
        {level === "goal" ? (
          <GoalDetails view={view} model={model} selection={selection} mutations={mutations} />
        ) : (
          <SpaceTabs
            view={view}
            model={model}
            selection={selection}
            mutations={mutations}
            onWindowChange={setGoalWindowStart}
            goalWindowStart={goalWindowStart}
          />
        )}
      </div>

      {spaceId ? (
        <CreateGoalDialog
          spaceId={spaceId}
          open={createGoalOpen}
          onOpenChange={setCreateGoalOpen}
          onCreated={(created) => {
            onOpenGoal(spaceId, created.id);
          }}
        />
      ) : null}
    </section>
  );
}
