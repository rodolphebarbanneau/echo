import { managedThreadKey } from "@echo/client/sync";
import type {
  ActivityEntry,
  CommandVerifierConfig,
  DerivedCheckActivity,
  EnvironmentId,
  Goal,
  GoalCheck,
  GoalCheckId,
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

function clockSlots(step: number, period: number, label: (slot: number) => string) {
  const values = Array.from({ length: Math.ceil(period / step) }, (_, index) =>
    label(index * step),
  );
  const tail = values.pop()!;
  return values.length ? values.join(", ") + " and " + tail : tail;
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
      if (step !== null) {
        if (60 % step === 0) return "Every " + step + " minutes";
        return "At " + clockSlots(step, 60, (slot) => ":" + pad2(slot)) + " each hour";
      }
    }
    const m = parseStrictInt(min);
    if (m !== null) return m === 0 ? "Every hour" : `Every hour at :${pad2(m)}`;
  }

  if (hour.startsWith("*/") && dom === "*" && month === "*" && dow === "*") {
    const hStep = parseStrictInt(hour.slice(2));
    const m = parseStrictInt(min);
    if (hStep !== null && m !== null) {
      if (24 % hStep !== 0) {
        return "At " + clockSlots(hStep, 24, (slot) => pad2(slot) + ":" + pad2(m)) + " each day";
      }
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
      return "A linked run ended";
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
      return "secondary";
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

export function formatActivityBreakdown(
  activities: ReadonlyArray<DerivedCheckActivity>,
  checks?: readonly GoalCheck[],
): {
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
  let ended = 0;
  let forReview = 0;
  let open = 0;

  for (const [index, act] of activities.entries()) {
    const check = checks?.[index];
    if (
      (act === "open" || act === "finished_unproven") &&
      check?.decider === "human" &&
      !check.heldOpen
    ) {
      forReview++;
      continue;
    }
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
        ended += 1;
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
  if (forReview > 0) parts.push(forReview + " for your review");
  if (ended > 0) parts.push(ended + " with completed runs");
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
export function describeGoalLoop(
  goal: Pick<Goal, "status" | "loopEnabled" | "loopSchedule">,
  automationPaused = false,
) {
  const cadence = formatLoopScheduleLabel(goal.loopSchedule);
  const preference = goal.loopEnabled ? "On · " + cadence : "Off";
  if (goal.status === "paused") {
    return {
      active: false,
      title: "Loop is paused",
      summary: "Paused · Saved for resume · " + preference,
      description:
        "No new scheduling for this Goal. Running threads may continue. Editing these settings leaves the Goal paused." +
        (goal.loopEnabled
          ? " Echo may review it as soon as it resumes."
          : " The loop stays off on resume.") +
        (automationPaused ? " Workspace automation is also paused." : ""),
    };
  }
  if (goal.status === "achieved") {
    return {
      active: false,
      title: "Goal achieved",
      summary: "Saved for reopening · " + preference,
      description:
        "Reopen this Goal to use its saved loop settings. Editing them keeps the Goal achieved.",
    };
  }
  if (!goal.loopEnabled) {
    return {
      active: false,
      title: "Loop is off",
      summary: "Loop off",
      description:
        "Turn on to let Echo review this Goal automatically." +
        (automationPaused ? " Workspace automation is paused." : ""),
    };
  }
  if (automationPaused)
    return {
      active: false,
      title: "Workspace automation paused",
      summary: "Automation paused · Saved · " + cadence,
      description:
        "Resume workspace automation to allow new Goal reviews. Changes here only update the saved settings.",
    };
  return {
    active: true,
    title: "Loop is on",
    summary: "Loop on · " + cadence,
    description: goal.loopSchedule
      ? cadence + " on the Master’s local clock. These times allow a review when work is eligible."
      : "Echo reviews this Goal on relevant events. There is no periodic schedule.",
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

export type GoalLoopRunTone = "neutral" | "info" | "warning" | "success" | "error";

export type GoalLoopRunCategory = "goal_edit" | "check_event" | "loop_run" | "unattributed";

export type GoalLoopRunAttribution = "attributed" | "unattributed";

export interface GoalLoopRunDetailItem {
  readonly id: string;
  readonly at: IsoDateTime;
  readonly event: string;
  readonly result: string;
  readonly tone: GoalLoopRunTone;
  readonly impact?: string | undefined;
  readonly nextStep?: string | undefined;
  readonly diagnostic?: string | undefined;
}

export interface GoalLoopRunEntry {
  readonly id: string;
  readonly at: IsoDateTime;
  readonly text: string;
  readonly event: string;
  readonly result: string;
  readonly tone: GoalLoopRunTone;
  readonly category: GoalLoopRunCategory;
  readonly attribution: GoalLoopRunAttribution;
  readonly checkId?: GoalCheckId | undefined;
  readonly checkText?: string | undefined;
  readonly impact?: string | undefined;
  readonly nextStep?: string | undefined;
  readonly count: number;
  readonly mixedOutcomes: boolean;
  readonly items: ReadonlyArray<GoalLoopRunDetailItem>;
}

interface RawTimelineEvent {
  readonly id: string;
  readonly at: IsoDateTime;
  readonly text: string;
  readonly event: string;
  readonly result: string;
  readonly tone: GoalLoopRunTone;
  readonly category: GoalLoopRunCategory;
  readonly attribution: GoalLoopRunAttribution;
  readonly checkId?: GoalCheckId | undefined;
  readonly checkText?: string | undefined;
  readonly impact?: string | undefined;
  readonly nextStep?: string | undefined;
  readonly diagnostic?: string | undefined;
  readonly groupKey: string | null;
}

function redactDiagnosticText(value: string): string {
  const redacted = value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_-]{8,}\b/gu, "[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, "[REDACTED]")
    .replace(
      /\b(token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/giu,
      "$1=[REDACTED]",
    )
    .replace(/\s+/gu, " ")
    .trim();
  return redacted.length > 400 ? `${redacted.slice(0, 399)}…` : redacted;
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

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readStringArray(value: unknown): ReadonlyArray<string> {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function formatGoalUpdatedActivity(entry: ActivityEntry): RawTimelineEvent {
  const d = entry.detail;
  const prevStatus = readString(d.previousStatus);
  const nextStatus = readString(d.status);
  const changed = new Set(readStringArray(d.changedFields));
  const diagnosticParts: Array<string> = ["verb=goal.updated"];
  if (prevStatus && nextStatus) diagnosticParts.push(`status:${prevStatus}->${nextStatus}`);
  if (changed.size > 0) diagnosticParts.push(`fields=${Array.from(changed).join(",")}`);
  const diagnostic = redactDiagnosticText(diagnosticParts.join(" · "));

  const statusChanged =
    nextStatus !== undefined && (prevStatus === undefined || prevStatus !== nextStatus);
  if (statusChanged && nextStatus === "achieved") {
    const event = prevStatus === "paused" ? "Goal resumed and achieved" : "Goal marked as achieved";
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: event,
      event,
      result: "Achieved",
      tone: "success",
      category: "goal_edit",
      attribution: "attributed",
      impact:
        prevStatus === "paused"
          ? "All active checks were already met on resume"
          : "Goal status changed to achieved",
      diagnostic,
      groupKey: null,
    };
  }
  if (statusChanged && nextStatus === "paused") {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: "Goal paused",
      event: "Goal paused",
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      impact: "Automatic loop scheduling is paused for this Goal",
      diagnostic,
      groupKey: null,
    };
  }
  if (statusChanged && nextStatus === "active") {
    const reopened = prevStatus === "achieved" || d.achievedAt === null;
    const event = reopened ? "Goal reopened" : "Goal resumed";
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: event,
      event,
      result: reopened ? "Reopened" : "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      impact: reopened ? "Goal returned to active tracking" : "Goal is active again",
      diagnostic,
      groupKey: null,
    };
  }

  const loopEnabled = readBoolean(d.loopEnabled);
  const prevLoopEnabled = readBoolean(d.previousLoopEnabled);
  if (
    loopEnabled !== undefined &&
    (prevLoopEnabled === undefined || prevLoopEnabled !== loopEnabled)
  ) {
    const event = loopEnabled ? "Loop turned on" : "Loop turned off";
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: event,
      event,
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      impact: loopEnabled ? "Saved loop preference enabled" : "Saved loop preference turned off",
      diagnostic,
      groupKey: null,
    };
  }

  if (changed.has("loopSchedule") || "loopSchedule" in d) {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: "Loop schedule updated",
      event: "Loop schedule updated",
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      impact:
        d.loopSchedule === null
          ? "Switched to event-driven reviews"
          : "Updated saved review schedule",
      diagnostic,
      groupKey: null,
    };
  }

  if (changed.has("title") || (typeof d.title === "string" && d.title.trim().length > 0)) {
    const nextTitle = readString(d.title);
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: "Goal renamed",
      event: "Goal renamed",
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      impact: nextTitle ? `Renamed to "${nextTitle}"` : "Updated Goal title",
      diagnostic,
      groupKey: null,
    };
  }

  if (changed.has("closeMode") || typeof d.closeMode === "string") {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: "Goal completion rule updated",
      event: "Goal completion rule updated",
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      diagnostic,
      groupKey: null,
    };
  }

  if (changed.has("dueAt") || "dueAt" in d) {
    const cleared = d.dueAt === null;
    const event = cleared ? "Goal due date cleared" : "Goal due date updated";
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: event,
      event,
      result: "Goal edit",
      tone: "neutral",
      category: "goal_edit",
      attribution: "attributed",
      diagnostic,
      groupKey: null,
    };
  }

  return {
    id: `act:${entry.id}`,
    at: entry.at,
    text: "Goal settings updated",
    event: "Goal settings updated",
    result: "Goal edit",
    tone: "neutral",
    category: "goal_edit",
    attribution: "attributed",
    diagnostic,
    groupKey: null,
  };
}

