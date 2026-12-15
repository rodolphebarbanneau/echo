/**
 * Pure helpers for T3 thread run queues, held-queue awareness, and safe Stop-all cleanup.
 *
 * In upstream T3 (`Orchestrator.ts`), `thread.stop` sets `queueHeld: true` on queued runs
 * instead of cancelling them. Held queued runs are paused (not active), and leaving Echo's
 * own queued runs held can either revive them when a user chats/resumes or cause subsequent
 * server-dispatched Echo messages to inherit the hold behind an active turn.
 */

export interface ThreadQueueRun {
  readonly id?: unknown;
  readonly threadId?: unknown;
  readonly status?: unknown;
  readonly queueHeld?: unknown;
  readonly userMessageId?: unknown;
  readonly ordinal?: unknown;
  readonly queuePosition?: unknown;
  readonly restartContinuationOfRunId?: unknown;
  readonly usageLimitContinuationOfRunId?: unknown;
  readonly manualContinuationOfRunId?: unknown;
  readonly delegatedTaskId?: unknown;
}

export interface ThreadQueueMessage {
  readonly id?: unknown;
  readonly threadId?: unknown;
  readonly role?: unknown;
  readonly creationSource?: unknown;
  readonly scheduledTaskId?: unknown;
  readonly delegatedCompletion?: unknown;
  readonly idleCompaction?: unknown;
  readonly senderThreadId?: unknown;
  readonly linkedSender?: unknown;
}

const ECHO_QUEUED_MESSAGE_PREFIXES = ["msg_echo:", "msg_echo_", "msg_cmd_echo_worker_"] as const;

const ACTIVE_SUBAGENT_OR_ITEM_STATUSES = new Set(["pending", "running", "waiting"]);
const BACKGROUND_TURN_ITEM_TYPES = new Set(["command_execution", "dynamic_tool", "subagent"]);

const TRANSPORT_OR_AUTH_TAGS = new Set([
  "EnvironmentAuthorizationError",
  "AuthError",
  "AutomationPausedError",
]);

const SCHEMA_ERROR_TAGS = new Set(["ParseError", "SchemaError"]);

const TRANSPORT_OR_AUTH_RE =
  /\b(?:timed out|connection error|closed prematurely|ownership changed|connection or assignment changed|automation is paused|unauthorized|forbidden|permission|scope|returned 401|returned 403|returned 5\d\d)\b/iu;

const UNSUPPORTED_THREAD_STOP_RE =
  /(?:\b(?:unknown|unsupported|unrecognized|invalid)\b[\s\S]{0,60}\bthread\.stop\b|\bthread\.stop\b[\s\S]{0,60}\b(?:unknown|unsupported|unrecognized|not supported|invalid)\b|expected[\s\S]{0,400}\b(?:got|actual)\s+"thread\.stop")/iu;

const UNKNOWN_COMMAND_TYPE_RE =
  /\b(?:unknown|unsupported|unrecognized)\s+(?:orchestration\s+(?:v2\s+)?)?command(?:\s+type)?\b/iu;

const EXPECTED_COMMAND_TYPE_UNION_RE =
  /\bExpected\s+(?:\{\s*readonly\s+"?type"?\s*:\s*"[a-z0-9._-]+"|"[a-z0-9._-]+")/u;

export function isLiveRunStatus(status: unknown): boolean {
  return (
    status === "preparing" || status === "starting" || status === "running" || status === "waiting"
  );
}

export function isTerminalRunStatus(status: unknown): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "cancelled" ||
    status === "failed" ||
    status === "rolled_back"
  );
}

/**
 * Returns true if the thread has a live run or an unheld queued run.
 * Held queued runs (`status === "queued" && queueHeld === true`) are paused by T3 and must
 * not force new Echo sends into `queue_after_active` when the thread is otherwise idle.
 */
export function hasActiveThreadRun(
  runs: ReadonlyArray<ThreadQueueRun | null | undefined>,
): boolean {
  return runs.some(
    (run) =>
      run != null &&
      (isLiveRunStatus(run.status) || (run.status === "queued" && run.queueHeld !== true)),
  );
}

