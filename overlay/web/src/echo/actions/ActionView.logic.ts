import type { Action, ActionId, ActionKind, IsoDateTime } from "@echo/contracts";

export interface SnoozePreset {
  readonly id: "30m" | "2h" | "tomorrow_morning" | "next_week";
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
  { keys: ["1", "2", "3"], label: "Pick option 1, 2, or 3", group: "Triage" },
  { keys: ["Enter"], label: "Confirm recommended option", group: "Triage" },
  { keys: ["R"], label: "Reply in your own words", group: "Triage" },
  { keys: ["A"], label: "Ask before answering (side chat)", group: "Triage" },
  { keys: ["S"], label: "Snooze Action", group: "Triage" },
  { keys: ["E"], label: "Toggle evidence blocks", group: "Triage" },
  { keys: ["O"], label: "Open raw thread in T3 Code", group: "Navigate" },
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

export function buildSnoozePresets(now = new Date()): ReadonlyArray<SnoozePreset> {
  const in30m = new Date(now.getTime() + 30 * 60 * 1000);
  const in2h = new Date(now.getTime() + 2 * 60 * 60 * 1000);

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  const nextMonday = new Date(now);
  const daysUntilNextMonday = ((8 - nextMonday.getDay()) % 7) || 7;
  nextMonday.setDate(nextMonday.getDate() + daysUntilNextMonday);
  nextMonday.setHours(9, 0, 0, 0);

  const weekdayShort = nextMonday.toLocaleDateString(undefined, { weekday: "short" });
  const dateShort = nextMonday.toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return [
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
    {
      id: "tomorrow_morning",
      label: "Tomorrow morning",
      timeLabel: "09:00",
      toastLabel: "until tomorrow at 09:00",
      snoozedUntil: tomorrowMorning.toISOString() as IsoDateTime,
    },
    {
      id: "next_week",
      label: "Next week",
      timeLabel: `${weekdayShort}, ${dateShort} · 09:00`,
      toastLabel: `until ${weekdayShort} ${dateShort} at 09:00`,
      snoozedUntil: nextMonday.toISOString() as IsoDateTime,
    },
  ];
}

export function formatSnoozedUntilLabel(iso: IsoDateTime | null | undefined, now = new Date()): string {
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
