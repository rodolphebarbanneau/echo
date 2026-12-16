import { ECHO_RPC_METHODS, type Goal, type GoalCheckId } from "@echo/contracts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import { Badge, Button, Input, SettingsSection, Switch } from "../t3";
import {
  LOOP_SCHEDULE_PRESETS,
  deriveGoalLoopRuns,
  describeGoalLoop,
  validateCronExpression,
  type GoalLoopRunTone,
} from "./GoalView.logic";
import { GoalOptions } from "./GoalOptions";
import { useGoalDraft } from "./useGoalDraft";
import type { GoalMutations } from "./useGoalMutations";

const SCHEDULE_OPTIONS = [
  ...LOOP_SCHEDULE_PRESETS.map(({ value, label }) => ({ value: value ?? "__events__", label })),
  { value: "__custom__", label: "Custom…" },
];

export function GoalLoop({
  goal,
  loop,
  loopRuns,
  draft,
  mutations,
  onViewCheck,
}: {
  readonly goal: Goal;
  readonly loop: ReturnType<typeof describeGoalLoop>;
  readonly loopRuns: ReturnType<typeof deriveGoalLoopRuns>;
  readonly draft: ReturnType<typeof useGoalDraft>;
  readonly mutations: GoalMutations;
  readonly onViewCheck?: (checkId: GoalCheckId) => void;
}) {
  const { isPending, mutate, runMutation, requestRun } = mutations;
  const { draft: cronDraft, edit, finish, inputRef } = draft;
  const descriptionId = useId();
  const scheduleKey = "loop:schedule:" + goal.id;
  const runKey = "loop:" + goal.id;
  const currentScheduleMatchesPreset = LOOP_SCHEDULE_PRESETS.some(
    (preset) => preset.value === (goal.loopSchedule ?? null),
  );
  const showCustomSchedule = !!cronDraft || !currentScheduleMatchesPreset;

  const effectiveCronInput = cronDraft?.value ?? goal.loopSchedule ?? "";
  const trimmedCronInput = effectiveCronInput.trim();
  const cronValidation = trimmedCronInput ? validateCronExpression(trimmedCronInput) : null;
  const cronChanged = (trimmedCronInput || null) !== (goal.loopSchedule ?? null);
  const confirmedByRefresh = !!cronDraft?.error && !cronChanged;
  const canSaveCron =
    !isPending(scheduleKey) && cronChanged && (cronValidation === null || cronValidation.ok);

  const saveSchedule = async (next: string | null, preset = false) => {
    const saved = await runMutation(scheduleKey, "Loop schedule saved", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, { goalId: goal.id, loopSchedule: next }),
    );
    if (saved !== undefined && (!preset || saved)) finish(saved);
  };
  const handleSaveCronSchedule = () => {
    if (canSaveCron) void saveSchedule(cronValidation?.ok ? cronValidation.normalized : null);
  };

  return (
    <>
      <SettingsSection title="Continuous loop">
        <div className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5">
          <div className="flex min-w-0 flex-[1_1_14rem] items-start gap-3">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
              {loop.active ? (
                <RefreshCwIcon className="size-4 text-info" />
              ) : (
                <PauseIcon className="size-4 text-muted-foreground" />
              )}
            </span>
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium text-foreground">{loop.title}</p>
              <p
                id={descriptionId}
                className="max-w-prose text-xs leading-relaxed text-muted-foreground"
              >
                {loop.description}
              </p>
            </div>
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-2.5">
            {loop.active ? (
              <Button
                variant="outline"
                size="xs"
                disabled={isPending(runKey)}
                onClick={() => void requestRun(goal.id)}
              >
                <PlayIcon className="size-3" />
                <span>Run now</span>
              </Button>
            ) : null}
            <Switch
              checked={goal.loopEnabled}
              disabled={isPending("loop:toggle")}
              aria-label="Toggle continuous loop"
              aria-describedby={descriptionId}
              onCheckedChange={(checked) =>
                void runMutation(
                  "loop:toggle",
                  checked ? "Loop preference saved · On" : "Loop preference saved · Off",
                  () =>
                    mutate(ECHO_RPC_METHODS.goalsUpdate, {
                      goalId: goal.id,
                      loopEnabled: Boolean(checked),
                    }),
                )
              }
            />
          </div>
        </div>

        {goal.loopEnabled ? (
          <div className="space-y-3 px-4 py-3">
            <GoalOptions
              label="Loop schedule"
              options={SCHEDULE_OPTIONS}
              value={showCustomSchedule ? "__custom__" : (goal.loopSchedule ?? "__events__")}
              disabled={isPending(scheduleKey)}
              onChange={(next) => {
                if (next === "__custom__") {
                  edit(goal.loopSchedule ?? "");
                  return;
                }
                const preset = LOOP_SCHEDULE_PRESETS.find(
                  (p) => (p.value ?? "__events__") === next,
                );
                if (!preset) return;
                void saveSchedule(preset.value, true);
              }}
            />

            {showCustomSchedule ? (
              <div className="space-y-1.5">
                <div className="flex flex-col items-end gap-2 @min-[26rem]/goal:flex-row @min-[26rem]/goal:items-center">
                  <Input
                    ref={inputRef}
                    size="compact"
                    font="mono"
                    aria-label="Custom cron schedule"
                    aria-invalid={cronValidation !== null && !cronValidation.ok}
                    placeholder="Custom 5-field cron (e.g. */30 * * * *)"
                    value={effectiveCronInput}
                    onChange={(e) => edit(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSaveCron) {
                        e.preventDefault();
                        handleSaveCronSchedule();
                      }
                    }}
                  />
                  {cronDraft && (
                    <Button
                      variant="ghost"
                      size="compact"
                      disabled={isPending(scheduleKey)}
                      onClick={() => finish()}
                    >
                      {confirmedByRefresh ? "Done" : "Cancel"}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="compact"
                    disabled={!canSaveCron}
                    onClick={handleSaveCronSchedule}
                  >
                    {confirmedByRefresh ? "Saved" : cronDraft?.error ? "Retry" : "Save schedule"}
                  </Button>
                </div>

                {confirmedByRefresh ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    This schedule already matches the saved value.
                  </p>
                ) : cronDraft?.error ? (
                  <p role="alert" className="text-xs text-destructive-foreground">
                    {cronDraft.error} Saved schedule · {goal.loopSchedule ?? "On events only"}
                  </p>
                ) : null}
                {cronValidation !== null ? (
                  cronValidation.ok ? (
                    <p className="text-2xs text-muted-foreground">
                      Master’s local clock ·{" "}
                      <span className="font-medium text-foreground">{cronValidation.summary}</span>
                    </p>
                  ) : (
                    <p className="text-2xs text-destructive-foreground">{cronValidation.error}</p>
                  )
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </SettingsSection>

      {/* What the loop did */}
      <GoalLoopTimeline loopRuns={loopRuns} onViewCheck={onViewCheck} />
    </>
  );
}

function timelineToneBadgeVariant(
  tone: GoalLoopRunTone,
): "success" | "info" | "warning" | "error" | "secondary" {
  switch (tone) {
    case "success":
      return "success";
    case "info":
      return "info";
    case "warning":
      return "warning";
    case "error":
      return "error";
    case "neutral":
      return "secondary";
  }
}

function focusGoalCheckRow(checkId: GoalCheckId, origin: HTMLElement | null): void {
  const scope = origin?.closest<HTMLElement>("[data-echo-goal-content]") ?? document;
  const rows = scope.querySelectorAll<HTMLElement>("[data-goal-check-id]");
  for (const row of rows) {
    if (row.dataset.goalCheckId !== checkId) continue;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    return;
  }
}

export function GoalLoopTimeline({
  loopRuns,
  onViewCheck,
}: {
  readonly loopRuns: ReturnType<typeof deriveGoalLoopRuns>;
  readonly onViewCheck?: ((checkId: GoalCheckId) => void) | undefined;
}) {
  const timelineId = useId();
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleViewCheck = (checkId: GoalCheckId, origin: HTMLElement | null) => {
    if (onViewCheck) {
      onViewCheck(checkId);
      return;
    }
    focusGoalCheckRow(checkId, origin);
  };

  return (
    <SettingsSection title="What the loop did">
      {loopRuns.length === 0 ? (
        <p className="px-4 py-4 text-xs text-muted-foreground">No recent activity available</p>
      ) : (
        <ol className="divide-y divide-border/50">
          {loopRuns.map((entry) => {
            const hasDetails =
              entry.count > 1 || entry.items.some((item) => Boolean(item.diagnostic));
            const isExpanded = expandedIds.has(entry.id);
            const detailsId = `${timelineId}-details-${entry.id}`;
            const secondaryLine = [entry.impact, entry.nextStep].filter(Boolean).join(" · ");

            return (
              <li
                key={entry.id}
                data-goal-timeline-entry={entry.id}
                data-goal-timeline-category={entry.category}
                data-goal-timeline-tone={entry.tone}
                className="space-y-1.5 px-4 py-3 text-xs"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-1">
                  <div className="flex min-w-0 flex-[1_1_14rem] flex-wrap items-baseline gap-x-2 gap-y-1">
                    <time
                      dateTime={entry.at}
                      className="shrink-0 text-xs text-muted-foreground tabular-nums"
                    >
                      {relativeTime(entry.at)}
                    </time>
                    <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                      {entry.text}
                    </span>
                  </div>
                  <Badge size="sm" variant={timelineToneBadgeVariant(entry.tone)}>
                    {entry.result}
                  </Badge>
                </div>

                {secondaryLine || entry.checkId || hasDetails ? (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    {secondaryLine ? (
                      <p className="min-w-0 flex-[1_1_14rem] leading-relaxed text-muted-foreground wrap-anywhere">
                        {secondaryLine}
                      </p>
                    ) : (
                      <span className="flex-1" />
                    )}
                    {entry.checkId || hasDetails ? (
                      <div className="ms-auto flex shrink-0 flex-wrap items-center gap-1">
                        {entry.checkId ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={(event) =>
                              handleViewCheck(entry.checkId!, event.currentTarget)
                            }
                          >
                            View check
                          </Button>
                        ) : null}
                        {hasDetails ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-expanded={isExpanded}
                            aria-controls={detailsId}
                            onClick={() => toggleExpanded(entry.id)}
                          >
                            {isExpanded ? (
                              <ChevronDownIcon aria-hidden="true" className="size-3" />
                            ) : (
                              <ChevronRightIcon aria-hidden="true" className="size-3" />
                            )}
                            <span>{entry.count > 1 ? `Details (${entry.count})` : "Details"}</span>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isExpanded ? (
                  <div
                    id={detailsId}
                    className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs"
                  >
                    <ol className="space-y-2">
                      {entry.items.map((item) => (
                        <li key={item.id} className="space-y-0.5">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <time
                              dateTime={item.at}
                              className="shrink-0 text-xs text-muted-foreground tabular-nums"
                            >
                              {relativeTime(item.at)}
                            </time>
                            <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                              {item.event}
                            </span>
                            <Badge size="sm" variant={timelineToneBadgeVariant(item.tone)}>
                              {item.result}
                            </Badge>
                          </div>
                          {item.impact ? (
                            <p className="leading-relaxed text-muted-foreground wrap-anywhere">
                              {item.impact}
                            </p>
                          ) : null}
                          {item.diagnostic ? (
                            <p className="font-mono text-2xs leading-relaxed text-muted-foreground wrap-anywhere">
                              {item.diagnostic}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </SettingsSection>
  );
}
