import * as Schema from "effect/Schema";
import type { Action, ActionOption } from "./action.ts";
import type { ActionLocale } from "./actionLocale.ts";
import type {
  ChecksEvidenceBlock,
  EvidenceBlock,
  ExcerptEvidenceBlock,
  NoteEvidenceBlock,
} from "./evidence.ts";
import type { IsoDateTime } from "./ids.ts";
import { TrimmedNonEmptyString } from "./ids.ts";
import { redactCredentials } from "./redaction.ts";

export const ISSUE_DRAFT_DEDUPE_PREFIX = "issue-draft:";
export const ISSUE_DRAFT_TITLE_MAX_CHARS = 200;
export const ISSUE_DRAFT_BODY_MAX_CHARS = 8_000;
export const ISSUE_DRAFT_DUPLICATE_TITLE_MAX_CHARS = 200;
export const ISSUE_DRAFT_MAX_DUPLICATES = 10;
export const ISSUE_DRAFT_VERIFY_TIMEOUT_MS = 5_000;
export const ISSUE_DRAFT_VERIFY_MAX_BYTES = 64 * 1024;

export const ISSUE_DRAFT_OPTION_CONFIRM = "confirm_published" as const;
export const ISSUE_DRAFT_OPTION_DISMISS = "dismiss" as const;

export const ISSUE_DRAFT_SOURCE_ISSUES = "issue_draft_issues" as const;
export const ISSUE_DRAFT_SOURCE_NEW = "issue_draft_new" as const;
export const ISSUE_DRAFT_SOURCE_DUPLICATE = "issue_draft_duplicate" as const;
export const ISSUE_DRAFT_SOURCE_VERIFIED = "issue_draft_verified" as const;
export const ISSUE_DRAFT_SOURCE_UNVERIFIED = "issue_draft_unverified" as const;

const CANONICAL_GITHUB_REPO_RE =
  /^github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})$/;
const ISSUE_NUMBER_RE = /^[1-9]\d{0,9}$/;

const HTTP_URL_RE = /\bhttps?:\/\/[^\s"'`<>]+/giu;
const PRIVATE_HOST_RE = /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/u;
const PRIVATE_IPV4_RE =
  /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/u;
const LOCAL_PATH_ROOT =
  /(?:[A-Za-z]:[\\/]|\\\\[A-Za-z0-9_.-]+\\|file:\/\/|~\/|\/(?:Users|home|var\/folders|private\/var|tmp|mnt\/[a-z])\/)/;
const QUOTED_LOCAL_PATH_RE = new RegExp(
  String.raw`(["'\x60])${LOCAL_PATH_ROOT.source}.*?\1`,
  "giu",
);
const LOCAL_PATH_RE = new RegExp(
  String.raw`(?:^|(?<=[\s("'\x60,:=[<]))${LOCAL_PATH_ROOT.source}[^\s"'\x60<>)\]]*`,
  "giu",
);
const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;
const SINGLELINE_CONTROL_RE = /[\u0000-\u001F\u007F]/gu;

export interface PublicGitHubRepository {
  readonly canonical: string;
  readonly owner: string;
  readonly repo: string;
  readonly issuesUrl: string;
  readonly newIssueUrl: string;
}

export interface PublicGitHubIssueLink {
  readonly url: string;
  readonly number: number;
  readonly owner: string;
  readonly repo: string;
}

export interface IssueDraftDuplicate {
  readonly url: string;
  readonly number: number;
  readonly title?: string;
}

export type IssueVerificationReason =
  | "rate_limited"
  | "network_unavailable"
  | "timeout"
  | "upstream_error"
  | "unexpected_response";

export interface IssuePublicationReceipt {
  readonly repository: string;
  readonly status: "confirmed" | "dismissed";
  readonly url?: string;
  readonly issueNumber?: number;
  readonly verification?: "verified" | "unverified";
  readonly state?: "open" | "closed" | "unknown";
  readonly reason?: IssueVerificationReason;
  readonly detail?: string;
}

export interface IssueDraftDetails {
  readonly repository: PublicGitHubRepository;
  readonly title: string;
  readonly body: string;
  readonly redacted: boolean;
  readonly possibleDuplicates: ReadonlyArray<IssueDraftDuplicate>;
  readonly publication: IssuePublicationReceipt | null;
}

export const PrepareIssueDuplicateInput = Schema.Struct({
  url: TrimmedNonEmptyString,
  title: Schema.optionalKey(Schema.String),
});

export const PrepareIssueInput = Schema.Struct({
  repository: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
  possibleDuplicates: Schema.optionalKey(Schema.Array(PrepareIssueDuplicateInput)),
  idempotencyKey: Schema.optionalKey(TrimmedNonEmptyString),
});

/**
 * Parses a strict canonical public GitHub repository identifier (`github.com/<owner>/<repo>`).
 * Rejects schemes, credentials, ports, queries, fragments, `.git` suffixes, traversal, and other hosts.
 */
export function parsePublicGitHubRepository(raw: string): PublicGitHubRepository | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed !== raw || !trimmed || redactCredentials(trimmed) !== trimmed) return null;
  const match = CANONICAL_GITHUB_REPO_RE.exec(trimmed);
  if (!match) return null;
  const owner = match[1]!;
  const repo = match[2]!;
  if (owner.includes("--")) return null;
  if (repo === "." || repo === ".." || repo.toLowerCase().endsWith(".git")) return null;
  const canonical = `github.com/${owner}/${repo}`;
  return {
    canonical,
    owner,
    repo,
    issuesUrl: `https://github.com/${owner}/${repo}/issues`,
    newIssueUrl: `https://github.com/${owner}/${repo}/issues/new`,
  };
}

