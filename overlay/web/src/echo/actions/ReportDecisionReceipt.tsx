import type { Action, ActionId, ActionLocale } from "@echo/contracts";
import type { ReactNode } from "react";
import { useDecisionReports, type ReportClient } from "./useDecisionReports";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { useOpenAction } from "./useActionOrigin";
import { Button, RelativeTime } from "../t3";
import {
  buildSavedDecisionReceipt,
  canStopItem,
  canLookupReportDecision,
  decisionReports,
  type PendingDecisionPreview,
} from "./reportItems";

export function OrdinaryReviewImpact({
  action,
  panel,
}: {
  readonly action: Action;
  readonly panel?: boolean;
}) {
  const fr = useActionDecisionLocale(action).locale === "fr";
  return (
    <section
      aria-label={fr ? "Ce qui va se passer" : "What happens next"}
      className="my-3 space-y-1 border-l-2 border-input pl-3 text-xs text-muted-foreground"
    >
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">{fr ? "Travail" : "Work"}</strong> ·{" "}
        {fr
          ? "Votre décision sera transmise au coordinateur. Aucune opération automatique n’est prévue."
          : "Queue your decision for the coordinator. No automated operation is attached."}
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">{fr ? "Suivis" : "Follow-ups"}</strong> ·{" "}
        {fr
          ? action.options.length > 0
            ? "Choisissez une option pour examiner les suivis liés. Seuls les arrêts explicitement confirmés seront appliqués."
            : "Une réponse écrite laisse les suivis en attente. Les rappels restent possibles."
          : panel
            ? action.options.length > 0
              ? "Choose an option to review linked work. Only items you explicitly confirm can be stopped."
              : "Open this Action to reply. Linked follow-ups stay eligible."
            : action.options.length > 0
              ? "You can keep linked work eligible or stop selected items until you restart them. A written reply leaves work eligible."
              : "A written reply leaves follow-ups eligible. Running workers and Goal checks stay unchanged."}
      </p>
    </section>
  );
}

export function WrittenReplyPreview({ action }: { readonly action: Action }) {
  const fr = useActionDecisionLocale(action).locale === "fr";
  return (
    <div
      aria-label={fr ? "Aperçu de la décision" : "Decision preview"}
      className="mx-4 mb-2 space-y-0.5 border-l-2 border-border pl-2.5 text-xs text-muted-foreground"
    >
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">{fr ? "Décision" : "Decision"}</strong> ·{" "}
        {fr ? "Réponse écrite" : "Written reply"}
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">{fr ? "Travail" : "Work"}</strong> ·{" "}
        {fr
          ? "Votre réponse sera transmise au coordinateur. Aucune opération automatique n’est prévue."
          : "Queue this reply for the coordinator. No automated operation is attached."}
      </p>
      <p className="wrap-anywhere">
        <strong className="font-medium text-foreground">{fr ? "Suivis" : "Follow-ups"}</strong> ·{" "}
        {fr
          ? "Aucun suivi arrêté. Les rappels restent possibles."
          : action.options.length > 0
            ? "No follow-ups stopped. Choose an option to review linked follow-ups."
            : "No follow-ups stopped. Linked follow-ups stay eligible."}
      </p>
    </div>
  );
}

