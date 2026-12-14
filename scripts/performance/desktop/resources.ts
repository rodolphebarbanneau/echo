import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import type {
  ElectronApplication,
  Page,
} from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { diffCdpMetrics, measureFrameWindow, type CdpProbe } from "../shared/client-metrics.ts";
import { sampleProcessTree, type ProcessTreeSample } from "../shared/processes.ts";
import { round2 } from "../shared/statistics.ts";

export interface ElectronAppMetricsSummary {
  readonly processCount: number;
  readonly totalWorkingSetMB: number;
  readonly totalPrivateMB: number;
  readonly totalCpuPct: number;
  readonly mainNodeMemoryMB: {
    readonly rssMB: number;
    readonly heapUsedMB: number;
    readonly heapTotalMB: number;
    readonly externalMB: number;
  };
  readonly byType: Readonly<
    Record<string, { count: number; workingSetMB: number; privateMB: number; cpuPct: number }>
  >;
}

export async function sampleElectronMetrics(
  app: ElectronApplication,
): Promise<ElectronAppMetricsSummary> {
  const raw = await app.evaluate(({ app: electronApp }) => {
    const metrics = electronApp.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      cpuPct: m.cpu.percentCPUUsage,
      workingSetKB: m.memory.workingSetSize,
      privateKB: m.memory.privateBytes ?? 0,
    }));
    const mem = process.memoryUsage();
    return {
      metrics,
      nodeMem: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        external: mem.external,
      },
    };
  });

  const byType: Record<
    string,
    { count: number; workingSetMB: number; privateMB: number; cpuPct: number }
  > = {};
  let totalWS = 0;
  let totalPriv = 0;
  let totalCpu = 0;
  for (const m of raw.metrics) {
    const wsMB = m.workingSetKB / 1024;
    const privMB = m.privateKB / 1024;
    totalWS += wsMB;
    totalPriv += privMB;
    totalCpu += m.cpuPct;
    const bucket = byType[m.type] ?? { count: 0, workingSetMB: 0, privateMB: 0, cpuPct: 0 };
    bucket.count += 1;
    bucket.workingSetMB = round2(bucket.workingSetMB + wsMB);
    bucket.privateMB = round2(bucket.privateMB + privMB);
    bucket.cpuPct = round2(bucket.cpuPct + m.cpuPct);
    byType[m.type] = bucket;
  }

  return {
    processCount: raw.metrics.length,
    totalWorkingSetMB: round2(totalWS),
    totalPrivateMB: round2(totalPriv),
    totalCpuPct: round2(totalCpu),
    mainNodeMemoryMB: {
      rssMB: round2(raw.nodeMem.rss / 1024 ** 2),
      heapUsedMB: round2(raw.nodeMem.heapUsed / 1024 ** 2),
      heapTotalMB: round2(raw.nodeMem.heapTotal / 1024 ** 2),
      externalMB: round2(raw.nodeMem.external / 1024 ** 2),
    },
    byType,
  };
}

function sampleIdleProcesses(rootPid: number) {
  let startMs = performance.now();
  const tree = sampleProcessTree(rootPid);
  const cpu = new Map<number, number>();
  if (process.platform === "win32") {
    for (const p of tree.processes) cpu.set(p.pid, p.cpuSeconds);
  } else if (tree.processCount) {
    // The shared Unix tree sampler only collects RSS. Query cumulative CPU for
    // these PIDs alone. Linux ps reports whole seconds, macOS includes fractions.
    const pids = tree.processes.map((p) => p.pid).join(",");
    startMs = performance.now();
    try {
      const output = execFileSync("ps", ["-p", pids, "-o", "pid=,time="], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of output.split("\n")) {
        const time = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/u.exec(line);
        if (!time) continue;
        const [, pid, days = "0", hours = "0", minutes, seconds] = time;
        const totalMinutes = (Number(days) * 24 + Number(hours)) * 60 + Number(minutes);
        cpu.set(Number(pid), totalMinutes * 60 + Number(seconds));
      }
    } catch {
      // Missing counters must remain distinguishable from measured zero CPU.
    }
  }
  // The synchronous OS query can take appreciable time. Estimate its sample
  // instant at the midpoint and use monotonic elapsed time between queries.
  return { tree, cpu, atMs: (startMs + performance.now()) / 2 };
}

type IdleProcesses = ReturnType<typeof sampleIdleProcesses>;

