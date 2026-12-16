import { selectGoalChecks } from "@echo/client/state/goals";
import {
  ECHO_RPC_METHODS,
  goalReview,
  type Goal,
  type GoalCloseMode,
  type GoalReview,
} from "@echo/contracts";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
} from "../t3";
import { GoalOptions } from "./GoalOptions";
import { useGoalMutations } from "./useGoalMutations";
import { completionDescription, nextGoalStatus } from "./goalCompletionLogic";

const CLOSE_MODES = [
  { value: "all_checks", label: "When every check is met" },
  { value: "manual", label: "When I say" },
  { value: "standing", label: "Standing" },
] as const satisfies readonly { value: GoalCloseMode; label: string }[];

type Preview = {
  readonly review: GoalReview;
  readonly command: "achieve" | "reopen" | GoalCloseMode;
};

export function GoalCompletion({
  goal,
  compact = false,
}: {
  readonly goal: Goal;
  readonly compact?: boolean;
}) {
  const { state } = useEcho();
  const { mutate, runMutation, isPending } = useGoalMutations();
  const [preview, setPreview] = useState<Preview | null>(null);
  const review = goalReview(goal, selectGoalChecks(state, goal.id, false));
  const remaining = review.checks.filter((check) => !check.met).length;
  const complete = review.checks.length > 0 && remaining === 0;
  const key = "goal:completion:" + goal.id;
  const pending = isPending(key);
  const stale = preview && JSON.stringify(review) !== JSON.stringify(preview.review);

  const save = async (choice: Preview) => {
    const { command, review: expectedReview } = choice;
    const target =
      command === "achieve"
        ? ECHO_RPC_METHODS.goalsAchieve
        : command === "reopen"
          ? ECHO_RPC_METHODS.goalsReopen
          : ECHO_RPC_METHODS.goalsUpdate;
    const saved = await runMutation(
      key,
      (result: Goal) => {
        if (result.status === "achieved" && expectedReview.status !== "achieved")
          return "Goal achieved";
        if (result.status === "active" && expectedReview.status === "achieved")
          return "Goal reopened";
        return "Completion rule updated";
      },
      () =>
        mutate<Goal>(target, {
          goalId: goal.id,
          expectedReview,
          ...(target === ECHO_RPC_METHODS.goalsUpdate ? { closeMode: command } : {}),
        }),
    );
    if (saved) setPreview((current) => (current === choice ? null : current));
  };

  const select = (command: Preview["command"]) => {
    const choice = { command, review };
    if (
      command === "achieve"
        ? !complete
        : command !== "reopen" && nextGoalStatus(review, command) !== goal.status
    ) {
      setPreview(choice);
      return;
    }
    void save(choice);
  };
  const button =
    goal.status === "achieved" ? (
      <Button size="xs" variant="outline" disabled={pending} onClick={() => select("reopen")}>
        Reopen
      </Button>
    ) : goal.closeMode !== "standing" ? (
      <Button
        size="xs"
        variant={complete ? "default" : "outline"}
        disabled={pending}
        onClick={() => select("achieve")}
      >
        {complete ? "Mark achieved" : "Mark achieved anyway…"}
      </Button>
    ) : null;
  const description = completionDescription(review);
  return (
    <>
      {compact ? (
        <>
          {button}
          <p className="w-full max-w-prose text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        </>
      ) : (
        <section className="space-y-2 px-3 sm:px-4" aria-label="Completion">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">
              Goal status ·{" "}
              {goal.status === "achieved"
                ? "Achieved"
                : goal.status === "paused"
                  ? "Paused"
                  : "Active"}
            </h2>
            {button}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Completion rule</h3>
            <GoalOptions
              label="Goal completion"
              options={CLOSE_MODES}
              value={goal.closeMode}
              disabled={pending}
              onChange={select}
            />
          </div>
          <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{description}</p>
        </section>
      )}
      {preview && preview.review.id === goal.id ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setPreview(null);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {stale
                  ? "Progress changed"
                  : preview.command === "achieve"
                    ? "Mark this Goal achieved?"
                    : "Change the completion rule?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {stale ? (
                  "The Goal or its checks changed. Review the current progress before deciding."
                ) : preview.command === "achieve" ? (
                  <>
                    {review.checks.length === 0
                      ? "There are no active checks."
                      : remaining === 1
                        ? "One check will stay unmet."
                        : remaining + " checks will stay unmet."}{" "}
                    The rule, checks and evidence stay unchanged.{" "}
                    {goal.closeMode === "all_checks"
                      ? "A later check update can reopen this Goal."
                      : "You can reopen the Goal later."}
                  </>
                ) : (
                  preview.command !== "reopen" && (
                    <>
                      {nextGoalStatus(review, preview.command) === "achieved"
                        ? "All active checks are met. This Goal will close immediately."
                        : "This Goal will become active again."}{" "}
                      {completionDescription({ ...review, closeMode: preview.command })}
                    </>
                  )
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" disabled={pending} />}>
                {stale ? "Review changes" : "Cancel"}
              </AlertDialogClose>
              {!stale && (
                <Button disabled={pending} onClick={() => void save(preview)}>
                  {preview.command === "achieve" ? "Mark achieved" : "Apply rule"}
                </Button>
              )}
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}
