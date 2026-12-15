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
import { useEffect, useRef, useState } from "react";
import { useEcho, type EchoContextValue } from "../EchoProvider";
import { useCanOperateAutomation } from "../orchestrator/AutomationControls";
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
  canRestartItem,
  canStopItem,
  decisionReports,
  reportItemKey,
  selectedItems,
  type DecisionReport,
} from "./reportItems";

type Submit = (
  action: Action,
  payload: { readonly optionId: string; readonly stopItems?: readonly ReportItemSelection[] },
) => Promise<void>;

type ReportClient = Pick<
  EchoContextValue,
  "activeHostEnvironmentId" | "status" | "state" | "rpc" | "mutate"
>;

function useReports(client: ReportClient, action: Action | null, includePending = false) {
  const { activeHostEnvironmentId, rpc, status } = client;
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{ key: string; results: readonly WorkerResult[] | null }>();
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
        if (!disposed) setData({ key, results });
      },
      () => {
        if (!disposed) setData({ key, results: null });
      },
    );
    return () => {
      disposed = true;
    };
  }, [actionId, connected, includePending, key, rpc, spaceId]);
  const results = connected && data?.key === key ? data.results : undefined;
  return {
    results: results ?? [],
    loading: !!action && connected && results === undefined,
    error: !!action && (!connected || results === null),
    reload: () => setVersion((previous) => previous + 1),
  };
}

/** Shared by the Action page, the side panel and Orbit, including keyboard choices.
 * The ordinary reply path remains unchanged unless this option has linked work. */
export function useReportDecision(
  action: Action | null,
  disabled: boolean,
  submit: Submit,
  background = false,
) {
  const canOperate = useCanOperateAutomation();
  const client = useEcho();
  const eligible = action && !background && isReportDecision(action) ? action : null;
  const pending = eligible?.status === "open" && canOperate ? eligible : null;
  const linked = useReports(client, pending);
  const reports = pending ? decisionReports(client.state, pending, linked.results) : [];
  const [choice, setChoice] = useState<{ key: string; optionId: string }>();
  const key = JSON.stringify([
    eligible?.id,
    eligible?.spaceId,
    eligible?.createdAt,
    eligible?.status,
    eligible?.resolvedAt,
    eligible?.resolution?.optionId,
    eligible?.ask,
    eligible?.options,
  ]);
  const option = choice?.key === key && pending?.options.find((o) => o.id === choice.optionId);
  return {
    loading: linked.loading,
    onChoose: (target: Action, optionId: string) => {
      if (disabled || linked.loading) return;
      if (pending?.id === target.id && reports.length) setChoice({ key, optionId });
      else void submit(target, { optionId });
    },
    controls:
      eligible?.status === "resolved" ? (
        <ReportHistory key={key} client={client} action={eligible} canOperate={canOperate} />
      ) : pending && option ? (
        <ReportItemsDialog
          key={key}
          action={pending}
          optionLabel={option.label}
          reports={reports}
          disabled={disabled}
          close={() => setChoice(undefined)}
          onSubmit={(selection) => {
            setChoice(undefined);
            void submit(pending, {
              optionId: option.id,
              ...(selection.length ? { stopItems: selection } : {}),
            }).then(linked.reload);
          }}
        />
      ) : linked.error ? (
        <p role="status" className="my-2 text-xs text-muted-foreground">
          Linked items are unavailable. You can still answer.{" "}
          <Button size="xs" variant="outline" onClick={linked.reload}>
            Retry
          </Button>
        </p>
      ) : null,
  };
}

export function ReportHistory({
  client,
  action,
  canOperate,
}: {
  readonly client: ReportClient;
  readonly action: Action;
  readonly canOperate: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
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
          action={action}
          optionLabel={option.label}
          reports={decisionReports(client.state, action, reports.results, other)}
          disabled={busy || !canOperate}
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
  loading,
  retry,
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
  readonly loading?: boolean;
  readonly retry?: (() => void) | undefined;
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
  const count = checked.size;
  const stop = count > 0;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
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
            Echo stops reminders and retries only for items you select. A stop leaves running
            workers and Goal checks unchanged.
            {history && " Restarting an item returns it to Echo’s queue."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4 text-sm wrap-anywhere">
            <div className="border-l-2 border-border pl-3">
              <p className="text-xs text-muted-foreground">{action.ask}</p>
              <p className="font-medium">{optionLabel}</p>
            </div>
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
            {loading ? (
              <p role="status">Loading report items…</p>
            ) : retry ? (
              <p role="status">
                Couldn't load the reports.{" "}
                <Button size="xs" variant="outline" onClick={retry}>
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
                        {item.userDecisions?.map((decision) => (
                          <p
                            key={JSON.stringify([
                              decision.actionId,
                              decision.operation,
                              decision.at,
                            ])}
                            className="text-xs text-muted-foreground"
                          >
                            {decision.operation === "stop" ? "Stopped" : "Restarted"} ·{" "}
                            {decision.label} · <RelativeTime timestamp={decision.at} />
                          </p>
                        ))}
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
            {!selection && (
              <p role="status" className="text-xs text-warning-foreground">
                Review your selection or reopen the report to see the latest items.
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline">{history ? "Close" : "Cancel"}</Button>} />
          {(!history || stop) && (
            <Button
              disabled={locked || !selection}
              onClick={() => {
                if (!selection || locked) return;
                if (history) setChecked(new Set());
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
