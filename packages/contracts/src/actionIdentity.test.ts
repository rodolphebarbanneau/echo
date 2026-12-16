import { describe, expect, it } from "vite-plus/test";
import type { Action, ActionStep } from "./action.ts";
import type { ActionId, IsoDateTime, SpaceId, ThreadId } from "./ids.ts";
import {
  countActionGraphemes,
  deriveProviderInputAsk,
  formatProviderInputTitle,
  formatResolvedAnswersSummary,
  isPlaceholderStepHeading,
  matchesActionSearch,
  normalizeProviderInputAction,
  publicActionStepSearchTerms,
  publicActionResolution,
  stepDisplayLabel,
} from "./actionIdentity.ts";

function makeInputAction(overrides: Partial<Action> = {}): Action {
  return {
    id: "act_1" as ActionId,
    spaceId: "space_1" as SpaceId,
    checkId: null,
    environmentId: null,
    threadId: "thread_guide" as ThreadId,
    source: "t3_request",
    sourceRef: "req_1",
    dedupeKey: "dk_1",
    kind: "input",
    rank: 1,
    ask: "Question",
    summary: "",
    options: [],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-06-01T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

describe("actionIdentity (#32)", () => {
  it("recognizes bare, numbered, and localized placeholders while keeping meaningful headings", () => {
    for (const heading of [
      "",
      "Question",
      "question 1",
      "Question 2 of 4",
      "Questions",
      "Step 1",
      "Step 2/3",
      "Prompt",
      "Input",
      "User input",
      "Worker needs input",
      "Étape 1",
      "Etape 2 sur 3",
      "Frage 1",
      "Schritt 2 von 4",
      "Pregunta 1",
      "Paso 2",
      "Pergunta 1",
      "Domanda 1",
      "Pytanie 1",
      "Fråga 1",
      "Вопрос 1",
      "質問1",
      "質問 ２",
      "ステップ 1",
      "질문 1",
      "问题 1",
      "第2题",
      "#1",
    ]) {
      expect(isPlaceholderStepHeading(heading), heading).toBe(true);
    }

    for (const heading of [
      "Target",
      "Traffic",
      "Q1",
      "Q2",
      "Release cadence",
      "Question about pricing",
      "Stepwise rollout",
      "Input format",
    ]) {
      expect(isPlaceholderStepHeading(heading), heading).toBe(false);
    }
  });

  it("derives safe per-step labels and never promotes secret or native prompts", () => {
    const bare: ActionStep = {
      id: "s1",
      kind: "choice",
      heading: "Question",
      question: "Include guide examples?",
      choices: [{ label: "Yes", value: "yes" }],
    };
    const localized: ActionStep = {
      id: "s2",
      kind: "text",
      heading: "Frage 2",
      question: "Share a preview?",
    };
    const custom: ActionStep = {
      id: "s3",
      kind: "choice",
      heading: "Target",
      question: "Which cluster should receive the rollout?",
      choices: [{ label: "Canary" }],
    };
    const secret: ActionStep = {
      id: "s4",
      kind: "secret",
      heading: "Question",
      question: "Paste production API key",
    };
    const nativeStep: ActionStep = {
      id: "s5",
      kind: "native",
      heading: "Worker question",
      question: "Internal native prompt that must stay hidden",
    };

    expect(stepDisplayLabel(bare)).toBe("Include guide examples?");
    expect(stepDisplayLabel(localized)).toBe("Share a preview?");
    expect(stepDisplayLabel(custom)).toBe("Target");
    expect(stepDisplayLabel(secret)).toBe("Private step");
    expect(stepDisplayLabel(secret)).not.toContain("API key");
    expect(stepDisplayLabel(nativeStep)).toBe("Worker question");
    expect(stepDisplayLabel(nativeStep)).not.toContain("must stay hidden");
  });

  it("formats single-step and multi-step provider titles consistently with bounded length", () => {
    const guideSteps: ActionStep[] = [
      {
        id: "examples",
        kind: "choice",
        heading: "Question",
        question: "Include guide examples?",
        choices: [
          { label: "Yes", value: "opt_yes" },
          { label: "No", value: "opt_no" },
        ],
      },
      {
        id: "preview",
        kind: "choice",
        heading: "Question",
        question: "Share a preview?",
        choices: [
          { label: "Yes", value: "prev_yes" },
          { label: "No", value: "prev_no" },
        ],
      },
    ];
    const glossarySteps: ActionStep[] = [
      {
        id: "terms",
        kind: "choice",
        heading: "Question",
        question: "Keep glossary terms alphabetically sorted?",
        choices: [{ label: "Yes" }, { label: "No" }],
      },
      {
        id: "links",
        kind: "choice",
        heading: "Question",
        question: "Link glossary entries to overview?",
        choices: [{ label: "Yes" }, { label: "No" }],
      },
    ];

    expect(formatProviderInputTitle(guideSteps, { subject: "Guide review" })).toBe(
      "Guide review · Include guide examples? + 1 more",
    );
    expect(formatProviderInputTitle(glossarySteps, { subject: "Glossary draft" })).toBe(
      "Glossary draft · Keep glossary terms alphabetically sorted? + 1 more",
    );
    expect(formatProviderInputTitle(guideSteps, { subject: "Untitled thread" })).toBe(
      "Include guide examples? + 1 more",
    );
    expect(formatProviderInputTitle(guideSteps, { subject: null })).toBe(
      "Include guide examples? + 1 more",
    );
    expect(formatProviderInputTitle(guideSteps, { subject: "Sign in with your API key" })).toBe(
      "Include guide examples? + 1 more",
    );

    // Long 491-character single prompt is bounded cleanly.
    const longPrompt =
      "Please confirm which release guide sections should be updated before publishing the alpha summary, including the migration checklist, troubleshooting notes, architecture overview, upgrade steps, workspace permissions, notification defaults, and sidebar layout examples for both English and French readers across desktop and browser sessions so every reviewer can inspect the exact scope before sign-off and avoid repeating manual checks across the remaining staging validation milestones?";
    expect(longPrompt.length).toBeGreaterThanOrEqual(480);
    const singleLong = formatProviderInputTitle([
      { kind: "text", heading: "Question", question: longPrompt },
    ]);
    expect(singleLong).not.toBeNull();
    expect(countActionGraphemes(singleLong!)).toBeLessThanOrEqual(121);
    expect(singleLong!.endsWith("…")).toBe(true);

    // Secret or native-only forms never promote prompt text into titles.
    expect(
      formatProviderInputTitle([
        guideSteps[0]!,
        { id: "sec", kind: "secret", heading: "Token", question: "Enter token" },
      ]),
    ).toBeNull();
  });

  it("upgrades restored placeholder and single-step asks while keeping custom titles intact", () => {
    const steps: ActionStep[] = [
      { id: "target", kind: "choice", heading: "Target", question: "Which cluster?", choices: [] },
      { id: "window", kind: "choice", heading: "Window", question: "Which window?", choices: [] },
    ];
    const legacyPlaceholder = makeInputAction({ ask: "Question", steps });
    const legacySingleStepHeading = makeInputAction({ ask: "Target", steps });
    const subjectlessDerived = makeInputAction({ ask: "Target + 1 more", steps });
    const custom = makeInputAction({ ask: "Release rollout plan", steps });

    expect(deriveProviderInputAsk(legacyPlaceholder, { subject: "Release train" })).toBe(
      "Release train · Target + 1 more",
    );
    expect(deriveProviderInputAsk(legacySingleStepHeading, { subject: "Release train" })).toBe(
      "Release train · Target + 1 more",
    );
    expect(normalizeProviderInputAction(subjectlessDerived, { subject: "Release train" }).ask).toBe(
      "Release train · Target + 1 more",
    );
    expect(deriveProviderInputAsk(custom, { subject: "Release train" })).toBe(
      "Release rollout plan",
    );
    const renamed = makeInputAction({ ask: "Draft · Target + 1 more", steps });
    expect(deriveProviderInputAsk(renamed, { subject: "Release train" })).toBe(
      "Release train · Target + 1 more",
    );
    const single = makeInputAction({
      steps: [{ id: "day", kind: "text", heading: "Question", question: "Which day?" }],
    });
    expect(deriveProviderInputAsk(single, { subject: "Release train" })).toBe(
      "Release train · Which day?",
    );
    expect(deriveProviderInputAsk(single, { subject: "Which day?" })).toBe("Which day?");
  });

  it("formats resolved public step answers by question label and excludes private or unmapped answers", () => {
    const resolved = makeInputAction({
      status: "resolved",
      resolvedBy: "user",
      steps: [
        {
          id: "q1",
          kind: "choice",
          heading: "Question",
          question: "Include guide examples?",
          choices: [
            { label: "Yes", value: "opt_yes" },
            { label: "No", value: "opt_no" },
          ],
        },
        {
          id: "q2",
          kind: "choice",
          heading: "Question",
          question: "Share a preview?",
          choices: [
            { label: "Yes", value: "prev_yes" },
            { label: "No", value: "prev_no" },
          ],
        },
        {
          id: "q3",
          kind: "secret",
          heading: "Secret",
          question: "Enter secret token",
        },
      ],
      resolution: {
        answers: {
          q1: "opt_yes",
          q2: "prev_no",
          q3: "super-secret-value",
          unmapped_hidden: "hidden-data",
        },
      },
    });

    const summary = formatResolvedAnswersSummary(resolved);
    expect(summary).toBe("Include guide examples? → Yes · Share a preview? → No");
    expect(summary).not.toContain("super-secret-value");
    expect(summary).not.toContain("hidden-data");
  });

  it("matches later public steps in search before and after submission without indexing private content", () => {
    const openForm = makeInputAction({
      ask: "Question",
      steps: [
        {
          id: "s1",
          kind: "choice",
          heading: "Question",
          question: "Include guide examples?",
          choices: [{ label: "Yes", value: "opaque_yes_val" }],
        },
        {
          id: "s2",
          kind: "choice",
          heading: "Question",
          question: "Share a preview with beta testers?",
          choices: [{ label: "Only internal", value: "opaque_internal" }],
        },
      ],
    });
    const resolvedForm = makeInputAction({
      ...openForm,
      status: "resolved",
      resolvedBy: "user",
      resolution: {
        answers: {
          s1: "opaque_yes_val",
          s2: "opaque_internal",
          hidden_extra: "unindexed-secret",
        },
      },
    });
    const privateForm = makeInputAction({
      ask: "Finish private setup in worker thread",
      steps: [
        {
          id: "sec",
          kind: "secret",
          heading: "Private",
          question: "Enter Vault password for prod",
        },
        {
          id: "nat",
          kind: "native",
          heading: "Native",
          question: "Native-only confirmation detail",
        },
      ],
      status: "resolved",
      resolution: {
        note: "never-index-private-note",
        answers: { sec: "vault-pass-123" },
      },
    });

    expect(publicActionStepSearchTerms(openForm)).toContain("Share a preview with beta testers?");
    expect(matchesActionSearch(openForm, "beta testers", { threadTitle: "Guide review" })).toBe(
      true,
    );
    expect(matchesActionSearch(resolvedForm, "beta testers", { threadTitle: "Guide review" })).toBe(
      true,
    );
    expect(matchesActionSearch(resolvedForm, "Only internal")).toBe(true);
    expect(matchesActionSearch(resolvedForm, "unindexed-secret")).toBe(false);
    expect(matchesActionSearch(openForm, "opaque_internal")).toBe(false);

    expect(publicActionStepSearchTerms(privateForm)).toEqual([]);
    expect(matchesActionSearch(privateForm, "Vault password")).toBe(false);
    expect(matchesActionSearch(privateForm, "Native-only confirmation")).toBe(false);
    expect(matchesActionSearch(privateForm, "vault-pass-123")).toBe(false);
    expect(matchesActionSearch(privateForm, "never-index-private-note")).toBe(false);
  });

  it("only indexes public siblings in mixed forms and ignores manual setup text", () => {
    const mixed = makeInputAction({
      ask: "Legacy subject",
      summary: "Private summary",
      options: [{ id: "approve", label: "Private option" }],
      steps: [
        { id: "region", kind: "text", heading: "Region", question: "Deployment location?" },
        { id: "sensitive", kind: "secret", heading: "Hidden heading", question: "Hidden prompt" },
      ],
      resolution: {
        answers: { region: "Lisbon", sensitive: "410283", unknown: "751982" },
        note: "Sensitive note",
        savedRule: "Sensitive rule",
        rationale: "Sensitive reason",
        sideChatNote: "Sensitive comment",
      },
    });
    expect(publicActionResolution(mixed)).toEqual({ answers: { region: "Lisbon" } });
    for (const q of ["legacy", "private", "hidden", "sensitive", "410283", "751982"]) {
      expect(matchesActionSearch(mixed, q), q).toBe(false);
    }
    expect(matchesActionSearch(mixed, "location")).toBe(true);
    expect(matchesActionSearch(mixed, "Lisbon")).toBe(true);
    const manual = makeInputAction({ ...mixed, source: "engine", dedupeKey: "handoff:auth" });
    expect(matchesActionSearch(manual, "location")).toBe(false);
    expect(matchesActionSearch(manual, "Lisbon")).toBe(false);
    expect(matchesActionSearch(manual, "Guide", { projectName: "Guide" })).toBe(true);
    expect(publicActionResolution(manual)).toEqual({});
  });

  it("does not promote or index private text from earlier unmarked prompts", () => {
    const legacy = makeInputAction({
      ask: "Enter your PIN",
      summary: "password=omitted",
      steps: [{ id: "q", kind: "text", heading: "Question", question: "Enter your PIN" }],
      resolution: { answers: { q: "410283" } },
    });
    expect(formatProviderInputTitle(legacy.steps)).toBeNull();
    expect(stepDisplayLabel(legacy.steps[0]!)).toBe("Private step");
    expect(formatResolvedAnswersSummary(legacy)).toBeNull();
    expect(publicActionStepSearchTerms(legacy)).toEqual([]);
    for (const q of ["PIN", "omitted", "410283"]) {
      expect(matchesActionSearch(legacy, q), q).toBe(false);
    }
  });
});
