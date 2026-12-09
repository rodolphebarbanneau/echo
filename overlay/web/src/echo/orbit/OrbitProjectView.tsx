import {
  ECHO_RPC_METHODS,
  type ActionId,
  type ActionKind,
  type EchoProjectId,
  type EnvironmentId,
  type GoalCheck,
  type GoalCheckId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  FlagIcon,
  HelpCircleIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useEcho } from "../EchoProvider";
import { actionKindLabel } from "../actions/ActionView.logic";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { formatShortDate, isPastDue, relativeTime, shortAge } from "../components/EchoBrand";
import { activityLabel, formatLoopScheduleLabel } from "../goals/GoalView.logic";
import {
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  SharedTooltipTrigger,
  Spinner,
  cn,
  toastManager,
} from "../t3";
import {
  ORBIT_TONE_COLORS,
  ORBIT_TONE_INK_VARS,
  actionKindToTone,
  orbitToneBadgeInk,
} from "./orbitColors";
import { buildRingSegmentArcs, computeProjectViewGeometry } from "./orbitEngine";
import { buildLooseHeadline, buildProjectHeadline } from "./orbitSelectors";
import type {
  OrbitActionModel,
  OrbitActionTone,
  OrbitCheckModel,
  OrbitGoalModel,
  OrbitMetrics,
  OrbitProjectModel,
  OrbitProjectTab,
  OrbitRingTone,
  OrbitThreadModel,
  OrbitWorldModel,
} from "./orbitTypes";

export interface OrbitProjectViewProps {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly level: "project" | "goal" | "loose";
  readonly project: OrbitProjectModel | null;
  readonly goal: OrbitGoalModel | null;
  readonly tab: OrbitProjectTab;
  readonly onTabChange: (tab: OrbitProjectTab) => void;
  readonly selectedItemId: string | null;
  readonly onSelectItem: (id: string | null) => void;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenGoal: (projectId: EchoProjectId, goalId: GoalId) => void;
  readonly onBackToProject: (projectId: EchoProjectId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onOpenDashboardGoal?: ((projectId: EchoProjectId, goalId: GoalId) => void) | undefined;
}

const ORBIT_THREAD_SPEED_RAD_PER_MS = 0.00017 * 0.33;

function resolveToneColor(tone: OrbitRingTone | OrbitActionTone): string {
  return ORBIT_TONE_COLORS[tone];
}

function resolveToneInk(tone: OrbitRingTone | OrbitActionTone): string {
  return ORBIT_TONE_INK_VARS[tone];
}

function formatCheckProofLabel(check: OrbitCheckModel): string {
  if (check.check.proofKind === "verifier" || check.proofBy === "verifier") {
    return "Verified";
  }
  return "You said so";
}

function ActionKindGlyph({
  kind,
  className,
}: {
  readonly kind: ActionKind;
  readonly className?: string | undefined;
}) {
  switch (kind) {
    case "approval":
      return <ShieldAlertIcon className={className} />;
    case "input":
      return <HelpCircleIcon className={className} />;
    case "review":
      return <CheckCircle2Icon className={className} />;
    case "failed":
      return <AlertTriangleIcon className={className} />;
  }
}

function threadDotToneClass(thread: OrbitThreadModel): "dt-amber" | "dt-red" | "dt-dim" | "" {
  if (thread.actionId || thread.status === "waiting") return "dt-amber";
  if (thread.status === "failed") return "dt-red";
  if (thread.status === "working") return "";
  return "dt-dim";
}

function threadDotFill(thread: OrbitThreadModel): string {
  if (thread.actionId || thread.status === "waiting") return resolveToneColor("you");
  if (thread.status === "failed") return resolveToneColor("bad");
  if (thread.status === "working") return "var(--ob-fg, var(--foreground))";
  return "color-mix(in srgb, var(--ob-fg, var(--foreground)) 34%, var(--ob-bg, var(--background)))";
}

function threadStatusRank(thread: OrbitThreadModel): number {
  if (thread.actionId) return 0;
  switch (thread.status) {
    case "failed":
      return 1;
    case "waiting":
      return 2;
    case "working":
      return 3;
    case "idle":
      return 4;
  }
}

function sortThreadsForList(threads: ReadonlyArray<OrbitThreadModel>): ReadonlyArray<OrbitThreadModel> {
  return [...threads].sort(
    (a, b) =>
      threadStatusRank(a) - threadStatusRank(b) || b.updatedAt.localeCompare(a.updatedAt),
  );
}

function describeThreadStatus(thread: OrbitThreadModel): string {
  if (thread.actionId) return "Waits on you";
  switch (thread.status) {
    case "working":
      return "Working";
    case "waiting":
      return "Waiting";
    case "failed":
      return "Failed";
    case "idle":
      return thread.settled ? "Settled" : "Idle";
  }
}

function compactActionTitle(ask: string): string {
  const trimmed = ask.trim();
  return trimmed.length > 26 ? `${trimmed.slice(0, 25)}…` : trimmed;
}

/**
 * Miniature 24x24 goal ring leading each row in the Goals list (faithful to mockup `obMini`).
 */
function MiniGoalRing({ goal }: { readonly goal: OrbitGoalModel }) {
  const total = Math.max(1, goal.totalCount);
  const circumference = 2 * Math.PI * 9;
  const doneFrac = goal.metCount / total;
  const runCount = goal.checks.filter((c) => !c.met && c.tone === "run").length;
  const youCount = goal.checks.filter((c) => !c.met && c.tone === "you").length;
  const badCount = goal.checks.filter((c) => !c.met && c.tone === "bad").length;
  const runFrac = runCount / total;
  const youFrac = youCount / total;
  const badFrac = badCount / total;

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: "calc(var(--u, 10px) * 2.5)", height: "calc(var(--u, 10px) * 2.5)" }}
    >
      <svg viewBox="-12 -12 24 24" className="size-full" fill="none" strokeWidth={3.1}>
        <circle
          r={9}
          stroke="color-mix(in srgb, var(--ob-fg, var(--foreground)) 14%, transparent)"
        />
        {doneFrac > 0 ? (
          <circle
            r={9}
            stroke={
              goal.status === "achieved"
                ? "var(--success-foreground)"
                : "color-mix(in srgb, var(--ob-fg, var(--foreground)) 50%, transparent)"
            }
            strokeDasharray={`${(doneFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform="rotate(-90)"
          />
        ) : null}
        {runFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--ob-fg, var(--foreground))"
            strokeDasharray={`${(runFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + doneFrac * 360).toFixed(1)})`}
          />
        ) : null}
        {youFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--warning-foreground)"
            strokeDasharray={`${(youFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + (doneFrac + runFrac) * 360).toFixed(1)})`}
          />
        ) : null}
        {badFrac > 0 ? (
          <circle
            r={9}
            stroke="var(--destructive-foreground)"
            strokeDasharray={`${(badFrac * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
            strokeLinecap="butt"
            transform={`rotate(${(-90 + (doneFrac + runFrac + youFrac) * 360).toFixed(1)})`}
          />
        ) : null}
      </svg>
    </span>
  );
}

interface ScrollBarState {
  readonly visible: boolean;
  readonly thumbHeight: number;
  readonly thumbOffset: number;
  readonly fadeTop: number;
  readonly fadeBottom: number;
}

function computeScrollBarState(el: HTMLDivElement, u: number): ScrollBarState {
  const room = el.clientHeight;
  const total = el.scrollHeight;
  const maxScroll = Math.max(0, total - room);
  const scrollTop = Math.max(0, Math.min(maxScroll, el.scrollTop));
  const visible = maxScroll > 1 && room > 0;
  const thumbHeight = visible
    ? Math.max(Math.min(room * 0.5, 3.2 * u), (room * room) / Math.max(1, total))
    : 0;
  const thumbOffset = visible ? (scrollTop / maxScroll) * Math.max(0, room - thumbHeight) : 0;
  const fadeTop = Math.min(1.4 * u, scrollTop);
  const fadeBottom = Math.min(3 * u, maxScroll - scrollTop);
  return { visible, thumbHeight, thumbOffset, fadeTop, fadeBottom };
}

function isSameScrollBarState(prev: ScrollBarState, next: ScrollBarState): boolean {
  return (
    prev.visible === next.visible &&
    Math.abs(prev.thumbHeight - next.thumbHeight) < 0.5 &&
    Math.abs(prev.thumbOffset - next.thumbOffset) < 0.5 &&
    Math.abs(prev.fadeTop - next.fadeTop) < 0.5 &&
    Math.abs(prev.fadeBottom - next.fadeBottom) < 0.5
  );
}

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function getReducedMotionServerSnapshot(): boolean {
  return false;
}

interface GoalScopedUiState {
  readonly scopeKey: string;
  readonly hoveredCheckId: GoalCheckId | null;
  readonly ringHoverTip: {
    readonly goalId: GoalId;
    readonly x: number;
    readonly y: number;
  } | null;
  readonly editingGoalTitleId: GoalId | null;
  readonly newCheckText: string;
}

function createEmptyGoalScopedUiState(scopeKey: string): GoalScopedUiState {
  return {
    scopeKey,
    hoveredCheckId: null,
    ringHoverTip: null,
    editingGoalTitleId: null,
    newCheckText: "",
  };
}

interface OptimisticCheckEntry {
  readonly baseCheck: GoalCheck;
  readonly targetMet: boolean;
}

function resolveEffectiveCheckMet(
  check: OrbitCheckModel,
  overrides: Readonly<Record<string, OptimisticCheckEntry>>,
): boolean {
  const entry = overrides[check.id];
  if (!entry) return check.met;
  if (check.check !== entry.baseCheck || check.met !== entry.baseCheck.met) {
    return check.met;
  }
  return entry.targetMet;
}

