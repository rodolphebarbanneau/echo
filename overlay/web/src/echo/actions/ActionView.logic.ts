import type {
  Action,
  ActionId,
  ActionKind,
  ActionLocale,
  EffectPayload,
  IsoDateTime,
} from "@echo/contracts";
import {
  DEFAULT_ACTION_LOCALE,
  actionSummaryContext,
  acceptsRecoveryChoice,
  isRecoveryChoice,
  isWorkerRecovery,
  assistanceExpiresAt,
  deriveProviderInputAsk,
  formatPublicResolvedStepAnswers,
  formatStepAnswerValueForLocale,
  isManualSetupAction,
  isProjectPicker,
  isOperationApproval,
  isTargetGuidance,
  isTerminalRecovery,
  localizeSystemOptionLabel,
  pinnedResolutionLocale,
  publicActionResolution,
  scopedThreadIdentityKey,
} from "@echo/contracts";
import {
  actionEffectCopy,
  actionHistoryLabels,
  actionQuestionsCopy,
  actionToastCopy,
  missingContextCopy,
} from "./actionLocale";

/** Use the live subject for provider requests, falling back to the saved
 * identity when a worker has been archived or disconnected. */
export function actionTitleLookup(
  threads: readonly {
    readonly environmentId: string;
    readonly id: string;
    readonly title: string;
  }[],
) {
  const subjects = new Map(
    threads.map((thread) => [
      scopedThreadIdentityKey(thread.environmentId, thread.id),
      thread.title,
    ]),
  );
  return (action: Action) =>
    deriveProviderInputAsk(action, {
      subject:
        action.environmentId && action.threadId
          ? subjects.get(scopedThreadIdentityKey(action.environmentId, action.threadId))
          : null,
    });
}

export interface SnoozePreset {
  readonly id: string;
  readonly label: string;
  readonly timeLabel: string;
  readonly toastLabel: string;
  readonly snoozedUntil: IsoDateTime;
}

/** Supervised assistance expires before the first standard snooze preset. */
export function canSnoozeAction(action: Action | null): boolean {
  return (
    (action?.status === "open" || action?.status === "snoozed") &&
    assistanceExpiresAt(action) === null
  );
}

/** Only Echo can attach a settings destination. Neither thread text nor
 * provider-supplied labels can select a route or change the active scope. */
export function actionSettingsLink(
  action: Action,
  grants?: { settings: boolean; projects: boolean; machines: boolean },
) {
  if (action.source !== "engine") return null;
  if (isTargetGuidance(action)) {
    switch (action.sourceRef) {
      case "no_member":
      case "not_member":
      case "repository":
      case "unverified":
        return grants?.projects ? { hash: "space-projects", label: "Open Space Projects" } : null;
      case "access":
      case "source_control":
      case "offline":
        return grants?.machines ? { hash: "connections", label: "Open Environments" } : null;
      case "limit":
        return grants?.settings ? { hash: "space-budgets", label: "Open automation limits" } : null;
      default:
        return null;
    }
  }
  if (grants && !grants.settings) return null;
  if (action.sourceRef?.startsWith(`budget_daily:${action.spaceId ?? "root"}:`)) {
    return {
      hash: action.spaceId ? "space-budgets" : "root-budgets",
      label: "Open automation limits",
    };
  }
  if (!action.spaceId) return null;
  if (action.sourceRef === "review-model")
    return { hash: "space-review-model", label: "Open review model settings" };
  if (action.sourceRef === "worker-model")
    return { hash: "space-worker-model", label: "Open worker model settings" };
  return null;
}

export function actionKindLabel(action: Action): string {
  switch (action.kind) {
    case "approval":
      return "Approval";
    case "input":
      if (action.status === "open") return "Needs input";
      if (action.effect?.kind === "send_message") return "Follow-up";
      if (action.effect?.kind === "answer_request") return "Worker question";
      return "Input";
    case "review":
      return "Review";
    case "failed":
      return "Failed";
  }
}

export function actionKindBadgeVariant(kind: ActionKind): "warning" | "info" | "success" | "error" {
  switch (kind) {
    case "approval":
      return "warning";
    case "input":
      return "info";
    case "review":
      return "success";
    case "failed":
      return "error";
  }
}