function formatCheckUpdatedActivity(
  entry: ActivityEntry,
  check: GoalCheck | undefined,
  goalId: GoalId,
): RawTimelineEvent {
  const d = entry.detail;
  const checkId = check?.id;
  const checkText = check?.text;
  const checkSuffix = checkText ? `: "${checkText}"` : "";
  const caller = readString(d.caller);
  const met = readBoolean(d.met);
  const prevMet = readBoolean(d.previousMet);
  const heldOpen = readBoolean(d.heldOpen);
  const prevHeldOpen = readBoolean(d.previousHeldOpen);
  const status = readString(d.status);
  const prevStatus = readString(d.previousStatus);
  const verified = readBoolean(d.verified) === true;
  const outcome = readString(d.verificationOutcome);
  const verificationFailed = outcome === "failed" || readBoolean(d.verificationFailed) === true;
  const commandTimedOut = readBoolean(d.commandTimedOut) === true;
  const proofKind = readString(d.proofKind);
  const goalStatusBefore = readString(d.goalStatusBefore);
  const goalStatusAfter = readString(d.goalStatusAfter);
  const changed = new Set(readStringArray(d.changedFields));
  const goalImpact =
    goalStatusAfter && goalStatusAfter !== goalStatusBefore
      ? goalStatusAfter === "achieved"
        ? "Goal achieved"
        : goalStatusAfter === "active" && goalStatusBefore === "achieved"
          ? "Goal reopened"
          : undefined
      : undefined;

  const diagnosticParts = ["verb=check.updated"];
  if (caller) diagnosticParts.push(`caller=${caller}`);
  if (outcome) diagnosticParts.push(`verification=${outcome}`);
  if (prevMet !== undefined && met !== undefined) diagnosticParts.push(`met:${prevMet}->${met}`);
  else if (met !== undefined) diagnosticParts.push(`met=${met}`);
  if (prevHeldOpen !== undefined && heldOpen !== undefined) {
    diagnosticParts.push(`heldOpen:${prevHeldOpen}->${heldOpen}`);
  }
  if (changed.size > 0) diagnosticParts.push(`fields=${Array.from(changed).join(",")}`);
  const diagnostic = redactDiagnosticText(diagnosticParts.join(" · "));

  // A stored verdict is independent from this probe. Older events set verified
  // whenever a command ran, even if it never produced a verdict.
  if (prevMet === false && met === true && (caller !== "verifier" || outcome === "passed")) {
    const byVerifier = caller === "verifier" || proofKind === "verifier";
    const event = byVerifier ? `Check verified and met${checkSuffix}` : `Check met${checkSuffix}`;
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: event,
      event: byVerifier ? "Check verified and met" : "Check met",
      result: "Met",
      tone: "success",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      impact:
        goalImpact ?? (byVerifier ? "Confirmed by automated verifier" : "Marked met by reviewer"),
      diagnostic,
      groupKey: null,
    };
  }

  // Confirmed transition from met to unmet.
  if (prevMet === true && met === false) {
    if (heldOpen === true && prevHeldOpen !== true) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Marked unmet and held open${checkSuffix}`,
        event: "Check marked unmet",
        result: "Held open",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: goalImpact ?? "Held open so automated checks will not close it",
        nextStep: "Clear the hold or mark met when ready",
        diagnostic,
        groupKey: null,
      };
    }
    if (caller === "verifier") {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Check reopened by verifier${checkSuffix}`,
        event: "Check reopened by verifier",
        result: "Reopened",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: goalImpact ?? "Automated verifier no longer passes",
        nextStep: "View check to inspect the latest verification",
        diagnostic,
        groupKey: null,
      };
    }
    if (changed.has("verifier")) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Updated check verifier${checkSuffix}`,
        event: "Check verifier updated",
        result: "Updated",
        tone: "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: goalImpact ?? "Previous automated proof cleared after verifier change",
        diagnostic,
        groupKey: null,
      };
    }
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Check marked unmet${checkSuffix}`,
      event: "Check marked unmet",
      result: "Reopened",
      tone: "warning",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      impact: goalImpact ?? "Check returned to unmet",
      diagnostic,
      groupKey: null,
    };
  }

  // Hold state changes without changing met.
  if (prevHeldOpen === false && heldOpen === true) {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Held check open${checkSuffix}`,
      event: "Check held open",
      result: "Held open",
      tone: "warning",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      impact: "Automated verification will not mark this check met",
      nextStep: "Clear the hold when ready",
      diagnostic,
      groupKey: null,
    };
  }
  if (prevHeldOpen === true && heldOpen === false) {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Cleared hold on check${checkSuffix}`,
      event: "Check hold cleared",
      result: "Updated",
      tone: "neutral",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      impact: "Check is eligible for verification again",
      diagnostic,
      groupKey: null,
    };
  }

  // Proposal / lifecycle transitions.
  if (prevStatus === "proposed" && status === "active") {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Accepted proposed check${checkSuffix}`,
      event: "Proposed check accepted",
      result: "Updated",
      tone: "neutral",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      impact: "Added to active checklist",
      diagnostic,
      groupKey: null,
    };
  }
  if (prevStatus === "proposed" && status === "removed") {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Dismissed proposed check${checkSuffix}`,
      event: "Proposed check dismissed",
      result: "Updated",
      tone: "neutral",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      diagnostic,
      groupKey: null,
    };
  }
  if (status === "removed") {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Removed check${checkSuffix}`,
      event: "Check removed",
      result: "Updated",
      tone: "neutral",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      diagnostic,
      groupKey: null,
    };
  }

  // Verifier runs that did not transition `met`.
  if (caller === "verifier" || verified) {
    if (commandTimedOut) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verification timed out${checkSuffix}`,
        event: "Verification timed out",
        result: "Failed",
        tone: "error",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Verification timed out. The previous verdict is unchanged.",
        nextStep: "Inspect the check verifier and run again",
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:verify` : null,
      };
    }
    if (
      outcome === "inconclusive" ||
      (met === true && outcome !== "passed" && !verificationFailed)
    ) {
      const unavailable = outcome === "inconclusive";
      const event = unavailable ? "Verification inconclusive" : "Verification recorded";
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: event + checkSuffix,
        event,
        result: unavailable ? "No verdict" : "Outcome unknown",
        tone: unavailable ? "warning" : "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: unavailable
          ? "The command returned no verdict. Previous evidence was kept."
          : "This older record does not show whether verification passed.",
        nextStep: checkId ? "Review the evidence before verifying again" : undefined,
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:unknown` : null,
      };
    }
    if (verificationFailed && met === true) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verification failed${checkSuffix}`,
        event: "Verification failed",
        result: "Failed",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact:
          proofKind === "attestation"
            ? "The reviewer’s attestation still marks this check met."
            : "The previous verdict is unchanged.",
        nextStep: "Review the evidence and decide whether to reopen the check",
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:failed` : null,
      };
    }
    if (heldOpen === true && met === false) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verifier ran while held open${checkSuffix}`,
        event: "Verifier ran",
        result: "Held open",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Check stays unmet while held open",
        nextStep: "Clear the hold or mark met manually",
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:verify` : null,
      };
    }
    if (outcome === "passed" && met === false) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verifier passed${checkSuffix}`,
        event: "Verifier passed",
        result: "Awaiting review",
        tone: "info",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "A reviewer still needs to mark this check met.",
        nextStep: "Review the evidence",
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:review` : null,
      };
    }
    if (verificationFailed || met === false) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verification ran${checkSuffix}`,
        event: "Verification ran",
        result: verificationFailed ? "Not met" : "Unmet",
        tone: "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: verificationFailed
          ? "Verifier did not pass; check remains unmet"
          : "Check remains unmet",
        nextStep: checkId ? "View check to inspect current evidence" : undefined,
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:verify` : null,
      };
    }
    if (outcome === "passed" && prevMet === true && met === true) {
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verification confirmed${checkSuffix}`,
        event: "Verification confirmed",
        result: "Met",
        tone: "success",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Check remains confirmed met",
        diagnostic,
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:verify_ok` : null,
      };
    }
  }

  if (changed.has("commandApproval")) {
    return {
      id: `act:${entry.id}`,
      at: entry.at,
      text: `Approved verification command${checkSuffix}`,
      event: "Verification command approved",
      result: "Updated",
      tone: "neutral",
      category: "check_event",
      attribution: "attributed",
      checkId,
      checkText,
      diagnostic,
      groupKey: null,
    };
  }

  return {
    id: `act:${entry.id}`,
    at: entry.at,
    text: `Updated check${checkSuffix}`,
    event: "Check updated",
    result: "Updated",
    tone: "neutral",
    category: "check_event",
    attribution: "attributed",
    checkId,
    checkText,
    impact: goalImpact ?? (changed.has("verifier") ? "Verifier settings changed" : undefined),
    diagnostic,
    groupKey: null,
  };
}

