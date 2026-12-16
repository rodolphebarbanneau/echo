import { useReportAccess } from "./recoverySubjects";
import {
  ECHO_RPC_METHODS,
  isReportDecision,
  workerThreadTitle,
  type Action,
  type OrchestratorWork,
  type ReportItemSelection,
  type WorkerResult,
} from "@echo/contracts";
import { ListChecksIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { canBeginAction } from "./ActionView.logic";
import { useRecoveryDecision } from "./RecoveryDecision";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import { useCanOperateAutomation } from "../orchestrator/AutomationControls";
import { itemProgress } from "../orchestrator/work";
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
  decisionReports,
  formatReportItemDecisionLabel,
  isOrdinaryReviewDecision,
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

type ReportClient = Pick<
  EchoContextValue,
  "activeHostEnvironmentId" | "status" | "state" | "rpc" | "mutate"
> &
  Partial<Pick<EchoContextValue, "refreshSnapshot">>;

function useReports(client: ReportClient, action: Action | null, includePending = false) {
  const { activeHostEnvironmentId, rpc, status } = client;
  const access = useReportAccess(client.state, action);
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{
    key: string;
    access: typeof access;
    results: readonly WorkerResult[] | null;
  }>();
  const actionId = action?.id;
  const spaceId = action?.spaceId;
  const key = JSON.stringify([
    activeHostEnvironmentId,
    spaceId,
    actionId,
    action?.status,
    action?.createdAt,
    action?.resolvedAt,
    action?.resolution?.optionId,
    action?.resolution?.stopItems,
    includePending,
    version,
  ]);
  const connected = status === "connected" && !!activeHostEnvironmentId;
  useEffect(() => {
    if (!spaceId || !actionId || !connected) return;
    let disposed = false;
    void rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, {
      spaceId,
      actionId,
      ...(includePending ? { includePending: true } : {}),
    }).then(
      ({ results }) => {
        if (!disposed) setData({ key, access, results });
      },
      () => {
        if (!disposed) setData({ key, access, results: null });
      },
    );
    return () => {
      disposed = true;
    };
  }, [access, actionId, connected, includePending, key, rpc, spaceId]);
  const results =
    connected && data?.key === key && data.access === access ? data.results : undefined;
  return {
    results: results ?? [],
    loading: !!action && connected && results === undefined,
    error: !!action && (!connected || results === null),
    reload: () => setVersion((previous) => previous + 1),
  };
}

interface OptionChoice {
  readonly key: string;
  readonly optionId: string;
  readonly phase: "checking" | "ready" | "saving" | "refreshing" | "submitting";
  readonly work?: OrchestratorWork;
  readonly afterFailure?: boolean;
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
  const key = JSON.stringify([
    client.activeHostEnvironmentId,
    canOperate,
    eligible?.id,
    eligible?.spaceId,
    eligible?.createdAt,
    eligible?.status,
    eligible?.payloadDigest,
    eligible?.resolution?.optionId,
    eligible?.ask,
    eligible?.summary,
    eligible?.recommendation?.suggestedRule,
    eligible?.options,
  ]);
  const [choice, setChoice] = useState<OptionChoice>();
  if (choice && (choice.key !== key || (disabled && choice.phase === "checking"))) {
    setChoice(undefined);
  }
  const current = choice?.key === key ? choice : undefined;
  const option = current && pending?.options.find((o) => o.id === current.optionId);
  const request = useRef<OptionChoice | null>(null);
  const latest = useRef({ echo: client, disabled, submit, validateRule });
  useLayoutEffect(() => {
    latest.current = { echo: client, disabled, submit, validateRule };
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
      phase: afterFailure ? "refreshing" : "checking",
      afterFailure,
    };
    show(checking);
    let work: OrchestratorWork | undefined;
    const { rpc, status, activeHostEnvironmentId } = latest.current.echo;
    if (status === "connected" && activeHostEnvironmentId) {
      try {
        work = await rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, {
          spaceId: target.spaceId,
          actionId: target.id,
        });
      } catch {
        // The person can explicitly retry or save an answer without stopping anything.
      }
    }
    if (request.current !== checking) return;
    const fresh = latest.current;
    if (!afterFailure && fresh.disabled) return close();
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

