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
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useEcho } from "../EchoProvider";
import {
  actionKindBadgeVariant,
  actionKindLabel,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getNextActionAfterRemoval,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "../actions/ActionView.logic";
import { AskFirst, type ActionSideChatController } from "../actions/AskFirst";
import { EvidenceBlocks } from "../actions/EvidenceBlocks";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import { StepWizard } from "../actions/StepWizard";
import { ProjectMonogram, shortAge } from "../components/EchoBrand";
import { isEditableOrModalActive } from "../echoKeys";
import {
  Badge,
  Button,
  Checkbox,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Kbd,
  SharedTooltipTrigger,
  Spinner,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import {
  ORBIT_TONE_COLORS,
  ORBIT_TONE_INK_VARS,
  SEG_RANK,
  actionKindToTone,
  orbitToneBadgeInk,
} from "./orbitColors";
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

export interface OrbitActionSession {
  readonly sideChat: ActionSideChatController;
  readonly attachedNote: string | null;
  readonly saveRule: boolean;
  readonly onSaveRuleChange: (checked: boolean) => void;
  readonly ruleText: string;
  readonly onRuleTextChange: (text: string) => void;
  readonly ruleError: boolean;
  readonly onRuleErrorChange: (error: boolean) => void;
  readonly focusRuleInput: () => void;
  readonly scrollAskIntoView: () => void;
  readonly validateRuleSelection: (
    action: Action,
  ) => { readonly ok: boolean; readonly text: string };
  readonly resetAfterResolve: () => void;
  readonly submitExplain: (action: Action) => void;
}

export interface OrbitActionStageProps {
  readonly action: Action | null;
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly actionAskMode: boolean;
  readonly actionSession: OrbitActionSession;
  readonly onAdvanceAction: (nextActionId: ActionId | null) => void;
  readonly onOpenProject: (projectId: OrbitProjectNodeId) => void;
  readonly onOpenGoal: (projectId: EchoProjectId, goalId: GoalId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onOpenInDashboard: (actionId: ActionId) => void;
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
      actionAskMode={props.actionAskMode}
      actionSession={props.actionSession}
      onAdvanceAction={props.onAdvanceAction}
      onOpenProject={props.onOpenProject}
      onOpenGoal={props.onOpenGoal}
      onOpenThread={props.onOpenThread}
      onOpenInDashboard={props.onOpenInDashboard}
      onAskAboutAction={props.onAskAboutAction}
    />
  );
}

function OrbitActionStageContent({
  action,
  world,
  metrics,
  actionAskMode,
  actionSession,
  onAdvanceAction,
  onOpenProject,
  onOpenGoal,
  onOpenThread,
  onOpenInDashboard,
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
  const [snoozeOpen, setSnoozeOpen] = useState(false);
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
    const ruleCheck = actionSession.validateRuleSelection(targetAction);
    if (!ruleCheck.ok) {
      setPickingOptionId(null);
      return;
    }

    setBusy(true);
    try {
      const resolution = {
        ...payload,
        ...(actionSession.attachedNote ? { sideChatNote: actionSession.attachedNote } : {}),
      };
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: targetAction.id,
        resolution,
        ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
      });

      actionSession.resetAfterResolve();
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
    const ruleCheck = actionSession.validateRuleSelection(targetAction);
    if (!ruleCheck.ok) return;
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

  const dismissAction = async (targetAction: Action) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: targetAction.id });
      const toastId = toastManager.add({
        title: "Action dismissed",
        description: targetAction.ask,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
              actionId: targetAction.id,
              sendUndoToThread: false,
            })
              .then(() => {
                onAdvanceAction(targetAction.id);
                toastManager.add({ title: "Action reopened", description: targetAction.ask });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't reopen action",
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
        title: "Couldn't dismiss action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSnoozeOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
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

  // Scoped Action Stage keyboard shortcuts: 1-9, ArrowUp/Down, Enter, X, S, A, O
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const currentAction = action;
    if (!currentAction) return;

    const key = event.key;

    if (snoozeOpen) {
      if (key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleSnoozeOpenChange(false);
      } else if (key === "s" || key === "S" || key === "e" || key === "E") {
        event.preventDefault();
        handleSnoozeOpenChange(false);
      }
      return;
    }

    if (isEditableOrModalActive(event.target)) return;

    // 1-9: pick option i directly
    if (key.length === 1 && key >= "1" && key <= "9") {
      if (!canPickDirectOptions) return;
      const idx = Number.parseInt(key, 10) - 1;
      const opt = currentAction.options[idx];
      if (!opt) return;
      event.preventDefault();
      setHighlightedIdx(idx);
      pickOptionWithBeat(currentAction, opt.id);
      return;
    }

    // ArrowDown / ArrowUp: navigate options list
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (!canPickDirectOptions || currentAction.options.length < 2) return;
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
      if (!canPickDirectOptions) return;
      const chosen =
        currentAction.options[highlightedIdx] ??
        (recommendedOptionId
          ? currentAction.options.find((o) => o.id === recommendedOptionId)
          : null) ??
        currentAction.options[0];
      if (!chosen) return;
      event.preventDefault();
      pickOptionWithBeat(currentAction, chosen.id);
      return;
    }

    // X: explain action inline inside AskFirst
    if (key === "x" || key === "X") {
      if (!isOpenAction) return;
      event.preventDefault();
      actionSession.submitExplain(currentAction);
      return;
    }

    // E or S: toggle snooze menu
    if (key === "s" || key === "S" || key === "e" || key === "E") {
      if (!isOpenAction) return;
      event.preventDefault();
      handleSnoozeOpenChange(!snoozeOpen);
      return;
    }

    // A: focus ask/reply in Orbit composer
    if (key === "a" || key === "A") {
      if (!isOpenAction) return;
      event.preventDefault();
      onAskAboutAction(currentAction);
      return;
    }

    // O: open thread
    if (key === "o" || key === "O") {
      if (!canOpenThread || !currentAction.environmentId || !currentAction.threadId) return;
      event.preventDefault();
      onOpenThread(currentAction.environmentId, currentAction.threadId);
    }
  });

  useEffect(() => {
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
        <Empty className="max-w-md">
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
              <Button size="sm" onClick={() => onAdvanceAction(nextOpen.id)}>
                <span>Next open Action</span>
                <ArrowRightIcon className="size-3.5" />
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => onAdvanceAction(null)}>
              <span>Return to Overview</span>
            </Button>
          </div>
        </Empty>
      </section>
    );
  }

  const u = metrics.u;
  const actionTone = actionKindToTone(action.kind);
  const actionToneColor = resolveToneColor(actionTone);
  const actionToneInk = resolveToneInk(actionTone);
  const corner = computeActionCornerGeometry(metrics, orbitGoal, action.checkId);
  const showCornerAndSpine = !metrics.turn && metrics.W >= 1080 && corner.showCorner;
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
            <SharedTooltipTrigger
              side="right"
              label={orbitGoal.title}
              render={
                <button
                  type="button"
                  aria-label={`Open goal: ${orbitGoal.title}`}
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
              }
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
              color: orbitToneBadgeInk(actionTone),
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
                <Button
                  variant="ghost"
                  size="multiline"
                  onClick={() => onOpenGoal(orbitGoal.echoProjectId, orbitGoal.id)}
                  className="w-full flex-col items-start justify-start gap-1 rounded-xl px-2 py-2 text-left"
                >
                  <span className="text-xs font-medium text-muted-foreground">Goal</span>
                  <span
                    className="font-semibold tracking-[-0.014em] text-balance text-foreground"
                    style={{ fontSize: `calc(var(--u, 10px) * 2.05)`, lineHeight: 1.2 }}
                  >
                    {orbitGoal.title}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {orbitGoal.metCount} of {orbitGoal.totalCount} checks
                  </span>
                </Button>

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
                            className={cn("text-xs", isNow && "font-medium")}
                            style={
                              isNow
                                ? { color: actionToneInk }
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
              <Button
                variant="ghost"
                size="multiline"
                onClick={() => onOpenProject(project.id)}
                className="w-full flex-col items-start justify-start gap-1 rounded-xl px-2 py-2 text-left"
              >
                <span className="text-xs font-medium text-muted-foreground">Project</span>
                <span
                  className="font-semibold tracking-[-0.014em] text-balance text-foreground"
                  style={{ fontSize: `calc(var(--u, 10px) * 2.05)`, lineHeight: 1.2 }}
                >
                  {project.name}
                </span>
                <span className="text-xs font-normal text-muted-foreground">
                  {project.statusLine}
                </span>
              </Button>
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
              {/* Kind Badge + Project / Goal / Thread Meta Strip */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
                <Badge variant={actionKindBadgeVariant(action.kind)}>
                  <ActionKindGlyph kind={action.kind} className="size-3" />
                  <span>{actionKindLabel(action.kind)}</span>
                </Badge>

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

            {/* Inline "Before you answer" side-chat thread directly below Evidence */}
            {isOpenAction ? (
              <div data-orbit-action-answer="">
                <AskFirst
                  sideChat={actionSession.sideChat}
                  highlighted={actionAskMode}
                  scrollMarginBottom={132}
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
                              <Kbd variant="outline" className="shrink-0 text-3xs">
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

              {/* Rule checkbox ("Do this yourself next time") + optional editable rule input */}
              {action.echoProjectId !== null ? (
                <div className="space-y-2 rounded-xl border border-border/70 bg-muted/35 p-3">
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                    <Checkbox
                      checked={actionSession.saveRule}
                      disabled={busy}
                      onCheckedChange={(checked) => {
                        const next = Boolean(checked);
                        actionSession.onSaveRuleChange(next);
                        actionSession.onRuleErrorChange(false);
                        if (next && !suggestedRuleText) {
                          actionSession.focusRuleInput();
                        }
                      }}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 leading-snug">
                      <span className="font-medium text-foreground">
                        Do this yourself next time
                      </span>
                      {suggestedRuleText ? (
                        <span className="mt-0.5 block text-muted-foreground">
                          {suggestedRuleText}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  {actionSession.saveRule ? (
                    <div className="space-y-1">
                      <Input
                        data-orbit-rule-input=""
                        size="compact"
                        aria-invalid={actionSession.ruleError}
                        placeholder={
                          suggestedRuleText || "Describe the rule for future similar situations…"
                        }
                        value={actionSession.ruleText}
                        disabled={busy}
                        onChange={(e) => {
                          actionSession.onRuleTextChange(e.target.value);
                          if (actionSession.ruleError && e.target.value.trim()) {
                            actionSession.onRuleErrorChange(false);
                          }
                        }}
                      />
                      {actionSession.ruleError ? (
                        <p className="text-2xs text-destructive-foreground">
                          Write a rule to save, or uncheck &ldquo;Do this yourself next time&rdquo;.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Footer Controls: Explain (X), Snooze (E), Dismiss, Open thread (O), Open in dashboard (V) */}
              <div className="ob-tools flex flex-col gap-0.5 border-t border-border/80 pt-2">
                <Button
                  variant="ghost-muted"
                  size="sm"
                  disabled={busy || actionSession.sideChat.loading}
                  onClick={() => actionSession.submitExplain(action)}
                  className="w-full justify-start gap-2.5"
                >
                  <SparklesIcon className="size-3.5 shrink-0" />
                  <span className="flex-1 text-left">Explain</span>
                  <Kbd variant="outline">X</Kbd>
                </Button>

                <SnoozeMenu
                  open={snoozeOpen}
                  onOpenChange={handleSnoozeOpenChange}
                  disabled={busy}
                  dueAt={orbitGoal?.dueAt ?? null}
                  side="top"
                  align="end"
                  triggerRender={
                    <Button
                      ref={snoozeTriggerRef}
                      variant="ghost-muted"
                      size="sm"
                      disabled={busy}
                      className="w-full justify-start gap-2.5"
                    />
                  }
                  onSelectPreset={(preset) => void snoozeAction(action, preset)}
                />

                <Button
                  variant="ghost-muted"
                  size="sm"
                  disabled={busy}
                  onClick={() => void dismissAction(action)}
                  className="w-full justify-start gap-2.5"
                >
                  <XIcon className="size-3.5 shrink-0" />
                  <span className="flex-1 text-left">Dismiss</span>
                </Button>

                {canOpenThread && action.environmentId && action.threadId ? (
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    onClick={() => onOpenThread(action.environmentId!, action.threadId!)}
                    className="w-full justify-start gap-2.5"
                  >
                    <ExternalLinkIcon className="size-3.5 shrink-0" />
                    <span className="flex-1 text-left">Open thread</span>
                    <Kbd variant="outline">O</Kbd>
                  </Button>
                ) : null}

                <Button
                  variant="ghost-muted"
                  size="sm"
                  onClick={() => onOpenInDashboard(action.id)}
                  className="w-full justify-start gap-2.5"
                >
                  <LayoutDashboardIcon className="size-3.5 shrink-0" />
                  <span className="flex-1 text-left">Open in dashboard</span>
                  <Kbd variant="outline">V</Kbd>
                </Button>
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
                    <Button size="sm" disabled={busy} onClick={() => void wakeAction(action)}>
                      <span>Wake now</span>
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void reopenAction(action)}
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>Reopen</span>
                    </Button>
                  )}

                  {nextAvailableOpen ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onAdvanceAction(nextAvailableOpen.id)}
                    >
                      <span>Next open Action</span>
                      <ArrowRightIcon className="size-3.5" />
                    </Button>
                  ) : null}

                  <Button variant="ghost-muted" size="sm" onClick={() => onAdvanceAction(null)}>
                    <span>Return to Overview</span>
                  </Button>
                </div>
              </div>

              <div className="ob-tools flex flex-col gap-0.5 border-t border-border/80 pt-2">
                {canOpenThread && action.environmentId && action.threadId ? (
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    onClick={() => onOpenThread(action.environmentId!, action.threadId!)}
                    className="w-full justify-start gap-2.5"
                  >
                    <ExternalLinkIcon className="size-3.5 shrink-0" />
                    <span className="flex-1 text-left">Open thread</span>
                    <Kbd variant="outline">O</Kbd>
                  </Button>
                ) : null}

                <Button
                  variant="ghost-muted"
                  size="sm"
                  onClick={() => onOpenInDashboard(action.id)}
                  className="w-full justify-start gap-2.5"
                >
                  <LayoutDashboardIcon className="size-3.5 shrink-0" />
                  <span className="flex-1 text-left">Open in dashboard</span>
                  <Kbd variant="outline">V</Kbd>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
