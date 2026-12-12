import { ActionImpact } from "./ActionImpact";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectActionsForThread, selectAllScopedActions } from "@echo/client-runtime/state/actions";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type ActionKind,
  type SpaceId,
  type ScopedThreadRef,
} from "@echo/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  InboxIcon,
  Maximize2Icon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useOpenAction } from "./useActionOrigin";
import { useEcho } from "../EchoProvider";
import { EchoMark, shortAge } from "../components/EchoBrand";
import { findGoalForAction } from "../sidebar/scope";
import {
  type ActionsSurfaceFilter,
  useOrchestratorPanelStore,
} from "../stores/orchestratorPanelStore";
import {
  Badge,
  Button,
  Input,
  ScrollArea,
  Spinner,
  cn,
  toastManager,
  useRightPanelStore,
  useT3ThreadShells,
} from "../t3";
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
} from "./ActionView.logic";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { AskFirst, useActionSideChat } from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { SnoozeMenu } from "./SnoozeMenu";

export function formatDiscussActionPrompt(action: Action): string {
  const chosenOption = action.resolution?.optionId
    ? (action.options.find((o) => o.id === action.resolution?.optionId)?.label ??
      action.resolution.optionId)
    : null;
  const parts: Array<string> = [`Regarding action "${action.ask}" (${action.status}):`];
  if (chosenOption) {
    parts.push(`Decision: ${chosenOption}.`);
  } else if (action.resolution?.note) {
    parts.push(`Decision note: ${action.resolution.note}`);
  }
  if (action.resolution?.rationale) {
    parts.push(`Rationale: ${action.resolution.rationale}`);
  }
  if (action.status === "snoozed" && action.snoozedUntil) {
    parts.push(`Snoozed until ${formatSnoozedUntilLabel(action.snoozedUntil)}.`);
  }
  parts.push("Can you review this with me?");
  return parts.join(" ");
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

function matchesActionsFilter(action: Action, filter: ActionsSurfaceFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "open":
      return action.status === "open";
    case "snoozed":
      return action.status === "snoozed";
    case "by_you":
      return action.status === "resolved" && action.resolvedBy !== "echo";
    case "by_echo":
      return action.status === "resolved" && action.resolvedBy === "echo";
    case "dismissed":
      return action.status === "dismissed" || action.status === "expired";
  }
}

function actionStatusPill(action: Action): {
  readonly label: string;
  readonly variant: "warning" | "info" | "success" | "secondary" | "outline";
} {
  if (action.status === "open") {
    return { label: "Open", variant: "warning" };
  }
  if (action.status === "snoozed") {
    return { label: "Snoozed", variant: "info" };
  }
  if (action.status === "resolved") {
    return action.resolvedBy === "echo"
      ? { label: "By Echo", variant: "success" }
      : { label: "By you", variant: "success" };
  }
  if (action.status === "dismissed") {
    return { label: "Dismissed", variant: "secondary" };
  }
  return { label: "Expired", variant: "outline" };
}

