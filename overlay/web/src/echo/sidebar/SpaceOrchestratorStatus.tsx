import { msg } from "gt-react";
import { PauseCircleIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { ThreadId } from "@echo/contracts";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import { useEcho } from "../EchoProvider";
import {
  PendingSyncLabel,
  TopStatusIcon,
  WorkingDuration,
  cn,
  resolveThreadLastVisitedAt,
  scopeThreadRef,
  scopedThreadKey,
  threadEnvironment,
  useAtomValue,
  useGT,
  useMessages,
  useQuietThreadShell,
  useUiStateStore,
} from "../t3";
import { spaceStatus, type SpaceStatus } from "./spaceStatus";

type RenderFields = (status: ReactNode, updatedAt?: string) => ReactNode;

/** Reading the sidebar must never start a conversation or open a detail subscription. */
export function OrchestratorMetadata({
  threadId,
  layout,
  includeThreadAge = false,
  automationPaused = false,
  children,
}: {
  readonly threadId: ThreadId | null;
  readonly layout: SidebarRowLayout;
  readonly includeThreadAge?: boolean;
  readonly automationPaused?: boolean;
  readonly children: RenderFields;
}) {
  const { activeHostEnvironmentId } = useEcho();
  const showStatus = !layout.hidden.some(({ id }) => id === "status");
  const showAge = includeThreadAge && !layout.hidden.some(({ id }) => id === "age");
  const thread = useQuietThreadShell(
    activeHostEnvironmentId && threadId && (showStatus || showAge)
      ? scopeThreadRef(activeHostEnvironmentId, threadId)
      : null,
  );
  if (!thread || thread.archivedAt || thread.deletedAt) {
    return children(
      automationPaused && showStatus ? <SpaceOrchestratorStatus status="paused" /> : null,
    );
  }
  const activity = showAge ? (resolveThreadActivityTimestamp(thread) ?? undefined) : undefined;
  if (!showStatus) return children(null, activity);
  return (
    <ThreadStatus thread={thread} automationPaused={automationPaused}>
      {(status) => children(status, activity)}
    </ThreadStatus>
  );
}

/** Use the same read watermark and pending sync flag as a native thread row. */
function ThreadStatus({
  thread,
  automationPaused,
  children,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly automationPaused: boolean;
  readonly children: (status: ReactNode) => ReactNode;
}) {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const lastVisitedAt = useUiStateStore((state) =>
    resolveThreadLastVisitedAt(thread.lastVisitedAt, state.threadLastVisitedAtById[key]),
  );
  const pendingSync = useAtomValue(threadEnvironment.pendingSyncAtom(thread.environmentId), (ids) =>
    ids.has(thread.id),
  );
  const status = spaceStatus({ ...thread, lastVisitedAt }, pendingSync);
  const effectiveStatus =
    automationPaused && (status === null || status === "done") ? "paused" : status;
  return children(
    effectiveStatus && <SpaceOrchestratorStatus status={effectiveStatus} thread={thread} />,
  );
}

// Match SidebarThreadRow's local status labels and tones. The icons, elapsed
// clock and sync indicator come directly from the native thread row.
const presentation = {
  preparing: ["working", msg("Setting up"), "text-info-foreground"],
  working: ["working", msg({ context: "thread status" })`Working`, "text-info-foreground"],
  goal: [
    "working",
    msg({ context: "thread status: working on a goal" })`Goal`,
    "text-info-foreground",
  ],
  waiting: ["waiting", msg({ context: "thread status" })`Waiting`, "text-muted-foreground"],
  approval: [
    "approval",
    msg({ context: "thread status: needs approval" })`Approval`,
    "text-warning-foreground",
  ],
  input: [
    "input",
    msg({ context: "thread status: needs user input" })`Input`,
    "text-indigo-600 dark:text-indigo-300",
  ],
  request: [
    "request",
    msg({ context: "thread status: guest request" })`Request`,
    "text-guest-foreground",
  ],
  limited: [
    "failed",
    msg({ context: "thread status: usage limited" })`Limited`,
    "text-warning-foreground",
  ],
  failed: ["failed", msg({ context: "thread status" })`Failed`, "text-error-foreground"],
  done: ["done", msg({ context: "thread status" })`Done`, "text-success-foreground"],
  connecting: ["connection", msg("Connecting"), "text-muted-foreground"],
  reconnecting: ["connection", msg("Reconnecting"), "text-muted-foreground"],
  offline: ["connection", msg("Offline"), "text-muted-foreground"],
} as const;

export function SpaceOrchestratorStatus({
  status,
  thread,
}: {
  readonly status: SpaceStatus | "paused";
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
  if (status === "paused") {
    const label = gt`Paused`;
    return (
      <span
        data-orchestrator-status="paused"
        title={gt`Automation paused`}
        className="inline-flex min-w-0 items-center gap-1 font-medium text-warning-foreground"
      >
        <PauseCircleIcon aria-hidden className="size-3.5 shrink-0" />
        <span data-card-label className="truncate">
          {label}
        </span>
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
