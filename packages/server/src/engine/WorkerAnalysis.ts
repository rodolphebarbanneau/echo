import type { EchoHost } from "../host/EchoHost.ts";
import { itemKey, proseLines, type ReportItem, unsafeCandidate } from "./WorkerReport.ts";
import {
  accessDependency,
  contrastiveClause,
  decisionQuestion,
  explicitDecisionRequest,
  isNegatedBlocker,
  isOptionalOffer,
  isPostCompletionOffer,
  isReportedCopy,
  stripInlineQuotes,
  taskVerb,
} from "./WorkerQuestions.ts";
import { isPrivateSetup, redactCredentials } from "../redaction.ts";
import {
  labels,
  INPUT_BYTES,
  LINE_LIMIT,
  type Label as CandidateKind,
} from "./WorkerClassifier.ts";
import type { workerInference } from "./WorkerInference.ts";

export type Analyzer = NonNullable<EchoHost["analyzeWorkerReport"]>;

type Candidate = { kind: CandidateKind; quote: string };
const kinds = new Set<string>(labels);
const MAX_EVIDENCE = 32_768;

// Local, tool-free classifier. Character trigrams allow inflections and minor spelling
// variations. Weak or competing matches only direct the reviewer's attention.
const examples: Record<Exclude<CandidateKind, "uncertain">, string[]> = {
  decision: [
    "We need your decision between two options",
    "Someone needs to choose a region before work can continue",
    "We could use either method depending on your preferences",
    "Which option should we select",
    "Please confirm the target",
    "Your choice is required",
    "Il reste à choisir entre deux options",
    "Il faut trancher entre deux variantes",
    "Nous avons besoin de votre décision",
    "En attente de votre choix",
  ],
  blocker: [
    "Access is missing",
    "Unable to proceed without credentials",
    "Sign in required",
    "Blocked by permissions",
    "We are waiting for access",
    "Production access is unavailable",
    "Accès manquant",
    "Connexion requise",
    "Impossible de continuer sans autorisation",
  ],
  task: [
    "Add integration tests",
    "Investigate intermittent failures",
    "Run the build",
    "Deploy after the remaining steps",
    "Implement the feature",
    "Fix the issue",
    "Review changes",
    "Verify the deployment",
    "Ajouter les tests",
    "Corriger les erreurs",
    "Vérifier la configuration",
  ],
  verification: [
    "Tests passed",
    "Build succeeded",
    "The suite passed",
    "Tests completed successfully",
    "Les tests passent",
    "Compilation réussie",
  ],
  information: [
    "Implemented the changes",
    "Everything is ready",
    "Nothing else to do",
    "We already selected the default",
    "All work is done",
    "Le travail est terminé",
    "Nous avons choisi la solution",
  ],
};
function features(s: string) {
  const terms =
    s
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (const term of terms) {
    const word = " " + term + " ";
    for (let i = 0; i < word.length - 2; i++) out.add(word.slice(i, i + 3));
  }
  return out;
}
const prototypes = Object.entries(examples).flatMap(([kind, texts]) =>
  texts.map((text) => ({ kind: kind as CandidateKind, features: features(text) })),
);
// Distinguish an inability to proceed from a failed test or a past incident.
// Require both an obstacle and a present-tense dependency, in either order.
const cannotProceed = [
  /\b(?:can(?:not|['’]t)|unable to|cannot proceed|blocked)\b.+\b(?:because|without|due to|until|by)\b/iu,
  /\b(?:impossible de|ne (?:peux|peut|pouvons) pas)\b.+\b(?:car|faute de|sans|tant que|parce que)\b/iu,
  /\b(?:no (?:puedo|podemos|se puede)|imposible)\b.+\b(?:sin|porque|hasta que|por falta de)\b/iu,
  /(?:^ohne .+\b(?:kann|können|lässt)\b.+\bnicht\b|\b(?:kann|können)\b.+\bnicht\b.+\b(?:weil|ohne)\b)/iu,
];
const outstandingTask =
  /^(?:still (?:to do|outstanding)|(?:what )?remains? to (?:be )?|(?:the )?next step (?:is|requires)|il (?:nous )?reste à|reste à|queda(?:n)? por|hay que|(?:als nächstes |noch )?(?:müssen wir|muss ich))\s*[^?]+$/iu;
const unresolved =
  /(?<![\p{L}\p{N}])(?:not (?:yet )?(?:fixed|resolved|cleared)|(?:non|pas) (?:encore )?(?:résolue?s?|corrigée?s?)|no fix yet)(?![\p{L}\p{N}])/iu;
const outstandingDependency =
  /(?:^(?:blocked|blocker)\b|\b(?:is|are|remains?|still|now)\s+blocked\b|\bblocked\s+(?:by|on)\b|(?<![\p{L}\p{N}])bloqué[es]?(?![\p{L}\p{N}])|(?:waiting (?:for|on)|en attente d['’e])\s+[^,.?]*\bcertificats?\b|^(?:waiting for|en attente de validation)\b|\b(?:still|now) waiting (?:for|on)\b|(?<![\p{L}\p{N}])(?:toujours|encore|maintenant)\s+en\s+attente(?![\p{L}\p{N}])|(?:\byour|^manual) intervention (?:is )?(?:still )?(?:required|needed)|(?:votre|ton) intervention (?:est )?(?:(?:toujours|encore) )?(?:nécessaire|requise)|\bcertificate (?:has |is )?expired\b)/iu;

function classifyClause(unquoted: string): CandidateKind | undefined {
  if (!unquoted) return "information";
  if (explicitDecisionRequest(unquoted)) return "decision";
  if (
    outstandingTask.test(unquoted) &&
    !/\b(?:choose|decide|choisir|trancher|décider|choix|entscheidung|elegir|decidir)\b/iu.test(
      unquoted,
    )
  )
    return "task";
  if (
    /^(?:which (?:is|was)|how (?:would|might)|what if|could (?:this|that)|should (?:be|have)|(?:the )?(?:tests?|checks?|build) should)\b/iu.test(
      unquoted,
    )
  )
    return "uncertain";
  const negated = isNegatedBlocker(unquoted);
  if (
    !negated &&
    /(?:falta(?:n)? (?:el |los )?(?:acceso|permisos)|acceso (?:denegado|bloqueado)|(?:zugriff|berechtigung(?:en)?) (?:verweigert|fehlt|fehlen))/iu.test(
      unquoted,
    )
  )
    return "blocker";
  const conditional =
    /^(?:if|once|when|after|provided that|si|quand|lorsque|une fois|après)\s+[^,]+,\s*(.+)$/iu.exec(
      unquoted,
    );
  if (conditional) return taskVerb.test(conditional[1]!) ? "task" : "uncertain";
  if (
    /\b(?:passed|succeeded|green|réussi|passent)\b/iu.test(unquoted) &&
    /\b(?:tests?|build|suite|checks?)\b/iu.test(unquoted)
  )
    return "verification";
  if (negated || /^(?:ready|done|ok|finished|complete|terminé)[.! ]*$/iu.test(unquoted))
    return "information";
  if (
    !unresolved.test(unquoted) &&
    ((/(?:ajout(?:é| de)|corrigé|créé|implémenté|mis à jour)/iu.test(unquoted) &&
      !/(?:reste|toujours|encore|en attente|est bloqué|bloquée? par|accès (?:refusé|manquant))/iu.test(
        unquoted,
      )) ||
      /(?<![\p{L}\p{N}])(?:already|decided|chose|selected|completed|checked|fixed|resolved|déjà|décidé|choisi|terminé|résolue?s?)(?![\p{L}\p{N}])/iu.test(
        unquoted,
      ))
  )
    return "information";
  const access = accessDependency(unquoted);
  if (access === "blocked" || outstandingDependency.test(unquoted)) return "blocker";
  if (cannotProceed.some((pattern) => pattern.test(unquoted))) return "blocker";
  if (taskVerb.test(unquoted)) return "task";
  if (access === "clear") return "information";
}

function classify(quote: string): CandidateKind {
  if (isOptionalOffer(quote) || isReportedCopy(quote)) return "information";
  const unquoted = stripInlineQuotes(quote).trim();
  // A completion or negation applies to its own clause. Preserve the whole
  // source span but look for explicit work after a contrast before letting
  // the earlier status settle the sentence. Do not score isolated fragments.
  const clauses = unquoted.split(contrastiveClause);
  for (const clause of clauses.slice(1).reverse()) {
    const tail = clause.trim().replace(/^,\s*/u, "");
    if (isOptionalOffer(tail) || isReportedCopy(tail)) continue;
    const current = classifyClause(tail);
    if (current === "blocker" || current === "task" || current === "decision") return current;
    if (accessDependency(tail) === "clear" && /\b(?:was|were|était|étaient)\b/iu.test(clauses[0]!))
      return "information";
  }
  const ongoing =
    /(?:,\s*|\s+(?:and|et)\s+)((?:(?:still|now)\s+(?:blocked|waiting\s+(?:for|on))|waiting\s+(?:for|on)|blocked\s+by|(?:toujours|encore|maintenant)\s+(?:bloquée?s?|en\s+attente))(?![\p{L}\p{N}]).*)$/iu.exec(
      unquoted,
    );
  if (ongoing && classifyClause(ongoing[1]!) === "blocker") return "blocker";
  const explicit = classifyClause(unquoted);
  if (explicit) return explicit;
  const tokens = features(unquoted);
  let best = 0,
    kind: CandidateKind = "uncertain";
  for (const proto of prototypes) {
    let count = 0;
    for (const t of proto.features) if (tokens.has(t)) count++;
    const score = (2 * count) / (proto.features.size + tokens.size);
    if (score > best) {
      best = score;
      kind = proto.kind;
    }
  }
  // Similarity alone cannot establish that the user is being asked for input.
  if (best >= 0.68) return kind === "decision" ? "uncertain" : kind;
  return best < 0.24 &&
    !/[?]|\b(?:waiting|pending|unless|until|choice|either|needs?|attente)\b|(?<![\p{L}\p{N}])bloqué/iu.test(
      unquoted,
    )
    ? "information"
    : "uncertain";
}

function validateReply(
  value: unknown,
  lines: string[],
): { candidates: Candidate[]; complete: boolean } {
  if (
    !value ||
    typeof value !== "object" ||
    !("candidates" in value) ||
    !Array.isArray(value.candidates) ||
    Object.keys(value).length !== 2 ||
    value.candidates.length !== lines.length ||
    !("complete" in value) ||
    typeof value.complete !== "boolean" ||
    Buffer.byteLength(JSON.stringify(value)) > 32768
  )
    throw new Error("invalid_analysis");
  const candidates = value.candidates.map((c: unknown, index: number) => {
    if (
      !c ||
      typeof c !== "object" ||
      !("kind" in c) ||
      typeof c.kind !== "string" ||
      !kinds.has(c.kind) ||
      !("quote" in c) ||
      typeof c.quote !== "string" ||
      !c.quote.trim() ||
      c.quote.length > 520 ||
      unsafeCandidate.test(c.quote) ||
      Object.keys(c).length !== 2 ||
      lines[index] !== c.quote
    )
      throw new Error("unsupported_claim");
    return { kind: c.kind as CandidateKind, quote: c.quote };
  });
  return { candidates, complete: value.complete };
}
type Input = Parameters<Analyzer>[0] & { sourceRevision?: number; truncated?: boolean };
type Range = { start: number; end: number };
type Excerpt = {
  previousTask?: string;
  quote: string;
  kind: CandidateKind;
  span: Range;
  suggestedKind?: ReportItem["suggestedKind"];
};
const sensitive =
  /(?:\b(?:authorization|cookie|passphrase|api[ _-]?key|session[ _-]?id|password|webhook|pin|otp|jwt|private key|mot de passe|contraseña)\b|[\w.+-]+@[\w-]+\.[\w.-]+|\b(?:[a-z0-9+/_-]{32,}|\d{6,})\b|[{}<>]|[\\]|(?:\bfile:|\/(?:etc|tmp|var|mnt)\/))/iu;

function prepare(input: Input) {
  input.signal.throwIfAborted();
  const redacted = redactCredentials(input.evidence);
  // Never send or classify the first half of a sentence cut at the byte limit.
  const limit =
    redacted.length > MAX_EVIDENCE
      ? Math.max(0, redacted.lastIndexOf("\n", MAX_EVIDENCE))
      : redacted.length;
  const evidence = redacted.slice(0, limit);
  const local: Excerpt[] = [];
  let incomplete = !!input.truncated || limit !== redacted.length;
  for (const { line, offset, raw, todo, explicitBlocker, postCompletion } of proseLines(
    evidence,
    () => {
      incomplete = true;
    },
  )) {
    if (
      line.length < 3 ||
      /^(?:why |how (?:hard|could)|who cares|what could go wrong)/iu.test(line)
    )
      continue;
    if (local.length >= 128 || raw.length > 520) {
      incomplete = true;
      continue;
    }
    const postOffer = !!postCompletion && isPostCompletionOffer(line);
    const ask = postOffer ? undefined : decisionQuestion(line);
    const classified = ask
      ? "decision"
      : explicitBlocker
        ? "blocker"
        : postOffer
          ? "uncertain"
          : classify(line);
    const kind =
      todo && classified !== "decision" && classified !== "blocker" && !isOptionalOffer(line)
        ? "task"
        : classified;
    if (kind === "task" && outstandingTask.test(line) && line === raw) {
      // Preserve source spans and the prerequisite when one sentence lists
      // several ordered steps. Never infer a dependency from adjacent bullets.
      const parts = line.split(
        /\s+(?:and then|then|puis à|puis|y luego|después|und dann|danach)\s+/iu,
      );
      if (parts.length > 1 && parts.every((part) => part.length >= 4)) {
        let cursor = 0,
          previousTask: string | undefined;
        for (const quote of parts) {
          if (local.length >= 128) {
            incomplete = true;
            break;
          }
          const start = line.indexOf(quote, cursor);
          cursor = start + quote.length;
          local.push({
            quote,
            kind,
            span: { start: offset + start, end: offset + cursor },
            ...(previousTask ? { previousTask } : {}),
          });
          previousTask = itemKey("task", quote);
        }
        continue;
      }
    }
    const start = ask && raw.includes(ask) ? offset + raw.indexOf(ask) : offset;
    local.push({ quote: ask ?? line, kind, span: { start, end: offset + raw.length } });
  }
  const omitted: Range[] = [];
  let cursor = 0;
  for (const { span } of local) {
    if (cursor < span.start) omitted.push({ start: cursor, end: span.start });
    cursor = span.end;
  }
  if (cursor < redacted.length) omitted.push({ start: cursor, end: redacted.length });
  return {
    local,
    incomplete,
    cost: evidence.length,
    coverage: {
      sourceRevision: input.sourceRevision ?? 0,
      length: redacted.length,
      covered: local.map((entry) => entry.span),
      omitted,
      submitted: [] as Range[],
    },
  };
}

function finish(plan: ReturnType<typeof prepare>, version = "local-2") {
  const items: ReportItem[] = [];
  for (const { quote, kind, span, suggestedKind, previousTask } of plan.local) {
    if (kind === "information" || kind === "verification") continue;
    const type = kind === "uncertain" ? "review" : kind;
    const id = itemKey(type, quote);
    if (items.some((item) => item.id === id)) continue;
    items.push({
      id,
      kind: type,
      text: quote,
      origin: "analysis",
      offset: span.start,
      ...(suggestedKind ? { suggestedKind } : {}),
      ...(previousTask && previousTask !== id ? { dependsOn: [previousTask] } : {}),
    });
  }
  return {
    version,
    items: items.slice(0, 32),
    incomplete: plan.incomplete || items.length > 32,
    cost: plan.cost,
    coverage: plan.coverage,
  };
}

export function analyzeLocalEvidence(input: Input) {
  return finish(prepare(input));
}

export async function analyzeEvidence(
  input: Input,
  infer?: Analyzer,
  authorize?: ReturnType<typeof workerInference>,
) {
  const plan = prepare(input);
  if (!infer && !authorize) return finish(plan);
  // A line filter cannot reliably separate a credential label from the
  // value that follows it. Never send any part of such a reply.
  if (
    isPrivateSetup(input.evidence) ||
    redactCredentials(input.evidence) !== input.evidence ||
    /\[redacted\]/iu.test(input.evidence)
  )
    return finish(plan);
  const selected: Excerpt[] = [],
    lines: string[] = [];
  let skipped = false;
  for (const entry of plan.local) {
    // Injected fixture implementations also exercise explicit known items.
    if (!infer && entry.kind !== "uncertain" && entry.kind !== "information") continue;
    if (sensitive.test(entry.quote)) continue;
    if (
      lines.length >= LINE_LIMIT ||
      Buffer.byteLength(JSON.stringify([...lines, entry.quote])) > INPUT_BYTES
    ) {
      skipped = true;
      continue;
    }
    selected.push(entry);
    lines.push(entry.quote);
  }
  if (!selected.length) return finish(plan);
  let proposed: CandidateKind[], version: string;
  if (infer) {
    const reply = validateReply(
      await infer({ spaceId: input.spaceId, evidence: lines.join("\n"), signal: input.signal }),
      lines,
    );
    plan.incomplete ||= !reply.complete;
    proposed = reply.candidates.map((entry) => entry.kind);
    version = "isolated-1";
  } else {
    const reply = await authorize!(lines, input.signal);
    if (!reply) return finish(plan);
    proposed = reply.labels;
    version = reply.version;
  }
  input.signal.throwIfAborted();
  plan.incomplete ||= skipped;
  plan.coverage.submitted = selected.map((entry) => entry.span);
  for (const [index, entry] of selected.entries()) {
    const label = proposed[index]!;
    if (entry.kind === label) continue;
    // The classification is a hint. It cannot turn speculative language into
    // a user prompt, approve work, or silence an uncertain local candidate.
    if (
      (entry.kind === "uncertain" || entry.kind === "information") &&
      (label === "task" || label === "decision" || label === "blocker")
    )
      entry.suggestedKind = label;
    if (entry.kind === "information" && label !== "verification") {
      entry.kind = "uncertain";
    }
  }
  return finish(plan, version);
}
