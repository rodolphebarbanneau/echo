import { useReportAccess } from "./recoverySubjects";
import {
  ECHO_RPC_METHODS,
  PENDING_REPORT_PAGE_SIZE,
  isReportDecision,
  type Action,
  type OrchestratorWork,
  type PendingReportCursor,
  type ReportItemSelection,
} from "@echo/contracts";
import { ListChecksIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { canBeginAction } from "./ActionView.logic";
import { ConfirmReportChange } from "./ConfirmReportChange";
import { useRecoveryDecision } from "./RecoveryDecision";
import { useEcho } from "../EchoProvider";
import { useDecisionReports, type ReportClient } from "./useDecisionReports";
import { useCanOperateAutomation } from "../orchestrator/AutomationControls";
import { itemProgress } from "../orchestrator/work";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  RelativeTime,
  toastManager,
} from "../t3";
import {
  buildPendingDecisionPreview,
  canRestartItem,
  canStopItem,
  canLookupReportDecision,
  decisionReports,
  formatReportItemDecisionLabel,
  isOrdinaryReviewDecision,
  itemPrerequisiteState,
  labelDecisionReports,
  prerequisiteStatusLabel,
  reportItemKey,
  reportsForChoice,
  selectedItems,
  type DecisionReport,
  type ReportCommit,
} from "./reportItems";
import { HostReportDecisionReceipt, PendingDecisionPreviewBlock } from "./ReportDecisionReceipt";

type Submit = (
  action: Action,
  payload: { readonly optionId: string; readonly stopItems?: readonly ReportItemSelection[] },
  commit?: ReportCommit,
) => Promise<boolean>;

interface OptionChoice {
  readonly key: string;
  readonly optionId: string;
  readonly phase: "checking" | "ready" | "saving" | "refreshing" | "submitting";
  readonly work?: OrchestratorWork | undefined;
  readonly access: ReturnType<typeof useReportAccess>;
  readonly afterFailure?: boolean;
}

async function readDecisionLinks(
  rpc: ReportClient["rpc"],
  spaceId: Action["spaceId"],
  actionId: Action["id"],
) {
  try {
    return await rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, { spaceId, actionId });
  } catch {
    // A failed read requires an explicit retry or an answer without any stops.
    return undefined;
  }
}

interface DecisionOptions {
  readonly action: Action | null;
  readonly disabled: boolean;
  readonly submit: Submit;
  readonly background?: boolean;
  readonly validateRule?: (action: Action) => { readonly ok: boolean };
}

export function useReportDecision(options: DecisionOptions) {
  const canOperate = useCanOperateAutomation();
  const client = useEcho();
  return useHostReportDecision(client, canOperate, options);
}

/** Look up the links when an option is chosen. A worker can add a link without
 * changing the Action, and the server checks the returned version at commit. */
