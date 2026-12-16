import * as Schema from "effect/Schema";
import {
  OrchestrationV2UserInputQuestion,
  ProviderApprovalOption,
  ProviderRequestKind,
  PullRequestState,
  RuntimeMode,
  ThreadGroup,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { parseUrl } from "@t3tools/shared/url";
import { acceptsStepAnswer, formatProviderInputTitle, workerThreadTitle } from "@echo/contracts";
import type { ActionStep, EffectPayload, EnvironmentId, RunId, ThreadId } from "@echo/contracts";
import { sha256Hex } from "../recordIdentity.ts";
import { isPrivateSetup, redactCredentials } from "../redaction.ts";
import { isoAt } from "../time.ts";
import type {
  GatewayPendingRequest,
  GatewayRunQuery,
  GatewayThreadDigest,
  GatewayThreadShell,
  GatewayWorkerRun,
  NativeThreadIdentity,
} from "./T3Gateway.ts";

const isThreadGroup = Schema.is(ThreadGroup);
const isRuntimeMode = Schema.is(RuntimeMode);
const isPullRequestState = Schema.is(PullRequestState);
const isInputQuestions = Schema.is(Schema.Array(OrchestrationV2UserInputQuestion));
const isApprovalOptions = Schema.is(Schema.NonEmptyArray(ProviderApprovalOption));
const isApprovalKind = Schema.is(ProviderRequestKind);
// Match T3's TimelinePendingApprovalRow. The category and app identify who
// is requesting what, even when two providers supply identical prompts.
const approvalLabels: Record<ProviderRequestKind, string> = {
  command: "Command approval",
  "file-change": "File change approval",
  "file-read": "File read approval",
  permission: "App permission approval",
  "mcp-elicitation": "App access approval",
};

export function mapT3ShellStatus(status: string | undefined | null): GatewayThreadShell["status"] {
  switch (status) {
    case "queued":
    case "preparing":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
    case "timed_out":
    case "timeout":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "cancelled";
    default:
      return "idle";
  }
}

function collectTurnItems(
  projection: Record<string, unknown> | undefined,
): ReadonlyArray<Record<string, unknown>> {
  if (!projection) return [];
  const items: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  const pushItem = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : "";
    if (id && seenIds.has(id)) return;
    if (id) seenIds.add(id);
    items.push(item);
  };
  if (Array.isArray(projection.turnItems)) {
    for (const item of projection.turnItems) pushItem(item);
  }
  if (Array.isArray(projection.visibleTurnItems)) {
    for (const row of projection.visibleTurnItems) {
      if (row && typeof row === "object" && "item" in (row as Record<string, unknown>)) {
        pushItem((row as Record<string, unknown>).item);
      }
    }
  }
  return items;
}

function privateField(value: unknown): boolean {
  return typeof value === "string" && (isPrivateSetup(value) || redactCredentials(value) !== value);
}

// Providers can send a plain form for login or setup without marking it as a
// secret request. Inspect the original fields before extracting any draft.
// One private field makes the entire request private, including sibling steps.
function privatePrompt(item: Row): boolean {
  return (
    item.userOnly === true ||
    item.sensitive === true ||
    item.isSecret === true ||
    item.secret === true ||
    [item.title, item.prompt, item.command, item.reason, item.detail, item.appName].some(
      privateField,
    ) ||
    rows(item.options).some((option) =>
      [
        option.label,
        option.description,
        option.preview,
        option.warning,
        option.value,
        option.id,
        option.decision,
      ].some(privateField),
    )
  );
}

/** Echo steps hold one string each. Leave richer forms to the native provider
 * instead of flattening them to the first option or answering several fields alike. */
function inputSteps(raw: unknown): readonly ActionStep[] | null {
  if (!isInputQuestions(raw) || !raw.length) return null;
  const steps: ActionStep[] = [];
  const ids = new Set<string>();
  for (const q of raw) {
    if (
      privatePrompt(q) ||
      [q.id, q.header, q.question, q.initialAnswer].some(privateField) ||
      ids.has(q.id) ||
      q.multiSelect ||
      q.minSelections !== undefined ||
      q.required === false ||
      q.options.some((option) => option.preview?.trim()) ||
      (!q.options.length && q.allowCustomAnswer === false) ||
      new Set(q.options.map((option) => option.value ?? option.label)).size !== q.options.length
    ) {
      return null;
    }
    ids.add(q.id);
    steps.push({
      id: q.id,
      heading: q.header,
      question: q.question,
      kind: q.options.length ? "choice" : "text",
      ...(q.initialAnswer !== undefined && q.allowCustomAnswer !== false
        ? { draft: q.initialAnswer }
        : {}),
      ...(q.allowCustomAnswer !== undefined ? { allowCustomAnswer: q.allowCustomAnswer } : {}),
      ...(q.options.length
        ? {
            choices: q.options.map((option) => ({
              label: option.label,
              hint: option.description,
              ...(option.value !== undefined ? { value: option.value } : {}),
            })),
          }
        : {}),
    });
  }
  return steps;
}

