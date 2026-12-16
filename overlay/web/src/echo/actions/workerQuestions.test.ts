import {
  emptyEchoState,
  threadAssignmentKey,
  managedThreadKey,
  type EchoClientState,
} from "@echo/client/sync";
import type {
  Action,
  ActionId,
  ActionStep,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  Space,
  SpaceId,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
} from "@echo/contracts";
import { describe, it, expect } from "vite-plus/test";
import { choiceValue } from "./actionSteps";
import {
  quickWorkerStep,
  workerChoiceNotes,
  workerFactPreview,
  workerQuestionAccess,
} from "./workerQuestions";

const spaceId = "docs" as SpaceId;
const environmentId = "local" as EnvironmentId;
const threadId = "writer" as ThreadId;
const ref = { environmentId, threadId };
const step: ActionStep = {
  id: "format",
  kind: "choice",
  heading: "Guide",
  question: "Which format?",
  workerContext: true,
  choices: [{ label: "PDF", value: " p-1 " }, { label: "HTML" }],
};
const action: Action = {
  id: "question" as ActionId,
  ...ref,
  spaceId,
  status: "open",
  source: "engine",
  sourceRef: "report",
  kind: "input",
  dedupeKey: "report-question:guide",
  steps: [step],
  effect: null,
  ask: step.question,
  checkId: null,
  rank: 1,
  summary: "Guide ready",
  options: [],
  recommendation: null,
  evidence: [],
  payloadDigest: null,
  snoozedUntil: null,
  resolvedBy: null,
  resolution: null,
  undo: null,
  createdAt: "2026-03-08T01:00:00Z" as IsoDateTime,
  resolvedAt: null,
};

function sourceState(): EchoClientState {
  return {
    ...emptyEchoState(),
    actions: new Map([[action.id, action]]),
    spaces: new Map([[spaceId, { id: spaceId, status: "active" } as Space]]),
    environments: new Map([
      [environmentId, { environmentId, status: "connected", role: "master" } as FleetEnvironment],
    ]),
    threadAssignments: new Map([
      [
        threadAssignmentKey(environmentId, threadId),
        { ...ref, spaceId, source: "worker", revision: 1 },
      ],
    ]),
    managedThreads: new Map([
      [
        managedThreadKey(environmentId, threadId),
        {
          ...ref,
          spaceId,
          managed: true,
          launchedByEcho: true,
          purpose: "work",
          autoFollowUps: 0,
          reviewRound: 0,
        },
      ],
    ]),
  };
}

describe("worker question context", () => {
  it("drops access on removal, goal unlinking, pause and connection loss", () => {
    const state = sourceState();
    const managedKey = workerQuestionAccess(state, action);
    expect(managedKey).toBeTruthy();
    expect(workerQuestionAccess({ ...state, environments: new Map() }, action)).toBeNull();
    const unmanaged = { ...state, managedThreads: new Map() };
    expect(workerQuestionAccess(unmanaged, action)).toBeNull();
    const goalId = "goal" as GoalId;
    const checkId = "check" as GoalCheckId;
    const linkId = "link" as ThreadLinkId;
    const linked: EchoClientState = {
      ...unmanaged,
      goals: new Map([[goalId, { id: goalId, spaceId, status: "active" } as Goal]]),
      checks: new Map([[checkId, { id: checkId, goalId, status: "active" } as GoalCheck]]),
      links: new Map([
        [
          linkId,
          { id: linkId, ...ref, checkId, role: "works_for", status: "linked" } as ThreadLink,
        ],
      ]),
    };
    expect(workerQuestionAccess(linked, action)).toBeTruthy();
    expect(workerQuestionAccess(linked, action)).not.toEqual(managedKey);
    expect(workerQuestionAccess({ ...linked, links: new Map() }, action)).toBeNull();
    expect(workerQuestionAccess({ ...linked, checks: new Map() }, action)).toBeNull();
    expect(
      workerQuestionAccess(
        {
          ...linked,
          goals: new Map([[goalId, { id: goalId, spaceId, status: "paused" } as Goal]]),
        },
        action,
      ),
    ).toBeNull();
  });

  it("invalidates earlier answers when the original question reopens", () => {
    const state = sourceState();
    const prior: Action = {
      ...action,
      id: "first" as ActionId,
      status: "resolved",
      resolvedAt: "2026-03-09T01:00:00Z" as IsoDateTime,
    };
    const before = { ...state, actions: new Map([[prior.id, prior]]) };
    const after = {
      ...state,
      actions: new Map<ActionId, Action>([
        [prior.id, { ...prior, status: "open", resolvedAt: null }],
      ]),
    };
    expect(workerQuestionAccess(before, action)).not.toEqual(workerQuestionAccess(after, action));
  });

  it("allows exact values on single public worker questions only", () => {
    expect(choiceValue(quickWorkerStep(action)!.choices![0]!)).toBe(" p-1 ");
    expect(
      quickWorkerStep({
        ...action,
        steps: [{ ...step, workerContext: false, allowCustomAnswer: false }],
      }),
    ).toBeDefined();
    expect(quickWorkerStep({ ...action, steps: [step, step] })).toBeUndefined();
    expect(quickWorkerStep({ ...action, source: "t3_request" })).toBeUndefined();
    expect(quickWorkerStep({ ...action, status: "resolved" })).toBeUndefined();
    expect(quickWorkerStep({ ...action, steps: [{ ...step, kind: "secret" }] })).toBeUndefined();
  });

  it("keeps supplied consequences distinct from recommendation rationale", () => {
    const context = {
      stepId: step.id,
      facts: [],
      consequences: [{ label: "PDF", detail: "Fix page numbers." }],
    };
    expect(
      workerChoiceNotes(
        { label: "PDF", recommended: true, hint: "The index uses page numbers." },
        context,
      ),
    ).toEqual({
      consequence: "Fix page numbers.",
      description: "The index uses page numbers.",
      rationale: true,
    });
    expect(
      workerChoiceNotes({ label: "PDF", recommended: true, hint: "Fix page numbers." }, context)
        .description,
    ).toBeUndefined();
    expect(workerChoiceNotes({ label: "HTML" }, context).consequence).toBeUndefined();
  });

  it("preserves long identifiers and complete emoji when previewing facts", () => {
    expect(workerFactPreview("Report " + "x".repeat(240))).toBe("Report " + "x".repeat(193) + "…");
    expect(workerFactPreview("a".repeat(199) + "😀" + "b".repeat(40))).toBe(
      "a".repeat(199) + "😀…",
    );
    expect(workerFactPreview("😀".repeat(130))).toBe("😀".repeat(130));
  });
});
