// Operator-only benchmark. Never invoked by normal test, CI, startup or eval gates.
// Read a dedicated evaluation profile from stdin only after explicit authorization.
import {
  classifyExcerpts,
  INPUT_BYTES,
  labels as allowedLabels,
  LINE_LIMIT,
  OUTPUT_TOKENS,
  validCredentials,
  type Label,
} from "../packages/server/src/engine/WorkerClassifier.ts";
import { workerHoldout } from "../packages/server/src/engine/workerHoldout.ts";

const cases = workerHoldout.map(({ id, language, reply, expected, report }) => {
  const labels = new Set(expected.map(([label]) => label));
  if (labels.size > 1) throw new Error("Mixed labels need separate benchmark excerpts.");
  const label: Label | undefined = report ?? expected[0]?.[0];
  if (!label) throw new Error("Missing benchmark label.");
  return { id, language, reply, label };
});
const lines = cases.map(({ reply }) => reply);
const inputBytes = Buffer.byteLength(JSON.stringify(lines));
if (
  lines.length > LINE_LIMIT ||
  inputBytes > INPUT_BYTES ||
  lines.some((line) => line.length > 520)
)
  throw new Error("Benchmark input exceeds one bounded request.");
const bounds = { examples: lines.length, inputBytes, maxOutputTokens: OUTPUT_TOKENS };
function score(predicted: readonly Label[]) {
  if (predicted.length !== cases.length)
    throw new Error("Classifier returned an incomplete batch.");
  // Both proof and descriptive context are non-actionable. Uncertainty still
  // needs review and is never a match for either.
  const misses = cases.flatMap(({ label, id, language }, i) =>
    label === predicted[i] ? [] : [{ id, language, expected: label, predicted: predicted[i]! }],
  );
  const isReport = (label: Label) => label === "information" || label === "verification";
  const obligationMisses = misses.filter(
    (miss) => !isReport(miss.expected) || !isReport(miss.predicted),
  );
  return {
    correct: lines.length - misses.length,
    correctObligations: lines.length - obligationMisses.length,
    misses,
  };
}

async function readJson(): Promise<unknown> {
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 4096) throw new Error("Invalid input");
  }
  return JSON.parse(raw);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.info(JSON.stringify({ ...bounds, mode: "dry-run", requests: 0 }));
    return;
  }
  if (args.length === 1 && args[0] === "--score-labels" && !process.stdin.isTTY) {
    const input = await readJson();
    if (
      !Array.isArray(input) ||
      input.length !== lines.length ||
      !input.every((value) => allowedLabels.includes(value))
    )
      throw new Error("Invalid labels");
    const result = score(input);
    console.info(JSON.stringify({ ...bounds, mode: "score-labels", requests: 0, ...result }));
    if (result.misses.length) process.exitCode = 1;
    return;
  }
  if (
    args.length !== 1 ||
    args[0] !== "--authorize-one-request" ||
    process.env.CI ||
    process.env.VITEST ||
    process.permission ||
    process.stdin.isTTY
  )
    throw new Error("Live evaluation disabled");
  const profile = await readJson();
  if (
    !validCredentials(profile) ||
    !("purpose" in profile) ||
    profile.purpose !== "synthetic-evaluation" ||
    Object.keys(profile).some((key) => !["purpose", "apiKey", "model", "provider"].includes(key))
  )
    throw new Error("Invalid profile");
  const started = performance.now();
  const labels = await classifyExcerpts(profile, lines, AbortSignal.timeout(30000));
  const result = score(labels);
  console.info(
    JSON.stringify({
      ...bounds,
      mode: "live",
      requests: 1,
      provider: profile.provider,
      model: profile.model,
      elapsedMs: Math.round(performance.now() - started),
      ...result,
    }),
  );
  if (result.misses.length) process.exitCode = 1;
}
main().catch(() => {
  console.error(
    "Benchmark unavailable. Check authorization, the dedicated profile and model support. No automatic retry.",
  );
  process.exitCode = 1;
});
