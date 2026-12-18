import { ActionKindGlyph } from "../actions/ActionKindGlyph";
import { ActionRecovery } from "../actions/ActionRecovery";
import { ActionImpact } from "../actions/ActionImpact";
import { AssistanceSession } from "../actions/AssistanceSession";
import { approvedAssistance } from "../actions/sharedBrowser";
import { useActionRule } from "../actions/useActionRule";
import { useReportDecision } from "../actions/ActionReportItems";
import { reportCommitFields, reportStopNotice, type ReportCommit } from "../actions/reportItems";
import { useActionQueue } from "../actions/useActionOrigin";
import { ActionContinuation, DeliverySource } from "../actions/ActionContinuation";
import { OrbitScopeIcon } from "./OrbitScopeIcon";
import {
  ECHO_RPC_METHODS,
  isProjectPicker,
  isRecoveryChoice,
  localizeSystemOptionLabel,
  presentSystemActionCopy,
  workerThreadTitle,
  type Action,
  type ActionId,
  type ReportItemSelection,
  type SpaceId,
  type EnvironmentId,
  type GoalId,
  type ThreadId,
} from "@echo/contracts";
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  ListChecksIcon,
  PaperclipIcon,
  MessageSquareIcon,
  ServerIcon,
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
  actionTitleLookup,
  actionDetailSummary,
  actionSavedToast,
  formatActionResolution,
  formatSnoozedUntilLabel,
  canSnoozeAction,
  acceptsActionReply,
  actionDecision,
  canReopenAction,
  keyboardDefault,
  missingActionContextNote,
  resolveRecommendedOptionId,
  optionDetailLines,
  type SnoozePreset,
} from "../actions/ActionView.logic";
import { AskFirst, explainActionQuestion, useActionSideChat } from "../actions/AskFirst";
import { ActionDecisionPanel } from "../actions/ActionDecisionPanel";
import { actionHistoryLabels, presentActionForDisplay } from "../actions/actionLocale";
import { useRecoveryLanguage } from "../actions/recoverySubjects";
import { useActionDecisionLocale } from "../actions/useActionDecisionLocale";
import { useActionPermissions } from "../actions/useActionPermissions";
import { useActionOptionPick } from "../actions/useActionOptionPick";
import { ActionModeToggle, ActionReply, useActionDrafts } from "../actions/ActionReply";
import { FloatingComposerSurface } from "../orchestrator/FloatingComposerSurface";
import { attachComposerOverlay } from "../components/composerOverlay";
import { EvidenceBlocks } from "../actions/EvidenceBlocks";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import { StepWizard } from "../actions/StepWizard";
import { useWorkerQuestionFacts, WorkerQuestionFacts } from "../actions/WorkerQuestionFacts";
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
  type OrbitGoalModel,
  type OrbitMetrics,
  type OrbitSpaceNodeId,
  type OrbitRingTone,
  type OrbitWorldModel,
} from "./orbitTypes";

