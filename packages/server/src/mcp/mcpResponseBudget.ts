/**
 * Shared UTF-8 byte budget & surrogate-safe truncation utilities for Echo MCP responses (Issue #3).
 * Aligned with upstream T3 Code's `MAX_SNAPSHOT_TEXT_BYTES = 20_000` ceiling so MCP tool outputs
 * never exceed Claude Code / provider inline thresholds and spill to disk on host-tool-denied
 * orchestrator threads.
 */
export const MAX_MCP_RESULT_BYTES = 20_000;

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function jsonUtf8ByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8");
}

/**
 * Slices a JS string to at most `maxChars` UTF-16 code units without ever leaving a lone high
 * surrogate at the end of the slice.
 */
export function cutUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, Math.max(0, end));
}

/**
 * Slices a JS string starting at `offset` (snapping off a low surrogate if `offset` lands in the
 * middle of a surrogate pair) for at most `maxChars` UTF-16 code units without splitting surrogates.
 */
export function sliceUtf16Safe(
  text: string,
  offset: number,
  maxChars: number,
): {
  readonly slice: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly nextOffset: number | null;
} {
  let start = Math.max(0, Math.min(text.length, Math.floor(offset)));
  if (start > 0 && start < text.length) {
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) {
      start -= 1;
    }
  }
  const remaining = text.slice(start);
  const slice = cutUtf16Safe(remaining, Math.max(0, Math.floor(maxChars)));
  const endOffset = start + slice.length;
  return {
    slice,
    startOffset: start,
    endOffset,
    nextOffset: endOffset < text.length ? endOffset : null,
  };
}

/**
 * Truncates `text` so its UTF-8 byte length (including `suffix` when truncated) is strictly
 * `<= maxBytes`, without splitting any UTF-16 surrogate pair.
 */
export function truncateStringToUtf8Bytes(
  text: string,
  maxBytes: number,
  suffix = "…",
): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  const suffixBytes = utf8ByteLength(suffix);
  if (suffixBytes >= maxBytes) {
    let low = 0;
    let high = suffix.length;
    let best = "";
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const cand = cutUtf16Safe(suffix, mid);
      if (utf8ByteLength(cand) <= maxBytes) {
        best = cand;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return best;
  }

  let low = 0;
  let high = text.length;
  let best = suffix;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const prefix = cutUtf16Safe(text, mid);
    const candidate = `${prefix}${suffix}`;
    if (utf8ByteLength(candidate) <= maxBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Truncates `text` to at most `maxChars` UTF-16 code units, appending `suffix` when shortened.
 */
export function truncateChars(text: string, maxChars: number, suffix = "…"): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= suffix.length) return cutUtf16Safe(suffix, maxChars);
  return `${cutUtf16Safe(text, maxChars - suffix.length)}${suffix}`;
}

/**
 * Enforces a hard UTF-8 serialized JSON byte ceiling across any MCP tool result.
 * Runs optional progressive caller-provided `shrinkSteps` first; if the payload still exceeds
 * `maxBytes`, falls back to a bounded JSON envelope that is guaranteed `<= maxBytes` UTF-8 bytes.
 */
export function enforceMcpByteBudget<T>(
  value: T,
  maxBytes = MAX_MCP_RESULT_BYTES,
  shrinkSteps?: ReadonlyArray<() => void>,
): {
  readonly value: unknown;
  readonly serialized: string;
  readonly bytes: number;
  readonly truncated: boolean;
} {
  let serialized = JSON.stringify(value) ?? "null";
  let bytes = utf8ByteLength(serialized);
  if (bytes <= maxBytes) {
    return { value, serialized, bytes, truncated: false };
  }

  if (shrinkSteps) {
    for (const step of shrinkSteps) {
      step();
      serialized = JSON.stringify(value) ?? "null";
      bytes = utf8ByteLength(serialized);
      if (bytes <= maxBytes) {
        return { value, serialized, bytes, truncated: true };
      }
    }
  }

  const originalBytes = bytes;
  const hint =
    "Response exceeded the 20 KB inline MCP budget. Narrow the query using filters (sections, projectId, limits) or paginate with echo_read_action / echo_read_thread / echo_read_widget.";
  const baseEnvelope = {
    truncated: true,
    maxBytes,
    originalBytes,
    hint,
    preview: "",
  };
  const overheadBytes = jsonUtf8ByteLength(baseEnvelope);
  const availableForPreview = Math.max(0, maxBytes - overheadBytes - 64);

  // Binary search raw serialized prefix so JSON-escaped preview strictly fits inside maxBytes.
  let low = 0;
  let high = serialized.length;
  let bestObj: Record<string, unknown> = { ...baseEnvelope };
  let bestSerialized = JSON.stringify(bestObj);
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const preview = cutUtf16Safe(serialized, mid);
    const candidate = {
      truncated: true,
      maxBytes,
      originalBytes,
      hint,
      preview: mid < serialized.length ? `${preview}…` : preview,
    };
    const candJson = JSON.stringify(candidate);
    if (utf8ByteLength(candJson) <= maxBytes && utf8ByteLength(preview) <= availableForPreview + 64) {
      bestObj = candidate;
      bestSerialized = candJson;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return {
    value: bestObj,
    serialized: bestSerialized,
    bytes: utf8ByteLength(bestSerialized),
    truncated: true,
  };
}