export function actionKindPillClass(kind: ActionKind): string {
  switch (kind) {
    case "approval":
      return "border-warning/30 bg-warning/10 text-warning-foreground [&_svg]:text-warning";
    case "input":
      return "border-info/30 bg-info/10 text-info-foreground [&_svg]:text-info";
    case "review":
      return "border-success/30 bg-success/10 text-success-foreground [&_svg]:text-success";
    case "failed":
      return "border-error/30 bg-error/10 text-error-foreground [&_svg]:text-error";
  }
}

function formatClock24(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatCompactDayTime(target: Date, now: Date): string {
  const time = formatClock24(target);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return `Today ${time}`;

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tomorrow ${time}`;

  const dayStr = target.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${dayStr} · ${time}`;
}

export function buildBeforeDueSnoozePreset(
  now: Date,
  dueAt: IsoDateTime | null | undefined,
): SnoozePreset | null {
  if (!dueAt) return null;
  const dueMs = Date.parse(dueAt);
  if (Number.isNaN(dueMs) || dueMs <= now.getTime()) return null;
  const twoHoursBefore = dueMs - 2 * 60 * 60 * 1000;
  const targetMs =
    twoHoursBefore > now.getTime()
      ? twoHoursBefore
      : now.getTime() + Math.floor((dueMs - now.getTime()) / 2);
  if (targetMs <= now.getTime()) return null;
  const targetDate = new Date(targetMs);
  return {
    id: "before_due",
    label: "Before it is due",
    timeLabel: formatCompactDayTime(targetDate, now),
    toastLabel: "before it is due",
    snoozedUntil: targetDate.toISOString() as IsoDateTime,
  };
}

export function buildSnoozePresets(
  now = new Date(),
  options?: { readonly dueAt?: IsoDateTime | null | undefined },
): ReadonlyArray<SnoozePreset> {
  const in30m = new Date(now.getTime() + 30 * 60 * 1000);
  const in2h = new Date(now.getTime() + 2 * 60 * 60 * 1000);

  const presets: Array<SnoozePreset> = [
    {
      id: "30m",
      label: "In 30 minutes",
      timeLabel: formatClock24(in30m),
      toastLabel: `until ${formatClock24(in30m)}`,
      snoozedUntil: in30m.toISOString() as IsoDateTime,
    },
    {
      id: "2h",
      label: "In 2 hours",
      timeLabel: formatClock24(in2h),
      toastLabel: `until ${formatClock24(in2h)}`,
      snoozedUntil: in2h.toISOString() as IsoDateTime,
    },
  ];

  if (now.getHours() < 18) {
    const thisEvening = new Date(now);
    thisEvening.setHours(18, 0, 0, 0);
    if (thisEvening.getTime() > now.getTime()) {
      presets.push({
        id: "this_evening",
        label: "This evening",
        timeLabel: "18:00",
        toastLabel: "until 18:00",
        snoozedUntil: thisEvening.toISOString() as IsoDateTime,
      });
    }
  }

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);
  presets.push({
    id: "tomorrow_morning",
    label: "Tomorrow morning",
    timeLabel: "09:00",
    toastLabel: "until tomorrow at 09:00",
    snoozedUntil: tomorrowMorning.toISOString() as IsoDateTime,
  });

  const nextMonday = new Date(now);
  const daysUntilNextMonday = (8 - nextMonday.getDay()) % 7 || 7;
  nextMonday.setDate(nextMonday.getDate() + daysUntilNextMonday);
  nextMonday.setHours(9, 0, 0, 0);

  const weekdayShort = nextMonday.toLocaleDateString(undefined, { weekday: "short" });
  const dateShort = nextMonday.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  presets.push({
    id: "next_week",
    label: "Next week",
    timeLabel: `${weekdayShort}, ${dateShort} · 09:00`,
    toastLabel: `until ${weekdayShort} ${dateShort} at 09:00`,
    snoozedUntil: nextMonday.toISOString() as IsoDateTime,
  });

  const beforeDue = buildBeforeDueSnoozePreset(now, options?.dueAt);
  if (beforeDue) {
    presets.push(beforeDue);
  }

  return presets;
}

