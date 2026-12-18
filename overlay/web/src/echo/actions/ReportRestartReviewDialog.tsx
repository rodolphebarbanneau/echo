import type { Action, ReportItemSelection } from "@echo/contracts";
import { useState } from "react";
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
} from "../t3";
import { ConfirmReportChange } from "./ConfirmReportChange";
import {
  formatReportItemDecisionLabel,
  itemPrerequisiteState,
  labelDecisionReports,
  prerequisiteStatusLabel,
  reportItemKey,
  selectedItems,
  type DecisionReport,
} from "./reportItems";
import {
  describeRestartItemDependencies,
  reportRestartReviewCopy,
  resolveRestartReviewSelection,
} from "./reportRestartReview";
import { useActionDecisionLocale } from "./useActionDecisionLocale";
import { useActionReportReview, type ActiveReportRestartReview } from "./useActionOrigin";

// Remember only opaque request keys so closing or completing a deep-linked
// review never reopens it on re-render or Settings overlay return.
const consumedRestartRequests = new Set<string>();

function markRestartRequestConsumed(requestKey: string) {
  consumedRestartRequests.add(requestKey);
  if (consumedRestartRequests.size > 60) {
    const oldest = consumedRestartRequests.values().next().value;
    if (oldest !== undefined) consumedRestartRequests.delete(oldest);
  }
}

export function usePendingRestartReview(
  action: Action,
  activeHostEnvironmentId: string | null,
  moved: boolean,
) {
  const active = useActionReportReview(action.id, activeHostEnvironmentId);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const open =
    !!active &&
    !moved &&
    dismissedKey !== active.requestKey &&
    !consumedRestartRequests.has(active.requestKey);
  const dismiss = () => {
    if (!active) return;
    markRestartRequestConsumed(active.requestKey);
    setDismissedKey(active.requestKey);
  };
  return { open, active: open ? active : null, dismiss };
}

