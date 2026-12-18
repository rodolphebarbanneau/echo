import { describe, expect, it } from "vite-plus/test";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import { selectActionsForThread, selectAllScopedActions } from "@echo/client/state/actions";
import { scopedThreadIdentityKey } from "@echo/contracts";
import type {
  Action,
  ActionId,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  Space,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import {
  actionOriginForLink,
  conversationReturn,
  createReportRestartReview,
  isActionReturnTarget,
  parseConversationActionHref,
  parseReportRestartSearch,
  readActionEntry,
  readActiveReportRestartReview,
  rememberActionNavigation,
  resolveConversationActionTarget,
  selectActionQueue,
  sourceEntry,
  stepsToOrigin,
  validActionOrigin,
  validReportRestartReview,
  type ActionOrigin,
} from "./actionOrigin";
import { getNextActionAfterRemoval } from "./ActionView.logic";

const spaceId = "one:/x" as SpaceId;
const other = "two" as SpaceId;
const goalId = "goal" as GoalId;
const checkId = "check" as GoalCheckId;
const threadId = "worker:42" as ThreadId;
const environmentId = "machine" as EnvironmentId;
const root: ActionOrigin = {
  spaceId: null,
  collection: { kind: "workspace" },
  presentation: "standard",
  masterId: "master",
  returnTo: null,
};

function action(id: string, values: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    rank: 1,
    status: "open",
    spaceId,
    environmentId,
    threadId,
    checkId: null,
    createdAt: "2026-01-02T00:00:00Z" as IsoDateTime,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: id,
    ask: id,
    kind: "approval",
    summary: "",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    snoozedUntil: null,
    resolvedAt: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    ...values,
  };
}
const a = action("a:/1", { checkId });
const b = action("b", { spaceId: other, environmentId: "other" as EnvironmentId });
const loose = action("loose", { spaceId: null, threadId: null });
const snoozed = action("waiting", { status: "snoozed" });
const archived = action("archived", { status: "expired" });
const spaces: Space[] = [spaceId, other].map((id, position) => ({
  id,
  name: String(id),
  color: "#3d7bff",
  description: "",
  pinned: false,
  position,
  icon: null,
  updatedAt: a.createdAt,
  createdAt: a.createdAt,
  status: "active",
  orchestratorThreadId: null,
}));
const goal: Goal = {
  id: goalId,
  spaceId,
  title: "Deploy",
  status: "paused",
  closeMode: "all_checks",
  dueAt: null,
  loopEnabled: false,
  loopSchedule: null,
  createdAt: a.createdAt,
  achievedAt: null,
};
const check: GoalCheck = {
  id: checkId,
  goalId,
  text: "Deploy",
  position: 0,
  status: "active",
  decider: "human",
  verifierKind: "none",
  verifierConfig: { kind: "none" },
  verifierApprovalDigest: null,
  expectedProof: null,
  met: false,
  heldOpen: false,
  proofKind: null,
  proofText: null,
  proofBy: null,
  proofAt: null,
  lastVerifiedAt: null,
  lastCommandResult: null,
};
const state: EchoClientState = {
  ...emptyEchoState(),
  actions: new Map([loose, archived, b, snoozed, a].map((item) => [item.id, item])),
  spaces: new Map(spaces.map((item) => [item.id, item])),
  goals: new Map([[goalId, goal]]),
  checks: new Map([[checkId, check]]),
};