function applyOrbitDotPositionsToDom(
  cx: number,
  cy: number,
  radius: number,
  threads: ReadonlyArray<OrbitThreadModel>,
  reducedMotion: boolean,
  elapsed: number,
  dotCircles: ReadonlyMap<string, SVGCircleElement>,
  dotButtons: ReadonlyMap<string, HTMLButtonElement>,
): void {
  const count = Math.max(1, threads.length);
  for (let idx = 0; idx < threads.length; idx += 1) {
    const thread = threads[idx];
    if (!thread) continue;
    const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
    const angle =
      thread.status === "working" && !reducedMotion
        ? basePhase + elapsed * ORBIT_THREAD_SPEED_RAD_PER_MS
        : basePhase;
    const x = cx + radius * Math.cos(angle);
    const y = cy + radius * Math.sin(angle);

    const circle = dotCircles.get(thread.key);
    if (circle) {
      circle.setAttribute("cx", x.toFixed(1));
      circle.setAttribute("cy", y.toFixed(1));
    }
    const btn = dotButtons.get(thread.key);
    if (btn) {
      btn.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
  }
}

/**
 * Custom smooth scroll container `#obList` paired with draggable right-edge scrollbar `#obBar`
 * and dynamic top/bottom scroll-fade masks (`--ft` / `--fb`).
 */
function OrbitScrollPane({
  u,
  resetKey,
  onScrollTopChange,
  children,
}: {
  readonly u: number;
  readonly resetKey: string;
  readonly onScrollTopChange?: ((scrollTop: number, el: HTMLDivElement) => void) | undefined;
  readonly children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lastResetKeyRef = useRef<string | null>(null);
  const dragStateRef = useRef<{
    readonly pointerId: number;
    readonly gripOffset: number;
    readonly thumbHeight: number;
  } | null>(null);

  const [dragging, setDragging] = useState(false);
  const [barState, setBarState] = useState<ScrollBarState>({
    visible: false,
    thumbHeight: 32,
    thumbOffset: 0,
    fadeTop: 0,
    fadeBottom: 0,
  });

  const syncMetrics = (unit: number) => {
    const el = listRef.current;
    if (!el) return;
    const next = computeScrollBarState(el, unit);
    setBarState((prev) => (isSameScrollBarState(prev, next) ? prev : next));
  };

  const onObservedResize = useEffectEvent(() => {
    syncMetrics(u);
  });

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (lastResetKeyRef.current !== resetKey) {
      lastResetKeyRef.current = resetKey;
      el.scrollTop = 0;
    }
    const frameId = window.requestAnimationFrame(() => {
      const current = listRef.current;
      if (!current) return;
      const next = computeScrollBarState(current, u);
      setBarState((prev) => (isSameScrollBarState(prev, next) ? prev : next));
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [resetKey, u]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => onObservedResize());
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }
    return () => ro.disconnect();
  }, []);

  const handleScroll = () => {
    syncMetrics(u);
    const el = listRef.current;
    if (el) {
      onScrollTopChange?.(el.scrollTop, el);
    }
  };

  const scrubToClientY = (clientY: number, gripOffset: number, thumbHeight: number) => {
    const el = listRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const rect = track.getBoundingClientRect();
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= 0) return;
    const usable = Math.max(1, rect.height - thumbHeight);
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top - gripOffset) / usable));
    el.scrollTop = ratio * maxScroll;
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !barState.visible) return;
    const track = trackRef.current;
    if (!track) return;
    event.preventDefault();
    event.stopPropagation();

    const rect = track.getBoundingClientRect();
    const thumbTop = rect.top + barState.thumbOffset;
    const thumbBottom = thumbTop + barState.thumbHeight;
    const gripOffset =
      event.clientY >= thumbTop && event.clientY <= thumbBottom
        ? event.clientY - thumbTop
        : barState.thumbHeight / 2;

    dragStateRef.current = {
      pointerId: event.pointerId,
      gripOffset,
      thumbHeight: barState.thumbHeight,
    };
    setDragging(true);
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture errors when pointer leaves early
    }
    scrubToClientY(event.clientY, gripOffset, barState.thumbHeight);
  };

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    scrubToClientY(event.clientY, drag.gripOffset, drag.thumbHeight);
  };

  const handleTrackPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragStateRef.current = null;
    setDragging(false);
    try {
      trackRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore release errors
    }
  };

  const maskStyle = {
    "--ft": `${barState.fadeTop.toFixed(1)}px`,
    "--fb": `${barState.fadeBottom.toFixed(1)}px`,
  } as CSSProperties;

  return (
    <div className="ob-list-wrap">
      <div
        id="obList"
        ref={listRef}
        className="ob-list"
        style={{ ...maskStyle, position: "relative" }}
        onScroll={handleScroll}
      >
        <div>{children}</div>
      </div>
      <div
        id="obBar"
        ref={trackRef}
        aria-hidden="true"
        className={cn("ob-scrollbar", barState.visible && "on", dragging && "held")}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={handleTrackPointerEnd}
        onPointerCancel={handleTrackPointerEnd}
      >
        <i
          className="ob-scrollbar-thumb"
          style={{
            height: `${barState.thumbHeight.toFixed(1)}px`,
            transform: `translateY(${barState.thumbOffset.toFixed(1)}px)`,
          }}
        />
      </div>
    </div>
  );
}

/**
 * Check status indicator icon/dot matching Orbit ring tones.
 */
function CheckToneDot({
  tone,
  met,
}: {
  readonly tone: OrbitRingTone;
  readonly met: boolean;
}) {
  if (met || tone === "ok") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${resolveToneColor("ok")} 18%, var(--ob-bg, var(--background)))`,
          color: resolveToneInk("ok"),
        }}
      >
        <CheckIcon className="size-3 stroke-[2.6]" />
      </span>
    );
  }
  if (tone === "run") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: "color-mix(in srgb, var(--ob-fg, var(--foreground)) 10%, transparent)",
          color: "var(--ob-fg, var(--foreground))",
        }}
      >
        <Spinner size="sm" />
      </span>
    );
  }
  if (tone === "you") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${resolveToneColor("you")} 18%, var(--ob-bg, var(--background)))`,
          border: `1.5px solid ${resolveToneColor("you")}`,
        }}
      >
        <span
          className="size-1.5 rounded-full"
          style={{ background: resolveToneColor("you") }}
        />
      </span>
    );
  }
  if (tone === "bad") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        style={{
          background: `color-mix(in srgb, ${resolveToneColor("bad")} 18%, var(--ob-bg, var(--background)))`,
          color: resolveToneInk("bad"),
        }}
      >
        <AlertTriangleIcon className="size-3 stroke-[2.4]" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/65"
    >
      <CircleIcon className="size-3.5" />
    </span>
  );
}

/**
 * Centered clean view for "No project" loose threads & unattached actions (`level === "loose"`).
 */
