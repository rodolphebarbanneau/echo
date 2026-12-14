import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  OrchestrationV2ThreadShell,
  ScheduledTask,
  scheduledTaskThreadMode,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { jsonUtf8ByteLength, truncateStringToUtf8Bytes } from "../mcp/mcpResponseBudget.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import type { InspectionContext, InspectionPage } from "./types.ts";

type ExecutionThread = Pick<
  OrchestrationV2ThreadShell,
  "runtimeMode" | "interactionMode" | "modelSelection" | "worktreePath"
>;

/** Shared with native schedule summaries. A bound task's stored launch fields are
 * only defaults. They must never be reported as effective when its thread is unavailable. */
export function scheduleExecution(
  task: Pick<
    ScheduledTask,
    | "threadId"
    | "threadMode"
    | "runtimeMode"
    | "interactionMode"
    | "modelSelection"
    | "workspaceStrategy"
  >,
  thread: ExecutionThread | null,
) {
  return {
    threadMode: scheduledTaskThreadMode(task),
    runtimeMode: thread?.runtimeMode ?? task.runtimeMode,
    interactionMode: thread?.interactionMode ?? task.interactionMode,
    modelSelection: thread?.modelSelection ?? task.modelSelection,
    workspaceStrategy: !thread
      ? task.workspaceStrategy
      : thread.worktreePath
        ? { type: "existing_worktree" as const, worktreePath: thread.worktreePath }
        : { type: "root" as const },
    settingsSource: thread
      ? ("thread" as const)
      : task.threadId
        ? ("unavailable" as const)
        : ("task" as const),
  };
}

// Native ScheduledTaskListResult skips forward-incompatible rows. An audit needs to
// distinguish an unreadable schedule from a project with no schedules.
const isInventory = Schema.is(
  Schema.Struct({ tasks: Schema.Array(Schema.Unknown), timeZone: Schema.optional(Schema.String) }),
);
const hasProject = Schema.is(Schema.Struct({ projectId: ScheduledTask.fields.projectId }));
const decodeTask = Schema.decodeUnknownOption(ScheduledTask);
const ITEM_BUDGET = 12_000;
const decodeThread = Schema.decodeUnknownOption(
  Schema.Struct(
    Struct.pick(OrchestrationV2ThreadShell.fields, [
      "id",
      "projectId",
      "deletedAt",
      "runtimeMode",
      "interactionMode",
      "modelSelection",
      "worktreePath",
    ]),
  ),
);

const safeText = (value: string) => truncateStringToUtf8Bytes(redactCredentials(value), 256);
const isTimestamp = (value: string | null) =>
  value === null ||
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(value);
const isSafeId = (id: string) => id.length <= 256 && id === redactCredentials(id);

