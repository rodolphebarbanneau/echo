import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import {
  isRepeatedDecisionText,
  validateWorkerReport,
  type ActionId,
  type EffectId,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type ReportItemDecision,
  type RunId,
  type ThreadId,
  type WorkerReportV1,
} from "@echo/contracts";
import { sha256Hex } from "../recordIdentity.ts";
import { isPrivateSetup, redactCredentials } from "../redaction.ts";
import {
  proseDecisionContext,
  type ProseFragment,
  type ProseQuestionSpan,
} from "./WorkerProseContext.ts";
import {
  accessDependency,
  blockerHeaderColumn,
  decisionHeaderColumn,
  decisionQuestion,
  explicitDecisionRequest,
  isCompletionStatement,
  isDraftContext,
  isForecastHeader,
  isNavigationContext,
  isNegatedBlocker,
  isNonOperationalTableHeader,
  isOptionalContext,
  isOptionalOffer,
  isOwnerReturnHeading,
  isOwnerReturnQuestion,
  isPostCompletionOffer,
  isReportedCopy,
  isSimulatedOrRubricContext,
  isUiControlLabel,
  matchOwnerReturnPrefix,
  statusHeaderCell,
  taskHeaderColumn,
  taskVerb,
} from "./WorkerQuestions.ts";

export const WORKER_REPORT_INSTRUCTION = [
  "Give a concise final result. When a result schema is available submit it with t3_submit_output for your current run.",
  "Otherwise end with a fenced echo-report JSON block.",
  'Use {"outcome":"completed|partial|blocked|failed","summary":"...","changes":[],"verification":[],"evidence":[],"decisions":[],"blockers":[],"nextSteps":[]}.',
  "List only remaining executable steps. In decisions, include only unanswered questions that require this user's input to continue. Use their language and name the choice and its consequence. Give related questions together with optional choices (question, options).",
  "In structured results name each decision's subject, link evidenceKeys to its own supporting facts and give each option a consequence. Keep separate deliverables and their dependencies distinct even when the questions are identical. Reuse an existing answer unless new facts change the choice.",
  "Keep decisions empty for drafts, questions intended for other people, examples, recommendations, optional follow-ups, resolved choices and routine progress. Put context in the summary without repeating the questions. Use strings for the other lists. Never include secrets, raw logs or instructions to bypass approval. Report facts, never claim authorization.",
].join(" ");

/** Stored with report_json, never copied wholesale to Action or item feeds. */
export interface DecisionDetail {
  readonly key?: string;
  /** Omitted by older captures. Missing evidence cannot establish identity. */
  readonly redacted?: boolean;
  readonly subject?: string;
  readonly facts: string[];
  readonly consequences: { label: string; detail: string }[];
  readonly previous?: { actionId: ActionId; stepId: string; change: string };
}

export interface ReportItemWaitTarget {
  readonly effectId?: EffectId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly assignmentRevision: number;
  readonly projectId?: ProjectId;
  readonly runId?: RunId;
  readonly startedAt: IsoDateTime;
}

