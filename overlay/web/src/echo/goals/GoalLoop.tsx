import { ECHO_RPC_METHODS, type Goal, type GoalId } from "@echo/contracts";
import { PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import { Button, Input, SettingsSection, Switch, cn, toastManager } from "../t3";
import {
  LOOP_SCHEDULE_PRESETS,
  deriveGoalLoopRuns,
  describeGoalLoop,
  validateCronExpression,
} from "./GoalView.logic";
import { GoalOptions } from "./GoalOptions";
import type { GoalMutations } from "./useGoalMutations";

const SCHEDULE_OPTIONS = [
  ...LOOP_SCHEDULE_PRESETS.map(({ value, label }) => ({ value: value ?? "__events__", label })),
  { value: "__custom__", label: "Custom…" },
];

export function useLoopScheduleDraft() {
  // Continuous loop custom cron draft & disclosure (null = follow server value)
  const [cronDraft, setCronDraft] = useState<{
    readonly goalId: GoalId;
    readonly value: string;
  } | null>(null);
  const [customScheduleOpenFor, setCustomScheduleOpenFor] = useState<GoalId | null>(null);

  return { cronDraft, setCronDraft, customScheduleOpenFor, setCustomScheduleOpenFor };
}
export function GoalLoop({
  goal,
  loop,
  loopRuns,
  draft,
  mutations,
}: {
  readonly goal: Goal;
  readonly loop: ReturnType<typeof describeGoalLoop>;
  readonly loopRuns: ReturnType<typeof deriveGoalLoopRuns>;
  readonly draft: ReturnType<typeof useLoopScheduleDraft>;
  readonly mutations: GoalMutations;
}) {
  const { isPending, runWithPending, mutate, runMutation } = mutations;
  const { cronDraft, setCronDraft, customScheduleOpenFor, setCustomScheduleOpenFor } = draft;
  const handleRunLoopNow = async () => {
    if (isPending("loop:runNow")) return;
    await runWithPending("loop:runNow", async () => {
      try {
        const res = await mutate<{ readonly triggered: boolean }>(
          ECHO_RPC_METHODS.goalsRunLoopNow,
          { goalId: goal.id },
        );
        toastManager.add({
          title: res.triggered ? "Loop run triggered" : "Loop checked",
          description: res.triggered
            ? "The orchestrator is evaluating unmet checks now."
            : "All unmet checks already have active work or are held open.",
          type: res.triggered ? "success" : "info",
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const currentScheduleMatchesPreset = LOOP_SCHEDULE_PRESETS.some(
    (preset) => preset.value === (goal.loopSchedule ?? null),
  );
  const showCustomSchedule = customScheduleOpenFor === goal.id || !currentScheduleMatchesPreset;

  const effectiveCronInput =
    cronDraft?.goalId === goal.id ? cronDraft.value : (goal.loopSchedule ?? "");
  const trimmedCronInput = effectiveCronInput.trim();
  const cronValidation = trimmedCronInput ? validateCronExpression(trimmedCronInput) : null;
  const cronChanged = (trimmedCronInput || null) !== (goal.loopSchedule ?? null);
  const canSaveCron =
    !isPending("loop:schedule") && cronChanged && (cronValidation === null || cronValidation.ok);

  const handleSaveCronSchedule = () => {
    if (!canSaveCron) return;
    const next = cronValidation?.ok ? cronValidation.normalized : null;
    setCronDraft(null);
    if (LOOP_SCHEDULE_PRESETS.some((p) => p.value === next)) {
      setCustomScheduleOpenFor(null);
    }
    void runMutation("loop:schedule", "Loop schedule saved", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        loopSchedule: next,
      }),
    );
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
              <p className="text-xs text-muted-foreground">{loop.description}</p>
            </div>
          </div>
          <div className="ms-auto flex shrink-0 items-center gap-2.5">
            {loop.active ? (
              <Button
                variant="outline"
                size="xs"
                disabled={isPending("loop:runNow")}
                onClick={() => void handleRunLoopNow()}
              >
                <PlayIcon className="size-3" />
                <span>Run now</span>
              </Button>
            ) : null}
            <Switch
              checked={goal.loopEnabled}
              disabled={isPending("loop:toggle")}
              aria-label="Toggle continuous loop"
              onCheckedChange={(checked) =>
                void runMutation("loop:toggle", checked ? "Loop enabled" : "Loop turned off", () =>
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
              disabled={isPending("loop:schedule")}
              onChange={(next) => {
                if (next === "__custom__") {
                  setCustomScheduleOpenFor(goal.id);
                  return;
                }
                const preset = LOOP_SCHEDULE_PRESETS.find(
                  (p) => (p.value ?? "__events__") === next,
                );
                if (!preset) return;
                setCronDraft(null);
                setCustomScheduleOpenFor(null);
                void runMutation("loop:schedule", `Loop schedule: ${preset.label}`, () =>
                  mutate(ECHO_RPC_METHODS.goalsUpdate, {
                    goalId: goal.id,
                    loopSchedule: preset.value,
                  }),
                );
              }}
            />

            {showCustomSchedule ? (
              <div className="space-y-1.5">
                <div className="flex flex-col items-end gap-2 @min-[26rem]/goal:flex-row @min-[26rem]/goal:items-center">
                  <Input
                    size="compact"
                    font="mono"
                    aria-label="Custom cron schedule"
                    aria-invalid={cronValidation !== null && !cronValidation.ok}
                    placeholder="Custom 5-field cron (e.g. */30 * * * *)"
                    value={effectiveCronInput}
                    onChange={(e) => setCronDraft({ goalId: goal.id, value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSaveCron) {
                        e.preventDefault();
                        handleSaveCronSchedule();
                      }
                    }}
                  />
                  <Button
                    variant="outline"
                    size="compact"
                    disabled={!canSaveCron}
                    onClick={handleSaveCronSchedule}
                  >
                    Save schedule
                  </Button>
                </div>

                {cronValidation !== null ? (
                  cronValidation.ok ? (
                    <p className="text-2xs text-muted-foreground">
                      Schedule preview:{" "}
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
      <SettingsSection title="What the loop did">
        {loopRuns.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">The loop hasn&apos;t run yet.</p>
        ) : (
          <ol className="divide-y divide-border/50">
            {loopRuns.map((entry) => (
              <li
                key={entry.id}
                className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-xs @min-[26rem]/goal:grid-cols-[auto_auto_1fr]"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 translate-y-[-1px] rounded-full",
                    entry.tone === "success"
                      ? "bg-success"
                      : entry.tone === "error"
                        ? "bg-destructive"
                        : entry.tone === "info"
                          ? "bg-info"
                          : "bg-muted-foreground/50",
                  )}
                />
                <time className="min-w-18 shrink-0 whitespace-nowrap text-2xs text-muted-foreground tabular-nums">
                  {relativeTime(entry.at)}
                </time>
                <span className="col-start-2 min-w-0 leading-relaxed text-foreground/90 @min-[26rem]/goal:col-start-3">
                  {entry.text}
                </span>
              </li>
            ))}
          </ol>
        )}
      </SettingsSection>
    </>
  );
}
