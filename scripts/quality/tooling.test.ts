import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type * as TS from "typescript";
import { BUILD_DIR } from "../shared/paths.ts";
import { inspectTooling } from "./tooling.ts";

const ts: typeof TS = createRequire(join(BUILD_DIR, "node_modules/.pnpm/graph.cjs"))("typescript");

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "echo-tooling-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(file: string, text = "") {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  put("package.json", JSON.stringify({ scripts: { demo: "node scripts/demo/cli.ts" } }));
  put("site/package.json", JSON.stringify({ scripts: { check: "tsc" } }));
  put(
    "tsconfig.json",
    JSON.stringify({
      include: ["scripts/**/*.ts", "tests/**/*.ts", "evals/**/*.ts"],
      exclude: ["scripts/offline"],
    }),
  );
  put("scripts/offline/tsconfig.json", JSON.stringify({ include: ["*.ts"] }));
  put("scripts/demo/cli.ts");
  put("scripts/offline/child.ts");
  put("tests/run.ts");
  put("evals/run.ts");
  put(
    ".github/workflows/check.yml",
    "  - name: Web\n    working-directory: site\n    run: npm run check\n  - name: Demo\n    run: npm run demo\n",
  );
  put("README.md", "Run npm --prefix site run check");
  function inspect() {
    const issues = new Set<string>();
    const files = inspectTooling(ts, root, issues);
    return { files, issues };
  }
  return { put, inspect };
}

test("all tooling belongs to its runtime project and the scripts root stays clear", (t) => {
  const { put, inspect } = repository(t);
  const { files, issues } = inspect();
  assert.deepEqual([...issues], []);
  assert.equal(files.size, 4);
  put("scripts/NOTES.md");
  put("scripts/demo/legacy.mjs");
  put("scripts/offline/nested/missing.ts");
  put("tsconfig.json", JSON.stringify({ include: ["scripts/**/*.ts", "tests/**/*.ts"] }));
  const broken = inspect().issues;
  assert.ok(broken.has("Place scripts/NOTES.md in its owning domain"));
  assert.ok(broken.has("Use erasable TypeScript for scripts/demo/legacy.mjs"));
  assert.ok(broken.has("Multiple tooling projects include scripts/offline/child.ts"));
  assert.ok(
    broken.has(
      "scripts/offline/nested/missing.ts must be checked by scripts/offline/tsconfig.json",
    ),
  );
  assert.ok(broken.has("evals/run.ts must be checked by tsconfig.json"));
});

test("commands resolve against their package and missing workflow targets are reported", (t) => {
  const { put, inspect } = repository(t);
  put("package.json", JSON.stringify({ scripts: { demo: "node --test tests/old.ts" } }));
  put("README.md", "npm run check and npm --prefix site run demo");
  put(
    ".github/workflows/linux.yml",
    "  - name: Offline\n    run: bash .github/scripts/missing.sh node tests/run.ts",
  );
  const { issues } = inspect();
  assert.ok(issues.has("npm run demo calls missing file tests/old.ts"));
  assert.ok(issues.has("README.md calls unknown npm command check"));
  assert.ok(issues.has("README.md calls unknown npm command demo"));
  assert.ok(
    [...issues].some((issue) => issue.endsWith("calls missing file .github/scripts/missing.sh")),
  );
});
