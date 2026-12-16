import {
  resolveSidebarRowLines,
  type SidebarRowItemId,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { deriveProviderInputAsk, type Action, type Goal } from "@echo/contracts";
import { type ReactNode, type ComponentProps } from "react";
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
  PauseCircleIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  TargetIcon,
} from "lucide-react";
import { GoalMeter, formatShortDate, isPastDue, shortAge } from "../components/EchoBrand";
import { SpaceIcon } from "../components/SpaceIcon";
import { cn, useGT, useNowMinute } from "../t3";
import { LINES } from "./layout";
import type { Progress, SpaceSummary } from "./summary";

const HIDE_DURING_DRAG =
  "group-data-[echo-dragging]/outline:invisible group-data-[echo-carried]/outline:invisible";
const SWAP_FOR_SNOOZE =
  "not-any-pointer-coarse:group-any-hover/row:opacity-0 not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/row:opacity-0 not-any-pointer-coarse:group-has-data-popup-open/row:opacity-0";

export const ACTION_CARD =
  "rounded-lg border border-sidebar-border bg-sidebar-control-surface transition-colors hover:bg-sidebar-row-hover has-aria-[current=page]:border-transparent has-aria-[current=page]:bg-sidebar-row-selected group-data-[echo-dragging]/outline:border-transparent";
export const ROW =
  "block w-full min-w-0 cursor-pointer overflow-hidden rounded-md px-2.5 py-1.5 text-left text-sidebar-foreground select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none";
export const ACTIVE_ROW =
  "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2";
export const IDLE_ROW = "bg-transparent hover:bg-sidebar-row-hover";

// Grouping changes the outer indentation and controls, never the chosen item
// positions. Use the same line folding as the thread preview and the live rows.
function SidebarFields({
  layout,
  values,
  snooze = false,
  qualifier,
}: {
  readonly layout: SidebarRowLayout;
  readonly values: Partial<Record<SidebarRowItemId, ReactNode>>;
  readonly snooze?: boolean;
  readonly qualifier?: string | null;
}) {
  const titleLine =
    LINES.find((line) => layout[line].some((item) => item.id === "title")) ?? "middle";
  const lines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: layout.keepLines,
    hasContent: (item) => Boolean(values[item.id]),
  });
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-xs leading-4 text-sidebar-muted-foreground">
      {qualifier && <span className="truncate">{qualifier}</span>}
      {LINES.map((line) => {
        const tokens = lines[line];
        if (!tokens) return null;
        const shown = tokens.filter(({ id }) => id === "spacer" || values[id]);
        const topSlot = line === "top" && snooze;
        const swap = topSlot && shown.at(-1)?.id === "age";
        return (
          <span
            data-echo-card-line={line}
            key={line}
            className={cn(
              "flex min-h-4 min-w-0 items-center gap-1.5 overflow-hidden",
              (topSlot || line === titleLine) && "min-h-5",
              topSlot && (swap ? "any-pointer-coarse:pe-6" : "pe-6"),
            )}
          >
            {shown.map(({ id, form, key }) => {
              if (id === "spacer") return <span aria-hidden key={key} className="min-w-0 flex-1" />;
              const value = values[id];
              if (id === "title") {
                return (
                  <span
                    key={key}
                    className={cn(
                      "min-w-10 basis-0 grow-[100] text-sm leading-5 font-medium text-sidebar-foreground",
                      shown.some((token) => token.id === "spacer") && "max-w-max",
                      form === "wrap" ? "line-clamp-2 wrap-anywhere" : "truncate",
                      form === "wrap" && layout.keepLines.length > 0 && "min-h-10",
                    )}
                  >
                    {value}
                  </span>
                );
              }
              const compact = form === "compact";
              const flexible =
                !compact &&
                (form === "wide" ||
                  id === "goals" ||
                  id === "checks" ||
                  id === "projects" ||
                  id === "urgency");
              return (
                <span
                  key={key}
                  className={cn(
                    "inline-flex min-w-0 items-center overflow-hidden whitespace-nowrap",
                    flexible && "max-w-max basis-0 grow-[100]",
                    compact && "[&_[data-card-label]]:sr-only",
                    (compact || id === "icon" || id === "pending") && "shrink-0",
                    id === "age" && "min-w-5 justify-end text-2xs tabular-nums",
                    id === "age" && HIDE_DURING_DRAG,
                    id === "age" && swap && SWAP_FOR_SNOOZE,
                  )}
                >
                  {value}
                </span>
              );
            })}
          </span>
        );
      })}
    </span>
  );
}

function CardFieldLabel({
  icon,
  text,
  className,
}: {
  readonly icon: ReactNode;
  readonly text: string;
  readonly className?: string;
}) {
  return (
    <span title={text} className={cn("inline-flex min-w-0 items-center gap-1", className)}>
      {icon}
      <span data-card-label className="truncate">
        {text}
      </span>
    </span>
  );
}

