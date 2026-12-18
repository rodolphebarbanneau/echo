import { boundedWorkerRead } from "./WorkerOperations.ts";
import {
  ActionStep,
  EvidenceReference,
  ReportIntent,
  ReportItemSelection,
  actionSummaryContext,
  isRepeatedDecisionText,
  isReportDecision,
  isProjectPicker,
  isTargetGuidance,
  isIssueDraftAction,
  isManualSetupAction,
  VerifierConfig,
  type Action,
  type ActionId,
  type ActionOption,
  type ActionRecommendation,
  type SpaceId,
  type EnvironmentId,
  type EvidenceBlock,
  type GoalCheckId,
  type GoalId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import {
  proposeAssistance,
  proposeCheckDecision,
  proposeGoalChange,
  proposeRule,
} from "../engine/ActionProposals.ts";
import {
  isAssistanceViewDiagnostic,
  isSupervisedAssistanceThread,
} from "../engine/assistanceDiagnostics.ts";
import { enforceEvidenceByteCap } from "../evidence/EvidenceResolver.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import { newId, canonicalJson, sha256Hex } from "../recordIdentity.ts";
import {
  assertCheckInSpace,
  assertMemberInSpace,
  assertThreadInSpace,
  requireSpaceScope,
  requireNonEmptyString,
  requireString,
  requireEnum,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

const isReportIntent = Schema.is(ReportIntent);

/**
 * Validates orchestrator-supplied ActionOption entries, requiring a distinct consequence hint for
 * each option and stripping any `effect` payload so an orchestrator can never smuggle un-gated
 * side effects onto user option buttons.
 */
function readOrchestratorOptions(raw: unknown, ask: string): Array<ActionOption> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error(
      'Invalid argument "options" (expected an array of options with id, label, and hint).',
    );
  }
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const out: Array<ActionOption> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error('Invalid entry in "options" (expected an object with id, label, and hint).');
    }
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    if (!id || !label) {
      throw new Error('Each option in "options" must include a non-empty "id" and "label".');
    }
    const normalizedLabel = label.normalize("NFKC").toLowerCase();
    if (seenIds.has(id) || seenLabels.has(normalizedLabel)) {
      throw new Error('Each option in "options" must have a unique "id" and "label".');
    }
    const hint = typeof obj.hint === "string" ? obj.hint.trim() : "";
    if (!hint) {
      throw new Error(
        'Each option in "options" must include a non-empty "hint" explaining what choosing it changes (its consequence).',
      );
    }
    if (isRepeatedDecisionText(hint, [label, ask])) {
      throw new Error(
        'Each option "hint" must explain what choosing that option changes rather than repeating its label or the question.',
      );
    }
    const reportIntent = obj.reportIntent;
    if (reportIntent !== undefined && !isReportIntent(reportIntent)) {
      throw new Error('Expected "reportIntent" to be answer, stop, restart or suppress_reminders.');
    }
    seenIds.add(id);
    seenLabels.add(normalizedLabel);
    out.push({
      id,
      label,
      hint,
      ...(reportIntent === undefined ? {} : { reportIntent }),
      ...(typeof obj.recommended === "boolean" ? { recommended: obj.recommended } : {}),
      ...(typeof obj.replyTemplate === "string" ? { replyTemplate: obj.replyTemplate } : {}),
    });
  }
  return out;
}

const isActionSteps = Schema.is(Schema.Array(ActionStep));
const isBlockedItems = Schema.is(
  Schema.Array(
    Schema.Struct({
      ...ReportItemSelection.fields,
      reason: Schema.String.check(Schema.isMinLength(12), Schema.isMaxLength(500)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(80)),
);
const isEvidenceReferences = Schema.is(Schema.Array(EvidenceReference));
const isVerifierConfig = Schema.is(VerifierConfig);

function evidenceSummaryTexts(blocks: ReadonlyArray<EvidenceBlock>): string[] {
  const texts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "command") texts.push(block.command);
    else if (block.kind === "excerpt") {
      texts.push(block.title, block.markdown, `${block.title} · ${block.markdown}`);
    } else if (block.kind === "note") {
      texts.push(block.title, block.body, `${block.title} ${block.body}`);
    }
  }
  return texts;
}

const SCOPE_CARDINALS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  onze: 11,
  douze: 12,
};

const SCOPE_NOUN_FAMILY: Record<string, string> = {
  entry: "item",
  entries: "item",
  entrée: "item",
  entrées: "item",
  item: "item",
  items: "item",
  élément: "item",
  éléments: "item",
  example: "item",
  examples: "item",
  exemple: "item",
  exemples: "item",
  extract: "item",
  extracts: "item",
  extrait: "item",
  extraits: "item",
  report: "report",
  reports: "report",
  rapport: "report",
  rapports: "report",
  task: "task",
  tasks: "task",
  tâche: "task",
  tâches: "task",
  blocker: "blocker",
  blockers: "blocker",
  blocage: "blocker",
  blocages: "blocker",
  decision: "decision",
  decisions: "decision",
  décision: "decision",
  décisions: "decision",
  question: "decision",
  questions: "decision",
  file: "file",
  files: "file",
  fichier: "file",
  fichiers: "file",
  issue: "issue",
  issues: "issue",
  ticket: "issue",
  tickets: "issue",
  change: "change",
  changes: "change",
  modification: "change",
  modifications: "change",
  check: "check",
  checks: "check",
  vérification: "check",
  vérifications: "check",
  contrôle: "check",
  contrôles: "check",
  branch: "branch",
  branches: "branch",
  branche: "branch",
};

