import {
  ECHO_RPC_METHODS,
  isCorrectionReviewSummary,
  isWorkerRecovery,
  pinnedResolutionLocale,
  workerRecoveryCopy,
  workerRecoveryCountTitle,
  type Action,
  type ActionLocale,
  type RecoveryPage,
} from "@echo/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { threadRouteState } from "../sidebar/threadRouteState";
import { Button, toastManager } from "../t3";
import { CorrectionControls, RecoveryItem, selectedCorrections } from "./RecoveryCorrections";
import { recoveryDecisionCopy } from "./actionLocale";
import type { ReportCommit } from "./reportItems";
import { useRecoveryAccess, useRecoveryLanguage } from "./recoverySubjects";
import { useActionDecisionLocale, usePublishRecoveryPageLocale } from "./useActionDecisionLocale";

type Client = Pick<
  EchoContextValue,
  "rpc" | "mutate" | "activeHostEnvironmentId" | "status" | "state"
> &
  Partial<Pick<EchoContextValue, "refreshSnapshot">>;
type Page = RecoveryPage;
type View = {
  identity: string;
  source: Action;
  access: number;
  page: Page | null;
  change?: { en: string; fr: string } | undefined;
};

function changedScope(before: Page, after: Page) {
  const prior = new Map(before.reports.map((report) => [report.key, report]));
  const added = after.reports.filter((report) => !prior.has(report.key));
  const edited = after.reports.find((report) => {
    const old = prior.get(report.key);
    return (
      old &&
      (old.title !== report.title ||
        old.summary !== report.summary ||
        JSON.stringify(old.items) !== JSON.stringify(report.items))
    );
  });
  const difference = after.reportCount - before.reportCount;
  const editedText = edited && {
    en: `The work in “${edited.title}” changed.`,
    fr: `Le contenu de « ${edited.title} » a changé.`,
  };
  if (!before.next && !before.unavailable && !after.next && !after.unavailable) {
    const removed = added.length - difference;
    const parts: { en: string; fr: string }[] = [];
    // Only name current, permitted origins. Former titles may have lost access.
    if (removed)
      parts.push({
        en: `${count(removed, "report")} removed.`,
        fr: `${count(removed, "rapport")} retiré${removed === 1 ? "" : "s"}.`,
      });
    if (added.length) {
      const titles = (fr: boolean) =>
        added
          .slice(0, 2)
          .map((item) => (fr ? `« ${item.title} »` : `“${item.title}”`))
          .join(", ") + (added.length > 2 ? ", …" : "");
      parts.push({
        en: `${count(added.length, "report")} added (${titles(false)}).`,
        fr: `${count(added.length, "rapport")} ajouté${added.length === 1 ? "" : "s"} (${titles(true)}).`,
      });
    }
    if (editedText) parts.push(editedText);
    if (parts.length)
      return {
        en: parts.map((part) => part.en).join(" "),
        fr: parts.map((part) => part.fr).join(" "),
      };
  }
  if (editedText) return editedText;
  return difference
    ? {
        en: `The number of reports changed from ${before.reportCount} to ${after.reportCount}.`,
        fr: `Le nombre de rapports est passé de ${before.reportCount} à ${after.reportCount}.`,
      }
    : { en: "The work in this review changed.", fr: "Les tâches à réexaminer ont changé." };
}

