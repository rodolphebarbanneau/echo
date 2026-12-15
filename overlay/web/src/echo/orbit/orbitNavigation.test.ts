import { describe, expect, it } from "vite-plus/test";
import {
  isOrbit,
  isUtility,
  orbitOrigin,
  orbitReturnHref,
  orbitReturnSteps,
  rememberOrbitNavigation,
  resolveOrbitTransient,
  resolveOrbitVisitDraft,
  type OrbitVisitDraft,
  type OrbitVisitRecord,
} from "./orbitNavigation";

function entry(href: string, index: number, key: string) {
  return {
    href,
    pathname: href.split(/[?#]/)[0]!,
    state: { __TSR_key: key, __TSR_index: index },
  };
}

describe("Orbit presentation history", () => {
  it("tracks the original view through utility details, modal settings and forward navigation", () => {
    const root = entry("/echo/orbit?cluster=g-core&face=board&board=ops", 1, "origin");
    const issues = entry("/issues?filter=mine", 2, "issues");
    const issue = entry("/issues/42", 3, "issue");
    const settings = entry("/settings/spaces?spaceId=test", 4, "settings");
    const usage = entry("/usage", 5, "usage");
    const pull = entry("/pull-requests/1", 6, "pull");
    let previous = root;
    for (const next of [issues, issue, settings, usage, pull]) {
      rememberOrbitNavigation(previous, next);
      expect(orbitOrigin(next)).toEqual({ href: root.href, index: 1 });
      previous = next;
    }
    expect(orbitReturnSteps(pull, "previous")).toBe(1);
    expect(orbitReturnSteps(pull, "origin")).toBe(5);
    rememberOrbitNavigation(pull, root);
    rememberOrbitNavigation(root, issues);
    expect(orbitReturnHref(issues)).toBe(root.href);
  });

  it("keeps direct links and entries opened from the standard workspace independent", () => {
    const workspace = entry("/echo/spaces/alpha", 1, "workspace");
    const standard = entry("/issues", 2, "standard");
    const orbit = entry("/echo/orbit/spaces/alpha/goals/ship", 3, "goal");
    const fromOrbit = entry("/issues", 4, "orbit-issues");
    rememberOrbitNavigation(undefined, standard);
    rememberOrbitNavigation(workspace, standard);
    rememberOrbitNavigation(orbit, fromOrbit);
    rememberOrbitNavigation(orbit, standard);
    rememberOrbitNavigation(fromOrbit, workspace);
    expect(orbitReturnHref(standard)).toBeNull();
    expect(orbitReturnHref(workspace)).toBeNull();
    expect(orbitReturnHref(fromOrbit)).toBe(orbit.href);
    expect(orbitReturnHref(entry("/issues", 0, "direct"))).toBeNull();
  });

  it("does not cross into another workspace if the first utility replaced Orbit", () => {
    const root = entry("/echo/orbit?cluster=group", 4, "replace-root");
    const issues = entry("/issues", 4, "replace-issues");
    rememberOrbitNavigation(root, issues);
    expect(orbitReturnSteps(issues, "previous")).toBe(0);
    expect(orbitReturnSteps(issues, "origin")).toBe(0);
    expect(orbitReturnHref(issues)).toBe(root.href);
  });

  it("distinguishes utility and Orbit paths from unrelated prefixes", () => {
    expect(isOrbit("/echo/orbit")).toBe(true);
    expect(isOrbit("/echo/orbital")).toBe(false);
    expect(isUtility("/issues-hidden")).toBe(false);
    expect(isUtility("/projects/p/issues/42")).toBe(true);
    expect(isUtility("/workflows")).toBe(true);
    expect(isUtility("/settings")).toBe(false);
  });
});

interface TestTransient {
  readonly routeKey: string;
  readonly focused: string | null;
  readonly conversationOpen: boolean;
}

const emptyTransient = (routeKey: string): TestTransient => ({
  routeKey,
  focused: null,
  conversationOpen: false,
});

describe("Orbit visit state resolution", () => {
  it("opens chat on fresh conversationEntry switches even without remounting", () => {
    const rootDraft: OrbitVisitDraft<TestTransient, string, string> = {
      entryKey: "host:k1",
      transient: { routeKey: "/echo/orbit\0\0root\0orbit", focused: "s1", conversationOpen: true },
      spaceTabOverride: null,
      goalBoardFace: null,
      conversationEntry: false,
    };

    const switched = resolveOrbitVisitDraft({
      current: rootDraft,
      entryKey: "host:k2",
      savedVisit: undefined,
      liveConversationEntry: true,
      background: false,
    });
    expect(switched).toEqual({
      entryKey: "host:k2",
      transient: null,
      spaceTabOverride: null,
      goalBoardFace: null,
      conversationEntry: true,
    });

    const transient = resolveOrbitTransient({
      draftTransient: switched.transient,
      routeKey: "/echo/orbit/spaces/s1\0\0space\0orbit",
      conversationEntry: switched.conversationEntry,
      createEmpty: emptyTransient,
    });
    expect(transient).toEqual({
      routeKey: "/echo/orbit/spaces/s1\0\0space\0orbit",
      focused: null,
      conversationOpen: true,
    });
  });

  it("restores saved open/closed conversations on back/forward without reopening closed ones", () => {
    const visits = new Map<string, OrbitVisitRecord<TestTransient, string, string>>();
    // k1 was entered via switchConversation (echoOrbitConversation: true), then explicitly closed.
    visits.set("host:k1", {
      transient: {
        routeKey: "/echo/orbit/spaces/s1\0\0space\0orbit",
        focused: null,
        conversationOpen: false,
      },
      spaceTabOverride: "goals",
      goalBoardFace: null,
      conversationEntry: false,
    });
    // k2 is the same pathname on its board face with conversation opened.
    visits.set("host:k2", {
      transient: {
        routeKey: "/echo/orbit/spaces/s1\0\0space\0board",
        focused: null,
        conversationOpen: true,
      },
      spaceTabOverride: null,
      goalBoardFace: null,
      conversationEntry: false,
    });

    const onBoard: OrbitVisitDraft<TestTransient, string, string> = {
      entryKey: "host:k2",
      ...visits.get("host:k2")!,
    };

    // Back to k1: history.state.echoOrbitConversation is still true, but saved visit stays closed.
    const backToClosed = resolveOrbitVisitDraft({
      current: onBoard,
      entryKey: "host:k1",
      savedVisit: visits.get("host:k1"),
      liveConversationEntry: true,
      background: false,
    });
    expect(backToClosed.spaceTabOverride).toBe("goals");
    expect(backToClosed.conversationEntry).toBe(false);
    expect(
      resolveOrbitTransient({
        draftTransient: backToClosed.transient,
        routeKey: "/echo/orbit/spaces/s1\0\0space\0orbit",
        conversationEntry: backToClosed.conversationEntry,
        createEmpty: emptyTransient,
      }).conversationOpen,
    ).toBe(false);

    // Forward to k2: restores open conversation and non-entry back semantics.
    const forwardToBoard = resolveOrbitVisitDraft({
      current: backToClosed,
      entryKey: "host:k2",
      savedVisit: visits.get("host:k2"),
      liveConversationEntry: false,
      background: false,
    });
    expect(forwardToBoard.conversationEntry).toBe(false);
    expect(
      resolveOrbitTransient({
        draftTransient: forwardToBoard.transient,
        routeKey: "/echo/orbit/spaces/s1\0\0space\0board",
        conversationEntry: forwardToBoard.conversationEntry,
        createEmpty: emptyTransient,
      }).conversationOpen,
    ).toBe(true);
  });

  it("freezes the current visit while a modal keeps Orbit in the background", () => {
    const active: OrbitVisitDraft<TestTransient, string, string> = {
      entryKey: "host:k1",
      transient: { routeKey: "/echo/orbit\0\0root\0orbit", focused: "s1", conversationOpen: true },
      spaceTabOverride: null,
      goalBoardFace: null,
      conversationEntry: false,
    };
    expect(
      resolveOrbitVisitDraft({
        current: active,
        entryKey: "host:modal",
        savedVisit: undefined,
        liveConversationEntry: false,
        background: true,
      }),
    ).toBe(active);
  });

  it("preserves conversation state while clearing focus if a visit's routeKey shifts", () => {
    const shifted = resolveOrbitTransient({
      draftTransient: {
        routeKey: "/echo/orbit\0g-core\0cluster\0orbit",
        focused: "s1",
        conversationOpen: true,
      },
      routeKey: "/echo/orbit\0\0root\0orbit",
      conversationEntry: false,
      createEmpty: emptyTransient,
    });
    expect(shifted).toEqual({
      routeKey: "/echo/orbit\0\0root\0orbit",
      focused: null,
      conversationOpen: true,
    });
  });
});