export function formatSnoozedUntilLabel(
  iso: IsoDateTime | null | undefined,
  now = new Date(),
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const target = new Date(ts);
  const time = formatClock24(target);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return `today at ${time}`;

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `tomorrow at ${time}`;

  const dayStr = target.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${dayStr} · ${time}`;
}

/** These decisions always require a deliberate choice. A T3-only step is never answered by Echo. */
/** Derive consent copy from the typed operation. Never expose a prompt,
 * request body, provider answer, or message as part of this summary. */
export function describeActionEffect(
  effect: EffectPayload,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  return actionEffectCopy(effect, locale);
}

function isPermissionOption(id: string | undefined) {
  return (
    id === "approve" ||
    id === "reject" ||
    id === "acceptForSession" ||
    id === "acceptAlways" ||
    id === "cancel"
  );
}

export function actionDecision(action: Action | null) {
  if (!action) return null;
  if (isProjectPicker(action)) return "project";
  if (isTargetGuidance(action)) return "guidance";
  if (isRecoveryChoice(action)) return "recovery";
  if (isManualSetupAction(action)) return "manual";
  if (
    action.source === "engine" &&
    action.kind === "failed" &&
    action.dedupeKey.startsWith("delivery:")
  )
    return "delivery";
  if (
    (action.source === "t3_request" || action.source === "t3_workflow") &&
    action.steps.some((step) => step.kind === "secret")
  ) {
    return "private";
  }
  if (action.steps.some((step) => step.kind === "native")) return "native";
  if (
    action.kind === "approval" &&
    (action.source === "t3_request" || action.source === "t3_workflow")
  )
    return action.options.some((option) => isPermissionOption(option.id)) ? "permission" : "native";
  if (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance)
    return "assistance";
  return action.proposal ? "proposal" : null;
}

export function isThreadDecision(decision: ReturnType<typeof actionDecision>) {
  return decision === "native" || decision === "private";
}

export function canAskAboutDecision(decision: ReturnType<typeof actionDecision>) {
  return (
    decision !== "manual" &&
    decision !== "delivery" &&
    decision !== "project" &&
    decision !== "guidance" &&
    !isThreadDecision(decision)
  );
}

export function canAskAboutAction(action: Action | null): boolean {
  return action?.status === "open" && canUseActionSideChat(action);
}

/** Expired supervised requests retain a transcript but cannot authorize a new turn. */
export function isAssistanceHistory(action: Action): boolean {
  return action.status === "expired" && assistanceExpiresAt(action) !== null;
}

export function canUseActionSideChat(action: Action): boolean {
  return (
    (action.kind !== "failed" || isRecoveryChoice(action)) &&
    !action.steps.some((step) => step.kind === "secret") &&
    canAskAboutDecision(actionDecision(action))
  );
}

/** Saving a preference is meaningful for repeatable decisions. A worker's
 * permission prompt and a one-off written answer cannot become a rule. */
export function canSaveActionRule(action: Action): boolean {
  return (
    action.status === "open" &&
    action.spaceId !== null &&
    !actionDecision(action) &&
    action.source === "orchestrator" &&
    action.kind !== "failed" &&
    (action.kind !== "input" || Boolean(action.recommendation?.suggestedRule?.trim()))
  );
}

export function actionQuestions(
  action: Action | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string[] {
  if (!action || !canAskAboutAction(action)) return [];
  const copy = actionQuestionsCopy(locale);
  if (isRecoveryChoice(action)) return [copy.recoveryRemaining, copy.recoveryClose];
  const questions = [];
  if (action.recommendation || action.options.some((option) => option.recommended))
    questions.push(copy.whyRecommended);
  if (action.kind === "approval" || action.kind === "review") questions.push(copy.whatIfDecline);
  if (
    action.kind === "approval" &&
    (action.effect || action.options.some((option) => option.effect))
  )
    questions.push(copy.whatIfApprove);
  if (questions.length === 0 && action.kind === "input") questions.push(copy.whatNeeded);
  return questions;
}

export function canReopenAction(action: Action): boolean {
  if (action.status !== "resolved" && action.status !== "dismissed") return false;
  if (isOperationApproval(action)) return false;
  if (action.deliveryId || action.resolution?.stopItems?.length || isTerminalRecovery(action))
    return false;
  if (
    action.source === "engine" &&
    action.checkId &&
    action.sourceRef === `verifier:${action.checkId}` &&
    action.resolution?.optionId === "mark_met"
  )
    return false;
  if (action.source === "orchestrator") {
    if (action.effect && !action.spaceId) return false;
    // Native request identifiers are opaque, even when they resemble internal keys.
    if (
      action.sourceRef === action.dedupeKey &&
      action.dedupeKey.startsWith("goal_proposal:") &&
      (action.resolution?.optionId === "accept_goal" ||
        action.resolution?.optionId === "dismiss_goal")
    )
      return false;
  }
  if (
    action.status === "resolved" &&
    action.source === "engine" &&
    action.dedupeKey.startsWith("wake_delivery:")
  )
    return false;
  const decision = actionDecision(action);
  return (
    !decision ||
    (action.status === "dismissed" && isWorkerRecovery(action)) ||
    (action.status === "dismissed" && (isThreadDecision(decision) || decision === "permission"))
  );
}

function recoveryEvidence(action: Action) {
  // Reading the same sources again only advances the provenance timestamp.
  return JSON.stringify(
    action.evidence.map(({ provenance, ...block }) => [
      block,
      provenance.environmentId,
      provenance.threadId,
      provenance.runId,
    ]),
  );
}

/** Option feedback is delayed briefly. Reject an earlier click if the
 * decision was replaced, settled elsewhere, or is already being submitted. */
export function canBeginAction(
  current: Action | null | undefined,
  scheduled: Action,
  pending: boolean,
): boolean {
  return (
    !pending &&
    current?.id === scheduled.id &&
    current.status === scheduled.status &&
    current.payloadDigest === scheduled.payloadDigest &&
    current.reviewRevision === scheduled.reviewRevision &&
    current.spaceId === scheduled.spaceId &&
    current.ask === scheduled.ask &&
    current.summary === scheduled.summary &&
    (!isWorkerRecovery(current) ||
      current.evidence === scheduled.evidence ||
      recoveryEvidence(current) === recoveryEvidence(scheduled)) &&
    current.recommendation?.suggestedRule === scheduled.recommendation?.suggestedRule &&
    (current.options === scheduled.options ||
      JSON.stringify(current.options) === JSON.stringify(scheduled.options)) &&
    current.createdAt === scheduled.createdAt
  );
}

export function acceptsActionReply(
  action: Action,
  reply: {
    readonly optionId?: string;
    readonly answers?: Record<string, string>;
    readonly note?: string;
  },
): boolean {
  const decision = actionDecision(action);
  if (!decision) {
    if (!isOperationApproval(action)) return true;
    return (
      (reply.optionId === "approve" || reply.optionId === "dismiss") &&
      action.options.some((option) => option.id === reply.optionId) &&
      reply.answers === undefined
    );
  }
  if (decision === "recovery") return acceptsRecoveryChoice(action, reply);
  if (isThreadDecision(decision) || reply.note !== undefined || reply.answers !== undefined)
    return false;
  const id = reply.optionId;
  if (!action.options.some((option) => option.id === id)) return false;
  if (decision === "project") return true;
  if (decision === "guidance") return id === "dismiss";
  if (decision === "delivery") return id === "inspect_delivery" || id === "dismiss";
  if (decision === "manual")
    return (
      id === "ready" || id === (action.dedupeKey.startsWith("handoff:") ? "blocked" : "dismiss")
    );
  if (decision === "permission") return isPermissionOption(id);
  return id === "approve" || id === "decline" || (decision === "assistance" && id === "manual");
}

export function resolveRecommendedOptionId(action: Action): string | null {
  if (actionDecision(action) || action.dedupeKey.startsWith("effect:")) return null;
  const fromRec = action.recommendation?.optionId;
  if (fromRec && action.options.some((o) => o.id === fromRec)) {
    return fromRec;
  }
  return action.options.find((o) => o.recommended)?.id ?? null;
}

export function workerCorrection(action: Action) {
  return canReopenAction(action) &&
    action.status === "resolved" &&
    action.resolvedBy === "echo" &&
    action.environmentId &&
    action.threadId &&
    !action.undo?.undoneAt
    ? action.undo?.instruction?.trim() || null
    : null;
}

export interface OptionDetailLine {
  readonly kind: "consequence" | "recommendation";
  readonly text: string;
}

export function optionDetailLines(
  action: Action,
  option: Action["options"][number],
): ReadonlyArray<OptionDetailLine> {
  const hint = option.hint?.trim();
  const rationale =
    resolveRecommendedOptionId(action) === option.id
      ? action.recommendation?.rationale.trim()
      : null;
  const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
  const unique = new Set([normalize(option.label)]);
  const lines: OptionDetailLine[] = [];
  for (const entry of [
    ...(hint ? [{ kind: "consequence" as const, text: hint }] : []),
    ...(rationale ? [{ kind: "recommendation" as const, text: rationale }] : []),
  ]) {
    if (!entry.text || unique.has(normalize(entry.text))) continue;
    unique.add(normalize(entry.text));
    lines.push(entry);
  }
  return lines;
}

export function optionDescription(action: Action, option: Action["options"][number]) {
  return optionDetailLines(action, option).map((line) => line.text);
}

/** Calm fallback when a pre-existing or external question omits context. Never invents facts. */
export function missingActionContextNote(
  action: Action | null,
  context: { readonly canOpenThread: boolean; readonly canAsk: boolean },
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string | null {
  if (!action) return null;
  if (
    actionDetailSummary(action) ||
    action.evidence.length > 0 ||
    actionDecision(action) !== null ||
    action.effect !== null ||
    action.steps.some(
      (step) =>
        Boolean(step.help?.trim() && step.help.trim() !== step.question.trim()) ||
        step.workerContext === true,
    )
  ) {
    return null;
  }
  const copy = missingContextCopy(locale);
  if (action.status === "open" || action.status === "snoozed") {
    if (context.canOpenThread && context.canAsk) return copy.openBoth;
    if (context.canOpenThread) return copy.openThread;
    if (context.canAsk) return copy.openAsk;
    return copy.openNone;
  }
  return context.canOpenThread ? copy.closedThread : copy.closedNone;
}

/** Report only what is confirmed after saving: never imply delivery or publication before confirmed. */
export function actionSavedToast(
  saved: Action,
  ask: string,
  reportNotice: {
    readonly title: string;
    readonly description?: string;
    readonly type: "success";
  } | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
) {
  if (reportNotice) return reportNotice;
  const copy = actionToastCopy(pinnedResolutionLocale(saved) ?? locale);
  if (isProjectPicker(saved))
    return saved.resolution?.optionId === "cancel"
      ? { title: copy.launchCancelledTitle, description: copy.launchCancelledDescription }
      : { title: copy.projectSelectedTitle, description: copy.projectSelectedDescription };
  if (saved.deliveryId) {
    return { title: copy.answerSavedTitle, description: copy.trackingDeliveryDescription };
  }
  if (saved.kind === "input" || saved.kind === "review") {
    return { title: copy.answerSavedTitle, description: ask, type: "success" as const };
  }
  return { title: copy.decisionRecordedTitle, description: ask, type: "success" as const };
}

/** Never turn a bare Enter into approval or an arbitrary first answer. */
export function keyboardDefault(action: Action) {
  if (
    action.status !== "open" ||
    action.kind !== "input" ||
    action.source !== "orchestrator" ||
    action.dedupeKey.startsWith("goal_proposal:") ||
    action.steps.length ||
    action.effect ||
    action.options.some((option) => option.effect)
  )
    return null;
  return resolveRecommendedOptionId(action);
}

export type ActionAutomation = "running" | "stopping" | "paused";

export function optionOnHold(
  action: Action,
  option: Action["options"][number],
  automation: ActionAutomation,
): boolean {
  if (isProjectPicker(action)) return automation !== "running" && option.id !== "cancel";
  if (automation === "running" || !option.effect) return false;
  return !(
    automation === "paused" &&
    actionDecision(action) === "permission" &&
    option.effect.kind === "answer_request" &&
    option.effect.decision === option.id &&
    (option.id === "reject" || option.id === "cancel")
  );
}

export function getAdjacentActionId(
  actions: ReadonlyArray<Action>,
  currentId: string | null,
  direction: 1 | -1,
): string | null {
  if (actions.length === 0) return null;
  if (!currentId) return actions[0]?.id ?? null;
  const idx = actions.findIndex((a) => a.id === currentId);
  if (idx === -1) return actions[0]?.id ?? null;
  const nextIdx = (idx + direction + actions.length) % actions.length;
  return actions[nextIdx]?.id ?? null;
}

export function getNextActionAfterRemoval(
  openActions: ReadonlyArray<Action>,
  removedActionId: ActionId,
  eligible: ReadonlyArray<Action> = openActions,
): ActionId | null {
  const available = new Set(eligible.map((action) => action.id));
  available.delete(removedActionId);
  const index = openActions.findIndex((action) => action.id === removedActionId);
  // Preserve the reader's place even if neighbors disappear or priorities change.
  for (let i = index + 1; i < openActions.length; i++) {
    const id = openActions[i]!.id;
    if (available.has(id)) return id;
  }
  for (let i = index - 1; i >= 0; i--) {
    const id = openActions[i]!.id;
    if (available.has(id)) return id;
  }
  return available.values().next().value ?? null;
}

export interface FormattedResolvedAnswer {
  readonly id: string;
  readonly heading: string;
  readonly answer: string;
}

export function resolveAttachedExchangeId(
  history: ReadonlyArray<{ readonly id: string; readonly answer: string }>,
  attachedId: string | null,
  attachedNote: string | null | undefined,
): string | null {
  if (attachedNote === undefined) return attachedId;
  if (attachedNote === null) return null;
  if (history.some((item) => item.id === attachedId && item.answer === attachedNote)) {
    return attachedId;
  }
  // Older Masters omit exchange IDs from the RPC response. The live feed replaces
  // the temporary ID, so match at most one answer when reconciling that response.
  return history.find((item) => item.answer === attachedNote)?.id ?? null;
}

/**
 * Formats multi-step `resolution.answers` in step order using each step's heading
 * and friendly confirm labels ("Confirmed" / "Declined", or localized equivalent).
 */
export function formatResolvedAnswers(
  action: Action,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): ReadonlyArray<FormattedResolvedAnswer> {
  if (isManualSetupAction(action)) return [];
  const effectiveLocale = pinnedResolutionLocale(action) ?? locale;
  const formatted = formatPublicResolvedStepAnswers(action);
  if (effectiveLocale === "en") return formatted;
  const rawAnswers = publicActionResolution(action)?.answers;
  if (!rawAnswers) return formatted;
  const stepsById = new Map(action.steps.map((step) => [step.id, step]));
  return formatted.map((entry) => {
    const step = stepsById.get(entry.id);
    const raw = rawAnswers[entry.id];
    if (!step || typeof raw !== "string") return entry;
    return { ...entry, answer: formatStepAnswerValueForLocale(step, raw, effectiveLocale) };
  });
}

/** Follow-up summaries can be shortened for the queue. Show the complete
 * message in detail when the summary is an excerpt, preserving custom text. */
export function actionDetailSummary(action: Action): string {
  const { summary, effect } = action;
  if (!summary) return "";
  if (effect?.kind !== "send_message") {
    // Older worker reports copied the same excerpt into their summary, and older
    // native requests duplicated the ask, command, or serialized step prompts.
    // Keep verified sources and distinct context while omitting exact repetitions.
    const rendered = [action.ask];
    for (const block of action.evidence) {
      if (block.kind === "command") rendered.push(block.command);
      if (block.kind === "excerpt")
        rendered.push(block.markdown, `${block.title} · ${block.markdown}`);
    }
    return actionSummaryContext(summary, rendered, action.steps);
  }
  if (effect.message.startsWith(summary)) return effect.message;
  const gate = summary.lastIndexOf("\n\nPolicy gate: ");
  if (gate > 0 && effect.message.startsWith(summary.slice(0, gate))) {
    return effect.message + summary.slice(gate);
  }
  return summary;
}

export function deliverySource(
  action: Action,
  actions: ReadonlyMap<ActionId, Action>,
): Action | null {
  if (actionDecision(action) !== "delivery" || !action.sourceRef) return null;
  const original = actions.get(action.sourceRef as ActionId);
  return original && original.id !== action.id && original.spaceId === action.spaceId
    ? original
    : null;
}

export function resolvedOptionLabel(action: Action, locale?: ActionLocale): string | undefined {
  const optionId = action.resolution?.optionId;
  if (!optionId) return undefined;
  const option = action.options.find((item) => item.id === optionId);
  if (!option) return undefined;
  const effectiveLocale = pinnedResolutionLocale(action) ?? locale;
  const label = effectiveLocale
    ? localizeSystemOptionLabel(action, option, effectiveLocale)
    : option.label;
  if (isProjectPicker(action) && option.hint) return label + " · " + option.hint;
  const launch = action.effect;
  if (launch?.kind === "launch_thread" && launch.checkoutDigest && launch.checkoutLabel)
    return label + " · " + launch.checkoutLabel;
  return label;
}

export function decisionHistoryLabel(action: Action): string {
  if (action.status === "expired") return "Expired";
  if (action.status === "dismissed") return "Dismissed";
  if (action.resolvedBy === "echo") return "By Echo";
  if (action.resolvedBy === "user") return "By you";
  return "Resolved";
}

function automaticOutcome(action: Action, locale: ActionLocale): string {
  const labels = actionHistoryLabels(locale);
  switch (action.effect?.kind) {
    case "send_message":
      return labels.followUpSent;
    case "answer_request":
      return labels.replySent;
    case "merge_pr":
      return labels.prMerged;
    default:
      return labels.handledForYou;
  }
}

/** Details already display the summary above the decision. Some automatic
 * decisions also store that text as the note for use in history lists. */
export function formatActionResolution(
  action: Action | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
) {
  if (action?.status !== "resolved") return { headline: null, rationale: null, answers: [] };
  const effectiveLocale = pinnedResolutionLocale(action) ?? locale;
  const labels = actionHistoryLabels(effectiveLocale);
  if (isManualSetupAction(action))
    return {
      headline: resolvedOptionLabel(action, effectiveLocale) ?? labels.resolvedFallback,
      rationale: null,
      answers: [],
    };
  const answers = formatResolvedAnswers(action, effectiveLocale);
  const automatic = action.resolvedBy === "echo";
  const summary = action.summary.trim();
  const resolution = publicActionResolution(action);
  const note = resolution?.note?.trim();
  const headline =
    resolvedOptionLabel(action, effectiveLocale) ||
    (note && (!automatic || note !== summary) ? note : null) ||
    (answers.length > 0
      ? labels.answeredSteps(answers.length)
      : automatic
        ? automaticOutcome(action, effectiveLocale)
        : labels.answeredFallback);
  const rationale = resolution?.rationale?.trim();
  return {
    headline,
    rationale: rationale && rationale !== headline && rationale !== summary ? rationale : null,
    answers,
  };
}

/**
 * Truncates markdown excerpts without leaving unclosed fenced code blocks (` ``` ` or `~~~`).
 */