function count(n: number, label: string) {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

function listedItems(items: readonly string[]) {
  const repeats = new Map<string, number>();
  return items.map((text) => {
    const occurrence = (repeats.get(text) ?? 0) + 1;
    repeats.set(text, occurrence);
    return { text, key: JSON.stringify([text, occurrence]) };
  });
}

function WorkList({
  page,
  action,
  locale,
  change,
  next,
  corrections,
}: {
  page: Page;
  action: Action;
  locale: ActionLocale;
  change?: string | undefined;
  next: () => void;
  corrections: React.ComponentProps<typeof CorrectionControls>;
}) {
  const copy = recoveryDecisionCopy(locale);
  const saved = page.status === "resolved";
  const snoozed = page.status === "snoozed";
  const optionId = action.resolution?.optionId;
  const retry = optionId === "retry";
  const hasKnownOutcome = optionId === "retry" || optionId === "dismiss";
  const receipt = retry ? copy.returnedReceipt : copy.closedReceipt;
  const fr = locale === "fr";
  const omitted =
    page.itemCount - page.reports.reduce((sum, report) => sum + report.items.length, 0);
  if (!page.reportCount)
    return saved ? (
      <div role="status" className="my-4 space-y-1 text-sm text-muted-foreground">
        {hasKnownOutcome && <p className="font-medium text-foreground">{receipt}</p>}
        <p>{copy.olderNoList}</p>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        {copy.noPendingWork}
      </p>
    );
  return (
    <section aria-label={copy.sectionLabel} className="my-4 grid min-w-0 gap-2 text-sm">
      {change && !saved && (
        <p role="alert" className="text-warning-foreground">
          {change} {copy.reviewListAgain}
        </p>
      )}
      <div className="font-medium" role="status">
        {saved && receipt + " · "}
        {count(page.reportCount, copy.reportSingular)} · {count(page.itemCount, copy.itemSingular)}
      </div>
      {!saved && (
        <div className="space-y-1 text-xs text-muted-foreground">
          {page.itemCount > 0 && (
            <p className="font-medium text-foreground">
              {workerRecoveryCountTitle(page.itemCount, page.reportCount, locale)}
            </p>
          )}
          <p>
            {isCorrectionReviewSummary(action.summary)
              ? workerRecoveryCopy(page.reportCount, locale, page.itemCount, true).summary
              : copy.openContext}
          </p>
          {snoozed && <p>{copy.snoozedNote}</p>}
        </div>
      )}
      {saved && (
        <p className="text-xs text-muted-foreground">
          {retry ? copy.savedRetryNote : copy.savedCloseNote}
          {page.unavailableAtDecision
            ? ` ${copy.unavailableCount(page.unavailableAtDecision)} ${copy.unavailableAtDecisionSuffix}`
            : ""}
        </p>
      )}
      {page.reports.map((report) => (
        <div key={report.key} className="min-w-0 wrap-anywhere">
          {report.threadId && action.spaceId ? (
            <Link
              to="/$environmentId/$threadId"
              state={threadRouteState(action.spaceId)}
              params={{ environmentId: report.environmentId, threadId: report.threadId }}
              className="font-medium underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current"
            >
              {report.title}
            </Link>
          ) : (
            <span className="font-medium">{report.title}</span>
          )}
          {report.items.length ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {listedItems(report.items).map(({ key, text }, index) => (
                <li key={key} className="py-1">
                  {report.previews?.[index] ? (
                    <RecoveryItem
                      {...corrections}
                      report={report}
                      item={report.previews[index]}
                      text={text}
                    />
                  ) : (
                    text
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{report.summary}</p>
          )}
        </div>
      ))}
      {page.unavailable > 0 && (
        <p className="text-xs text-muted-foreground">
          {copy.unavailableCount(page.unavailable)} {copy.unavailableNowSuffix}{" "}
          {saved ? copy.unavailableSavedDetail : copy.unavailableOpenDetail}
        </p>
      )}
      {omitted > 0 && (
        <p className="text-xs text-muted-foreground">
          {fr
            ? `${omitted} élément${omitted === 1 ? "" : "s"} non affiché${omitted === 1 ? "" : "s"}`
            : `${omitted} more item${omitted === 1 ? "" : "s"} not shown`}
        </p>
      )}
      {page.next !== null && (
        <Button variant="outline" size="sm" onClick={next}>
          {copy.showMoreReports(page.reports.length, page.reportCount - page.unavailable)}
        </Button>
      )}
      <CorrectionControls {...corrections} />
      {page.status === "open" && <p className="text-xs text-muted-foreground">{copy.snoozeHint}</p>}
    </section>
  );
}

export function useRecoveryDecision(
  client: Client,
  action: Action | null,
  canOperate: boolean,
  submit: (target: Action, payload: { optionId: string }, commit: ReportCommit) => Promise<boolean>,
) {
  const active = !!action && isWorkerRecovery(action);
  const { activeHostEnvironmentId, rpc, status, state, refreshSnapshot } = client;
  const connected = status === "connected" && !!activeHostEnvironmentId;
  const identity = JSON.stringify([
    activeHostEnvironmentId,
    action?.spaceId,
    action?.id,
    action?.createdAt,
    canOperate,
  ]);
  const [view, setView] = useState<View>();
  const [request, setRequest] = useState({ offset: 0, serial: 0 });
  const [submitting, setSubmitting] = useState(false);
  const [selection, setSelection] = useState<{ scope: string; selected: ReadonlySet<string> }>();
  const pending = useRef(false);
  // Hide old details synchronously when authorization or ownership changes.
  const access = useRecoveryAccess(state, active);
  const origin = active && connected ? action : null;
  const latest = useRef<View | undefined>(undefined);
  const refreshing = useRef<string | null>(null);
  const current = view?.identity === identity ? view : undefined;
  const reload = (offset = 0) => {
    setLoading(true);
    setRequest((old) => ({ offset, serial: old.serial + 1 }));
  };
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!origin) {
      if (!active) latest.current = undefined;
      return;
    }
    const last = latest.current?.identity === identity ? latest.current : undefined;
    const before = last?.page;
    const offset =
      last?.source === origin && last.access === access && before?.next === request.offset
        ? request.offset
        : 0;
    let disposed = false;
    function save(result: View) {
      if (disposed) return;
      if (result.page) latest.current = result;
      setView(result);
      setLoading(false);
    }
    const source = origin;
    async function read() {
      const fetchPage = (start: number) =>
        rpc<Page>(ECHO_RPC_METHODS.actionsRecovery, { actionId: source.id, offset: start });
      const matches = (a: Page, b: Page) =>
        a.version === b.version && a.visibility === b.visibility && a.status === b.status;
      let page = await fetchPage(offset);
      if (disposed) return;
      if (offset && before) {
        if (!matches(page, before)) page = await fetchPage(0);
        else page = { ...page, reports: [...before.reports, ...page.reports] };
      }
      // Re-read the pages the reviewer had expanded. A replacement on the
      // last page must be as apparent as a change on the first one.
      while (!disposed && before && page.next !== null && page.next < before.reports.length) {
        const more = await fetchPage(page.next);
        if (disposed) return;
        if (!matches(page, more) || (more.next !== null && more.next <= page.next)) {
          page = await fetchPage(0);
          break;
        }
        page = { ...more, reports: [...page.reports, ...more.reports] };
      }
      if (disposed) return;
      const change =
        before && page.version !== before.version
          ? changedScope(before, page)
          : last?.access === access
            ? last.change
            : undefined;
      save({ identity, source, page, change, access });
      const mismatch = page.status !== source.status ? identity + page.status : null;
      if (mismatch && refreshing.current !== mismatch) {
        refreshing.current = mismatch;
        void refreshSnapshot?.().catch(() => undefined);
      } else if (!mismatch) refreshing.current = null;
    }
    void read().catch(() => save({ identity, source: origin, page: null, access }));
    return () => {
      disposed = true;
    };
  }, [origin, identity, request, rpc, refreshSnapshot, active, access]);

  const page =
    connected && current?.source === origin && current.access === access ? current.page : undefined;
  usePublishRecoveryPageLocale(active ? action : null, page);
  const appLanguage = useRecoveryLanguage();
  const { locale: decisionLocale, confirmedConversationLocale } = useActionDecisionLocale(
    active ? action : null,
    {
      recoveryPage: page,
      state,
    },
  );
  // For older closed recoveries with neither a pinned locale nor a confirmed conversation locale
  // (e.g. legacy records without a saved report list), keep stored Action text verbatim while
  // rendering explanatory UI notices in the current app language.
  const closedAction =
    active &&
    (action.status === "resolved" || action.status === "dismissed" || action.status === "expired");
  const detailLocale: ActionLocale =
    closedAction && !pinnedResolutionLocale(action) && confirmedConversationLocale === null
      ? appLanguage
      : decisionLocale;
  const copy = recoveryDecisionCopy(detailLocale);
  const fr = detailLocale === "fr";
  const scope = JSON.stringify([identity, access, page?.visibility, page?.version, page?.status]);
  const selected = selection?.scope === scope ? selection.selected : new Set<string>();
  const correcting = selected.size > 0;
  const busy = loading || submitting || !canOperate;
  const disabled =
    active &&
    (busy ||
      correcting ||
      action.status !== "open" ||
      page?.status !== "open" ||
      !page.reportCount);
  async function confirmCorrections() {
    if (
      !active ||
      busy ||
      pending.current ||
      !origin?.spaceId ||
      origin.status !== "open" ||
      page?.status !== "open" ||
      !correcting
    )
      return;
    const items = selectedCorrections(page, selected, fr);
    pending.current = true;
    setSubmitting(true);
    try {
      if (items.length !== selected.size) throw new Error("Selection changed.");
      const { corrected } = await client.mutate<{ corrected: number }>(
        ECHO_RPC_METHODS.orchestratorDismissExtractions,
        {
          spaceId: origin.spaceId,
          actionId: origin.id,
          recoveryVersion: page.version,
          confirmed: true,
          items,
        },
      );
      toastManager.add({
        type: "success",
        title: fr
          ? corrected === 1
            ? "1 erreur d’extraction corrigée"
            : `${corrected} erreurs d’extraction corrigées`
          : corrected === 1
            ? "1 extraction corrected"
            : `${corrected} extractions corrected`,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: fr ? "Corrections non confirmées" : "Corrections unconfirmed",
        description: fr
          ? "Vérifiez les sources, les dépendances et les droits d’accès dans la liste actualisée."
          : "Check the sources, dependencies and access in the refreshed list.",
      });
    } finally {
      setSelection(undefined);
      setSubmitting(false);
      pending.current = false;
      reload();
      void refreshSnapshot?.().catch(() => undefined);
    }
  }
  async function choose(target: Action, optionId: string) {
    if (!active || disabled || pending.current || !page || target.id !== origin?.id) return;
    pending.current = true;
    setSubmitting(true);
    try {
      const saved = await submit(
        target,
        { optionId },
        { recoveryVersion: page.version, reportVersion: undefined, answerOnly: false },
      );
      if (!saved) {
        reload();
        void client.refreshSnapshot?.().catch(() => undefined);
      }
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }
  const controls = !active ? null : !connected ? (
    <p role="status">{copy.reconnectPrompt}</p>
  ) : page === null ? (
    <div role="alert">
      {copy.loadError}{" "}
      <Button variant="outline" size="xs" onClick={() => reload()}>
        {copy.tryAgain}
      </Button>
    </div>
  ) : !page ? (
    <p role="status">{copy.checking}</p>
  ) : page.status !== action.status ? (
    <p role="status">
      {copy.statusChanged(page.status)}{" "}
      <Button
        variant="outline"
        size="xs"
        onClick={() => {
          refreshing.current = null;
          reload();
        }}
      >
        {copy.refresh}
      </Button>
    </p>
  ) : page.status !== "resolved" && page.status !== "open" && page.status !== "snoozed" ? null : (
    <>
      {!canOperate && page.status === "open" && <p role="status">{copy.operatorOnly}</p>}
      <WorkList
        page={page}
        action={action}
        corrections={{
          fr,
          selected,
          busy,
          select: (next) => setSelection({ scope, selected: next }),
          confirm: () => void confirmCorrections(),
        }}
        locale={detailLocale}
        change={current?.change?.[detailLocale]}
        next={() => {
          if (!loading && page.next !== null) reload(page.next);
        }}
      />
    </>
  );
  return { active, disabled, controls, choose };
}
