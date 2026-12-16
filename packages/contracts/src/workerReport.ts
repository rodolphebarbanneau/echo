import * as Schema from "effect/Schema";

/** Identifies Echo's request on the native run. A worker cannot choose this tag. */
export const WORKER_REPORT_SCHEMA_TAG = "echo.worker-report.v1";
export const WORKER_REPORT_LIMITS = {
  maxBytes: 32 * 1024,
  pageSize: 32,
  maxOptions: 6,
  summaryLength: 550,
  itemLength: 520,
} as const;

// T3's JSON Schema compiler disables patterns. Length limits travel over the wire, and
// the local decoder applies the stricter character checks without enabling untrusted regexes.
const Key = Schema.NonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(value)),
);
const text = (length: number) =>
  Schema.NonEmptyString.check(
    Schema.isMaxCodePoints(length),
    Schema.makeFilter((value: string) => value.trim().length > 0),
  );
const Text = text(WORKER_REPORT_LIMITS.itemLength);
const references = { evidenceKeys: Schema.Array(Key) };
const Claim = Schema.Struct({ text: Text, ...references });
const Decision = Schema.Struct({
  key: Key,
  /** Name the deliverable when more than one can need the same choice. */
  subject: Schema.optionalKey(text(140)),
  question: Text,
  /** Explain why this decision is needed now, what is blocked, who acts next, or what is unknown. */
  context: Schema.optionalKey(Text),
  options: Schema.Array(
    Schema.Struct({ key: Key, label: Text, consequence: Schema.optionalKey(Text) }),
  ).check(Schema.isMaxLength(WORKER_REPORT_LIMITS.maxOptions)),
  allowCustom: Schema.Boolean,
  recommendation: Schema.optionalKey(Schema.Struct({ optionKey: Key, rationale: Text })),
  ...references,
});

// Evidence describes a claim local to this run. No remote URL, file, check or other record
// identifier in the payload is a trusted reference or permission to look something up.
const Shape = Schema.Struct({
  version: Schema.Literal(1),
  outcome: Schema.Literals(["completed", "partial", "blocked", "failed"]),
  summary: text(WORKER_REPORT_LIMITS.summaryLength),
  changes: Schema.Array(Claim),
  verification: Schema.Array(Claim),
  evidence: Schema.Array(Schema.Struct({ key: Key, description: Text })),
  decisions: Schema.Array(Decision),
  blockers: Schema.Array(Schema.Struct({ key: Key, text: Text, ...references })),
  nextSteps: Schema.Array(
    Schema.Struct({ key: Key, text: Text, dependsOn: Schema.Array(Key), ...references }),
  ),
});
export type WorkerReportV1 = typeof Shape.Type;

const document = Schema.toJsonSchemaDocument(Shape, { onExcessProperty: "error" });
export const WORKER_REPORT_JSON_SCHEMA: Readonly<Record<string, Schema.Json>> = {
  ...document.schema,
  $defs: document.definitions,
  title: WORKER_REPORT_SCHEMA_TAG,
  description:
    "Report facts only in the user's language. Use unique local keys. In summary and each decision's context, state the latest relevant fact or prior choice, why a decision is needed now, what step is blocked, who acts next, and any explicit uncertainty (waiting cost only when known; never fabricate urgency or repeat the question). Name the subject of each decision, cite only its own evidence, explain each option's consequence without repeating its label, and separate recommendation rationale from option consequences. Refer only to listed evidence and steps, blockers or decisions. Dependencies must be acyclic. Use allowCustom for free-form decisions. Omit secrets and keep the result within 32 KiB.",
} as Readonly<Record<string, Schema.Json>>;

const decode = Schema.decodeUnknownOption(Shape, { onExcessProperty: "error" });
const unique = (keys: readonly string[]) => new Set(keys).size === keys.length;

