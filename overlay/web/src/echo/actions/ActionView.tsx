import { ActionImpact } from "./ActionImpact";
import { threadRouteState } from "../sidebar/threadRouteState";
import { SpaceIcon } from "../components/SpaceIcon";
import { useActionQueue, useRegisterDetailSnooze } from "./useActionOrigin";
import { ActionContinuation, DeliverySource } from "./ActionContinuation";
import {
  ECHO_RPC_METHODS,
  workerThreadTitle,
  type Action,
  type ActionId,
  type Space,
  type SpaceId,
  type GoalId,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  InboxIcon,
  LayoutDashboardIcon,
  PaperclipIcon,
  RotateCcwIcon,
  ServerIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { attachComposerOverlay } from "../components/composerOverlay";
import { useEcho } from "../EchoProvider";
import { EchoMark, shortAge } from "../components/EchoBrand";
import { PageHeader } from "../components/PageHeader";
import { Breadcrumb } from "../components/ScopePath";
import { ActionKindIcon, ActionTitleMenu } from "../components/TitleMenus";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { dispatchEchoKey, shouldIgnoreEchoKey } from "../echoKeys";
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  ComposerBanner,
  ComposerSurface,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Kbd,
  ScrollArea,
  SidebarInset,
  Skeleton,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  cn,
  toastManager,
  useMediaQuery,
  useSidebarMobile,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import {
  actionKindBadgeVariant,
  actionKindLabel,
  actionDetailSummary,
  formatActionResolution,
  formatSnoozedUntilLabel,
  acceptsActionReply,
  actionDecision,
  canReopenAction,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "./ActionView.logic";
import {
  AskFirst,
  explainActionQuestion,
  getActionSideChatSession,
  useActionSideChat,
} from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { SnoozeMenu } from "./SnoozeMenu";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { useActionPermissions } from "./useActionPermissions";
import { ActionModeToggle, ActionReply, useActionDrafts } from "./ActionReply";
import { StepWizard } from "./StepWizard";
import { useStepWizard } from "./useStepWizard";

function ActionOptionRadio({ checked }: { readonly checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/55 bg-background not-dark:bg-clip-padding dark:bg-input/32",
        checked ? "shadow-none" : "shadow-xs/5",
      )}
    >
      {checked ? (
        <span className="absolute -inset-px flex items-center justify-center rounded-full bg-primary before:size-1.5 before:rounded-full before:bg-primary-foreground" />
      ) : null}
    </span>
  );
}

function ActionTimeline({ children }: { readonly children: ReactNode }) {
  return (
    <ScrollArea
      data-action-scroll=""
      observeContent
      focusRing={false}
      viewportTabIndex={-1}
      className="topbar-scroll-fade min-h-0 flex-1"
    >
      <div className="chat-composer-lane w-full pb-(--echo-composer-inset)">{children}</div>
    </ScrollArea>
  );
}

function ActionViewSkeleton() {
  return (
    <div className="mx-auto max-w-(--chat-content-max-width) space-y-6 pt-8 pb-20">
      <div className="flex items-center gap-2.5">
        <Skeleton shape="pill" className="h-5 w-20" />
        <Skeleton shape="block" className="h-4 w-24" />
        <Skeleton shape="block" className="h-4 w-28" />
      </div>
      <div className="space-y-2.5">
        <Skeleton shape="block" className="h-8 w-3/4" />
        <Skeleton shape="block" className="h-4 w-full max-w-[540px]" />
        <Skeleton shape="block" className="h-4 w-2/3 max-w-[420px]" />
      </div>
      <Skeleton shape="card" className="h-44 w-full" />
      <Skeleton shape="card" className="h-28 w-full" />
    </div>
  );
}

function PagerPreviewCard({
  directionLabel,
  shortcutKey,
  action,
  space,
}: {
  readonly directionLabel: string;
  readonly shortcutKey: "K" | "J";
  readonly action: Action;
  readonly space: Space | null;
}) {
  const age = shortAge(action.createdAt);
  return (
    <div className="space-y-2 p-1">
      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span className="font-medium">{directionLabel}</span>
        <Kbd variant="outline">{shortcutKey}</Kbd>
      </div>
      <div className="space-y-1.5 rounded-lg border border-border bg-card p-2.5">
        <div className="flex items-center gap-1.5">
          <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
            <ActionKindIcon kind={action.kind} className="size-3" />
            <span>{actionKindLabel(action)}</span>
          </Badge>
          {space ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
              <SpaceIcon space={space} size={14} />
              <span className="truncate">{space.name}</span>
            </span>
          ) : null}
          {age ? (
            <span className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
              {age}
            </span>
          ) : null}
        </div>
        <p className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
          {action.ask}
        </p>
      </div>
    </div>
  );
}

