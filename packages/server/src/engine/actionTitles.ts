// The linked thread keeps its full name. Bound only the title embedded in an Action.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function shortWorkerName(title: string): string {
  let count = 0;
  for (const { index } of graphemes.segment(title)) {
    if (++count > 72) return title.slice(0, index).trimEnd() + "…";
  }
  return title;
}

function workerLabel(title: string | null): string {
  return title ? `“${shortWorkerName(title)}”` : "the worker";
}

export function workerActionTitle(
  kind: "send_message" | "answer_request",
  title: string | null,
  handled: boolean,
): string {
  const worker = workerLabel(title);
  if (kind === "send_message") {
    return handled ? `Sent a follow-up to ${worker}` : `Send a follow-up to ${worker}?`;
  }
  const target = title ? `a question in ${worker}` : "the worker’s question";
  return handled ? `Answered ${target}` : `Answer ${target}?`;
}

export function workerActionTitles(kind: "send_message" | "answer_request", title: string | null) {
  return {
    askTitle: workerActionTitle(kind, title, false),
    handledTitle: workerActionTitle(kind, title, true),
  };
}

export function archiveWorkerTitle(title: string | null): string {
  return title ? `Archive ${workerLabel(title)}?` : "Archive this worker?";
}

export function reviewWorkerTitle(title: string | null): string {
  return title ? `Review changes from ${workerLabel(title)}` : "Review worker changes";
}

export function failedWorkerTitle(title: string | null, canRetry: boolean): string {
  if (canRetry) return `Retry ${workerLabel(title)}?`;
  return title ? `${workerLabel(title)} failed` : "Worker run failed";
}

export function failedWorkerSummary(canRetry: boolean): string {
  return canRetry
    ? "The last run failed. Retry the last step or open the thread to inspect the error."
    : "Open the thread to inspect the error.";
}
