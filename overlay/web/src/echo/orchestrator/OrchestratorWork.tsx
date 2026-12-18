import { HelperBrowser } from "../actions/AssistanceSession";
import { useRecoveryAccess, useRecoveryLanguage } from "../actions/recoverySubjects";
import { createReportRestartReview, useOpenAction } from "../actions/useActionOrigin";
import {
  ECHO_RPC_METHODS,
  isReportDecision,
  workerThreadTitle,
  type ActionId,
  type Goal,
  type GoalId,
  type OrchestratorWork,
  type ScopedThreadRef,
  type SpaceId,
  type WorkerResult,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleDashedIcon,
  EllipsisIcon,
  FileTextIcon,
  InboxIcon,
  MessageSquareIcon,
  PanelRightIcon,
  RotateCcwIcon,
  SquareIcon,
  TargetIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  BackgroundThreadContext,
  Button,
  ChatView,
  ComposerHandleContext,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogFooter,
  LinkedThread,
  Menu,
  MenuItem,
  Textarea,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  RelativeTime,
  ScrollArea,
  Spinner,
  ThreadSubagentsPanel,
  cn,
  getClientSettings,
  linkedThreadRouteParams,
  linkedThreadSurface,
  resolveSideThreadOpenTarget,
  threadEnvironment,
  threadRuntimeCanArchive,
  toastManager,
  useAtomCommand,
  useDiffPanelStore,
  useEnvironment,
  useEnvironmentScope,
  useOpenThreadFamily,
  useQuietThreadProjection,
  useQuietThreadShell,
  useRightPanelStore,
  useSideThreadTrigger,
  useT3Projects,
  useThreadActions,
  type SideThreadOpenIntent,
} from "../t3";
import {
  activityEntries,
  captureNotice,
  currentOwner,
  extractionOperationAction,
  itemAction,
  itemProgress,
  reportHistoryAction,
  reportNotice,
  reportOutcome,
  reportProgress,
  workerKey,
  workerRows,
  workGroups,
  type WorkerRow,
} from "./work";
import { useWorkerNavigation, type WorkerTarget } from "./workerNavigation";
import { ReportExtractionReview } from "./ReportExtractionReview";
import { delegatedApproval, delegatedReport } from "./workerOperation";

interface WorkProps {
  readonly spaceId: SpaceId | null;
  readonly work: OrchestratorWork | null;
  readonly onOpenWorker: (ref: ScopedThreadRef) => void;
  readonly onOpenAction: (id: ActionId) => void;
  readonly onOpenGoal?: (spaceId: SpaceId, goalId: GoalId) => void;
}

function useWorkNavigation(props: WorkProps) {
  const navigate = useNavigate();
  const open = (ref: WorkerTarget, intent: SideThreadOpenIntent) => {
    const target = resolveSideThreadOpenTarget({
      preference: getClientSettings().sideThreadOpenTarget,
      intent,
      panelAvailable: true,
    });
    if (target === "panel") {
      props.onOpenWorker(
        ref.linked ? ref : { environmentId: ref.environmentId, threadId: ref.threadId },
      );
    } else if (ref.linked) {
      void navigate({
        to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
        params: linkedThreadRouteParams(ref.linked),
      });
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ref.environmentId, threadId: ref.threadId },
        state: threadRouteState(props.spaceId),
      });
    }
  };
  const goal = (item: Goal) => {
    if (props.onOpenGoal) props.onOpenGoal(item.spaceId, item.id);
    else
      void navigate({
        to: "/echo/spaces/$spaceId/goals/$goalId",
        params: { spaceId: item.spaceId, goalId: item.id },
      });
  };
  return { open, goal };
}

