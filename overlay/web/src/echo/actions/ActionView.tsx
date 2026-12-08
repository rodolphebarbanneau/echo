import { selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionKind,
  type EchoProject,
  type EchoProjectId,
  type GoalId,
  type IsoDateTime,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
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
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { isEditableOrModalActive } from "../echoKeys";
import { resolveEffectiveEchoProjectId } from "../sidebar/EchoSidebar.logic";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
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
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarInset,
  Skeleton,
  Textarea,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  toastManager,
  useT3ThreadShells,
} from "../t3";
import {
  actionKindBadgeVariant,
  actionKindLabel,
  buildSnoozePresets,
  formatResolvedAnswers,
  formatSnoozedUntilLabel,
  getNextActionAfterRemoval,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "./ActionView.logic";
import { AskFirst } from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { StepWizard } from "./StepWizard";

const INTERACTIVE_ENTER_SELECTOR =
  'button, a[href], [role="button"], [role="menuitem"], [role="checkbox"], [role="option"], [role="tab"]';

const BREADCRUMB_BUTTON_CLASS =
  "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden";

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
      className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5"
    >
      <Tooltip disabled={!prevAction}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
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

      <span className="px-1.5 text-xs text-muted-foreground tabular-nums select-none">
        <strong className="font-medium text-foreground">{activeIndex + 1}</strong> of{" "}
        {openActions.length}
      </span>

      <Tooltip disabled={!nextAction}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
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

function SnoozePopoverMenu({
  open,
  onOpenChange,
  disabled,
  dueAt,
  onSelectPreset,
  side = "top",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly dueAt?: IsoDateTime | null | undefined;
  readonly onSelectPreset: (preset: SnoozePreset) => void;
  readonly side?: "top" | "bottom";
}) {
  const [openedAtMs, setOpenedAtMs] = useState<number>(() => Date.now());
  const presets = buildSnoozePresets(new Date(openedAtMs), { dueAt });

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setOpenedAtMs(Date.now());
    }
    onOpenChange(nextOpen);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger render={<Button variant="ghost-muted" size="xs" disabled={disabled} />}>
        <ClockIcon className="size-3.5" />
        <span>Snooze</span>
        <Kbd variant="outline">E</Kbd>
      </PopoverTrigger>
      <PopoverPopup side={side} align="end" sideOffset={8} padding="compact" className="w-68">
        <div className="space-y-0.5">
          <p className="px-2 py-1 text-2xs font-medium text-muted-foreground">Snooze until</p>
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              onClick={() => {
                onOpenChange(false);
                onSelectPreset(preset);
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
      scopedProjectId={scopedProjectId}
      selectedActionId={selectedActionId}
    />
  );
}

function ActionViewContent({
  scopedProjectId,
  selectedActionId,
}: {
  readonly scopedProjectId: EchoProjectId | null;
  readonly selectedActionId: ActionId | null;
}) {
  const { state, status, mutate } = useEcho();
  const navigate = useNavigate();
  const location = useLocation();
  const t3Threads = useT3ThreadShells();

  const [ownWords, setOwnWords] = useState("");
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [ruleError, setRuleError] = useState(false);
  const [attachedSideChatNote, setAttachedSideChatNote] = useState<string | null>(null);
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [showAskFirst, setShowAskFirst] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [optionsExpanded, setOptionsExpanded] = useState(true);
  const [showEvidence, setShowEvidence] = useState(true);
  const [busy, setBusy] = useState(false);

  const replyRef = useRef<HTMLTextAreaElement>(null);
  const ruleInputRef = useRef<HTMLInputElement>(null);
  const pickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLoading = (status === "connecting" || status === "disconnected") && state.revision === 0;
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
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil: preset.snoozedUntil,
      });
      const toastId = toastManager.add({
        title: "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
        actionProps: {
          children: "Undo",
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
      if (showAskFirst) return;

      const key = event.key;

      if (snoozeOpen) {
        if (key === "e" || key === "E" || key === "s" || key === "S") {
          event.preventDefault();
          setSnoozeOpen(false);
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
          if (!isSingleStepOpen) return;
          event.preventDefault();
          replyRef.current?.focus();
          break;
        case "a":
        case "A":
          if (!isOpenAction) return;
          event.preventDefault();
          setShowAskFirst((v) => !v);
          break;
        case "e":
        case "E":
        case "s":
        case "S":
          if (!isOpenAction) return;
          event.preventDefault();
          setSnoozeOpen((v) => !v);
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
    showAskFirst,
    snoozeOpen,
    canPickDirectOptions,
    activeAction,
    enterOptionId,
    isSingleStepOpen,
    isOpenAction,
    canOpenThread,
    pickOptionWithBeat,
    openThreadForAction,
  ]);

  const handleToggleSaveRule = (checked: boolean) => {
    setSaveAsRule(checked);
    setRuleError(false);
    if (checked && !activeAction?.recommendation?.suggestedRule) {
      requestAnimationFrame(() => ruleInputRef.current?.focus());
    }
  };

  const breadcrumbLeft = (
    <WorkspaceBreadcrumb ariaLabel="Action path" className="min-w-0">
      <WorkspaceBreadcrumbItem>
        {activeProject ? (
          <button
            type="button"
            onClick={() =>
              void navigate({
                to: "/echo/projects/$projectId",
                params: { projectId: activeProject.id },
              })
            }
            className={BREADCRUMB_BUTTON_CLASS}
          >
            <ProjectMonogram name={activeProject.name} color={activeProject.color} size="sm" />
            <WorkspaceBreadcrumbText className="max-w-[160px]">
              {activeProject.name}
            </WorkspaceBreadcrumbText>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void navigate({ to: "/echo" })}
            className={BREADCRUMB_BUTTON_CLASS}
          >
            <WorkspaceBreadcrumbText>Home</WorkspaceBreadcrumbText>
          </button>
        )}
      </WorkspaceBreadcrumbItem>

      {activeAction?.environmentId && activeAction.threadId && resolvedThreadTitle ? (
        <>
          <WorkspaceBreadcrumbSeparator>
            <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbSeparator>
          <WorkspaceBreadcrumbItem className="min-w-0 shrink">
            <SharedTooltipTrigger
              side="bottom"
              label={
                <span className="inline-flex items-center gap-1.5">
                  <span>Open thread</span>
                  <Kbd>O</Kbd>
                </span>
              }
              render={
                <button
                  type="button"
                  onClick={() => openThreadForAction(activeAction)}
                  className={BREADCRUMB_BUTTON_CLASS}
                />
              }
            >
              <WorkspaceBreadcrumbText className="max-w-[180px] sm:max-w-[220px]">
                {resolvedThreadTitle}
              </WorkspaceBreadcrumbText>
            </SharedTooltipTrigger>
          </WorkspaceBreadcrumbItem>
        </>
      ) : linkedGoal && activeAction?.echoProjectId ? (
        <>
          <WorkspaceBreadcrumbSeparator>
            <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbSeparator>
          <WorkspaceBreadcrumbItem className="min-w-0 shrink">
            <button
              type="button"
              onClick={() => openGoalForAction(activeAction.echoProjectId!, linkedGoal.id)}
              className={BREADCRUMB_BUTTON_CLASS}
            >
              <TargetIcon className="size-3.5 shrink-0" />
              <WorkspaceBreadcrumbText className="max-w-[180px] sm:max-w-[220px]">
                {linkedGoal.title}
              </WorkspaceBreadcrumbText>
            </button>
          </WorkspaceBreadcrumbItem>
        </>
      ) : null}

      <WorkspaceBreadcrumbSeparator>
        <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbSeparator>
      <WorkspaceBreadcrumbItem current className="min-w-0 flex-1">
        <WorkspaceBreadcrumbText className="max-w-[220px] sm:max-w-[360px]">
          {activeAction ? activeAction.ask : missingSelectedAction ? "Not found" : "Actions"}
        </WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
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

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="topbar-scroll-fade min-h-0 flex-1"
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
            <div className="mx-auto max-w-[800px] px-6 pt-8 pb-20 sm:px-10">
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
                      <span>Waiting {shortAge(activeAction.createdAt) || "now"}</span>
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
                        <Button variant="outline" size="xs" onClick={openBoard}>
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
                </article>
              )}
            </div>
          )}
        </ScrollArea>

        {/* Docked Bottom Action Footer (aligned to 800px, fused glass surface) */}
        {isOpenAction && activeAction ? (
          <footer className="shrink-0 px-6 pt-2 pb-4 sm:px-10">
            <div className="mx-auto max-w-[800px] space-y-2">
              {/* Fused glass surface for single-step options tray + reply composer */}
              {isSingleStepOpen ? (
                <div className="overflow-hidden rounded-2xl border border-black/8 bg-(--surface-raised)/(--glass-opacity) shadow-sm backdrop-blur-(--glass-blur) dark:border-white/5">
                  {activeAction.options.length > 0 ? (
                    <div className="border-b border-black/8 dark:border-white/5">
                      <button
                        type="button"
                        aria-expanded={optionsExpanded}
                        onClick={() => setOptionsExpanded((v) => !v)}
                        className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-2 text-left text-xs transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <span className="shrink-0 font-medium text-foreground">
                          {actionKindLabel(activeAction.kind)}
                        </span>
                        <span aria-hidden="true" className="text-border">
                          ·
                        </span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {optionsExpanded
                            ? `${activeAction.options.length} ${activeAction.options.length === 1 ? "option" : "options"}`
                            : activeAction.ask}
                        </span>
                        {optionsExpanded ? (
                          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronUpIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                      </button>

                      {optionsExpanded ? (
                        <div
                          className="space-y-1.5 border-t border-border/60 p-2"
                          role="group"
                          aria-label="Action options"
                        >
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
                                disabled={busy || (pickingOptionId !== null && !isPicking)}
                                onClick={() => pickOptionWithBeat(activeAction, opt.id)}
                                className={cn(
                                  "group flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left transition-all focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                                  isPicking
                                    ? "border-primary bg-primary/[0.1] ring-2 ring-primary/25"
                                    : "border-border bg-muted hover:border-input hover:bg-accent",
                                )}
                              >
                                <span
                                  className={cn(
                                    "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                                    isPicking
                                      ? "border-primary bg-primary"
                                      : "border-foreground/35 bg-card group-hover:border-primary/70",
                                  )}
                                >
                                  {isPicking ? (
                                    <span className="size-1.5 rounded-full bg-primary-foreground" />
                                  ) : null}
                                </span>

                                <span className="min-w-0 flex-1">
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
                                    <span className="mt-0.5 block text-xs leading-relaxed text-pretty text-muted-foreground">
                                      {subtitle}
                                    </span>
                                  ) : null}
                                </span>

                                {idx < 9 ? (
                                  <Kbd variant="outline" className="shrink-0">
                                    {idx + 1}
                                  </Kbd>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="space-y-2 p-2.5">
                    {attachedSideChatNote ? (
                      <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/[0.06] px-2.5 py-1.5 text-xs text-foreground">
                        <PaperclipIcon className="size-3.5 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1 truncate">{attachedSideChatNote}</span>
                        <button
                          type="button"
                          aria-label="Remove attached side-chat note"
                          onClick={() => setAttachedSideChatNote(null)}
                          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </div>
                    ) : null}

                    <div className="flex items-end gap-2">
                      <Textarea
                        ref={replyRef}
                        unstyled
                        rows={1}
                        placeholder="Answer in your own words (R)..."
                        value={ownWords}
                        disabled={busy}
                        onChange={(e) => setOwnWords(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            const trimmed = ownWords.trim();
                            if (trimmed && !busy) {
                              void resolveAction(activeAction, { note: trimmed });
                            }
                          }
                        }}
                        className="min-w-0 flex-1 px-1 text-sm text-foreground placeholder:text-muted-foreground [&_textarea]:max-h-36 [&_textarea]:resize-none [&_textarea]:[field-sizing:content]"
                      />
                      <button
                        type="button"
                        aria-label="Send reply"
                        disabled={!ownWords.trim() || busy}
                        onClick={() => {
                          const trimmed = ownWords.trim();
                          if (trimmed) void resolveAction(activeAction, { note: trimmed });
                        }}
                        className={cn(
                          "inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          ownWords.trim() && !busy
                            ? "cursor-pointer bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 active:scale-95"
                            : "cursor-not-allowed bg-secondary text-muted-foreground opacity-60",
                        )}
                      >
                        <ArrowUpIcon className="size-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ) : attachedSideChatNote ? (
                /* Attached side-chat note chip for multi-step Actions */
                <div className="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2 text-xs text-foreground">
                  <PaperclipIcon className="size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{attachedSideChatNote}</span>
                  <button
                    type="button"
                    aria-label="Remove attached side-chat note"
                    onClick={() => setAttachedSideChatNote(null)}
                    className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              ) : null}

              {/* Rule refinement input when "Do this yourself next time" is checked (single- & multi-step) */}
              {saveAsRule && activeAction.echoProjectId !== null ? (
                <div className="space-y-1">
                  <Input
                    ref={ruleInputRef}
                    size="compact"
                    aria-invalid={ruleError}
                    placeholder={
                      activeAction.recommendation?.suggestedRule ??
                      "Describe the rule for future similar situations..."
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

              {/* Bottom controls strip (shared across single-step and multi-step Actions) */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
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
                  <Button
                    variant={showAskFirst ? "secondary" : "ghost-muted"}
                    size="xs"
                    onClick={() => setShowAskFirst((v) => !v)}
                  >
                    <MessageCircleQuestionIcon className="size-3.5" />
                    <span>Ask first</span>
                    <Kbd variant="outline">A</Kbd>
                  </Button>

                  <SnoozePopoverMenu
                    open={snoozeOpen}
                    onOpenChange={setSnoozeOpen}
                    disabled={busy}
                    dueAt={linkedGoal?.dueAt ?? null}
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
              </div>
            </div>
          </footer>
        ) : null}
      </div>

      {/* Ask-first side drawer (only mounted for open Actions so A cannot open on closed Actions) */}
      {isOpenAction && activeAction ? (
        <AskFirst
          key={activeAction.id}
          actionId={activeAction.id}
          actionAsk={activeAction.ask}
          open={showAskFirst}
          onOpenChange={setShowAskFirst}
          attachedNote={attachedSideChatNote}
          onAttachNote={(note) => setAttachedSideChatNote(note)}
        />
      ) : null}
    </SidebarInset>
  );
}
