import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type Goal,
  type GoalCloseMode,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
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
  const navigate = useNavigate();
  const { mutate } = useEcho();

  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [closeMode, setCloseMode] = useState<GoalCloseMode>("all_checks");
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [starterChecks, setStarterChecks] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const created = await mutate<Goal>(ECHO_RPC_METHODS.goalsCreate, {
        echoProjectId,
        title: trimmed,
        closeMode,
        loopEnabled,
        ...(dueDate ? { dueAt: new Date(`${dueDate}T17:00:00`).toISOString() } : {}),
      });

      const lines = starterChecks
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      for (const text of lines) {
        await mutate(ECHO_RPC_METHODS.checksCreate, {
          goalId: created.id,
          text,
          decider: "human",
          verifierConfig: { kind: "none" },
        });
      }

      setTitle("");
      setDueDate("");
      setCloseMode("all_checks");
      setLoopEnabled(false);
      setStarterChecks("");
      onOpenChange(false);
      toastManager.add({ title: `Goal "${created.title}" created`, type: "success" });

      if (onCreated) {
        onCreated(created);
      } else {
        void navigate({
          to: "/echo/projects/$projectId/goals/$goalId",
          params: { projectId: echoProjectId, goalId: created.id },
        });
      }
    } catch (err) {
      toastManager.add({
        title: "Could not create goal",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New goal</DialogTitle>
          <DialogDescription>
            A goal is a sentence and the checks that must be true. Progress is counted in checks,
            never in raw thread count.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="echo-new-goal-title">
              Goal
            </label>
            <Input
              id="echo-new-goal-title"
              autoFocus
              placeholder="e.g. Ship v1 checkout flow without regressions"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="echo-new-goal-due">
                Due date (optional)
              </label>
              <Input
                id="echo-new-goal-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Achieved when</span>
              <ToggleGroup
                variant="segmented"
                value={[closeMode]}
                onValueChange={(vals) => {
                  const next = vals[0] as GoalCloseMode | undefined;
                  if (next) setCloseMode(next);
                }}
                className="w-full"
              >
                <Toggle value="all_checks" className="flex-1 text-xs">
                  All checks
                </Toggle>
                <Toggle value="manual" className="flex-1 text-xs">
                  I say
                </Toggle>
                <Toggle value="standing" className="flex-1 text-xs">
                  Standing
                </Toggle>
              </ToggleGroup>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2.5">
            <div>
              <p className="text-xs font-medium text-foreground">Continuous loop</p>
              <p className="text-[11px] text-muted-foreground">
                Let the orchestrator keep checking progress and launching work for unmet checks.
              </p>
            </div>
            <Switch checked={loopEnabled} onCheckedChange={(v) => setLoopEnabled(Boolean(v))} />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="echo-new-goal-checks">
              Checks (optional, one per line)
            </label>
            <Textarea
              id="echo-new-goal-checks"
              rows={3}
              placeholder={"Stripe webhook retries pass end-to-end tests\nPR merged and deployed to staging"}
              value={starterChecks}
              onChange={(e) => setStarterChecks(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button disabled={!title.trim() || submitting} onClick={() => void handleCreate()}>
            {submitting ? "Creating..." : "Create goal"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