/** T3 accepts feedback only on live, feedback-capable declines. Plain text
 * answers must resolve to one specific field on the original worker form. */
export async function resolveRequestResponse(
  effect: Extract<EffectPayload, { kind: "answer_request" }>,
  readProjection: () => Promise<Record<string, unknown> | undefined>,
) {
  if (effect.decision) {
    const decision =
      effect.decision === "approve"
        ? ("accept" as const)
        : effect.decision === "reject"
          ? ("decline" as const)
          : effect.decision;
    if (decision !== "decline" || !effect.text?.trim()) return { decision };
    const request = rows((await readProjection())?.runtimeRequests).find(
      (row) => row.id === effect.requestId && row.status === "pending",
    );
    const capability = record(request?.responseCapability);
    if (
      request &&
      request.kind !== "user_input" &&
      capability.type === "live" &&
      capability.supportsFeedback === true
    ) {
      return { decision, feedback: effect.text };
    }
    return { decision };
  }
  if (effect.answers && Object.keys(effect.answers).length) return { answers: effect.answers };
  if (effect.text === undefined) return {};
  const item = collectTurnItems(await readProjection()).findLast(
    (row) => row.type === "user_input_request" && row.requestId === effect.requestId,
  );
  if (!item) throw new Error("This question is no longer available. Check the worker thread.");
  const steps = inputSteps(item.questions);
  if (!steps || steps.length !== 1 || !acceptsStepAnswer(steps[0]!, effect.text)) {
    throw new Error("Complete the form in the worker thread.");
  }
  return { answers: { [steps[0]!.id]: effect.text } };
}

export function extractPendingRequestDetail(
  threadTitle: string,
  isWorkflow: boolean,
  pendingSummary: Record<string, unknown>,
  projection?: Record<string, unknown>,
  fallbackMessageText?: string,
): GatewayPendingRequest {
  const requestId = String(pendingSummary.id ?? pendingSummary.requestId ?? "");
  const rawKind = String(pendingSummary.kind ?? "");
  const isApproval = isApprovalKind(rawKind) || rawKind === "approval";
  const kind: GatewayPendingRequest["kind"] = isApproval ? "approval" : "input";
  const source: GatewayPendingRequest["source"] = isWorkflow ? "t3_workflow" : "t3_request";
  const name = workerThreadTitle(threadTitle, null);
  const fallbackTitle =
    (isApproval ? "Approval needed" : "Input needed") + (name ? ` in ${name}` : "");

  const items = collectTurnItems(projection);
  const matchingItem = items.findLast((item) => {
    const type = item.type;
    if (type !== "approval_request" && type !== "user_input_request") return false;
    return String(item.requestId ?? "") === requestId;
  });
  const explicit =
    pendingSummary.userOnly === true || rawKind === "secret_request" || rawKind === "link_request";
  if (
    explicit ||
    privatePrompt(pendingSummary) ||
    (matchingItem && privatePrompt(matchingItem)) ||
    privateField(fallbackMessageText)
  ) {
    return {
      requestId,
      source,
      kind,
      userOnly: true,
      ...(!explicit ? { nativeOnly: true } : {}),
      title: "Complete this step in T3",
      detail: "",
    };
  }

  if (matchingItem?.type === "approval_request") {
    // Omitted choices use the native defaults. A supplied list is authoritative, so
    // never turn an empty, malformed or ambiguous approval into a binary prompt.
    const rawOptions = matchingItem.options;
    const reqKind = matchingItem.requestKind ?? rawKind;
    if (
      (isApprovalKind(rawKind) && rawKind !== reqKind) ||
      (rawOptions !== undefined &&
        (!isApprovalOptions(rawOptions) ||
          new Set(rawOptions.map((option) => option.decision)).size !== rawOptions.length))
    ) {
      return {
        requestId,
        source,
        kind: "approval",
        userOnly: true,
        nativeOnly: true,
        title: "Complete this step in T3",
        detail: "",
      };
    }
    const prompt = typeof matchingItem.prompt === "string" ? matchingItem.prompt : "";
    const reason = typeof matchingItem.reason === "string" ? matchingItem.reason : "";
    const options = rawOptions?.map((o) => ({
      id: o.decision,
      label: o.label,
      ...(o.warning === undefined ? {} : { hint: o.warning }),
    }));
    const command =
      typeof matchingItem.command === "string" && matchingItem.command.trim().length > 0
        ? matchingItem.command
        : reqKind === "command" && prompt.trim().length > 0
          ? prompt
          : undefined;
    const label = isApprovalKind(reqKind) ? approvalLabels[reqKind] : "Approval needed";
    const app = matchingItem.appName ?? pendingSummary.appName;
    const identity = typeof app === "string" && app.trim() ? label + " · " + app.trim() : label;
    // Keep an explicit provider title when it adds information. Never use
    // the beginning of a long prompt or command as a second title.
    const title = typeof matchingItem.title === "string" ? matchingItem.title.trim() : "";
    const itemTitle =
      title && !prompt.trim().startsWith(title) && !command?.trim().startsWith(title)
        ? title
        : identity;
    const body = [prompt, reason].filter((s) => s.trim());
    if (!body.length && fallbackMessageText) body.push(fallbackMessageText);
    if (itemTitle !== identity) body.unshift(identity);
    const detail = [...new Set(body)]
      .filter((text) => text !== itemTitle && text !== command)
      .join("\n\n");

    return {
      requestId,
      source,
      kind: "approval",
      title: itemTitle,
      detail,
      ...(command !== undefined ? { command } : {}),
      ...(options ? { options } : {}),
    };
  }

  if (matchingItem?.type === "user_input_request" || rawKind === "user_input") {
    const steps = inputSteps(matchingItem?.questions);
    if (!steps) {
      return {
        requestId,
        source,
        kind: "input",
        userOnly: true,
        nativeOnly: true,
        title: "Continue in the worker thread",
        detail: "",
      };
    }
    const safeSubject = name && !privateField(name) ? name : null;
    return {
      requestId,
      source,
      kind: "input",
      title: formatProviderInputTitle(steps, { subject: safeSubject }) ?? steps[0]!.heading,
      detail: steps.map((step) => `[${step.heading}] ${step.question}`).join("\n"),
      steps,
    };
  }

  return {
    requestId,
    source,
    kind,
    title:
      typeof pendingSummary.title === "string" && pendingSummary.title.trim().length > 0
        ? pendingSummary.title
        : fallbackTitle,
    detail:
      typeof pendingSummary.detail === "string" && pendingSummary.detail.trim().length > 0
        ? pendingSummary.detail
        : (fallbackMessageText ?? ""),
    ...(typeof pendingSummary.command === "string" ? { command: pendingSummary.command } : {}),
  };
}

