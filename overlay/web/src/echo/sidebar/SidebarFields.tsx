import type { Action, Goal } from "@echo/contracts";
import { Fragment, type ReactNode, type ComponentProps } from "react";
import {
  AlertCircleIcon,
  BrainIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  FlagIcon,
  FolderRootIcon,
  HelpCircleIcon,
  InboxIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PinIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  TargetIcon,
} from "lucide-react";
import { GoalMeter, formatShortDate, isPastDue, shortAge } from "../components/EchoBrand";
import { SpaceIcon } from "../components/SpaceIcon";
import { cn, useGT } from "../t3";
import { cardLines, type Field } from "./layout";
import type { Progress, SpaceSummary } from "./summary";

const HIDE_DURING_DRAG =
  "group-data-[echo-dragging]/outline:invisible group-data-[echo-carried]/outline:invisible";
const SWAP_FOR_SNOOZE =
  "not-any-pointer-coarse:group-any-hover/row:opacity-0 not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/row:opacity-0 not-any-pointer-coarse:group-has-data-popup-open/row:opacity-0";

/** Only Actions reserve a trailing slot. Snooze replaces the age on hover or
 * keyboard focus, while touch keeps both visible side by side. */
function SidebarFields({
  order,
  values,
  snooze = false,
  grouped,
  qualifier,
}: {
  readonly order: readonly Field[];
  readonly values: Partial<Record<Field, ReactNode>>;
  readonly snooze?: boolean;
  readonly grouped: boolean;
  readonly qualifier?: string | null;
}) {
  const visible = order.filter((id) => values[id] != null && values[id] !== false);
  // Thread outlines put the title next to the branch, swap the time for a status
  // icon, and collect the other visible fields into one line below it.
  if (grouped) {
    const meta = visible.filter(
      (id) =>
        id !== "icon" &&
        id !== "name" &&
        id !== "pending" &&
        id !== "age" &&
        id !== "space" &&
        !(snooze && id === "type"),
    );
    return (
      <span className="flex min-w-0 flex-col justify-center">
        <span className="flex h-6 min-w-0 items-center gap-2.5">
          {visible.includes("icon") && values.icon}
          {visible.includes("space") && values.space}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{values.name}</span>
          {visible.includes("pending") && values.pending}
          {snooze && (
            <span
              className={cn(
                "flex min-w-6 shrink-0 justify-center any-pointer-coarse:pe-8",
                HIDE_DURING_DRAG,
                SWAP_FOR_SNOOZE,
              )}
            >
              {visible.includes("type") && values.type}
            </span>
          )}
        </span>
        {(qualifier || meta.length > 0) && (
          <span className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-xs text-secondary-label">
            {qualifier && <span className="min-w-0 truncate">{qualifier}</span>}
            {meta.map((id) => (
              <Fragment key={id}>{values[id]}</Fragment>
            ))}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-xs leading-4 text-sidebar-muted-foreground">
      {qualifier && <span className="truncate">{qualifier}</span>}
      {cardLines(visible).map((line, index) => {
        const first = snooze && index === 0;
        const swap = first && line.at(-1) === "age";
        return (
          <span
            key={line[0]}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1",
              first && "min-h-5",
              first && (swap ? "any-pointer-coarse:pe-6" : "pe-6"),
            )}
          >
            {line.map((field) => {
              const value = values[field];
              if (field === "name") {
                return (
                  <span
                    key={field}
                    className="min-w-0 flex-1 truncate text-sm leading-5 font-medium text-sidebar-foreground"
                  >
                    {value}
                  </span>
                );
              }
              if (field === "age") {
                return (
                  <span
                    key={field}
                    className={cn(
                      "ms-auto min-w-5 truncate text-end text-2xs tabular-nums",
                      HIDE_DURING_DRAG,
                      swap && SWAP_FOR_SNOOZE,
                    )}
                  >
                    {value}
                  </span>
                );
              }
              return <Fragment key={field}>{value}</Fragment>;
            })}
          </span>
        );
      })}
    </span>
  );
}

function ProgressFields({
  counts,
  goal,
}: {
  readonly counts: Progress;
  readonly goal?: string | null;
}) {
  const gt = useGT();
  const { met, total } = counts;
  const label = gt`${{ met }} of ${{ total }} checks met`;
  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-2xs tabular-nums"
      title={goal ? `${goal} · ${label}` : label}
      aria-label={goal ? `${goal} · ${label}` : label}
    >
      {goal && <span className="min-w-0 truncate">{goal}</span>}
      <GoalMeter met={met} total={total} widthClass="w-10" />
      {met}/{total}
    </span>
  );
}

