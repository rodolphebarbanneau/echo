import { ActionImpact } from "../actions/ActionImpact";
import { useActionQueue } from "../actions/useActionOrigin";
import { ActionContinuation } from "../actions/ActionContinuation";
import { SpaceIcon } from "../components/SpaceIcon";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionKind,
  type SpaceId,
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
  ListChecksIcon,
  PaperclipIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties } from "react";
import { useEcho } from "../EchoProvider";
import {
  actionKindBadgeVariant,
  actionKindLabel,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  acceptsActionReply,
  actionDecision,
  isThreadDecision,
  canReopenAction,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "../actions/ActionView.logic";
import {
  AskFirst,
  explainActionQuestion,
  getActionSideChatSession,
  useActionSideChat,
} from "../actions/AskFirst";
import { ActionDecisionPanel } from "../actions/ActionDecisionPanel";
import { ActionModeToggle, ActionReply, useActionDrafts } from "../actions/ActionReply";
import { FloatingComposerSurface } from "../orchestrator/FloatingComposerSurface";
import { EvidenceBlocks } from "../actions/EvidenceBlocks";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import { StepWizard } from "../actions/StepWizard";
import { useStepWizard } from "../actions/useStepWizard";
import { shortAge } from "../components/EchoBrand";
import {
  isEditableOrModalActive,
  isInteractiveEnterTarget,
  shouldIgnoreEchoKey,
} from "../echoKeys";
import {
  Badge,
  Button,
  Checkbox,
  ComposerSurface,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Kbd,
  Spinner,
  cn,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { ORBIT_TONE_COLORS, ORBIT_TONE_INK_VARS, SEG_RANK, actionKindToTone } from "./orbitColors";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitActionTone,
  type OrbitGoalModel,
  type OrbitMetrics,
  type OrbitSpaceNodeId,
  type OrbitRingTone,
  type OrbitWorldModel,
} from "./orbitTypes";

function useOrbitActionSession(actionId: ActionId | null) {
  const { activeMasterEnvironmentId } = useEcho();
  const [attachedNote, setAttachedNote] = useState<string | null>(() => {
    if (!actionId) return null;
    const session = getActionSideChatSession(activeMasterEnvironmentId, actionId);
    if (!session?.attachedId) return null;
    return session.history.find((item) => item.id === session.attachedId)?.answer ?? null;
  });
  const [saveRule, setSaveRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);

  const sideChat = useActionSideChat({
    actionId,
    attachedNote,
    onAttachNote: setAttachedNote,
  });

  const focusRuleInput = () => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLInputElement>("[data-orbit-rule-input]")?.focus();
    });
  };

  const scrollAskIntoView = () => {
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>("[data-orbit-action-answer]")
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const validateRuleSelection = (
    targetAction: Action,
  ): { readonly ok: boolean; readonly text: string } => {
    if (actionDecision(targetAction) || !saveRule || targetAction.spaceId === null) {
      return { ok: true, text: "" };
    }
    const resolvedRule =
      ruleText.trim() || targetAction.recommendation?.suggestedRule?.trim() || "";
    if (!resolvedRule) {
      setRuleError(true);
      focusRuleInput();
      toastManager.add({
        title: "Add a rule before answering",
        description: 'Describe the rule to save, or uncheck "Do this yourself next time".',
        type: "warning",
      });
      return { ok: false, text: "" };
    }
    setRuleError(false);
    return { ok: true, text: resolvedRule };
  };

  const resetAfterResolve = () => {
    setSaveRule(false);
    setRuleText("");
    setRuleError(false);
    sideChat.clearAttached();
  };

  const submitExplain = (targetAction: Action) => {
    scrollAskIntoView();
    void sideChat.submitQuestion(explainActionQuestion(targetAction));
  };

  return {
    sideChat,
    attachedNote,
    saveRule,
    onSaveRuleChange: setSaveRule,
    ruleText,
    onRuleTextChange: setRuleText,
    ruleError,
    onRuleErrorChange: setRuleError,
    focusRuleInput,
    scrollAskIntoView,
    validateRuleSelection,
    resetAfterResolve,
    submitExplain,
  };
}