describe("Queue ownership and entry", () => {
  it("distinguishes explicit Root, Space, loose Orbit, and a shared detail", () => {
    expect(selectActionQueue(state, root).actions).toEqual([a, b, loose]);
    const direct = actionOriginForLink(state, a, "standard", "master");
    expect(direct.spaceId).toBe(spaceId);
    expect(selectActionQueue(state, direct).actions).toEqual([a]);
    expect(selectActionQueue(state, { ...root, collection: { kind: "loose" } }).actions).toEqual([
      loose,
    ]);
    expect(
      actionOriginForLink(state, action("lost", { spaceId: "lost" as SpaceId }), "orbit", null)
        .spaceId,
    ).toBeNull();
    expect(
      selectActionQueue(state, actionOriginForLink(state, snoozed, "orbit", null)).actions,
    ).toEqual([]);
  });

  it("retains each narrower source and separates identical worker IDs across machines", () => {
    const goal = { ...root, spaceId, collection: { kind: "goal", goalId } } as const;
    expect(selectActionQueue(state, goal).actions).toEqual([a]);
    const thread = { ...root, collection: { kind: "thread", environmentId, threadId } } as const;
    expect(selectActionQueue(state, thread).actions).toEqual([a]);
    expect(
      selectActionsForThread(state, environmentId, threadId).filter(
        (item) => item.status === "open",
      ),
    ).toEqual([a]);
    const cluster = { ...root, collection: { kind: "cluster", clusterId: "abc" } } as const;
    expect(selectActionQueue(state, cluster, [{ id: "abc", spaces: [other] }]).actions).toEqual([
      b,
    ]);
    for (const invalid of [
      cluster,
      { ...goal, spaceId: other },
      { ...root, spaceId: "missing" as SpaceId },
    ]) {
      expect(selectActionQueue(state, invalid)).toMatchObject({ available: false, actions: [] });
    }
  });

  it("ranks by priority, age and opaque ID across dashboard and audit lists", () => {
    const urgent = action("urgent", { rank: 0 });
    const old = action("old", { createdAt: "2025-01-01T00:00:00Z" as Action["createdAt"] });
    const next = {
      ...state,
      actions: new Map([...state.actions, [urgent.id, urgent], [old.id, old]]),
    };
    const expected = [urgent, old, a, b, loose];
    expect(selectActionQueue(next, root).actions).toEqual(expected);
    expect(selectAllScopedActions(next, null).slice(0, 5)).toEqual(expected);
  });

  it("advances in the prior order against the current feed and only then considers arrivals", () => {
    const prior = [a, b, loose];
    const arriving = action("new");
    expect(getNextActionAfterRemoval(prior, b.id, [arriving, a, loose])).toBe(loose.id);
    expect(getNextActionAfterRemoval(prior, b.id, [arriving, a])).toBe(a.id);
    expect(getNextActionAfterRemoval(prior, b.id, [arriving, b])).toBe(arriving.id);
    expect(getNextActionAfterRemoval(prior, b.id, [b])).toBeNull();
  });
});

