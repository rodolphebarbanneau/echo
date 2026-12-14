import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { sanitizeConsoleText, sanitizeDiagnosticUrl } from "../shared/diagnostics.ts";

interface Http5xxBucket {
  readonly method: string;
  readonly status: number;
  readonly url: string;
  count: number;
}
interface Console5xxBucket {
  readonly status: number;
  readonly url: string;
  count: number;
}

function mostFrequent<T extends Console5xxBucket>(buckets: Map<string, T>) {
  return Array.from(buckets.values())
    .sort((a, b) => b.count - a.count || a.url.localeCompare(b.url))
    .slice(0, 20);
}

/** Preserve diagnostics across every restart in one disposable profile. */
export function createDesktopDiagnostics() {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  let http5xxCount = 0;
  const http5xxByKey = new Map<string, Http5xxBucket>();
  const console5xxByKey = new Map<string, Console5xxBucket>();

  function recordHttp5xx(method: string, status: number, rawUrl: string): void {
    const url = sanitizeDiagnosticUrl(rawUrl);
    http5xxCount += 1;
    const key = `${method} ${status} ${url}`;
    const bucket = http5xxByKey.get(key);
    if (bucket) bucket.count += 1;
    else http5xxByKey.set(key, { method, status, url, count: 1 });
  }

  function recordConsoleError(rawText: string, rawLocationUrl: string): void {
    const text = sanitizeConsoleText(rawText);
    const url = rawLocationUrl ? sanitizeDiagnosticUrl(rawLocationUrl) : null;
    consoleErrors.push(url ? `${text} [${url}]` : text);
    const statusMatch = /\bstatus of (5\d\d)\b/u.exec(text);
    if (statusMatch || (url !== null && /\b5\d\d\b/u.test(text))) {
      const status = statusMatch ? Number(statusMatch[1]) : 500;
      const targetUrl = url ?? "<unknown-url>";
      const key = `${status} ${targetUrl}`;
      const bucket = console5xxByKey.get(key);
      if (bucket) bucket.count += 1;
      else console5xxByKey.set(key, { status, url: targetUrl, count: 1 });
    }
  }

  function checkDesktopUrlAllowed(rawUrl: string): void {
    try {
      const parsed = new URL(rawUrl);
      if (["echo:", "data:", "blob:", "devtools:", "about:", "file:"].includes(parsed.protocol)) {
        return;
      }
      if (
        ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol) &&
        (parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "localhost" ||
          parsed.hostname === "::1")
      ) {
        return;
      }
      externalRequests.push(sanitizeDiagnosticUrl(rawUrl));
    } catch {
      // ignore unparseable pseudo-urls
    }
  }

  function attach(page: Page) {
    page.context().on("request", (req) => checkDesktopUrlAllowed(req.url()));
    page.context().on("response", (res) => {
      if (res.status() >= 500) {
        recordHttp5xx(res.request().method(), res.status(), res.url());
      }
    });
    page.on("websocket", (ws) => checkDesktopUrlAllowed(ws.url()));
    page.on("pageerror", (error) => pageErrors.push(sanitizeConsoleText(error.message)));
    page.on("console", (msg) => {
      if (msg.type() === "error") recordConsoleError(msg.text(), msg.location().url);
    });
  }

  function summarize(orphanCounts: readonly number[]) {
    return {
      pageErrorCount: pageErrors.length,
      consoleErrorCount: consoleErrors.length,
      http5xxCount,
      externalRequestCount: externalRequests.length,
      maxOrphanProcessesAfterClose: Math.max(0, ...orphanCounts),
      pageErrors: pageErrors.slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 10),
      console5xxAttribution: mostFrequent(console5xxByKey),
      http5xxResponses: mostFrequent(http5xxByKey),
      externalRequests: externalRequests.slice(0, 10),
    };
  }

  return { attach, summarize };
}