export function PendingDecisionPreviewBlock({
  ask,
  preview,
  locale,
}: {
  readonly ask: string;
  readonly preview: PendingDecisionPreview;
  readonly locale: ActionLocale;
}) {
  const fr = locale === "fr";
  return (
    <div
      role="region"
      aria-label={fr ? "Aperçu de la décision" : "Decision preview"}
      className="space-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs"
    >
      <p className="text-muted-foreground wrap-anywhere">{ask}</p>
      <div className="space-y-1 border-l-2 border-border pl-2.5 text-muted-foreground">
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">{fr ? "Décision" : "Decision"}</strong> ·{" "}
          <span className="font-medium text-foreground">{preview.decision}</span>
        </p>
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">{fr ? "Travail" : "Work"}</strong> ·{" "}
          {preview.work}
        </p>
        <p aria-live="polite" aria-atomic="true" className="wrap-anywhere">
          <strong className="font-medium text-foreground">{fr ? "Suivis" : "Follow-ups"}</strong> ·{" "}
          {preview.followUps}
        </p>
        {preview.more && (
          <details>
            <summary className="cursor-pointer font-medium text-foreground">
              {fr
                ? `Voir les ${preview.more.length} autres suivis`
                : `Review ${preview.more.length} more follow-ups`}
            </summary>
            <ul className="mt-1 space-y-0.5">
              {preview.more.map(({ key, label, stop }) => (
                <li key={key} className="wrap-anywhere">
                  <strong className="font-medium text-foreground">
                    {stop
                      ? fr
                        ? "Arrêter"
                        : "Stop"
                      : fr
                        ? "Laisser en attente"
                        : "Leave eligible"}
                  </strong>{" "}
                  · {label}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

function ReviewPrerequisite({
  action,
  target,
  fr,
  onReviewHere,
}: {
  readonly action: Action;
  readonly target: { readonly actionId: ActionId; readonly text: string };
  readonly fr: boolean;
  readonly onReviewHere?: (() => void) | undefined;
}) {
  const openAction = useOpenAction();
  const here = target.actionId === action.id;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span>{target.text}</span>
      <Button
        size="xs"
        variant="outline"
        onClick={
          here ? onReviewHere : () => openAction(target.actionId, { spaceId: action.spaceId })
        }
      >
        {fr ? "Examiner le prérequis" : "Review prerequisite"}
      </Button>
    </div>
  );
}

export function HostReportDecisionReceipt({
  client,
  action,
  version = 0,
  controls,
  onReviewHere,
}: {
  readonly client: ReportClient;
  readonly action: Action;
  readonly version?: number;
  readonly controls?: ReactNode;
  readonly onReviewHere?: () => void;
}) {
  const { locale } = useActionDecisionLocale(action);
  const fr = locale === "fr";
  const { state } = client;
  const needsLookup = canLookupReportDecision(state, action);
  const { results, loading, error, connected, reload } = useDecisionReports(
    client,
    needsLookup ? action : null,
    { revision: version },
  );
  const lookup = !needsLookup ? "not_needed" : loading ? "loading" : error ? "error" : "ready";
  const visibleReports = lookup === "ready" ? decisionReports(state, action, results) : [];
  const pendingCount = visibleReports.reduce(
    (count, report) => count + report.items.filter((item) => canStopItem(action, item)).length,
    0,
  );
  const receipt = buildSavedDecisionReceipt({
    action,
    reports: visibleReports,
    locale,
    lookup,
  });
  if (!receipt) return null;
  const prerequisites = (targets: (typeof receipt.stoppedItems)[number]["prerequisites"]) =>
    targets.map((target) =>
      controls && (target.actionId !== action.id || onReviewHere) ? (
        <ReviewPrerequisite
          key={target.itemId}
          action={action}
          target={target}
          fr={fr}
          onReviewHere={onReviewHere}
        />
      ) : (
        <span key={target.itemId}> · {target.text}</span>
      ),
    );
  const retry = connected ? reload : client.retryConnection;

  return (
    <section
      aria-label={fr ? "Reçu de la décision" : "Decision receipt"}
      data-decision-receipt=""
      className="space-y-2 rounded-lg border border-border/70 bg-muted/50 px-3 py-2.5 text-xs"
    >
      <p className="font-medium text-foreground wrap-anywhere">{receipt.summaryHeadline}</p>
      <div className="space-y-1 text-muted-foreground">
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">{fr ? "Travail" : "Work"}</strong> ·{" "}
          {receipt.workStatus}
        </p>
        <p className="wrap-anywhere">
          <strong className="font-medium text-foreground">{fr ? "Suivis" : "Follow-ups"}</strong> ·{" "}
          {receipt.followUpsSummary}
          {pendingCount > 0 && (
            <span className="block">
              {fr
                ? `Suivis encore en attente · ${pendingCount}`
                : `Follow-ups still pending · ${pendingCount}`}
            </span>
          )}
        </p>
      </div>
      {controls}
      {receipt.stoppedItems.length > 0 && (
        <ul
          aria-label={fr ? "Suivis arrêtés" : "Stopped follow-ups"}
          className="space-y-1.5 border-t border-border/60 pt-2"
        >
          {receipt.stoppedItems.map((item) => (
            <li key={item.key} className="space-y-0.5 wrap-anywhere">
              <p className="text-foreground">
                <span className="text-muted-foreground">
                  {item.kind === "task" ? (fr ? "Tâche" : "Task") : fr ? "Blocage" : "Blocker"}{" "}
                  ·{" "}
                </span>
                {item.text}
                <span className="text-muted-foreground"> · {item.reportTitle}</span>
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
                {item.currentStatus ? (
                  <span
                    className={item.blocked ? "font-medium text-warning-foreground" : undefined}
                  >
                    {fr ? "État actuel · " : "Current status: "}
                    {item.currentStatus}
                    {item.blocked &&
                      (fr ? " · En attente, exécution impossible" : " · Pending, cannot run")}
                  </span>
                ) : null}
              </div>
              {prerequisites(item.prerequisites)}
            </li>
          ))}
        </ul>
      )}
      {receipt.unstoppedLinkedItems.length > 0 && (
        <div className="space-y-1 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
          <p className="font-medium text-foreground">
            {fr ? "Autres suivis liés" : "Other linked follow-ups"}
          </p>
          <ul
            aria-label={fr ? "Autres suivis liés" : "Other linked follow-ups"}
            className="space-y-0.5"
          >
            {receipt.unstoppedLinkedItems.map((item) => (
              <li key={item.key} className="wrap-anywhere">
                {item.kind === "task" ? (fr ? "Tâche" : "Task") : fr ? "Blocage" : "Blocker"} ·{" "}
                <span className="text-foreground">{item.text}</span> · {item.reportTitle} ·{" "}
                {item.status}
                {prerequisites(item.prerequisites)}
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
          <span className="wrap-anywhere">
            {connected
              ? receipt.statusNotice
              : fr
                ? "Reconnectez-vous pour vérifier l’état actuel des suivis."
                : "Reconnect to check the current status of follow-ups."}
          </span>
          {receipt.lookupState === "error" && retry && (
            <Button size="xs" variant="outline" onClick={() => void retry()}>
              {connected ? (fr ? "Réessayer" : "Retry") : fr ? "Se reconnecter" : "Reconnect"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
