import { managedThreadKey } from "@echo/client/sync";
import type {
  ActivityEntry,
  CommandVerifierConfig,
  DerivedCheckActivity,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalId,
  SpaceId,
  IsoDateTime,
  ProjectId,
  VerifierConfig,
  VerifierKind,
  WakeRecord,
} from "@echo/contracts";

/** A URL can outlive a Space assignment. Never use another Space's
 * repositories or action origin while a stale goal link is open. */
export function findSpaceGoal(
  goals: ReadonlyMap<GoalId, Goal>,
  spaceId: SpaceId,
  goalId: GoalId,
): Goal | null {
  const goal = goals.get(goalId);
  return goal?.spaceId === spaceId ? goal : null;
}

interface ThreadShellStatusLike {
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

interface LoopSchedulePreset {
  readonly label: string;
  readonly value: string | null;
}

export const LOOP_SCHEDULE_PRESETS: ReadonlyArray<LoopSchedulePreset> = [
  { label: "On events only", value: null },
  { label: "Every hour", value: "0 * * * *" },
  { label: "Every 4 hours", value: "0 */4 * * *" },
  { label: "Weekdays 09:00", value: "0 9 * * 1-5" },
];

interface CronFieldSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
}

const CRON_FIELD_SPECS: ReadonlyArray<CronFieldSpec> = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
];

const WEEKDAY_NAMES: Readonly<Record<number, string>> = {
  0: "Sunday",
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
  7: "Sunday",
};

function parseStrictInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function validateCronField(field: string, spec: CronFieldSpec): string | null {
  if (!field) return `Missing ${spec.name} field.`;
  const parts = field.split(",");
  for (const part of parts) {
    if (!part) return `Invalid empty list entry in ${spec.name} field.`;
    const slashParts = part.split("/");
    if (slashParts.length > 2) {
      return `Invalid step syntax "${part}" in ${spec.name} field.`;
    }
    const base = slashParts[0]!;
    const stepRaw = slashParts[1];
    if (stepRaw !== undefined) {
      const step = parseStrictInt(stepRaw);
      if (step === null || step <= 0) {
        return `Step must be a positive integer in ${spec.name} field.`;
      }
    }

    if (base === "*") continue;

    if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2) {
        return `Invalid range "${base}" in ${spec.name} field.`;
      }
      const start = parseStrictInt(bounds[0]!);
      const end = parseStrictInt(bounds[1]!);
      if (start === null || end === null || start < spec.min || end > spec.max || start > end) {
        return `Range "${base}" must be between ${spec.min} and ${spec.max} in ${spec.name} field.`;
      }
      continue;
    }

    const single = parseStrictInt(base);
    if (single === null || single < spec.min || single > spec.max) {
      return `Value "${base}" must be between ${spec.min} and ${spec.max} in ${spec.name} field.`;
    }
  }
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function describeValidCron(parts: ReadonlyArray<string>): string {
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const normalized = parts.join(" ");

  const preset = LOOP_SCHEDULE_PRESETS.find((p) => p.value === normalized);
  if (preset) return preset.label;

  if (hour === "*" && dom === "*" && month === "*" && dow === "*") {
    if (min === "*") return "Every minute";
    if (min.startsWith("*/")) {
      const step = parseStrictInt(min.slice(2));
      if (step === 1) return "Every minute";
      if (step !== null) return `Every ${step} minutes`;
    }
    const m = parseStrictInt(min);
    if (m !== null) return m === 0 ? "Every hour" : `Every hour at :${pad2(m)}`;
  }

  if (hour.startsWith("*/") && dom === "*" && month === "*" && dow === "*") {
    const hStep = parseStrictInt(hour.slice(2));
    const m = parseStrictInt(min);
    if (hStep !== null && m !== null) {
      const unit = hStep === 1 ? "hour" : `${hStep} hours`;
      return m === 0 ? `Every ${unit}` : `Every ${unit} at :${pad2(m)}`;
    }
  }

  const mVal = parseStrictInt(min);
  const hVal = parseStrictInt(hour);
  if (mVal !== null && hVal !== null && dom === "*" && month === "*") {
    const time = `${pad2(hVal)}:${pad2(mVal)}`;
    if (dow === "*") return `Daily at ${time}`;
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (dow === "0,6" || dow === "6,0") return `Weekends at ${time}`;
    const dVal = parseStrictInt(dow);
    if (dVal !== null && WEEKDAY_NAMES[dVal]) {
      return `Every ${WEEKDAY_NAMES[dVal]} at ${time}`;
    }
  }

  return `Cron: ${normalized}`;
}