export function isEchoQueuedMessageId(messageId: unknown): messageId is string {
  return (
    typeof messageId === "string" &&
    messageId.length <= 256 &&
    ECHO_QUEUED_MESSAGE_PREFIXES.some((prefix) => messageId.startsWith(prefix))
  );
}

function isVerifiedEchoQueuedMessage(
  threadId: string,
  message: ThreadQueueMessage | undefined,
): boolean {
  if (!message) return false;
  if (message.threadId != null && message.threadId !== threadId) return false;
  if (message.role != null && message.role !== "user") return false;
  if (message.creationSource !== "server") return false;
  if (
    message.scheduledTaskId != null ||
    message.delegatedCompletion != null ||
    message.idleCompaction != null ||
    message.senderThreadId != null ||
    message.linkedSender != null
  ) {
    return false;
  }
  return true;
}

/**
 * Returns true when an Echo-prefixed queued run is present on `threadId` but its user
 * message is absent from `messages` (used to decide whether a remote bounded snapshot
 * needs to upgrade to a full projection before selecting Echo runs to cancel).
 */
export function hasUnresolvedEchoQueuedMessage(
  threadId: string,
  runs: ReadonlyArray<ThreadQueueRun | null | undefined>,
  messages: ReadonlyArray<ThreadQueueMessage | null | undefined>,
): boolean {
  const messageIds = new Set<string>();
  for (const message of messages) {
    if (
      message &&
      typeof message.id === "string" &&
      message.id.length > 0 &&
      (message.threadId == null || message.threadId === threadId)
    ) {
      messageIds.add(message.id);
    }
  }
  return runs.some(
    (run) =>
      run != null &&
      run.status === "queued" &&
      (run.threadId == null || run.threadId === threadId) &&
      isEchoQueuedMessageId(run.userMessageId) &&
      !messageIds.has(run.userMessageId),
  );
}

/**
 * Selects queued runs belonging strictly to Echo-dispatched server work on `threadId`.
 * Preserves manual user drafts (`creationSource: "web" | "mobile"`), T3 scheduled tasks,
 * native delegated completions, continuations, MCP/CLI messages, and unrelated threads.
 * Returns run IDs in deterministic queue/ordinal order.
 */
export function selectQueuedEchoRunsToCancel(
  threadId: string,
  runs: ReadonlyArray<ThreadQueueRun | null | undefined>,
  messages: ReadonlyArray<ThreadQueueMessage | null | undefined>,
): ReadonlyArray<string> {
  const messageById = new Map<string, ThreadQueueMessage>();
  for (const message of messages) {
    if (!message || typeof message.id !== "string" || !message.id) continue;
    if (message.threadId != null && message.threadId !== threadId) continue;
    if (!messageById.has(message.id)) messageById.set(message.id, message);
  }

  const matched: Array<{ readonly id: string; readonly order: number; readonly ordinal: number }> =
    [];
  const seen = new Set<string>();
  for (const run of runs) {
    if (!run || run.status !== "queued") continue;
    if (run.threadId != null && run.threadId !== threadId) continue;
    if (typeof run.id !== "string" || !run.id || seen.has(run.id)) continue;
    if (
      run.restartContinuationOfRunId != null ||
      run.usageLimitContinuationOfRunId != null ||
      run.manualContinuationOfRunId != null ||
      run.delegatedTaskId != null
    ) {
      continue;
    }
    if (!isEchoQueuedMessageId(run.userMessageId)) continue;
    if (!isVerifiedEchoQueuedMessage(threadId, messageById.get(run.userMessageId))) continue;
    seen.add(run.id);
    const ordinal =
      typeof run.ordinal === "number" && Number.isFinite(run.ordinal) ? run.ordinal : 0;
    const order =
      typeof run.queuePosition === "number" && Number.isFinite(run.queuePosition)
        ? run.queuePosition
        : ordinal;
    matched.push({ id: run.id, order, ordinal });
  }

  matched.sort((a, b) => a.order - b.order || a.ordinal - b.ordinal || a.id.localeCompare(b.id));
  return matched.map((entry) => entry.id);
}

interface InspectedError {
  readonly tags: Set<string>;
  readonly texts: Array<string>;
}

