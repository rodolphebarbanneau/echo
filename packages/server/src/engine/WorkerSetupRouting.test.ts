import { expect, it, vi } from "vite-plus/test";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { fixture } from "./workerProse.fixture.ts";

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
