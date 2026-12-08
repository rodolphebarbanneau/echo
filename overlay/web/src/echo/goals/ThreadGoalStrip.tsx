import {
  selectGoalChecks,
  selectLinksForThread,
  selectProjectGoals,
} from "@echo/client-runtime/state/goals";
import {
  selectActiveProjects,
  selectEchoProjectForT3Project,
  selectManagedThread,
} from "@echo/client-runtime/state/projects";
import {
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
  type ThreadLink,
  type ThreadLinkId,
  type ThreadLinkRole,
} from "@echo/contracts";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  CheckIcon,
  Link2Icon,
  PlusIcon,
  TargetIcon,
} from "lucide-react";
import { useState } from "react";
import { ProjectMonogram } from "../components/EchoBrand";
import { useEcho } from "../EchoProvider";
import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  Switch,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";

interface LinkedGoalGroup {
  readonly goal: Goal;
  readonly entries: Array<{ readonly link: ThreadLink; readonly check: GoalCheck }>;
}

/**
 * Compact 1-row Echo strip mounted above a thread's conversation.
 * Left slot holds scrollable/truncating goal chips, inline suggestions, and the check linker.
 * Right slot pins open Action alert pill(s) and the "Let Echo drive" switch so they never clip.
 */
export function ThreadGoalStrip({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();

  const [toggleBusy, setToggleBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkRole, setLinkRole] = useState<ThreadLinkRole>("works_for");

  if (state.status !== "connected") return null;
  if (state.homeOrchestratorThreadId === threadRef.threadId) return null;
  for (const project of state.projects.values()) {
    if (project.orchestratorThreadId === threadRef.threadId) return null;
  }

  const managed = selectManagedThread(state, threadRef.environmentId, threadRef.threadId);
  const threadShell = t3Threads.find(
    (t) => t.environmentId === threadRef.environmentId && t.id === threadRef.threadId,
  );
  const mappedEchoProject = threadShell
    ? selectEchoProjectForT3Project(state, threadRef.environmentId, threadShell.projectId)
    : null;
  const threadEchoProjectId: EchoProjectId | null =
    managed?.echoProjectId ?? mappedEchoProject?.id ?? null;

  const openActions = [...state.actions.values()]
    .filter(
      (a) =>
        a.status === "open" &&
        a.environmentId === threadRef.environmentId &&
        a.threadId === threadRef.threadId,
    )
    .sort((a, b) => a.rank - b.rank || a.createdAt.localeCompare(b.createdAt));
  const primaryOpenAction = openActions[0] ?? null;

  const threadLinks = selectLinksForThread(state, threadRef.environmentId, threadRef.threadId);
  const linkedEntries = threadLinks.filter((e) => e.link.status === "linked");
  const suggestedEntries = threadLinks.filter((e) => e.link.status === "suggested");
  const firstSuggestion = suggestedEntries[0] ?? null;

  const linkedGoalGroups: Array<LinkedGoalGroup> = [];
  const groupIndex = new Map<string, LinkedGoalGroup>();
  for (const entry of linkedEntries) {
    let group = groupIndex.get(entry.goal.id);
    if (!group) {
      group = { goal: entry.goal, entries: [] };
      groupIndex.set(entry.goal.id, group);
      linkedGoalGroups.push(group);
    }
    group.entries.push({ link: entry.link, check: entry.check });
  }

  const linkedGoalIds = new Set(linkedGoalGroups.map((g) => g.goal.id));
  const linkedCheckIds = new Set(linkedEntries.map((e) => e.check.id));
  const linkByCheckId = new Map<GoalCheckId, ThreadLinkId>(
    linkedEntries.map((e) => [e.check.id, e.link.id]),
  );

  const activeProjects = selectActiveProjects(state);
  const sortedProjects = [...activeProjects].sort((a, b) => {
    if (a.id === threadEchoProjectId) return -1;
    if (b.id === threadEchoProjectId) return 1;
    return a.name.localeCompare(b.name);
  });

  const query = linkSearch.trim().toLowerCase();
  const pickerGroups: Array<{
    readonly projectName: string;
    readonly projectColor: string;
    readonly goal: Goal;
    readonly checks: ReadonlyArray<GoalCheck>;
  }> = [];

  for (const proj of sortedProjects) {
    const goals = selectProjectGoals(state, proj.id).filter(
      (g) => g.status !== "achieved" || linkedGoalIds.has(g.id),
    );
    for (const goal of goals) {
      const checks = selectGoalChecks(state, goal.id, false).filter((check) => {
        if (goal.status === "achieved" && !linkedCheckIds.has(check.id)) return false;
        if (!query) return true;
        return (
          check.text.toLowerCase().includes(query) ||
          goal.title.toLowerCase().includes(query) ||
          proj.name.toLowerCase().includes(query)
        );
      });
      if (checks.length > 0) {
        pickerGroups.push({
          projectName: proj.name,
          projectColor: proj.color,
          goal,
          checks,
        });
      }
    }
  }

  const toggleManaged = async (next: boolean) => {
    setToggleBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.projectsSetThreadManaged, {
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        echoProjectId: threadEchoProjectId ?? linkedGoalGroups[0]?.goal.echoProjectId ?? null,
        managed: next,
      });
      toastManager.add({
        title: next
          ? "Echo can now steer this thread"
          : "Echo will not send messages to this thread",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setToggleBusy(false);
    }
  };

  // Keep popover open so users can toggle multiple checks smoothly in one session
  const handleLinkCheck = async (checkId: GoalCheckId) => {
    setLinkBusy(true);
    try {
      const existingLinkId = linkByCheckId.get(checkId);
      if (existingLinkId) {
        await mutate(ECHO_RPC_METHODS.linksRemove, { linkId: existingLinkId });
        toastManager.add({ title: "Thread unlinked from check" });
      } else {
        await mutate(ECHO_RPC_METHODS.linksCreate, {
          checkId,
          environmentId: threadRef.environmentId,
          threadId: threadRef.threadId,
          role: linkRole,
        });
        toastManager.add({ title: "Thread linked to check" });
      }
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setLinkBusy(false);
    }
  };

  const handleSuggestion = async (linkId: ThreadLinkId, accept: boolean) => {
    setLinkBusy(true);
    try {
      await mutate(
        accept ? ECHO_RPC_METHODS.linksAcceptSuggestion : ECHO_RPC_METHODS.linksDismissSuggestion,
        { linkId },
      );
      toastManager.add({ title: accept ? "Goal link accepted" : "Suggestion dismissed" });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setLinkBusy(false);
    }
  };

  const isUnlinkedWithoutSuggestion = linkedGoalGroups.length === 0 && !firstSuggestion;

  return (
    <div className="flex h-8 shrink-0 items-center justify-between gap-2.5 border-b border-border bg-background pl-(--workspace-gutter-start) pr-(--workspace-gutter-end) text-xs">
      {/* Left slot: scrollable / gracefully truncating goal chips, suggestion banner, and linker */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {linkedGoalGroups.length > 0 ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="shrink-0 text-muted-foreground">For</span>
            {linkedGoalGroups.map(({ goal, entries }) => {
              const goalProject = state.projects.get(goal.echoProjectId) ?? null;
              const isCrossProject =
                Boolean(goalProject) &&
                threadEchoProjectId !== null &&
                goal.echoProjectId !== threadEchoProjectId;
              const metCount = entries.filter((e) => e.check.met).length;
              const allMet = metCount === entries.length;
              const singleEntry = entries.length === 1 ? entries[0] : null;
              return (
                <button
                  key={goal.id}
                  type="button"
                  aria-label={`${goal.title}: ${entries.map((e) => e.check.text).join(", ")}`}
                  className="inline-flex h-6 max-w-72 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card/80 px-2 text-xs text-foreground transition-colors hover:border-border hover:bg-accent"
                  onClick={() =>
                    void navigate({
                      to: "/echo/projects/$projectId/goals/$goalId",
                      params: { projectId: goal.echoProjectId, goalId: goal.id },
                    })
                  }
                >
                  {isCrossProject && goalProject ? (
                    <ProjectMonogram
                      name={goalProject.name}
                      color={goalProject.color}
                      size="xs"
                    />
                  ) : (
                    <TargetIcon className="size-3 shrink-0 text-primary" />
                  )}
                  <span className="max-w-32 truncate font-medium">{goal.title}</span>
                  {singleEntry ? (
                    <>
                      <span aria-hidden="true" className="shrink-0 text-muted-foreground/50">
                        /
                      </span>
                      <span className="min-w-0 truncate text-muted-foreground">
                        {singleEntry.check.text}
                      </span>
                    </>
                  ) : null}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      allMet ? "bg-success" : "bg-info",
                    )}
                  />
                  {entries.length > 1 ? (
                    <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
                      {metCount}/{entries.length}
                    </span>
                  ) : allMet ? (
                    <span className="shrink-0 text-3xs font-medium text-success-foreground">
                      Met
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Suggested link inline strip showing both goal and specific check */}
        {firstSuggestion ? (
          <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-dashed border-primary/35 bg-primary/[0.05] px-2 py-0.5">
            <Link2Icon className="size-3 shrink-0 text-primary" />
            <span className="shrink-0 text-muted-foreground">Suggested:</span>
            <button
              type="button"
              className="flex min-w-0 max-w-56 cursor-pointer items-center gap-1 text-left hover:underline"
              onClick={() =>
                void navigate({
                  to: "/echo/projects/$projectId/goals/$goalId",
                  params: {
                    projectId: firstSuggestion.goal.echoProjectId,
                    goalId: firstSuggestion.goal.id,
                  },
                })
              }
            >
              <span className="max-w-28 shrink-0 truncate font-medium text-foreground">
                {firstSuggestion.goal.title}
              </span>
              <span aria-hidden="true" className="shrink-0 text-muted-foreground/60">
                /
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                {firstSuggestion.check.text}
              </span>
            </button>
            <Button
              size="micro"
              disabled={linkBusy}
              onClick={() => void handleSuggestion(firstSuggestion.link.id, true)}
            >
              Accept
            </Button>
            <Button
              variant="ghost-muted"
              size="micro"
              disabled={linkBusy}
              onClick={() => void handleSuggestion(firstSuggestion.link.id, false)}
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        {/* Linker popover: clear "Link to a goal" button when unlinked, compact + icon when linked */}
        <Popover
          open={linkPopoverOpen}
          onOpenChange={(next) => {
            setLinkPopoverOpen(next);
            if (!next) setLinkSearch("");
          }}
        >
          <PopoverTrigger
            render={
              isUnlinkedWithoutSuggestion ? (
                <Button variant="ghost-muted" size="xs" disabled={linkBusy} className="shrink-0" />
              ) : (
                <Button
                  variant="ghost-muted"
                  size="icon-micro"
                  aria-label="Link thread to a goal check"
                  disabled={linkBusy}
                  className="shrink-0"
                />
              )
            }
          >
            {isUnlinkedWithoutSuggestion ? (
              <>
                <TargetIcon className="size-3" />
                <span>Link to a goal</span>
              </>
            ) : (
              <PlusIcon className="size-3" />
            )}
          </PopoverTrigger>
          <PopoverPopup align="start" width="md" padding="compact">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <PopoverTitle>Link to a goal check</PopoverTitle>
                <ToggleGroup
                  variant="segmented"
                  value={[linkRole]}
                  onValueChange={(vals) => {
                    const next = vals[0] as ThreadLinkRole | undefined;
                    if (next) setLinkRole(next);
                  }}
                >
                  <Toggle value="works_for">Works for</Toggle>
                  <Toggle value="proof">Proof</Toggle>
                </ToggleGroup>
              </div>

              <Input
                size="compact"
                placeholder="Filter goals & checks..."
                value={linkSearch}
                onChange={(e) => setLinkSearch(e.target.value)}
              />

              <div className="max-h-60 space-y-2 overflow-y-auto">
                {pickerGroups.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                    No active goal checks available.
                  </p>
                ) : (
                  pickerGroups.map(({ projectName, projectColor, goal, checks }) => (
                    <div key={goal.id} className="space-y-0.5">
                      <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                        <ProjectMonogram name={projectName} color={projectColor} size="xs" />
                        <span className="truncate">{goal.title}</span>
                        {goal.status === "achieved" ? (
                          <Badge variant="secondary" size="sm" className="shrink-0">
                            Achieved
                          </Badge>
                        ) : null}
                      </div>
                      {checks.map((check) => {
                        const isLinked = linkedCheckIds.has(check.id);
                        return (
                          <button
                            key={check.id}
                            type="button"
                            disabled={linkBusy}
                            className={cn(
                              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                              isLinked && "bg-accent/50",
                            )}
                            onClick={() => void handleLinkCheck(check.id)}
                          >
                            <span className="min-w-0 flex-1 truncate text-foreground">
                              {check.text}
                            </span>
                            {isLinked ? (
                              <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-primary">
                                <CheckIcon className="size-3" />
                                <span>Linked</span>
                              </span>
                            ) : check.met ? (
                              <Badge variant="success" size="sm">
                                Met
                              </Badge>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      </div>

      {/* Right slot: pinned shrink-0 Open Action alert pill + Let Echo drive toggle */}
      <div className="flex shrink-0 items-center gap-2.5">
        {primaryOpenAction ? (
          <button
            type="button"
            aria-label={
              openActions.length > 1
                ? `${openActions.length} Actions waiting: ${primaryOpenAction.ask}`
                : primaryOpenAction.ask
            }
            className="inline-flex h-6 max-w-48 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-warning/35 bg-warning-surface px-2.5 text-2xs font-medium text-warning-foreground transition-colors hover:bg-warning/20"
            onClick={() =>
              void navigate({
                to: "/echo/actions/$actionId",
                params: { actionId: primaryOpenAction.id },
              })
            }
          >
            <AlertCircleIcon className="size-3 shrink-0 text-warning" />
            <span className="truncate tabular-nums">
              {openActions.length > 1
                ? `${openActions.length} Actions waiting`
                : primaryOpenAction.ask}
            </span>
          </button>
        ) : null}

        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-muted-foreground select-none hover:text-foreground">
          <span className="hidden sm:inline">Let Echo drive</span>
          <span className="sm:hidden">Echo drive</span>
          <Switch
            size="sm"
            checked={Boolean(managed?.managed)}
            disabled={toggleBusy}
            aria-label="Let Echo drive this thread"
            onCheckedChange={(checked) => void toggleManaged(Boolean(checked))}
          />
        </label>
      </div>
    </div>
  );
}
