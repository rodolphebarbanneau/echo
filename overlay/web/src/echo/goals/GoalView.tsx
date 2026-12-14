import { useOpenAction } from "../actions/useActionOrigin";
import { actionKindBadgeVariant, actionKindLabel } from "../actions/ActionView.logic";
import { selectOpenActions } from "@echo/client/state/actions";
import {
  deriveCheckActivity,
  selectGoalChecks,
  selectGoalProgress,
} from "@echo/client/state/goals";
import {
  ECHO_RPC_METHODS,
  type SpaceId,
  type Goal,
  type GoalCloseMode,
  type GoalId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  ChevronRightIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { GoalMeter, formatShortDate, isPastDue, relativeTime } from "../components/EchoBrand";
import { PageHeader } from "../components/PageHeader";
import { Breadcrumb } from "../components/ScopePath";
import { GoalTitleMenu } from "../components/TitleMenus";
import { useEcho } from "../EchoProvider";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  ScrollArea,
  SettingsSection,
  SharedTooltipTrigger,
  SidebarInset,
  Skeleton,
  cn,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { GoalDueDatePicker } from "./GoalDueDatePicker";
import {
  deriveGoalLoopRuns,
  findSpaceGoal,
  formatActivityBreakdown,
  describeGoalLoop,
  formatLoopScheduleLabel,
} from "./GoalView.logic";
import { GoalOptions } from "./GoalOptions";
import { buildCheckContext } from "./checkContext";
import { useCheckDrafts, createCheckEditor } from "./checkEditor";
import { CheckDialogs } from "./CheckForms";
import { useLoopScheduleDraft, GoalLoop } from "./GoalLoop";
import { GoalChecks } from "./GoalChecks";
import { useGoalMutations } from "./useGoalMutations";

const CLOSE_MODES = [
  { value: "all_checks", label: "When every check is met" },
  { value: "manual", label: "When I say" },
  { value: "standing", label: "Standing" },
] as const satisfies readonly { value: GoalCloseMode; label: string }[];

const GOAL_CONTENT_CLASS =
  "@container/goal mx-auto max-w-[840px] space-y-7 px-4 pt-6 pb-20 wrap-anywhere sm:px-10 sm:pt-8";

function GoalViewSkeleton() {
  return (
    <div className={GOAL_CONTENT_CLASS}>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Skeleton shape="block" className="h-4 w-24" />
          <Skeleton shape="block" className="h-4 w-28" />
          <Skeleton shape="block" className="h-4 w-20" />
        </div>
        <Skeleton shape="block" className="h-8 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton shape="pill" className="h-2 w-56" />
          <Skeleton shape="block" className="h-4 w-28" />
        </div>
      </div>
      <div className="space-y-2.5">
        <Skeleton shape="block" className="h-3.5 w-20" />
        <Skeleton shape="card" className="h-48 w-full" />
      </div>
      <div className="space-y-2.5">
        <Skeleton shape="block" className="h-3.5 w-28" />
        <Skeleton shape="card" className="h-28 w-full" />
      </div>
    </div>
  );
}

export function GoalView({
  spaceId,
  goalId,
}: {
  readonly spaceId: SpaceId;
  readonly goalId: GoalId;
}) {
  const { state, isInitialLoading: isLoading, mutate } = useEcho();
  const openAction = useOpenAction();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const mutations = useGoalMutations();
  const { isPending, runWithPending, runMutation } = mutations;
  const drafts = useCheckDrafts();
  const scheduleDraft = useLoopScheduleDraft();
  // Title inline rename state (scoped to current goalId)
  const [editingGoalId, setEditingGoalId] = useState<GoalId | null>(null);
  const [titleDraft, setTitleDraft] = useState("");

  // Delete goal confirmation dialog state
  const [deleteGoalOpen, setDeleteGoalOpen] = useState(false);

  const space = state.spaces.get(spaceId) ?? null;
  const goal = findSpaceGoal(state.goals, spaceId, goalId);

  if (isLoading) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <PageHeader
          space={space}
          left={
            <Breadcrumb
              ariaLabel="Goal path"
              space={space ?? undefined}
              label="Goal"
              icon={<TargetIcon />}
            />
          }
        />
        <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
          <GoalViewSkeleton />
        </ScrollArea>
      </SidebarInset>
    );
  }

  if (!goal) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <PageHeader
          space={space}
          left={
            <Breadcrumb
              ariaLabel="Goal path"
              space={space ?? undefined}
              label="Goal"
              icon={<TargetIcon />}
            />
          }
        />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Goal not found</EmptyTitle>
            <EmptyDescription>
              This goal may have been removed or belongs to another space.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              space
                ? void navigate({
                    to: "/echo/spaces/$spaceId",
                    params: { spaceId: spaceId },
                  })
                : void navigate({ to: "/echo" })
            }
          >
            Back to {space ? space.name : "Root"}
          </Button>
        </Empty>
      </SidebarInset>
    );
  }

  const allChecks = selectGoalChecks(state, goal.id, true);
  const activeChecks = allChecks.filter((c) => c.status === "active");
  const proposedChecks = allChecks.filter((c) => c.status === "proposed");
  const progress = selectGoalProgress(state, goal.id);
  const loop = describeGoalLoop(goal);

  const context = buildCheckContext(state, spaceId, t3Threads, t3Projects);
  const editor = createCheckEditor(goal, drafts, context, mutations);
  const checks = activeChecks.map((check) => ({
    check,
    activity: deriveCheckActivity(state, check, context.threadStatusMap),
  }));
  const activityBreakdown = formatActivityBreakdown(checks.map(({ activity }) => activity));

  const waitingActions = selectOpenActions(state).filter(
    (action) => action.checkId && state.checks.get(action.checkId)?.goalId === goal.id,
  );

  const loopRuns = deriveGoalLoopRuns({
    goal,
    checks: allChecks,
    wakes: state.wakes.values(),
    recentActivity: state.recentActivity,
  });

  const editingTitle = editingGoalId === goal.id;

  const handleSaveTitle = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === goal.title) {
      setEditingGoalId(null);
      return;
    }
    await runMutation("goal:title", "Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        title: trimmed,
      }),
    );
    setEditingGoalId(null);
  };

  const handleSaveDueDate = async (dueAt: Goal["dueAt"]) => {
    await mutate(ECHO_RPC_METHODS.goalsUpdate, { goalId: goal.id, dueAt });
    toastManager.add({ title: dueAt ? "Due date updated" : "Due date cleared" });
  };

  const handleConfirmDeleteGoal = async () => {
    if (isPending("goal:delete")) return;
    await runWithPending("goal:delete", async () => {
      try {
        await mutate(ECHO_RPC_METHODS.goalsDelete, { goalId: goal.id });
        setDeleteGoalOpen(false);
        toastManager.add({ title: "Goal deleted" });
        if (space) {
          void navigate({
            to: "/echo/spaces/$spaceId/board",
            params: { spaceId: spaceId },
          });
        } else {
          void navigate({ to: "/echo" });
        }
      } catch (err) {
        toastManager.add({
          title: "Couldn't delete goal",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const pastDue = goal.status !== "achieved" && isPastDue(goal.dueAt);

  return (
    <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
      <PageHeader
        space={space}
        left={
          <Breadcrumb
            ariaLabel="Goal path"
            space={space ?? undefined}
            label={goal.title}
            current={
              <GoalTitleMenu
                goal={goal}
                onSelect={(id) =>
                  void navigate({
                    to: "/echo/spaces/$spaceId/goals/$goalId",
                    params: { spaceId: goal.spaceId, goalId: id },
                  })
                }
              />
            }
          />
        }
        right={
          <div className="flex items-center gap-1">
            {editingTitle ? (
              <>
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Delete goal"
                      disabled={isPending("goal:delete")}
                      className="hover:text-destructive-foreground"
                      onClick={() => setDeleteGoalOpen(true)}
                    />
                  }
                  label="Delete goal"
                  side="bottom"
                >
                  <Trash2Icon className="size-4" />
                </SharedTooltipTrigger>

                <Button
                  size="sm"
                  disabled={isPending("goal:title") || !titleDraft.trim()}
                  onClick={() => void handleSaveTitle()}
                >
                  Done
                </Button>
              </>
            ) : (
              <>
                {goal.status !== "achieved" ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label={goal.status === "paused" ? "Resume goal" : "Pause goal"}
                        disabled={isPending("goal:status")}
                        onClick={() =>
                          void runMutation(
                            "goal:status",
                            goal.status === "paused" ? "Goal resumed" : "Goal paused",
                            () =>
                              mutate(ECHO_RPC_METHODS.goalsUpdate, {
                                goalId: goal.id,
                                status: goal.status === "paused" ? "active" : "paused",
                              }),
                          )
                        }
                      />
                    }
                    label={goal.status === "paused" ? "Resume goal" : "Pause goal"}
                    side="bottom"
                  >
                    {goal.status === "paused" ? (
                      <PlayIcon className="size-4" />
                    ) : (
                      <PauseIcon className="size-4" />
                    )}
                  </SharedTooltipTrigger>
                ) : null}

                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Edit goal"
                      onClick={() => {
                        setTitleDraft(goal.title);
                        setEditingGoalId(goal.id);
                      }}
                    />
                  }
                  label="Edit goal"
                  side="bottom"
                >
                  <PencilIcon className="size-4" />
                </SharedTooltipTrigger>
              </>
            )}
          </div>
        }
      />

      <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
        <div data-echo-goal-content="" className={GOAL_CONTENT_CLASS}>
          {/* Header block: facts strip, editable H1 title, progress meter */}
          <header className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <GoalDueDatePicker
                key={goal.id}
                variant="inline"
                overdue={pastDue}
                value={goal.dueAt}
                onChange={handleSaveDueDate}
              />

              <span aria-hidden="true" className="text-border">
                ·
              </span>

              {/* Loop status chip */}
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  loop.active ? "text-info-foreground" : "text-muted-foreground",
                )}
              >
                <RefreshCwIcon
                  className={cn("size-3.5", loop.active ? "text-info" : "text-muted-foreground/70")}
                />
                <span>
                  {goal.status === "paused"
                    ? "Paused"
                    : loop.active
                      ? goal.loopSchedule
                        ? `Loop on · ${formatLoopScheduleLabel(goal.loopSchedule)}`
                        : "Loop on"
                      : "Loop off"}
                </span>
              </span>

              {goal.status === "achieved" && goal.achievedAt ? (
                <>
                  <span aria-hidden="true" className="text-border">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground tabular-nums">
                    <CheckCircle2Icon className="size-3.5 text-success" />
                    <span>
                      Achieved {formatShortDate(goal.achievedAt)} ({relativeTime(goal.achievedAt)})
                    </span>
                  </span>
                </>
              ) : null}
            </div>

            {/* Goal Title with subtle inline rename */}
            {editingTitle ? (
              <div className="flex items-center gap-2">
                <Input
                  autoFocus
                  size="sm"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveTitle();
                    if (e.key === "Escape") setEditingGoalId(null);
                  }}
                  className="text-lg font-semibold"
                />
                <Button
                  size="sm"
                  disabled={isPending("goal:title") || !titleDraft.trim()}
                  onClick={() => void handleSaveTitle()}
                >
                  Save
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Cancel rename"
                  onClick={() => setEditingGoalId(null)}
                >
                  <XIcon className="size-4" />
                </Button>
              </div>
            ) : (
              <h1 className="text-2xl leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground sm:text-[30px]">
                {goal.title}
              </h1>
            )}

            {/* Progress Meter Row */}
            {goal.closeMode === "standing" ? (
              <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                <RefreshCwIcon className="size-3.5 text-muted-foreground" />
                <span>Standing goal: kept true continuously</span>
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <GoalMeter
                  met={progress.met}
                  total={progress.total}
                  widthClass="w-56 sm:w-64"
                  heightClass="h-1.5"
                />
                <span className="text-sm font-semibold text-foreground tabular-nums">
                  {progress.met} of {progress.total}
                </span>
                <span
                  className={cn(
                    "text-xs",
                    activityBreakdown.allMet
                      ? "font-medium text-success-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {activityBreakdown.label}
                </span>
              </div>
            )}
          </header>

          {/* Waiting Actions Callout (neutral SettingsSection; kind badge carries color) */}
          {waitingActions.length > 0 ? (
            <SettingsSection title="Waiting on you" aria-label="Waiting actions">
              {waitingActions.map((action) => (
                <Button
                  key={action.id}
                  variant="ghost"
                  size="multiline"
                  className="w-full justify-between rounded-none border-0 px-4 py-2.5 text-left font-normal first:rounded-t-xl last:rounded-b-xl before:rounded-none"
                  onClick={() =>
                    openAction(action.id, { spaceId, collection: { kind: "goal", goalId } })
                  }
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
                      {actionKindLabel(action)}
                    </Badge>
                    <span className="truncate text-sm font-medium text-foreground">
                      {action.ask}
                    </span>
                  </div>
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                </Button>
              ))}
            </SettingsSection>
          ) : null}

          <GoalChecks
            navigation={{ navigate, openAction }}
            checks={checks}
            proposedChecks={proposedChecks}
            context={context}
            editor={editor}
            mutations={mutations}
          >
            {/* Achieved / Close Mode Row (includes Mark as achieved / Reopen action) */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-3 sm:px-4">
              <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 @min-[34rem]/goal:w-auto">
                <span className="text-xs font-medium text-muted-foreground">Achieved</span>
                <GoalOptions
                  label="Goal completion"
                  options={CLOSE_MODES}
                  value={goal.closeMode}
                  disabled={isPending("goal:closeMode")}
                  onChange={(next) => {
                    void runMutation("goal:closeMode", "Close mode updated", () =>
                      mutate(ECHO_RPC_METHODS.goalsUpdate, {
                        goalId: goal.id,
                        closeMode: next,
                      }),
                    );
                  }}
                />
              </div>

              {goal.status === "achieved" ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={isPending("goal:achieve")}
                  onClick={() =>
                    void runMutation("goal:achieve", "Goal reopened", () =>
                      mutate(ECHO_RPC_METHODS.goalsReopen, { goalId: goal.id }),
                    )
                  }
                >
                  Reopen
                </Button>
              ) : goal.closeMode !== "standing" ? (
                <Button
                  variant={
                    progress.total > 0 && progress.met === progress.total ? "default" : "outline"
                  }
                  size="xs"
                  disabled={isPending("goal:achieve")}
                  onClick={() =>
                    void runMutation("goal:achieve", "Goal marked as achieved", () =>
                      mutate(ECHO_RPC_METHODS.goalsAchieve, { goalId: goal.id }),
                    )
                  }
                >
                  Mark as achieved
                </Button>
              ) : null}
            </div>
          </GoalChecks>
          <GoalLoop
            goal={goal}
            loop={loop}
            loopRuns={loopRuns}
            draft={scheduleDraft}
            mutations={mutations}
          />
        </div>
      </ScrollArea>

      <CheckDialogs editor={editor} isPending={isPending} />
      {/* Delete Goal Confirmation Dialog */}
      <AlertDialog open={deleteGoalOpen} onOpenChange={setDeleteGoalOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{goal.title}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes this goal and its checks from Echo. Linked worker threads and
              git branches remain untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button variant="outline" disabled={isPending("goal:delete")} />}
            >
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={isPending("goal:delete")}
              onClick={() => void handleConfirmDeleteGoal()}
            >
              Delete goal
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}
