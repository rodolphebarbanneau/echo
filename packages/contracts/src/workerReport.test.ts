import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { describe, expect, it } from "vite-plus/test";
import { authenticationReport as sample } from "./workerReport.fixture.ts";
import {
  WORKER_REPORT_JSON_SCHEMA,
  isRepeatedDecisionText,
  validateWorkerReport,
  workerReportSubmissionProblem,
} from "./workerReport.ts";

describe("Worker report v1", () => {
  it("compiles using the pinned T3 runOutput compiler with untrusted patterns disabled", () => {
    const schema = SchemaRepresentation.fromJsonSchemaDocument(
      JsonSchema.fromSchemaDraft2020_12(WORKER_REPORT_JSON_SCHEMA),
    ) as Schema.Codec<unknown>;
    const decode = Schema.decodeUnknownOption(schema, { onExcessProperty: "error" });
    expect(JSON.stringify(WORKER_REPORT_JSON_SCHEMA).length).toBeLessThan(32_000);
    expect(decode(sample)._tag).toBe("Some");
    expect(decode({ ...sample, spaceId: "forged" })._tag).toBe("None");
    expect(validateWorkerReport(sample)).toEqual({ ok: true, report: sample });
    expect(
      workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, JSON.stringify(sample)),
    ).toBeNull();
    expect(workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, "💡".repeat(9000))).toMatch(
      /32 KiB/,
    );
    expect(workerReportSubmissionProblem({ title: "other" }, "{}")).toBeNull();
  });

  it("rejects unknown fields, incomplete reports, malformed choices and invalid dependencies", () => {
    const [decision] = sample.decisions;
    const [step, deploy] = sample.nextSteps;
    for (const changes of [
      { version: 2 },
      { outcome: "verified" },
      { summary: "  " },
      { summary: "🍵".repeat(551) },
      { threadId: "claimed" },
      { evidence: [{ ...sample.evidence[0], path: "other-project" }] },
      { changes: [{ text: "Redacted", evidenceKeys: ["unknown"] }] },
      { decisions: [{ ...decision, options: [], allowCustom: false }] },
      { decisions: [{ ...decision, key: "a/b" }] },
      { decisions: [{ ...decision, key: "access" }] },
      {
        decisions: [
          {
            ...decision,
            options: [decision.options[0], { ...decision.options[1], label: "7 DAYS " }],
          },
        ],
      },
      {
        decisions: [
          { ...decision, options: [decision.options[0], { ...decision.options[1], key: "week" }] },
        ],
      },
      {
        decisions: [
          {
            ...decision,
            options: Array.from({ length: 7 }, (_, i) => ({ key: String(i), label: String(i) })),
          },
        ],
      },
      {
        decisions: [
          { ...decision, recommendation: { optionKey: "invalid", rationale: "No evidence" } },
        ],
      },
      { nextSteps: [{ ...step, dependsOn: ["unknown"] }] },
      {
        nextSteps: [
          { ...step, dependsOn: [deploy.key] },
          { ...deploy, dependsOn: [step.key] },
        ],
      },
      { nextSteps: [], blockers: undefined },
      { changes: Array.from({ length: 20 }, () => ({ text: "🍵".repeat(500), evidenceKeys: [] })) },
    ])
      expect(validateWorkerReport({ ...sample, ...changes }).ok).toBe(false);
    for (const value of [null, {}, false, [], { version: 1, outcome: "completed" }]) {
      expect(validateWorkerReport(value).ok).toBe(false);
    }
  });

  it("accepts free-form questions and retains item 33 for paging", () => {
    const report = {
      ...sample,
      decisions: [{ ...sample.decisions[0], options: [] }],
      nextSteps: Array.from({ length: 33 }, (_, i) => ({
        ...sample.nextSteps[0],
        key: "step" + i,
      })),
    };
    expect(validateWorkerReport(report)).toEqual({ ok: true, report });
  });

  it("keeps wire compatibility for legacy v1 reports while enforcing decision context and option consequences on new submissions", () => {
    const legacy = {
      ...sample,
      decisions: [
        {
          key: "day",
          question: "Which day?",
          options: [
            { key: "mon", label: "Monday" },
            { key: "thu", label: "Thursday" },
          ],
          allowCustom: false,
          evidenceKeys: [],
        },
      ],
      nextSteps: [],
    };
    // Pre-existing v1 records without context/consequence still decode cleanly at intake.
    expect(validateWorkerReport(legacy)).toEqual({ ok: true, report: legacy });

    // New worker submissions must provide decision context and each option's consequence.
    expect(
      workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, JSON.stringify(legacy)),
    ).toMatch(/decision context/i);

    const missingConsequence = {
      ...legacy,
      decisions: [
        {
          ...legacy.decisions[0],
          context:
            "The draft is approved and review is complete; publication planning is blocked until a target date is chosen.",
        },
      ],
    };
    expect(
      workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, JSON.stringify(missingConsequence)),
    ).toMatch(/consequence/i);

    // Prose-quality rules apply at submission only. Never invalidate the other
    // work or dependencies in a wire-compatible historical report.
    const baseDecision = sample.decisions[0];
    for (const bad of [
      { summary: "How long should sessions last?" },
      { summary: "How long should sessions last? 7 days / 30 days" },
      { decisions: [{ ...baseDecision, subject: "How long should sessions last?" }] },
      { decisions: [{ ...baseDecision, context: "How long should sessions last?" }] },
      {
        decisions: [
          {
            ...baseDecision,
            options: [
              { ...baseDecision.options[0], consequence: "7 days." },
              baseDecision.options[1],
            ],
          },
        ],
      },
      {
        decisions: [
          {
            ...baseDecision,
            recommendation: { optionKey: "week", rationale: "7 days" },
          },
        ],
      },
      {
        decisions: [
          {
            ...baseDecision,
            recommendation: {
              optionKey: "week",
              rationale: baseDecision.options[0].consequence,
            },
          },
        ],
      },
    ]) {
      const historical = { ...sample, ...bad };
      expect(validateWorkerReport(historical)).toEqual({ ok: true, report: historical });
      expect(
        workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, JSON.stringify(historical)),
      ).toMatch(/summary|subject|context|consequence|rationale/i);
    }

    // Multiple decisions require distinct per-decision context rather than copying the shared summary.
    const multiSharedContext = {
      ...sample,
      decisions: [
        { ...baseDecision, key: "d1", context: sample.summary },
        { ...baseDecision, key: "d2", question: "Which region?", context: sample.summary },
      ],
      nextSteps: [],
    };
    expect(
      workerReportSubmissionProblem(WORKER_REPORT_JSON_SCHEMA, JSON.stringify(multiSharedContext)),
    ).toMatch(/distinct context/i);
  });

  it("requires a reader-visible distinction between repeated sibling decisions", () => {
    const [first] = sample.decisions;
    const second = { ...first, key: "other", question: "HOW LONG SHOULD SESSIONS LAST ?" };
    const submit = (changes: Record<string, unknown>) =>
      workerReportSubmissionProblem(
        WORKER_REPORT_JSON_SCHEMA,
        JSON.stringify({ ...sample, decisions: [first, { ...second, ...changes }] }),
      );
    expect(submit({})).toMatch(/distinct subject/i);
    expect(submit({ context: first.context.toUpperCase() })).toMatch(/distinct subject/i);
    expect(submit({ subject: "Mobile app session" })).toBeNull();
    expect(
      submit({ context: "The mobile client needs a separate lifetime before release." }),
    ).toBeNull();
    expect(submit({ evidenceKeys: ["e1"] })).toBeNull();
  });

  it("supports localized French decisions with English source material and explicit uncertainty", () => {
    const frenchWithMissingSource = {
      version: 1,
      outcome: "partial",
      summary:
        "Le brouillon du guide est approuvé (« Release checklist: passed »), mais le calendrier de sortie est introuvable dans cet espace.",
      changes: [],
      verification: [],
      evidence: [
        {
          key: "review",
          description: "Release checklist: passed; draft approved by owner.",
        },
      ],
      decisions: [
        {
          key: "publish_date",
          subject: "Publication du guide",
          question: "Quand l'équipe doit-elle publier le guide ?",
          context:
            "La source du calendrier n'est pas disponible dans cet espace, donc la date de sortie exacte reste inconnue. L'équipe attend votre choix pour planifier la publication ; aucune préférence enregistrée ne tranche.",
          options: [
            {
              key: "mon",
              label: "Lundi 4 janvier 2027",
              consequence:
                "Planifier le guide pour la prochaine version sans le publier tout de suite.",
            },
            {
              key: "thu",
              label: "Jeudi 7 janvier 2027",
              consequence: "Laisser le temps d'ajouter un exemple avant de figer le plan.",
            },
          ],
          allowCustom: true,
          recommendation: {
            optionKey: "mon",
            rationale:
              "Aligne la documentation sur la date visée si aucun exemple supplémentaire n'est requis.",
          },
          evidenceKeys: ["review"],
        },
      ],
      blockers: [],
      nextSteps: [],
    };
    expect(
      workerReportSubmissionProblem(
        WORKER_REPORT_JSON_SCHEMA,
        JSON.stringify(frenchWithMissingSource),
      ),
    ).toBeNull();

    // Whole-token repetition checks never falsely reject short labels appearing inside longer words.
    expect(isRepeatedDecisionText("Cannot publish without approval", ["No", "Yes"])).toBe(false);
    expect(isRepeatedDecisionText("No / Yes", ["No", "Yes"])).toBe(true);
    expect(
      isRepeatedDecisionText("Which day ? Monday / Thursday", ["Which day?", "Monday", "Thursday"]),
    ).toBe(true);
    expect(isRepeatedDecisionText("Quand publier le guide ?", ["Quand publier le guide?"])).toBe(
      true,
    );
  });
});
