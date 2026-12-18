import { ActionKindGlyph } from "./ActionKindGlyph";
import { ActionRecovery } from "./ActionRecovery";
import { ActionImpact } from "./ActionImpact";
import { AssistanceSession } from "./AssistanceSession";
import { approvedAssistance } from "./sharedBrowser";
import { useReportDecision } from "./ActionReportItems";
import {
  reportCommitFields,
  reportDecisionListReceipt,
  reportStopNotice,
  type ReportCommit,
} from "./reportItems";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectActionsForThread, selectAllScopedActions } from "@echo/client/state/actions";
import { managedThreadKey } from "@echo/client/sync";
import {
  DEFAULT_ACTION_LOCALE,
  ECHO_RPC_METHODS,
  canPublishActionStep,
  deriveProviderInputAsk,
  publicActionResolution,
  isRecoveryChoice,
  formatResolvedAnswersSummary,
  localizeSystemOptionLabel,
  matchesActionSearch,
  presentSystemActionCopy,
  workerThreadTitle,
  type Action,
  type ActionId,
  type ActionLocale,
  type ReportItemSelection,
  type GoalId,
  type SpaceId,
  type ScopedThreadRef,
} from "@echo/contracts";
import { useLocation, useMatches, useNavigate } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
  ExternalLinkIcon,
  InboxIcon,
  Maximize2Icon,
  MessageSquarePlusIcon,
  PaperclipIcon,
  SearchIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { threadRouteState } from "../sidebar/threadRouteState";
import { useOpenAction } from "./useActionOrigin";
import { choiceValue } from "./actionSteps";
import { quickWorkerStep } from "./workerQuestions";
import { ChoiceDetails, useWorkerQuestionFacts, WorkerQuestionFacts } from "./WorkerQuestionFacts";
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
  isAppModalPage,
  scopedThreadKey,
  toastManager,
  useRightPanelStore,
  useT3ThreadShells,
} from "../t3";
import {
  actionChromeCopy,
  actionKindBadgeVariant,
  actionKindLabel,
  actionTitleLookup,
  actionDetailSummary,
  actionSavedToast,
  formatActionResolution,
  decisionHistoryLabel,
  resolvedOptionLabel,
  acceptsActionReply,
  actionDecision,
  missingActionContextNote,
  resolveRecommendedOptionId,
  optionDetailLines,
  optionOnHold,
  type SnoozePreset,
} from "./ActionView.logic";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { actionHistoryLabels, actionOptionCopy, presentActionForDisplay } from "./actionLocale";
import { useRecoveryLanguage } from "./recoverySubjects";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { useActionPermissions } from "./useActionPermissions";
import { DeliverySource } from "./ActionContinuation";
import { AskFirst, useActionSideChat } from "./AskFirst";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { SnoozeMenu } from "./SnoozeMenu";

