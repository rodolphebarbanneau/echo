import { useGoalMutations } from "./useGoalMutations";
import { UnlinkThreadButton, UnlinkThreadReview } from "./UnlinkThreadButton";
import { assignDraft, intentFor, useDraftIntents } from "../sidebar/draftAssignment";
import { indexSpaces, internalThreadPredicate } from "../sidebar/scope";
import { projectKey } from "../sidebar/internalProjects";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { useOpenAction } from "../actions/useActionOrigin";
import type { Space } from "@echo/contracts";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectActionsForThread } from "@echo/client/state/actions";
import { selectGoalChecks, selectLinksForThread, selectSpaceGoals } from "@echo/client/state/goals";
import {
  selectActiveSpaces,
  selectThreadSpaceId,
  selectManagedThread,
} from "@echo/client/state/spaces";
import {
  ECHO_RPC_METHODS,
  type SpaceId,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
  type ThreadLink,
  type ThreadLinkRole,
} from "@echo/contracts";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  AlertCircleIcon,
  BrainIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  InboxIcon,
  Link2Icon,
  PlusIcon,
  TargetIcon,
} from "lucide-react";
import { useState } from "react";
import { shortAge } from "../components/EchoBrand";
import { useEcho } from "../EchoProvider";
import {
  Badge,
  Button,
  Input,
  Switch,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
  useRightPanelStore,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  useGT,
} from "../t3";

interface LinkedGoalGroup {
  readonly goal: Goal;
  readonly entries: Array<{ readonly link: ThreadLink; readonly check: GoalCheck }>;
}

const MENU_ROW_CLASS =
  "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/80 transition-colors hover:bg-black/[0.035] hover:text-foreground dark:hover:bg-white/[0.08]";

/**
 * Echo section rendered natively inside T3 Code's thread details menu card (`ThreadDetailsPanel`),
 * triggered by the thread's top-right menu icon button.
 * Keeps thread headers clean while giving one-click access to Goal linking, pending Actions,
 * and the "Let Echo drive" auto-steering toggle with an inline explanation.
 */