type CronValidationResult =
  | { readonly ok: true; readonly normalized: string; readonly summary: string }
  | { readonly ok: false; readonly error: string };

/**
 * Validates a standard 5-field cron expression (`min hour dom month dow`)
 * and returns a human-readable schedule summary when valid.
 */
export function validateCronExpression(expr: string): CronValidationResult {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a 5-field cron expression (e.g. */30 * * * *)." };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      error: `Expected 5 fields (minute hour day month weekday), found ${fields.length}.`,
    };
  }
  for (let i = 0; i < 5; i++) {
    const err = validateCronField(fields[i]!, CRON_FIELD_SPECS[i]!);
    if (err) {
      return { ok: false, error: err };
    }
  }
  const normalized = fields.join(" ");
  return {
    ok: true,
    normalized,
    summary: describeValidCron(fields),
  };
}

export function activityLabel(activity: DerivedCheckActivity): string {
  switch (activity) {
    case "met":
      return "Met";
    case "working":
      return "Work under way";
    case "waiting_you":
      return "Waits on you";
    case "finished_unproven":
      return "Finished, unproven";
    case "stopped":
      return "Stopped";
    case "open":
      return "Not yet";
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
    const key = managedThreadKey(shell.environmentId, shell.id);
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

export function formatActivityBreakdown(activities: ReadonlyArray<DerivedCheckActivity>): {
  readonly label: string;
  readonly allMet: boolean;
} {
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
  if (working > 0) parts.push(`${working} under way`);
  if (stopped > 0) parts.push(`${stopped} stopped`);
  if (unproven > 0) parts.push(`${unproven} unproven`);
  if (open > 0) parts.push(`${open} not yet`);

  return { label: parts.join(" · "), allMet: false };
}

export function commandSummary(config: CommandVerifierConfig): string {
  if (config.mode === "shell") return config.command;
  return [config.executable, ...config.args]
    .map((part) => (/^[\w./:@-]+$/u.test(part) ? part : JSON.stringify(part)))
    .join(" ");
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
      const compact = commandSummary(config);
      const short = compact.length > 36 ? `${compact.slice(0, 35)}…` : compact;
      return `${config.mode === "exec" ? "Exec" : "Shell"} · ${short}`;
    }
  }
}

/** The loop preference and schedule survive a pause, but only active goals can wake. */
export function describeGoalLoop(goal: Pick<Goal, "status" | "loopEnabled" | "loopSchedule">) {
  if (!goal.loopEnabled) {
    return {
      active: false,
      title: "Loop is off",
      description:
        "Turn on to let Echo automatically re-evaluate checks and keep unmet work moving.",
    };
  }
  if (goal.status === "paused") {
    return {
      active: false,
      title: "Loop is paused",
      description: "Echo will use your saved loop settings when you resume this goal.",
    };
  }
  if (goal.status === "achieved") {
    return {
      active: false,
      title: "Loop has stopped",
      description: "Echo will use your saved loop settings if you reopen this goal.",
    };
  }
  const cadence = goal.loopSchedule
    ? `on schedule (${formatLoopScheduleLabel(goal.loopSchedule)})`
    : "on events only";
  return {
    active: true,
    title: "Loop is active",
    description: `Echo watches linked threads and wakes ${cadence} until every check is met.`,
  };
}

export function formatLoopScheduleLabel(schedule: string | null): string {
  if (!schedule || !schedule.trim()) return "On events only";
  const trimmed = schedule.trim();
  const preset = LOOP_SCHEDULE_PRESETS.find((p) => p.value === trimmed);
  if (preset) return preset.label;
  const validated = validateCronExpression(trimmed);
  return validated.ok ? validated.summary : trimmed;
}

