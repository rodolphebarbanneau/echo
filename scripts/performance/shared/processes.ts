import { execFileSync } from "node:child_process";
import { round2 } from "./statistics.ts";

export interface ProcessNodeSample {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly role: string;
  readonly workingSetMB: number;
  readonly privateMB: number;
  readonly cpuSeconds: number;
}

export interface ProcessTreeSample {
  readonly rootPid: number;
  readonly processCount: number;
  readonly totalWorkingSetMB: number;
  readonly totalPrivateMB: number;
  readonly totalCpuSeconds: number;
  readonly byRole: Readonly<
    Record<string, { count: number; workingSetMB: number; privateMB: number; cpuSeconds: number }>
  >;
  readonly processes: readonly ProcessNodeSample[];
}

function classifyProcessRole(name: string, cmdLine: string, isRoot: boolean): string {
  const lower = cmdLine.toLowerCase();
  if (/offline[\\/]child\.ts/.test(lower)) return "fixture-server";
  if (lower.includes("apps\\server\\dist\\bin.mjs") || lower.includes("apps/server/dist/bin.mjs")) {
    return "local-backend-server";
  }
  const typeMatch = /--type=([a-z0-9-]+)/iu.exec(cmdLine);
  if (typeMatch) return `chromium-${typeMatch[1]!.toLowerCase()}`;
  if (isRoot) return "root";
  if (name.toLowerCase().includes("electron")) return "electron-helper";
  if (name.toLowerCase().includes("node")) return "node-child";
  return "other";
}

/**
 * Check which specific previously-captured PIDs (strictly owned by our benchmark
 * process tree) are still alive using signal 0.
 */
export function alivePidsFrom(pids: readonly number[]): number[] {
  const alive: number[] = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
      alive.push(pid);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM") alive.push(pid);
    }
  }
  return alive;
}

/**
 * Sample OS memory/CPU strictly for `rootPid` and its descendant process tree.
 * Never inspects or reports unrelated processes on the host machine.
 */
export function sampleProcessTree(rootPid: number): ProcessTreeSample {
  const empty: ProcessTreeSample = {
    rootPid,
    processCount: 0,
    totalWorkingSetMB: 0,
    totalPrivateMB: 0,
    totalCpuSeconds: 0,
    byRole: {},
    processes: [],
  };
  if (!Number.isInteger(rootPid) || rootPid <= 0) return empty;

  let rawNodes: Array<{
    pid: number;
    parentPid: number;
    name: string;
    cmd: string;
    wsBytes: number;
    privBytes: number;
    cpuSec: number;
  }> = [];

  try {
    if (process.platform === "win32") {
      const psScript = [
        `$root = ${rootPid};`,
        `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, WorkingSetSize, PrivatePageCount, KernelModeTime, UserModeTime;`,
        `$byParent = @{};`,
        `foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $byParent.ContainsKey($k)) { $byParent[$k] = [System.Collections.Generic.List[object]]::new() }; $byParent[$k].Add($p) }`,
        `$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }`,
        `$seen = [System.Collections.Generic.HashSet[int]]::new();`,
        `$queue = [System.Collections.Generic.Queue[int]]::new();`,
        `$out = [System.Collections.Generic.List[object]]::new();`,
        `if ($byId.ContainsKey($root)) { $queue.Enqueue($root); [void]$seen.Add($root) }`,
        `while ($queue.Count -gt 0) {`,
        `  $cur = $queue.Dequeue(); $p = $byId[$cur];`,
        `  $out.Add([pscustomobject]@{ pid = [int]$p.ProcessId; parentPid = [int]$p.ParentProcessId; name = [string]$p.Name; cmd = [string]$p.CommandLine; wsBytes = [double]$p.WorkingSetSize; privBytes = [double]$p.PrivatePageCount; cpuSec = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 10000000.0 });`,
        `  if ($byParent.ContainsKey($cur)) { foreach ($c in $byParent[$cur]) { $cid = [int]$c.ProcessId; if ($seen.Add($cid)) { $queue.Enqueue($cid) } } }`,
        `}`,
        `ConvertTo-Json -InputObject @($out) -Compress -Depth 3`,
      ].join(" ");
      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", psScript],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 15_000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (output) {
        const parsed = JSON.parse(output) as unknown;
        rawNodes = Array.isArray(parsed) ? parsed : [parsed as (typeof rawNodes)[number]];
      }
    } else {
      const output = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,comm=,args="], {
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const byId = new Map<
        number,
        { pid: number; parentPid: number; rssKB: number; name: string; cmd: string }
      >();
      const byParent = new Map<number, number[]>();
      for (const line of output.split(/\r?\n/u)) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/u.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const parentPid = Number(match[2]);
        const rssKB = Number(match[3]);
        const name = match[4]!;
        const cmd = match[5] ?? "";
        byId.set(pid, { pid, parentPid, rssKB, name, cmd });
        const list = byParent.get(parentPid) ?? [];
        list.push(pid);
        byParent.set(parentPid, list);
      }
      const seen = new Set<number>();
      const queue: number[] = [];
      if (byId.has(rootPid)) {
        queue.push(rootPid);
        seen.add(rootPid);
      }
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const node = byId.get(cur)!;
        rawNodes.push({
          pid: node.pid,
          parentPid: node.parentPid,
          name: node.name,
          cmd: node.cmd,
          wsBytes: node.rssKB * 1024,
          privBytes: node.rssKB * 1024,
          cpuSec: 0,
        });
        for (const childPid of byParent.get(cur) ?? []) {
          if (!seen.has(childPid)) {
            seen.add(childPid);
            queue.push(childPid);
          }
        }
      }
    }
  } catch {
    return empty;
  }

  const processes: ProcessNodeSample[] = rawNodes.map((n) => ({
    pid: n.pid,
    parentPid: n.parentPid,
    name: n.name,
    role: classifyProcessRole(n.name, n.cmd, n.pid === rootPid),
    workingSetMB: round2(n.wsBytes / 1024 ** 2),
    privateMB: round2(n.privBytes / 1024 ** 2),
    cpuSeconds: round2(n.cpuSec),
  }));

  const byRole: Record<
    string,
    { count: number; workingSetMB: number; privateMB: number; cpuSeconds: number }
  > = {};
  let totalWS = 0;
  let totalPriv = 0;
  let totalCpu = 0;
  for (const proc of processes) {
    totalWS += proc.workingSetMB;
    totalPriv += proc.privateMB;
    totalCpu += proc.cpuSeconds;
    const bucket = byRole[proc.role] ?? { count: 0, workingSetMB: 0, privateMB: 0, cpuSeconds: 0 };
    bucket.count += 1;
    bucket.workingSetMB = round2(bucket.workingSetMB + proc.workingSetMB);
    bucket.privateMB = round2(bucket.privateMB + proc.privateMB);
    bucket.cpuSeconds = round2(bucket.cpuSeconds + proc.cpuSeconds);
    byRole[proc.role] = bucket;
  }

  return {
    rootPid,
    processCount: processes.length,
    totalWorkingSetMB: round2(totalWS),
    totalPrivateMB: round2(totalPriv),
    totalCpuSeconds: round2(totalCpu),
    byRole,
    processes,
  };
}
