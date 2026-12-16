import { useGoalListVisit } from "../goals/goalVisits";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectOpenActions } from "@echo/client/state/actions";
import { selectFleetEnvironments } from "@echo/client/state/fleet";
import { selectGoalProgress, selectLeadGoal } from "@echo/client/state/goals";
import { selectSpacePolicy, selectSpaceRules } from "@echo/client/state/policy";
import { selectActiveSpaces, selectSpaceProjects } from "@echo/client/state/spaces";
import type { EchoClientState } from "@echo/client/sync";
import type { SpaceId, Goal } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  FolderGit2Icon,
  PlusIcon,
  RepeatIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { GoalMeter, formatShortDate, isPastDue } from "../components/EchoBrand";
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { projectKey } from "../sidebar/internalProjects";
import { useBoardNavigation } from "./useBoardNavigation";
import { isThreadWorking, selectScopedWorkThreads } from "./boardActivity";
import { useClockMs } from "./useClockMs";

export function BySpaceWidget({ state }: { readonly state: EchoClientState }) {
  const { embeddedInOrbit, openSpace } = useBoardNavigation();
  const t3Threads = useT3ThreadShells();
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const spaces = selectActiveSpaces(state);

  if (spaces.length === 0) {
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 pb-2">
          <p className="text-xs text-muted-foreground">
            No spaces yet. Group repositories, goals, and rules into a space for Echo to track.
          </p>
          <Button size="xs" variant="outline" onClick={() => setCreateSpaceOpen(true)}>
            <PlusIcon className="size-3.5" />
            <span>New space</span>
          </Button>
        </div>
        <CreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={setCreateSpaceOpen}
          {...(embeddedInOrbit ? { onCreated: (created) => openSpace(created.id, "board") } : {})}
        />
      </>
    );
  }

  const rows = spaces.map((p) => {
    const waitingCount = selectOpenActions(state, p.id).length;
    const workingCount = selectScopedWorkThreads(state, t3Threads, p.id).filter(
      isThreadWorking,
    ).length;
    const activeGoalCount = [...state.goals.values()].filter(
      (g) => g.spaceId === p.id && g.status === "active",
    ).length;
    const leadGoal = selectLeadGoal(state, p.id);
    const leadProgress = leadGoal ? selectGoalProgress(state, leadGoal.id) : null;
    return { p, waitingCount, workingCount, activeGoalCount, leadGoal, leadProgress };
  });

  return (
    <>
      {/* Mobile & narrow stacked rows (< 580px tile width) so columns never clip horizontally */}
      <ul className="divide-y divide-border @min-[580px]/tile:hidden">
        {rows.map(({ p, waitingCount, workingCount, leadGoal, leadProgress }) => (
          <li key={p.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer flex-col gap-1.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => openSpace(p.id)}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <SpaceIcon space={p} size={16} />
                  <span className="truncate text-sm font-medium text-foreground">{p.name}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 tabular-nums">
                  {waitingCount > 0 ? (
                    <Badge variant="warning" size="sm">
                      {waitingCount} waiting
                    </Badge>
                  ) : null}
                  {workingCount > 0 ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-info-foreground">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
                      <span>{workingCount} working</span>
                    </span>
                  ) : null}
                  <ChevronRightIcon className="size-3.5 text-muted-foreground/60" />
                </div>
              </div>

              {leadGoal ? (
                <div className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
                  {leadGoal.closeMode !== "standing" && leadProgress ? (
                    <GoalMeter met={leadProgress.met} total={leadProgress.total} widthClass="w-8" />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{leadGoal.title}</span>
                  <span className="shrink-0 tabular-nums">
                    {leadGoal.closeMode === "standing"
                      ? "Standing"
                      : leadProgress
                        ? `${leadProgress.met}/${leadProgress.total}`
                        : "0/0"}
                  </span>
                </div>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      {/* Desktop & tablet 5-column comparison table */}
      <div className="hidden @min-[580px]/tile:block">
        <Table>
          <TableHeader>
            <TableRow className="border-border hover:bg-transparent">
              <TableHead className="h-8 pl-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Space
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Waiting
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                In progress
              </TableHead>
              <TableHead className="h-8 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Goals
              </TableHead>
              <TableHead className="h-8 w-full pr-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
                Lead goal
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(
              ({ p, waitingCount, workingCount, activeGoalCount, leadGoal, leadProgress }) => (
                <TableRow
                  key={p.id}
                  tabIndex={0}
                  role="link"
                  className="cursor-pointer border-border transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  onClick={() => openSpace(p.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openSpace(p.id);
                    }
                  }}
                >
                  <TableCell className="py-2.5 pl-0 whitespace-nowrap">
                    <div className="flex items-center gap-2.5">
                      <SpaceIcon space={p} size={16} />
                      <span className="max-w-36 truncate text-sm font-medium text-foreground">
                        {p.name}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {waitingCount > 0 ? (
                      <span className="text-xs font-medium text-warning-foreground">
                        {waitingCount}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {workingCount > 0 ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-info-foreground">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
                        <span>{workingCount}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap tabular-nums">
                    {activeGoalCount > 0 ? (
                      <span className="text-xs font-medium text-foreground">{activeGoalCount}</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="w-full max-w-0 py-2.5 pr-0">
                    {leadGoal ? (
                      <div className="flex min-w-0 items-center gap-2.5">
                        {leadGoal.closeMode !== "standing" && leadProgress ? (
                          <GoalMeter
                            met={leadProgress.met}
                            total={leadProgress.total}
                            widthClass="w-8"
                          />
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                          {leadGoal.title}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {leadGoal.closeMode === "standing"
                            ? "Standing"
                            : leadProgress
                              ? `${leadProgress.met}/${leadProgress.total}`
                              : "0/0"}
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">No goal</span>
                    )}
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

export function GoalsWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const { embeddedInOrbit, openGoal } = useBoardNavigation();
  const nowMs = useClockMs(60_000);
  const [createGoalOpen, setCreateGoalOpen] = useState(false);

  const goals: Array<Goal> = [...state.goals.values()]
    .filter((g) => spaceId === null || g.spaceId === spaceId)
    .sort((a, b) => {
      const rank = (g: Goal) => (g.status === "active" ? 0 : g.status === "paused" ? 1 : 2);
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt);
      if (a.dueAt) return -1;
      if (b.dueAt) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });

  const visit = useGoalListVisit(spaceId ?? "root", goals.length > 0);
  if (goals.length === 0) {
    return (
      <>
        {spaceId ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 pb-2">
            <p className="text-xs text-muted-foreground">
              No goals yet. A goal is a sentence and the checks that prove it is done.
            </p>
            <Button size="xs" variant="outline" onClick={() => setCreateGoalOpen(true)}>
              <PlusIcon className="size-3.5" />
              <span>New goal</span>
            </Button>
          </div>
        ) : (
          <p className="pt-1 pb-2 text-xs text-muted-foreground">No goals yet.</p>
        )}
        {spaceId ? (
          <CreateGoalDialog
            spaceId={spaceId}
            open={createGoalOpen}
            onOpenChange={setCreateGoalOpen}
            {...(embeddedInOrbit
              ? { onCreated: (created) => openGoal(created.spaceId, created.id) }
              : {})}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <ul ref={visit.list} className="divide-y divide-border">
        {goals.map((goal) => {
          const progress = selectGoalProgress(state, goal.id);
          const checkIds = new Set<string>();
          for (const c of state.checks.values()) {
            if (c.goalId === goal.id && c.status !== "removed") {
              checkIds.add(c.id);
            }
          }
          let waitingCount = 0;
          for (const action of state.actions.values()) {
            if (action.status === "open" && action.checkId && checkIds.has(action.checkId)) {
              waitingCount += 1;
            }
          }
          const space = spaceId === null ? state.spaces.get(goal.spaceId) : null;
          const pastDue = goal.status === "active" && isPastDue(goal.dueAt, nowMs);

          return (
            <li key={goal.id}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-4 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                data-goal-id={goal.id}
                onClick={() => {
                  visit.save(goal.id);
                  openGoal(goal.spaceId, goal.id);
                }}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{goal.title}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {space ? (
                      <>
                        <span className="inline-flex items-center gap-1">
                          <SpaceIcon space={space} size={14} />
                          <span className="truncate">{space.name}</span>
                        </span>
                        <span className="opacity-50">·</span>
                      </>
                    ) : null}
                    <span className="inline-flex items-center gap-1">
                      {goal.status === "active" && goal.loopEnabled && !state.automationPause ? (
                        <RepeatIcon className="size-3 text-info" />
                      ) : null}
                      <span>
                        {!goal.loopEnabled
                          ? "Loop off"
                          : goal.status !== "active"
                            ? "Loop saved"
                            : state.automationPause
                              ? "Automation paused"
                              : "Loop on"}
                      </span>
                    </span>
                    {goal.dueAt ? (
                      <>
                        <span className="opacity-50">·</span>
                        <span
                          className={cn(
                            "font-medium tabular-nums",
                            pastDue ? "text-destructive-foreground" : "text-warning-foreground",
                          )}
                        >
                          due {formatShortDate(goal.dueAt)}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>

                <div className="hidden shrink-0 items-center gap-2.5 @min-[480px]/tile:flex">
                  {goal.closeMode === "standing" ? (
                    <span className="text-xs text-muted-foreground">Standing</span>
                  ) : (
                    <>
                      <GoalMeter
                        met={progress.met}
                        total={progress.total}
                        widthClass="w-24 @min-[640px]/tile:w-28"
                      />
                      <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">
                        {progress.met} of {progress.total}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex w-24 shrink-0 items-center justify-end gap-1.5">
                  <span className="flex flex-col items-end">
                    {waitingCount > 0 ? (
                      <span className="text-xs font-medium text-warning-foreground tabular-nums">
                        {waitingCount} waiting
                      </span>
                    ) : null}
                    {goal.status === "achieved" ? (
                      <span className="text-xs font-medium text-success-foreground">Achieved</span>
                    ) : goal.status === "paused" ? (
                      <span className="text-xs text-muted-foreground">Paused</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">Active</span>
                    )}
                  </span>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {spaceId ? (
        <div className="mt-2.5">
          <Button size="xs" variant="ghost-muted" onClick={() => setCreateGoalOpen(true)}>
            <PlusIcon className="size-3.5" />
            <span>New goal</span>
          </Button>
          <CreateGoalDialog
            spaceId={spaceId}
            open={createGoalOpen}
            onOpenChange={setCreateGoalOpen}
            {...(embeddedInOrbit
              ? { onCreated: (created) => openGoal(created.spaceId, created.id) }
              : {})}
          />
        </div>
      ) : null}
    </>
  );
}

export function WhereItWorksWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const navigate = useNavigate();
  const t3Projects = useT3Projects();
  const allEnvs = selectFleetEnvironments(state);
  const members = spaceId ? selectSpaceProjects(state, spaceId) : [];
  const policy = spaceId ? selectSpacePolicy(state, spaceId) : null;

  let envs = allEnvs;
  if (spaceId !== null) {
    const relevantEnvIds = new Set<string>();
    for (const member of members) {
      relevantEnvIds.add(member.project.environmentId);
    }
    for (const machineEnvId of policy?.machines ?? []) {
      relevantEnvIds.add(machineEnvId);
    }
    if (relevantEnvIds.size > 0) {
      envs = allEnvs.filter((env) => relevantEnvIds.has(env.environmentId));
    }
  }

  if (envs.length === 0 && members.length === 0) {
    return <p className="pt-1 pb-2 text-xs text-muted-foreground">No environments connected.</p>;
  }

  return (
    <div className="divide-y divide-border">
      {members.map((member) => {
        const t3Proj = t3Projects.find(
          (p) =>
            p.environmentId === member.project.environmentId && p.id === member.project.projectId,
        );
        const env = state.environments.get(member.project.environmentId);
        return (
          <div
            key={projectKey(member.project.environmentId, member.project.projectId)}
            className="flex min-h-[34px] items-center gap-2 py-1.5 text-xs"
          >
            <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {t3Proj?.title ?? "Repository"}
            </span>
            {env ? <span className="shrink-0 text-muted-foreground">{env.name}</span> : null}
          </div>
        );
      })}

      {envs.map((env) => {
        const dotClass =
          env.status === "connected"
            ? "bg-success"
            : env.status === "retrying"
              ? "bg-warning"
              : env.status === "auth_failed"
                ? "bg-destructive"
                : "bg-muted-foreground/50";

        return (
          <button
            key={env.environmentId}
            type="button"
            className="flex min-h-[34px] w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => void navigate({ to: "/settings/connections" })}
          >
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {env.name}
            </span>
            <Badge variant="secondary" size="sm">
              {env.role}
            </Badge>
            {env.t3Version ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                v{env.t3Version.replace(/^v/, "")}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function RulesWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const navigate = useNavigate();
  const policy = spaceId ? selectSpacePolicy(state, spaceId) : null;
  const rules = spaceId ? selectSpaceRules(state, spaceId) : [];

  if (!spaceId || !policy) {
    return (
      <p className="pt-1 pb-2 text-xs text-muted-foreground">Open a space to view its rules.</p>
    );
  }

  const activeRuleCount = rules.filter((r) => r.enabled).length;

  return (
    <div>
      <dl className="divide-y divide-border text-xs">
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Routine worker tasks</dt>
          <dd className="font-medium text-foreground">
            {policy.handleSmallThings ? "Automatic" : "Ask first"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Landing</dt>
          <dd className="font-medium text-foreground">
            {policy.landingMode === "merge" ? "Auto-merge listed" : "Prepare, then ask"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Review</dt>
          <dd className="font-medium text-foreground tabular-nums">
            {policy.reviewEnabled
              ? policy.reviewMaxRounds === null
                ? "On · unlimited"
                : `On · max ${policy.reviewMaxRounds}`
              : "Off"}
          </dd>
        </div>
        <div className="flex min-h-[30px] items-center justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Learned rules</dt>
          <dd className="font-medium text-foreground tabular-nums">{activeRuleCount} active</dd>
        </div>
      </dl>

      <Button
        size="xs"
        variant="outline"
        className="mt-3"
        onClick={() =>
          void navigate({
            to: "/settings/spaces",
            search: { spaceId: spaceId },
            hash: "space-rules",
          })
        }
      >
        <SlidersHorizontalIcon className="size-3.5" />
        <span>Change the rules</span>
      </Button>
    </div>
  );
}