/** A new date is due at 17:00 in the user's local zone. Selecting the current
 * day again preserves any more precise deadline supplied by the orchestrator. */
export function goalDeadline(day: Date, current: IsoDateTime | null): IsoDateTime {
  if (current && new Date(current).toDateString() === day.toDateString()) return current;
  const deadline = new Date(day.getTime());
  deadline.setHours(17, 0, 0, 0);
  return deadline.toISOString() as IsoDateTime;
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

interface GoalLoopRunEntry {
  readonly id: string;
  readonly at: IsoDateTime;
  readonly text: string;
  readonly tone?: "neutral" | "info" | "success" | "error";
}

function formatActivityEntryText(
  entry: ActivityEntry,
  checkById: ReadonlyMap<string, GoalCheck>,
): string {
  const check = checkById.get(entry.subjectId);
  const checkSuffix = check ? `: "${check.text}"` : "";
  switch (entry.verb) {
    case "goal.created":
      return "Goal created";
    case "goal.updated":
      return "Goal settings updated";
    case "goal.achieved":
      return "Goal marked as achieved";
    case "goal.reopened":
      return "Goal reopened";
    case "goal.loop_triggered":
      return "Loop run triggered";
    case "check.created":
      return `Added check${checkSuffix}`;
    case "check.met":
      return `Check met${checkSuffix}`;
    case "check.unmet":
      return `Marked unmet and held open${checkSuffix}`;
    case "check.verified":
      return `Verified check${checkSuffix}`;
    case "check.updated":
      return `Updated check${checkSuffix}`;
    default: {
      const detailSummary =
        typeof entry.detail.reason === "string"
          ? entry.detail.reason
          : typeof entry.detail.proofText === "string"
            ? entry.detail.proofText
            : null;
      const cleanVerb = entry.verb.replaceAll(".", " ").replaceAll("_", " ");
      return detailSummary ? `${cleanVerb}: ${detailSummary}` : `${cleanVerb}${checkSuffix}`;
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsIdentifierToken(haystack: string, id: string): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;
  const pattern = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(trimmed)}(?:$|[^a-z0-9_-])`, "i");
  return pattern.test(haystack);
}

function wakeMatchesGoal(reason: string, goal: Goal, checks: ReadonlyArray<GoalCheck>): boolean {
  // When a wake names an explicit `goal "<title>"`, match strictly against that target goal
  // so wakes for sibling goals in the same space never leak into this timeline.
  const quotedGoalMatch = /\bgoal\s+"([^"]+)"/i.exec(reason);
  if (quotedGoalMatch?.[1]) {
    const quotedTarget = quotedGoalMatch[1].trim().toLowerCase();
    return (
      quotedTarget === goal.title.trim().toLowerCase() ||
      quotedTarget === goal.id.trim().toLowerCase()
    );
  }

  if (containsIdentifierToken(reason, goal.id)) {
    return true;
  }

  return checks.some((check) => containsIdentifierToken(reason, check.id));
}

export function humanizeGoalWakeReason(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) return "Loop run";
  if (trimmed.startsWith("New Goal [")) return "New Goal ready to plan";
  if (trimmed.startsWith("Action [")) return "You answered an Action";
  if (trimmed.startsWith("follow_through:")) return "Checking the next step for your Goal";

  const unmetMatch = /\bhas\s+(\d+)\s+unmet\s+check(?:\(s\)|s)?\b/i.exec(trimmed);
  const unmetCount = unmetMatch?.[1] ? Number.parseInt(unmetMatch[1], 10) : null;
  const unmetSuffix =
    unmetCount !== null && Number.isFinite(unmetCount)
      ? ` · ${unmetCount} unmet ${unmetCount === 1 ? "check" : "checks"}`
      : "";

  if (/^(?:goal_loop[:_]manual(?:_trigger)?|manual_loop)\b/i.test(trimmed)) {
    return `Manual loop run${unmetSuffix}`;
  }
  if (/^goal_loop[:_]schedule\b/i.test(trimmed)) {
    return `Scheduled loop run${unmetSuffix}`;
  }
  if (/^goal_updated\b/i.test(trimmed)) {
    return `Re-evaluated after goal update${unmetSuffix}`;
  }
  if (/^check_(?:changed|created)\b/i.test(trimmed)) {
    return `Re-evaluated after check update${unmetSuffix}`;
  }
  if (/^goal_loop\b/i.test(trimmed)) {
    return `Loop run${unmetSuffix}`;
  }

  // Strip raw snake_case machine prefixes like `thread_settled:id:` before displaying.
  const stripped = trimmed.replace(/^[a-z]+(?:_[a-z]+)+(?:[:][a-z0-9_-]+)*:\s*/i, "").trim();
  if (!stripped) return `Loop run${unmetSuffix}`;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

/**
 * Combines relevant orchestrator wakes and goal/check activity entries into a
 * concise newest-first "What the loop did" timeline.
 */
export function deriveGoalLoopRuns(input: {
  readonly goal: Goal;
  readonly checks: ReadonlyArray<GoalCheck>;
  readonly wakes: Iterable<WakeRecord>;
  readonly recentActivity: ReadonlyArray<ActivityEntry>;
  readonly limit?: number;
}): ReadonlyArray<GoalLoopRunEntry> {
  const { goal, checks, wakes, recentActivity, limit = 8 } = input;
  const checkById = new Map<string, GoalCheck>(checks.map((c) => [c.id, c]));

  const entries: Array<GoalLoopRunEntry> = [];

  for (const wake of wakes) {
    if (wake.spaceId !== goal.spaceId) continue;
    if (!wakeMatchesGoal(wake.reason, goal, checks)) continue;

    const tone: GoalLoopRunEntry["tone"] =
      wake.status === "failed"
        ? "error"
        : wake.status === "settled"
          ? "success"
          : wake.status === "queued" || wake.status === "delivered"
            ? "info"
            : "neutral";

    entries.push({
      id: `wake:${wake.id}`,
      at: wake.settledAt ?? wake.createdAt,
      text: humanizeGoalWakeReason(wake.reason),
      tone,
    });
  }

  for (const act of recentActivity) {
    if (act.subjectId !== goal.id && !checkById.has(act.subjectId)) continue;
    entries.push({
      id: `act:${act.id}`,
      at: act.at,
      text: formatActivityEntryText(act, checkById),
      tone: act.verb === "check.met" || act.verb === "goal.achieved" ? "success" : "neutral",
    });
  }

  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

export interface CommandFields {
  readonly commandMode: CommandVerifierConfig["mode"];
  readonly executable: string;
  readonly args: ReadonlyArray<{ readonly id: number; readonly value: string }>;
  readonly command: string;
  readonly timeoutMs: number;
}

interface VerifierDraftInput extends CommandFields {
  readonly kind: VerifierKind;
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly pullRequestNumber: string;
  readonly branch: string;
  readonly repository: string;
  readonly relativePath: string;
}

export function buildVerifierConfigDraft(
  draft: VerifierDraftInput,
):
  | { readonly ok: true; readonly config: VerifierConfig }
  | { readonly ok: false; readonly error: string } {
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
      const num = parseStrictInt(draft.pullRequestNumber.trim());
      if (num === null || num <= 0) {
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
      const prNum = prRaw ? parseStrictInt(prRaw) : undefined;
      if (prNum === null || (prNum !== undefined && prNum <= 0)) {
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
      const target = {
        kind: "command",
        environmentId: draft.environmentId,
        projectId: draft.projectId,
        timeoutMs: Math.min(300_000, Math.max(1000, Math.round(draft.timeoutMs || 30_000))),
      } as const;
      if (draft.commandMode === "shell") {
        const command = draft.command.trim();
        if (!command) return { ok: false, error: "Enter a shell command to verify." };
        return { ok: true, config: { ...target, mode: "shell", command } };
      }
      const executable = draft.executable.trim();
      if (!executable) return { ok: false, error: "Enter an executable name or path." };
      const args = draft.args.map((arg) => arg.value);
      return { ok: true, config: { ...target, mode: "exec", executable, args } };
    }
  }
}
