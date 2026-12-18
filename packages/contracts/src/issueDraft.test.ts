import { describe, expect, it } from "vite-plus/test";
import type { Action, ActionId, IsoDateTime, SpaceId } from "./index.ts";
import {
  ISSUE_DRAFT_BODY_MAX_CHARS,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  ISSUE_DRAFT_TITLE_MAX_CHARS,
  isIssueDraftAction,
  issueDraftActionCopy,
  issueDraftEvidenceBlocks,
  issueDraftVerificationBlock,
  parsePublicGitHubIssueUrl,
  parsePublicGitHubRepository,
  readIssueDraft,
  readIssuePublicationReceipt,
  sanitizePublicIssueText,
} from "./issueDraft.ts";

const NOW = "2026-12-18T12:00:00.000Z" as IsoDateTime;

function makeDraftAction(overrides: Partial<Action> = {}): Action {
  const repo = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo")!;
  const copy = issueDraftActionCopy(repo, "en");
  return {
    id: "act_issue_1" as ActionId,
    spaceId: "spc_1" as SpaceId,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "engine",
    sourceRef: repo.canonical,
    dedupeKey: "issue-draft:spc_1:content:abc",
    kind: "review",
    rank: 18,
    ask: copy.ask,
    summary: copy.summary,
    options: [...copy.options],
    steps: [],
    recommendation: null,
    evidence: [
      ...issueDraftEvidenceBlocks({
        repository: repo,
        title: "Git lock produces generic connection error",
        body: "Reproduced with an index.lock file on Windows.",
        redacted: false,
        possibleDuplicates: [
          {
            url: "https://github.com/rodolphebarbanneau/echo/issues/12",
            number: 12,
            title: "Windows git status failure",
          },
        ],
        locale: "en",
        readAt: NOW,
      }),
    ],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: NOW,
    resolvedAt: null,
    ...overrides,
  };
}

