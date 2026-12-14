import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import {
  PendingSyncLabel,
  TopStatusIcon,
  WorkingDuration,
  cn,
  resolveThreadLastVisitedAt,
  scopeThreadRef,
  scopedThreadKey,
  t3Msg,
  threadEnvironment,
  useAtomValue,
  useGT,
  useMessages,
  useUiStateStore,
} from "../t3";
import { SpaceFields } from "./SidebarFields";
import { spaceStatus, type SpaceStatus } from "./spaceStatus";
import type { SpaceSummary } from "./summary";

/** Use the same read watermark and pending sync flag as a native thread row. */
export function SpaceFieldsWithOrchestrator({
  thread,
  summary,
  layout,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly summary: SpaceSummary;
  readonly layout: SidebarRowLayout;
}) {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const lastVisitedAt = useUiStateStore((state) =>
    resolveThreadLastVisitedAt(thread.lastVisitedAt, state.threadLastVisitedAtById[key]),
  );
  const pendingSync = useAtomValue(threadEnvironment.pendingSyncAtom(thread.environmentId), (ids) =>
    ids.has(thread.id),
  );
  const status = spaceStatus({ ...thread, lastVisitedAt }, pendingSync);
  return (
    <SpaceFields
      layout={layout}
      summary={summary}
      orchestratorStatus={status && <SpaceOrchestratorStatus status={status} thread={thread} />}
    />
  );
}

// Match SidebarThreadRow's local status labels and tones. The icons, elapsed
// clock and sync indicator come directly from the native thread row.
const presentation = {
  preparing: ["working", t3Msg("Setting up"), "text-info-foreground"],
  working: ["working", t3Msg({ context: "thread status" })`Working`, "text-info-foreground"],
  goal: [
    "working",
    t3Msg({ context: "thread status: working on a goal" })`Goal`,
    "text-info-foreground",
  ],
  waiting: ["waiting", t3Msg({ context: "thread status" })`Waiting`, "text-muted-foreground"],
  approval: [
    "approval",
    t3Msg({ context: "thread status: needs approval" })`Approval`,
    "text-warning-foreground",
  ],
  input: [
    "input",
    t3Msg({ context: "thread status: needs user input" })`Input`,
    "text-indigo-600 dark:text-indigo-300",
  ],
  request: [
    "request",
    t3Msg({ context: "thread status: guest request" })`Request`,
    "text-guest-foreground",
  ],
  limited: [
    "failed",
    t3Msg({ context: "thread status: usage limited" })`Limited`,
    "text-warning-foreground",
  ],
  failed: ["failed", t3Msg({ context: "thread status" })`Failed`, "text-error-foreground"],
  done: ["done", t3Msg({ context: "thread status" })`Done`, "text-success-foreground"],
  connecting: ["connection", t3Msg("Connecting"), "text-muted-foreground"],
  reconnecting: ["connection", t3Msg("Reconnecting"), "text-muted-foreground"],
  offline: ["connection", t3Msg("Offline"), "text-muted-foreground"],
} as const;

export function SpaceOrchestratorStatus({
  status,
  thread,
}: {
  readonly status: SpaceStatus;
  readonly thread?: EnvironmentThreadShell;
}) {
  const gt = useGT();
  const m = useMessages();
  if (status === "pending") {
    return (
      <span data-orchestrator-status={status}>
        <PendingSyncLabel />
      </span>
    );
  }
  const [icon, message, tone] = presentation[status];
  const label = m(message);
  const startedAt =
    thread && icon === "working"
      ? resolveThreadWorkingStartedAt(thread)
      : icon === "waiting"
        ? thread?.latestRun?.completedAt
        : null;
  return (
    <span
      data-orchestrator-status={status}
      title={gt`Orchestrator · ${{ label }}`}
      className={cn("inline-flex min-w-0 items-center gap-1 font-medium tabular-nums", tone)}
    >
      <TopStatusIcon icon={icon} className="size-4" />
      <span className="sr-only">{gt`Orchestrator`} </span>
      <span data-card-label className="truncate">
        {label}
        {thread && startedAt && (
          <span aria-hidden className="ms-1">
            <WorkingDuration environmentId={thread.environmentId} startedAt={startedAt} />
          </span>
        )}
      </span>
    </span>
  );
}