export function PendingBadge({ count }: { readonly count: number }) {
  const gt = useGT();
  if (!count) return null;
  const label = gt`Pending actions: ${{ count }}`;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded bg-warning-surface px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning-foreground tabular-nums"
      aria-label={label}
      title={label}
    >
      <InboxIcon className="size-2.5" />
      {count}
    </span>
  );
}

export function SpaceCounts({
  projects,
  goals,
}: {
  readonly projects: number;
  readonly goals: number;
}) {
  const gt = useGT();
  const projectLabel = projects === 1 ? gt`1 project` : gt`${{ projects }} projects`;
  const goalLabel = goals === 1 ? gt`1 goal` : gt`${{ goals }} goals`;
  return (
    <>
      {projectLabel} · {goalLabel}
    </>
  );
}

const ACTIVITY_COLOR = {
  ask: "bg-warning",
  failed: "bg-destructive",
  working: "bg-info",
  waiting: "ring-1 ring-inset ring-sidebar-muted-foreground/70",
  idle: "bg-sidebar-foreground/20",
  landed: "bg-success",
};
type Activity = SpaceSummary["activity"];

function ActivitySquares({ counts }: { readonly counts: Activity }) {
  const gt = useGT();
  const labels = {
    ask: gt`Waiting on you`,
    failed: gt`Failed`,
    working: gt`Working`,
    waiting: gt`Waiting`,
    idle: gt`Idle`,
    landed: gt`Landed today`,
  };
  const tones = (Object.keys(ACTIVITY_COLOR) as (keyof Activity)[]).filter((tone) => counts[tone]);
  const label = tones.map((tone) => `${labels[tone]}: ${counts[tone]}`).join(" · ");
  const tiles = tones.flatMap((tone) =>
    Array.from({ length: Math.min(counts[tone], 8) }, (_, n) => ({ tone, id: `${tone}-${n}` })),
  );
  return (
    <span
      className="ms-auto flex items-center gap-[3px]"
      role="img"
      aria-label={label}
      title={label}
    >
      {tiles.slice(0, 8).map(({ tone, id }) => (
        <span key={id} className={cn("size-2 rounded-[2px]", ACTIVITY_COLOR[tone])} />
      ))}
    </span>
  );
}

type Identity = ComponentProps<typeof SpaceIcon>["space"];

export function SpaceFields({
  order,
  summary,
  grouped = false,
}: {
  readonly order: readonly Field[];
  readonly grouped?: boolean;
  readonly summary: Omit<SpaceSummary, "space"> & {
    readonly space: Identity & { pinned: boolean };
  };
}) {
  const gt = useGT();
  const { space, working, latest, projects, goals, activity } = summary;
  return (
    <SidebarFields
      order={order}
      grouped={grouped}
      values={{
        icon: <SpaceIcon space={space} size={16} />,
        name: (
          <>
            {space.pinned && <PinIcon aria-label={gt`Pinned`} className="me-1 inline size-3" />}
            {space.name}
          </>
        ),
        pending: summary.pending > 0 && <PendingBadge count={summary.pending} />,
        goals:
          goals > 0 &&
          !(goals === 1 && summary.total > 0 && order.includes("progress")) &&
          (goals === 1 ? gt`1 active goal` : gt`${{ goals }} active goals`),
        progress: summary.goals === 1 && summary.total > 0 && (
          <ProgressFields counts={summary} goal={summary.leadGoal} />
        ),
        working: working > 0 && (
          <span
            className="inline-flex items-center gap-1 text-2xs text-info-foreground tabular-nums"
            aria-label={gt`Working threads: ${{ working }}`}
          >
            <LoaderCircleIcon className="size-3 motion-safe:animate-spin" />
            {working}
          </span>
        ),
        activity: Object.values(activity).some(Boolean) && <ActivitySquares counts={activity} />,
        projects: projects.length > 0 && (
          <span className="min-w-0 flex-1 truncate" title={projects.join(", ")}>
            {projects.length === 1 ? gt`1 project` : gt`${{ count: projects.length }} projects`}
          </span>
        ),
        age: <time dateTime={latest}>{shortAge(latest)}</time>,
      }}
    />
  );
}

