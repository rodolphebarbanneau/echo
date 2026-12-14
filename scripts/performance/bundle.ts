/**
 * Repeatable, strictly read-only static analysis for Echo's web boot & route loading graph.
 *
 * Inspects two complementary views without mutating `.build/t3code` or running builds:
 *   1. Built production bundle graph from `.build/t3code/apps/web/dist/.vite/manifest.json`
 *      and emitted `.js` / `.css` / `.js.map` assets (exact raw & gzip bytes, subsystem
 *      attribution, `/_chat` delta, and `t3.ts` leakage).
 *   2. Live source-level static import graph (`overlay/web/src` overlaid in memory onto
 *      `.build/t3code/apps/web/src`), modeling TanStack Router `autoCodeSplitting` via the
 *      TypeScript AST to compare worst-case opaque-barrel `t3.ts`, symbol-transparent `t3.ts`,
 *      and the pure upstream floor.
 *
 * Usage:
 *   node scripts/performance/bundle.ts [--dist <dir>] [--out <path>] [--json] [--source-only]
 */
import * as Path from "node:path";
import * as Process from "node:process";
import { BUILD_DIR } from "../shared/paths.ts";
import { analyzeBuiltDist, type BuiltGraphReport } from "./bundle/built.ts";
import {
  analyzeSourceGraph,
  KEY_HEAVY_MODULES,
  TRACKED_HEAVY_PACKAGES,
  type SourceGraphReport,
  type SourceScenarioReport,
} from "./bundle/source.ts";
import { writeReport } from "./shared/report.ts";
import { round2 } from "./shared/statistics.ts";

const DEFAULT_DIST_DIR = Path.join(BUILD_DIR, "apps/web/dist");

export interface BundleAnalysisReport {
  readonly schemaVersion: 1;
  readonly benchmark: "web-boot-graph";
  readonly timestamp: string;
  readonly built: BuiltGraphReport | null;
  readonly source: SourceGraphReport | null;
}

