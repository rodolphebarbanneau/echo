// oxlint-disable effecttsgo/global-timers -- Bounded anonymous verification requires a native request timeout.
import {
  ISSUE_DRAFT_TITLE_MAX_CHARS,
  ISSUE_DRAFT_VERIFY_MAX_BYTES,
  ISSUE_DRAFT_VERIFY_TIMEOUT_MS,
  parsePublicGitHubIssueUrl,
  sanitizePublicIssueText,
  type IsoDateTime,
  type IssueVerificationReason,
  type PublicGitHubIssueLink,
  type PublicGitHubRepository,
} from "@echo/contracts";
import { nowIso } from "../time.ts";
import { fetchPinnedHttp, resolveAllowedHttpTarget } from "../widgets/WidgetSandbox.ts";

export type PublicGitHubIssueVerification =
  | {
      readonly status: "verified";
      readonly url: string;
      readonly number: number;
      readonly state: "open" | "closed" | "unknown";
      readonly title?: string;
      readonly verifiedAt: IsoDateTime;
    }
  | {
      readonly status: "invalid";
      readonly reason: "not_found" | "pull_request" | "mismatch";
    }
  | {
      readonly status: "unverified";
      readonly reason: IssueVerificationReason;
      readonly checkedAt: IsoDateTime;
    };

export type PublicGitHubIssueFetcher = (
  url: URL,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
) => Promise<{ readonly status: number; readonly text: string }>;

export type PublicGitHubIssueVerifier = (
  target: PublicGitHubRepository,
  link: PublicGitHubIssueLink,
) => Promise<PublicGitHubIssueVerification>;

const ALLOWED_GITHUB_API_ORIGINS = ["https://api.github.com"] as const;

const ANONYMOUS_HEADERS: Readonly<Record<string, string>> = {
  accept: "application/vnd.github+json",
  "user-agent": "echo-issue-verifier",
  "x-github-api-version": "2022-11-28",
};

async function defaultAnonymousGitHubFetch(
  url: URL,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly text: string }> {
  const resolved = await resolveAllowedHttpTarget(url.toString(), ALLOWED_GITHUB_API_ORIGINS);
  const res = await fetchPinnedHttp(
    resolved.url,
    headers,
    signal,
    resolved.addresses,
    ISSUE_DRAFT_VERIFY_MAX_BYTES,
  );
  return { status: res.status, text: res.text };
}

/**
 * Independently verifies a confirmed public GitHub issue URL via a bounded anonymous GET
 * to `https://api.github.com/repos/<owner>/<repo>/issues/<number>`.
 * Never sends credentials, never follows redirects, and never guesses when unreachable.
 */
export async function verifyPublicGitHubIssue(
  target: PublicGitHubRepository,
  link: PublicGitHubIssueLink,
  options?: {
    readonly fetcher?: PublicGitHubIssueFetcher;
    readonly timeoutMs?: number;
  },
): Promise<PublicGitHubIssueVerification> {
  const checkedAt = nowIso();
  const apiUrl = new URL(
    `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/issues/${String(link.number)}`,
  );
  const fetcher = options?.fetcher ?? defaultAnonymousGitHubFetch;
  const timeoutMs = Math.max(
    1,
    Math.min(ISSUE_DRAFT_VERIFY_TIMEOUT_MS, options?.timeoutMs ?? ISSUE_DRAFT_VERIFY_TIMEOUT_MS),
  );
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  let response: { readonly status: number; readonly text: string };
  try {
    response = await fetcher(apiUrl, ANONYMOUS_HEADERS, controller.signal);
  } catch {
    return {
      status: "unverified",
      reason: timedOut || controller.signal.aborted ? "timeout" : "network_unavailable",
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 404 || response.status === 410) {
    return { status: "invalid", reason: "not_found" };
  }
  if (response.status === 403 || response.status === 429) {
    return { status: "unverified", reason: "rate_limited", checkedAt };
  }
  if (response.status !== 200) {
    return { status: "unverified", reason: "upstream_error", checkedAt };
  }
  if (Buffer.byteLength(response.text, "utf8") > ISSUE_DRAFT_VERIFY_MAX_BYTES) {
    return { status: "unverified", reason: "unexpected_response", checkedAt };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    return { status: "unverified", reason: "unexpected_response", checkedAt };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "unverified", reason: "unexpected_response", checkedAt };
  }
  const record = parsed as Record<string, unknown>;
  if (Object.hasOwn(record, "pull_request") && record.pull_request != null) {
    return { status: "invalid", reason: "pull_request" };
  }
  const htmlUrl = typeof record.html_url === "string" ? record.html_url : "";
  const verifiedLink = parsePublicGitHubIssueUrl(htmlUrl, target);
  if (record.number !== link.number || !verifiedLink || verifiedLink.number !== link.number) {
    return { status: "invalid", reason: "mismatch" };
  }

  const state = record.state === "open" ? "open" : record.state === "closed" ? "closed" : "unknown";
  const safeTitle =
    typeof record.title === "string"
      ? sanitizePublicIssueText(record.title, {
          singleLine: true,
          maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
        })
      : null;

  return {
    status: "verified",
    url: verifiedLink.url,
    number: verifiedLink.number,
    state,
    ...(safeTitle?.ok ? { title: safeTitle.text } : {}),
    verifiedAt: nowIso(),
  };
}