function ProgressFields({ counts }: { readonly counts: Progress }) {
  const gt = useGT();
  const { met, total } = counts;
  const label = gt`${{ met }} of ${{ total }} checks met`;
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 text-2xs tabular-nums"
      title={label}
      aria-label={label}
    >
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
    <span className="flex items-center gap-0.75" role="img" aria-label={label} title={label}>
      {tiles.slice(0, 8).map(({ tone, id }) => (
        <span key={id} className={cn("size-2 rounded-xs", ACTIVITY_COLOR[tone])} />
      ))}
    </span>
  );
}

type Identity = ComponentProps<typeof SpaceIcon>["space"];

export function SidebarAge({ timestamp }: { readonly timestamp: string }) {
  const minute = useNowMinute();
  return <time dateTime={timestamp}>{shortAge(timestamp, Date.parse(`${minute}:00.000Z`))}</time>;
}

function runningThreads(working: number, label: string) {
  return (
    working > 0 && (
      <span
        className="inline-flex items-center gap-1 text-2xs text-info-foreground tabular-nums"
        aria-label={label}
      >
        <LoaderCircleIcon className="size-3 motion-safe:animate-spin" />
        {working}
      </span>
    )
  );
}

export function OrchestratorFields({
  layout,
  space,
  status,
  pending,
  goals,
  working,
  updatedAt,
  now,
  hasAccessory = false,
}: {
  readonly layout: SidebarRowLayout;
  readonly space: Identity | null;
  readonly status: ReactNode;
  readonly pending: number;
  readonly goals: number;
  readonly working: number;
  readonly updatedAt?: string | undefined;
  readonly now?: number;
  readonly hasAccessory?: boolean;
}) {
  const gt = useGT();
  return (
    <SidebarFields
      snooze={hasAccessory}
      layout={layout}
      values={{
        icon: <BrainIcon className="size-4 text-sidebar-foreground" />,
        title: gt`Orchestrator`,
        status,
        pending: pending > 0 && <PendingBadge count={pending} />,
        space: (
          <CardFieldLabel
            text={space?.name ?? gt`Root`}
            icon={
              space ? (
                <SpaceIcon space={space} size={16} />
              ) : (
                <FolderRootIcon className="size-3.5 shrink-0" />
              )
            }
          />
        ),
        goals: (
          <span className="truncate">
            {goals === 0
              ? gt`No active goals`
              : goals === 1
                ? gt`1 active goal`
                : gt`${{ goals }} active goals`}
          </span>
        ),
        working: runningThreads(working, gt`Working threads: ${{ working }}`),
        age:
          updatedAt &&
          (now === undefined ? <SidebarAge timestamp={updatedAt} /> : shortAge(updatedAt, now)),
      }}
    />
  );
}

export function SpaceFields({
  layout,
  summary,
  previewImage,
  orchestratorStatus,
}: {
  readonly layout: SidebarRowLayout;
  readonly previewImage?: string | undefined;
  readonly orchestratorStatus?: ReactNode;
  readonly summary: Omit<SpaceSummary, "space"> & {
    readonly space: Identity & { pinned: boolean };
  };
}) {
  const gt = useGT();
  const { space, working, latest, projects, goals, activity } = summary;
  const goalLabel =
    goals === 1 ? (summary.leadGoal ?? gt`1 active goal`) : gt`${{ goals }} active goals`;
  return (
    <SidebarFields
      layout={layout}
      values={{
        icon: previewImage ? (
          <img
            src={previewImage}
            alt=""
            draggable={false}
            className="size-4 rounded-sm object-contain"
          />
        ) : (
          <SpaceIcon space={space} size={16} />
        ),
        title: (
          <>
            {space.pinned && <PinIcon aria-label={gt`Pinned`} className="me-1 inline size-3" />}
            {space.name}
          </>
        ),
        status: orchestratorStatus && (
          <>
            <span className="sr-only">{gt`Orchestrator`} </span>
            {orchestratorStatus}
          </>
        ),
        pending: summary.pending > 0 && <PendingBadge count={summary.pending} />,
        goals: goals > 0 && (
          <span className="truncate" title={goalLabel}>
            {goalLabel}
          </span>
        ),
        progress: goals === 1 && summary.total > 0 && <ProgressFields counts={summary} />,
        working: runningThreads(working, gt`Working threads: ${{ working }}`),
        activity: Object.values(activity).some(Boolean) && <ActivitySquares counts={activity} />,
        projects: (
          <span className="truncate" title={projects.join(", ")}>
            <SpaceCounts projects={projects.length} goals={summary.openGoals} />
          </span>
        ),
        age: <SidebarAge timestamp={latest} />,
      }}
    />
  );
}

