import {
  ISSUE_DRAFT_BODY_MAX_CHARS,
  ISSUE_DRAFT_DEDUPE_PREFIX,
  ISSUE_DRAFT_DUPLICATE_TITLE_MAX_CHARS,
  ISSUE_DRAFT_MAX_DUPLICATES,
  ISSUE_DRAFT_TITLE_MAX_CHARS,
  isIssueDraftAction,
  issueDraftActionCopy,
  issueDraftEvidenceBlocks,
  parsePublicGitHubIssueUrl,
  parsePublicGitHubRepository,
  readIssueDraft,
  sanitizePublicIssueText,
  type Action,
  type IssueDraftDuplicate,
  type PublicGitHubRepository,
} from "@echo/contracts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { nowIso } from "../time.ts";
import {
  requireNonEmptyString,
  requireSpaceScope,
  type ToolHandlers,
  type ToolServices,
} from "./tools.ts";

function parsePossibleDuplicates(
  raw: unknown,
  repository: PublicGitHubRepository,
): { readonly duplicates: ReadonlyArray<IssueDraftDuplicate>; readonly redacted: boolean } {
  if (raw === undefined) return { duplicates: [], redacted: false };
  if (!Array.isArray(raw)) {
    throw new Error('Invalid argument "possibleDuplicates" (expected array of { url, title? }).');
  }
  if (raw.length > ISSUE_DRAFT_MAX_DUPLICATES) {
    throw new Error(
      `Invalid argument "possibleDuplicates": at most ${ISSUE_DRAFT_MAX_DUPLICATES} links are allowed.`,
    );
  }
  const out: IssueDraftDuplicate[] = [];
  const seen = new Set<number>();
  let redacted = false;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error('Each entry in "possibleDuplicates" must be an object with a "url" field.');
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.url !== "string" || !obj.url.trim()) {
      throw new Error('Each entry in "possibleDuplicates" requires a non-empty "url".');
    }
    const parsed = parsePublicGitHubIssueUrl(obj.url, repository);
    if (!parsed) {
      throw new Error(
        `Invalid possible duplicate URL "${obj.url}": must be a public issue URL on ${repository.canonical} without query parameters.`,
      );
    }
    if (seen.has(parsed.number)) continue;
    seen.add(parsed.number);
    let title: string | undefined;
    if (obj.title !== undefined) {
      if (typeof obj.title !== "string") {
        throw new Error('Invalid "possibleDuplicates[].title" (expected string).');
      }
      if (obj.title.trim()) {
        const sanitized = sanitizePublicIssueText(obj.title, {
          singleLine: true,
          maxChars: ISSUE_DRAFT_DUPLICATE_TITLE_MAX_CHARS,
        });
        if (!sanitized.ok) {
          throw new Error(
            `Invalid "possibleDuplicates[].title": must be at most ${ISSUE_DRAFT_DUPLICATE_TITLE_MAX_CHARS} characters.`,
          );
        }
        title = sanitized.text;
        if (sanitized.redacted) redacted = true;
      }
    }
    out.push({
      url: parsed.url,
      number: parsed.number,
      ...(title ? { title } : {}),
    });
  }
  return { duplicates: out, redacted };
}

function existingDraftOutcome(action: Action, repository: PublicGitHubRepository) {
  const draft = readIssueDraft(action);
  const receipt = draft?.publication;
  const actionPath = `/echo/actions/${encodeURIComponent(action.id)}`;
  if (receipt?.status === "confirmed") {
    return {
      outcome: "already_published" as const,
      posted: true,
      actionId: action.id,
      actionPath,
      status: action.status,
      repository: repository.canonical,
      publishedIssueUrl: receipt.url,
      issueNumber: receipt.issueNumber,
      verification: receipt.verification,
      ...(receipt.state ? { state: receipt.state } : {}),
      ...(receipt.reason ? { verificationReason: receipt.reason } : {}),
      reason:
        receipt.verification === "verified"
          ? "This issue draft was already confirmed and verified as published. Do not create a duplicate issue."
          : "This issue draft was already confirmed as published by the user (anonymous verification unavailable). Do not create a duplicate issue without checking.",
    };
  }
  if (action.status === "open" || action.status === "snoozed") {
    return {
      outcome: "already_prepared" as const,
      posted: false,
      actionId: action.id,
      actionPath,
      status: action.status,
      repository: repository.canonical,
      issuesUrl: repository.issuesUrl,
      newIssueUrl: repository.newIssueUrl,
      redacted: draft?.redacted ?? false,
      possibleDuplicates: draft?.possibleDuplicates ?? [],
      reason:
        "This issue draft is already open for user review and explicit publication on GitHub. Wait for the user rather than creating a duplicate.",
    };
  }
  return {
    outcome: "already_closed" as const,
    posted: false,
    actionId: action.id,
    actionPath,
    status: action.status,
    repository: repository.canonical,
    reason:
      "This saved issue draft is already closed. Saved drafts are never overwritten; use a new idempotencyKey if a materially new issue draft is requested.",
  };
}

function matchesDraftContent(
  action: Action,
  repository: PublicGitHubRepository,
  title: string,
  body: string,
): boolean {
  const existing = readIssueDraft(action);
  return (
    existing !== null &&
    existing.repository.canonical.toLowerCase() === repository.canonical.toLowerCase() &&
    existing.title === title &&
    existing.body === body
  );
}

export function issueDraftReplayOutcome(action: Action) {
  const repository = action.sourceRef ? parsePublicGitHubRepository(action.sourceRef) : null;
  if (!repository) {
    throw new Error("This issue draft is no longer available.");
  }
  return existingDraftOutcome(action, repository);
}

