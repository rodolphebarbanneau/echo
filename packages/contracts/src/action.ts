import * as Schema from "effect/Schema";
import { EffectPayload } from "./effect.ts";
import { EvidenceBlock } from "./evidence.ts";
import {
  ActionId,
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  NonNegativeInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const ActionSource = Schema.Literals([
  "t3_request",
  "t3_workflow",
  "orchestrator",
  "engine",
]);
export type ActionSource = typeof ActionSource.Type;

export const ActionKind = Schema.Literals(["approval", "input", "review", "failed"]);
export type ActionKind = typeof ActionKind.Type;

export const ActionStatus = Schema.Literals([
  "open",
  "snoozed",
  "resolved",
  "dismissed",
  "expired",
]);
export type ActionStatus = typeof ActionStatus.Type;

export const ActionResolver = Schema.Literals(["user", "echo", "external"]);
export type ActionResolver = typeof ActionResolver.Type;

/** An authored description of the choice, never permission to act on a report. */
export const ReportIntent = Schema.Literals(["answer", "stop", "restart", "suppress_reminders"]);
export type ReportIntent = typeof ReportIntent.Type;

/** Unclassified choices may only stop work through a separate explicit confirmation. */
export function allowsReportStop(intent: ReportIntent | undefined): boolean {
  return intent === undefined || intent === "stop" || intent === "suppress_reminders";
}

export const ActionOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  hint: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  reportIntent: Schema.optionalKey(ReportIntent),
  effect: Schema.optionalKey(EffectPayload),
  replyTemplate: Schema.optionalKey(Schema.String),
});
export type ActionOption = typeof ActionOption.Type;

// Native steps refer to a T3 form that cannot be represented by a scalar answer.
export const ActionStepKind = Schema.Literals([
  "value",
  "choice",
  "text",
  "confirm",
  "secret",
  "native",
]);
export type ActionStepKind = typeof ActionStepKind.Type;