function ActionPager({
  openActions,
  queueLabel,
  activeIndex,
  spaces,
  onNavigateAction,
}: {
  readonly openActions: ReadonlyArray<Action>;
  readonly queueLabel: string;
  readonly activeIndex: number;
  readonly spaces: ReadonlyMap<SpaceId, Space>;
  readonly onNavigateAction: (actionId: ActionId) => void;
}) {
  const prevAction = activeIndex > 0 ? (openActions[activeIndex - 1] ?? null) : null;
  const nextAction =
    activeIndex >= 0 && activeIndex < openActions.length - 1
      ? (openActions[activeIndex + 1] ?? null)
      : null;

  const prevSpace = prevAction?.spaceId ? (spaces.get(prevAction.spaceId) ?? null) : null;
  const nextSpace = nextAction?.spaceId ? (spaces.get(nextAction.spaceId) ?? null) : null;

  return (
    <div
      role="group"
      aria-label={`Action ${activeIndex + 1} of ${openActions.length} · ${queueLabel}`}
      className="inline-flex items-center gap-0.5"
    >
      <Tooltip disabled={!prevAction}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              disabled={!prevAction}
              aria-label={prevAction ? `Previous action: ${prevAction.ask}` : "Previous action"}
              aria-keyshortcuts="K"
              onClick={() => {
                if (prevAction) onNavigateAction(prevAction.id);
              }}
            />
          }
        >
          <ChevronLeftIcon className="size-3.5" />
        </TooltipTrigger>
        {prevAction ? (
          <TooltipPopup side="bottom" align="end" sideOffset={8} className="w-[280px]">
            <PagerPreviewCard
              directionLabel={`Previous · ${queueLabel}`}
              shortcutKey="K"
              action={prevAction}
              space={prevSpace}
            />
          </TooltipPopup>
        ) : null}
      </Tooltip>

      <span className="px-1 text-xs text-muted-foreground tabular-nums select-none">
        <strong className="font-medium text-foreground">{activeIndex + 1}</strong> of{" "}
        {openActions.length}
      </span>

      <Tooltip disabled={!nextAction}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              disabled={!nextAction}
              aria-label={nextAction ? `Next action: ${nextAction.ask}` : "Next action"}
              aria-keyshortcuts="J"
              onClick={() => {
                if (nextAction) onNavigateAction(nextAction.id);
              }}
            />
          }
        >
          <ChevronRightIcon className="size-3.5" />
        </TooltipTrigger>
        {nextAction ? (
          <TooltipPopup side="bottom" align="end" sideOffset={8} className="w-[280px]">
            <PagerPreviewCard
              directionLabel={`Next · ${queueLabel}`}
              shortcutKey="J"
              action={nextAction}
              space={nextSpace}
            />
          </TooltipPopup>
        ) : null}
      </Tooltip>
    </div>
  );
}

export function ActionView({ selectedActionId }: { readonly selectedActionId: ActionId }) {
  const { state, activeHostEnvironmentId } = useEcho();
  const { modalOpen } = useShownWorkspacePathname();
  const initialActionId = state.actions.get(selectedActionId)?.id ?? null;

  return (
    <ActionViewContent
      key={JSON.stringify([
        activeHostEnvironmentId,
        selectedActionId,
        initialActionId,
        state.actions.get(selectedActionId)?.payloadDigest,
      ])}
      initialActionId={initialActionId}
      selectedActionId={selectedActionId}
      background={modalOpen}
    />
  );
}

