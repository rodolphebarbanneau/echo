import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { describe, expect, it } from "vite-plus/test";
import { authenticationReport as sample } from "./workerReport.fixture.ts";
import {
  WORKER_REPORT_JSON_SCHEMA,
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
});