const SCOPE_PREFIX_EXCLUDED =
  /(?:^|[\s([{"'«“])(?:only|at\s+least|at\s+most|up\s+to|over|under|nearly|about|around|another|extra|additional|other|more|plus|first|last|next|previous|prior|already|among|seulement|au\s+moins|au\s+plus|jusqu['’]à|environ|autre|autres|encore|déjà|sur|parmi|premier|premiers|première|premières|dernier|derniers|dernière|dernières|prochain|prochains|prochaine|prochaines)\s*$/iu;

const SCOPE_DELTA_OR_BREAK_WORD =
  /^(?:more|additional|extra|other|further|new|added|newly|supplémentaires?|autres?|nouveau|nouveaux|nouvelles?|ajoutée?s?|of|out|sur|parmi|des|to|à|in|dans|on|from|de|for|pour|with|avec|without|sans|and|et|or|ou)$/iu;

const SCOPE_AFTER_EXCLUDED =
  /^\s+(?:more|additional|extra|supplémentaires?|de\s+plus|en\s+plus|ajoutée?s?|of(?:\s+the)?|out\s+of|sur|parmi|des)\b/iu;

function extractScopeCounts(text: string): Map<string, Set<number>> {
  const counts = new Map<string, Set<number>>();
  const pattern =
    /(?<![\p{L}\p{N}.-])(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|deux|trois|quatre|cinq|sept|huit|neuf|dix|onze|douze)\b((?:\s+[\p{L}\p{N}'’-]+){1,3})/giu;
  for (const match of text.matchAll(pattern)) {
    const rawNumber = match[1]!.toLowerCase();
    const count = /^\d+$/u.test(rawNumber)
      ? Number.parseInt(rawNumber, 10)
      : SCOPE_CARDINALS[rawNumber];
    if (!count || count < 1) continue;
    const prefix = text.slice(0, match.index);
    if (SCOPE_PREFIX_EXCLUDED.test(prefix)) continue;

    const tail = match[2]!;
    const wordMatches = [...tail.matchAll(/[\p{L}\p{N}'’-]+/gu)];
    for (const token of wordMatches) {
      const normalized = token[0]!.toLowerCase().replace(/^['’-]+|['’-]+$/gu, "");
      const family = SCOPE_NOUN_FAMILY[normalized];
      if (family) {
        const nounEnd = match.index + match[1]!.length + token.index + token[0]!.length;
        if (!SCOPE_AFTER_EXCLUDED.test(text.slice(nounEnd))) {
          let set = counts.get(family);
          if (!set) {
            set = new Set<number>();
            counts.set(family, set);
          }
          set.add(count);
        }
        break;
      }
      if (SCOPE_DELTA_OR_BREAK_WORD.test(normalized)) break;
    }
  }
  return counts;
}

function assertConsistentScope(ask: string, summary: string): void {
  const askCounts = extractScopeCounts(ask);
  if (askCounts.size === 0) return;
  const summaryCounts = extractScopeCounts(summary);
  for (const [family, expected] of askCounts) {
    if (expected.size !== 1) continue;
    const observed = summaryCounts.get(family);
    if (!observed || observed.size !== 1) continue;
    const askCount = expected.values().next().value;
    const summaryCount = observed.values().next().value;
    if (askCount !== summaryCount) {
      throw new Error(
        'Scope mismatch: "ask" and "summary" state different counts for the same scope. Update ask, summary, and options together so they match.',
      );
    }
  }
}

function isEditableAuthoredOptions(existing: Action): boolean {
  return (
    existing.source === "orchestrator" &&
    existing.effect === null &&
    !existing.options.some((option) => option.effect !== undefined) &&
    !existing.sourceRef?.startsWith("goal_proposal:") &&
    !existing.sourceRef?.startsWith("verifier:")
  );
}

function isEditableOpenReview(existing: Action): boolean {
  return (
    isEditableAuthoredOptions(existing) &&
    existing.kind === "review" &&
    existing.status === "open" &&
    !existing.deliveryId &&
    !existing.dedupeKey.startsWith("goal_proposal:")
  );
}

function assertReviewRevision(existing: Action, rawExpected: unknown): void {
  const currentRevision = existing.reviewRevision ?? 0;
  if (rawExpected !== undefined) {
    if (typeof rawExpected !== "number" || !Number.isInteger(rawExpected) || rawExpected < 0) {
      throw new Error(
        'Invalid argument "expectedReviewRevision" (expected a non-negative integer from echo_read_action).',
      );
    }
    if (rawExpected !== currentRevision) {
      throw new Error("The review changed. Read the latest Action before editing.");
    }
    return;
  }
  const editableOptions = isEditableAuthoredOptions(existing);
  const authoredReview =
    editableOptions &&
    existing.kind === "review" &&
    !existing.deliveryId &&
    !existing.dedupeKey.startsWith("goal_proposal:");
  if (authoredReview || (editableOptions && currentRevision > 0)) {
    throw new Error(
      'Pass "expectedReviewRevision" from echo_read_action when editing an authored review or revised decision.',
    );
  }
}

function validateActionSummary(
  rawSummary: string,
  input: {
    readonly ask: string;
    readonly options: ReadonlyArray<ActionOption>;
    readonly steps: ReadonlyArray<ActionStep>;
    readonly evidence: ReadonlyArray<EvidenceBlock>;
  },
): string {
  const trimmed = rawSummary.trim();
  if (!trimmed) {
    throw new Error(
      'Provide a non-empty "summary" explaining the relevant facts, why this decision is needed now, what step is blocked, and who acts next (or state explicitly what is unknown).',
    );
  }
  const evidenceTexts = evidenceSummaryTexts(input.evidence);
  const known = [
    input.ask,
    ...input.options.map((option) => option.label),
    ...input.steps.flatMap((step) => [step.question, `[${step.heading}] ${step.question}`]),
    ...evidenceTexts,
  ];
  if (
    isRepeatedDecisionText(trimmed, known) ||
    actionSummaryContext(trimmed, [input.ask, ...evidenceTexts], input.steps).trim().length === 0
  ) {
    throw new Error(
      'Provide distinct context in "summary" explaining what happened, why a decision is needed now, what is blocked, and who acts next, rather than repeating the question, options, or attached evidence.',
    );
  }
  return trimmed;
}

function readActionSteps(raw: unknown, ask: string, summary?: string): ReadonlyArray<ActionStep> {
  if (raw === undefined) return [];
  if (
    !isActionSteps(raw) ||
    new Set(raw.map((step) => step.id)).size !== raw.length ||
    raw.some(
      (step) =>
        step.kind === "native" ||
        (step.kind === "choice" && step.allowCustomAnswer === false && !step.choices?.length),
    )
  ) {
    throw new Error("Expected valid Action steps with unique IDs.");
  }
  for (const step of raw) {
    if (step.workerContext !== undefined) {
      throw new Error('Invalid steps: "workerContext" is reserved for verified worker reports.');
    }
    if (step.kind !== "secret") {
      if (step.help !== undefined) {
        if (!step.help.trim() || isRepeatedDecisionText(step.help, [step.question, step.heading])) {
          throw new Error(
            'Invalid steps: step "help" must add context for that decision rather than being blank or repeating the question.',
          );
        }
      }
      if (raw.length > 1) {
        if (!step.help?.trim()) {
          throw new Error(
            'Invalid steps: when asking multiple decisions, include per-step "help" explaining the context for each step.',
          );
        }
        if (summary && isRepeatedDecisionText(step.help, [summary, step.question, step.heading])) {
          throw new Error(
            'Invalid steps: each step "help" must add context specific to that decision rather than repeating the shared summary.',
          );
        }
      }
    }
    if (step.choices?.length) {
      const seenLabels = new Set<string>();
      const seenValues = new Set<string>();
      for (const choice of step.choices) {
        const normalizedLabel = choice.label.normalize("NFKC").trim().toLowerCase();
        const choiceVal = choice.value ?? choice.label;
        if (seenLabels.has(normalizedLabel) || seenValues.has(choiceVal)) {
          throw new Error("Invalid steps: each choice must have a distinct label and value.");
        }
        seenLabels.add(normalizedLabel);
        seenValues.add(choiceVal);
        const hint = choice.hint?.trim() ?? "";
        if (!hint) {
          throw new Error(
            'Invalid steps: each choice must include a non-empty "hint" explaining what choosing it changes.',
          );
        }
        if (isRepeatedDecisionText(hint, [choice.label, step.question, ask])) {
          throw new Error(
            'Invalid steps: each choice "hint" must explain its consequence rather than repeating its label or the question.',
          );
        }
      }
    }
  }
  return raw;
}

function readActionRecommendation(
  raw: unknown,
  options: ReadonlyArray<ActionOption>,
  ask: string,
): ActionRecommendation | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error('Invalid argument "recommendation" (expected an object with rationale).');
  }
  const obj = raw as Record<string, unknown>;
  const rationale = typeof obj.rationale === "string" ? obj.rationale.trim() : "";
  if (!rationale) {
    throw new Error(
      'Provide a non-empty "recommendation.rationale" explaining the tradeoff behind the recommendation.',
    );
  }
  let optionId: string | undefined;
  if (obj.optionId !== undefined) {
    if (typeof obj.optionId !== "string" || !obj.optionId.trim()) {
      throw new Error('Invalid "recommendation.optionId" (expected a non-empty option ID).');
    }
    optionId = obj.optionId.trim();
  }
  const matched = optionId ? options.find((option) => option.id === optionId) : undefined;
  if (optionId !== undefined && !matched) {
    throw new Error('Invalid "recommendation.optionId": must match one of the listed options.');
  }
  if (
    isRepeatedDecisionText(rationale, [
      ask,
      ...(matched ? [matched.label, ...(matched.hint ? [matched.hint] : [])] : []),
    ])
  ) {
    throw new Error(
      'Explain the tradeoff in "recommendation.rationale" separately from the question, option label, and consequence hint.',
    );
  }
  let suggestedRule: string | undefined;
  if (obj.suggestedRule !== undefined) {
    if (typeof obj.suggestedRule !== "string" || !obj.suggestedRule.trim()) {
      throw new Error('Invalid "recommendation.suggestedRule" (expected a non-empty string).');
    }
    suggestedRule = obj.suggestedRule.trim();
  }
  return {
    ...(optionId === undefined ? {} : { optionId }),
    rationale,
    ...(suggestedRule === undefined ? {} : { suggestedRule }),
  };
}

export function createProposalTools({
  store,
  dispatcher,
  evidence,
  actionFactory,
  ensureHelperProject,
  mirror,
  threads,
}: Pick<
  ToolServices,
  | "store"
  | "dispatcher"
  | "evidence"
  | "actionFactory"
  | "ensureHelperProject"
  | "mirror"
  | "threads"
>) {
  function requireEditableAction(scopeId: SpaceId, actionId: ActionId): Action {
    const action = store.actions.getAction(actionId);
    if (!action || action.spaceId !== scopeId) {
      throw new Error(`Scope violation: Action "${actionId}" is outside space scope "${scopeId}".`);
    }
    if (action.status !== "open" && action.status !== "snoozed") {
      throw new Error(`Action "${actionId}" is already ${action.status}.`);
    }
    if (
      action.proposal ||
      isProjectPicker(action) ||
      isTargetGuidance(action) ||
      isIssueDraftAction(action) ||
      isManualSetupAction(action) ||
      (action.source === "orchestrator" &&
        (action.kind === "approval" ||
          action.effect ||
          action.deliveryId ||
          action.options.some((option) => option.effect) ||
          action.sourceRef?.startsWith("goal_proposal:") ||
          action.sourceRef?.startsWith("verifier:"))) ||
      action.effect?.kind === "launch_thread" ||
      action.effect?.kind === "settle_thread" ||
      ((action.source === "t3_request" || action.source === "t3_workflow") &&
        action.kind === "approval") ||
      action.steps.some((step) => step.kind === "secret" || step.kind === "native")
    ) {
      throw new Error("This protected Action cannot be edited by an orchestrator.");
    }
    return action;
  }

  function readActionTarget(scopeId: SpaceId, args: Record<string, unknown>) {
    const checkId =
      args.checkId === undefined ? null : (requireNonEmptyString(args, "checkId") as GoalCheckId);
    if (checkId) assertCheckInSpace(store, scopeId, checkId);
    if (args.environmentId === undefined && args.threadId === undefined) {
      return { checkId, environmentId: null, threadId: null };
    }
    const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
    const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
    assertThreadInSpace(store, scopeId, environmentId, threadId);
    return { checkId, environmentId, threadId };
  }

  function assertNoViewerDiagnostics(
    spaceId: SpaceId,
    proposal: Pick<Action, "ask" | "options" | "steps" | "evidence" | "environmentId" | "threadId">,
    source: { blockedItems?: unknown; actionId?: ActionId },
  ) {
    const { ask, options, steps, evidence, environmentId, threadId } = proposal;
    if (
      !isAssistanceViewDiagnostic(
        ask,
        options.map((option) => option.label),
      ) &&
      !steps.some((step) =>
        isAssistanceViewDiagnostic(
          step.question,
          step.choices?.map((choice) => choice.label),
        ),
      )
    )
      return;

    const isHelper = (env: EnvironmentId, thread: ThreadId) =>
      isSupervisedAssistanceThread(store, spaceId, env, thread);
    const targetHelper =
      environmentId && threadId
        ? isHelper(environmentId, threadId)
        : store
            .listManagedThreads(spaceId)
            .some(
              (thread) =>
                thread.managed &&
                thread.purpose === "helper" &&
                isHelper(thread.environmentId, thread.threadId),
            );
    if (
      targetHelper ||
      evidence.some(
        ({ provenance }) =>
          provenance.environmentId &&
          provenance.threadId &&
          isHelper(provenance.environmentId, provenance.threadId),
      ) ||
      (isBlockedItems(source.blockedItems) &&
        source.blockedItems.some(({ resultId }) => {
          const report = dispatcher.inbox.read(spaceId, resultId);
          return isHelper(report.environmentId, report.threadId);
        })) ||
      (source.actionId && dispatcher.inbox.hasSupervisedDependency(spaceId, source.actionId))
    ) {
      throw new Error(
        "Do not ask the user to diagnose the shared view. Inspect assistanceStatus from echo_read_worker_result or echo_read_thread first, then state the affected task, last verified state, and one available next step.",
      );
    }
  }

  function readProposedCheck(scopeId: SpaceId, args: Record<string, unknown>) {
    const text = requireNonEmptyString(args, "text");
    const decider = requireEnum(args, "decider", ["echo", "human"] as const);
    const verifierConfig = args.verifierConfig ?? { kind: "none" };
    if (!isVerifierConfig(verifierConfig)) throw new Error("Invalid verifierConfig.");
    if (verifierConfig.kind !== "none") {
      assertMemberInSpace(store, scopeId, verifierConfig.environmentId, verifierConfig.projectId);
    } else if (decider === "echo") {
      throw new Error("An Echo-decided check requires a verifier.");
    }
    if (args.expectedProof != null && typeof args.expectedProof !== "string")
      throw new Error("Expected text for expectedProof.");
    return {
      text,
      decider,
      verifierConfig,
      expectedProof: args.expectedProof ?? null,
    };
  }

  function readEvidenceRefs(scopeId: SpaceId, raw: unknown, token: string) {
    if (raw === undefined) raw = [];
    if (!isEvidenceReferences(raw))
      throw new Error(
        "Invalid evidence reference in evidenceRefs. For a worker reply supply kind thread_excerpt, environmentId, threadId and optionally runId.",
      );
    const refs = raw;
    const checks = refs.map((ref) => {
      if (ref.kind === "thread_diff" || ref.kind === "thread_excerpt") {
        const { environmentId, threadId } = ref;
        const owner = store.getThreadAssignment(environmentId, threadId);
        let observedRunId: RunId | undefined;
        return (actualRunId?: RunId) => {
          const shell = mirror?.getThreadShell(environmentId, threadId) ?? null;
          if (actualRunId) observedRunId = actualRunId;
          const runId = observedRunId || ref.runId || shell?.latestRunId || null;
          if (
            !owner ||
            owner.spaceId !== scopeId ||
            !store.workerCapture.canReadRun(owner, runId, shell)
          ) {
            throw new Error("Scope violation: Cannot use evidence from this worker run.");
          }
        };
      }
      if (ref.kind === "pull_request_checks")
        return () => assertMemberInSpace(store, scopeId, ref.environmentId, ref.projectId);
      return null;
    });
    // Keep the original assignment revision across remote reads, even if a
    // worker moves away and back to the same Space before a response arrives.
    const assertCurrent = (index?: number, runId?: RunId) => {
      if (!threads.resolveMcpToken(token) || store.getSpace(scopeId)?.status !== "active")
        throw new Error("Scope violation: Space access changed while reading evidence.");
      if (index === undefined) {
        for (const check of checks) check?.();
      } else {
        checks[index]?.(runId);
      }
    };
    return { refs, assertCurrent };
  }

  return {
    async echo_create_action({ binding, args, actor, activeWake, commit }) {
      const scopeId = requireSpaceScope(binding);
      const kind = requireEnum(args, "kind", ["approval", "input", "review", "failed"] as const);
      const ask = requireNonEmptyString(args, "ask");
      const rawSummary = requireString(args, "summary");
      if (!rawSummary.trim()) {
        validateActionSummary(rawSummary, { ask, options: [], steps: [], evidence: [] });
      }
      const options = readOrchestratorOptions(args.options, ask);
      const steps = readActionSteps(args.steps, ask, rawSummary);
      if (
        options.some((option) => option.reportIntent) &&
        ((kind !== "review" && kind !== "input") || steps.length)
      ) {
        throw new Error("Use reportIntent only for an ordinary review or input without steps.");
      }
      const recommendation = readActionRecommendation(args.recommendation, options, ask);
      validateActionSummary(rawSummary, { ask, options, steps, evidence: [] });
      const { refs, assertCurrent } = readEvidenceRefs(scopeId, args.evidenceRefs, binding.token);
      const evidenceBlocks = await boundedWorkerRead(evidence.resolve(refs, assertCurrent));
      assertCurrent();
      const summary = validateActionSummary(rawSummary, {
        ask,
        options,
        steps,
        evidence: evidenceBlocks,
      });
      const target = readActionTarget(scopeId, args);
      assertNoViewerDiagnostics(
        scopeId,
        { ...target, ask, options, steps, evidence: evidenceBlocks },
        { blockedItems: args.blockedItems },
      );
      const rawDedupe = typeof args.dedupeKey === "string" ? args.dedupeKey.trim() : "";
      const origin =
        rawDedupe ||
        (typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
          ? "idempotent:" + sha256Hex(args.idempotencyKey.trim())
          : "");
      const dedupeKey = origin ? `${scopeId}:${origin}` : `orch:${scopeId}:${newId("key")}`;
      return commit(() => {
        // Retrying creation cannot change what an existing decision covers.
        // An intentional change must use the validated update path.
        const existing = origin && store.actions.findActionByDedupeKey(dedupeKey);
        if (
          existing &&
          (existing.spaceId !== scopeId ||
            existing.source !== "orchestrator" ||
            existing.kind !== kind ||
            existing.ask !== ask ||
            existing.summary !== summary ||
            canonicalJson(existing.options) !== canonicalJson(options) ||
            canonicalJson(existing.steps) !== canonicalJson(steps) ||
            canonicalJson(existing.recommendation) !== canonicalJson(recommendation) ||
            existing.checkId !== target.checkId ||
            existing.environmentId !== target.environmentId ||
            existing.threadId !== target.threadId)
        ) {
          throw new Error(
            "This key already identifies another request. Read the original Action and use echo_update_action to edit it.",
          );
        }
        const action =
          existing ||
          store.actions.upsertAction(actor, {
            spaceId: scopeId,
            ...target,
            source: "orchestrator",
            sourceRef: activeWake?.id ?? null,
            dedupeKey,
            kind,
            rank: actionFactory.computeRank({
              kind,
              blocked: kind === "approval" || kind === "failed",
            }),
            ask,
            summary,
            options,
            steps,
            recommendation,
            evidence: [...evidenceBlocks],
            effect: null,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolution: null,
            undo: null,
            resolvedAt: null,
          });
        // Publish the review and the proposed dependencies together, so the
        // user can inspect the complete selection before answering.
        const blocked = args.blockedItems;
        if (blocked !== undefined) {
          if (
            !isBlockedItems(blocked) ||
            !isReportDecision(action) ||
            action.status === "resolved" ||
            new Set(blocked.map((entry) => entry.resultId)).size !== blocked.length
          )
            throw new Error(
              "Provide pending tasks or blockers and a review or input with choices.",
            );
          for (const { resultId, revision, itemIds, reason } of blocked) {
            const report = dispatcher.inbox.read(scopeId, resultId);
            if (
              !itemIds.every((id) =>
                report.items.some(
                  (item) => item.id === id && (item.kind === "task" || item.kind === "blocker"),
                ),
              )
            )
              throw new Error("Select only tasks or blockers in this report.");
            dispatcher.inbox.account(
              scopeId,
              resultId,
              itemIds[0]!,
              "blocked",
              reason,
              action.id,
              revision,
              itemIds.slice(1),
            );
          }
        }
        return { actionId: action.id, status: action.status };
      });
    },

    async echo_update_action({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const actionId = requireNonEmptyString(args, "actionId") as ActionId;
      const rawSummary = args.summary === undefined ? undefined : requireString(args, "summary");
      const mergeUpdate = (
        existing: Action,
        extraEvidence?: ReadonlyArray<EvidenceBlock>,
      ): Action => {
        if (
          rawSummary !== undefined &&
          (existing.source === "t3_request" || existing.source === "t3_workflow") &&
          existing.summary.trim() &&
          !rawSummary.includes(existing.summary.trim())
        ) {
          throw new Error(
            'Cannot overwrite native request context in "summary"; preserve the provider summary or attach evidenceRefs.',
          );
        }
        // Only authored choices are editable. A native prompt or engine decision
        // may carry authority through its option IDs alone.
        const authored = existing.source === "orchestrator";
        const editableOptions = isEditableAuthoredOptions(existing);
        const review = isEditableOpenReview(existing);
        if (args.ask !== undefined && !review) {
          throw new Error(
            "Only an open Orchestrator review without an operation can change its question.",
          );
        }
        if (review && rawSummary !== undefined && args.ask === undefined) {
          throw new Error(
            'Provide "ask" together with "summary" when updating an open review so the title stays aligned with the updated scope.',
          );
        }
        const ask = args.ask === undefined ? existing.ask : requireNonEmptyString(args, "ask");
        if (ask !== existing.ask && args.options === undefined) {
          readOrchestratorOptions(existing.options, ask);
        }
        const options =
          editableOptions && args.options !== undefined
            ? readOrchestratorOptions(args.options, ask)
            : existing.options;
        const steps = authored
          ? readActionSteps(
              args.steps === undefined ? existing.steps : args.steps,
              ask,
              rawSummary ?? existing.summary,
            )
          : existing.steps;
        const mergedEvidence = extraEvidence
          ? enforceEvidenceByteCap([...existing.evidence, ...extraEvidence])
          : existing.evidence;
        // Validate relationships against the merged form, including inherited
        // fields. Legacy/native options are never rewritten to satisfy copy rules.
        const summary =
          authored || rawSummary !== undefined
            ? validateActionSummary(rawSummary ?? existing.summary, {
                ask,
                options,
                steps,
                evidence: mergedEvidence,
              })
            : existing.summary;
        if (review && ask !== existing.ask && rawSummary === undefined) {
          throw new Error(
            'Provide "summary" together with "ask" when changing an open review question so title and context stay aligned.',
          );
        }
        if (authored) {
          assertConsistentScope(ask, summary);
        }
        const recommendation =
          args.recommendation !== undefined || editableOptions
            ? readActionRecommendation(
                args.recommendation === undefined ? existing.recommendation : args.recommendation,
                options,
                ask,
              )
            : existing.recommendation;
        const updated = {
          ...existing,
          ask,
          summary,
          options,
          steps,
          recommendation,
          evidence: mergedEvidence,
        };
        if (options.some((option) => option.reportIntent) && !isReportDecision(updated)) {
          throw new Error("Use reportIntent only for an ordinary review or input without steps.");
        }
        if (authored) assertNoViewerDiagnostics(scopeId, updated, { actionId: existing.id });
        if (
          isReportDecision(existing) &&
          !isReportDecision(updated) &&
          store.database.db
            .prepare(`SELECT 1 FROM worker_result r, json_each(r.items_json) item
            WHERE r.space_id=? AND json_extract(item.value,'$.disposition.kind')='blocked'
              AND json_extract(item.value,'$.disposition.reference')=? LIMIT 1`)
            .get(scopeId, existing.id)
        ) {
          throw new Error("Keep the choices on a review that is blocking worker tasks.");
        }
        if (editableOptions && canonicalJson(updated) !== canonicalJson(existing)) {
          return { ...updated, reviewRevision: (existing.reviewRevision ?? 0) + 1 };
        }
        return updated;
      };

      let extraEvidence: ReadonlyArray<EvidenceBlock> | undefined;
      const original = requireEditableAction(scopeId, actionId);
      assertReviewRevision(original, args.expectedReviewRevision);
      if (args.evidenceRefs !== undefined) {
        // Reject malformed edits before requesting remote evidence. Nothing
        // read here can authorize a write after an asynchronous boundary.
        mergeUpdate(original);
        const { refs, assertCurrent } = readEvidenceRefs(scopeId, args.evidenceRefs, binding.token);
        extraEvidence = await boundedWorkerRead(evidence.resolve(refs, assertCurrent));
        assertCurrent();
      }
      return commit(() => {
        const current = requireEditableAction(scopeId, actionId);
        assertReviewRevision(current, args.expectedReviewRevision);
        const merged = mergeUpdate(current, extraEvidence);
        // Native and legacy decisions may change without a review revision.
        if (canonicalJson(current) !== canonicalJson(original)) {
          throw new Error(
            "The review changed while loading evidence. Read it again before editing.",
          );
        }
        const updated = store.actions.updateAction(actor, merged);
        return {
          actionId: updated.id,
          status: updated.status,
          ...(updated.reviewRevision && { reviewRevision: updated.reviewRevision }),
        };
      });
    },

    echo_propose_goal_change({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const goal = store.goals.getGoal(requireNonEmptyString(args, "goalId") as GoalId);
      return commit(() => {
        return proposeGoalChange(
          store,
          actor,
          scopeId,
          goal,
          requireEnum(args, "operation", ["pause", "resume", "delete"] as const),
          requireNonEmptyString(args, "reason"),
        );
      });
    },

    echo_propose_rule({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const kind = requireEnum(args, "kind", [
        "preference",
        "ask_before_steering",
        "ask_before_merging",
        "protect_branch",
      ] as const);
      const text = requireNonEmptyString(args, "text");
      return commit(() => {
        return proposeRule(
          store,
          actor,
          scopeId,
          kind === "preference"
            ? { kind, text }
            : kind === "protect_branch"
              ? { kind, branch: requireNonEmptyString(args, "branch") }
              : { kind },
          text,
        );
      });
    },

    async echo_request_assistance({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const empty = store.listSpaceProjects(scopeId).length === 0;
      const isolated = empty && args.environmentId === undefined && args.projectId === undefined;
      const target = isolated
        ? await ensureHelperProject?.(scopeId)
        : {
            environmentId: requireNonEmptyString(args, "environmentId") as EnvironmentId,
            projectId: requireNonEmptyString(args, "projectId") as ProjectId,
          };
      if (!target) throw new Error("No isolated helper workspace is available.");
      const { environmentId, projectId } = target;
      if (!isolated) assertMemberInSpace(store, scopeId, environmentId, projectId);
      else if (store.listSpaceProjects(scopeId).length > 0)
        throw new Error("The Space changed. Choose a linked Project for this step.");
      const checkId =
        args.checkId === undefined
          ? undefined
          : (requireNonEmptyString(args, "checkId") as GoalCheckId);
      if (checkId) assertCheckInSpace(store, scopeId, checkId);
      return commit(() => {
        return proposeAssistance(
          store,
          actor,
          scopeId,
          environmentId,
          projectId,
          requireNonEmptyString(args, "task"),
          checkId,
        );
      });
    },

    echo_note({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const text = requireNonEmptyString(args, "text");
      const target = readActionTarget(scopeId, args);
      return commit(() => {
        store.commit(
          actor,
          "orchestrator.note",
          "space",
          scopeId,
          { text, ...target },
          () => undefined,
        );
        return { recorded: true };
      });
    },

    echo_propose_goal({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const title = requireNonEmptyString(args, "title");
      if (!Array.isArray(args.checks)) {
        throw new Error('Invalid or missing required argument "checks" (expected array).');
      }
      const checksInput = args.checks.map((item: unknown, i) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new Error(`Invalid check entry at checks[${i}].`);
        }
        return readProposedCheck(scopeId, item as Record<string, unknown>);
      });

      // A paused Goal, its exact consent receipt and the decision must all
      // survive a restart together. None counts as active progress yet.
      return commit(() => {
        const goal = store.goals.createGoal({
          actor,
          spaceId: scopeId,
          title,
          loopEnabled: true,
          status: "paused",
        });
        const createdChecks = checksInput.map((c) =>
          store.goals.createCheck({
            actor,
            goalId: goal.id,
            status: "proposed",
            ...c,
          }),
        );

        store.database.db
          .prepare("INSERT INTO goal_consent(goal_id,checks_json) VALUES(?,?)")
          .run(
            goal.id,
            JSON.stringify(createdChecks.map((c) => [c.id, sha256Hex(canonicalJson(c))])),
          );
        const french =
          resolveServerActionLocale(store, {
            spaceId: scopeId,
            primaryTexts: [title, ...createdChecks.map((c) => c.text)],
            preferLiveConversation: true,
          }) === "fr";
        const activation = french
          ? "Active l’objectif et les vérifications proposées."
          : "Activates the goal and its proposed checks.";
        const count = createdChecks.length;
        const checksDescription = french
          ? `${count} vérification${count > 1 ? "s" : ""} proposée${count > 1 ? "s" : ""}`
          : `Proposed goal with ${count} check${count === 1 ? "" : "s"}`;
        const proposalAction = store.actions.upsertAction(actor, {
          spaceId: scopeId,
          checkId: createdChecks[0]?.id ?? null,
          environmentId: null,
          threadId: null,
          source: "orchestrator",
          sourceRef: `goal_proposal:${goal.id}`,
          dedupeKey: `goal_proposal:${goal.id}`,
          kind: "input",
          rank: actionFactory.computeRank({ kind: "input", blocked: false }),
          ask: french ? `Accepter l’objectif « ${title} » ?` : `Accept proposed goal "${title}"?`,
          summary:
            createdChecks.length > 0
              ? `${checksDescription}\n${createdChecks.map((c) => `- ${c.text}`).join("\n")}`
              : french
                ? `L’objectif « ${title} » sera activé si vous l’acceptez.`
                : `Proposed goal "${title}" awaits your approval before becoming active.`,
          options: [
            {
              id: "accept_goal",
              label: french ? "Accepter l’objectif et les vérifications" : "Accept goal and checks",
              hint: activation,
              recommended: true,
            },
            {
              id: "dismiss_goal",
              label: french ? "Refuser la proposition" : "Dismiss proposal",
              hint: french
                ? "Supprime la proposition sans activer ses vérifications."
                : "Deletes the paused goal proposal without activating its checks.",
            },
          ],
          steps: [],
          recommendation: {
            optionId: "accept_goal",
            rationale: activation,
          },
          evidence: [],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        return {
          goalId: goal.id,
          status: goal.status,
          checkIds: createdChecks.map((c) => c.id),
          actionId: proposalAction.id,
        };
      });
    },

    echo_propose_check({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const goalId = requireNonEmptyString(args, "goalId") as GoalId;
      const goal = store.goals.getGoal(goalId);
      if (!goal || goal.spaceId !== scopeId) {
        throw new Error(`Scope violation: Goal "${goalId}" is outside space scope "${scopeId}".`);
      }
      return commit(() => {
        const check = store.goals.createCheck({
          actor,
          goalId,
          status: "proposed",
          ...readProposedCheck(scopeId, args),
        });
        const decision = proposeCheckDecision(store, actor, goal, check);
        return { checkId: check.id, status: check.status, actionId: decision.actionId };
      });
    },

    echo_suggest_link({ binding, args, actor, commit }) {
      const scopeId = requireSpaceScope(binding);
      const checkId = requireNonEmptyString(args, "checkId") as GoalCheckId;
      const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
      const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
      const role = requireEnum(args, "role", ["works_for", "proof"] as const);
      assertCheckInSpace(store, scopeId, checkId);
      assertThreadInSpace(store, scopeId, environmentId, threadId);
      return commit(() => {
        const link = store.goals.upsertThreadLink({
          actor,
          checkId,
          environmentId,
          threadId,
          role,
          status: "suggested",
          createdBy: "echo",
        });
        if (!link) {
          return { suggested: false, reason: "Previously dismissed by user." };
        }
        return { suggested: true, linkId: link.id };
      });
    },
  } satisfies Partial<ToolHandlers>;
}