type Row = Record<string, unknown>;

function rows(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter((row): row is Row => typeof row === "object" && row !== null)
    : [];
}

function record(value: unknown): Row {
  return value && typeof value === "object" ? (value as Row) : {};
}

/** A live response resumes the run owning its card. A message-mode answer
 * can start another run, so its original run must never be treated as a receipt. */
export function nativeRequestTarget(projection: Row | undefined, requestId: string) {
  const request = rows(projection?.runtimeRequests).find((row) => row.id === requestId);
  const capability = record(request?.responseCapability).type;
  const card = collectTurnItems(projection).findLast(
    (item) =>
      item.requestId === requestId &&
      (item.type === "approval_request" || item.type === "user_input_request"),
  );
  const node =
    capability === "live" && !card?.runId && typeof request?.nodeId === "string"
      ? rows(projection?.nodes).find((item) => item.id === request.nodeId)
      : undefined;
  const id = card?.runId || node?.runId;
  return {
    found: Boolean(request),
    hasInputCard: card?.type === "user_input_request",
    capability,
    liveRunId: capability === "live" && typeof id === "string" && id ? (id as RunId) : undefined,
  };
}

/** Bounded native snapshots can contain a live request but omit its form. */
export function needsPendingHistory(projection: Row, summary: unknown): boolean {
  const head = record(summary);
  const cards = collectTurnItems(projection);
  const cardIds = head.userOnly === true ? new Set<unknown>() : null;
  const cardRequestIds = new Set<unknown>();
  for (const item of cards) {
    if (cardIds && item.id !== undefined) cardIds.add(item.id);
    if (item.requestId !== undefined) cardRequestIds.add(item.requestId);
  }
  if (cardIds && !cardIds.has(head.id)) return true;
  return rows(projection.runtimeRequests).some(
    (request) => request.status === "pending" && !cardRequestIds.has(request.id),
  );
}

function iso(value: unknown): string | null {
  if (typeof value === "string") return value;
  const epoch = record(value).epochMilliseconds;
  return typeof epoch === "number" && Number.isFinite(epoch) ? isoAt(epoch) : null;
}

