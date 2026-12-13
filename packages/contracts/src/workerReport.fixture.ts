import type { WorkerReportV1 } from "./workerReport.ts";

/** Shared specimen for the wire decoder, native submission and engine intake tests. */
export const authenticationReport = {
  version: 1,
  outcome: "partial",
  summary: "Authentication works locally. Production access is pending.",
  changes: [{ text: "Updated session handling", evidenceKeys: ["e1"] }],
  verification: [{ text: "Unit suite passed", evidenceKeys: ["e1"] }],
  evidence: [{ key: "e1", description: "Unit test result in this run" }],
  decisions: [
    {
      key: "duration",
      question: "How long should sessions last?",
      options: [
        { key: "week", label: "7 days" },
        { key: "month", label: "30 days" },
      ],
      allowCustom: true,
      evidenceKeys: [],
    },
  ],
  blockers: [{ key: "access", text: "Production sign-in is pending", evidenceKeys: [] }],
  nextSteps: [
    { key: "tests", text: "Add integration tests", dependsOn: [], evidenceKeys: [] },
    {
      key: "deploy",
      text: "Prepare deployment",
      dependsOn: ["access", "duration"],
      evidenceKeys: [],
    },
  ],
} as const satisfies WorkerReportV1;