export function GoalFields({
  order,
  goal,
  progress,
  grouped = false,
  qualifier = null,
}: {
  readonly order: readonly Field[];
  readonly grouped?: boolean;
  readonly qualifier?: string | null;
  readonly goal: Pick<Goal, "title" | "closeMode" | "status" | "loopEnabled">;
  readonly progress: Progress;
}) {
  const gt = useGT();
  const { total } = progress;
  return (
    <SidebarFields
      order={order}
      grouped={grouped}
      qualifier={qualifier}
      values={{
        name: goal.title,
        progress: goal.closeMode !== "standing" && total > 0 && (
          <ProgressFields counts={progress} />
        ),
        pending: progress.pending > 0 && <PendingBadge count={progress.pending} />,
        checks: gt`Checks: ${{ total }}`,
        type: (
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
            {goal.loopEnabled ? (
              <RefreshCwIcon className="size-3 shrink-0 text-info-foreground" />
            ) : (
              <TargetIcon className="size-3 shrink-0" />
            )}
            <span className="truncate">
              {goal.loopEnabled
                ? gt`Loop`
                : goal.closeMode === "standing"
                  ? gt`Standing goal`
                  : goal.closeMode === "manual"
                    ? gt`Manual goal`
                    : gt`All checks`}
            </span>
          </span>
        ),
        status:
          goal.status === "achieved" ? (
            <CheckCircle2Icon className="size-4" aria-label={gt`Achieved`} />
          ) : goal.status === "paused" ? (
            gt`Paused`
          ) : (
            <CircleDashedIcon className="size-4" aria-label={gt`Active`} />
          ),
      }}
    />
  );
}

export function ActionFields({
  order,
  action,
  space,
  scoped = false,
  goal,
  thread,
  age,
  grouped = false,
}: {
  readonly order: readonly Field[];
  readonly grouped?: boolean;
  readonly action: Pick<Action, "ask" | "kind" | "rank">;
  readonly space: Identity | null | undefined;
  readonly scoped?: boolean;
  readonly goal?: Pick<Goal, "title" | "dueAt"> | null;
  readonly thread: string | undefined;
  readonly age: string;
}) {
  const gt = useGT();
  const kinds = {
    approval: [ShieldAlertIcon, gt`Approval`, "text-warning-foreground"],
    failed: [AlertCircleIcon, gt`Failed`, "text-destructive-foreground"],
    review: [CheckCircle2Icon, gt`Review`, "text-success-foreground"],
    input: [HelpCircleIcon, gt`Input`, "text-info-foreground"],
  } as const;
  const [Icon, kind, color] = kinds[action.kind];
  const showGoal = scoped && goal;
  const sourceGoal = !scoped && !thread && goal;
  const SourceIcon = thread ? MessageSquareIcon : sourceGoal ? TargetIcon : BrainIcon;
  const source = thread || (sourceGoal ? sourceGoal.title : gt`Orchestrator`);
  return (
    <SidebarFields
      snooze
      order={order}
      grouped={grouped}
      values={{
        type: (
          <span
            className={cn("inline-flex shrink-0 items-center gap-1 text-2xs font-medium", color)}
          >
            <Icon className="size-3" />
            <span className={grouped ? "sr-only" : undefined}>{kind}</span>
          </span>
        ),
        name: action.ask,
        space: (
          <span
            className={
              grouped ? "inline-flex shrink-0" : "inline-flex min-w-0 flex-1 items-center gap-1.5"
            }
          >
            {showGoal ? (
              <TargetIcon className="size-3.5 shrink-0" />
            ) : space ? (
              <SpaceIcon space={space} size={16} />
            ) : (
              <FolderRootIcon className="size-3.5 shrink-0" />
            )}
            <span className={grouped ? "sr-only" : "truncate"}>
              {showGoal ? showGoal.title : (space?.name ?? gt`Root`)}
            </span>
          </span>
        ),
        thread: (
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5" title={source}>
            <SourceIcon className="size-3 shrink-0" />
            <span className="truncate">{source}</span>
          </span>
        ),
        age,
        due: goal?.dueAt && (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-2xs",
              isPastDue(goal.dueAt) ? "text-destructive-foreground" : "text-warning-foreground",
            )}
          >
            <FlagIcon className="size-2.5" />
            {gt`Goal due ${{ date: formatShortDate(goal.dueAt) }}`}
          </span>
        ),
        urgency: action.rank <= 10 ? gt`Blocking` : gt`Normal`,
      }}
    />
  );
}
