import { cutUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { isPrivateSetup } from "../redaction.ts";

export interface ProseQuestionSource {
  /** Distinct per-question explanation shown beside a grouped step. */
  help?: string;
  /** Complete visible context (shared + own) when this question is shown alone. */
  solo?: string;
  /** SHA-256 of the untruncated raw source slices belonging to this question. */
  digest: string;
  /** True if truncation, redaction, or private setup affected this slice or shared context. */
  incomplete?: boolean;
  /** True if skipped source content or excerpt clipping omitted part of this question's slice. */
  unshown?: boolean;
}

/** Source identity stays in the report. Never compare two shortened previews as evidence. */
export interface ProseDecisionSource {
  digest: string;
  incomplete: boolean;
  help?: Record<string, string>;
  items?: Record<string, ProseQuestionSource>;
}

export interface ProseFragment {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface ProseQuestionSpan {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

interface SourceLine {
  readonly line: string;
  readonly raw: string;
  readonly offset: number;
}

interface DecisionOffset {
  readonly id: string;
  readonly text: string;
  readonly offset?: number;
}

const LIST_LINE_PREFIX = /^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(?:\*{1,2})?$/u;
const STRIP_LIST_MARKERS = /^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gmu;

function cleanExcerpt(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .replace(/^[\s,:·\u2013\u2014]+/u, "")
    .replace(/[\s,:·\u2013\u2014-]+$/u, "")
    .trim();
}

function tailUtf16Safe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let start = text.length - maxChars;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  const space = text.indexOf(" ", start);
  if (space > start && space - start <= 40 && text.length - (space + 1) >= 40) {
    start = space + 1;
  }
  return text.slice(start).trimStart();
}

function headUtf16Safe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let sliced = cutUtf16Safe(text, maxChars);
  const space = sliced.lastIndexOf(" ");
  if (space >= 40 && sliced.length - space <= 40) {
    sliced = sliced.slice(0, space);
  }
  return sliced.trimEnd();
}

function isSafeSentence(sentence: string): boolean {
  return !!sentence && !isPrivateSetup(sentence) && !sentence.includes("[redacted]");
}

// Keep whole, already filtered sentences on either side of the question.
// The closest explanation takes priority over introductory or trailing material.
function nearby(before: readonly string[], after: readonly string[]) {
  const left: string[] = [];
  const right: string[] = [];
  let room = 546;
  let prefix = false;
  let suffix = false;
  let dupLeft = false;
  let dupRight = false;
  function take(sentence: string, leading: boolean) {
    if (!sentence) return;
    if (!isSafeSentence(sentence) || room < sentence.length) {
      if (leading) prefix = true;
      else suffix = true;
      return;
    }
    room -= sentence.length + 1;
    if (leading) {
      left.unshift(sentence);
      dupLeft = false;
    } else {
      right.push(sentence);
      dupRight = false;
    }
  }
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const leading = before[before.length - 1 - i];
    const trailing = after[i];
    if (leading && !prefix) {
      if (left[0] !== leading) take(leading, true);
      else dupLeft = true;
    }
    if (trailing && !suffix) {
      if (right.at(-1) !== trailing) take(trailing, false);
      else dupRight = true;
    }
  }
  if (!left.length && !right.length) {
    const closestBefore = before.at(-1);
    const closestAfter = after[0];
    if (closestBefore && isSafeSentence(closestBefore)) {
      const sliced = cleanExcerpt(tailUtf16Safe(closestBefore, 546));
      if (sliced && !isPrivateSetup(sliced)) {
        return { text: "… " + sliced, clipped: true };
      }
    }
    if (closestAfter && isSafeSentence(closestAfter)) {
      const sliced = cleanExcerpt(headUtf16Safe(closestAfter, 546));
      if (sliced && !isPrivateSetup(sliced)) {
        return { text: sliced + " …", clipped: true };
      }
    }
    return { text: "", clipped: prefix || suffix || dupLeft || dupRight };
  }
  const hasPrefix = prefix || dupLeft;
  const hasSuffix = suffix || dupRight;
  const excerpt = cleanExcerpt([...left, ...right].join(" "));
  if (!excerpt || isPrivateSetup(excerpt)) {
    return { text: "", clipped: hasPrefix || hasSuffix };
  }
  return {
    text: (hasPrefix ? "… " : "") + excerpt + (hasSuffix ? " …" : ""),
    clipped: hasPrefix || hasSuffix,
  };
}

