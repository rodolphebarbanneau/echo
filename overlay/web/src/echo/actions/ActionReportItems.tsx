import { useReportAccess } from "./recoverySubjects";
import {
  ECHO_RPC_METHODS,
  PENDING_REPORT_PAGE_SIZE,
  allowsReportStop,
  isReportDecision,
  type Action,
  type OrchestratorWork,
  type PendingReportCursor,
  type ReportItemSelection,
  type ReportIntent,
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
import { ReportRestartReviewDialog, usePendingRestartReview } from "./ReportRestartReviewDialog";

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
  const fr = useActionDecisionLocale(action).locale === "fr";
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
  const historyButton = useRef<HTMLButtonElement>(null);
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
      {
        reportVersion: version,
        answerOnly: !implicit && selection.length === 0,
        ...(!implicit && {
          reportCommand: selection.length ? ("stop" as const) : ("answer" as const),
        }),
      },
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
      !target.options.find((item) => item.id === optionId)?.reportIntent &&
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
        buttonRef={historyButton}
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
        onReviewHere={() => historyButton.current?.click()}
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
        {fr
          ? "Vous devez avoir le droit d’agir dans cet espace de travail pour répondre."
          : "You need permission to operate this workspace to answer this Action."}
      </p>
    ) : pending && option && current ? (
      current.phase === "submitting" ? null : current.phase === "checking" ? (
        <p role="status" className="my-2 text-xs text-muted-foreground">
          {fr ? "Vérification des suivis…" : "Checking follow-ups…"}{" "}
          <Button size="xs" variant="outline" onClick={close}>
            {fr ? "Annuler" : "Cancel"}
          </Button>
        </p>
      ) : (
        <ReportItemsDialog
          key={key}
          action={pending}
          optionLabel={option.label}
          reportIntent={option.reportIntent}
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
  buttonRef,
}: {
  readonly client: ReportClient;
  readonly action: Action;
  readonly canOperate: boolean;
  readonly onChanged?: () => void;
  readonly buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  const fr = useActionDecisionLocale(action).locale === "fr";
  const moved = !canLookupReportDecision(client.state, action);
  const restartReview = usePendingRestartReview(action, client.activeHostEnvironmentId, moved);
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
  const reports = useDecisionReports(
    client,
    (open || restartReview.open) && !moved ? action : null,
    {
      includePending: other,
      pendingCursor: other ? pages.at(-1) : undefined,
      selectedPendingId: other ? selectedPendingId : undefined,
    },
  );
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
      if (operation === "restart" && restartReview.open) restartReview.dismiss();
      onChanged?.();
      setPages(null);
      setSelectedPendingId(undefined);
      toastManager.add({
        title: fr
          ? operation === "restart"
            ? count === 1
              ? "Élément remis dans la file"
              : `${count} éléments remis dans la file`
            : count === 1
              ? "Élément arrêté"
              : `${count} éléments arrêtés`
          : operation === "restart"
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
        title: fr
          ? "Impossible de modifier les éléments du rapport"
          : "Couldn't update report items",
        description: unsupported
          ? fr
            ? "Mettez à jour l’hôte pour relancer plusieurs éléments ensemble. Vous pouvez les relancer un par un."
            : "Update the workspace host to restart several items together. You can still restart one at a time."
          : fr
            ? "Vérifiez votre accès et la liste actualisée avant de réessayer."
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
        {fr
          ? "Le fil d’origine a été déplacé. Vous ne pouvez plus gérer ce rapport ici."
          : "The original thread moved. Report controls are unavailable here."}
      </p>
    );
  return (
    <>
      <Button
        ref={buttonRef}
        size="xs"
        variant="outline"
        className="my-2"
        disabled={busy}
        onClick={() => {
          restartReview.dismiss();
          reports.reload();
          setOpen(true);
        }}
      >
        <ListChecksIcon className="size-3.5" />
        {action.resolution?.stopItems?.length
          ? fr
            ? "Éléments du rapport et historique des arrêts"
            : "Report items and stop history"
          : fr
            ? "Gérer les éléments du rapport"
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
      {restartReview.open && !open && restartReview.active && (
        <ReportRestartReviewDialog
          key={JSON.stringify([submitted, canOperate, restartReview.active.requestKey])}
          action={action}
          optionLabel={option.label}
          reports={visible}
          request={restartReview.active}
          canOperate={canOperate}
          busy={busy}
          loading={reports.loading}
          retry={reports.error ? reports.retry : undefined}
          close={restartReview.dismiss}
          onOpenAllHistory={() => {
            restartReview.dismiss();
            reports.reload();
            setOpen(true);
          }}
          onRestart={(selection) => void control("restart", selection)}
        />
      )}
    </>
  );
}

function describeReportChoice(history: boolean, intent: ReportIntent | undefined, fr: boolean) {
  if (history)
    return fr
      ? "Choisissez les éléments à arrêter ou à remettre dans la file. Votre réponse enregistrée restera inchangée."
      : "Select items to stop or return to the queue. Your saved answer stays the same.";
  switch (intent) {
    case "restart":
      return fr
        ? "Cette réponse demande une reprise. Aucun élément ne sera arrêté ni relancé ici. Confirmez la reprise dans la décision d’arrêt d’origine."
        : "This reply requests a restart. Nothing will stop or restart here. Confirm the restart in the original stop decision.";
    case "answer":
      return fr
        ? "Cette option enregistre uniquement votre réponse. Les rappels restent possibles."
        : "This choice saves only your answer. Reminders are still possible.";
    case "suppress_reminders":
      return fr
        ? "Pour éviter les rappels, Echo doit aussi arrêter le suivi des éléments sélectionnés. Ils resteront à l’arrêt jusqu’à votre demande de reprise. Sélectionnez-les et vérifiez les arrêts."
        : "To prevent reminders, Echo must also stop the selected work until you restart it. Select the items, then review the stops.";
    default:
      return fr
        ? "Sélectionnez les éléments à arrêter, puis vérifiez les arrêts. Si vous enregistrez seulement votre réponse, les rappels restent possibles."
        : "Select items and choose Review stops. If you save only your answer, reminders are still possible.";
  }
}

export function ReportItemsDialog({
  action,
  optionLabel,
  reportIntent,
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
  readonly reportIntent?: ReportIntent | undefined;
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
  const { locale } = useActionDecisionLocale(action);
  const fr = locale === "fr";
  const [operation, setOperation] = useState<"stop" | "restart">("stop");
  const selection = selectedItems(action, reports, checked, operation);
  const history = action.status === "resolved";
  const allowStops = history || allowsReportStop(reportIntent);
  const wantsStop = reportIntent === "stop" || reportIntent === "suppress_reminders";
  const total = reports.reduce((sum, report) => sum + report.items.length, 0);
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
  const available = restart ? restartable : allowStops ? keysFor(canStopItem) : new Set<string>();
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
        locale,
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
          <DialogDescription>{describeReportChoice(history, reportIntent, fr)}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="[@media(max-height:420px)]:shrink-0">
          <div className="space-y-4 text-sm wrap-anywhere">
            {preview ? (
              <PendingDecisionPreviewBlock ask={action.ask} preview={preview} locale={locale} />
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
                {other
                  ? fr
                    ? "Retour aux éléments liés"
                    : "Back to linked items"
                  : fr
                    ? "Voir les autres éléments en attente dans cet espace"
                    : "Show other pending items in this Space"}
              </Button>
            )}
            {history && reports.length > 1 && (
              <p className="text-xs text-muted-foreground">
                {fr
                  ? "Arrêtez les éléments d’un seul rapport à la fois."
                  : "Stop items from one report at a time."}
                {restartable.size > 1 &&
                  (fr
                    ? " Vous pouvez relancer ensemble les éléments de plusieurs rapports."
                    : " You can restart items from multiple reports together.")}
              </p>
            )}
            {history && (checked.size > 0 || restartable.size > 1) && !locked && !outdated && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span role="status">
                  {fr
                    ? `${count} à ${restart ? "relancer" : "arrêter"}`
                    : `${count} selected to ${restart ? "restart" : "stop"}`}
                </span>
                {restartable.size > 1 && (!checked.size || restart) && count < restartable.size && (
                  <Button size="xs" variant="ghost" onClick={() => check(restartable, "restart")}>
                    {fr ? "Sélectionner tous les éléments arrêtés" : "Select all stopped items"}
                  </Button>
                )}
                {checked.size > 0 && (
                  <Button size="xs" variant="ghost" onClick={() => check(new Set())}>
                    {fr ? "Tout désélectionner" : "Clear selection"}
                  </Button>
                )}
              </div>
            )}
            {paging?.olderHost && (
              <p role="status" className="text-xs text-muted-foreground">
                {fr
                  ? `Cet hôte affiche jusqu’à ${PENDING_REPORT_PAGE_SIZE} rapports. Mettez-le à jour pour consulter les plus anciens.`
                  : `This host shows up to ${PENDING_REPORT_PAGE_SIZE} reports. Update the host to browse older work.`}
              </p>
            )}
            {!history && !loading && !retry && available.size > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <span role="status" className="text-muted-foreground">
                  {fr
                    ? `${count} sur ${available.size} à arrêter`
                    : `${count} of ${available.size} selected to stop`}
                </span>
                {available.size > 1 && !outdated && (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={locked}
                    onClick={() => check(count === available.size ? new Set() : available)}
                  >
                    {count === available.size
                      ? fr
                        ? "Tout désélectionner"
                        : "Clear selection"
                      : fr
                        ? "Tout sélectionner"
                        : "Select all"}
                  </Button>
                )}
              </div>
            )}
            {!allowStops && !loading && !retry && total > 0 && (
              <p role="status" className="text-xs text-muted-foreground">
                {fr ? `Suivis laissés en attente · ${total}` : `Follow-ups left pending · ${total}`}
              </p>
            )}
            {loading ? (
              <p role="status">{fr ? "Chargement des éléments…" : "Loading report items…"}</p>
            ) : retry ? (
              <p role="status">
                {fr ? "Impossible de vérifier tous les suivis." : "Couldn't verify all follow-ups."}{" "}
                {allowUnchecked &&
                  (fr
                    ? "Vous pouvez enregistrer votre réponse sans arrêter de tâche. "
                    : "You can still save your answer without stopping any work. ")}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={saving || (!history && disabled)}
                  onClick={retry}
                >
                  {fr ? "Réessayer" : "Retry"}
                </Button>
              </p>
            ) : reports.length === 0 ? (
              <p role="status" className="text-muted-foreground">
                {paging?.next
                  ? fr
                    ? "Aucun élément disponible sur cette page. Consultez les rapports précédents."
                    : "No items on this page are available. Check older reports."
                  : paging?.previous
                    ? fr
                      ? "Aucun élément plus ancien en attente."
                      : "No older items are still pending."
                    : other
                      ? fr
                        ? "Aucun autre élément en attente."
                        : "No other pending items."
                      : fr
                        ? "Aucun élément lié à cette décision."
                        : "No items are linked to this decision."}
              </p>
            ) : (
              labelDecisionReports(reports, locale).map(({ report, heading, time, items }) => (
                <fieldset key={report.id} className="min-w-0 space-y-2 border-t border-border pt-2">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground wrap-anywhere">
                    {report.id === displacedId &&
                      (fr ? "Sélection sur une autre page · " : "Selected on another page · ")}
                    {heading} · <time dateTime={report.completedAt}>{time}</time>
                  </legend>
                  {items.map(({ item, text, label }) => {
                    const key = reportItemKey(report, item);
                    const canRestart = restartable.has(key);
                    const canStop = allowStops && canStopItem(action, item);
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
                              aria-label={
                                canRestart ? `${fr ? "Relancer" : "Restart"} ${label}` : label
                              }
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
                              {canRestart
                                ? fr
                                  ? "Relancer · "
                                  : "Restart · "
                                : history && canStop
                                  ? fr
                                    ? "Arrêter · "
                                    : "Stop · "
                                  : ""}
                              {item.kind === "task"
                                ? fr
                                  ? "Tâche"
                                  : "Task"
                                : fr
                                  ? "Blocage"
                                  : "Blocker"}{" "}
                              ·{" "}
                            </span>
                            {text}
                          </span>
                        </label>
                        {history && !canStop && !canRestart ? (
                          <p className="text-xs text-muted-foreground">
                            {item.disposition?.kind === "blocked" &&
                            item.disposition.reference !== action.id
                              ? fr
                                ? "En attente d’une autre décision"
                                : "Waiting on another Action"
                              : ((!item.disposition
                                  ? prerequisiteStatusLabel(
                                      itemPrerequisiteState(report, item),
                                      locale,
                                    )
                                  : null) ?? itemProgress(item, null, locale))}
                          </p>
                        ) : history &&
                          canStop &&
                          !canRestart &&
                          (!item.disposition || item.disposition.kind === "deferred") &&
                          prerequisiteStatusLabel(itemPrerequisiteState(report, item), locale) ? (
                          <p
                            className={
                              itemPrerequisiteState(report, item).status === "stopped"
                                ? "text-xs text-warning-foreground"
                                : "text-xs text-muted-foreground"
                            }
                          >
                            {prerequisiteStatusLabel(itemPrerequisiteState(report, item), locale)}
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
                              {formatReportItemDecisionLabel(
                                action,
                                decision,
                                hasPriorStop,
                                locale,
                              )}{" "}
                              · {decision.label} · <RelativeTime timestamp={decision.at} />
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
                {fr
                  ? "La sélection a changé. Vérifiez la liste actuelle avant d’enregistrer."
                  : "Some selected items changed. Review the current list before saving."}{" "}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={locked}
                  onClick={() => check(retained, operation, displacedId)}
                >
                  {fr ? "Retirer les sélections périmées" : "Clear outdated checks"}
                </Button>
              </div>
            ) : !loading && !retry && !selection ? (
              <p role="alert" className="text-xs text-warning-foreground">
                {restart
                  ? fr
                    ? "Sélectionnez au maximum 256 rapports de 256 éléments chacun."
                    : "Select up to 256 reports with 256 items each."
                  : history
                    ? fr
                      ? "Sélectionnez au maximum 256 éléments d’un même rapport."
                      : "Select up to 256 items from one report at a time."
                    : fr
                      ? "Sélectionnez au maximum 80 rapports de 256 éléments chacun. Gérez les autres dans l’historique des Actions."
                      : "Choose up to 80 reports with 256 items each. You can manage the rest in Actions → By you."}
              </p>
            ) : (
              afterFailure &&
              !loading &&
              !retry && (
                <p role="status" className="text-xs text-muted-foreground">
                  {fr
                    ? "Suivis actualisés. Vérifiez votre sélection avant d’enregistrer."
                    : "Follow-ups refreshed. Review your selection before saving."}
                </p>
              )
            )}
          </div>
        </DialogPanel>
        <DialogFooter className="shrink-0">
          {paging && (paging.previous || paging.next) && (
            <nav
              aria-label={fr ? "Rapports en attente" : "Pending reports"}
              className="mr-auto flex flex-wrap items-center gap-2"
            >
              <Button
                size="xs"
                variant="outline"
                disabled={!paging.previous || disabled || checked.size > 0}
                onClick={paging.previous ?? undefined}
              >
                {fr ? "Plus récents" : "Newer"}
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
                {fr ? "Plus anciens" : "Older reports"}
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
          {allowStops && !locked && selection?.length && checked.size ? (
            <ConfirmReportChange
              action={action}
              key={JSON.stringify([operation, selection, optionLabel])}
              history={history}
              restart={restart}
              reports={reports}
              checked={checked}
              optionLabel={optionLabel}
              reportIntent={reportIntent}
              confirm={() => (restart ? onRestart?.(selection) : onSubmit(selection))}
            />
          ) : null}
          {!history && (
            <Button disabled={!!locked && !allowUnchecked} onClick={() => onSubmit([])}>
              {wantsStop
                ? fr
                  ? "Répondre et garder les rappels"
                  : "Answer only · Keep reminders"
                : !allowStops
                  ? fr
                    ? "Enregistrer la réponse seule"
                    : "Save answer only"
                  : fr
                    ? "Continuer sans arrêter de tâche"
                    : "Continue without stopping"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
