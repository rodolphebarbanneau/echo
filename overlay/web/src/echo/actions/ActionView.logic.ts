import type { Action, ActionId, ActionKind, IsoDateTime } from "@echo/contracts";

export interface SnoozePreset {
  readonly id: string;
  readonly label: string;
  readonly timeLabel: string;
  readonly toastLabel: string;
  readonly snoozedUntil: IsoDateTime;
}

export interface EchoShortcutItem {
  readonly keys: ReadonlyArray<string>;
  readonly label: string;
  readonly group: "Triage" | "Navigate";
}

export const ECHO_SHORTCUT_ITEMS: ReadonlyArray<EchoShortcutItem> = [
  { keys: ["J", "K"], label: "Next / previous open Action", group: "Triage" },
  { keys: ["1–9"], label: "Pick an option", group: "Triage" },
  { keys: ["Enter"], label: "Confirm recommended option", group: "Triage" },
  { keys: ["R"], label: "Reply in your own words", group: "Triage" },
  { keys: ["A"], label: "Ask before answering", group: "Triage" },
  { keys: ["E"], label: "Snooze Action", group: "Triage" },
  { keys: ["O"], label: "Open thread", group: "Navigate" },
  { keys: ["B"], label: "Open board", group: "Navigate" },
  { keys: ["C"], label: "Toggle Echo conversation", group: "Navigate" },
  { keys: ["?"], label: "Show keyboard shortcuts", group: "Navigate" },
];

export function actionKindLabel(kind: ActionKind): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "input":
      return "Needs input";
    case "review":
      return "Review";
    case "failed":
      return "Failed";
  }
}

export function actionKindBadgeVariant(
  kind: ActionKind,
): "warning" | "info" | "success" | "error" {
  switch (kind) {
    case "approval":
      return "warning";
    case "input":
      return "info";
    case "review":
      return "success";
    case "failed":
      return "error";
  }
}

export function actionKindPillClass(kind: ActionKind): string {
  switch (kind) {
    case "approval":
      return "border-warning/30 bg-warning/10 text-warning-foreground [&_svg]:text-warning";
    case "input":
      return "border-info/30 bg-info/10 text-info-foreground [&_svg]:text-info";
    case "review":
      return "border-success/30 bg-success/10 text-success-foreground [&_svg]:text-success";
    case "failed":
      return "border-error/30 bg-error/10 text-error-foreground [&_svg]:text-error";
  }
}

export function computeSnoozeUntil(minutesFromNow: number): IsoDateTime {
  return new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString() as IsoDateTime;
}

function formatClock24(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatCompactDayTime(target: Date, now: Date): string {
  const time = formatClock24(target);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return `Today ${time}`;

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tomorrow ${time}`;

  const dayStr = target.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${dayStr} · ${time}`;
}

export function buildBeforeDueSnoozePreset(
  now: Date,
  dueAt: IsoDateTime | null | undefined,
): SnoozePreset | null {
  if (!dueAt) return null;
  const dueMs = Date.parse(dueAt);
  if (Number.isNaN(dueMs) || dueMs <= now.getTime()) return null;
  const twoHoursBefore = dueMs - 2 * 60 * 60 * 1000;
  const targetMs =
    twoHoursBefore > now.getTime()
      ? twoHoursBefore
      : Math.min(dueMs - 60_000, now.getTime() + Math.floor((dueMs - now.getTime()) / 2));
  const clampedMs = targetMs > now.getTime() ? targetMs : dueMs;
  const targetDate = new Date(clampedMs);
  return {
    id: "before_due",
    label: "Before it is due",
    timeLabel: formatCompactDayTime(targetDate, now),
    toastLabel: "before it is due",
    snoozedUntil: targetDate.toISOString() as IsoDateTime,
  };
}

export function buildSnoozePresets(
  now = new Date(),
  options?: { readonly dueAt?: IsoDateTime | null | undefined },
): ReadonlyArray<SnoozePreset> {
  const in30m = new Date(now.getTime() + 30 * 60 * 1000);
  const in2h = new Date(now.getTime() + 2 * 60 * 60 * 1000);

  const presets: Array<SnoozePreset> = [
    {
      id: "30m",
      label: "In 30 minutes",
      timeLabel: formatClock24(in30m),
      toastLabel: `until ${formatClock24(in30m)}`,
      snoozedUntil: in30m.toISOString() as IsoDateTime,
    },
    {
      id: "2h",
      label: "In 2 hours",
      timeLabel: formatClock24(in2h),
      toastLabel: `until ${formatClock24(in2h)}`,
      snoozedUntil: in2h.toISOString() as IsoDateTime,
    },
  ];

  if (now.getHours() < 18) {
    const thisEvening = new Date(now);
    thisEvening.setHours(18, 0, 0, 0);
    if (thisEvening.getTime() > now.getTime()) {
      presets.push({
        id: "this_evening",
        label: "This evening",
        timeLabel: "18:00",
        toastLabel: "until 18:00",
        snoozedUntil: thisEvening.toISOString() as IsoDateTime,
      });
    }
  }

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);
  presets.push({
    id: "tomorrow_morning",
    label: "Tomorrow morning",
    timeLabel: "09:00",
    toastLabel: "until tomorrow at 09:00",
    snoozedUntil: tomorrowMorning.toISOString() as IsoDateTime,
  });

  const nextMonday = new Date(now);
  const daysUntilNextMonday = (8 - nextMonday.getDay()) % 7 || 7;
  nextMonday.setDate(nextMonday.getDate() + daysUntilNextMonday);
  nextMonday.setHours(9, 0, 0, 0);

  const weekdayShort = nextMonday.toLocaleDateString(undefined, { weekday: "short" });
  const dateShort = nextMonday.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  presets.push({
    id: "next_week",
    label: "Next week",
    timeLabel: `${weekdayShort}, ${dateShort} · 09:00`,
    toastLabel: `until ${weekdayShort} ${dateShort} at 09:00`,
    snoozedUntil: nextMonday.toISOString() as IsoDateTime,
  });

  const beforeDue = buildBeforeDueSnoozePreset(now, options?.dueAt);
  if (beforeDue) {
    presets.push(beforeDue);
  }

  return presets;
}

