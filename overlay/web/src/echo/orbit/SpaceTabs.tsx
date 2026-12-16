import { formatResolvedAnswersSummary } from "@echo/contracts";
import { reportDecisionListReceipt } from "../actions/reportItems";
import { ECHO_RPC_METHODS } from "@echo/contracts";
import {
  AlarmClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  HistoryIcon,
  PlusIcon,
} from "lucide-react";
import { useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  actionKindLabel,
  decisionHistoryLabel,
  resolvedOptionLabel,
  type SnoozePreset,
} from "../actions/ActionView.logic";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import { formatShortDate, isPastDue, shortAge } from "../components/EchoBrand";
import { formatSnoozeWake } from "../sidebar/scope";
import { Badge, Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle, cn } from "../t3";
import {
  ORBIT_TONE_COLORS,
  ORBIT_TONE_INK_VARS,
  actionKindToTone,
  orbitToneBadgeInk,
} from "./orbitColors";
import type { OrbitGoalModel, OrbitSpaceTab } from "./orbitTypes";
import { ActionKindGlyph } from "../actions/ActionKindGlyph";
import {
  type SpaceBodyProps,
  threadDotFill,
  sortThreadsForList,
  describeThreadStatus,
  type SpacePresentation,
} from "./spacePresentation";
import type { SpaceSelection } from "./useSpaceSelection";
import type { SpaceMutations } from "./useSpaceMutations";
import { OrbitScrollPane } from "./OrbitScrollPane";

/**
 * Miniature 24x24 goal ring leading each row in the Goals list.
 */