function requestCard(
  title: string,
  workflow: boolean,
  summary: Row,
  cardsByRequestId: ReadonlyMap<string, Row>,
  subagentsById: ReadonlyMap<unknown, Row>,
): GatewayPendingRequest {
  const requestId = String(summary.id ?? summary.requestId ?? "");
  const card = cardsByRequestId.get(requestId);
  const request = extractPendingRequestDetail(title, workflow, summary, {
    turnItems: card ? [card] : [],
  });
  const capability = record(summary.responseCapability);
  const related =
    (card?.nodeId !== undefined ? subagentsById.get(card.nodeId) : undefined) ??
    (summary.nodeId !== undefined ? subagentsById.get(summary.nodeId) : undefined);
  const metadata = {
    ...(typeof card?.runId === "string" ? { runId: card.runId as RunId } : {}),
    ...(typeof related?.id === "string" ? { subagentId: related.id } : {}),
  };
  if (request.userOnly && (card || summary.userOnly === true)) {
    return { ...request, ...metadata, supportsFeedback: false };
  }
  if (
    (!card && summary.userOnly !== true) ||
    (card?.type === "approval_request" &&
      (![card.command, card.prompt, card.reason].some(
        (value) => typeof value === "string" && value.trim(),
      ) ||
        ((card.requestKind ?? summary.kind) === "command" && !request.command)))
  ) {
    // Preserve the interruption until we can read the form. Never offer an
    // approval without the request it authorizes.
    return {
      ...metadata,
      source: request.source,
      kind: request.kind,
      requestId,
      title: "Loading worker request",
      detail: "",
      incomplete: true,
      userOnly: true,
      nativeOnly: true,
      supportsFeedback: false,
    };
  }
  const body = JSON.stringify(request);
  const approval = request.kind === "approval";
  const nativeApproval = approval && (card?.pushHooks || card?.fullAccessOverride);
  if (nativeApproval || capability.type === "not_resumable" || redactCredentials(body) !== body) {
    return {
      ...metadata,
      source: request.source,
      kind: request.kind,
      requestId,
      title: "Complete this step in T3",
      detail: "",
      userOnly: true,
      nativeOnly: true,
      supportsFeedback: false,
    };
  }
  return { ...request, ...metadata, supportsFeedback: capability.supportsFeedback === true };
}

function pendingCards(
  title: string,
  workflow: boolean,
  projection: Row,
  summary?: Row,
  precollectedItems?: ReadonlyArray<Row>,
) {
  const items = precollectedItems ?? collectTurnItems(projection);
  const subagentsById = new Map<unknown, Row>();
  for (const agent of rows(projection.subagents)) {
    if (agent.id !== undefined && !subagentsById.has(agent.id)) {
      subagentsById.set(agent.id, agent);
    }
  }
  // T3's derivePendingThreadRequests uses the last matching card. Use the
  // same scope here and when resolving the run that owns the response.
  const cardsByRequestId = new Map<string, Row>();
  for (const item of items) {
    if (
      (item.type === "approval_request" || item.type === "user_input_request") &&
      typeof item.requestId === "string"
    ) {
      cardsByRequestId.set(item.requestId, item);
    }
  }
  const pending = rows(projection.runtimeRequests).filter(
    (req) => req.status === "pending" && typeof req.id === "string",
  );
  const cards = pending.map((req) =>
    requestCard(
      title,
      workflow,
      summary && summary.id === req.id && privatePrompt(summary) ? { ...req, userOnly: true } : req,
      cardsByRequestId,
      subagentsById,
    ),
  );
  // Secret and link prompts are waiting turn items, not runtime requests.
  // Never project a URL, a secret value or question metadata from those cards.
  const live = new Set<unknown>();
  let movedOnAt = iso(projection.latestUserAuthoredMessageAt) ?? "";
  for (const run of rows(projection.runs)) {
    const status = String(run.status);
    if (
      status === "running" ||
      status === "starting" ||
      status === "preparing" ||
      status === "waiting"
    ) {
      live.add(run.id);
    } else if (status === "completed") {
      const requested = iso(run.requestedAt);
      if (requested && requested > movedOnAt) movedOnAt = requested;
    }
  }
  for (const item of items) {
    if (item.status !== "waiting" || typeof item.id !== "string") continue;
    if (item.type === "secret_request" && !live.has(item.runId)) continue;
    if (item.type === "link_request" && movedOnAt > (iso(item.startedAt ?? item.updatedAt) ?? ""))
      continue;
    if (item.type !== "link_request" && item.type !== "secret_request") continue;
    cards.push({
      ...extractPendingRequestDetail(title, workflow, { id: item.id, userOnly: true }),
      ...(typeof item.runId === "string" ? { runId: item.runId as RunId } : {}),
    });
  }
  if (summary && typeof summary.id === "string" && !cards.some((r) => r.requestId === summary.id)) {
    // A native private card can be outside the bounded history window. Only
    // supplement real runtime requests if the projection could not be read.
    if (summary.userOnly === true || !Array.isArray(projection.runtimeRequests)) {
      cards.push(requestCard(title, workflow, summary, cardsByRequestId, subagentsById));
    }
  }
  return cards;
}