export const ActionStepChoice = Schema.Struct({
  label: TrimmedNonEmptyString,
  /** Opaque provider value. Only use the label if the value is absent. */
  value: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type ActionStepChoice = typeof ActionStepChoice.Type;

/** Fetch report claims on demand under the source thread's current permissions.
 * These fields never enter the shared Action snapshot or notification payload. */
export const WorkerQuestionContext = Schema.Struct({
  stepId: TrimmedNonEmptyString,
  redacted: Schema.optionalKey(Schema.Boolean),
  subject: Schema.optionalKey(TrimmedNonEmptyString),
  facts: Schema.Array(Schema.String),
  consequences: Schema.Array(Schema.Struct({ label: Schema.String, detail: Schema.String })),
  previous: Schema.optionalKey(
    Schema.Struct({
      actionId: ActionId,
      change: Schema.String,
      answer: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type WorkerQuestionContext = typeof WorkerQuestionContext.Type;

/** Live source of one proposed worker operation. Never stored in the shared Action. */
export const WorkerApprovalSource = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  runId: RunId,
  itemId: TrimmedNonEmptyString,
  assignmentRevision: NonNegativeInt,
  title: Schema.String,
  task: Schema.String,
});
export type WorkerApprovalSource = typeof WorkerApprovalSource.Type;

export const ActionStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ActionStepKind,
  heading: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  help: Schema.optionalKey(Schema.String),
  workerContext: Schema.optionalKey(Schema.Boolean),
  placeholder: Schema.optionalKey(Schema.String),
  draft: Schema.optionalKey(Schema.String),
  choices: Schema.optionalKey(Schema.Array(ActionStepChoice)),
  /** Choice steps accept a typed alternative by default, just like T3 questions. */
  allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
  /** For `secret` steps: links to T3 Code's native secret request on the worker; Echo never holds the value. */
  secretRequestId: Schema.optionalKey(Schema.String),
  secretLabel: Schema.optionalKey(Schema.String),
});
export type ActionStep = typeof ActionStep.Type;

/** Only Echo-created report decisions can reference scoped worker facts. */
export function withoutWorkerContext(step: ActionStep): ActionStep {
  if (step.workerContext === undefined) return step;
  const { workerContext: _workerContext, ...publicStep } = step;
  return publicStep;
}

export function acceptsStepAnswer(step: ActionStep, answer: string): boolean {
  if (step.kind === "secret" || step.kind === "native") return false;
  if (step.kind === "confirm") return answer === "yes" || answer === "no";
  if (step.kind === "choice") {
    if (step.choices?.some((choice) => (choice.value ?? choice.label) === answer)) return true;
    if (step.allowCustomAnswer === false) return false;
  }
  return answer.trim().length > 0;
}

export const ActionRecommendation = Schema.Struct({
  optionId: Schema.optionalKey(Schema.String),
  rationale: Schema.String,
  suggestedRule: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ActionRecommendation = typeof ActionRecommendation.Type;

export const ReportItemSelection = Schema.Struct({
  resultId: TrimmedNonEmptyString,
  revision: NonNegativeInt,
  itemIds: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
});
export type ReportItemSelection = typeof ReportItemSelection.Type;

/** A user-confirmed restart groups the selected items by current report revision. */
export const ReportRestartSelections = Schema.Array(ReportItemSelection).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);

export const ActionResolution = Schema.Struct({
  optionId: Schema.optionalKey(Schema.String),
  /** Exact report items the user selected when applying this decision. */
  stopItems: Schema.optionalKey(Schema.Array(ReportItemSelection).check(Schema.isMinLength(1))),
  answers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  note: Schema.optionalKey(Schema.String),
  rationale: Schema.optionalKey(Schema.String),
  savedRule: Schema.optionalKey(Schema.String),
  sideChatNote: Schema.optionalKey(Schema.String),
  /** Locale of Echo-generated decision copy shown when this choice was saved. */
  locale: Schema.optionalKey(Schema.Literals(["en", "fr"])),
});
export type ActionResolution = typeof ActionResolution.Type;

export const ActionUndo = Schema.Struct({
  description: Schema.String,
  instruction: Schema.optionalKey(Schema.String),
  undoneAt: Schema.optionalKey(IsoDateTime),
});
export type ActionUndo = typeof ActionUndo.Type;

export const ActionAskExchange = Schema.Struct({
  id: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  answer: Schema.String,
  createdAt: IsoDateTime,
});
export type ActionAskExchange = typeof ActionAskExchange.Type;

export const ActionProposal = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("check"),
    checkId: GoalCheckId,
    expectedDigest: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("goal"),
    goalId: GoalId,
    operation: Schema.Literals(["pause", "resume", "delete"]),
    expectedDigest: TrimmedNonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("preference"), text: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literals(["ask_before_steering", "ask_before_merging"]) }),
  Schema.Struct({ kind: Schema.Literal("protect_branch"), branch: TrimmedNonEmptyString }),
]);
export type ActionProposal = typeof ActionProposal.Type;

