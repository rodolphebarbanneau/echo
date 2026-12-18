import type { Action, ActionOption, ActionProposal, ActionStep } from "./action.ts";
import {
  isOperationApproval,
  isProjectPicker,
  isRouteRecovery,
  isTargetGuidance,
  isWorkerRecovery,
} from "./action.ts";
import { InspectionDiagnostic } from "./inspectionDiagnostic.ts";
import {
  isIssueDraftAction,
  issueDraftActionCopy,
  parsePublicGitHubRepository,
} from "./issueDraft.ts";
import { launchCheckOperation, inspectionRemedy } from "./launchCheck.ts";
import type { GoalCheck } from "./goal.ts";
import { isManualSetupAction } from "./privateSetup.ts";

export type ActionLocale = "en" | "fr";

export const DEFAULT_ACTION_LOCALE: ActionLocale = "en";

/** Normalize a BCP 47 tag or Echo language setting into a supported Action locale.
 * Returns null for unset, automatic ("system" / "auto"), or unsupported locales. */
export function normalizeActionLocale(value?: string | null | undefined): ActionLocale | null {
  const clean = value?.trim().toLowerCase();
  if (!clean || clean === "system" || clean === "auto") return null;
  if (clean === "fr" || clean.startsWith("fr-") || clean.startsWith("fr_")) return "fr";
  if (clean === "en" || clean.startsWith("en-") || clean.startsWith("en_")) return "en";
  return null;
}

/** Resolve the effective locale for Echo-generated decision copy:
 * 1. Confirmed conversation locale
 * 2. Explicit fallback to the app language (and optional system/browser fallback)
 * 3. Default locale ("en") */
export function resolveActionLocale(input: {
  readonly conversationLocale?: ActionLocale | null | undefined;
  readonly appLanguage?: string | null | undefined;
  readonly fallbackLocale?: string | null | undefined;
}): ActionLocale {
  if (input.conversationLocale === "fr" || input.conversationLocale === "en") {
    return input.conversationLocale;
  }
  return (
    normalizeActionLocale(input.appLanguage) ??
    normalizeActionLocale(input.fallbackLocale) ??
    DEFAULT_ACTION_LOCALE
  );
}

const NON_LATIN_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}]/gu;

const SPANISH_CHAR_RE = /[ñ¿¡]/iu;
const GERMAN_CHAR_RE = /[ßäöü]/iu;
const PORTUGUESE_DIACRITIC_RE = /[ãõ]/iu;
const FRENCH_EXCLUSIVE_CHAR_RE = /[œæçêèùîôûà]/iu;
const ACUTE_E_RE = /é/iu;