function useOrbitActionSession(
  actionId: ActionId | null,
  onAnswered: (question: string) => void,
  canSaveRule: boolean,
) {
  const rule = useActionRule(canSaveRule);
  const sideChat = useActionSideChat({
    actionId,
    onAnswered,
  });

  const scrollAskIntoView = () => {
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>("[data-orbit-action-answer]")
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  return { ...rule, sideChat, attachedNote: sideChat.attachedAnswer, scrollAskIntoView };
}

interface OrbitActionStageProps {
  readonly action: Action | null;
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly background: boolean;
  readonly onOpenSpace: (spaceId: OrbitSpaceNodeId) => void;
  readonly onOpenGoal: (spaceId: SpaceId, goalId: GoalId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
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
  const { activeHostEnvironmentId } = useEcho();
  return (
    <OrbitActionStageContent
      key={JSON.stringify([
        activeHostEnvironmentId,
        props.action?.id,
        props.action?.payloadDigest,
        props.action?.reviewRevision,
      ])}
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
  const appLanguage = useRecoveryLanguage();
  const { locale: decisionLocale, confirmedConversationLocale } = useActionDecisionLocale(action);
  const historyLabels = actionHistoryLabels(decisionLocale);
  const t3Threads = useT3ThreadShells();
  const titleFor = actionTitleLookup(t3Threads);
  const displayTitleFor = (item: Action) =>
    item.source === "engine"
      ? presentActionForDisplay(item, {
          state,
          appLanguage,
          ...(item === action ? { overrideLocale: decisionLocale } : {}),
        }).ask
      : titleFor(item);
  const drafts = useActionDrafts(action);
  const { canAsk, canSaveRule, canSavePermission, automation, replyHeld } =
    useActionPermissions(action);
  const actionSession = useOrbitActionSession(
    action?.id ?? null,
    drafts.clearSentQuestion,
    canSaveRule,
  );
  const [asking, setAsking] = useState(false);
  const queue = useActionQueue(action, "orbit", world.clusters);
  const choicesRef = useRef<HTMLDivElement>(null);
  const wizardRef = useRef<HTMLDivElement>(null);

  const recommendedOptionId = action ? resolveRecommendedOptionId(action) : null;
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const highlighted = highlightedId ?? (action ? keyboardDefault(action) : null);
  const highlightedIdx = action?.options.findIndex((o) => o.id === highlighted) ?? -1;
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [resnoozeOpen, setResnoozeOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const snoozeTriggerRef = useRef<HTMLButtonElement | null>(null);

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
  const threadTitle = workerThreadTitle(threadShell?.title, threadId) ?? "Open thread";
  const environment = environmentId ? (state.environments.get(environmentId) ?? null) : null;

  const isOpenAction = action !== null && action.status === "open";
  const decision = actionDecision(action);
  const hasSteps = action !== null && action.steps.length > 0;
  const showDecision = Boolean(decision || hasSteps);
  const hasOptions = action !== null && action.options.length > 0;
  const showDirectOptions = isOpenAction && !showDecision && hasOptions;
  const canPickDirectOptions = showDirectOptions && !asking;

  const suggestedRuleText = action?.recommendation?.suggestedRule?.trim() ?? "";

  const focusReply = (ask: boolean) => {
    if (controlsDisabled || (ask && !canAsk)) return;
    wizard.cancelPick();
    if (ask) cancelPick();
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
      readonly stopItems?: readonly ReportItemSelection[];
      readonly answers?: Record<string, string>;
      readonly note?: string;
    },
    commit?: ReportCommit,
  ): Promise<boolean> => {
    if (busy || !acceptsActionReply(targetAction, payload)) return false;
    const ruleCheck = actionSession.validateRuleSelection(targetAction);
    if (!ruleCheck.ok) return false;

    if (!queue.begin(targetAction)) return false;
    setBusy(true);
    try {
      const submitLocale =
        targetAction.id === action?.id
          ? decisionLocale
          : presentActionForDisplay(targetAction, { state, appLanguage }).locale;
      const submitLabels = actionHistoryLabels(submitLocale);
      const resolution = {
        ...payload,
        locale: submitLocale,
        ...(!decision && actionSession.attachedNote
          ? { sideChatNote: actionSession.attachedNote }
          : {}),
      };
      const saved = await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: targetAction.id,
        resolution,
        ...reportCommitFields(targetAction, commit),
        ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
      });
      drafts.clearAnswer(payload);
      actionSession.sideChat.clearAttached();
      if (!queue.isCurrent()) return true;

      actionSession.resetAfterResolve();

      if (approvedAssistance(saved)) return true;
      const reportNotice = reportStopNotice(saved, commit);
      const savedAsk = displayTitleFor(targetAction);
      const savedToast = actionSavedToast(saved, savedAsk, reportNotice, submitLocale);
      if (!canReopenAction(saved)) {
        toastManager.add(savedToast);
        if (!isProjectPicker(saved) || saved.resolution?.optionId === "cancel") queue.advance();
        return true;
      }
      const toastId = toastManager.add({
        ...savedToast,
        actionProps: {
          children: submitLabels.undoToastButton,
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
              actionId: targetAction.id,
              sendUndoToThread: false,
            })
              .then(() => {
                queue.go(targetAction.id);
                toastManager.add({
                  title: submitLabels.reopenedToastTitle,
                  description: savedAsk,
                });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: submitLabels.saveErrorToastTitle,
                  description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                  type: "error",
                });
              });
          },
        },
      });

      queue.advance();
      return true;
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      return false;
    } finally {
      queue.end();
      setBusy(false);
    }
  };

  const workerFacts = useWorkerQuestionFacts(action);
  const wizard = useStepWizard(
    action,
    drafts,
    !isOpenAction || !!decision || busy || background || asking || replyHeld,
    async (target, answers) => {
      await resolveAction(target, { answers });
    },
    !!workerFacts && workerFacts.status !== "ready",
  );
  const showComposer =
    isOpenAction && ((canAsk && asking) || (!decision && (!hasSteps || wizard.editor !== null)));

  const reports = useReportDecision({
    action,
    disabled: busy || asking || replyHeld,
    submit: resolveAction,
    background,
    validateRule: actionSession.validateRuleSelection,
  });
  const { pickingOptionId, cancelPick, optionDisabled, pickOptionWithBeat } = useActionOptionPick({
    action,
    asking,
    disabled: !showDirectOptions || busy || background || replyHeld || reports.disabled,
    automation,
    delay: 150,
    onChoose: reports.onChoose,
  });

  const controlsDisabled = busy || background || reports.disabled || pickingOptionId !== null;

  const canExplain =
    canAsk &&
    !controlsDisabled &&
    !actionSession.sideChat.loading &&
    !actionSession.sideChat.paused;
  const explain = () => {
    if (!action || !canExplain) return;
    focusReply(true);
    void actionSession.sideChat.submitQuestion(explainActionQuestion(action, decisionLocale));
  };

  const snoozeAction = async (targetAction: Action, preset: SnoozePreset) => {
    if (controlsDisabled || !canSnoozeAction(targetAction)) return;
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
            void mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, {
              actionId: targetAction.id,
            })
              .then(() => {
                queue.go(targetAction.id);
                toastManager.add({
                  title: "Action back in inbox",
                  description: titleFor(targetAction),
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
    if (controlsDisabled) return;
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: targetAction.id });
      if (!queue.isCurrent()) return;
      toastManager.add({
        title: "Action back in inbox",
        description: titleFor(targetAction),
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

  const dismissAction = async (targetAction: Action) => {
    if (controlsDisabled || isRecoveryChoice(targetAction)) return;
    if (!queue.begin(targetAction)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: targetAction.id });
      actionSession.sideChat.clearAttached();
      if (!queue.isCurrent()) return;
      if (!canReopenAction({ ...targetAction, status: "dismissed" })) {
        toastManager.add({ title: "Action dismissed", description: titleFor(targetAction) });
        queue.advance();
        return;
      }
      const toastId = toastManager.add({
        title: "Action dismissed",
        description: titleFor(targetAction),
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
                toastManager.add({ title: "Action reopened", description: titleFor(targetAction) });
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

  // Orbit's parent Escape handler may be registered first after advancing the queue.
  // Leave editors (including dictation), dialogs and menus in charge of their own Escape.
  const exitDiscussion = useEffectEvent(() => focusReply(false));
  useEffect(() => {
    if (background || (!snoozeOpen && !resnoozeOpen && !(isOpenAction && asking))) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || shouldIgnoreEchoKey(event)) return;
      if (!snoozeOpen && !resnoozeOpen) {
        if (isEditableOrModalActive(event.target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        exitDiscussion();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      setSnoozeOpen(false);
      setResnoozeOpen(false);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [snoozeOpen, resnoozeOpen, background, asking, isOpenAction]);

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
    if (controlsDisabled && key.toLowerCase() !== "o") return;

    if (isOpenAction && (key === "r" || key === "R" || key === "/")) {
      event.preventDefault();
      focusReply(key === "/" && asking);
      return;
    }

    // 1-9: pick option i directly
    if (key.length === 1 && key >= "1" && key <= "9") {
      if (!canPickDirectOptions) return;
      const idx = Number.parseInt(key, 10) - 1;
      const opt = currentAction.options[idx];
      if (!opt) return;
      event.preventDefault();
      pickOptionWithBeat(opt.id);
      return;
    }

    // ArrowDown / ArrowUp: navigate options list
    if (key === "ArrowDown" || key === "ArrowUp") {
      const group = choicesRef.current;
      if (!canPickDirectOptions || !group || busy || pickingOptionId !== null) return;
      if (
        isInteractiveEnterTarget(event.target) &&
        !(event.target instanceof Node && group.contains(event.target))
      )
        return;
      const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>("button"));
      const delta = key === "ArrowDown" ? 1 : -1;
      const focused = buttons.findIndex((button) => button === document.activeElement);
      const start = focused >= 0 ? focused : highlightedIdx;
      for (let n = 1; n <= buttons.length; n++) {
        const index =
          ((start < 0 && delta < 0 ? 0 : start) + n * delta + buttons.length) % buttons.length;
        const button = buttons[index];
        if (!button || button.disabled) continue;
        event.preventDefault();
        button.focus({ preventScroll: true });
        button.scrollIntoView({ block: "nearest" });
        break;
      }
      return;
    }

    // A bare Enter cannot authorize a worker operation.
    if (key === "Enter") {
      if (isInteractiveEnterTarget(event.target)) {
        return;
      }
      if (!canPickDirectOptions) return;
      const chosen = currentAction.options[highlightedIdx];
      if (!chosen) return;
      event.preventDefault();
      pickOptionWithBeat(chosen.id);
      return;
    }

    // X: explain action inline inside AskFirst
    if (key === "x" || key === "X") {
      if (!canAsk) return;
      event.preventDefault();
      explain();
      return;
    }

    // E or S: toggle snooze menu
    if (key === "s" || key === "S" || key === "e" || key === "E") {
      if (!canSnoozeAction(currentAction)) return;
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
  const actionToneColor = ORBIT_TONE_COLORS[actionTone];
  const actionToneInk = ORBIT_TONE_INK_VARS[actionTone];
  const showSpine = !metrics.turn && metrics.W >= 1080;
  const stacked = metrics.turn || metrics.W < 720;
  const resolved = formatActionResolution(action, decisionLocale);
  const presentedAction = presentSystemActionCopy(action, decisionLocale, {
    confirmedConversationLocale,
  });
  const displayTitle = displayTitleFor(action);
  const summary = actionDetailSummary(
    action.source === "engine"
      ? { ...action, ask: displayTitle, summary: presentedAction.summary }
      : action,
  );
  const missingContext = missingActionContextNote(
    action,
    {
      canOpenThread: Boolean(openThread),
      canAsk,
    },
    decisionLocale,
  );

  // Ask first suspends option shortcuts, but their explanations remain visible.
  const showStandaloneRationale =
    !decision &&
    Boolean(action.recommendation?.rationale) &&
    !(showDirectOptions && recommendedOptionId !== null);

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
      data-stacked={stacked || undefined}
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
                                ? { color: ORBIT_TONE_INK_VARS["you"] }
                                : chk.tone === "bad"
                                  ? { color: ORBIT_TONE_INK_VARS["bad"] }
                                  : undefined
                          }
                        >
                          {isNow
                            ? actionKindLabel(action)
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
              <span className="text-xs font-medium text-muted-foreground">
                {space.isLoose ? "Workspace" : "Space"}
              </span>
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

      <div
        id="obStage"
        className={cn("ob-stage topbar-scroll-fade", stacked && "chat-composer-lane")}
      >
        {/* Left Scrollable Column: Meta Strip, Ask Title, Summary, Real EvidenceBlocks */}
        <div className="ob-stage-left">
          <div className="mx-auto w-full max-w-(--chat-content-max-width) space-y-5">
            <header className="ob-stage-hd space-y-3">
              {/* Kind Badge + Space / Goal / Thread Meta Strip */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
                <Badge variant={actionKindBadgeVariant(action.kind)}>
                  <ActionKindGlyph kind={action.kind} className="size-3" />
                  <span>{actionKindLabel(action)}</span>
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
                    <OrbitScopeIcon space={space} size={16} />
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
                {openThread ? (
                  <button
                    type="button"
                    onClick={openThread}
                    className="inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    style={{ padding: "2px 6px" }}
                  >
                    <MessageSquareIcon className="size-3 shrink-0" />
                    <span className="max-w-[28ch] truncate" title={threadTitle}>
                      {threadTitle}
                    </span>
                  </button>
                ) : null}

                {environment ? (
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                    <ServerIcon className="size-3 shrink-0" />
                    <span className="wrap-anywhere">{environment.name}</span>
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
              <h1 className="font-semibold text-balance wrap-anywhere text-foreground">
                {displayTitle}
              </h1>

              <ActionContinuation action={action} queue={queue} drafts={drafts} busy={busy} />

              {/* Summary Paragraph */}
              {summary ? (
                <p
                  className="max-w-[62ch] leading-relaxed whitespace-pre-wrap text-pretty wrap-anywhere text-muted-foreground"
                  style={{ fontSize: `clamp(0.95rem, ${(u * 1.8).toFixed(1)}px, 1.15rem)` }}
                >
                  {summary}
                </p>
              ) : missingContext ? (
                <p
                  role="note"
                  className="max-w-[62ch] text-sm leading-relaxed text-pretty text-muted-foreground/85"
                >
                  {missingContext}
                </p>
              ) : null}
              <AssistanceSession action={action} />
              {decision === "delivery" && <DeliverySource action={action} />}

              <ActionImpact action={action} />
              {reports.controls}

              {/* Standalone Echo Recommendation Rationale */}
              {showStandaloneRationale && action.recommendation ? (
                <div className="flex items-start gap-2 rounded-r-lg border-l-2 border-l-input bg-muted px-3.5 py-2.5 text-xs text-muted-foreground">
                  <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  <p className="leading-relaxed text-pretty">{action.recommendation.rationale}</p>
                </div>
              ) : null}
            </header>

            {stacked && isOpenAction && !asking && (hasSteps || hasOptions || decision) && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => {
                  const target = wizardRef.current ?? choicesRef.current;
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ block: "start" });
                }}
              >
                <ListChecksIcon className="size-3.5" />
                {hasSteps && !decision ? "Jump to questions" : "Jump to choices"}
              </Button>
            )}
            {/* Real Verified EvidenceBlocks */}
            {!reports.showingRecovery && action.evidence.length > 0 ? (
              <div className="pt-1">
                <EvidenceBlocks blocks={action.evidence} onOpenThread={openThread} />
              </div>
            ) : null}

            {/* Inline "Before you answer" side-chat thread (also visible read-only on past Actions for audit) */}
            {decision !== "manual" &&
              (!stacked ||
                asking ||
                actionSession.sideChat.history.length > 0 ||
                actionSession.sideChat.issue ||
                actionSession.sideChat.loading) && (
                <fieldset
                  data-orbit-action-answer=""
                  className="min-w-0"
                  disabled={controlsDisabled}
                >
                  <AskFirst
                    sideChat={actionSession.sideChat}
                    highlighted={asking}
                    readOnly={!canAsk}
                    canAttach={!decision}
                  />
                </fieldset>
              )}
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
                    canSavePermission={canSavePermission}
                    automation={automation}
                    disabled={controlsDisabled || asking || reports.recoveryDisabled}
                    onChoose={(optionId) => reports.onChoose(action, optionId)}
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
                    facts={workerFacts}
                    variant="orbit"
                    environmentId={action.environmentId}
                    threadId={action.threadId}
                  />
                </div>
              ) : hasOptions ? (
                <div
                  ref={choicesRef}
                  tabIndex={-1}
                  role="group"
                  aria-label="Choices"
                  className="flex flex-col gap-2.5"
                >
                  {action.options.map((opt, idx) => {
                    const isRecommended = opt.id === recommendedOptionId;
                    const isSelected = highlightedIdx === idx;
                    const isPicking = pickingOptionId === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={optionDisabled(opt)}
                        onFocus={() => setHighlightedId(opt.id)}
                        onBlur={() => setHighlightedId(null)}
                        aria-pressed={isSelected || isPicking}
                        className={cn(
                          "ob-choice",
                          (isSelected || isPicking) && "is-selected on",
                          isRecommended && "is-rec",
                          busy && !isPicking && "opacity-60",
                        )}
                        onClick={() => pickOptionWithBeat(opt.id)}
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
                              {localizeSystemOptionLabel(action, opt, decisionLocale, {
                                confirmedConversationLocale,
                              })}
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
                              style={{ color: ORBIT_TONE_INK_VARS["ok"] }}
                            >
                              <SparklesIcon className="size-3" />
                              <span>Recommended</span>
                            </span>
                          ) : null}

                          {optionDetailLines(action, opt).map((line) => (
                            <span
                              key={`${line.kind}:${line.text}`}
                              className="block text-xs leading-relaxed wrap-anywhere text-muted-foreground"
                            >
                              {line.kind === "recommendation" ? (
                                <span className="font-medium text-foreground/80">
                                  Why recommended:{" "}
                                </span>
                              ) : null}
                              {line.text}
                            </span>
                          ))}
                        </span>

                        {isPicking ? <Spinner size="sm" className="mt-1 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              ) : (
                /* No options and no steps -> calm hint pointing to Orbit's bottom floating composer */
                <div className="rounded-xl border border-border/70 bg-muted/35 px-4 py-3.5 text-sm leading-relaxed text-muted-foreground">
                  {canAsk
                    ? "Type your answer below or ask about it first."
                    : "Type your answer below."}
                </div>
              )}

              {/* Rule checkbox ("Do this yourself next time") + optional editable rule input */}
              {canSaveRule ? (
                <div className="space-y-2 rounded-xl border border-border/70 bg-muted/35 p-3">
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                    <Checkbox
                      checked={actionSession.saveRule}
                      disabled={controlsDisabled}
                      onCheckedChange={(checked) => {
                        const next = Boolean(checked);
                        actionSession.onSaveRuleChange(next);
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
                        ref={actionSession.ruleInputRef}
                        data-orbit-rule-input=""
                        size="compact"
                        aria-invalid={actionSession.ruleError}
                        placeholder={
                          suggestedRuleText || "Describe the rule for future similar situations…"
                        }
                        value={actionSession.ruleText}
                        disabled={controlsDisabled}
                        onChange={(e) => actionSession.onRuleTextChange(e.target.value)}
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
                    disabled={!canExplain}
                    onClick={explain}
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
                  disabled={controlsDisabled}
                  dueAt={orbitGoal?.dueAt ?? null}
                  action={action}
                  side="top"
                  align="end"
                  triggerRender={
                    <Button
                      ref={snoozeTriggerRef}
                      variant="ghost-muted"
                      size="sm"
                      disabled={controlsDisabled}
                      className="w-full justify-start gap-2.5"
                    />
                  }
                  onSelectPreset={(preset) => void snoozeAction(action, preset)}
                />

                {!isRecoveryChoice(action) && (
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    disabled={controlsDisabled}
                    onClick={() => void dismissAction(action)}
                    className="w-full justify-start gap-2.5"
                  >
                    <XIcon className="size-3.5 shrink-0" />
                    <span className="flex-1 text-left">Dismiss</span>
                  </Button>
                )}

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
                    <p className="text-sm font-semibold wrap-anywhere text-foreground">
                      {action.status === "snoozed"
                        ? `Snoozed${
                            action.snoozedUntil
                              ? ` · returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
                              : ""
                          }`
                        : action.status === "resolved"
                          ? resolved.headline
                          : action.status === "dismissed"
                            ? "Action dismissed"
                            : "Action expired"}
                    </p>
                    {action.status !== "resolved" || resolved.rationale ? (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {action.status === "snoozed"
                          ? "Wakes automatically if the thread changes, or wake it now to decide."
                          : action.status === "resolved"
                            ? resolved.rationale
                            : action.status === "dismissed"
                              ? "This Action was dismissed without sending an answer."
                              : "This Action is no longer active."}
                      </p>
                    ) : null}
                  </div>
                </div>

                {resolved.answers.length > 0 ? (
                  <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-xs">
                    {resolved.answers.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2"
                      >
                        <dt className="min-w-0 font-medium wrap-anywhere text-muted-foreground">
                          {entry.heading}
                          {action.steps.some(
                            (step) => step.id === entry.id && step.workerContext,
                          ) && (
                            <WorkerQuestionFacts
                              stepId={entry.id}
                              facts={workerFacts}
                              withOptions
                            />
                          )}
                        </dt>
                        <dd className="min-w-0 break-words whitespace-pre-wrap text-foreground">
                          {entry.answer}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}

                {reports.receipt}

                {action.resolution?.savedRule ? (
                  <div className="rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">
                      {historyLabels.savedRuleLabel}
                    </span>
                    <span className="text-muted-foreground">{action.resolution.savedRule}</span>
                  </div>
                ) : null}

                {decision !== "manual" && action.resolution?.sideChatNote ? (
                  <div className="rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">
                      {historyLabels.attachedContextLabel}
                    </span>
                    <span className="whitespace-pre-wrap text-muted-foreground">
                      {action.resolution.sideChatNote}
                    </span>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {action.status === "snoozed" ? (
                    <>
                      <Button
                        size="sm"
                        disabled={controlsDisabled}
                        onClick={() => void wakeAction(action)}
                      >
                        <span>Wake now</span>
                      </Button>
                      <SnoozeMenu
                        open={resnoozeOpen}
                        onOpenChange={setResnoozeOpen}
                        disabled={controlsDisabled}
                        dueAt={orbitGoal?.dueAt ?? null}
                        action={action}
                        side="top"
                        align="start"
                        triggerLabel="Change time"
                        triggerRender={
                          <Button variant="outline" size="sm" disabled={controlsDisabled} />
                        }
                        onSelectPreset={(preset) => void snoozeAction(action, preset)}
                      />
                    </>
                  ) : (
                    <ActionRecovery action={action} disabled={controlsDisabled} />
                  )}
                </div>
              </div>

              {openThreadButton ? (
                <div className="ob-tools border-t border-border/80 pt-2">{openThreadButton}</div>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {(canAsk || showComposer) && (
        <footer
          ref={attachComposerOverlay}
          data-follow-replies={
            !showDecision && actionSession.sideChat.history.length > 0 ? "" : undefined
          }
          className="chat-composer-lane ob-action-footer"
          data-orbit-voice=""
        >
          <FloatingComposerSurface expanded={showComposer} orbit>
            {!showComposer ? (
              <div className="flex min-h-11 items-center gap-1.5 p-1.5 ps-4">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
                  disabled={controlsDisabled}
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
                    disabled={controlsDisabled}
                    onClick={actionSession.sideChat.clearAttached}
                  >
                    <PaperclipIcon className="size-4 text-primary" />
                  </Button>
                )}
                <ActionModeToggle
                  asking={false}
                  onToggle={() => focusReply(true)}
                  disabled={controlsDisabled}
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
                    onToggle={canAsk ? () => focusReply(!asking) : undefined}
                    sideChat={actionSession.sideChat}
                    attachedNote={actionSession.attachedNote}
                    busy={busy || reports.loading || pickingOptionId !== null}
                    disabled={background || reports.disabled || (!asking && replyHeld)}
                    onAnswer={async (note) => {
                      await resolveAction(action, { note });
                    }}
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