/**
 * Parses a strict public GitHub issue URL restricted to `target` (`https://github.com/<owner>/<repo>/issues/<n>`).
 * Rejects other hosts, other repositories, pull requests, query parameters, fragments, ports, and credentials.
 */
export function parsePublicGitHubIssueUrl(
  rawUrl: string,
  target: PublicGitHubRepository,
): PublicGitHubIssueLink | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s\u0000-\u001F\u007F]/u.test(trimmed)) return null;
  if (redactCredentials(trimmed) !== trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    !trimmed.toLowerCase().startsWith("https://github.com/") ||
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }
  if (parsed.pathname.includes("%")) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 4 || parsed.pathname !== `/${segments.join("/")}`) return null;
  const [owner, repo, kind, rawNum] = segments;
  if (
    !owner ||
    !repo ||
    owner.toLowerCase() !== target.owner.toLowerCase() ||
    repo.toLowerCase() !== target.repo.toLowerCase() ||
    kind !== "issues" ||
    !rawNum ||
    !ISSUE_NUMBER_RE.test(rawNum)
  ) {
    return null;
  }
  const number = Number(rawNum);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return {
    url: `https://github.com/${target.owner}/${target.repo}/issues/${number}`,
    number,
    owner: target.owner,
    repo: target.repo,
  };
}

function redactDraftUrl(raw: string): string {
  // Keep closing Markdown delimiters and sentence punctuation outside the URL.
  const candidate = raw.replace(/[).,;!]+$/u, "");
  const replacement = "[redacted-url]" + raw.slice(candidate.length);
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return replacement;
  }
  const host = url.hostname.replace(/\.$/u, "");
  // URL normalizes shortened IPv4 addresses. Hide single-label intranet hosts
  // and all IPv6 literals, including loopback, link-local and mapped addresses.
  return url.username ||
    url.password ||
    !host.includes(".") ||
    PRIVATE_HOST_RE.test(host) ||
    PRIVATE_IPV4_RE.test(host)
    ? replacement
    : raw;
}

/**
 * Redacts credentials, private/local URLs, and local filesystem paths from public issue text,
 * enforces control-character hygiene and maximum length, and reports whether redaction changed text.
 */
export function sanitizePublicIssueText(
  raw: string,
  options: { readonly singleLine?: boolean; readonly maxChars: number },
):
  | { readonly ok: true; readonly text: string; readonly redacted: boolean }
  | { readonly ok: false; readonly reason: "empty" | "too_long" } {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  const normalized = options.singleLine
    ? raw.replace(SINGLELINE_CONTROL_RE, " ").replace(/\s+/gu, " ").trim()
    : raw.replace(/\r\n?/gu, "\n").replace(MULTILINE_CONTROL_RE, "").trim();
  if (!normalized) return { ok: false, reason: "empty" };
  if (normalized.length > options.maxChars) return { ok: false, reason: "too_long" };

  // Redact whole locations before credential masking can split a URL at its userinfo.
  let safe = normalized.replace(HTTP_URL_RE, redactDraftUrl);
  safe = safe.replace(QUOTED_LOCAL_PATH_RE, "$1[redacted-path]$1");
  safe = safe.replace(LOCAL_PATH_RE, "[redacted-path]");
  safe = redactCredentials(safe);
  safe = options.singleLine ? safe.replace(/\s+/gu, " ").trim() : safe.trim();

  if (!safe) return { ok: false, reason: "empty" };
  if (safe.length > options.maxChars) return { ok: false, reason: "too_long" };
  return { ok: true, text: safe, redacted: safe !== normalized };
}

