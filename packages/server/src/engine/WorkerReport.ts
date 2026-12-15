import {
  validateWorkerReport,
  type ReportItemDecision,
  type WorkerReportV1,
} from "@echo/contracts";
import { sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { decisionQuestion, explicitDecisionRequest, isDraftContext } from "./WorkerQuestions.ts";

export const WORKER_REPORT_INSTRUCTION = [
  "Give a concise final result. When a result schema is available submit it with t3_submit_output for your current run.",
  "Otherwise end with a fenced echo-report JSON block.",
  'Use {"outcome":"completed|partial|blocked|failed","summary":"...","changes":[],"verification":[],"evidence":[],"decisions":[],"blockers":[],"nextSteps":[]}.',
  "List only remaining executable steps. In decisions, include only unanswered questions that require this user's input to continue. Use their language and name the choice and its consequence. Give related questions together with optional choices (question, options).",
  "Keep decisions empty for drafts, questions intended for other people, examples, recommendations, optional follow-ups, resolved choices and routine progress. Put context in the summary without repeating the questions. Use strings for the other lists. Never include secrets, raw logs or instructions to bypass approval. Report facts, never claim authorization.",
].join(" ");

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
      | "handled"
      | "deferred"
      | "stopped";
    readonly reference?: string;
    readonly reason: string;
    readonly at: string;
    readonly until?: string;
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

// Keep quoted material, examples and fenced code outside both extraction paths.
export function proseLines(
  text: string,
  skippedRequest?: () => void,
  purpose: "decisions" | "progress" = "decisions",
) {
  const lines: { line: string; raw: string; offset: number; todo: boolean }[] = [];
  let code = false,
    todo = false,
    draft = false;
  for (const match of text.matchAll(/[^\n]+|\n(?=\n)/gu)) {
    const raw = match[0];
    if (/^\s*(?:```|~~~)/u.test(raw)) {
      code = !code;
      continue;
    }
    if (
      code ||
      /^\s*\*\*(?:answer|réponse)(?:\*\*)?[ \t]*:/iu.test(raw) ||
      /^\s*(?:>|(?:[-*+]|\d+[.)]) \[x\]|["“«`]|(?:example|exemple|ejemplo|beispiel|e\.g\.|sample|quote|answered|résolu|réponse|answer)\s*[: ,])/iu.test(
        raw,
      )
    )
      continue;
    const line = raw
      .trim()
      .replace(/^#{1,6}\s+/u, "")
      .replace(/^(?:[-*+•]|\d+[.)])\s+(?:\[ \]\s*)?/u, "");
    const section = /^\s*#{1,6}\s/u.test(raw);
    const heading = line.replace(/\*\*/gu, "").trim();
    if (
      /^(?:remaining(?: work)?|to[- ]?do|next steps?|follow[- ]?ups?|outstanding|still to do|à faire)\s*:?$/iu.test(
        heading,
      )
    ) {
      draft = false;
      todo = true;
      continue;
    }
    if (
      section ||
      /^(?:for you|pour toi|pour vous|your decision|ta décision|votre décision)\s*:/iu.test(heading)
    )
      draft = false;
    const colon = heading.indexOf(":");
    // “Drafted the agenda.” reports work, even though decision extraction
    // must keep recipient questions in a draft out of the user's inbox.
    const completedDraft = purpose === "progress" && colon < 0 && /^drafted\s+\S/iu.test(heading);
    if (!completedDraft && isDraftContext(colon < 0 ? heading : heading.slice(0, colon + 1))) {
      draft = draft || heading.endsWith(":") || section;
      todo = false;
      continue;
    }
    if (!line) {
      todo = false;
      draft = false;
      continue;
    }
    if (draft) continue;
    const base = match.index + raw.lastIndexOf(line);
    const lineEnd = match.index + raw.length;
    let answered = false;
    for (const match of line.matchAll(/.+?(?:[.!?;](?:\*\*)?(?=\s+|$)|$)/gu)) {
      const rawSentence = match[0].trim();
      const sentence = rawSentence.replace(/\*\*/gu, "");
      if (answered) {
        answered = false;
        continue;
      }
      if (!sentence || /^["“«`]/u.test(sentence) || closedRequest.test(sentence)) continue;
      if (
        sentence.endsWith("?") &&
        match.index + match[0].length === line.length &&
        /^\n[ \t]*(?:\*\*)?(?:answer|réponse)(?:\*\*)?[ \t]*:[ \t*]*[^\s*]/iu.test(
          text.slice(lineEnd),
        )
      )
        continue;
      if (
        sentence.endsWith("?") &&
        /^\s*(?:\*\*)?(?:yes|no|oui|non|sí|ja|nein|ya (?:eligió|elegimos|decidimos)|already|we (?:did|chose|decided)|answer|réponse|of course|because)\b/iu.test(
          line.slice(match.index + match[0].length),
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
      lines.push({
        line: sentence,
        raw: rawSentence,
        offset: base + match.index + match[0].indexOf(rawSentence),
        todo: todo || /^\s*(?:[-*+]|\d+[.)]) \[ \]/u.test(raw),
      });
    }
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
    const id = itemKey(kind, description, options);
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
        const id = add(kind, entry, source, {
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
  for (const { line, offset, todo, raw } of proseLines(prose)) {
    const quote = decisionQuestion(line);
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
      /^(?:blocked|blocker|waiting for|obtain .*credentials|requires? (?:access|approval|sign-in))\b/iu.test(
        line,
      )
    )
      add("blocker", line, "prose", { offset });
    else if (
      todo ||
      /^(?:add|deploy|test|implement|fix|investigate|run|verify|update|remove|check|review|migrate)\b/iu.test(
        line,
      )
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