describe("issueDraft contracts", () => {
  it("accepts only strict canonical public github.com/owner/repo identifiers", () => {
    const valid = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo");
    expect(valid).toEqual({
      canonical: "github.com/rodolphebarbanneau/echo",
      owner: "rodolphebarbanneau",
      repo: "echo",
      issuesUrl: "https://github.com/rodolphebarbanneau/echo/issues",
      newIssueUrl: "https://github.com/rodolphebarbanneau/echo/issues/new",
    });
    expect(parsePublicGitHubRepository("github.com/a/b.c_d-1")).not.toBeNull();

    for (const invalid of [
      "",
      " github.com/owner/repo",
      "github.com/owner/repo ",
      "https://github.com/owner/repo",
      "http://github.com/owner/repo",
      "git@github.com:owner/repo.git",
      "user:pass@github.com/owner/repo",
      "github.com:443/owner/repo",
      "github.com/owner/repo.git",
      "github.com/owner/repo/",
      "github.com/owner/repo/issues",
      "github.com/owner/repo?title=x",
      "github.com/owner/repo#frag",
      "github.com/-owner/repo",
      "github.com/owner-/repo",
      "github.com/own--er/repo",
      "github.com/owner/..",
      "github.com/owner/.",
      "gitlab.com/owner/repo",
      "github.internal/owner/repo",
      "owner/repo",
      "GitHub.com/owner/repo",
    ]) {
      expect(parsePublicGitHubRepository(invalid), `expected reject: ${invalid}`).toBeNull();
    }
  });

  it("matches public GitHub issue URLs strictly against the target repository", () => {
    const target = parsePublicGitHubRepository("github.com/Rodolphe/Echo")!;
    expect(parsePublicGitHubIssueUrl("https://github.com/rodolphe/echo/issues/42", target)).toEqual(
      {
        url: "https://github.com/Rodolphe/Echo/issues/42",
        number: 42,
        owner: "Rodolphe",
        repo: "Echo",
      },
    );

    for (const invalid of [
      "http://github.com/Rodolphe/Echo/issues/42",
      "https://github.com/other/Echo/issues/42",
      "https://github.com/Rodolphe/other/issues/42",
      "https://github.com/Rodolphe/Echo/pull/42",
      "https://github.com/Rodolphe/Echo/issues/new",
      "https://github.com/Rodolphe/Echo/issues/0",
      "https://github.com/Rodolphe/Echo/issues/42?foo=bar",
      "https://github.com/Rodolphe/Echo/issues/42#issuecomment-1",
      "https://github.com/Rodolphe/Echo/issues/42/",
      "https://user:pass@github.com/Rodolphe/Echo/issues/42",
      "https://github.com:443/Rodolphe/Echo/issues/42",
      "https://evil.example/Rodolphe/Echo/issues/42",
      "https://github.com/Rodolphe/Echo/issues/%34%32",
    ]) {
      expect(parsePublicGitHubIssueUrl(invalid, target), `expected reject: ${invalid}`).toBeNull();
    }
  });

  it("redacts credentials, private URLs, and local paths while enforcing bounds", () => {
    const res = sanitizePublicIssueText(
      [
        "Token ghp_abcdefghijklmnopqrstuvwxyz123456 failed",
        "Local path C:\\Users\\alice\\secret\\repo and /Users/alice/dev/app",
        "Private URL http://127.0.0.1:4123/api and https://box.local/hook",
        "File file:///tmp/debug.log",
      ].join("\n"),
      { maxChars: ISSUE_DRAFT_BODY_MAX_CHARS },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.redacted).toBe(true);
      expect(res.text).not.toContain("ghp_");
      expect(res.text).not.toContain("alice");
      expect(res.text).not.toContain("127.0.0.1");
      expect(res.text).not.toContain("box.local");
      expect(res.text).not.toContain("file://");
      expect(res.text).toContain("[redacted]");
      expect(res.text).toContain("[redacted-path]");
      expect(res.text).toContain("[redacted-url]");
    }

    expect(
      sanitizePublicIssueText("a".repeat(ISSUE_DRAFT_TITLE_MAX_CHARS + 1), {
        singleLine: true,
        maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
      }),
    ).toEqual({ ok: false, reason: "too_long" });

    expect(
      sanitizePublicIssueText("   \n\t  ", {
        singleLine: true,
        maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
      }),
    ).toEqual({ ok: false, reason: "empty" });
  });

  it("removes complete private and credentialed URLs before masking individual secrets", () => {
    for (const url of [
      "https://alice:example@box.internal:9000/private/activity",
      "https://box.internal?project=Example",
      "https://127.0.0.1:8080?ident=Alice#details",
      "https://[fd00::1]:9090/private",
      "http://[::ffff:192.168.1.1]/admin",
      "http://169.254.1.1/device",
      "http://myhost.lan:1818/echo",
      "http://intranet/private",
      "https://alice@example.org/private",
    ]) {
      expect(sanitizePublicIssueText(`See [logs](${url}).`, { maxChars: 200 })).toEqual({
        ok: true,
        text: "See [logs]([redacted-url]).",
        redacted: true,
      });
    }
    const publicLink = "See [issue](https://github.com/acme/demo/issues/12).";
    expect(sanitizePublicIssueText(publicLink, { maxChars: 200 })).toEqual({
      ok: true,
      text: publicLink,
      redacted: false,
    });
  });

  it("redacts entire quoted paths with spaces and arbitrary Windows drive roots", () => {
    for (const path of [
      "C:\\Users\\Alice Smith\\Documents\\Private Project\\file.txt",
      "D:/Projects/Alice Smith/file.txt",
      "\\\\server\\private share\\Alice Smith\\file.txt",
      "/Users/Alice Smith/Confidential/App/file.txt",
      "file:///home/alice/private project/file.txt",
    ]) {
      for (const quote of ['"', "'", "`"]) {
        expect(
          sanitizePublicIssueText(`Crash in ${quote}${path}${quote} on startup.`, {
            singleLine: true,
            maxChars: ISSUE_DRAFT_TITLE_MAX_CHARS,
          }),
        ).toEqual({
          ok: true,
          text: `Crash in ${quote}[redacted-path]${quote} on startup.`,
          redacted: true,
        });
      }
    }
    expect(
      sanitizePublicIssueText("Stored at D:/Projects/Personal/SecretProject", { maxChars: 200 }),
    ).toEqual({ ok: true, text: "Stored at [redacted-path]", redacted: true });
  });

  it("identifies safe issue-draft Actions and rejects forged or executable variants", () => {
    const valid = makeDraftAction();
    expect(isIssueDraftAction(valid)).toBe(true);
    const details = readIssueDraft(valid);
    expect(details).not.toBeNull();
    expect(details?.repository.newIssueUrl).toBe(
      "https://github.com/rodolphebarbanneau/echo/issues/new",
    );
    expect(details?.repository.newIssueUrl).not.toContain("?");
    expect(details?.possibleDuplicates).toHaveLength(1);

    // Forged orchestrator source or executable effect must be rejected.
    expect(isIssueDraftAction(makeDraftAction({ source: "orchestrator" }))).toBe(false);
    expect(isIssueDraftAction(makeDraftAction({ dedupeKey: "spc_1:issue-draft" }))).toBe(false);
    expect(isIssueDraftAction(makeDraftAction({ sourceRef: "gitlab.com/a/b" }))).toBe(false);
    expect(
      isIssueDraftAction(
        makeDraftAction({
          options: [
            {
              id: ISSUE_DRAFT_OPTION_CONFIRM,
              label: "Confirm",
              effect: {
                kind: "send_message",
                environmentId: "env_1" as never,
                threadId: "thr_1" as never,
                message: "nope",
              },
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("extracts verified and unverified publication receipts cleanly", () => {
    const repo = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo")!;
    const link = parsePublicGitHubIssueUrl(
      "https://github.com/rodolphebarbanneau/echo/issues/88",
      repo,
    )!;
    const base = makeDraftAction();

    const verifiedAction: Action = {
      ...base,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: NOW,
      resolution: {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: link.url,
        locale: "fr",
      },
      evidence: [
        ...base.evidence,
        issueDraftVerificationBlock({
          verification: "verified",
          link,
          state: "open",
          checkedAt: NOW,
          locale: "fr",
        }),
      ],
    };
    expect(readIssuePublicationReceipt(verifiedAction)).toMatchObject({
      repository: "github.com/rodolphebarbanneau/echo",
      status: "confirmed",
      url: "https://github.com/rodolphebarbanneau/echo/issues/88",
      issueNumber: 88,
      verification: "verified",
      state: "open",
    });

    const otherUrl = "https://github.com/rodolphebarbanneau/echo/issues/89";
    expect(
      readIssuePublicationReceipt({
        ...verifiedAction,
        resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: otherUrl },
      }),
    ).toMatchObject({ verification: "unverified", url: otherUrl });

    const unavailable = issueDraftVerificationBlock({
      verification: "unverified",
      link,
      reason: "rate_limited",
      checkedAt: NOW,
      locale: "fr",
    });
    expect(unavailable.rows[0]!.detail).toContain("GitHub limite temporairement les requêtes.");
    expect(unavailable.rows[0]!.detail).not.toContain("rate_limited");
    const receipt = readIssuePublicationReceipt({
      ...verifiedAction,
      evidence: [...verifiedAction.evidence, unavailable],
    });
    expect(receipt).toMatchObject({ verification: "unverified", reason: "rate_limited" });
    expect(receipt?.state).toBeUndefined();

    const dismissedAction: Action = {
      ...base,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: NOW,
      resolution: { optionId: ISSUE_DRAFT_OPTION_DISMISS, locale: "en" },
    };
    expect(readIssuePublicationReceipt(dismissedAction)).toEqual({
      repository: "github.com/rodolphebarbanneau/echo",
      status: "dismissed",
    });
  });
});
