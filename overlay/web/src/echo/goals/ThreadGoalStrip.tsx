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
  PlusIcon,
  SparklesIcon,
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
 * Compact 1-row Echo strip mounted above T3 Code's native `ChatView` (Patch 04, Spec 6.1, I8).
 * Shows linked Goal checks, inline suggested links, a quick `+` check-linker popover,
 * any open Action for this thread, and the explicit "Let Echo drive this thread" switch.
 */
export function ThreadGoalStrip({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();

  const [busy, setBusy] = useState(false);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkRole, setLinkRole] = useState<ThreadLinkRole>("works_for");

  if (state.status !== "connected") return null;

  const managed = selectManagedThread(state, threadRef.environmentId, threadRef.threadId);
  const threadShell = t3Threads.find(
    (t) => t.environmentId === threadRef.environmentId && t.id === threadRef.threadId,
  );
  const mappedEchoProject = threadShell
    ? selectEchoProjectForT3Project(state, threadRef.environmentId, threadShell.projectId)
    : null;
  const threadEchoProjectId: EchoProjectId | null =
    managed?.echoProjectId ?? mappedEchoProject?.id ?? null;

  const openAction = [...state.actions.values()].find(
    (a) =>
      a.status === "open" &&
      a.environmentId === threadRef.environmentId &&
      a.threadId === threadRef.threadId,
  );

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
    const goals = selectProjectGoals(state, proj.id).filter((g) => g.status !== "achieved");
    for (const goal of goals) {
      const checks = selectGoalChecks(state, goal.id, false).filter((check) => {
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
    setBusy(true);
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
        title: "Failed to update thread management",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLinkCheck = async (checkId: GoalCheckId) => {
    setBusy(true);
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
      setLinkPopoverOpen(false);
    } catch (err) {
      toastManager.add({
        title: "Failed to update thread link",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSuggestion = async (linkId: ThreadLinkId, accept: boolean) => {
    setBusy(true);
    try {
      await mutate(
        accept ? ECHO_RPC_METHODS.linksAcceptSuggestion : ECHO_RPC_METHODS.linksDismissSuggestion,
        { linkId },
      );
      toastManager.add({ title: accept ? "Goal link accepted" : "Suggestion dismissed" });
    } catch (err) {
      toastManager.add({
        title: "Failed to update suggestion",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-background/80 px-3 text-xs backdrop-blur-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {linkedGoalGroups.length > 0 ? (
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            <span className="shrink-0 text-muted-foreground">For</span>
            {linkedGoalGroups.slice(0, 3).map(({ goal, entries }) => {
              const goalProject = state.projects.get(goal.echoProjectId) ?? null;
              const isCrossProject =
                Boolean(goalProject) &&
                threadEchoProjectId !== null &&
                goal.echoProjectId !== threadEchoProjectId;
              const metCount = entries.filter((e) => e.check.met).length;
              const allMet = metCount === entries.length;
              return (
                <button
                  key={goal.id}
                  type="button"
                  title={entries.map((e) => e.check.text).join(" · ")}
                  className="inline-flex h-6 max-w-60 shrink cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-card/80 px-2 text-xs text-foreground transition-colors hover:border-border hover:bg-accent"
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
                  <span className="truncate font-medium">{goal.title}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      allMet ? "bg-success" : "bg-info",
                    )}
                  />
                  {entries.length > 1 ? (
                    <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                      {metCount}/{entries.length}
                    </span>
                  ) : allMet ? (
                    <span className="shrink-0 text-[10px] font-medium text-success-foreground">
                      Met
                    </span>
                  ) : null}
                </button>
              );
            })}
            {linkedGoalGroups.length > 3 ? (
              <Badge variant="secondary" size="sm" className="tabular-nums">
                +{linkedGoalGroups.length - 3}
              </Badge>
            ) : null}
          </div>
        ) : !firstSuggestion ? (
          <span className="shrink-0 text-muted-foreground">No goal</span>
        ) : null}

        {/* Suggested link inline strip */}
        {firstSuggestion ? (
          <div className="flex min-w-0 items-center gap-1 rounded-md border border-dashed border-primary/35 bg-primary/[0.05] px-2 py-0.5">
            <SparklesIcon className="size-3 shrink-0 text-primary" />
            <span className="shrink-0 text-muted-foreground">Suggested:</span>
            <button
              type="button"
              className="max-w-36 truncate font-medium text-foreground hover:underline"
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
              {firstSuggestion.goal.title}
            </button>
            <Button
              size="micro"
              disabled={busy}
              onClick={() => void handleSuggestion(firstSuggestion.link.id, true)}
            >
              Accept
            </Button>
            <Button
              variant="ghost-muted"
              size="micro"
              disabled={busy}
              onClick={() => void handleSuggestion(firstSuggestion.link.id, false)}
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        {/* Compact + Popover to link this thread to any Goal check */}
        <Popover
          open={linkPopoverOpen}
          onOpenChange={(next) => {
            setLinkPopoverOpen(next);
            if (!next) setLinkSearch("");
          }}
        >
          <PopoverTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label="Link thread to a goal check"
                title="Link thread to a goal check"
                disabled={busy}
              />
            }
          >
            <PlusIcon className="size-3" />
          </PopoverTrigger>
          <PopoverPopup align="start" width="md" padding="compact" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <PopoverTitle className="text-xs">Link to a goal check</PopoverTitle>
              <ToggleGroup
                variant="segmented"
                value={[linkRole]}
                onValueChange={(vals) => {
                  const next = vals[0] as ThreadLinkRole | undefined;
                  if (next) setLinkRole(next);
                }}
              >
                <Toggle value="works_for" className="h-5 px-2 text-[11px]">
                  Works for
                </Toggle>
                <Toggle value="proof" className="h-5 px-2 text-[11px]">
                  Proof
                </Toggle>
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
                    <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <ProjectMonogram name={projectName} color={projectColor} size="xs" />
                      <span className="truncate">{goal.title}</span>
                    </div>
                    {checks.map((check) => {
                      const isLinked = linkedCheckIds.has(check.id);
                      return (
                        <button
                          key={check.id}
                          type="button"
                          disabled={busy}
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
                            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary">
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
          </PopoverPopup>
        </Popover>

        {/* Open Action pill */}
        {openAction ? (
          <button
            type="button"
            className="inline-flex h-6 max-w-60 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-warning/35 bg-warning-surface px-2.5 text-[11px] font-medium text-warning-foreground transition-colors hover:bg-warning/20"
            onClick={() =>
              void navigate({
                to: "/echo/actions/$actionId",
                params: { actionId: openAction.id },
              })
            }
          >
            <AlertCircleIcon className="size-3 shrink-0 text-warning" />
            <span className="truncate">{openAction.ask}</span>
          </button>
        ) : null}
      </div>

      <label className="flex shrink-0 cursor-pointer items-center gap-2 text-muted-foreground select-none hover:text-foreground">
        <span>Let Echo drive this thread</span>
        <Switch
          size="sm"
          checked={Boolean(managed?.managed)}
          disabled={busy}
          onCheckedChange={(checked) => void toggleManaged(Boolean(checked))}
        />
      </label>
    </div>
  );
}