function formatActivityEntry(
  entry: ActivityEntry,
  checkById: ReadonlyMap<string, GoalCheck>,
  goalId: GoalId,
): RawTimelineEvent {
  const check = checkById.get(entry.subjectId);
  const checkId = check?.id;
  const checkText = check?.text;
  const checkSuffix = checkText ? `: "${checkText}"` : "";

  switch (entry.verb) {
    case "goal.created":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: "Goal created",
        event: "Goal created",
        result: "Goal edit",
        tone: "neutral",
        category: "goal_edit",
        attribution: "attributed",
        diagnostic: "verb=goal.created",
        groupKey: null,
      };
    case "goal.updated":
      return formatGoalUpdatedActivity(entry);
    case "goal.achieved":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: "Goal marked as achieved",
        event: "Goal marked as achieved",
        result: "Achieved",
        tone: "success",
        category: "goal_edit",
        attribution: "attributed",
        impact: "Goal status changed to achieved",
        diagnostic: "verb=goal.achieved",
        groupKey: null,
      };
    case "goal.reopened":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: "Goal reopened",
        event: "Goal reopened",
        result: "Reopened",
        tone: "neutral",
        category: "goal_edit",
        attribution: "attributed",
        impact: "Goal returned to active tracking",
        diagnostic: "verb=goal.reopened",
        groupKey: null,
      };
    case "goal.loop_triggered":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: "Loop run triggered",
        event: "Loop run triggered",
        result: "Queued",
        tone: "info",
        category: "loop_run",
        attribution: "attributed",
        impact: "Manual review requested",
        diagnostic: "verb=goal.loop_triggered",
        groupKey: null,
      };
    case "check.created":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Added check${checkSuffix}`,
        event: "Check added",
        result: "Updated",
        tone: "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        diagnostic: "verb=check.created",
        groupKey: null,
      };
    case "check.met":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Check met${checkSuffix}`,
        event: "Check met",
        result: "Met",
        tone: "success",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Confirmed met",
        diagnostic: "verb=check.met",
        groupKey: null,
      };
    case "check.unmet":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Marked unmet and held open${checkSuffix}`,
        event: "Check marked unmet",
        result: "Held open",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Held open so automated checks will not close it",
        nextStep: "Clear the hold or mark met when ready",
        diagnostic: "verb=check.unmet",
        groupKey: null,
      };
    case "check.verified": {
      const confirmedMet = readBoolean(entry.detail.met) === true;
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verified check${checkSuffix}`,
        event: "Check verified",
        result: confirmedMet ? "Met" : "Verified",
        tone: confirmedMet ? "success" : "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        diagnostic: "verb=check.verified",
        groupKey: null,
      };
    }
    case "check.updated":
      return formatCheckUpdatedActivity(entry, check, goalId);
    case "check.verification_unavailable": {
      const reason = readString(entry.detail.reason);
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Verification unavailable${checkSuffix}`,
        event: "Verification unavailable",
        result: "Blocked",
        tone: "warning",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        impact: "Verifier could not reach its source; previous verdict kept",
        nextStep: "Check verifier access and try again",
        diagnostic: redactDiagnosticText(
          reason
            ? `verb=check.verification_unavailable · ${reason}`
            : "verb=check.verification_unavailable",
        ),
        groupKey: checkId ? `check_retry:${goalId}:${checkId}:unavailable` : null,
      };
    }
    case "check.removed":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Removed check${checkSuffix}`,
        event: "Check removed",
        result: "Updated",
        tone: "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        diagnostic: "verb=check.removed",
        groupKey: null,
      };
    case "check.restored":
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: `Restored check${checkSuffix}`,
        event: "Check restored",
        result: "Updated",
        tone: "neutral",
        category: "check_event",
        attribution: "attributed",
        checkId,
        checkText,
        diagnostic: "verb=check.restored",
        groupKey: null,
      };
    default: {
      const isCheck = entry.subjectType === "check" || check !== undefined;
      const reason = readString(entry.detail.reason);
      return {
        id: `act:${entry.id}`,
        at: entry.at,
        text: isCheck ? `Check activity recorded${checkSuffix}` : "Goal activity recorded",
        event: isCheck ? "Check activity recorded" : "Goal activity recorded",
        result: "Updated",
        tone: "neutral",
        category: isCheck ? "check_event" : "goal_edit",
        attribution: "attributed",
        checkId,
        checkText,
        diagnostic: redactDiagnosticText(
          reason ? `verb=${entry.verb} · ${reason}` : `verb=${entry.verb}`,
        ),
        groupKey: null,
      };
    }
  }
}