function actionResolutionSummary(action: Action): string | null {
  if (action.status === "snoozed") {
    return action.snoozedUntil
      ? `Returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
      : "Snoozed";
  }
  if (action.status === "resolved") {
    const optionLabel = action.resolution?.optionId
      ? (action.options.find((o) => o.id === action.resolution?.optionId)?.label ??
        action.resolution.optionId)
      : null;
    if (optionLabel) {
      return action.resolution?.savedRule ? `${optionLabel} · Rule saved` : optionLabel;
    }
    if (action.resolution?.note) {
      return action.resolution.note;
    }
    const answersCount = action.resolution?.answers
      ? Object.keys(action.resolution.answers).length
      : 0;
    if (answersCount > 0) {
      return `Answered ${answersCount} ${answersCount === 1 ? "step" : "steps"}`;
    }
    return (
      action.resolution?.rationale ??
      (action.resolvedBy === "echo" ? "Handled for you" : "Resolved")
    );
  }
  if (action.status === "dismissed") {
    return "Dismissed without answering";
  }
  if (action.status === "expired") {
    return "Expired";
  }
  return action.summary || null;
}

const FILTER_OPTIONS: ReadonlyArray<{
  readonly id: ActionsSurfaceFilter;
  readonly label: string;
}> = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "snoozed", label: "Snoozed" },
  { id: "by_you", label: "By you" },
  { id: "by_echo", label: "By Echo" },
  { id: "dismissed", label: "Dismissed or expired" },
];

interface ListVisit {
  search: string;
  filter: ActionsSurfaceFilter;
  scrollTop: number;
}

const listVisits = new Map<string, ListVisit>();
const detailVisits = new Map<string, ActionId>();

function useVisitKey(thread: ScopedThreadRef | null, spaceId: SpaceId | null) {
  const { activeMasterEnvironmentId } = useEcho();
  const entry = useLocation().state.__TSR_key;
  return JSON.stringify([
    activeMasterEnvironmentId,
    entry,
    spaceId,
    thread?.environmentId,
    thread?.threadId,
  ]);
}

/**
 * Native `Actions` surface shared by full-stage `OrchestratorView` (Root / Space scope)
 * and worker thread right panels (`kind: "echo-actions"`, thread-scoped).
 * Lists open, snoozed, and past decisions with filter pills, search, and inline quick controls.
 */
export function ActionsSurface({
  spaceId = null,
  threadRef = null,
  filter: controlledFilter,
  onFilterChange,
  onSelectAction,
}: {
  readonly spaceId?: SpaceId | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly filter?: ActionsSurfaceFilter | undefined;
  readonly onFilterChange?: ((filter: ActionsSurfaceFilter) => void) | undefined;
  readonly onSelectAction: (actionId: ActionId) => void;
}) {
  const { state, mutate } = useEcho();
  const key = useVisitKey(threadRef, spaceId);
  const surface = useRef<HTMLDivElement>(null);
  const [uncontrolledFilter, setUncontrolledFilter] = useState<ActionsSurfaceFilter>(
    () => listVisits.get(key)?.filter ?? "all",
  );
  const [search, setSearch] = useState(() => listVisits.get(key)?.search ?? "");
  const [busyActionId, setBusyActionId] = useState<ActionId | null>(null);

  const filter = controlledFilter ?? uncontrolledFilter;
  useLayoutEffect(() => {
    const viewport = surface.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!viewport) return;
    const previous = listVisits.get(key);
    if (previous && previous.filter === filter && previous.search === search) {
      viewport.scrollTop = previous.scrollTop;
    } else {
      viewport.scrollTop = 0;
    }
    const save = () => {
      listVisits.set(key, { search, filter, scrollTop: viewport.scrollTop });
      if (listVisits.size > 80) listVisits.delete(listVisits.keys().next().value!);
    };
    save();
    viewport.addEventListener("scroll", save, { passive: true });
    return () => viewport.removeEventListener("scroll", save);
  }, [key, filter, search]);
  const setFilter = (next: ActionsSurfaceFilter) => {
    if (onFilterChange) {
      onFilterChange(next);
    } else {
      setUncontrolledFilter(next);
    }
  };

  const scopedActions =
    threadRef !== null
      ? selectActionsForThread(state, threadRef.environmentId, threadRef.threadId)
      : selectAllScopedActions(state, spaceId);

  const countsByFilter: Record<ActionsSurfaceFilter, number> = {
    all: scopedActions.length,
    open: 0,
    snoozed: 0,
    by_you: 0,
    by_echo: 0,
    dismissed: 0,
  };
  for (const act of scopedActions) {
    if (act.status === "open") countsByFilter.open += 1;
    else if (act.status === "snoozed") countsByFilter.snoozed += 1;
    else if (act.status === "resolved") {
      if (act.resolvedBy === "echo") countsByFilter.by_echo += 1;
      else countsByFilter.by_you += 1;
    } else {
      countsByFilter.dismissed += 1;
    }
  }

  const q = search.trim().toLowerCase();
  const filteredActions = scopedActions.filter((action) => {
    if (!matchesActionsFilter(action, filter)) return false;
    if (!q) return true;
    const spaceName = action.spaceId
      ? (state.spaces.get(action.spaceId)?.name.toLowerCase() ?? "")
      : "";
    const optionMatch = action.options.some((opt) => opt.label.toLowerCase().includes(q));
    return (
      action.ask.toLowerCase().includes(q) ||
      action.summary.toLowerCase().includes(q) ||
      spaceName.includes(q) ||
      (action.resolution?.note?.toLowerCase().includes(q) ?? false) ||
      (action.resolution?.rationale?.toLowerCase().includes(q) ?? false) ||
      (action.resolution?.savedRule?.toLowerCase().includes(q) ?? false) ||
      optionMatch
    );
  });

  const handleSnooze = async (action: Action, preset: SnoozePreset) => {
    if (busyActionId === action.id) return;
    const wasSnoozed = action.status === "snoozed";
    setBusyActionId(action.id);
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
            void mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
          },
        },
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't snooze Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleWake = async (action: Action) => {
    if (busyActionId === action.id) return;
    setBusyActionId(action.id);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
      toastManager.add({ title: "Action woken", description: action.ask, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Couldn't wake Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleReopen = async (action: Action, sendUndoToThread: boolean) => {
    if (busyActionId === action.id) return;
    setBusyActionId(action.id);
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
        title: "Couldn't reopen Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div
      ref={surface}
      data-echo-actions-surface=""
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Search + Filter Pills */}
      <div className="shrink-0 space-y-2 border-b border-border/60 px-3 pt-1 pb-2.5">
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            size="compact"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            placeholder="Search actions and decisions…"
            aria-label="Search actions and decisions"
            className="w-full [&_input]:pl-8"
          />
        </div>

        <div
          role="tablist"
          aria-label="Filter actions by status"
          className="flex flex-wrap items-center gap-1"
        >
          {FILTER_OPTIONS.map((option) => {
            const count = countsByFilter[option.id];
            const active = filter === option.id;
            if (option.id !== "all" && option.id !== "snoozed" && count === 0 && !active) {
              return null;
            }
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(option.id)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <span>{option.label}</span>
                {count > 0 ? (
                  <span className="text-2xs opacity-70 tabular-nums">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Action List */}
      <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
        {filteredActions.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
            <InboxIcon className="size-6 text-muted-foreground/60" />
            <p className="mt-3 text-xs font-medium text-foreground">
              {q
                ? "No matching actions"
                : filter === "all"
                  ? threadRef
                    ? "No actions on this thread yet"
                    : "No actions yet"
                  : `No ${FILTER_OPTIONS.find((f) => f.id === filter)?.label.toLowerCase() ?? ""} actions`}
            </p>
            <p className="mt-1 max-w-[28ch] text-2xs leading-relaxed text-muted-foreground">
              {q
                ? `Nothing matches "${search.trim()}".`
                : "Approvals, questions, snoozed items, and past decisions will appear here."}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border/50">
            {filteredActions.map((action) => {
              const space = action.spaceId ? (state.spaces.get(action.spaceId) ?? null) : null;
              const goal = findGoalForAction(state, action);
              const statusPill = actionStatusPill(action);
              const snippet = actionResolutionSummary(action);
              const isBusy = busyActionId === action.id;
              const timestamp =
                action.status === "open"
                  ? shortAge(action.createdAt)
                  : action.status === "snoozed"
                    ? null
                    : shortAge(action.resolvedAt ?? action.createdAt);

              return (
                <li
                  key={action.id}
                  data-action-surface-row={action.id}
                  className="group/row relative transition-colors hover:bg-accent/40"
                >
                  <button
                    type="button"
                    onClick={() => onSelectAction(action.id)}
                    className="flex w-full cursor-pointer flex-col gap-1 px-3 py-2.5 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                      <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
                        <ActionKindGlyph kind={action.kind} className="size-2.5" />
                        <span>{actionKindLabel(action.kind)}</span>
                      </Badge>
                      <Badge variant={statusPill.variant} size="sm">
                        {action.resolvedBy === "echo" && action.status === "resolved" ? (
                          <EchoMark size={10} />
                        ) : null}
                        <span>{statusPill.label}</span>
                      </Badge>
                      {spaceId === null && threadRef === null && space ? (
                        <span className="inline-flex min-w-0 items-center gap-1 truncate">
                          <SpaceIcon space={space} size={14} />
                          <span className="truncate">{space.name}</span>
                        </span>
                      ) : null}
                      {timestamp ? (
                        <span className="ml-auto shrink-0 tabular-nums">{timestamp}</span>
                      ) : null}
                    </div>

                    <p className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
                      {action.ask}
                    </p>

                    {snippet ? (
                      <p className="line-clamp-1 text-2xs text-muted-foreground">{snippet}</p>
                    ) : null}
                  </button>

                  {/* Quick hover/inline row controls */}
                  <div className="flex items-center justify-end gap-1 px-3 pb-2">
                    {action.status === "open" ? (
                      <SnoozeMenu
                        disabled={isBusy}
                        dueAt={goal?.dueAt ?? null}
                        environmentId={action.environmentId}
                        side="bottom"
                        align="end"
                        showShortcut={false}
                        stopTriggerPropagation
                        triggerLabel="Snooze"
                        triggerRender={<Button variant="ghost-muted" size="xs" disabled={isBusy} />}
                        onSelectPreset={(preset) => void handleSnooze(action, preset)}
                      />
                    ) : action.status === "snoozed" ? (
                      <>
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          disabled={isBusy}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleWake(action);
                          }}
                        >
                          <AlarmClockIcon className="size-3" />
                          <span>Wake</span>
                        </Button>
                        <SnoozeMenu
                          disabled={isBusy}
                          dueAt={goal?.dueAt ?? null}
                          environmentId={action.environmentId}
                          side="bottom"
                          align="end"
                          showShortcut={false}
                          stopTriggerPropagation
                          triggerLabel="Change time"
                          triggerRender={
                            <Button variant="ghost-muted" size="xs" disabled={isBusy} />
                          }
                          onSelectPreset={(preset) => void handleSnooze(action, preset)}
                        />
                      </>
                    ) : !canReopenAction(action) ? null : action.status === "resolved" &&
                      action.resolvedBy === "echo" ? (
                      !action.undo?.undoneAt ? (
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          disabled={isBusy}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleReopen(action, Boolean(action.undo?.instruction));
                          }}
                        >
                          <RotateCcwIcon className="size-3" />
                          <span>Undo</span>
                        </Button>
                      ) : null
                    ) : action.status !== "expired" ? (
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        disabled={isBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleReopen(action, false);
                        }}
                      >
                        <RotateCcwIcon className="size-3" />
                        <span>Reopen</span>
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </ScrollArea>
    </div>
  );
}

/**
 * Peer Action Detail surface rendered inside `OrchestratorView`'s right panel (as a closable tab
 * next to `Actions`) OR inline inside a worker thread's `echo-actions` surface.
 * Provides full audit visibility (outcome, rationale, saved rule, side-chat Q&A, evidence) plus
 * quick triage, `"Discuss in chat"` quoting into the Orchestrator, and `"Full page"` expansion.
 */
export function ActionDetailSurface({
  actionId,
  threadRef,
  onBack,
  onDiscussInChat,
}: {
  readonly actionId: ActionId;
  readonly threadRef?: ScopedThreadRef;
  readonly onBack?: (() => void) | undefined;
  readonly onDiscussInChat?: ((prompt: string) => void) | undefined;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const openAction = useOpenAction();
  const spaceId = useEffectiveSpaceId();
  const openFullPage = () =>
    openAction(actionId, {
      spaceId,
      fromPanel: true,
      collection: threadRef
        ? { kind: "thread", environmentId: threadRef.environmentId, threadId: threadRef.threadId }
        : { kind: "workspace" },
    });
  const t3Threads = useT3ThreadShells();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const action = state.actions.get(actionId) ?? null;
  const sideChat = useActionSideChat({ actionId: action?.id ?? null });

  if (!action) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-10 text-center">
        <XCircleIcon className="size-6 text-muted-foreground" />
        <p className="text-xs font-medium text-foreground">Action not found</p>
        {onBack ? (
          <Button variant="outline" size="xs" onClick={onBack}>
            <ArrowLeftIcon className="size-3" />
            <span>Back to Actions</span>
          </Button>
        ) : null}
      </div>
    );
  }

  const space = action.spaceId ? (state.spaces.get(action.spaceId) ?? null) : null;
  const linkedCheck = action.checkId ? (state.checks.get(action.checkId) ?? null) : null;
  const linkedGoal = linkedCheck ? (state.goals.get(linkedCheck.goalId) ?? null) : null;
  const threadShell =
    action.environmentId && action.threadId
      ? (t3Threads.find(
          (t) => t.environmentId === action.environmentId && t.id === action.threadId,
        ) ?? null)
      : null;

  const isOpen = action.status === "open";
  const decision = actionDecision(action);
  const recommendedOptionId = resolveRecommendedOptionId(action);
  const resolvedAnswers = formatResolvedAnswers(action);
  const statusPill = actionStatusPill(action);

  const handleResolveOption = async (optionId: string) => {
    if (busy || !acceptsActionReply(action, { optionId })) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        resolution: { optionId },
      });
      sideChat.clearAttached();
      toastManager.add({ title: "Action resolved", description: action.ask, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Couldn't resolve Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleSnooze = async (preset: SnoozePreset) => {
    if (busy) return;
    const wasSnoozed = action.status === "snoozed";
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil: preset.snoozedUntil,
      });
      toastManager.add({
        title: wasSnoozed ? "Snooze time updated" : "Action snoozed",
        description: `Returns ${preset.toastLabel}.`,
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't snooze Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleWake = async () => {
    if (busy) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsWake, { actionId: action.id });
      toastManager.add({ title: "Action back in inbox", description: action.ask, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Couldn't wake Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    if (busy) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, { actionId: action.id });
      toastManager.add({ title: "Action dismissed", description: action.ask });
    } catch (err) {
      toastManager.add({
        title: "Couldn't dismiss Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleReopen = async (sendUndoToThread: boolean) => {
    if (busy) return;
    if (submitting.current) return;
    submitting.current = true;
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
        title: "Couldn't reopen Action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleAskMeNextTime = async () => {
    if (busy || !action.spaceId) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.rulesCreate, {
        spaceId: action.spaceId,
        text: `Ask me before handling: ${action.ask}`,
      });
      toastManager.add({
        title: "Echo will ask you next time",
        description: "Added to this space's learned rules.",
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't save rule",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      data-echo-action-detail-surface={action.id}
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Toolbar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {onBack ? (
            <Button variant="ghost-muted" size="xs" onClick={onBack}>
              <ArrowLeftIcon className="size-3.5" />
              <span>Actions</span>
            </Button>
          ) : (
            <>
              <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
                <ActionKindGlyph kind={action.kind} className="size-2.5" />
                <span>{actionKindLabel(action.kind)}</span>
              </Badge>
              <Badge variant={statusPill.variant} size="sm">
                {statusPill.label}
              </Badge>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onDiscussInChat ? (
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => onDiscussInChat(formatDiscussActionPrompt(action))}
            >
              <MessageSquarePlusIcon className="size-3.5" />
              <span>Discuss</span>
            </Button>
          ) : null}
          <Button variant="ghost-muted" size="xs" onClick={openFullPage}>
            <Maximize2Icon className="size-3" />
            <span>Full page</span>
          </Button>
        </div>
      </div>

      {/* Scrollable Body */}
      <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
        <div className="space-y-4 px-4 py-4">
          {/* Context badges & timestamps */}
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            {onBack ? (
              <>
                <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
                  <ActionKindGlyph kind={action.kind} className="size-2.5" />
                  <span>{actionKindLabel(action.kind)}</span>
                </Badge>
                <Badge variant={statusPill.variant} size="sm">
                  {statusPill.label}
                </Badge>
              </>
            ) : null}

            <span className="inline-flex items-center gap-1 tabular-nums">
              <ClockIcon className="size-3 shrink-0" />
              <span>
                {action.status === "open"
                  ? `Waiting ${shortAge(action.createdAt) || "now"}`
                  : action.status === "snoozed"
                    ? action.snoozedUntil
                      ? `Returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
                      : "Snoozed"
                    : action.status === "resolved"
                      ? `${action.resolvedBy === "echo" ? "Handled" : "Resolved"} ${shortAge(action.resolvedAt ?? action.createdAt) || "just now"}`
                      : `${action.status === "dismissed" ? "Dismissed" : "Expired"} ${shortAge(action.resolvedAt ?? action.createdAt) || "just now"}`}
              </span>
            </span>

            {space ? (
              <span className="inline-flex items-center gap-1">
                <SpaceIcon space={space} size={14} />
                <span>{space.name}</span>
              </span>
            ) : null}
          </div>

          {/* Ask & Summary */}
          <div className="space-y-1.5">
            <h2 className="text-base leading-snug font-semibold tracking-[-0.014em] text-foreground">
              {action.ask}
            </h2>
            {action.summary ? (
              <p className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                {action.summary}
              </p>
            ) : null}
          </div>

          <ActionImpact action={action} />

          {/* Links to Goal / Thread */}
          {(linkedGoal && action.spaceId) || (action.environmentId && action.threadId) ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {linkedGoal && action.spaceId ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void navigate({
                      to: "/echo/spaces/$spaceId/goals/$goalId",
                      params: { spaceId: action.spaceId!, goalId: linkedGoal.id },
                    })
                  }
                >
                  <TargetIcon className="size-3" />
                  <span className="max-w-[180px] truncate">{linkedGoal.title}</span>
                </Button>
              ) : null}
              {action.environmentId && action.threadId ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      state: threadRouteState(spaceId),
                      params: {
                        environmentId: action.environmentId!,
                        threadId: action.threadId!,
                      },
                    })
                  }
                >
                  <ExternalLinkIcon className="size-3" />
                  <span className="max-w-[180px] truncate">
                    {threadShell?.title || `Thread ${action.threadId.slice(0, 8)}`}
                  </span>
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* Status / Decision Card */}
          {action.status === "open" ? (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3">
              {decision ? (
                <ActionDecisionPanel
                  action={action}
                  disabled={busy}
                  onChoose={(id) => void handleResolveOption(id)}
                  onOpenThread={() => {
                    if (action.environmentId && action.threadId) {
                      void navigate({
                        to: "/$environmentId/$threadId",
                        state: threadRouteState(spaceId),
                        params: { environmentId: action.environmentId, threadId: action.threadId },
                      });
                    }
                  }}
                />
              ) : action.steps.length > 0 ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    This Action has {action.steps.length} steps to answer.
                  </span>
                  <Button size="xs" onClick={openFullPage}>
                    Answer in full view
                  </Button>
                </div>
              ) : action.options.length > 0 ? (
                <div className="space-y-1.5">
                  {action.options.map((opt) => {
                    const isRecommended = opt.id === recommendedOptionId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveOption(opt.id)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50",
                          isRecommended ? "border-success/40 bg-success/5" : "border-border",
                        )}
                      >
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <span>{opt.label}</span>
                          {isRecommended ? (
                            <span className="inline-flex items-center gap-0.5 text-2xs text-success-foreground">
                              <SparklesIcon className="size-3" />
                              <span>Recommended</span>
                            </span>
                          ) : null}
                        </span>
                        {opt.hint ? (
                          <span className="text-2xs text-muted-foreground">{opt.hint}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">Open in full view to type a reply.</span>
                  <Button size="xs" onClick={openFullPage}>
                    Open full view
                  </Button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
                <SnoozeMenu
                  disabled={busy}
                  dueAt={linkedGoal?.dueAt ?? null}
                  environmentId={action.environmentId}
                  side="bottom"
                  align="start"
                  showShortcut={false}
                  triggerRender={<Button variant="outline" size="xs" disabled={busy} />}
                  onSelectPreset={(preset) => void handleSnooze(preset)}
                />
                <Button
                  variant="ghost-muted"
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleDismiss()}
                >
                  <XIcon className="size-3" />
                  <span>Dismiss</span>
                </Button>
              </div>
            </div>
          ) : action.status === "snoozed" ? (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3 text-xs">
              <p className="font-medium text-foreground">
                Snoozed
                {action.snoozedUntil
                  ? ` · returns ${formatSnoozedUntilLabel(action.snoozedUntil)}`
                  : ""}
              </p>
              <p className="text-muted-foreground">
                Wakes automatically if the thread changes, or wake it now to answer.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="xs" disabled={busy} onClick={() => void handleWake()}>
                  {busy ? <Spinner size="xs" /> : <AlarmClockIcon className="size-3" />}
                  <span>Wake now</span>
                </Button>
                <SnoozeMenu
                  disabled={busy}
                  dueAt={linkedGoal?.dueAt ?? null}
                  environmentId={action.environmentId}
                  side="bottom"
                  align="start"
                  showShortcut={false}
                  triggerLabel="Change time"
                  triggerRender={<Button variant="outline" size="xs" disabled={busy} />}
                  onSelectPreset={(preset) => void handleSnooze(preset)}
                />
              </div>
            </div>
          ) : action.status === "resolved" ? (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3 text-xs">
              <div className="flex items-start gap-2">
                {action.resolvedBy === "echo" ? (
                  <EchoMark size={14} className="mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-medium text-foreground">
                    {action.resolution?.optionId
                      ? (action.options.find((o) => o.id === action.resolution?.optionId)?.label ??
                        action.resolution.optionId)
                      : action.resolution?.note
                        ? action.resolution.note
                        : resolvedAnswers.length > 0
                          ? `Answered ${resolvedAnswers.length} ${resolvedAnswers.length === 1 ? "step" : "steps"}`
                          : action.resolvedBy === "echo"
                            ? "Handled for you"
                            : "Answered"}
                  </p>
                  {action.resolution?.rationale ? (
                    <p className="leading-relaxed text-muted-foreground">
                      {action.resolution.rationale}
                    </p>
                  ) : null}
                </div>
              </div>

              {resolvedAnswers.length > 0 ? (
                <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-2xs">
                  {resolvedAnswers.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 px-2.5 py-1.5"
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
                <div className="flex items-start gap-1.5 rounded-lg border border-border/70 bg-muted/60 px-2.5 py-1.5 text-2xs">
                  <SparklesIcon className="mt-0.5 size-3 shrink-0 text-primary" />
                  <span className="text-muted-foreground">
                    <strong className="font-medium text-foreground">Saved rule: </strong>
                    {action.resolution.savedRule}
                  </span>
                </div>
              ) : null}

              {action.resolution?.sideChatNote ? (
                <div className="flex items-start gap-1.5 rounded-lg border border-border/70 bg-muted/60 px-2.5 py-1.5 text-2xs">
                  <PaperclipIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                  <span className="whitespace-pre-wrap text-muted-foreground">
                    <strong className="font-medium text-foreground">Attached context: </strong>
                    {action.resolution.sideChatNote}
                  </span>
                </div>
              ) : null}

              {!decision && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {action.resolvedBy === "echo" ? (
                    <>
                      {!action.undo?.undoneAt ? (
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleReopen(Boolean(action.undo?.instruction))}
                        >
                          <RotateCcwIcon className="size-3" />
                          <span>Undo</span>
                        </Button>
                      ) : null}
                      {action.spaceId !== null ? (
                        <Button
                          variant="ghost-muted"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleAskMeNextTime()}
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
                      onClick={() => void handleReopen(false)}
                    >
                      <RotateCcwIcon className="size-3" />
                      <span>Reopen</span>
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-border bg-card p-3 text-xs">
              <p className="font-medium text-foreground">
                {action.status === "dismissed" ? "Action dismissed" : "Action expired"}
              </p>
              {action.status === "dismissed" && canReopenAction(action) ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleReopen(false)}
                >
                  <RotateCcwIcon className="size-3" />
                  <span>Reopen</span>
                </Button>
              ) : null}
            </div>
          )}

          {/* Evidence */}
          {action.evidence.length > 0 ? (
            <section className="space-y-2">
              <h3 className="text-2xs font-medium text-muted-foreground">
                Evidence ({action.evidence.length})
              </h3>
              <EvidenceBlocks blocks={action.evidence} />
            </section>
          ) : null}

          {/* Persisted Ask-first Q&A + Thread Side-Chat link */}
          <AskFirst
            sideChat={sideChat}
            readOnly={!isOpen || isThreadDecision(decision)}
            canAttach={false}
          />
        </div>
      </ScrollArea>
    </div>
  );
}

/**
 * Worker-thread scoped `Actions` surface mounted inside T3 Code's native thread right panel
 * (`kind: "echo-actions"`). Shows open, snoozed, and past actions for this thread with inline
 * drill-down into `ActionDetailSurface` and `"Discuss in orchestrator"`.
 */
export function ThreadActionsSurface({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const key = useVisitKey(threadRef, null);
  const [selectedActionId, setSelectedActionId] = useState<ActionId | null>(
    () => detailVisits.get(key) ?? null,
  );
  useLayoutEffect(() => {
    if (selectedActionId) detailVisits.set(key, selectedActionId);
    else detailVisits.delete(key);
    if (detailVisits.size > 80) detailVisits.delete(detailVisits.keys().next().value!);
  }, [selectedActionId, key]);
  const prefillPrompt = useOrchestratorPanelStore((s) => s.prefillPrompt);

  if (selectedActionId) {
    return (
      <ActionDetailSurface
        key={selectedActionId}
        actionId={selectedActionId}
        threadRef={threadRef}
        onBack={() => setSelectedActionId(null)}
        onDiscussInChat={(prompt) => {
          prefillPrompt(prompt);
          useRightPanelStore.getState().open(threadRef, "echo");
        }}
      />
    );
  }

  return (
    <ActionsSurface
      threadRef={threadRef}
      onSelectAction={(actionId) => setSelectedActionId(actionId)}
    />
  );
}