const FRENCH_CONTRACTION_RE =
  /(?:^|[\s([{"«“])(?:l|d|n|j|c|s|m|t|qu|jusqu|lorsqu|puisqu)['’][\p{L}]/giu;
const ENGLISH_CONTRACTION_RE =
  /\b(?:don|doesn|didn|won|can|couldn|shouldn|wouldn|isn|aren|wasn|weren|hasn|haven|hadn)['’]t\b|\b(?:i|we|you|they|he|she|it|that|there|what|who|let)['’](?:ll|ve|re|m|d|s)\b/giu;

const FRENCH_FUNCTION_WORDS = new Set([
  "le",
  "la",
  "les",
  "des",
  "du",
  "au",
  "aux",
  "un",
  "une",
  "ce",
  "cet",
  "cette",
  "ces",
  "mon",
  "ma",
  "mes",
  "ta",
  "tes",
  "sa",
  "ses",
  "notre",
  "nos",
  "votre",
  "vos",
  "leur",
  "leurs",
  "je",
  "tu",
  "il",
  "elle",
  "nous",
  "vous",
  "ils",
  "elles",
  "qui",
  "que",
  "quoi",
  "dont",
  "où",
  "ou",
  "et",
  "mais",
  "donc",
  "ni",
  "ne",
  "pas",
  "jamais",
  "rien",
  "aucun",
  "aucune",
  "toujours",
  "encore",
  "déjà",
  "deja",
  "aussi",
  "très",
  "tres",
  "bien",
  "mal",
  "peu",
  "beaucoup",
  "trop",
  "moins",
  "avec",
  "sans",
  "pour",
  "dans",
  "sur",
  "sous",
  "chez",
  "vers",
  "entre",
  "contre",
  "depuis",
  "pendant",
  "avant",
  "après",
  "apres",
  "jusque",
  "selon",
  "malgré",
  "malgre",
  "est",
  "sont",
  "était",
  "etait",
  "sera",
  "soit",
  "être",
  "etre",
  "avoir",
  "fait",
  "faire",
  "faut",
  "peut",
  "peuvent",
  "doit",
  "doivent",
  "veut",
  "veulent",
  "quand",
  "lorsque",
  "comme",
  "puis",
  "ensuite",
  "enfin",
  "ici",
  "là",
  "cela",
  "ceci",
  "celui",
  "celle",
  "ceux",
  "celles",
  "tout",
  "tous",
  "toute",
  "toutes",
  "autre",
  "autres",
  "même",
  "mêmes",
  "meme",
  "memes",
  "chaque",
  "quel",
  "quelle",
  "quels",
  "quelles",
  "combien",
  "pourquoi",
  "oui",
  "merci",
  "bonjour",
  "salut",
  "veuillez",
  "à",
  "en",
  "par",
]);

const FRENCH_DOMAIN_WORDS = new Set([
  "privilégier",
  "privilegier",
  "préférer",
  "preferer",
  "préférence",
  "préférences",
  "résumé",
  "résumés",
  "courte",
  "courtes",
  "vérifier",
  "vérification",
  "vérifications",
  "vérifié",
  "vérifiée",
  "valider",
  "approuver",
  "approbation",
  "refuser",
  "annuler",
  "continuer",
  "arrêter",
  "arreter",
  "reprendre",
  "relancer",
  "redémarrer",
  "redemarrer",
  "supprimer",
  "ajouter",
  "modifier",
  "mettre",
  "enregistrer",
  "enregistré",
  "enregistrée",
  "sauvegarder",
  "conserver",
  "garder",
  "protéger",
  "proteger",
  "branche",
  "fusionner",
  "pousser",
  "publier",
  "ouvrir",
  "fermer",
  "clore",
  "choisir",
  "choisissez",
  "choix",
  "décision",
  "décisions",
  "décider",
  "decider",
  "demander",
  "répondre",
  "repondre",
  "réponse",
  "réponses",
  "reponse",
  "reponses",
  "examiner",
  "examen",
  "examens",
  "réexaminer",
  "reexaminer",
  "analyser",
  "corriger",
  "tâche",
  "tâches",
  "tache",
  "taches",
  "objectif",
  "objectifs",
  "espace",
  "espaces",
  "rapport",
  "rapports",
  "travail",
  "travaux",
  "fichier",
  "fichiers",
  "dossier",
  "dossiers",
  "lien",
  "liens",
  "erreur",
  "erreurs",
  "échec",
  "echec",
  "bloqué",
  "bloquée",
  "bloqués",
  "bloquees",
  "attente",
  "suivant",
  "suivante",
  "suivi",
  "étape",
  "étapes",
  "etape",
  "etapes",
  "nouveau",
  "nouvelle",
  "nouvel",
  "nouveaux",
  "nouvelles",
  "actuel",
  "actuelle",
  "actuels",
  "actuelles",
  "futur",
  "futures",
  "règle",
  "règles",
  "regle",
  "regles",
  "réglage",
  "réglages",
  "reglage",
  "reglages",
  "paramètre",
  "paramètres",
  "parametre",
  "parametres",
  "politique",
  "accès",
  "acces",
  "connexion",
  "navigateur",
  "onglet",
  "écran",
  "ecran",
  "tableau",
  "bord",
  "facturation",
  "glossaire",
  "brouillon",
  "mise",
  "ligne",
  "déploiement",
  "deploiement",
  "commande",
  "commandes",
  "dépendances",
  "dependances",
  "prérequis",
  "prerequis",
  "besoin",
  "nécessaire",
  "necessaire",
  "requis",
  "requise",
  "disponible",
  "indisponible",
  "hors",
  "utiliser",
  "éviter",
  "eviter",
  "exécuter",
  "executer",
  "lancer",
  "démarrer",
  "demarrer",
  "terminé",
  "terminée",
  "fini",
  "prêt",
  "prête",
  "manuel",
  "manuelle",
  "privé",
  "privée",
  "résultat",
  "résultats",
  "resultat",
  "resultats",
  "changement",
  "changements",
  "commentaire",
  "commentaires",
  "envoyer",
  "envoi",
  "recevoir",
  "reçu",
  "recu",
  "discussion",
  "fil",
  "fils",
  "certificat",
  "registre",
  "principale",
  "automatique",
  "manquante",
  "manquant",
  "orchestrateur",
  "revue",
  "souhaitez",
  "pouvez",
  "devez",
  "fournisseur",
  "identifiant",
  "identifiants",
  "élément",
  "éléments",
]);

const ENGLISH_FUNCTION_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "are",
  "was",
  "were",
  "been",
  "being",
  "have",
  "has",
  "had",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "shall",
  "must",
  "may",
  "might",
  "can",
  "not",
  "only",
  "also",
  "always",
  "never",
  "still",
  "already",
  "yet",
  "just",
  "very",
  "more",
  "most",
  "less",
  "few",
  "many",
  "some",
  "any",
  "all",
  "each",
  "every",
  "both",
  "either",
  "neither",
  "none",
  "other",
  "another",
  "such",
  "same",
  "own",
  "into",
  "onto",
  "out",
  "off",
  "over",
  "under",
  "about",
  "above",
  "below",
  "between",
  "through",
  "during",
  "before",
  "after",
  "until",
  "while",
  "since",
  "because",
  "although",
  "though",
  "unless",
  "whether",
  "when",
  "where",
  "why",
  "how",
  "what",
  "which",
  "who",
  "whom",
  "whose",
  "your",
  "yours",
  "our",
  "ours",
  "their",
  "theirs",
  "his",
  "her",
  "hers",
  "its",
  "my",
  "mine",
  "you",
  "we",
  "they",
  "them",
  "she",
  "him",
  "here",
  "there",
  "now",
  "then",
  "today",
  "tomorrow",
  "yesterday",
  "please",
  "thanks",
  "yes",
  "without",
  "within",
  "across",
  "against",
  "instead",
  "however",
  "therefore",
]);

const ENGLISH_DOMAIN_WORDS = new Set([
  "prefer",
  "short",
  "summaries",
  "summary",
  "keep",
  "save",
  "saved",
  "saving",
  "ask",
  "asked",
  "asking",
  "first",
  "merge",
  "merging",
  "merged",
  "push",
  "pushing",
  "pushed",
  "branch",
  "protect",
  "protected",
  "protecting",
  "steer",
  "steering",
  "start",
  "starting",
  "started",
  "stop",
  "stopping",
  "stopped",
  "resuming",
  "delete",
  "deleting",
  "deleted",
  "remove",
  "removed",
  "add",
  "added",
  "adding",
  "update",
  "updated",
  "updating",
  "changed",
  "changing",
  "check",
  "checks",
  "checking",
  "checked",
  "verify",
  "verified",
  "verifying",
  "review",
  "reviewed",
  "reviewing",
  "approve",
  "approved",
  "approval",
  "decline",
  "declined",
  "reject",
  "rejected",
  "allow",
  "allowed",
  "deny",
  "denied",
  "retry",
  "retrying",
  "reopen",
  "reopened",
  "close",
  "closed",
  "open",
  "opened",
  "opening",
  "show",
  "showing",
  "hide",
  "run",
  "running",
  "ran",
  "work",
  "working",
  "task",
  "tasks",
  "goal",
  "goals",
  "step",
  "steps",
  "setting",
  "settings",
  "rule",
  "rules",
  "policy",
  "space",
  "thread",
  "threads",
  "report",
  "reports",
  "draft",
  "publish",
  "publishing",
  "published",
  "release",
  "releases",
  "staging",
  "build",
  "builds",
  "deploy",
  "deployment",
  "files",
  "folder",
  "link",
  "links",
  "linked",
  "missing",
  "failed",
  "failure",
  "error",
  "errors",
  "blocked",
  "blocker",
  "blockers",
  "waiting",
  "pending",
  "unfinished",
  "remaining",
  "next",
  "previous",
  "current",
  "latest",
  "new",
  "old",
  "ready",
  "done",
  "complete",
  "completed",
  "manual",
  "private",
  "sign",
  "login",
  "browser",
  "tab",
  "dashboard",
  "billing",
  "answer",
  "answered",
  "reply",
  "send",
  "sent",
  "sending",
  "follow",
  "needs",
  "need",
  "needed",
  "require",
  "requires",
  "required",
  "want",
  "wants",
  "make",
  "use",
  "using",
  "used",
  "avoid",
  "help",
  "choose",
  "choice",
  "choices",
  "select",
  "selected",
  "confirm",
  "confirmed",
  "cancel",
  "cancelled",
  "snooze",
  "snoozed",
  "dismiss",
  "dismissed",
  "expired",
  "explain",
  "clear",
  "clean",
  "fix",
  "fixed",
  "broken",
  "issues",
  "commit",
  "commits",
  "output",
  "result",
  "results",
  "proof",
  "unmet",
  "account",
  "offline",
  "online",
  "connected",
]);

const OTHER_LANGUAGE_WORDS = new Set([
  // Spanish
  "para",
  "pero",
  "también",
  "tambien",
  "según",
  "segun",
  "esto",
  "esta",
  "estos",
  "estas",
  "todos",
  "todas",
  "muy",
  "más",
  "hacia",
  "desde",
  "donde",
  "cuando",
  "porque",
  "quien",
  "cual",
  "hacer",
  "puede",
  "debe",
  "mantener",
  "usar",
  "después",
  "despues",
  "confirmar",
  "publicación",
  "resúmenes",
  "los",
  "las",
  "del",
  "una",
  "unos",
  "unas",
  "por",
  "cortos",
  "guardar",
  "revisar",
  // German
  "der",
  "das",
  "und",
  "für",
  "nicht",
  "ein",
  "eine",
  "einer",
  "einen",
  "ist",
  "sind",
  "wird",
  "werden",
  "bitte",
  "oder",
  "aber",
  "wenn",
  "auch",
  "noch",
  "nur",
  "nach",
  "über",
  "unter",
  "durch",
  "prüfen",
  "kurze",
  "verwenden",
  "speichern",
  "änderungen",
  // Portuguese
  "não",
  "você",
  "também",
  "pelo",
  "pela",
  "muito",
  "isso",
  "fazer",
  "manter",
  // Italian
  "che",
  "sono",
  "della",
  "delle",
  "degli",
  "questo",
  "questa",
  "anche",
  "dopo",
  "prima",
  "fare",
  "può",
]);

function stripTechnicalNoise(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`[^`]*`/gu, " ")
    .replace(/\bhttps?:\/\/\S+|\bfile:\/\/\S+/giu, " ")
    .replace(/\b(?:act|eff|thr|spc|prj|env|run|chk|gol|route|wake|rul|lnk)_[a-zA-Z0-9_-]+/gu, " ")
    .replace(/(?:^|\s)[A-Za-z]:\\[^\s]+/gu, " ")
    .replace(/(?:^|\s)\.?\/[\w./-]+/gu, " ")
    .replace(/\b[a-f0-9]{8,40}\b/giu, " ")
    .replace(/\bv?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.]+)?\b/giu, " ");
}

/** Conservatively confirm whether the supplied conversation text is English or French.
 * Returns null for neutral identifiers, unsupported languages, or balanced mixed text. */
export function detectConversationLocale(
  texts: ReadonlyArray<string | null | undefined>,
): ActionLocale | null {
  const joined = texts
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map(stripTechnicalNoise)
    .join("\n")
    .trim();
  if (!joined) return null;

  const nonLatinCount = joined.match(NON_LATIN_SCRIPT_RE)?.length ?? 0;
  const latinLetters = joined.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (nonLatinCount >= 2 && nonLatinCount * 3 >= latinLetters) return null;

  let en = 0;
  let fr = 0;
  let other = 0;

  if (SPANISH_CHAR_RE.test(joined)) other += 3;
  if (GERMAN_CHAR_RE.test(joined)) other += 3;
  if (PORTUGUESE_DIACRITIC_RE.test(joined)) other += 3;

  const frContractions = new Set(
    Array.from(joined.matchAll(FRENCH_CONTRACTION_RE), (match) => match[0].trim().toLowerCase()),
  );
  const enContractions = new Set(
    Array.from(joined.matchAll(ENGLISH_CONTRACTION_RE), (match) => match[0].trim().toLowerCase()),
  );
  fr += Math.min(frContractions.size, 3) * 2.5;
  en += Math.min(enContractions.size, 3) * 2.5;

  const uniqueTokens = new Set<string>();
  const words = joined.match(/[\p{L}]+(?:['’][\p{L}]+)*/gu) ?? [];
  for (const rawWord of words) {
    const clean = rawWord.toLowerCase();
    // Split French elided prefix (l'accès -> accès) so the stem still scores.
    const parts = clean.split(/['’]/u);
    const stem = parts.length === 2 && parts[0]!.length <= 2 ? parts[1]! : clean;
    uniqueTokens.add(stem);
  }

  let frDiacriticWords = 0;
  let acuteEWords = 0;
  let hasNonFrenchMarkers = other > 0;

  for (const token of uniqueTokens) {
    if (OTHER_LANGUAGE_WORDS.has(token)) {
      other += 2;
      hasNonFrenchMarkers = true;
    }
  }

  for (const token of uniqueTokens) {
    if (FRENCH_FUNCTION_WORDS.has(token)) {
      fr += 2;
    } else if (token === "de" && !hasNonFrenchMarkers) {
      fr += 1;
    } else if (FRENCH_DOMAIN_WORDS.has(token)) {
      fr += 1.5;
    }

    if (ENGLISH_FUNCTION_WORDS.has(token)) {
      en += 2;
    } else if (ENGLISH_DOMAIN_WORDS.has(token)) {
      en += 1.5;
    }

    if (!hasNonFrenchMarkers && FRENCH_EXCLUSIVE_CHAR_RE.test(token)) {
      frDiacriticWords += 1;
    } else if (!hasNonFrenchMarkers && ACUTE_E_RE.test(token)) {
      acuteEWords += 1;
    }
  }

  fr += Math.min(frDiacriticWords, 4) * 1.5;
  fr += Math.min(acuteEWords, 4) * 1.0;

  const winner = Math.max(en, fr);
  if (other >= 2 && other >= winner * 0.5) return null;

  const MIN_CONFIRMED_SCORE = 2.5;
  const MIN_MARGIN = 2.0;
  if (fr >= MIN_CONFIRMED_SCORE && fr - en >= MIN_MARGIN && fr >= en * 2) return "fr";
  if (en >= MIN_CONFIRMED_SCORE && en - fr >= MIN_MARGIN && en >= fr * 2) return "en";
  return null;
}

export function detectSingleTextLocale(text: string | null | undefined): ActionLocale | null {
  return detectConversationLocale([text]);
}

// ---------------------------------------------------------------------------
// Reusable system-generated Action templates (English & French)
// ---------------------------------------------------------------------------

export interface SystemProposalCopy {
  readonly ask: string;
  readonly summary: string;
  readonly confirm: string;
  readonly decline: string;
  readonly manual?: string;
}

const PREFERENCE_EXPLANATION: Record<ActionLocale, string> = {
  en: "This guides the orchestrator. It cannot change permissions.",
  fr: "Cela guide l’orchestrateur. Cela ne modifie pas les permissions.",
};

const POLICY_CHANGE_PREFIX: Record<ActionLocale, string> = {
  en: "This changes the enforced Space policy.",
  fr: "Cela modifie la politique appliquée à cet espace.",
};

const GOAL_DELETE_PREFIX: Record<ActionLocale, string> = {
  en: "This permanently removes the Goal, its checks and their links. Worker threads are kept.",
  fr: "Cela supprime définitivement l’objectif, ses vérifications et leurs liens. Les fils des workers sont conservés.",
};

export const ASSISTANCE_FOOTERS: Record<ActionLocale, string> = {
  en: "\n\nAfter approval, open the shared browser here and keep that tab visible. Handle sign-in and private details yourself.",
  fr: "\n\nAprès approbation, ouvrez le navigateur partagé ici et gardez cet onglet visible. Gérez vous-même la connexion et les informations privées.",
};

export function stripAssistanceFooter(summary: string): string {
  for (const footer of Object.values(ASSISTANCE_FOOTERS)) {
    if (summary.endsWith(footer)) return summary.slice(0, -footer.length);
  }
  // Older approvals also persisted a machine and project identifier in the footer.
  return summary.replace(
    /\n\nMachine: [^\n]+ · Project: [^\n]+\nA supervised worker will use the available browser tools for this task\.[^\n]*$/u,
    "",
  );
}

export function quoteForLocale(text: string, locale: ActionLocale): string {
  return locale === "fr" ? `«\u00a0${text}\u00a0»` : `“${text}”`;
}

export function goalChangeProposalCopy(
  goalTitle: string,
  operation: "pause" | "resume" | "delete",
  reason: string,
  locale: ActionLocale,
): SystemProposalCopy {
  if (locale === "fr") {
    const ask = {
      pause: `Mettre en pause ${quoteForLocale(goalTitle, "fr")}\u00a0?`,
      resume: `Reprendre ${quoteForLocale(goalTitle, "fr")}\u00a0?`,
      delete: `Supprimer ${quoteForLocale(goalTitle, "fr")}\u00a0?`,
    }[operation];
    const confirm = {
      pause: "Mettre l’objectif en pause",
      resume: "Reprendre l’objectif",
      delete: "Supprimer l’objectif",
    }[operation];
    return {
      ask,
      summary: operation === "delete" ? `${GOAL_DELETE_PREFIX.fr}\n\n${reason}` : reason,
      confirm,
      decline: "Refuser",
    };
  }
  const verb = { pause: "Pause", resume: "Resume", delete: "Delete" }[operation];
  return {
    ask: `${verb} ${quoteForLocale(goalTitle, "en")}?`,
    summary: operation === "delete" ? `${GOAL_DELETE_PREFIX.en}\n\n${reason}` : reason,
    confirm: `${verb} Goal`,
    decline: "Decline",
  };
}

export function checkProposalCopy(
  goalTitle: string,
  check: Pick<GoalCheck, "text" | "expectedProof" | "verifierKind" | "decider">,
  locale: ActionLocale,
): SystemProposalCopy {
  if (locale === "fr") {
    const verifierLine =
      check.verifierKind === "command"
        ? "La commande nécessite une approbation distincte avant de pouvoir s’exécuter."
        : check.decider === "human"
          ? "Vous décidez quand cette vérification est satisfaite."
          : `Vérifiée par Echo via ${check.verifierKind.replaceAll("_", " ")}.`;
    return {
      ask: `Ajouter cette vérification à ${quoteForLocale(goalTitle, "fr")}\u00a0?`,
      summary: [check.text, check.expectedProof, verifierLine].filter(Boolean).join("\n\n"),
      confirm: "Ajouter la vérification",
      decline: "Refuser",
    };
  }
  const verifierLine =
    check.verifierKind === "command"
      ? "The command needs separate approval before it can run."
      : check.decider === "human"
        ? "You decide when this check is met."
        : `Verified by Echo using ${check.verifierKind.replaceAll("_", " ")}.`;
  return {
    ask: `Add this check to ${quoteForLocale(goalTitle, "en")}?`,
    summary: [check.text, check.expectedProof, verifierLine].filter(Boolean).join("\n\n"),
    confirm: "Add check",
    decline: "Decline",
  };
}

export function ruleProposalCopy(
  rule: Exclude<ActionProposal, { kind: "goal" | "check" }>,
  reason: string,
  locale: ActionLocale,
): SystemProposalCopy {
  if (locale === "fr") {
    const ask =
      rule.kind === "preference"
        ? "Enregistrer cette préférence pour cet espace\u00a0?"
        : rule.kind === "protect_branch"
          ? `Protéger la branche ${quoteForLocale(rule.branch, "fr")} dans cet espace\u00a0?`
          : rule.kind === "ask_before_steering"
            ? "Demander votre approbation avant qu’Echo démarre ou oriente un worker\u00a0?"
            : "Demander votre approbation avant qu’Echo fusionne une pull request\u00a0?";
    return {
      ask,
      summary:
        rule.kind === "preference"
          ? `${rule.text}\n\n${PREFERENCE_EXPLANATION.fr}`
          : `${POLICY_CHANGE_PREFIX.fr}\n\n${reason}`,
      confirm:
        rule.kind === "preference" ? "Enregistrer la préférence" : "Appliquer la restriction",
      decline: "Refuser",
    };
  }
  const ask =
    rule.kind === "preference"
      ? "Save this Space preference?"
      : rule.kind === "protect_branch"
        ? `Protect branch ${quoteForLocale(rule.branch, "en")} in this Space?`
        : rule.kind === "ask_before_steering"
          ? "Require approval before Echo starts or steers workers?"
          : "Require approval before Echo merges pull requests?";
  return {
    ask,
    summary:
      rule.kind === "preference"
        ? `${rule.text}\n\n${PREFERENCE_EXPLANATION.en}`
        : `${POLICY_CHANGE_PREFIX.en}\n\n${reason}`,
    confirm: rule.kind === "preference" ? "Save preference" : "Apply restriction",
    decline: "Decline",
  };
}

export function assistanceProposalCopy(
  machineName: string,
  task: string,
  locale: ActionLocale,
): SystemProposalCopy {
  if (locale === "fr") {
    return {
      ask: `Ouvrir un navigateur supervisé sur ${machineName}\u00a0?`,
      summary: task + ASSISTANCE_FOOTERS.fr,
      confirm: "Démarrer l’assistance supervisée",
      manual: "Je m’en charge moi-même",
      decline: "Refuser",
    };
  }
  return {
    ask: `Open a supervised browser on ${machineName}?`,
    summary: task + ASSISTANCE_FOOTERS.en,
    confirm: "Start supervised assistance",
    manual: "I’ll do it myself",
    decline: "Decline",
  };
}

export function manualHandoffCopy(taskSummary: string, locale: ActionLocale) {
  if (locale === "fr") {
    return {
      ask: "L’étape manuelle est-elle terminée\u00a0?",
      summary: taskSummary,
      options: [
        { id: "ready", label: "Terminé, continuer" },
        { id: "blocked", label: "J’ai besoin d’aide" },
      ] as ActionOption[],
    };
  }
  return {
    ask: "Is the manual step complete?",
    summary: taskSummary,
    options: [
      { id: "ready", label: "Done, continue" },
      { id: "blocked", label: "I need help" },
    ] as ActionOption[],
  };
}

const WORKER_RECOVERY_SUMMARY: Record<ActionLocale, string> = {
  en: "Some reported items still need review after two Orchestrator passes left them unassigned. Returning asks the Orchestrator to review them again without repeating commands automatically. Closing removes them from the pending review queue without marking work complete or confirming whether anything already ran, and cannot be reopened.",
  fr: "Des éléments signalés restent à vérifier après deux examens de l’orchestrateur sans attribution. Demander un nouvel examen renvoie ces rapports à l’orchestrateur sans relancer de commande automatiquement. Clore retire ces éléments de la file d’examen en attente sans marquer le travail comme terminé ni confirmer si une exécution a déjà eu lieu, et cette demande ne peut pas être rouverte.",
};

const CORRECTION_REVIEW_SUMMARY: Record<ActionLocale, string> = {
  en: "The Orchestrator flagged possible extraction mistakes. Compare the excerpts and correct only the selected items. Returning sends the remaining items for review without automatically repeating commands. Closing removes them from the queue permanently without recording a correction, completing work or confirming execution.",
  fr: "L’orchestrateur signale de possibles erreurs d’extraction. Comparez les extraits et corrigez uniquement les éléments sélectionnés. Un nouvel examen renvoie les éléments restants sans relancer automatiquement de commande. Clore les retire définitivement de la file sans enregistrer de correction, terminer de travail ni confirmer une exécution.",
};

export function isCorrectionReviewSummary(summary: string | null) {
  return summary === CORRECTION_REVIEW_SUMMARY.en || summary === CORRECTION_REVIEW_SUMMARY.fr;
}

export function workerRecoveryCountTitle(
  itemCount: number,
  reportCount: number,
  locale: ActionLocale,
): string {
  if (locale === "fr") {
    const items = itemCount === 1 ? "1 élément" : `${itemCount} éléments`;
    const reports = reportCount === 1 ? "d’un rapport" : `de ${reportCount} rapports`;
    const verb = itemCount === 1 ? "reste" : "restent";
    return `${items} ${reports} ${verb} à vérifier`;
  }
  const items = itemCount === 1 ? "1 item" : `${itemCount} items`;
  const reports = reportCount === 1 ? "1 report" : `${reportCount} reports`;
  const verb = itemCount === 1 ? "still needs" : "still need";
  return `${items} from ${reports} ${verb} review`;
}

export function workerRecoveryCopy(
  count: number,
  locale: ActionLocale,
  itemCount?: number | null,
  corrections = false,
) {
  const hasItems = typeof itemCount === "number" && itemCount > 0;
  const summary = corrections ? CORRECTION_REVIEW_SUMMARY[locale] : WORKER_RECOVERY_SUMMARY[locale];
  if (locale === "fr") {
    return {
      ask: hasItems
        ? workerRecoveryCountTitle(itemCount, count, "fr")
        : count === 1
          ? "Réexaminer les tâches en attente d’un rapport\u00a0?"
          : `Réexaminer les tâches en attente de ${count} rapports\u00a0?`,
      summary,
      options: [
        { id: "retry", label: "Demander un nouvel examen" },
        { id: "dismiss", label: "Clore sans nouvel examen" },
      ] as ActionOption[],
    };
  }
  return {
    ask: hasItems
      ? workerRecoveryCountTitle(itemCount, count, "en")
      : `Review unfinished work from ${count === 1 ? "one report" : `${count} reports`}?`,
    summary,
    options: [
      { id: "retry", label: "Return for review" },
      { id: "dismiss", label: "Close without another review" },
    ] as ActionOption[],
  };
}

export function workerRecoveryFallbackCopy(
  locale: ActionLocale,
  count?: number | null,
  itemCount?: number | null,
  corrections = false,
) {
  if (count && count > 0) return workerRecoveryCopy(count, locale, itemCount, corrections);
  if (locale === "fr") {
    return {
      ask: "Réexaminer les tâches en attente\u00a0?",
      summary: WORKER_RECOVERY_SUMMARY.fr,
      options: [
        { id: "retry", label: "Demander un nouvel examen" },
        { id: "dismiss", label: "Clore sans nouvel examen" },
      ] as ActionOption[],
    };
  }
  return {
    ask: "Review unfinished worker reports?",
    summary: WORKER_RECOVERY_SUMMARY.en,
    options: [
      { id: "retry", label: "Return for review" },
      { id: "dismiss", label: "Close without another review" },
    ] as ActionOption[],
  };
}

export function workerRecoverySubjectTitle(
  titles: readonly string[],
  hasMore: boolean,
  locale: ActionLocale,
): string | null {
  const unique = [...new Set(titles.map((t) => t.trim()).filter(Boolean))];
  if (!unique.length) return null;
  const labels = unique.slice(0, 2).map((name) => {
    const chars = Array.from(name);
    const text = chars.slice(0, 44).join("") + (chars.length > 44 ? "…" : "");
    return quoteForLocale(text, locale);
  });
  const more = unique.length > 2 || hasMore;
  if (locale === "fr") {
    return (
      "Réexaminer les tâches de " +
      labels.join(more ? ", " : " et ") +
      (more ? " et d’autres rapports\u00a0?" : "\u00a0?")
    );
  }
  return "Review unfinished work from " + labels.join(" and ") + (more ? " and more?" : "?");
}

export function routeRecoveryCopy(spaceName: string | null, outcome: string, locale: ActionLocale) {
  if (locale === "fr") {
    return {
      ask: spaceName
        ? `Examiner la réponse de ${quoteForLocale(spaceName, "fr")}`
        : "Examiner la réponse d’un espace",
      summary:
        "L’orchestrateur racine n’a pas encore pris en compte cette réponse. Un nouvel examen lui demande uniquement de relire la réponse enregistrée, sans répéter le travail de l’espace. Clore ferme cette demande sans nouvel examen et ne peut pas être rouvert.\n\n" +
        outcome,
      options: [
        { id: "retry", label: "Demander un nouvel examen" },
        { id: "dismiss", label: "Clore sans nouvel examen" },
      ] as ActionOption[],
    };
  }
  return {
    ask: "Review the response from " + (spaceName ?? "a Space"),
    summary:
      "The Root Orchestrator has not acknowledged this response. Returning it only asks Root to review the saved response without repeating the Space’s work. Closing ends this request without another review and cannot be reopened.\n\n" +
      outcome,
    options: [
      { id: "retry", label: "Request a review" },
      { id: "dismiss", label: "Close without another review" },
    ] as ActionOption[],
  };
}

const KNOWN_DELIVERY_CAUSES_FR: Readonly<Record<string, string>> = {
  "The original permission or worker changed.": "La permission ou le worker d’origine a changé.",
  "Supervised assistance requires fresh permission.":
    "L’assistance supervisée nécessite une nouvelle permission.",
  "The worker’s request changed or is no longer waiting.":
    "La demande du worker a changé ou n’est plus en attente.",
  "The worker didn’t confirm receipt.": "Le worker n’a pas confirmé la réception.",
  "Delivery could not be confirmed.": "La transmission n’a pas pu être confirmée.",
  "Validation timed out.": "Le délai de validation a expiré.",
  "The command may already have run.": "La commande a peut-être déjà été exécutée.",
  "The worker stopped before finishing the follow-up.":
    "Le worker s’est arrêté avant de terminer le suivi.",
  "The worker accepted your answer, but Echo can’t check the thread right now.":
    "Le worker a accepté votre réponse, mais Echo ne peut pas vérifier le fil pour le moment.",
  "The worker accepted your answer, but Echo hasn’t received its follow-up.":
    "Le worker a accepté votre réponse, mais Echo n’a pas encore reçu son suivi.",
};

export function deliveryAttentionCopy(
  originalAsk: string,
  cause: string,
  isExpiredApproval: boolean,
  canInspect: boolean,
  locale: ActionLocale,
) {
  if (locale === "fr") {
    const localizedCause = KNOWN_DELIVERY_CAUSES_FR[cause] ?? cause;
    return {
      ask: `Vérifier votre réponse à ${quoteForLocale(originalAsk, "fr")}`,
      summary: isExpiredApproval
        ? "L’approbation a expiré avant le démarrage du navigateur. Demandez une nouvelle session supervisée."
        : `Votre réponse a été enregistrée. ${localizedCause} Vérifiez la demande d’origine avant de réessayer. Echo n’enverra pas votre réponse deux fois.`,
      options: [
        ...(canInspect
          ? [
              {
                id: "inspect_delivery",
                label: "Demander à l’orchestrateur de vérifier le résultat",
              },
            ]
          : []),
        { id: "dismiss", label: "Je vais vérifier moi-même" },
      ] as ActionOption[],
    };
  }
  return {
    ask: `Check your answer to ${quoteForLocale(originalAsk, "en")}`,
    summary: isExpiredApproval
      ? cause
      : `Your answer was saved. ${cause} Check the original request before retrying. Echo won’t send your answer twice.`,
    options: [
      ...(canInspect
        ? [{ id: "inspect_delivery", label: "Ask the Orchestrator to check the outcome" }]
        : []),
      { id: "dismiss", label: "I’ll check it myself" },
    ] as ActionOption[],
  };
}

export function stalledGoalCopy(goalTitle: string, failed: boolean, locale: ActionLocale) {
  if (locale === "fr") {
    return {
      ask: `Relancer ${quoteForLocale(goalTitle, "fr")} ou le mettre en pause\u00a0?`,
      summary: failed
        ? "Le tour de l’orchestrateur a échoué avant qu’un worker puisse prendre le relais."
        : "Echo n’a pas pu démarrer un worker ni identifier l’étape suivante. Vous pouvez ajouter du contexte dans votre réponse.",
      options: [
        { id: "retry", label: "Planifier et démarrer l’étape suivante" },
        { id: "pause", label: "Mettre l’objectif en pause" },
      ] as ActionOption[],
    };
  }
  return {
    ask: `Retry ${quoteForLocale(goalTitle, "en")} or pause it?`,
    summary: failed
      ? "The orchestrator run failed before a worker could take over."
      : "Echo could not start a worker or identify the next step. You can add context to your answer.",
    options: [
      { id: "retry", label: "Plan and start the next step" },
      { id: "pause", label: "Pause Goal" },
    ] as ActionOption[],
  };
}

function verifierReadyAsk(checkText: string, locale: ActionLocale): string {
  return locale === "fr"
    ? `La vérification semble satisfaite. Marquer ${quoteForLocale(checkText, "fr")} comme atteinte\u00a0?`
    : `Check looks satisfied. Mark "${checkText}" as met?`;
}

export function verifierReadyCopy(
  checkText: string,
  verifierKind: string,
  proofText: string,
  locale: ActionLocale,
) {
  if (locale === "fr") {
    return {
      ask: verifierReadyAsk(checkText, "fr"),
      summary: `Le vérificateur déterministe (${verifierKind}) a réussi\u00a0: ${proofText}`,
      evidenceTitle: `Vérificateur (${verifierKind})`,
      options: [
        { id: "mark_met", label: "Marquer comme atteinte", recommended: true },
        { id: "keep_open", label: "Laisser ouverte pour l’instant" },
      ] as ActionOption[],
    };
  }
  return {
    ask: verifierReadyAsk(checkText, "en"),
    summary: `Deterministic verifier (${verifierKind}) passed: ${proofText}`,
    evidenceTitle: `Verifier (${verifierKind})`,
    options: [
      { id: "mark_met", label: "Mark as met", recommended: true },
      { id: "keep_open", label: "Keep open for now" },
    ] as ActionOption[],
  };
}

export function failedWorkerOptionCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      investigateLabel: "Demander à Echo d’analyser",
      investigateHint: "Examiner l’échec avant de décider de relancer.",
      retryLabel: "Relancer la dernière étape",
      dismissLabel: "Je vais vérifier dans T3 Code",
    };
  }
  return {
    investigateLabel: "Have Echo investigate",
    investigateHint: "Review the failure before deciding whether to retry.",
    retryLabel: "Retry last step",
    dismissLabel: "I'll inspect it in T3 Code",
  };
}

export function workerModelCopy(
  role: "review" | "worker",
  machineName: string | null,
  title: string | null,
  reason: string,
  locale: ActionLocale,
) {
  if (locale === "fr") {
    const roleLabel = role === "review" ? "d’examen" : "de worker";
    return {
      ask: machineName
        ? `Choisir un modèle ${roleLabel} pour ${machineName}`
        : `Choisir un modèle ${roleLabel}`,
      summary: `${reason}\n\nEcho n’a pas pu démarrer ${title ? quoteForLocale(title, "fr") : "ce worker"}.`,
      options: [
        {
          id: "configured",
          label: "J’ai mis à jour le modèle",
          hint: "Demander à Echo de réessayer.",
        },
        { id: "skip", label: "Continuer sans ce worker" },
      ] as ActionOption[],
    };
  }
  return {
    ask: machineName ? `Choose a ${role} model for ${machineName}` : `Choose a ${role} model`,
    summary: `${reason}\n\nEcho couldn’t start ${title ? quoteForLocale(title, "en") : "this worker"}.`,
    options: [
      { id: "configured", label: "I’ve updated the model", hint: "Ask Echo to try again." },
      { id: "skip", label: "Continue without this worker" },
    ] as ActionOption[],
  };
}

export function reviewAttentionCopy(
  cause: "timeout" | "launch" | "findings",
  round: number,
  locale: ActionLocale,
) {
  const delayed = cause === "timeout";
  if (locale === "fr") {
    const step =
      cause === "launch" ? "si l’examinateur a démarré" : "si le worker a reçu les remarques";
    return {
      ask: delayed ? "Inspecter l’examen du worker retardé" : "Vérifier l’examen du worker",
      summary: delayed
        ? "Aucun verdict d’examen n’est arrivé en une heure. Vérifiez les modifications d’origine avant de continuer."
        : `Echo n’a pas pu confirmer ${step} au tour ${round}. Vérifiez le worker et ses modifications avant de réessayer. Echo ne répétera pas la commande automatiquement.`,
      options: [
        { id: "approve_review", label: "J’ai examiné les modifications" },
      ] as ActionOption[],
    };
  }
  const step = cause === "launch" ? "the reviewer started" : "the worker received the findings";
  return {
    ask: delayed ? "Inspect the delayed worker review" : "Check the worker review",
    summary: delayed
      ? "No review verdict arrived within an hour. Check the original changes before continuing."
      : `Echo couldn't confirm whether ${step} in round ${round}. Check the worker and its changes before retrying. Echo won't repeat the command automatically.`,
    options: [{ id: "approve_review", label: "I reviewed the changes" }] as ActionOption[],
  };
}

export function humanReviewCopy(
  branchLabel: string | null,
  fallbackAsk: string,
  summary: string,
  clean: boolean,
  locale: ActionLocale,
) {
  if (locale === "fr") {
    return {
      ask: branchLabel ? `Examiner les modifications de ${branchLabel}` : fallbackAsk,
      summary,
      options: [
        {
          id: "approve_review",
          label: "Tout semble bon, marquer comme examiné",
          recommended: clean,
        },
        {
          id: "request_changes",
          label: "Envoyer des modifications de suivi",
          replyTemplate: "Veuillez mettre à jour l’implémentation d’après mes notes.",
        },
      ] as ActionOption[],
    };
  }
  return {
    ask: branchLabel ? `Review changes from ${branchLabel}` : fallbackAsk,
    summary,
    options: [
      { id: "approve_review", label: "Looks good, mark reviewed", recommended: clean },
      {
        id: "request_changes",
        label: "Send follow-up changes",
        replyTemplate: "Please update the implementation based on my notes.",
      },
    ] as ActionOption[],
  };
}

export function reviewOutcomeSummaryCopy(
  kind: "max_rounds" | "changed" | "clean" | "invalid" | "notes",
  round: number,
  locale: ActionLocale,
  notes?: string,
): string {
  if (locale === "fr") {
    switch (kind) {
      case "max_rounds":
        return "Nombre maximal de tours d’examen automatique atteint.";
      case "changed":
        return "Les modifications du worker diffèrent de l’examen initial. Vérifiez le diff mis à jour avant de continuer.";
      case "clean":
        return round === 1
          ? "Examen automatique réussi après 1 tour. Prêt pour votre examen."
          : `Examen automatique réussi après ${round} tours. Prêt pour votre examen.`;
      case "invalid":
        return `Le tour d’examen automatique ${round} n’a pas produit de verdict exploitable. Veuillez examiner les modifications directement.`;
      case "notes":
        return round === 1
          ? `1 tour d’examen automatique terminé avec des remarques restantes\u00a0:\n\n${notes ?? ""}`
          : `${round} tours d’examen automatique terminés avec des remarques restantes\u00a0:\n\n${notes ?? ""}`;
    }
  }
  switch (kind) {
    case "max_rounds":
      return "Reached maximum automated review rounds.";
    case "changed":
      return "The worker changes differ from the original review. Check the updated diff before continuing.";
    case "clean":
      return `Passed automated review after ${round} round${round === 1 ? "" : "s"}. Ready for your review.`;
    case "invalid":
      return `Automated review round ${round} did not produce a clean verdict. Please review the changes directly.`;
    case "notes":
      return `Completed ${round} automated review rounds with remaining notes:\n\n${notes ?? ""}`;
  }
}

export function wakeDeliveryCopy(
  failure: "uncertain" | "undelivered" | "turn",
  spaceName: string | null,
  detail: string | undefined,
  excerpt: string,
  locale: ActionLocale,
) {
  const uncertain = failure === "uncertain";
  const reason = detail?.trim();
  const detailSuffix = reason ? ` (${reason})` : "";
  if (locale === "fr") {
    const scope = spaceName ? ` pour ${spaceName}` : "";
    const ask =
      failure === "turn"
        ? `Les tours de l’orchestrateur échouent de façon répétée${scope}`
        : uncertain
          ? `Vérifier l’orchestrateur${scope}\u00a0: une mise à jour n’est peut-être pas arrivée`
          : `Les mises à jour de l’orchestrateur ne sont pas transmises${scope}`;
    const summary =
      failure === "turn"
        ? "L’orchestrateur a accepté les mises à jour, mais ses tours ont échoué à plusieurs reprises. Echo a conservé le travail en attente et interrompu les relances automatiques. Une nouvelle tâche pourra déclencher un nouvel essai. Vérifiez la conversation et le fournisseur avant de réessayer."
        : uncertain
          ? `La transmission n’a pas pu être confirmée${detailSuffix}. Cette mise à jour est en attente. Vérifiez la conversation de l’orchestrateur avant de renvoyer, car un second tour pourrait répéter le travail.\n\n${excerpt}`
          : `Les tentatives de transmission ont échoué à plusieurs reprises${detailSuffix}. Rien n’a atteint l’orchestrateur, aucun budget n’a été consommé et les mises à jour en file sont conservées. Echo a arrêté les relances programmées et réessaiera à l’arrivée d’une nouvelle tâche. Vérifiez le compte et le modèle de l’orchestrateur sur le Master.`;
    return {
      ask,
      summary,
      options: (uncertain
        ? [
            { id: "acknowledge", label: "J’ai confirmé la réception" },
            { id: "retry", label: "J’ai vérifié, renvoyer" },
          ]
        : [
            { id: "acknowledge", label: "Relancer la transmission", recommended: true },
          ]) as ActionOption[],
    };
  }
  const scope = spaceName ? ` for ${spaceName}` : "";
  const ask =
    failure === "turn"
      ? `Orchestrator turns keep failing${scope}`
      : uncertain
        ? `Check the Orchestrator${scope}: an update may not have arrived`
        : `Orchestrator updates are not being delivered${scope}`;
  const summary =
    failure === "turn"
      ? "The Orchestrator accepted the updates, but its turns failed repeatedly. Echo kept the pending work and stopped timed retries. New work can trigger another attempt. Check the conversation and provider before retrying."
      : uncertain
        ? `Delivery could not be confirmed${detailSuffix}. This update is on hold. Check the Orchestrator conversation before sending again, because a second turn could repeat the work.\n\n${excerpt}`
        : `Repeated delivery attempts failed${detailSuffix}. Nothing reached the Orchestrator, no wake budget was used and the queued updates are kept. Echo stopped retrying on a timer and tries again when new work arrives. Check the Orchestrator account and model on the Master.`;
  return {
    ask,
    summary,
    options: (uncertain
      ? [
          { id: "acknowledge", label: "I confirmed it arrived" },
          { id: "retry", label: "I checked, send again" },
        ]
      : [{ id: "acknowledge", label: "Retry delivery", recommended: true }]) as ActionOption[],
  };
}

export function dailyBudgetCopy(
  spaceName: string | null,
  isRoot: boolean,
  retryAtUtc: string,
  locale: ActionLocale,
) {
  if (locale === "fr") {
    return {
      ask: isRoot
        ? "Limite quotidienne de réveils Root atteinte"
        : spaceName
          ? `Limite quotidienne de réveils atteinte pour ${spaceName}`
          : "Limite quotidienne de réveils atteinte",
      summary: `Echo a conservé vos mises à jour dans la file. Le prochain créneau s’ouvre à ${retryAtUtc} UTC. Pour continuer plus tôt, augmentez ou désactivez la limite quotidienne dans ${isRoot ? "Paramètres → Espaces → Limites d’automatisation Root" : "Paramètres de l’espace → Limites d’automatisation"}.`,
      options: [{ id: "acknowledge", label: "Compris", recommended: true }] as ActionOption[],
    };
  }
  return {
    ask: isRoot
      ? "Daily Root wake limit reached"
      : spaceName
        ? `Daily wake limit reached for ${spaceName}`
        : "Daily wake limit reached",
    summary: `Echo has kept your updates in the queue. The next slot opens at ${retryAtUtc} UTC. To continue sooner, raise or turn off the daily limit in ${isRoot ? "Settings → Spaces → Root automation limits" : "Space settings → Automation limits"}.`,
    options: [{ id: "acknowledge", label: "Acknowledge", recommended: true }] as ActionOption[],
  };
}

const targetProblems = {
  no_member: [
    "Link a Project to this Space",
    "This Space has no linked Project. Ask a Space manager to link the checkout under Projects.",
  ],
  not_member: [
    "Check the linked Projects",
    "The selected Project is not a member of this Space. Ask a Space manager to check the link.",
  ],
  repository: [
    "Check the repository mapping",
    "No eligible linked Project matches the requested repository. Ask a Space manager to verify its remote and link the correct checkout. Reading a public issue does not establish a match or write access.",
  ],
  unverified: [
    "Verify the Project checkout",
    "Echo could not verify the checkout on its machine. Ask the machine owner to check the Project and its repository connection.",
  ],
  offline: [
    "Reconnect the worker machine",
    "No matching Project has a connected machine. Ask the machine owner to reconnect it under Environments.",
  ],
  access: [
    "Check machine access",
    "Echo cannot inspect or operate this worker. Ask the machine owner to review its connection and orchestration permissions under Environments.",
  ],
  source_control: [
    "Check source control access",
    "This machine lacks source-control:write. Ask the machine owner to review permissions under Environments. A machine grant does not establish write access on the remote.",
  ],
  remote_rights: [
    "Check the remote repository",
    "The change was not confirmed. Echo cannot verify remote write rights from a read. Ask the repository owner to check the account and branch rules. Verify the remote state before any new request.",
  ],
  limit: [
    "Review the automation limit",
    "The Space has reached an automation limit. Wait for a slot or ask the Space manager to review automation limits.",
  ],
} as const;

export type TargetProblem = keyof typeof targetProblems;

export function isTargetProblem(value: string): value is TargetProblem {
  return Object.hasOwn(targetProblems, value);
}

export function launchCheckSummary(
  problem: TargetProblem,
  locale: ActionLocale,
  diagnostic?: InspectionDiagnostic,
) {
  const fr = locale === "fr";
  const explanation = diagnostic
    ? inspectionRemedy(diagnostic, fr)
    : launchGuidanceCopy(problem, locale).detail;
  return (
    explanation +
    (fr
      ? " Aucun agent n’a démarré. Vérifier à nouveau ne lance aucun travail."
      : " No worker started. Checking again won’t start work.")
  );
}

const frenchProblems: Record<TargetProblem, readonly [string, string]> = {
  no_member: [
    "Lier un projet à cet espace",
    "Aucun projet n’est lié à cet espace. Demandez au responsable de l’espace de lier le projet dans les paramètres.",
  ],
  not_member: [
    "Vérifier les projets liés",
    "Le projet choisi ne fait pas partie de cet espace. Demandez au responsable de vérifier le lien.",
  ],
  repository: [
    "Vérifier le dépôt",
    "Aucun projet disponible ne correspond au dépôt demandé. Demandez au responsable de vérifier le dépôt distant et le projet lié. La lecture d’un ticket public ne donne aucun droit d’écriture.",
  ],
  unverified: [
    "Vérifier le projet sur la machine",
    "Echo n’a pas pu vérifier le projet. Demandez au responsable de la machine de vérifier le projet et sa connexion au dépôt.",
  ],
  offline: [
    "Reconnecter la machine",
    "Aucun projet correspondant n’a de machine connectée. Demandez au responsable de reconnecter la machine dans les environnements.",
  ],
  access: [
    "Vérifier les droits de la machine",
    "Echo ne peut pas consulter ou piloter cette machine. Demandez au responsable de vérifier la connexion et les droits d’orchestration.",
  ],
  source_control: [
    "Vérifier les droits d’écriture",
    "La machine n’a pas le droit source-control:write. Demandez au responsable de vérifier les autorisations dans les environnements. Les droits sur le dépôt distant sont distincts.",
  ],
  remote_rights: [
    "Vérifier le dépôt distant",
    "La modification n’est pas confirmée. La lecture ne prouve aucun droit d’écriture. Demandez au responsable du dépôt de vérifier le compte et les règles de branche. Vérifiez le dépôt avant toute nouvelle demande.",
  ],
  limit: [
    "Vérifier la limite d’automatisation",
    "Cet espace a atteint une limite d’automatisation. Attendez une disponibilité ou demandez au responsable de vérifier les limites.",
  ],
};

export function launchGuidanceCopy(problem: TargetProblem, locale: ActionLocale) {
  const fr = locale === "fr";
  const [ask, detail] = (fr ? frenchProblems : targetProblems)[problem];
  const summary =
    detail +
    (fr ? " Echo ne réessaiera pas automatiquement." : " Echo will not retry automatically.");
  return { fr, ask, detail, summary };
}

export function projectPickerAsk(subject: string | null | undefined, locale: ActionLocale) {
  if (locale === "fr")
    return subject ? `Choisir un projet pour « ${subject} »` : "Choisir un projet pour ce travail";
  return subject ? `Choose a Project for “${subject}”` : "Choose a Project for this worker";
}

function projectPickerSubject(ask: string): string | null {
  if (ask === projectPickerAsk(null, "en") || ask === projectPickerAsk(null, "fr")) return "";
  return unwrapAnchoredTemplate(ask, [
    /^Choose a Project for “([\s\S]+)”$/u,
    /^Choisir un projet pour « ([\s\S]+) »$/u,
  ]);
}

// ---------------------------------------------------------------------------
// Stored system template recognition, authored-text extraction, and client projection
// ---------------------------------------------------------------------------

const STORED_FR_SYSTEM_ASKS: readonly RegExp[] = [
  /^Enregistrer cette préférence pour cet espace\s*\?$/u,
  /^Protéger la branche «\s*[\s\S]+\s*» dans cet espace\s*\?$/u,
  /^Demander votre approbation avant qu’Echo (?:démarre ou oriente un worker|fusionne une pull request)\s*\?$/u,
  /^(?:Mettre en pause|Reprendre|Supprimer) «\s*[\s\S]+\s*»\s*\?$/u,
  /^Ajouter cette vérification à «\s*[\s\S]+\s*»\s*\?$/u,
  /^Ouvrir un navigateur supervisé sur [\s\S]+\s*\?$/u,
  /^L’étape manuelle est-elle terminée\s*\?$/u,
  /^Réexaminer les tâches (?:en attente(?: (?:d’un rapport|de \d+ rapports))?|de [\s\S]+)\s*\?$/u,
  /^\d+ éléments? (?:d’un rapport|de \d+ rapports) reste(?:nt)? à vérifier$/u,
  /^Examiner la réponse d(?:e «\s*[\s\S]+\s*»|’un espace)$/u,
  /^Vérifier votre réponse à «\s*[\s\S]+\s*»$/u,
  /^Relancer «\s*[\s\S]+\s*» ou le mettre en pause\s*\?$/u,
  /^La vérification semble satisfaite\. Marquer «\s*[\s\S]+\s*» comme atteinte\s*\?$/u,
  /^Choisir un modèle (?:d’examen|de worker)(?: pour [\s\S]+)?$/u,
  /^(?:Inspecter l’examen du worker retardé|Vérifier l’examen du worker|Examiner les modifications de [\s\S]+)$/u,
  /^(?:Les tours de l’orchestrateur|Vérifier l’orchestrateur|Les mises à jour de l’orchestrateur|Limite quotidienne de réveils)/u,
  /^(?:Relancer (?:«\s*[\s\S]+\s*»|le worker)\s*\?|«\s*[\s\S]+\s*» a échoué|L’exécution du worker a échoué)$/u,
];

const STORED_EN_SYSTEM_ASKS: readonly RegExp[] = [
  /^Save this Space preference\?$/u,
  /^Protect branch “[\s\S]+” in this Space\?$/u,
  /^Require approval before Echo (?:starts or steers workers|merges pull requests)\?$/u,
  /^(?:Pause|Resume|Delete) “[\s\S]+”\?$/u,
  /^Add this check to “[\s\S]+”\?$/u,
  /^Open a supervised browser on [\s\S]+\?$/u,
  /^Is the manual step complete\?$/u,
  /^Review unfinished (?:work(?: from (?:one report|\d+ reports|[\s\S]+))?|worker reports)\?$/u,
  /^\d+ items? from \d+ reports? still needs? review$/u,
  /^Review the response from [\s\S]+$/u,
  /^Check your answer to “[\s\S]+”$/u,
  /^Retry “[\s\S]+” or pause it\?$/u,
  /^Check looks satisfied\. Mark "[\s\S]+" as met\?$/u,
  /^Choose a (?:review|worker) model(?: for [\s\S]+)?$/u,
  /^(?:Inspect the delayed worker review|Check the worker review|Review changes from [\s\S]+)$/u,
  /^(?:Orchestrator turns keep failing|Check the Orchestrator|Orchestrator updates are not being delivered|Daily (?:Root )?wake limit reached)/u,
  /^(?:Retry (?:“[\s\S]+”|the worker)\?|“[\s\S]+” failed|Worker run failed)$/u,
];

/** Identify whether an engine-generated Action was stored using a recognized French or English system template.
 * Returns null for native provider requests and ordinary orchestrator-authored Actions. */
export function storedSystemActionLocale(action: Action): ActionLocale | null {
  if (action.source === "t3_request" || action.source === "t3_workflow") return null;
  if (action.source !== "engine") return null;
  if (isProjectPicker(action)) {
    const subject = projectPickerSubject(action.ask);
    if (subject !== null) return action.ask === projectPickerAsk(subject, "fr") ? "fr" : "en";
  }
  if (
    isTargetGuidance(action) &&
    action.sourceRef &&
    Object.hasOwn(targetProblems, action.sourceRef)
  ) {
    const problem = action.sourceRef as TargetProblem;
    if (action.ask === frenchProblems[problem][0]) return "fr";
    if (action.ask === targetProblems[problem][0]) return "en";
  }
  if (STORED_FR_SYSTEM_ASKS.some((pattern) => pattern.test(action.ask))) return "fr";
  if (STORED_EN_SYSTEM_ASKS.some((pattern) => pattern.test(action.ask))) return "en";
  return null;
}

/** Extract the user- or conversation-authored text from an Action without letting Echo's own
 * English/French system wrappers skew language detection. */
export function extractActionConversationTexts(action: Action): string[] {
  const texts: string[] = [];

  // Native provider requests carry provider text directly.
  if (action.source === "t3_request" || action.source === "t3_workflow") {
    if (action.ask) texts.push(action.ask);
    if (action.summary) texts.push(action.summary);
    for (const step of action.steps) {
      if (step.kind !== "secret" && step.kind !== "native") {
        if (step.question) texts.push(step.question);
        if (step.help) texts.push(step.help);
      }
    }
    return texts;
  }

  if (action.proposal) {
    switch (action.proposal.kind) {
      case "preference":
        texts.push(action.proposal.text);
        return texts;
      case "protect_branch":
      case "ask_before_steering":
      case "ask_before_merging": {
        const stripped = stripKnownPrefix(action.summary, [
          `${POLICY_CHANGE_PREFIX.en}\n\n`,
          `${POLICY_CHANGE_PREFIX.fr}\n\n`,
        ]);
        if (stripped) texts.push(stripped);
        return texts;
      }
      case "goal": {
        const goalTitle = extractGoalProposalTitle(action.ask, action.proposal.operation);
        if (goalTitle) texts.push(goalTitle);
        const stripped = stripKnownPrefix(action.summary, [
          `${GOAL_DELETE_PREFIX.en}\n\n`,
          `${GOAL_DELETE_PREFIX.fr}\n\n`,
        ]);
        if (stripped) texts.push(stripped);
        return texts;
      }
      case "check": {
        const goalTitle = extractCheckProposalGoalTitle(action.ask);
        if (goalTitle) texts.push(goalTitle);
        const paragraphs = action.summary.split(/\n\n/u);
        // The last paragraph is Echo's verifier note when present.
        const body = paragraphs.length > 1 ? paragraphs.slice(0, -1) : paragraphs;
        texts.push(...body.filter(Boolean));
        return texts;
      }
    }
  }

  if (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance) {
    const task = stripAssistanceFooter(action.summary).trim();
    if (task) texts.push(task);
    return texts;
  }

  if (action.source === "engine" && action.dedupeKey.startsWith("handoff:")) {
    if (action.summary.trim()) texts.push(action.summary.trim());
    return texts;
  }

  if (isWorkerRecovery(action)) {
    // Recovery actions themselves contain only generic system text; callers supply RecoveryPage texts.
    return texts;
  }

  if (isRouteRecovery(action)) {
    const split = action.summary.indexOf("\n\n");
    if (split !== -1) texts.push(action.summary.slice(split + 2));
    return texts;
  }

  if (action.source === "engine" && action.dedupeKey.startsWith("delivery:")) {
    const originalAsk = extractDeliveryOriginalAsk(action.ask);
    if (originalAsk) texts.push(originalAsk);
    return texts;
  }

  if (action.source === "engine" && action.dedupeKey.startsWith("stalled_goal:")) {
    const goalTitle = extractStalledGoalTitle(action.ask);
    if (goalTitle) texts.push(goalTitle);
    return texts;
  }

  if (action.source === "engine" && action.dedupeKey.startsWith("verifier_ready:")) {
    const checkText = extractVerifierReadyCheckText(action.ask);
    if (checkText) texts.push(checkText);
    return texts;
  }

  if (isProjectPicker(action) || isTargetGuidance(action)) {
    return texts;
  }

  // Remaining recognized engine system templates carry only Echo-generated framing
  // (e.g., failed runs, model notices, wake delivery, daily budget, review attention).
  // Do not let Echo's own default framing spoof a confirmed conversation language.
  if (storedSystemActionLocale(action) !== null) {
    return texts;
  }

  // Ordinary orchestrator-authored or other Actions.
  if (action.ask) texts.push(action.ask);
  if (action.summary) texts.push(action.summary);
  for (const step of action.steps) {
    if (step.kind !== "secret" && step.kind !== "native") {
      if (step.question) texts.push(step.question);
      if (step.help) texts.push(step.help);
    }
  }
  return texts;
}

function stripKnownPrefix(text: string, prefixes: readonly string[]): string {
  for (const prefix of prefixes) {
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  return text.trim();
}

function unwrapAnchoredTemplate(ask: string, patterns: readonly RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(ask);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractGoalProposalTitle(
  ask: string,
  operation: "pause" | "resume" | "delete",
): string | null {
  const byOp: Record<"pause" | "resume" | "delete", readonly RegExp[]> = {
    pause: [
      /^Pause “([\s\S]+)”\?$/u,
      /^Mettre en pause «[\u00a0 ]([\s\S]+)[\u00a0 ]»[\u00a0 ]?\?$/u,
      /^Mettre en pause «([\s\S]+)»[\u00a0 ]?\?$/u,
    ],
    resume: [
      /^Resume “([\s\S]+)”\?$/u,
      /^Reprendre «[\u00a0 ]([\s\S]+)[\u00a0 ]»[\u00a0 ]?\?$/u,
      /^Reprendre «([\s\S]+)»[\u00a0 ]?\?$/u,
    ],
    delete: [
      /^Delete “([\s\S]+)”\?$/u,
      /^Supprimer «[\u00a0 ]([\s\S]+)[\u00a0 ]»[\u00a0 ]?\?$/u,
      /^Supprimer «([\s\S]+)»[\u00a0 ]?\?$/u,
    ],
  };
  return unwrapAnchoredTemplate(ask, byOp[operation]);
}

function extractCheckProposalGoalTitle(ask: string): string | null {
  return unwrapAnchoredTemplate(ask, [
    /^Add this check to “([\s\S]+)”\?$/u,
    /^Ajouter cette vérification à «[\u00a0 ]([\s\S]+)[\u00a0 ]»[\u00a0 ]?\?$/u,
    /^Ajouter cette vérification à «([\s\S]+)»[\u00a0 ]?\?$/u,
  ]);
}

function extractDeliveryOriginalAsk(ask: string): string | null {
  return unwrapAnchoredTemplate(ask, [
    /^Check your answer to “([\s\S]+)”$/u,
    /^Vérifier votre réponse à «[\u00a0 ]([\s\S]+)[\u00a0 ]»$/u,
    /^Vérifier votre réponse à «([\s\S]+)»$/u,
  ]);
}

function extractStalledGoalTitle(ask: string): string | null {
  return unwrapAnchoredTemplate(ask, [
    /^Retry “([\s\S]+)” or pause it\?$/u,
    /^Relancer «[\u00a0 ]([\s\S]+)[\u00a0 ]» ou le mettre en pause[\u00a0 ]?\?$/u,
    /^Relancer «([\s\S]+)» ou le mettre en pause[\u00a0 ]?\?$/u,
  ]);
}

function extractVerifierReadyCheckText(ask: string): string | null {
  return unwrapAnchoredTemplate(ask, [
    /^Check looks satisfied\. Mark "([\s\S]+)" as met\?$/u,
    /^La vérification semble satisfaite\. Marquer «[\u00a0 ]([\s\S]+)[\u00a0 ]» comme atteinte[\u00a0 ]?\?$/u,
    /^La vérification semble satisfaite\. Marquer «([\s\S]+)» comme atteinte[\u00a0 ]?\?$/u,
  ]);
}

function extractFailedWorkerTitle(
  ask: string,
): { readonly kind: "retry" | "failed"; readonly title: string } | null {
  const retry = unwrapAnchoredTemplate(ask, [
    /^Retry “([\s\S]+)”\?$/u,
    /^Relancer «[\u00a0 ]([\s\S]+)[\u00a0 ]»[\u00a0 ]?\?$/u,
    /^Relancer «([\s\S]+)»[\u00a0 ]?\?$/u,
  ]);
  if (retry) return { kind: "retry", title: retry };
  const failed = unwrapAnchoredTemplate(ask, [
    /^“([\s\S]+)” failed$/u,
    /^«[\u00a0 ]([\s\S]+)[\u00a0 ]» a échoué$/u,
    /^«([\s\S]+)» a échoué$/u,
  ]);
  if (failed) return { kind: "failed", title: failed };
  return null;
}

/** Return the locale explicitly pinned when a resolved Action was saved, if any. */
export function pinnedResolutionLocale(action: Action | null | undefined): ActionLocale | null {
  if (action?.status !== "resolved") return null;
  return normalizeActionLocale(action.resolution?.locale);
}

/** Determine the confirmed conversation locale for an Action from:
 * 1. Pinned resolution locale saved when the user answered
 * 2. Stored French system template (the server only emits French when conversation locale was confirmed "fr")
 * 3. Direct user/conversation-authored text inside the Action + optional extra texts (e.g. RecoveryPage reports)
 * Returns null if no conversation language is confirmed. */
export function detectActionConversationLocale(
  action: Action | null | undefined,
  extraTexts: ReadonlyArray<string | null | undefined> = [],
): ActionLocale | null {
  if (!action) return detectConversationLocale(extraTexts);
  if (isIssueDraftAction(action))
    return pinnedResolutionLocale(action) ?? action.conversationLocale ?? null;
  const pinned = pinnedResolutionLocale(action);
  if (pinned) return pinned;
  const stored = storedSystemActionLocale(action);
  if (stored === "fr") return "fr";
  // The message can be written for a worker in another language. Follow the
  // server-generated approval controls instead of scoring the quoted prompt.
  if (
    isOperationApproval(action) &&
    (action.effect?.kind === "send_message" ||
      action.effect?.kind === "settle_thread" ||
      action.effect?.kind === "launch_thread")
  ) {
    const dismiss = action.options.find((item) => item.id === "dismiss")?.label;
    if (dismiss === "Pas maintenant") return "fr";
    if (dismiss === "Not now") return "en";
  }
  if (isProjectPicker(action)) {
    const subject = projectPickerSubject(action.ask);
    if (subject !== null) return detectConversationLocale([subject, action.summary]);
  }
  if (isProjectPicker(action) || isTargetGuidance(action)) {
    return detectConversationLocale([action.ask, action.summary]) === "fr" ? "fr" : null;
  }
  const primary = extractActionConversationTexts(action);
  const combined = extraTexts.length ? [...primary, ...extraTexts] : primary;
  return detectConversationLocale(combined);
}

/** Extract report (and optional item) counts embedded in a stored worker-recovery ask if present. */
export function extractWorkerRecoveryCounts(
  ask: string,
): { readonly reportCount: number; readonly itemCount?: number } | null {
  const enItems = /^(\d+) items? from (\d+) reports? still needs? review$/u.exec(ask);
  if (enItems?.[1] && enItems[2]) {
    return { itemCount: Number(enItems[1]), reportCount: Number(enItems[2]) };
  }
  const frItemsSingle = /^(\d+) éléments? d’un rapport reste(?:nt)? à vérifier$/u.exec(ask);
  if (frItemsSingle?.[1]) {
    return { itemCount: Number(frItemsSingle[1]), reportCount: 1 };
  }
  const frItemsPlural = /^(\d+) éléments? de (\d+) rapports reste(?:nt)? à vérifier$/u.exec(ask);
  if (frItemsPlural?.[1] && frItemsPlural[2]) {
    return { itemCount: Number(frItemsPlural[1]), reportCount: Number(frItemsPlural[2]) };
  }
  if (
    /^Review unfinished work from one report\?$/u.test(ask) ||
    /^Réexaminer les tâches en attente d’un rapport\s*\?$/u.test(ask)
  ) {
    return { reportCount: 1 };
  }
  const en = /^Review unfinished work from (\d+) reports\?$/u.exec(ask);
  if (en?.[1]) return { reportCount: Number(en[1]) };
  const fr = /^Réexaminer les tâches en attente de (\d+) rapports\s*\?$/u.exec(ask);
  if (fr?.[1]) return { reportCount: Number(fr[1]) };
  return null;
}

/** Extract the report count embedded in a stored worker-recovery ask if present. */
export function extractWorkerRecoveryCount(ask: string): number | null {
  return extractWorkerRecoveryCounts(ask)?.reportCount ?? null;
}

const KNOWN_SYSTEM_OPTION_LABELS: Readonly<
  Record<string, Readonly<{ en: readonly string[]; fr: readonly string[] }>>
> = {
  "launch-picker:cancel": {
    en: ["Cancel launch"],
    fr: ["Annuler le lancement"],
  },
  "launch-guide:dismiss": {
    en: ["Close without retrying"],
    fr: ["Fermer sans réessayer"],
  },
  // Proposals
  "proposal:preference:approve": {
    en: ["Save preference"],
    fr: ["Enregistrer la préférence"],
  },
  "proposal:restriction:approve": {
    en: ["Apply restriction"],
    fr: ["Appliquer la restriction"],
  },
  "proposal:check:approve": {
    en: ["Add check"],
    fr: ["Ajouter la vérification"],
  },
  "proposal:goal:pause:approve": {
    en: ["Pause Goal"],
    fr: ["Mettre l’objectif en pause"],
  },
  "proposal:goal:resume:approve": {
    en: ["Resume Goal"],
    fr: ["Reprendre l’objectif"],
  },
  "proposal:goal:delete:approve": {
    en: ["Delete Goal"],
    fr: ["Supprimer l’objectif"],
  },
  "proposal:decline": {
    en: ["Decline"],
    fr: ["Refuser"],
  },
  // Supervised assistance
  "assistance:approve": {
    en: ["Start supervised assistance"],
    fr: ["Démarrer l’assistance supervisée"],
  },
  "assistance:manual": {
    en: ["I’ll do it myself", "I'll do it myself"],
    fr: ["Je m’en charge moi-même"],
  },
  "assistance:decline": {
    en: ["Decline"],
    fr: ["Refuser"],
  },
  // Manual handoff
  "handoff:ready": {
    en: ["Done, continue"],
    fr: ["Terminé, continuer"],
  },
  "handoff:blocked": {
    en: ["I need help"],
    fr: ["J’ai besoin d’aide"],
  },
  // Worker recovery
  "worker-recovery:retry": {
    en: ["Return for review"],
    fr: ["Demander un nouvel examen"],
  },
  "worker-recovery:dismiss": {
    en: ["Close without another review"],
    fr: ["Clore sans nouvel examen"],
  },
  // Route recovery
  "route-recovery:retry": {
    en: ["Request a review"],
    fr: ["Demander un nouvel examen"],
  },
  "route-recovery:dismiss": {
    en: ["Close without another review", "Leave it here"],
    fr: ["Clore sans nouvel examen"],
  },
  // Delivery attention
  "delivery:inspect_delivery": {
    en: ["Ask the Orchestrator to check the outcome"],
    fr: ["Demander à l’orchestrateur de vérifier le résultat"],
  },
  "delivery:dismiss": {
    en: ["I’ll check it myself", "I'll check it myself"],
    fr: ["Je vais vérifier moi-même"],
  },
  // Stalled goal
  "stalled_goal:retry": {
    en: ["Plan and start the next step"],
    fr: ["Planifier et démarrer l’étape suivante"],
  },
  "stalled_goal:pause": {
    en: ["Pause Goal"],
    fr: ["Mettre l’objectif en pause"],
  },
  // Verifier ready
  "verifier_ready:mark_met": {
    en: ["Mark as met"],
    fr: ["Marquer comme atteinte"],
  },
  "verifier_ready:keep_open": {
    en: ["Keep open for now"],
    fr: ["Laisser ouverte pour l’instant"],
  },
  // Failed worker
  "failed:investigate": {
    en: ["Have Echo investigate"],
    fr: ["Demander à Echo d’analyser"],
  },
  "failed:retry": {
    en: ["Retry last step"],
    fr: ["Relancer la dernière étape"],
  },
  "failed:dismiss": {
    en: ["I'll inspect it in T3 Code", "I’ll inspect it in T3 Code"],
    fr: ["Je vais vérifier dans T3 Code"],
  },
  // Worker model
  "worker-model:configured": {
    en: ["I’ve updated the model", "I've updated the model"],
    fr: ["J’ai mis à jour le modèle"],
  },
  "worker-model:skip": {
    en: ["Continue without this worker"],
    fr: ["Continuer sans ce worker"],
  },
};

function optionTemplateKey(action: Action, optionId: string): string | null {
  if (action.source !== "engine") return null;
  if (isProjectPicker(action)) return optionId === "cancel" ? "launch-picker:cancel" : null;
  if (isTargetGuidance(action)) return optionId === "dismiss" ? "launch-guide:dismiss" : null;
  if (action.proposal) {
    if (optionId === "decline") return "proposal:decline";
    if (optionId === "approve") {
      if (action.proposal.kind === "preference") return "proposal:preference:approve";
      if (action.proposal.kind === "check") return "proposal:check:approve";
      if (action.proposal.kind === "goal")
        return `proposal:goal:${action.proposal.operation}:approve`;
      return "proposal:restriction:approve";
    }
    return null;
  }
  if (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance) {
    if (optionId === "approve" || optionId === "manual" || optionId === "decline") {
      return `assistance:${optionId}`;
    }
    return null;
  }
  if (action.dedupeKey.startsWith("handoff:")) return `handoff:${optionId}`;
  if (isWorkerRecovery(action)) return `worker-recovery:${optionId}`;
  if (isRouteRecovery(action)) return `route-recovery:${optionId}`;
  if (action.dedupeKey.startsWith("delivery:")) return `delivery:${optionId}`;
  if (action.dedupeKey.startsWith("stalled_goal:")) return `stalled_goal:${optionId}`;
  if (action.dedupeKey.startsWith("verifier_ready:")) return `verifier_ready:${optionId}`;
  if (action.dedupeKey.startsWith("failed:")) return `failed:${optionId}`;
  if (action.sourceRef === "worker-model" || action.sourceRef === "review-model") {
    return `worker-model:${optionId}`;
  }
  return null;
}

/** Localize a recognized Echo system-template option label without ever rewriting
 * provider wording, custom labels, or immutable option IDs. */
export function localizeSystemOptionLabel(
  action: Action,
  option: Pick<ActionOption, "id" | "label">,
  locale: ActionLocale,
  options?: { readonly confirmedConversationLocale?: ActionLocale | null | undefined },
): string {
  if (action.source !== "engine") return option.label;
  const pinned = pinnedResolutionLocale(action);
  const effectiveLocale = pinned ?? locale;
  const closed =
    action.status === "resolved" || action.status === "dismissed" || action.status === "expired";
  // Preserve historical choice wording on closed Actions:
  // - If a resolution locale was pinned at answer time, render in that pinned locale.
  // - Otherwise, preserve stored wording verbatim for legacy closed Actions (unless a legacy
  //   English worker recovery has a confirmed conversation locale from its hydrated reports)
  //   so switching app language never re-translates an old answer.
  if (closed && !pinned) {
    const stored = storedSystemActionLocale(action);
    if (stored === "fr" || !isWorkerRecovery(action) || !options?.confirmedConversationLocale) {
      return option.label;
    }
  }
  const key = optionTemplateKey(action, option.id);
  if (!key) return option.label;
  const entry = KNOWN_SYSTEM_OPTION_LABELS[key];
  if (!entry) return option.label;
  const isKnownTemplateLabel = entry.en.includes(option.label) || entry.fr.includes(option.label);
  if (!isKnownTemplateLabel) return option.label;
  return entry[effectiveLocale][0] ?? option.label;
}

export interface PresentedActionCopy {
  readonly ask: string;
  readonly summary: string;
  readonly optionLabel: (option: Pick<ActionOption, "id" | "label">) => string;
}

/** Pure, non-mutating display projection for Echo system-generated Action text.
 * Leaves native provider requests, authored orchestrator questions, evidence, IDs,
 * and historical choices intact while keeping system templates consistent with the
 * resolved decision locale. */
export function presentSystemActionCopy(
  action: Action,
  locale: ActionLocale,
  options?: { readonly confirmedConversationLocale?: ActionLocale | null | undefined },
): PresentedActionCopy {
  const pinned = pinnedResolutionLocale(action);
  const effectiveLocale = pinned ?? locale;
  if (
    isIssueDraftAction(action) &&
    (pinned || action.status === "open" || action.status === "snoozed")
  ) {
    const repo = parsePublicGitHubRepository(action.sourceRef!);
    if (repo) {
      const copy = issueDraftActionCopy(
        repo,
        effectiveLocale,
        action.evidence.filter((b) => b.kind === "excerpt").length,
      );
      return {
        ask: copy.ask,
        summary: copy.summary,
        optionLabel: (option) =>
          copy.options.find((o) => o.id === option.id)?.label ?? option.label,
      };
    }
  }
  const optionLabel = (option: Pick<ActionOption, "id" | "label">) =>
    localizeSystemOptionLabel(action, option, effectiveLocale, options);

  if (action.source !== "engine") {
    return { ask: action.ask, summary: action.summary, optionLabel };
  }

  const stored = storedSystemActionLocale(action);
  const closed =
    action.status === "resolved" || action.status === "dismissed" || action.status === "expired";
  if (stored === effectiveLocale) {
    return { ask: action.ask, summary: action.summary, optionLabel };
  }
  if (
    closed &&
    !pinned &&
    (stored === "fr" || !isWorkerRecovery(action) || !options?.confirmedConversationLocale)
  ) {
    return { ask: action.ask, summary: action.summary, optionLabel };
  }
  if (stored === null) {
    return { ask: action.ask, summary: action.summary, optionLabel };
  }

  if (isProjectPicker(action)) {
    const subject = projectPickerSubject(action.ask);
    if (subject !== null)
      return {
        ask: projectPickerAsk(subject, effectiveLocale),
        summary: action.summary,
        optionLabel,
      };
  }
  if (
    isTargetGuidance(action) &&
    action.sourceRef &&
    Object.hasOwn(targetProblems, action.sourceRef)
  ) {
    const problem = action.sourceRef as TargetProblem;
    const copy = launchGuidanceCopy(problem, effectiveLocale);
    const original = launchGuidanceCopy(problem, stored);
    if (launchCheckOperation(action)) {
      // Only localize exact generated copy. Preserve any custom instructions.
      for (const diagnostic of [undefined, ...InspectionDiagnostic.literals]) {
        if (action.summary === launchCheckSummary(problem, stored, diagnostic))
          return {
            ask: copy.ask,
            summary: launchCheckSummary(problem, effectiveLocale, diagnostic),
            optionLabel,
          };
      }
    }
    return {
      ask: copy.ask,
      summary: action.summary === original.summary ? copy.summary : action.summary,
      optionLabel,
    };
  }

  if (action.proposal) {
    switch (action.proposal.kind) {
      case "preference": {
        const copy = ruleProposalCopy(action.proposal, action.proposal.text, effectiveLocale);
        return { ask: copy.ask, summary: copy.summary, optionLabel };
      }
      case "protect_branch":
      case "ask_before_steering":
      case "ask_before_merging": {
        const reason = stripKnownPrefix(action.summary, [
          `${POLICY_CHANGE_PREFIX.en}\n\n`,
          `${POLICY_CHANGE_PREFIX.fr}\n\n`,
        ]);
        const copy = ruleProposalCopy(action.proposal, reason, effectiveLocale);
        return { ask: copy.ask, summary: copy.summary, optionLabel };
      }
      case "goal": {
        const goalTitle = extractGoalProposalTitle(action.ask, action.proposal.operation);
        if (goalTitle) {
          const reason = stripKnownPrefix(action.summary, [
            `${GOAL_DELETE_PREFIX.en}\n\n`,
            `${GOAL_DELETE_PREFIX.fr}\n\n`,
          ]);
          const copy = goalChangeProposalCopy(
            goalTitle,
            action.proposal.operation,
            reason,
            effectiveLocale,
          );
          return { ask: copy.ask, summary: copy.summary, optionLabel };
        }
        break;
      }
      case "check": {
        const goalTitle = extractCheckProposalGoalTitle(action.ask);
        if (goalTitle) {
          const ask =
            effectiveLocale === "fr"
              ? `Ajouter cette vérification à ${quoteForLocale(goalTitle, "fr")}\u00a0?`
              : `Add this check to ${quoteForLocale(goalTitle, "en")}?`;
          const summary = localizeCheckProposalSummary(action.summary, effectiveLocale);
          return { ask, summary, optionLabel };
        }
        break;
      }
    }
  }

  if (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance) {
    const machineMatch =
      /^Open a supervised browser on ([\s\S]+)\?$/u.exec(action.ask) ??
      /^Ouvrir un navigateur supervisé sur ([\s\S]+?)[\u00a0 ]?\?$/u.exec(action.ask);
    if (machineMatch?.[1]) {
      const task = stripAssistanceFooter(action.summary);
      const copy = assistanceProposalCopy(machineMatch[1], task, effectiveLocale);
      return { ask: copy.ask, summary: copy.summary, optionLabel };
    }
  }

  if (isManualSetupAction(action) && action.dedupeKey.startsWith("handoff:")) {
    const copy = manualHandoffCopy(action.summary, effectiveLocale);
    return { ask: copy.ask, summary: copy.summary, optionLabel };
  }

  if (isWorkerRecovery(action)) {
    const counts = extractWorkerRecoveryCounts(action.ask);
    const copy = workerRecoveryFallbackCopy(
      effectiveLocale,
      counts?.reportCount,
      counts?.itemCount,
    );
    // Preserve hydrated subject titles when already localized on the client.
    const isGeneric =
      counts !== null ||
      /^Review unfinished (?:work|worker reports)\?$/u.test(action.ask) ||
      /^Réexaminer les tâches en attente\s*\?$/u.test(action.ask);
    return {
      ask: isGeneric ? copy.ask : action.ask,
      summary: isCorrectionReviewSummary(action.summary)
        ? CORRECTION_REVIEW_SUMMARY[effectiveLocale]
        : copy.summary,
      optionLabel,
    };
  }

  if (isRouteRecovery(action)) {
    const split = action.summary.indexOf("\n\n");
    const outcome = split !== -1 ? action.summary.slice(split + 2) : "";
    const enSpace = /^Review the response from ([\s\S]+)$/u.exec(action.ask)?.[1];
    const frSpace = unwrapAnchoredTemplate(action.ask, [
      /^Examiner la réponse de «[\u00a0 ]([\s\S]+)[\u00a0 ]»$/u,
      /^Examiner la réponse de «([\s\S]+)»$/u,
    ]);
    const spaceName = enSpace && enSpace !== "a Space" ? enSpace : frSpace ? frSpace : null;
    if (split !== -1) {
      const copy = routeRecoveryCopy(spaceName, outcome, effectiveLocale);
      return { ask: copy.ask, summary: copy.summary, optionLabel };
    }
  }

  if (action.dedupeKey.startsWith("stalled_goal:")) {
    const goalTitle = extractStalledGoalTitle(action.ask);
    if (goalTitle) {
      const failed =
        action.summary.includes("orchestrator run failed") ||
        action.summary.includes("tour de l’orchestrateur a échoué");
      const copy = stalledGoalCopy(goalTitle, failed, effectiveLocale);
      return { ask: copy.ask, summary: copy.summary, optionLabel };
    }
  }

  if (action.dedupeKey.startsWith("delivery:")) {
    const originalAsk = extractDeliveryOriginalAsk(action.ask);
    if (originalAsk) {
      const ask =
        effectiveLocale === "fr"
          ? `Vérifier votre réponse à ${quoteForLocale(originalAsk, "fr")}`
          : `Check your answer to ${quoteForLocale(originalAsk, "en")}`;
      return { ask, summary: action.summary, optionLabel };
    }
  }

  if (action.dedupeKey.startsWith("verifier_ready:")) {
    const checkText = extractVerifierReadyCheckText(action.ask);
    if (checkText) {
      return {
        ask: verifierReadyAsk(checkText, effectiveLocale),
        summary: action.summary,
        optionLabel,
      };
    }
  }

  if (action.dedupeKey.startsWith("failed:")) {
    if (action.ask === "Retry the worker?" || action.ask === "Relancer le worker\u00a0?") {
      return {
        ask: effectiveLocale === "fr" ? "Relancer le worker\u00a0?" : "Retry the worker?",
        summary: action.summary,
        optionLabel,
      };
    }
    if (action.ask === "Worker run failed" || action.ask === "L’exécution du worker a échoué") {
      return {
        ask: effectiveLocale === "fr" ? "L’exécution du worker a échoué" : "Worker run failed",
        summary: action.summary,
        optionLabel,
      };
    }
    const extracted = extractFailedWorkerTitle(action.ask);
    if (extracted?.kind === "retry") {
      return {
        ask:
          effectiveLocale === "fr"
            ? `Relancer ${quoteForLocale(extracted.title, "fr")}\u00a0?`
            : `Retry ${quoteForLocale(extracted.title, "en")}?`,
        summary: action.summary,
        optionLabel,
      };
    }
    if (extracted?.kind === "failed") {
      return {
        ask:
          effectiveLocale === "fr"
            ? `${quoteForLocale(extracted.title, "fr")} a échoué`
            : `${quoteForLocale(extracted.title, "en")} failed`,
        summary: action.summary,
        optionLabel,
      };
    }
  }

  return { ask: action.ask, summary: action.summary, optionLabel };
}

function localizeCheckProposalSummary(summary: string, locale: ActionLocale): string {
  const replacements: ReadonlyArray<readonly [string, string]> = [
    [
      "The command needs separate approval before it can run.",
      "La commande nécessite une approbation distincte avant de pouvoir s’exécuter.",
    ],
    ["You decide when this check is met.", "Vous décidez quand cette vérification est satisfaite."],
  ];
  for (const [en, fr] of replacements) {
    if (locale === "fr" && summary.endsWith(en)) {
      return summary.slice(0, -en.length) + fr;
    }
    if (locale === "en" && summary.endsWith(fr)) {
      return summary.slice(0, -fr.length) + en;
    }
  }
  if (locale === "fr") {
    return summary.replace(/Verified by Echo using ([^.\n]+)\.$/u, "Vérifiée par Echo via $1.");
  }
  return summary.replace(/Vérifiée par Echo via ([^.\n]+)\.$/u, "Verified by Echo using $1.");
}

/** Localized confirm step labels for saved history display.
 * Preserves provider choice labels and opaque values verbatim. */
export function formatStepAnswerValueForLocale(
  step: ActionStep,
  raw: string,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  const trimmed = raw.trim();
  if (step.kind === "confirm") {
    if (locale === "fr") {
      return trimmed === "yes" ? "Confirmé" : trimmed === "no" ? "Refusé" : trimmed;
    }
    return trimmed === "yes" ? "Confirmed" : trimmed === "no" ? "Declined" : trimmed;
  }
  if (step.kind === "choice") {
    return step.choices?.find((choice) => choice.value === raw)?.label ?? trimmed;
  }
  return trimmed;
}