export function GoalFields({
  layout,
  automationPaused = false,
  goal,
  progress,
  qualifier = null,
}: {
  readonly layout: SidebarRowLayout;
  readonly qualifier?: string | null;
  readonly automationPaused?: boolean;
  readonly goal: Pick<Goal, "title" | "closeMode" | "status" | "loopEnabled">;
  readonly progress: Progress;
}) {
  const gt = useGT();
  const { total } = progress;
  const type = goal.loopEnabled
    ? goal.status === "active"
      ? automationPaused
        ? gt`Automation paused`
        : gt`Loop`
      : gt`Loop saved`
    : goal.closeMode === "standing"
      ? gt`Standing goal`
      : goal.closeMode === "manual"
        ? gt`Manual goal`
        : gt`All checks`;
  const [Status, label] =
    goal.status === "achieved"
      ? ([CheckCircle2Icon, gt`Achieved`] as const)
      : goal.status === "paused"
        ? ([PauseCircleIcon, gt`Paused`] as const)
        : ([CircleDashedIcon, gt`Active`] as const);

  // The default layout has no separate Status field. Keep a paused goal
  // recognizable in its original row, even in a title-only custom layout.
  const inlineStatus = goal.status !== "active" && layout.hidden.some(({ id }) => id === "status");
  const markTitle = inlineStatus && layout.hidden.some(({ id }) => id === "type");
  return (
    <SidebarFields
      layout={layout}
      qualifier={qualifier}
      values={{
        title: (
          <>
            {markTitle && (
              <Status
                aria-label={label}
                className="me-1 inline size-3.5 text-sidebar-muted-foreground"
              />
            )}
            {goal.title}
          </>
        ),
        progress: goal.closeMode !== "standing" && total > 0 && (
          <ProgressFields counts={progress} />
        ),
        pending: progress.pending > 0 && <PendingBadge count={progress.pending} />,
        checks: <span className="truncate">{gt`Checks: ${{ total }}`}</span>,
        type: (
          <CardFieldLabel
            text={inlineStatus ? `${label} · ${type}` : type}
            icon={
              inlineStatus ? (
                <Status className="size-3.5 shrink-0" />
              ) : goal.loopEnabled && goal.status === "active" && !automationPaused ? (
                <RefreshCwIcon className="size-3 shrink-0 text-info-foreground" />
              ) : (
                <TargetIcon className="size-3 shrink-0" />
              )
            }
          />
        ),
        status: <CardFieldLabel icon={<Status className="size-3.5 shrink-0" />} text={label} />,
      }}
    />
  );
}

export function actionQueueTitle(
  action: Pick<Action, "ask"> &
    Partial<Pick<Action, "source" | "kind" | "dedupeKey" | "steps" | "threadId">>,
  subject?: string | null,
) {
  if (action.dedupeKey?.startsWith("report-question:group:") && action.steps?.[0]) {
    return action.steps[0].question;
  }
  if (action.source && action.kind && action.steps) {
    return deriveProviderInputAsk(
      {
        source: action.source,
        kind: action.kind,
        ask: action.ask,
        steps: action.steps,
        threadId: action.threadId,
      },
      { subject },
    );
  }
  return action.ask;
}

export function ActionFields({
  layout,
  action,
  space,
  scoped = false,
  goal,
  thread,
  age,
}: {
  readonly layout: SidebarRowLayout;
  readonly action: Pick<Action, "ask" | "kind" | "rank"> &
    Partial<Pick<Action, "source" | "dedupeKey" | "steps" | "threadId">>;
  readonly space: Identity | null | undefined;
  readonly scoped?: boolean;
  readonly goal?: Pick<Goal, "title" | "dueAt"> | null;
  readonly thread: string | undefined;
  readonly age: ReactNode;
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
      layout={layout}
      values={{
        type: (
          <CardFieldLabel
            icon={<Icon className="size-3 shrink-0" />}
            text={kind}
            className={cn("text-2xs font-medium", color)}
          />
        ),
        title: actionQueueTitle(action, thread),
        space: (
          <CardFieldLabel
            text={showGoal ? showGoal.title : (space?.name ?? gt`Root`)}
            icon={
              showGoal ? (
                <TargetIcon className="size-3.5 shrink-0" />
              ) : space ? (
                <SpaceIcon space={space} size={16} />
              ) : (
                <FolderRootIcon className="size-3.5 shrink-0" />
              )
            }
          />
        ),
        thread: <CardFieldLabel icon={<SourceIcon className="size-3 shrink-0" />} text={source} />,
        age,
        due: goal?.dueAt && (
          <CardFieldLabel
            className={cn(
              "text-2xs",
              isPastDue(goal.dueAt) ? "text-destructive-foreground" : "text-warning-foreground",
            )}
            icon={<FlagIcon className="size-2.5 shrink-0" />}
            text={gt`Goal due ${{ date: formatShortDate(goal.dueAt) }}`}
          />
        ),
        urgency: <span className="truncate">{action.rank <= 10 ? gt`Blocking` : gt`Normal`}</span>,
      }}
    />
  );
}