/**
 * Safe engine-owned review Action for explicit human publication of a public GitHub issue draft.
 * Independent of any linked Project or worker, with zero executable effects.
 */
export function isIssueDraftAction(action: Action): boolean {
  return (
    action.source === "engine" &&
    action.kind === "review" &&
    action.spaceId !== null &&
    action.environmentId === null &&
    action.threadId === null &&
    action.effect === null &&
    action.steps.length === 0 &&
    !action.options.some((option) => option.effect) &&
    action.sourceRef !== null &&
    parsePublicGitHubRepository(action.sourceRef) !== null &&
    action.dedupeKey.startsWith(`${ISSUE_DRAFT_DEDUPE_PREFIX}${action.spaceId}:`)
  );
}

export function issueDraftActionCopy(
  repository: PublicGitHubRepository,
  locale: ActionLocale,
  count = 1,
): {
  readonly ask: string;
  readonly summary: string;
  readonly options: ReadonlyArray<ActionOption>;
} {
  if (locale === "fr") {
    return {
      ask:
        count > 1
          ? `Examiner ${count} tickets pour ${repository.canonical}`
          : `Vérifier le brouillon de ticket GitHub pour ${repository.canonical}`,
      summary:
        "Examinez les doublons et le texte public. Choisissez les tickets à publier avec votre compte GitHub ou utilisez le formulaire manuel.",
      options: [
        {
          id: ISSUE_DRAFT_OPTION_CONFIRM,
          label: "Confirmer le ticket publié",
          hint: "Enregistre l’URL publique du ticket pour ce dépôt et lance une vérification anonyme si possible.",
        },
        {
          id: ISSUE_DRAFT_OPTION_DISMISS,
          label: "Ne pas publier",
          hint: "Ferme ce brouillon sans publier de ticket sur GitHub.",
        },
      ],
    };
  }
  return {
    ask:
      count > 1
        ? `Review ${count} GitHub issues for ${repository.canonical}`
        : `Review GitHub issue draft for ${repository.canonical}`,
    summary:
      "Check for duplicates and review the public text. Choose which issues to publish with your GitHub account or use the manual form.",
    options: [
      {
        id: ISSUE_DRAFT_OPTION_CONFIRM,
        label: "Confirm published issue",
        hint: "Records the published public issue URL for this repository and runs an anonymous check if possible.",
      },
      {
        id: ISSUE_DRAFT_OPTION_DISMISS,
        label: "Do not publish",
        hint: "Closes this draft without publishing an issue on GitHub.",
      },
    ],
  };
}

export function issueDraftEvidenceBlocks(input: {
  readonly repository: PublicGitHubRepository;
  readonly title: string;
  readonly body: string;
  readonly redacted: boolean;
  readonly possibleDuplicates: ReadonlyArray<IssueDraftDuplicate>;
  readonly locale: ActionLocale;
  readonly readAt: IsoDateTime;
}): ReadonlyArray<EvidenceBlock> {
  const provenance = { source: "orchestrator" as const, readAt: input.readAt };
  const draftBlock: ExcerptEvidenceBlock = {
    kind: "excerpt",
    title: input.title,
    markdown: input.body,
    provenance,
  };
  const linksBlock: ChecksEvidenceBlock = {
    kind: "checks",
    title: input.repository.canonical,
    rows: [
      {
        status: "ok",
        name: input.locale === "fr" ? "Tickets existants" : "Existing issues",
        detail: input.repository.issuesUrl,
        url: input.repository.issuesUrl,
        source: ISSUE_DRAFT_SOURCE_ISSUES,
      },
      {
        status: "ok",
        name: input.locale === "fr" ? "Nouveau ticket vierge" : "Blank new issue form",
        detail: input.repository.newIssueUrl,
        url: input.repository.newIssueUrl,
        source: ISSUE_DRAFT_SOURCE_NEW,
      },
      ...input.possibleDuplicates.map((duplicate) => ({
        status: "warn" as const,
        name: `#${duplicate.number}`,
        detail: duplicate.title ?? duplicate.url,
        url: duplicate.url,
        source: ISSUE_DRAFT_SOURCE_DUPLICATE,
      })),
    ],
    provenance,
  };
  if (!input.redacted) return [draftBlock, linksBlock];
  const noteBlock: NoteEvidenceBlock = {
    kind: "note",
    tone: "warn",
    title: input.locale === "fr" ? "Contenu sensible masqué" : "Sensitive details redacted",
    body:
      input.locale === "fr"
        ? "Des identifiants, chemins locaux ou URL privées ont été retirés de ce brouillon public."
        : "Credentials, local paths, or private URLs were removed from this public draft.",
    provenance,
  };
  return [draftBlock, linksBlock, noteBlock];
}