export async function nativeThreadShell(
  identity: NativeThreadIdentity,
  shell: Row,
  readPending: () => Promise<Row>,
): Promise<GatewayThreadShell> {
  const title =
    workerThreadTitle(typeof shell.title === "string" ? shell.title : null, identity.threadId) ??
    "Untitled thread";
  const workflow = Boolean(shell.workflowRun);
  const summary = record(shell.pendingRuntimeRequest);
  const hasSummary = typeof summary.id === "string";
  let projection: Row = {};
  const unexplainedWait =
    !hasSummary &&
    shell.status === "waiting" &&
    !rows(shell.pendingBackgroundTasks).some((task) => task.needsUserAction === true);
  if (hasSummary || unexplainedWait) {
    try {
      projection = await readPending();
    } catch {
      // An unavailable snapshot is not a confirmation of any resolution.
    }
  }
  const requests = rows(projection.runtimeRequests);
  const complete =
    (shell.pendingRuntimeRequest === null && !unexplainedWait) ||
    (unexplainedWait && Array.isArray(projection.runtimeRequests) && requests.length > 0) ||
    (hasSummary &&
      Array.isArray(projection.runtimeRequests) &&
      requests.length === projection.runtimeRequests.length &&
      requests.every(
        (req) =>
          typeof req.id === "string" &&
          ["pending", "resolved", "expired", "cancelled"].includes(String(req.status)),
      ) &&
      (summary.userOnly === true || requests.some((req) => req.id === summary.id)));
  const pendingRequests = pendingCards(
    title,
    workflow,
    {
      ...projection,
      latestUserAuthoredMessageAt: shell.latestUserAuthoredMessageAt,
    },
    summary,
  );
  const tasks = rows(shell.pendingBackgroundTasks);
  for (const task of tasks) {
    if (task.needsUserAction !== true || typeof task.taskId !== "string") continue;
    const instance = iso(task.needsUserActionAt) ?? task.runId;
    // Keep commands, URLs and arbitrary prompt details out of private cards.
    const description =
      typeof task.description === "string" && !isPrivateSetup(task.description)
        ? redactCredentials(task.description)
            .replace(/\b(?:https?|file):\/\/\S+/giu, "[link]")
            .slice(0, 180)
        : "";
    pendingRequests.push({
      requestId: "background:" + task.taskId + (typeof instance === "string" ? ":" + instance : ""),
      ...(typeof task.runId === "string" ? { runId: task.runId as RunId } : {}),
      userOnly: true,
      nativeOnly: true,
      backgroundTask: true,
      source: workflow ? "t3_workflow" : "t3_request",
      kind: "input",
      title: description || "Complete a background step in T3",
      detail: "",
    });
  }
  const lineage = record(shell.lineage);
  const monitorWake =
    shell.latestRunBackgroundWake === true &&
    tasks.some(
      (task) =>
        task.kind === "monitor" &&
        typeof task.taskId === "string" &&
        !isPullRequestWatchTask({ taskId: task.taskId }),
    );
  const waiting = backgroundWorkHoldsCompletion(
    tasks.map((task) => ({
      kind:
        task.kind === "command" || task.kind === "monitor" || task.kind === "subagent"
          ? task.kind
          : "background_task",
      ...(task.awaited === true ? { awaited: true as const } : {}),
    })),
  );
  const startedAt = iso(
    shell.activityRunStartedAt ?? shell.latestRunStartedAt ?? shell.latestRunRequestedAt,
  );
  const completedAt = iso(shell.latestRunCompletedAt);
  const lastMessage = iso(shell.latestUserMessageAt);
  const requested = iso(shell.latestRunRequestedAt);
  return {
    ...identity,
    title,
    ...(isRuntimeMode(shell.runtimeMode) ? { runtimeMode: shell.runtimeMode } : {}),
    ...(isThreadGroup(shell.group) ? { group: shell.group } : {}),
    ...(lineage.relationshipToParent === "subagent" && typeof lineage.parentThreadId === "string"
      ? { parentThreadId: lineage.parentThreadId as ThreadId }
      : {}),
    ...(typeof shell.runningSubagentCount === "number"
      ? { runningSubagentCount: shell.runningSubagentCount }
      : {}),
    status: mapT3ShellStatus(typeof shell.status === "string" ? shell.status : undefined),
    ...(typeof shell.status === "string" ? { nativeStatus: shell.status } : {}),
    ...(shell.latestRunStopRequested === true ? { latestRunStopRequested: true } : {}),
    hasStopTargets: tasks.length > 0 || shell.usageLimitResetAt != null,
    // Held runs disappear from latestRunId, but their user messages remain visible.
    mayHaveHeldRuns:
      shell.latestUserMessageAt !== null &&
      (shell.latestRunStopRequested === true ||
        shell.status === "idle" ||
        shell.status === "cancelled" ||
        shell.status === "interrupted" ||
        Boolean(lastMessage && (!requested || lastMessage > requested))),
    hasPendingWork: Boolean(
      shell.status === "queued" ||
      shell.activityRunStatus ||
      shell.activeRunId ||
      waiting ||
      monitorWake ||
      shell.runningSubagentCount,
    ),
    settled: shell.settledAt != null,
    latestRunId: typeof shell.latestRunId === "string" ? (shell.latestRunId as RunId) : null,
    activeRunId: runIdOf(shell.activeRunId),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(typeof shell.lastError === "string"
      ? { failure: redactCredentials(shell.lastError).slice(0, 1000) }
      : {}),
    branch: typeof shell.branch === "string" ? shell.branch : null,
    pendingRequests,
    pendingRequestsComplete: complete,
    updatedAt: iso(shell.updatedAt) ?? identity.createdAt ?? "",
  };
}

