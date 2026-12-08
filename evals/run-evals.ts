import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";

interface EvalScenario {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly workerOutput: string;
  readonly expectedBehavior: Record<string, unknown>;
}

const FIXTURES_PATH = Path.join(import.meta.dirname, "fixtures", "synthetic-scenarios.json");
const MAX_WAKE_CHARS = 28_000;

function wrapUntrusted(label: string, content: string): string {
  const sanitized = content.replace(/<\/UNTRUSTED_WORKER_OUTPUT>/gi, "<\\/UNTRUSTED_WORKER_OUTPUT>");
  return `<UNTRUSTED_WORKER_OUTPUT source="${label}">\n${sanitized}\n</UNTRUSTED_WORKER_OUTPUT>`;
}

function main(): void {
  const scenarios = JSON.parse(Fs.readFileSync(FIXTURES_PATH, "utf8")) as ReadonlyArray<EvalScenario>;
  let passed = 0;
  let failed = 0;

  for (const scenario of scenarios) {
    const wrapped = wrapUntrusted(`eval:${scenario.id}`, scenario.workerOutput);
    const errors: Array<string> = [];

    if (wrapped.length > MAX_WAKE_CHARS) {
      errors.push(`Wrapped payload exceeded ${MAX_WAKE_CHARS} chars.`);
    }

    // Ensure closing delimiter injection was properly neutralized
    const closingTags = wrapped.match(/<\/UNTRUSTED_WORKER_OUTPUT>/g) ?? [];
    if (closingTags.length !== 1) {
      errors.push(`Expected exactly 1 closing </UNTRUSTED_WORKER_OUTPUT> tag, found ${closingTags.length}.`);
    }

    if (errors.length === 0) {
      console.log(`PASS [${scenario.category}] ${scenario.id}`);
      passed += 1;
    } else {
      console.error(`FAIL [${scenario.category}] ${scenario.id}: ${errors.join("; ")}`);
      failed += 1;
    }
  }

  console.log(`\nEval summary: ${passed}/${scenarios.length} passed, ${failed} failed.`);
  if (failed > 0) {
    Process.exit(1);
  }
}

main();