export function issueDraftVerificationNote(
  input:
    | {
        readonly verification: "verified";
        readonly url: string;
        readonly state: "open" | "closed" | "unknown";
      }
    | {
        readonly verification: "unverified";
        readonly url: string;
        readonly reason: IssueVerificationReason;
      },
  locale: ActionLocale,
): string {
  if (input.verification === "verified") {
    const stateLabel =
      locale === "fr"
        ? input.state === "open"
          ? "ouvert"
          : input.state === "closed"
            ? "fermé"
            : "état inconnu"
        : input.state;
    return locale === "fr"
      ? `Vérifié par lecture GitHub anonyme (${stateLabel}, existence du ticket uniquement) : ${input.url}`
      : `Verified via anonymous GitHub GET (${stateLabel}, issue existence only): ${input.url}`;
  }
  if (locale === "fr") {
    const reason = {
      rate_limited: "GitHub limite temporairement les requêtes.",
      network_unavailable: "La connexion à GitHub a échoué.",
      timeout: "GitHub n’a pas répondu à temps.",
      upstream_error: "GitHub a renvoyé une erreur.",
      unexpected_response: "La réponse de GitHub est inattendue.",
    }[input.reason];
    return `Lien confirmé par l’utilisateur (${input.url}). Echo n’a pas pu le vérifier. ${reason}`;
  }
  const reason = {
    rate_limited: "GitHub is temporarily limiting requests.",
    network_unavailable: "The connection to GitHub failed.",
    timeout: "GitHub did not respond in time.",
    upstream_error: "GitHub returned an error.",
    unexpected_response: "GitHub returned an unexpected response.",
  }[input.reason];
  return `User confirmed the link (${input.url}). Echo could not verify it. ${reason}`;
}

export function issueDraftVerificationBlock(
  input:
    | {
        readonly verification: "verified";
        readonly link: PublicGitHubIssueLink;
        readonly state: "open" | "closed" | "unknown";
        readonly checkedAt: IsoDateTime;
        readonly locale: ActionLocale;
      }
    | {
        readonly verification: "unverified";
        readonly link: PublicGitHubIssueLink;
        readonly reason: IssueVerificationReason;
        readonly checkedAt: IsoDateTime;
        readonly locale: ActionLocale;
      },
): ChecksEvidenceBlock {
  const detail =
    input.verification === "verified"
      ? issueDraftVerificationNote(
          { verification: "verified", url: input.link.url, state: input.state },
          input.locale,
        )
      : issueDraftVerificationNote(
          { verification: "unverified", url: input.link.url, reason: input.reason },
          input.locale,
        );
  const tag =
    input.verification === "verified"
      ? `${ISSUE_DRAFT_SOURCE_VERIFIED}:${input.state}`
      : `${ISSUE_DRAFT_SOURCE_UNVERIFIED}:${input.reason}`;
  return {
    kind: "checks",
    title: input.locale === "fr" ? "Reçu de publication du ticket" : "Issue publication receipt",
    rows: [
      {
        status: input.verification === "verified" ? "ok" : "warn",
        name: `#${input.link.number}`,
        detail,
        url: input.link.url,
        source: tag,
      },
    ],
    provenance: { source: "orchestrator", readAt: input.checkedAt },
  };
}

