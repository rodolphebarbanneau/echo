import { afterEach, expect, it } from "vite-plus/test";
import type {
  EnvironmentId,
  FleetEvent,
  FleetEventId,
  ProjectId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { ActionFactory } from "./ActionFactory.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { analyzeLocalEvidence } from "./WorkerAnalysis.ts";
import { decisionState } from "./WorkerDependencies.ts";
import { workerAnswerTargets, workerQuestionContext } from "./WorkerQuestionHistory.ts";
import { itemKey } from "./WorkerReport.ts";
import { WorkerInbox } from "./WorkerInbox.ts";

const databases: OrchestrationDatabase[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function fixture(projectId?: ProjectId) {
  const database = new OrchestrationDatabase(":memory:");
  databases.push(database);
  const store = new OrchestrationStore(database, new ChangeFeed());
  const spaceId = store.createSpace({ actor: "test", name: "Planning", color: "#123" }).id;
  const environmentId = "local" as EnvironmentId;
  const threadId = "thread" as ThreadId;
  store.fleet.saveEnvironment("test", {
    environmentId,
    name: "Local",
    role: "worker",
    endpointUrl: "http://localhost",
    status: "connected",
    sessionSecretRef: "fixture",
    t3Version: null,
    scopes: ["orchestration:read", "orchestration:operate"],
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  if (projectId) store.addSpaceProject("test", spaceId, environmentId, projectId);
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const revision = store.getThreadAssignment(environmentId, threadId)!.revision;
  const inbox = new WorkerInbox(store, {
    hasEvent: () => false,
    enqueueWake: () => {},
  } as unknown as WakeDispatcher);
  function event(id: string, type: FleetEvent["type"], payload: FleetEvent["payload"]): FleetEvent {
    return {
      environmentId,
      threadId,
      type,
      runId: id as RunId,
      id: id as FleetEventId,
      dedupeKey: id,
      observedAt: "2026-03-01T00:00:00Z",
      processedAt: null,
      payload: { ...payload, spaceId, assignmentRevision: revision },
    };
  }
  function capture(id: string, latestReply: string, nativeOutput?: unknown) {
    const result = event(id, "run_settled", {
      latestReply,
      nativeOutput,
      projectId,
      status: "completed",
    });
    store.recordFleetEvent(result);
    inbox.capture(spaceId, result, "Travel planning");
    if (inbox.read(spaceId, id).analysis === "pending") {
      inbox.analysisResult(
        {
          kind: "analysis",
          source_id: id,
          space_id: spaceId,
          owner_revision: revision,
          attempts: 1,
          generation: 1,
        },
        result,
        analyzeLocalEvidence({
          spaceId,
          evidence: latestReply,
          signal: new AbortController().signal,
        }),
      );
    }
    return inbox.read(spaceId, id);
  }
  const stall = (id: string) => {
    database.db.prepare("UPDATE worker_result SET attempts=2 WHERE id=?").run(id);
    inbox.recover();
  };
  return { store, spaceId, environmentId, threadId, inbox, capture, event, stall };
}

it("resets automatic follow-ups for new work, never for a rephrased blocker or a replay", () => {
  const { store, environmentId, threadId, capture } = fixture();
  const managed = () => store.getManagedThread(environmentId, threadId)!;
  const followUp = () => store.upsertManagedThread("test", { ...managed(), autoFollowUps: 2 });
  const report = {
    version: 1,
    outcome: "blocked",
    summary: "The venue has not confirmed.",
    changes: [],
    verification: [],
    evidence: [{ key: "venue", description: "Venue confirmation missing" }],
    blockers: [],
    nextSteps: [],
    decisions: [],
  };
  followUp();
  capture("blocked", "", report);
  capture("paraphrase", "", {
    ...report,
    summary: "Waiting on the venue manager.",
    evidence: [{ key: "venue", description: "Still missing the venue confirmation" }],
  });
  capture("partial", "", {
    ...report,
    outcome: "partial",
    changes: [{ text: "No changes yet", evidenceKeys: [] }],
    verification: [{ text: "Not run", evidenceKeys: [] }],
  });
  capture("question", "Should I have the booking confirmed?");
  capture("blocked-prose", "I am still waiting for a verified booking.");
  capture("blocked-french", "Toujours bloqué, le dossier préparé attend une réponse.");
  expect(managed().autoFollowUps).toBe(2);

  const tentative = {
    ...report,
    outcome: "partial",
    changes: [
      { text: "Created a shortlist of three venues.", evidenceKeys: [] },
      { text: "Prepared a budget for each venue.", evidenceKeys: [] },
    ],
  };
  capture("shortlist", "", tentative);
  expect(managed().autoFollowUps).toBe(0);
  followUp();
  capture("another-blocker", "", report);
  capture("same-results", "", {
    ...tentative,
    summary: "The shortlist is ready, still no confirmation.",
    changes: tentative.changes.toReversed(),
    evidence: [{ key: "venue", description: "Waiting for coordinator" }],
  });
  capture("subset", "", {
    ...tentative,
    changes: [{ text: "PREPARED a budget for each venue!", evidenceKeys: [] }],
  });
  expect(managed().autoFollowUps).toBe(2);
  capture("verification", "", {
    ...tentative,
    verification: [{ text: "All three venues have wheelchair access.", evidenceKeys: [] }],
  });
  expect(managed().autoFollowUps).toBe(0);
  followUp();
  capture("draft", "J’ai rédigé le programme de la matinée.");
  expect(managed().autoFollowUps).toBe(0);
  followUp();
  capture("same-draft", "J’ai rédigé le programme de la matinée. En attente de la salle.");
  expect(managed().autoFollowUps).toBe(2);
  capture("checks", "Staging smoke test: 8/8 passed. Green, no follow-up needed.");
  expect(managed().autoFollowUps).toBe(0);
});

it("counts a newly drafted document once without treating its contents as a decision", () => {
  const { store, environmentId, threadId, capture } = fixture();
  const managed = () => store.getManagedThread(environmentId, threadId)!;
  const followUp = () => store.upsertManagedThread("test", { ...managed(), autoFollowUps: 2 });
  followUp();
  capture("writing", "Drafted the workshop agenda.");
  expect(managed().autoFollowUps).toBe(0);
  followUp();
  capture("replay", "Drafted the workshop agenda. Should you attend?");
  capture("sample", "Draft: We prepared a morning session. Should you attend?");
  expect(managed().autoFollowUps).toBe(2);
  expect(store.actions.listActions()).toHaveLength(0);
});

it.each([
  "I haven't verified the venue.",
  "I did not finish the booking. It is not confirmed or scheduled.",
  "Je n’ai toujours pas terminé le dossier.",
])("keeps the follow-up limit after negative progress: %s", (message) => {
  const { store, environmentId, threadId, capture } = fixture();
  const managed = () => store.getManagedThread(environmentId, threadId)!;
  store.upsertManagedThread("test", { ...managed(), autoFollowUps: 2 });
  capture("negative", message);
  expect(managed().autoFollowUps).toBe(2);
});

it("routes only the user's decision from concurrent worker reports and deduplicates replay", () => {
  const { store, capture } = fixture();
  const reports = [
    "Staging smoke test: 8/8 passed. Green, no follow-up needed.",
    "Pour l'atelier fictif : préférez-vous mardi matin ou jeudi soir ?",
    'Not modified: I have no file tools in this session. Paste into the draft: DRAFT (synthetic demo): "How do you normally schedule a meeting?"',
  ];
  for (const pass of ["initial", "replay"]) {
    const results = reports.map((text, i) => capture(pass + i, text));
    const actions = store.actions.listActions();
    expect(actions).toMatchObject([
      {
        kind: "input",
        ask: "préférez-vous mardi matin ou jeudi soir ?",
        summary: "Pour l'atelier fictif",
        sourceRef: "initial1",
      },
    ]);
    expect(
      results.flatMap((result) => result.items.filter((item) => item.kind === "decision")),
    ).toMatchObject([{ disposition: { kind: "action", reference: actions[0]!.id } }]);
  }
});

it("keeps precise question links across a grouped report, a subset replay and a closed choice", () => {
  const { store, spaceId, capture, inbox } = fixture();
  const report = {
    version: 1,
    outcome: "partial",
    summary: "Booking closes Friday.",
    changes: [],
    verification: [],
    evidence: [],
    blockers: [],
    nextSteps: [],
    decisions: [
      { key: "place", question: "Which city?", allowCustom: true, options: [], evidenceKeys: [] },
      {
        key: "flight",
        question: "Should I book a flight?",
        allowCustom: false,
        options: [
          { key: "yes", label: "Yes" },
          { key: "no", label: "No" },
        ],
        recommendation: { optionKey: "no", rationale: "The train is faster." },
        evidenceKeys: [],
      },
      {
        key: "train",
        question: "Which train?",
        allowCustom: true,
        options: [
          { key: "morning", label: "Morning" },
          { key: "evening", label: "Evening" },
        ],
        evidenceKeys: [],
      },
    ],
  };
  const { items } = capture("first", "Which city? Should I book a flight?", report);
  const [action] = store.actions.listActions();
  expect(action?.steps).toMatchObject([
    { id: items[0]!.id, kind: "text", question: "Which city?" },
    {
      id: items[1]!.id,
      kind: "choice",
      allowCustomAnswer: false,
      choices: [{ label: "Yes" }, { label: "No", recommended: true, hint: "The train is faster." }],
    },
    { id: items[2]!.id, kind: "choice", allowCustomAnswer: true },
  ]);
  expect(action?.summary).toBe(report.summary);
  expect(action?.evidence).toEqual([]);
  expect(items.slice(0, 3).every((item) => item.disposition?.reference === action?.id)).toBe(true);
  store.actions.updateAction("test", {
    ...action!,
    status: "resolved",
    resolution: {
      answers: { [items[0]!.id]: "Paris", [items[1]!.id]: "No", [items[2]!.id]: "Morning" },
    },
  });
  expect(decisionState(store, spaceId, action!.id, items[0]!.id)).toBe("ready");
  expect(decisionState(store, spaceId, action!.id, items[1]!.id)).toBe("stopped");
  const replay = capture("second", "Which city?");
  expect(replay.items[0]?.disposition?.reference).toBe(action?.id);
  const flight = capture("third", "Should I book a flight?");
  expect(flight.items[0]?.disposition?.reference).toBe(action?.id);
  expect(decisionState(store, spaceId, action!.id, flight.items[0]!.id)).toBe("stopped");
  const train = capture("fourth", "Which train ? Verify after selection.");
  expect(train.items[0]?.disposition?.reference).toBe(action?.id);
  expect(inbox.operationSource(spaceId, train.resultId, train.items[1]!.id)).toMatchObject({
    itemId: train.items[1]!.id,
  });
  expect(store.actions.listActions()).toHaveLength(1);

  const changed = capture("fifth", "", {
    ...report,
    decisions: [
      { ...report.decisions[1], allowCustom: true },
      { ...report.decisions[2], options: [{ key: "midday", label: "Midday" }] },
    ],
  });
  expect(changed.items[0]?.disposition?.reference).not.toBe(action?.id);
  expect(changed.items[1]?.disposition?.reference).toBe(changed.items[0]?.disposition?.reference);
  expect(store.actions.listActions()).toHaveLength(2);
});

function documentReport() {
  const options = [
    { key: "html", label: "HTML", consequence: "Keep live links." },
    { key: "pdf", label: "PDF", consequence: "Produce a print copy." },
  ];
  return {
    version: 1,
    outcome: "partial",
    summary: "The drafts are ready for a format decision.",
    changes: [],
    verification: [],
    blockers: [],
    evidence: [
      { key: "g1", description: "The guide has three example pages." },
      { key: "g2", description: "The glossary has a bilingual index." },
      { key: "other", description: "Unrelated planning note." },
    ],
    decisions: ["guide", "glossary"].map((key, i) => ({
      key,
      question: "Which format?",
      allowCustom: false,
      options: i ? [...options].reverse() : options,
      evidenceKeys: [i ? "g2" : "g1"],
    })),
    nextSteps: [
      { key: "a", text: "Prepare the guide.", dependsOn: ["guide"], evidenceKeys: [] },
      { key: "b", text: "Prepare the glossary.", dependsOn: ["glossary"], evidenceKeys: [] },
      {
        key: "c",
        text: "Compare the two documents.",
        dependsOn: ["guide", "glossary"],
        evidenceKeys: [],
      },
    ],
  };
}

it("keeps local document keys, exact prerequisites and authorized facts through capture and replay", () => {
  const { store, spaceId, capture, inbox, environmentId } = fixture();
  const report = documentReport();
  const { items } = capture("first", "```echo-report\n" + JSON.stringify(report) + "\n```", report);
  const [guide, glossary] = items;
  expect(guide!.id).not.toBe(glossary!.id);
  expect(items.filter((i) => i.kind === "decision")).toHaveLength(2);
  expect(items.filter((i) => i.kind === "task").map((i) => i.dependsOn)).toEqual([
    [guide!.id],
    [glossary!.id],
    [guide!.id, glossary!.id],
  ]);
  const [first] = store.actions.listActions();
  const original = store.actions.getAction(first!.id)!;
  expect(original.steps.map((s) => s.id)).toEqual([guide!.id, glossary!.id]);
  expect(original.effect).toBeNull();
  expect(JSON.stringify(original)).not.toContain("bilingual index");
  const contexts = workerQuestionContext(store, original);
  expect(contexts).toMatchObject([
    {
      stepId: guide!.id,
      facts: [report.evidence[0]!.description],
      consequences: [
        { label: "HTML", detail: "Keep live links." },
        { label: "PDF", detail: "Produce a print copy." },
      ],
    },
    { stepId: glossary!.id, facts: [report.evidence[1]!.description] },
  ]);
  expect(JSON.stringify(contexts)).not.toContain("Unrelated");
  const resolve = (answers: Record<string, string>) =>
    store.actions.updateAction("test", {
      ...original,
      status: "resolved",
      resolution: { answers },
    });
  resolve({ [guide!.id]: "HTML" });
  expect(decisionState(store, spaceId, original.id, guide!.id)).toBe("review");
  expect(decisionState(store, spaceId, original.id, glossary!.id)).toBe("review");
  resolve({ [glossary!.id]: "PDF", [guide!.id]: "HTML" });
  expect(workerQuestionContext(store, store.actions.getAction(original.id)!)).toEqual(contexts);
  for (const item of items.filter((i) => i.kind === "task"))
    expect(inbox.operationSource(spaceId, "first", item.id)).toMatchObject({ itemId: item.id });
  report.decisions.reverse();
  report.evidence.reverse();
  const replay = capture("second", "", report);
  expect(replay.items.slice(0, 2).map((i) => i.disposition)).toMatchObject([
    { reference: original.id, stepId: glossary!.id },
    { reference: original.id, stepId: guide!.id },
  ]);
  const subset = capture("third", "", {
    ...report,
    decisions: [{ ...report.decisions[0], key: "renamed" }],
    nextSteps: [],
  });
  expect(subset.items[0]?.disposition).toMatchObject({
    reference: original.id,
    stepId: glossary!.id,
  });
  expect(capture("fourth", "Which format?").items[0]).toMatchObject({
    kind: "review",
    suggestedKind: "decision",
  });
  expect(store.actions.listActions()).toHaveLength(1);
  store.fleet.saveEnvironment("test", {
    ...store.fleet.getEnvironment(environmentId)!,
    scopes: [],
  });
  expect(workerQuestionContext(store, original)).toEqual([]);
});

it("keeps decision context first, hides shared or private facts and drops the projection on project removal", () => {
  const projectId = "docs" as ProjectId;
  const { store, spaceId, capture, environmentId } = fixture(projectId);
  const report = documentReport();
  const context = "The deadline has moved to Tuesday.";
  const scoped = {
    ...report,
    evidence: [
      ...report.evidence,
      { key: "shared", description: report.summary },
      { key: "private", description: "Sign in to your account using your password." },
    ],
    decisions: [{ ...report.decisions[0]!, context, evidenceKeys: ["shared", "g1", "private"] }],
    nextSteps: [],
  };
  const result = capture("first", "", scoped);
  expect(result).not.toHaveProperty("decisionDetails");
  const original = store.actions.listActions()[0]!;
  expect(workerQuestionContext(store, original)).toMatchObject([
    { facts: [context, report.evidence[0]!.description] },
  ]);
  store.removeSpaceProject("test", spaceId, environmentId, projectId);
  expect(workerQuestionContext(store, original)).toEqual([]);
});

it("links a previous answer only for the same document when a worker supplies new constraints", () => {
  const { store, capture } = fixture();
  const report = documentReport();
  const submit = (id: string, context: string) =>
    capture(id, "", {
      ...report,
      decisions: [{ ...report.decisions[0]!, subject: "Guide", context }],
      nextSteps: [],
    });
  submit("first", "The printer accepts both file types.");
  const old = store.actions.listActions()[0]!;
  store.actions.updateAction("test", {
    ...old,
    status: "resolved",
    resolution: { answers: { [old.steps[0]!.id]: "HTML" } },
  });
  const update = "The printer no longer accepts HTML.";
  submit("second", update);
  const fresh = store.actions.listActions().find((a) => a.id !== old.id)!;
  expect(workerQuestionContext(store, fresh)).toMatchObject([
    {
      subject: "Guide",
      facts: [update, report.evidence[0]!.description],
      previous: {
        actionId: old.id,
        answer: "HTML",
        change: "The worker reported new information.",
      },
    },
  ]);
  expect(fresh.resolution).toBeNull();
});

it("routes identical prompts with no visible subject to coordinator review even with distinct keys", () => {
  const { store, capture } = fixture();
  const report = documentReport();
  report.decisions[1]!.evidenceKeys = ["g1"];
  const { items } = capture("first", "", report);
  expect(items.slice(0, 2)).toMatchObject([
    { kind: "review", suggestedKind: "decision" },
    { kind: "review", suggestedKind: "decision" },
  ]);
  expect(store.actions.listActions()).toHaveLength(0);
});

it.each(["open", "dismissed", "resolved", "snoozed"] as const)(
  "reuses the same verified guide decision while %s, then explains changed options",
  (status) => {
    const { store, capture } = fixture();
    const report = documentReport();
    const guide = {
      ...report.decisions[0]!,
      question: "Which format should I use for the guide?",
      subject: "Guide",
    };
    const submit = (id: string, decision: typeof guide) =>
      capture(id, "", { ...report, decisions: [decision], nextSteps: [] });
    submit("first", guide);
    const original = store.actions.listActions()[0]!;
    const stepId = original.steps[0]!.id;
    store.actions.updateAction("test", {
      ...original,
      status,
      ...(status === "resolved" ? { resolution: { answers: { [stepId]: "HTML" } } } : {}),
      ...(status === "snoozed" ? { snoozedUntil: "2100-01-01T00:00:00Z" } : {}),
    });
    const alternate = {
      ...guide,
      key: "another",
      question: "What format should the guide use?",
      options: [...guide.options].reverse(),
    };
    expect(submit("second", alternate).items[0]?.disposition).toMatchObject({
      reference: original.id,
      stepId,
    });
    expect(submit("third", guide).items[0]?.disposition).toMatchObject({
      reference: original.id,
      stepId,
    });
    expect(store.actions.listActions()).toHaveLength(1);
    expect(store.actions.getAction(original.id)?.status).toBe(status);
    submit("fourth", { ...alternate, options: [alternate.options[0]!] });
    const fresh = store.actions.listActions().find((a) => a.id !== original.id)!;
    expect(workerQuestionContext(store, fresh)[0]?.previous).toEqual({
      actionId: original.id,
      change: "The available choices changed.",
      ...(status === "resolved" ? { answer: "HTML" } : {}),
    });
    const other = submit("fifth", { ...guide, subject: "Glossary", evidenceKeys: ["g2"] });
    expect(other.items[0]?.disposition?.reference).not.toBe(original.id);
    expect(store.actions.listActions()).toHaveLength(3);
  },
);

it.each(["https://docs.example.com/", "C:\\Users\\author\\"])(
  "does not reuse answers when the only distinguishing evidence was withheld (%s)",
  (prefix) => {
    const { store, capture } = fixture();
    const report = documentReport();
    const submit = (id: string, document: string) =>
      capture(id, "", {
        ...report,
        evidence: [{ key: "g1", description: "Draft saved at " + prefix + document }],
        decisions: [{ ...report.decisions[0]!, options: [{ key: "html", label: "HTML" }] }],
        nextSteps: [],
      });
    submit("first", "guide");
    const previous = store.actions.listActions()[0]!;
    expect(previous.steps[0]?.workerContext).toBe(true);
    const context = workerQuestionContext(store, previous);
    expect(context).toMatchObject([{ redacted: true, facts: [] }]);
    expect(JSON.stringify(context)).not.toContain(prefix);
    store.actions.updateAction("test", {
      ...previous,
      status: "resolved",
      resolution: { answers: { [previous.steps[0]!.id]: "HTML" } },
    });
    const retry = submit("second", "glossary");
    expect(retry.items[0]).toMatchObject({ kind: "review", suggestedKind: "decision" });
    expect(retry.items[0]?.disposition?.reference).not.toBe(previous.id);
  },
);

it("does not mistake stripped draft headings for the same standalone question", () => {
  const { store, capture } = fixture();
  capture("first", "## Draft guide\nIntro paragraph.\n\nFor you:\nWhich format?");
  const previous = store.actions.listActions()[0]!;
  store.actions.updateAction("test", {
    ...previous,
    status: "resolved",
    resolution: { note: "PDF" },
  });
  const result = capture("second", "## Draft glossary\nTerm list.\n\nFor you:\nWhich format?");
  expect(result.items.find((item) => item.text === "Which format?")).toMatchObject({
    kind: "review",
    suggestedKind: "decision",
  });
  expect(result.items.some((item) => item.disposition?.reference === previous.id)).toBe(false);
});

it("routes distinct yes/no prompts independently even for the same subject and facts", () => {
  const { store, capture } = fixture();
  const report = documentReport();
  const submit = (id: string, question: string) =>
    capture(id, "", {
      ...report,
      decisions: [
        {
          ...report.decisions[0]!,
          subject: "Onboarding guide",
          question,
          options: [
            { key: "yes", label: "Yes" },
            { key: "no", label: "No" },
          ],
        },
      ],
      nextSteps: [],
    });
  const first = submit("first", "Include code examples?");
  const other = submit("second", "Publish externally?");
  expect(other.items[0]?.disposition?.kind).toBe("action");
  expect(other.items[0]?.disposition?.reference).not.toBe(first.items[0]?.disposition?.reference);
  expect(store.actions.listActions()).toHaveLength(2);
});

it("compares the original report context after a clarification and marks real summary changes", () => {
  const { store, capture } = fixture();
  const report = documentReport();
  const submit = (id: string, summary: string, question: string) =>
    capture(id, "", {
      ...report,
      summary,
      decisions: [{ ...report.decisions[0]!, question }],
      nextSteps: [],
    });
  const initial = "The draft is five pages.";
  submit("first", initial, "Which format should I use for the guide?");
  const first = store.actions.listActions()[0]!;
  store.actions.updateAction("test", {
    ...first,
    summary: "You can choose a digital or print edition.",
  });
  const replay = submit("second", initial, "which format should I use for the guide?");
  expect(replay.items[0]?.disposition?.reference).toBe(first.id);
  submit("third", "The draft grew to forty pages.", "Which format should I use for the guide?");
  const latest = store.actions.listActions().find((action) => action.id !== first.id)!;
  expect(workerQuestionContext(store, latest)).toMatchObject([
    {
      previous: { actionId: first.id, change: "The worker reported new information." },
    },
  ]);
});

it("uses the captured Project for absent event metadata and resolves a unique single-step replay", () => {
  const { store, capture, spaceId, environmentId } = fixture();
  const projectId = "docs" as ProjectId;
  store.addSpaceProject("test", spaceId, environmentId, projectId);
  const report = documentReport();
  const submit = (id: string) =>
    capture(id, "", { ...report, decisions: [report.decisions[0]!], nextSteps: [] });
  submit("first");
  const original = store.actions.listActions()[0]!;
  // Some older events omit the Project even though capture knows it.
  store.database.db
    .prepare(
      "INSERT INTO worker_capture (environment_id,thread_id,run_id,space_id,assignment_revision,role,project_id,observed_at,capture_state) " +
        "SELECT environment_id,thread_id,run_id,space_id,assignment_revision,'work',?,received_at,'complete' FROM worker_result WHERE id=?",
    )
    .run(projectId, "first");
  expect(workerQuestionContext(store, original)).toHaveLength(1);
  expect(workerAnswerTargets(store, original)?.get(original.steps[0]!.id)).toBe("guide");
  store.actions.updateAction("test", {
    ...original,
    status: "resolved",
    resolution: { answers: { [original.steps[0]!.id]: "HTML" } },
  });
  expect(decisionState(store, spaceId, original.id, itemKey("decision", "Which format?"))).toBe(
    "ready",
  );
  expect(decisionState(store, spaceId, original.id, itemKey("decision", "Which day?"))).toBe(
    "review",
  );
  expect(submit("second").items[0]?.disposition?.reference).toBe(original.id);
  store.removeSpaceProject("test", spaceId, environmentId, projectId);
  expect(workerQuestionContext(store, original)).toEqual([]);
  expect(workerAnswerTargets(store, original)).toBeNull();
});

it("never inherits a decision from a shared local key and a generic question alone", () => {
  const { store, capture } = fixture();
  const report = documentReport();
  const decisions = [{ ...report.decisions[0], evidenceKeys: [] }];
  const submit = (id: string, summary: string) =>
    capture(id, "", { ...report, decisions, nextSteps: [], summary });
  submit("first", "The guide is ready.");
  submit("second", "The glossary is ready.");
  expect(store.actions.listActions()).toHaveLength(2);
});

it("does not guess between two grouped choices with the same wording", () => {
  const { store, capture } = fixture();
  capture("first", "", {
    version: 1,
    outcome: "partial",
    summary: "Select outbound and return tickets.",
    changes: [],
    verification: [],
    evidence: [],
    blockers: [],
    nextSteps: [],
    decisions: ["morning", "evening"].map((key) => ({
      key,
      question: "Which train?",
      allowCustom: true,
      options: [{ key, label: key }],
      evidenceKeys: [],
    })),
  });
  const [group] = store.actions.listActions();
  expect(group?.steps).toHaveLength(2);
  const replay = capture("second", "Which train?");
  expect(replay.items[0]?.disposition?.reference).not.toBe(group?.id);
  expect(replay.items[0]).toMatchObject({ kind: "review", suggestedKind: "decision" });
  expect(store.actions.listActions()).toHaveLength(1);
});

it.each([true, false])(
  "keeps a single choice closed on a prose replay with allowCustom=%s",
  (allowCustom) => {
    const { store, capture } = fixture();
    const report = {
      version: 1,
      outcome: "partial",
      summary: "The venue needs a date.",
      changes: [],
      verification: [],
      evidence: [],
      blockers: [],
      nextSteps: [],
      decisions: [
        {
          key: "date",
          question: "Quelle date ?",
          allowCustom,
          options: [{ key: "mon", label: "Lundi" }],
          evidenceKeys: [],
        },
      ],
    };
    capture("first", "", report);
    const [original] = store.actions.listActions();
    store.actions.updateAction("test", { ...original!, status: "dismissed" });
    const replay = capture("second", "Quelle date?");
    expect(replay.items[0]?.disposition?.reference).toBe(original?.id);
    expect(store.actions.listActions()).toHaveLength(1);
    report.decisions[0]!.options.push({ key: "wed", label: "Mercredi" });
    capture("third", "", report);
    expect(store.actions.listActions()).toHaveLength(2);
  },
);

it("reissues questions after the original group and the individual action expire", () => {
  const { store, capture } = fixture();
  capture("first", "Which city? Which day?");
  for (const id of ["second", "third"]) {
    const [active] = store.actions.listActions({ status: "open" });
    store.actions.updateAction("test", { ...active!, status: "expired" });
    const replay = capture(id, "Which city?");
    const open = store.actions.listActions({ status: "open" });
    expect(open).toMatchObject([{ ask: "Which city?" }]);
    expect(open[0]?.id).not.toBe(active?.id);
    expect(replay.items[0]?.disposition?.reference).toBe(open[0]?.id);
  }
});

it.each([undefined, "booking" as ProjectId])(
  "shares private setup between capture and analysis for project %s",
  (projectId) => {
    const { store, capture } = fixture(projectId);
    const result = capture("first", "Blocked by missing credentials. Sign in required.");
    const actions = store.actions.listActions();
    expect(actions).toMatchObject([{ kind: projectId ? "approval" : "review", steps: [] }]);
    expect(result.items.filter((item) => item.kind === "blocker")).toMatchObject([
      { origin: "prose", disposition: { reference: actions[0]!.id } },
      { origin: "analysis", disposition: { reference: actions[0]!.id } },
    ]);
  },
);

it.each(["open", "manual", "dismissed", "expired", "other project"] as const)(
  "keeps late private setup updates scoped to the original proposal (%s)",
  (scenario) => {
    const project = "booking" as ProjectId;
    const { store, spaceId, environmentId, inbox, capture, event } = fixture(project);
    capture("first", "Blocked by missing credentials.");
    const original = store.actions.listActions()[0]!;
    expect(original).toMatchObject({ kind: "approval", threadId: null });
    const projectId = scenario === "other project" ? ("backup" as ProjectId) : project;
    if (projectId !== project) store.addSpaceProject("test", spaceId, environmentId, projectId);
    if (scenario === "manual")
      store.actions.updateAction("test", {
        ...original,
        status: "resolved",
        resolution: { optionId: "manual" },
      });
    if (scenario === "dismissed" || scenario === "expired")
      store.actions.updateAction("test", { ...original, status: scenario });
    // A later native projection can change the title, so a hash based on
    // the helper prompt alone cannot identify the original proposal.
    const update = {
      ...event("second", "run_settled", {
        projectId,
        status: "completed",
        latestReply: "Requires sign-in.",
      }),
      runId: "first" as RunId,
    };
    store.recordFleetEvent(update);
    inbox.capture(spaceId, update, "Renamed travel planner");
    const late = inbox
      .read(spaceId, "first")
      .items.find((item) => item.text === "Requires sign-in.");
    const reference = late?.disposition?.reference;
    expect(reference).toBeTruthy();
    const fresh = scenario === "expired" || scenario === "other project";
    expect(reference === original.id).toBe(!fresh);
    expect(store.actions.listActions()).toHaveLength(fresh ? 2 : 1);
  },
);

it("keeps a reused setup snoozed across new blockers in both extraction passes", () => {
  const { store, capture } = fixture();
  capture("first", "Blocked by missing credentials.");
  const setup = store.actions.listActions()[0]!;
  store.actions.updateAction("test", {
    ...setup,
    status: "snoozed",
    snoozedUntil: "2099-01-01T00:00:00Z",
  });
  const result = capture(
    "second",
    "Blocked by missing credentials. Requires sign-in. Production access is missing.",
  );
  const blockers = result.items.filter((item) => item.kind === "blocker");
  expect(blockers).toHaveLength(3);
  expect(blockers.every((item) => item.disposition?.reference === setup.id)).toBe(true);
  expect(store.actions.listActions()).toMatchObject([{ id: setup.id, status: "snoozed" }]);
});

it("resumes reading decisions after a blank line ends a draft", () => {
  const { store, capture } = fixture();
  const result = capture(
    "first",
    "Draft for the client:\r\nWhich date?\r\n\r\nShould I send the draft?",
  );
  expect(result.items.filter((item) => item.kind === "decision")).toMatchObject([
    { text: "Should I send the draft?" },
  ]);
  expect(store.actions.listActions()).toMatchObject([{ ask: "Should I send the draft?" }]);
});

it("keeps decisions to send a message separate from its recipient's questions", () => {
  const { store, capture } = fixture();
  capture(
    "first",
    [
      "Questions for the customer:",
      "Which plan would you prefer?",
      "",
      "Can I send the email to the customer?",
      "Veux-tu que j’envoie le message au client ?",
    ].join("\n"),
  );
  expect(store.actions.listActions()).toMatchObject([
    {
      summary: "",
      steps: [
        { question: "Can I send the email to the customer?" },
        { question: "Veux-tu que j’envoie le message au client ?" },
      ],
    },
  ]);
});

it("separates adjacent bold questions and suppresses answered ones", () => {
  const { store, capture } = fixture();
  capture("first", "**Which venue?** **Quel jour ?**");
  capture("second", "**Should I reserve a taxi?** No, a shuttle is included.");
  expect(store.actions.listActions()).toMatchObject([
    {
      summary: "",
      steps: [{ question: "Which venue?" }, { question: "Quel jour ?" }],
    },
  ]);
});

it("does not forward a question answered on the following line", () => {
  const { store, capture } = fixture();
  capture(
    "first",
    [
      "Should we reserve a table?",
      "Answer: No, dinner is included.",
      "Faut-il louer une voiture ?",
      "Réponse : Non, une navette est prévue.",
      "Quelle date ?",
      "Réponse :",
    ].join("\n"),
  );
  expect(store.actions.listActions()).toMatchObject([{ ask: "Quelle date ?", summary: "" }]);
});

it("keeps one snoozed recovery for consecutive stalled runs and resumes all outstanding work", () => {
  const { store, spaceId, capture, inbox, stall } = fixture();
  capture("first", "Verify the itinerary.");
  stall("first");
  const original = store.actions.listActions()[0]!;
  store.actions.updateAction("test", {
    ...original,
    status: "snoozed",
    snoozedUntil: "2099-01-01T00:00:00Z",
  });
  capture("second", "Check the reservation.");
  stall("second");
  const actions = store.actions.listActions();
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({ id: original.id, status: "snoozed", threadId: null });
  // Report names require a fresh ownership check and stay out of broad snapshots.
  expect(actions[0]!.evidence).toEqual([]);
  expect(inbox.recoveryPage(actions[0]!)).toMatchObject({
    reportCount: 2,
    unavailable: 0,
    status: "snoozed",
  });
  expect(inbox.pendingCount(spaceId)).toBe(0);
  inbox.resume(actions[0]!);
  expect(inbox.pendingCount(spaceId)).toBe(2);
});

it("does not ask a person to retry internal review bookkeeping for an empty success", () => {
  const { store, spaceId, capture, inbox, stall } = fixture();
  capture("first", "Done.");
  stall("first");
  expect(store.actions.listActions()).toEqual([]);
  expect(inbox.read(spaceId, "first").handledAt).toBeTruthy();
});

it("keeps a question outside a structured report for review and honors one explicit correction", () => {
  const { store, spaceId, capture, inbox } = fixture();
  const question = "Which format should I use?";
  const result = capture("first", question, {
    version: 1,
    outcome: "completed",
    summary: "The draft is ready.",
    changes: [],
    verification: [],
    evidence: [],
    blockers: [],
    nextSteps: [],
    decisions: [],
  });
  const review = result.items.find((item) => item.text === question)!;
  expect(review).toMatchObject({ kind: "review", suggestedKind: "decision" });
  expect(store.actions.listActions()).toHaveLength(0);
  const corrected = inbox.correct(
    spaceId,
    result.resultId,
    result.revision,
    "The user must select the output format.",
    [{ kind: "decision", start: 0, end: question.length }],
    [review.id],
  );
  expect(store.actions.listActions()).toMatchObject([{ ask: question }]);
  expect(() =>
    inbox.correct(
      spaceId,
      result.resultId,
      corrected.revision,
      "The user must select the output format.",
      [{ kind: "decision", start: 0, end: question.length }],
    ),
  ).toThrow(/already tracked/);
  expect(store.actions.listActions()).toHaveLength(1);
});

it("keeps a dismissed decision closed when a worker repeats it through a different channel", () => {
  const { store, capture } = fixture();
  capture("first", "Le dossier est prêt. Quel format utiliser ?");
  const original = store.actions.listActions()[0]!;
  expect(original.summary).toBe("Le dossier est prêt.");
  store.actions.updateAction("test", { ...original, status: "dismissed" });
  const replay = capture("second", "", {
    version: 1,
    outcome: "partial",
    summary: "Le dossier est prêt.",
    changes: [],
    verification: [],
    evidence: [],
    blockers: [],
    nextSteps: [],
    decisions: [
      {
        key: "format",
        question: "Quel format utiliser?",
        allowCustom: true,
        options: [],
        evidenceKeys: [],
      },
    ],
  });
  expect(replay.items[0]?.disposition?.reference).toBe(original.id);
  expect(store.actions.listActions()).toMatchObject([{ id: original.id, status: "dismissed" }]);
});

it("keeps the offered scope, labels and warnings of a native permission request", () => {
  const { store, event } = fixture();
  const factory = new ActionFactory(store);
  const action = factory.handleFleetEvent(
    event("permission", "needs_input", {
      requestId: "permission",
      kind: "approval",
      title: "Run the command?",
      options: [
        { id: "acceptAlways", label: "Always allow", hint: "Applies to future requests" },
        { id: "accept", label: "Allow once" },
        { id: "decline", label: "Deny" },
        { id: "acceptForSession", label: "Allow this session" },
        { id: "cancel", label: "Cancel" },
      ],
    }),
  );
  expect(action?.options.map((option) => option.id)).toEqual([
    "approve",
    "acceptForSession",
    "acceptAlways",
    "reject",
    "cancel",
  ]);
  expect(action?.options[2]).toMatchObject({
    id: "acceptAlways",
    label: "Always allow",
    hint: "Applies to future requests",
    effect: { decision: "acceptAlways" },
  });
  expect(action?.options[0]).toMatchObject({
    id: "approve",
    label: "Allow once",
    effect: { decision: "approve" },
  });
  expect(action?.effect).toMatchObject({ decision: "approve" });
  expect(action?.options.some((option) => option.recommended)).toBe(false);
  const restricted = factory.handleFleetEvent(
    event("restricted", "needs_input", {
      requestId: "restricted",
      kind: "approval",
      options: [
        { id: "custom", label: "Other" },
        { id: "accept", label: "Yes" },
      ],
    }),
  );
  expect(restricted).toMatchObject({ steps: [{ kind: "native" }], options: [], effect: null });
  const empty = factory.handleFleetEvent(
    event("empty", "needs_input", { requestId: "empty", kind: "approval", options: [] }),
  );
  expect(empty).toMatchObject({ steps: [{ kind: "native" }], options: [], effect: null });
  const omitted = factory.handleFleetEvent(
    event("omitted", "needs_input", { requestId: "omitted", kind: "approval" }),
  );
  expect(omitted?.options.map((option) => option.id)).toEqual(["approve", "reject"]);
});

it("omits repeated native step lines, approval titles and commands while keeping distinct context", () => {
  const { store, event } = fixture();
  const factory = new ActionFactory(store);
  const steps = [
    {
      id: "target",
      kind: "choice" as const,
      heading: "Target",
      question: "Which environment?",
      choices: [{ label: "Staging" }, { label: "Production" }],
    },
    {
      id: "region",
      kind: "text" as const,
      heading: "Region",
      question: "Which region?",
    },
  ];
  const wizardOnly = factory.handleFleetEvent(
    event("input-serialized", "needs_input", {
      requestId: "input-serialized",
      kind: "input",
      title: "Target",
      detail: "[Target] Which environment?\n[Region] Which region?",
      steps,
    }),
  );
  expect(wizardOnly?.summary).toBe("");
  expect(wizardOnly?.steps).toEqual(steps);
  const untrustedSteps = steps.map((step) => ({ ...step, workerContext: true }));
  const forged = factory.handleFleetEvent(
    event("input-forged", "needs_input", {
      requestId: "input-forged",
      kind: "input",
      title: "Target",
      steps: untrustedSteps,
    }),
  );
  expect(forged?.steps).toEqual(steps);
  expect(untrustedSteps[0]?.workerContext).toBe(true);
  // Previously persisted requests need the same repair without replacing the Action.
  store.actions.updateAction("test", { ...forged!, steps: untrustedSteps });
  expect(store.actions.getAction(forged!.id)?.steps).toEqual(steps);

  const wizardWithContext = factory.handleFleetEvent(
    event("input-context", "needs_input", {
      requestId: "input-context",
      kind: "input",
      title: "Target",
      detail: "Window closes at 18:00.\n\n[Target] Which environment?\n[Region] Which region?",
      steps,
    }),
  );
  expect(wizardWithContext?.summary).toBe("Window closes at 18:00.");

  const shortApproval = factory.handleFleetEvent(
    event("approval-short", "needs_input", {
      requestId: "approval-short",
      kind: "approval",
      title: "Run database tests?",
      detail: "Run database tests?\n\nVerify migration before release.",
      command: "pnpm test:db",
    }),
  );
  expect(shortApproval?.summary).toBe("Verify migration before release.");
  expect(shortApproval?.evidence).toMatchObject([{ kind: "command", command: "pnpm test:db" }]);

  const longCommand =
    "pnpm --filter @echo/server exec vitest run src/engine/WorkerDecisions.test.ts src/engine/WorkerReport.test.ts --reporter=verbose --bail=1 --pool=threads";
  expect(longCommand.length).toBeGreaterThan(140);
  const truncatedCommandApproval = factory.handleFleetEvent(
    event("approval-long-command", "needs_input", {
      requestId: "approval-long-command",
      kind: "approval",
      title: longCommand.slice(0, 140),
      detail: `${longCommand}\n\nVerify engine regressions.`,
      command: longCommand,
    }),
  );
  expect(truncatedCommandApproval?.summary).toBe("Verify engine regressions.");
  expect(truncatedCommandApproval?.evidence).toMatchObject([
    { kind: "command", command: longCommand },
  ]);

  const titleAndCommandOnly = factory.handleFleetEvent(
    event("approval-title-command", "needs_input", {
      requestId: "approval-title-command",
      kind: "approval",
      title: "Run tests",
      detail: "Run tests\n\npnpm test",
      command: "pnpm test",
    }),
  );
  expect(titleAndCommandOnly?.summary).toBe("");

  const longPrompt =
    "Allow the worker to update the staging deployment manifest in eu-west-1 and rotate the webhook signing key before restarting the background queues?";
  expect(longPrompt.length).toBeGreaterThan(140);
  const truncatedPromptApproval = factory.handleFleetEvent(
    event("approval-long-prompt", "needs_input", {
      requestId: "approval-long-prompt",
      kind: "approval",
      title: longPrompt.slice(0, 140),
      detail: `${longPrompt}\n\nNeeded before cutover.`,
      command: "kubectl apply -f staging.yaml",
    }),
  );
  expect(truncatedPromptApproval?.summary).toBe(`${longPrompt}\n\nNeeded before cutover.`);
});

it("strips dangling numbered, bulleted and markdown shells from worker context", () => {
  const { store, capture } = fixture();
  capture("numbered-only", "1. Which city?\n2. Which train?");
  capture("numbered-context", "Booking closes Friday.\n1. Which city?\n2. Which day?");
  capture("bullet-context", "Schedule is ready.\n- [ ] **Which route?**\n• Which seat?");
  capture("step-sentence", "Finished step 1.\nWhich hotel?");
  const actions = store.actions.listActions();
  const byRef = (ref: string) => actions.find((action) => action.sourceRef === ref);
  expect(byRef("numbered-only")?.summary).toBe("");
  expect(byRef("numbered-context")?.summary).toBe("Booking closes Friday.");
  expect(byRef("bullet-context")?.summary).toBe("Schedule is ready.");
  expect(byRef("step-sentence")?.summary).toBe("Finished step 1.");
});

it("does not turn rhetorical recap headings into user decisions", () => {
  const { store, capture } = fixture();
  const recapOnly = capture(
    "recap-only",
    [
      "## What did we change?",
      "Updated summary deduplication.",
      "",
      "## How did I verify this?",
      "Ran unit and browser tests.",
      "",
      "### Which files did we modify?",
      "Only ActionFactory.ts and ActionView.logic.ts.",
      "",
      "**What I changed?**",
      "Cleaned repeated approval details.",
    ].join("\n"),
  );
  expect(recapOnly.items.filter((item) => item.kind === "decision")).toEqual([]);
  expect(store.actions.listActions()).toEqual([]);

  const recapWithQuestion = capture(
    "recap-with-question",
    [
      "## What did we change?",
      "Updated summary deduplication.",
      "",
      "## How did I verify this?",
      "Ran unit tests.",
      "",
      "How should we verify the release?",
    ].join("\n"),
  );
  expect(recapWithQuestion.items.filter((item) => item.kind === "decision")).toMatchObject([
    { text: "How should we verify the release?" },
  ]);
  expect(store.actions.listActions()).toMatchObject([{ ask: "How should we verify the release?" }]);
});