export function formatDiscussActionPrompt(
  action: Action,
  title = deriveProviderInputAsk(action),
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  const fr = locale === "fr";
  const chosenOption = resolvedOptionLabel(action, locale);
  const resolution = publicActionResolution(action);
  const parts: Array<string> = [
    fr
      ? `À propos de l’action « ${title} » (${actionChromeCopy(locale).status[action.status]}).`
      : `Regarding action "${title}" (${action.status}):`,
  ];
  if (chosenOption) {
    parts.push(fr ? `Le choix retenu est « ${chosenOption} ».` : `Decision: ${chosenOption}.`);
  } else if (resolution?.note) {
    parts.push(
      fr
        ? `La réponse enregistrée est « ${resolution.note} ».`
        : `Decision note: ${resolution.note}`,
    );
  }
  if (resolution?.rationale) {
    parts.push(
      fr
        ? `Le motif indiqué est « ${resolution.rationale} ».`
        : `Rationale: ${resolution.rationale}`,
    );
  }
  if (action.status === "snoozed" && action.snoozedUntil) {
    parts.push(actionChromeCopy(locale).returns(action.snoozedUntil) + ".");
  }
  parts.push(fr ? "Peux-tu examiner cette action avec moi ?" : "Can you review this with me?");
  return parts.join(" ");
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

function actionStatusPill(
  action: Action,
  locale: ActionLocale,
): {
  readonly label: string;
  readonly variant: "warning" | "info" | "success" | "secondary" | "outline";
} {
  const label =
    action.status === "resolved"
      ? decisionHistoryLabel(action, locale)
      : actionChromeCopy(locale).status[action.status];
  const variants = {
    open: "warning",
    snoozed: "info",
    resolved: "success",
    dismissed: "secondary",
    expired: "outline",
  } as const;
  return { label, variant: variants[action.status] };
}

function actionResolutionSummary(
  action: Action,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
  presentedSummary?: string,
): string | null {
  const labels = actionHistoryLabels(locale);
  if (action.status === "resolved") {
    const optionLabel = resolvedOptionLabel(action, locale);
    if (actionDecision(action) === "manual") return optionLabel ?? labels.resolvedFallback;
    if (optionLabel) {
      return action.resolution?.savedRule
        ? `${optionLabel} · ${labels.ruleSavedBadge}`
        : optionLabel;
    }
    if (action.resolution?.note) {
      return action.resolution.note;
    }
    const answersSummary = formatResolvedAnswersSummary(action);
    if (answersSummary) {
      return answersSummary;
    }
    return (
      action.resolution?.rationale ??
      (action.resolvedBy === "echo" ? labels.handledForYou : labels.resolvedFallback)
    );
  }
  if (action.status === "dismissed") {
    return labels.dismissedWithoutAnswer;
  }
  if (action.status === "expired") {
    return labels.expiredStatus;
  }
  return (presentedSummary ?? action.summary) || null;
}

function filterOptions(fr: boolean): ReadonlyArray<{
  readonly id: ActionsSurfaceFilter;
  readonly label: string;
}> {
  return [
    { id: "all", label: fr ? "Toutes" : "All" },
    { id: "open", label: fr ? "Ouvertes" : "Open" },
    { id: "snoozed", label: fr ? "Reportées" : "Snoozed" },
    { id: "by_you", label: fr ? "Par vous" : "By you" },
    { id: "by_echo", label: fr ? "Par Echo" : "By Echo" },
    { id: "dismissed", label: fr ? "Ignorées ou expirées" : "Dismissed or expired" },
  ];
}

interface ListVisit {
  search: string;
  filter: ActionsSurfaceFilter;
  scrollTop: number;
}

const listVisits = new Map<string, ListVisit>();
const detailVisits = new Map<string, ActionId>();

function useVisitKey(thread: ScopedThreadRef | null, spaceId: SpaceId | null) {
  const { activeHostEnvironmentId } = useEcho();
  const entry = useLocation().state.__TSR_key;
  return JSON.stringify([
    activeHostEnvironmentId,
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
  const appLanguage = useRecoveryLanguage();
  const chrome = actionChromeCopy(appLanguage);
  const fr = appLanguage === "fr";
  const t3Threads = useT3ThreadShells();
  const threadTitles = new Map(
    t3Threads.map((t) => [
      managedThreadKey(t.environmentId, t.id),
      workerThreadTitle(t.title, t.id),
    ]),
  );
  const subjectForAction = (action: Action) =>
    action.environmentId && action.threadId
      ? (threadTitles.get(managedThreadKey(action.environmentId, action.threadId)) ?? null)
      : null;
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

  const filters = filterOptions(fr);
  const q = search.trim().toLowerCase();
  const filteredActions = scopedActions.filter((action) => {
    if (!matchesActionsFilter(action, filter)) return false;
    if (!q) return true;
    const spaceName = action.spaceId ? (state.spaces.get(action.spaceId)?.name ?? null) : null;
    const goalTitle = findGoalForAction(state, action)?.title ?? null;
    return matchesActionSearch(action, search, {
      spaceName,
      goalTitle,
      threadTitle: subjectForAction(action),
    });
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
        ...chrome.snoozeToast(preset, wasSnoozed),
        actionProps: {
          children: wasSnoozed ? chrome.wakeNow : chrome.undo,
          onClick: () => {
            toastManager.close(toastId);
            void mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: action.id });
          },
        },
      });
    } catch (err) {
      toastManager.add({
        title: chrome.snoozeError,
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
      await mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: action.id });
      toastManager.add({
        title: chrome.backInInbox,
        description: presentActionForDisplay(action, {
          state,
          appLanguage,
          subject: subjectForAction(action),
        }).ask,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: chrome.wakeError,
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
            placeholder={
              fr ? "Rechercher des actions et des décisions…" : "Search actions and decisions…"
            }
            aria-label={
              fr ? "Rechercher des actions et des décisions" : "Search actions and decisions"
            }
            className="w-full [&_input]:pl-8"
          />
        </div>

        <div
          role="tablist"
          aria-label={fr ? "Filtrer les actions par état" : "Filter actions by status"}
          className="flex flex-wrap items-center gap-1"
        >
          {filters.map((option) => {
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
              {fr
                ? q
                  ? "Aucune action correspondante"
                  : filter !== "all"
                    ? "Aucune action avec ce filtre"
                    : threadRef
                      ? "Aucune action dans ce fil"
                      : "Aucune action"
                : q
                  ? "No matching actions"
                  : filter === "all"
                    ? threadRef
                      ? "No actions on this thread yet"
                      : "No actions yet"
                    : `No ${filters.find((f) => f.id === filter)?.label.toLowerCase() ?? ""} actions`}
            </p>
            <p className="mt-1 max-w-[28ch] text-2xs leading-relaxed text-muted-foreground">
              {fr
                ? q
                  ? `Aucun résultat pour « ${search.trim()} ».`
                  : "Les demandes d’approbation, questions, actions reportées et décisions passées s’afficheront ici."
                : q
                  ? `Nothing matches "${search.trim()}".`
                  : "Approvals, questions, snoozed items, and past decisions will appear here."}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border/50">
            {filteredActions.map((action) => {
              const space = action.spaceId ? (state.spaces.get(action.spaceId) ?? null) : null;
              const goal = findGoalForAction(state, action);
              const threadTitle = subjectForAction(action);
              const presented = presentActionForDisplay(action, {
                state,
                appLanguage,
                subject: threadTitle,
              });
              const displayTitle = presented.ask;
              const statusPill = actionStatusPill(action, appLanguage);
              const snippet =
                action.status === "snoozed"
                  ? chrome.returns(action.snoozedUntil)
                  : actionResolutionSummary(action, presented.locale, presented.summary);
              const listReceipt = reportDecisionListReceipt(action, presented.locale);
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
                        <span>{actionKindLabel(action, appLanguage)}</span>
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
                      {threadRef === null &&
                      threadTitle &&
                      !displayTitle
                        .toLocaleLowerCase()
                        .includes(threadTitle.toLocaleLowerCase()) ? (
                        <span className="min-w-0 truncate">{threadTitle}</span>
                      ) : null}
                      {timestamp ? (
                        <span className="ml-auto shrink-0 tabular-nums">
                          {chrome.age(timestamp)}
                        </span>
                      ) : null}
                    </div>

                    <p className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
                      {displayTitle}
                    </p>

                    {snippet ? (
                      <p className="line-clamp-1 text-2xs text-muted-foreground">{snippet}</p>
                    ) : null}

                    {listReceipt ? (
                      <p className="line-clamp-1 text-2xs text-muted-foreground">{listReceipt}</p>
                    ) : null}
                  </button>

                  {/* Quick hover/inline row controls */}
                  <div className="flex items-center justify-end gap-1 px-3 pb-2">
                    {action.status === "open" ? (
                      <SnoozeMenu
                        disabled={isBusy}
                        dueAt={goal?.dueAt ?? null}
                        action={action}
                        side="bottom"
                        align="end"
                        showShortcut={false}
                        stopTriggerPropagation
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
                          <span>{chrome.wake}</span>
                        </Button>
                        <SnoozeMenu
                          disabled={isBusy}
                          dueAt={goal?.dueAt ?? null}
                          action={action}
                          side="bottom"
                          align="end"
                          showShortcut={false}
                          stopTriggerPropagation
                          triggerLabel={chrome.changeTime}
                          triggerRender={
                            <Button variant="ghost-muted" size="xs" disabled={isBusy} />
                          }
                          onSelectPreset={(preset) => void handleSnooze(action, preset)}
                        />
                      </>
                    ) : (
                      <ActionRecovery action={action} disabled={isBusy} compact />
                    )}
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
  background = false,
  threadRef,
  onBack,
  onOpenGoal,
  onDiscussInChat,
}: {
  readonly actionId: ActionId;
  readonly background?: boolean;
  readonly threadRef?: ScopedThreadRef;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenGoal?: (spaceId: SpaceId, goalId: GoalId) => void;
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
  const titleFor = actionTitleLookup(t3Threads);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  // A native panel can stay mounted while closing or behind a settings page.
  const modalOpen = useMatches({
    select: (matches) => matches.some((match) => isAppModalPage(match.pathname)),
  });
  const panelActive = useRightPanelStore((s) => {
    if (!threadRef) return true;
    const panel = s.byThreadKey[scopedThreadKey(threadRef)];
    return !!panel?.isOpen && panel.activeSurfaceId === "echo-actions";
  });
  const hidden = background || modalOpen || !panelActive;

  const action = state.actions.get(actionId) ?? null;
  const appLanguage = useRecoveryLanguage();
  const chrome = actionChromeCopy(appLanguage);
  const fr = appLanguage === "fr";
  const { locale: decisionLocale, confirmedConversationLocale } = useActionDecisionLocale(action);
  const historyLabels = actionHistoryLabels(decisionLocale);
  const optionCopy = actionOptionCopy(decisionLocale);
  const workerFacts = useWorkerQuestionFacts(action);
  const quickStep = quickWorkerStep(action);
  const contextId = useId();
  const { canAsk, canSavePermission, automation, replyHeld } = useActionPermissions(action);
  const sideChat = useActionSideChat({ actionId: action?.id ?? null });
  const decision = actionDecision(action);

  const handleReply = async (
    reply:
      | { optionId: string; stopItems?: readonly ReportItemSelection[] | undefined }
      | { answers: Record<string, string> },
    commit?: ReportCommit,
  ): Promise<boolean> => {
    if (
      !action ||
      busy ||
      hidden ||
      !acceptsActionReply(action, reply) ||
      ("answers" in reply &&
        (!quickStep || replyHeld || (!!workerFacts && workerFacts.status !== "ready"))) ||
      submitting.current
    )
      return false;
    submitting.current = true;
    setBusy(true);
    try {
      const saved = await mutate<Action>(ECHO_RPC_METHODS.actionsResolve, {
        actionId: action.id,
        ...reportCommitFields(action, commit),
        resolution: {
          ...reply,
          locale: decisionLocale,
          ...(!decision && sideChat.attachedAnswer
            ? { sideChatNote: sideChat.attachedAnswer }
            : {}),
        },
      });
      sideChat.clearAttached();
      if (approvedAssistance(saved)) return true;
      const savedAsk =
        action.source === "engine"
          ? presentActionForDisplay(action, {
              state,
              appLanguage,
              overrideLocale: decisionLocale,
            }).ask
          : titleFor(action);
      toastManager.add(
        actionSavedToast(saved, savedAsk, reportStopNotice(saved, commit), decisionLocale),
      );
      return true;
    } catch (err) {
      toastManager.add({
        title: historyLabels.saveErrorToastTitle,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      return false;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const reports = useReportDecision({
    action,
    background: hidden,
    disabled: busy || replyHeld,
    submit: (_, payload, commit) =>
      handleReply(
        {
          optionId: payload.optionId,
          ...(payload.stopItems?.length ? { stopItems: payload.stopItems } : {}),
        },
        commit,
      ),
  });
  const controlsDisabled = busy || hidden || reports.disabled;

  if (!action) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-10 text-center">
        <XCircleIcon className="size-6 text-muted-foreground" />
        <p className="text-xs font-medium text-foreground">{chrome.notFound}</p>
        {onBack ? (
          <Button variant="outline" size="xs" onClick={onBack}>
            <ArrowLeftIcon className="size-3" />
            <span>{fr ? "Retour aux actions" : "Back to Actions"}</span>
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
  const presented = presentSystemActionCopy(action, decisionLocale, {
    confirmedConversationLocale,
  });
  const displayTitle = action.source === "engine" ? presented.ask : titleFor(action);
  const summary = actionDetailSummary(
    action.source === "engine"
      ? { ...action, ask: displayTitle, summary: presented.summary }
      : action,
  );
  const missingContext = missingActionContextNote(
    action,
    {
      canOpenThread: Boolean(action.environmentId && action.threadId),
      canAsk,
    },
    decisionLocale,
  );
  const recommendedOptionId = resolveRecommendedOptionId(action);
  const resolved = formatActionResolution(action, decisionLocale);
  const statusPill = actionStatusPill(action, appLanguage);

  const handleSnooze = async (preset: SnoozePreset) => {
    if (controlsDisabled) return;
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
        ...chrome.snoozeToast(preset, wasSnoozed),
      });
    } catch (err) {
      toastManager.add({
        title: chrome.snoozeError,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleWake = async () => {
    if (controlsDisabled) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsUnsnooze, { actionId: action.id });
      toastManager.add({
        title: chrome.backInInbox,
        description: displayTitle,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: chrome.wakeError,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    if (controlsDisabled || isRecoveryChoice(action)) return;
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await mutate<Action>(ECHO_RPC_METHODS.actionsDismiss, {
        actionId: action.id,
        ...(action.dedupeKey.startsWith("launch-picker:") && {
          expectedLaunchKey: action.dedupeKey,
        }),
      });
      sideChat.clearAttached();
      toastManager.add({ title: chrome.dismissed, description: displayTitle });
    } catch (err) {
      toastManager.add({
        title: chrome.dismissError,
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
                <span>{actionKindLabel(action, appLanguage)}</span>
              </Badge>
              <Badge variant={statusPill.variant} size="sm">
                {statusPill.label}
              </Badge>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {decision !== "manual" && decision !== "issue_draft" && onDiscussInChat ? (
            <Button
              variant="ghost-muted"
              size="xs"
              disabled={controlsDisabled}
              onClick={() =>
                onDiscussInChat(formatDiscussActionPrompt(action, displayTitle, decisionLocale))
              }
            >
              <MessageSquarePlusIcon className="size-3.5" />
              <span>{fr ? "Discuter" : "Discuss"}</span>
            </Button>
          ) : null}
          <Button variant="ghost-muted" size="xs" onClick={openFullPage}>
            <Maximize2Icon className="size-3" />
            <span>{fr ? "Pleine page" : "Full page"}</span>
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
                  <span>{actionKindLabel(action, appLanguage)}</span>
                </Badge>
                <Badge variant={statusPill.variant} size="sm">
                  {statusPill.label}
                </Badge>
              </>
            ) : null}

            <span className="inline-flex items-center gap-1 tabular-nums">
              <ClockIcon className="size-3 shrink-0" />
              <span>{chrome.timing(action, shortAge(action.resolvedAt ?? action.createdAt))}</span>
            </span>

            {space ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                <SpaceIcon space={space} size={14} />
                <span className="wrap-anywhere">{space.name}</span>
              </span>
            ) : null}
          </div>

          {/* Ask & Summary */}
          <div className="space-y-1.5">
            <h2 className="text-base leading-snug font-semibold tracking-[-0.014em] wrap-anywhere text-foreground">
              {displayTitle}
            </h2>
            {summary ? (
              <p className="text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {summary}
              </p>
            ) : missingContext ? (
              <p role="note" className="text-xs leading-relaxed text-muted-foreground/85">
                {missingContext}
              </p>
            ) : null}
          </div>

          <AssistanceSession action={action} />
          {decision === "delivery" && <DeliverySource action={action} />}
          <ActionImpact action={action} panel />
          {reports.controls}

          {/* Links to Goal / Thread */}
          {(linkedGoal && action.spaceId) || (action.environmentId && action.threadId) ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {linkedGoal && action.spaceId ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    if (onOpenGoal) return onOpenGoal(linkedGoal.spaceId, linkedGoal.id);
                    void navigate({
                      to: "/echo/spaces/$spaceId/goals/$goalId",
                      params: { spaceId: linkedGoal.spaceId, goalId: linkedGoal.id },
                    });
                  }}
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
                    {workerThreadTitle(threadShell?.title, action.threadId) ?? chrome.openThread}
                  </span>
                </Button>
              ) : null}
            </div>
          ) : null}

          {isOpen && decision === "permission" && action.evidence.length > 0 && (
            <EvidenceBlocks blocks={action.evidence} />
          )}
          {/* Status / Decision Card */}
          {action.status === "open" ? (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3">
              {!decision && (quickStep || action.options.length > 0) && sideChat.attachedAnswer && (
                <div className="rounded-md bg-muted px-2.5 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2 font-medium">
                    Attached to your answer
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={controlsDisabled}
                      onClick={sideChat.clearAttached}
                    >
                      Remove
                    </Button>
                  </div>
                  <p className="max-h-24 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
                    {sideChat.attachedAnswer}
                  </p>
                </div>
              )}
              {decision ? (
                <ActionDecisionPanel
                  action={action}
                  canSavePermission={canSavePermission}
                  automation={automation}
                  disabled={controlsDisabled || reports.recoveryDisabled}
                  onChoose={(id) => reports.onChoose(action, id)}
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
                <div className="min-w-0 space-y-3">
                  {(workerFacts || quickStep || action.steps.some((step) => step.help)) &&
                    action.steps.filter(canPublishActionStep).map((step) => (
                      <div key={step.id} className="space-y-1 text-xs wrap-anywhere">
                        {step.question !== action.ask && (
                          <p className="font-medium">{step.question}</p>
                        )}
                        {step.help &&
                          step.help !== action.summary &&
                          step.help !== step.question && (
                            <p className="text-muted-foreground">{step.help}</p>
                          )}
                        {step.workerContext && (
                          <WorkerQuestionFacts
                            {...(quickStep ? { id: contextId } : {})}
                            stepId={step.id}
                            facts={workerFacts}
                            withOptions={!quickStep}
                          />
                        )}
                      </div>
                    ))}
                  {quickStep && (
                    <div
                      className="space-y-1.5"
                      role="group"
                      aria-label={quickStep.question}
                      {...(workerFacts?.byStep.has(quickStep.id)
                        ? { "aria-describedby": contextId }
                        : {})}
                    >
                      {quickStep.choices?.map((choice) => (
                        <button
                          key={choiceValue(choice)}
                          type="button"
                          disabled={
                            controlsDisabled ||
                            replyHeld ||
                            (!!workerFacts && workerFacts.status !== "ready")
                          }
                          onClick={() =>
                            void handleReply({ answers: { [quickStep.id]: choiceValue(choice) } })
                          }
                          className="block w-full cursor-pointer rounded-lg border border-border px-3 py-2 text-left wrap-anywhere hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
                        >
                          <span className="text-xs font-medium text-foreground">
                            {choice.label}
                          </span>
                          {choice.recommended && (
                            <span className="ms-2 text-2xs text-success-foreground">
                              {optionCopy.recommended}
                            </span>
                          )}
                          <ChoiceDetails
                            choice={choice}
                            context={workerFacts?.byStep.get(quickStep.id)}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">
                      {quickStep
                        ? workerFacts && workerFacts.status !== "ready"
                          ? "Waiting for details before sending."
                          : "Choose an option to send your answer."
                        : action.steps.length === 1
                          ? "One question needs your answer."
                          : `${action.steps.length} questions need your answers.`}
                    </span>
                    <Button size="xs" onClick={openFullPage}>
                      {fr
                        ? quickStep
                          ? "Ouvrir la vue complète"
                          : "Répondre en vue complète"
                        : quickStep
                          ? "Open full view"
                          : "Answer in full view"}
                    </Button>
                  </div>
                </div>
              ) : action.options.length > 0 ? (
                <div className="space-y-1.5">
                  {action.options.map((opt) => {
                    const isRecommended = opt.id === recommendedOptionId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={
                          controlsDisabled || replyHeld || optionOnHold(action, opt, automation)
                        }
                        onClick={() => reports.onChoose(action, opt.id)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50",
                          isRecommended ? "border-success/40 bg-success/5" : "border-border",
                        )}
                      >
                        <span className="flex max-w-full flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                          <span className="min-w-0 wrap-anywhere">
                            {localizeSystemOptionLabel(action, opt, decisionLocale, {
                              confirmedConversationLocale,
                            })}
                          </span>
                          {isRecommended ? (
                            <span className="inline-flex items-center gap-0.5 text-2xs text-success-foreground">
                              <SparklesIcon className="size-3" />
                              <span>{optionCopy.recommended}</span>
                            </span>
                          ) : null}
                        </span>
                        {optionDetailLines(action, opt, decisionLocale).map((line) => (
                          <span
                            key={`${line.kind}:${line.text}`}
                            className="text-2xs wrap-anywhere text-muted-foreground"
                          >
                            {line.kind === "recommendation" ? (
                              <span className="font-medium text-foreground/80">
                                {optionCopy.whyRecommendedPrefix}
                              </span>
                            ) : null}
                            {line.text}
                          </span>
                        ))}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    {fr
                      ? "Ouvrez la vue complète pour rédiger une réponse."
                      : "Open in full view to type a reply."}
                  </span>
                  <Button size="xs" onClick={openFullPage}>
                    {fr ? "Ouvrir la vue complète" : "Open full view"}
                  </Button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
                <SnoozeMenu
                  disabled={controlsDisabled}
                  dueAt={linkedGoal?.dueAt ?? null}
                  action={action}
                  side="bottom"
                  align="start"
                  showShortcut={false}
                  triggerRender={<Button variant="outline" size="xs" disabled={controlsDisabled} />}
                  onSelectPreset={(preset) => void handleSnooze(preset)}
                />
                {decision !== "issue_draft" && !isRecoveryChoice(action) && (
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    disabled={controlsDisabled}
                    onClick={() => void handleDismiss()}
                  >
                    <XIcon className="size-3" />
                    <span>{chrome.dismiss}</span>
                  </Button>
                )}
              </div>
            </div>
          ) : action.status === "snoozed" ? (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3 text-xs">
              <p className="font-medium text-foreground">{chrome.returns(action.snoozedUntil)}</p>
              <p className="text-muted-foreground">{chrome.wakeHint}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="xs" disabled={controlsDisabled} onClick={() => void handleWake()}>
                  {busy ? <Spinner size="xs" /> : <AlarmClockIcon className="size-3" />}
                  <span>{chrome.wakeNow}</span>
                </Button>
                <SnoozeMenu
                  disabled={controlsDisabled}
                  dueAt={linkedGoal?.dueAt ?? null}
                  action={action}
                  side="bottom"
                  align="start"
                  showShortcut={false}
                  triggerLabel={chrome.changeTime}
                  triggerRender={<Button variant="outline" size="xs" disabled={controlsDisabled} />}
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
                  <p className="font-medium wrap-anywhere text-foreground">{resolved.headline}</p>
                  {resolved.rationale ? (
                    <p className="leading-relaxed text-muted-foreground">{resolved.rationale}</p>
                  ) : null}
                </div>
              </div>

              {resolved.answers.length > 0 ? (
                <dl className="divide-y divide-border/70 rounded-lg border border-border bg-muted text-2xs">
                  {resolved.answers.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 px-2.5 py-1.5"
                    >
                      <dt className="min-w-0 font-medium wrap-anywhere text-muted-foreground">
                        {entry.heading}
                        {action.steps.some(
                          (step) => step.id === entry.id && step.workerContext,
                        ) && (
                          <WorkerQuestionFacts stepId={entry.id} facts={workerFacts} withOptions />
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
                <div className="flex items-start gap-1.5 rounded-lg border border-border/70 bg-muted/60 px-2.5 py-1.5 text-2xs">
                  <SparklesIcon className="mt-0.5 size-3 shrink-0 text-primary" />
                  <span className="text-muted-foreground">
                    <strong className="font-medium text-foreground">
                      {historyLabels.savedRuleLabel}
                    </strong>
                    {action.resolution.savedRule}
                  </span>
                </div>
              ) : null}

              {decision !== "manual" && action.resolution?.sideChatNote ? (
                <div className="flex items-start gap-1.5 rounded-lg border border-border/70 bg-muted/60 px-2.5 py-1.5 text-2xs">
                  <PaperclipIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                  <span className="whitespace-pre-wrap text-muted-foreground">
                    <strong className="font-medium text-foreground">
                      {historyLabels.attachedContextLabel}
                    </strong>
                    {action.resolution.sideChatNote}
                  </span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <ActionRecovery action={action} disabled={controlsDisabled} />
              </div>
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-border bg-card p-3 text-xs">
              <p className="font-medium text-foreground">
                {action.status === "dismissed" ? chrome.dismissed : chrome.expired}
              </p>
              <ActionRecovery action={action} disabled={controlsDisabled} />
            </div>
          )}

          {/* Evidence */}
          {!reports.showingRecovery &&
          action.evidence.length > 0 &&
          !(isOpen && (decision === "permission" || decision === "issue_draft")) ? (
            <section className="space-y-2">
              <h3 className="text-2xs font-medium text-muted-foreground">
                Evidence ({action.evidence.length})
              </h3>
              <EvidenceBlocks blocks={action.evidence} issueDraft={decision === "issue_draft"} />
            </section>
          ) : null}

          {/* Persisted Ask-first Q&A + Thread Side-Chat link */}
          {decision !== "manual" && decision !== "issue_draft" && (
            <fieldset className="contents" disabled={controlsDisabled}>
              <AskFirst
                sideChat={sideChat}
                readOnly={!canAsk}
                canAttach={
                  isOpen && !decision && action.options.length > 0 && action.steps.length === 0
                }
              />
            </fieldset>
          )}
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
  const { activeHostEnvironmentId } = useEcho();
  // Native panels can reuse the same slot across threads. Never carry a pending
  // decision or a selected Action into another worker's panel.
  return (
    <ThreadActionPanel
      key={JSON.stringify([activeHostEnvironmentId, scopedThreadKey(threadRef)])}
      threadRef={threadRef}
    />
  );
}

function ThreadActionPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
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