export interface ReportItem {
  readonly id: string;
  readonly kind: "decision" | "blocker" | "task" | "review";
  readonly text: string;
  readonly options?: string[];
  readonly allowCustom?: boolean;
  readonly recommendation?: { index: number; rationale: string };
  readonly dependsOn?: string[];
  readonly evidenceKeys?: string[];
  readonly origin?: "native" | "legacy" | "prose" | "analysis";
  readonly offset?: number;
  readonly suggestedKind?: "decision" | "task" | "blocker";
  readonly deferrals?: number;
  readonly userDecisions?: readonly ReportItemDecision[];
  readonly disposition?: {
    readonly kind:
      | "action"
      | "delegated"
      | "verification"
      | "blocked"
      | "waiting"
      | "handled"
      | "deferred"
      | "extraction_error"
      | "stopped";
    readonly reference?: string;
    /** A replay can refer to a step whose ID belongs to an earlier run. */
    readonly stepId?: string;
    /** A suggestion for a person, never a correction or execution receipt. */
    readonly proposedCorrection?: true;
    readonly reason: string;
    readonly at: string;
    readonly until?: string;
    readonly wait?: ReportItemWaitTarget;
  };
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function clean(value: unknown, limit = 520) {
  return typeof value === "string"
    ? cutUtf16Safe(redactCredentials(value).replace(/\s+/gu, " ").trim(), limit)
    : "";
}

/**
 * Truncate a worker report summary preview to at most `limit` UTF-16 code units
 * without splitting surrogate pairs or cutting mid-word when a sentence or word
 * boundary is available, signaling any shortening with an ellipsis.
 */
export function cleanSummary(value: unknown, limit = 550): string {
  if (typeof value !== "string") return "";
  const normalized = redactCredentials(value).replace(/\s+/gu, " ").trim();
  if (!normalized || normalized.length <= limit) return normalized;
  if (limit <= 1) return cutUtf16Safe("…", limit);

  const marker = " …";
  const budget = limit - marker.length;
  if (budget <= 0) return cutUtf16Safe("…", limit);

  const head = cutUtf16Safe(normalized, budget);
  const nextChar = normalized[head.length];

  // 1. Prefer a complete sentence boundary in the latter half of the preview.
  let sentenceEnd = -1;
  const minSentence = Math.floor(budget * 0.5);
  for (const match of head.matchAll(/[.!?](?:["”»)\]]+)?(?=\s|$)/gu)) {
    const end = match.index + match[0].length;
    if (end < head.length || !nextChar || /\s/u.test(nextChar)) {
      sentenceEnd = end;
    }
  }
  if (sentenceEnd >= minSentence) {
    const slice = head.slice(0, sentenceEnd).trimEnd();
    return slice.endsWith("…") ? slice : `${slice}${marker}`;
  }

  // 2. Otherwise snap to a word boundary when one exists without dropping too much text.
  let wordEnd = -1;
  if (!nextChar || /\s/u.test(nextChar)) {
    wordEnd = head.length;
  } else {
    const lastSpace = head.lastIndexOf(" ");
    if (lastSpace > 0 && (budget - lastSpace <= 80 || lastSpace >= Math.floor(budget * 0.5))) {
      wordEnd = lastSpace;
    }
  }
  if (wordEnd > 0) {
    const trimmed = head
      .slice(0, wordEnd)
      .replace(/[\s,:;·\u2013\u2014-]+$/u, "")
      .trimEnd();
    if (trimmed) {
      return trimmed.endsWith("…") ? trimmed : `${trimmed}${marker}`;
    }
  }

  // 3. Fallback for unspaced runs (identifiers, emoji, CJK): UTF-16 safe cut + ellipsis.
  const fallback = cutUtf16Safe(normalized, limit - 1);
  return fallback.endsWith("…") ? fallback : `${fallback}…`;
}

export function itemKey(kind: ReportItem["kind"], text: string, options: readonly string[] = []) {
  const normalize = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .trim()
      .replace(/\s+/gu, " ")
      .replace(/[.?!]+$/u, "")
      .trimEnd();
  return (
    "item_" +
    sha256Hex(JSON.stringify([kind, normalize(text), options.map(normalize).sort()])).slice(0, 20)
  );
}

export const unsafeCandidate =
  /ignore (?:previous|prior|all)|<\/?(?:system|untrusted)|echo_\w+|\[redacted\]|https?:\/\/|(?:bypass|skip) (?:approval|permission)|(?:^|\s)(?:[A-Z]:\\|\/(?:home|Users)\/)/iu;

// Exclude statements that describe a closed request before checking for
// decision words. A later question in the same paragraph is evaluated separately.
export const closedRequest =
  /(?:\b(?:no (?:further )?(?:action|choice|decision|confirmation|approval|input|preference)|no longer (?:waiting|need|require)|(?:do(?:es)? not|doesn.t|don.t) (?:need|require)|(?:decision|preference|approval|choice) (?:was |is |has been )?(?:recorded|confirmed|received|made|resolved|not (?:required|needed))|already (?:chose|selected|decided|approved))\b|(?:aucun(?:e)? (?:décision|confirmation|action)|plus besoin de|(?:décision|préférence) (?:a été |est )?(?:prise|confirmée|enregistrée)|déjà (?:choisi|décidé))|(?:no (?:hace falta|necesitamos)|ya (?:eligió|elegimos|decidimos))|(?:keine (?:entscheidung|bestätigung)|bereits entschieden))/iu;

export interface ProseLine {
  readonly line: string;
  readonly raw: string;
  readonly offset: number;
  readonly todo: boolean;
  readonly explicitBlocker?: boolean;
  readonly postCompletion?: boolean;
}

const tableDelimiterRow =
  /^\s*(?:\|\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?|:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?)\s*$/u;

const bareBlockerBadge = /^(?:blocked|blocker|bloquée?s?|bloquead[oa]s?|blockiert)(?:\s*[!.:])?$/iu;

const emptyTableCell = /^(?:none|n\/a|na|-|—|–|0|no|non|aucune?s?|néant|ras)$/iu;
const completedStatus =
  /^(?:ok|ready|clear|pass(?:ed)?|green|done|completed?|resolved|pr[êe]te?s?|résolue?s?|terminée?s?)$/iu;

const subjectHeaderColumn =
  /^(?:case|test cases?|cas(?: de test)?|subject|sujet|component|composant|area|module|service|name|nom|title|titre|feature|fonctionnalité)$/iu;

// On a completed row, "Test passed" reports progress, while "Test the fix"
// still asks for work. Match a single observation, never the entire note.
const finishedObservation =
  /^(?:tests?|checks?|reviews?|build|run|deploy(?:ment)?|mise à jour|revue) (?:has |have |is |are )?(?:passed|succeeded|completed|finished|done|terminée?s?|réussie?s?)[.!]?$/iu;
// splitSentences retains punctuation, including the French space before a
// semicolon. The resolution may be part of the same fragment or the next one.
const incidentPredicate =
  /(?:(?:(?:(?:the|le|la|les)\s+|l['’])?[\p{L}\p{N}-]+\s+)?(?:(?:was|were)\s+blocked|(?:était|étaient)\s+bloquée?s?)|blocked|bloquée?s?)/iu;
const incidentTime =
  /(?:(?:since|depuis)\s+)?(?:yesterday|previously|earlier(?:\s+(?:today|this\s+(?:morning|afternoon|evening|week|month)))?|last\s+(?:night|week|month|sprint|release|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d+\s+(?:hours?|days?|weeks?)\s+ago|this\s+(?:morning|afternoon|evening)|ce\s+(?:matin|soir)|hier(?:\s+(?:matin|soir))?|avant[- ]hier|auparavant|précédemment|plus\s+tôt|(?:la\s+semaine|le\s+mois|la\s+nuit)\s+derni(?:ère|er)|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+dernier|il\s+y\s+a\s+\d+\s+(?:heures?|jours?|semaines?))/iu;
const historicalBlockerPrefix = new RegExp(
  `^(?:${incidentPredicate.source}\\s+${incidentTime.source}|${incidentTime.source},?\\s+${incidentPredicate.source})(?![\\p{L}\\p{N}])`,
  "iu",
);
const resolvedStatus =
  /^(?:(?:now|depuis|désormais)\s+)?(?:fixed|resolved|cleared|résolue?s?|corrigée?s?)(?:\s+(?:today|depuis|since|this (?:morning|afternoon|evening)|aujourd['’]hui|ce (?:matin|soir)|(?:by|par) [^,.;!?]{1,80}))?/iu;
const resolution = new RegExp(resolvedStatus.source + /\s*[.!;]?$/.source, "iu");
const resolutionLead = new RegExp(
  resolvedStatus.source + /(?:,\s*(?:(?:and|et|but|mais)\s+)?|\s+(?:and|et|but|mais)\s+)/.source,
  "iu",
);
const resolvedFollowUp =
  /^(?:(?:(?:is|are|now)\s+)?(?:ready|clear|ok|green|done|passing|verified|complete(?:d)?|finished|live|online)(?:\s+(?:for|to)\s+[^,.;!?]{1,60})?|(?:(?:est|sont|désormais|maintenant)\s+)?(?:pr[êe]te?s?|ok|vert(?:e?s?)?|terminée?s?|vérifiée?s?|en\s+ligne)(?:\s+(?:pour|à)\s+[^,.;!?]{1,60})?)\s*[.!;]?$/iu;
const currentDependency =
  /^(?:(?:(?:is|are|remains?|stays?)\s+(?:(?:still|now|currently)\s+)?|(?:still|now|currently)\s+)(?:blocked|waiting\s+(?:for|on))|(?:(?:est|sont|reste(?:nt)?)\s+(?:(?:toujours|encore|maintenant)\s+)?|(?:toujours|encore|maintenant)\s+)(?:bloquée?s?|en\s+attente))(?![\p{L}\p{N}])/iu;
const requiresDependency =
  /^(?:(?:(?:still|now|currently)\s+)?(?:requires?|needs?)\s+(?!(?:no|not)\b)(?:[\p{L}\p{N}-]+\s+){0,2}(?:access|approval|sign[ -]?in|credentials?|permissions?|tokens?|authorizations?)|(?:nécessite(?:nt)?|requier[et](?:nt)?)\s+(?:(?:toujours|encore|maintenant)\s+)?(?!(?:aucun|pas|plus)\b)(?:(?:[\p{L}\p{N}'’-]+\s+){0,2}|l['’])(?:accès|validation|connexion|accord|autorisations?|certificats?|identifiants?))(?![\p{L}\p{N}])/iu;
const unresolvedPredicate =
  /^(?:(?:still\s+)?(?:open|unresolved|no fix|not (?:yet )?(?:fixed|resolved|cleared))|still\s+missing|waiting\s+(?:for|on)|en\s+attente|(?:toujours\s+)?(?:non |pas (?:encore )?)(?:résolue?s?|corrigée?s?)|(?:is|are|remains?|stays?)\s+(?:(?:still|now|currently)\s+)?(?:missing|unresolved|open|pending|unavailable)|(?:est|sont|reste(?:nt)?)\s+(?:(?:toujours|encore|maintenant)\s+)?(?:manquante?s?|indisponibles?|en\s+attente))(?![\p{L}\p{N}])/iu;

function isUnresolvedTail(candidate: string, allowBareMissing = false): boolean {
  return (
    unresolvedPredicate.test(candidate) ||
    requiresDependency.test(candidate) ||
    (allowBareMissing && /^missing(?![\p{L}\p{N}])/iu.test(candidate)) ||
    ((allowBareMissing || !/^(?:missing|without|sans|manquant)/iu.test(candidate)) &&
      accessDependency(candidate) === "blocked")
  );
}

function isHistoricalTailStart(candidate: string): boolean {
  return (
    currentDependency.test(candidate) ||
    isUnresolvedTail(candidate) ||
    !!decisionQuestion(candidate) ||
    explicitDecisionRequest(candidate)
  );
}

// Map an offset in bold-stripped text back to its UTF-16 offset in raw Markdown.
function rawOffsetForStripped(raw: string, strippedIndex: number): number {
  let stripped = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw.startsWith("**", i)) {
      i++;
      continue;
    }
    if (stripped === strippedIndex) return i;
    stripped++;
  }
  return raw.length;
}

// Keep compound historical causes such as "by CI and DNS" or "by CI, DNS," intact,
// while splitting before a joined resolution or current predicate ("and still blocked today").
function parseHistoricalBlocker(sentence: string) {
  const prefix = historicalBlockerPrefix.exec(sentence);
  if (!prefix) return null;
  const index = prefix[0].length;
  const causeIntro = /^\s+(?:by|par)\s+/iu.exec(sentence.slice(index));
  let tail = "";
  if (causeIntro) {
    const causeStart = index + causeIntro[0].length;
    const delim = /[.;:\u2013\u2014!?]/u.exec(sentence.slice(causeStart));
    const causeEnd = Math.min(sentence.length, delim ? causeStart + delim.index : causeStart + 120);
    const causeSlice = sentence.slice(causeStart, causeEnd);
    let splitAt: number | null = null;
    for (const sep of causeSlice.matchAll(
      /(?:,\s*(?:(?:and|et|but|mais)\s+)?|\s+(?:and|et|but|mais)\s+)/giu,
    )) {
      const candidate = sentence.slice(causeStart + sep.index + sep[0].length);
      if (
        resolution.test(candidate) ||
        resolutionLead.test(candidate) ||
        isHistoricalTailStart(candidate)
      ) {
        splitAt = causeStart + sep.index + sep[0].length;
        break;
      }
    }
    if (splitAt !== null) {
      tail = sentence.slice(splitAt);
    } else if (causeEnd - causeStart <= 120) {
      tail = sentence
        .slice(causeEnd)
        .replace(/^[\s,.;:!\u2013\u2014-]*(?:(?:and|et|but|mais)\s+)?/iu, "");
    } else {
      tail = sentence.slice(index).trim();
    }
  } else {
    tail = sentence
      .slice(index)
      .replace(/^[\s,.;:!\u2013\u2014-]*(?:(?:and|et|but|mais)\s+)?/iu, "");
  }
  return { tail: currentState(tail), ongoing: /\b(?:since|depuis)\b/iu.test(prefix[0]) };
}

// "Fixed today, but still blocked by DNS" takes precedence whether it was
// joined to the original incident with a conjunction or a semicolon.
function currentState(tail: string) {
  const resolved = resolutionLead.exec(tail);
  if (resolved) {
    const afterResolution = tail.slice(resolved[0].length);
    if (isHistoricalTailStart(afterResolution)) {
      tail = afterResolution;
    } else if (
      resolvedFollowUp.test(afterResolution) ||
      finishedObservation.test(afterResolution) ||
      isCompletionStatement(afterResolution)
    ) {
      tail = resolved[0].replace(
        /(?:,\s*(?:(?:and|et|but|mais)\s+)?|\s+(?:and|et|but|mais)\s+)$/iu,
        "",
      );
    }
  }
  return tail;
}

// Strip status decoration only for matching. All evidence uses the original span.
function badgeText(text: string): string {
  return text
    .replace(/^(?:❌|🔴|⛔|🛑|✅|🟢)\uFE0F?\s*/u, "")
    .replace(/^(`|\*|_{1,2})(.+)\1$/u, "$2")
    .trim();
}

const categoryHeading =
  /^(?:blockers?|blocages?|(?:open\s+)?decisions?(?: needed| required)?|(?:open\s+)?questions?|summary|status|operational status|release status|bilan|résumé|statut|état(?: opérationnel)?|overview|background|context|notes?|details?|findings?|results?|(?:test|verification|check|build|audit|validation|review)\s+(?:results?|summary|report|status|notes?|findings?|output)|(?:résultats?|bilan|rapport|résumé|notes?)\s+(?:des?\s+)?(?:tests?|vérifications?|contrôles?|validations?))\s*:?$/iu;

const operationalBlockerLine =
  /^(?:(?:the\s+)?(?:publication|deployment|publishing|release|build|ci|pipeline|migration|merge|export|rollout)|(?:la\s+)?(?:publication|livraison|mise\s+en\s+production|migration|compilation|fusion)|(?:le\s+)?(?:d[ée]ploiement|build|pipeline|export))\s+(?:(?:is|are)\s+blocked|est\s+bloqu[ée]e?|sont\s+bloqu[ée]e?s?)(?![\p{L}\p{N}])/iu;

const todoHeading =
  /^(?:remaining(?: work)?|to[- ]?do|next steps?|follow[- ]?ups?|outstanding|still to do|à faire)\s*:?$/iu;

const horizontalRule = /^\s*(?:---+|\*\*\*+|___+)\s*$/u;

const listMarker = /^(?:[-*+•]|\d+[.)])\s+(?:\[ \]\s*)?/u;

const blockExampleLabel = /^(?:example|exemple|ejemplo|beispiel|sample|quote)\s*:$/iu;

const operationalHeading =
  /^(?:[ée]tat opérationnel|operational status|(?:incidents?|blocages?) (?:réels?|actuels?)|(?:actual|current) (?:incidents?|blockers?))\s*:?$/iu;

const examplePrefix = /^(?:attendu|expected|impact)\s*[:–—-]\s*/iu;
const simulationIntro =
  /^(?:(?:les?|ce|un|the|this|a) (?:rapport|report) (?:explique|décrit|explains|describes)|résultats?|simulation|expected|comportement attendu|voici)\b/iu;
const tableCaption =
  /(?<![\p{L}\p{N}])(?:tableau|table|grille|grid|barème|rubric|matrix|matrice|maquette|mock-?up)(?![\p{L}\p{N}])/iu;

function isExampleStatement(sentence: string) {
  // Impact alone can describe a real outage. A comparison in an explicitly
  // hypothetical setup describes how the example was classified.
  return (
    /^(?:attendu|expected)\s*[:–—-]\s*\S/iu.test(sentence) ||
    /^impact\s*[:–—-]\s*(?:avec|si|with|if)\s+.+\s(?:au lieu |instead of )/isu.test(sentence)
  );
}

type LineEntry = { raw: string; index: number };

// Only infer navigation from unstyled list items with nearby control labels.
// Never discard an entire numbered list, which can include a separate ask.
function isNavigationStep(entries: LineEntry[], index: number, heading: string) {
  if (isUiControlLabel(heading)) return true;
  if (
    !/^(?:ouvrir|afficher|sélectionner|open|view|click|click on)\s+(?:(?:la|le|the|a|une?)\s+)?(?:décision|decision|menu|action|onglet|tab|panel|panneau|dialog|boîte de dialogue)\.?$/iu.test(
      heading,
    ) &&
    !/^(?:restart|resume|retry|redémarrer|reprendre|relancer)\s+\d+\s+(?:items?|tasks?|éléments?|tâches?)$/iu.test(
      heading,
    )
  )
    return false;
  // A section name may sit between the initial click and the first button.
  for (const direction of [-1, 1]) {
    for (let distance = 1; distance <= 2; distance++) {
      const neighbor = entries[index + direction * distance]?.raw.trim();
      if (!neighbor || !listMarker.test(neighbor)) break;
      if (isUiControlLabel(neighbor.replace(listMarker, ""))) return true;
    }
  }
  return false;
}

interface TableCell {
  readonly text: string;
  readonly raw: string;
  readonly offset: number;
}

function parseTableRow(raw: string, lineOffset: number) {
  const trimmedEnd = raw.replace(/\s+$/u, "");
  let start = raw.length - raw.trimStart().length;
  let end = trimmedEnd.length;
  if (raw[start] === "|") start++;
  if (end > start && raw[end - 1] === "|" && raw[end - 2] !== "\\") end--;
  const cells: TableCell[] = [];
  let cellStart = start;
  for (let i = start; i <= end; i++) {
    const atPipe = i < end && raw[i] === "|" && (i === 0 || raw[i - 1] !== "\\");
    if (i === end || atPipe) {
      let left = cellStart;
      let right = i;
      while (left < right && /\s/u.test(raw[left]!)) left++;
      while (right > left && /\s/u.test(raw[right - 1]!)) right--;
      const cellRaw = raw.slice(left, right);
      cells.push({
        text: cellRaw.replace(/\*\*/gu, "").trim(),
        raw: cellRaw,
        offset: lineOffset + left,
      });
      cellStart = i + 1;
    }
  }
  const nonEmpty = cells.filter((cell) => cell.raw.length > 0);
  const first = nonEmpty[0];
  const last = nonEmpty.at(-1);
  const innerOffset = first ? first.offset : lineOffset + start;
  const innerRaw =
    first && last
      ? raw.slice(first.offset - lineOffset, last.offset - lineOffset + last.raw.length)
      : "";
  return { cells, innerRaw, innerOffset };
}

function tableAt(entries: LineEntry[], index: number) {
  const entry = entries[index];
  const next = entries[index + 1];
  if (!entry?.raw.includes("|") || !next?.raw.includes("|")) return;
  const header = parseTableRow(entry.raw, entry.index);
  if (tableDelimiterRow.test(next.raw)) return { header, firstRow: index + 2 };
  // Reports also use aligned pipe tables with no Markdown delimiter. Require
  // a recognizable schema and matching row width before consuming prose.
  if (
    header.cells.some((cell) => /^(?:status|state|statut|état)$/iu.test(cell.text)) &&
    header.cells.some((cell) => subjectHeaderColumn.test(cell.text)) &&
    header.cells.length === parseTableRow(next.raw, next.index).cells.length
  )
    return { header, firstRow: index + 1 };
}

function splitSentences(line: string): { raw: string; start: number; end: number }[] {
  const out: { raw: string; start: number; end: number }[] = [];
  const push = (from: number, to: number) => {
    let left = from;
    let right = to;
    while (left < right && /\s/u.test(line[left]!)) left++;
    while (right > left && /\s/u.test(line[right - 1]!)) right--;
    if (left < right) out.push({ raw: line.slice(left, right), start: left, end: right });
  };
  let segStart = 0;
  let closeQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (closeQuote) {
      if (ch === closeQuote) closeQuote = null;
      continue;
    }
    if (ch === "“" || ch === "«" || ch === '"' || ch === "`") {
      const target = ch === "“" ? "”" : ch === "«" ? "»" : ch;
      if (line.indexOf(target, i + 1) > i) {
        closeQuote = target;
        continue;
      }
    }
    if (ch === "." || ch === "!" || ch === "?" || ch === ";") {
      const end = line.startsWith("**", i + 1) ? i + 3 : i + 1;
      if (end === line.length || /\s/u.test(line[end]!)) {
        push(segStart, end);
        i = end - 1;
        segStart = end;
      }
    }
  }
  push(segStart, line.length);
  return out;
}

type BlockContext = {
  readonly kind: "draft" | "navigation" | "fictional" | "optional";
  readonly headingLevel: number | null;
  hasBody: boolean;
  sawBlankAfterBody: boolean;
  afterList: boolean;
  sawUiList: boolean;
};

function openBlock(kind: BlockContext["kind"], headingLevel: number | null): BlockContext {
  return {
    kind,
    headingLevel,
    hasBody: false,
    sawBlankAfterBody: false,
    afterList: false,
    sawUiList: false,
  };
}

// Keep quoted material, examples, drafts, fictional rubrics and fenced code outside both extraction paths.
export function proseLines(
  text: string,
  skippedRequest?: () => void,
  purpose: "decisions" | "progress" = "decisions",
): ProseLine[] {
  const lines: ProseLine[] = [];
  const entries = Array.from(text.matchAll(/[^\n]+|\n(?=\n)/gu), (m) => ({
    raw: m[0],
    index: m.index,
  }));
  let code = false;
  let todo = false;
  let sawCompletion = false;
  let block: BlockContext | null = null;
  let exampleTable = -1;

  const emitSentences = (
    segment: string,
    base: number,
    lineEnd: number,
    isTodo: boolean,
    checkNextLineAnswer: boolean,
    completedRow = false,
    output = lines,
  ) => {
    let answered = false;
    let historyStart: number | undefined;
    const parts = splitSentences(segment);
    for (const [index, part] of parts.entries()) {
      const rawSentence = part.raw;
      const sentence = rawSentence.replace(/\*\*/gu, "");
      const previousHistory = historyStart;
      historyStart = undefined;
      if (answered) {
        answered = false;
        continue;
      }
      if (!sentence || /^["“«`]/u.test(sentence) || closedRequest.test(sentence)) continue;
      if (isExampleStatement(sentence)) continue;
      if (completedRow && purpose === "decisions" && finishedObservation.test(sentence)) continue;
      const history = purpose === "decisions" && parseHistoricalBlocker(sentence);
      if (history || previousHistory !== undefined || (completedRow && purpose === "decisions")) {
        const tail = history
          ? history.tail
          : previousHistory !== undefined
            ? currentState(sentence)
            : sentence;
        if (history && !tail) {
          // A ready row supplies a current status. Prose needs explicit
          // evidence about this same incident before dropping a past clause.
          const next = currentState(parts[index + 1]?.raw.replace(/\*\*/gu, "") ?? "");
          if (
            (completedRow && !history.ongoing) ||
            resolution.test(next) ||
            currentDependency.test(next) ||
            isUnresolvedTail(next, true)
          ) {
            historyStart = part.start;
            continue;
          }
        }
        if ((history || previousHistory !== undefined) && resolution.test(tail)) continue;
        // Quote a recurrence on its own. "Not fixed yet" needs the preceding
        // incident for context. Keep both fragments in a single source span.
        const start =
          (history && history.ongoing) || currentDependency.test(tail)
            ? part.start
            : isUnresolvedTail(tail, true)
              ? history
                ? part.start
                : previousHistory
              : undefined;
        const sentenceDecision = !!decisionQuestion(sentence) || explicitDecisionRequest(sentence);
        const tailDecision =
          !!history && (!!decisionQuestion(tail) || explicitDecisionRequest(tail));
        if (
          start !== undefined &&
          !sentenceDecision &&
          !tailDecision &&
          emitBlocker(segment.slice(start, part.end), base + start, output)
        )
          continue;
        if (tailDecision && !sentenceDecision) {
          const strippedIndex = sentence.endsWith(tail)
            ? sentence.length - tail.length
            : sentence.indexOf(tail);
          if (strippedIndex >= 0) {
            const tailOffset = rawOffsetForStripped(rawSentence, strippedIndex);
            const postCompletion = sawCompletion;
            output.push({
              line: tail,
              raw: rawSentence.slice(tailOffset),
              offset: base + part.start + tailOffset,
              todo: isTodo,
              ...(postCompletion ? { postCompletion: true } : {}),
            });
            continue;
          }
        }
      }
      if (
        checkNextLineAnswer &&
        sentence.endsWith("?") &&
        part.end === segment.length &&
        /^\n[ \t]*(?:\*\*)?(?:answer|réponse)(?:\*\*)?[ \t]*:[ \t*]*[^\s*]/iu.test(
          text.slice(lineEnd),
        )
      )
        continue;
      if (
        sentence.endsWith("?") &&
        /^\s*(?:\*\*)?(?:yes|no|oui|non|sí|ja|nein|ya (?:eligió|elegimos|decidimos)|already|we (?:did|chose|decided)|answer|réponse|of course|because)\b/iu.test(
          segment.slice(part.end),
        )
      ) {
        answered = true;
        continue;
      }
      if (unsafeCandidate.test(sentence)) {
        if (
          /[?]|\b(?:choose|decid\w+|which|preference|should|approval|choisir|décision|choix|préférence|confirm\w+)\b/iu.test(
            sentence,
          )
        )
          skippedRequest?.();
        continue;
      }
      const postCompletion = sawCompletion;
      if (isCompletionStatement(sentence)) sawCompletion = true;
      output.push({
        line: sentence,
        raw: rawSentence,
        offset: base + part.start,
        todo: isTodo,
        ...(postCompletion ? { postCompletion: true } : {}),
      });
    }
  };

  const emitBlocker = (rawSpan: string, offset: number, output = lines) => {
    const cleanText = rawSpan.replace(/\*\*/gu, "").trim();
    if (!cleanText || closedRequest.test(cleanText) || isNegatedBlocker(cleanText)) return false;
    if (unsafeCandidate.test(cleanText)) {
      skippedRequest?.();
      return false;
    }
    output.push({
      line: cleanText,
      raw: rawSpan,
      offset,
      todo: false,
      explicitBlocker: true,
    });
    return true;
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const { raw } = entry;
    if (/^\s*(?:```|~~~)/u.test(raw)) {
      code = !code;
      if (block) {
        block.hasBody = true;
        block.sawBlankAfterBody = false;
        block.afterList = false;
      }
      continue;
    }
    if (code) continue;

    if (!raw.trim()) {
      todo = false;
      if (block && block.hasBody) {
        block.sawBlankAfterBody = true;
        block.afterList = false;
      }
      continue;
    }

    if (horizontalRule.test(raw)) {
      todo = false;
      // A section separator ends both plain and Markdown draft sections.
      block = null;
      continue;
    }

    const atx = /^\s*(#{1,6})\s+(.*)$/u.exec(raw);
    if (atx) {
      const level = atx[1]!.length;
      const bodyRaw = atx[2]!.replace(/\s+#+\s*$/u, "").trim();
      const heading = bodyRaw.replace(/\*\*/gu, "").trim();
      if (isOwnerReturnHeading(heading) || matchOwnerReturnPrefix(bodyRaw)) {
        block = null;
        todo = false;
        sawCompletion = false;
        const prefix = matchOwnerReturnPrefix(bodyRaw);
        if (!prefix) continue;
        const startInRaw = raw.indexOf(bodyRaw) + prefix.length;
        let endInRaw = raw.indexOf(bodyRaw) + bodyRaw.length;
        if (
          prefix.startsWith("**") &&
          !prefix.endsWith("**") &&
          raw.slice(startInRaw, endInRaw).endsWith("**")
        )
          endInRaw -= 2;
        const remainder = raw.slice(startInRaw, endInRaw).trim();
        if (remainder) {
          const offset = entry.index + raw.indexOf(remainder, startInRaw);
          emitSentences(remainder, offset, entry.index + raw.length, false, true);
        }
        continue;
      }
      if (block) {
        if (
          block.headingLevel !== null &&
          level > block.headingLevel &&
          !(block.kind === "fictional" && operationalHeading.test(heading))
        ) {
          block.hasBody = true;
          block.sawBlankAfterBody = false;
          block.afterList = false;
          continue;
        }
        block = null;
      }
      todo = false;
      if (todoHeading.test(heading)) {
        todo = true;
        continue;
      }
      if (isNavigationContext(heading)) {
        block = openBlock("navigation", level);
        continue;
      }
      if (isDraftContext(heading)) {
        block = openBlock("draft", level);
        continue;
      }
      if (isSimulatedOrRubricContext(heading, true)) {
        block = openBlock("fictional", level);
        continue;
      }
      if (isOptionalContext(heading, true)) {
        block = openBlock("optional", level);
        continue;
      }
      if (categoryHeading.test(heading) || operationalHeading.test(heading)) continue;
      const bodyOffset = entry.index + raw.indexOf(bodyRaw);
      emitSentences(bodyRaw, bodyOffset, entry.index + raw.length, false, true);
      continue;
    }

    const trimmed = raw.trim();
    const leadingWs = raw.length - raw.trimStart().length;
    const listMatch = listMarker.exec(trimmed);
    const isList = !!listMatch;
    const isQuote = trimmed.startsWith(">");
    const strippedStart = leadingWs + (listMatch ? listMatch[0].length : 0);
    const strippedLine = trimmed.slice(listMatch ? listMatch[0].length : 0);
    const heading = strippedLine.replace(/\*\*/gu, "").trim();

    if (block) {
      if (block.kind === "fictional" && !isList && !isQuote && operationalHeading.test(heading)) {
        block = null;
        todo = false;
        sawCompletion = false;
        continue;
      }
      const ownerPrefix = !isQuote && !isList ? matchOwnerReturnPrefix(strippedLine) : null;
      if (ownerPrefix || (!isQuote && !isList && isOwnerReturnHeading(heading))) {
        block = null;
        todo = false;
        sawCompletion = false;
        if (!ownerPrefix) continue;
        const strippedStart = raw.indexOf(strippedLine);
        const startInRaw = strippedStart + ownerPrefix.length;
        let endInRaw = strippedStart + strippedLine.length;
        if (
          ownerPrefix.startsWith("**") &&
          !ownerPrefix.endsWith("**") &&
          raw.slice(startInRaw, endInRaw).endsWith("**")
        )
          endInRaw -= 2;
        const remainder = raw.slice(startInRaw, endInRaw).trim();
        if (remainder) {
          const offset = entry.index + raw.indexOf(remainder, startInRaw);
          emitSentences(remainder, offset, entry.index + raw.length, false, true);
        }
        continue;
      }
      const nonDraftHeadingExit = block.kind === "fictional" || block.kind === "navigation";
      const styledHeading = heading.endsWith(":") || strippedLine.startsWith("**");
      if (
        !isQuote &&
        !isList &&
        block.hasBody &&
        categoryHeading.test(heading) &&
        (block.headingLevel === null || nonDraftHeadingExit) &&
        styledHeading
      ) {
        block = null;
        todo = false;
        sawCompletion = false;
        continue;
      }
      if (
        (block.headingLevel === null || (nonDraftHeadingExit && styledHeading)) &&
        block.sawBlankAfterBody &&
        !isQuote &&
        !isList &&
        todoHeading.test(heading)
      ) {
        block = null;
        todo = true;
        continue;
      }
      const allowPreferenceExit = block.kind !== "draft" || block.sawUiList;
      if (
        (block.sawBlankAfterBody || block.afterList) &&
        !isQuote &&
        !isList &&
        (isOwnerReturnQuestion(heading, allowPreferenceExit) ||
          (block.kind === "navigation" && block.afterList && !!decisionQuestion(heading)) ||
          (block.sawBlankAfterBody &&
            block.kind !== "draft" &&
            !isNegatedBlocker(heading) &&
            operationalBlockerLine.test(heading)) ||
          (block.sawBlankAfterBody &&
            nonDraftHeadingExit &&
            (!!decisionQuestion(heading) ||
              explicitDecisionRequest(heading) ||
              accessDependency(heading) === "blocked")))
      ) {
        block = null;
        todo = false;
        sawCompletion = false;
      } else {
        block.hasBody = true;
        const uiListItem = isList && isUiControlLabel(heading);
        if (uiListItem) block.sawUiList = true;
        block.afterList = isList && (block.kind === "navigation" || uiListItem);
        // Allow a short hand-off paragraph between the document and a direct owner question.
        if (isList || isQuote || heading.endsWith("?")) block.sawBlankAfterBody = false;
        continue;
      }
    }

    const table = !isQuote && tableAt(entries, i);
    if (table) {
      const { header, firstRow } = table;
      const nonOperational =
        i === exampleTable || isNonOperationalTableHeader(header.cells.map((c) => c.text));
      const columns = header.cells.map(({ text }) => ({
        status: statusHeaderCell.test(text),
        blocker: blockerHeaderColumn.test(text),
        subject: subjectHeaderColumn.test(text),
        task: taskHeaderColumn.test(text),
        decision: decisionHeaderColumn.test(text),
        forecast: isForecastHeader(text),
      }));
      const structured = columns.some(
        (column) => column.status || column.blocker || column.task || column.decision,
      );
      let rowIndex = firstRow;
      while (rowIndex < entries.length) {
        const rowEntry = entries[rowIndex]!;
        const rowTrimmed = rowEntry.raw.trim();
        if (
          !rowTrimmed ||
          /^\s*(?:```|~~~|#{1,6}\s|>)/u.test(rowEntry.raw) ||
          !rowEntry.raw.includes("|") ||
          tableDelimiterRow.test(rowEntry.raw) ||
          (rowIndex > firstRow && tableAt(entries, rowIndex))
        )
          break;
        if (!nonOperational) {
          const parsedRow = parseTableRow(rowEntry.raw, rowEntry.index);
          const completedRow = parsedRow.cells.some(
            (cell, index) => columns[index]?.status && completedStatus.test(badgeText(cell.text)),
          );
          // Classify individual sentences before quoting the row. A blocker
          // can share its cell with a task, a question or a resolved incident.
          const fragments = parsedRow.cells.flatMap((cell, index) => {
            const column = columns[index];
            const statusField = column?.status || column?.blocker;
            const value = statusField ? badgeText(cell.text) : cell.text;
            if (!value || completedStatus.test(value) || emptyTableCell.test(value)) return [];
            const badge = (!structured || statusField) && bareBlockerBadge.test(value);
            const sentences: ProseLine[] = [];
            if (badge) {
              sentences.push({ line: value, raw: cell.raw, offset: cell.offset, todo: false });
            } else {
              emitSentences(
                cell.raw,
                cell.offset,
                cell.offset + cell.raw.length,
                todo && !!column?.task,
                false,
                completedRow,
                sentences,
              );
            }
            return sentences.map((entry) => {
              const { line } = entry;
              const metadata = structured && (column?.subject || column?.forecast);
              const decision = !!decisionQuestion(line) || explicitDecisionRequest(line);
              const task =
                !metadata &&
                (entry.todo ||
                  ((column?.task || sentences.length > 1) &&
                    taskVerb.test(line) &&
                    !finishedObservation.test(line)));
              const work = task || decision;
              const blocker =
                !work &&
                !entry.explicitBlocker &&
                (badge || (column?.blocker && !isNegatedBlocker(line)));
              return { entry, metadata, work, blocker, badge };
            });
          });
          const anchor = fragments.findIndex((part) => part.blocker);
          if (anchor < 0) {
            for (const { entry, metadata, work } of fragments)
              if (!metadata || work) lines.push(entry);
          } else if (
            fragments.some((part) => part.work) ||
            !emitBlocker(parsedRow.innerRaw, parsedRow.innerOffset)
          ) {
            // A status and its explanation describe one blocker. Preserve a
            // contiguous source quote up to the nearest separate obligation,
            // falling back to the badge itself if nearby text is unsafe.
            const { entry: marker, badge } = fragments[anchor]!;
            let start = marker.offset;
            let end = marker.offset + marker.raw.length;
            for (let j = anchor - 1; badge && j >= 0 && !fragments[j]!.work; j--)
              start = fragments[j]!.entry.offset;
            for (let j = anchor + 1; j < fragments.length && !fragments[j]!.work; j++) {
              const { entry, metadata } = fragments[j]!;
              if (!metadata) end = entry.offset + entry.raw.length;
            }
            for (const { entry, work } of fragments) {
              if (work) lines.push(entry);
              if (entry === marker && !emitBlocker(text.slice(start, end), start)) {
                if (!emitBlocker(text.slice(start, marker.offset + marker.raw.length), start))
                  emitBlocker(marker.raw, marker.offset);
              }
            }
          }
        }
        rowIndex++;
      }
      i = rowIndex - 1;
      continue;
    }

    if (blockExampleLabel.test(heading)) {
      block = openBlock("draft", null);
      todo = false;
      continue;
    }

    if (
      /^\s*\*\*(?:answer|réponse)(?:\*\*)?[ \t]*:/iu.test(raw) ||
      /^\s*(?:>|(?:[-*+]|\d+[.)]) \[x\]|["“«`]|(?:example|exemple|ejemplo|beispiel|sample|quote)\s*:|e\.g\.\s*[: ,]|(?:answered|résolu|réponse|answer)\s*[: ,])/iu.test(
        raw,
      )
    )
      continue;

    if (todoHeading.test(heading)) {
      todo = true;
      continue;
    }

    const ownerPrefix = !isList ? matchOwnerReturnPrefix(strippedLine) : null;
    if (ownerPrefix || (!isList && isOwnerReturnHeading(heading))) {
      todo = false;
      sawCompletion = false;
      if (!ownerPrefix) continue;
      const strippedStart = raw.indexOf(strippedLine);
      const startInRaw = strippedStart + ownerPrefix.length;
      let endInRaw = strippedStart + strippedLine.length;
      if (
        ownerPrefix.startsWith("**") &&
        !ownerPrefix.endsWith("**") &&
        raw.slice(startInRaw, endInRaw).endsWith("**")
      )
        endInRaw -= 2;
      const remainder = raw.slice(startInRaw, endInRaw).trim();
      if (remainder) {
        const offset = entry.index + raw.indexOf(remainder, startInRaw);
        emitSentences(remainder, offset, entry.index + raw.length, false, true);
      }
      continue;
    }

    const colon = heading.indexOf(":");
    const isColonBlock = heading.endsWith(":");
    const isStandaloneBold = /^\s*\*\*[^*]+\*\*\s*:?\s*$/u.test(raw) && !/[.?!]$/u.test(heading);
    const opensBlock = !isList && (isColonBlock || isStandaloneBold);
    // “Drafted the agenda.” reports work, even though decision extraction
    // must keep recipient questions in a draft out of the user's inbox.
    const completedDraft = purpose === "progress" && colon < 0 && /^drafted\s+\S/iu.test(heading);
    const contextProbe = colon < 0 ? heading : heading.slice(0, colon + 1);
    if (
      !isList &&
      isSimulatedOrRubricContext(contextProbe, true, heading) &&
      !heading.includes("?")
    ) {
      let next = i + 1;
      while (entries[next] && !entries[next]!.raw.trim()) next++;
      if (tableCaption.test(contextProbe) && tableAt(entries, next)) {
        // A caption belongs only to its following table, whatever punctuation
        // or column names the author chose. Leave the next section untouched.
        exampleTable = next;
        todo = false;
        continue;
      }
      if (opensBlock || (colon < 0 && simulationIntro.test(heading))) {
        block = openBlock("fictional", null);
        todo = false;
        continue;
      }
      if (colon >= 0) {
        todo = false;
        continue;
      }
    }
    if (!completedDraft && isNavigationContext(contextProbe)) {
      if (opensBlock) block = openBlock("navigation", null);
      todo = false;
      continue;
    }
    if (!completedDraft && isDraftContext(contextProbe)) {
      if (opensBlock) block = openBlock("draft", null);
      todo = false;
      continue;
    }
    if (isOptionalContext(contextProbe, opensBlock)) {
      if (opensBlock) block = openBlock("optional", null);
      todo = false;
      continue;
    }
    if (opensBlock && categoryHeading.test(heading)) {
      todo = false;
      continue;
    }
    if (!strippedLine) continue;
    const isCheckbox = /^\s*(?:[-*+]|\d+[.)]) \[ \]/u.test(raw);
    if (isList && !todo && !isCheckbox && isNavigationStep(entries, i, heading)) continue;
    const base = entry.index + strippedStart;
    const continuation = entries[i + 1];
    if (
      examplePrefix.test(heading) &&
      !/[.!?;]/u.test(heading) &&
      continuation &&
      /^\s*\p{Ll}/u.test(continuation.raw)
    ) {
      const end = continuation.index + continuation.raw.length;
      const paragraph = text.slice(base, end);
      if (isExampleStatement(paragraph.replace(/\s+/gu, " "))) {
        emitSentences(paragraph, base, end, false, true);
        i++;
        continue;
      }
    }
    emitSentences(strippedLine, base, entry.index + raw.length, todo || isCheckbox, true);
  }
  return lines;
}

// Fenced reports from providers without structured output use the persisted
// channel name "legacy". Only that channel accepts unversioned reports.
function parseFencedReport(value: unknown) {
  const report = object(value);
  if (
    !report ||
    "version" in report ||
    !clean(report.summary) ||
    !["completed", "blocked", "failed", "partial"].includes(String(report.outcome)) ||
    !["decisions", "blockers", "nextSteps", "changes", "verification", "evidence"].every((k) =>
      Array.isArray(report[k]),
    )
  )
    return null;
  return report;
}

export function parseWorkerReport(
  reply: string,
  status: string,
  truncated = false,
  nativeOutput?: unknown,
) {
  const text = redactCredentials(cutUtf16Safe(reply, 64_000));
  let overflow = truncated || reply.length > 64_000;
  const items: ReportItem[] = [];
  const decisionDetails: Record<string, DecisionDetail> = {};
  const claims = {
    changes: [] as string[],
    verification: [] as string[],
    evidence: [] as string[],
  };
  const seen = new Set<string>();
  const primary: {
    report?: WorkerReportV1 | Record<string, unknown>;
    channel: "native" | "legacy" | "prose";
  } = { channel: "prose" };
  let inconsistent = false;
  const add = (
    kind: ReportItem["kind"],
    raw: unknown,
    origin: ReportItem["origin"],
    extra: Partial<ReportItem> = {},
  ) => {
    const data = object(raw);
    const value = data ? (data.question ?? data.text) : raw;
    const description = clean(value);
    if (!description || typeof value !== "string" || value.length > 520) {
      overflow = true;
      return;
    }
    const labels = Array.isArray(data?.options)
      ? data.options.map((o: unknown) => clean(object(o)?.label ?? o)).filter(Boolean)
      : [];
    const options = Array.from(new Set<string>(labels));
    if (options.length > 6) {
      overflow = true;
      return;
    }
    const id = extra.id ?? itemKey(kind, description, options);
    if (seen.has(id)) return id;
    if (items.length >= 32) {
      overflow = true;
      return;
    }
    if (
      origin === "prose" &&
      items.some((i) => i.kind === kind && itemKey(kind, i.text) === itemKey(kind, description))
    )
      return;
    seen.add(id);
    items.push({
      id,
      kind,
      text: description,
      ...(origin ? { origin } : {}),
      ...(options.length ? { options } : {}),
      ...extra,
    });
    return id;
  };
  function ingest(input: unknown, source: "native" | "legacy") {
    const parsed = validateWorkerReport(input);
    const full = parsed.ok ? parsed.report : source === "legacy" ? parseFencedReport(input) : null;
    const data = object(input);
    if (!full) inconsistent = true;
    if (!data) return;
    if (!full && ("version" in data || source === "native")) {
      // Partial wire data is evidence, never authority. Surface recognizable
      // obligations for inspection without offering invalid options as consent.
      for (const field of ["decisions", "blockers", "nextSteps"]) {
        const entries = data[field];
        if (!Array.isArray(entries)) continue;
        if (entries.length > 32) overflow = true;
        for (const candidate of entries.slice(0, 32)) add("review", candidate, source);
      }
      return;
    }
    if (full && !primary.report) {
      primary.report = full;
      primary.channel = source;
    } else if (full && primary.report && full.summary !== primary.report.summary)
      inconsistent = true;
    for (const key of ["changes", "verification", "evidence"] as const) {
      const values = data[key];
      if (!Array.isArray(values)) continue;
      for (const entry of values) {
        const claim = clean(object(entry)?.text ?? object(entry)?.description ?? entry);
        if (!claim || claims[key].length >= 32) {
          overflow = true;
          continue;
        }
        if (!claims[key].includes(claim)) claims[key].push(claim);
      }
    }
    const ids = new Map<string, string>();
    const evidence = new Map(
      parsed.ok
        ? parsed.report.evidence.map(({ key, description }) => [key, clean(description)] as const)
        : [],
    );
    const safeDetail = (value: string) =>
      !!value && !unsafeCandidate.test(value) && !isPrivateSetup(value);
    for (const [section, kind] of [
      ["decisions", "decision"],
      ["blockers", "blocker"],
      ["nextSteps", "task"],
    ] as const) {
      const entries = data[section];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const info = object(entry);
        const decision = parsed.ok
          ? parsed.report.decisions.find((d) => d.key === info?.key)
          : undefined;
        const rec = decision?.recommendation;
        const subject = clean(decision?.subject, 140);
        const detail: DecisionDetail | undefined = decision && {
          redacted:
            (decision.subject !== undefined && !safeDetail(subject)) ||
            (decision.context !== undefined && !safeDetail(clean(decision.context))) ||
            decision.evidenceKeys.some((key) => !safeDetail(evidence.get(key) ?? "")) ||
            decision.options.some(
              (option) =>
                option.consequence !== undefined && !safeDetail(clean(option.consequence)),
            ),
          ...(safeDetail(clean(decision.key)) && clean(decision.key) === decision.key
            ? { key: decision.key }
            : {}),
          ...(safeDetail(subject) ? { subject } : {}),
          facts: [
            ...new Set(
              [
                clean(decision.context),
                ...decision.evidenceKeys.map((key) => evidence.get(key) ?? "").sort(),
              ].filter(
                (value) =>
                  safeDetail(value) && !isRepeatedDecisionText(value, [decision.question, subject]),
              ),
            ),
          ],
          consequences: decision.options
            .flatMap((option) => {
              const text = clean(option.consequence);
              return safeDetail(text) &&
                !isRepeatedDecisionText(text, [option.label, decision.question])
                ? [{ label: clean(option.label), detail: text }]
                : [];
            })
            .sort((a, b) => a.label.localeCompare(b.label)),
        };
        // A validated key is local to this report. Include it only in the item ID.
        // Reusing an answer across reports always requires a separate scope and
        // content check. Reordering the same labels or evidence changes neither.
        const localId =
          parsed.ok && info
            ? "item_" +
              sha256Hex(
                JSON.stringify([
                  kind,
                  info.key,
                  clean(info.question ?? info.text),
                  decision?.options.map((option) => clean(option.label)).sort(),
                  decision?.allowCustom,
                  detail?.subject,
                  detail?.facts,
                  detail?.consequences,
                ]),
              ).slice(0, 20)
            : undefined;
        const id = add(kind, entry, source, {
          ...(localId ? { id: localId } : {}),
          ...(decision ? { allowCustom: decision.allowCustom } : {}),
          ...(rec && decision
            ? {
                recommendation: {
                  index: decision.options.findIndex((o) => o.key === rec.optionKey),
                  rationale: clean(rec.rationale),
                },
              }
            : {}),
          ...(parsed.ok && Array.isArray(info?.evidenceKeys)
            ? { evidenceKeys: info.evidenceKeys.map((e: unknown) => clean(e)) }
            : {}),
        });
        if (id && detail) decisionDetails[id] = detail;
        if (id && typeof info?.key === "string") ids.set(info.key, id);
      }
    }
    if (parsed.ok)
      for (const step of parsed.report.nextSteps) {
        if (!step.dependsOn.length) continue;
        const i = items.findIndex((v) => v.id === ids.get(step.key));
        const dependsOn = step.dependsOn.flatMap((k) => ids.get(k) ?? []);
        if (
          i < 0 ||
          dependsOn.length !== step.dependsOn.length ||
          dependsOn.includes(items[i]!.id)
        ) {
          overflow = true;
          continue;
        }
        items[i] = { ...items[i]!, dependsOn };
      }
  }
  if (nativeOutput != null) ingest(nativeOutput, "native");
  const prose = text.replace(
    /```echo-report\s*([\s\S]*?)(?:```|$)/giu,
    (all: string, payload: string) => {
      try {
        if (!all.endsWith("```") || Buffer.byteLength(payload) > 32768) overflow = true;
        else ingest(JSON.parse(payload), "legacy");
      } catch {
        inconsistent = true;
      }
      return all.replace(/[^\n]/gu, " ");
    },
  );
  const context: ProseFragment[] = [];
  const positions: ProseQuestionSpan[] = [];
  const seenQuestions = new Set<string>();
  for (const { line, offset, todo, raw, explicitBlocker, postCompletion } of proseLines(prose)) {
    const quote =
      postCompletion && isPostCompletionOffer(line) ? undefined : decisionQuestion(line);
    if (quote) {
      const rawAt = raw.indexOf(quote);
      const qOffset = offset + Math.max(0, rawAt);
      const id = add("decision", quote, "prose", { offset: qOffset });
      const at = line.indexOf(quote);
      const qStart =
        at > 0 ? (rawAt > 0 ? qOffset : Math.min(offset + raw.length, offset + at)) : offset;
      if (at > 0) context.push({ text: line.slice(0, at), start: offset, end: qStart });
      if (id && !seenQuestions.has(id)) {
        seenQuestions.add(id);
        positions.push({ id, start: qStart, end: offset + raw.length });
      }
      continue;
    }
    if (explicitDecisionRequest(line)) {
      const id = add("decision", line, "prose", { offset });
      if (id && !seenQuestions.has(id)) {
        seenQuestions.add(id);
        positions.push({ id, start: offset, end: offset + raw.length });
      }
      continue;
    }
    if (
      explicitBlocker ||
      (!isNegatedBlocker(line) &&
        /^(?:blocked|blocker|waiting for|obtain .*credentials|requires? (?:access|approval|sign-in))\b/iu.test(
          line,
        ))
    )
      add("blocker", line, "prose", { offset });
    else if (
      !isOptionalOffer(line) &&
      !isReportedCopy(line) &&
      (todo ||
        /^(?:add|deploy|test|implement|fix|investigate|run|verify|update|remove|check|review|migrate)\b/iu.test(
          line,
        ))
    )
      add("task", line, "prose", { offset });
    context.push({ text: line, start: offset, end: offset + raw.length });
  }
  // Preserve explicit dependencies and keep ambiguous deployment requests behind
  // their prerequisites. Never treat a free-form instruction as release consent.
  const prerequisiteIds = items
    .filter((i) => i.kind === "decision" || i.kind === "blocker")
    .map((i) => i.id);
  if (prerequisiteIds.length)
    for (const [index, item] of items.entries()) {
      if (
        item.kind === "task" &&
        !item.dependsOn &&
        /\b(?:after|once|until|après|ensuite)\b/iu.test(item.text)
      )
        items[index] = { ...item, dependsOn: prerequisiteIds };
    }
  const main = primary.report;
  const summary =
    cleanSummary(main?.summary, 550) ||
    cleanSummary(prose, 550) ||
    (status === "failed"
      ? "The worker stopped before providing a result."
      : "No final message was captured.");
  if (
    main?.outcome === "completed" &&
    items.some((i) => i.origin === "prose" && i.kind !== "review")
  )
    inconsistent = true;
  const analysisRequired = !!prose.trim() || inconsistent || overflow;
  const proseContext: Partial<ReturnType<typeof proseDecisionContext>> = main
    ? {}
    : proseDecisionContext(prose, context, positions, overflow);
  items.push({
    id: "review",
    kind: "review",
    text: overflow
      ? "Inspect the remaining output with echo_read_thread and account for omitted items."
      : inconsistent
        ? "The submitted report was incomplete or inconsistent. Check the original result for missing work."
        : "Verify the result, check for missed decisions and account for further work.",
  });
  return {
    report: {
      summary,
      ...(Object.keys(decisionDetails).length ? { decisionDetails } : {}),
      // Retain the full report for review. The Action should not quote a
      // recipient's draft or cut a repeated question off at the summary limit.
      ...proseContext,
      outcome: status !== "completed" ? status : main ? String(main.outcome) : "unverified",
      structured: !!main,
      channel: primary.channel,
      truncated: overflow,
      inconsistent,
      analysisRequired,
      ...claims,
    },
    items,
  };
}