function OrbitLooseThreadsView({
  world,
  metrics,
  project,
  selectedItemId,
  onOpenAction,
  onOpenThread,
}: {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly project: OrbitProjectModel | null;
  readonly selectedItemId: string | null;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const looseProject = project ?? world.looseProject;
  const looseActions: ReadonlyArray<OrbitActionModel> =
    looseProject?.openActions ?? world.openActions.filter((a) => a.echoProjectId === null);
  const looseThreads = sortThreadsForList(looseProject?.allThreads ?? []);
  const headline = looseProject ? buildLooseHeadline(looseProject) : "No loose threads.";
  const isEmpty = looseActions.length === 0 && looseThreads.length === 0;

  useEffect(() => {
    if (!selectedItemId) return;
    const target = rowRefs.current.get(selectedItemId);
    if (!target) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({
      block: "nearest",
      behavior: prefersReduced ? "auto" : "smooth",
    });
  }, [selectedItemId]);

  return (
    <section
      data-orbit-loose-view=""
      className="absolute inset-0 flex flex-col items-center overflow-hidden"
      style={{
        paddingTop: "max(calc(var(--u, 10px) * 6.5), var(--workspace-topbar-height, 52px))",
        paddingBottom: "max(132px, calc(var(--u, 10px) * 16.5))",
        paddingLeft: `${Math.max(20, Math.round(metrics.u * 3))}px`,
        paddingRight: `${Math.max(20, Math.round(metrics.u * 3))}px`,
      }}
    >
      <div className="flex min-h-0 w-full max-w-[720px] flex-1 flex-col">
        <header className="shrink-0 space-y-1.5 pb-4">
          <p className="text-xs font-medium text-muted-foreground">No project</p>
          <h1
            className="font-semibold tracking-[-0.024em] text-balance text-foreground"
            style={{
              fontSize: `clamp(1.35rem, ${(metrics.u * 3).toFixed(1)}px, 2rem)`,
              lineHeight: 1.16,
            }}
          >
            {headline}
          </h1>
          {!isEmpty ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {[
                looseActions.length > 0
                  ? `${looseActions.length} open ${looseActions.length === 1 ? "action" : "actions"}`
                  : null,
                looseThreads.length > 0
                  ? `${looseThreads.length} ${looseThreads.length === 1 ? "thread" : "threads"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </header>

        {isEmpty ? (
          <div className="flex flex-1 items-center justify-center">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No loose threads</EmptyTitle>
                <EmptyDescription>
                  Threads and actions not attached to an Echo project will appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <OrbitScrollPane u={metrics.u} resetKey="loose">
            <div className="space-y-5">
              {looseActions.length > 0 ? (
                <div className="space-y-1">
                  <h2 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    Needs you ({looseActions.length})
                  </h2>
                  {looseActions.map((item) => {
                    const tone = item.tone ?? actionKindToTone(item.kind);
                    const color = resolveToneColor(tone);
                    const inkColor = resolveToneInk(tone);
                    const itemId = `action:${item.id}`;
                    const isSelected = selectedItemId === itemId;
                    const age = shortAge(item.createdAt);
                    return (
                      <button
                        key={item.id}
                        ref={(node) => {
                          if (node) rowRefs.current.set(itemId, node);
                          else rowRefs.current.delete(itemId);
                        }}
                        type="button"
                        className={cn("ob-row", isSelected && "is-lit")}
                        style={{
                          padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                        }}
                        onClick={() => onOpenAction(item.id)}
                      >
                        <span
                          aria-hidden="true"
                          className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full"
                          style={{ background: color, color: orbitToneBadgeInk(tone) }}
                        >
                          <ActionKindGlyph kind={item.kind} className="size-3.5 stroke-[2.4]" />
                        </span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="ob-row-title block truncate">{item.ask}</span>
                          <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span style={{ color: inkColor }}>{actionKindLabel(item.kind)}</span>
                            {age ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="tabular-nums">{age}</span>
                              </>
                            ) : null}
                            {item.summary ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="truncate">{item.summary}</span>
                              </>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {looseThreads.length > 0 ? (
                <div className="space-y-1">
                  <h2 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    Threads ({looseThreads.length})
                  </h2>
                  {looseThreads.map((thread) => {
                    const itemId = `thread:${thread.key}`;
                    const isSelected = selectedItemId === itemId;
                    const age = shortAge(thread.updatedAt);
                    const dotColor = threadDotFill(thread);
                    return (
                      <button
                        key={thread.key}
                        ref={(node) => {
                          if (node) rowRefs.current.set(itemId, node);
                          else rowRefs.current.delete(itemId);
                        }}
                        type="button"
                        className={cn("ob-row", isSelected && "is-lit")}
                        style={{
                          padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                        }}
                        onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                      >
                        <span
                          aria-hidden="true"
                          className="mt-1.5 inline-flex size-4 shrink-0 items-center justify-center"
                        >
                          <span
                            className="size-2.5 rounded-full"
                            style={{ background: dotColor }}
                          />
                        </span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="ob-row-title block truncate">{thread.title}</span>
                          <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span
                              style={
                                thread.actionId || thread.status === "waiting"
                                  ? { color: resolveToneInk("you") }
                                  : thread.status === "failed"
                                    ? { color: resolveToneInk("bad") }
                                    : undefined
                              }
                            >
                              {describeThreadStatus(thread)}
                            </span>
                            {thread.repoTitle ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="truncate">{thread.repoTitle}</span>
                              </>
                            ) : null}
                            {thread.branch ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <code className="truncate font-mono text-[0.9em]">
                                  {thread.branch}
                                </code>
                              </>
                            ) : null}
                            {age ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="tabular-nums">{age}</span>
                              </>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </OrbitScrollPane>
        )}
      </div>
    </section>
  );
}

/**
 * Orbit inner views for Project (`level === "project"`), Goal (`level === "goal"`),
 * and Loose Threads (`level === "loose"`).
 *
 * Project View and Goal View share the exact left disc & concentric goal rings geometry
 * for a zero-motion "snap" transition when drilling into or leaving a Goal.
 */
export function OrbitProjectView(props: OrbitProjectViewProps) {
  if (props.level === "loose") {
    return (
      <OrbitLooseThreadsView
        world={props.world}
        metrics={props.metrics}
        project={props.project}
        selectedItemId={props.selectedItemId}
        onOpenAction={props.onOpenAction}
        onOpenThread={props.onOpenThread}
      />
    );
  }

  if (!props.project) {
    return (
      <section
        {...(props.level === "project"
          ? { "data-orbit-project-view": "" }
          : { "data-orbit-goal-view": "" })}
        className="absolute inset-0 flex items-center justify-center p-6"
      >
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Project not found</EmptyTitle>
            <EmptyDescription>
              This project may have been archived or removed. Return to Overview to pick another.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </section>
    );
  }

  return (
    <OrbitProjectBody
      key={props.project.id}
      world={props.world}
      metrics={props.metrics}
      level={props.level}
      project={props.project}
      goal={props.goal}
      tab={props.tab}
      onTabChange={props.onTabChange}
      selectedItemId={props.selectedItemId}
      onSelectItem={props.onSelectItem}
      onOpenAction={props.onOpenAction}
      onOpenGoal={props.onOpenGoal}
      onBackToProject={props.onBackToProject}
      onOpenThread={props.onOpenThread}
      onOpenDashboardGoal={props.onOpenDashboardGoal}
    />
  );
}

function OrbitProjectBody({
  world,
  metrics,
  level,
  project,
  goal,
  tab,
  onTabChange,
  selectedItemId,
  onSelectItem,
  onOpenAction,
  onOpenGoal,
  onBackToProject,
  onOpenThread,
}: Omit<OrbitProjectViewProps, "level" | "project"> & {
  readonly level: "project" | "goal";
  readonly project: OrbitProjectModel;
}) {
  const { mutate } = useEcho();

  const goalScopeKey = `${level}\0${goal?.id ?? ""}`;

  const [goalWindowStart, setGoalWindowStart] = useState(0);
  const [hoveredGoalId, setHoveredGoalId] = useState<GoalId | null>(null);
  const [hoveredActionId, setHoveredActionId] = useState<ActionId | null>(null);
  const [hoveredThreadKey, setHoveredThreadKey] = useState<string | null>(null);
  const [goalScopedUi, setGoalScopedUi] = useState<GoalScopedUiState>(() =>
    createEmptyGoalScopedUiState(goalScopeKey),
  );
  const [goalTitleDraft, setGoalTitleDraft] = useState("");
  const [createGoalOpen, setCreateGoalOpen] = useState(false);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [optimisticCheckMet, setOptimisticCheckMet] = useState<
    Readonly<Record<string, OptimisticCheckEntry>>
  >({});
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );

  const activeGoalUi =
    goalScopedUi.scopeKey === goalScopeKey
      ? goalScopedUi
      : createEmptyGoalScopedUiState(goalScopeKey);
  const { hoveredCheckId, ringHoverTip, editingGoalTitleId, newCheckText } = activeGoalUi;

  const updateGoalScopedUi = (
    updater: (prev: GoalScopedUiState) => Partial<Omit<GoalScopedUiState, "scopeKey">>,
  ) => {
    setGoalScopedUi((prev) => {
      const base =
        prev.scopeKey === goalScopeKey ? prev : createEmptyGoalScopedUiState(goalScopeKey);
      return { ...base, ...updater(base) };
    });
  };

  const setHoveredCheckId = (
    value: GoalCheckId | null | ((prev: GoalCheckId | null) => GoalCheckId | null),
  ) =>
    updateGoalScopedUi((prev) => ({
      hoveredCheckId: typeof value === "function" ? value(prev.hoveredCheckId) : value,
    }));
  const setRingHoverTip = (
    value:
      | GoalScopedUiState["ringHoverTip"]
      | ((prev: GoalScopedUiState["ringHoverTip"]) => GoalScopedUiState["ringHoverTip"]),
  ) =>
    updateGoalScopedUi((prev) => ({
      ringHoverTip: typeof value === "function" ? value(prev.ringHoverTip) : value,
    }));
  const setEditingGoalTitleId = (value: GoalId | null) =>
    updateGoalScopedUi(() => ({ editingGoalTitleId: value }));
  const setNewCheckText = (value: string) => updateGoalScopedUi(() => ({ newCheckText: value }));

  // DOM refs for smooth auto-sleeping orbital rAF, tab focus & row scrollIntoView
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const tabButtonRefs = useRef<Partial<Record<OrbitProjectTab, HTMLButtonElement | null>>>({});
  const goalTitleInputRef = useRef<HTMLInputElement | null>(null);
  const dotCircleRefs = useRef<Map<string, SVGCircleElement>>(new Map());
  const dotButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const orbitElapsedRef = useRef(0);

  // Focus inline goal title input when entering rename mode
  useEffect(() => {
    if (!editingGoalTitleId) return;
    const input = goalTitleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingGoalTitleId]);

  const hideCanvasForSmallPortraitGoal = level === "goal" && metrics.turn && metrics.small;

  const echoProjectId = project.echoProject?.id ?? null;
  const openGoals = project.goals.filter((g) => g.status !== "achieved");
  const achievedGoals = project.goals.filter((g) => g.status === "achieved");
  const ringedGoals =
    level === "goal" && goal?.status === "achieved"
      ? achievedGoals
      : openGoals.length > 0
        ? openGoals
        : project.goals;

  // Dynamic visible tabs (hide empty Actions/Threads; keep Goals)
  const visibleTabs: ReadonlyArray<{
    readonly id: OrbitProjectTab;
    readonly label: string;
    readonly count: number;
  }> = [
    ...(project.openActions.length > 0
      ? [{ id: "actions" as const, label: "Actions", count: project.openActions.length }]
      : []),
    { id: "goals" as const, label: "Goals", count: project.goals.length },
    ...(project.allThreads.length > 0
      ? [{ id: "threads" as const, label: "Threads", count: project.allThreads.length }]
      : []),
  ];
  const effectiveProjectTab: OrbitProjectTab = visibleTabs.some((item) => item.id === tab)
    ? tab
    : (visibleTabs[0]?.id ?? "goals");
  const fallbackProjectTab: OrbitProjectTab | null =
    level === "project" && !visibleTabs.some((item) => item.id === tab)
      ? (visibleTabs[0]?.id ?? "goals")
      : null;

  const notifyTabFallback = useEffectEvent((nextTab: OrbitProjectTab) => {
    onTabChange(nextTab);
  });

  useEffect(() => {
    if (fallbackProjectTab !== null && fallbackProjectTab !== tab) {
      notifyTabFallback(fallbackProjectTab);
    }
  }, [fallbackProjectTab, tab]);

  const maxWindowStart = Math.max(0, ringedGoals.length - 8);
  let effectiveGoalWindowStart = Math.max(0, Math.min(goalWindowStart, maxWindowStart));
  if (level === "goal" && goal) {
    const goalIdx = ringedGoals.findIndex((g) => g.id === goal.id);
    if (goalIdx >= 0) {
      if (goalIdx < effectiveGoalWindowStart) {
        effectiveGoalWindowStart = goalIdx;
      } else if (goalIdx >= effectiveGoalWindowStart + 8) {
        effectiveGoalWindowStart = goalIdx - 7;
      }
    }
  }

  const effectiveTab: OrbitProjectTab = level === "goal" ? "goals" : effectiveProjectTab;
  // Pass focusedGoalId only in Goal View so hovering a ring in Project View never jumps geometry.
  const focusedGoalId: GoalId | null = level === "goal" ? (goal?.id ?? null) : null;

  const geom = computeProjectViewGeometry(
    project,
    metrics,
    effectiveTab,
    effectiveGoalWindowStart,
    focusedGoalId,
  );

  // Scroll selected item row into view inside #obList (including synced action -> check in Goal View)
  useEffect(() => {
    if (!selectedItemId) return;
    if (level === "project") {
      if (selectedItemId.startsWith("action:") && effectiveProjectTab !== "actions") return;
      if (selectedItemId.startsWith("goal:") && effectiveProjectTab !== "goals") return;
      if (selectedItemId.startsWith("thread:") && effectiveProjectTab !== "threads") return;
    }
    let target = rowRefs.current.get(selectedItemId);
    if (!target && level === "goal" && selectedItemId.startsWith("action:")) {
      const aid = selectedItemId.slice("action:".length);
      const linked = world.openActions.find((a) => a.id === aid);
      if (linked?.checkId) {
        target = rowRefs.current.get(`check:${linked.checkId}`);
      }
    }
    if (!target) return;
    target.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [selectedItemId, effectiveProjectTab, level, reducedMotion, world.openActions]);

  // Orbiting threads: up to 10 active threads (fallback to first 10 threads if none active)
  const orbitThreads: ReadonlyArray<OrbitThreadModel> = (
    project.activeThreads.length > 0 ? project.activeThreads : project.allThreads
  ).slice(0, 10);
  const hasWorkingOrbitThread = orbitThreads.some((t) => t.status === "working");
  const shouldAnimateThreads =
    !reducedMotion && hasWorkingOrbitThread && !hideCanvasForSmallPortraitGoal && orbitThreads.length > 0;

  const stepOrbitDotPositions = useEffectEvent((elapsed: number) => {
    applyOrbitDotPositionsToDom(
      geom.center[0],
      geom.center[1],
      geom.threadRadius,
      orbitThreads,
      reducedMotion,
      elapsed,
      dotCircleRefs.current,
      dotButtonRefs.current,
    );
  });

  // Preserve current animated orbital phase across geometry/thread re-renders without reading refs in render
  useLayoutEffect(() => {
    if (hideCanvasForSmallPortraitGoal) return;
    if (orbitElapsedRef.current > 0 || reducedMotion) {
      applyOrbitDotPositionsToDom(
        geom.center[0],
        geom.center[1],
        geom.threadRadius,
        orbitThreads,
        reducedMotion,
        orbitElapsedRef.current,
        dotCircleRefs.current,
        dotButtonRefs.current,
      );
    }
  }, [
    geom.center,
    geom.threadRadius,
    orbitThreads,
    reducedMotion,
    hideCanvasForSmallPortraitGoal,
    dotCircleRefs,
    dotButtonRefs,
  ]);

  // Auto-sleeping rAF for smoothly orbiting thread dots (0% CPU when paused / no working threads / reduced motion)
  useEffect(() => {
    if (!shouldAnimateThreads) return;
    let rafId = 0;
    let lastTs = 0;

    const tick = (now: number) => {
      if (lastTs > 0) {
        orbitElapsedRef.current += Math.min(64, now - lastTs);
      }
      lastTs = now;
      stepOrbitDotPositions(orbitElapsedRef.current);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [shouldAnimateThreads]);

  // Compute safe non-overlapping bounds for the right-hand column
  const maxRingExtent = geom.rings.reduce(
    (acc, ring) => Math.max(acc, ring.radius + ring.width / 2),
    geom.discSize / 2,
  );
  const maxActionExtent = geom.actions.reduce(
    (acc, placement) => Math.max(acc, placement.radius + placement.size / 2),
    maxRingExtent,
  );
  const outerExtent = Math.max(
    maxRingExtent,
    geom.threadRadius + geom.threadDotRadius,
    maxActionExtent,
  );

  const u = metrics.u;
  const sideLeft = Math.max(
    Math.round(metrics.W * 0.42),
    Math.min(
      Math.round(metrics.W - 340),
      Math.round(geom.center[0] + outerExtent + u * 4.2),
    ),
  );
  const sideColumnStyle: CSSProperties = hideCanvasForSmallPortraitGoal
    ? {
        position: "absolute",
        left: `${Math.max(16, Math.round(u * 2.5))}px`,
        right: `${Math.max(16, Math.round(u * 2.5))}px`,
        top: "var(--workspace-topbar-height, 52px)",
        bottom: 0,
        zIndex: 4,
      }
    : metrics.turn
      ? {
          position: "absolute",
          left: `${Math.max(16, Math.round(u * 2.5))}px`,
          right: `${Math.max(16, Math.round(u * 2.5))}px`,
          top: `${Math.min(
            Math.round(metrics.H - 220),
            Math.max(Math.round(geom.center[1] + outerExtent + u * 8.5), 220),
          )}px`,
          bottom: 0,
          zIndex: 4,
        }
      : {
          position: "absolute",
          left: `${sideLeft}px`,
          right: `${Math.max(20, Math.round(u * 4.5))}px`,
          top: `max(${Math.round(u * 6)}px, var(--workspace-topbar-height, 52px))`,
          bottom: 0,
          zIndex: 4,
        };

  // Mutation helper with per-key pending state & toast feedback
  const isPending = (key: string) => pendingKeys.has(key);

  const runGoalMutation = async (
    key: string,
    successTitle: string,
    fn: () => Promise<unknown>,
    successDescription?: string,
  ) => {
    if (pendingKeys.has(key)) return;
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      await fn();
      toastManager.add({
        title: successTitle,
        ...(successDescription ? { description: successDescription } : {}),
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleToggleCheckMet = async (check: OrbitCheckModel) => {
    const currentMet = resolveEffectiveCheckMet(check, optimisticCheckMet);
    const targetMet = !currentMet;
    const key = `check:${check.id}`;
    if (pendingKeys.has(key)) return;

    setOptimisticCheckMet((prev) => ({
      ...prev,
      [check.id]: {
        baseCheck: check.check,
        targetMet,
      },
    }));
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      if (targetMet) {
        await mutate(ECHO_RPC_METHODS.checksMarkMet, { checkId: check.id });
        toastManager.add({ title: "Check marked as met", description: check.text, type: "success" });
      } else {
        await mutate(ECHO_RPC_METHODS.checksMarkUnmet, { checkId: check.id });
        toastManager.add({ title: "Check marked unmet", description: check.text });
      }
    } catch (err) {
      setOptimisticCheckMet((prev) => {
        const next = { ...prev };
        delete next[check.id];
        return next;
      });
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleRunLoopNow = async (targetGoal: OrbitGoalModel) => {
    const key = `loop:${targetGoal.id}`;
    if (pendingKeys.has(key)) return;
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      const res = await mutate<{ readonly triggered: boolean }>(
        ECHO_RPC_METHODS.goalsRunLoopNow,
        { goalId: targetGoal.id },
      );
      toastManager.add({
        title: res.triggered ? "Loop run triggered" : "Loop checked",
        description: res.triggered
          ? "Echo is evaluating unmet checks now."
          : "All unmet checks already have active work or are held open.",
        type: res.triggered ? "success" : "info",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't run loop",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleSaveGoalTitle = async (targetGoal: OrbitGoalModel) => {
    const trimmed = goalTitleDraft.trim();
    setEditingGoalTitleId(null);
    if (!trimmed || trimmed === targetGoal.title) return;
    await runGoalMutation(`goal:title:${targetGoal.id}`, "Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: targetGoal.id,
        title: trimmed,
      }),
    );
  };

  const handleCreateCheck = async (targetGoal: OrbitGoalModel) => {
    const trimmed = newCheckText.trim();
    if (!trimmed) return;
    await runGoalMutation(
      `check:create:${targetGoal.id}`,
      "Check added",
      async () => {
        await mutate(ECHO_RPC_METHODS.checksCreate, {
          goalId: targetGoal.id,
          text: trimmed,
          decider: "human",
          verifierConfig: { kind: "none" },
        });
        setNewCheckText("");
      },
      trimmed,
    );
  };

  // Synchronize visible 8-ring goal window as user scrolls the Goals list
  const handleGoalsListScroll = (scrollTop: number) => {
    if (level !== "project" || effectiveProjectTab !== "goals" || ringedGoals.length <= 8) return;
    let firstVisible = 0;
    for (let i = 0; i < ringedGoals.length; i += 1) {
      const g = ringedGoals[i];
      if (!g) continue;
      const row = rowRefs.current.get(`goal:${g.id}`);
      if (!row) continue;
      if (row.offsetTop + row.offsetHeight * 0.45 >= scrollTop) {
        firstVisible = i;
        break;
      }
    }
    const clamped = Math.max(0, Math.min(maxWindowStart, firstVisible));
    if (clamped !== goalWindowStart) {
      setGoalWindowStart(clamped);
    }
  };

  // Keyboard navigation for ARIA tablist (moves DOM focus to newly selected tab)
  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, current: OrbitProjectTab) => {
    const idx = visibleTabs.findIndex((item) => item.id === current);
    if (idx < 0 || visibleTabs.length < 2) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % visibleTabs.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = visibleTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = visibleTabs[nextIdx];
      if (nextTab) {
        onTabChange(nextTab.id);
        tabButtonRefs.current[nextTab.id]?.focus();
      }
    }
  };

  const sortedThreads = sortThreadsForList(project.allThreads);
  const workingThreads = project.activeThreads.filter((t) => t.status === "working");
  const goalLookup = new Map(project.goals.map((g) => [g.id, g]));
  const openActionLookup = new Map(world.openActions.map((a) => [a.id, a]));
  const projectHeadline = buildProjectHeadline(project);

  // Selected/hovered highlight IDs for synchronized cross-highlighting
  const activeActionHighlightId: ActionId | null =
    hoveredActionId ??
    (selectedItemId?.startsWith("action:")
      ? (selectedItemId.slice("action:".length) as ActionId)
      : null);
  const activeHighlightedAction =
    activeActionHighlightId !== null
      ? (openActionLookup.get(activeActionHighlightId) ?? null)
      : null;
  const activeCheckHighlightId: GoalCheckId | null =
    hoveredCheckId ??
    activeHighlightedAction?.checkId ??
    (selectedItemId?.startsWith("check:")
      ? (selectedItemId.slice("check:".length) as GoalCheckId)
      : null);
  const activeThreadHighlightKey: string | null =
    hoveredThreadKey ??
    (selectedItemId?.startsWith("thread:") ? selectedItemId.slice("thread:".length) : null);

  const visibleRingGoalIds = new Set(geom.rings.map((r) => r.goal.id));
  const activeHoveredRingGoalId: GoalId | null =
    hoveredGoalId !== null && visibleRingGoalIds.has(hoveredGoalId) ? hoveredGoalId : null;
  const ringSpacing =
    geom.rings.length > 1
      ? Math.abs(geom.rings[1]!.radius - geom.rings[0]!.radius)
      : Number.POSITIVE_INFINITY;

  const updateRingHoverTip = (
    goalId: GoalId,
    event: ReactMouseEvent<SVGCircleElement>,
  ) => {
    const host = canvasRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    setRingHoverTip({
      goalId,
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  };

  const activeRingTipGoal =
    ringHoverTip !== null &&
    (level === "project" ? effectiveProjectTab !== "goals" : ringHoverTip.goalId !== goal?.id)
      ? (goalLookup.get(ringHoverTip.goalId) ?? null)
      : null;

  const renderInteractiveCanvas = !hideCanvasForSmallPortraitGoal;

  return (
    <section
      {...(level === "project"
        ? { "data-orbit-project-view": "" }
        : { "data-orbit-goal-view": "" })}
      className="absolute inset-0 overflow-hidden"
    >
      {/* Left Interactive Picture Canvas (shared coordinates for zero-motion Project <-> Goal snap) */}
      {renderInteractiveCanvas ? (
        <div
          ref={canvasRef}
          className="pointer-events-none absolute inset-0"
          data-orbit-project-canvas=""
        >
          {/* SVG Layer: Windowed Goal Rings + Orbiting Thread Dots */}
          <svg className="ob-svg" aria-hidden="true">
            <g>
              {geom.rings.map((ring) => {
                const isSelectedGoal = level === "goal" && goal?.id === ring.goal.id;
                const isHoveredGoal = activeHoveredRingGoalId === ring.goal.id;
                const arcs = buildRingSegmentArcs(
                  geom.center[0],
                  geom.center[1],
                  ring.radius,
                  ring.goal.segments,
                  0,
                  ring.width,
                );
                const hasTiedSegment =
                  activeCheckHighlightId !== null &&
                  arcs.some((arc) => arc.checkIds.includes(activeCheckHighlightId));
                const isMuted =
                  (level === "goal" && goal !== null && !isSelectedGoal) ||
                  (level === "project" &&
                    activeHoveredRingGoalId !== null &&
                    !isHoveredGoal &&
                    !hasTiedSegment);
                const hitStrokeWidth = Number.isFinite(ringSpacing)
                  ? Math.max(4, Math.min(Math.max(ring.width + 8, 12), ringSpacing - 2))
                  : Math.max(ring.width + 8, 12);

                return (
                  <g
                    key={ring.goal.id}
                    className={cn(
                      "ob-dial-group",
                      isMuted && "is-muted",
                      hasTiedSegment && "is-tied",
                    )}
                  >
                    {arcs.map((arc, arcIdx) => {
                      const isLit =
                        hasTiedSegment &&
                        activeCheckHighlightId !== null &&
                        arc.checkIds.includes(activeCheckHighlightId);
                      const segKey = `${ring.goal.id}:${arcIdx}:${arc.tone}`;
                      const segClass = cn(
                        "ob-dial-seg",
                        `sg-${arc.tone}`,
                        isLit && "is-lit",
                      );
                      if (arc.isFullCircle) {
                        return (
                          <circle
                            key={segKey}
                            cx={geom.center[0]}
                            cy={geom.center[1]}
                            r={ring.radius}
                            fill="none"
                            strokeWidth={ring.width}
                            className={segClass}
                          />
                        );
                      }
                      return (
                        <path
                          key={segKey}
                          d={arc.d}
                          fill="none"
                          strokeWidth={ring.width}
                          strokeLinecap="round"
                          className={segClass}
                        />
                      );
                    })}

                    {/* Capped invisible ring hit target so outer rings never steal inner ring clicks */}
                    <circle
                      cx={geom.center[0]}
                      cy={geom.center[1]}
                      r={ring.radius}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={hitStrokeWidth}
                      style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      onMouseEnter={(event) => {
                        setHoveredGoalId(ring.goal.id);
                        updateRingHoverTip(ring.goal.id, event);
                      }}
                      onMouseMove={(event) => {
                        updateRingHoverTip(ring.goal.id, event);
                      }}
                      onMouseLeave={() => {
                        setHoveredGoalId((prev) => (prev === ring.goal.id ? null : prev));
                        setRingHoverTip((prev) => (prev?.goalId === ring.goal.id ? null : prev));
                      }}
                      onClick={() => {
                        onSelectItem(`goal:${ring.goal.id}`);
                        if (echoProjectId) {
                          onOpenGoal(echoProjectId, ring.goal.id);
                        }
                      }}
                    />
                  </g>
                );
              })}
            </g>

            {/* Orbiting Thread Dots (up to 10) */}
            <g>
              {orbitThreads.map((thread, idx) => {
                const count = Math.max(1, orbitThreads.length);
                const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
                const x = geom.center[0] + geom.threadRadius * Math.cos(basePhase);
                const y = geom.center[1] + geom.threadRadius * Math.sin(basePhase);
                const isLit = activeThreadHighlightKey === thread.key;
                const dotRadius = isLit ? geom.threadDotRadius * 1.75 : geom.threadDotRadius;

                return (
                  <circle
                    key={thread.key}
                    ref={(node) => {
                      if (node) dotCircleRefs.current.set(thread.key, node);
                      else dotCircleRefs.current.delete(thread.key);
                    }}
                    cx={Number(x.toFixed(1))}
                    cy={Number(y.toFixed(1))}
                    r={Number(dotRadius.toFixed(1))}
                    fill={threadDotFill(thread)}
                    className={cn("ob-thread-dot", threadDotToneClass(thread))}
                    opacity={
                      activeThreadHighlightKey !== null && !isLit
                        ? 0.48
                        : level === "goal"
                          ? 0.65
                          : 0.95
                    }
                  />
                );
              })}
            </g>
          </svg>

          {/* Interactive DOM Overlay Layer: Project Disc, Thread Hit Targets, De-overlapped Action Marks */}
          <div className="ob-nodes">
            {/* Project Disc (9u * f) + Caption */}
            <div
              className="ob-node is-focused"
              style={
                {
                  transform: `translate3d(${geom.center[0].toFixed(1)}px, ${geom.center[1].toFixed(1)}px, 0)`,
                  "--s": `${geom.discSize.toFixed(1)}px`,
                  "--c": project.vividColor,
                } as CSSProperties
              }
            >
              <button
                type="button"
                className={cn("ob-disc", project.isLoose && "is-loose")}
                aria-label={
                  level === "goal"
                    ? `Back to ${project.name}`
                    : `${project.name} project`
                }
                style={
                  {
                    width: `${geom.discSize.toFixed(1)}px`,
                    height: `${geom.discSize.toFixed(1)}px`,
                    left: `${(-geom.discSize / 2).toFixed(1)}px`,
                    top: `${(-geom.discSize / 2).toFixed(1)}px`,
                    fontSize: `${Math.max(14, geom.discSize * 0.33).toFixed(1)}px`,
                    "--tint": "26%",
                    ...(level === "goal"
                      ? {
                          boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${project.vividColor} 48%, transparent)`,
                        }
                      : {}),
                    cursor: level === "goal" ? "pointer" : "default",
                  } as CSSProperties
                }
                onClick={() => {
                  if (level === "goal" && echoProjectId) {
                    onBackToProject(echoProjectId);
                  }
                }}
              >
                <span>{project.initials}</span>
              </button>

              {/* Project Name & Status Caption below outer ring */}
              <div
                className="ob-node-label side-b"
                style={{
                  top: `${(outerExtent + u * 3.4).toFixed(1)}px`,
                  pointerEvents: "none",
                }}
              >
                <b
                  style={{
                    fontSize: `calc(var(--u, 10px) * ${metrics.small ? 2 : 2.35})`,
                  }}
                >
                  {project.name}
                </b>
                <small className="tabular-nums">
                  {[
                    project.goals.length > 0
                      ? `${project.goals.length} ${project.goals.length === 1 ? "goal" : "goals"}`
                      : null,
                    project.workingCount > 0 ? `${project.workingCount} working` : null,
                    project.openActions.length > 0
                      ? `${project.openActions.length} waiting`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || project.statusLine}
                </small>
              </div>
            </div>

            {/* Interactive Thread Dot Hit Targets (matching SVG thread dots) */}
            {orbitThreads.map((thread, idx) => {
              const count = Math.max(1, orbitThreads.length);
              const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
              const x = geom.center[0] + geom.threadRadius * Math.cos(basePhase);
              const y = geom.center[1] + geom.threadRadius * Math.sin(basePhase);
              const itemId = `thread:${thread.key}`;
              const isSelected = selectedItemId === itemId;
              const isHovered = hoveredThreadKey === thread.key;
              const hitSize = Math.max(20, geom.threadDotRadius * 2 + 12);

              return (
                <SharedTooltipTrigger
                  key={thread.key}
                  side="top"
                  label={`${thread.title} · ${describeThreadStatus(thread)}`}
                  render={
                    <button
                      ref={(node) => {
                        if (node) dotButtonRefs.current.set(thread.key, node);
                        else dotButtonRefs.current.delete(thread.key);
                      }}
                      type="button"
                      aria-label={`Thread: ${thread.title} (${describeThreadStatus(thread)})`}
                      aria-pressed={isSelected}
                      style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        width: `${hitSize}px`,
                        height: `${hitSize}px`,
                        marginLeft: `${(-hitSize / 2).toFixed(1)}px`,
                        marginTop: `${(-hitSize / 2).toFixed(1)}px`,
                        transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`,
                        borderRadius: "50%",
                        pointerEvents: "auto",
                        cursor: "pointer",
                        zIndex: isHovered || isSelected ? 7 : 3,
                      }}
                      onMouseEnter={() => setHoveredThreadKey(thread.key)}
                      onMouseLeave={() =>
                        setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                      }
                      onClick={() => {
                        if (isSelected) {
                          onOpenThread(thread.environmentId, thread.threadId);
                          return;
                        }
                        onSelectItem(itemId);
                        if (level === "project" && tab !== "threads") {
                          onTabChange("threads");
                        }
                      }}
                    />
                  }
                />
              );
            })}

            {/* Up to 14 De-overlapped Action Marks around Outer Ring */}
            {geom.actions.map((placement) => {
              const { action, screen, size } = placement;
              const tone = action.tone ?? actionKindToTone(action.kind);
              const color = resolveToneColor(tone);
              const itemId = `action:${action.id}`;
              const isSelected =
                selectedItemId === itemId ||
                (level === "goal" &&
                  action.checkId !== null &&
                  selectedItemId === `check:${action.checkId}`);
              const isHovered =
                hoveredActionId === action.id ||
                (level === "goal" &&
                  action.checkId !== null &&
                  hoveredCheckId === action.checkId);
              const dimmedInGoal =
                level === "goal" && goal !== null && action.goalId !== null && action.goalId !== goal.id;

              // Clamp `.ob-tt` action pill strictly inside [16px, sideLeft - 16px]
              const pillText = compactActionTitle(action.ask);
              const maxAllowedPillW = Math.max(84, Math.min(u * 20, sideLeft - 32));
              const estPillW = Math.min(
                maxAllowedPillW,
                Math.max(u * 8, pillText.length * u * 0.78 + u * 2.4),
              );
              const pillGap = size / 2 + u * 1.1;
              const rightRoom = sideLeft - 16 - (screen[0] + pillGap);
              const leftRoom = screen[0] - pillGap - 16;
              const prefersRight = screen[0] >= geom.center[0];

              let pillStyle: CSSProperties;
              if (prefersRight && rightRoom >= estPillW) {
                pillStyle = {
                  top: 0,
                  left: `${pillGap.toFixed(1)}px`,
                  transform: "translateY(-50%)",
                  maxWidth: `${Math.min(maxAllowedPillW, rightRoom).toFixed(0)}px`,
                  pointerEvents: "none",
                };
              } else if (!prefersRight && leftRoom >= estPillW) {
                pillStyle = {
                  top: 0,
                  right: `${pillGap.toFixed(1)}px`,
                  transform: "translateY(-50%)",
                  maxWidth: `${Math.min(maxAllowedPillW, leftRoom).toFixed(0)}px`,
                  pointerEvents: "none",
                };
              } else if (prefersRight && leftRoom >= estPillW) {
                pillStyle = {
                  top: 0,
                  right: `${pillGap.toFixed(1)}px`,
                  transform: "translateY(-50%)",
                  maxWidth: `${Math.min(maxAllowedPillW, leftRoom).toFixed(0)}px`,
                  pointerEvents: "none",
                };
              } else if (!prefersRight && rightRoom >= estPillW) {
                pillStyle = {
                  top: 0,
                  left: `${pillGap.toFixed(1)}px`,
                  transform: "translateY(-50%)",
                  maxWidth: `${Math.min(maxAllowedPillW, rightRoom).toFixed(0)}px`,
                  pointerEvents: "none",
                };
              } else {
                const placeAbove =
                  screen[1] >= geom.center[1] && screen[1] - pillGap - u * 3.4 >= 52;
                const clampedAbsLeft = Math.max(
                  16,
                  Math.min(screen[0] - estPillW / 2, Math.max(16, sideLeft - 16 - estPillW)),
                );
                pillStyle = {
                  left: `${(clampedAbsLeft - screen[0]).toFixed(1)}px`,
                  ...(placeAbove
                    ? { bottom: `${pillGap.toFixed(1)}px` }
                    : { top: `${pillGap.toFixed(1)}px` }),
                  maxWidth: `${maxAllowedPillW.toFixed(0)}px`,
                  pointerEvents: "none",
                };
              }

              return (
                <div
                  key={action.id}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    transform: `translate3d(${screen[0].toFixed(1)}px, ${screen[1].toFixed(1)}px, 0)`,
                    pointerEvents: "none",
                    zIndex: isSelected || isHovered ? 8 : 5,
                    opacity: dimmedInGoal ? 0.34 : 1,
                    transition: "opacity 0.18s ease",
                  }}
                >
                  <button
                    type="button"
                    data-orbit-action-mark={action.id}
                    aria-label={`${actionKindLabel(action.kind)}: ${action.ask}`}
                    aria-pressed={isSelected}
                    className={cn(
                      "ob-act-mark",
                      `t-${tone}`,
                      isSelected && "is-selected",
                    )}
                    style={
                      {
                        "--ms": `${size.toFixed(1)}px`,
                        width: `${size.toFixed(1)}px`,
                        height: `${size.toFixed(1)}px`,
                        marginLeft: `${(-size / 2).toFixed(1)}px`,
                        marginTop: `${(-size / 2).toFixed(1)}px`,
                        background: color,
                        color,
                      } as CSSProperties
                    }
                    onMouseEnter={() => setHoveredActionId(action.id)}
                    onMouseLeave={() =>
                      setHoveredActionId((prev) => (prev === action.id ? null : prev))
                    }
                    onClick={() => {
                      if (isSelected) {
                        onOpenAction(action.id);
                        return;
                      }
                      if (
                        level === "goal" &&
                        goal !== null &&
                        action.checkId !== null &&
                        goal.checks.some((c) => c.id === action.checkId)
                      ) {
                        onSelectItem(`check:${action.checkId}`);
                        return;
                      }
                      onSelectItem(itemId);
                      if (level === "project" && effectiveProjectTab !== "actions") {
                        onTabChange("actions");
                      }
                    }}
                  >
                    <ActionKindGlyph kind={action.kind} />
                  </button>

                  {/* Hover / Selected Pill Tag (landscape only, clamped within left canvas bounds) */}
                  {!metrics.turn && (isHovered || isSelected) ? (
                    <span
                      aria-hidden="true"
                      className={cn("ob-tt", isSelected && "is-selected")}
                      style={pillStyle}
                    >
                      <span className="ob-tt-text">{pillText}</span>
                    </span>
                  ) : null}
                </div>
              );
            })}

            {/* Instant Orbit Tooltip when hovering a goal ring on Actions/Threads tab or muted ring */}
            {activeRingTipGoal && ringHoverTip ? (() => {
              const tipRightBound = metrics.turn ? metrics.W - 16 : Math.max(16, sideLeft - 16);
              const tipMaxWidth = Math.max(120, Math.min(u * 30, tipRightBound - 16));
              const estHalfWidth =
                Math.min(
                  tipMaxWidth,
                  Math.max(120, activeRingTipGoal.title.length * u * 0.82 + u * 2.8),
                ) / 2;
              const clampedTipX = Math.max(
                16 + estHalfWidth,
                Math.min(ringHoverTip.x, Math.max(16 + estHalfWidth, tipRightBound - estHalfWidth)),
              );
              return (
                <div
                  aria-hidden="true"
                  className="ob-tip"
                  style={{
                    left: `${clampedTipX.toFixed(1)}px`,
                    top: `${Math.max(54, ringHoverTip.y - 14).toFixed(1)}px`,
                    transform: "translate(-50%, -100%)",
                    maxWidth: `${tipMaxWidth.toFixed(0)}px`,
                  }}
                >
                  <b className="truncate">{activeRingTipGoal.title}</b>
                  <small className="tabular-nums">
                    {activeRingTipGoal.goal.closeMode === "standing"
                      ? "Kept true"
                      : `${activeRingTipGoal.metCount} of ${activeRingTipGoal.totalCount} checks`}
                    {activeRingTipGoal.openActionCount > 0
                      ? ` · ${activeRingTipGoal.openActionCount} waiting`
                      : ""}
                  </small>
                </div>
              );
            })() : null}
          </div>
        </div>
      ) : null}

      {/* Right Column: Project Tabbed List OR Active Goal Checks Panel */}
      <div
        className="flex min-h-0 flex-col"
        style={{
          ...sideColumnStyle,
          ...(hideCanvasForSmallPortraitGoal || metrics.turn
            ? {}
            : { maxWidth: `${Math.round(u * 74)}px` }),
        }}
      >
        {level === "goal" ? (
          goal && echoProjectId ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Goal Back Header */}
              <div className="flex shrink-0 items-center justify-between gap-2 pb-1.5">
                <Button
                  variant="ghost-muted"
                  size="xs"
                  className="-ml-2"
                  onClick={() => onBackToProject(echoProjectId)}
                >
                  <ArrowLeftIcon className="size-3.5" />
                  <span>Goals</span>
                </Button>
              </div>

              {/* Goal Title (click to edit), Crisp Single Metadata Line & Controls */}
              <header className="shrink-0 space-y-2.5 border-b border-border/70 pb-4">
                <div>
                  {editingGoalTitleId === goal.id ? (
                    <Input
                      ref={goalTitleInputRef}
                      size="compact"
                      type="text"
                      value={goalTitleDraft}
                      aria-label="Goal title"
                      disabled={isPending(`goal:title:${goal.id}`)}
                      onChange={(e) => setGoalTitleDraft(e.target.value)}
                      onBlur={() => void handleSaveGoalTitle(goal)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveGoalTitle(goal);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingGoalTitleId(null);
                        }
                      }}
                      className="[&_input]:font-semibold"
                    />
                  ) : (
                    <h2
                      className="font-semibold tracking-[-0.022em] text-balance text-foreground"
                      style={{
                        fontSize: `clamp(1.25rem, ${(u * 2.75).toFixed(1)}px, 1.85rem)`,
                        lineHeight: 1.16,
                      }}
                    >
                      <SharedTooltipTrigger
                        side="bottom"
                        label="Click to rename goal"
                        render={
                          <button
                            type="button"
                            onClick={() => {
                              setGoalTitleDraft(goal.title);
                              setEditingGoalTitleId(goal.id);
                            }}
                            className="w-full cursor-text rounded-md text-left transition-colors hover:bg-[var(--ob-hover)]"
                          />
                        }
                      >
                        {goal.title}
                      </SharedTooltipTrigger>
                    </h2>
                  )}
                </div>

                {/* Single Crisp Metadata Line (checks · due · loop) */}
                <div
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
                  style={{ fontSize: "clamp(0.76rem, calc(var(--u, 10px) * 1.42), 0.9rem)" }}
                >
                  {goal.status === "achieved" ? (
                    <>
                      <span className="font-medium" style={{ color: resolveToneInk("ok") }}>
                        Achieved
                        {goal.goal.achievedAt ? ` ${formatShortDate(goal.goal.achievedAt)}` : ""}
                      </span>
                      <span aria-hidden="true" className="opacity-45">
                        ·
                      </span>
                    </>
                  ) : goal.status === "paused" ? (
                    <>
                      <span className="font-medium text-foreground/80">Paused</span>
                      <span aria-hidden="true" className="opacity-45">
                        ·
                      </span>
                    </>
                  ) : null}

                  <span className="tabular-nums">
                    {goal.goal.closeMode === "standing"
                      ? "Kept true"
                      : `${goal.metCount} of ${goal.totalCount} checks`}
                  </span>

                  {goal.dueAt ? (
                    <>
                      <span aria-hidden="true" className="opacity-45">
                        ·
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 tabular-nums",
                          goal.status !== "achieved" && isPastDue(goal.dueAt)
                            ? "font-medium text-destructive-foreground"
                            : "text-foreground/85",
                        )}
                      >
                        <FlagIcon className="size-3" />
                        <span>
                          {goal.status !== "achieved" && isPastDue(goal.dueAt) ? "Overdue · " : "Due "}
                          {formatShortDate(goal.dueAt)}
                        </span>
                      </span>
                    </>
                  ) : null}

                  <span aria-hidden="true" className="opacity-45">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <RefreshCwIcon className="size-3" />
                    <span>
                      {goal.loopEnabled
                        ? goal.loopSchedule
                          ? `Loop ${formatLoopScheduleLabel(goal.loopSchedule)}`
                          : "Loop on"
                        : "Loop off"}
                    </span>
                  </span>
                </div>

                {/* Goal Action Controls */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {goal.status === "active" && goal.loopEnabled ? (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={isPending(`loop:${goal.id}`)}
                      onClick={() => void handleRunLoopNow(goal)}
                    >
                      {isPending(`loop:${goal.id}`) ? (
                        <Spinner size="sm" />
                      ) : (
                        <PlayIcon className="size-3" />
                      )}
                      <span>Run loop now</span>
                    </Button>
                  ) : null}

                  {goal.status !== "achieved" ? (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      disabled={isPending(`goal:status:${goal.id}`)}
                      onClick={() =>
                        void runGoalMutation(
                          `goal:status:${goal.id}`,
                          goal.status === "paused" ? "Goal resumed" : "Goal paused",
                          () =>
                            mutate(ECHO_RPC_METHODS.goalsUpdate, {
                              goalId: goal.id,
                              status: goal.status === "paused" ? "active" : "paused",
                            }),
                        )
                      }
                    >
                      {goal.status === "paused" ? (
                        <PlayIcon className="size-3" />
                      ) : (
                        <PauseIcon className="size-3" />
                      )}
                      <span>{goal.status === "paused" ? "Resume" : "Pause"}</span>
                    </Button>
                  ) : null}

                  {goal.status === "achieved" ? (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={isPending(`goal:achieve:${goal.id}`)}
                      onClick={() =>
                        void runGoalMutation(
                          `goal:achieve:${goal.id}`,
                          "Goal reopened",
                          () => mutate(ECHO_RPC_METHODS.goalsReopen, { goalId: goal.id }),
                        )
                      }
                    >
                      <RotateCcwIcon className="size-3" />
                      <span>Reopen</span>
                    </Button>
                  ) : goal.goal.closeMode !== "standing" ? (
                    <Button
                      variant={
                        goal.totalCount > 0 && goal.metCount === goal.totalCount
                          ? "default"
                          : "outline"
                      }
                      size="xs"
                      disabled={isPending(`goal:achieve:${goal.id}`)}
                      onClick={() =>
                        void runGoalMutation(
                          `goal:achieve:${goal.id}`,
                          "Goal marked as achieved",
                          () => mutate(ECHO_RPC_METHODS.goalsAchieve, { goalId: goal.id }),
                        )
                      }
                    >
                      <CheckCircle2Icon className="size-3" />
                      <span>Mark achieved</span>
                    </Button>
                  ) : null}
                </div>
              </header>

              {/* Interactive Checks List + Inline "+ Add a check" Input */}
              {goal.checks.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 py-8">
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>No checks yet</EmptyTitle>
                      <EmptyDescription>
                        Add verifiable checks to this goal so Echo can track progress here.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                  <form
                    className="flex w-full max-w-md items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleCreateCheck(goal);
                    }}
                  >
                    <div className="relative flex-1">
                      <PlusIcon
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        size="compact"
                        type="text"
                        value={newCheckText}
                        disabled={isPending(`check:create:${goal.id}`)}
                        placeholder="Add a check…"
                        aria-label="Add a check"
                        className="[&_input]:pl-7.5"
                        onChange={(e) => setNewCheckText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setNewCheckText("");
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    </div>
                    {newCheckText.trim().length > 0 ? (
                      <Button
                        type="submit"
                        size="compact"
                        disabled={isPending(`check:create:${goal.id}`)}
                        className="shrink-0"
                      >
                        {isPending(`check:create:${goal.id}`) ? <Spinner size="sm" /> : "Add"}
                      </Button>
                    ) : null}
                  </form>
                </div>
              ) : (
                <OrbitScrollPane u={u} resetKey={`goal:${goal.id}`}>
                  <div className="space-y-1">
                    {goal.checks.map((check) => {
                      const effectiveMet = resolveEffectiveCheckMet(check, optimisticCheckMet);
                      const checkItemId = `check:${check.id}`;
                      const isSelected =
                        selectedItemId === checkItemId ||
                        (check.actionId !== null && selectedItemId === `action:${check.actionId}`);
                      const isLit =
                        isSelected ||
                        hoveredCheckId === check.id ||
                        (check.actionId !== null && hoveredActionId === check.actionId);
                      const checkPending = isPending(`check:${check.id}`);
                      const linkedAction = check.actionId
                        ? (openActionLookup.get(check.actionId) ?? null)
                        : null;
                      const effectiveTone: OrbitRingTone = effectiveMet ? "ok" : check.tone;
                      const isHumanUnmet = !effectiveMet && !linkedAction && check.check.decider === "human";

                      return (
                        <div
                          key={check.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(checkItemId, node);
                            else rowRefs.current.delete(checkItemId);
                          }}
                          className={cn(
                            "ob-check-row group",
                            isLit && "is-lit",
                            linkedAction && "cursor-pointer",
                          )}
                          style={{
                            padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.3)",
                          }}
                          onMouseEnter={() => {
                            setHoveredCheckId(check.id);
                            if (linkedAction) {
                              setHoveredActionId(linkedAction.id);
                            }
                          }}
                          onMouseLeave={() => {
                            setHoveredCheckId((prev) => (prev === check.id ? null : prev));
                            if (linkedAction) {
                              setHoveredActionId((prev) =>
                                prev === linkedAction.id ? null : prev,
                              );
                            }
                          }}
                          onClick={() => {
                            if (linkedAction) {
                              onOpenAction(linkedAction.id);
                              return;
                            }
                            onSelectItem(checkItemId);
                          }}
                        >
                          <div className="mt-0.5">
                            <CheckToneDot tone={effectiveTone} met={effectiveMet} />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <p
                                  className={cn(
                                    "font-medium",
                                    effectiveMet ? "text-muted-foreground" : "text-foreground",
                                  )}
                                  style={{
                                    fontSize: "clamp(0.88rem, calc(var(--u, 10px) * 1.68), 1.08rem)",
                                    lineHeight: 1.32,
                                  }}
                                >
                                  {check.text}
                                </p>

                                <div
                                  className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-muted-foreground"
                                  style={{
                                    fontSize: "clamp(0.75rem, calc(var(--u, 10px) * 1.35), 0.88rem)",
                                    lineHeight: 1.35,
                                  }}
                                >
                                  {effectiveMet ? (
                                    <>
                                      <span
                                        className="font-medium"
                                        style={{ color: resolveToneInk("ok") }}
                                      >
                                        {formatCheckProofLabel(check)}
                                      </span>
                                      {check.proofText ? (
                                        <>
                                          <span aria-hidden="true" className="opacity-45">
                                            ·
                                          </span>
                                          <span className="truncate">{check.proofText}</span>
                                        </>
                                      ) : null}
                                      {check.check.proofAt ? (
                                        <>
                                          <span aria-hidden="true" className="opacity-45">
                                            ·
                                          </span>
                                          <span className="tabular-nums">
                                            {relativeTime(check.check.proofAt)}
                                          </span>
                                        </>
                                      ) : null}
                                    </>
                                  ) : linkedAction ? (
                                    <>
                                      <span
                                        className="font-medium"
                                        style={{ color: resolveToneInk(linkedAction.tone) }}
                                      >
                                        {actionKindLabel(linkedAction.kind)}
                                      </span>
                                      <span aria-hidden="true" className="opacity-45">
                                        ·
                                      </span>
                                      <span className="truncate text-foreground/85">
                                        {linkedAction.ask}
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <span
                                        style={
                                          effectiveTone === "you"
                                            ? { color: resolveToneInk("you") }
                                            : effectiveTone === "bad"
                                              ? { color: resolveToneInk("bad") }
                                              : effectiveTone === "run"
                                                ? { color: "var(--ob-fg)" }
                                                : undefined
                                        }
                                      >
                                        {activityLabel(check.activity)}
                                      </span>
                                      {check.check.expectedProof ? (
                                        <>
                                          <span aria-hidden="true" className="opacity-45">
                                            ·
                                          </span>
                                          <span className="truncate">
                                            Proof: {check.check.expectedProof}
                                          </span>
                                        </>
                                      ) : null}
                                    </>
                                  )}
                                </div>
                              </div>

                              {/* Subtle borderless Mark as met (human unmet without Action) or hover Undo (met) */}
                              {!linkedAction ? (
                                <Button
                                  variant="ghost-muted"
                                  size="xs"
                                  disabled={checkPending}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleToggleCheckMet(check);
                                  }}
                                  className={cn(
                                    "shrink-0 transition-opacity",
                                    !isHumanUnmet &&
                                      !checkPending &&
                                      "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
                                  )}
                                >
                                  {checkPending ? (
                                    <Spinner size="sm" />
                                  ) : effectiveMet ? (
                                    <RotateCcwIcon className="size-3" />
                                  ) : (
                                    <CheckIcon className="size-3" />
                                  )}
                                  <span>{effectiveMet ? "Undo" : "Mark as met"}</span>
                                </Button>
                              ) : null}
                            </div>

                            {/* Linked Thread chips */}
                            {check.linkedThreadIds.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                {check.linkedThreadIds.map((linked) => (
                                  <Button
                                    key={`${linked.environmentId}:${linked.threadId}`}
                                    variant="ghost-muted"
                                    size="xs-pill"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      onOpenThread(linked.environmentId, linked.threadId);
                                    }}
                                    className="max-w-full"
                                  >
                                    <MessageSquareIcon className="size-3 shrink-0" />
                                    <span className="max-w-[200px] truncate">{linked.title}</span>
                                  </Button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}

                    {/* Inline "+ Add a check" foot input */}
                    <form
                      className="flex items-center gap-2 px-1 pt-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void handleCreateCheck(goal);
                      }}
                    >
                      <div className="relative flex-1">
                        <PlusIcon
                          aria-hidden="true"
                          className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                        />
                        <Input
                          size="compact"
                          type="text"
                          value={newCheckText}
                          disabled={isPending(`check:create:${goal.id}`)}
                          placeholder="Add a check…"
                          aria-label="Add a check"
                          className="[&_input]:pl-7.5"
                          onChange={(e) => setNewCheckText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setNewCheckText("");
                              e.currentTarget.blur();
                            }
                          }}
                        />
                      </div>
                      {newCheckText.trim().length > 0 ? (
                        <Button
                          type="submit"
                          size="compact"
                          disabled={isPending(`check:create:${goal.id}`)}
                          className="shrink-0"
                        >
                          {isPending(`check:create:${goal.id}`) ? <Spinner size="sm" /> : "Add"}
                        </Button>
                      ) : null}
                    </form>
                  </div>
                </OrbitScrollPane>
              )}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Goal not found</EmptyTitle>
                  <EmptyDescription>
                    This goal may have been removed or belongs to another project.
                  </EmptyDescription>
                </EmptyHeader>
                {echoProjectId ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onBackToProject(echoProjectId)}
                  >
                    <ArrowLeftIcon className="size-3.5" />
                    <span>Back to {project.name}</span>
                  </Button>
                ) : null}
              </Empty>
            </div>
          )
        ) : (
          /* Project View Right Column: Headline, Dynamic ARIA Tabs + New Goal, Scrollable #obList + #obBar */
          <div className="flex min-h-0 flex-1 flex-col">
            <header
              className="shrink-0"
              style={{ paddingBottom: `${Math.round(u * 3.2)}px` }}
            >
              <h1
                className="font-semibold tracking-[-0.024em] text-balance text-foreground"
                style={{
                  fontSize: `clamp(1.35rem, ${(u * (metrics.small ? 2.5 : 3)).toFixed(1)}px, 2rem)`,
                  lineHeight: 1.15,
                }}
              >
                {projectHeadline}
              </h1>
            </header>

            {/* Dynamic ARIA Tablist (empty Actions/Threads hidden) + Borderless New Goal CTA */}
            <div className="flex shrink-0 items-end justify-between gap-3 border-b border-border/70">
              {visibleTabs.length >= 2 ? (
                <div
                  className="ob-tabs"
                  role="tablist"
                  aria-label={`${project.name} sections`}
                  style={{ borderBottom: "none" }}
                >
                  {visibleTabs.map((item) => {
                    const isActive = effectiveProjectTab === item.id;
                    return (
                      <button
                        key={item.id}
                        ref={(node) => {
                          tabButtonRefs.current[item.id] = node;
                        }}
                        type="button"
                        role="tab"
                        id={`orbit-tab-${item.id}`}
                        aria-selected={isActive}
                        tabIndex={isActive ? 0 : -1}
                        className={cn("ob-tab", isActive && "on")}
                        onClick={() => onTabChange(item.id)}
                        onKeyDown={(e) => handleTabKeyDown(e, item.id)}
                      >
                        <span>{item.label}</span>
                        <i>{item.count}</i>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex items-center gap-2 pb-2.5">
                  <span
                    id={`orbit-tab-${effectiveProjectTab}`}
                    className="font-semibold tracking-[-0.012em] text-foreground"
                    style={{ fontSize: "calc(var(--u, 10px) * 1.75)" }}
                  >
                    {visibleTabs[0]?.label ?? "Goals"}
                  </span>
                  {(visibleTabs[0]?.count ?? 0) > 0 ? (
                    <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-xs font-semibold text-foreground/80 tabular-nums">
                      {visibleTabs[0]?.count}
                    </span>
                  ) : null}
                </div>
              )}

              {echoProjectId ? (
                <Button
                  variant="ghost-muted"
                  size="xs"
                  className="mb-1.5 shrink-0"
                  onClick={() => setCreateGoalOpen(true)}
                >
                  <PlusIcon className="size-3.5" />
                  <span>New goal</span>
                </Button>
              ) : null}
            </div>

            {/* Scrollable Tab Panel inside #obList + #obBar */}
            <div
              role="tabpanel"
              aria-labelledby={`orbit-tab-${effectiveProjectTab}`}
              className="flex min-h-0 flex-1 flex-col"
            >
              {effectiveProjectTab === "actions" ? (
                project.openActions.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center py-8">
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>Nothing waiting on you</EmptyTitle>
                        <EmptyDescription>
                          All open actions for {project.name} are clear right now.
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                ) : (
                  <OrbitScrollPane u={u} resetKey={`actions:${project.id}`}>
                    <div className="space-y-1">
                      {project.openActions.map((item) => {
                        const tone = item.tone ?? actionKindToTone(item.kind);
                        const color = resolveToneColor(tone);
                        const inkColor = resolveToneInk(tone);
                        const itemId = `action:${item.id}`;
                        const isLit =
                          selectedItemId === itemId || hoveredActionId === item.id;
                        const age = shortAge(item.createdAt);
                        const linkedGoal = item.goalId ? (goalLookup.get(item.goalId) ?? null) : null;

                        return (
                          <button
                            key={item.id}
                            ref={(node) => {
                              if (node) rowRefs.current.set(itemId, node);
                              else rowRefs.current.delete(itemId);
                            }}
                            type="button"
                            className={cn("ob-row", isLit && "is-lit")}
                            style={{
                              padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                            }}
                            onMouseEnter={() => setHoveredActionId(item.id)}
                            onMouseLeave={() =>
                              setHoveredActionId((prev) => (prev === item.id ? null : prev))
                            }
                            onClick={() => onOpenAction(item.id)}
                          >
                            <span
                              aria-hidden="true"
                              className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full"
                              style={{ background: color, color: orbitToneBadgeInk(tone) }}
                            >
                              <ActionKindGlyph kind={item.kind} className="size-3.5 stroke-[2.4]" />
                            </span>
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="ob-row-title block truncate">{item.ask}</span>
                              <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span style={{ color: inkColor }}>{actionKindLabel(item.kind)}</span>
                                {age ? (
                                  <>
                                    <span aria-hidden="true" className="opacity-50">
                                      ·
                                    </span>
                                    <span className="tabular-nums">{age}</span>
                                  </>
                                ) : null}
                                {linkedGoal ? (
                                  <>
                                    <span aria-hidden="true" className="opacity-50">
                                      ·
                                    </span>
                                    <span className="truncate">{linkedGoal.title}</span>
                                  </>
                                ) : null}
                                {item.summary ? (
                                  <>
                                    <span aria-hidden="true" className="opacity-50">
                                      ·
                                    </span>
                                    <span className="truncate">{item.summary}</span>
                                  </>
                                ) : null}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </OrbitScrollPane>
                )
              ) : effectiveProjectTab === "goals" ? (
                project.goals.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center py-8">
                    <Empty>
                      <EmptyHeader>
                        <EmptyTitle>No goals yet</EmptyTitle>
                        <EmptyDescription>
                          Create a goal with checks so Echo can drive work forward and show its ring
                          here.
                        </EmptyDescription>
                      </EmptyHeader>
                      {echoProjectId ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setCreateGoalOpen(true)}
                        >
                          <PlusIcon className="size-3.5" />
                          <span>New goal</span>
                        </Button>
                      ) : null}
                    </Empty>
                  </div>
                ) : (
                  <OrbitScrollPane
                    u={u}
                    resetKey={`goals:${project.id}`}
                    onScrollTopChange={handleGoalsListScroll}
                  >
                    <div className="space-y-4">
                      {/* Open / Paused Goals */}
                      {openGoals.length > 0 ? (
                        <div className="space-y-1">
                          {openGoals.map((g) => {
                            const itemId = `goal:${g.id}`;
                            const isLit = hoveredGoalId === g.id || selectedItemId === itemId;
                            const nextCheck =
                              g.checks.find((c) => !c.met && c.tone === "you") ??
                              g.checks.find((c) => !c.met && c.tone === "run") ??
                              g.checks.find((c) => !c.met && c.tone === "bad") ??
                              null;
                            const pastDue = isPastDue(g.dueAt);

                            return (
                              <button
                                key={g.id}
                                ref={(node) => {
                                  if (node) rowRefs.current.set(itemId, node);
                                  else rowRefs.current.delete(itemId);
                                }}
                                type="button"
                                className={cn("ob-row", isLit && "is-lit")}
                                style={{
                                  padding: "calc(var(--u, 10px) * 1.05) calc(var(--u, 10px) * 1.4)",
                                }}
                                onMouseEnter={() => setHoveredGoalId(g.id)}
                                onMouseLeave={() =>
                                  setHoveredGoalId((prev) => (prev === g.id ? null : prev))
                                }
                                onClick={() => {
                                  if (echoProjectId) {
                                    onOpenGoal(echoProjectId, g.id);
                                  }
                                }}
                              >
                                <MiniGoalRing goal={g} />
                                <span className="min-w-0 flex-1 space-y-0.5">
                                  <span className="ob-row-title block truncate">{g.title}</span>
                                  <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span className="tabular-nums">
                                      {g.goal.closeMode === "standing"
                                        ? "Kept true"
                                        : `${g.metCount} of ${g.totalCount}`}
                                    </span>
                                    {g.status === "paused" ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span>Paused</span>
                                      </>
                                    ) : null}
                                    {g.dueAt ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span
                                          className={cn(
                                            "tabular-nums",
                                            pastDue && "font-medium text-destructive-foreground",
                                          )}
                                        >
                                          {pastDue ? "Overdue · " : "Due "}
                                          {formatShortDate(g.dueAt)}
                                        </span>
                                      </>
                                    ) : null}
                                    {g.openActionCount > 0 ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span style={{ color: resolveToneInk("you") }}>
                                          {g.openActionCount}{" "}
                                          {g.openActionCount === 1 ? "waits" : "wait"} on you
                                        </span>
                                      </>
                                    ) : null}
                                    {g.hasWorking ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span style={{ color: "var(--ob-fg)" }}>Under way</span>
                                      </>
                                    ) : null}
                                    {g.hasFailed ? (
                                      <>
                                        <span aria-hidden="true" className="opacity-50">
                                          ·
                                        </span>
                                        <span style={{ color: resolveToneInk("bad") }}>
                                          Stopped
                                        </span>
                                      </>
                                    ) : null}
                                  </span>
                                  {nextCheck ? (
                                    <span className="ob-row-sub flex items-center gap-2 pt-0.5">
                                      <span
                                        aria-hidden="true"
                                        className="size-1.5 shrink-0 rounded-full"
                                        style={{
                                          background:
                                            nextCheck.tone === "run"
                                              ? "var(--ob-fg)"
                                              : resolveToneColor(nextCheck.tone),
                                        }}
                                      />
                                      <span className="truncate">{nextCheck.text}</span>
                                    </span>
                                  ) : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {/* Achieved Goals */}
                      {achievedGoals.length > 0 ? (
                        <div className="space-y-1">
                          <h3 className="flex items-center gap-2 px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                            <span>Achieved</span>
                            <Badge variant="secondary" size="sm" className="tabular-nums">
                              {achievedGoals.length}
                            </Badge>
                          </h3>
                          {achievedGoals.map((g) => {
                            const itemId = `goal:${g.id}`;
                            const isLit = hoveredGoalId === g.id || selectedItemId === itemId;
                            return (
                              <button
                                key={g.id}
                                ref={(node) => {
                                  if (node) rowRefs.current.set(itemId, node);
                                  else rowRefs.current.delete(itemId);
                                }}
                                type="button"
                                className={cn("ob-row", isLit && "is-lit")}
                                style={{
                                  padding: "calc(var(--u, 10px) * 0.9) calc(var(--u, 10px) * 1.4)",
                                }}
                                onMouseEnter={() => setHoveredGoalId(g.id)}
                                onMouseLeave={() =>
                                  setHoveredGoalId((prev) => (prev === g.id ? null : prev))
                                }
                                onClick={() => {
                                  if (echoProjectId) {
                                    onOpenGoal(echoProjectId, g.id);
                                  }
                                }}
                              >
                                <MiniGoalRing goal={g} />
                                <span className="min-w-0 flex-1 space-y-0.5">
                                  <span className="ob-row-title block truncate text-muted-foreground">
                                    {g.title}
                                  </span>
                                  <span className="ob-row-sub block tabular-nums">
                                    {g.metCount} of {g.totalCount}
                                    {g.goal.achievedAt
                                      ? ` · Achieved ${formatShortDate(g.goal.achievedAt)}`
                                      : ""}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {/* Compact "At work" summary matching mockup obGoalList */}
                      {workingThreads.length > 0 ? (
                        <div className="space-y-1 pt-1">
                          <h3 className="px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                            At work
                          </h3>
                          {workingThreads.slice(0, 3).map((thread) => (
                            <button
                              key={thread.key}
                              type="button"
                              className="ob-row"
                              style={{
                                padding: "6px calc(var(--u, 10px) * 1.4)",
                              }}
                              onMouseEnter={() => setHoveredThreadKey(thread.key)}
                              onMouseLeave={() =>
                                setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                              }
                              onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                            >
                              <span
                                aria-hidden="true"
                                className="mt-1.5 size-2 shrink-0 rounded-full"
                                style={{ background: "var(--ob-fg)" }}
                              />
                              <span className="truncate text-sm text-muted-foreground">
                                {thread.title}
                              </span>
                            </button>
                          ))}
                          {workingThreads.length > 3 ? (
                            <Button
                              variant="ghost-muted"
                              size="xs"
                              className="ml-1"
                              onClick={() => onTabChange("threads")}
                            >
                              {workingThreads.length - 3} more working
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </OrbitScrollPane>
                )
              ) : sortedThreads.length === 0 ? (
                <div className="flex flex-1 items-center justify-center py-8">
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>No threads yet</EmptyTitle>
                      <EmptyDescription>
                        Work threads in {project.name} will appear here as soon as activity begins.
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <OrbitScrollPane u={u} resetKey={`threads:${project.id}`}>
                  <div className="space-y-1">
                    {sortedThreads.map((thread) => {
                      const itemId = `thread:${thread.key}`;
                      const isLit =
                        selectedItemId === itemId || hoveredThreadKey === thread.key;
                      const age = shortAge(thread.updatedAt);

                      return (
                        <button
                          key={thread.key}
                          ref={(node) => {
                            if (node) rowRefs.current.set(itemId, node);
                            else rowRefs.current.delete(itemId);
                          }}
                          type="button"
                          className={cn("ob-row", isLit && "is-lit")}
                          style={{
                            padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                          }}
                          onMouseEnter={() => setHoveredThreadKey(thread.key)}
                          onMouseLeave={() =>
                            setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                          }
                          onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                        >
                          <span
                            aria-hidden="true"
                            className="mt-1.5 inline-flex size-4 shrink-0 items-center justify-center"
                          >
                            <span
                              className="size-2.5 rounded-full"
                              style={{ background: threadDotFill(thread) }}
                            />
                          </span>
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="ob-row-title block truncate">{thread.title}</span>
                            <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span
                                style={
                                  thread.actionId || thread.status === "waiting"
                                    ? { color: resolveToneInk("you") }
                                    : thread.status === "failed"
                                      ? { color: resolveToneInk("bad") }
                                      : undefined
                                }
                              >
                                {describeThreadStatus(thread)}
                              </span>
                              {thread.repoTitle ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span className="truncate">{thread.repoTitle}</span>
                                </>
                              ) : null}
                              {thread.branch ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <code className="truncate font-mono text-[0.9em]">
                                    {thread.branch}
                                  </code>
                                </>
                              ) : null}
                              {age ? (
                                <>
                                  <span aria-hidden="true" className="opacity-50">
                                    ·
                                  </span>
                                  <span className="tabular-nums">{age}</span>
                                </>
                              ) : null}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </OrbitScrollPane>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Real Echo CreateGoalDialog */}
      {echoProjectId ? (
        <CreateGoalDialog
          echoProjectId={echoProjectId}
          open={createGoalOpen}
          onOpenChange={setCreateGoalOpen}
          onCreated={(created) => {
            onOpenGoal(echoProjectId, created.id);
          }}
        />
      ) : null}
    </section>
  );
}
