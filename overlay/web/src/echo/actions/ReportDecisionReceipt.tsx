import { useReportAccess } from "./recoverySubjects";
import {
  ECHO_RPC_METHODS,
  isReportDecision,
  type Action,
  type OrchestratorWork,
  type WorkerResult,
} from "@echo/contracts";
import { useEffect, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { Button, RelativeTime } from "../t3";
import {
  buildSavedDecisionReceipt,
  decisionReports,
  type PendingDecisionPreview,
} from "./reportItems";

export type ReportReceiptClient = Pick<
  EchoContextValue,
  "activeHostEnvironmentId" | "status" | "state" | "rpc" | "mutate"
> &
  Partial<Pick<EchoContextValue, "refreshSnapshot">>;

export function OrdinaryReviewImpact({
  action,
  panel,
}: {
  readonly action: Action;
  readonly panel?: boolean;
}) {
  return (
    <section
      aria-label="What happens next"
      className="my-3 space-y-1 border-l-2 border-input pl-3 text-xs text-muted-foreground"
    >
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">Work</strong> · Queue your decision for the
        coordinator. No automated operation is attached.
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">Follow-ups</strong> ·{" "}
        {panel
          ? action.options.length > 0
            ? "Choose an option to review linked follow-ups. Only the items you select will stop."
            : "Open this Action to reply. Linked follow-ups stay eligible."
          : action.options.length > 0
            ? "Choosing an option checks linked follow-ups so you can decide whether to stop reminders and retries. A written reply leaves follow-ups eligible."
            : "A written reply leaves follow-ups eligible. Running workers and Goal checks stay unchanged."}
      </p>
    </section>
  );
}

export function WrittenReplyPreview({ action }: { readonly action: Action }) {
  return (
    <div
      aria-label="Decision preview"
      className="mx-4 mb-2 space-y-0.5 border-l-2 border-border pl-2.5 text-xs text-muted-foreground"
    >
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">Decision</strong> · Written reply
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">Work</strong> · Queue this reply for the
        coordinator. No automated operation is attached.
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">Follow-ups</strong> ·{" "}
        {action.options.length > 0
          ? "No follow-ups stopped. Choose an option to review linked follow-ups."
          : "No follow-ups stopped. Linked follow-ups stay eligible."}
      </p>
    </div>
  );
}

export function PendingDecisionPreviewBlock({
  ask,
  preview,
}: {
  readonly ask: string;
  readonly preview: PendingDecisionPreview;
}) {
  return (
    <div
      aria-label="Decision preview"
      className="space-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs"
    >
      <p className="text-muted-foreground wrap-anywhere">{ask}</p>
      <div className="space-y-1 border-l-2 border-border pl-2.5 text-muted-foreground">
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">Decision</strong> ·{" "}
          <span className="font-medium text-foreground">{preview.decision}</span>
        </p>
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">Work</strong> · {preview.work}
        </p>
        <p aria-live="polite" className="wrap-anywhere">
          <strong className="font-medium text-foreground">Follow-ups</strong> · {preview.followUps}
        </p>
      </div>
    </div>
  );
}

export function HostReportDecisionReceipt({
  client,
  action,
  version = 0,
}: {
  readonly client: ReportReceiptClient;
  readonly action: Action;
  readonly version?: number;
}) {
  const { activeHostEnvironmentId, rpc, status, state } = client;
  const needsLookup =
    isReportDecision(action) &&
    !!action.spaceId &&
    state.spaces.get(action.spaceId)?.status !== "archived";
  const access = useReportAccess(state, needsLookup ? action : null);
  const [reloadTick, setReloadTick] = useState(0);
  const [data, setData] = useState<{
    readonly key: string;
    readonly access: typeof access;
    readonly results: readonly WorkerResult[] | null;
  }>();
  const actionId = needsLookup ? action.id : undefined;
  const spaceId = needsLookup ? action.spaceId : undefined;
  const key = JSON.stringify([
    activeHostEnvironmentId,
    spaceId,
    actionId,
    action.status,
    action.createdAt,
    action.resolvedAt,
    action.resolution?.optionId,
    action.resolution?.stopItems,
    version,
    reloadTick,
  ]);
  const connected = status === "connected" && !!activeHostEnvironmentId;

  useEffect(() => {
    if (!needsLookup || !spaceId || !actionId || !connected) return;
    let disposed = false;
    void rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, {
      spaceId,
      actionId,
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
  }, [access, actionId, connected, key, needsLookup, rpc, spaceId]);

  const results =
    connected && data?.key === key && data.access === access ? data.results : undefined;
  const lookup = !needsLookup
    ? "not_needed"
    : !connected || results === null
      ? "error"
      : results === undefined
        ? "loading"
        : "ready";
  const visibleReports =
    lookup === "ready" && results ? decisionReports(state, action, results) : [];
  const receipt = buildSavedDecisionReceipt({
    action,
    reports: visibleReports,
    lookup,
  });
  if (!receipt) return null;

  return (
    <section
      aria-label="Decision receipt"
      data-decision-receipt=""
      className="space-y-2 rounded-lg border border-border/70 bg-muted/50 px-3 py-2.5 text-xs"
    >
      <p className="font-medium text-foreground wrap-anywhere">{receipt.summaryHeadline}</p>
      <div className="space-y-1 text-muted-foreground">
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">Work</strong> · {receipt.workStatus}
        </p>
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">Follow-ups</strong> ·{" "}
          {receipt.followUpsSummary}
        </p>
      </div>
      {receipt.stoppedItems.length > 0 && (
        <ul aria-label="Stopped follow-ups" className="space-y-1.5 border-t border-border/60 pt-2">
          {receipt.stoppedItems.map((item) => (
            <li key={item.key} className="space-y-0.5 wrap-anywhere">
              <p className="text-foreground">
                <span className="text-muted-foreground">
                  {item.kind === "task" ? "Task" : "Blocker"} ·{" "}
                </span>
                {item.text}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                <span>
                  {item.initialStopLabel}
                  {item.initialStopAt ? (
                    <>
                      {" "}
                      · <RelativeTime timestamp={item.initialStopAt} />
                    </>
                  ) : null}
                </span>
                {item.laterChanges.map((change) => (
                  <span key={change.key} className="font-medium text-foreground">
                    {change.label}
                    {change.at ? (
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        · <RelativeTime timestamp={change.at} />
                      </span>
                    ) : null}
                  </span>
                ))}
                {item.currentStatus ? <span>Current status: {item.currentStatus}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {receipt.unstoppedLinkedItems.length > 0 && (
        <div className="space-y-1 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
          <p className="font-medium text-foreground">Other linked follow-ups</p>
          <ul className="space-y-0.5">
            {receipt.unstoppedLinkedItems.map((item) => (
              <li key={item.key} className="wrap-anywhere">
                {item.kind === "task" ? "Task" : "Blocker"} · {item.text} · {item.status}
              </li>
            ))}
          </ul>
        </div>
      )}
      {receipt.statusNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-2xs text-warning-foreground"
        >
          <span className="wrap-anywhere">{receipt.statusNotice}</span>
          {receipt.lookupState === "error" && (
            <Button size="xs" variant="outline" onClick={() => setReloadTick((tick) => tick + 1)}>
              Retry
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
