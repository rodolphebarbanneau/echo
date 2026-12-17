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
  blockerHeaderColumn,
  decisionHeaderColumn,
  decisionQuestion,
  explicitDecisionRequest,
  isCompletionStatement,
  isDraftContext,
  isNegatedBlocker,
  isNonOperationalTableHeader,
  isOptionalContext,
  isOptionalOffer,
  isOwnerReturnHeading,
  isOwnerReturnQuestion,
  isPostCompletionOffer,
  isReportedCopy,
  isScheduleHeader,
  isSimulatedOrRubricContext,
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
      | "stopped";
    readonly reference?: string;
    /** A replay can refer to a step whose ID belongs to an earlier run. */
    readonly stepId?: string;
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
    ? redactCredentials(value).replace(/\s+/gu, " ").trim().slice(0, limit)
    : "";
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
  readonly tableBlocker?: boolean;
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
const historicalBlocker =
  /^(?:blocked|bloquée?s?)\s+(?:yesterday|previously|earlier|hier|auparavant)(?![\p{L}\p{N}])(?:\s+(?:by|par)\s+[^,.;:\u2013\u2014!?]{1,80})?[\s,.;:!\u2013\u2014-]*/iu;
const resolution =
  /^(?:(?:now|depuis|désormais)\s+)?(?:fixed|resolved|cleared|résolue?s?|corrigée?s?)(?:\s+(?:today|this (?:morning|afternoon|evening)|aujourd['’]hui|ce (?:matin|soir)|(?:by|par) [^,.;!?]{1,80}))?\s*[.!;]?$/iu;
const currentDependency =
  /^(?:(?:still|now|currently)\s+(?:blocked|waiting (?:for|on))|(?:toujours|encore|maintenant)\s+(?:bloquée?s?|en attente))(?![\p{L}\p{N}])/iu;
const stillUnresolved =
  /^(?:(?:still )?(?:open|unresolved|no fix|not (?:yet )?(?:fixed|resolved|cleared))|missing|waiting (?:for|on)|en attente|(?:toujours )?(?:non |pas (?:encore )?)(?:résolue?s?|corrigée?s?))(?![\p{L}\p{N}])/iu;

// Strip status decoration only for matching. All evidence uses the original span.
function badgeText(text: string): string {
  return text
    .replace(/^(?:❌|🔴|⛔|🛑|✅|🟢)\uFE0F?\s*/u, "")
    .replace(/^(`|\*|_{1,2})(.+)\1$/u, "$2")
    .trim();
}

const categoryHeading =
  /^(?:blockers?|decisions?(?: needed| required)?|questions?|open questions?|summary|status|operational status|release status|bilan|résumé|statut|état(?: opérationnel)?|overview|background|context|notes?|details?|findings?|results?)\s*:?$/iu;

const todoHeading =
  /^(?:remaining(?: work)?|to[- ]?do|next steps?|follow[- ]?ups?|outstanding|still to do|à faire)\s*:?$/iu;

const horizontalRule = /^\s*(?:---+|\*\*\*+|___+)\s*$/u;

const listMarker = /^(?:[-*+•]|\d+[.)])\s+(?:\[ \]\s*)?/u;

const blockExampleLabel = /^(?:example|exemple|ejemplo|beispiel|sample|quote)\s*:$/iu;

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
  readonly kind: "draft" | "fictional" | "optional";
  readonly headingLevel: number | null;
  hasBody: boolean;
  sawBlankAfterBody: boolean;
};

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
    for (const part of splitSentences(segment)) {
      const rawSentence = part.raw;
      const sentence = rawSentence.replace(/\*\*/gu, "");
      const previousHistory = historyStart;
      historyStart = undefined;
      if (answered) {
        answered = false;
        continue;
      }
      if (!sentence || /^["“«`]/u.test(sentence) || closedRequest.test(sentence)) continue;
      if (completedRow && purpose === "decisions") {
        if (finishedObservation.test(sentence)) continue;
        const history = historicalBlocker.exec(sentence);
        const tail = history ? sentence.slice(history[0].length) : sentence;
        if (history && !tail) {
          historyStart = part.start;
          continue;
        }
        if ((history || previousHistory !== undefined) && resolution.test(tail)) continue;
        // Quote a recurrence on its own. "Not fixed yet" needs the preceding
        // incident for context. Keep both fragments in a single source span.
        const start = currentDependency.test(tail)
          ? part.start
          : stillUnresolved.test(tail)
            ? history
              ? part.start
              : previousHistory
            : undefined;
        if (
          start !== undefined &&
          !decisionQuestion(sentence) &&
          !explicitDecisionRequest(sentence) &&
          emitTableBlocker(segment.slice(start, part.end), base + start, output)
        )
          continue;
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

  const emitTableBlocker = (rawSpan: string, offset: number, output = lines) => {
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
      tableBlocker: true,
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
      }
      continue;
    }
    if (code) continue;

    if (!raw.trim()) {
      todo = false;
      if (block && block.hasBody) block.sawBlankAfterBody = true;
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
        if (block.headingLevel !== null && level > block.headingLevel) {
          block.hasBody = true;
          block.sawBlankAfterBody = false;
          continue;
        }
        block = null;
      }
      todo = false;
      if (todoHeading.test(heading)) {
        todo = true;
        continue;
      }
      if (isDraftContext(heading)) {
        block = { kind: "draft", headingLevel: level, hasBody: false, sawBlankAfterBody: false };
        continue;
      }
      if (isSimulatedOrRubricContext(heading, true)) {
        block = {
          kind: "fictional",
          headingLevel: level,
          hasBody: false,
          sawBlankAfterBody: false,
        };
        continue;
      }
      if (isOptionalContext(heading, true)) {
        block = { kind: "optional", headingLevel: level, hasBody: false, sawBlankAfterBody: false };
        continue;
      }
      if (categoryHeading.test(heading)) continue;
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
      if (
        !isQuote &&
        !isList &&
        block.hasBody &&
        categoryHeading.test(heading) &&
        (block.headingLevel === null || block.kind === "fictional") &&
        (heading.endsWith(":") || strippedLine.startsWith("**"))
      ) {
        block = null;
        todo = false;
        sawCompletion = false;
        continue;
      }
      if (
        block.headingLevel === null &&
        block.sawBlankAfterBody &&
        !isQuote &&
        !isList &&
        todoHeading.test(heading)
      ) {
        block = null;
        todo = true;
        continue;
      }
      if (
        block.sawBlankAfterBody &&
        !isQuote &&
        !isList &&
        (isOwnerReturnQuestion(heading) ||
          (block.kind !== "draft" &&
            /^(?:publication|deployment|publishing|release|la publication|le déploiement) (?:is blocked|est bloqu[ée]+)/iu.test(
              heading,
            )))
      ) {
        block = null;
        todo = false;
        sawCompletion = false;
      } else {
        block.hasBody = true;
        // Allow a short hand-off paragraph between the document and a direct owner question.
        if (isList || isQuote || heading.endsWith("?")) block.sawBlankAfterBody = false;
        continue;
      }
    }

    // Markdown table: inspect header + delimiter to skip fictional/rubric tables
    // and extract operational rows cleanly.
    const nextEntry = entries[i + 1];
    if (!isQuote && raw.includes("|") && nextEntry && tableDelimiterRow.test(nextEntry.raw)) {
      const header = parseTableRow(raw, entry.index);
      let intro = i - 1;
      while (intro >= 0 && !entries[intro]!.raw.trim()) intro--;
      const nonOperational =
        isNonOperationalTableHeader(header.cells.map((c) => c.text)) ||
        (intro >= 0 &&
          isSimulatedOrRubricContext(entries[intro]!.raw, true) &&
          header.cells.some((cell) =>
            /^(?:cas(?: de test)?|case|test cases?|scenario|scénario|situation|exemple|example)$/iu.test(
              cell.text,
            ),
          ));
      const columns = header.cells.map(({ text }) => ({
        status: statusHeaderCell.test(text),
        blocker: blockerHeaderColumn.test(text),
        subject: subjectHeaderColumn.test(text),
        task: taskHeaderColumn.test(text),
        decision: decisionHeaderColumn.test(text),
        schedule: isScheduleHeader(text),
      }));
      const structured = columns.some(
        (column) => column.status || column.blocker || column.task || column.decision,
      );
      let rowIndex = i + 2;
      while (rowIndex < entries.length) {
        const rowEntry = entries[rowIndex]!;
        const rowTrimmed = rowEntry.raw.trim();
        if (
          !rowTrimmed ||
          /^\s*(?:```|~~~|#{1,6}\s|>)/u.test(rowEntry.raw) ||
          !rowEntry.raw.includes("|") ||
          tableDelimiterRow.test(rowEntry.raw)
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
              const metadata = structured && (column?.subject || column?.schedule);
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
                !entry.tableBlocker &&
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
            !emitTableBlocker(parsedRow.innerRaw, parsedRow.innerOffset)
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
              if (entry === marker && !emitTableBlocker(text.slice(start, end), start)) {
                if (!emitTableBlocker(text.slice(start, marker.offset + marker.raw.length), start))
                  emitTableBlocker(marker.raw, marker.offset);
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
      block = { kind: "draft", headingLevel: null, hasBody: false, sawBlankAfterBody: false };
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
    if (!completedDraft && isDraftContext(contextProbe)) {
      if (opensBlock) {
        block = { kind: "draft", headingLevel: null, hasBody: false, sawBlankAfterBody: false };
      }
      todo = false;
      continue;
    }
    if (opensBlock && isSimulatedOrRubricContext(heading, true)) {
      block = { kind: "fictional", headingLevel: null, hasBody: false, sawBlankAfterBody: false };
      todo = false;
      continue;
    }
    if (isOptionalContext(contextProbe, opensBlock)) {
      if (opensBlock) {
        block = { kind: "optional", headingLevel: null, hasBody: false, sawBlankAfterBody: false };
      }
      todo = false;
      continue;
    }
    if (!strippedLine) continue;
    const base = entry.index + strippedStart;
    emitSentences(
      strippedLine,
      base,
      entry.index + raw.length,
      todo || /^\s*(?:[-*+]|\d+[.)]) \[ \]/u.test(raw),
      true,
    );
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
  const text = redactCredentials(reply.slice(0, 64_000));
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
  const context: string[] = [];
  for (const { line, offset, todo, raw, tableBlocker, postCompletion } of proseLines(prose)) {
    const quote =
      postCompletion && isPostCompletionOffer(line) ? undefined : decisionQuestion(line);
    if (quote) {
      add("decision", quote, "prose", { offset: offset + Math.max(0, raw.indexOf(quote)) });
      context.push(line.slice(0, line.indexOf(quote)));
      continue;
    }
    if (explicitDecisionRequest(line)) {
      add("decision", line, "prose", { offset });
      continue;
    }
    if (
      tableBlocker ||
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
    context.push(line);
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
    clean(main?.summary, 550) ||
    clean(prose, 550) ||
    (status === "failed"
      ? "The worker stopped before providing a result."
      : "No final message was captured.");
  if (
    main?.outcome === "completed" &&
    items.some((i) => i.origin === "prose" && i.kind !== "review")
  )
    inconsistent = true;
  const analysisRequired = !!prose.trim() || inconsistent || overflow;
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
      ...(!main && items.some((item) => item.kind === "decision")
        ? { actionContext: clean(context.join(" "), 550) }
        : {}),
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