function comparableDecisionText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** True when `candidate` is blank or consists only of repetitions of `known` strings. */
export function isRepeatedDecisionText(candidate: string, known: readonly string[]): boolean {
  const normalized = comparableDecisionText(candidate);
  if (!normalized) return true;
  const parts = [...new Set(known.map(comparableDecisionText).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (parts.includes(normalized)) return true;
  let remaining = ` ${normalized} `;
  for (const part of parts) {
    // Require whole-token boundaries so short labels like "No" never match inside "Cannot".
    const pattern = new RegExp(`(?<= )${escapeRegExp(part)}(?= )`, "gu");
    remaining = remaining.replace(pattern, " ").replace(/\s+/gu, " ");
    if (!remaining.trim()) return true;
  }
  return !remaining.trim();
}

function referenceProblem(report: WorkerReportV1): string | null {
  const items = [...report.decisions, ...report.blockers, ...report.nextSteps];
  if (!unique([...report.evidence, ...items].map(({ key }) => key))) {
    return "Each evidence, decision, blocker and next step needs a unique key.";
  }
  const evidence = new Set(report.evidence.map(({ key }) => key));
  for (const { evidenceKeys } of [...items, ...report.changes, ...report.verification]) {
    if (!unique(evidenceKeys) || !evidenceKeys.every((key) => evidence.has(key))) {
      return "Use each listed evidence key at most once per item.";
    }
  }
  for (const { options, allowCustom, recommendation } of report.decisions) {
    if (options.length === 0 && !allowCustom) return "Enable custom input or provide choices.";
    if (
      !unique(options.map(({ key }) => key)) ||
      !unique(options.map(({ label }) => label.normalize("NFKC").trim().toLowerCase()))
    ) {
      return "Each choice in a decision needs a distinct key and label.";
    }
    if (recommendation && !options.some(({ key }) => key === recommendation.optionKey)) {
      return "A recommendation must refer to a listed choice for this decision.";
    }
  }
  const keys = new Set(items.map(({ key }) => key));
  const dependencies = new Map(report.nextSteps.map(({ key, dependsOn }) => [key, dependsOn]));
  const visiting = new Set<string>();
  const resolved = new Set<string>();
  const acyclic = (key: string): boolean => {
    if (resolved.has(key)) return true;
    if (!keys.has(key) || visiting.has(key)) return false;
    visiting.add(key);
    const parents = dependencies.get(key) ?? [];
    if (!unique(parents) || !parents.every(acyclic)) return false;
    visiting.delete(key);
    resolved.add(key);
    return true;
  };
  return report.nextSteps.every(({ key }) => acyclic(key))
    ? null
    : "List only distinct existing dependencies without cycles.";
}

// Prose quality belongs at submission. Rejecting older v1 reports at intake
// would discard independent work, dependencies and verification evidence.
function submissionDecisionProblem(report: WorkerReportV1): string | null {
  if (
    report.decisions.length > 0 &&
    isRepeatedDecisionText(
      report.summary,
      report.decisions.flatMap(({ question, options }) => [
        question,
        ...options.map(({ label }) => label),
      ]),
    )
  ) {
    return "Summary must explain the relevant facts and why a decision is needed now rather than repeating the question or option labels.";
  }
  const identities = new Set<string>();
  const evidence = new Map(
    report.evidence.map(({ key, description }) => [key, comparableDecisionText(description)]),
  );
  for (const decision of report.decisions) {
    const { subject, question, context, options, recommendation } = decision;
    if (subject !== undefined && isRepeatedDecisionText(subject, [question])) {
      return "Decision subject must identify the affected work rather than repeating the question.";
    }
    if (
      context !== undefined &&
      isRepeatedDecisionText(context, [question, ...options.map(({ label }) => label)])
    ) {
      return "Decision context must explain why the choice is needed now, what is blocked, or what is unknown rather than repeating the question or option labels.";
    }
    for (const option of options) {
      if (
        option.consequence !== undefined &&
        isRepeatedDecisionText(option.consequence, [option.label, question])
      ) {
        return "Each option consequence must explain what choosing it changes rather than repeating its label or the question.";
      }
    }
    if (recommendation) {
      // Membership was checked by referenceProblem.
      const recommendedOption = options.find(({ key }) => key === recommendation.optionKey)!;
      if (
        isRepeatedDecisionText(recommendation.rationale, [
          recommendedOption.label,
          ...(recommendedOption.consequence ? [recommendedOption.consequence] : []),
          question,
        ])
      ) {
        return "Recommendation rationale must explain the tradeoff separately from the option label, consequence, and question.";
      }
    }
    if (!decision.context?.trim()) {
      return "Include non-empty decision context explaining the latest relevant fact, why a decision is needed now, what step is blocked, and who acts next (or state explicit uncertainty).";
    }
    if (
      report.decisions.length > 1 &&
      isRepeatedDecisionText(decision.context, [report.summary, decision.question])
    ) {
      return "When asking multiple decisions, provide distinct context for each decision rather than repeating the shared summary.";
    }
    // Local reference IDs are invisible to the reader. Compare the facts they
    // point to, independent of order, so aliases cannot mask a duplicate.
    const identity = JSON.stringify([
      comparableDecisionText(question),
      comparableDecisionText(subject ?? ""),
      comparableDecisionText(decision.context),
      [...new Set(decision.evidenceKeys.map((key) => evidence.get(key)))].sort(),
    ]);
    if (identities.has(identity)) {
      return "Repeated questions need a distinct subject, decision context, or supporting evidence for each deliverable.";
    }
    identities.add(identity);
    if (decision.options.some((option) => !option.consequence?.trim())) {
      return "Include a non-empty consequence on each option explaining what choosing it changes.";
    }
  }
  return null;
}

/** The native JSON Schema verifies structure. Recheck all values and cross-references at intake.
 * Errors omit submitted text because even invalid reports can contain credentials. */
export function validateWorkerReport(
  value: unknown,
):
  | { readonly ok: true; readonly report: WorkerReportV1 }
  | { readonly ok: false; readonly error: string } {
  try {
    const encoded = JSON.stringify(value);
    if (
      !encoded ||
      encoded.length > WORKER_REPORT_LIMITS.maxBytes ||
      new TextEncoder().encode(encoded).byteLength > WORKER_REPORT_LIMITS.maxBytes
    ) {
      return { ok: false, error: "Return a JSON object no larger than 32 KiB." };
    }
    const decoded = decode(value);
    if (decoded._tag === "Some") {
      const error = referenceProblem(decoded.value);
      return error ? { ok: false, error } : { ok: true, report: decoded.value };
    }
  } catch {
    // Circular objects and values not representable in JSON are never reports.
  }
  return {
    ok: false,
    error:
      "Use report version 1 with all six lists, nonblank text and at most six options per decision.",
  };
}

/** Reuse the native submission rejection path, without changing unrelated output schemas. */
export function workerReportSubmissionProblem(
  schema: Readonly<Record<string, unknown>>,
  json: string,
): string | null {
  if (schema.title !== WORKER_REPORT_SCHEMA_TAG) return null;
  if (
    json.length > WORKER_REPORT_LIMITS.maxBytes ||
    new TextEncoder().encode(json).byteLength > WORKER_REPORT_LIMITS.maxBytes
  ) {
    return "Return a report no larger than 32 KiB.";
  }
  try {
    const result = validateWorkerReport(JSON.parse(json));
    if (!result.ok) return result.error;
    return submissionDecisionProblem(result.report);
  } catch {
    return "Return valid JSON text.";
  }
}