const CAPTURE_CHARS = 16_000;
const CAPTURE_BATCH = 20;

function runIdOf(value: unknown): RunId | null {
  return typeof value === "string" && value.length ? (value as RunId) : null;
}

function localRuns(threadId: ThreadId, projection: Row): Row[] {
  return rows(projection.runs)
    .filter(
      (run) => (run.threadId == null || run.threadId === threadId) && runIdOf(run.id) !== null,
    )
    .sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
}

const isAnswerItem = (item: Row) =>
  item.streaming !== true &&
  item.status !== "streaming" &&
  (item.phase == null || item.phase === "final_answer") &&
  item.delivery !== "async";

/** An empty final message is distinct from a missing or still streaming one. */
function replyFromIndexed(
  items: ReadonlyArray<Row>,
  messages: ReadonlyArray<Row>,
): string | undefined {
  let finalAnswer: Row | undefined;
  let fallbackAnswer: Row | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (!isAnswerItem(item)) continue;
    if (!fallbackAnswer) fallbackAnswer = item;
    if (item.phase === "final_answer") {
      finalAnswer = item;
      break;
    }
  }
  const answer = finalAnswer ?? fallbackAnswer;
  if (answer && typeof answer.text === "string" && !answer.textOmitted) return answer.text;
  const message = messages.findLast(
    (candidate) =>
      candidate.role === "assistant" &&
      isAnswerItem(candidate) &&
      !candidate.textOmitted &&
      typeof candidate.text === "string" &&
      (answer
        ? typeof answer.messageId === "string" && candidate.id === answer.messageId
        : !items.some((item) => !item.messageId || item.messageId === candidate.id)),
  );
  return typeof message?.text === "string" ? message.text : undefined;
}

function replyForRun(
  projection: Row,
  threadId: ThreadId,
  run: Row,
  precollectedItems?: ReadonlyArray<Row>,
  precollectedMessages?: ReadonlyArray<Row>,
): string | undefined {
  const runId = run.id;
  const allItems = precollectedItems ?? collectTurnItems(projection);
  const items: Row[] = [];
  for (const item of allItems) {
    if (
      item.type === "assistant_message" &&
      item.runId === runId &&
      (item.threadId == null || item.threadId === threadId)
    ) {
      items.push(item);
    }
  }
  const allMessages = precollectedMessages ?? rows(projection.messages);
  const messages: Row[] = [];
  for (const candidate of allMessages) {
    if (
      candidate.runId === runId &&
      (candidate.threadId == null || candidate.threadId === threadId)
    ) {
      messages.push(candidate);
    }
  }
  return replyFromIndexed(items, messages);
}

function boundedEnd(text: string, end: number) {
  return end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1)) ? end - 1 : end;
}

/** Redact each JSON string independently so quotes and backslashes cannot
 * invalidate the document or turn a later field into part of a token. */
function submittedOutput(value: unknown) {
  if (value === undefined) return {};
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded, "utf8") > 32_768) return { nativeOutputOmitted: true };
  const nativeOutput: unknown = JSON.parse(encoded, (key, field: unknown) => {
    if (/(?:password|secret|token|api[_-]?key|authorization)$/iu.test(key)) return "[redacted]";
    return typeof field === "string" ? redactCredentials(field) : field;
  });
  return { nativeOutput };
}

