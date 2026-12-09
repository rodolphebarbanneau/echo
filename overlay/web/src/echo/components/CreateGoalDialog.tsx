import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type Goal,
  type GoalCloseMode,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState, type FormEvent } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Label,
  Switch,
  Textarea,
  Toggle,
  ToggleGroup,
  toastManager,
} from "../t3";

/**
 * Dialog to create a new Goal (with optional starter checks, due date, close mode, and loop).
 */
export function CreateGoalDialog({
  echoProjectId,
  open,
  onOpenChange,
  onCreated,
}: {
  readonly echoProjectId: EchoProjectId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (goal: Goal) => void;
}) {
  const formId = useId();
  const loopSwitchId = useId();
  const navigate = useNavigate();
  const { mutate } = useEcho();

  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [closeMode, setCloseMode] = useState<GoalCloseMode>("all_checks");
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [starterChecks, setStarterChecks] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const resetFields = () => {
    setTitle("");
    setDueDate("");
    setCloseMode("all_checks");
    setLoopEnabled(false);
    setStarterChecks("");
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetFields();
    }
    onOpenChange(nextOpen);
  };

  const handleCreate = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);

    let created: Goal;
    try {
      created = await mutate<Goal>(ECHO_RPC_METHODS.goalsCreate, {
        echoProjectId,
        title: trimmed,
        closeMode,
        loopEnabled,
        ...(dueDate ? { dueAt: new Date(`${dueDate}T17:00:00`).toISOString() } : {}),
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      setSubmitting(false);
      return;
    }

    // Goal is persisted — guard against duplicate creation even if a starter check fails.
    const lines = starterChecks
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    let failedChecks = 0;
    for (const text of lines) {
      try {
        await mutate(ECHO_RPC_METHODS.checksCreate, {
          goalId: created.id,
          text,
          decider: "human",
          verifierConfig: { kind: "none" },
        });
      } catch {
        failedChecks += 1;
      }
    }

    resetFields();
    setSubmitting(false);
    onOpenChange(false);

    if (failedChecks > 0) {
      toastManager.add({
        title: `Goal "${created.title}" created`,
        description: `${failedChecks} starter ${failedChecks === 1 ? "check" : "checks"} couldn't be added — add them from the goal page.`,
        type: "warning",
      });
    } else {
      toastManager.add({ title: `Goal "${created.title}" created`, type: "success" });
    }

    if (onCreated) {
      onCreated(created);
    } else {
      void navigate({
        to: "/echo/projects/$projectId/goals/$goalId",
        params: { projectId: echoProjectId, goalId: created.id },
      });
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleCreate();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New goal</DialogTitle>
          <DialogDescription>
            A goal is a sentence and the checks that must be true. Progress is counted in checks,
            never in raw thread count.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form id={formId} onSubmit={handleSubmit} className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="echo-new-goal-title">Goal</Label>
              <Input
                id="echo-new-goal-title"
                autoFocus
                placeholder="e.g. Ship v1 checkout flow without regressions"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label render={<span />}>Achieved when</Label>
              <ToggleGroup
                variant="segmented"
                value={[closeMode]}
                onValueChange={(vals) => {
                  const next = vals[0] as GoalCloseMode | undefined;
                  if (next) setCloseMode(next);
                }}
                className="grid w-full grid-cols-3"
              >
                <Toggle value="all_checks" className="min-w-0 justify-center px-2 text-xs">
                  All checks
                </Toggle>
                <Toggle value="manual" className="min-w-0 justify-center px-2 text-xs">
                  When I say
                </Toggle>
                <Toggle value="standing" className="min-w-0 justify-center px-2 text-xs">
                  Standing
                </Toggle>
              </ToggleGroup>
              <p className="text-2xs text-muted-foreground">
                {closeMode === "all_checks"
                  ? "Achieved automatically when every check is met."
                  : closeMode === "manual"
                    ? "Stays active until you mark it achieved."
                    : "Kept true continuously without closing."}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="echo-new-goal-due">Due date (optional)</Label>
              <Input
                id="echo-new-goal-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full sm:w-52"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted px-3 py-2.5">
              <div className="space-y-0.5">
                <Label htmlFor={loopSwitchId} className="text-xs">
                  Continuous loop
                </Label>
                <p className="text-2xs text-muted-foreground">
                  Let the orchestrator keep checking progress and launching work for unmet checks.
                </p>
              </div>
              <Switch
                id={loopSwitchId}
                checked={loopEnabled}
                onCheckedChange={(v) => setLoopEnabled(Boolean(v))}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="echo-new-goal-checks">Checks (optional, one per line)</Label>
              <Textarea
                id="echo-new-goal-checks"
                rows={3}
                placeholder={
                  "Stripe webhook retries pass end-to-end tests\nPR merged and deployed to staging"
                }
                value={starterChecks}
                onChange={(e) => setStarterChecks(e.target.value)}
              />
            </div>
          </form>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
          <Button type="submit" form={formId} disabled={!title.trim() || submitting}>
            {submitting ? "Creating..." : "Create goal"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
