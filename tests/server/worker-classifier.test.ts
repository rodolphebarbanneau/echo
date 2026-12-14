import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "../../scripts/shared/paths.ts";
test("the worker classifier benchmark is offline by default and rejects unauthorized runs", () => {
  const run = (args: string[], env: NodeJS.ProcessEnv = {}, labels?: string[]) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript,globalThis.fetch%3D()%3D%3Eprocess.exit(77)",
        "evals/worker-classifier.ts",
        ...args,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: { SystemRoot: process.env.SystemRoot, ...env },
        input: JSON.stringify(
          labels ?? {
            provider: "openai",
            apiKey: "fake-test-secret",
            model: "test",
            purpose: "synthetic-evaluation",
          },
        ),
      },
    );
  const dryRun = run([]);
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const { mode, requests, examples }: { mode: string; requests: number; examples: number } =
    JSON.parse(dryRun.stdout);
  assert.equal(mode, "dry-run");
  assert.equal(requests, 0);
  assert.ok(examples > 0);
  function scoreLabels(label: string) {
    const result = run(["--score-labels"], {}, Array<string>(examples).fill(label));
    assert.equal(result.status, 1, "strict mismatches fail the evaluation");
    const score: { requests: number; correct: number; correctObligations: number } = JSON.parse(
      result.stdout,
    );
    assert.equal(score.requests, 0);
    return score;
  }
  const score = scoreLabels("verification");
  assert.equal(score.correct, 3);
  assert.equal(score.correctObligations, 4);
  const settled = scoreLabels("information");
  assert.equal(settled.correct, 1);
  assert.equal(settled.correctObligations, 4);
  const uncertain = scoreLabels("uncertain");
  assert.equal(uncertain.correctObligations, 0);
  for (const result of [
    run(["--score-labels"]),
    run(["--live"]),
    run(["--authorize-one-request"], { CI: "1" }),
  ]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Benchmark unavailable/);
    assert.doesNotMatch(result.stdout + result.stderr, /test-secret/);
  }
});