function scheduleSummary(schedule: ScheduledTask["schedule"], timeZone: string | undefined) {
  switch (schedule.type) {
    case "interval": {
      // Older versions accepted shorter intervals. The scheduler clamps these on every run.
      const everyMs = Math.max(schedule.everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
      return {
        type: schedule.type,
        everyMs,
        ...(everyMs !== schedule.everyMs && { configuredEveryMs: schedule.everyMs }),
      };
    }
    case "once":
      return { type: schedule.type, runAt: schedule.runAt };
    case "fixed_time":
      return {
        type: schedule.type,
        timeOfDay: schedule.timeOfDay,
        weekdays: schedule.weekdays?.length
          ? [...new Set(schedule.weekdays)]
          : [0, 1, 2, 3, 4, 5, 6],
        timeZone: timeZone ? safeText(timeZone) : null,
        ...(!timeZone && { timeZoneStatus: "unverifiable" }),
      };
    case "webhook":
      // Endpoints are bearer capabilities. Filter values and key templates can
      // contain credentials or request data, even when signatures are disabled.
      return {
        type: schedule.type,
        signatureRequired: schedule.signature !== null,
        filterCount: schedule.filters?.length ?? 0,
        maxDeliveryAgeMinutes: schedule.maxDeliveryAgeMinutes ?? null,
        replayProtection: Boolean(schedule.dedupe?.replayKey),
        coalesceWindowSeconds: schedule.dedupe?.coalesceKey
          ? (schedule.dedupe.coalesceWindowSeconds ?? 120)
          : null,
      };
  }
}

function workspaceSummary(strategy: ScheduledTask["workspaceStrategy"]) {
  const branch = strategy.branch ? { branch: safeText(strategy.branch) } : {};
  switch (strategy.type) {
    case "root":
      return { type: strategy.type, ...branch };
    case "existing_worktree":
      return { type: strategy.type, worktreePath: safeText(strategy.worktreePath), ...branch };
    case "worktree":
      // Native launch can fall back to the project root for scratch or non-Git projects.
      return {
        type: strategy.type,
        baseRef: safeText(strategy.baseRef),
        ...branch,
        startFromOrigin: strategy.startFromOrigin,
        repositoryCount: strategy.repositories?.length,
        resolution: "at_launch",
      };
  }
}

function summarize(
  task: ScheduledTask,
  timeZone: string | undefined,
  thread: ExecutionThread | null,
) {
  const execution = scheduleExecution(task, thread);
  const { threadMode, settingsSource, modelSelection } = execution;
  return {
    id: task.id,
    title: safeText(task.title),
    enabled: task.enabled,
    blockedByPolicy: task.blockedByPolicy !== undefined,
    schedule: scheduleSummary(task.schedule, timeZone),
    gateScriptConfigured: task.gateScript !== undefined,
    nextRunAt: task.nextRunAt,
    lastRunAt: task.lastRunAt,
    lastRunStatus: task.lastRunStatus,
    runCount: task.runCount,
    threadMode,
    reportDestination: task.threadId
      ? { type: "bound_thread", threadId: task.threadId }
      : { type: threadMode === "new_thread" ? "new_thread_each_run" : "thread_on_first_run" },
    settingsSource,
    effectiveSettings:
      settingsSource === "unavailable"
        ? { status: "unverifiable", reason: "The destination thread could not be verified." }
        : {
            status: "available",
            runtimeMode: execution.runtimeMode,
            interactionMode: execution.interactionMode,
            modelSelection: {
              instanceId: safeText(modelSelection.instanceId),
              model: safeText(modelSelection.model),
              optionsWithheld: modelSelection.options !== undefined,
            },
            workspaceStrategy: workspaceSummary(execution.workspaceStrategy),
          },
  };
}

function unverifiable(reason: string): InspectionPage {
  return { status: "unverifiable", reason, items: [] };
}

function pageStart(ctx: InspectionContext, fingerprint: string, count: number) {
  if (!ctx.cursor) return 0;
  const start = Number(ctx.cursor.split(".")[0]);
  return Number.isSafeInteger(start) &&
    start > 0 &&
    start < count &&
    ctx.cursor === `${start}.${fingerprint}`
    ? start
    : null;
}

export async function inspectScheduledTasks(ctx: InspectionContext): Promise<InspectionPage> {
  const inventory = await ctx.rpc<unknown>(
    WS_METHODS.scheduledTasksSubscribe,
    {},
    { stream: true, firstChunkOnly: true },
  );
  if (!isInventory(inventory)) return unverifiable("The scheduler did not return a task list.");

  const visible = new Map<string, ScheduledTask>();
  let restricted = false;
  let unreadable = false;
  for (const row of inventory.tasks) {
    if (!hasProject(row)) {
      unreadable = true;
      continue;
    }
    if (row.projectId !== ctx.projectId) continue;
    const task = Option.getOrNull(decodeTask(row));
    if (
      !task ||
      !isTimestamp(task.nextRunAt) ||
      !isTimestamp(task.lastRunAt) ||
      !isSafeId(task.id) ||
      (task.threadId && !isSafeId(task.threadId))
    ) {
      unreadable = true;
      continue;
    }
    if (task.threadId ? !ctx.canReadThread(task.threadId) : ctx.shared) {
      restricted = true;
      continue;
    }
    if (visible.has(task.id)) return unverifiable("The scheduler returned duplicate task IDs.");
    visible.set(task.id, task);
  }

  // Bind the cursor to visible associations. Never include a private task ID or
  // count, and never advance by an offset into a different inventory.
  const ids = [...visible.keys()].sort();
  const fingerprint = sha256Hex(
    JSON.stringify([
      ctx.spaceId,
      ctx.environmentId,
      ctx.projectId,
      ids.map((id) => [id, visible.get(id)?.threadId, visible.get(id)?.updatedAt]),
    ]),
  );
  const start = pageStart(ctx, fingerprint, ids.length);
  if (start === null)
    return unverifiable("The scheduled task list changed. Restart the inspection.");

  const items = [];
  const checked = new Map<string, ExecutionThread | null>();
  let bytes = 0;
  for (const id of ids.slice(start, start + ctx.limit)) {
    const task = visible.get(id)!;
    if (task.threadId && !checked.has(task.threadId)) {
      const thread = Option.getOrNull(decodeThread(await ctx.readThread(task.threadId)));
      if (thread && (thread.id !== task.threadId || thread.projectId !== task.projectId)) {
        return unverifiable("The destination thread no longer matches the scheduled task.");
      }
      checked.set(task.threadId, thread?.deletedAt === null ? thread : null);
    }
    const thread = task.threadId ? (checked.get(task.threadId) ?? null) : null;
    const item = summarize(task, inventory.timeZone, thread);
    const size = jsonUtf8ByteLength(item) + 1;
    if (bytes + size > ITEM_BUDGET) break;
    bytes += size;
    items.push(item);
  }
  if ([...checked.keys()].some((id) => !ctx.canReadThread(id))) {
    return {
      status: "inaccessible",
      reason: "Thread access changed during inspection.",
      items: [],
    };
  }
  if (items.length === 0) {
    if (unreadable || ids.length) return unverifiable("Scheduled task data could not be verified.");
    if (restricted)
      return {
        status: "inaccessible",
        reason: "Scheduled tasks are outside this Space's access.",
        items: [],
      };
    return { status: "absent", items: [] };
  }
  const next = start + items.length;
  return {
    status: "available",
    items,
    ...(next < ids.length && { nextCursor: `${next}.${fingerprint}` }),
    ...((restricted || unreadable) && {
      reason: "Partial inventory. Only scheduled tasks verified for this Space are shown.",
    }),
  };
}