function lineInfo(prose: string, offset: number) {
  const lineStart = offset > 0 ? prose.lastIndexOf("\n", offset - 1) + 1 : 0;
  const prefix = prose.slice(lineStart, offset);
  const indent = prefix.length - prefix.trimStart().length;
  const isList = LIST_LINE_PREFIX.test(prefix);
  return { lineStart, indent, isList };
}

function hasSubstantiveText(slice: string): boolean {
  const withoutMarkers = slice.replace(STRIP_LIST_MARKERS, "");
  return /[\p{L}\p{N}]/u.test(withoutMarkers);
}

function breakLevel(
  prose: string,
  prevEnd: number,
  currStart: number,
  listIndent?: number,
): 0 | 1 | 2 {
  const gap = prevEnd <= currStart ? prose.slice(prevEnd, currStart) : "";
  if (!gap.includes("\n")) return 0;
  if (/\n[ \t]*\n/u.test(gap)) return 2;
  const info = lineInfo(prose, currStart);
  if (info.isList) return 2;
  if (hasSubstantiveText(gap)) return 2;
  if (listIndent !== undefined && info.indent <= listIndent) return 2;
  return 1;
}

function splitGapOffset(prose: string, leftEnd: number, rightStart: number) {
  if (leftEnd >= rightStart) return { leftEnd, rightStart };
  const gap = prose.slice(leftEnd, rightStart);
  if (!hasSubstantiveText(gap)) return { leftEnd, rightStart };
  const blank = /\n[ \t]*\n/u.exec(gap);
  if (blank) {
    const mid = leftEnd + blank.index;
    return { leftEnd: mid, rightStart: mid + blank[0].length };
  }
  return { leftEnd, rightStart: leftEnd };
}