export function ReportRestartReviewDialog({
  action,
  optionLabel,
  reports,
  request,
  canOperate,
  busy,
  loading,
  retry,
  close,
  onOpenAllHistory,
  onRestart,
}: {
  readonly action: Action;
  readonly optionLabel: string;
  readonly reports: readonly DecisionReport[];
  readonly request: ActiveReportRestartReview;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly retry?: (() => void) | undefined;
  readonly close: () => void;
  readonly onOpenAllHistory: () => void;
  readonly onRestart: (selection: readonly ReportItemSelection[]) => void;
}) {
  const { locale } = useActionDecisionLocale(action);
  const copy = reportRestartReviewCopy(locale);
  const resolved = resolveRestartReviewSelection(action, reports, request.review, canOperate);
  const [initialized, setInitialized] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());

  if (!loading && !retry && !initialized) {
    setInitialized(true);
    setChecked(resolved.preselected);
  }

  const locked = busy || !canOperate || loading || !!retry;
  const retained = new Set([...checked].filter((key) => resolved.restartable.has(key)));
  const count = retained.size;
  const outdated = initialized && count !== checked.size;
  const selection = selectedItems(action, reports, retained, "restart");

  const includeKey = (key: string) => {
    if (locked || !resolved.restartable.has(key)) return;
    const next = new Set(checked);
    next.add(key);
    setChecked(next);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogPopup className="max-w-lg [@media(max-height:420px)]:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="[@media(max-height:420px)]:shrink-0">
          <div className="space-y-4 text-sm wrap-anywhere">
            <div className="border-l-2 border-border pl-3">
              <p className="text-xs text-muted-foreground">{action.ask}</p>
              <p className="font-medium">{optionLabel}</p>
            </div>
            {!canOperate && (
              <p role="status" className="text-xs text-warning-foreground">
                {copy.readOnlyNotice}
              </p>
            )}
            {!loading && !retry && resolved.excludedCount > 0 && (
              <p role="status" className="text-xs text-warning-foreground">
                {copy.excludedNotice(resolved.excludedCount)}
              </p>
            )}
            {!loading &&
              !retry &&
              request.review.scope === "items" &&
              resolved.matchedCount === 0 &&
              resolved.restartable.size > 0 && (
                <p role="status" className="text-xs text-muted-foreground">
                  {copy.noneRequestedAvailable} {copy.otherStoppedHint(resolved.otherStoppedCount)}
                </p>
              )}
            {!loading &&
              !retry &&
              request.review.scope === "items" &&
              resolved.matchedCount > 0 &&
              resolved.otherStoppedCount > 0 && (
                <p role="status" className="text-xs text-muted-foreground">
                  {copy.otherStoppedHint(resolved.otherStoppedCount)}
                </p>
              )}
            {!loading && !retry && resolved.truncated && (
              <p role="status" className="text-xs text-warning-foreground">
                {copy.truncatedNotice}
              </p>
            )}
            {!locked && !outdated && (checked.size > 0 || resolved.restartable.size > 1) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span role="status">{copy.selectedCount(count)}</span>
                {resolved.restartable.size > 1 && count < resolved.restartable.size && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setChecked(new Set(resolved.restartable))}
                  >
                    {copy.selectAllStopped}
                  </Button>
                )}
                {checked.size > 0 && (
                  <Button size="xs" variant="ghost" onClick={() => setChecked(new Set())}>
                    {copy.clearSelection}
                  </Button>
                )}
              </div>
            )}
            {loading ? (
              <p role="status">{copy.loading}</p>
            ) : retry ? (
              <p role="status">
                {copy.loadError}{" "}
                <Button size="xs" variant="outline" disabled={busy} onClick={retry}>
                  {copy.retry}
                </Button>
              </p>
            ) : resolved.restartable.size === 0 ? (
              <p role="status" className="text-muted-foreground">
                {request.review.scope === "items"
                  ? copy.noneRequestedAvailable
                  : copy.noStoppedRemain}
              </p>
            ) : (
              labelDecisionReports(reports, locale).map(({ report, heading, time, items }) => (
                <fieldset key={report.id} className="min-w-0 space-y-2 border-t border-border pt-2">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground wrap-anywhere">
                    {heading} · <time dateTime={report.completedAt}>{time}</time>
                  </legend>
                  {items.map(({ item, text, label }) => {
                    const key = reportItemKey(report, item);
                    const canRestart = resolved.restartable.has(key);
                    const deps = canRestart
                      ? describeRestartItemDependencies(
                          report,
                          item,
                          retained,
                          resolved.restartable,
                        )
                      : null;
                    return (
                      <div key={key} className="space-y-1">
                        <label className="flex items-start gap-2">
                          {canRestart && (
                            <Checkbox
                              aria-label={copy.restartCheckboxLabel(label)}
                              className="mt-0.5"
                              disabled={locked || outdated}
                              checked={checked.has(key)}
                              onCheckedChange={(next) => {
                                const updated = new Set(checked);
                                if (next) updated.add(key);
                                else updated.delete(key);
                                setChecked(updated);
                              }}
                            />
                          )}
                          <span className="wrap-anywhere">
                            <span className="text-xs text-muted-foreground">
                              {canRestart ? copy.restartPrefix : ""}
                              {item.kind === "task" ? copy.taskKind : copy.blockerKind} ·{" "}
                            </span>
                            {text}
                          </span>
                        </label>
                        {deps && deps.uncheckedStoppedPrerequisites.length > 0 && (
                          <div className="space-y-1 pl-6 text-xs text-warning-foreground">
                            {deps.uncheckedStoppedPrerequisites.map((prereq) => (
                              <p key={prereq.key} className="flex flex-wrap items-center gap-2">
                                <span>{copy.blockedByStoppedNamed(prereq.text)}</span>
                                {prereq.canRestartTogether && !locked && !outdated && (
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    onClick={() => includeKey(prereq.key)}
                                  >
                                    {copy.includePrerequisite}
                                  </Button>
                                )}
                              </p>
                            ))}
                          </div>
                        )}
                        {deps &&
                          deps.hasExternalStoppedPrerequisite &&
                          deps.uncheckedStoppedPrerequisites.every((p) => p.canRestartTogether) && (
                            <p className="pl-6 text-xs text-warning-foreground">
                              {copy.blockedByExternalStopped}
                            </p>
                          )}
                        {deps && (deps.status === "waiting" || deps.hasWaiting) && (
                          <p className="pl-6 text-xs text-muted-foreground">
                            {copy.waitingPrerequisite}
                          </p>
                        )}
                        {deps && (deps.status === "review" || deps.hasReview) && (
                          <p className="pl-6 text-xs text-muted-foreground">
                            {copy.reviewPrerequisite}
                          </p>
                        )}
                        {!canRestart && (
                          <p className="text-xs text-muted-foreground">
                            {item.disposition?.kind === "blocked" &&
                            item.disposition.reference !== action.id
                              ? copy.waitingAnotherAction
                              : ((!item.disposition
                                  ? prerequisiteStatusLabel(
                                      itemPrerequisiteState(report, item),
                                      locale,
                                    )
                                  : null) ?? itemProgress(item, null, locale))}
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
                <span>{copy.outdatedAlert}</span>{" "}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={locked}
                  onClick={() => setChecked(retained)}
                >
                  {copy.clearOutdated}
                </Button>
              </div>
            ) : !loading && !retry && !selection && count > 0 ? (
              <p role="alert" className="text-xs text-warning-foreground">
                {copy.batchLimitAlert}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter className="shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            disabled={busy}
            onClick={onOpenAllHistory}
          >
            {copy.manageAllItems}
          </Button>
          <DialogClose
            render={
              <Button variant="outline" disabled={busy}>
                {copy.close}
              </Button>
            }
          />
          {!locked && !outdated && selection?.length && count > 0 ? (
            <ConfirmReportChange
              action={action}
              key={JSON.stringify(["restart", selection, optionLabel])}
              history
              restart
              reports={reports}
              checked={retained}
              optionLabel={optionLabel}
              confirm={() => onRestart(selection)}
            />
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