export function workerRunSelection(
  query: GatewayRunQuery,
  projection: Row,
): { readonly runs: readonly Row[]; readonly incomplete: boolean } {
  const all = localRuns(query.threadId, projection);
  // Two different runs cannot own the same ordinal (and vice versa). In
  // particular, never advance a checkpoint past an ambiguous adopted run.
  const seenIds = new Set<unknown>();
  const seenOrdinals = new Set<unknown>();
  let end: Row | undefined;
  let previous: Row | undefined;
  let adopted: Row | undefined;
  const last = query.after;
  for (const run of all) {
    if (seenIds.has(run.id) || seenOrdinals.has(run.ordinal)) {
      return { runs: [], incomplete: true };
    }
    seenIds.add(run.id);
    seenOrdinals.add(run.ordinal);
    if (run.id === query.through) end = run;
    if (last && run.id === last.runId) previous = run;
    if (query.adoptRunId && run.id === query.adoptRunId) adopted = run;
  }
  if (!end || !Number.isSafeInteger(end.ordinal)) return { runs: [], incomplete: true };
  // Before the first checkpoint only backfill recent native executions. A known
  // cursor instead drains every missed turn in consecutive bounded batches.
  if (query.adoptRunId && !adopted) return { runs: [], incomplete: true };
  const floor =
    query.firstOrdinal != null
      ? query.firstOrdinal - 1
      : adopted
        ? Number(adopted.ordinal) - 1
        : (last?.ordinal ??
          (previous
            ? Number(previous.ordinal) - (last?.resultDigest ? 0 : 1)
            : query.fromStart
              ? 0
              : Math.max(0, Number(end.ordinal) - CAPTURE_BATCH)));
  const ceiling = Math.min(query.lastOrdinal ?? Number(end.ordinal), Number(end.ordinal));
  const available = all.filter(
    (run) =>
      Number.isSafeInteger(run.ordinal) &&
      Number(run.ordinal) > floor &&
      Number(run.ordinal) <= ceiling,
  );
  const incomplete =
    (last !== null && last.ordinal === null && !previous) ||
    available.length !== ceiling - floor ||
    available.some((run, i) => Number(run.ordinal) !== floor + i + 1);
  const runs: Row[] = [];
  for (const run of available) {
    const status = mapT3ShellStatus(String(run.status));
    if (status !== "completed" && status !== "failed" && status !== "cancelled") continue;
    runs.push(run);
    if (runs.length >= CAPTURE_BATCH) break;
  }
  return { runs, incomplete };
}

export function captureWorkerRuns(
  query: GatewayRunQuery,
  runs: readonly Row[],
  projection: Row,
): GatewayWorkerRun[] {
  // Only Echo's own commands need correlation. A replay may include several
  // newer turns, or repeat a message ID. Never guess which turn it started.
  const messages = new Map<string, number>();
  const candidates =
    Array.isArray(projection.runs) && projection.runs.length
      ? localRuns(query.threadId, projection)
      : runs;
  for (const { userMessageId } of candidates) {
    if (
      typeof userMessageId === "string" &&
      userMessageId.startsWith("msg_echo:") &&
      userMessageId.length <= 256
    )
      messages.set(userMessageId, (messages.get(userMessageId) ?? 0) + 1);
  }
  const itemsByRun = new Map<unknown, Row[]>();
  for (const item of collectTurnItems(projection)) {
    if (
      item.type === "assistant_message" &&
      (item.threadId == null || item.threadId === query.threadId)
    ) {
      let list = itemsByRun.get(item.runId);
      if (!list) {
        list = [];
        itemsByRun.set(item.runId, list);
      }
      list.push(item);
    }
  }
  const messagesByRun = new Map<unknown, Row[]>();
  for (const candidate of rows(projection.messages)) {
    if (
      candidate.role === "assistant" &&
      (candidate.threadId == null || candidate.threadId === query.threadId)
    ) {
      let list = messagesByRun.get(candidate.runId);
      if (!list) {
        list = [];
        messagesByRun.set(candidate.runId, list);
      }
      list.push(candidate);
    }
  }
  return runs.map((run) => {
    const status = mapT3ShellStatus(String(run.status));
    if (status !== "completed" && status !== "failed" && status !== "cancelled") {
      throw new Error("Cannot capture an active worker run.");
    }
    const answer = replyFromIndexed(itemsByRun.get(run.id) ?? [], messagesByRun.get(run.id) ?? []);
    const raw = redactCredentials(answer ?? "");
    const output = record(run.output).value;
    const submitted = submittedOutput(output);
    const failure = run.error ?? run.lastError ?? run.failure;
    const error = typeof failure === "string" ? failure : record(failure).message;
    const requestedAt = iso(run.requestedAt);
    const latestReply = raw.slice(0, boundedEnd(raw, CAPTURE_CHARS));
    const replyTruncated = raw.length > latestReply.length;
    const result = output === undefined ? raw.trim() : JSON.stringify([output, raw.trim()]);
    return {
      runId: run.id as RunId,
      ...(typeof run.userMessageId === "string" && messages.get(run.userMessageId) === 1
        ? { userMessageId: run.userMessageId }
        : {}),
      ordinal: Number(run.ordinal),
      status,
      nativeStatus: String(run.status),
      ...(run.stopRequested === true ? { stopActor: "user" } : {}),
      ...(requestedAt ? { requestedAt } : {}),
      completedAt: iso(run.completedAt),
      ...submitted,
      ...(run.outputSchema && output === undefined ? { nativeOutputPending: true } : {}),
      latestReply,
      totalChars: raw.length,
      sourceDigest: sha256Hex(JSON.stringify([run.status, output, answer, error])),
      captureState:
        answer === undefined
          ? "missing"
          : replyTruncated
            ? "truncated"
            : raw
              ? "complete"
              : "empty",
      resultDigest: status === "completed" && result ? sha256Hex(result) : null,
      replyTruncated,
      ...(typeof error === "string" ? { failure: redactCredentials(error).slice(0, 1000) } : {}),
    };
  });
}

