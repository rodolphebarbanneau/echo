import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Process from "node:process";
import { REPO_ROOT } from "../shared/paths.ts";
import { writeReport } from "./shared/report.ts";
import { benchmarkGlobal } from "./server/global.ts";
import type { TimingStats } from "./server/measure.ts";
import type { QueryPlanEntry } from "./server/query-plans.ts";
import { loadServerRuntime, SERVER_SRC, type ServerOptions } from "./server/runtime.ts";
import { benchmarkScales } from "./server/scales.ts";

function parseArgs(argv: ReadonlyArray<string>): ServerOptions {
  let outPath: string | null = null;
  let label = "pinned";
  let scales = [10, 100, 500];
  let samples = 15;
  let heavySamples = 7;
  let warmup = 2;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out" && argv[i + 1]) {
      outPath = Path.resolve(REPO_ROOT, argv[++i]!);
    } else if (arg === "--label" && argv[i + 1]) {
      label = argv[++i]!;
    } else if (arg === "--scales" && argv[i + 1]) {
      scales = argv[++i]!.split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === "--samples" && argv[i + 1]) {
      samples = Math.max(3, Number(argv[++i]!));
    } else if (arg === "--heavy-samples" && argv[i + 1]) {
      heavySamples = Math.max(3, Number(argv[++i]!));
    } else if (arg === "--warmup" && argv[i + 1]) {
      warmup = Math.max(0, Number(argv[++i]!));
    } else {
      throw new Error("Unknown or incomplete option " + arg);
    }
  }

  return { outPath, label, scales, samples, heavySamples, warmup };
}

function collectHardware() {
  const cpus = Os.cpus();
  return {
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCores: cpus.length,
    totalMemoryGb: Math.round((Os.totalmem() / 1024 ** 3) * 100) / 100,
    platform: Process.platform,
    release: Os.release(),
    arch: Process.arch,
    nodeVersion: Process.version,
    v8Version: Process.versions.v8,
  };
}

async function main(): Promise<void> {
  const nodeMajor = Number(Process.versions.node.split(".")[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 26) {
    throw new Error(
      `Node 26+ is required for server performance benchmark (current: ${Process.version}).`,
    );
  }

  const options = parseArgs(Process.argv.slice(2));
  const runtime = await loadServerRuntime();
  const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-server-perf-"));

  try {
    const hardware = collectHardware();
    const global = await benchmarkGlobal(runtime, tmpRoot, options);
    const { byScale, queryPlansAtMaxScale } = await benchmarkScales(runtime, tmpRoot, options);

    const report = {
      schemaVersion: 1,
      label: options.label,
      generatedAt: new Date().toISOString(),
      sourceMode: "assembled",
      pinnedRoot: Path.relative(REPO_ROOT, SERVER_SRC).replace(/\\/gu, "/"),
      hardware,
      config: {
        scales: options.scales,
        sampleSize: options.samples,
        heavySampleSize: options.heavySamples,
        warmup: options.warmup,
      },
      global,
      byScale,
      queryPlans: {
        scale: Math.max(...options.scales),
        totalQueries: queryPlansAtMaxScale.length,
        fullScanCount: queryPlansAtMaxScale.filter((q) => q.usesFullScan).length,
        tempBTreeCount: queryPlansAtMaxScale.filter((q) => q.usesTempBTree).length,
        entries: queryPlansAtMaxScale,
      },
    };

    if (options.outPath) writeReport(options.outPath, report);
    printSummary(report);
  } finally {
    Fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

function fmt(stat: TimingStats): string {
  return `med=${stat.medianMs.toFixed(3)}ms  p95=${stat.p95Ms.toFixed(3)}ms  (n=${stat.samples})`;
}

function printSummary(report: {
  label: string;
  sourceMode: string;
  hardware: ReturnType<typeof collectHardware>;
  global: Record<string, Record<string, TimingStats>>;
  byScale: Record<string, Record<string, unknown>>;
  queryPlans: {
    scale: number;
    totalQueries: number;
    fullScanCount: number;
    tempBTreeCount: number;
    entries: ReadonlyArray<QueryPlanEntry>;
  };
}): void {
  console.log(
    `\n=== Echo Server Performance Benchmark [${report.label}] (${report.sourceMode}) ===`,
  );
  console.log(
    `Hardware: ${report.hardware.cpuModel} (${report.hardware.cpuCores} cores, ${report.hardware.totalMemoryGb} GB RAM) | ${report.hardware.platform}/${report.hardware.arch} | Node ${report.hardware.nodeVersion}`,
  );
  console.log("\n[Global]");
  for (const [group, metrics] of Object.entries(report.global)) {
    for (const [name, stat] of Object.entries(metrics)) {
      console.log(`  ${group}.${name.padEnd(28)} ${fmt(stat)}`);
    }
  }
  for (const [scale, data] of Object.entries(report.byScale)) {
    console.log(`\n[Scale: ${scale} spaces / ${scale} threads]`);
    for (const section of [
      "startup",
      "snapshots",
      "changeFeed",
      "ingestion",
      "processingAndQueues",
    ]) {
      const group = data[section] as Record<string, TimingStats>;
      for (const [name, stat] of Object.entries(group)) {
        const extra =
          stat.extra && "jsonBytes" in stat.extra
            ? `  [${Math.round(Number(stat.extra.jsonBytes) / 1024)} KB]`
            : "";
        console.log(`  ${section}.${name.padEnd(26)} ${fmt(stat)}${extra}`);
      }
    }
  }
  console.log(
    `\n[Query Plans @ scale ${report.queryPlans.scale}] total=${report.queryPlans.totalQueries}, fullScans=${report.queryPlans.fullScanCount}, tempBTrees=${report.queryPlans.tempBTreeCount}`,
  );
  for (const entry of report.queryPlans.entries) {
    if (entry.usesFullScan || entry.usesTempBTree) {
      const flags = [entry.usesFullScan ? "SCAN" : "", entry.usesTempBTree ? "TEMP-BTREE" : ""]
        .filter(Boolean)
        .join("+");
      console.log(`  [${flags.padEnd(15)}] ${entry.name}: ${entry.details.join(" | ")}`);
    }
  }
}

await main();
