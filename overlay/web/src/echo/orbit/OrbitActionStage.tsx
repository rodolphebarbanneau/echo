import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionKind,
  type EchoProjectId,
  type EnvironmentId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useEcho } from "../EchoProvider";
import {
  actionKindLabel,
  buildSnoozePresets,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getNextActionAfterRemoval,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "../actions/ActionView.logic";
import { EvidenceBlocks } from "../actions/EvidenceBlocks";
import { StepWizard } from "../actions/StepWizard";
import { ProjectMonogram, shortAge } from "../components/EchoBrand";
import { isEditableOrModalActive } from "../echoKeys";
import {
  Badge,
  Checkbox,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Spinner,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import { ORBIT_TONE_COLORS, ORBIT_TONE_INK_VARS, SEG_RANK, actionKindToTone } from "./orbitColors";
import { buildRingSegmentArcs, computeActionCornerGeometry } from "./orbitEngine";
import {
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitActionTone,
  type OrbitGoalModel,
  type OrbitMetrics,
  type OrbitProjectNodeId,
  type OrbitRingTone,
  type OrbitWorldModel,
} from "./orbitTypes";

export interface OrbitActionStageProps {
  readonly action: Action | null;
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly onAdvanceAction: (nextActionId: ActionId | null) => void;
  readonly onOpenProject: (projectId: OrbitProjectNodeId) => void;
  readonly onOpenGoal: (projectId: EchoProjectId, goalId: GoalId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onOpenInDashboard: (actionId: ActionId) => void;
  readonly onExplainAction: (action: Action) => void;
  readonly onAskAboutAction: (action: Action) => void;
}

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"]';

function resolveToneColor(tone: OrbitRingTone | OrbitActionTone): string {
  return ORBIT_TONE_COLORS[tone];
}

function resolveToneInk(tone: OrbitRingTone | OrbitActionTone): string {
  return ORBIT_TONE_INK_VARS[tone];
}

function ActionKindGlyph({
  kind,
  className = "size-3.5 shrink-0",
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

function spineCheckStateLabel(tone: OrbitRingTone, met: boolean): string {
  if (met || tone === "ok") return "Done";
  switch (tone) {
    case "run":
      return "Working";
    case "you":
      return "Waits on you";
    case "bad":
      return "Stopped";
    case "wait":
      return "Not yet";
  }
}

/**
 * Full Action Stage inside Orbit (`/echo/orbit/actions/$actionId`).
 * Reuses Echo's real `<EvidenceBlocks />`, `<StepWizard />`, and live RPC mutations,
 * wrapped in Orbit's corner project ring, vertical check spine, and 2-column `#obStage` layout.
 */
export function OrbitActionStage(props: OrbitActionStageProps) {
  return (
    <OrbitActionStageContent
      key={props.action?.id ?? "__empty__"}
      action={props.action}
      world={props.world}
      metrics={props.metrics}
      onAdvanceAction={props.onAdvanceAction}
      onOpenProject={props.onOpenProject}
      onOpenGoal={props.onOpenGoal}
      onOpenThread={props.onOpenThread}
      onOpenInDashboard={props.onOpenInDashboard}
      onExplainAction={props.onExplainAction}
      onAskAboutAction={props.onAskAboutAction}
    />
  );
}

function OrbitActionStageContent({
  action,
  world,
  metrics,
  onAdvanceAction,
  onOpenProject,
  onOpenGoal,
  onOpenThread,
  onOpenInDashboard,
  onExplainAction,
  onAskAboutAction,
}: OrbitActionStageProps) {
  const { state, mutate } = useEcho();
  const t3Threads = useT3ThreadShells();

  const recommendedOptionId = action ? resolveRecommendedOptionId(action) : null;
  const initialHighlightIdx = action
    ? Math.max(
        0,
        recommendedOptionId
          ? action.options.findIndex((o) => o.id === recommendedOptionId)
          : 0,
      )
    : 0;

  const [highlightedIdx, setHighlightedIdx] = useState<number>(initialHighlightIdx);
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [saveSuggestedRule, setSaveSuggestedRule] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeOpenedAtMs, setSnoozeOpenedAtMs] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState(false);

  const pickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snoozeTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    return () => {
      if (pickTimerRef.current !== null) {
        clearTimeout(pickTimerRef.current);
        pickTimerRef.current = null;
      }
    };
  }, []);

  // Resolve project, goal, check, thread, and environment context
  const projectNodeId: OrbitProjectNodeId = action?.echoProjectId ?? ORBIT_LOOSE_PROJECT_ID;
  const project = action ? (world.projectsById.get(projectNodeId) ?? null) : null;

  const linkedCheck = action?.checkId ? (state.checks.get(action.checkId) ?? null) : null;
  const orbitGoal: OrbitGoalModel | null = (() => {
    if (!action || !project) return null;
    if (linkedCheck) {
      const byGoalId = project.goals.find((g) => g.id === linkedCheck.goalId);
      if (byGoalId) return byGoalId;
    }
    if (action.checkId) {
      const byCheck = project.goals.find((g) =>
        g.checks.some((c) => c.id === action.checkId),
      );
      if (byCheck) return byCheck;
    }
    return null;
  })();

  const threadShell =
    action?.environmentId && action.threadId
      ? (t3Threads.find(
          (t) => t.environmentId === action.environmentId && t.id === action.threadId,
        ) ?? null)
      : null;
  const threadTitle =
    threadShell?.title.trim() || (action?.threadId ? `Thread ${action.threadId.slice(0, 8)}` : null);

  const environment = action?.environmentId
    ? (state.environments.get(action.environmentId) ?? null)
    : null;

  const allOpenActions = world.openActions.map((item) => item.action);
  const isOpenAction = action !== null && action.status === "open";
  const hasSteps = action !== null && action.steps.length > 0;
  const hasOptions = action !== null && action.options.length > 0;
  const canPickDirectOptions = isOpenAction && !hasSteps && hasOptions;
  const canOpenThread = Boolean(action?.environmentId && action?.threadId);

  const suggestedRuleText = action?.recommendation?.suggestedRule?.trim() ?? "";
  const canCreateSuggestedRule =
    Boolean(suggestedRuleText) && action !== null && action.echoProjectId !== null;

  const advanceToNext = (currentAction: Action) => {
    const nextId = getNextActionAfterRemoval(allOpenActions, currentAction.id);
    onAdvanceAction(nextId);
  };

  const resolveAction = async (
    targetAction: Action,
    payload: {
      readonly optionId?: string;
      readonly answers?: Record<string, string>;
      readonly note?: string;
    },
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: targetAction.id,
        resolution: payload,
        ...(saveSuggestedRule && suggestedRuleText && targetAction.echoProjectId !== null
          ? { saveRuleText: suggestedRuleText }
          : {}),
      });

      setSaveSuggestedRule(false);
      setPickingOptionId(null);

      const toastId = toastManager.add({
        title: "Action resolved",
        description: targetAction.ask,
        type: "success",
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
              actionId: targetAction.id,
              sendUndoToThread: Boolean(targetAction.undo?.instruction),
            })
              .then(() => {
                onAdvanceAction(targetAction.id);
                toastManager.add({ title: "Action reopened", description: targetAction.ask });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't undo action",
                  description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                  type: "error",
                });
              });
          },
        },
      });

      advanceToNext(targetAction);
    } catch (err) {
      setPickingOptionId(null);
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const pickOptionWithBeat = (targetAction: Action, optionId: string) => {
    if (busy || pickingOptionId !== null) return;
    if (pickTimerRef.current !== null) {
      clearTimeout(pickTimerRef.current);
    }
    setPickingOptionId(optionId);
    pickTimerRef.current = setTimeout(() => {
      pickTimerRef.current = null;
      void resolveAction(targetAction, { optionId });
    }, 150);
  };

  const snoozeAction = async (targetAction: Action, preset: SnoozePreset) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: targetAction.id,
        snoozedUntil: preset.snoozedUntil,
      });

      const toastId = toastManager.add({
        title: "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsWake, {
              actionId: targetAction.id,
            })
              .then(() => {
                onAdvanceAction(targetAction.id);
                toastManager.add({
                  title: "Action back in inbox",
                  description: targetAction.ask,
                });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't wake action",
                  description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                  type: "error",
                });
              });
          },
        },
      });

      advanceToNext(targetAction);
    } catch (err) {
      toastManager.add({
        title: "Couldn't snooze action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const wakeAction = async (targetAction: Action) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: targetAction.id });
      toastManager.add({
        title: "Action back in inbox",
        description: targetAction.ask,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't wake action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const reopenAction = async (targetAction: Action) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
        actionId: targetAction.id,
        sendUndoToThread: false,
      });
      toastManager.add({
        title: "Action reopened",
        description: targetAction.ask,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't reopen action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSnoozeOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setSnoozeOpenedAtMs(Date.now());
      snoozeTriggerRef.current?.scrollIntoView({ block: "nearest" });
    }
    setSnoozeOpen(nextOpen);
  };

  // Capture Escape while Snooze popover is open so it closes the popover without exiting Action Stage
  useEffect(() => {
    if (!snoozeOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSnoozeOpen(false);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [snoozeOpen]);

  // Ref-backed latest keyboard state for a single stable window listener
  const keyStateRef = useRef({
    action,
    isOpenAction,
    canPickDirectOptions,
    canOpenThread,
    snoozeOpen,
    highlightedIdx,
    recommendedOptionId,
    pickOptionWithBeat,
    onExplainAction,
    onAskAboutAction,
    onOpenThread,
    handleSnoozeOpenChange,
  });
  keyStateRef.current = {
    action,
    isOpenAction,
    canPickDirectOptions,
    canOpenThread,
    snoozeOpen,
    highlightedIdx,
    recommendedOptionId,
    pickOptionWithBeat,
    onExplainAction,
    onAskAboutAction,
    onOpenThread,
    handleSnoozeOpenChange,
  };

  // Scoped Action Stage keyboard shortcuts: 1-9, ArrowUp/Down, Enter, X, S, A, O
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const cur = keyStateRef.current;
      const currentAction = cur.action;
      if (!currentAction) return;

      const key = event.key;

      if (cur.snoozeOpen) {
        if (key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          cur.handleSnoozeOpenChange(false);
        } else if (key === "s" || key === "S" || key === "e" || key === "E") {
          event.preventDefault();
          cur.handleSnoozeOpenChange(false);
        }
        return;
      }

      if (isEditableOrModalActive(event.target)) return;

      // 1-9: pick option i directly
      if (key.length === 1 && key >= "1" && key <= "9") {
        if (!cur.canPickDirectOptions) return;
        const idx = Number.parseInt(key, 10) - 1;
        const opt = currentAction.options[idx];
        if (!opt) return;
        event.preventDefault();
        setHighlightedIdx(idx);
        cur.pickOptionWithBeat(currentAction, opt.id);
        return;
      }

      // ArrowDown / ArrowUp: navigate options list
      if (key === "ArrowDown" || key === "ArrowUp") {
        if (!cur.canPickDirectOptions || currentAction.options.length < 2) return;
        event.preventDefault();
        const delta = key === "ArrowDown" ? 1 : -1;
        setHighlightedIdx(
          (prev) => (prev + delta + currentAction.options.length) % currentAction.options.length,
        );
        return;
      }

      // Enter: confirm highlighted / recommended / first option
      if (key === "Enter") {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_ENTER_SELECTOR)) {
          return;
        }
        if (!cur.canPickDirectOptions) return;
        const chosen =
          currentAction.options[cur.highlightedIdx] ??
          (cur.recommendedOptionId
            ? currentAction.options.find((o) => o.id === cur.recommendedOptionId)
            : null) ??
          currentAction.options[0];
        if (!chosen) return;
        event.preventDefault();
        cur.pickOptionWithBeat(currentAction, chosen.id);
        return;
      }

      // X: explain action
      if (key === "x" || key === "X") {
        if (!cur.isOpenAction) return;
        event.preventDefault();
        cur.onExplainAction(currentAction);
        return;
      }

      // S or E: toggle snooze popover
      if (key === "s" || key === "S" || key === "e" || key === "E") {
        if (!cur.isOpenAction) return;
        event.preventDefault();
        cur.handleSnoozeOpenChange(!cur.snoozeOpen);
        return;
      }

      // A: focus ask/reply in Orbit composer
      if (key === "a" || key === "A") {
        if (!cur.isOpenAction) return;
        event.preventDefault();
        cur.onAskAboutAction(currentAction);
        return;
      }

      // O: open thread
      if (key === "o" || key === "O") {
        if (!cur.canOpenThread || !currentAction.environmentId || !currentAction.threadId) return;
        event.preventDefault();
        cur.onOpenThread(currentAction.environmentId, currentAction.threadId);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Empty / Not Found state
  if (!action) {
    const nextOpen = world.openActions[0] ?? null;
    return (
      <section
        data-orbit-action-stage=""
        className="ob-stage-wrap flex items-center justify-center p-6"
      >
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{nextOpen ? "Action not found" : "All clear"}</EmptyTitle>
              <EmptyDescription>
                {nextOpen
                  ? "This Action may have expired or already been resolved."
                  : "No open Actions need your call right now."}
              </EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {nextOpen ? (
                <button
                  type="button"
                  onClick={() => onAdvanceAction(nextOpen.id)}
                  className="ob-btn-primary"
                >
                  <span>Next open Action</span>
                  <ArrowRightIcon className="size-3.5" />
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onAdvanceAction(null)}
                className="ob-btn"
              >
                <span>Return to Overview</span>
              </button>
            </div>
          </Empty>
        </div>
      </section>
    );
  }

  const u = metrics.u;
  const actionTone = actionKindToTone(action.kind);
  const actionToneColor = resolveToneColor(actionTone);
  const actionToneInk = resolveToneInk(actionTone);
  const corner = computeActionCornerGeometry(metrics, orbitGoal, action.checkId);
  const showCornerAndSpine = !metrics.turn && metrics.W >= 1080 && corner.showCorner;
  const snoozePresets = buildSnoozePresets(new Date(snoozeOpenedAtMs), {
    dueAt: orbitGoal?.dueAt ?? null,
  });
  const resolvedAnswers = formatResolvedAnswers(action);
  const nextAvailableOpen = world.openActions.find((item) => item.id !== action.id) ?? null;

  const recommendedOption = recommendedOptionId
    ? (action.options.find((o) => o.id === recommendedOptionId) ?? null)
    : null;
  const showStandaloneRationale =
    Boolean(action.recommendation?.rationale) && !(canPickDirectOptions && recommendedOption !== null);

  const cornerArcs =
    showCornerAndSpine && orbitGoal
      ? buildRingSegmentArcs(
          corner.center[0],
          corner.center[1],
          corner.ringRadius,
          orbitGoal.segments,
          corner.rotationDeg,
          corner.ringWidth,
        )
      : [];
  const hasMatchingCornerArc =
    action.checkId !== null && cornerArcs.some((arc) => arc.checkIds.includes(action.checkId!));
  const sortedSpineChecks = orbitGoal
    ? [...orbitGoal.checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone])
    : [];

  // Position of action focus badge just outside the corner ring at -45 deg
  const badgeDist = orbitGoal
    ? corner.ringRadius + corner.ringWidth / 2 + u * 4.1
    : corner.discSize / 2 + u * 5.2;
  const badgeX = corner.center[0] + badgeDist * Math.SQRT1_2;
  const badgeY = corner.center[1] - badgeDist * Math.SQRT1_2;
  const badgeSize = u * 5.2;
  const cornerGoalHitDiameter = (corner.ringRadius + corner.ringWidth / 2 + 8) * 2;

  return (
    <section
      data-orbit-action-stage=""
      data-action-id={action.id}
      className="ob-stage-wrap"
    >
      {/* Corner Project Disc & Rotated Goal Ring (wide landscape only, hidden when metrics.turn or W < 1080) */}
      {showCornerAndSpine ? (
        <>
          <svg className="ob-corner-svg" aria-hidden="true">
            {orbitGoal ? (
              <g className={cn("ob-dial-group", hasMatchingCornerArc && "is-tied")}>
                {cornerArcs.map((arc, idx) => {
                  const isActiveArc =
                    action.checkId !== null && arc.checkIds.includes(action.checkId);
                  const key = `${orbitGoal.id}:corner:${idx}:${arc.tone}`;
                  const segClass = cn(
                    "ob-dial-seg",
                    `sg-${arc.tone}`,
                    isActiveArc && "is-lit",
                  );
                  if (arc.isFullCircle) {
                    return (
                      <circle
                        key={key}
                        cx={corner.center[0]}
                        cy={corner.center[1]}
                        r={corner.ringRadius}
                        fill="none"
                        strokeWidth={corner.ringWidth}
                        className={segClass}
                      />
                    );
                  }
                  return (
                    <path
                      key={key}
                      d={arc.d}
                      fill="none"
                      strokeWidth={corner.ringWidth}
                      strokeLinecap="round"
                      className={segClass}
                    />
                  );
                })}
              </g>
            ) : null}
          </svg>

          {/* Accessible Corner Goal Ring Hit Target (positioned behind Project Disc button) */}
          {orbitGoal ? (
            <button
              type="button"
              aria-label={`Open goal: ${orbitGoal.title}`}
              title={orbitGoal.title}
              onClick={() => onOpenGoal(orbitGoal.echoProjectId, orbitGoal.id)}
              style={{
                position: "absolute",
                left: `${(corner.center[0] - cornerGoalHitDiameter / 2).toFixed(1)}px`,
                top: `${(corner.center[1] - cornerGoalHitDiameter / 2).toFixed(1)}px`,
                width: `${cornerGoalHitDiameter.toFixed(1)}px`,
                height: `${cornerGoalHitDiameter.toFixed(1)}px`,
                borderRadius: "50%",
                background: "transparent",
                border: 0,
                padding: 0,
                cursor: "pointer",
                zIndex: 4,
              }}
            />
          ) : null}

          {/* Bottom-left Project Corner Disc */}
          {project ? (
            <button
              type="button"
              aria-label={`Open ${project.name}`}
              onClick={() => onOpenProject(project.id)}
              className={cn("ob-disc", project.isLoose && "is-loose")}
              style={
                {
                  position: "absolute",
                  left: `${(corner.center[0] - corner.discSize / 2).toFixed(1)}px`,
                  top: `${(corner.center[1] - corner.discSize / 2).toFixed(1)}px`,
                  width: `${corner.discSize.toFixed(1)}px`,
                  height: `${corner.discSize.toFixed(1)}px`,
                  zIndex: 5,
                  "--c": project.vividColor,
                  "--tint": "20%",
                } as CSSProperties
              }
            >
              <span
                style={{
                  position: "absolute",
                  left: `calc(50% + ${(u * 3).toFixed(1)}px)`,
                  bottom: `calc(50% + ${(u * 3).toFixed(1)}px)`,
                  fontSize: `${(u * 3.4).toFixed(1)}px`,
                  lineHeight: 0.78,
                  fontWeight: 700,
                }}
              >
                {project.initials}
              </span>
            </button>
          ) : null}

          {/* Action Focus Badge at -45 deg outside the corner ring */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute flex items-center justify-center rounded-full"
            style={{
              left: `${(badgeX - badgeSize / 2).toFixed(1)}px`,
              top: `${(badgeY - badgeSize / 2).toFixed(1)}px`,
              width: `${badgeSize.toFixed(1)}px`,
              height: `${badgeSize.toFixed(1)}px`,
              background: actionToneColor,
              color: "#0b0b0b",
              boxShadow: `0 0 0 ${(u * 0.35).toFixed(1)}px var(--ob-bg, var(--background))`,
              zIndex: 5,
            }}
          >
            <ActionKindGlyph kind={action.kind} className="size-[54%] stroke-[2.4]" />
          </div>

          {/* Top-left Vertical Check Spine (or Project Card when unattached to a Goal) */}
          <aside className="ob-spine" aria-label={orbitGoal ? "Goal checks" : "Project context"}>
            {orbitGoal ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenGoal(orbitGoal.echoProjectId, orbitGoal.id)}
                  className="ob-btn-ghost"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    justifyContent: "flex-start",
                    gap: "4px",
                    width: "calc(100% + 20px)",
                    padding: "8px 10px",
                    margin: "-8px -10px",
                    borderRadius: "12px",
                    textAlign: "left",
                  }}
                >
                  <span className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground uppercase">
                    Goal
                  </span>
                  <span
                    className="font-semibold tracking-[-0.014em] text-balance text-foreground"
                    style={{ fontSize: `calc(var(--u, 10px) * 2.05)`, lineHeight: 1.2 }}
                  >
                    {orbitGoal.title}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {orbitGoal.metCount} of {orbitGoal.totalCount} checks
                  </span>
                </button>

                <ul>
                  {sortedSpineChecks.map((chk, idx) => {
                    const isNow = action.checkId !== null && chk.id === action.checkId;
                    const prevMet = idx > 0 && Boolean(sortedSpineChecks[idx - 1]?.met);
                    const nextMet =
                      idx < sortedSpineChecks.length - 1 &&
                      Boolean(sortedSpineChecks[idx + 1]?.met);
                    const barStyle: CSSProperties = {
                      ...(isNow ? { background: actionToneColor } : {}),
                      ...(chk.met && prevMet
                        ? { top: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 }
                        : {}),
                      ...(chk.met && nextMet
                        ? { bottom: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                        : {}),
                    };
                    const targetActionId =
                      chk.actionId && chk.actionId !== action.id ? chk.actionId : null;

                    return (
                      <li key={chk.id} className={cn(`s-${chk.tone}`, isNow && "now")}>
                        <i style={barStyle} />
                        <button
                          type="button"
                          onClick={() => {
                            if (targetActionId) {
                              onAdvanceAction(targetActionId);
                            } else {
                              onOpenGoal(orbitGoal.echoProjectId, orbitGoal.id);
                            }
                          }}
                          className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1 -mx-2 -my-1 text-left transition-colors hover:bg-[var(--ob-hover)]"
                        >
                          <span
                            className={cn(
                              "line-clamp-2",
                              isNow
                                ? "font-semibold text-foreground"
                                : chk.met
                                  ? "text-muted-foreground"
                                  : "text-foreground/85",
                            )}
                          >
                            {chk.text}
                          </span>
                          <small
                            className="text-[11px]"
                            style={
                              isNow
                                ? {
                                    color: actionToneInk,
                                    fontWeight: 600,
                                    letterSpacing: "0.14em",
                                    textTransform: "uppercase",
                                  }
                                : chk.tone === "you"
                                  ? { color: resolveToneInk("you") }
                                  : chk.tone === "bad"
                                    ? { color: resolveToneInk("bad") }
                                    : undefined
                            }
                          >
                            {isNow
                              ? actionKindLabel(action.kind)
                              : spineCheckStateLabel(chk.tone, chk.met)}
                          </small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : project ? (
              <button
                type="button"
                onClick={() => onOpenProject(project.id)}
                className="ob-btn-ghost"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "flex-start",
                  gap: "4px",
                  width: "calc(100% + 20px)",
                  padding: "8px 10px",
                  margin: "-8px -10px",
                  borderRadius: "12px",
                  textAlign: "left",
                }}
              >
                <span className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground uppercase">
                  Project
                </span>
                <span
                  className="font-semibold tracking-[-0.014em] text-balance text-foreground"
                  style={{ fontSize: `calc(var(--u, 10px) * 2.05)`, lineHeight: 1.2 }}
                >
                  {project.name}
                </span>
                <span className="text-xs text-muted-foreground">{project.statusLine}</span>
              </button>
            ) : null}
          </aside>
        </>
      ) : null}

      {/* 2-Column #obStage */}
      <div
        id="obStage"
        className="ob-stage"
        style={
          !metrics.turn && !showCornerAndSpine
            ? { left: "0", paddingLeft: `calc(var(--u, 10px) * 6)` }
            : undefined
        }
      >
        {/* Left Scrollable Column: Meta Strip, Ask Title, Summary, Real EvidenceBlocks */}
        <div className="ob-stage-left">
          <div className="mx-auto w-full max-w-[780px] space-y-5">
            <header className="ob-stage-hd space-y-3">
              {/* Kind Pill + Project / Goal / Thread Meta Strip */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
                <span
                  className="inline-flex items-center gap-1.5 rounded-full font-semibold tracking-[0.1em] uppercase"
                  style={{
                    padding: "3px 10px",
                    fontSize: "11px",
                    color: actionToneInk,
                    border: `1px solid color-mix(in srgb, ${actionToneInk} 38%, transparent)`,
                    background: `color-mix(in srgb, ${actionToneColor} 12%, transparent)`,
                  }}
                >
                  <ActionKindGlyph kind={action.kind} className="size-3" />
                  <span>{actionKindLabel(action.kind)}</span>
                </span>

                {action.status !== "open" ? (
                  <Badge
                    variant={
                      action.status === "resolved"
                        ? "success"
                        : action.status === "snoozed"
                          ? "secondary"
                          : "outline"
                    }
                    size="sm"
                  >
                    {action.status === "resolved"
                      ? action.resolvedBy === "echo"
                        ? "Handled for you"
                        : "Resolved"
                      : action.status === "snoozed"
                        ? "Snoozed"
                        : action.status === "dismissed"
                          ? "Dismissed"
                          : "Expired"}
                  </Badge>
                ) : null}

                {project ? (
                  <button
                    type="button"
                    onClick={() => onOpenProject(project.id)}
                    className="inline-flex items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    <ProjectMonogram name={project.name} color={project.color} size="xs" />
                    <span className="max-w-[160px] truncate font-medium">{project.name}</span>
                  </button>
                ) : null}

                {orbitGoal ? (
                  <button
                    type="button"
                    onClick={() => onOpenGoal(orbitGoal.echoProjectId, orbitGoal.id)}
                    className="inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    <TargetIcon className="size-3 shrink-0" />
                    <span className="max-w-[180px] truncate">{orbitGoal.title}</span>
                  </button>
                ) : null}

                {canOpenThread && threadTitle && action.environmentId && action.threadId ? (
                  <button
                    type="button"
                    onClick={() => onOpenThread(action.environmentId!, action.threadId!)}
                    className="inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    <MessageSquareIcon className="size-3 shrink-0" />
                    <span className="max-w-[180px] truncate">{threadTitle}</span>
                  </button>
                ) : null}

                {environment ? (
                  <span className="inline-flex items-center gap-1">
                    <ServerIcon className="size-3 shrink-0" />
                    <span>{environment.name}</span>
                  </span>
                ) : null}

                <span className="inline-flex items-center gap-1 tabular-nums">
                  <ClockIcon className="size-3 shrink-0" />
                  <span>{shortAge(action.createdAt) || "now"}</span>
                </span>
              </div>

              {/* Bold Ask Title */}
              <h1 className="font-semibold text-balance text-foreground">{action.ask}</h1>

              {/* Summary Paragraph */}
              {action.summary ? (
                <p
                  className="max-w-[62ch] leading-relaxed whitespace-pre-wrap text-pretty text-muted-foreground"
                  style={{ fontSize: `clamp(0.95rem, ${(u * 1.8).toFixed(1)}px, 1.15rem)` }}
                >
                  {action.summary}
                </p>
              ) : null}

              {/* Standalone Echo Recommendation Rationale */}
              {showStandaloneRationale && action.recommendation ? (
                <div className="flex items-start gap-2 rounded-r-lg border-l-2 border-l-input bg-muted px-3.5 py-2.5 text-xs text-muted-foreground">
                  <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  <p className="leading-relaxed text-pretty">{action.recommendation.rationale}</p>
                </div>
              ) : null}
            </header>

            {/* Real Verified EvidenceBlocks */}
            {action.evidence.length > 0 ? (
              <div className="pt-1">
                <EvidenceBlocks
                  blocks={action.evidence}
                  onOpenThread={
                    canOpenThread && action.environmentId && action.threadId
                      ? () => onOpenThread(action.environmentId!, action.threadId!)
                      : undefined
                  }
                />
              </div>
            ) : null}
          </div>
        </div>

        {/* Right Column: StepWizard / Numbered Choice Cards / Calm Composer Hint / Already-Resolved + Footer */}
        <div className="ob-stage-right">
          {isOpenAction ? (
            <>
              {hasSteps ? (
                <StepWizard
                  key={action.id}
                  variant="orbit"
                  steps={action.steps}
                  environmentId={action.environmentId}
                  threadId={action.threadId}
                  disabled={busy}
                  onSubmit={async (answers) => {
                    await resolveAction(action, { answers });
                  }}
                />
              ) : hasOptions ? (
                <div
                  role="group"
                  aria-label="Choices"
                  className="flex flex-col gap-2.5"
                >
                  {action.options.map((opt, idx) => {
                    const isRecommended = opt.id === recommendedOptionId;
                    const isSelected = highlightedIdx === idx;
                    const isPicking = pickingOptionId === opt.id;
                    const hintText = opt.hint && opt.hint !== opt.label ? opt.hint : null;
                    const rationaleText =
                      isRecommended &&
                      action.recommendation?.rationale &&
                      action.recommendation.rationale !== hintText
                        ? action.recommendation.rationale
                        : null;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={busy || (pickingOptionId !== null && !isPicking)}
                        aria-pressed={isSelected || isPicking}
                        className={cn(
                          "ob-choice",
                          (isSelected || isPicking) && "is-selected on",
                          isRecommended && "is-rec",
                          busy && !isPicking && "opacity-60",
                        )}
                        onClick={() => pickOptionWithBeat(action, opt.id)}
                      >
                        {idx < 9 ? (
                          <Kbd variant="outline" className="mt-0.5 shrink-0">
                            {idx + 1}
                          </Kbd>
                        ) : null}

                        <span className="min-w-0 flex-1 space-y-1">
                          <span className="flex items-center justify-between gap-2">
                            <span
                              className="font-semibold tracking-[-0.012em] text-foreground"
                              style={{
                                fontSize: `clamp(0.95rem, ${(u * 1.9).toFixed(1)}px, 1.2rem)`,
                                lineHeight: 1.22,
                              }}
                            >
                              {opt.label}
                            </span>

                            {isSelected ? (
                              <Kbd variant="outline" className="shrink-0 text-[10px]">
                                Enter
                              </Kbd>
                            ) : null}
                          </span>

                          {isRecommended ? (
                            <span
                              className="inline-flex items-center gap-1 text-xs font-medium"
                              style={{ color: resolveToneInk("ok") }}
                            >
                              <SparklesIcon className="size-3" />
                              <span>Recommended</span>
                            </span>
                          ) : null}

                          {hintText ? (
                            <span className="block text-xs leading-relaxed text-muted-foreground">
                              {hintText}
                            </span>
                          ) : null}

                          {rationaleText ? (
                            <span className="block text-xs leading-relaxed text-foreground/75">
                              {rationaleText}
                            </span>
                          ) : null}
                        </span>

                        {isPicking ? <Spinner size="sm" className="mt-1 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              ) : (
                /* No options and no steps -> calm hint pointing to Orbit's bottom floating composer */
                <div className="rounded-xl border border-border/70 bg-muted/35 px-4 py-3.5 text-sm leading-relaxed text-muted-foreground">
                  Type your answer below or ask about it first.
                </div>
              )}

              {/* Suggested Rule Checkbox ("Also remember: <suggestedRule>") */}
              {canCreateSuggestedRule ? (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70">
                  <Checkbox
                    checked={saveSuggestedRule}
                    disabled={busy}
                    onCheckedChange={(checked) => setSaveSuggestedRule(Boolean(checked))}
                    className="mt-0.5"
                  />
                  <span className="leading-snug">
                    Also remember:{" "}
                    <strong className="font-medium text-foreground">{suggestedRuleText}</strong>
                  </span>
                </label>
              ) : null}

              {/* Footer Controls: Explain (X), Snooze (S), Open thread (O), Open in dashboard (V) */}
              <div className="ob-tools flex flex-col border-t border-border/80 pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onExplainAction(action)}
                  className="ob-btn-ghost"
                  style={{
                    width: "100%",
                    justifyContent: "flex-start",
                    gap: "12px",
                    padding: "9px 12px",
                    borderRadius: "12px",
                    textAlign: "left",
                    fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                  }}
                >
                  <SparklesIcon className="size-4 shrink-0" />
                  <span className="flex-1">Explain</span>
                  <Kbd variant="outline">X</Kbd>
                </button>

                <Popover open={snoozeOpen} onOpenChange={handleSnoozeOpenChange}>
                  <PopoverTrigger
                    render={
                      <button
                        ref={snoozeTriggerRef}
                        type="button"
                        disabled={busy}
                        className="ob-btn-ghost"
                        style={{
                          width: "100%",
                          justifyContent: "flex-start",
                          gap: "12px",
                          padding: "9px 12px",
                          borderRadius: "12px",
                          textAlign: "left",
                          fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                        }}
                      />
                    }
                  >
                    <ClockIcon className="size-4 shrink-0" />
                    <span className="flex-1">Snooze</span>
                    <Kbd variant="outline">S</Kbd>
                  </PopoverTrigger>
                  <PopoverPopup side="top" align="end" sideOffset={8} padding="compact" className="w-68">
                    <div className="space-y-0.5">
                      <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">
                        Snooze until
                      </p>
                      {snoozePresets.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setSnoozeOpen(false);
                            void snoozeAction(action, preset);
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
                        >
                          <span className="font-medium text-foreground">{preset.label}</span>
                          <span className="shrink-0 text-muted-foreground tabular-nums">
                            {preset.timeLabel}
                          </span>
                        </button>
                      ))}
                      <p className="mt-1 border-t border-border/60 px-2 pt-2 pb-0.5 text-2xs leading-snug text-muted-foreground">
                        Wakes automatically if the thread changes
                      </p>
                    </div>
                  </PopoverPopup>
                </Popover>

                {canOpenThread && action.environmentId && action.threadId ? (
                  <button
                    type="button"
                    onClick={() => onOpenThread(action.environmentId!, action.threadId!)}
                    className="ob-btn-ghost"
                    style={{
                      width: "100%",
                      justifyContent: "flex-start",
                      gap: "12px",
                      padding: "9px 12px",
                      borderRadius: "12px",
                      textAlign: "left",
                      fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                    }}
                  >
                    <ExternalLinkIcon className="size-4 shrink-0" />
                    <span className="flex-1">Open thread</span>
                    <Kbd variant="outline">O</Kbd>
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() => onOpenInDashboard(action.id)}
                  className="ob-btn-ghost"
                  style={{
                    width: "100%",
                    justifyContent: "flex-start",
                    gap: "12px",
                    padding: "9px 12px",
                    borderRadius: "12px",
                    textAlign: "left",
                    fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                  }}
                >
                  <LayoutDashboardIcon className="size-4 shrink-0" />
                  <span className="flex-1">Open in dashboard</span>
                  <Kbd variant="outline">V</Kbd>
                </button>
              </div>
            </>
          ) : (
            /* Already-Resolved / Snoozed / Dismissed / Expired Status Card */
            <div className="space-y-4">
              <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
                <div className="flex items-start gap-2.5">
                  {action.status === "resolved" ? (
                    <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
                  ) : action.status === "snoozed" ? (
                    <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <XCircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-sm font-semibold text-foreground">
                      {action.status === "snoozed"
                        ? `Snoozed${
                            action.snoozedUntil
                              ? ` · returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
                              : ""
                          }`
                        : action.status === "resolved"
                          ? action.resolution?.optionId
                            ? (action.options.find((o) => o.id === action.resolution?.optionId)
                                ?.label ?? action.resolution.optionId)
                            : action.resolution?.note
                              ? action.resolution.note
                              : resolvedAnswers.length > 0
                                ? `Answered ${resolvedAnswers.length} ${resolvedAnswers.length === 1 ? "step" : "steps"}`
                                : action.resolvedBy === "echo"
                                  ? "Handled for you"
                                  : "Already resolved"
                          : action.status === "dismissed"
                            ? "Action dismissed"
                            : "Action expired"}
                    </p>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {action.status === "snoozed"
                        ? "Wakes automatically if the thread changes, or wake it now to decide."
                        : action.status === "resolved"
                          ? (action.resolution?.rationale ??
                            "This Action has already been answered.")
                          : "This Action is no longer active. Reopen it if it still needs your call."}
                    </p>
                  </div>
                </div>

                {resolvedAnswers.length > 0 ? (
                  <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-xs">
                    {resolvedAnswers.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2"
                      >
                        <dt className="font-medium text-muted-foreground">{entry.heading}</dt>
                        <dd className="min-w-0 break-words whitespace-pre-wrap text-foreground">
                          {entry.answer}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {action.status === "snoozed" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void wakeAction(action)}
                      className="ob-btn-primary"
                    >
                      <span>Wake now</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reopenAction(action)}
                      className="ob-btn"
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>Reopen</span>
                    </button>
                  )}

                  {nextAvailableOpen ? (
                    <button
                      type="button"
                      onClick={() => onAdvanceAction(nextAvailableOpen.id)}
                      className="ob-btn"
                    >
                      <span>Next open Action</span>
                      <ArrowRightIcon className="size-3.5" />
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => onAdvanceAction(null)}
                    className="ob-btn-ghost"
                  >
                    <span>Return to Overview</span>
                  </button>
                </div>
              </div>

              <div className="ob-tools flex flex-col border-t border-border/80 pt-2">
                {canOpenThread && action.environmentId && action.threadId ? (
                  <button
                    type="button"
                    onClick={() => onOpenThread(action.environmentId!, action.threadId!)}
                    className="ob-btn-ghost"
                    style={{
                      width: "100%",
                      justifyContent: "flex-start",
                      gap: "12px",
                      padding: "9px 12px",
                      borderRadius: "12px",
                      textAlign: "left",
                      fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                    }}
                  >
                    <ExternalLinkIcon className="size-4 shrink-0" />
                    <span className="flex-1">Open thread</span>
                    <Kbd variant="outline">O</Kbd>
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() => onOpenInDashboard(action.id)}
                  className="ob-btn-ghost"
                  style={{
                    width: "100%",
                    justifyContent: "flex-start",
                    gap: "12px",
                    padding: "9px 12px",
                    borderRadius: "12px",
                    textAlign: "left",
                    fontSize: "clamp(0.82rem, calc(var(--u, 10px) * 1.55), 0.98rem)",
                  }}
                >
                  <LayoutDashboardIcon className="size-4 shrink-0" />
                  <span className="flex-1">Open in dashboard</span>
                  <Kbd variant="outline">V</Kbd>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