export function ThreadEchoSection({
  threadRef,
  isServerThread = true,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly isServerThread?: boolean | undefined;
}) {
  const { state, mutate } = useEcho();
  const openAction = useOpenAction();
  const originSpaceId = useEffectiveSpaceId();
  const navigate = useNavigate();

  const [toggleBusy, setToggleBusy] = useState(false);
  const { runMutation, isPending } = useGoalMutations();
  const linkKey = "link:" + JSON.stringify([threadRef.environmentId, threadRef.threadId]);
  const linkBusy = isPending(linkKey);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [linkSearch, setLinkSearch] = useState("");
  const [linkRole, setLinkRole] = useState<ThreadLinkRole>("works_for");

  if (!isServerThread) return <DraftSpacePicker thread={threadRef} />;
  if (
    state.status !== "connected" ||
    internalThreadPredicate(state)({
      id: threadRef.threadId,
      environmentId: threadRef.environmentId,
    })
  )
    return null;

  const managed = selectManagedThread(state, threadRef.environmentId, threadRef.threadId);
  const threadSpaceId = selectThreadSpaceId(state, threadRef.environmentId, threadRef.threadId);
  const threadActions = selectActionsForThread(state, threadRef.environmentId, threadRef.threadId);
  const openActions = threadActions.filter((a) => a.status === "open");
  const snoozedThreadActions = threadActions.filter((a) => a.status === "snoozed");
  const pastThreadActions = threadActions.filter(
    (a) => a.status === "resolved" || a.status === "dismissed" || a.status === "expired",
  );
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
  const linkByCheckId = new Map<GoalCheckId, ThreadLink>(
    linkedEntries.map((e) => [e.check.id, e.link]),
  );

  const activeSpaces = selectActiveSpaces(state);
  const sortedSpaces = [...activeSpaces].sort((a, b) => {
    if (a.id === threadSpaceId) return -1;
    if (b.id === threadSpaceId) return 1;
    return a.name.localeCompare(b.name);
  });

  const query = linkSearch.trim().toLowerCase();
  const pickerGroups: Array<{
    readonly space: Space;
    readonly goal: Goal;
    readonly checks: ReadonlyArray<GoalCheck>;
  }> = [];

  for (const space of sortedSpaces) {
    const goals = selectSpaceGoals(state, space.id).filter(
      (g) => g.status !== "achieved" || linkedGoalIds.has(g.id),
    );
    for (const goal of goals) {
      const checks = selectGoalChecks(state, goal.id, false).filter((check) => {
        if (goal.status === "achieved" && !linkedCheckIds.has(check.id)) return false;
        if (!query) return true;
        return (
          check.text.toLowerCase().includes(query) ||
          goal.title.toLowerCase().includes(query) ||
          space.name.toLowerCase().includes(query)
        );
      });
      if (checks.length > 0) {
        pickerGroups.push({
          space: space,
          goal,
          checks,
        });
      }
    }
  }

  const toggleManaged = async (next: boolean) => {
    setToggleBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.spacesSetThreadManaged, {
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        spaceId: threadSpaceId,
        managed: next,
      });
      toastManager.add({
        title: next
          ? "Orchestrator can now steer this thread"
          : "Orchestrator will not send messages to this thread",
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

  // A suggested role is part of the decision the user reviewed. Never
  // accept it as a side effect of choosing another role in the picker.
  const handleLinkCheck = (checkId: GoalCheckId) =>
    runMutation(linkKey, "Thread linked to check", () =>
      mutate(ECHO_RPC_METHODS.linksCreate, {
        checkId,
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        role: linkRole,
      }),
    );

  const handleSuggestion = (link: ThreadLink, accept: boolean) =>
    runMutation(linkKey, accept ? "Goal link accepted" : "Suggestion dismissed", () =>
      mutate(
        accept ? ECHO_RPC_METHODS.linksAcceptSuggestion : ECHO_RPC_METHODS.linksDismissSuggestion,
        { linkId: link.id, role: link.role },
      ),
    );

  const isManaged = Boolean(managed?.managed);

  return (
    <section
      data-echo-thread-details-section=""
      tabIndex={-1}
      aria-label="Echo"
      className="border-border/65 px-2 pt-2 pb-2.5 group-has-[[data-thread-details-block]:not(:empty)]/details-items:border-t"
    >
      <UnlinkThreadReview key={linkKey}>
        <div className="flex flex-col gap-0.5">
          {primaryOpenAction ? (
            <button
              type="button"
              aria-label={
                openActions.length > 1
                  ? `${openActions.length} Actions waiting: ${primaryOpenAction.ask}`
                  : primaryOpenAction.ask
              }
              className="mb-1 flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-warning/35 bg-warning-surface px-2.5 py-1.5 text-left text-xs font-medium text-warning-foreground transition-colors hover:bg-warning/20"
              onClick={() =>
                openAction(primaryOpenAction.id, {
                  spaceId: originSpaceId,
                  collection: {
                    kind: "thread",
                    environmentId: threadRef.environmentId,
                    threadId: threadRef.threadId,
                  },
                })
              }
            >
              <AlertCircleIcon className="size-4 shrink-0 text-warning" />
              <span className="min-w-0 flex-1 truncate tabular-nums">
                {openActions.length > 1
                  ? `${openActions.length} Actions waiting`
                  : primaryOpenAction.ask}
              </span>
            </button>
          ) : null}

          {linkedGoalGroups.map(({ goal, entries }) => {
            const goalSpace = state.spaces.get(goal.spaceId) ?? null;
            const isCrossSpace =
              Boolean(goalSpace) && threadSpaceId !== null && goal.spaceId !== threadSpaceId;
            const metCount = entries.filter((e) => e.check.met).length;
            const allMet = metCount === entries.length;
            return (
              <button
                key={goal.id}
                type="button"
                aria-label={`${goal.title}: ${entries.map((e) => e.check.text).join(", ")}`}
                className={MENU_ROW_CLASS}
                onClick={() =>
                  void navigate({
                    to: "/echo/spaces/$spaceId/goals/$goalId",
                    params: { spaceId: goal.spaceId, goalId: goal.id },
                  })
                }
              >
                {isCrossSpace && goalSpace ? (
                  <SpaceIcon space={goalSpace} size={14} />
                ) : (
                  <TargetIcon className="size-4 shrink-0 text-primary" />
                )}
                <span className="min-w-0 flex-1 truncate text-foreground">{goal.title}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    allMet ? "bg-success" : "bg-info",
                  )}
                />
                {entries.length > 1 ? (
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    {metCount}/{entries.length}
                  </span>
                ) : allMet ? (
                  <span className="shrink-0 text-2xs font-medium text-success-foreground">Met</span>
                ) : null}
              </button>
            );
          })}

          {firstSuggestion && !pickerOpen ? (
            <div className="my-1 space-y-1.5 rounded-lg border border-dashed border-primary/35 bg-primary/[0.05] px-2.5 py-2 text-xs">
              <div className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                <Link2Icon className="size-3 shrink-0 text-primary" />
                <span>
                  Suggested by Echo ·{" "}
                  {firstSuggestion.link.role === "proof" ? "Proof" : "Works for"}
                </span>
              </div>
              <button
                type="button"
                className="block w-full min-w-0 cursor-pointer truncate text-left font-medium text-foreground hover:underline"
                onClick={() =>
                  void navigate({
                    to: "/echo/spaces/$spaceId/goals/$goalId",
                    params: {
                      spaceId: firstSuggestion.goal.spaceId,
                      goalId: firstSuggestion.goal.id,
                    },
                  })
                }
              >
                {firstSuggestion.goal.title} / {firstSuggestion.check.text}
              </button>
              <div className="flex items-center gap-1.5">
                <Button
                  size="micro"
                  disabled={linkBusy}
                  onClick={() => void handleSuggestion(firstSuggestion.link, true)}
                >
                  {firstSuggestion.link.role === "proof" ? "Link as proof" : "Link as work"}
                </Button>
                <Button
                  variant="ghost-muted"
                  size="micro"
                  disabled={linkBusy}
                  onClick={() => void handleSuggestion(firstSuggestion.link, false)}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          ) : null}

          <button
            type="button"
            disabled={linkBusy}
            aria-expanded={pickerOpen}
            className={MENU_ROW_CLASS}
            onClick={() => {
              setPickerOpen((prev) => {
                const next = !prev;
                if (!next) setLinkSearch("");
                return next;
              });
            }}
          >
            {linkedGoalGroups.length === 0 ? (
              <TargetIcon className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate">
              {linkedGoalGroups.length === 0 ? "Link to a goal" : "Link another goal"}
            </span>
            <ChevronDownIcon
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform",
                pickerOpen && "rotate-180",
              )}
            />
          </button>

          {pickerOpen ? (
            <div
              data-echo-goal-picker=""
              className="mt-1 mb-1.5 space-y-2 rounded-lg border border-border/70 bg-background/70 p-2"
            >
              <ToggleGroup
                variant="segmented"
                value={[linkRole]}
                onValueChange={(vals) => {
                  const next = vals[0] as ThreadLinkRole | undefined;
                  if (next) setLinkRole(next);
                }}
                className="w-full"
              >
                <Toggle
                  value="works_for"
                  variant="segmented"
                  size="segmented"
                  className="flex-1 text-2xs"
                >
                  Works for
                </Toggle>
                <Toggle
                  value="proof"
                  variant="segmented"
                  size="segmented"
                  className="flex-1 text-2xs"
                >
                  Proof
                </Toggle>
              </ToggleGroup>

              <Input
                size="compact"
                placeholder="Filter goals & checks…"
                value={linkSearch}
                onChange={(e) => setLinkSearch(e.target.value)}
              />

              <div className="max-h-44 space-y-1.5 overflow-y-auto">
                {pickerGroups.length === 0 ? (
                  <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                    No active goal checks available.
                  </p>
                ) : (
                  pickerGroups.map(({ space, goal, checks }) => (
                    <div key={goal.id} className="space-y-0.5">
                      <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                        <SpaceIcon space={space} size={14} />
                        <span className="truncate">{goal.title}</span>
                        {goal.status === "achieved" ? (
                          <Badge variant="secondary" size="sm" className="shrink-0">
                            Achieved
                          </Badge>
                        ) : null}
                      </div>
                      {checks.map((check) => {
                        const link = linkByCheckId.get(check.id);
                        if (link)
                          return (
                            <UnlinkThreadButton
                              key={link.id}
                              fromThread
                              check={check}
                              link={link}
                              goal={goal}
                              disabled={linkBusy}
                            />
                          );
                        const suggested = suggestedEntries.find(
                          (entry) => entry.check.id === check.id,
                        );
                        if (suggested) {
                          const proposal = suggested.link;
                          const role = proposal.role === "proof" ? "proof" : "work";
                          const matches = linkRole === proposal.role;
                          return (
                            <div
                              key={proposal.id}
                              className="space-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs"
                            >
                              <p className="wrap-anywhere">{check.text}</p>
                              <p className="text-2xs text-muted-foreground">
                                {matches
                                  ? "Suggested by Echo"
                                  : `Echo suggested ${role}. Dismiss the suggestion to link as ${linkRole === "proof" ? "proof" : "work"}.`}
                              </p>
                              <div className="flex flex-wrap gap-1">
                                <Button
                                  size="micro"
                                  disabled={linkBusy}
                                  onClick={() => {
                                    if (matches) void handleSuggestion(proposal, true);
                                    else setLinkRole(proposal.role);
                                  }}
                                >
                                  {matches ? `Link as ${role}` : `Switch to ${role}`}
                                </Button>
                                <Button
                                  size="micro"
                                  variant="ghost-muted"
                                  disabled={linkBusy}
                                  onClick={() => void handleSuggestion(proposal, false)}
                                >
                                  Dismiss
                                </Button>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <button
                            key={check.id}
                            type="button"
                            disabled={linkBusy}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                            onClick={() => void handleLinkCheck(check.id)}
                          >
                            <span className="min-w-0 flex-1 truncate text-foreground">
                              {check.text}
                            </span>
                            {check.met ? (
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
          ) : null}

          {threadActions.length > 0 ? (
            <button
              type="button"
              className={MENU_ROW_CLASS}
              onClick={() => useRightPanelStore.getState().open(threadRef, "echo-actions")}
            >
              <InboxIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Thread actions</span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {threadActions.length}
              </span>
            </button>
          ) : null}

          {snoozedThreadActions.length > 0 || pastThreadActions.length > 0 ? (
            <div className="my-1 space-y-0.5 rounded-lg border border-border/60 bg-background/50 p-1.5">
              <div className="px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                Recent thread decisions
              </div>
              {[...snoozedThreadActions, ...pastThreadActions].slice(0, 3).map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() =>
                    openAction(act.id, {
                      spaceId: originSpaceId,
                      collection: {
                        kind: "thread",
                        environmentId: threadRef.environmentId,
                        threadId: threadRef.threadId,
                      },
                    })
                  }
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent"
                >
                  {act.status === "snoozed" ? (
                    <AlarmClockIcon className="size-3 shrink-0 text-info" />
                  ) : (
                    <CheckCircle2Icon className="size-3 shrink-0 text-success" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-foreground">{act.ask}</span>
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    {act.status === "snoozed"
                      ? "Snoozed"
                      : shortAge(act.resolvedAt ?? act.createdAt)}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <label className="flex w-full min-w-0 cursor-pointer items-start justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors select-none hover:bg-black/[0.035] dark:hover:bg-white/[0.08]">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <BrainIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium leading-5 text-foreground/85">
                  Let orchestrator drive
                </div>
                <p className="text-2xs leading-snug text-muted-foreground">
                  {isManaged
                    ? "The orchestrator can follow up and steer this thread toward its goal."
                    : "Allow the orchestrator to send follow-ups and steer this thread."}
                </p>
              </div>
            </div>
            <Switch
              size="sm"
              className="mt-0.5 shrink-0"
              checked={isManaged}
              disabled={toggleBusy}
              aria-label="Let orchestrator drive this thread"
              onCheckedChange={(checked) => void toggleManaged(Boolean(checked))}
            />
          </label>
        </div>
      </UnlinkThreadReview>
    </section>
  );
}

function DraftSpacePicker({ thread }: { readonly thread: ScopedThreadRef }) {
  const { state, activeHostEnvironmentId } = useEcho();
  const gt = useGT();
  const entry = useDraftIntents((s) => intentFor(s.drafts, activeHostEnvironmentId, thread));
  if (!entry) return null;
  const eligible = indexSpaces(state).get(projectKey(entry.environmentId, entry.projectId));
  if (!eligible?.size && entry.spaceId === null) return null;
  const options = [
    { value: "", label: gt`Outside Spaces` },
    ...selectActiveSpaces(state)
      .filter((space) => eligible?.has(space.id))
      .map((space) => ({ value: space.id, label: space.name })),
  ];
  return (
    <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-[13px]">
      {gt`Space`}
      <Select
        items={options}
        value={entry.spaceId ?? ""}
        onValueChange={(value) => {
          if (value !== null) assignDraft(entry, value ? (value as SpaceId) : null);
        }}
      >
        <SelectTrigger aria-label={gt`Assign new thread to Space`} className="max-w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {options.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