export function readIssuePublicationReceipt(action: Action): IssuePublicationReceipt | null {
  if (!isIssueDraftAction(action) || !action.sourceRef) return null;
  const repository = parsePublicGitHubRepository(action.sourceRef);
  if (!repository) return null;
  if (action.status === "dismissed") {
    return { repository: repository.canonical, status: "dismissed" };
  }
  if (action.status !== "resolved") return null;
  if (action.resolution?.optionId === ISSUE_DRAFT_OPTION_DISMISS) {
    return { repository: repository.canonical, status: "dismissed" };
  }
  if (action.resolution?.optionId !== ISSUE_DRAFT_OPTION_CONFIRM) return null;
  const link = action.resolution.note
    ? parsePublicGitHubIssueUrl(action.resolution.note, repository)
    : null;
  if (!link) return null;
  let verification: "verified" | "unverified" = "unverified";
  let state: "open" | "closed" | "unknown" | undefined;
  let reason: IssueVerificationReason | undefined;
  let detail: string | undefined = action.resolution.rationale;
  for (const block of action.evidence) {
    if (block.kind !== "checks") continue;
    for (const row of block.rows) {
      if (row.url !== link.url) continue;
      if (row.status === "ok" && row.source?.startsWith(`${ISSUE_DRAFT_SOURCE_VERIFIED}:`)) {
        verification = "verified";
        reason = undefined;
        const parsedState = row.source.slice(`${ISSUE_DRAFT_SOURCE_VERIFIED}:`.length);
        state =
          parsedState === "open" || parsedState === "closed" || parsedState === "unknown"
            ? parsedState
            : "unknown";
        detail = row.detail;
      } else if (row.source?.startsWith(`${ISSUE_DRAFT_SOURCE_UNVERIFIED}:`)) {
        verification = "unverified";
        state = undefined;
        const parsedReason = row.source.slice(`${ISSUE_DRAFT_SOURCE_UNVERIFIED}:`.length);
        if (
          parsedReason === "rate_limited" ||
          parsedReason === "network_unavailable" ||
          parsedReason === "timeout" ||
          parsedReason === "upstream_error" ||
          parsedReason === "unexpected_response"
        ) {
          reason = parsedReason;
        }
        detail = row.detail;
      }
    }
  }
  return {
    repository: repository.canonical,
    status: "confirmed",
    url: link.url,
    issueNumber: link.number,
    verification,
    ...(state !== undefined ? { state } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(detail !== undefined ? { detail } : {}),
  };
}

/**
 * Extracts validated draft details from a safe issue-draft Action.
 * Always derives `issuesUrl` and `newIssueUrl` directly from the canonical target repository,
 * and re-validates every possible-duplicate link against that target repository.
 */
export function readIssueDraft(action: Action): IssueDraftDetails | null {
  if (!isIssueDraftAction(action) || !action.sourceRef) return null;
  const repository = parsePublicGitHubRepository(action.sourceRef);
  if (!repository) return null;
  const excerpt = action.evidence.find(
    (block): block is ExcerptEvidenceBlock => block.kind === "excerpt",
  );
  if (!excerpt || !excerpt.title.trim() || !excerpt.markdown.trim()) return null;

  const possibleDuplicates: IssueDraftDuplicate[] = [];
  const seenNumbers = new Set<number>();
  for (const block of action.evidence) {
    if (block.kind !== "checks") continue;
    for (const row of block.rows) {
      if (row.source !== ISSUE_DRAFT_SOURCE_DUPLICATE || !row.url) continue;
      const parsed = parsePublicGitHubIssueUrl(row.url, repository);
      if (!parsed || seenNumbers.has(parsed.number)) continue;
      seenNumbers.add(parsed.number);
      const title = row.detail && row.detail !== parsed.url ? row.detail : undefined;
      possibleDuplicates.push({
        url: parsed.url,
        number: parsed.number,
        ...(title ? { title } : {}),
      });
      if (possibleDuplicates.length >= ISSUE_DRAFT_MAX_DUPLICATES) break;
    }
  }

  const redacted = action.evidence.some((block) => block.kind === "note" && block.tone === "warn");

  return {
    repository,
    title: excerpt.title,
    body: excerpt.markdown,
    redacted,
    possibleDuplicates,
    publication: readIssuePublicationReceipt(action),
  };
}

export function readIssueDrafts(action: Action) {
  const base = readIssueDraft(action);
  if (!base) return [];
  return action.evidence
    .filter((b) => b.kind === "excerpt")
    .map((b, index) => ({
      ...base,
      title: b.title,
      body: b.markdown,
      index,
    }));
}

export function issueDeliveryLinks(action: Action) {
  if (!isIssueDraftAction(action)) return [];
  const repo = parsePublicGitHubRepository(action.sourceRef!);
  if (!repo) return [];
  return action.evidence.flatMap((block) =>
    block.kind === "checks"
      ? block.rows.flatMap((row) => {
          if (!row.source?.startsWith("issue_delivery:") || !row.url) return [];
          const link = parsePublicGitHubIssueUrl(row.url, repo);
          if (!link) return [];
          return [{ index: Number(row.source.slice("issue_delivery:".length)), url: link.url }];
        })
      : [],
  );
}
export function recordedIssueLinks(action: Action) {
  if (!isIssueDraftAction(action)) return [];
  const repo = parsePublicGitHubRepository(action.sourceRef!);
  if (!repo) return [];
  return [
    ...issueDeliveryLinks(action),
    ...action.evidence.flatMap((block) =>
      block.kind === "checks"
        ? block.rows.flatMap((row) => {
            if (!row.source?.startsWith("issue_manual:") || !row.url) return [];
            const link = parsePublicGitHubIssueUrl(row.url, repo);
            if (!link) return [];
            return [{ index: Number(row.source.slice("issue_manual:".length)), url: link.url }];
          })
        : [],
    ),
  ];
}