function ReportDialog({
  result: preview,
  close,
  props,
}: {
  readonly result: WorkerResult;
  readonly close: () => void;
  readonly props: WorkProps;
}) {
  const { activeHostEnvironmentId, rpc, mutate, state, getState } = useEcho();
  const canReview = useEnvironmentScope(activeHostEnvironmentId, AuthOrchestrationOperateScope);
  const access = useRecoveryAccess(state, true);
  const locale = useRecoveryLanguage();
  const [refresh, setRefresh] = useState(0);
  const { open, goal } = useWorkNavigation(props);
  const openAction = useOpenAction();
  const trigger = useSideThreadTrigger();
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const { spaceId, id, attempts, handledAt } = preview;
  const [detail, setDetail] = useState<{ key: string; report: WorkerResult | null } | null>(null);
  const key = JSON.stringify([
    access,
    refresh,
    activeHostEnvironmentId,
    spaceId,
    id,
    attempts,
    handledAt,
    preview.assignmentRevision,
    preview.revision,
    preview.analysis,
    preview.coverage,
    preview.waiting,
    preview.outstanding,
  ]);
  const read = useEffectEvent(() =>
    rpc<OrchestratorWork>(ECHO_RPC_METHODS.orchestratorWork, { spaceId, resultId: id }),
  );
  useEffect(() => {
    let disposed = false;
    void read().then(
      (work) => {
        const report = work.results.find(
          (item) =>
            item.spaceId === spaceId &&
            item.id === id &&
            item.environmentId === preview.environmentId &&
            item.threadId === preview.threadId &&
            item.runId === preview.runId &&
            item.assignmentRevision === preview.assignmentRevision,
        );
        if (!disposed) setDetail({ key, report: report ?? null });
      },
      () => {
        if (!disposed) setDetail({ key, report: null });
      },
    );
    return () => {
      disposed = true;
    };
  }, [
    key,
    id,
    spaceId,
    preview.environmentId,
    preview.threadId,
    preview.runId,
    preview.assignmentRevision,
  ]);
  const result = detail?.key === key && detail.report ? detail.report : preview;
  const openDecision = (id: ActionId, lookup: (live: typeof state) => { id: ActionId } | null) => {
    const live = getState?.() ?? state;
    if (lookup(live)?.id !== id) {
      toastManager.add({
        type: "error",
        title:
          locale === "fr"
            ? "Cette décision n’est pas disponible dans cet espace."
            : "This decision is unavailable in this Space.",
      });
      setRefresh((version) => version + 1);
      return;
    }
    close();
    props.onOpenAction(id);
  };
  const notice = reportNotice(result);
  const source = props.work?.workers.find(
    (w) =>
      w.spaceId === result.spaceId && workerKey(w) === workerKey(result) && currentOwner(state, w),
  );
  const checks = result.checkIds.flatMap((id) => {
    const check = state.checks.get(id);
    const linked = check && state.goals.get(check.goalId);
    return linked && check && linked.spaceId === result.spaceId && check.status === "active"
      ? [{ check, linked }]
      : [];
  });
  if (!currentOwner(state, result) || (props.spaceId && result.spaceId !== props.spaceId))
    return null;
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
            {workerThreadTitle(result.title, result.threadId) ?? "Worker report"}
          </DialogTitle>
          <DialogDescription>
            <RelativeTime timestamp={result.completedAt} /> · {reportOutcome(result)} ·{" "}
            {reportProgress(result)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4 text-xs leading-relaxed wrap-anywhere">
            {detail?.key !== key ? (
              <Spinner className="size-4" />
            ) : !detail.report ? (
              <p role="status" className="text-muted-foreground">
                The report is unavailable. Reopen it after checking the worker’s connection and
                Space.
              </p>
            ) : (
              <>
                {notice && (
                  <p
                    role="status"
                    className="flex items-start gap-2 rounded-lg bg-muted p-2 text-muted-foreground"
                  >
                    <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    {notice}
                  </p>
                )}
                <p className="whitespace-pre-wrap">
                  {result.summary || "No summary was returned."}
                </p>
                {result.analysisJob?.method === "isolated" &&
                  result.analysisJob.submittedExcerpts > 0 && (
                    <p className="text-muted-foreground">
                      Model suggestions used {result.analysisJob.submittedExcerpts} of{" "}
                      {result.analysisJob.reviewedExcerpts} reviewed excerpts. Suggestions need
                      confirmation.
                    </p>
                  )}
                {result.items.length > 0 && (
                  <ul className="divide-y divide-border rounded-xl border border-border">
                    {result.items.map((item) => {
                      const action = itemAction(state, result, item, props.spaceId);
                      const operation = extractionOperationAction(state, result, item);
                      const approval = delegatedApproval(state, result, item);
                      const followUp = delegatedReport(
                        state,
                        result,
                        item,
                        props.work?.results ?? [],
                      );
                      const wait =
                        item.disposition?.kind === "waiting" ? item.disposition.wait : null;
                      const execution = wait ?? item.execution;
                      const target =
                        execution &&
                        props.work?.workers.find(
                          (w) =>
                            w.spaceId === result.spaceId &&
                            !!execution.runId &&
                            w.latestRunId === execution.runId &&
                            workerKey(execution) === workerKey(w) &&
                            currentOwner(state, w),
                        );
                      const proof =
                        item.disposition?.kind === "verification"
                          ? checks.find((c) => c.check.id === item.disposition?.reference)
                          : null;
                      const deps = result.items.filter((other) =>
                        item.dependsOn?.includes(other.id),
                      );
                      const origin =
                        item.origin === "native"
                          ? "Submitted by worker"
                          : item.origin === "analysis"
                            ? "Found during review"
                            : item.origin === "prose"
                              ? "From the final reply"
                              : item.origin === "legacy"
                                ? "From the report"
                                : null;
                      return (
                        <li
                          key={item.id}
                          ref={(node) => {
                            if (node) itemRefs.current.set(item.id, node);
                            else itemRefs.current.delete(item.id);
                          }}
                          tabIndex={-1}
                          className="space-y-1 px-3 py-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span className="text-2xs text-muted-foreground capitalize">
                            {item.suggestedKind ? "Possible " + item.suggestedKind : item.kind} ·{" "}
                            {itemProgress(item, action, locale)}
                          </span>
                          <p>
                            {item.kind === "review" && item.text.includes("echo_read_thread")
                              ? "Check the complete worker reply for missing follow-up work."
                              : item.text}
                          </p>
                          {origin && <p className="text-2xs text-muted-foreground">{origin}</p>}
                          {item.disposition && (
                            <p className="text-muted-foreground">
                              {item.disposition.reason} ·{" "}
                              <RelativeTime timestamp={item.disposition.at} />
                            </p>
                          )}
                          {item.userDecisions?.map((decision, index, history) => {
                            const review = reportHistoryAction(state, result, decision.actionId);
                            const currentStop =
                              index === history.length - 1 &&
                              decision.operation === "stop" &&
                              item.disposition?.kind === "stopped" &&
                              item.disposition.reference === decision.actionId;
                            const canReviewRestart =
                              currentStop &&
                              canReview &&
                              review &&
                              review.status === "resolved" &&
                              isReportDecision(review) &&
                              decision.optionId === review.resolution?.optionId;
                            return (
                              <p
                                key={JSON.stringify([
                                  decision.actionId,
                                  decision.operation,
                                  decision.at,
                                ])}
                                className="text-muted-foreground"
                              >
                                {decision.operation === "stop" ? "Stopped" : "Restarted"} ·{" "}
                                {review ? (
                                  <button
                                    type="button"
                                    className="cursor-pointer text-left text-primary hover:underline"
                                    onClick={() =>
                                      openDecision(review.id, (live) =>
                                        reportHistoryAction(live, result, review.id),
                                      )
                                    }
                                  >
                                    {decision.label}
                                    {currentStop && " · View stop history"}
                                  </button>
                                ) : (
                                  decision.label
                                )}
                                {canReviewRestart && (
                                  <>
                                    {" "}
                                    ·{" "}
                                    <button
                                      type="button"
                                      className="cursor-pointer text-left text-primary hover:underline"
                                      onClick={() => {
                                        const live = getState?.() ?? state;
                                        const current = reportHistoryAction(
                                          live,
                                          result,
                                          review.id,
                                        );
                                        if (
                                          !current ||
                                          current.id !== review.id ||
                                          current.status !== "resolved" ||
                                          !isReportDecision(current)
                                        ) {
                                          toastManager.add({
                                            type: "error",
                                            title:
                                              locale === "fr"
                                                ? "Cette décision n’est pas disponible dans cet espace."
                                                : "This decision is unavailable in this Space.",
                                          });
                                          setRefresh((version) => version + 1);
                                          return;
                                        }
                                        close();
                                        openAction(current.id, {
                                          spaceId: current.spaceId,
                                          conversationSpaceId: props.spaceId,
                                          reportReview: createReportRestartReview([
                                            { resultId: result.id, itemId: item.id },
                                          ]),
                                        });
                                      }}
                                    >
                                      {locale === "fr" ? "Examiner la relance" : "Review restart"}
                                    </button>
                                  </>
                                )}{" "}
                                · <RelativeTime timestamp={decision.at} />
                              </p>
                            );
                          })}
                          {action && (
                            <button
                              type="button"
                              className="block cursor-pointer text-left text-primary hover:underline"
                              onClick={() =>
                                openDecision(action.id, (live) =>
                                  itemAction(live, result, item, props.spaceId),
                                )
                              }
                            >
                              <InboxIcon className="mr-1 inline size-3" />
                              {action.ask}
                            </button>
                          )}
                          {operation && operation.id !== action?.id && (
                            <button
                              type="button"
                              className="block cursor-pointer text-left text-primary hover:underline"
                              onClick={() =>
                                openDecision(operation.id, (live) =>
                                  extractionOperationAction(live, result, item),
                                )
                              }
                            >
                              <InboxIcon className="mr-1 inline size-3" />
                              {operation.ask}
                            </button>
                          )}
                          {approval && (
                            <button
                              type="button"
                              className="block cursor-pointer text-left text-primary hover:underline"
                              onClick={() =>
                                openDecision(approval.id, (live) =>
                                  delegatedApproval(live, result, item),
                                )
                              }
                            >
                              {locale === "fr"
                                ? "Voir l’historique de l’approbation"
                                : "View approval history"}
                            </button>
                          )}
                          {followUp && (
                            <p className="text-muted-foreground">
                              {locale === "fr" ? "Exécution du suivi" : "Follow-up run"} ·{" "}
                              {reportOutcome(followUp, locale)} ·{" "}
                              <RelativeTime timestamp={followUp.completedAt} />
                            </p>
                          )}
                          {target && (
                            <button
                              type="button"
                              className="block cursor-pointer text-left text-primary hover:underline"
                              {...trigger((intent) => {
                                close();
                                open(target, intent);
                              })}
                            >
                              {wait
                                ? locale === "fr"
                                  ? "Voir l’exécution partagée"
                                  : "View shared run"
                                : locale === "fr"
                                  ? "Voir le suivi"
                                  : "View follow-up"}{" "}
                              · {workerThreadTitle(target.title, target.threadId) ?? "Worker"}
                            </button>
                          )}
                          {proof && (
                            <button
                              type="button"
                              className="block cursor-pointer text-left text-primary hover:underline"
                              onClick={() => {
                                close();
                                goal(proof.linked);
                              }}
                            >
                              View check · {proof.check.text}
                            </button>
                          )}
                          {deps.map((dep) => (
                            <button
                              type="button"
                              key={dep.id}
                              className="block cursor-pointer text-left text-primary hover:underline"
                              onClick={() => itemRefs.current.get(dep.id)?.focus()}
                            >
                              Depends on · {dep.text}
                            </button>
                          ))}
                          {canReview && item.extractionReview && (
                            <ReportExtractionReview
                              locale={locale}
                              report={result}
                              item={item}
                              focusItem={(id) => itemRefs.current.get(id)?.focus()}
                              dismiss={(input) =>
                                mutate(ECHO_RPC_METHODS.orchestratorDismissExtraction, { ...input })
                              }
                              refresh={() => setRefresh((version) => version + 1)}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {(
                  [
                    ["Reported changes", result.changes],
                    ["Checks reported by the worker", result.verification],
                    ["Evidence cited by the worker", result.evidence],
                  ] as const
                ).map(
                  ([label, lines]) =>
                    lines.length > 0 && (
                      <section key={label}>
                        <h3 className="font-medium">{label}</h3>
                        <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                          {[...new Set(lines)].map((text) => (
                            <li key={text}>{text}</li>
                          ))}
                        </ul>
                      </section>
                    ),
                )}
                {checks.length > 0 && (
                  <section>
                    <h3 className="font-medium">Current Goal checks</h3>
                    {checks.map(({ check, linked }) => (
                      <button
                        type="button"
                        className="mt-1 block cursor-pointer text-left text-primary hover:underline"
                        key={check.id}
                        onClick={() => {
                          close();
                          goal(linked);
                        }}
                      >
                        {check.met && check.proofKind
                          ? check.proofKind === "attestation"
                            ? "Attested"
                            : "Verified"
                          : "Proof pending"}{" "}
                        · {check.text}
                      </button>
                    ))}
                  </section>
                )}
                {result.sourceExcerpt && (
                  <details>
                    <summary className="cursor-pointer font-medium">
                      {result.truncated ? "Final reply excerpt" : "Final reply from this run"}
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
                      {result.sourceExcerpt}
                    </p>
                  </details>
                )}
                {source && (
                  <button
                    type="button"
                    className="cursor-pointer text-primary hover:underline"
                    {...trigger((intent) => {
                      close();
                      open(source, intent);
                    })}
                  >
                    <ArrowUpRightIcon className="mr-1 inline size-3" />
                    Open worker conversation
                  </button>
                )}
              </>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Notice({
  loading,
  activity = false,
}: {
  readonly loading: boolean;
  readonly activity?: boolean;
}) {
  const Icon = activity ? ActivityIcon : UsersIcon;
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-5 py-12 text-center text-xs text-muted-foreground"
    >
      {loading ? <Spinner size="sm" /> : <Icon className="size-6 opacity-60" />}
      {loading ? "Loading…" : activity ? "No activity yet" : "No workers in this scope yet"}
    </div>
  );
}

function RemoteGuidance({
  worker,
  close,
}: {
  readonly worker: WorkerRow["worker"];
  readonly close: () => void;
}) {
  const { mutate } = useEcho();
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const send = async () => {
    if (sending || !message.trim()) return;
    setSending(true);
    setFailed(false);
    try {
      await mutate(ECHO_RPC_METHODS.orchestratorControlWorker, {
        environmentId: worker.environmentId,
        threadId: worker.threadId,
        spaceId: worker.spaceId,
        runId: worker.latestRunId,
        operation: "guidance",
        message: message.trim(),
      });
      toastManager.add({ type: "success", title: "Guidance sent" });
      close();
    } catch {
      setSending(false);
      setFailed(true);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !sending) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Send guidance</DialogTitle>
          <DialogDescription>
            {workerThreadTitle(worker.title, worker.threadId) ?? "Remote worker"}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            aria-label="Guidance"
            placeholder="What should the worker do next?"
            rows={4}
            maxLength={16_000}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            disabled={sending}
          />
          {failed && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              Could not send. Check the worker’s status before retrying.
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={sending} onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={sending || !message.trim()} onClick={() => void send()}>
            {sending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function WorkerItem({
  row,
  props,
  project,
  report,
  archive,
}: {
  readonly row: WorkerRow;
  readonly props: WorkProps;
  readonly project: string | undefined;
  readonly report: (item: WorkerResult) => void;
  readonly archive: ReturnType<typeof useThreadActions>["archiveThread"];
}) {
  const { worker, pending, related, result, title } = row;
  const notice = captureNotice(worker);
  const { state, mutate, activeHostEnvironmentId } = useEcho();
  const { open, goal } = useWorkNavigation(props);
  const trigger = useSideThreadTrigger();
  const { environmentId, threadId, latestRunId } = worker;
  const ref = { environmentId, threadId };
  const shell = useQuietThreadShell(ref);
  const env = useEnvironment(environmentId);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canAnswer = useEnvironmentScope(activeHostEnvironmentId, AuthOrchestrationOperateScope);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [guidance, setGuidance] = useState<WorkerRow["worker"] | null>(null);
  const connected = env?.connection.phase === "connected";
  const remote =
    !connected && canAnswer && worker.status !== "offline" ? (worker.remoteControls ?? []) : [];
  const command = (operation: "archive" | "stop") =>
    mutate(ECHO_RPC_METHODS.orchestratorControlWorker, {
      environmentId,
      threadId,
      spaceId: worker.spaceId,
      runId: latestRunId,
      operation,
    });
  const writable =
    connected &&
    operate &&
    worker.status !== "offline" &&
    shell &&
    !shell.archivedAt &&
    !shell.deletedAt;
  const current = writable && shell.latestRun?.runId === latestRunId;
  const canStop = current && latestRunId && shell.runtime?.activeRunId === latestRunId;
  const canArchive =
    current &&
    worker.status === "completed" &&
    !worker.hasPendingWork &&
    !result?.outstanding &&
    !result?.waiting &&
    row.status === "Finished" &&
    !pending.length &&
    !shell.hasPendingApprovals &&
    !shell.hasPendingUserInput &&
    threadRuntimeCanArchive(shell.runtime);
  const retry =
    canAnswer &&
    worker.status === "failed" &&
    (!connected || current) &&
    pending.find(
      (action) =>
        action.status === "open" &&
        action.kind === "failed" &&
        action.sourceRef === latestRunId &&
        action.options.some((option) => option.id === "retry"),
    );
  const perform = async (label: string, operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await operation();
      if (
        response &&
        typeof response === "object" &&
        "_tag" in response &&
        response._tag === "Failure"
      ) {
        throw new Error(label);
      }
    } catch {
      toastManager.add({ type: "error", title: label, description: title });
    } finally {
      setBusy(false);
    }
  };
  const started = row.status === "Working" ? worker.startedAt : null;
  const stamp = started ?? worker.updatedAt;
  const StatusIcon =
    row.status === "Finished" && !result?.outstanding && !result?.waiting
      ? CheckCircle2Icon
      : worker.status === "failed"
        ? CircleAlertIcon
        : CircleDashedIcon;
  const machine = state.environments.get(environmentId)?.name ?? env?.label ?? "Unknown machine";
  const meta = [!props.spaceId && state.spaces.get(worker.spaceId)?.name, project, machine]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="group/work rounded-lg px-2 py-2 hover:bg-accent/50 focus-within:bg-accent/50">
      <div className="flex items-start gap-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          {...trigger((intent) => open(ref, connected ? intent : "panel"))}
        >
          <StatusIcon
            aria-hidden
            className={cn(
              "mt-1 size-3.5 shrink-0 text-muted-foreground",
              worker.status === "failed" && "text-destructive",
              row.status === "Working" && "text-primary motion-safe:animate-spin",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs leading-5 font-medium" title={title}>
              {title}
            </span>
            <span className="block truncate text-2xs text-muted-foreground" title={meta}>
              {meta}
            </span>
          </span>
          <time
            className="shrink-0 text-2xs leading-5 text-muted-foreground tabular-nums"
            dateTime={stamp}
            title={(started ? "Started " : "Updated ") + new Date(stamp).toLocaleString()}
          >
            <RelativeTime timestamp={stamp} />
          </time>
        </button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={busy}
                aria-label={"Options for " + title}
              />
            }
          >
            {busy ? <Spinner size="sm" /> : <EllipsisIcon className="size-3.5" />}
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => open(ref, "panel")}>
              <PanelRightIcon />
              Open in side panel
            </MenuItem>
            {connected && (
              <MenuItem onClick={() => open(ref, "main")}>
                <ArrowUpRightIcon />
                Open in main view
              </MenuItem>
            )}
            {current && (
              <MenuItem onClick={() => open(ref, "panel")}>
                <MessageSquareIcon />
                Send guidance
              </MenuItem>
            )}
            {remote.includes("guidance") && (
              <MenuItem onClick={() => setGuidance(worker)}>
                <MessageSquareIcon />
                Send guidance
              </MenuItem>
            )}
            {result && (
              <MenuItem onClick={() => report(result)}>
                <FileTextIcon />
                View report
              </MenuItem>
            )}
            {(canStop ||
              canArchive ||
              retry ||
              remote.includes("stop") ||
              (remote.includes("archive") &&
                !pending.length &&
                !result?.outstanding &&
                !result?.waiting &&
                row.status === "Finished")) && <MenuSeparator />}
            {remote.includes("stop") && (
              <MenuItem
                onClick={() => void perform("Could not stop worker", () => command("stop"))}
              >
                <SquareIcon />
                Stop execution
              </MenuItem>
            )}
            {remote.includes("archive") &&
              !pending.length &&
              !result?.outstanding &&
              !result?.waiting &&
              row.status === "Finished" && (
                <MenuItem
                  onClick={() => void perform("Could not archive worker", () => command("archive"))}
                >
                  <ArchiveIcon />
                  Archive
                </MenuItem>
              )}
            {canStop && latestRunId && (
              <MenuItem
                onClick={() =>
                  void perform("Could not stop worker", () =>
                    interrupt({ environmentId, input: { threadId, runId: latestRunId } }),
                  )
                }
              >
                <SquareIcon />
                Stop execution
              </MenuItem>
            )}
            {retry && (
              <MenuItem
                onClick={() =>
                  void perform("Could not retry worker", () =>
                    mutate(ECHO_RPC_METHODS.actionsResolve, {
                      actionId: retry.id,
                      resolution: { optionId: "retry" },
                    }),
                  )
                }
              >
                <RotateCcwIcon />
                Retry last step
              </MenuItem>
            )}
            {canArchive && (
              <MenuItem
                onClick={() => void perform("Could not archive worker", () => archive(ref))}
              >
                <ArchiveIcon />
                Archive
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
        {guidance &&
          remote.includes("guidance") &&
          guidance.latestRunId === worker.latestRunId &&
          guidance.assignmentRevision === worker.assignmentRevision && (
            <RemoteGuidance worker={guidance} close={() => setGuidance(null)} />
          )}
      </div>
      <div className="mt-1 flex min-w-0 flex-col items-start gap-1 pl-5.5 text-2xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          {row.group !== row.status && <span>{row.status}</span>}
          {result?.runId === latestRunId && (result.outstanding || result.waiting) ? (
            <span>{reportProgress(result)}</span>
          ) : null}
          {worker.runningSubagentCount > 0 && (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
              onClick={() => open(ref, "panel")}
            >
              <BotIcon className="size-3" />
              {worker.runningSubagentCount}{" "}
              {worker.runningSubagentCount === 1 ? "subagent" : "subagents"}
            </button>
          )}
        </div>
        {notice && (
          <p className="flex items-start gap-1 leading-relaxed">
            <CircleAlertIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            {notice}
          </p>
        )}
        {related.map(({ check, goal: linked }) => (
          <button
            key={check.id}
            type="button"
            className="flex max-w-full cursor-pointer items-center gap-1 hover:text-foreground"
            onClick={() => goal(linked)}
          >
            <TargetIcon className="size-3 shrink-0" />
            <span className="truncate" title={linked.title + " · " + check.text}>
              {linked.title} · {check.text}
            </span>
          </button>
        ))}
        {pending.map((action) => (
          <button
            type="button"
            key={action.id}
            className="flex max-w-full cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
            onClick={() => props.onOpenAction(action.id)}
          >
            <InboxIcon className="size-3 shrink-0" />
            <span className="truncate">
              {action.status === "snoozed" && "Snoozed · "}
              {action.ask}
            </span>
          </button>
        ))}
        {result && (
          <button
            type="button"
            onClick={() => report(result)}
            className="line-clamp-2 max-w-full cursor-pointer text-left wrap-anywhere hover:text-foreground"
            aria-label={"View report for " + title}
          >
            <FileTextIcon className="mr-1 inline size-3" />
            {result.runId !== latestRunId && "Previous report · "}
            {result.summary || "View report"}
          </button>
        )}
      </div>
    </li>
  );
}

export function WorkersSurface(props: WorkProps) {
  const { state } = useEcho();
  const projects = useT3Projects();
  const { archiveThread } = useThreadActions();
  const [reportId, setReportId] = useState<string | null>(null);
  const rows = props.work ? workerRows(state, props.work, props.spaceId) : [];
  const report = rows.find((row) => row.result?.id === reportId)?.result;
  if (!rows.length) return <Notice loading={!props.work} />;
  return (
    <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
      <div className="space-y-3 px-1.5 py-3">
        {workGroups.map((label) => {
          const members = rows.filter((row) => row.group === label);
          if (!members.length) return null;
          return (
            <section key={label} aria-label={label}>
              <h3 className="mb-1 flex items-center justify-between px-2 text-2xs font-medium text-muted-foreground">
                {label}
                <span>{members.length}</span>
              </h3>
              <ul>
                {members.map((row) => (
                  <WorkerItem
                    key={workerKey(row.worker)}
                    row={row}
                    props={props}
                    archive={archiveThread}
                    project={
                      projects.find(
                        (item) =>
                          item.environmentId === row.worker.environmentId &&
                          item.id === row.worker.projectId,
                      )?.title
                    }
                    report={(item) => setReportId(item.id)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {report && <ReportDialog props={props} result={report} close={() => setReportId(null)} />}
    </ScrollArea>
  );
}

export function ActivitySurface(props: WorkProps) {
  const { state } = useEcho();
  const { open, goal } = useWorkNavigation(props);
  const trigger = useSideThreadTrigger();
  const [reportId, setReportId] = useState<string | null>(null);
  const [limit, setLimit] = useState(60);
  const entries = props.work ? activityEntries(state, props.work, props.spaceId) : [];
  const selected = entries.find((entry) => entry.kind === "result" && entry.result.id === reportId);
  if (!entries.length) return <Notice loading={!props.work} activity />;
  return (
    <ScrollArea scrollFade focusRing={false} viewportTabIndex={-1} className="min-h-0 flex-1">
      <ol className="mx-1.5 my-2">
        {entries.slice(0, limit).map((entry) => {
          const time = new Date(entry.at);
          if (entry.kind === "capture")
            return (
              <li
                key={entry.id}
                className="flex items-start gap-3 px-2 py-2 text-2xs text-muted-foreground"
              >
                <time
                  dateTime={entry.at}
                  title={time.toLocaleString()}
                  className="min-w-13 shrink-0 leading-5 tabular-nums"
                >
                  {time.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                </time>
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <p className="text-xs leading-5 font-medium text-foreground">{entry.event}</p>
                  <p>{entry.title}</p>
                </div>
              </li>
            );
          const handlers =
            entry.kind === "worker"
              ? trigger((intent) => open(entry.worker, intent))
              : {
                  onClick: () => {
                    if (entry.kind === "result") setReportId(entry.result.id);
                    if (entry.kind === "action") props.onOpenAction(entry.action.id);
                    if (entry.kind === "goal") goal(entry.goal);
                  },
                };
          return (
            <li key={entry.id}>
              <button
                type="button"
                className="flex w-full cursor-pointer items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                {...handlers}
              >
                <time
                  dateTime={entry.at}
                  title={time.toLocaleString()}
                  className="min-w-13 shrink-0 text-2xs leading-5 text-muted-foreground tabular-nums"
                >
                  {time.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                </time>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs leading-5 font-medium">{entry.event}</span>
                  <span className="line-clamp-2 text-2xs text-muted-foreground wrap-anywhere">
                    {entry.title}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {limit < entries.length && (
        <Button
          className="mx-3 mb-3"
          size="xs"
          variant="outline"
          onClick={() => setLimit(limit + 60)}
        >
          Show earlier activity
        </Button>
      )}
      {selected?.kind === "result" && (
        <ReportDialog props={props} result={selected.result} close={() => setReportId(null)} />
      )}
    </ScrollArea>
  );
}

export function WorkerConversationSurface(props: WorkProps & { readonly threadRef: WorkerTarget }) {
  const { threadRef, onOpenWorker } = props;
  const { environmentId, threadId } = threadRef;
  const { state } = useEcho();
  const { open } = useWorkNavigation(props);
  const env = useEnvironment(environmentId);
  const connected = env?.connection.phase === "connected";
  const linked = !connected ? threadRef.linked : undefined;
  const shell = useQuietThreadShell(connected ? threadRef : null);
  const projection = useQuietThreadProjection(connected ? threadRef : null)?.projection;
  useOpenThreadFamily(connected ? threadRef : null, !shell);
  useWorkerNavigation(connected ? threadRef : null, onOpenWorker);
  const [subagents, setSubagents] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [guidance, setGuidance] = useState<WorkerRow["worker"] | null>(null);
  const row =
    props.work &&
    workerRows(state, props.work, props.spaceId).find(
      (item) => workerKey(item.worker) === workerKey(threadRef),
    );
  const result = row?.result;
  const hasSubagents =
    connected &&
    !!(
      row?.worker.runningSubagentCount ||
      shell?.runningSubagentCount ||
      projection?.subagents.length
    );
  const title =
    row?.title ??
    workerThreadTitle(
      shell?.title ?? projection?.thread.title ?? linked?.title ?? null,
      threadId,
    ) ??
    "Worker";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-echo-worker-conversation="">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium" title={title}>
          {title}
        </h3>
        {hasSubagents && (
          <Button
            variant={subagents ? "secondary" : "ghost-muted"}
            size="icon-xs"
            aria-pressed={subagents}
            aria-label="Subagents"
            title="Subagents"
            onClick={() => setSubagents(!subagents)}
          >
            <UsersIcon className="size-3.5" />
          </Button>
        )}
        {result && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="View report"
            title="View report"
            onClick={() => setShowReport(true)}
          >
            <FileTextIcon className="size-3.5" />
          </Button>
        )}
        {(connected || linked) && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Open in main view"
            title="Open in main view"
            onClick={() => open(linked ? threadRef : { environmentId, threadId }, "main")}
          >
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
        )}
      </div>
      {connected && <HelperBrowser threadRef={threadRef} />}
      {row?.pending.map((action) => (
        <button
          key={action.id}
          type="button"
          className="flex cursor-pointer items-center gap-1.5 border-b border-border px-3 py-2 text-left text-xs text-primary hover:bg-accent/50"
          onClick={() => props.onOpenAction(action.id)}
        >
          <InboxIcon className="size-3.5 shrink-0" />
          <span className="truncate">{action.ask}</span>
        </button>
      ))}
      {linked ? (
        <LinkedThread panelRef={null} surface={linkedThreadSurface(linked)} visible />
      ) : !connected ? (
        <div
          role="status"
          className="space-y-2 px-4 py-6 text-center text-xs text-muted-foreground"
        >
          <p>
            Connect to {state.environments.get(environmentId)?.name ?? "this machine"} to open the
            worker conversation.
          </p>
          {result && (
            <Button size="xs" variant="outline" onClick={() => setShowReport(true)}>
              Read the latest report
            </Button>
          )}
          {row?.worker.remoteControls?.includes("guidance") && (
            <Button size="xs" variant="outline" onClick={() => setGuidance(row.worker)}>
              Send guidance
            </Button>
          )}
        </div>
      ) : subagents && hasSubagents ? (
        <ThreadSubagentsPanel threadRef={threadRef} />
      ) : (
        <div
          data-side-chat-pane={threadId}
          className="flex min-h-0 flex-1 flex-col overflow-hidden [&_.chat-composer-lane]:!px-3 [&_.messages-timeline-scroll]:!px-3"
        >
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={environmentId}
                threadId={threadId}
                routeKind="server"
                embedded={{
                  hostRef: threadRef,
                  openToolDiff: (target) => {
                    useDiffPanelStore.getState().selectToolCall(threadRef, target);
                    useRightPanelStore.getState().open(threadRef, "diff");
                    open({ environmentId, threadId }, "main");
                  },
                  runShellCommand: () => {
                    open({ environmentId, threadId }, "main");
                    toastManager.add({
                      type: "info",
                      title: "Run the command from this thread’s terminal",
                    });
                  },
                }}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </div>
      )}
      {showReport && result && (
        <ReportDialog props={props} result={result} close={() => setShowReport(false)} />
      )}
      {guidance &&
        row?.worker.remoteControls.includes("guidance") &&
        row.worker.latestRunId === guidance.latestRunId &&
        row.worker.assignmentRevision === guidance.assignmentRevision && (
          <RemoteGuidance worker={guidance} close={() => setGuidance(null)} />
        )}
    </div>
  );
}