export function createIssueDraftTools({ store }: Pick<ToolServices, "store">) {
  return {
    echo_prepare_issue({ binding, args, commit }) {
      const scopeId = requireSpaceScope(binding);
      if (store.getSpace(scopeId)?.status !== "active") {
        throw new Error(`Scope violation: Space "${scopeId}" is not active.`);
      }

      const rawRepo = requireNonEmptyString(args, "repository");
      const repository = parsePublicGitHubRepository(rawRepo);
      if (!repository) {
        throw new Error(
          'Invalid argument "repository": supply a strict canonical public GitHub repository in the form "github.com/<owner>/<repo>" (no scheme, credentials, query, or .git suffix).',
        );
      }

      const rawTitle = requireNonEmptyString(args, "title");
      const safeTitle = sanitizePublicIssueText(rawTitle, {
        singleLine: true,
        maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
      });
      if (!safeTitle.ok) {
        throw new Error(
          safeTitle.reason === "too_long"
            ? `Issue draft "title" must be at most ${ISSUE_DRAFT_TITLE_MAX_CHARS} characters.`
            : 'Invalid argument "title" (expected non-empty public issue title).',
        );
      }

      const rawBody = requireNonEmptyString(args, "body");
      const safeBody = sanitizePublicIssueText(rawBody, {
        singleLine: false,
        maxChars: ISSUE_DRAFT_BODY_MAX_CHARS,
      });
      if (!safeBody.ok) {
        throw new Error(
          safeBody.reason === "too_long"
            ? `Issue draft "body" must be at most ${ISSUE_DRAFT_BODY_MAX_CHARS} characters.`
            : 'Invalid argument "body" (expected non-empty public issue body).',
        );
      }

      const { duplicates, redacted: duplicateRedacted } = parsePossibleDuplicates(
        args.possibleDuplicates,
        repository,
      );
      const redacted = safeTitle.redacted || safeBody.redacted || duplicateRedacted;

      let idempotencyKey = "";
      if (args.idempotencyKey !== undefined) {
        idempotencyKey = requireNonEmptyString(args, "idempotencyKey");
      }

      const contentDigest = sha256Hex(
        canonicalJson({
          repository: repository.canonical.toLowerCase(),
          title: safeTitle.text,
          body: safeBody.text,
        }),
      );
      const dedupeKey = idempotencyKey
        ? `${ISSUE_DRAFT_DEDUPE_PREFIX}${scopeId}:key:${sha256Hex(idempotencyKey)}`
        : `${ISSUE_DRAFT_DEDUPE_PREFIX}${scopeId}:content:${contentDigest}`;

      return commit(() => {
        if (store.getSpace(scopeId)?.status !== "active") {
          throw new Error(`Scope violation: Space "${scopeId}" is not active.`);
        }

        const existingByKey = store.actions.findActionByDedupeKey(dedupeKey);
        if (existingByKey) {
          if (
            existingByKey.spaceId !== scopeId ||
            !matchesDraftContent(existingByKey, repository, safeTitle.text, safeBody.text)
          ) {
            throw new Error(
              `Idempotency key already belongs to a saved issue draft (Action "${existingByKey.id}"). Saved drafts cannot be overwritten; use a new idempotencyKey for a distinct draft.`,
            );
          }
          return existingDraftOutcome(existingByKey, repository);
        }

        const existingMatching = store.actions
          .listActions({ spaceId: scopeId })
          .find((candidate) => {
            if (!isIssueDraftAction(candidate)) return false;
            if (!matchesDraftContent(candidate, repository, safeTitle.text, safeBody.text)) {
              return false;
            }
            const receipt = readIssueDraft(candidate)?.publication;
            return (
              candidate.status === "open" ||
              candidate.status === "snoozed" ||
              receipt?.status === "confirmed"
            );
          });
        if (existingMatching) {
          return existingDraftOutcome(existingMatching, repository);
        }

        const locale = resolveServerActionLocale(store, {
          spaceId: scopeId,
          primaryTexts: [safeTitle.text, safeBody.text],
          preferLiveConversation: true,
        });
        const copy = issueDraftActionCopy(repository, locale);
        const evidence = issueDraftEvidenceBlocks({
          repository,
          title: safeTitle.text,
          body: safeBody.text,
          redacted,
          possibleDuplicates: duplicates,
          locale,
          readAt: nowIso(),
        });

        const action = store.actions.upsertAction("system:issue_draft", {
          spaceId: scopeId,
          checkId: null,
          environmentId: null,
          threadId: null,
          source: "engine",
          sourceRef: repository.canonical,
          dedupeKey,
          kind: "review",
          rank: 18,
          ask: copy.ask,
          summary: copy.summary,
          options: [...copy.options],
          steps: [],
          recommendation: null,
          evidence: [...evidence],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        return {
          outcome: "needs_user_publication" as const,
          posted: false,
          actionId: action.id,
          actionPath: `/echo/actions/${encodeURIComponent(action.id)}`,
          status: action.status,
          repository: repository.canonical,
          issuesUrl: repository.issuesUrl,
          newIssueUrl: repository.newIssueUrl,
          redacted,
          possibleDuplicates: duplicates,
          reason:
            "Prepared redacted public GitHub issue draft for explicit human review and publication. Echo never posts automatically. Wait for the user to post on GitHub and confirm the published public issue URL or cancel.",
        };
      });
    },
  } satisfies Partial<ToolHandlers>;
}
