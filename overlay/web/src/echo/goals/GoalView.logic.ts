import type {
  DerivedCheckActivity,
  EnvironmentId,
  GoalCheck,
  IsoDateTime,
  ProjectId,
  VerifierConfig,
  VerifierKind,
} from "@echo/contracts";

export interface ThreadShellStatusLike {
  readonly environmentId: string;
  readonly id: string;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly remoteWorking?: boolean | undefined;
  readonly runtime?: { readonly status: string } | null;
  readonly latestRun?: {
    readonly status: string;
    readonly completedAt?: string | null;
  } | null;
}

export interface LoopSchedulePreset {
  readonly label: string;
  readonly value: string | null;
}

export const LOOP_SCHEDULE_PRESETS: ReadonlyArray<LoopSchedulePreset> = [
  { label: "On events only", value: null },
  { label: "Every hour", value: "0 * * * *" },
  { label: "Every 4 hours", value: "0 */4 * * *" },
  { label: "Weekdays 09:00", value: "0 9 * * 1-5" },
];

export function activityLabel(activity: DerivedCheckActivity): string {
  switch (activity) {
    case "met":
      return "Met";
    case "working":
      return "Working";
    case "waiting_you":
      return "Waiting on you";
    case "finished_unproven":
      return "Finished, unproven";
    case "stopped":
      return "Stopped";
    case "open":
      return "Open";
  }
}

export function activityBadgeVariant(
  activity: DerivedCheckActivity,
): "success" | "info" | "warning" | "error" | "secondary" {
  switch (activity) {
    case "met":
      return "success";
    case "working":
      return "info";
    case "waiting_you":
      return "warning";
    case "finished_unproven":
      return "warning";
    case "stopped":
      return "error";
    case "open":
      return "secondary";
  }
}

export function buildThreadStatusMap(
  shells: ReadonlyArray<ThreadShellStatusLike>,
): Map<string, "working" | "waiting" | "failed" | "done" | "idle"> {
  const map = new Map<string, "working" | "waiting" | "failed" | "done" | "idle">();
  for (const shell of shells) {
    const key = `${shell.environmentId}:${shell.id}`;
    const runtimeStatus = shell.runtime?.status ?? null;
    if (shell.hasPendingApprovals || shell.hasPendingUserInput) {
      map.set(key, "waiting");
    } else if (
      shell.remoteWorking ||
      runtimeStatus === "preparing" ||
      runtimeStatus === "queued" ||
      runtimeStatus === "starting" ||
      runtimeStatus === "running" ||
      runtimeStatus === "waiting"
    ) {
      map.set(key, "working");
    } else if (runtimeStatus === "failed" || shell.latestRun?.status === "failed") {
      map.set(key, "failed");
    } else if (shell.latestRun?.completedAt) {
      map.set(key, "done");
    } else {
      map.set(key, "idle");
    }
  }
  return map;
}

export function formatActivityBreakdown(
  activities: ReadonlyArray<DerivedCheckActivity>,
): { readonly label: string; readonly allMet: boolean } {
  if (activities.length === 0) {
    return { label: "No checks yet", allMet: false };
  }

  let met = 0;
  let waitingYou = 0;
  let working = 0;
  let stopped = 0;
  let unproven = 0;
  let open = 0;

  for (const act of activities) {
    switch (act) {
      case "met":
        met += 1;
        break;
      case "waiting_you":
        waitingYou += 1;
        break;
      case "working":
        working += 1;
        break;
      case "stopped":
        stopped += 1;
        break;
      case "finished_unproven":
        unproven += 1;
        break;
      case "open":
        open += 1;
        break;
    }
  }

  if (met === activities.length) {
    return { label: "All checks met", allMet: true };
  }

  const parts: Array<string> = [];
  if (waitingYou > 0) parts.push(`${waitingYou} waiting on you`);
  if (working > 0) parts.push(`${working} working`);
  if (stopped > 0) parts.push(`${stopped} stopped`);
  if (unproven > 0) parts.push(`${unproven} unproven`);
  if (open > 0) parts.push(`${open} open`);

  return { label: parts.join(" · "), allMet: false };
}

