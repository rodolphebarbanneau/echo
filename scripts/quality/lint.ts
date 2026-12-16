/**
 * Strict Echo lint gate (`npm run lint`).
 *
 * Runs Oxlint (`vp lint --format json`) across all Echo-authored code (`overlay/web/src/echo`,
 * `overlay/server/src/echo`, and `packages/*`) and enforces 0 errors and 0 warnings across all
 * ESLint, TypeScript, Unicorn, Oxc, React, React Compiler / Hooks / Refs, and Echo-applicable
 * rules (`no-manual-memo`, `no-inline-schema-compile`, `no-em-dash-copy`), excluding only
 * upstream T3 Code's repo-specific `gt-i18n` and internal `shadcn/*` style rules.
 *
 * Also enforces zero non-test `as any` casts across Echo source trees.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";
import { ensureWebRoutes, resolveVpBinary } from "../shared/toolchain.ts";

import { REPO_ROOT, BUILD_DIR } from "../shared/paths.ts";

const ECHO_LINT_PATHS: ReadonlyArray<string> = [
  "packages/client-runtime/src/preview/echoPaint.ts",
  "apps/web/src/echo",
  "apps/web/src/components/chat/EchoComposerOptions.browser.test.tsx",
  ...Fs.readdirSync(Path.join(REPO_ROOT, "overlay", "web", "src", "routes"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => "apps/web/src/routes/" + name),
  "apps/server/src/echo",
  "apps/desktop/src/updates/EchoGitHubUpdates.ts",
  "apps/desktop/src/updates/EchoGitHubUpdates.test.ts",
  "apps/desktop/src/echo",
  "packages/echo-contracts/src",
  "packages/echo-server/src",
  "packages/echo-client/src",
  "packages/echo-widget-sdk/src",
];

// Upstream T3 Code repo-internal plugin rules (gt-i18n translation pipeline, shadcn design-system
// linter, and T3-specific test harness rules) that do not apply to Echo's overlay layer.
// Every ESLint, TypeScript, React, React Compiler, Unicorn, Oxc, and Echo-applicable T3 rule
// (including no-manual-memo, no-inline-schema-compile, no-em-dash-copy) stays strictly enforced.
const IGNORED_UPSTREAM_PLUGIN_CODES = new Set<string>([
  "t3code(no-untranslated-copy)",
  "t3code(no-unreasoned-state-sync)",
  "t3code(no-outset-state-indicators)",
  "t3code(namespace-node-imports)",
  "t3code(no-wall-clock-in-tests)",
  "t3code(no-sparkles-icon)",
  "t3code(no-native-title-tooltip)",
  "t3code(no-low-value-comments)",
  "t3code(no-raw-resize-observer)",
  "t3code(no-real-time-wait-in-tests)",
  "t3code(no-global-process-runtime)",
  "t3code(no-manual-effect-runtime-in-tests)",
  "shadcn(no-unknown-classes)",
  "shadcn(no-restyle)",
  "shadcn(no-arbitrary-values)",
  "shadcn(no-raw-colors)",
]);

interface OxlintSpan {
  readonly line?: number;
  readonly column?: number;
}

interface OxlintDiagnostic {
  readonly code?: string;
  readonly severity?: string;
  readonly message?: string;
  readonly filename?: string;
  readonly labels?: ReadonlyArray<{ readonly span?: OxlintSpan }>;
}

function scanNonTestAsAny(): Array<string> {
  const roots = [
    Path.join(REPO_ROOT, "packages"),
    Path.join(REPO_ROOT, "overlay", "web", "src", "echo"),
    Path.join(REPO_ROOT, "overlay", "server", "src", "echo"),
    Path.join(REPO_ROOT, "overlay", "desktop", "src", "updates"),
    Path.join(REPO_ROOT, "overlay", "desktop", "src", "echo"),
  ];
  const hits: Array<string> = [];

  const walk = (dir: string) => {
    if (!Fs.existsSync(dir)) return;
    for (const entry of Fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = Path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
      if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) continue;
      const lines = Fs.readFileSync(full, "utf8").split(/\r?\n/u);
      lines.forEach((line, idx) => {
        if (/\bas\s+any\b/.test(line)) {
          hits.push(`${Path.relative(REPO_ROOT, full)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  };

  for (const root of roots) walk(root);
  return hits;
}

function main(): void {
  if (!Fs.existsSync(BUILD_DIR)) {
    throw new Error(`Build tree missing at ${BUILD_DIR}. Run: npm run overlay:apply`);
  }

  // Repository tools run outside the generated workspace and its app-specific plugins.
  execFileSync(
    Process.execPath,
    [
      Path.join(BUILD_DIR, "node_modules/vite-plus/bin/vp"),
      "lint",
      "--deny-warnings",
      "scripts",
      "tests",
      "evals",
    ],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );

  const asAnyHits = scanNonTestAsAny();
  if (asAnyHits.length > 0) {
    console.error("[echo-lint] Found disallowed `as any` cast(s) in non-test Echo source:");
    for (const hit of asAnyHits) console.error(`  - ${hit}`);
    Process.exit(1);
  }

  const vp = resolveVpBinary();
  ensureWebRoutes(BUILD_DIR, vp);
  const useShell = Process.platform === "win32" && !vp.toLowerCase().endsWith(".exe");
  const result = spawnSync(
    vp,
    ["exec", "--", "effect-tsgo", "vp", "lint", "--format", "json", ...ECHO_LINT_PATHS],
    {
      cwd: BUILD_DIR,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      shell: useShell,
    },
  );

  if (result.error) {
    throw result.error;
  }

  const rawStdout = (result.stdout ?? "").trim();
  if (!rawStdout.startsWith("{") && !rawStdout.startsWith("[")) {
    console.error("[echo-lint] Unable to read lint results.", rawStdout.slice(0, 2000));
    if (result.stderr) console.error(result.stderr);
    Process.exit(1);
  }

  const parsed = JSON.parse(rawStdout) as
    | {
        readonly diagnostics?: ReadonlyArray<OxlintDiagnostic>;
        readonly number_of_files?: number;
        readonly number_of_rules?: number;
      }
    | OxlintDiagnostic[];

  const diagnostics = Array.isArray(parsed) ? parsed : (parsed.diagnostics ?? []);
  const fileCount = Array.isArray(parsed) ? undefined : parsed.number_of_files;
  const failures = diagnostics.filter((diag) => {
    const code = diag.code ?? "";
    return !IGNORED_UPSTREAM_PLUGIN_CODES.has(code);
  });

  if (failures.length > 0) {
    console.error(`[echo-lint] FAILED with ${failures.length} diagnostic(s):`);
    for (const diag of failures) {
      const span = diag.labels?.[0]?.span;
      const loc =
        span?.line !== undefined
          ? `${diag.filename ?? "<unknown>"}:${span.line}:${span.column ?? 1}`
          : (diag.filename ?? "<unknown>");
      console.error(`  - [${diag.code ?? "unknown"}] ${loc} - ${diag.message ?? ""}`);
    }
    Process.exit(1);
  }

  console.log(
    `[echo-lint] PASSED: 0 errors, 0 warnings across ${fileCount ?? "all"} Echo files (0 non-test \`as any\`).`,
  );
}

main();