export function useHostReportDecision(
  client: ReportClient,
  canOperate: boolean,
  { action, disabled, submit, background = false, validateRule }: DecisionOptions,
) {
  const archived =
    action?.spaceId && client.state.spaces.get(action.spaceId)?.status === "archived";
  const eligible = action && !background && !archived && isReportDecision(action) ? action : null;
  const readOnly =
    !!action &&
    !background &&
    action.status === "open" &&
    !canOperate &&
    (eligible !== null || isOrdinaryReviewDecision(action));
  const recovery = useRecoveryDecision(client, background ? null : action, canOperate, submit);
  const ordinaryResolved =
    action &&
    !background &&
    !recovery.active &&
    action.status === "resolved" &&
    isOrdinaryReviewDecision(action)
      ? action
      : null;
  const [historyVersion, setHistoryVersion] = useState(0);
  const pending = eligible?.status === "open" && canOperate ? eligible : null;
  const connected = client.status === "connected" && !!client.activeHostEnvironmentId;
  const access = useReportAccess(client.state, connected ? pending : null);
  // Keep the readable history open across permission changes. The dialog owns
  // the selection and remounts on a scope change to discard pending mutations.
  const historyKey = JSON.stringify([
    client.activeHostEnvironmentId,
    eligible?.id,
    eligible?.spaceId,
    eligible?.createdAt,
    eligible?.status,
    eligible?.payloadDigest,
    eligible?.reviewRevision,
    eligible?.resolution?.optionId,
    eligible?.ask,
    eligible?.summary,
    eligible?.recommendation?.suggestedRule,
    eligible?.options,
  ]);
  const key = JSON.stringify([historyKey, canOperate]);
  const [choice, setChoice] = useState<OptionChoice>();
  if (choice && (choice.key !== key || (disabled && choice.phase === "checking"))) {
    setChoice(undefined);
  }
  const current = choice?.key === key ? choice : undefined;
  const option = current && pending?.options.find((o) => o.id === current.optionId);
  const request = useRef<OptionChoice | null>(null);
  const latest = useRef({ echo: client, disabled, submit, validateRule, access });
  useLayoutEffect(() => {
    latest.current = { echo: client, disabled, submit, validateRule, access };
    if (disabled && request.current?.phase === "checking") request.current = null;
  });
  useLayoutEffect(() => {
    return () => {
      if (request.current?.key === key) request.current = null;
    };
  }, [key]);

  function close() {
    request.current = null;
    setChoice(undefined);
  }
  function show(next: OptionChoice) {
    request.current = next;
    setChoice(next);
  }
  async function save(
    target: Action,
    intent: OptionChoice,
    selection: readonly ReportItemSelection[],
    version?: string,
    implicit = false,
  ) {
    if (request.current !== intent || latest.current.disabled) return;
    if (latest.current.validateRule?.(target).ok === false) return close();
    const saving: OptionChoice = { ...intent, phase: implicit ? "submitting" : "saving" };
    show(saving);
    const saved = await latest.current.submit(
      target,
      {
        optionId: intent.optionId,
        ...(selection.length ? { stopItems: selection } : {}),
      },
      { reportVersion: version, answerOnly: !implicit && selection.length === 0 },
    );
    if (request.current !== saving) return;
    if (saved) close();
    else await checkLinks(target, intent.optionId, implicit ? "implicit-failed" : "refresh");
  }
  async function checkLinks(
    target: Action,
    optionId: string,
    reason: "choose" | "implicit-failed" | "refresh" = "choose",
  ) {
    const afterFailure = reason !== "choose";
    const checking: OptionChoice = {
      key,
      optionId,
      access: latest.current.access,
      phase: afterFailure ? "refreshing" : "checking",
      afterFailure,
    };
    show(checking);
    const { rpc, status, activeHostEnvironmentId } = latest.current.echo;
    let work =
      status === "connected" && activeHostEnvironmentId
        ? await readDecisionLinks(rpc, target.spaceId, target.id)
        : undefined;
    if (request.current !== checking) return;
    const fresh = latest.current;
    if (!afterFailure && fresh.disabled) return close();
    // Other workers can change access during this lookup. Keep the dialog
    // open but never preview or implicitly submit from an outdated grant.
    if (checking.access !== fresh.access) work = undefined;
    const ready: OptionChoice = { ...checking, phase: "ready", ...(work ? { work } : {}) };
    if (
      work &&
      fresh.echo.status === "connected" &&
      reportsForChoice(fresh.echo.state, target, work)?.length === 0
    ) {
      if (reason === "implicit-failed") return close();
      if (!afterFailure) return save(target, checking, [], work.reportVersion, true);
    }
    show(ready);
  }

  // An unrelated assignment can also change the access snapshot. Recheck
  // without dropping checks or treating an empty refresh as consent to save.
  const stale =
    current?.phase === "ready" && current.access !== access && connected ? current : null;
  const actionId = pending?.id;
  const spaceId = pending?.spaceId;
  const { rpc } = client;
  useEffect(() => {
    if (!stale || !actionId || !spaceId) return;
    let disposed = false;
    void readDecisionLinks(rpc, spaceId, actionId).then((work) => {
      if (disposed || request.current !== stale || latest.current.access !== access) return;
      const refreshed = { ...stale, access, work };
      request.current = refreshed;
      setChoice(refreshed);
    });
    return () => {
      disposed = true;
    };
  }, [access, actionId, rpc, spaceId, stale]);

  const reports =
    current?.work && current.access === access && pending && client.status === "connected"
      ? reportsForChoice(client.state, pending, current.work)
      : null;
  const receiptKey = JSON.stringify([
    client.activeHostEnvironmentId,
    ordinaryResolved?.id,
    ordinaryResolved?.spaceId,
    ordinaryResolved?.createdAt,
    ordinaryResolved?.resolvedAt,
  ]);
  const history =
    eligible?.status === "resolved" ? (
      <ReportHistory
        key={historyKey}
        client={client}
        action={eligible}
        canOperate={canOperate}
        onChanged={() => setHistoryVersion((previous) => previous + 1)}
      />
    ) : null;
  return {
    loading: !!current,
    recoveryDisabled: recovery.disabled,
    showingRecovery: recovery.active,
    disabled: !!current || readOnly || !!archived,
    onChoose: (target: Action, optionId: string) => {
      if (disabled || background || request.current || !canBeginAction(action, target, false))
        return;
      if (recovery.active) return recovery.choose(target, optionId);
      if (!eligible) {
        void submit(target, { optionId });
        return;
      }
      if (!pending || !pending.options.some((item) => item.id === optionId)) return;
      if (validateRule && !validateRule(pending).ok) return;
      void checkLinks(pending, optionId);
    },
    receipt: ordinaryResolved ? (
      <HostReportDecisionReceipt
        key={receiptKey}
        client={client}
        action={ordinaryResolved}
        version={historyVersion}
        controls={history}
      />
    ) : null,
    controls: recovery.active ? (
      recovery.controls
    ) : eligible?.status === "resolved" ? (
      ordinaryResolved ? null : (
        history
      )
    ) : readOnly ? (
      <p role="status" className="my-2 text-xs text-muted-foreground">
        You need permission to operate this workspace to answer this Action.
      </p>
    ) : pending && option && current ? (
      current.phase === "submitting" ? null : current.phase === "checking" ? (
        <p role="status" className="my-2 text-xs text-muted-foreground">
          Checking follow-ups…{" "}
          <Button size="xs" variant="outline" onClick={close}>
            Cancel
          </Button>
        </p>
      ) : (
        <ReportItemsDialog
          key={key}
          action={pending}
          optionLabel={option.label}
          reports={reports ?? []}
          disabled={disabled || current.phase === "saving" || client.status !== "connected"}
          saving={current.phase === "saving"}
          loading={current.phase === "refreshing" || !!stale}
          retry={
            reports === null
              ? () => {
                  if (
                    request.current === current &&
                    current.phase === "ready" &&
                    !latest.current.disabled
                  )
                    void checkLinks(pending, option.id, "refresh");
                }
              : undefined
          }
          afterFailure={!!current.afterFailure}
          close={close}
          onSubmit={(selection) =>
            void save(pending, current, selection, current.work?.reportVersion)
          }
        />
      )
    ) : null,
  };
}

