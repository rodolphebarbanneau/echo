import {
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  issueDraftActionCopy,
  issueDraftEvidenceBlocks,
  parsePublicGitHubRepository,
  type Action,
  type ActionId,
  type IsoDateTime,
  type SpaceId,
} from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  acceptsActionReply,
  actionDecision,
  actionDetailSummary,
  actionSavedToast,
  canAskAboutAction,
  canReopenAction,
  canSaveActionRule,
  keyboardDefault,
} from "./ActionView.logic";

const NOW = "2026-12-18T12:00:00.000Z" as IsoDateTime;

function makeIssueDraftAction(overrides: Partial<Action> = {}): Action {
  const repo = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo")!;
  const copy = issueDraftActionCopy(repo, "en");
  return {
    id: "act_issue_logic" as ActionId,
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
        title: "Git lock error",
        body: "Details",
        redacted: false,
        possibleDuplicates: [],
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

describe("IssueDraft ActionView logic", () => {
  it("classifies issue drafts cleanly and enforces safe reply/reopen/rule/side-chat guards", () => {
    const open = makeIssueDraftAction();
    expect(actionDecision(open)).toBe("issue_draft");
    expect(canAskAboutAction(open)).toBe(false);
    expect(canSaveActionRule(open)).toBe(false);
    expect(keyboardDefault(open)).toBeNull();
    expect(actionDetailSummary(open)).toBe("");

    expect(
      acceptsActionReply(open, {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: "https://github.com/rodolphebarbanneau/echo/issues/12",
      }),
    ).toBe(true);
    expect(acceptsActionReply(open, { optionId: ISSUE_DRAFT_OPTION_CONFIRM })).toBe(false);
    expect(
      acceptsActionReply(open, {
        optionId: ISSUE_DRAFT_OPTION_CONFIRM,
        note: "https://github.com/other/repo/issues/12",
      }),
    ).toBe(false);
    expect(acceptsActionReply(open, { optionId: ISSUE_DRAFT_OPTION_DISMISS })).toBe(true);
    expect(acceptsActionReply(open, { optionId: ISSUE_DRAFT_OPTION_DISMISS, note: "extra" })).toBe(
      false,
    );
    expect(
      acceptsActionReply(open, { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: "x", answers: {} }),
    ).toBe(false);

    expect(
      canReopenAction(
        makeIssueDraftAction({
          status: "resolved",
          resolvedBy: "user",
          resolvedAt: NOW,
          resolution: {
            optionId: ISSUE_DRAFT_OPTION_CONFIRM,
            note: "https://github.com/rodolphebarbanneau/echo/issues/12",
          },
        }),
      ),
    ).toBe(false);
    expect(canReopenAction(makeIssueDraftAction({ status: "dismissed" }))).toBe(false);
  });

  it("reports a closed draft without exposing the destination or implying publication", () => {
    const closed = makeIssueDraftAction({
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: NOW,
      resolution: { optionId: ISSUE_DRAFT_OPTION_DISMISS, locale: "fr" },
    });
    expect(actionDetailSummary(closed)).toBe(closed.summary);
    expect(actionSavedToast(closed, closed.ask, null, "en")).toEqual({
      title: "Brouillon fermé",
      description: "Echo n’a publié aucun ticket.",
    });
    const dismissed = makeIssueDraftAction({ status: "dismissed" });
    expect(actionSavedToast(dismissed, dismissed.ask, null, "en")).toEqual({
      title: "Draft closed",
      description: "Echo did not post an issue.",
    });
  });
});
