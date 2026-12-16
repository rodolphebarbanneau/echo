import type { Action, ActionResolution, ActionStep } from "./action.ts";
import { isManualSetupAction, isPrivateSetup } from "./privateSetup.ts";
import { workerThreadTitle } from "./threadTitles.ts";

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const MAX_SUBJECT_GRAPHEMES = 48;
const MAX_GROUP_PROMPT_GRAPHEMES = 72;
const MAX_SINGLE_PROMPT_GRAPHEMES = 120;
const MAX_STEP_LABEL_GRAPHEMES = 120;
const MAX_HISTORY_LABEL_GRAPHEMES = 72;
const MAX_HISTORY_ANSWER_GRAPHEMES = 48;

const PLACEHOLDER_WORDS = [
  "worker\\s+needs\\s+input",
  "worker\\s+question",
  "user\\s+input",
  "input\\s+needed",
  "saisie\\s+requise",
  "saisie\\s+utilisateur",
  "entr[eé]e\\s+requise",
  "r[eé]ponse\\s+requise",
  "eingabe\\s+erforderlich",
  "entrada\\s+requerida",
  "entrada\\s+necess[aá]ria",
  "questions?",
  "steps?",
  "prompts?",
  "inputs?",
  "[eé]tapes?",
  "saisie",
  "entr[eé]e",
  "fragen?",
  "schritte?",
  "eingabe",
  "preguntas?",
  "pasos?",
  "entrada",
  "perguntas?",
  "etapas?",
  "passos?",
  "domand[ae]",
  "passagg(?:io|i)",
  "pytani[ea]",
  "krok",
  "wej[sś]cie",
  "fr[aå]g(?:a|or)",
  "steg",
  "inmatning",
  "вопросы?",
  "шаги?",
  "ввод",
  "質問",
  "ステップ",
  "入力(?:が必要)?",
  "질문",
  "단계",
  "입력",
  "问题",
  "問題",
  "步骤",
  "步驟",
  "输入",
  "輸入",
].join("|");

const STEP_INDEX =
  "(?:(?:[\\s._#-]|n°|no\\.?|№)*\\d+(?:\\s*(?:\\/|of|sur|von|de|di|z|av|из)\\s*\\d+)?)";

const PLACEHOLDER_HEADING_RE = new RegExp(
  `^(?:${PLACEHOLDER_WORDS})${STEP_INDEX}?[\\s:?？：.\\-–]*$|^第\\s*\\d+\\s*(?:题|題|步|问|問)[\\s:?？：.\\-–]*$|^#?\\d+(?:\\s*\\/\\s*\\d+)?[\\s:?？：.\\-–]*$`,
  "iu",
);