export interface OrbitActionStageProps {
  readonly action: Action | null;
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly background: boolean;
  readonly onOpenSpace: (spaceId: OrbitSpaceNodeId) => void;
  readonly onOpenGoal: (spaceId: SpaceId, goalId: GoalId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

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
 * wrapped in Orbit's corner space ring, vertical check spine, and 2-column `#obStage` layout.
 */
export function OrbitActionStage(props: OrbitActionStageProps) {
  return (
    <OrbitActionStageContent
      key={JSON.stringify([props.action?.id, props.action?.payloadDigest])}
      {...props}
    />
  );
}

function OrbitActionStageContent({
  action,
  world,
  metrics,
  background,
  onOpenSpace,
  onOpenGoal,
  onOpenThread,
}: OrbitActionStageProps) {
  const { state, mutate } = useEcho();
  const t3Threads = useT3ThreadShells();
  const actionSession = useOrbitActionSession(action?.id ?? null);
  const [asking, setAsking] = useState(false);
  const drafts = useActionDrafts(action);
  const queue = useActionQueue(action, "orbit", world.clusters);
  const wizardRef = useRef<HTMLDivElement>(null);

  const recommendedOptionId = action ? resolveRecommendedOptionId(action) : null;
  const initialHighlightIdx = action
    ? Math.max(
        0,
        recommendedOptionId ? action.options.findIndex((o) => o.id === recommendedOptionId) : 0,
      )
    : 0;

  const [highlightedIdx, setHighlightedIdx] = useState<number>(initialHighlightIdx);
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [resnoozeOpen, setResnoozeOpen] = useState(false);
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

  // Resolve space, goal, check, thread, and environment context
  const spaceNodeId: OrbitSpaceNodeId = action?.spaceId ?? ORBIT_LOOSE_SPACE_ID;
  const space = action ? (world.spacesById.get(spaceNodeId) ?? null) : null;

  const linkedCheck = action?.checkId ? (state.checks.get(action.checkId) ?? null) : null;
  const orbitGoal: OrbitGoalModel | null = (() => {
    if (!action || !space) return null;
    if (linkedCheck) {
      const byGoalId = space.goals.find((g) => g.id === linkedCheck.goalId);
      if (byGoalId) return byGoalId;
    }
    if (action.checkId) {
      const byCheck = space.goals.find((g) => g.checks.some((c) => c.id === action.checkId));
      if (byCheck) return byCheck;
    }
    return null;
  })();

  const environmentId = action?.environmentId;
  const threadId = action?.threadId;
  const openThread =
    environmentId && threadId ? () => onOpenThread(environmentId, threadId) : undefined;
  const threadShell = openThread
    ? t3Threads.find((t) => t.environmentId === environmentId && t.id === threadId)
    : undefined;
  const project = useT3Projects().find(
    (item) =>
      item.environmentId === threadShell?.environmentId && item.id === threadShell?.projectId,
  );
  const threadTitle =
    threadShell?.title.trim() || (threadId ? `Thread ${threadId.slice(0, 8)}` : null);
  const environment = environmentId ? (state.environments.get(environmentId) ?? null) : null;

  const isOpenAction = action !== null && action.status === "open";
  const decision = actionDecision(action);
  const canAsk = isOpenAction && !isThreadDecision(decision);
  const hasSteps = action !== null && action.steps.length > 0;
  const showDecision = Boolean(decision || hasSteps);
  const hasOptions = action !== null && action.options.length > 0;
  const canPickDirectOptions = isOpenAction && !showDecision && hasOptions && !asking;

  const suggestedRuleText = action?.recommendation?.suggestedRule?.trim() ?? "";

  const focusReply = (ask: boolean) => {
    if (ask && !canAsk) return;
    wizard.cancelPick();
    setAsking(ask);
    if (ask) actionSession.scrollAskIntoView();
    requestAnimationFrame(() => {
      if (drafts.inputRef.current) drafts.inputRef.current.focus();
      else wizardRef.current?.focus();
    });
  };

  const resolveAction = async (
    targetAction: Action,
    payload: {
      readonly optionId?: string;
      readonly answers?: Record<string, string>;
      readonly note?: string;
    },
  ) => {
    if (busy || !acceptsActionReply(targetAction, payload)) return;
    const ruleCheck = actionSession.validateRuleSelection(targetAction);
    if (!ruleCheck.ok) {
      setPickingOptionId(null);
      return;
    }

    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      const resolution = {
        ...payload,
        ...(!decision && actionSession.attachedNote
          ? { sideChatNote: actionSession.attachedNote }
          : {}),
      };
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: targetAction.id,
        resolution,
        ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
      });
      if (!queue.isCurrent()) return;

      actionSession.resetAfterResolve();
      drafts.clearAnswer();
      setPickingOptionId(null);

      if (decision) {
        toastManager.add({
          title: "Decision recorded",
          description: targetAction.ask,
          type: "success",
        });
        queue.advance();
        return;
      }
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
                queue.go(targetAction.id);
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

      queue.advance();
    } catch (err) {
      setPickingOptionId(null);
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      queue.end();
      setBusy(false);
    }
  };

  const wizard = useStepWizard(
    action,
    drafts,
    !isOpenAction || !!decision || busy || background || asking,
    (target, answers) => resolveAction(target, { answers }),
  );
  const showComposer = canAsk && (asking || (!decision && (!hasSteps || wizard.editor !== null)));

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
    const wasSnoozed = targetAction.status === "snoozed";
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: targetAction.id,
        snoozedUntil: preset.snoozedUntil,
      });
      if (!queue.isCurrent()) return;

      const toastId = toastManager.add({
        title: wasSnoozed ? "Snooze time updated" : "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
        actionProps: {
          children: wasSnoozed ? "Wake now" : "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsWake, {
              actionId: targetAction.id,
            })
              .then(() => {
                queue.go(targetAction.id);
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

      if (!wasSnoozed) {
        queue.advance();
      }
    } catch (err) {
      toastManager.add({
        title: "Couldn't snooze action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      queue.end();
      setBusy(false);
    }
  };

  const wakeAction = async (targetAction: Action) => {
    if (busy) return;
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: targetAction.id });
      if (!queue.isCurrent()) return;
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
      queue.end();
      setBusy(false);
    }
  };

  const reopenAction = async (targetAction: Action) => {
    if (busy) return;
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
        actionId: targetAction.id,
        sendUndoToThread: false,
      });
      if (!queue.isCurrent()) return;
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
      queue.end();
      setBusy(false);
    }
  };

  const dismissAction = async (targetAction: Action) => {
    if (busy) return;
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: targetAction.id });
      if (!queue.isCurrent()) return;
      if (!canReopenAction({ ...targetAction, status: "dismissed" })) {
        toastManager.add({ title: "Action dismissed", description: targetAction.ask });
        queue.advance();
        return;
      }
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
                queue.go(targetAction.id);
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
      queue.advance();
    } catch (err) {
      toastManager.add({
        title: "Couldn't dismiss action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      queue.end();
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
    if (!snoozeOpen && !resnoozeOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSnoozeOpen(false);
      setResnoozeOpen(false);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [snoozeOpen, resnoozeOpen]);

  // Scoped Action Stage keyboard shortcuts: 1-9, ArrowUp/Down, Enter, X, S, A, O
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (shouldIgnoreEchoKey(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const currentAction = action;
    if (!currentAction) return;

    const key = event.key;

    if (snoozeOpen || resnoozeOpen) {
      if (key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleSnoozeOpenChange(false);
        setResnoozeOpen(false);
      } else if (key === "s" || key === "S" || key === "e" || key === "E") {
        event.preventDefault();
        handleSnoozeOpenChange(false);
        setResnoozeOpen(false);
      }
      return;
    }

    if (isEditableOrModalActive(event.target)) return;

    if (isOpenAction && (key === "r" || key === "R" || key === "/")) {
      event.preventDefault();
      focusReply(key === "/" && asking);
      return;
    }
    if (isOpenAction && asking && key === "Escape") {
      event.preventDefault();
      focusReply(false);
      return;
    }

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
      if (isInteractiveEnterTarget(event.target)) {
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
      if (!canAsk) return;
      event.preventDefault();
      actionSession.submitExplain(currentAction);
      return;
    }

    // E or S: toggle snooze menu
    if (key === "s" || key === "S" || key === "e" || key === "E") {
      if (isOpenAction) {
        event.preventDefault();
        handleSnoozeOpenChange(!snoozeOpen);
        return;
      }
      if (currentAction.status === "snoozed") {
        event.preventDefault();
        setResnoozeOpen((v) => !v);
        return;
      }
      return;
    }

    // A: focus ask/reply in Orbit composer
    if (key === "a" || key === "A") {
      if (!canAsk) return;
      event.preventDefault();
      focusReply(!asking);
      return;
    }

    // O: open thread
    if (openThread && (key === "o" || key === "O")) {
      event.preventDefault();
      openThread();
    }
  });

  useEffect(() => {
    if (background) return;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [background]);

  // Empty / Not Found state
  if (!action) {
    const nextOpen = queue.actions[0] ?? null;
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
              <Button size="sm" onClick={() => queue.go(nextOpen.id)}>
                <span>Next open Action</span>
                <ArrowRightIcon className="size-3.5" />
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={queue.leave}>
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
  const showSpine = !metrics.turn && metrics.W >= 1080;
  const resolvedAnswers = formatResolvedAnswers(action);

  const recommendedOption = recommendedOptionId
    ? (action.options.find((o) => o.id === recommendedOptionId) ?? null)
    : null;
  const showStandaloneRationale =
    !decision &&
    Boolean(action.recommendation?.rationale) &&
    !(canPickDirectOptions && recommendedOption !== null);

  const sortedSpineChecks = orbitGoal
    ? [...orbitGoal.checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone])
    : [];

  const openThreadButton = openThread ? (
    <Button
      variant="ghost-muted"
      size="sm"
      onClick={openThread}
      className="w-full justify-start gap-2.5"
    >
      <ExternalLinkIcon className="size-3.5 shrink-0" />
      <span className="flex-1 text-left">Open thread</span>
      <Kbd variant="outline">O</Kbd>
    </Button>
  ) : null;

  return (
    <section
      data-orbit-action-stage=""
      data-action-id={action.id}
      data-answering={isOpenAction || undefined}
      data-stacked={metrics.turn || metrics.W < 720 || undefined}
      className="ob-stage-wrap"
    >
      {/* Top-left Vertical Check Spine (or Space Card when unattached to a Goal) */}
      {showSpine ? (
        <aside className="ob-spine" aria-label={orbitGoal ? "Goal checks" : "Space context"}>
          {orbitGoal ? (
            <>
              <Button
                variant="ghost"
                size="multiline"
                onClick={() => onOpenGoal(orbitGoal.spaceId, orbitGoal.id)}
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
                    idx < sortedSpineChecks.length - 1 && Boolean(sortedSpineChecks[idx + 1]?.met);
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
                            queue.go(targetActionId);
                          } else {
                            onOpenGoal(orbitGoal.spaceId, orbitGoal.id);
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
          ) : space ? (
            <Button
              variant="ghost"
              size="multiline"
              onClick={() => onOpenSpace(space.id)}
              className="w-full flex-col items-start justify-start gap-1 rounded-xl px-2 py-2 text-left"
            >
              <span className="text-xs font-medium text-muted-foreground">Space</span>
              <span
                className="font-semibold tracking-[-0.014em] text-balance text-foreground"
                style={{ fontSize: `calc(var(--u, 10px) * 2.05)`, lineHeight: 1.2 }}
              >
                {space.name}
              </span>
              <span className="text-xs font-normal text-muted-foreground">{space.statusLine}</span>
            </Button>
          ) : null}
        </aside>
      ) : null}

      <div id="obStage" className="ob-stage">
        {/* Left Scrollable Column: Meta Strip, Ask Title, Summary, Real EvidenceBlocks */}
        <div className="ob-stage-left">
          <div className="mx-auto w-full max-w-[780px] space-y-5">
            <header className="ob-stage-hd space-y-3">
              {/* Kind Badge + Space / Goal / Thread Meta Strip */}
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

                {space ? (
                  <button
                    type="button"
                    onClick={() => onOpenSpace(space.id)}
                    className="inline-flex items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    {space.record && <SpaceIcon space={space.record} size={16} />}
                    <span className="max-w-[160px] truncate font-medium">{space.name}</span>
                  </button>
                ) : null}

                {orbitGoal ? (
                  <button
                    type="button"
                    onClick={() => onOpenGoal(orbitGoal.spaceId, orbitGoal.id)}
                    className="inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    <TargetIcon className="size-3 shrink-0" />
                    <span className="max-w-[180px] truncate">{orbitGoal.title}</span>
                  </button>
                ) : null}

                {project ? <span className="max-w-40 truncate">{project.title}</span> : null}
                {openThread && threadTitle ? (
                  <button
                    type="button"
                    onClick={openThread}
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
                  <span>
                    {action.status === "open"
                      ? shortAge(action.createdAt) || "now"
                      : action.status === "snoozed"
                        ? action.snoozedUntil
                          ? `Returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
                          : "Snoozed"
                        : action.status === "resolved"
                          ? `${action.resolvedBy === "echo" ? "Handled" : "Resolved"} ${shortAge(action.resolvedAt ?? action.createdAt) || "just now"}`
                          : action.status === "dismissed"
                            ? `Dismissed ${shortAge(action.resolvedAt ?? action.createdAt) || "just now"}`
                            : `Expired ${shortAge(action.resolvedAt ?? action.createdAt) || "just now"}`}
                  </span>
                </span>
              </div>

              {/* Bold Ask Title */}
              <h1 className="font-semibold text-balance text-foreground">{action.ask}</h1>

              <ActionContinuation action={action} queue={queue} drafts={drafts} busy={busy} />

              {/* Summary Paragraph */}
              {action.summary ? (
                <p
                  className="max-w-[62ch] leading-relaxed whitespace-pre-wrap text-pretty text-muted-foreground"
                  style={{ fontSize: `clamp(0.95rem, ${(u * 1.8).toFixed(1)}px, 1.15rem)` }}
                >
                  {action.summary}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">No additional context was supplied.</p>
              )}

              <ActionImpact action={action} />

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
                <EvidenceBlocks blocks={action.evidence} onOpenThread={openThread} />
              </div>
            ) : null}

            {/* Inline "Before you answer" side-chat thread (also visible read-only on past Actions for audit) */}
            <div data-orbit-action-answer="">
              <AskFirst
                sideChat={actionSession.sideChat}
                highlighted={asking}
                readOnly={!canAsk}
                canAttach={!decision}
                scrollMarginBottom={isOpenAction ? 12 : 132}
              />
            </div>
          </div>
        </div>

        {/* Right Column: StepWizard / Numbered Choice Cards / Calm Composer Hint / Already-Resolved + Footer */}
        <div className="ob-stage-right">
          {isOpenAction ? (
            <>
              {decision ? (
                <div
                  ref={wizardRef}
                  tabIndex={-1}
                  className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ActionDecisionPanel
                    action={action}
                    disabled={busy || background || asking}
                    onChoose={(optionId) => void resolveAction(action, { optionId })}
                    onOpenThread={() => openThread?.()}
                  />
                </div>
              ) : hasSteps ? (
                <div
                  ref={wizardRef}
                  role="group"
                  aria-label="Answer questions"
                  tabIndex={-1}
                  className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <StepWizard
                    wizard={wizard}
                    variant="orbit"
                    environmentId={action.environmentId}
                    threadId={action.threadId}
                  />
                </div>
              ) : hasOptions ? (
                <div role="group" aria-label="Choices" className="flex flex-col gap-2.5">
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
              {!decision && action.spaceId !== null ? (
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

              <div className="ob-tools flex flex-col gap-0.5 border-t border-border/80 pt-2">
                {canAsk && (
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
                )}

                <SnoozeMenu
                  open={snoozeOpen}
                  onOpenChange={handleSnoozeOpenChange}
                  disabled={busy}
                  dueAt={orbitGoal?.dueAt ?? null}
                  environmentId={action.environmentId}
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

                {openThreadButton}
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
                          : action.status === "dismissed"
                            ? "This Action was dismissed without sending an answer."
                            : "This Action is no longer active."}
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

                {action.resolution?.savedRule ? (
                  <div className="rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">Saved rule: </span>
                    <span className="text-muted-foreground">{action.resolution.savedRule}</span>
                  </div>
                ) : null}

                {action.resolution?.sideChatNote ? (
                  <div className="rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">Attached context: </span>
                    <span className="whitespace-pre-wrap text-muted-foreground">
                      {action.resolution.sideChatNote}
                    </span>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {action.status === "snoozed" ? (
                    <>
                      <Button size="sm" disabled={busy} onClick={() => void wakeAction(action)}>
                        <span>Wake now</span>
                      </Button>
                      <SnoozeMenu
                        open={resnoozeOpen}
                        onOpenChange={setResnoozeOpen}
                        disabled={busy}
                        dueAt={orbitGoal?.dueAt ?? null}
                        environmentId={action.environmentId}
                        side="top"
                        align="start"
                        triggerLabel="Change time"
                        triggerRender={<Button variant="outline" size="sm" disabled={busy} />}
                        onSelectPreset={(preset) => void snoozeAction(action, preset)}
                      />
                    </>
                  ) : action.status !== "expired" && canReopenAction(action) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void reopenAction(action)}
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>Reopen</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {openThreadButton ? (
                <div className="ob-tools border-t border-border/80 pt-2">{openThreadButton}</div>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {canAsk && (
        <footer className="ob-action-footer" data-orbit-voice="">
          <FloatingComposerSurface expanded={showComposer} orbit>
            {!showComposer ? (
              <div className="flex min-h-11 items-center gap-1.5 p-1.5 ps-4">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
                  onClick={() => focusReply(false)}
                >
                  <ListChecksIcon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="truncate">
                    {decision ? "Review choices" : "Answer questions"}
                  </span>
                  <Kbd className="max-sm:hidden">R</Kbd>
                </button>
                {actionSession.attachedNote && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Remove attached side-chat note"
                    title={actionSession.attachedNote}
                    onClick={actionSession.sideChat.clearAttached}
                  >
                    <PaperclipIcon className="size-4 text-primary" />
                  </Button>
                )}
                <ActionModeToggle
                  asking={false}
                  onToggle={() => focusReply(true)}
                  disabled={busy}
                />
              </div>
            ) : (
              <ComposerSurface.Shell>
                <ComposerSurface.Host>
                  <ActionReply
                    action={action}
                    editor={wizard.editor}
                    drafts={drafts}
                    asking={asking}
                    onToggle={() => focusReply(!asking)}
                    sideChat={actionSession.sideChat}
                    attachedNote={actionSession.attachedNote}
                    busy={busy || pickingOptionId !== null || background}
                    onAnswer={(note) => resolveAction(action, { note })}
                    orbit
                  />
                </ComposerSurface.Host>
              </ComposerSurface.Shell>
            )}
          </FloatingComposerSurface>
        </footer>
      )}
    </section>
  );
}