function formatMB(bytes: number): string {
  return `${round2(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatKB(bytes: number): string {
  return `${round2(bytes / 1024).toFixed(1)} KB`;
}

function printHumanReport(report: BundleAnalysisReport): void {
  console.log("=== Echo Web Boot & Route Static Analysis ===");
  if (report.built) {
    const b = report.built;
    console.log(`\n[Built Production Graph] ${b.distDir}`);
    console.log(
      `  index.html entry JS:       ${formatKB(b.entryIndexJs.rawBytes).padStart(9)} raw | ${formatKB(b.entryIndexJs.gzipBytes).padStart(9)} gz (${b.entryIndexJs.chunkCount} chunks)`,
    );
    console.log(
      `  main.tsx sync boot JS:     ${formatMB(b.mainBootJs.rawBytes).padStart(9)} raw | ${formatMB(b.mainBootJs.gzipBytes).padStart(9)} gz (${b.mainBootJs.chunkCount} chunks)`,
    );
    console.log(
      `  main.tsx sync boot CSS:    ${formatKB(b.mainBootCss.rawBytes).padStart(9)} raw | ${formatKB(b.mainBootCss.gzipBytes).padStart(9)} gz (${b.mainBootCss.fileCount} files)`,
    );
    console.log(
      `  /_chat route delta JS:     ${formatKB(b.chatRouteDeltaJs.rawBytes).padStart(9)} raw | ${formatKB(b.chatRouteDeltaJs.gzipBytes).padStart(9)} gz (${b.chatRouteDeltaJs.chunkCount} extra chunks)`,
    );
    console.log(
      `  built t3.ts leakage:       ${b.t3ReexportModulesInBoot.inBoot} in boot / ${b.t3ReexportModulesInBoot.outOfBoot} out of boot`,
    );

    console.log("\n  Top synchronous boot JS chunks:");
    for (const chunk of b.mainBootJs.topChunks.slice(0, 8)) {
      console.log(
        `    ${formatKB(chunk.rawBytes).padStart(10)} raw | ${formatKB(chunk.gzipBytes).padStart(9)} gz | ${chunk.file}`,
      );
    }

    console.log("\n  Boot JS subsystem attribution (sourcemap-weighted):");
    for (const sub of b.bootSubsystems.slice(0, 14)) {
      console.log(
        `    ${formatKB(sub.rawBytes).padStart(10)} raw | ${formatKB(sub.gzipBytes).padStart(9)} gz | ${String(sub.sourceCount).padStart(4)} src | ${sub.subsystem}`,
      );
    }
  } else {
    console.log("\n[Built Production Graph] Skipped (dist manifest missing or --source-only).");
  }

  if (report.source) {
    const s = report.source;
    console.log(
      `\n[Live Source Static Boot Graph] (${s.splitRouteCount} TanStack auto-split routes)`,
    );
    const rows: Array<[string, SourceScenarioReport]> = [
      ["Opaque t3.ts (Rolldown worst-case)", s.opaqueBarrel],
      ["Symbol-transparent t3.ts", s.symbolTransparent],
      ["Pure upstream floor (0 echo/*)", s.pureUpstream],
    ];
    for (const [label, sc] of rows) {
      console.log(
        `  ${label.padEnd(36)} ${String(sc.reachableLocalFiles).padStart(4)} files | ${formatMB(sc.localSourceBytes).padStart(8)} local src`,
      );
    }

    console.log("\n  Heavy module reachability (opaque t3.ts / symbol-transparent t3.ts):");
    for (const mod of KEY_HEAVY_MODULES) {
      const op = s.opaqueBarrel.heavyModules[mod]!;
      const sy = s.symbolTransparent.heavyModules[mod]!;
      const status = `${op.reachable ? "IN " : "OUT"} / ${sy.reachable ? "IN " : "OUT"}`;
      console.log(`    [${status}] ${mod}`);
      if (op.reachable && op.shortestPath) {
        console.log(`            path: ${op.shortestPath}`);
      }
    }

    console.log("\n  Heavy npm packages reachable in opaque t3.ts boot:");
    for (const pkg of TRACKED_HEAVY_PACKAGES) {
      const hits = s.opaqueBarrel.heavyPackages[pkg] ?? [];
      console.log(
        `    ${pkg.padEnd(16)} ${hits.length === 0 ? "NONE" : `${hits.length} (${hits.slice(0, 2).join(", ")})`}`,
      );
    }

    console.log("\n  Overlay facade & route coupling audit:");
    console.log(
      `    t3.ts static ~/ re-export modules: ${s.facadeAudit.t3StaticLocalReexportModules}`,
    );
    console.log(`    t3.ts lazy UI boundaries:          ${s.facadeAudit.t3LazyBoundaryCount}`);
    console.log(`    t3.ts dead re-export modules:      ${s.facadeAudit.t3DeadModules.length}`);
    console.log(
      `    EchoRouteView static view imports: ${s.facadeAudit.echoRouteViewStaticViews.length === 0 ? "NONE" : s.facadeAudit.echoRouteViewStaticViews.join(", ")}`,
    );
  }
}

function parseCli(argv: readonly string[]): {
  readonly distDir: string;
  readonly outPath: string | null;
  readonly json: boolean;
  readonly sourceOnly: boolean;
} {
  let distDir = DEFAULT_DIST_DIR;
  let outPath: string | null = null;
  let json = false;
  let sourceOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--dist" && argv[i + 1]) {
      distDir = Path.resolve(argv[++i]!);
    } else if (arg === "--out" && argv[i + 1]) {
      outPath = Path.resolve(argv[++i]!);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--source-only") {
      sourceOnly = true;
    }
  }
  return { distDir, outPath, json, sourceOnly };
}

function main(): void {
  const args = parseCli(Process.argv.slice(2));
  const report: BundleAnalysisReport = {
    schemaVersion: 1,
    benchmark: "web-boot-graph",
    timestamp: new Date().toISOString(),
    built: args.sourceOnly ? null : analyzeBuiltDist(args.distDir),
    source: analyzeSourceGraph(args.distDir),
  };

  if (args.outPath || args.json) {
    const json = writeReport(args.outPath, report);
    if (args.json) Process.stdout.write(json);
  }
  if (!args.json) printHumanReport(report);
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Path.resolve(import.meta.filename)) {
  main();
}