const SENSITIVE_CREDENTIAL_RE =
  /-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----|\b(?:https?|ssh|postgres(?:ql)?|mysql):\/\/[^\s/@]+:[^\s/@]+@|\b(?:eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]{10,}|(?:gh[pousr]_|github_pat_|echo_session_|sk-)[\w-]{10,})\b|\bBearer\s+\S+|\b(?:token|password|api[_-]?key|secret|passphrase|authorization|mot de passe|jeton|contraseña|credentials?|otp|pin|passwort)["']?\s*[:=]\s*\S+/iu;

function normalizeFullwidthDigits(text: string): string {
  return text.replace(/[０-９]/gu, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function collapseActionWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function countActionGraphemes(text: string): number {
  let count = 0;
  for (const _ of GRAPHEMES.segment(text)) count += 1;
  return count;
}

export function truncateActionText(text: string, maxGraphemes: number): string {
  const clean = collapseActionWhitespace(text);
  if (!clean || maxGraphemes <= 0) return "";
  let count = 0;
  let cutIndex = -1;
  for (const { index } of GRAPHEMES.segment(clean)) {
    if (++count > maxGraphemes) {
      cutIndex = index;
      break;
    }
  }
  if (cutIndex === -1) return clean;
  let slice = clean.slice(0, cutIndex).trimEnd();
  // Prefer a word boundary when one sits near the limit so truncated prompts stay legible.
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(slice.length * 0.65)) {
    slice = slice.slice(0, lastSpace).trimEnd();
  }
  slice = slice.replace(/[,;:\-–]+$/u, "").trimEnd();
  return (slice || clean.slice(0, cutIndex).trimEnd()) + "…";
}

export function containsSensitiveCredential(text: string): boolean {
  return Boolean(text) && SENSITIVE_CREDENTIAL_RE.test(text);
}

export function isPublicActionStep(step: Pick<ActionStep, "kind">): boolean {
  return step.kind !== "secret" && step.kind !== "native";
}

function privateText(value: string | undefined | null): boolean {
  return Boolean(value && (isPrivateSetup(value) || containsSensitiveCredential(value)));
}

/** Recheck legacy questions before exposing them outside their original form.
 * The provider's opaque IDs and the answers sent back to it are never rewritten. */
export function canPublishActionStep(step: Omit<ActionStep, "id">): boolean {
  return (
    isPublicActionStep(step) &&
    ![step.heading, step.question, step.help, step.draft, step.placeholder].some(privateText) &&
    !step.choices?.some((choice) => [choice.label, choice.hint, choice.value].some(privateText))
  );
}

export function isPrivateOrNativeAction(action: Pick<Action, "steps">): boolean {
  return action.steps.some((step) => !canPublishActionStep(step));
}

/** A read projection for history and MCP. A downgrade can replace all of a
 * form's original field IDs with one native handoff. Unknown keys, freeform
 * notes on private forms and bare values for restricted steps stay private. */
export function publicActionResolution(action: Action): ActionResolution | null {
  const resolution = action.resolution;
  if (!resolution) return null;
  const { answers, note, rationale, savedRule, sideChatNote, ...decision } = resolution;
  if (
    answers === undefined &&
    note === undefined &&
    rationale === undefined &&
    savedRule === undefined &&
    sideChatNote === undefined
  )
    return resolution;
  const manual = isManualSetupAction(action);
  const restricted = manual || isPrivateOrNativeAction(action);
  const safeAnswers =
    answers && !manual
      ? Object.fromEntries(
          action.steps.flatMap((step) => {
            const value = answers[step.id];
            return typeof value === "string" &&
              canPublishActionStep(step) &&
              !containsSensitiveCredential(value)
              ? [[step.id, value] as const]
              : [];
          }),
        )
      : undefined;
  const visible = (text: string | undefined): text is string =>
    !restricted && text !== undefined && !containsSensitiveCredential(text);
  return {
    ...decision,
    ...(safeAnswers && Object.keys(safeAnswers).length ? { answers: safeAnswers } : {}),
    ...(visible(note) ? { note } : {}),
    ...(visible(rationale) ? { rationale } : {}),
    ...(visible(savedRule) ? { savedRule } : {}),
    ...(visible(sideChatNote) ? { sideChatNote } : {}),
  };
}

export function isPlaceholderStepHeading(heading: string): boolean {
  const normalized = normalizeFullwidthDigits(collapseActionWhitespace(heading));
  if (!normalized) return true;
  return PLACEHOLDER_HEADING_RE.test(normalized);
}

/**
 * Derive one safe display label for a step. Prefer informative supplied headings
 * and fall back to the prompt for bare, numbered, or localized placeholders.
 * Never promote the prompt of a secret or native-only step.
 */
export function stepDisplayLabel(
  step: Pick<ActionStep, "kind" | "heading" | "question" | "secretLabel">,
  options?: { readonly maxLength?: number | undefined },
): string {
  const maxLength = options?.maxLength;
  const bound = (value: string) =>
    maxLength !== undefined
      ? truncateActionText(value, maxLength)
      : collapseActionWhitespace(value);
  if (step.kind === "native") return bound("Worker question");
  if (!canPublishActionStep(step)) return bound("Private step");
  const heading = collapseActionWhitespace(step.heading);
  const question = collapseActionWhitespace(step.question);
  const chosen = !isPlaceholderStepHeading(heading) ? heading : question || heading;
  return bound(chosen);
}

function safeDerivedSubject(
  subject: string | null | undefined,
  threadId?: string | null | undefined,
  maxChars = MAX_SUBJECT_GRAPHEMES,
): string | null {
  const cleaned = workerThreadTitle(subject, threadId);
  if (!cleaned || isPrivateSetup(cleaned) || containsSensitiveCredential(cleaned)) return null;
  return truncateActionText(cleaned, maxChars);
}

/**
 * Derive a consistent, safe display title for a supported native provider input form.
 * Single-step forms promote placeholder headings without repeating the question in detail.
 * Multi-step forms pair an optional stable subject with the first step label and remaining count.
 */
export function formatProviderInputTitle(
  steps: ReadonlyArray<Pick<ActionStep, "kind" | "heading" | "question" | "secretLabel">>,
  options?: {
    readonly subject?: string | null | undefined;
    readonly threadId?: string | null | undefined;
    readonly maxPromptChars?: number | undefined;
    readonly maxSubjectChars?: number | undefined;
  },
): string | null {
  if (!steps.length || steps.some((step) => !canPublishActionStep(step))) {
    return null;
  }
  const firstStep = steps[0]!;
  const subject = safeDerivedSubject(
    options?.subject,
    options?.threadId,
    options?.maxSubjectChars ?? MAX_SUBJECT_GRAPHEMES,
  );
  if (steps.length === 1) {
    const limit = options?.maxPromptChars ?? MAX_SINGLE_PROMPT_GRAPHEMES;
    const label = stepDisplayLabel(firstStep, {
      maxLength: limit,
    });
    // Keep a short, otherwise ambiguous question identifiable in saved history.
    // Never cut the question further to make room for a subject.
    if (
      subject &&
      isPlaceholderStepHeading(firstStep.heading) &&
      subject.toLowerCase() !== label.toLowerCase() &&
      countActionGraphemes(subject) + 3 + countActionGraphemes(label) <= limit
    )
      return `${subject} · ${label}`;
    return label || null;
  }
  const firstLabel = stepDisplayLabel(firstStep, {
    maxLength: options?.maxPromptChars ?? MAX_GROUP_PROMPT_GRAPHEMES,
  });
  if (!firstLabel) return null;
  const remaining = steps.length - 1;
  const groupText = `${firstLabel} + ${remaining} more`;
  if (subject && subject.toLowerCase() !== firstLabel.toLowerCase()) {
    return `${subject} · ${groupText}`;
  }
  return groupText;
}

type ProviderInputAskLike = Pick<Action, "source" | "kind" | "ask" | "steps"> & {
  readonly threadId?: Action["threadId"] | undefined;
};

/**
 * True when a native provider input Action carries a generic placeholder ask,
 * a single-step heading that hides sibling steps, or an overlong raw prompt.
 */
export function needsDerivedProviderInputAsk(
  action: ProviderInputAskLike,
  options?: { readonly subject?: string | null | undefined },
): boolean {
  if (
    (action.source !== "t3_request" && action.source !== "t3_workflow") ||
    action.kind !== "input" ||
    action.steps.length === 0 ||
    isPrivateOrNativeAction(action)
  ) {
    return false;
  }
  const current = collapseActionWhitespace(action.ask);
  if (!current || isPlaceholderStepHeading(current)) return true;
  const first = action.steps[0]!;
  const currentLower = current.toLowerCase();
  if (options?.subject) {
    const subjectless = formatProviderInputTitle(action.steps);
    const withSubject = formatProviderInputTitle(action.steps, {
      subject: options.subject,
      threadId: action.threadId,
    });
    if (
      subjectless &&
      withSubject &&
      withSubject !== subjectless &&
      (current === subjectless || current.endsWith(` · ${subjectless}`))
    )
      return true;
  }
  if (action.steps.length === 1) {
    const question = collapseActionWhitespace(first.question);
    return (
      currentLower === question.toLowerCase() &&
      countActionGraphemes(current) > MAX_SINGLE_PROMPT_GRAPHEMES
    );
  }
  const firstHeading = collapseActionWhitespace(first.heading).toLowerCase();
  const firstQuestion = collapseActionWhitespace(first.question).toLowerCase();
  const firstShort = stepDisplayLabel(first, {
    maxLength: MAX_GROUP_PROMPT_GRAPHEMES,
  }).toLowerCase();
  const firstLong = stepDisplayLabel(first, {
    maxLength: MAX_SINGLE_PROMPT_GRAPHEMES,
  }).toLowerCase();
  if (
    currentLower === firstHeading ||
    currentLower === firstQuestion ||
    currentLower === firstShort ||
    currentLower === firstLong
  ) {
    return true;
  }
  return false;
}

export function deriveProviderInputAsk(
  action: ProviderInputAskLike,
  options?: { readonly subject?: string | null | undefined },
): string {
  if (!needsDerivedProviderInputAsk(action, options)) return action.ask;
  return (
    formatProviderInputTitle(action.steps, {
      subject: options?.subject,
      threadId: action.threadId,
    }) ?? action.ask
  );
}

export function normalizeProviderInputAction<T extends ProviderInputAskLike>(
  action: T,
  options?: { readonly subject?: string | null | undefined },
): T {
  const ask = deriveProviderInputAsk(action, options);
  return ask === action.ask ? action : { ...action, ask };
}

export function formatStepAnswerValue(step: ActionStep, raw: string): string {
  const trimmed = raw.trim();
  if (step.kind === "confirm") {
    return trimmed === "yes" ? "Confirmed" : trimmed === "no" ? "Declined" : trimmed;
  }
  if (step.kind === "choice") {
    return step.choices?.find((choice) => choice.value === raw)?.label ?? trimmed;
  }
  return trimmed;
}

export interface SafeResolvedStepAnswer {
  readonly id: string;
  readonly heading: string;
  readonly answer: string;
}

/**
 * Formats public step answers in step order for history previews and search indexing.
 * Always excludes secret steps, native-only steps, and unmapped answer keys.
 */
export function formatPublicResolvedStepAnswers(
  action: Pick<Action, "steps" | "resolution">,
  options?: { readonly maxHeadingChars?: number | undefined },
): ReadonlyArray<SafeResolvedStepAnswer> {
  const answers = action.resolution?.answers;
  if (!answers) return [];
  const entries: SafeResolvedStepAnswer[] = [];
  for (const step of action.steps) {
    if (!canPublishActionStep(step)) continue;
    const raw = answers[step.id];
    if (typeof raw !== "string" || containsSensitiveCredential(raw)) continue;
    entries.push({
      id: step.id,
      heading: stepDisplayLabel(step, {
        maxLength: options?.maxHeadingChars ?? MAX_STEP_LABEL_GRAPHEMES,
      }),
      answer: formatStepAnswerValue(step, raw),
    });
  }
  return entries;
}

/**
 * Concise single-line history summary of public answered steps, e.g.
 * "Include guide examples? → Yes · Share a preview? → No".
 */
export function formatResolvedAnswersSummary(
  action: Pick<Action, "steps" | "resolution">,
  maxEntries = 2,
): string | null {
  const entries = formatPublicResolvedStepAnswers(action, {
    maxHeadingChars: MAX_HISTORY_LABEL_GRAPHEMES,
  });
  if (!entries.length) return null;
  const shown = entries
    .slice(0, maxEntries)
    .map(
      (entry) =>
        `${entry.heading} → ${truncateActionText(entry.answer, MAX_HISTORY_ANSWER_GRAPHEMES)}`,
    );
  const extra = entries.length - shown.length;
  if (extra > 0) shown.push(`+${extra} more`);
  return shown.join(" · ");
}

/**
 * Safe searchable text for an Action's public steps (headings, full prompts, and choice labels).
 * Never exposes secret or native-only steps.
 */
export function publicActionStepSearchTerms(action: Pick<Action, "steps">): ReadonlyArray<string> {
  const terms: string[] = [];
  for (const step of action.steps) {
    if (!canPublishActionStep(step)) continue;
    const heading = collapseActionWhitespace(step.heading);
    const question = collapseActionWhitespace(step.question);
    if (heading && !isPlaceholderStepHeading(heading)) terms.push(heading);
    if (question) terms.push(question);
    if (step.choices) {
      for (const choice of step.choices) {
        if (choice.label) terms.push(choice.label);
      }
    }
  }
  return terms;
}

/**
 * Safe search matcher for Actions lists and saved history.
 * Matches derived titles, public step prompts (before and after submission), authorized context,
 * and visible public answers without indexing secret/native steps or hidden answers.
 */
export function matchesActionSearch(
  action: Action,
  rawQuery: string,
  context?: {
    readonly spaceName?: string | null | undefined;
    readonly goalTitle?: string | null | undefined;
    readonly threadTitle?: string | null | undefined;
    readonly projectName?: string | null | undefined;
  },
): boolean {
  const q = rawQuery.trim().toLocaleLowerCase();
  if (!q) return true;
  const manual = isManualSetupAction(action);
  const safeThreadTitle = safeDerivedSubject(context?.threadTitle, action.threadId, 200);
  const terms: Array<string | null | undefined> = [
    context?.spaceName,
    context?.goalTitle,
    context?.projectName,
    safeThreadTitle,
  ];
  if (!manual && !isPrivateOrNativeAction(action)) {
    terms.push(
      deriveProviderInputAsk(action, { subject: safeThreadTitle }),
      action.ask,
      action.summary,
    );
    for (const option of action.options) terms.push(option.label);
    terms.push(action.resolution?.note, action.resolution?.rationale, action.resolution?.savedRule);
  }
  if (!manual) {
    terms.push(...publicActionStepSearchTerms(action));
    for (const entry of formatPublicResolvedStepAnswers(action)) {
      terms.push(entry.heading, entry.answer);
    }
  }
  return terms.some(
    (value) => value && !privateText(value) && value.toLocaleLowerCase().includes(q),
  );
}
