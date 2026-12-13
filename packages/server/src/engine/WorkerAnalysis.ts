import type { EchoHost } from "../host/EchoHost.ts";
import { itemKey, proseLines, type ReportItem, unsafeCandidate } from "./WorkerReport.ts";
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
// Preserve the conditional clause in the quoted task. A plan is never an
// approval. The coordinator must check the condition before delegating work.
const taskVerb =
  /^(?:add|deploy|test|implement|fix|investigate|run|verify|update|remove|check|review|migrate|archive|back up|restore|publish|ajouter|vérifier|corriger|déployer|examiner|archiver|sauvegarder|restaurer|publier|añadir|corregir|verificar|actualizar|implementar|überprüfen|aktualisieren|beheben|ergänzen)\b/iu;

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
function classify(quote: string): CandidateKind {
  if (
    /\b(?:tu préfères|vous préférez|préféreriez-vous|would you (?:rather|prefer)|do you prefer)\b/iu.test(
      quote,
    ) &&
    /[?]|\b(?:or|ou)\b/iu.test(quote)
  )
    return "decision";
  if (
    outstandingTask.test(quote) &&
    !/\b(?:choose|decide|choisir|trancher|décider|choix|entscheidung|elegir|decidir)\b/iu.test(
      quote,
    )
  )
    return "task";
  if (
    /^(?:which (?:is|was)|how (?:would|might)|what if|could (?:this|that)|should (?:be|have)|(?:the )?(?:tests?|checks?|build) should)\b/iu.test(
      quote,
    )
  )
    return "uncertain";
  if (
    /(?:\b(?:waiting (?:on|for)|depends on|awaits?|awaiting|pending|requires?)\s+(?:your|a user.s|the user.s|a human.s|the owner.s)\s+(?:final |explicit )?(?:choice|decision|approval|confirmation|preference|input|go-ahead|sign-off)\b|\b(?:attend(?:ons)?|dépend de|en attente de)\s+(?:votre|ton|ta)\s+(?:décision|choix|préférence|accord|confirmation|validation)|(?:esperando|espera|necesit(?:o|amos)) (?:tu|su|vuestra) (?:decisión|elección|confirmación|preferencia|aprobación)|(?:wart\w* auf|benötig\w*) (?:deine|ihre|eure) (?:entscheidung|auswahl|bestätigung|freigabe)|^(?:¿(?:qué|cuál|debo|debemos|prefieres)|welche[rsn]? |soll(?:en)? (?:ich|wir) ))/iu.test(
      quote,
    )
  )
    return "decision";
  if (
    /(?:falta(?:n)? (?:el |los )?(?:acceso|permisos)|acceso (?:denegado|bloqueado)|(?:zugriff|berechtigung(?:en)?) (?:verweigert|fehlt|fehlen))/iu.test(
      quote,
    )
  )
    return "blocker";
  const conditional =
    /^(?:if|once|when|after|provided that|si|quand|lorsque|une fois|après)\s+[^,]+,\s*(.+)$/iu.exec(
      quote,
    );
  if (conditional) return taskVerb.test(conditional[1]!) ? "task" : "uncertain";
  if (
    /\b(?:passed|succeeded|green|réussi|passent)\b/iu.test(quote) &&
    /\b(?:tests?|build|suite|checks?)\b/iu.test(quote)
  )
    return "verification";
  if (
    /^(?:ready|done|ok|finished|complete|terminé)[.! ]*$/iu.test(quote) ||
    /\b(?:already|decided|chose|selected|completed|checked|fixed|déjà|décidé|choisi|terminé)\b/iu.test(
      quote,
    )
  )
    return "information";
  if (
    /(?:^(?:should|which|shall|choose|decide|select|confirm|faut-il|quel(?:le)?|souhaitez-vous|voulez-vous|would you prefer)\b|(?:need|await|require|pending).*\b(?:choice|decision|confirmation|preference)|(?:can.?t|cannot|until|depends on).*\b(?:choos|pick|prefer|decid)|(?:besoin|attente|reste|falloir|faut|doit|dois|pouvez-vous).*\b(?:choi|décid|décision|tranch|confirm)|(?:à vous de|merci de) (?:choisir|préciser|confirmer))/iu.test(
      quote,
    )
  )
    return "decision";
  if (
    /(?:\b(?:access|credentials?|permissions?|sign[ -]?in|token|connexion|accès|autorisation)\b.*(?:missing|pending|required|denied|needed|unavailable|manqu|nécessaire|requis)|(?:blocked by|bloqué|missing access|without credentials|requires sign-in))/iu.test(
      quote,
    )
  )
    return "blocker";
  if (cannotProceed.some((pattern) => pattern.test(quote))) return "blocker";
  if (taskVerb.test(quote)) return "task";
  const tokens = features(quote);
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
  if (best >= 0.68) return kind;
  return best < 0.24 &&
    !/[?]|\b(?:waiting|pending|unless|until|choice|either|needs?|bloqué|attente)\b/iu.test(quote)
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
  for (const { line, offset, raw, todo } of proseLines(evidence, () => {
    incomplete = true;
  })) {
    if (
      line.length < 3 ||
      /^(?:why |how (?:hard|could)|who cares|what could go wrong)/iu.test(line)
    )
      continue;
    if (local.length >= 128 || raw.length > 520) {
      incomplete = true;
      continue;
    }
    const classified = classify(line);
    const kind =
      todo && classified !== "decision" && classified !== "blocker" ? "task" : classified;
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
    local.push({ quote: line, kind, span: { start: offset, end: offset + raw.length } });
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
