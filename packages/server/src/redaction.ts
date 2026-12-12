/** Limit known credential forms in display excerpts. User-only cards are excluded at their source. */
export function redactCredentials(output: string): string {
  return output
    .replace(
      /(\bBearer\s+|\b[\w-]*(?:token|password|api[_-]?key|secret)\s*[:=]\s*)[^\s&]+/giu,
      "$1[redacted]",
    )
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{10,}/gu, "[redacted]");
}