function idleCpuWindow(before: IdleProcesses, after: IdleProcesses) {
  if (!before.tree.processCount || !after.tree.processCount) return null;
  const wallMs = after.atMs - before.atMs;
  const usage = (seconds: number, measured: number) => ({
    cpuSecondsDelta: measured ? round2(seconds) : null,
    cpuCorePct: measured && wallMs > 0 ? round2((seconds * 100_000) / wallMs) : null,
  });
  const roles = new Set([...Object.keys(before.tree.byRole), ...Object.keys(after.tree.byRole)]);
  let totalSeconds = 0;
  let totalMeasured = 0;
  const byRole = Object.fromEntries(
    Array.from(roles, (role) => {
      const pids = (tree: ProcessTreeSample) =>
        new Set(tree.processes.filter((p) => p.role === role).map((p) => p.pid));
      const initial = pids(before.tree);
      const final = pids(after.tree);
      const stoppedPids = [...initial].filter((pid) => !final.has(pid));
      const startedPids: number[] = [];
      const measuredPids: number[] = [];
      const unavailablePids: number[] = [];
      let seconds = 0;
      for (const pid of final) {
        const start = before.cpu.get(pid);
        const end = after.cpu.get(pid);
        if (!initial.has(pid)) startedPids.push(pid);
        else if (start === undefined || end === undefined || end < start) unavailablePids.push(pid);
        else {
          measuredPids.push(pid);
          seconds += end - start;
        }
      }
      totalSeconds += seconds;
      totalMeasured += measuredPids.length;
      return [
        role,
        {
          ...usage(seconds, measuredPids.length),
          measuredPids,
          startedPids,
          stoppedPids,
          unavailablePids,
        },
      ] as const;
    }),
  );
  return { wallMs: round2(wallMs), ...usage(totalSeconds, totalMeasured), byRole };
}

function endpointRange(start: number, end: number) {
  return { min: Math.min(start, end), max: Math.max(start, end), delta: round2(end - start) };
}

export async function sampleIdleWindow(
  app: ElectronApplication,
  page: Page,
  cdp: CdpProbe,
  rootPid: number,
  seconds: number,
) {
  const beforeCdp = await cdp.snapshotMetrics();
  const before = sampleIdleProcesses(rootPid);
  const beforeTree = before.tree;
  // Prime Electron CPU delta counters
  await sampleElectronMetrics(app);
  const frames = await measureFrameWindow(page, seconds * 1000);
  const afterElectron = await sampleElectronMetrics(app);
  const after = sampleIdleProcesses(rootPid);
  const afterTree = after.tree;
  const afterCdp = await cdp.snapshotMetrics();
  const cdpDelta = diffCdpMetrics(beforeCdp, afterCdp);
  const cpuSecDelta = Math.max(0, afterTree.totalCpuSeconds - beforeTree.totalCpuSeconds);

  return {
    windowSeconds: seconds,
    endpointRanges: {
      processCount: endpointRange(beforeTree.processCount, afterTree.processCount),
      workingSetMB: endpointRange(beforeTree.totalWorkingSetMB, afterTree.totalWorkingSetMB),
      privateMB: endpointRange(beforeTree.totalPrivateMB, afterTree.totalPrivateMB),
      jsHeapUsedMB: endpointRange(beforeCdp.jsHeapUsedMB, afterCdp.jsHeapUsedMB),
      domNodes: endpointRange(beforeCdp.domNodes, afterCdp.domNodes),
      jsEventListeners: endpointRange(beforeCdp.jsEventListeners, afterCdp.jsEventListeners),
    },
    renderer: {
      fps: frames.fps,
      frameTimeMs: frames.frameTimeMs,
      droppedOver16_7ms: frames.droppedOver16_7ms,
      scriptMsPerSec: round2(cdpDelta.scriptMs / seconds),
      layoutMsPerSec: round2(cdpDelta.layoutMs / seconds),
      recalcStyleMsPerSec: round2(cdpDelta.recalcStyleMs / seconds),
      taskMsPerSec: round2(cdpDelta.taskMs / seconds),
      jsHeapUsedMB: afterCdp.jsHeapUsedMB,
      domNodes: afterCdp.domNodes,
      jsEventListeners: afterCdp.jsEventListeners,
    },
    electronAppMetrics: afterElectron,
    osProcessTree: {
      processCount: afterTree.processCount,
      totalWorkingSetMB: afterTree.totalWorkingSetMB,
      totalPrivateMB: afterTree.totalPrivateMB,
      aggregateCpuSecondsDelta: round2(cpuSecDelta),
      aggregateCpuCorePct: round2((cpuSecDelta / seconds) * 100),
      byRole: afterTree.byRole,
      cpuWindow: idleCpuWindow(before, after),
    },
  };
}