type DispatcherTag =
  | { readonly kind: "skipped"; readonly detail: string }
  | { readonly kind: "not_delivered"; readonly detail: string }
  | { readonly kind: "delivery_unconfirmed"; readonly detail: string }
  | { readonly kind: "stale_ttl" }
  | { readonly kind: "space_archived" };

function stripDispatcherTags(rawReason: string): {
  readonly baseReason: string;
  readonly tags: ReadonlyArray<DispatcherTag>;
} {
  let rest = rawReason.trim();
  const tags: Array<DispatcherTag> = [];
  for (let i = 0; i < 4; i++) {
    const skipped = /\s*\[SKIPPED:\s*([^\]]+)\]\s*$/iu.exec(rest);
    if (skipped) {
      tags.push({ kind: "skipped", detail: skipped[1]!.trim() });
      rest = rest.slice(0, skipped.index).trim();
      continue;
    }
    const notDelivered = /\s*\[NOT DELIVERED:\s*([^\]]+)\]\s*$/iu.exec(rest);
    if (notDelivered) {
      tags.push({ kind: "not_delivered", detail: notDelivered[1]!.trim() });
      rest = rest.slice(0, notDelivered.index).trim();
      continue;
    }
    const unconfirmed = /\s*\[DELIVERY UNCONFIRMED:\s*([^\]]+)\]\s*$/iu.exec(rest);
    if (unconfirmed) {
      tags.push({ kind: "delivery_unconfirmed", detail: unconfirmed[1]!.trim() });
      rest = rest.slice(0, unconfirmed.index).trim();
      continue;
    }
    const stale = /\s*\[STALE_TTL_EXPIRED\]\s*$/iu.exec(rest);
    if (stale) {
      tags.push({ kind: "stale_ttl" });
      rest = rest.slice(0, stale.index).trim();
      continue;
    }
    const archived = /\s*\[SPACE_ARCHIVED\]\s*$/iu.exec(rest);
    if (archived) {
      tags.push({ kind: "space_archived" });
      rest = rest.slice(0, archived.index).trim();
      continue;
    }
    break;
  }
  return { baseReason: rest, tags };
}

const CLAUSE_STARTER_RE =
  /^(?:goal_loop|manual_loop|goal_updated:|check_(?:changed|created|accepted|verified):|thread_settled:|follow_through:|New\s+Goal\s+\[|Action\s+\[|Thread\s+"|Worker\b|Account\s+for\b|Review\s+the\b|The\s+queued\b|Space\s+report:|Routed\s+from\s+Root:|Check\s+the\s+delivery\b|Goal\s+\[|[a-z]+(?:_[a-z]+)+:)/iu;

function splitWakeClauses(reason: string): ReadonlyArray<string> {
  const clauses: Array<string> = [];
  for (const line of reason.split(/\r?\n+/u)) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    let inQuotes = false;
    let start = 0;
    for (let i = 0; i < trimmedLine.length; i++) {
      const ch = trimmedLine[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ";") {
        const after = trimmedLine.slice(i + 1).trimStart();
        if (!inQuotes || CLAUSE_STARTER_RE.test(after)) {
          const segment = trimmedLine.slice(start, i).trim();
          if (segment) clauses.push(segment);
          start = i + 1;
          inQuotes = false;
        }
      }
    }
    const tail = trimmedLine.slice(start).trim();
    if (tail) clauses.push(tail);
  }
  return clauses;
}

type WakeClauseKind =
  | "manual"
  | "schedule"
  | "resume"
  | "goal_updated"
  | "check_updated"
  | "new_goal"
  | "action_answered"
  | "follow_through"
  | "worker_update"
  | "worker_failed"
  | "worker_cancelled"
  | "worker_blocked"
  | "worker_needs_input"
  | "queue_cleared"
  | "unknown";

interface WakeBlockerSignal {
  readonly label: string;
  readonly impact: string;
  readonly nextStep?: string | undefined;
  readonly tone: "warning" | "error";
}

interface ParsedGoalTarget {
  readonly goalId: string;
  readonly idleCount: number | null;
}

interface ParsedWakeClause {
  readonly raw: string;
  readonly kind: WakeClauseKind;
  readonly explicitGoalTargets: ReadonlyArray<ParsedGoalTarget>;
  readonly explicitCheckTargets: ReadonlyArray<string>;
  readonly triggerCheckId: string | null;
  readonly legacyTitleTargets: ReadonlyArray<string>;
  readonly unmetCount: number | null;
  readonly blocker: WakeBlockerSignal | null;
}

function parseUnmetCount(text: string): number | null {
  const match = /\bhas\s+(\d+)\s+unmet\s+check(?:\(s\)|s)?\b/iu.exec(text);
  if (!match?.[1]) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(n) ? n : null;
}

function parseIdleCount(text: string): number | null {
  const match = /\((\d+)\s+idle\)/iu.exec(text);
  if (!match?.[1]) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(n) ? n : null;
}

function stripQuotedSegments(text: string): string {
  return text.replace(/"[^"]*"/gu, '""');
}

function extractBatchedGoalTargets(rest: string): ReadonlyArray<ParsedGoalTarget> {
  if (!/^Goal\s+\[[^\]]+\]/iu.test(rest)) return [];
  const segments = rest.split(/(?<=idle\)|"|\])\s*,\s*(?=Goal\s+\[)/iu);
  const targets: Array<ParsedGoalTarget> = [];
  for (const segment of segments) {
    const match = /^Goal\s+\[([^\]]+)\](.*)$/iu.exec(segment.trim());
    if (!match?.[1]) continue;
    targets.push({
      goalId: match[1].trim(),
      idleCount: parseIdleCount(match[2] ?? ""),
    });
  }
  return targets;
}

function extractLegacyQuotedGoalTitle(text: string): string | null {
  const full = /\bgoal\s+"(.+)"(?=\s+has\s+\d+\s+unmet\b|\s*\(\d+\s+idle\)|\s*$)/iu.exec(text);
  if (full?.[1]) return full[1].trim();
  const simple = /\bgoal\s+"([^"]+)"/iu.exec(text);
  return simple?.[1]?.trim() || null;
}