export function ReportHistory({
  client,
  action,
  canOperate,
  onChanged,
}: {
  readonly client: ReportClient;
  readonly action: Action;
  readonly canOperate: boolean;
  readonly onChanged?: () => void;
}) {
  const moved = !canLookupReportDecision(client.state, action);
  const [open, setOpen] = useState(false);
  // Null is linked history. For other work, keep only the boundaries, never
  // cached report content. Going back rechecks ownership and current revisions.
  const [pages, setPages] = useState<readonly PendingReportCursor[] | null>(null);
  const other = canOperate && pages !== null;
  const [selectedPendingId, setSelectedPendingId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [submitted, setSubmitted] = useState(0);
  if (!canOperate && pages !== null) {
    setPages(null);
    setSelectedPendingId(undefined);
  }
  const reports = useDecisionReports(client, open && !moved ? action : null, {
    includePending: other,
    pendingCursor: other ? pages.at(-1) : undefined,
    selectedPendingId: other ? selectedPendingId : undefined,
  });
  const next = reports.next;
  const optionId = action.resolution?.optionId;
  const option = action.options.find((item) => item.id === optionId);
  if (!option) return null;
  const visible = decisionReports(client.state, action, reports.results, other);
  const displaced = reports.selected
    ? decisionReports(client.state, action, [reports.selected], true)[0]
    : undefined;
  const changePage = (next: readonly PendingReportCursor[] | null) => {
    // A quick round trip can return to the same key before the other read
    // finishes. Each visit needs its own revision of the report.
    reports.reload();
    setSelectedPendingId(undefined);
    setPages(next);
  };
  const control = async (
    operation: "stop" | "restart",
    selections: readonly ReportItemSelection[],
  ) => {
    const first = selections[0];
    if (
      submitting.current ||
      !canOperate ||
      moved ||
      !first ||
      !reports.connected ||
      reports.loading ||
      reports.error
    )
      return;
    const count = selections.reduce((n, selected) => n + selected.itemIds.length, 0);
    if (operation === "stop" && selections.length !== 1) return;
    submitting.current = true;
    setBusy(true);
    try {
      const scope = { spaceId: action.spaceId, actionId: action.id, optionId };
      if (operation === "restart" && count > 1) {
        await client.mutate(ECHO_RPC_METHODS.orchestratorRestartReportItems, {
          ...scope,
          selections,
        });
      } else {
        await client.mutate(ECHO_RPC_METHODS.orchestratorControlReportItems, {
          ...scope,
          operation,
          ...first,
        });
      }
      setSubmitted((count) => count + 1);
      onChanged?.();
      setPages(null);
      setSelectedPendingId(undefined);
      toastManager.add({
        title:
          operation === "restart"
            ? count === 1
              ? "Item returned to the queue"
              : `${count} items returned to the queue`
            : count === 1
              ? "Item stopped"
              : "Items stopped",
        type: "success",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const unsupported =
        operation === "restart" &&
        count > 1 &&
        /unknown (?:echo )?rpc method|method not found/i.test(message);
      toastManager.add({
        title: "Couldn't update report items",
        description: unsupported
          ? "Update the workspace host to restart several items together. You can still restart one at a time."
          : message,
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
      reports.reload();
    }
  };
  if (moved)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        The original thread moved. Report controls are unavailable here.
      </p>
    );
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        className="my-2"
        disabled={busy}
        onClick={() => {
          reports.reload();
          setOpen(true);
        }}
      >
        <ListChecksIcon className="size-3.5" />
        {action.resolution?.stopItems?.length
          ? "Report items and stop history"
          : "Manage report items"}
      </Button>
      {open && (
        <ReportItemsDialog
          key={JSON.stringify([submitted, canOperate])}
          action={action}
          optionLabel={option.label}
          reports={displaced ? [displaced, ...visible] : visible}
          displacedId={displaced?.id}
          onPendingSelection={other ? setSelectedPendingId : undefined}
          disabled={busy || !canOperate}
          saving={busy}
          loading={reports.loading}
          retry={reports.error ? reports.retry : undefined}
          toggleOther={canOperate ? () => changePage(other ? null : []) : undefined}
          other={other}
          paging={
            pages
              ? {
                  number: pages.length + 1,
                  olderHost: reports.olderHost,
                  previous: pages.length ? () => changePage(pages.slice(0, -1)) : null,
                  next: next ? () => changePage([...pages, next]) : null,
                }
              : undefined
          }
          close={() => {
            setOpen(false);
            setPages(null);
            setSelectedPendingId(undefined);
          }}
          onSubmit={(selection) => void control("stop", selection)}
          onRestart={(selection) => void control("restart", selection)}
        />
      )}
    </>
  );
}

export function ReportItemsDialog({
  action,
  optionLabel,
  reports,
  disabled,
  saving = false,
  loading,
  retry,
  afterFailure = false,
  toggleOther,
  paging,
  other,
  displacedId,
  onPendingSelection,
  close,
  onSubmit,
  onRestart,
}: {
  readonly action: Action;
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly disabled: boolean;
  readonly saving?: boolean;
  readonly loading?: boolean;
  readonly retry?: (() => void) | undefined;
  readonly afterFailure?: boolean;
  readonly toggleOther?: (() => void) | undefined;
  readonly paging?:
    | {
        readonly number: number;
        readonly olderHost: boolean;
        readonly previous: (() => void) | null;
        readonly next: (() => void) | null;
      }
    | undefined;
  readonly other?: boolean;
  readonly displacedId?: string | undefined;
  readonly onPendingSelection?: ((reportId: string | undefined) => void) | undefined;
  readonly close: () => void;
  readonly onSubmit: (selection: readonly ReportItemSelection[]) => void;
  readonly onRestart?: (selection: readonly ReportItemSelection[]) => void;
}) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const fr = useActionDecisionLocale(action).locale === "fr";
  const [operation, setOperation] = useState<"stop" | "restart">("stop");
  const selection = selectedItems(action, reports, checked, operation);
  const history = action.status === "resolved";
  const locked = disabled || loading || !!retry;
  const restart = operation === "restart";
  const keysFor = (eligible: typeof canStopItem) =>
    new Set(
      reports.flatMap((report) =>
        report.items
          .filter((item) => eligible(action, item))
          .map((item) => reportItemKey(report, item)),
      ),
    );
  const restartable = history && onRestart ? keysFor(canRestartItem) : new Set<string>();
  const available = restart ? restartable : keysFor(canStopItem);
  function check(keys: ReadonlySet<string>, next = operation, keepVisible?: string) {
    setChecked(keys);
    setOperation(keys.size ? next : "stop");
    onPendingSelection?.(
      reports.find((r) => r.items.some((item) => keys.has(reportItemKey(r, item))))?.id ??
        keepVisible,
    );
  }
  const retained = new Set([...checked].filter((key) => available.has(key)));
  const count = retained.size;
  const outdated = count !== checked.size;
  const allowUnchecked = !history && !!retry && !loading && !disabled;
  const preview = !history
    ? buildPendingDecisionPreview({
        optionLabel,
        reports,
        checked: retained,
        action,
        loading: !!loading,
        readFailed: !!retry,
        outdated,
      })
    : null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) close();
      }}
    >
      <DialogPopup className="max-w-lg [@media(max-height:420px)]:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {other
              ? fr
                ? "Autres éléments en attente dans cet espace"
                : "Other pending items in this Space"
              : history
                ? fr
                  ? "Éléments liés à la décision"
                  : "Linked report items"
                : fr
                  ? "Examiner les tâches liées"
                  : "Review linked work"}
          </DialogTitle>
          <DialogDescription>
            {fr
              ? history
                ? "Choisissez les éléments à arrêter ou à remettre dans la file. Votre réponse enregistrée restera inchangée."
                : "« Continuer sans arrêter de tâche » enregistre uniquement votre réponse. Pour arrêter des tâches, sélectionnez-les, puis choisissez « Vérifier les arrêts »."
              : history
                ? "Select items to stop or return to the queue. Your saved answer stays the same."
                : "Continue without stopping saves only your answer. To stop work, select items and choose Review stops."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="[@media(max-height:420px)]:shrink-0">
          <div className="space-y-4 text-sm wrap-anywhere">
            {preview ? (
              <PendingDecisionPreviewBlock ask={action.ask} preview={preview} />
            ) : (
              <div className="border-l-2 border-border pl-3">
                <p className="text-xs text-muted-foreground">{action.ask}</p>
                <p className="font-medium">{optionLabel}</p>
              </div>
            )}
            {toggleOther && (
              <Button
                variant="outline"
                size="sm"
                disabled={checked.size > 0 || disabled}
                onClick={toggleOther}
              >
                {other ? "Back to linked items" : "Show other pending items in this Space"}
              </Button>
            )}
            {history && reports.length > 1 && (
              <p className="text-xs text-muted-foreground">
                Stop items from one report at a time.
                {restartable.size > 1 && " You can restart items from multiple reports together."}
              </p>
            )}
            {history && (checked.size > 0 || restartable.size > 1) && !locked && !outdated && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span role="status">
                  {count} selected to {restart ? "restart" : "stop"}
                </span>
                {restartable.size > 1 && (!checked.size || restart) && count < restartable.size && (
                  <Button size="xs" variant="ghost" onClick={() => check(restartable, "restart")}>
                    Select all stopped items
                  </Button>
                )}
                {checked.size > 0 && (
                  <Button size="xs" variant="ghost" onClick={() => check(new Set())}>
                    Clear selection
                  </Button>
                )}
              </div>
            )}
            {paging?.olderHost && (
              <p role="status" className="text-xs text-muted-foreground">
                This host shows up to {PENDING_REPORT_PAGE_SIZE} reports. Update the host to browse
                older work.
              </p>
            )}
            {!history && !loading && !retry && available.size > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span role="status" className="text-muted-foreground">
                  {count} of {available.size} selected to stop
                </span>
                {available.size > 1 && !outdated && (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={locked}
                    onClick={() => check(count === available.size ? new Set() : available)}
                  >
                    {count === available.size ? "Clear selection" : "Select all"}
                  </Button>
                )}
              </div>
            )}
            {loading ? (
              <p role="status">Loading report items…</p>
            ) : retry ? (
              <p role="status">
                Couldn't verify all follow-ups.{" "}
                {allowUnchecked && "You can still save your answer without stopping any work. "}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={saving || (!history && disabled)}
                  onClick={retry}
                >
                  Retry
                </Button>
              </p>
            ) : reports.length === 0 ? (
              <p role="status" className="text-muted-foreground">
                {paging?.next
                  ? "No items on this page are available. Check older reports."
                  : paging?.previous
                    ? "No older items are still pending."
                    : other
                      ? "No other pending items."
                      : "No items are linked to this decision."}
              </p>
            ) : (
              labelDecisionReports(reports).map(({ report, heading, time, items }) => (
                <fieldset key={report.id} className="min-w-0 space-y-2 border-t border-border pt-2">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground wrap-anywhere">
                    {report.id === displacedId && "Selected on another page · "}
                    {heading} · <time dateTime={report.completedAt}>{time}</time>
                  </legend>
                  {items.map(({ item, text, label }) => {
                    const key = reportItemKey(report, item);
                    const canRestart = restartable.has(key);
                    const canStop = canStopItem(action, item);
                    const blocked =
                      history &&
                      checked.size > 0 &&
                      (outdated ||
                        canRestart !== restart ||
                        (!restart && selection?.[0]?.resultId !== report.id));
                    return (
                      <div key={key} className="space-y-1">
                        <label className="flex items-start gap-2">
                          {(canStop || canRestart) && (
                            <Checkbox
                              aria-label={canRestart ? `Restart ${label}` : label}
                              className="mt-0.5"
                              disabled={locked || blocked}
                              checked={checked.has(key)}
                              onCheckedChange={(next) => {
                                const updated = new Set(checked);
                                if (next) updated.add(key);
                                else updated.delete(key);
                                check(updated, canRestart ? "restart" : "stop");
                              }}
                            />
                          )}
                          <span className="wrap-anywhere">
                            <span className="text-xs text-muted-foreground">
                              {canRestart ? "Restart · " : history && canStop ? "Stop · " : ""}
                              {item.kind === "task" ? "Task" : "Blocker"} ·{" "}
                            </span>
                            {text}
                          </span>
                        </label>
                        {history && !canStop && !canRestart ? (
                          <p className="text-xs text-muted-foreground">
                            {item.disposition?.kind === "blocked" &&
                            item.disposition.reference !== action.id
                              ? "Waiting on another Action"
                              : ((!item.disposition
                                  ? prerequisiteStatusLabel(itemPrerequisiteState(report, item))
                                  : null) ?? itemProgress(item, null))}
                          </p>
                        ) : history &&
                          canStop &&
                          !canRestart &&
                          (!item.disposition || item.disposition.kind === "deferred") &&
                          prerequisiteStatusLabel(itemPrerequisiteState(report, item)) ? (
                          <p
                            className={
                              itemPrerequisiteState(report, item).status === "stopped"
                                ? "text-xs text-warning-foreground"
                                : "text-xs text-muted-foreground"
                            }
                          >
                            {prerequisiteStatusLabel(itemPrerequisiteState(report, item))}
                          </p>
                        ) : null}
                        {item.userDecisions?.map((decision, decisionIndex, allDecisions) => {
                          const hasPriorStop = allDecisions
                            .slice(0, decisionIndex)
                            .some(
                              (prior) => prior.actionId === action.id && prior.operation === "stop",
                            );
                          return (
                            <p
                              key={JSON.stringify([
                                decision.actionId,
                                decision.operation,
                                decision.at,
                              ])}
                              className="text-xs text-muted-foreground"
                            >
                              {formatReportItemDecisionLabel(action, decision, hasPriorStop)} ·{" "}
                              {decision.label} · <RelativeTime timestamp={decision.at} />
                            </p>
                          );
                        })}
                      </div>
                    );
                  })}
                </fieldset>
              ))
            )}
            {!loading && !retry && outdated ? (
              <div role="alert" className="text-xs text-warning-foreground">
                Some selected items changed. Review the current list before saving.{" "}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={locked}
                  onClick={() => check(retained, operation, displacedId)}
                >
                  Clear outdated checks
                </Button>
              </div>
            ) : !loading && !retry && !selection ? (
              <p role="alert" className="text-xs text-warning-foreground">
                {restart
                  ? "Select up to 256 reports with 256 items each."
                  : history
                    ? "Select up to 256 items from one report at a time."
                    : "Choose up to 80 reports with 256 items each. You can manage the rest in Actions → By you."}
              </p>
            ) : (
              afterFailure &&
              !loading &&
              !retry && (
                <p role="status" className="text-xs text-muted-foreground">
                  Follow-ups refreshed. Review your selection before saving.
                </p>
              )
            )}
          </div>
        </DialogPanel>
        <DialogFooter className="shrink-0">
          {paging && (paging.previous || paging.next) && (
            <nav aria-label="Pending reports" className="mr-auto flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={!paging.previous || disabled || checked.size > 0}
                onClick={paging.previous ?? undefined}
              >
                Newer
              </Button>
              <span role="status" className="text-xs text-muted-foreground">
                Page {paging.number}
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={!paging.next || locked || checked.size > 0}
                onClick={paging.next ?? undefined}
              >
                Older reports
              </Button>
            </nav>
          )}
          <DialogClose
            render={
              <Button variant="outline" disabled={saving}>
                {history ? (fr ? "Fermer" : "Close") : fr ? "Annuler" : "Cancel"}
              </Button>
            }
          />
          {!locked && selection?.length && checked.size ? (
            <ConfirmReportChange
              action={action}
              key={JSON.stringify([operation, selection, optionLabel])}
              history={history}
              restart={restart}
              reports={reports}
              checked={checked}
              optionLabel={optionLabel}
              confirm={() => (restart ? onRestart?.(selection) : onSubmit(selection))}
            />
          ) : null}
          {!history && (
            <Button disabled={!!locked && !allowUnchecked} onClick={() => onSubmit([])}>
              {fr ? "Continuer sans arrêter de tâche" : "Continue without stopping"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
