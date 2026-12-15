import { sliceUtf16Safe } from "../mcp/mcpResponseBudget.ts";
import { redactCredentials } from "../redaction.ts";
import { itemKey, proseLines, type ReportItem, unsafeCandidate } from "./WorkerReport.ts";

// Editors can classify exact excerpts. They cannot supply new wording, choices,
// references, consent, or a terminal disposition for anything they add.
export function correctCandidates(
  source: string,
  current: readonly ReportItem[],
  candidates: unknown,
  replaceIds: unknown,
  reason: string,
) {
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 8)
    throw new Error("Provide one to eight source ranges.");
  if (
    !Array.isArray(replaceIds) ||
    replaceIds.length > 8 ||
    replaceIds.some((id) => typeof id !== "string")
  )
    throw new Error("Provide up to eight candidate IDs to replace.");
  if (reason.trim().length < 12 || reason.length > 500)
    throw new Error("Explain the correction in 12 to 500 characters.");
  const replace = new Set<string>(replaceIds);
  const old = current.filter((item) => replace.has(item.id));
  if (
    old.length !== replace.size ||
    old.some(
      (item) =>
        item.id === "review" ||
        item.disposition ||
        item.kind !== "review" ||
        (item.origin !== "analysis" && item.origin !== "prose"),
    ) ||
    current.some((item) => item.dependsOn?.some((ref) => replace.has(ref)))
  )
    throw new Error("Only unresolved, unlinked prose review candidates may be replaced.");
  const lines = proseLines(source);
  const keep = current.filter((item) => !replace.has(item.id));
  const added: ReportItem[] = [];
  const allowed = new Set(["task", "decision", "blocker"]);
  for (const candidate of candidates as unknown[]) {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      !("kind" in candidate) ||
      typeof candidate.kind !== "string" ||
      !allowed.has(candidate.kind) ||
      !("start" in candidate) ||
      typeof candidate.start !== "number" ||
      !("end" in candidate) ||
      typeof candidate.end !== "number"
    )
      throw new Error("Supply a kind, start and end for each source excerpt.");
    const { start, end } = candidate;
    const kind = candidate.kind as ReportItem["kind"];
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end > source.length ||
      end - start < 3 ||
      end - start > 520
    )
      throw new Error("Invalid source range.");
    const span = sliceUtf16Safe(source, start, end - start);
    const text = span.slice.trim();
    const eligible = lines.some(({ offset, raw }) => start >= offset && end <= offset + raw.length);
    if (
      !eligible ||
      span.startOffset !== start ||
      span.endOffset !== end ||
      text.length < 3 ||
      unsafeCandidate.test(text) ||
      redactCredentials(text) !== text
    )
      throw new Error("Choose a complete, safe excerpt from the worker's own prose.");
    const id = itemKey(kind, text);
    if ([...keep, ...added].some((item) => item.id === id || itemKey(item.kind, item.text) === id))
      throw new Error("This obligation is already tracked.");
    added.push({ id, kind, text, origin: "analysis", offset: start + span.slice.indexOf(text) });
  }
  // An unrelated excerpt cannot stand in for the candidates being retired.
  if (
    old.some(
      (item) =>
        !added.some(
          (entry) =>
            item.offset !== undefined &&
            item.offset < entry.offset! + entry.text.length &&
            item.offset + item.text.length > entry.offset!,
        ),
    )
  )
    throw new Error("Each replacement must cite the original candidate's source.");
  return {
    keep,
    added,
    correction: {
      reason: redactCredentials(reason.trim()),
      replaced: [...replace],
      added: added.map((item) => item.id),
    },
  };
}
