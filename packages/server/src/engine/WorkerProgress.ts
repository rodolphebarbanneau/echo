import { proseLines, type parseWorkerReport } from "./WorkerReport.ts";

// Early persisted reports may omit status and claim fields.
type Report = Partial<ReturnType<typeof parseWorkerReport>["report"]>;

// An updated status, a question or a new description of the same obstacle
// isn't work completed. In particular, "no changes" and "tests not run" are
// common entries even in the result fields of structured reports.
const noResult =
  /(?:\?|\b(?:none|nothing|no (?:new |further )?(?:change|progress|result|test|update|work)s?|not (?:yet|run|tested|verified|changed|completed|available)|skipped|pending|blocked|blocker|waiting|awaiting|still need|cannot|couldn['’]t|unable to|n\/a|todo)\b|(?:aucune?|en attente|toujours besoin|bloqué[es]*|impossible de|pas (?:encore|de |pu )|non (?:testé|vérifié|exécuté)))/iu;

// "I haven't verified it" and "Je n'ai pas terminé" contain the same
// completion verbs as a positive report. Check for the negated auxiliary.
const negatedWork =
  /\b(?:(?:ha[sd]|have|is|are|was|were|did)(?:n['’]t| (?:still )?not)|(?:n['’](?:ai|a|avons|avez|ont|est|était)|ne (?:sont|sommes|suis|peux|peut)) (?:toujours )?(?:pas|jamais))\b/iu;

// Unstructured replies carry no outcome. Keep concrete finished work,
// including research and writing, without requiring repository edits.
const completedWork =
  /(?:\b(?:added|changed|fixed|updated|removed|created|implemented|completed|checked|verified|tested|passed|found|drafted|wrote|prepared|reviewed|compared|analyzed|analysed|summari[sz]ed|compiled|translated|scheduled|delivered|published)\b|(?:ajouté|modifié|corrigé|mis à jour|créé|terminé|vérifié|testé|rédigé|préparé|comparé|analysé|résumé|traduit|planifié|livré|publié))/iu;

export function workerProgress(report: Report): string[] {
  if (
    report.truncated ||
    report.inconsistent ||
    !["completed", "partial", "unverified"].includes(report.outcome ?? "")
  )
    return [];
  const claims = [...(report.changes ?? []), ...(report.verification ?? [])];
  // Evidence can be a link or a description of a blocker. Prefer actual
  // changes/checks, and ignore summary churn around them.
  const results = claims.length
    ? claims
    : proseLines(report.summary ?? "", undefined, "progress")
        .filter(({ line, todo }) => !todo && completedWork.test(line))
        .map(({ line }) => line);
  return results
    .filter((text) => !noResult.test(text) && !negatedWork.test(text))
    .map((text) =>
      text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/[.!;]+$/u, ""),
    )
    .filter(Boolean);
}