export function formatVerifierSummary(config: VerifierConfig): string | null {
  switch (config.kind) {
    case "none":
      return null;
    case "pr_merged":
      return config.repository
        ? `PR #${config.pullRequestNumber} merged (${config.repository})`
        : `PR #${config.pullRequestNumber} merged`;
    case "ci_green": {
      if (config.pullRequestNumber !== undefined) {
        return `CI green · PR #${config.pullRequestNumber}`;
      }
      if (config.branch) {
        return `CI green · ${config.branch}`;
      }
      return "CI green";
    }
    case "file_exists":
      return `File: ${config.relativePath}`;
    case "command": {
      const compact = config.command.trim();
      const short = compact.length > 36 ? `${compact.slice(0, 35)}…` : compact;
      return `Cmd: ${short}`;
    }
  }
}

export function formatLoopScheduleLabel(schedule: string | null): string {
  if (!schedule || !schedule.trim()) return "On events only";
  const preset = LOOP_SCHEDULE_PRESETS.find((p) => p.value === schedule.trim());
  return preset ? preset.label : schedule.trim();
}

export function isoToDateInputValue(iso: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const d = new Date(ts);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function dateInputValueToIso(val: string): IsoDateTime | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const parsed = new Date(`${trimmed}T17:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString() as IsoDateTime;
}

export function latestVerifiedTimestamp(checks: ReadonlyArray<GoalCheck>): string | null {
  let latest: string | null = null;
  for (const check of checks) {
    if (!check.lastVerifiedAt) continue;
    if (latest === null || check.lastVerifiedAt > latest) {
      latest = check.lastVerifiedAt;
    }
  }
  return latest;
}

export interface VerifierDraftInput {
  readonly kind: VerifierKind;
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly pullRequestNumber: string;
  readonly branch: string;
  readonly repository: string;
  readonly relativePath: string;
  readonly command: string;
  readonly timeoutMs: number;
}

export function buildVerifierConfigDraft(
  draft: VerifierDraftInput,
): { readonly ok: true; readonly config: VerifierConfig } | { readonly ok: false; readonly error: string } {
  if (draft.kind === "none") {
    return { ok: true, config: { kind: "none" } };
  }

  if (!draft.environmentId || !draft.projectId) {
    return {
      ok: false,
      error: "Select a repository target to configure an automated verifier.",
    };
  }

  switch (draft.kind) {
    case "pr_merged": {
      const num = Number.parseInt(draft.pullRequestNumber.trim(), 10);
      if (!Number.isInteger(num) || num <= 0) {
        return { ok: false, error: "Enter a valid pull request number." };
      }
      const repo = draft.repository.trim();
      return {
        ok: true,
        config: {
          kind: "pr_merged",
          environmentId: draft.environmentId,
          projectId: draft.projectId,
          pullRequestNumber: num,
          ...(repo ? { repository: repo } : {}),
        },
      };
    }
    case "ci_green": {
      const prRaw = draft.pullRequestNumber.trim();
      const prNum = prRaw ? Number.parseInt(prRaw, 10) : undefined;
      if (prRaw && (!Number.isInteger(prNum) || (prNum ?? 0) <= 0)) {
        return { ok: false, error: "Pull request number must be a positive integer." };
      }
      const branch = draft.branch.trim();
      const repo = draft.repository.trim();
      return {
        ok: true,
        config: {
          kind: "ci_green",
          environmentId: draft.environmentId,
          projectId: draft.projectId,
          ...(prNum !== undefined ? { pullRequestNumber: prNum } : {}),
          ...(branch ? { branch } : {}),
          ...(repo ? { repository: repo } : {}),
        },
      };
    }
    case "file_exists": {
      const rel = draft.relativePath.trim();
      if (!rel) {
        return { ok: false, error: "Enter a relative file path." };
      }
      return {
        ok: true,
        config: {
          kind: "file_exists",
          environmentId: draft.environmentId,
          projectId: draft.projectId,
          relativePath: rel,
        },
      };
    }
    case "command": {
      const cmd = draft.command.trim();
      if (!cmd) {
        return { ok: false, error: "Enter a shell command to verify." };
      }
      const clampedTimeout = Math.min(300_000, Math.max(1000, Math.round(draft.timeoutMs || 30_000)));
      return {
        ok: true,
        config: {
          kind: "command",
          environmentId: draft.environmentId,
          projectId: draft.projectId,
          command: cmd,
          timeoutMs: clampedTimeout,
        },
      };
    }
  }
}