export function formatSnoozedUntilLabel(
  iso: IsoDateTime | null | undefined,
  now = new Date(),
): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const target = new Date(ts);
  const time = formatClock24(target);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return `today at ${time}`;

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `tomorrow at ${time}`;

  const dayStr = target.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${dayStr} · ${time}`;
}

export function resolveRecommendedOptionId(action: Action): string | null {
  const fromRec = action.recommendation?.optionId;
  if (fromRec && action.options.some((o) => o.id === fromRec)) {
    return fromRec;
  }
  return action.options.find((o) => o.recommended)?.id ?? null;
}

export function getAdjacentActionId(
  actions: ReadonlyArray<Action>,
  currentId: string | null,
  direction: 1 | -1,
): string | null {
  if (actions.length === 0) return null;
  if (!currentId) return actions[0]?.id ?? null;
  const idx = actions.findIndex((a) => a.id === currentId);
  if (idx === -1) return actions[0]?.id ?? null;
  const nextIdx = (idx + direction + actions.length) % actions.length;
  return actions[nextIdx]?.id ?? null;
}

export function getNextActionAfterRemoval(
  openActions: ReadonlyArray<Action>,
  removedActionId: ActionId,
): ActionId | null {
  const idx = openActions.findIndex((a) => a.id === removedActionId);
  const remaining = openActions.filter((a) => a.id !== removedActionId);
  if (remaining.length === 0) return null;
  const targetIndex = idx >= 0 ? Math.min(idx, remaining.length - 1) : 0;
  return remaining[targetIndex]?.id ?? null;
}

export interface FormattedResolvedAnswer {
  readonly id: string;
  readonly heading: string;
  readonly answer: string;
}

/**
 * Formats multi-step `resolution.answers` in step order using each step's heading
 * and friendly confirm labels ("Confirmed" / "Declined").
 */
export function formatResolvedAnswers(action: Action): ReadonlyArray<FormattedResolvedAnswer> {
  const answers = action.resolution?.answers;
  if (!answers) return [];

  const entries: Array<FormattedResolvedAnswer> = [];
  const seen = new Set<string>();

  for (const step of action.steps) {
    const raw = answers[step.id];
    if (raw === undefined) continue;
    seen.add(step.id);
    const trimmed = raw.trim();
    const formatted =
      step.kind === "confirm"
        ? trimmed === "yes"
          ? "Confirmed"
          : trimmed === "no"
            ? "Declined"
            : trimmed
        : trimmed;
    entries.push({
      id: step.id,
      heading: step.heading,
      answer: formatted,
    });
  }

  for (const [key, raw] of Object.entries(answers)) {
    if (seen.has(key)) continue;
    entries.push({
      id: key,
      heading: key,
      answer: raw.trim(),
    });
  }

  return entries;
}

/**
 * Truncates markdown excerpts without leaving unclosed fenced code blocks (` ``` ` or `~~~`).
 */
export function truncateMarkdownSafely(
  markdown: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (markdown.length <= maxChars) {
    return { text: markdown, truncated: false };
  }

  let cut = markdown.slice(0, maxChars);
  const lastNewline = cut.lastIndexOf("\n");
  if (lastNewline >= Math.floor(maxChars * 0.6)) {
    cut = cut.slice(0, lastNewline);
  }
  cut = cut.trimEnd();

  // Track open fenced code block state line by line
  let openFenceChar: "`" | "~" | null = null;
  let openFenceLen = 0;
  let openFenceLineIndex = -1;
  const lines = cut.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match?.[1]) continue;
    const fence = match[1];
    const ch = fence[0] as "`" | "~";
    const rest = (match[2] ?? "").trim();

    if (openFenceChar === null) {
      openFenceChar = ch;
      openFenceLen = fence.length;
      openFenceLineIndex = i;
    } else if (ch === openFenceChar && fence.length >= openFenceLen && rest.length === 0) {
      openFenceChar = null;
      openFenceLen = 0;
      openFenceLineIndex = -1;
    }
  }

  if (openFenceChar !== null) {
    const linesInsideFence = lines.length - 1 - openFenceLineIndex;
    if (linesInsideFence <= 0) {
      // Opening fence landed right at the truncation boundary — drop it cleanly
      const beforeFence = lines.slice(0, openFenceLineIndex).join("\n").trimEnd();
      return { text: beforeFence ? `${beforeFence}\n\n…` : "…", truncated: true };
    }
    const closingFence = openFenceChar.repeat(openFenceLen);
    return { text: `${cut}\n${closingFence}\n\n…`, truncated: true };
  }

  return { text: `${cut}…`, truncated: true };
}
