import {
  ECHO_RPC_METHODS,
  isWorkerRecovery,
  type Action,
  type RecoveryPage,
} from "@echo/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { threadRouteState } from "../sidebar/threadRouteState";
import { Button } from "../t3";
import type { ReportCommit } from "./reportItems";
import { useRecoveryAccess } from "./recoverySubjects";
import { useActionDecisionLocale, usePublishRecoveryPageLocale } from "./useActionDecisionLocale";

type Client = Pick<EchoContextValue, "rpc" | "activeHostEnvironmentId" | "status" | "state"> &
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
  fr,
  change,
  next,
}: {
  page: Page;
  action: Action;
  fr: boolean;
  change?: string | undefined;
  next: () => void;
}) {
  const saved = page.status === "resolved";
  const retry = action.resolution?.optionId === "retry";
  const unavailable = (n: number) =>
    fr
      ? `${count(n, "rapport")} indisponible${n === 1 ? "" : "s"}`
      : `${count(n, "report")} unavailable`;
  const receipt = retry
    ? fr
      ? "Nouvel examen demandé"
      : "Returned for review"
    : fr
      ? "Demande close sans nouvel examen"
      : "Closed without another review";
  if (!page.reportCount)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {saved
          ? fr
            ? "Aucune liste de rapports n’a été conservée pour cette ancienne réponse."
            : "This older answer has no recorded list of reports."
          : fr
            ? "Aucune tâche à réexaminer."
            : "No work is available for this review."}
      </p>
    );
  return (
    <section
      aria-label={fr ? "Tâches à réexaminer" : "Work in this review"}
      className="my-4 grid min-w-0 gap-2 text-sm"
    >
      {change && !saved && (
        <p role="alert" className="text-warning-foreground">
          {change}{" "}
          {fr ? "Vérifiez la liste et choisissez à nouveau." : "Review the list and choose again."}
        </p>
      )}
      <div className="font-medium" role="status">
        {saved && receipt + " · "}
        {count(page.reportCount, fr ? "rapport" : "report")} ·{" "}
        {count(page.itemCount, fr ? "élément" : "item")}
      </div>
      {saved && (
        <p className="text-xs text-muted-foreground">
          {retry
            ? fr
              ? "La demande est enregistrée. L’exécution des tâches est suivie séparément."
              : "This records a request for review. Execution is tracked separately."
            : fr
              ? "Aucune tâche n’a été marquée comme terminée."
              : "This decision did not mark any work complete."}
          {page.unavailableAtDecision
            ? ` ${unavailable(page.unavailableAtDecision)} ${fr ? "au moment de la décision." : "at the time."}`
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
              {listedItems(report.items).map(({ key, text }) => (
                <li key={key}>{text}</li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{report.summary}</p>
          )}
        </div>
      ))}
      {page.unavailable > 0 && (
        <p className="text-xs text-muted-foreground">
          {unavailable(page.unavailable)} {fr ? "actuellement." : "now."}{" "}
          {saved
            ? fr
              ? "Pour consulter les détails, rétablissez la connexion et les droits d’accès d’origine."
              : "Details require the original connection and access."
            : fr
              ? "Les deux choix incluent ces rapports. Si une machine est hors ligne, l’examen de ses tâches attendra sa reconnexion."
              : "Both choices include these reports. Offline work waits for reconnection."}
        </p>
      )}
      {page.next !== null && (
        <Button variant="outline" size="sm" onClick={next}>
          {fr
            ? `Afficher plus de rapports (${page.reports.length} sur ${page.reportCount - page.unavailable} disponibles)`
            : `Show more reports (${page.reports.length} of ${page.reportCount - page.unavailable} available)`}
        </Button>
      )}
      {!saved && (
        <p className="text-xs text-muted-foreground">
          {fr
            ? "Reporter la décision laisse la demande ouverte sans interrompre les tâches en cours."
            : "Snoozing postpones this decision without stopping work in progress."}
        </p>
      )}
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
  ]);
  const [view, setView] = useState<View>();
  const [request, setRequest] = useState({ offset: 0, serial: 0 });
  const [submitting, setSubmitting] = useState(false);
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
  const { locale } = useActionDecisionLocale(active ? action : null, {
    recoveryPage: page,
    state,
  });
  const fr = locale === "fr";
  const disabled =
    active &&
    (!canOperate ||
      loading ||
      submitting ||
      action.status !== "open" ||
      page?.status !== "open" ||
      !page.reportCount);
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
    <p role="status">
      {fr
        ? "Reconnectez-vous pour consulter les tâches en attente."
        : "Reconnect to review the unfinished work."}
    </p>
  ) : page === null ? (
    <div role="alert">
      {fr ? "Impossible de charger les rapports." : "Couldn’t load the review."}{" "}
      <Button variant="outline" size="xs" onClick={() => reload()}>
        {fr ? "Réessayer" : "Try again"}
      </Button>
    </div>
  ) : !page ? (
    <p role="status">{fr ? "Vérification des tâches en attente…" : "Checking unfinished work…"}</p>
  ) : page.status !== action.status ? (
    <p role="status">
      {fr ? "L’état de la demande a changé." : `This request is now ${page.status}.`}{" "}
      <Button
        variant="outline"
        size="xs"
        onClick={() => {
          refreshing.current = null;
          reload();
        }}
      >
        {fr ? "Actualiser" : "Refresh"}
      </Button>
    </p>
  ) : page.status !== "resolved" && page.status !== "open" && page.status !== "snoozed" ? null : (
    <>
      {!canOperate && page.status === "open" && (
        <p role="status">
          {fr
            ? "Vous pouvez consulter ces tâches. Seul un opérateur peut décider de la suite."
            : "You can review this work. An operator can choose what happens next."}
        </p>
      )}
      <WorkList
        page={page}
        action={action}
        fr={fr}
        change={current?.change?.[locale]}
        next={() => {
          if (!loading && page.next !== null) reload(page.next);
        }}
      />
    </>
  );
  return { active, disabled, controls, choose };
}
