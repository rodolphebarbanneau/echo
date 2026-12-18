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
  readIssueDrafts,
  issueDeliveryLinks,
  recordedIssueLinks,
  sanitizePublicIssueText,
  type Action,
  type IssueDraftDuplicate,
  type PublicGitHubRepository,
} from "@echo/contracts";
import { prepareIssuePlan, issueProgress } from "../engine/IssueDelivery.ts";
import {
  confirmedConversationLocale,
  recordConversationLocale,
} from "../engine/conversationLocale.ts";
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
  const deliveries = issueDeliveryLinks(action);
  const records = recordedIssueLinks(action);
  const manual = records.filter((r) => !deliveries.some((d) => d.index === r.index));
  if (records.length) {
    const total = readIssueDrafts(action).length;
    return {
      actionId: action.id,
      actionPath: "/echo/actions/" + action.id,
      status: action.status,
      repository: repository.canonical,
      outcome:
        deliveries.length === total
          ? "already_published"
          : manual.length > 0 && records.length === total
            ? "already_recorded"
            : action.status === "resolved" || action.status === "dismissed"
              ? "already_closed"
              : deliveries.length
                ? "partially_published"
                : "partially_recorded",
      posted: deliveries.length === total ? true : null,
      verified: deliveries,
      manual,
      remaining: total - records.length,
      reason:
        "See verified deliveries and user-provided links separately. Do not publish a recorded item again.",
      total,
    };
  }
  const actionPath = `/echo/actions/${encodeURIComponent(action.id)}`;
  if (receipt?.status === "confirmed") {
    return {
      outcome: "already_recorded" as const,
      posted: null,
      evidence: "user_confirmation",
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
          ? "The user confirmed this link. GitHub verified the issue exists, not its author or content. Do not create a duplicate issue."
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
    posted: null,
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
  more: readonly { title: string; body: string }[],
): boolean {
  const existing = readIssueDraft(action);
  return (
    existing !== null &&
    existing.repository.canonical.toLowerCase() === repository.canonical.toLowerCase() &&
    existing.title === title &&
    existing.body === body &&
    canonicalJson(
      readIssueDrafts(action)
        .slice(1)
        .map(({ title, body }) => ({ title, body })),
    ) === canonicalJson(more)
  );
}

export function issueDraftReplayOutcome(action: Action, store: ToolServices["store"]) {
  const repository = action.sourceRef ? parsePublicGitHubRepository(action.sourceRef) : null;
  if (!repository) {
    throw new Error("This issue draft is no longer available.");
  }
  const progress = issueProgress(store, action);
  return {
    ...existingDraftOutcome(action, repository),
    ...(progress.uncertain.length
      ? {
          posted: null,
          reason: "Delivery is uncertain. Check the original GitHub result before any retry.",
        }
      : {}),
    issueProgress: progress,
  };
}

export function createIssueDraftTools({ store, threads }: Pick<ToolServices, "store" | "threads">) {
  return {
    async echo_prepare_issue({ binding, args, commit, activeRunId, activeWake }) {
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
      let redacted = safeTitle.redacted || safeBody.redacted || duplicateRedacted;
      const more: { title: string; body: string }[] = [];
      const seen = new Set([canonicalJson([safeTitle.text, safeBody.text])]);
      if (args.additionalDrafts !== undefined) {
        if (!Array.isArray(args.additionalDrafts) || args.additionalDrafts.length > 19)
          throw new Error("Provide up to 19 additional drafts.");
        for (const raw of args.additionalDrafts) {
          if (
            !raw ||
            typeof raw !== "object" ||
            Object.keys(raw).some((k) => k !== "title" && k !== "body")
          )
            throw new Error("Each draft needs its title and body for the same repository.");
          const title = sanitizePublicIssueText(requireNonEmptyString(raw, "title"), {
            singleLine: true,
            maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
          });
          const body = sanitizePublicIssueText(requireNonEmptyString(raw, "body"), {
            singleLine: false,
            maxChars: ISSUE_DRAFT_BODY_MAX_CHARS,
          });
          if (!title.ok || !body.ok) throw new Error("Check the draft lengths.");
          const key = canonicalJson([title.text, body.text]);
          if (seen.has(key)) continue;
          seen.add(key);
          more.push({ title: title.text, body: body.text });
          redacted ||= title.redacted || body.redacted;
        }
      }

      let idempotencyKey = "";
      if (args.idempotencyKey !== undefined) {
        idempotencyKey = requireNonEmptyString(args, "idempotencyKey");
      }

      const contentDigest = sha256Hex(
        canonicalJson({
          repository: repository.canonical.toLowerCase(),
          title: safeTitle.text,
          body: safeBody.text,
          ...(more.length ? { more } : {}),
        }),
      );
      const dedupeKey = idempotencyKey
        ? `${ISSUE_DRAFT_DEDUPE_PREFIX}${scopeId}:key:${sha256Hex(idempotencyKey)}`
        : `${ISSUE_DRAFT_DEDUPE_PREFIX}${scopeId}:content:${contentDigest}`;

      const nativeLocale =
        activeRunId && !activeWake && binding.session?.readUserLocale
          ? await binding.session.readUserLocale(activeRunId).catch(() => null)
          : null;
      return commit(() => {
        if (binding.session && threads.resolveMcpToken(binding.token) !== binding)
          throw new Error("This Echo provider session is inactive. Start a new turn.");
        if (store.getSpace(scopeId)?.status !== "active") {
          throw new Error(`Scope violation: Space "${scopeId}" is not active.`);
        }

        const existingByKey = store.actions.findActionByDedupeKey(dedupeKey);
        if (existingByKey) {
          if (
            existingByKey.spaceId !== scopeId ||
            !matchesDraftContent(existingByKey, repository, safeTitle.text, safeBody.text, more)
          ) {
            throw new Error(
              `Idempotency key already belongs to a saved issue draft (Action "${existingByKey.id}"). Saved drafts cannot be overwritten; use a new idempotencyKey for a distinct draft.`,
            );
          }
          return issueDraftReplayOutcome(existingByKey, store);
        }

        const existingMatching = store.actions
          .listActions({ spaceId: scopeId })
          .find((candidate) => {
            if (!isIssueDraftAction(candidate)) return false;
            if (candidate.sourceRef?.toLowerCase() !== repository.canonical.toLowerCase())
              return false;
            const drafts = readIssueDrafts(candidate);
            const recorded = recordedIssueLinks(candidate);
            const pending = candidate.status === "open" || candidate.status === "snoozed";
            const requested = [{ title: safeTitle.text, body: safeBody.text }, ...more];
            return requested.every((r) =>
              drafts.some(
                (d) =>
                  d.title === r.title &&
                  d.body === r.body &&
                  (pending ||
                    recorded.some((link) => link.index === d.index) ||
                    (drafts.length === 1 && d.publication?.status === "confirmed")),
              ),
            );
          });
        if (existingMatching) {
          return issueDraftReplayOutcome(existingMatching, store);
        }

        const conversationLocale = nativeLocale
          ? recordConversationLocale(store, scopeId, nativeLocale)
          : confirmedConversationLocale(store, scopeId);
        const locale = conversationLocale ?? "en";
        const copy = issueDraftActionCopy(repository, locale, 1 + more.length);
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
          ...(conversationLocale ? { conversationLocale } : {}),
          ask: copy.ask,
          summary: copy.summary,
          options: [...copy.options],
          steps: [],
          recommendation: null,
          evidence: [
            ...evidence,
            ...more.map(({ title, body }) => ({
              kind: "excerpt" as const,
              title,
              markdown: body,
              provenance: { source: "orchestrator" as const, readAt: nowIso() },
            })),
          ],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        prepareIssuePlan(store, action);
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
            "Prepared redacted public GitHub issue draft for explicit human review and publication. Echo never posts automatically. Review the selection in Echo, record existing publications, or publish manually.",
        };
      });
    },
  } satisfies Partial<ToolHandlers>;
}