function MiniGoalRing({ goal }: { readonly goal: OrbitGoalModel }) {
  const total = Math.max(1, goal.totalCount);
  const circumference = 2 * Math.PI * 9;
  const doneFrac = goal.metCount / total;
  const runCount = goal.checks.filter((c) => !c.met && c.tone === "run").length;
  const youCount = goal.checks.filter((c) => !c.met && c.tone === "you").length;
  const badCount = goal.checks.filter((c) => !c.met && c.tone === "bad").length;
  const runFrac = runCount / total;
  const youFrac = youCount / total;
  const badFrac = badCount / total;

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: "calc(var(--u, 10px) * 2.5)", height: "calc(var(--u, 10px) * 2.5)" }}
    >
      <svg viewBox="-12 -12 24 24" className="size-full" fill="none" strokeWidth={3.1}>
        <circle
          r={9}
          stroke="color-mix(in srgb, var(--ob-fg, var(--foreground)) 14%, transparent)"
        />
        {doneFrac > 0 ? (
          <circle
            r={9}
            stroke={
              runFrac > 0
                ? "color-mix(in srgb, var(--ob-fg, var(--foreground)) 44%, transparent)"
                : "color-mix(in srgb, var(--ob-fg, var(--foreground)) 72%, transparent)"
            }
            strokeDasharray={`${(doneFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform="rotate(-90)"
          />
        ) : null}
        {runFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--ob-fg, var(--foreground))"
            strokeDasharray={`${(runFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + doneFrac * 360).toFixed(1)})`}
          />
        ) : null}
        {youFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--ob-amber, var(--warning-foreground))"
            strokeDasharray={`${(youFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + (doneFrac + runFrac) * 360).toFixed(1)})`}
          />
        ) : null}
        {badFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--ob-red, var(--destructive-foreground))"
            strokeDasharray={`${(badFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + (doneFrac + runFrac + youFrac) * 360).toFixed(1)})`}
          />
        ) : null}
      </svg>
    </span>
  );
}

export function SpaceTabs({
  view,
  model,
  selection,
  mutations,
  onWindowChange,
  goalWindowStart,
}: {
  readonly view: SpaceBodyProps;
  readonly model: SpacePresentation;
  readonly selection: SpaceSelection;
  readonly mutations: SpaceMutations;
  readonly onWindowChange: (start: number) => void;
  readonly goalWindowStart: number;
}) {
  const { level, space, onTabChange, selectedItemId, onOpenAction, onOpenGoal, onOpenThread } =
    view;
  const {
    visibleTabs,
    effectiveSpaceTab,
    hasAnySpaceActions,
    u,
    goalLookup,
    spaceId,
    openGoals,
    achievedGoals,
    ringedGoals,
    maxWindowStart,
  } = model;
  const {
    hoveredActionId,
    rowRefs,
    setHoveredActionId,
    setSnoozedFoldOpen,
    snoozedFoldOpen,
    setRecentFoldOpen,
    recentFoldOpen,
    setCreateGoalOpen,
    hoveredGoalId,
    setHoveredGoalId,
    setHoveredThreadKey,
    hoveredThreadKey,
  } = selection;
  const { mutate, isPending, runGoalMutation } = mutations;
  const tabButtonRefs = useRef<Partial<Record<OrbitSpaceTab, HTMLButtonElement | null>>>({});
  // Synchronize visible 8-ring goal window as user scrolls the Goals list
  const handleGoalsListScroll = (scrollTop: number) => {
    if (level !== "space" || effectiveSpaceTab !== "goals" || ringedGoals.length <= 8) return;
    let firstVisible = 0;
    for (let i = 0; i < ringedGoals.length; i += 1) {
      const g = ringedGoals[i];
      if (!g) continue;
      const row = rowRefs.current.get(`goal:${g.id}`);
      if (!row) continue;
      if (row.offsetTop + row.offsetHeight * 0.45 >= scrollTop) {
        firstVisible = i;
        break;
      }
    }
    const clamped = Math.max(0, Math.min(maxWindowStart, firstVisible));
    if (clamped !== goalWindowStart) {
      onWindowChange(clamped);
    }
  };

  // Keyboard navigation for ARIA tablist (moves DOM focus to newly selected tab)
  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    current: OrbitSpaceTab,
  ) => {
    const idx = visibleTabs.findIndex((item) => item.id === current);
    if (idx < 0 || visibleTabs.length < 2) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = visibleTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = visibleTabs[nextIdx];
      if (nextTab) {
        onTabChange(nextTab.id);
        tabButtonRefs.current[nextTab.id]?.focus();
      }
    }
  };

  const sortedThreads = sortThreadsForList(space.allThreads);
  const workingThreads = space.activeThreads.filter((t) => t.status === "working");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Dynamic ARIA Tablist (empty Actions/Threads hidden) */}
      {visibleTabs.length >= 2 ? (
        <div className="ob-tabs" role="tablist" aria-label={`${space.name} sections`}>
          {visibleTabs.map((item) => {
            const isActive = effectiveSpaceTab === item.id;
            return (
              <button
                key={item.id}
                ref={(node) => {
                  tabButtonRefs.current[item.id] = node;
                }}
                type="button"
                role="tab"
                id={`orbit-tab-${item.id}`}
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                className={cn("ob-tab", isActive && "on")}
                onClick={() => onTabChange(item.id)}
                onKeyDown={(e) => handleTabKeyDown(e, item.id)}
              >
                <span>{item.label}</span>
                {item.count > 0 ? <i>{item.count}</i> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/70 pb-2.5">
          <span
            id={`orbit-tab-${effectiveSpaceTab}`}
            className="font-semibold tracking-[-0.012em] text-foreground"
            style={{ fontSize: "calc(var(--u, 10px) * 1.75)" }}
          >
            {visibleTabs[0]?.label ?? "Goals"}
          </span>
          {(visibleTabs[0]?.count ?? 0) > 0 ? (
            <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-xs font-semibold text-foreground/80 tabular-nums">
              {visibleTabs[0]?.count}
            </span>
          ) : null}
        </div>
      )}

      {/* Scrollable Tab Panel inside #obList + #obBar */}
      <div
        role="tabpanel"
        aria-labelledby={`orbit-tab-${effectiveSpaceTab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {effectiveSpaceTab === "actions" ? (
          !hasAnySpaceActions ? (
            <div className="flex flex-1 items-center justify-center py-8">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Nothing waiting on you</EmptyTitle>
                  <EmptyDescription>
                    All open actions for {space.name} are clear right now.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <OrbitScrollPane u={u} resetKey={`actions:${space.id}`}>
              <div className="space-y-4">
                {space.openActions.length > 0 ? (
                  <div className="space-y-1">
                    {space.openActions.map((item) => {
                      const tone = item.tone ?? actionKindToTone(item.kind);
                      const color = ORBIT_TONE_COLORS[tone];
                      const inkColor = ORBIT_TONE_INK_VARS[tone];
                      const itemId = `action:${item.id}`;
                      const isLit = selectedItemId === itemId || hoveredActionId === item.id;
                      const age = shortAge(item.createdAt);
                      const linkedGoal = item.goalId ? (goalLookup.get(item.goalId) ?? null) : null;

                      return (
                        <button
                          key={item.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(itemId, node);
                            else rowRefs.current.delete(itemId);
                          }}
                          type="button"
                          className={cn("ob-row", isLit && "is-lit")}
                          style={{
                            padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                          }}
                          onMouseEnter={() => setHoveredActionId(item.id)}
                          onMouseLeave={() =>
                            setHoveredActionId((prev) => (prev === item.id ? null : prev))
                          }
                          onClick={() => onOpenAction(item.id)}
                        >
                          <span
                            aria-hidden="true"
                            className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full"
                            style={{ background: color, color: orbitToneBadgeInk(tone) }}
                          >
                            <ActionKindGlyph
                              centerTriangle
                              kind={item.kind}
                              className="size-3.5 stroke-[2.4]"
                            />
                          </span>
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="ob-row-title block truncate">{item.ask}</span>
                            <span className="ob-row-sub flex items-center gap-x-1.5 truncate">
                              <span className="shrink-0" style={{ color: inkColor }}>
                                {actionKindLabel(item.action)}
                              </span>
                              {age ? (
                                <>
                                  <span aria-hidden="true" className="shrink-0 opacity-50">
                                    ·
                                  </span>
                                  <span className="shrink-0 tabular-nums">{age}</span>
                                </>
                              ) : null}
                              {linkedGoal ? (
                                <>
                                  <span aria-hidden="true" className="shrink-0 opacity-50">
                                    ·
                                  </span>
                                  <span className="truncate">{linkedGoal.title}</span>
                                </>
                              ) : null}
                            </span>
                            {item.summary ? (
                              <span className="ob-row-sub block truncate opacity-85">
                                {item.summary}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="px-3 pt-1 text-xs text-muted-foreground">
                    Nothing waiting on you right now.
                  </p>
                )}

                {/* Collapsible Snoozed Actions with Wake & Change time */}
                {space.snoozedActions.length > 0 ? (
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setSnoozedFoldOpen((v) => !v)}
                      className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {snoozedFoldOpen ? (
                        <ChevronDownIcon className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronRightIcon className="size-3.5 shrink-0" />
                      )}
                      <span>Snoozed</span>
                      <span className="tabular-nums opacity-75">
                        ({space.snoozedActions.length})
                      </span>
                    </button>

                    {snoozedFoldOpen ? (
                      <div className="space-y-1">
                        {space.snoozedActions.map((item) => {
                          const linkedGoal = item.goalId
                            ? (goalLookup.get(item.goalId) ?? null)
                            : null;
                          const wakePending = isPending(`action:wake:${item.id}`);
                          const snoozePending = isPending(`action:snooze:${item.id}`);
                          return (
                            <div
                              key={item.id}
                              className="ob-row group items-center"
                              style={{
                                padding: "calc(var(--u, 10px) * 0.9) calc(var(--u, 10px) * 1.4)",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => onOpenAction(item.id)}
                                className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left focus-visible:outline-none"
                              >
                                <span
                                  aria-hidden="true"
                                  className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-info/16 text-info-foreground"
                                >
                                  <AlarmClockIcon className="size-3.5" />
                                </span>
                                <span className="min-w-0 flex-1 space-y-0.5">
                                  <span className="ob-row-title block truncate">{item.ask}</span>
                                  <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="text-info-foreground tabular-nums">
                                      Wakes {formatSnoozeWake(item.action.snoozedUntil)}
                                    </span>
                                    {linkedGoal ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span className="truncate">{linkedGoal.title}</span>
                                      </>
                                    ) : null}
                                  </span>
                                </span>
                              </button>
                              <div className="flex shrink-0 items-center gap-1">
                                <SnoozeMenu
                                  disabled={wakePending || snoozePending}
                                  dueAt={linkedGoal?.dueAt as typeof item.action.snoozedUntil}
                                  action={item.action}
                                  side="bottom"
                                  align="end"
                                  showShortcut={false}
                                  stopTriggerPropagation
                                  onSelectPreset={(preset: SnoozePreset) =>
                                    void runGoalMutation(
                                      `action:snooze:${item.id}`,
                                      `Snoozed (${preset.label.toLowerCase()})`,
                                      () =>
                                        mutate(ECHO_RPC_METHODS.actionsSnooze, {
                                          actionId: item.id,
                                          snoozedUntil: preset.snoozedUntil,
                                        }),
                                    )
                                  }
                                  triggerRender={
                                    <Button
                                      variant="ghost-muted"
                                      size="xs"
                                      disabled={wakePending || snoozePending}
                                    >
                                      Change time
                                    </Button>
                                  }
                                />
                                <Button
                                  variant="outline"
                                  size="xs"
                                  disabled={wakePending || snoozePending}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void runGoalMutation(
                                      `action:wake:${item.id}`,
                                      "Action woken",
                                      () =>
                                        mutate(ECHO_RPC_METHODS.actionsUnsnooze, {
                                          actionId: item.id,
                                        }),
                                    );
                                  }}
                                >
                                  Wake
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Collapsible Recent Decisions (Past Actions Audit) */}
                {space.pastActions.length > 0 ? (
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => setRecentFoldOpen((v) => !v)}
                      className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {recentFoldOpen ? (
                        <ChevronDownIcon className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronRightIcon className="size-3.5 shrink-0" />
                      )}
                      <span>Recent decisions</span>
                      <span className="tabular-nums opacity-75">({space.pastActions.length})</span>
                    </button>

                    {recentFoldOpen ? (
                      <div className="space-y-1">
                        {space.pastActions.slice(0, 12).map((item) => {
                          const receipt = reportDecisionListReceipt(item.action);
                          const detail =
                            resolvedOptionLabel(item.action) ??
                            (formatResolvedAnswersSummary(item.action) || undefined) ??
                            item.action.resolution?.note ??
                            item.action.resolution?.rationale ??
                            item.summary;
                          const resolvedAge = shortAge(item.action.resolvedAt ?? item.createdAt);

                          return (
                            <button
                              key={item.id}
                              type="button"
                              className="ob-row"
                              style={{
                                padding: "calc(var(--u, 10px) * 0.9) calc(var(--u, 10px) * 1.4)",
                              }}
                              onClick={() => onOpenAction(item.id)}
                            >
                              <span
                                aria-hidden="true"
                                className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                              >
                                <HistoryIcon className="size-3.5" />
                              </span>
                              <span className="min-w-0 flex-1 space-y-0.5">
                                <span className="ob-row-title block truncate">{item.ask}</span>
                                <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                  <span className="font-medium text-foreground/75">
                                    {decisionHistoryLabel(item.action)}
                                  </span>
                                  {resolvedAge ? (
                                    <>
                                      <span aria-hidden="true" className="opacity-50">
                                        ·
                                      </span>
                                      <span className="tabular-nums">{resolvedAge}</span>
                                    </>
                                  ) : null}
                                  {receipt ? <span className="truncate">{receipt}</span> : null}
                                  {detail ? (
                                    <>
                                      <span aria-hidden="true" className="opacity-50">
                                        ·
                                      </span>
                                      <span className="truncate">{detail}</span>
                                    </>
                                  ) : null}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </OrbitScrollPane>
          )
        ) : effectiveSpaceTab === "goals" ? (
          space.goals.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-8">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>No goals yet</EmptyTitle>
                  <EmptyDescription>
                    Create a goal with checks so Echo can drive work forward and show its ring here.
                  </EmptyDescription>
                </EmptyHeader>
                {spaceId ? (
                  <Button variant="outline" size="sm" onClick={() => setCreateGoalOpen(true)}>
                    <PlusIcon className="size-3.5" />
                    <span>New goal</span>
                  </Button>
                ) : null}
              </Empty>
            </div>
          ) : (
            <OrbitScrollPane
              u={u}
              resetKey={`goals:${space.id}`}
              onScrollTopChange={handleGoalsListScroll}
            >
              <div className="space-y-4">
                {/* Open / Paused Goals + Contextual Inline "+ New goal" Row */}
                {openGoals.length > 0 || spaceId ? (
                  <div className="space-y-1">
                    {openGoals.map((g) => {
                      const itemId = `goal:${g.id}`;
                      const isLit = hoveredGoalId === g.id || selectedItemId === itemId;
                      const nextCheck =
                        g.checks.find((c) => !c.met && c.tone === "you") ??
                        g.checks.find((c) => !c.met && c.tone === "run") ??
                        g.checks.find((c) => !c.met && c.tone === "bad") ??
                        null;
                      const pastDue = isPastDue(g.dueAt);

                      return (
                        <button
                          key={g.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(itemId, node);
                            else rowRefs.current.delete(itemId);
                          }}
                          type="button"
                          className={cn("ob-row", isLit && "is-lit")}
                          style={{
                            padding: "calc(var(--u, 10px) * 1.05) calc(var(--u, 10px) * 1.4)",
                          }}
                          onMouseEnter={() => setHoveredGoalId(g.id)}
                          onMouseLeave={() =>
                            setHoveredGoalId((prev) => (prev === g.id ? null : prev))
                          }
                          onClick={() => {
                            if (spaceId) {
                              onOpenGoal(spaceId, g.id);
                            }
                          }}
                        >
                          <MiniGoalRing goal={g} />
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="ob-row-title block truncate">{g.title}</span>
                            <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="tabular-nums">
                                {g.goal.closeMode === "standing"
                                  ? "Kept true"
                                  : `${g.metCount} of ${g.totalCount}`}
                              </span>
                              {g.status === "paused" ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span>Paused</span>
                                </>
                              ) : null}
                              {g.dueAt ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span
                                    className={cn(
                                      "tabular-nums",
                                      pastDue && "font-medium text-destructive-foreground",
                                    )}
                                  >
                                    {pastDue ? "Overdue · " : "Due "}
                                    {formatShortDate(g.dueAt)}
                                  </span>
                                </>
                              ) : null}
                              {g.openActionCount > 0 ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span style={{ color: ORBIT_TONE_INK_VARS["you"] }}>
                                    {g.openActionCount} {g.openActionCount === 1 ? "waits" : "wait"}{" "}
                                    on you
                                  </span>
                                </>
                              ) : null}
                              {g.hasWorking ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span style={{ color: "var(--ob-fg)" }}>Under way</span>
                                </>
                              ) : null}
                              {g.hasFailed ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span style={{ color: ORBIT_TONE_INK_VARS["bad"] }}>Stopped</span>
                                </>
                              ) : null}
                            </span>
                            {nextCheck ? (
                              <span className="ob-row-sub flex items-center gap-2 pt-0.5">
                                <span
                                  aria-hidden="true"
                                  className="size-1.5 shrink-0 rounded-full"
                                  style={{
                                    background:
                                      nextCheck.tone === "run"
                                        ? "var(--ob-fg)"
                                        : ORBIT_TONE_COLORS[nextCheck.tone],
                                  }}
                                />
                                <span className="truncate">{nextCheck.text}</span>
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                    {spaceId ? (
                      <button
                        type="button"
                        data-orbit-new-goal=""
                        className="ob-row ob-row-add"
                        onClick={() => setCreateGoalOpen(true)}
                      >
                        <span aria-hidden="true" className="ob-row-add-ring">
                          <PlusIcon className="size-3.5" />
                        </span>
                        <span>New goal</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Achieved Goals */}
                {achievedGoals.length > 0 ? (
                  <div className="space-y-1">
                    <h3 className="flex items-center gap-2 px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                      <span>Achieved</span>
                      <Badge variant="secondary" size="sm" className="tabular-nums">
                        {achievedGoals.length}
                      </Badge>
                    </h3>
                    {achievedGoals.map((g) => {
                      const itemId = `goal:${g.id}`;
                      const isLit = hoveredGoalId === g.id || selectedItemId === itemId;
                      return (
                        <button
                          key={g.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(itemId, node);
                            else rowRefs.current.delete(itemId);
                          }}
                          type="button"
                          className={cn("ob-row", isLit && "is-lit")}
                          style={{
                            padding: "calc(var(--u, 10px) * 0.9) calc(var(--u, 10px) * 1.4)",
                          }}
                          onMouseEnter={() => setHoveredGoalId(g.id)}
                          onMouseLeave={() =>
                            setHoveredGoalId((prev) => (prev === g.id ? null : prev))
                          }
                          onClick={() => {
                            if (spaceId) {
                              onOpenGoal(spaceId, g.id);
                            }
                          }}
                        >
                          <MiniGoalRing goal={g} />
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="ob-row-title block truncate text-muted-foreground">
                              {g.title}
                            </span>
                            <span className="ob-row-sub block tabular-nums">
                              {g.metCount} of {g.totalCount}
                              {g.goal.achievedAt
                                ? ` · Achieved ${formatShortDate(g.goal.achievedAt)}`
                                : ""}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Compact "At work" summary */}
                {workingThreads.length > 0 ? (
                  <div className="space-y-1 pt-1">
                    <h3 className="px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                      At work
                    </h3>
                    {workingThreads.slice(0, 3).map((thread) => (
                      <button
                        key={thread.key}
                        type="button"
                        className="ob-row"
                        style={{
                          padding: "6px calc(var(--u, 10px) * 1.4)",
                        }}
                        onMouseEnter={() => setHoveredThreadKey(thread.key)}
                        onMouseLeave={() =>
                          setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                        }
                        onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                      >
                        <span
                          aria-hidden="true"
                          className="mt-1.5 size-2 shrink-0 rounded-full"
                          style={{ background: "var(--ob-fg)" }}
                        />
                        <span className="truncate text-sm text-muted-foreground">
                          {thread.title}
                        </span>
                      </button>
                    ))}
                    {workingThreads.length > 3 ? (
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        className="ml-1"
                        onClick={() => onTabChange("threads")}
                      >
                        {workingThreads.length - 3} more working
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </OrbitScrollPane>
          )
        ) : sortedThreads.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-8">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No threads yet</EmptyTitle>
                <EmptyDescription>
                  Work threads in {space.name} will appear here as soon as activity begins.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <OrbitScrollPane u={u} resetKey={`threads:${space.id}`}>
            <div className="space-y-1">
              {sortedThreads.map((thread) => {
                const itemId = `thread:${thread.key}`;
                const isLit = selectedItemId === itemId || hoveredThreadKey === thread.key;
                const age = shortAge(thread.updatedAt);

                return (
                  <button
                    key={thread.key}
                    ref={(node) => {
                      if (node) rowRefs.current.set(itemId, node);
                      else rowRefs.current.delete(itemId);
                    }}
                    type="button"
                    className={cn("ob-row", isLit && "is-lit")}
                    style={{
                      padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                    }}
                    onMouseEnter={() => setHoveredThreadKey(thread.key)}
                    onMouseLeave={() =>
                      setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                    }
                    onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 inline-flex size-4 shrink-0 items-center justify-center"
                    >
                      <span
                        className="size-2.5 rounded-full"
                        style={{ background: threadDotFill(thread) }}
                      />
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="ob-row-title block truncate">{thread.title}</span>
                      <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span
                          style={
                            thread.actionId || thread.status === "waiting"
                              ? { color: ORBIT_TONE_INK_VARS["you"] }
                              : thread.status === "failed"
                                ? { color: ORBIT_TONE_INK_VARS["bad"] }
                                : undefined
                          }
                        >
                          {describeThreadStatus(thread)}
                        </span>
                        {thread.repoTitle ? (
                          <>
                            <span aria-hidden="true" className="opacity-50">
                              ·
                            </span>
                            <span className="truncate">{thread.repoTitle}</span>
                          </>
                        ) : null}
                        {thread.branch ? (
                          <>
                            <span aria-hidden="true" className="opacity-50">
                              ·
                            </span>
                            <code className="truncate font-mono text-[0.9em]">{thread.branch}</code>
                          </>
                        ) : null}
                        {age ? (
                          <>
                            <span aria-hidden="true" className="opacity-50">
                              ·
                            </span>
                            <span className="tabular-nums">{age}</span>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </OrbitScrollPane>
        )}
      </div>
    </div>
  );
}