function ActionViewContent({
  initialActionId,
  selectedActionId,
  background,
}: {
  readonly initialActionId: ActionId | null;
  readonly selectedActionId: ActionId;
  readonly background: boolean;
}) {
  const { state, isInitialLoading: isLoading, mutate, activeHostEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const location = useLocation();
  const { isMobile } = useSidebarMobile();
  const shortViewport = useMediaQuery("(max-height: 34rem)");

  const activeAction = state.actions.get(selectedActionId) ?? null;
  const drafts = useActionDrafts(activeAction);
  const wizardRef = useRef<HTMLDivElement>(null);
  const [askMode, setAskMode] = useState(false);
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);
  const [attachedSideChatNote, setAttachedSideChatNote] = useState<string | null>(() => {
    if (!initialActionId) return null;
    const session = getActionSideChatSession(activeHostEnvironmentId, initialActionId);
    if (!session?.attachedId) return null;
    return session.history.find((item) => item.id === session.attachedId)?.answer ?? null;
  });
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [resnoozeOpen, setResnoozeOpen] = useState(false);
  // On phones an open tray can cover the question. Follow the layout until the user toggles it.
  const [expandedOverride, setOptionsExpanded] = useState<boolean>();
  const optionsExpanded = expandedOverride ?? !isMobile;
  const [showEvidence, setShowEvidence] = useState(true);
  const [busy, setBusy] = useState(false);

  const ruleInputRef = useRef<HTMLInputElement>(null);
  const askSectionRef = useRef<HTMLElement | null>(null);
  const optionsBeforeAskRef = useRef(true);
  const pickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queue = useActionQueue(activeAction, "standard");
  const openActions = queue.actions;
  const missingSelectedAction = !isLoading && !activeAction;
  const thread = useT3ThreadShells().find(
    (item) =>
      item.environmentId === activeAction?.environmentId && item.id === activeAction?.threadId,
  );
  const project = useT3Projects().find(
    (item) => item.environmentId === thread?.environmentId && item.id === thread?.projectId,
  );

  useEffect(() => {
    return () => {
      if (pickTimerRef.current !== null) {
        clearTimeout(pickTimerRef.current);
        pickTimerRef.current = null;
      }
    };
  }, []);

  const activeSpace = activeAction?.spaceId
    ? (state.spaces.get(activeAction.spaceId) ?? null)
    : null;

  const linkedCheck = activeAction?.checkId
    ? (state.checks.get(activeAction.checkId) ?? null)
    : null;
  const linkedGoal = linkedCheck ? (state.goals.get(linkedCheck.goalId) ?? null) : null;

  const environment = activeAction?.environmentId
    ? (state.environments.get(activeAction.environmentId) ?? null)
    : null;

  const activeIndex = activeAction ? openActions.findIndex((a) => a.id === activeAction.id) : -1;
  const showPager = openActions.length >= 2 && activeIndex >= 0;

  const isOpenAction = activeAction !== null && activeAction.status === "open";
  const decision = actionDecision(activeAction);
  const { canAsk, canSaveRule, canSavePermission } = useActionPermissions(activeAction);
  const summary = activeAction ? actionDetailSummary(activeAction) : "";
  const isSingleStepOpen = isOpenAction && !decision && activeAction.steps.length === 0;
  const isMultiStepOpen = isOpenAction && !decision && activeAction.steps.length > 0;
  const optionCount = activeAction?.options.length ?? 0;
  const optionSummary = `${optionCount} ${optionCount === 1 ? "option" : "options"}`;

  const sideChat = useActionSideChat({
    actionId: activeAction?.id ?? null,
    attachedNote: attachedSideChatNote,
    onAttachNote: setAttachedSideChatNote,
    onAnswered: drafts.clearSentQuestion,
  });

  const enterAskMode = () => {
    if (!canAsk) return;
    wizard.cancelPick();
    if (!askMode) {
      optionsBeforeAskRef.current = optionsExpanded;
      if (isSingleStepOpen && optionsExpanded) {
        setOptionsExpanded(false);
      }
      setAskMode(true);
    }
    requestAnimationFrame(() => {
      askSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      drafts.inputRef.current?.focus();
    });
  };

  const exitAskMode = (focusComposer = false) => {
    if (askMode) {
      setAskMode(false);
      if (isSingleStepOpen && optionsBeforeAskRef.current) {
        setOptionsExpanded(true);
      }
    }
    if (focusComposer) {
      requestAnimationFrame(() => {
        if (drafts.inputRef.current) drafts.inputRef.current.focus();
        else wizardRef.current?.focus();
      });
    }
  };

  const toggleAskMode = () => {
    if (askMode) {
      exitAskMode(true);
    } else {
      enterAskMode();
    }
  };

  const recommendedOptionId = activeAction ? resolveRecommendedOptionId(activeAction) : null;
  const recommendedOption =
    activeAction && recommendedOptionId
      ? (activeAction.options.find((o) => o.id === recommendedOptionId) ?? null)
      : null;
  const enterOptionId = isSingleStepOpen
    ? (recommendedOptionId ?? activeAction?.options[0]?.id ?? null)
    : null;

  const resolved = formatActionResolution(activeAction);

  const openBoard = queue.leave;

  const openThreadForAction = (action: Action | null) => {
    if (!action?.environmentId || !action.threadId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      state: threadRouteState(queue.origin.spaceId),
      params: { environmentId: action.environmentId, threadId: action.threadId },
    });
  };

  const openGoalForAction = (spaceId: SpaceId, goalId: GoalId) => {
    void navigate({
      to: "/echo/spaces/$spaceId/goals/$goalId",
      params: { spaceId, goalId },
    });
  };

  const validateRuleSelection = (
    action: Action,
  ): { readonly ok: boolean; readonly text: string } => {
    if (!saveAsRule || !canSaveRule) {
      return { ok: true, text: "" };
    }
    const resolvedRule = ruleText.trim() || action.recommendation?.suggestedRule?.trim() || "";
    if (!resolvedRule) {
      setRuleError(true);
      requestAnimationFrame(() => ruleInputRef.current?.focus());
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

  const resolveAction = async (
    action: Action,
    payload: {
      readonly optionId?: string;
      readonly answers?: Record<string, string>;
      readonly note?: string;
    },
  ) => {
    if (busy || !acceptsActionReply(action, payload)) return;
    const ruleCheck = validateRuleSelection(action);
    if (!ruleCheck.ok) {
      setPickingOptionId(null);
      return;
    }

    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      const resolution = {
        ...payload,
        ...(!decision && attachedSideChatNote ? { sideChatNote: attachedSideChatNote } : {}),
      };
      const saved = await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution,
        ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
      });
      if (!queue.isCurrent()) return;
      drafts.clearAnswer();
      setSaveAsRule(false);
      setRuleText("");
      setRuleError(false);
      sideChat.clearAttached();
      setPickingOptionId(null);

      if (!canReopenAction(saved)) {
        toastManager.add(
          saved.deliveryId
            ? { title: "Answer saved", description: "Echo is tracking delivery to the worker." }
            : { title: "Decision recorded", description: action.ask, type: "success" },
        );
        queue.advance();
        return;
      }
      const toastId = toastManager.add({
        title: "Action resolved",
        description: action.ask,
        type: "success",
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
              actionId: action.id,
              sendUndoToThread: Boolean(action.undo?.instruction),
            })
              .then(() => {
                queue.go(action.id);
                toastManager.add({ title: "Action reopened", description: action.ask });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't save change",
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
    activeAction,
    drafts,
    !isMultiStepOpen || busy || background || askMode,
    (target, answers) => resolveAction(target, { answers }),
  );
  const showComposer =
    isOpenAction &&
    ((canAsk && askMode) || isSingleStepOpen || (!decision && wizard.editor !== null));

  const pickOptionWithBeat = (action: Action, optionId: string) => {
    if (busy || pickingOptionId !== null) return;
    const ruleCheck = validateRuleSelection(action);
    if (!ruleCheck.ok) return;

    if (pickTimerRef.current !== null) {
      clearTimeout(pickTimerRef.current);
    }
    setPickingOptionId(optionId);
    pickTimerRef.current = setTimeout(() => {
      pickTimerRef.current = null;
      void resolveAction(action, { optionId });
    }, 180);
  };

  const snoozeAction = async (action: Action, preset: SnoozePreset) => {
    if (busy) return;
    const wasSnoozed = action.status === "snoozed";
    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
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
            void mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: action.id })
              .then(() => {
                queue.go(action.id);
                toastManager.add({ title: "Action back in inbox", description: action.ask });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't save change",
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
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      queue.end();
      setBusy(false);
    }
  };

  useRegisterDetailSnooze(snoozeAction);

  const wakeAction = async (action: Action) => {
    if (busy) return;
    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: action.id });
      if (!queue.isCurrent()) return;
      toastManager.add({
        title: "Action back in inbox",
        description: action.ask,
        type: "success",
      });
    } catch (err) {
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

  const dismissAction = async (action: Action) => {
    if (busy) return;
    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: action.id });
      if (!queue.isCurrent()) return;
      if (!canReopenAction({ ...action, status: "dismissed" })) {
        toastManager.add({ title: "Action dismissed", description: action.ask });
        queue.advance();
        return;
      }
      const toastId = toastManager.add({
        title: "Action dismissed",
        description: action.ask,
        actionProps: {
          children: "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
              actionId: action.id,
              sendUndoToThread: false,
            })
              .then(() => {
                queue.go(action.id);
                toastManager.add({ title: "Action reopened", description: action.ask });
              })
              .catch((undoErr) => {
                toastManager.add({
                  title: "Couldn't save change",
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
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      queue.end();
      setBusy(false);
    }
  };

  const reopenHandledAction = async (action: Action, sendUndoToThread: boolean) => {
    if (busy) return;
    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
        actionId: action.id,
        sendUndoToThread,
      });
      if (!queue.isCurrent()) return;
      toastManager.add({
        title: sendUndoToThread ? "Undone and reopened" : "Action reopened",
        description: action.ask,
      });
    } catch (err) {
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

  const askMeNextTime = async (action: Action) => {
    if (busy || !action.spaceId) return;
    if (!queue.begin(action)) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.rulesCreate, {
        spaceId: action.spaceId,
        text: `Ask me before handling: ${action.ask}`,
      });
      if (!queue.isCurrent()) return;
      toastManager.add({
        title: "Echo will ask you next time",
        description: "Added to this space's learned rules.",
        type: "success",
      });
    } catch (err) {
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

  const canPickDirectOptions =
    !askMode && isSingleStepOpen && activeAction !== null && activeAction.options.length > 0;
  const canOpenThread = Boolean(activeAction?.environmentId && activeAction?.threadId);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (snoozeOpen || resnoozeOpen) {
      if (
        !shouldIgnoreEchoKey(event) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        /^[es]$/iu.test(event.key)
      ) {
        event.preventDefault();
        setSnoozeOpen(false);
        setResnoozeOpen(false);
      }
      return;
    }
    const handled = dispatchEchoKey(event, location.pathname, {
      onNextAction:
        activeIndex >= 0 && activeIndex < openActions.length - 1
          ? () => queue.go(openActions[activeIndex + 1]!.id)
          : undefined,
      onPrevAction: activeIndex > 0 ? () => queue.go(openActions[activeIndex - 1]!.id) : undefined,
      onPickOption:
        canPickDirectOptions && activeAction
          ? (index) => {
              const option = activeAction.options[index];
              if (option) pickOptionWithBeat(activeAction, option.id);
            }
          : undefined,
      onConfirmRecommended:
        canPickDirectOptions && activeAction && enterOptionId
          ? () => pickOptionWithBeat(activeAction, enterOptionId)
          : undefined,
      onFocusReply: isOpenAction ? () => exitAskMode(true) : undefined,
      onToggleAskFirst: canAsk ? toggleAskMode : undefined,
      onExplainAction:
        canAsk && activeAction
          ? () => {
              enterAskMode();
              void sideChat.submitQuestion(explainActionQuestion(activeAction));
            }
          : undefined,
      onSnooze: isOpenAction
        ? () => setSnoozeOpen(true)
        : activeAction?.status === "snoozed"
          ? () => setResnoozeOpen(true)
          : undefined,
      onOpenThread: canOpenThread ? () => openThreadForAction(activeAction) : undefined,
    });
    if (handled) event.preventDefault();
  });

  useEffect(() => {
    if (background) return;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [background]);

  const handleToggleSaveRule = (checked: boolean) => {
    setSaveAsRule(checked);
    setRuleError(false);
    if (checked && !activeAction?.recommendation?.suggestedRule) {
      requestAnimationFrame(() => ruleInputRef.current?.focus());
    }
  };

  const breadcrumbLeft = (
    <Breadcrumb
      ariaLabel="Action path"
      space={activeSpace ?? (activeAction?.spaceId ? undefined : null)}
      label={activeAction?.ask ?? (missingSelectedAction ? "Not found" : "Actions")}
      icon={<InboxIcon />}
      current={
        activeAction && (
          <ActionTitleMenu action={activeAction} actions={queue.actions} onSelect={queue.go} />
        )
      }
    />
  );

  const pager = showPager ? (
    <ActionPager
      openActions={openActions}
      activeIndex={activeIndex}
      spaces={state.spaces}
      queueLabel={queue.label}
      onNavigateAction={queue.go}
    />
  ) : undefined;

  // Fallback recommendation rationale only when it cannot be embedded inside a recommended option row
  const showStandaloneRationale =
    !decision &&
    Boolean(activeAction?.recommendation?.rationale) &&
    !(isSingleStepOpen && recommendedOption !== null);

  // On short screens the choices scroll with the evidence so the reply
  // field, context controls and a readable portion of the page all fit.
  const optionRows =
    isSingleStepOpen && activeAction.options.length > 0 ? (
      <div role="group" aria-label="Action options">
        {activeAction.options.map((opt, idx) => {
          const isRecommended = opt.id === recommendedOptionId;
          const isPicking = pickingOptionId === opt.id;
          const subtitle = isRecommended
            ? activeAction.recommendation?.rationale ||
              (opt.hint && opt.hint !== opt.label ? opt.hint : null)
            : opt.hint && opt.hint !== opt.label
              ? opt.hint
              : null;

          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={isPicking}
              disabled={busy || (pickingOptionId !== null && !isPicking)}
              onClick={() => pickOptionWithBeat(activeAction, opt.id)}
              className={cn(
                "group flex w-full cursor-pointer items-start gap-2.5 rounded-md bg-transparent py-1.5 text-start outline-none transition-colors hover:bg-muted/30 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-50",
                shortViewport ? "px-2" : "ps-2 sm:ps-1.5",
                isPicking && "bg-muted/30 text-foreground",
              )}
            >
              <span className="pointer-events-none flex h-5 shrink-0 items-center">
                <ActionOptionRadio checked={isPicking} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
                    {opt.label}
                  </span>
                  {isRecommended ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
                      <SparklesIcon className="size-3" />
                      <span>Recommended</span>
                    </span>
                  ) : null}
                </span>
                {subtitle ? (
                  <span className="text-2xs leading-relaxed text-pretty wrap-anywhere text-muted-foreground">
                    {subtitle}
                  </span>
                ) : null}
              </div>
              {idx < 9 ? (
                <span className="flex h-5 shrink-0 items-center">
                  <Kbd className="tabular-nums">{idx + 1}</Kbd>
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    ) : null;

  return (
    <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
      <PageHeader space={activeSpace} left={breadcrumbLeft} right={isMobile ? null : pager} />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ActionTimeline>
          {isLoading ? (
            <ActionViewSkeleton />
          ) : missingSelectedAction ? (
            <div className="flex min-h-[60vh] items-center justify-center px-6">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Action not found</EmptyTitle>
                  <EmptyDescription>This Action may have expired or been removed.</EmptyDescription>
                </EmptyHeader>
                <div className="flex items-center gap-2">
                  {openActions[0] ? (
                    <Button size="sm" onClick={() => queue.go(openActions[0]!.id)}>
                      Open next Action
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" onClick={openBoard}>
                    <LayoutDashboardIcon className="size-3.5" />
                    <span>{queue.available ? "Return" : "Return to Root"}</span>
                  </Button>
                </div>
              </Empty>
            </div>
          ) : (
            <div
              className={cn(
                "mx-auto max-w-(--chat-content-max-width) pt-8",
                isOpenAction ? "pb-4" : "pb-20",
              )}
            >
              {!activeAction ? (
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-card p-5 sm:flex-nowrap">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success/15 text-success-foreground">
                    <CheckCircle2Icon className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h1 className="text-sm font-semibold text-foreground">All clear</h1>
                    <p className="mt-0.5 text-sm leading-relaxed text-pretty text-muted-foreground">
                      No open Actions need your call right now. Echo watches your threads and brings
                      approvals, questions, reviews, and failures here automatically.
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={openBoard}>
                    <LayoutDashboardIcon className="size-3.5" />
                    <span>{queue.available ? "Return" : "Return to Root"}</span>
                    <Kbd variant="outline">B</Kbd>
                  </Button>
                </div>
              ) : (
                <article>
                  {/* Context Facts Strip (consistent <Badge> usage) */}
                  <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
                    <Badge variant={actionKindBadgeVariant(activeAction.kind)}>
                      <ActionKindIcon kind={activeAction.kind} className="size-3" />
                      <span>{actionKindLabel(activeAction)}</span>
                    </Badge>

                    {activeAction.status === "snoozed" ? (
                      <Badge variant="secondary">Snoozed</Badge>
                    ) : activeAction.status !== "open" ? (
                      <Badge variant={activeAction.status === "resolved" ? "success" : "secondary"}>
                        {activeAction.status === "resolved"
                          ? activeAction.resolvedBy === "echo"
                            ? "Handled for you"
                            : "Resolved"
                          : activeAction.status === "dismissed"
                            ? "Dismissed"
                            : "Expired"}
                      </Badge>
                    ) : null}

                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <ClockIcon className="size-3.5 shrink-0" />
                      <span>
                        {activeAction.status === "open"
                          ? `Waiting ${shortAge(activeAction.createdAt) || "now"}`
                          : activeAction.status === "snoozed"
                            ? activeAction.snoozedUntil
                              ? `Returns ${formatSnoozedUntilLabel(activeAction.snoozedUntil)}`
                              : "Snoozed"
                            : activeAction.status === "resolved"
                              ? `${activeAction.resolvedBy === "echo" ? "Handled" : "Resolved"} ${shortAge(activeAction.resolvedAt ?? activeAction.createdAt) || "just now"}`
                              : activeAction.status === "dismissed"
                                ? `Dismissed ${shortAge(activeAction.resolvedAt ?? activeAction.createdAt) || "just now"}`
                                : `Expired ${shortAge(activeAction.resolvedAt ?? activeAction.createdAt) || "just now"}`}
                      </span>
                    </span>

                    {isMobile && pager ? <div className="ml-auto flex">{pager}</div> : null}

                    {environment ? (
                      <span
                        className="inline-flex min-w-0 max-w-full items-center gap-1"
                        title={environment.name}
                      >
                        <ServerIcon className="size-3.5 shrink-0" />
                        <span className="truncate">{environment.name}</span>
                      </span>
                    ) : null}

                    {project ? (
                      <span className="max-w-48 truncate" title={project.title}>
                        {project.title}
                      </span>
                    ) : null}
                    {linkedCheck && linkedGoal ? (
                      <button
                        type="button"
                        onClick={() => openGoalForAction(linkedGoal.spaceId, linkedGoal.id)}
                        title={`${linkedGoal.title} · ${linkedCheck.text}`}
                        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <TargetIcon className="size-3.5 shrink-0" />
                        <span className="max-w-[240px] truncate">
                          {linkedGoal.title} · {linkedCheck.text}
                        </span>
                      </button>
                    ) : null}

                    {canOpenThread ? (
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        title={
                          workerThreadTitle(thread?.title, activeAction.threadId) ?? "Open thread"
                        }
                        className="min-w-0 max-w-full"
                        onClick={() => openThreadForAction(activeAction)}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                        <span className="max-w-[40ch] truncate">
                          {workerThreadTitle(thread?.title, activeAction.threadId) ?? "Open thread"}
                        </span>
                        <Kbd variant="outline">O</Kbd>
                      </Button>
                    ) : null}
                  </div>

                  {/* Ask Headline */}
                  <h1 className="text-2xl leading-[1.16] font-semibold tracking-[-0.024em] text-balance wrap-anywhere text-foreground sm:text-[30px]">
                    {activeAction.ask}
                  </h1>

                  <ActionContinuation
                    action={activeAction}
                    queue={queue}
                    drafts={drafts}
                    busy={busy}
                  />

                  {/* Summary */}
                  {summary ? (
                    <p className="mt-2.5 max-w-[64ch] text-[15px] leading-relaxed whitespace-pre-wrap text-pretty wrap-anywhere text-muted-foreground">
                      {summary}
                    </p>
                  ) : null}
                  {decision === "delivery" && <DeliverySource action={activeAction} />}

                  {activeAction.source === "engine" &&
                  activeAction.sourceRef === "worker-model" &&
                  activeAction.spaceId ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-4"
                      onClick={() =>
                        void navigate({
                          to: "/settings/spaces",
                          search: { spaceId: activeAction.spaceId ?? undefined },
                          hash: "space-worker-model",
                        })
                      }
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      Open worker model settings
                    </Button>
                  ) : null}

                  <ActionImpact action={activeAction} />

                  {/* Standalone Echo rationale callout */}
                  {showStandaloneRationale && activeAction.recommendation ? (
                    <div className="mt-4 flex items-start gap-2 rounded-r-lg border-l-2 border-l-input bg-muted px-3.5 py-2.5 text-xs text-muted-foreground">
                      <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                      <p className="leading-relaxed text-pretty">
                        {activeAction.recommendation.rationale}
                      </p>
                    </div>
                  ) : null}

                  {/* Snoozed banner */}
                  {activeAction.status === "snoozed" ? (
                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">
                            Action snoozed
                            {activeAction.snoozedUntil
                              ? ` · returns ${formatSnoozedUntilLabel(activeAction.snoozedUntil)}`
                              : ""}
                          </p>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            Wakes automatically if the thread changes, or wake it now to answer.
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() => void wakeAction(activeAction)}
                        >
                          Wake now
                        </Button>
                        <SnoozeMenu
                          open={resnoozeOpen}
                          onOpenChange={setResnoozeOpen}
                          disabled={busy}
                          dueAt={linkedGoal?.dueAt ?? null}
                          environmentId={activeAction.environmentId}
                          side="bottom"
                          align="end"
                          triggerLabel="Change time"
                          triggerRender={<Button variant="outline" size="xs" disabled={busy} />}
                          onSelectPreset={(preset) => void snoozeAction(activeAction, preset)}
                        />
                      </div>
                    </div>
                  ) : null}

                  {/* Dismissed / Expired banner */}
                  {activeAction.status === "dismissed" || activeAction.status === "expired" ? (
                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">
                            {activeAction.status === "dismissed"
                              ? "Action dismissed"
                              : "Action expired"}
                          </p>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {activeAction.status === "dismissed"
                              ? "This Action was dismissed without sending an answer."
                              : "This Action is no longer active."}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {activeAction.status === "dismissed" && canReopenAction(activeAction) ? (
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={busy}
                            onClick={() => void reopenHandledAction(activeAction, false)}
                          >
                            <RotateCcwIcon className="size-3" />
                            <span>Reopen</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Resolved banner (including "Handled for you" and multi-step answers) */}
                  {activeAction.status === "resolved" ? (
                    <div className="mt-6 space-y-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          {activeAction.resolvedBy === "echo" ? (
                            <EchoMark size={16} className="mt-0.5 shrink-0" />
                          ) : (
                            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="font-medium wrap-anywhere text-foreground">
                                {resolved.headline}
                              </p>
                              {activeAction.undo?.undoneAt ? (
                                <Badge variant="warning" size="sm">
                                  Undone
                                </Badge>
                              ) : null}
                            </div>
                            {resolved.rationale ? (
                              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                                {resolved.rationale}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        {canReopenAction(activeAction) && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            {activeAction.resolvedBy === "echo" ? (
                              <>
                                {!activeAction.undo?.undoneAt ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    disabled={busy}
                                    onClick={() =>
                                      void reopenHandledAction(
                                        activeAction,
                                        Boolean(activeAction.undo?.instruction),
                                      )
                                    }
                                  >
                                    <RotateCcwIcon className="size-3" />
                                    <span>Undo</span>
                                  </Button>
                                ) : null}
                                {activeAction.spaceId !== null ? (
                                  <Button
                                    variant="ghost-muted"
                                    size="xs"
                                    disabled={busy}
                                    onClick={() => void askMeNextTime(activeAction)}
                                  >
                                    Ask me next time
                                  </Button>
                                ) : null}
                              </>
                            ) : (
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={busy}
                                onClick={() => void reopenHandledAction(activeAction, false)}
                              >
                                <RotateCcwIcon className="size-3" />
                                <span>Reopen</span>
                              </Button>
                            )}
                          </div>
                        )}
                      </div>

                      {resolved.answers.length > 0 ? (
                        <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-xs">
                          {resolved.answers.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2"
                            >
                              <dt className="font-medium text-muted-foreground">{entry.heading}</dt>
                              <dd className="min-w-0 break-words whitespace-pre-wrap text-foreground">
                                {entry.answer}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}

                      {activeAction.resolution?.savedRule ? (
                        <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                          <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                          <div className="min-w-0 flex-1">
                            <span className="font-medium text-foreground">Saved rule: </span>
                            <span className="text-muted-foreground">
                              {activeAction.resolution.savedRule}
                            </span>
                          </div>
                        </div>
                      ) : null}

                      {decision !== "manual" && activeAction.resolution?.sideChatNote ? (
                        <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/60 px-3 py-2 text-xs">
                          <PaperclipIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <span className="font-medium text-foreground">Attached context: </span>
                            <span className="whitespace-pre-wrap text-muted-foreground">
                              {activeAction.resolution.sideChatNote}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {isOpenAction &&
                    decision === "permission" &&
                    activeAction.evidence.length > 0 && (
                      <div className="mt-4">
                        <EvidenceBlocks
                          blocks={activeAction.evidence}
                          onOpenThread={
                            canOpenThread ? () => openThreadForAction(activeAction) : undefined
                          }
                        />
                      </div>
                    )}
                  {isOpenAction && decision ? (
                    <div
                      ref={wizardRef}
                      tabIndex={-1}
                      className="mt-6 scroll-mt-4 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <ActionDecisionPanel
                        action={activeAction}
                        canSavePermission={canSavePermission}
                        disabled={busy || background || askMode}
                        onChoose={(optionId) => void resolveAction(activeAction, { optionId })}
                        onOpenThread={() => openThreadForAction(activeAction)}
                      />
                    </div>
                  ) : null}

                  {/* Multi-Step Wizard */}
                  {isMultiStepOpen ? (
                    <div
                      ref={wizardRef}
                      tabIndex={-1}
                      aria-label="Answer questions"
                      role="group"
                      className="mt-6 scroll-mt-4 rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <StepWizard
                        wizard={wizard}
                        environmentId={activeAction.environmentId}
                        threadId={activeAction.threadId}
                      />
                    </div>
                  ) : null}

                  {/* Evidence Section — sits cleanly in the scrollable reading stage above docked options */}
                  {activeAction.evidence.length > 0 &&
                  !(isOpenAction && decision === "permission") ? (
                    <section className="mt-7">
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          Evidence{" "}
                          <span className="text-muted-foreground/75 tabular-nums">
                            ({activeAction.evidence.length})
                          </span>
                        </h2>
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          onClick={() => setShowEvidence((v) => !v)}
                        >
                          <span>{showEvidence ? "Hide" : "Show"}</span>
                        </Button>
                      </div>
                      {showEvidence ? (
                        <EvidenceBlocks
                          blocks={activeAction.evidence}
                          onOpenThread={
                            canOpenThread ? () => openThreadForAction(activeAction) : undefined
                          }
                        />
                      ) : null}
                    </section>
                  ) : null}

                  {/* Inline "Before you answer" side-chat thread (also visible read-only on past Actions for full audit) */}
                  {decision !== "manual" && (
                    <AskFirst
                      sideChat={sideChat}
                      highlighted={askMode}
                      readOnly={!canAsk}
                      canAttach={!decision}
                      sectionRef={askSectionRef}
                    />
                  )}
                  {shortViewport && optionRows && !askMode ? (
                    <ComposerBanner.Root detached variant="info" className="mt-4">
                      <ComposerBanner.Body className="px-2 py-1 sm:ps-2">
                        {optionRows}
                      </ComposerBanner.Body>
                    </ComposerBanner.Root>
                  ) : null}
                </article>
              )}
            </div>
          )}
        </ActionTimeline>

        {isOpenAction && activeAction ? (
          <footer
            ref={attachComposerOverlay}
            data-action-footer=""
            data-follow-replies={isSingleStepOpen ? "" : undefined}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
          >
            <div className="chat-composer-lane w-full">
              <ComposerSurface.Shell contextRow className="pointer-events-auto">
                {showComposer ? (
                  <ComposerSurface.Host>
                    <div className="relative z-10">
                      {/* Attached Options Tray (single-step open actions with options) */}
                      {!shortViewport && optionRows ? (
                        <ComposerBanner.Attachment>
                          <ComposerBanner.Root variant="info">
                            <Collapsible
                              data-echo-action-options=""
                              open={optionsExpanded}
                              onOpenChange={setOptionsExpanded}
                            >
                              <CollapsibleTrigger
                                render={<ComposerBanner.Row render={<button type="button" />} />}
                                className="px-4 py-1.5"
                              >
                                <ComposerBanner.Content>
                                  <span className="shrink-0 font-medium text-foreground">
                                    {actionKindLabel(activeAction)}
                                  </span>
                                  <ComposerBanner.Separator />
                                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                    {optionsExpanded
                                      ? optionSummary
                                      : isMobile
                                        ? `Show ${optionSummary}`
                                        : activeAction.ask}
                                  </span>
                                </ComposerBanner.Content>
                                <ComposerBanner.Actions className="gap-0">
                                  <ComposerBanner.ToggleIcon expanded={optionsExpanded} />
                                </ComposerBanner.Actions>
                              </CollapsibleTrigger>
                              <CollapsiblePanel>
                                <ComposerBanner.Scroll
                                  chainVerticalScroll
                                  className="max-h-[min(24rem,40dvh,max(4rem,100dvh-26rem))]"
                                >
                                  <ComposerBanner.Body className="ps-4 pe-4 pb-1.5 sm:ps-4">
                                    {optionRows}
                                  </ComposerBanner.Body>
                                </ComposerBanner.Scroll>
                              </CollapsiblePanel>
                            </Collapsible>
                          </ComposerBanner.Root>
                        </ComposerBanner.Attachment>
                      ) : null}

                      <ActionReply
                        action={activeAction}
                        editor={wizard.editor}
                        drafts={drafts}
                        asking={askMode}
                        onToggle={canAsk ? toggleAskMode : undefined}
                        sideChat={sideChat}
                        attachedNote={attachedSideChatNote}
                        busy={busy || pickingOptionId !== null}
                        onAnswer={(note) => resolveAction(activeAction, { note })}
                      />
                    </div>
                  </ComposerSurface.Host>
                ) : !decision && attachedSideChatNote ? (
                  /* Attached side-chat note banner for multi-step Actions when Ask composer is closed */
                  <ComposerBanner.Root detached variant="info" className="mb-1.5">
                    <ComposerBanner.Row>
                      <ComposerBanner.Icon className="text-primary">
                        <PaperclipIcon />
                      </ComposerBanner.Icon>
                      <ComposerBanner.Content>
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {attachedSideChatNote}
                        </span>
                      </ComposerBanner.Content>
                      <ComposerBanner.Actions>
                        <ComposerBanner.Dismiss
                          aria-label="Remove attached side-chat note"
                          onClick={() => sideChat.clearAttached()}
                        />
                      </ComposerBanner.Actions>
                    </ComposerBanner.Row>
                  </ComposerBanner.Root>
                ) : null}

                <div data-action-controls="">
                  {/* Rule refinement input when "Do this yourself next time" is checked */}
                  {saveAsRule && canSaveRule ? (
                    <div className="surface-glass space-y-1 px-2 pt-2">
                      <Input
                        ref={ruleInputRef}
                        size="compact"
                        aria-invalid={ruleError}
                        placeholder={
                          activeAction.recommendation?.suggestedRule ??
                          "Describe the rule for future similar situations…"
                        }
                        value={ruleText}
                        disabled={busy}
                        onChange={(e) => {
                          setRuleText(e.target.value);
                          if (ruleError && e.target.value.trim()) setRuleError(false);
                        }}
                      />
                      {ruleError ? (
                        <p className="text-2xs text-destructive-foreground">
                          Write a rule to save, or uncheck &ldquo;Do this yourself next time&rdquo;.
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <ComposerSurface.ContextStrip className="flex-wrap justify-between gap-y-1.5 pb-(--echo-composer-bottom) text-xs">
                    {canSaveRule ? (
                      <label className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground">
                        <Checkbox
                          checked={saveAsRule}
                          disabled={busy}
                          onCheckedChange={(checked) => handleToggleSaveRule(Boolean(checked))}
                        />
                        <span className="truncate">
                          Do this yourself next time
                          {activeAction.recommendation?.suggestedRule ? (
                            <span className="ml-1 text-foreground/75">
                              · {activeAction.recommendation.suggestedRule}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    ) : null}

                    <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
                      {canAsk && !showComposer ? (
                        <ActionModeToggle asking={false} onToggle={toggleAskMode} disabled={busy} />
                      ) : null}

                      <SnoozeMenu
                        open={snoozeOpen}
                        onOpenChange={setSnoozeOpen}
                        disabled={busy}
                        dueAt={linkedGoal?.dueAt ?? null}
                        environmentId={activeAction.environmentId}
                        side="top"
                        onSelectPreset={(preset) => void snoozeAction(activeAction, preset)}
                      />

                      <Button
                        variant="ghost-muted"
                        size="xs"
                        disabled={busy}
                        onClick={() => void dismissAction(activeAction)}
                      >
                        <XIcon className="size-3.5" />
                        <span>Dismiss</span>
                      </Button>
                    </div>
                  </ComposerSurface.ContextStrip>
                </div>
              </ComposerSurface.Shell>
            </div>
          </footer>
        ) : null}
      </div>
    </SidebarInset>
  );
}