function trimEdgeFormatting(slice: string): string {
  return slice
    .replace(/^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/u, "")
    .replace(/(?:^|\n)[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?(?:\*{1,2})?[ \t]*$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function hasUncoveredText(
  prose: string,
  spanStart: number,
  spanEnd: number,
  covered: readonly { readonly start: number; readonly end: number }[],
): boolean {
  let cursor = spanStart;
  for (const item of covered) {
    if (item.end <= spanStart || item.start >= spanEnd) continue;
    const s = Math.max(spanStart, item.start);
    const e = Math.min(spanEnd, item.end);
    if (s > cursor && hasSubstantiveText(prose.slice(cursor, s))) return true;
    cursor = Math.max(cursor, e);
  }
  return cursor < spanEnd && hasSubstantiveText(prose.slice(cursor, spanEnd));
}

function normalizeFragment(fragment: ProseFragment): ProseFragment {
  return {
    text: fragment.text.replace(/\s+/gu, " ").trim(),
    start: fragment.start,
    end: fragment.end,
  };
}

function hasSensitiveRaw(slice: string): boolean {
  return slice.includes("[redacted]") || isPrivateSetup(slice);
}

export function proseDecisionContext(
  prose: string,
  rawFragments: readonly ProseFragment[],
  rawQuestions: readonly ProseQuestionSpan[],
  truncated: boolean,
) {
  const fragments = rawFragments.map(normalizeFragment).filter((f) => f.text.length > 0);
  const questions = [...rawQuestions].sort((a, b) => a.start - b.start);
  const fullDigest = sha256Hex(prose.replace(/\s+/gu, " ").trim());
  const fullIncomplete = truncated || hasSensitiveRaw(prose);

  if (!questions.length) {
    const source: ProseDecisionSource = {
      digest: fullDigest,
      incomplete: fullIncomplete,
    };
    return { proseSource: source };
  }

  if (questions.length === 1) {
    const q = questions[0]!;
    const before = fragments.filter((f) => f.end <= q.start);
    const after = fragments.filter((f) => f.start >= q.end);
    const solo = nearby(
      before.map((f) => f.text),
      after.map((f) => f.text),
    );
    const rawBefore = trimEdgeFormatting(prose.slice(0, q.start));
    const rawAfter = trimEdgeFormatting(prose.slice(q.end));
    const rawCombined = [rawBefore, rawAfter].filter(Boolean).join(" ");
    const incomplete = truncated || hasSensitiveRaw(rawCombined);
    const unshown =
      solo.clipped ||
      hasUncoveredText(prose, 0, q.start, before) ||
      hasUncoveredText(prose, q.end, prose.length, after);
    const entry: ProseQuestionSource = {
      ...(solo.text ? { solo: solo.text } : {}),
      digest: sha256Hex(rawCombined),
      ...(incomplete ? { incomplete: true } : {}),
      ...(unshown ? { unshown: true } : {}),
    };
    const source: ProseDecisionSource = {
      digest: fullDigest,
      incomplete: fullIncomplete,
      items: { [q.id]: entry },
    };
    return {
      proseSource: source,
      actionContext: solo.text,
    };
  }

  // Partition fragments into regions around the N questions: R[0]..R[N].
  const n = questions.length;
  const regions: ProseFragment[][] = Array.from({ length: n + 1 }, () => []);
  let qi = 0;
  for (const frag of fragments) {
    while (qi < n && frag.start >= questions[qi]!.end) qi++;
    if (qi < n && frag.end > questions[qi]!.start) continue;
    regions[qi]!.push(frag);
  }

  const qBefore: ProseFragment[][] = Array.from({ length: n }, () => []);
  const qAfter: ProseFragment[][] = Array.from({ length: n }, () => []);
  const qBeforeSpan: [number, number][] = Array.from({ length: n }, (_, i) => [
    questions[i]!.start,
    questions[i]!.start,
  ]);
  const qAfterSpan: [number, number][] = Array.from({ length: n }, (_, i) => [
    questions[i]!.end,
    questions[i]!.end,
  ]);
  const qHadMultilineBefore: boolean[] = Array.from({ length: n }, () => false);
  const qHadMultilineAfter: boolean[] = Array.from({ length: n }, () => false);

  // 1. Split middle regions R[1..n-1] between Q[i-1].after and Q[i].before.
  for (let i = 1; i < n; i++) {
    const prevQ = questions[i - 1]!;
    const currQ = questions[i]!;
    const prevInfo = lineInfo(prose, prevQ.start);
    let activeListIndent: number | undefined = prevInfo.isList ? prevInfo.indent : undefined;
    const mid = regions[i]!;
    if (!mid.length) {
      const split = splitGapOffset(prose, prevQ.end, currQ.start);
      qAfterSpan[i - 1] = [prevQ.end, split.leftEnd];
      qBeforeSpan[i] = [split.rightStart, currQ.start];
      continue;
    }
    const levels: (0 | 1 | 2)[] = [];
    for (let j = 0; j <= mid.length; j++) {
      const leftEnd = j === 0 ? prevQ.end : mid[j - 1]!.end;
      const rightStart = j === mid.length ? currQ.start : mid[j]!.start;
      const level = breakLevel(prose, leftEnd, rightStart, activeListIndent);
      levels.push(level);
      if (level === 2) activeListIndent = undefined;
    }
    const maxLevel = Math.max(...levels);
    const splitIndex = levels.indexOf(maxLevel as 0 | 1 | 2);
    qAfter[i - 1] = mid.slice(0, splitIndex);
    qBefore[i] = mid.slice(splitIndex);
    if (splitIndex > 0 && levels[0]! >= 1) qHadMultilineAfter[i - 1] = true;
    if (splitIndex < mid.length && levels[mid.length]! >= 1) qHadMultilineBefore[i] = true;
    const leftTokenEnd = splitIndex === 0 ? prevQ.end : mid[splitIndex - 1]!.end;
    const rightTokenStart = splitIndex === mid.length ? currQ.start : mid[splitIndex]!.start;
    const split = splitGapOffset(prose, leftTokenEnd, rightTokenStart);
    qAfterSpan[i - 1] = [prevQ.end, split.leftEnd];
    qBeforeSpan[i] = [split.rightStart, currQ.start];
  }

  // 2. Split leading region R[0] between sharedBefore and Q[0].before.
  let sharedBefore: ProseFragment[] = [];
  let sharedBeforeSpan: [number, number] = [0, 0];
  const lead = regions[0]!;
  if (!lead.length) {
    if (hasSubstantiveText(prose.slice(0, questions[0]!.start))) {
      if (breakLevel(prose, 0, questions[0]!.start) === 2) {
        sharedBeforeSpan = [0, questions[0]!.start];
      } else {
        qBeforeSpan[0] = [0, questions[0]!.start];
      }
    }
  } else {
    let last2 = -1;
    let last1 = -1;
    for (let j = 1; j <= lead.length; j++) {
      const leftEnd = lead[j - 1]!.end;
      const rightStart = j === lead.length ? questions[0]!.start : lead[j]!.start;
      const level = breakLevel(prose, leftEnd, rightStart);
      if (level === 2) last2 = j;
      if (level >= 1) last1 = j;
    }
    const splitIndex =
      last2 >= 1 ? last2 : last1 >= 1 && !qHadMultilineBefore.slice(1).some(Boolean) ? last1 : 0;
    sharedBefore = lead.slice(0, splitIndex);
    qBefore[0] = lead.slice(splitIndex);
    if (splitIndex === 0) {
      qBeforeSpan[0] = [0, questions[0]!.start];
    } else {
      const leftTokenEnd = lead[splitIndex - 1]!.end;
      const rightTokenStart =
        splitIndex === lead.length ? questions[0]!.start : lead[splitIndex]!.start;
      const split = splitGapOffset(prose, leftTokenEnd, rightTokenStart);
      sharedBeforeSpan = [0, split.leftEnd];
      qBeforeSpan[0] = [split.rightStart, questions[0]!.start];
    }
  }

  // 3. Split trailing region R[n] between Q[n-1].after and sharedAfter.
  let sharedAfter: ProseFragment[] = [];
  let sharedAfterSpan: [number, number] = [prose.length, prose.length];
  const lastQ = questions[n - 1]!;
  const lastQInfo = lineInfo(prose, lastQ.start);
  let lastListIndent: number | undefined = lastQInfo.isList ? lastQInfo.indent : undefined;
  const tail = regions[n]!;
  if (!tail.length) {
    const trailingRaw = prose.slice(lastQ.end);
    if (hasSubstantiveText(trailingRaw)) {
      if (/\n[ \t]*\n/u.test(trailingRaw)) {
        sharedAfterSpan = [lastQ.end, prose.length];
      } else {
        qAfterSpan[n - 1] = [lastQ.end, prose.length];
      }
    }
  } else {
    const levels: (0 | 1 | 2)[] = [];
    for (let j = 0; j < tail.length; j++) {
      const leftEnd = j === 0 ? lastQ.end : tail[j - 1]!.end;
      const rightStart = tail[j]!.start;
      const level = breakLevel(prose, leftEnd, rightStart, lastListIndent);
      levels.push(level);
      if (level === 2) lastListIndent = undefined;
    }
    const first2 = levels.indexOf(2);
    let splitIndex: number;
    if (first2 >= 0) {
      splitIndex = first2;
    } else if (levels[0] === 0) {
      const nextLine = levels.findIndex((level, idx) => idx >= 1 && level >= 1);
      splitIndex = nextLine >= 1 ? nextLine : tail.length;
    } else if (
      qHadMultilineAfter.some(Boolean) ||
      (lastQInfo.isList && lineInfo(prose, tail[0]!.start).indent > lastQInfo.indent)
    ) {
      splitIndex = tail.length;
    } else {
      splitIndex = 0;
    }
    qAfter[n - 1] = tail.slice(0, splitIndex);
    sharedAfter = tail.slice(splitIndex);
    if (splitIndex === tail.length) {
      qAfterSpan[n - 1] = [lastQ.end, prose.length];
    } else {
      const leftTokenEnd = splitIndex === 0 ? lastQ.end : tail[splitIndex - 1]!.end;
      const rightTokenStart = tail[splitIndex]!.start;
      const split = splitGapOffset(prose, leftTokenEnd, rightTokenStart);
      qAfterSpan[n - 1] = [lastQ.end, split.leftEnd];
      sharedAfterSpan = [split.rightStart, prose.length];
    }
  }

  // 4. Promote Q[0]'s leading context to shared when no question has distinct own context.
  const hasPerQuestionContext =
    qAfter.some((entries) => entries.length > 0) ||
    qBefore.slice(1).some((entries) => entries.length > 0);
  if (!hasPerQuestionContext && qBefore[0]!.length > 0) {
    sharedBefore = [...sharedBefore, ...qBefore[0]!];
    sharedBeforeSpan = [0, qBeforeSpan[0]![1]];
    qBefore[0] = [];
    qBeforeSpan[0] = [questions[0]!.start, questions[0]!.start];
  }

  const shared = nearby(
    sharedBefore.map((f) => f.text),
    sharedAfter.map((f) => f.text),
  );
  const sharedRawBefore = trimEdgeFormatting(prose.slice(sharedBeforeSpan[0], sharedBeforeSpan[1]));
  const sharedRawAfter = trimEdgeFormatting(prose.slice(sharedAfterSpan[0], sharedAfterSpan[1]));
  const sharedUncovered =
    hasUncoveredText(prose, sharedBeforeSpan[0], sharedBeforeSpan[1], sharedBefore) ||
    hasUncoveredText(prose, sharedAfterSpan[0], sharedAfterSpan[1], sharedAfter);
  const sharedIncomplete =
    truncated || hasSensitiveRaw(sharedRawBefore) || hasSensitiveRaw(sharedRawAfter);

  const help: Record<string, string> = {};
  const items: Record<string, ProseQuestionSource> = {};

  for (let i = 0; i < n; i++) {
    const q = questions[i]!;
    const own = nearby(
      qBefore[i]!.map((f) => f.text),
      qAfter[i]!.map((f) => f.text),
    );
    const solo = nearby(
      [...sharedBefore, ...qBefore[i]!].map((f) => f.text),
      [...qAfter[i]!, ...sharedAfter].map((f) => f.text),
    );
    const rawBefore = trimEdgeFormatting(prose.slice(qBeforeSpan[i]![0], qBeforeSpan[i]![1]));
    const rawAfter = trimEdgeFormatting(prose.slice(qAfterSpan[i]![0], qAfterSpan[i]![1]));
    const rawCombined = [sharedRawBefore, rawBefore, rawAfter, sharedRawAfter]
      .filter(Boolean)
      .join(" ");
    const incomplete = sharedIncomplete || hasSensitiveRaw(rawBefore) || hasSensitiveRaw(rawAfter);
    const unshown =
      solo.clipped ||
      sharedUncovered ||
      hasUncoveredText(prose, qBeforeSpan[i]![0], qBeforeSpan[i]![1], qBefore[i]!) ||
      hasUncoveredText(prose, qAfterSpan[i]![0], qAfterSpan[i]![1], qAfter[i]!);
    if (own.text) help[q.id] = own.text;
    items[q.id] = {
      ...(own.text ? { help: own.text } : {}),
      ...(solo.text ? { solo: solo.text } : {}),
      digest: sha256Hex(rawCombined),
      ...(incomplete ? { incomplete: true } : {}),
      ...(unshown ? { unshown: true } : {}),
    };
  }

  const source: ProseDecisionSource = {
    digest: fullDigest,
    incomplete: fullIncomplete,
    ...(Object.keys(help).length ? { help } : {}),
    items,
  };
  return {
    proseSource: source,
    actionContext: shared.text,
  };
}

/** Derive per-question prose context for decisions discovered after Pass 1 (analysis or correction). */
export function proseDecisionContextFromLines(
  prose: string,
  lines: readonly SourceLine[],
  decisions: readonly DecisionOffset[],
  truncated: boolean,
) {
  const unique = new Map<string, { id: string; text: string; offset: number }>();
  for (const decision of decisions) {
    if (typeof decision.offset !== "number" || unique.has(decision.id)) continue;
    unique.set(decision.id, { id: decision.id, text: decision.text, offset: decision.offset });
  }
  const ordered = [...unique.values()].sort((a, b) => a.offset - b.offset);
  const fragments: ProseFragment[] = [];
  const questions: ProseQuestionSpan[] = [];
  const placed = new Set<string>();

  for (const { line, raw, offset } of lines) {
    const lineEnd = offset + raw.length;
    const inLine = ordered.filter(
      (d) => !placed.has(d.id) && d.offset >= offset && d.offset < lineEnd,
    );
    if (!inLine.length) {
      fragments.push({ text: line, start: offset, end: lineEnd });
      continue;
    }
    let cursor = offset;
    for (const d of inLine) {
      placed.add(d.id);
      const rawAt = raw.indexOf(d.text, Math.max(0, d.offset - offset));
      const dStart = rawAt >= 0 ? offset + rawAt : Math.max(cursor, d.offset);
      const dEnd = Math.min(lineEnd, dStart + d.text.length);
      const beforeRaw = prose.slice(cursor, dStart);
      const beforeText = beforeRaw.replace(/\*\*/gu, "").trim();
      const qStart = beforeText ? dStart : cursor;
      if (beforeText) {
        fragments.push({ text: beforeText, start: cursor, end: dStart });
      }
      const remaining = inLine.some((other) => !placed.has(other.id));
      const afterEnd = remaining ? dEnd : lineEnd;
      const afterRaw = prose.slice(dEnd, afterEnd);
      const afterText = afterRaw.replace(/\*\*/gu, "").trim();
      const qEnd = afterText ? dEnd : afterEnd;
      questions.push({ id: d.id, start: qStart, end: qEnd });
      cursor = qEnd;
    }
    if (cursor < lineEnd) {
      const tailText = prose.slice(cursor, lineEnd).replace(/\*\*/gu, "").trim();
      if (tailText) fragments.push({ text: tailText, start: cursor, end: lineEnd });
    }
  }
  for (const d of ordered) {
    if (placed.has(d.id)) continue;
    const start = Math.max(0, Math.min(prose.length, d.offset));
    const end = Math.min(prose.length, start + d.text.length);
    questions.push({ id: d.id, start, end });
  }
  return proseDecisionContext(prose, fragments, questions, truncated);
}

/** Strip fenced echo-report blocks while preserving newlines and UTF-16 offsets. */
export function stripReportFences(text: string): string {
  return text.replace(/```echo-report\s*[\s\S]*?(?:```|$)/giu, (all) =>
    all.replace(/[^\n]/gu, " "),
  );
}

/** Merge newly computed proseSource with an existing one, preserving entries according to precedence. */
export function mergeProseDecisionSource(
  base: ProseDecisionSource | undefined,
  override: ProseDecisionSource,
): ProseDecisionSource {
  if (!base) return override;
  const help = base.help || override.help ? { ...base.help, ...override.help } : undefined;
  const items = base.items || override.items ? { ...base.items, ...override.items } : undefined;
  return {
    ...override,
    ...(help && Object.keys(help).length ? { help } : {}),
    ...(items && Object.keys(items).length ? { items } : {}),
  };
}

/** Extend an existing proseSource with newly discovered decisions while keeping prior entries intact. */
export function extendProseDecisionSource(
  existing: ProseDecisionSource | undefined,
  updated: ProseDecisionSource,
): ProseDecisionSource {
  if (!existing) return updated;
  const help = updated.help || existing.help ? { ...updated.help, ...existing.help } : undefined;
  const items =
    updated.items || existing.items ? { ...updated.items, ...existing.items } : undefined;
  return {
    digest: existing.digest || updated.digest,
    incomplete: Boolean(existing.incomplete || updated.incomplete),
    ...(help && Object.keys(help).length ? { help } : {}),
    ...(items && Object.keys(items).length ? { items } : {}),
  };
}