export const Action = Schema.Struct({
  /** Latest non-retired delivery receipt. An answer with a receipt cannot be reopened. */
  deliveryId: Schema.optionalKey(Schema.String),
  proposal: Schema.optionalKey(ActionProposal),
  id: ActionId,
  spaceId: Schema.NullOr(SpaceId),
  checkId: Schema.NullOr(GoalCheckId),
  environmentId: Schema.NullOr(EnvironmentId),
  threadId: Schema.NullOr(ThreadId),
  source: ActionSource,
  sourceRef: Schema.NullOr(Schema.String),
  dedupeKey: TrimmedNonEmptyString,
  kind: ActionKind,
  rank: Schema.Int,
  // Supplied only for confirmed conversation language, never for a generated fallback.
  conversationLocale: Schema.optionalKey(Schema.Literals(["en", "fr"])),
  ask: TrimmedNonEmptyString,
  summary: Schema.String,
  options: Schema.Array(ActionOption),
  steps: Schema.Array(ActionStep),
  recommendation: Schema.NullOr(ActionRecommendation),
  evidence: Schema.Array(EvidenceBlock),
  effect: Schema.NullOr(EffectPayload),
  payloadDigest: Schema.NullOr(Schema.String),
  status: ActionStatus,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  resolvedBy: Schema.NullOr(ActionResolver),
  resolution: Schema.NullOr(ActionResolution),
  undo: Schema.NullOr(ActionUndo),
  sideChatThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  askHistory: Schema.optionalKey(Schema.Array(ActionAskExchange)),
  /** Store revision when the Action was first created. Used with thread move revisions. */
  createdRevision: Schema.optionalKey(NonNegativeInt),
  /** Present after a material edit to an authored review, including edits that reuse choice IDs. */
  reviewRevision: Schema.optionalKey(NonNegativeInt),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type Action = typeof Action.Type;

/** A gate decision authorizes one operation. Retiring a delivery must never
 * turn its approval back into a reusable question. */
export function isOperationApproval(action: Action): boolean {
  return (
    action.source === "orchestrator" &&
    action.effect != null &&
    action.dedupeKey.startsWith("effect:")
  );
}

/** Project selection is a separate, non-executable decision. Neither provider
 * text nor a coordinator-authored option can turn a reply into a launch. */
export function isProjectPicker(action: Action): boolean {
  return (
    action.source === "engine" &&
    action.kind === "input" &&
    !!action.sourceRef &&
    action.dedupeKey === `launch-picker:${action.sourceRef}` &&
    action.effect === null &&
    !action.options.some((option) => option.effect)
  );
}

export function isTargetGuidance(action: Action): boolean {
  return (
    action.source === "engine" &&
    action.kind === "failed" &&
    !!action.spaceId &&
    !!action.sourceRef &&
    action.dedupeKey.startsWith(`launch-guide:${action.spaceId}:${action.sourceRef}:`) &&
    action.effect === null
  );
}

/** The choice as shown to the person. An option ID can survive an edit. */
export const ReportDecisionContext = Schema.Struct({
  ask: Action.fields.ask,
  summary: Action.fields.summary,
  options: Action.fields.options,
  recommendation: Action.fields.recommendation,
});

export function reportDecisionContext({ ask, summary, options, recommendation }: Action) {
  return { ask, summary, options, recommendation };
}

export const ASSISTANCE_TTL_MS = 15 * 60_000;

/** Supervised consent runs from creation, including time spent snoozed or offline. */
export function assistanceExpiresAt(action: Pick<Action, "createdAt" | "effect">): number | null {
  return action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance
    ? Date.parse(action.createdAt) + ASSISTANCE_TTL_MS
    : null;
}

export function assistanceWindowClosed(deadline: number, now: number): boolean {
  // Fail closed on invalid dates and a clock that moved behind the request.
  return !(now >= deadline - ASSISTANCE_TTL_MS && now < deadline);
}

export function isWorkerRecovery(action: Action): boolean {
  return action.source === "engine" && action.dedupeKey.startsWith("worker-recovery:");
}

export function isRouteRecovery(action: Action): boolean {
  return action.source === "engine" && action.dedupeKey.startsWith("route-recovery:");
}

export function isRecoveryChoice(action: Action): boolean {
  return isWorkerRecovery(action) || isRouteRecovery(action);
}

export function acceptsRecoveryChoice(action: Action, resolution: ActionResolution): boolean {
  return (
    isRecoveryChoice(action) &&
    (resolution.optionId === "retry" || resolution.optionId === "dismiss") &&
    action.options.some((option) => option.id === resolution.optionId) &&
    Object.keys(resolution).every(
      (key) =>
        key === "optionId" ||
        (key === "locale" && (resolution.locale === "en" || resolution.locale === "fr")),
    )
  );
}

/** A recovery choice already resumed or retired the work it concerned. */
export function isResolvedRecovery(action: Action): boolean {
  return action.status === "resolved" && isRecoveryChoice(action);
}

/** Root also dismisses the notice when it acknowledges the response itself. */
export function isTerminalRecovery(action: Action): boolean {
  return isResolvedRecovery(action) || (action.status === "dismissed" && isRouteRecovery(action));
}

/** Live report details only. Do not copy these into Actions or notification text. */
export const RecoveryItemPreview = Schema.Struct({
  itemId: TrimmedNonEmptyString,
  kind: Schema.Literals(["task", "blocker", "decision", "review"]),
  context: Schema.Literals(["reported", "possible_example", "inferred", "observation"]),
  correction: Schema.optionalKey(
    Schema.Struct({
      excerpt: Schema.String,
      proposedReason: Schema.optionalKey(Schema.String),
      blockedBy: Schema.optionalKey(
        Schema.Literals(["operation", "decision", "run", "dependency", "ambiguous"]),
      ),
      prerequisites: Schema.Array(Schema.String),
      dependents: Schema.Array(Schema.String),
    }),
  ),
});
export type RecoveryItemPreview = typeof RecoveryItemPreview.Type;

/** Full recovery details are permission-checked at read time, outside the Action feed. */
export const RecoveryPage = Schema.Struct({
  version: TrimmedNonEmptyString,
  /** Detect a change of visible origins while paging without invalidating the decision. */
  visibility: TrimmedNonEmptyString,
  status: ActionStatus,
  reportCount: NonNegativeInt,
  itemCount: NonNegativeInt,
  unavailable: NonNegativeInt,
  unavailableAtDecision: Schema.optionalKey(NonNegativeInt),
  reports: Schema.Array(
    Schema.Struct({
      key: TrimmedNonEmptyString,
      title: Schema.String,
      environmentId: EnvironmentId,
      threadId: Schema.NullOr(ThreadId),
      items: Schema.Array(Schema.String),
      summary: Schema.String,
      previews: Schema.optionalKey(Schema.Array(RecoveryItemPreview)),
      correctionSource: Schema.optionalKey(
        Schema.Struct({
          resultId: TrimmedNonEmptyString,
          revision: NonNegativeInt,
          assignmentRevision: NonNegativeInt,
        }),
      ),
    }),
  ),
  next: Schema.NullOr(NonNegativeInt),
});
export type RecoveryPage = typeof RecoveryPage.Type;

/** Only explicit choices on ordinary coordinator questions can carry a report stop. */
export function isReportDecision(action: Action): boolean {
  return (
    action.spaceId !== null &&
    action.source === "orchestrator" &&
    (action.kind === "review" || action.kind === "input") &&
    !action.dedupeKey.startsWith("goal_proposal:") &&
    !action.proposal &&
    !action.deliveryId &&
    !action.effect &&
    action.steps.length === 0 &&
    action.options.length > 0 &&
    !action.options.some((option) => option.effect) &&
    new Set(action.options.map((option) => option.id)).size === action.options.length &&
    (action.status === "open" ||
      action.status === "snoozed" ||
      (action.status === "resolved" &&
        action.resolvedBy === "user" &&
        action.options.some((option) => option.id === action.resolution?.optionId)))
  );
}

/** Keep the same context on newly captured requests and previously saved
 * Actions. Match complete blocks, including commands spanning blank lines.
 * Only compare normalized copies, preserving the original formatting for display. */
export function actionSummaryContext(
  summary: string,
  rendered: readonly string[],
  steps: readonly ActionStep[],
): string {
  const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();
  const prompts = steps.map((step) => `[${step.heading}] ${step.question}`);
  const known = new Set(
    [
      ...rendered,
      ...prompts,
      prompts.join("\n"),
      ...(steps.length === 1 ? [steps[0]!.question] : []),
    ]
      .map(normalize)
      .filter(Boolean),
  );
  if (!summary.trim() || known.has(normalize(summary))) return "";

  const paragraphs = summary
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((text) => text.trim())
    .filter(Boolean);
  const normalized = paragraphs.map(normalize);
  const targets = [...known];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const key = normalized[i]!;
    let combined = key;
    let match = known.has(key) ? i : -1;
    for (let j = i + 1; j < paragraphs.length; j++) {
      if (!targets.some((target) => target.startsWith(combined + " "))) break;
      combined += " " + normalized[j]!;
      if (known.has(combined)) match = j;
    }
    if (match >= i) {
      i = match;
      continue;
    }
    const paragraph = paragraphs[i]!;
    if (seen.has(key) || paragraph.split(/\r?\n/u).every((line) => known.has(normalize(line))))
      continue;
    seen.add(key);
    kept.push(paragraph);
  }
  return kept.length === paragraphs.length ? summary : kept.join("\n\n");
}
