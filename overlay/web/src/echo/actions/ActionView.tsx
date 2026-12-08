import {
  selectHandledForYouActions,
  selectOpenActions,
} from "@echo/client-runtime/state/actions";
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
  KeyboardIcon,
  LayoutDashboardIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  RotateCcwIcon,
  ServerIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TargetIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark, ProjectMonogram, shortAge } from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { dispatchEchoKey } from "../echoKeys";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  SharedTooltipTrigger,
  SidebarInset,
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
  ECHO_SHORTCUT_ITEMS,
  actionKindBadgeVariant,
  actionKindLabel,
  actionKindPillClass,
  buildSnoozePresets,
  formatSnoozedUntilLabel,
  getAdjacentActionId,
  getNextActionAfterRemoval,
  resolveRecommendedOptionId,
  type SnoozePreset,
} from "./ActionView.logic";
import { AskFirst } from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { StepWizard } from "./StepWizard";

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
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium">{directionLabel}</span>
        <Kbd variant="outline">{shortcutKey}</Kbd>
      </div>
      <div className="space-y-1.5 rounded-lg border border-border/80 bg-card/90 p-2.5">
        <div className="flex items-center gap-1.5">
          <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
            <ActionKindIcon kind={action.kind} className="size-3" />
            <span>{actionKindLabel(action.kind)}</span>
          </Badge>
          {project ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <ProjectMonogram name={project.name} color={project.color} size="xs" />
              <span className="truncate">{project.name}</span>
            </span>
          ) : null}
          {age ? (
            <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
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
      className="inline-flex items-center gap-0.5 rounded-lg border border-border/80 bg-card/60 p-0.5"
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
  onSelectPreset,
  side = "top",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly onSelectPreset: (preset: SnoozePreset) => void;
  readonly side?: "top" | "bottom";
}) {
  const presets = buildSnoozePresets();

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={<Button variant="ghost-muted" size="xs" disabled={disabled} />}
      >
        <ClockIcon className="size-3.5" />
        <span>Snooze</span>
        <Kbd variant="outline">S</Kbd>
      </PopoverTrigger>
      <PopoverPopup side={side} align="end" sideOffset={8} padding="compact" className="w-64">
        <div className="space-y-0.5">
          <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">Snooze until</p>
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
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const triageItems = ECHO_SHORTCUT_ITEMS.filter((i) => i.group === "Triage");
  const navigateItems = ECHO_SHORTCUT_ITEMS.filter((i) => i.group === "Navigate");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <KeyboardIcon className="size-4 text-muted-foreground" />
            <span>Keyboard shortcuts</span>
          </DialogTitle>
          <DialogDescription>
            Active on Echo views when no text field or dialog is focused.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-4">
          <section className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">Triage</h3>
            <ul className="divide-y divide-border/70 rounded-xl border border-border bg-card/70">
              {triageItems.map((item) => (
                <li
                  key={item.label}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                >
                  <span className="text-foreground">{item.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {item.keys.map((keyCap) => (
                      <Kbd key={keyCap} variant="outline">
                        {keyCap}
                      </Kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">Navigate</h3>
            <ul className="divide-y divide-border/70 rounded-xl border border-border bg-card/70">
              {navigateItems.map((item) => (
                <li
                  key={item.label}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                >
                  <span className="text-foreground">{item.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {item.keys.map((keyCap) => (
                      <Kbd key={keyCap} variant="outline">
                        {keyCap}
                      </Kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <DialogFooter variant="bare" className="pt-0">
          <DialogClose render={<Button variant="outline" size="sm" />}>Done</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ActionView({
  echoProjectId = null,
  selectedActionId = null,
}: {
  readonly echoProjectId?: EchoProjectId | null;
  readonly selectedActionId?: ActionId | null;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const location = useLocation();
  const t3Threads = useT3ThreadShells();
  const toggleOrchestrator = useOrchestratorPanelStore((s) => s.toggle);

  const [ownWords, setOwnWords] = useState("");
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [ruleText, setRuleText] = useState("");
  const [attachedSideChatNote, setAttachedSideChatNote] = useState<string | null>(null);
  const [pickingOptionId, setPickingOptionId] = useState<string | null>(null);
  const [showAskFirst, setShowAskFirst] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [showEvidence, setShowEvidence] = useState(true);
  const [showKeyHelp, setShowKeyHelp] = useState(false);
  const [busy, setBusy] = useState(false);

  const replyRef = useRef<HTMLTextAreaElement>(null);
  const pickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openActions = selectOpenActions(state, echoProjectId);
  const handledActions = selectHandledForYouActions(state, echoProjectId);

  const activeAction: Action | null = selectedActionId
    ? (state.actions.get(selectedActionId) ?? openActions[0] ?? null)
    : (openActions[0] ?? null);

  const activeActionKey = activeAction?.id ?? null;
  const [trackedActionKey, setTrackedActionKey] = useState<ActionId | null>(activeActionKey);
  if (trackedActionKey !== activeActionKey) {
    setTrackedActionKey(activeActionKey);
    setOwnWords("");
    setSaveAsRule(false);
    setRuleText("");
    setAttachedSideChatNote(null);
    setPickingOptionId(null);
    setShowAskFirst(false);
    setSnoozeOpen(false);
  }

  useEffect(() => {
    return () => {
      if (pickTimerRef.current !== null) {
        clearTimeout(pickTimerRef.current);
        pickTimerRef.current = null;
      }
    };
  }, [activeActionKey]);

  const activeProject = activeAction?.echoProjectId
    ? (state.projects.get(activeAction.echoProjectId) ?? null)
    : echoProjectId
      ? (state.projects.get(echoProjectId) ?? null)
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
    threadShell?.title.trim() || (activeAction?.threadId ? `Thread ${activeAction.threadId.slice(0, 8)}` : null);

  const activeIndex = activeAction
    ? openActions.findIndex((a) => a.id === activeAction.id)
    : -1;
  const showPager = openActions.length >= 2 && activeIndex >= 0;

  const showComposerDock =
    activeAction !== null &&
    activeAction.status === "open" &&
    activeAction.steps.length === 0;

  const recommendedOptionId = activeAction ? resolveRecommendedOptionId(activeAction) : null;
  const recommendedOption =
    activeAction && recommendedOptionId
      ? (activeAction.options.find((o) => o.id === recommendedOptionId) ?? null)
      : null;
  const enterOptionId = recommendedOptionId ?? activeAction?.options[0]?.id ?? null;

  const openBoard = () => {
    const targetProject = echoProjectId ?? activeAction?.echoProjectId ?? null;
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
    const fallbackProjectId = echoProjectId ?? action.echoProjectId;
    if (fallbackProjectId) {
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId: fallbackProjectId },
      });
    } else {
      void navigate({ to: "/echo" });
    }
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
    setBusy(true);
    try {
      const ruleToSave = saveAsRule
        ? (ruleText.trim() || action.recommendation?.suggestedRule || "")
        : "";
      const resolution = {
        ...payload,
        ...(attachedSideChatNote ? { sideChatNote: attachedSideChatNote } : {}),
      };
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution,
        ...(ruleToSave ? { saveRuleText: ruleToSave } : {}),
      });
      setOwnWords("");
      setSaveAsRule(false);
      setRuleText("");
      setAttachedSideChatNote(null);
      setPickingOptionId(null);
      toastManager.add({
        title: "Action resolved",
        description: action.ask,
        type: "success",
      });
      advanceAfterAction(action);
    } catch (err) {
      setPickingOptionId(null);
      toastManager.add({
        title: "Failed to resolve Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const pickOptionWithBeat = (action: Action, optionId: string) => {
    if (busy || pickingOptionId !== null) return;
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
      toastManager.add({
        title: "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
      });
      advanceAfterAction(action);
    } catch (err) {
      toastManager.add({
        title: "Failed to snooze Action",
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
        title: "Failed to wake Action",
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
      toastManager.add({
        title: "Action dismissed",
        description: action.ask,
      });
      advanceAfterAction(action);
    } catch (err) {
      toastManager.add({
        title: "Failed to dismiss Action",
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
        title: "Failed to reopen Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  // Keyboard triage active only on `/echo/*` when no input/dialog/sheet has focus (Spec 6.7)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (showKeyHelp || showAskFirst) {
        if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
          if (showKeyHelp) {
            event.preventDefault();
            setShowKeyHelp(false);
          }
        }
        return;
      }

      if (snoozeOpen) {
        if ((event.key === "s" || event.key === "S") && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          setSnoozeOpen(false);
        }
        return;
      }

      const canPickDirectOptions =
        activeAction !== null &&
        activeAction.status === "open" &&
        activeAction.steps.length === 0 &&
        activeAction.options.length > 0;

      const handled = dispatchEchoKey(event, location.pathname, {
        onNextAction: () => {
          if (activeIndex >= 0) {
            const next = openActions[activeIndex + 1];
            if (next) {
              void navigate({ to: "/echo/actions/$actionId", params: { actionId: next.id } });
            }
            return;
          }
          const nextId = getAdjacentActionId(openActions, activeAction?.id ?? null, 1);
          if (nextId) {
            void navigate({ to: "/echo/actions/$actionId", params: { actionId: nextId } });
          }
        },
        onPrevAction: () => {
          if (activeIndex >= 0) {
            const prev = openActions[activeIndex - 1];
            if (prev) {
              void navigate({ to: "/echo/actions/$actionId", params: { actionId: prev.id } });
            }
            return;
          }
          const prevId = getAdjacentActionId(openActions, activeAction?.id ?? null, -1);
          if (prevId) {
            void navigate({ to: "/echo/actions/$actionId", params: { actionId: prevId } });
          }
        },
        onPickOption: canPickDirectOptions
          ? (idx) => {
              const opt = activeAction.options[idx];
              if (opt) pickOptionWithBeat(activeAction, opt.id);
            }
          : undefined,
        onConfirmRecommended: canPickDirectOptions
          ? () => {
              if (enterOptionId) pickOptionWithBeat(activeAction, enterOptionId);
            }
          : undefined,
        onFocusReply: showComposerDock
          ? () => {
              replyRef.current?.focus();
            }
          : undefined,
        onToggleAskFirst: activeAction
          ? () => setShowAskFirst((v) => !v)
          : undefined,
        onSnooze:
          activeAction?.status === "open"
            ? () => setSnoozeOpen((v) => !v)
            : undefined,
        onToggleEvidence:
          activeAction && activeAction.evidence.length > 0
            ? () => setShowEvidence((v) => !v)
            : undefined,
        onOpenThread:
          activeAction?.environmentId && activeAction.threadId
            ? () => openThreadForAction(activeAction)
            : undefined,
        onOpenBoard: openBoard,
        onToggleOrchestrator: toggleOrchestrator,
        onToggleHelp: () => setShowKeyHelp((v) => !v),
      });
      if (handled) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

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
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
            className="inline-flex cursor-pointer items-center rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <WorkspaceBreadcrumbText>Home</WorkspaceBreadcrumbText>
          </button>
        )}
      </WorkspaceBreadcrumbItem>

      {activeAction?.environmentId && activeAction.threadId && resolvedThreadTitle ? (
        <>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem className="min-w-0 shrink">
            <SharedTooltipTrigger
              side="bottom"
              label={
                <span className="inline-flex items-center gap-1.5">
                  <span>Open thread in T3 Code</span>
                  <Kbd>O</Kbd>
                </span>
              }
              render={
                <button
                  type="button"
                  onClick={() => openThreadForAction(activeAction)}
                  className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem className="min-w-0 shrink">
            <button
              type="button"
              onClick={() => openGoalForAction(activeAction.echoProjectId!, linkedGoal.id)}
              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <TargetIcon className="size-3.5 shrink-0" />
              <WorkspaceBreadcrumbText className="max-w-[180px] sm:max-w-[220px]">
                {linkedGoal.title}
              </WorkspaceBreadcrumbText>
            </button>
          </WorkspaceBreadcrumbItem>
        </>
      ) : null}

      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem current className="min-w-0 flex-1">
        <WorkspaceBreadcrumbText className="max-w-[220px] sm:max-w-[360px]">
          {activeAction ? activeAction.ask : "Actions"}
        </WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );

  const headerRight = (
    <div className="flex items-center gap-1.5">
      {showPager ? (
        <ActionPager
          openActions={openActions}
          activeIndex={activeIndex}
          projects={state.projects}
          onNavigateAction={(actionId) =>
            void navigate({ to: "/echo/actions/$actionId", params: { actionId } })
          }
        />
      ) : null}

      <SharedTooltipTrigger
        side="bottom"
        label={
          <span className="inline-flex items-center gap-1.5">
            <span>Keyboard shortcuts</span>
            <Kbd>?</Kbd>
          </span>
        }
        render={
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label="Keyboard shortcuts"
            onClick={() => setShowKeyHelp(true)}
          />
        }
      >
        <KeyboardIcon className="size-4" />
      </SharedTooltipTrigger>
    </div>
  );

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader left={breadcrumbLeft} right={headerRight} />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea className="min-h-0 flex-1">
          <div
            className={cn(
              "mx-auto max-w-[800px] px-6 pt-8 sm:px-10",
              showComposerDock ? "pb-56" : "pb-16",
            )}
          >
            {!activeAction ? (
              /* Calm All Clear card (mockup .clear) */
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
                {/* Context Facts Strip */}
                <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                      actionKindPillClass(activeAction.kind),
                    )}
                  >
                    <ActionKindIcon kind={activeAction.kind} className="size-3.5 shrink-0" />
                    <span>{actionKindLabel(activeAction.kind)}</span>
                  </span>

                  {activeAction.status === "snoozed" ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Badge variant="secondary" size="sm">
                        Snoozed
                        {activeAction.snoozedUntil
                          ? ` · back ${formatSnoozedUntilLabel(activeAction.snoozedUntil)}`
                          : ""}
                      </Badge>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => void wakeAction(activeAction)}
                      >
                        Wake now
                      </Button>
                    </span>
                  ) : activeAction.status !== "open" ? (
                    <Badge
                      variant={activeAction.status === "resolved" ? "success" : "secondary"}
                      size="sm"
                    >
                      {activeAction.status === "resolved"
                        ? "Resolved"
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
                      onClick={() => openGoalForAction(activeAction.echoProjectId!, linkedGoal.id)}
                      className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <TargetIcon className="size-3.5 shrink-0" />
                      <span className="max-w-[240px] truncate">
                        {linkedGoal.title} · {linkedCheck.text}
                      </span>
                    </button>
                  ) : null}

                  {activeAction.environmentId && activeAction.threadId ? (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      className="ml-auto"
                      onClick={() => openThreadForAction(activeAction)}
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      <span>Open in T3 Code</span>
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

                {/* Echo's Recommendation Callout */}
                {activeAction.recommendation ? (
                  <div className="mt-5 rounded-xl border border-info/25 bg-info/[0.04] px-4 py-3 text-sm">
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-info-foreground">
                        <SparklesIcon className="size-3.5 shrink-0 text-info" />
                        <span>Echo&apos;s recommendation</span>
                      </span>
                      {recommendedOption ? (
                        <Badge variant="info" size="sm">
                          {recommendedOption.label}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="leading-relaxed text-pretty text-foreground/90">
                      {activeAction.recommendation.rationale}
                    </p>
                  </div>
                ) : null}

                {/* Interactive Option Cards (open, no wizard steps) */}
                {activeAction.status === "open" &&
                activeAction.steps.length === 0 &&
                activeAction.options.length > 0 ? (
                  <div className="mt-6 space-y-2" role="group" aria-label="Action options">
                    {activeAction.options.map((opt, idx) => {
                      const isRecommended = opt.id === recommendedOptionId;
                      const isEnterTarget = opt.id === enterOptionId;
                      const isPicking = pickingOptionId === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy || (pickingOptionId !== null && !isPicking)}
                          onClick={() => pickOptionWithBeat(activeAction, opt.id)}
                          className={cn(
                            "group flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                            isPicking
                              ? "border-primary bg-primary/[0.1] ring-2 ring-primary/25"
                              : isRecommended
                                ? "border-primary/40 bg-primary/[0.04] hover:bg-primary/[0.08]"
                                : "border-border bg-card hover:bg-accent/50",
                          )}
                        >
                          <span
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                              isPicking
                                ? "border-primary bg-primary"
                                : "border-foreground/35 bg-background group-hover:border-foreground/60",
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
                                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                  <SparklesIcon className="size-3" />
                                  <span>Recommended</span>
                                </span>
                              ) : null}
                            </span>
                            {opt.hint && opt.hint !== opt.label ? (
                              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                                {opt.hint}
                              </span>
                            ) : null}
                          </span>

                          <span className="flex shrink-0 items-center gap-1.5">
                            {idx < 3 ? <Kbd variant="outline">{idx + 1}</Kbd> : null}
                            {isEnterTarget ? <Kbd variant="outline">Enter</Kbd> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Multi-Step Wizard */}
                {activeAction.status === "open" && activeAction.steps.length > 0 ? (
                  <div className="mt-6 space-y-2.5">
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
                    <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs">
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
                        side="bottom"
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
                ) : null}

                {/* Resolved summary banner when inspecting a resolved action */}
                {activeAction.status === "resolved" && activeAction.resolution ? (
                  <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <CheckCircle2Icon className="size-4 shrink-0 text-success" />
                      <div className="min-w-0">
                        <p className="font-medium text-foreground">
                          {activeAction.resolution.optionId
                            ? (activeAction.options.find(
                                (o) => o.id === activeAction.resolution?.optionId,
                              )?.label ?? activeAction.resolution.optionId)
                            : activeAction.resolution.note
                              ? activeAction.resolution.note
                              : "Answered"}
                        </p>
                        {activeAction.resolution.rationale ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {activeAction.resolution.rationale}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        void reopenHandledAction(
                          activeAction,
                          Boolean(activeAction.undo?.instruction && !activeAction.undo.undoneAt),
                        )
                      }
                    >
                      <RotateCcwIcon className="size-3" />
                      <span>Reopen</span>
                    </Button>
                  </div>
                ) : null}

                {/* Evidence Section */}
                {activeAction.evidence.length > 0 ? (
                  <section className="mt-8">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <h2 className="text-xs font-medium text-muted-foreground">
                        Evidence{" "}
                        <span className="tabular-nums text-muted-foreground/75">
                          ({activeAction.evidence.length})
                        </span>
                      </h2>
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        onClick={() => setShowEvidence((v) => !v)}
                      >
                        <span>{showEvidence ? "Hide" : "Show"}</span>
                        <Kbd variant="outline">E</Kbd>
                      </Button>
                    </div>
                    {showEvidence ? <EvidenceBlocks blocks={activeAction.evidence} /> : null}
                  </section>
                ) : null}
              </article>
            )}

            {/* Handled for you (resolvedBy === "echo") */}
            {handledActions.length > 0 ? (
              <section className="mt-10">
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">Handled for you</h2>
                  <span className="text-xs text-muted-foreground/75 tabular-nums">
                    {handledActions.length}
                  </span>
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                  {handledActions.slice(0, 8).map((item) => {
                    const isUndone = Boolean(item.undo?.undoneAt);
                    const age = shortAge(item.resolvedAt ?? item.createdAt);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap"
                      >
                        <EchoMark
                          size={15}
                          className={isUndone ? "opacity-45" : undefined}
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "truncate text-sm font-medium",
                              isUndone
                                ? "text-muted-foreground line-through"
                                : "text-foreground",
                            )}
                          >
                            {item.ask}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-muted-foreground">
                            {isUndone
                              ? "Undone — thread was notified"
                              : (item.resolution?.rationale ?? item.summary)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {age ? (
                            <span className="mr-1 text-xs text-muted-foreground tabular-nums">
                              {age}
                            </span>
                          ) : null}
                          {!isUndone && item.undo?.instruction ? (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={busy}
                              onClick={() => void reopenHandledAction(item, true)}
                            >
                              <RotateCcwIcon className="size-3" />
                              <span>Undo</span>
                            </Button>
                          ) : null}
                          <Button
                            variant="ghost-muted"
                            size="xs"
                            disabled={busy}
                            onClick={() => void reopenHandledAction(item, false)}
                          >
                            Reopen
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </div>
        </ScrollArea>

        {/* Floating Glass Action Composer Dock */}
        {showComposerDock && activeAction ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-background via-background/95 to-transparent px-4 pt-8 pb-4 sm:px-8">
            <div className="pointer-events-auto mx-auto max-w-[736px] space-y-2 rounded-2xl border border-input/80 bg-card/90 p-2.5 shadow-xl backdrop-blur-md">
              {/* Attached side-chat note chip */}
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

              {/* Single-line auto-growing reply field + circular send */}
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
                  className="min-w-0 flex-1 text-sm text-foreground placeholder:text-muted-foreground"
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

              {/* Compact inline rule refinement input when checkbox is checked */}
              {saveAsRule && activeAction.echoProjectId !== null ? (
                <Input
                  size="compact"
                  placeholder={
                    activeAction.recommendation?.suggestedRule ??
                    "Describe the rule for future similar situations..."
                  }
                  value={ruleText}
                  disabled={busy}
                  onChange={(e) => setRuleText(e.target.value)}
                />
              ) : null}

              {/* Bottom controls strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                {activeAction.echoProjectId !== null ? (
                  <label className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground">
                    <Checkbox
                      checked={saveAsRule}
                      disabled={busy}
                      onCheckedChange={(checked) => setSaveAsRule(Boolean(checked))}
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
          </div>
        ) : null}
      </div>

      {/* Ask-first side drawer */}
      {activeAction ? (
        <AskFirst
          key={activeAction.id}
          actionId={activeAction.id}
          actionAsk={activeAction.ask}
          open={showAskFirst}
          onOpenChange={setShowAskFirst}
          onAttachNote={(note) => setAttachedSideChatNote(note)}
        />
      ) : null}

      {/* Keyboard shortcuts reference dialog */}
      <ShortcutsDialog open={showKeyHelp} onOpenChange={setShowKeyHelp} />
    </SidebarInset>
  );
}
