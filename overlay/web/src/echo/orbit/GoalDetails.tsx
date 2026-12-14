import { ECHO_RPC_METHODS } from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  FlagIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { actionKindLabel } from "../actions/ActionView.logic";
import { formatShortDate, isPastDue, relativeTime } from "../components/EchoBrand";
import { activityLabel, formatLoopScheduleLabel } from "../goals/GoalView.logic";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  SharedTooltipTrigger,
  Spinner,
  cn,
} from "../t3";
import { ORBIT_TONE_COLORS, ORBIT_TONE_INK_VARS } from "./orbitColors";
import type { OrbitRingTone } from "./orbitTypes";
import {
  type SpaceBodyProps,
  formatCheckProofLabel,
  type SpacePresentation,
} from "./spacePresentation";
import type { SpaceSelection } from "./useSpaceSelection";
import { resolveEffectiveCheckMet, type SpaceMutations } from "./useSpaceMutations";
import { OrbitScrollPane } from "./OrbitScrollPane";

/**
 * Check status indicator icon/dot matching Orbit ring tones.
 */
function CheckToneDot({ tone, met }: { readonly tone: OrbitRingTone; readonly met: boolean }) {
  if (met || tone === "ok") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${ORBIT_TONE_COLORS["ok"]} 18%, var(--ob-bg, var(--background)))`,
          color: ORBIT_TONE_INK_VARS["ok"],
        }}
      >
        <CheckIcon className="size-3 stroke-[2.6]" />
      </span>
    );
  }
  if (tone === "run") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--ob-fg, var(--foreground)) 10%, transparent)",
          color: "var(--ob-fg, var(--foreground))",
        }}
      >
        <Spinner size="sm" />
      </span>
    );
  }
  if (tone === "you") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${ORBIT_TONE_COLORS["you"]} 18%, var(--ob-bg, var(--background)))`,
          border: `1.5px solid ${ORBIT_TONE_COLORS["you"]}`,
        }}
      >
        <span className="size-1.5 rounded-full" style={{ background: ORBIT_TONE_COLORS["you"] }} />
      </span>
    );
  }
  if (tone === "bad") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${ORBIT_TONE_COLORS["bad"]} 18%, var(--ob-bg, var(--background)))`,
          color: ORBIT_TONE_INK_VARS["bad"],
        }}
      >
        <AlertTriangleIcon className="size-3 -translate-y-[8%] stroke-[2.4]" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/65"
    >
      <CircleIcon className="size-3.5" />
    </span>
  );
}

export function GoalDetails({
  view,
  model,
  selection,
  mutations,
}: {
  readonly view: SpaceBodyProps;
  readonly model: SpacePresentation;
  readonly selection: SpaceSelection;
  readonly mutations: SpaceMutations;
}) {
  const { goal, space, onBackToSpace, selectedItemId, onOpenAction, onSelectItem, onOpenThread } =
    view;
  const { u, spaceId, openActionLookup } = model;
  const {
    editingGoalTitleId,
    goalTitleDraft,
    setGoalTitleDraft,
    setEditingGoalTitleId,
    newCheckText,
    setNewCheckText,
    hoveredCheckId,
    hoveredActionId,
    rowRefs,
    setHoveredCheckId,
    setHoveredActionId,
  } = selection;
  const {
    mutate,
    isPending,
    runGoalMutation,
    handleRunLoopNow,
    handleSaveGoalTitle,
    handleCreateCheck,
    handleToggleCheckMet,
    optimisticCheckMet,
  } = mutations;
  const goalTitleInputRef = useRef<HTMLInputElement | null>(null);
  // Focus inline goal title input when entering rename mode
  useEffect(() => {
    if (!editingGoalTitleId) return;
    const input = goalTitleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingGoalTitleId]);

  if (!goal || !spaceId)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Goal not found</EmptyTitle>
            <EmptyDescription>
              This goal may have been removed or belongs to another space.
            </EmptyDescription>
          </EmptyHeader>
          {spaceId ? (
            <Button variant="outline" size="sm" onClick={() => onBackToSpace(spaceId)}>
              <ArrowLeftIcon className="size-3.5" />
              <span>Back to {space.name}</span>
            </Button>
          ) : null}
        </Empty>
      </div>
    );
  const addCheckForm = (
    <form
      className={
        goal.checks.length === 0
          ? "flex w-full max-w-md items-center gap-2"
          : "flex items-center gap-2 px-1 pt-2"
      }
      onSubmit={(event) => {
        event.preventDefault();
        void handleCreateCheck(goal);
      }}
    >
      <div className="relative flex-1">
        <PlusIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          size="compact"
          type="text"
          value={newCheckText}
          disabled={isPending(`check:create:${goal.id}`)}
          placeholder="Add a check…"
          aria-label="Add a check"
          className="[&_input]:pl-7.5"
          onChange={(e) => setNewCheckText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setNewCheckText("");
              e.currentTarget.blur();
            }
          }}
        />
      </div>
      {newCheckText.trim().length > 0 ? (
        <Button
          type="submit"
          size="compact"
          disabled={isPending(`check:create:${goal.id}`)}
          className="shrink-0"
        >
          {isPending(`check:create:${goal.id}`) ? <Spinner size="sm" /> : "Add"}
        </Button>
      ) : null}
    </form>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Goal Back Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 pb-1.5">
        <Button
          variant="ghost-muted"
          size="xs"
          className="-ml-2"
          onClick={() => onBackToSpace(spaceId)}
        >
          <ArrowLeftIcon className="size-3.5" />
          <span>Goals</span>
        </Button>
      </div>

      {/* Goal Title (click to edit), Crisp Single Metadata Line & Controls */}
      <header className="shrink-0 space-y-2.5 border-b border-border/70 pb-4">
        <div>
          {editingGoalTitleId === goal.id ? (
            <Input
              ref={goalTitleInputRef}
              size="compact"
              type="text"
              value={goalTitleDraft}
              aria-label="Goal title"
              disabled={isPending(`goal:title:${goal.id}`)}
              onChange={(e) => setGoalTitleDraft(e.target.value)}
              onBlur={() => void handleSaveGoalTitle(goal)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveGoalTitle(goal);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingGoalTitleId(null);
                }
              }}
              className="[&_input]:font-semibold"
            />
          ) : (
            <h2
              className="font-semibold tracking-[-0.022em] text-balance text-foreground"
              style={{
                fontSize: `clamp(1.25rem, ${(u * 2.75).toFixed(1)}px, 1.85rem)`,
                lineHeight: 1.16,
              }}
            >
              <SharedTooltipTrigger
                side="bottom"
                label="Click to rename goal"
                render={
                  <button
                    type="button"
                    onClick={() => {
                      setGoalTitleDraft(goal.title);
                      setEditingGoalTitleId(goal.id);
                    }}
                    className="w-full cursor-text rounded-md text-left transition-colors hover:bg-[var(--ob-hover)]"
                  />
                }
              >
                {goal.title}
              </SharedTooltipTrigger>
            </h2>
          )}
        </div>

        {/* Single Crisp Metadata Line (checks · due · loop) */}
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
          style={{ fontSize: "clamp(0.76rem, calc(var(--u, 10px) * 1.42), 0.9rem)" }}
        >
          {goal.status === "achieved" ? (
            <>
              <span className="font-medium" style={{ color: ORBIT_TONE_INK_VARS["ok"] }}>
                Achieved
                {goal.goal.achievedAt ? ` ${formatShortDate(goal.goal.achievedAt)}` : ""}
              </span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
            </>
          ) : goal.status === "paused" ? (
            <>
              <span className="font-medium text-foreground/80">Paused</span>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
            </>
          ) : null}

          <span className="tabular-nums">
            {goal.goal.closeMode === "standing"
              ? "Kept true"
              : `${goal.metCount} of ${goal.totalCount} checks`}
          </span>

          {goal.dueAt ? (
            <>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1 tabular-nums",
                  goal.status !== "achieved" && isPastDue(goal.dueAt)
                    ? "font-medium text-destructive-foreground"
                    : "text-foreground/85",
                )}
              >
                <FlagIcon className="size-3" />
                <span>
                  {goal.status !== "achieved" && isPastDue(goal.dueAt) ? "Overdue · " : "Due "}
                  {formatShortDate(goal.dueAt)}
                </span>
              </span>
            </>
          ) : null}

          {goal.status === "active" && (
            <>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span className="inline-flex items-center gap-1">
                <RefreshCwIcon className="size-3" />
                <span>
                  {goal.loopEnabled
                    ? goal.loopSchedule
                      ? `Loop ${formatLoopScheduleLabel(goal.loopSchedule)}`
                      : "Loop on"
                    : "Loop off"}
                </span>
              </span>
            </>
          )}
        </div>

        {/* Goal Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {goal.status === "active" && goal.loopEnabled ? (
            <Button
              variant="outline"
              size="xs"
              disabled={isPending(`loop:${goal.id}`)}
              onClick={() => void handleRunLoopNow(goal)}
            >
              {isPending(`loop:${goal.id}`) ? (
                <Spinner size="sm" />
              ) : (
                <PlayIcon className="size-3" />
              )}
              <span>Run loop now</span>
            </Button>
          ) : null}

          {goal.status !== "achieved" ? (
            <Button
              variant="ghost-muted"
              size="xs"
              disabled={isPending(`goal:status:${goal.id}`)}
              onClick={() =>
                void runGoalMutation(
                  `goal:status:${goal.id}`,
                  goal.status === "paused" ? "Goal resumed" : "Goal paused",
                  () =>
                    mutate(ECHO_RPC_METHODS.goalsUpdate, {
                      goalId: goal.id,
                      status: goal.status === "paused" ? "active" : "paused",
                    }),
                )
              }
            >
              {goal.status === "paused" ? (
                <PlayIcon className="size-3" />
              ) : (
                <PauseIcon className="size-3" />
              )}
              <span>{goal.status === "paused" ? "Resume" : "Pause"}</span>
            </Button>
          ) : null}

          {goal.status === "achieved" ? (
            <Button
              variant="outline"
              size="xs"
              disabled={isPending(`goal:achieve:${goal.id}`)}
              onClick={() =>
                void runGoalMutation(`goal:achieve:${goal.id}`, "Goal reopened", () =>
                  mutate(ECHO_RPC_METHODS.goalsReopen, { goalId: goal.id }),
                )
              }
            >
              <RotateCcwIcon className="size-3" />
              <span>Reopen</span>
            </Button>
          ) : goal.goal.closeMode !== "standing" ? (
            <Button
              variant={
                goal.totalCount > 0 && goal.metCount === goal.totalCount ? "default" : "outline"
              }
              size="xs"
              disabled={isPending(`goal:achieve:${goal.id}`)}
              onClick={() =>
                void runGoalMutation(`goal:achieve:${goal.id}`, "Goal marked as achieved", () =>
                  mutate(ECHO_RPC_METHODS.goalsAchieve, { goalId: goal.id }),
                )
              }
            >
              <CheckCircle2Icon className="size-3" />
              <span>Mark achieved</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Interactive Checks List + Inline "+ Add a check" Input */}
      {goal.checks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 py-8">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No checks yet</EmptyTitle>
              <EmptyDescription>
                Add verifiable checks to this goal so Echo can track progress here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
          {addCheckForm}
        </div>
      ) : (
        <OrbitScrollPane u={u} resetKey={`goal:${goal.id}`}>
          <div className="space-y-1">
            {goal.checks.map((check) => {
              const effectiveMet = resolveEffectiveCheckMet(check, optimisticCheckMet);
              const checkItemId = `check:${check.id}`;
              const isSelected =
                selectedItemId === checkItemId ||
                (check.actionId !== null && selectedItemId === `action:${check.actionId}`);
              const isLit =
                isSelected ||
                hoveredCheckId === check.id ||
                (check.actionId !== null && hoveredActionId === check.actionId);
              const checkPending = isPending(`check:${check.id}`);
              const linkedAction = check.actionId
                ? (openActionLookup.get(check.actionId) ?? null)
                : null;
              const effectiveTone: OrbitRingTone = effectiveMet ? "ok" : check.tone;
              const isHumanUnmet =
                !effectiveMet && !linkedAction && check.check.decider === "human";

              return (
                <div
                  key={check.id}
                  ref={(node) => {
                    if (node) rowRefs.current.set(checkItemId, node);
                    else rowRefs.current.delete(checkItemId);
                  }}
                  className={cn(
                    "ob-check-row group",
                    isLit && "is-lit",
                    linkedAction && "cursor-pointer",
                  )}
                  style={{
                    padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.3)",
                  }}
                  onMouseEnter={() => {
                    setHoveredCheckId(check.id);
                    if (linkedAction) {
                      setHoveredActionId(linkedAction.id);
                    }
                  }}
                  onMouseLeave={() => {
                    setHoveredCheckId((prev) => (prev === check.id ? null : prev));
                    if (linkedAction) {
                      setHoveredActionId((prev) => (prev === linkedAction.id ? null : prev));
                    }
                  }}
                  onClick={() => {
                    if (linkedAction) {
                      onOpenAction(linkedAction.id);
                      return;
                    }
                    onSelectItem(checkItemId);
                  }}
                >
                  <div className="mt-0.5">
                    <CheckToneDot tone={effectiveTone} met={effectiveMet} />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p
                          className={cn(
                            "font-medium",
                            effectiveMet ? "text-muted-foreground" : "text-foreground",
                          )}
                          style={{
                            fontSize: "clamp(0.88rem, calc(var(--u, 10px) * 1.68), 1.08rem)",
                            lineHeight: 1.32,
                          }}
                        >
                          {check.text}
                        </p>

                        <div
                          className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground"
                          style={{
                            fontSize: "clamp(0.75rem, calc(var(--u, 10px) * 1.35), 0.88rem)",
                            lineHeight: 1.35,
                          }}
                        >
                          {effectiveMet ? (
                            <>
                              <span
                                className="font-medium"
                                style={{ color: ORBIT_TONE_INK_VARS["ok"] }}
                              >
                                {formatCheckProofLabel(check)}
                              </span>
                              {check.proofText ? (
                                <>
                                  <span aria-hidden="true" className="opacity-45">
                                    ·
                                  </span>
                                  <span className="truncate">{check.proofText}</span>
                                </>
                              ) : null}
                              {check.check.proofAt ? (
                                <>
                                  <span aria-hidden="true" className="opacity-45">
                                    ·
                                  </span>
                                  <span className="tabular-nums">
                                    {relativeTime(check.check.proofAt)}
                                  </span>
                                </>
                              ) : null}
                            </>
                          ) : linkedAction ? (
                            <>
                              <span
                                className="font-medium"
                                style={{ color: ORBIT_TONE_INK_VARS[linkedAction.tone] }}
                              >
                                {actionKindLabel(linkedAction.action)}
                              </span>
                              <span aria-hidden="true" className="opacity-45">
                                ·
                              </span>
                              <span className="truncate text-foreground/85">
                                {linkedAction.ask}
                              </span>
                            </>
                          ) : (
                            <>
                              <span
                                style={
                                  effectiveTone === "you"
                                    ? { color: ORBIT_TONE_INK_VARS["you"] }
                                    : effectiveTone === "bad"
                                      ? { color: ORBIT_TONE_INK_VARS["bad"] }
                                      : effectiveTone === "run"
                                        ? { color: "var(--ob-fg)" }
                                        : undefined
                                }
                              >
                                {activityLabel(check.activity)}
                              </span>
                              {check.check.expectedProof ? (
                                <>
                                  <span aria-hidden="true" className="opacity-45">
                                    ·
                                  </span>
                                  <span className="truncate">
                                    Proof: {check.check.expectedProof}
                                  </span>
                                </>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>

                      {/* Subtle borderless Mark as met (human unmet without Action) or hover Undo (met) */}
                      {!linkedAction ? (
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          disabled={checkPending}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleToggleCheckMet(check);
                          }}
                          className={cn(
                            "shrink-0 transition-opacity",
                            !isHumanUnmet &&
                              !checkPending &&
                              "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                          )}
                        >
                          {checkPending ? (
                            <Spinner size="sm" />
                          ) : effectiveMet ? (
                            <RotateCcwIcon className="size-3" />
                          ) : (
                            <CheckIcon className="size-3" />
                          )}
                          <span>{effectiveMet ? "Undo" : "Mark as met"}</span>
                        </Button>
                      ) : null}
                    </div>

                    {/* Linked Thread chips */}
                    {check.linkedThreadIds.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {check.linkedThreadIds.map((linked) => (
                          <Button
                            key={`${linked.environmentId}:${linked.threadId}`}
                            variant="ghost-muted"
                            size="xs-pill"
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenThread(linked.environmentId, linked.threadId);
                            }}
                            className="max-w-full"
                          >
                            <MessageSquareIcon className="size-3 shrink-0" />
                            <span className="max-w-[200px] truncate">{linked.title}</span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}

            {addCheckForm}
          </div>
        </OrbitScrollPane>
      )}
    </div>
  );
}
