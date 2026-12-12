import { selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionKind,
  type EchoProject,
  type EchoProjectId,
  type GoalId,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  LayoutDashboardIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  RotateCcwIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark, ProjectMonogram, shortAge } from "../components/EchoBrand";
import {
  EchoBreadcrumb,
  EchoPageHeader,
  type EchoBreadcrumbSegment,
} from "../components/EchoPageHeader";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { isEditableOrModalActive } from "../echoKeys";
import { resolveEffectiveEchoProjectId } from "../sidebar/EchoSidebar.logic";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  ComposerBanner,
  ComposerControl,
  ComposerSurface,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Kbd,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarInset,
  Skeleton,
  Spinner,
  Textarea,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  cn,
  composerMainSurfaceClassName,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import {
  actionKindBadgeVariant,
  actionKindLabel,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getNextActionAfterRemoval,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "./ActionView.logic";
import {
  AskFirst,
  getActionSideChatSession,
  useActionSideChat,
} from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { SnoozeMenu } from "./SnoozeMenu";
import { StepWizard } from "./StepWizard";

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"]';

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

function ActionKindIcon({
  kind,
  className = "size-3.5 shrink-0",
}: {
  readonly kind: ActionKind;
  readonly className?: string;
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

function ActionViewSkeleton() {
  return (
    <div className="mx-auto max-w-[800px] space-y-6 px-6 pt-8 pb-20 sm:px-10">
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
  project,
}: {
  readonly directionLabel: "Previous" | "Next";
  readonly shortcutKey: "K" | "J";
  readonly action: Action;
  readonly project: EchoProject | null;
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
            <span>{actionKindLabel(action.kind)}</span>
          </Badge>
          {project ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
              <ProjectMonogram name={project.name} color={project.color} size="xs" />
              <span className="truncate">{project.name}</span>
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
  activeIndex,
  projects,
  onNavigateAction,
}: {
  readonly openActions: ReadonlyArray<Action>;
  readonly activeIndex: number;
  readonly projects: ReadonlyMap<EchoProjectId, EchoProject>;
  readonly onNavigateAction: (actionId: ActionId) => void;
}) {
  const prevAction = activeIndex > 0 ? (openActions[activeIndex - 1] ?? null) : null;
  const nextAction =
    activeIndex >= 0 && activeIndex < openActions.length - 1
      ? (openActions[activeIndex + 1] ?? null)
      : null;

  const prevProject = prevAction?.echoProjectId
    ? (projects.get(prevAction.echoProjectId) ?? null)
    : null;
  const nextProject = nextAction?.echoProjectId
    ? (projects.get(nextAction.echoProjectId) ?? null)
    : null;

  return (
    <div
      role="group"
      aria-label={`Action ${activeIndex + 1} of ${openActions.length}`}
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
              directionLabel="Previous"
              shortcutKey="K"
              action={prevAction}
              project={prevProject}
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
              directionLabel="Next"
              shortcutKey="J"
              action={nextAction}
              project={nextProject}
            />
          </TooltipPopup>
        ) : null}
      </Tooltip>
    </div>
  );
}

export function ActionView({
  echoProjectId,
  selectedActionId = null,
}: {
  readonly echoProjectId?: EchoProjectId | null | undefined;
  readonly selectedActionId?: ActionId | null;
}) {
  const { state } = useEcho();
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const t3Threads = useT3ThreadShells();
  const stickyProjectId = useSidebarScopeStore((s) => s.activeProjectId);

  const scopedProjectId =
    echoProjectId !== undefined
      ? echoProjectId
      : resolveEffectiveEchoProjectId(shownPathname, stickyProjectId, state, t3Threads);

  const openActions = selectOpenActions(state, scopedProjectId);
  const activeActionId = selectedActionId
    ? (state.actions.get(selectedActionId)?.id ?? null)
    : (openActions[0]?.id ?? null);

  return (
    <ActionViewContent
      key={activeActionId ?? "__empty__"}
      initialActionId={activeActionId}
      scopedProjectId={scopedProjectId}
      selectedActionId={selectedActionId}
    />
  );
}

function ActionViewContent({
  initialActionId,
  scopedProjectId,
  selectedActionId,
}: {
  readonly initialActionId: ActionId | null;
  readonly scopedProjectId: EchoProjectId | null;
  readonly selectedActionId: ActionId | null;
}) {
  const { state, status, mutate } = useEcho();
  const navigate = useNavigate();
  const location = useLocation();
  const t3Threads = useT3ThreadShells();

  const [ownWords, setOwnWords] = useState("");
  const [askDraft, setAskDraft] = useState("");
  const [askMode, setAskMode] = useState(false);
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);
  const [attachedSideChatNote, setAttachedSideChatNote] = useState<string | null>(() => {
    if (!initialActionId) return null;
    const session = getActionSideChatSession(initialActionId);
    if (!session?.attachedId) return null;
    return session.history.find((item) => item.id === session.attachedId)?.answer ?? null;
  });
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [resnoozeOpen, setResnoozeOpen] = useState(false);
  const [optionsExpanded, setOptionsExpanded] = useState(true);
  const [showEvidence, setShowEvidence] = useState(true);
  const [busy, setBusy] = useState(false);
  const [footerHeight, setFooterHeight] = useState(220);

  const replyRef = useRef<HTMLTextAreaElement>(null);
  const ruleInputRef = useRef<HTMLInputElement>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const askSectionRef = useRef<HTMLElement | null>(null);
  const optionsBeforeAskRef = useRef(true);
  const pickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLoading = !state.hydrated && (status === "connecting" || status === "disconnected");
  const openActions = selectOpenActions(state, scopedProjectId);

  const missingSelectedAction =
    !isLoading && selectedActionId !== null && !state.actions.has(selectedActionId);

  const activeAction: Action | null = selectedActionId
    ? (state.actions.get(selectedActionId) ?? null)
    : (openActions[0] ?? null);

  useEffect(() => {
    return () => {
      if (pickTimerRef.current !== null) {
        clearTimeout(pickTimerRef.current);
        pickTimerRef.current = null;
      }
    };
  }, []);

  const activeProject = activeAction?.echoProjectId
    ? (state.projects.get(activeAction.echoProjectId) ?? null)
    : scopedProjectId
      ? (state.projects.get(scopedProjectId) ?? null)
      : null;

  const linkedCheck = activeAction?.checkId
    ? (state.checks.get(activeAction.checkId) ?? null)
    : null;
  const linkedGoal = linkedCheck ? (state.goals.get(linkedCheck.goalId) ?? null) : null;

  const environment = activeAction?.environmentId
    ? (state.environments.get(activeAction.environmentId) ?? null)
    : null;

  const threadShell =
    activeAction?.environmentId && activeAction.threadId
      ? (t3Threads.find(
          (t) =>
            t.environmentId === activeAction.environmentId && t.id === activeAction.threadId,
        ) ?? null)
      : null;

  const resolvedThreadTitle =
    threadShell?.title.trim() ||
    (activeAction?.threadId ? `Thread ${activeAction.threadId.slice(0, 8)}` : null);

  const activeIndex = activeAction
    ? openActions.findIndex((a) => a.id === activeAction.id)
    : -1;
  const showPager = openActions.length >= 2 && activeIndex >= 0;

  const isOpenAction = activeAction !== null && activeAction.status === "open";
  const isSingleStepOpen = isOpenAction && activeAction.steps.length === 0;
  const isMultiStepOpen = isOpenAction && activeAction.steps.length > 0;

  const sideChat = useActionSideChat({
    actionId: activeAction?.id ?? null,
    attachedNote: attachedSideChatNote,
    onAttachNote: setAttachedSideChatNote,
  });

  useEffect(() => {
    if (!isOpenAction) return;
    const node = footerRef.current;
    if (!node) return;
    const measure = () => {
      const next = Math.ceil(node.getBoundingClientRect().height);
      if (next > 0) {
        setFooterHeight(next);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [isOpenAction]);

  const enterAskMode = () => {
    if (!isOpenAction) return;
    if (!askMode) {
      optionsBeforeAskRef.current = optionsExpanded;
      if (isSingleStepOpen && optionsExpanded) {
        setOptionsExpanded(false);
      }
      setAskMode(true);
    }
    requestAnimationFrame(() => {
      askSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      replyRef.current?.focus();
    });
  };

  const exitAskMode = (focusComposer = false) => {
    if (askMode) {
      setAskMode(false);
      if (isSingleStepOpen && optionsBeforeAskRef.current) {
        setOptionsExpanded(true);
      }
    }
    if (focusComposer && isSingleStepOpen) {
      requestAnimationFrame(() => {
        replyRef.current?.focus();
      });
    }
  };

  const toggleAskMode = () => {
    if (askMode) {
      exitAskMode(isSingleStepOpen);
    } else {
      enterAskMode();
    }
  };

  const submitAskDraft = async () => {
    const trimmed = askDraft.trim();
    if (!trimmed || sideChat.loading) return;
    setAskDraft("");
    const ok = await sideChat.submitQuestion(trimmed);
    if (!ok) {
      setAskDraft(trimmed);
    }
  };

  const recommendedOptionId = activeAction ? resolveRecommendedOptionId(activeAction) : null;
  const recommendedOption =
    activeAction && recommendedOptionId
      ? (activeAction.options.find((o) => o.id === recommendedOptionId) ?? null)
      : null;
  const enterOptionId = recommendedOptionId ?? activeAction?.options[0]?.id ?? null;

  const resolvedAnswers = activeAction ? formatResolvedAnswers(activeAction) : [];

  const openBoard = () => {
    const targetProject = scopedProjectId ?? activeAction?.echoProjectId ?? null;
    if (targetProject) {
      void navigate({
        to: "/echo/projects/$projectId/board",
        params: { projectId: targetProject },
      });
    } else {
      void navigate({ to: "/echo/board" });
    }
  };

  const openThreadForAction = (action: Action | null) => {
    if (!action?.environmentId || !action.threadId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: action.environmentId, threadId: action.threadId },
    });
  };

  const openGoalForAction = (projectId: EchoProjectId, goalId: GoalId) => {
    void navigate({
      to: "/echo/projects/$projectId/goals/$goalId",
      params: { projectId, goalId },
    });
  };

  const advanceAfterAction = (action: Action) => {
    const nextId = getNextActionAfterRemoval(openActions, action.id);
    if (nextId) {
      void navigate({ to: "/echo/actions/$actionId", params: { actionId: nextId } });
      return;
    }
    const fallbackProjectId = scopedProjectId ?? action.echoProjectId;
    if (fallbackProjectId) {
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId: fallbackProjectId },
      });
    } else {
      void navigate({ to: "/echo" });
    }
  };

  const validateRuleSelection = (action: Action): { readonly ok: boolean; readonly text: string } => {
    if (!saveAsRule || action.echoProjectId === null) {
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
    if (busy) return;
    const ruleCheck = validateRuleSelection(action);
    if (!ruleCheck.ok) {
      setPickingOptionId(null);
      return;
    }

    setBusy(true);
    try {
      const resolution = {
        ...payload,
        ...(attachedSideChatNote ? { sideChatNote: attachedSideChatNote } : {}),
      };
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution,
        ...(ruleCheck.text ? { saveRuleText: ruleCheck.text } : {}),
      });
      setOwnWords("");
      setSaveAsRule(false);
      setRuleText("");
      setRuleError(false);
      setAttachedSideChatNote(null);
      setPickingOptionId(null);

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
                void navigate({ to: "/echo/actions/$actionId", params: { actionId: action.id } });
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
      advanceAfterAction(action);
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
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil: preset.snoozedUntil,
      });
      const toastId = toastManager.add({
        title: wasSnoozed ? "Snooze time updated" : "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
        actionProps: {
          children: wasSnoozed ? "Wake now" : "Undo",
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: action.id })
              .then(() => {
                void navigate({ to: "/echo/actions/$actionId", params: { actionId: action.id } });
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
        advanceAfterAction(action);
      }
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const wakeAction = async (action: Action) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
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
      setBusy(false);
    }
  };

  const dismissAction = async (action: Action) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: action.id });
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
                void navigate({ to: "/echo/actions/$actionId", params: { actionId: action.id } });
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
      advanceAfterAction(action);
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const reopenHandledAction = async (action: Action, sendUndoToThread: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsReopen, {
        actionId: action.id,
        sendUndoToThread,
      });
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
      setBusy(false);
    }
  };

  const askMeNextTime = async (action: Action) => {
    if (busy || !action.echoProjectId) return;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.rulesCreate, {
        echoProjectId: action.echoProjectId,
        text: `Ask me before handling: ${action.ask}`,
      });
      toastManager.add({
        title: "Echo will ask you next time",
        description: "Added to this project's learned rules.",
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save change",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const canPickDirectOptions =
    isSingleStepOpen && activeAction !== null && activeAction.options.length > 0;
  const canOpenThread = Boolean(activeAction?.environmentId && activeAction?.threadId);

  // Action-specific shortcuts: 1-9, Enter, R, A (open Actions only), E/S snooze, O open thread.
  // Global shortcuts (C, B, J, K, /, ?) live in EchoGlobalShortcuts.tsx.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!location.pathname.startsWith("/echo")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const key = event.key;

      if (snoozeOpen || resnoozeOpen) {
        if (key === "e" || key === "E" || key === "s" || key === "S") {
          event.preventDefault();
          setSnoozeOpen(false);
          setResnoozeOpen(false);
        }
        return;
      }

      if (isEditableOrModalActive(event.target)) return;

      if (key >= "1" && key <= "9") {
        if (!canPickDirectOptions || !activeAction) return;
        const idx = Number.parseInt(key, 10) - 1;
        const opt = activeAction.options[idx];
        if (!opt) return;
        event.preventDefault();
        pickOptionWithBeat(activeAction, opt.id);
        return;
      }

      if (key === "Enter") {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_ENTER_SELECTOR)) {
          return;
        }
        if (!canPickDirectOptions || !activeAction || !enterOptionId) return;
        event.preventDefault();
        pickOptionWithBeat(activeAction, enterOptionId);
        return;
      }

      switch (key) {
        case "r":
        case "R":
          if (!isSingleStepOpen) {
            if (askMode) {
              event.preventDefault();
              exitAskMode(false);
            }
            return;
          }
          event.preventDefault();
          exitAskMode(true);
          break;
        case "a":
        case "A":
          if (!isOpenAction) return;
          event.preventDefault();
          toggleAskMode();
          break;
        case "e":
        case "E":
        case "s":
        case "S":
          if (isOpenAction) {
            event.preventDefault();
            setSnoozeOpen((v) => !v);
          } else if (activeAction?.status === "snoozed") {
            event.preventDefault();
            setResnoozeOpen((v) => !v);
          }
          break;
        case "o":
        case "O":
          if (!canOpenThread || !activeAction) return;
          event.preventDefault();
          openThreadForAction(activeAction);
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    location.pathname,
    askMode,
    snoozeOpen,
    resnoozeOpen,
    canPickDirectOptions,
    activeAction,
    enterOptionId,
    isSingleStepOpen,
    isOpenAction,
    canOpenThread,
    pickOptionWithBeat,
    openThreadForAction,
    exitAskMode,
    toggleAskMode,
  ]);

  const handleToggleSaveRule = (checked: boolean) => {
    setSaveAsRule(checked);
    setRuleError(false);
    if (checked && !activeAction?.recommendation?.suggestedRule) {
      requestAnimationFrame(() => ruleInputRef.current?.focus());
    }
  };

  const actionBreadcrumbSegments: Array<EchoBreadcrumbSegment> = [];
  if (activeAction?.environmentId && activeAction.threadId && resolvedThreadTitle) {
    actionBreadcrumbSegments.push({
      key: "thread",
      label: resolvedThreadTitle,
      onClick: () => openThreadForAction(activeAction),
      tooltip: (
        <span className="inline-flex items-center gap-1.5">
          <span>Open thread</span>
          <Kbd>O</Kbd>
        </span>
      ),
    });
  } else if (linkedGoal && activeAction?.echoProjectId) {
    const goalProjectId = activeAction.echoProjectId;
    actionBreadcrumbSegments.push({
      key: "goal",
      label: linkedGoal.title,
      onClick: () => openGoalForAction(goalProjectId, linkedGoal.id),
    });
  }
  actionBreadcrumbSegments.push({
    key: "action",
    label: activeAction ? activeAction.ask : missingSelectedAction ? "Not found" : "Actions",
    maxWidthClassName: "max-w-[220px] sm:max-w-[360px]",
  });

  const breadcrumbLeft = (
    <EchoBreadcrumb
      ariaLabel="Action path"
      project={activeProject}
      fallbackRootLabel="Home"
      onClickRoot={() =>
        activeProject
          ? void navigate({
              to: "/echo/projects/$projectId",
              params: { projectId: activeProject.id },
            })
          : void navigate({ to: "/echo" })
      }
      segments={actionBreadcrumbSegments}
    />
  );

  const headerRight = showPager ? (
    <ActionPager
      openActions={openActions}
      activeIndex={activeIndex}
      projects={state.projects}
      onNavigateAction={(actionId) =>
        void navigate({ to: "/echo/actions/$actionId", params: { actionId } })
      }
    />
  ) : undefined;

  // Fallback recommendation rationale only when it cannot be embedded inside a recommended option row
  const showStandaloneRationale =
    Boolean(activeAction?.recommendation?.rationale) &&
    !(isSingleStepOpen && recommendedOption !== null);

  return (
    <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
      <EchoPageHeader left={breadcrumbLeft} right={headerRight} />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="min-h-0 flex-1"
        >
          {isLoading ? (
            <ActionViewSkeleton />
          ) : missingSelectedAction ? (
            <div className="flex min-h-[60vh] items-center justify-center px-6">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Action not found</EmptyTitle>
                  <EmptyDescription>
                    This Action may have expired or been removed.
                  </EmptyDescription>
                </EmptyHeader>
                <div className="flex items-center gap-2">
                  {openActions[0] ? (
                    <Button
                      size="sm"
                      onClick={() =>
                        void navigate({
                          to: "/echo/actions/$actionId",
                          params: { actionId: openActions[0]!.id },
                        })
                      }
                    >
                      Open next Action
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" onClick={openBoard}>
                    <LayoutDashboardIcon className="size-3.5" />
                    <span>Open board</span>
                  </Button>
                </div>
              </Empty>
            </div>
          ) : (
            <div
              className="mx-auto max-w-[800px] px-6 pt-8 sm:px-10"
              style={{
                paddingBottom: isOpenAction ? `${footerHeight + 32}px` : "80px",
              }}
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
                    <span>Open board</span>
                    <Kbd variant="outline">B</Kbd>
                  </Button>
                </div>
              ) : (
                <article>
                  {/* Context Facts Strip (consistent <Badge> usage) */}
                  <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
                    <Badge variant={actionKindBadgeVariant(activeAction.kind)}>
                      <ActionKindIcon kind={activeAction.kind} className="size-3" />
                      <span>{actionKindLabel(activeAction.kind)}</span>
                    </Badge>

                    {activeAction.status === "snoozed" ? (
                      <Badge variant="secondary">Snoozed</Badge>
                    ) : activeAction.status !== "open" ? (
                      <Badge
                        variant={activeAction.status === "resolved" ? "success" : "secondary"}
                      >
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

                    {environment ? (
                      <span className="inline-flex items-center gap-1">
                        <ServerIcon className="size-3.5 shrink-0" />
                        <span>{environment.name}</span>
                      </span>
                    ) : null}

                    {linkedCheck && linkedGoal && activeAction.echoProjectId ? (
                      <button
                        type="button"
                        onClick={() =>
                          openGoalForAction(activeAction.echoProjectId!, linkedGoal.id)
                        }
                        className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
                        className="ml-auto"
                        onClick={() => openThreadForAction(activeAction)}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                        <span>Open thread</span>
                        <Kbd variant="outline">O</Kbd>
                      </Button>
                    ) : null}
                  </div>

                  {/* Ask Headline */}
                  <h1 className="text-2xl leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground sm:text-[30px]">
                    {activeAction.ask}
                  </h1>

                  {/* Summary */}
                  {activeAction.summary ? (
                    <p className="mt-2.5 max-w-[64ch] text-[15px] leading-relaxed whitespace-pre-wrap text-pretty text-muted-foreground">
                      {activeAction.summary}
                    </p>
                  ) : null}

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
                        <Button variant="ghost-muted" size="xs" onClick={openBoard}>
                          <LayoutDashboardIcon className="size-3" />
                          <span>Back to board</span>
                        </Button>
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
                              : "This Action is no longer active. Reopen it if it still needs your call."}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => void reopenHandledAction(activeAction, false)}
                        >
                          <RotateCcwIcon className="size-3" />
                          <span>Reopen</span>
                        </Button>
                        <Button variant="ghost-muted" size="xs" onClick={openBoard}>
                          <LayoutDashboardIcon className="size-3" />
                          <span>Back to board</span>
                        </Button>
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
                              <p className="font-medium text-foreground">
                                {activeAction.resolution?.optionId
                                  ? (activeAction.options.find(
                                      (o) => o.id === activeAction.resolution?.optionId,
                                    )?.label ?? activeAction.resolution.optionId)
                                  : activeAction.resolution?.note
                                    ? activeAction.resolution.note
                                    : resolvedAnswers.length > 0
                                      ? `Answered ${resolvedAnswers.length} ${resolvedAnswers.length === 1 ? "step" : "steps"}`
                                      : activeAction.resolvedBy === "echo"
                                        ? "Handled for you"
                                        : "Answered"}
                              </p>
                              {activeAction.undo?.undoneAt ? (
                                <Badge variant="warning" size="sm">
                                  Undone
                                </Badge>
                              ) : null}
                            </div>
                            {activeAction.resolution?.rationale ? (
                              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                                {activeAction.resolution.rationale}
                              </p>
                            ) : null}
                          </div>
                        </div>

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
                              {activeAction.echoProjectId !== null ? (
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
                      </div>

                      {resolvedAnswers.length > 0 ? (
                        <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-xs">
                          {resolvedAnswers.map((entry) => (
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

                      {activeAction.resolution?.sideChatNote ? (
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

                  {/* Multi-Step Wizard */}
                  {isMultiStepOpen ? (
                    <div className="mt-6">
                      <StepWizard
                        key={activeAction.id}
                        steps={activeAction.steps}
                        environmentId={activeAction.environmentId}
                        threadId={activeAction.threadId}
                        disabled={busy}
                        onSubmit={async (answers) => {
                          await resolveAction(activeAction, { answers });
                        }}
                      />
                    </div>
                  ) : null}

                  {/* Evidence Section — sits cleanly in the scrollable reading stage above docked options */}
                  {activeAction.evidence.length > 0 ? (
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
                  <AskFirst
                    sideChat={sideChat}
                    highlighted={askMode}
                    readOnly={!isOpenAction}
                    scrollMarginBottom={isOpenAction ? footerHeight + 24 : 32}
                    sectionRef={askSectionRef}
                  />
                </article>
              )}
            </div>
          )}
        </ScrollArea>

        {/* Native T3 ComposerSurface + ComposerBanner Floating Footer */}
        {isOpenAction && activeAction ? (
          <footer
            ref={footerRef}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6"
          >
            <div className="pointer-events-auto mx-auto w-full max-w-[800px]">
              <ComposerSurface.Shell contextRow className="max-w-none">
                {isSingleStepOpen || askMode ? (
                  <ComposerSurface.Host>
                    <div className="relative z-10">
                      {/* Attached Options Tray (single-step open actions with options) */}
                      {isSingleStepOpen && activeAction.options.length > 0 ? (
                        <ComposerBanner.Attachment>
                          <ComposerBanner.Root variant="info">
                            <Collapsible open={optionsExpanded} onOpenChange={setOptionsExpanded}>
                              <CollapsibleTrigger
                                render={<ComposerBanner.Row render={<button type="button" />} />}
                                className="px-4 py-1.5"
                              >
                                <ComposerBanner.Content>
                                  <span className="shrink-0 font-medium text-foreground">
                                    {actionKindLabel(activeAction.kind)}
                                  </span>
                                  <ComposerBanner.Separator />
                                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                    {optionsExpanded
                                      ? `${activeAction.options.length} ${activeAction.options.length === 1 ? "option" : "options"}`
                                      : activeAction.ask}
                                  </span>
                                </ComposerBanner.Content>
                                <ComposerBanner.Actions className="gap-0">
                                  <ComposerBanner.ToggleIcon expanded={optionsExpanded} />
                                </ComposerBanner.Actions>
                              </CollapsibleTrigger>
                              <CollapsiblePanel>
                                <ComposerBanner.Scroll>
                                  <ComposerBanner.Body className="ps-4 pe-3 pb-1.5">
                                    <div role="group" aria-label="Action options">
                                      {activeAction.options.map((opt, idx) => {
                                        const isRecommended = opt.id === recommendedOptionId;
                                        const isPicking = pickingOptionId === opt.id;
                                        const subtitle = isRecommended
                                          ? (activeAction.recommendation?.rationale ||
                                            (opt.hint && opt.hint !== opt.label ? opt.hint : null))
                                          : opt.hint && opt.hint !== opt.label
                                            ? opt.hint
                                            : null;

                                        return (
                                          <button
                                            key={opt.id}
                                            type="button"
                                            aria-pressed={isPicking}
                                            disabled={
                                              busy || (pickingOptionId !== null && !isPicking)
                                            }
                                            onClick={() => pickOptionWithBeat(activeAction, opt.id)}
                                            className={cn(
                                              "group flex w-full cursor-pointer items-start gap-2.5 rounded-md bg-transparent px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted/30 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-50",
                                              isPicking && "bg-muted/30 text-foreground",
                                            )}
                                          >
                                            <span className="pointer-events-none flex h-5 shrink-0 items-center">
                                              <ActionOptionRadio checked={isPicking} />
                                            </span>
                                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                              <span className="flex flex-wrap items-center gap-2">
                                                <span className="text-sm font-medium text-foreground">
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
                                                <span className="text-2xs leading-relaxed text-pretty text-muted-foreground">
                                                  {subtitle}
                                                </span>
                                              ) : null}
                                            </div>
                                            {idx < 9 ? (
                                              <span className="flex h-5 w-7 shrink-0 items-center justify-center sm:w-6">
                                                <Kbd>{idx + 1}</Kbd>
                                              </span>
                                            ) : null}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </ComposerBanner.Body>
                                </ComposerBanner.Scroll>
                              </CollapsiblePanel>
                            </Collapsible>
                          </ComposerBanner.Root>
                        </ComposerBanner.Attachment>
                      ) : null}

                      {/* Main Composer Surface */}
                      <div className={composerMainSurfaceClassName()}>
                        <div className="rounded-2xl">
                          {attachedSideChatNote ? (
                            <div className="px-3 pt-2.5">
                              <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/[0.06] px-2.5 py-1.5 text-xs text-foreground">
                                <PaperclipIcon className="size-3.5 shrink-0 text-primary" />
                                <span className="min-w-0 flex-1 truncate">
                                  {attachedSideChatNote}
                                </span>
                                <Button
                                  variant="ghost-muted"
                                  size="icon-micro"
                                  aria-label="Remove attached side-chat note"
                                  onClick={() => sideChat.clearAttached()}
                                >
                                  <XIcon className="size-3" />
                                </Button>
                              </div>
                            </div>
                          ) : null}

                          <div className="px-4 pt-3 pb-1.5">
                            <Textarea
                              ref={replyRef}
                              unstyled
                              size="sm"
                              rows={1}
                              placeholder={
                                askMode
                                  ? "Ask about it first. The thread keeps waiting…"
                                  : "Answer in your own words (R)…"
                              }
                              value={askMode ? askDraft : ownWords}
                              disabled={askMode ? sideChat.loading : busy}
                              onChange={(e) => {
                                if (askMode) {
                                  setAskDraft(e.target.value);
                                } else {
                                  setOwnWords(e.target.value);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  e.currentTarget.blur();
                                  if (askMode) {
                                    exitAskMode(false);
                                  }
                                  return;
                                }
                                if (e.key === "Enter" && !e.shiftKey) {
                                  e.preventDefault();
                                  if (askMode) {
                                    void submitAskDraft();
                                  } else {
                                    const trimmed = ownWords.trim();
                                    if (trimmed && !busy) {
                                      void resolveAction(activeAction, { note: trimmed });
                                    }
                                  }
                                }
                              }}
                              className="flex w-full min-w-0 text-sm text-foreground placeholder:text-muted-foreground [&_textarea]:block [&_textarea]:max-h-36 [&_textarea]:min-h-6 [&_textarea]:resize-none [&_textarea]:px-0 [&_textarea]:py-0.5 [&_textarea]:leading-5 [&_textarea]:[field-sizing:content]"
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
                            <div className="flex min-w-0 items-center gap-1">
                              <SharedTooltipTrigger
                                side="top"
                                label={
                                  <span className="inline-flex items-center gap-1.5">
                                    <span>
                                      {askMode
                                        ? isSingleStepOpen
                                          ? "Answer instead"
                                          : "Close ask mode"
                                        : "Ask about it first"}
                                    </span>
                                    <Kbd>{askMode ? (isSingleStepOpen ? "R" : "Esc") : "A"}</Kbd>
                                  </span>
                                }
                                render={
                                  <ComposerControl
                                    size="sm"
                                    data-action-composer-mode={askMode ? "ask" : "answer"}
                                    aria-pressed={askMode}
                                    onClick={
                                      isSingleStepOpen ? toggleAskMode : () => exitAskMode(false)
                                    }
                                  />
                                }
                              >
                                <MessageCircleQuestionIcon
                                  className={cn("size-3.5", askMode && "text-foreground")}
                                />
                                <span>Ask first</span>
                                <Kbd>A</Kbd>
                              </SharedTooltipTrigger>
                            </div>

                            <button
                              type="button"
                              aria-label={askMode ? "Ask question" : "Send reply"}
                              disabled={
                                askMode
                                  ? !askDraft.trim() || sideChat.loading
                                  : !ownWords.trim() || busy
                              }
                              onClick={() => {
                                if (askMode) {
                                  void submitAskDraft();
                                } else {
                                  const trimmed = ownWords.trim();
                                  if (trimmed) void resolveAction(activeAction, { note: trimmed });
                                }
                              }}
                              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs outline-none transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-pointer enabled:shadow-message-action/24 hover:bg-message-action-hover disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                            >
                              {askMode && sideChat.loading ? (
                                <Spinner size="sm" aria-hidden="true" />
                              ) : (
                                <ArrowUpIcon className="size-4" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </ComposerSurface.Host>
                ) : attachedSideChatNote ? (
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

                {/* Rule refinement input when "Do this yourself next time" is checked */}
                {saveAsRule && activeAction.echoProjectId !== null ? (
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

                {/* Context Strip below Composer Card (native T3 surface-glass masks scrolled content) */}
                <ComposerSurface.ContextStrip className="flex-wrap justify-between gap-y-1.5 py-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] text-xs">
                  {activeAction.echoProjectId !== null ? (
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
                  ) : (
                    <span />
                  )}

                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {isMultiStepOpen && !askMode ? (
                      <ComposerControl
                        size="xs"
                        data-action-composer-mode="answer"
                        aria-pressed={false}
                        onClick={toggleAskMode}
                      >
                        <MessageCircleQuestionIcon className="size-3.5" />
                        <span>Ask first</span>
                        <Kbd variant="outline">A</Kbd>
                      </ComposerControl>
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
              </ComposerSurface.Shell>
            </div>
          </footer>
        ) : null}
      </div>
    </SidebarInset>
  );
}