function detectClauseBlocker(text: string): WakeBlockerSignal | null {
  if (/\bWorker\s+review\s+needs\s+attention\b/iu.test(text)) {
    return {
      label: "Review blocked",
      impact: "Automated review needs attention after repeated attempts",
      nextStep: "Inspect the check or linked worker thread",
      tone: "warning",
    };
  }
  if (/\bWorker\s+verification\s+needs\s+attention\b/iu.test(text)) {
    return {
      label: "Verification blocked",
      impact: "Automated verification failed after repeated attempts",
      nextStep: "Check verifier access or verify again",
      tone: "warning",
    };
  }
  if (/\bneeds\s+help\s+with\s+manual\s+setup\b|\bSetup\s+is\s+incomplete\b/iu.test(text)) {
    return {
      label: "Setup blocked",
      impact: "Manual setup is still incomplete",
      nextStep: "Complete the manual setup step or open the Action",
      tone: "warning",
    };
  }
  if (/\bneeds\s+input\b/iu.test(text)) {
    return {
      label: "Waiting for input",
      impact: "Worker paused until a question is answered",
      nextStep: "Answer the open Action to continue",
      tone: "warning",
    };
  }
  if (/\bsettled\s*\(\s*failed\s*\)/iu.test(text)) {
    return {
      label: "Worker failed",
      impact: "A linked worker run failed",
      nextStep: "Inspect the check and worker run",
      tone: "error",
    };
  }
  if (
    /\b(?:review\s+blocked|settled\s*\(\s*blocked\s*\)|blocked\s+result|\bis\s+blocked)\b/iu.test(
      text,
    )
  ) {
    return {
      label: "Review blocked",
      impact: "Work is blocked and waiting on review",
      nextStep: "Open the check to see what is blocked",
      tone: "warning",
    };
  }
  return null;
}

