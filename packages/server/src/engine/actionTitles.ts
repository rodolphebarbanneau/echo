import { DEFAULT_ACTION_LOCALE, quoteForLocale, type ActionLocale } from "@echo/contracts";

// The linked thread keeps its full name. Bound only the title embedded in an Action.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function shortWorkerName(title: string): string {
  let count = 0;
  for (const { index } of graphemes.segment(title)) {
    if (++count > 72) return title.slice(0, index).trimEnd() + "…";
  }
  return title;
}

function workerLabel(title: string | null, locale: ActionLocale = DEFAULT_ACTION_LOCALE): string {
  if (title) return quoteForLocale(shortWorkerName(title), locale);
  return locale === "fr" ? "le worker" : "the worker";
}

export function workerActionTitle(
  kind: "send_message" | "answer_request",
  title: string | null,
  handled: boolean,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  const worker = workerLabel(title, locale);
  if (locale === "fr") {
    if (kind === "send_message") {
      const recipient = title ? `à ${worker}` : "au worker";
      return handled ? `Suivi envoyé ${recipient}` : `Envoyer un suivi ${recipient}\u00a0?`;
    }
    const target = title ? `une question dans ${worker}` : "la question du worker";
    return handled ? `Répondu à ${target}` : `Répondre à ${target}\u00a0?`;
  }
  if (kind === "send_message") {
    return handled ? `Sent a follow-up to ${worker}` : `Send a follow-up to ${worker}?`;
  }
  const target = title ? `a question in ${worker}` : "the worker’s question";
  return handled ? `Answered ${target}` : `Answer ${target}?`;
}

export function workerActionTitles(
  kind: "send_message" | "answer_request",
  title: string | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
) {
  return {
    askTitle: workerActionTitle(kind, title, false, locale),
    handledTitle: workerActionTitle(kind, title, true, locale),
  };
}

export function archiveWorkerTitle(
  title: string | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  if (locale === "fr") {
    return title ? `Archiver ${workerLabel(title, "fr")}\u00a0?` : "Archiver ce worker\u00a0?";
  }
  return title ? `Archive ${workerLabel(title, "en")}?` : "Archive this worker?";
}

export function reviewWorkerTitle(
  title: string | null,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  if (locale === "fr") {
    return title
      ? `Examiner les modifications de ${workerLabel(title, "fr")}`
      : "Examiner les modifications du worker";
  }
  return title ? `Review changes from ${workerLabel(title, "en")}` : "Review worker changes";
}

export function failedWorkerTitle(
  title: string | null,
  canRetry: boolean,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  if (locale === "fr") {
    if (canRetry) return `Relancer ${workerLabel(title, "fr")}\u00a0?`;
    return title ? `${workerLabel(title, "fr")} a échoué` : "L’exécution du worker a échoué";
  }
  if (canRetry) return `Retry ${workerLabel(title, "en")}?`;
  return title ? `${workerLabel(title, "en")} failed` : "Worker run failed";
}

export function failedWorkerSummary(
  canRetry: boolean,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  if (locale === "fr") {
    return canRetry
      ? "La dernière exécution a échoué. Relancez la dernière étape ou ouvrez le fil pour examiner l’erreur."
      : "Ouvrez le fil pour examiner l’erreur.";
  }
  return canRetry
    ? "The last run failed. Retry the last step or open the thread to inspect the error."
    : "Open the thread to inspect the error.";
}
