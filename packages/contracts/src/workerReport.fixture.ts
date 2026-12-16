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
      subject: "Session lifetime",
      question: "How long should sessions last?",
      context:
        "Session handling passed unit tests. Deployment preparation is waiting for a session TTL before finalizing production config.",
      options: [
        {
          key: "week",
          label: "7 days",
          consequence: "Configure weekly sign-in renewal before deployment.",
        },
        {
          key: "month",
          label: "30 days",
          consequence: "Configure monthly sign-in renewal with fewer prompts.",
        },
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