function inspectError(error: unknown): InspectedError {
  const tags = new Set<string>();
  const texts: Array<string> = [];
  const seen = new Set<object>();

  const walk = (value: unknown, depth: number) => {
    if (depth > 8 || value == null) return;
    if (typeof value === "string") {
      if (value.trim().length > 0) texts.push(value);
      return;
    }
    if (typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1);
      return;
    }
    if (value instanceof Error) {
      if (value.name) tags.add(value.name);
      if (value.message) texts.push(value.message);
      if ("cause" in value) walk(value.cause, depth + 1);
    }
    const record = value as Record<string, unknown>;
    if (typeof record._tag === "string" && record._tag.length > 0) tags.add(record._tag);
    for (const key of ["message", "detail", "reason"] as const) {
      if (typeof record[key] === "string" && record[key].length > 0) {
        texts.push(record[key]);
      }
    }
    for (const key of ["cause", "error", "failure", "defect", "issue", "issues"] as const) {
      if (record[key] !== undefined) walk(record[key], depth + 1);
    }
  };

  walk(error, 0);
  return { tags, texts };
}

export function isTransportOrAuthStopError(error: unknown): boolean {
  const { tags, texts } = inspectError(error);
  for (const tag of tags) {
    if (TRANSPORT_OR_AUTH_TAGS.has(tag)) return true;
  }
  return texts.some((text) => TRANSPORT_OR_AUTH_RE.test(text));
}

/**
 * Narrowly identifies errors indicating an older remote T3 server does not support the
 * `thread.stop` command type (e.g. Effect Schema union decode rejection or unknown command).
 * Never matches transport, timeout, authorization, pause, or ownership errors.
 */
export function isUnsupportedThreadStopError(error: unknown): boolean {
  const { tags, texts } = inspectError(error);
  for (const tag of tags) {
    if (TRANSPORT_OR_AUTH_TAGS.has(tag)) return false;
  }
  if (texts.some((text) => TRANSPORT_OR_AUTH_RE.test(text))) return false;

  const hasSchemaTag = [...tags].some((tag) => SCHEMA_ERROR_TAGS.has(tag));
  const expectsThreadStopLiteral = texts.some(
    (text) => text.includes('"type": "thread.stop"') || text.includes('type: "thread.stop"'),
  );
  if (hasSchemaTag && !expectsThreadStopLiteral) return true;

  for (const text of texts) {
    if (UNSUPPORTED_THREAD_STOP_RE.test(text) || UNKNOWN_COMMAND_TYPE_RE.test(text)) {
      return true;
    }
    if (
      EXPECTED_COMMAND_TYPE_UNION_RE.test(text) &&
      (!text.includes('"thread.stop"') || /\b(?:got|actual)\s+"thread\.stop"/iu.test(text))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a thread on an older T3 server (without `thread.stop`) still has active
 * subagents, pending background work, or runless provider activity that `run.interrupt` +
 * `queued-run.cancel` cannot confirm stopped.
 */
export function hasUnstoppableFallbackWork(
  shell: { readonly runningSubagentCount?: number },
  projection: Record<string, unknown>,
  liveRunIds: ReadonlySet<string>,
): boolean {
  if ((shell.runningSubagentCount ?? 0) > 0) return true;

  if (Array.isArray(projection.subagents)) {
    for (const entry of projection.subagents) {
      if (
        entry &&
        typeof entry === "object" &&
        ACTIVE_SUBAGENT_OR_ITEM_STATUSES.has(String((entry as Record<string, unknown>).status))
      ) {
        return true;
      }
    }
  }

  if (Array.isArray(projection.providerThreads)) {
    for (const entry of projection.providerThreads) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (
        Array.isArray(record.pendingBackgroundTasks) &&
        record.pendingBackgroundTasks.length > 0
      ) {
        return true;
      }
      if (liveRunIds.size === 0 && record.status === "active") {
        return true;
      }
    }
  }

  if (Array.isArray(projection.turnItems)) {
    for (const entry of projection.turnItems) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (
        BACKGROUND_TURN_ITEM_TYPES.has(String(record.type)) &&
        ACTIVE_SUBAGENT_OR_ITEM_STATUSES.has(String(record.status)) &&
        !(typeof record.runId === "string" && liveRunIds.has(record.runId))
      ) {
        return true;
      }
    }
  }

  return false;
}