  const reports =
    current?.work && pending && client.status === "connected"
      ? reportsForChoice(client.state, pending, current.work)
      : null;
  const receiptKey = JSON.stringify([
    client.activeHostEnvironmentId,
    ordinaryResolved?.id,
    ordinaryResolved?.spaceId,
    ordinaryResolved?.createdAt,
    ordinaryResolved?.resolvedAt,
  ]);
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
      />
    ) : null,
    controls: recovery.active ? (
      recovery.controls
    ) : eligible?.status === "resolved" ? (
      <ReportHistory
        key={key}
        client={client}
        action={eligible}
        canOperate={canOperate}
        onChanged={() => setHistoryVersion((previous) => previous + 1)}
      />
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
          loading={current.phase === "refreshing"}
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
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [submitted, setSubmitted] = useState(0);
  const reports = useReports(client, open ? action : null, other);
  const optionId = action.resolution?.optionId;
  const option = action.options.find((item) => item.id === optionId);
  if (!option) return null;
  const toggleOther = () => {
    // A quick round trip can return to the same key before the other read
    // finishes. Each visit needs its own revision of the report.
    reports.reload();
    setOther((current) => !current);
  };
  const control = async (operation: "stop" | "restart", selection: ReportItemSelection) => {
    if (submitting.current || !canOperate) return;
    submitting.current = true;
    setBusy(true);
    try {
      await client.mutate(ECHO_RPC_METHODS.orchestratorControlReportItems, {
        spaceId: action.spaceId,
        actionId: action.id,
        optionId,
        operation,
        ...selection,
      });
      setSubmitted((count) => count + 1);
      onChanged?.();
      setOther(false);
      toastManager.add({
        title:
          operation === "restart"
            ? "Item restarted"
            : selection.itemIds.length === 1
              ? "Item stopped"
              : "Items stopped",
        type: "success",
      });
    } catch (error) {
      toastManager.add({
        title: "Couldn't update report items",
        description: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    } finally {
      submitting.current = false;
      setBusy(false);
      reports.reload();
    }
  };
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
          key={submitted}
          action={action}
          optionLabel={option.label}
          reports={decisionReports(client.state, action, reports.results, other)}
          disabled={busy || !canOperate}
          saving={busy}
          loading={reports.loading}
          retry={reports.error ? reports.reload : undefined}
          toggleOther={canOperate ? toggleOther : undefined}
          other={other}
          close={() => {
            setOpen(false);
            setOther(false);
          }}
          onSubmit={(selection) => {
            if (selection[0]) void control("stop", selection[0]);
          }}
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
  other,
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
  readonly other?: boolean;
  readonly close: () => void;
  readonly onSubmit: (selection: readonly ReportItemSelection[]) => void;
  readonly onRestart?: (selection: ReportItemSelection) => void;
}) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const selection = selectedItems(action, reports, checked);
  const history = action.status === "resolved";
  const locked = disabled || loading || !!retry;
  const available = new Set(
    reports.flatMap((report) =>
      report.items
        .filter((item) => canStopItem(action, item))
        .map((item) => reportItemKey(report, item)),
    ),
  );
  const retained = new Set([...checked].filter((key) => available.has(key)));
  const count = retained.size;
  const outdated = count !== checked.size;
  const stop = count > 0;
  const allowUnchecked = !history && !!retry && !loading && !disabled && checked.size === 0;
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
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {other
              ? "Other pending items in this Space"
              : history
                ? "Linked report items"
                : "Stop any follow-ups?"}
          </DialogTitle>
          <DialogDescription>
            Check the reminders and retries you want to stop. Unchecked items can come back. Running
            workers and Goal checks stay unchanged.
            {history && " Restarting an item returns it to Echo’s queue."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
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
              <Button variant="outline" size="sm" disabled={stop || disabled} onClick={toggleOther}>
                {other ? "Back to linked items" : "Show other pending items in this Space"}
              </Button>
            )}
            {history && reports.length > 1 && (
              <p className="text-xs text-muted-foreground">
                Select items from one report at a time.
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
                    onClick={() => setChecked(count === available.size ? new Set() : available)}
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
                {allowUnchecked && "Saving the answer alone will leave every follow-up active. "}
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
                {other ? "No other pending items." : "No items are linked to this decision."}
              </p>
            ) : (
              reports.map((report) => (
                <fieldset key={report.id} className="min-w-0 space-y-2 border-t border-border pt-2">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground">
                    {workerThreadTitle(report.title, report.threadId) ?? "Worker report"} ·{" "}
                    <time dateTime={report.completedAt}>
                      {new Date(report.completedAt).toLocaleString()}
                    </time>
                  </legend>
                  {report.items.map((item) => {
                    const key = reportItemKey(report, item);
                    const restart = canRestartItem(action, item);
                    const canStop = canStopItem(action, item);
                    const blocked =
                      history && stop && selection !== null && selection[0]?.resultId !== report.id;
                    return (
                      <div key={key} className="space-y-1">
                        <label className="flex items-start gap-2">
                          {canStop && (
                            <Checkbox
                              aria-label={item.text}
                              className="mt-0.5"
                              disabled={locked || blocked}
                              checked={checked.has(key)}
                              onCheckedChange={(next) => {
                                const updated = new Set(checked);
                                if (next) updated.add(key);
                                else updated.delete(key);
                                setChecked(updated);
                              }}
                            />
                          )}
                          <span>
                            <span className="text-xs text-muted-foreground">
                              {item.kind === "task" ? "Task" : "Blocker"} ·{" "}
                            </span>
                            {item.text}
                          </span>
                        </label>
                        {history && !canStop && !item.userDecisions?.length && (
                          <p className="text-xs text-muted-foreground">
                            {item.disposition?.kind === "blocked" &&
                            item.disposition.reference !== action.id
                              ? "Waiting on another Action"
                              : itemProgress(item, null)}
                          </p>
                        )}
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
                        {restart && onRestart && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={locked || stop}
                            aria-label={`Restart ${item.text}`}
                            onClick={() =>
                              onRestart({
                                resultId: report.id,
                                revision: report.revision,
                                itemIds: [item.id],
                              })
                            }
                          >
                            <RotateCcwIcon className="size-3" /> Restart item
                          </Button>
                        )}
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
                  onClick={() => setChecked(retained)}
                >
                  Clear outdated checks
                </Button>
              </div>
            ) : !loading && !retry && !selection ? (
              <p role="alert" className="text-xs text-warning-foreground">
                Choose up to 80 reports with 256 items each. You can manage the rest in Actions → By
                you.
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
        <DialogFooter>
          <DialogClose
            render={
              <Button variant="outline" disabled={saving}>
                {history ? "Close" : "Cancel"}
              </Button>
            }
          />
          {(!history || stop) && (
            <Button
              disabled={disabled || loading || (!!retry && !allowUnchecked) || !selection}
              onClick={() => {
                if (!selection || disabled || loading || (retry && !allowUnchecked)) return;
                onSubmit(selection);
              }}
            >
              {stop
                ? (history ? "Stop " : "Save and stop ") +
                  count +
                  (count === 1 ? " item" : " items")
                : "Save answer only"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