export function truncateMarkdownSafely(
  markdown: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (markdown.length <= maxChars) {
    return { text: markdown, truncated: false };
  }

  let cut = markdown.slice(0, maxChars);
  const lastNewline = cut.lastIndexOf("\n");
  if (lastNewline >= Math.floor(maxChars * 0.6)) {
    cut = cut.slice(0, lastNewline);
  }
  cut = cut.trimEnd();

  // Track open fenced code block state line by line
  let openFenceChar: "`" | "~" | null = null;
  let openFenceLen = 0;
  let openFenceLineIndex = -1;
  const lines = cut.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match?.[1]) continue;
    const fence = match[1];
    const ch = fence[0] as "`" | "~";
    const rest = (match[2] ?? "").trim();

    if (openFenceChar === null) {
      openFenceChar = ch;
      openFenceLen = fence.length;
      openFenceLineIndex = i;
    } else if (ch === openFenceChar && fence.length >= openFenceLen && rest.length === 0) {
      openFenceChar = null;
      openFenceLen = 0;
      openFenceLineIndex = -1;
    }
  }

  if (openFenceChar !== null) {
    const linesInsideFence = lines.length - 1 - openFenceLineIndex;
    if (linesInsideFence <= 0) {
      // Opening fence landed right at the truncation boundary — drop it cleanly
      const beforeFence = lines.slice(0, openFenceLineIndex).join("\n").trimEnd();
      return { text: beforeFence ? `${beforeFence}\n\n…` : "…", truncated: true };
    }
    const closingFence = openFenceChar.repeat(openFenceLen);
    return { text: `${cut}\n${closingFence}\n\n…`, truncated: true };
  }

  return { text: `${cut}…`, truncated: true };
}