describe("Per-entry Action history", () => {
  it("retains the original workspace through overlays, reload and explicit pager pushes", () => {
    const href = "/echo/orbit/spaces/one%3A%2Fx?face=board&board=operations";
    const source = {
      href,
      pathname: href.split("?")[0]!,
      state: { __TSR_key: "board", __TSR_index: 3 },
    };
    const returnTo = sourceEntry(source)!;
    const origin = { ...root, returnTo, presentation: "orbit" } as const;
    const path = "/echo/orbit/actions/a%3A%2F1";
    const entry = {
      href: path,
      pathname: path,
      state: { __TSR_key: "action", __TSR_index: 4, echoAction: { id: a.id, origin } },
    };
    expect(readActionEntry(structuredClone(entry))?.origin).toEqual(origin);
    expect(readActionEntry({ ...entry, pathname: "/echo/orbit/actions/different" })).toBeNull();
    expect(readActionEntry({ ...entry, state: { __TSR_index: 4 } })).toBeNull();
    rememberActionNavigation(source, entry);
    const modal = {
      href: "/settings/spaces",
      pathname: "/settings/spaces",
      state: { __TSR_key: "modal", __TSR_index: 5 },
    };
    rememberActionNavigation(entry, modal);
    expect(readActionEntry(modal)?.origin).toEqual(origin);
    expect(stepsToOrigin(modal, returnTo)).toBe(2);
    expect(stepsToOrigin(modal, { ...returnTo, key: "replaced" })).toBe(0);
    const restored = { ...entry, state: { __TSR_key: "restored", __TSR_index: 5 } };
    rememberActionNavigation(modal, restored);
    expect(readActionEntry(restored)?.origin).toEqual(origin);
    expect(readActionEntry({ ...restored, pathname: "/echo/actions/a%3A%2F1" })).toBeNull();
  });

  it("rejects foreign, malformed and recursive targets", () => {
    for (const href of [
      "https://example.test",
      "//example.test/path",
      "/\\example.test",
      "javascript:void(0)",
      "/echo/boards/%2e%2e",
      "/echo/actions/a",
      "/echo/orbit/actions/b",
      "/settings/unknown",
    ]) {
      expect(isActionReturnTarget(href)).toBe(false);
      expect(validActionOrigin({ ...root, returnTo: { href, key: "source", index: 0 } })).toBe(
        false,
      );
    }
    expect(
      validActionOrigin({ ...root, collection: { kind: "thread", environmentId: "", threadId } }),
    ).toBe(false);
    expect(isActionReturnTarget("/echo/boards/custom")).toBe(true);
    expect(isActionReturnTarget("/machine/worker%3A42")).toBe(true);
  });

  it("keeps the Root conversation available when a decision's Space closes (#69)", () => {
    for (const href of ["/echo/orchestrator", "/echo/orbit", "/machine/worker%3A42"]) {
      const returnTo = { href, conversationSpaceId: null, index: 1, key: "conversation" };
      const origin = { ...root, spaceId, returnTo };
      expect(validActionOrigin(origin)).toBe(true);
      expect(conversationReturn(origin, true)).toEqual(returnTo);
      expect(
        conversationReturn(
          { ...origin, returnTo: { ...returnTo, conversationSpaceId: spaceId } },
          true,
        ),
      ).toBeNull();
    }
    const away = {
      ...root,
      spaceId,
      returnTo: { href: "/echo/orbit/spaces/one", index: 1, key: "s" },
    };
    expect(conversationReturn(away, true)).toBeNull();
    expect(conversationReturn(away, false)).toEqual(away.returnTo);
    expect(
      validActionOrigin({
        ...away,
        returnTo: { ...away.returnTo, conversationSpaceId: "" as SpaceId },
      }),
    ).toBe(false);
  });

  it("resolves visible active Space decisions from Root while preserving Space isolation (#69)", () => {
    const saved = action("saved_recovery", { status: "resolved", resolvedBy: "user" });
    const inactiveSpaceId = "archived_space" as SpaceId;
    const archivedSpaceAction = action("in_archived", {
      spaceId: inactiveSpaceId,
      status: "resolved",
      resolvedBy: "user",
    });
    const missingSpaceAction = action("in_missing", {
      spaceId: "missing_space" as SpaceId,
      status: "resolved",
      resolvedBy: "user",
    });
    const linkState: EchoClientState = {
      ...state,
      threadAssignments: new Map([
        [
          scopedThreadIdentityKey(environmentId, threadId),
          { environmentId, threadId, spaceId, source: "bind", revision: 1 },
        ],
      ]),
      spaces: new Map([
        ...state.spaces,
        [inactiveSpaceId, { ...spaces[0]!, id: inactiveSpaceId, status: "archived" }],
      ]),
      actions: new Map([
        ...state.actions,
        [saved.id, saved],
        [archivedSpaceAction.id, archivedSpaceAction],
        [missingSpaceAction.id, missingSpaceAction],
      ]),
    };

    // Root opens an accessible decision in its active owning Space, and Root-owned decisions in Root.
    expect(resolveConversationActionTarget(linkState, null, saved.id)).toEqual({
      action: saved,
      spaceId,
    });
    expect(resolveConversationActionTarget(linkState, null, loose.id)).toEqual({
      action: loose,
      spaceId: null,
    });

    // Owning Space opens its own decision; different Space is denied (including for Root decisions).
    expect(resolveConversationActionTarget(linkState, spaceId, saved.id)).toEqual({
      action: saved,
      spaceId,
    });
    expect(resolveConversationActionTarget(linkState, other, saved.id)).toBeNull();
    expect(resolveConversationActionTarget(linkState, spaceId, loose.id)).toBeNull();

    // Missing, inactive Space, missing Space, and expired targets are denied from Root too.
    expect(resolveConversationActionTarget(linkState, null, "unknown" as ActionId)).toBeNull();
    expect(resolveConversationActionTarget(linkState, null, archivedSpaceAction.id)).toBeNull();
    expect(resolveConversationActionTarget(linkState, null, missingSpaceAction.id)).toBeNull();
    expect(resolveConversationActionTarget(linkState, null, archived.id)).toBeNull();
    expect(
      resolveConversationActionTarget(
        { ...linkState, threadAssignments: new Map() },
        null,
        saved.id,
      ),
    ).toBeNull();
    expect(
      resolveConversationActionTarget(
        {
          ...linkState,
          threadAssignments: new Map([
            [
              scopedThreadIdentityKey(environmentId, threadId),
              { environmentId, threadId, spaceId, source: "move", revision: 3 },
            ],
          ]),
        },
        null,
        saved.id,
      ),
    ).toBeNull();
  });

  it("parses and validates conversational restart deep links without silently expanding malformed subsets", () => {
    expect(parseConversationActionHref("/echo/actions/act_1")).toEqual({
      actionId: "act_1",
      reportReview: null,
    });
    expect(parseConversationActionHref("/echo/orbit/actions/act_1?reportReview=restart")).toEqual({
      actionId: "act_1",
      reportReview: { kind: "restart", scope: "all", items: [], invalidCount: 0 },
    });

    const params = new URLSearchParams({ reportReview: "restart" });
    params.append("item", `${encodeURIComponent("res:a/b")}/${encodeURIComponent("item:1/2")}`);
    params.append("item", `${encodeURIComponent("res:a/b")}/${encodeURIComponent("item:1/2")}`);
    expect(parseConversationActionHref(`/echo/actions/act_1?${params.toString()}`)).toEqual({
      actionId: "act_1",
      reportReview: {
        kind: "restart",
        scope: "items",
        items: [{ resultId: "res:a/b", itemId: "item:1/2" }],
        invalidCount: 0,
      },
    });

    // Malformed `item` stays in "items" scope with invalidCount > 0; never falls back to "all".
    expect(parseReportRestartSearch("?reportReview=restart&item=broken")).toEqual({
      kind: "restart",
      scope: "items",
      items: [],
      invalidCount: 1,
    });
    expect(parseReportRestartSearch("?reportReview=restart&item=%E0%A4%A/x")).toEqual({
      kind: "restart",
      scope: "items",
      items: [],
      invalidCount: 1,
    });

    // Non-restart intents are ignored; foreign and traversal URLs are rejected.
    expect(parseReportRestartSearch("?reportReview=stop")).toBeNull();
    expect(parseConversationActionHref("/echo/actions/act_1?reportReview=stop")).toEqual({
      actionId: "act_1",
      reportReview: null,
    });
    for (const bad of [
      "https://example.test/echo/actions/act_1?reportReview=restart",
      "//example.test/echo/actions/act_1?reportReview=restart",
      "/echo/actions/%2e%2e?reportReview=restart",
      "/echo/actions/act_1\\evil?reportReview=restart",
      "/echo/boards/custom?reportReview=restart",
    ]) {
      expect(parseConversationActionHref(bad)).toBeNull();
    }
  });

  it("binds restart review intents to actionId and host and strips them across Settings modal return", () => {
    const review = createReportRestartReview([{ resultId: "r1", itemId: "i1" }]);
    expect(validReportRestartReview(review)).toBe(true);
    expect(
      validReportRestartReview({
        kind: "restart",
        scope: "all",
        items: [{ resultId: "r1", itemId: "i1" }],
        invalidCount: 0,
      }),
    ).toBe(false);

    const origin = { ...root, spaceId, collection: { kind: "history" } } as const;
    const path = "/echo/actions/a%3A%2F1";
    const entry = {
      href: path,
      pathname: path,
      state: {
        __TSR_key: "restart-visit",
        __TSR_index: 2,
        echoAction: { id: a.id, origin, reportReview: review },
      },
    };
    expect(readActiveReportRestartReview(entry, a.id, "master")).toEqual({
      review,
      requestKey: review.requestKey,
    });
    expect(readActiveReportRestartReview(entry, a.id, "other-host")).toBeNull();
    expect(readActiveReportRestartReview(entry, b.id, "master")).toBeNull();

    // Direct URL search fallback works only for the matching Action route.
    expect(
      readActiveReportRestartReview(
        {
          href: `${path}?reportReview=restart`,
          pathname: path,
          searchStr: "?reportReview=restart",
          state: { __TSR_key: "direct", __TSR_index: 1 },
        },
        a.id,
        "master",
      ),
    ).toMatchObject({ review: { kind: "restart", scope: "all", items: [], invalidCount: 0 } });
    expect(
      readActiveReportRestartReview(
        {
          href: "/echo/orchestrator?reportReview=restart",
          pathname: "/echo/orchestrator",
          searchStr: "?reportReview=restart",
          state: { __TSR_key: "orch", __TSR_index: 1 },
        },
        a.id,
        "master",
      ),
    ).toBeNull();

    // Settings overlay preserves ActionOrigin but strips reportReview so closing Settings never reopens it.
    const modal = {
      href: "/settings/spaces",
      pathname: "/settings/spaces",
      state: { __TSR_key: "settings-modal", __TSR_index: 3 },
    };
    rememberActionNavigation(entry, modal);
    const restored = {
      href: path,
      pathname: path,
      state: { __TSR_key: "after-settings", __TSR_index: 3 },
    };
    rememberActionNavigation(modal, restored);
    expect(readActionEntry(restored)?.origin).toEqual(origin);
    expect(readActiveReportRestartReview(restored, a.id, "master")).toBeNull();
  });
});