function parseWakeClause(rawClause: string): ParsedWakeClause {
  const clause = rawClause.trim();
  const unmetCount = parseUnmetCount(clause);
  const blocker = detectClauseBlocker(clause);

  // 1. Anchored single-target `Goal [<id>]` formats emitted by server producers.
  const manualGoal =
    /^(?:goal_loop[:_]manual(?:_trigger)?|manual_loop):\s*Goal\s+\[([^\]]+)\](.*)$/iu.exec(clause);
  if (manualGoal?.[1]) {
    return {
      raw: clause,
      kind: "manual",
      explicitGoalTargets: [
        { goalId: manualGoal[1].trim(), idleCount: parseIdleCount(manualGoal[2] ?? "") },
      ],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const newGoal = /^New\s+Goal\s+\[([^\]]+)\]/iu.exec(clause);
  if (newGoal?.[1]) {
    return {
      raw: clause,
      kind: "new_goal",
      explicitGoalTargets: [{ goalId: newGoal[1].trim(), idleCount: null }],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const followThroughGoal = /^follow_through:\s*Goal\s+\[([^\]]+)\]/iu.exec(clause);
  if (followThroughGoal?.[1]) {
    return {
      raw: clause,
      kind: "follow_through",
      explicitGoalTargets: [{ goalId: followThroughGoal[1].trim(), idleCount: null }],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const actionClause = /^Action\s+\[([^\]]+)\](.*)$/iu.exec(clause);
  if (actionClause) {
    const continueGoal = /\bContinue\s+Goal\s+\[([^\]]+)\]/iu.exec(actionClause[2] ?? "");
    return {
      raw: clause,
      kind: "action_answered",
      explicitGoalTargets: continueGoal?.[1]
        ? [{ goalId: continueGoal[1].trim(), idleCount: null }]
        : [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  // 2. Colon-prefixed legacy ID targets (`goal_loop:manual_trigger:goal_1`, `follow_through:goal_1`, standalone `goal_updated:goal_1`).
  const manualColonId = /^(?:goal_loop[:_]manual(?:_trigger)?|manual_loop):([a-z0-9_-]+)$/iu.exec(
    clause,
  );
  if (manualColonId?.[1]) {
    return {
      raw: clause,
      kind: "manual",
      explicitGoalTargets: [{ goalId: manualColonId[1].trim(), idleCount: null }],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const followThroughId = /^follow_through:([a-z0-9_-]+)$/iu.exec(clause);
  if (followThroughId?.[1]) {
    return {
      raw: clause,
      kind: "follow_through",
      explicitGoalTargets: [{ goalId: followThroughId[1].trim(), idleCount: null }],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const standaloneGoalUpdated = /^goal_updated:([a-z0-9_-]+)$/iu.exec(clause);
  if (standaloneGoalUpdated?.[1]) {
    return {
      raw: clause,
      kind: "goal_updated",
      explicitGoalTargets: [{ goalId: standaloneGoalUpdated[1].trim(), idleCount: null }],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  // 3. Trigger-prefixed evaluation clauses (`<trigger>: <targets>`).
  const prefixed =
    /^(goal_loop[:_]schedule|goal_loop[:_]resume|goal_loop[:_]manual(?:_trigger)?|manual_loop|goal_loop|goal_updated:[a-z0-9_-]+|check_(?:changed|created|accepted|verified):[a-z0-9_-]+|thread_settled:[a-z0-9_-]+):\s*(.+)$/iu.exec(
      clause,
    );
  if (prefixed?.[1] && prefixed[2]) {
    const prefix = prefixed[1];
    const rest = prefixed[2].trim();
    const checkTriggerMatch = /^check_(?:changed|created|accepted|verified):([a-z0-9_-]+)$/iu.exec(
      prefix,
    );
    const triggerCheckId = checkTriggerMatch?.[1]?.trim() ?? null;
    const kind: WakeClauseKind = /^goal_loop[:_]schedule$/iu.test(prefix)
      ? "schedule"
      : /^goal_loop[:_]resume$/iu.test(prefix)
        ? "resume"
        : /^(?:goal_loop[:_]manual(?:_trigger)?|manual_loop)$/iu.test(prefix)
          ? "manual"
          : /^goal_updated:/iu.test(prefix)
            ? "goal_updated"
            : triggerCheckId
              ? "check_updated"
              : /^thread_settled:/iu.test(prefix)
                ? "worker_update"
                : "schedule";

    const batchedTargets = extractBatchedGoalTargets(rest);
    if (batchedTargets.length > 0) {
      return {
        raw: clause,
        kind,
        explicitGoalTargets: batchedTargets,
        explicitCheckTargets: [],
        triggerCheckId,
        legacyTitleTargets: [],
        unmetCount,
        blocker,
      };
    }

    const legacyTitle = extractLegacyQuotedGoalTitle(rest);
    if (legacyTitle) {
      return {
        raw: clause,
        kind,
        explicitGoalTargets: [],
        explicitCheckTargets: [],
        triggerCheckId,
        legacyTitleTargets: [legacyTitle],
        unmetCount,
        blocker,
      };
    }

    // Check-triggered clause without a Goal target (e.g. `check_changed:chk_1: Review blocked`).
    if (triggerCheckId) {
      return {
        raw: clause,
        kind: blocker ? "worker_blocked" : kind,
        explicitGoalTargets: [],
        explicitCheckTargets: [triggerCheckId],
        triggerCheckId,
        legacyTitleTargets: [],
        unmetCount,
        blocker,
      };
    }

    return {
      raw: clause,
      kind,
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  // 4. Standalone check-only clauses (`check_changed:chk_1`, `check_created:chk_1`, etc.).
  const standaloneCheck =
    /^check_(?:changed|created|accepted|verified):([a-z0-9_-]+)(?:\s+(.*))?$/iu.exec(clause);
  if (standaloneCheck?.[1]) {
    return {
      raw: clause,
      kind: blocker ? "worker_blocked" : "check_updated",
      explicitGoalTargets: [],
      explicitCheckTargets: [standaloneCheck[1].trim()],
      triggerCheckId: standaloneCheck[1].trim(),
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  // 5. Known worker / operational clauses.
  if (
    /^Account\s+for\s+remaining\s+items\b/iu.test(clause) ||
    /^Review\s+the\s+remaining\s+work\b/iu.test(clause)
  ) {
    return {
      raw: clause,
      kind: "worker_update",
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }
  if (/^The\s+queued\s+work\s+is\s+no\s+longer\s+pending/iu.test(clause)) {
    return {
      raw: clause,
      kind: "queue_cleared",
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  const threadSettled = /^Thread\s+"[^"]*"\s+settled\s*\(\s*([^)]+)\s*\)/iu.exec(clause);
  if (threadSettled?.[1]) {
    const outcome = threadSettled[1].trim().toLowerCase();
    const kind: WakeClauseKind =
      outcome === "failed"
        ? "worker_failed"
        : outcome === "cancelled"
          ? "worker_cancelled"
          : outcome === "blocked"
            ? "worker_blocked"
            : "worker_update";
    return {
      raw: clause,
      kind,
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  if (/^(?:Thread\s+"[^"]*"|Worker)\s+needs\s+input\b/iu.test(clause)) {
    return {
      raw: clause,
      kind: "worker_needs_input",
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  if (/^Worker\s+(?:review|verification)\s+needs\s+attention\b/iu.test(clause)) {
    return {
      raw: clause,
      kind: "worker_blocked",
      explicitGoalTargets: [],
      explicitCheckTargets: [],
      triggerCheckId: null,
      legacyTitleTargets: [],
      unmetCount,
      blocker,
    };
  }

  // 6. Unrecognized / custom clause: detect explicit `Goal [<id>]` outside quotes first, then legacy `goal "<title>"`.
  const outsideQuotes = stripQuotedSegments(clause);
  const explicitGoalTargets: Array<ParsedGoalTarget> = [];
  for (const match of outsideQuotes.matchAll(/\bGoal\s+\[([^\]]+)\]/giu)) {
    if (match[1]) {
      explicitGoalTargets.push({ goalId: match[1].trim(), idleCount: null });
    }
  }
  const legacyTitle =
    explicitGoalTargets.length === 0 ? extractLegacyQuotedGoalTitle(clause) : null;

  return {
    raw: clause,
    kind: blocker ? "worker_blocked" : "unknown",
    explicitGoalTargets,
    explicitCheckTargets: [],
    triggerCheckId: null,
    legacyTitleTargets: legacyTitle ? [legacyTitle] : [],
    unmetCount,
    blocker,
  };
}

function summarizeParsedClause(clause: ParsedWakeClause, unmetOrIdleCount: number | null): string {
  const countSuffix =
    unmetOrIdleCount !== null && Number.isFinite(unmetOrIdleCount)
      ? ` · ${unmetOrIdleCount} unmet ${unmetOrIdleCount === 1 ? "check" : "checks"}`
      : "";

  switch (clause.kind) {
    case "new_goal":
      return "New Goal ready to plan";
    case "action_answered":
      return "You answered an Action";
    case "follow_through":
      return "Checking the next step for your Goal";
    case "manual":
      return `Manual loop run${countSuffix}`;
    case "schedule":
      return `Scheduled loop run${countSuffix}`;
    case "resume":
      return `Loop review after resume${countSuffix}`;
    case "goal_updated":
      return `Re-evaluated after goal update${countSuffix}`;
    case "check_updated":
      return `Re-evaluated after check update${countSuffix}`;
    case "worker_update":
      return "Worker update review";
    case "worker_failed":
      return "Worker run failed";
    case "worker_cancelled":
      return "Worker run cancelled";
    case "worker_needs_input":
      return "Worker waiting for input";
    case "worker_blocked":
      return clause.blocker?.label ?? "Review blocked";
    case "queue_cleared":
      return "Queued update no longer needed";
    case "unknown":
      return `Loop review${countSuffix}`;
  }
}

export function humanizeGoalWakeReason(reason: string): string {
  const { baseReason } = stripDispatcherTags(reason);
  if (!baseReason) return "Loop review";

  const clauses = splitWakeClauses(baseReason).map(parseWakeClause);
  if (clauses.length === 0) return "Loop review";

  // Preserve primary planning summary when a new Goal wake also includes initial check creation.
  if (clauses.some((clause) => clause.kind === "new_goal")) {
    return "New Goal ready to plan";
  }

  const summaries: Array<string> = [];
  for (const clause of clauses) {
    const label = summarizeParsedClause(clause, clause.unmetCount);
    if (!summaries.includes(label)) summaries.push(label);
  }

  if (summaries.length === 1) {
    return summaries[0]!;
  }
  return "Combined loop review";
}

interface WakeAttributionMatch {
  readonly attribution: GoalLoopRunAttribution;
  readonly relevantClauses: ReadonlyArray<ParsedWakeClause>;
  readonly checkId?: GoalCheckId | undefined;
  readonly idleCount: number | null;
  readonly ambiguousTitle?: string | undefined;
}

function matchWakeToGoal(
  wake: WakeRecord,
  goal: Goal,
  checks: ReadonlyArray<GoalCheck>,
  checkById: ReadonlyMap<string, GoalCheck>,
  duplicateTitleCount: number,
): WakeAttributionMatch | null {
  if (wake.spaceId !== goal.spaceId) return null;

  const { baseReason } = stripDispatcherTags(wake.reason);
  if (!baseReason) return null;

  const normalizedGoalId = goal.id.trim().toLowerCase();
  const normalizedGoalTitle = goal.title.trim().toLowerCase();
  const clauses = splitWakeClauses(baseReason).map(parseWakeClause);

  const matchedGoalClauses: Array<ParsedWakeClause> = [];
  const unattributedClauses: Array<ParsedWakeClause> = [];
  const unscopedClauses: Array<ParsedWakeClause> = [];
  let matchedCheckId: GoalCheckId | undefined;
  let matchedIdleCount: number | null = null;
  let ambiguousTitle: string | undefined;

  for (const clause of clauses) {
    // Precedence 1: Explicit Goal ID targets (`Goal [<id>]` or explicit colon ID).
    if (clause.explicitGoalTargets.length > 0) {
      const target = clause.explicitGoalTargets.find(
        (entry) => entry.goalId.trim().toLowerCase() === normalizedGoalId,
      );
      if (target) {
        matchedGoalClauses.push(clause);
        if (target.idleCount !== null && matchedIdleCount === null) {
          matchedIdleCount = target.idleCount;
        }
        if (
          matchedCheckId === undefined &&
          clause.triggerCheckId &&
          checkById.has(clause.triggerCheckId)
        ) {
          matchedCheckId = checkById.get(clause.triggerCheckId)!.id;
        } else if (matchedCheckId === undefined) {
          const mentioned = checks.find((c) => containsIdentifierToken(clause.raw, c.id));
          if (mentioned) matchedCheckId = mentioned.id;
        }
      }
      continue;
    }

    // Precedence 2: Check-only targets (no explicit Goal target in this clause).
    if (clause.explicitCheckTargets.length > 0) {
      const matchingCheckId = clause.explicitCheckTargets.find((id) => checkById.has(id));
      if (matchingCheckId) {
        matchedGoalClauses.push(clause);
        if (matchedCheckId === undefined) {
          matchedCheckId = checkById.get(matchingCheckId)!.id;
        }
      }
      continue;
    }

    // Precedence 3: Legacy title-only target (`goal "<title>"` with no explicit Goal ID).
    if (clause.legacyTitleTargets.length > 0) {
      for (const legacyTitle of clause.legacyTitleTargets) {
        const normalizedTarget = legacyTitle.trim().toLowerCase();
        if (normalizedTarget === normalizedGoalId) {
          matchedGoalClauses.push(clause);
          break;
        }
        if (normalizedTarget === normalizedGoalTitle) {
          if (duplicateTitleCount > 1) {
            unattributedClauses.push(clause);
            ambiguousTitle = legacyTitle;
          } else {
            matchedGoalClauses.push(clause);
          }
          break;
        }
      }
      continue;
    }

    // Precedence 4: Check ID (or Goal ID in an unknown untargeted clause) mentioned outside quotes.
    const unquotedClause = stripQuotedSegments(clause.raw);
    const mentionedCheck = checks.find((c) => containsIdentifierToken(unquotedClause, c.id));
    if (mentionedCheck) {
      matchedGoalClauses.push(clause);
      if (matchedCheckId === undefined) matchedCheckId = mentionedCheck.id;
      continue;
    }
    if (clause.kind === "unknown" && containsIdentifierToken(unquotedClause, goal.id)) {
      matchedGoalClauses.push(clause);
      continue;
    }

    // Unscoped clause (e.g. batched worker status / machine instruction in the same wake).
    unscopedClauses.push(clause);
  }

  if (matchedGoalClauses.length > 0) {
    return {
      attribution: "attributed",
      relevantClauses: [...matchedGoalClauses, ...unscopedClauses],
      checkId: matchedCheckId,
      idleCount: matchedIdleCount,
    };
  }

  if (unattributedClauses.length > 0) {
    return {
      attribution: "unattributed",
      relevantClauses: unattributedClauses,
      idleCount: null,
      ambiguousTitle,
    };
  }

  return null;
}

function summarizeMatchedClauses(
  clauses: ReadonlyArray<ParsedWakeClause>,
  idleCount: number | null,
): {
  readonly event: string;
  readonly runKind: string;
  readonly unmetCount: number | null;
  readonly blocker: WakeBlockerSignal | null;
} {
  if (clauses.some((clause) => clause.kind === "new_goal")) {
    return {
      event: "New Goal ready to plan",
      runKind: "new_goal",
      unmetCount: null,
      blocker: null,
    };
  }

  const blocker = clauses.find((clause) => clause.blocker !== null)?.blocker ?? null;
  const unmetCount = clauses.find((clause) => clause.unmetCount !== null)?.unmetCount ?? null;

  const nonRoutineSummaries: Array<string> = [];
  const kinds = new Set<WakeClauseKind>();
  for (const clause of clauses) {
    kinds.add(clause.kind);
    const label = summarizeParsedClause(clause, clause.unmetCount);
    if (!nonRoutineSummaries.includes(label)) {
      nonRoutineSummaries.push(label);
    }
  }

  const primaryKind =
    clauses.find((c) => c.kind !== "worker_update" && c.kind !== "unknown")?.kind ??
    clauses[0]?.kind ??
    "unknown";

  if (nonRoutineSummaries.length === 1) {
    return {
      event: nonRoutineSummaries[0]!,
      runKind: primaryKind,
      unmetCount: unmetCount ?? idleCount,
      blocker,
    };
  }

  // Collapse repeated worker/check updates into a single neutral summary without prose.
  const onlyWorkerAndCheck = Array.from(kinds).every(
    (k) =>
      k === "worker_update" ||
      k === "worker_blocked" ||
      k === "worker_failed" ||
      k === "worker_needs_input" ||
      k === "check_updated",
  );
  if (onlyWorkerAndCheck) {
    return {
      event: "Worker update review",
      runKind: "worker_update",
      unmetCount: unmetCount ?? idleCount,
      blocker,
    };
  }

  return {
    event: "Combined loop review",
    runKind: "combined",
    unmetCount: unmetCount ?? idleCount,
    blocker,
  };
}

function formatWakeEntry(
  wake: WakeRecord,
  match: WakeAttributionMatch,
  goal: Goal,
  checkById: ReadonlyMap<string, GoalCheck>,
  duplicateTitleCount: number,
): RawTimelineEvent {
  const { tags } = stripDispatcherTags(wake.reason);
  const check = match.checkId ? checkById.get(match.checkId) : undefined;
  const { event, runKind, unmetCount, blocker } = summarizeMatchedClauses(
    match.relevantClauses,
    match.idleCount,
  );
  const diagnostic = redactDiagnosticText(`status=${wake.status} · ${wake.reason}`);
  const at = wake.settledAt ?? wake.createdAt;

  if (match.attribution === "unattributed") {
    const titleLabel = match.ambiguousTitle ?? goal.title;
    return {
      id: `wake:${wake.id}`,
      at,
      text: event,
      event,
      result: "Unattributed",
      tone: "neutral",
      category: "unattributed",
      attribution: "unattributed",
      impact: `Legacy record without a Goal target; matches ${duplicateTitleCount} Goals named "${titleLabel}"`,
      nextStep: "Open Details to inspect the original record",
      diagnostic,
      groupKey: null,
    };
  }

  const unconfirmedTag = tags.find((t) => t.kind === "delivery_unconfirmed");
  const notDeliveredTag = tags.find((t) => t.kind === "not_delivered");
  const skippedBudgetTag = tags.find((t) => t.kind === "skipped");
  const staleTag = tags.find((t) => t.kind === "stale_ttl");
  const archivedTag = tags.find((t) => t.kind === "space_archived");

  let result = "Outcome unknown";
  let tone: GoalLoopRunTone = "neutral";
  let impact: string | undefined;
  let nextStep: string | undefined;

  switch (wake.status) {
    case "queued":
      result = "Queued";
      tone = "info";
      impact = "Waiting to reach the orchestrator";
      break;
    case "delivered":
      result = "Delivered";
      tone = "info";
      impact = "Orchestrator is reviewing this Goal";
      break;
    case "failed":
      tone = "error";
      if (unconfirmedTag) {
        result = "Delivery failed";
        impact = "Delivery could not be confirmed; update is on hold";
        nextStep = "Check the orchestrator conversation before retrying";
      } else if (staleTag) {
        result = "Timed out";
        impact = "Loop run did not finish within the time limit";
        nextStep = "Review the orchestrator conversation or run again";
      } else if (archivedTag) {
        result = "Failed";
        impact = "Space was archived before the run finished";
      } else {
        result = "Failed";
        impact = "Loop run failed before finishing";
        nextStep = "Check the orchestrator conversation or run again";
      }
      break;
    case "skipped":
      if (notDeliveredTag) {
        result = "Skipped · Not delivered";
        tone = "error";
        impact = "Update did not reach the orchestrator";
        nextStep = "Check the orchestrator connection or retry";
      } else if (skippedBudgetTag) {
        result = "Skipped · Limit reached";
        tone = "warning";
        impact = "Paused by this Space's automation limit";
        nextStep = "Wait for the next window or adjust limits";
      } else {
        result = "Skipped";
        tone = "neutral";
        impact = "Queued update was skipped";
      }
      break;
    case "cancelled":
      result = "Cancelled";
      tone = "neutral";
      impact = "Loop run stopped before finishing";
      break;
    case "settled":
      if (blocker) {
        result = blocker.label;
        tone = blocker.tone;
        impact = blocker.impact;
        nextStep = blocker.nextStep;
      } else {
        // Settlement only proves the turn ended; never mark it green without a confirmed check/goal outcome.
        result = "Outcome unknown";
        tone = "neutral";
        impact =
          unmetCount !== null && unmetCount > 0
            ? `${unmetCount} unmet ${unmetCount === 1 ? "check" : "checks"} at review; no confirmed change recorded`
            : "Loop review finished with no confirmed check change";
        nextStep = check ? "View check to confirm current status" : undefined;
      }
      break;
  }

  return {
    id: `wake:${wake.id}`,
    at,
    text: event,
    event,
    result,
    tone,
    category: "loop_run",
    attribution: "attributed",
    checkId: check?.id,
    checkText: check?.text,
    impact,
    nextStep,
    diagnostic,
    groupKey: check ? `loop_check:${goal.id}:${check.id}` : `loop_goal:${goal.id}:${runKind}`,
  };
}

function tonePriority(tone: GoalLoopRunTone): number {
  switch (tone) {
    case "error":
      return 4;
    case "warning":
      return 3;
    case "info":
      return 2;
    case "neutral":
      return 1;
    case "success":
      return 0;
  }
}

function summarizeGroupedResultCounts(items: ReadonlyArray<RawTimelineEvent>): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.result, (counts.get(item.result) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, count]) => `${count} ${label.toLowerCase()}`)
    .join(" · ");
}

function collapseTimelineEntries(
  sorted: ReadonlyArray<RawTimelineEvent>,
): ReadonlyArray<GoalLoopRunEntry> {
  const result: Array<GoalLoopRunEntry> = [];
  let index = 0;

  while (index < sorted.length) {
    const first = sorted[index]!;
    const batch: Array<RawTimelineEvent> = [first];
    index += 1;

    if (first.groupKey !== null) {
      while (index < sorted.length && sorted[index]!.groupKey === first.groupKey) {
        batch.push(sorted[index]!);
        index += 1;
      }
    }

    const detailItems: ReadonlyArray<GoalLoopRunDetailItem> = batch.map((item) => ({
      id: item.id,
      at: item.at,
      event: item.event,
      result: item.result,
      tone: item.tone,
      ...(item.impact ? { impact: item.impact } : {}),
      ...(item.nextStep ? { nextStep: item.nextStep } : {}),
      ...(item.diagnostic ? { diagnostic: item.diagnostic } : {}),
    }));

    if (batch.length === 1) {
      result.push({
        id: first.id,
        at: first.at,
        text: first.text,
        event: first.event,
        result: first.result,
        tone: first.tone,
        category: first.category,
        attribution: first.attribution,
        ...(first.checkId ? { checkId: first.checkId } : {}),
        ...(first.checkText ? { checkText: first.checkText } : {}),
        ...(first.impact ? { impact: first.impact } : {}),
        ...(first.nextStep ? { nextStep: first.nextStep } : {}),
        count: 1,
        mixedOutcomes: false,
        items: detailItems,
      });
      continue;
    }

    const distinctResults = Array.from(new Set(batch.map((item) => item.result)));
    const mixedOutcomes = distinctResults.length > 1;

    let groupTone: GoalLoopRunTone = first.tone;
    if (mixedOutcomes) {
      // Reserve green strictly for unanimous confirmed success; pick highest severity for mixed outcomes.
      groupTone = batch.reduce<GoalLoopRunTone>(
        (best, item) => (tonePriority(item.tone) > tonePriority(best) ? item.tone : best),
        "neutral",
      );
      if (groupTone === "success") groupTone = "warning";
    }

    const primaryEvent =
      first.checkText ??
      (new Set(batch.map((item) => item.event)).size === 1 ? first.event : "Loop review");
    const groupResult = mixedOutcomes ? "Mixed outcomes" : first.result;
    const groupImpact = mixedOutcomes
      ? summarizeGroupedResultCounts(batch)
      : (batch.find((item) => item.impact)?.impact ?? undefined);
    const groupNextStep =
      batch.find((item) => item.tone === "error" && item.nextStep)?.nextStep ??
      batch.find((item) => item.tone === "warning" && item.nextStep)?.nextStep ??
      batch.find((item) => item.nextStep)?.nextStep;

    result.push({
      id: `group:${first.id}:${batch.length}`,
      at: first.at,
      text: `${primaryEvent} · ${batch.length} updates`,
      event: primaryEvent,
      result: groupResult,
      tone: groupTone,
      category: first.category,
      attribution: first.attribution,
      ...(first.checkId ? { checkId: first.checkId } : {}),
      ...(first.checkText ? { checkText: first.checkText } : {}),
      ...(groupImpact ? { impact: groupImpact } : {}),
      ...(groupNextStep ? { nextStep: groupNextStep } : {}),
      count: batch.length,
      mixedOutcomes,
      items: detailItems,
    });
  }

  return result;
}

/**
 * Combines relevant orchestrator wakes and goal/check activity entries into a
 * concise newest-first "What the loop did" timeline with accurate attribution
 * and grouped retry history.
 */
export function deriveGoalLoopRuns(input: {
  readonly goal: Goal;
  readonly checks: ReadonlyArray<GoalCheck>;
  readonly wakes: Iterable<WakeRecord>;
  readonly recentActivity: ReadonlyArray<ActivityEntry>;
  readonly spaceGoals?: Iterable<Goal>;
  readonly limit?: number;
}): ReadonlyArray<GoalLoopRunEntry> {
  const { goal, checks, wakes, recentActivity, spaceGoals, limit = 8 } = input;
  const checkById = new Map<string, GoalCheck>(checks.map((c) => [c.id, c]));

  const normalizedGoalTitle = goal.title.trim().toLowerCase();
  const sameTitleGoalIds = new Set<string>([goal.id]);
  if (spaceGoals) {
    for (const candidate of spaceGoals) {
      if (
        candidate.spaceId === goal.spaceId &&
        candidate.title.trim().toLowerCase() === normalizedGoalTitle
      ) {
        sameTitleGoalIds.add(candidate.id);
      }
    }
  }
  const duplicateTitleCount = sameTitleGoalIds.size;

  const rawEntries: Array<RawTimelineEvent> = [];

  for (const wake of wakes) {
    const match = matchWakeToGoal(wake, goal, checks, checkById, duplicateTitleCount);
    if (!match) continue;
    rawEntries.push(formatWakeEntry(wake, match, goal, checkById, duplicateTitleCount));
  }

  for (const act of recentActivity) {
    if (act.subjectId !== goal.id && !checkById.has(act.subjectId)) continue;
    rawEntries.push(formatActivityEntry(act, checkById, goal.id));
  }

  const sorted = rawEntries.sort((a, b) => b.at.localeCompare(a.at));
  return collapseTimelineEntries(sorted)
    .slice(0, limit)
    .map((entry) =>
      entry.checkId && checkById.get(entry.checkId)?.status !== "active"
        ? { ...entry, checkId: undefined, nextStep: undefined }
        : entry,
    );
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
