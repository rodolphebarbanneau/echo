import { expect, it, vi } from "vite-plus/test";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { fixture } from "./workerProse.fixture.ts";
import { parseWorkerReport } from "./WorkerReport.ts";

it.each([
  "Registry access and a certificate are not required.",
  "Registry access is available and a review is required.",
  "No access to the registry and no certificate are required.",
  "Aucun accès au registre et aucun certificat ne sont nécessaires.",
  "L’accès et un certificat ne sont pas nécessaires.",
  "No additional access to the registry is required.",
])(
  "retains a public access status in both prose and structured decisions for %s",
  async (context) => {
    const question = "Which format should we use?";
    const { parsed, actions } = await fixture().runBothPasses("public", `${context} ${question}`);
    expect(parsed.report.actionContext).toBe(context);
    expect(parsed.report.proseSource?.incomplete).toBe(false);
    expect(actions).toMatchObject([{ kind: "input", ask: question, summary: context }]);

    const { report } = parseWorkerReport("", "completed", false, {
      version: 1,
      outcome: "partial",
      summary: "The export format is undecided.",
      changes: [],
      verification: [],
      evidence: [],
      decisions: [
        { key: "format", question, context, allowCustom: true, options: [], evidenceKeys: [] },
      ],
      blockers: [],
      nextSteps: [],
    });
    expect(Object.values(report.decisionDetails ?? {})).toMatchObject([
      { redacted: false, facts: [context] },
    ]);
  },
);

it("keeps a public decision and its context when no setup is needed", async () => {
  const { runBothPasses } = fixture();
  const question = "Should we publish now that no new access is required?";
  const inline = await runBothPasses("inline", question);
  expect(inline.actions).toMatchObject([{ kind: "input", ask: question }]);
  const separate = await runBothPasses(
    "separate",
    "No new access is required. Which account should we use?",
  );
  expect(separate.actions).toMatchObject([
    { kind: "input", summary: expect.stringContaining("No new access is required.") },
  ]);
});

it("keeps an independent blocker without routing it to private setup", async () => {
  const text = "No new access is required, but deployment is blocked.";
  const { actions, saved } = await fixture().runBothPasses("deploy", text);
  expect(actions).toEqual([]);
  expect(saved.items.filter((item) => item.kind === "blocker")).toHaveLength(1);
});

it.each([
  "L’accès au registre est nécessaire pour continuer.",
  "Aucun accès disponible au registre.",
  "No new access is required, but credentials are missing.",
])("keeps real setup local for %s", async (text) => {
  const { runBothPasses, spaceId } = fixture();
  const { actions } = await runBothPasses("private", text);
  expect(actions).toMatchObject([{ kind: "review", effect: null }]);
  const infer = vi.fn(async () => null);
  await analyzeEvidence(
    {
      evidence: text + "\nPerhaps a different format?",
      signal: new AbortController().signal,
      spaceId,
    },
    undefined,
    infer,
  );
  expect(infer).not.toHaveBeenCalled();
});