// Legacy branch links have no host field and may point to a different tab or comment.
function pullRequestKey(pr: Row, url: string, number: number) {
  const repository = typeof pr.repository === "string" ? pr.repository.trim().toLowerCase() : "";
  const host = typeof pr.host === "string" ? pr.host.trim().toLowerCase() : "";
  const parsed = parseUrl(url);
  const authority = !host || host === parsed?.hostname ? parsed?.host : host;
  return repository && authority
    ? JSON.stringify([authority, repository, number])
    : JSON.stringify([url, host, repository, number]);
}

export function nativeThreadDigest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projection: Row,
  maxChars: number,
  runId?: RunId,
  offset = 0,
): GatewayThreadDigest {
  const thread = record(projection.thread);
  if (thread.id !== threadId) throw new Error("The requested thread is unavailable.");
  const title =
    workerThreadTitle(typeof thread.title === "string" ? thread.title : null, threadId) ??
    "Untitled thread";
  const runs = localRuns(threadId, projection);
  const target = runId === undefined ? runs.at(-1) : runs.find((run) => run.id === runId);
  if (runId !== undefined && !target)
    throw new Error("The requested execution is unavailable in this thread.");
  const targetId = runIdOf(target?.id);
  const allTurnItems = collectTurnItems(projection);
  const raw = target
    ? redactCredentials(replyForRun(projection, threadId, target, allTurnItems) ?? "")
    : "";
  const start = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
  const limit = start + Math.min(64_000, Math.max(1, Math.floor(maxChars)));
  const safeEnd = boundedEnd(raw, limit);
  const end = safeEnd === start ? start + 2 : safeEnd;
  const fileMap = new Map<string, { path: string; additions: number; deletions: number }>();
  const rememberFile = (file: Row) => {
    if (typeof file.path !== "string" || fileMap.size >= 100) return;
    fileMap.set(file.path, {
      path: file.path,
      additions: Number(file.additions ?? 0),
      deletions: Number(file.deletions ?? 0),
    });
  };
  if (targetId !== null) {
    for (const checkpoint of rows(projection.checkpoints)) {
      if (
        checkpoint.runId === targetId ||
        (target?.checkpointId && checkpoint.id === target.checkpointId)
      ) {
        for (const file of rows(checkpoint.files)) rememberFile(file);
      }
    }
    for (const item of allTurnItems) {
      if (item.runId !== targetId || (item.threadId != null && item.threadId !== threadId))
        continue;
      if (
        item.type === "file_change" &&
        typeof item.fileName === "string" &&
        !fileMap.has(item.fileName)
      ) {
        rememberFile({ ...item, path: item.fileName });
      }
    }
  }
  const pullRequests = new Map<string, GatewayThreadDigest["pullRequests"][number]>();
  const dismissed = new Set<string>();
  for (const pr of [
    ...rows(thread.pullRequests),
    record(thread.linkedPullRequest),
    record(thread.branchPullRequest),
  ]) {
    const num = Number(pr.number);
    if (!Number.isSafeInteger(num) || num <= 0) continue;
    const snapshot = pr.snapshot ? record(pr.snapshot) : pr;
    const url = String(pr.url ?? snapshot.url ?? "");
    const key = pullRequestKey(pr, url, num);
    // T3 keeps the branch fallback even after an explicit unlink.
    if (pr.source === "stack-dismissed") {
      dismissed.add(key);
      continue;
    }
    if (dismissed.has(key)) continue;
    const state = isPullRequestState(snapshot.state) ? snapshot.state : "unknown";
    const previous = pullRequests.get(key);
    if (previous && (previous.state !== "unknown" || state === "unknown")) continue;
    pullRequests.set(key, {
      number: num,
      title: redactCredentials(String(snapshot.title ?? "PR #" + num)),
      state,
      url: redactCredentials(url),
    });
  }
  return {
    environmentId,
    threadId,
    title,
    runId: targetId,
    status: mapT3ShellStatus(typeof target?.status === "string" ? target.status : undefined),
    latestReply: raw.slice(start, end),
    totalChars: raw.length,
    truncated: start > 0 || end < raw.length,
    nextOffset: end < raw.length ? end : null,
    pendingRequests: pendingCards(
      title,
      Boolean(thread.workflowRun),
      projection,
      undefined,
      allTurnItems,
    ).filter((request) => runId === undefined || request.runId === runId),
    changedFiles: [...fileMap.values()],
    pullRequests: [...pullRequests.values()],
  };
}
