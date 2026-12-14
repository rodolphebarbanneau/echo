import type {
  Browser,
  BrowserContext,
  Page,
} from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import type { launchFixture } from "../../offline/provider.ts";
import { createCdpProbe, installPageTelemetry } from "../shared/client-metrics.ts";
import { sanitizeConsoleText, sanitizeDiagnosticUrl } from "../shared/diagnostics.ts";
import { sampleProcessTree } from "../shared/processes.ts";

export const contextOptions = {
  viewport: { width: 1440, height: 900 },
  colorScheme: "dark",
} as const;

type Cookie = Parameters<BrowserContext["addCookies"]>[0][number];
export type ClientSession = ReturnType<typeof createClientSession>;

/** Each context has its own cache, but diagnostics cover the entire benchmark. */
export function createClientSession(browser: Browser, server: ReturnType<typeof launchFixture>) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];

  function attachPageGuards(page: Page) {
    page.setDefaultTimeout(25_000);
    page.context().on("request", (request) => server.browserRequest(request.url()));
    page.on("websocket", (socket) => server.browserRequest(socket.url()));
    page.on("pageerror", (error) => pageErrors.push(sanitizeConsoleText(error.message)));
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const url = msg.location().url;
      const message = sanitizeConsoleText(msg.text());
      consoleErrors.push(url ? `${message} [${sanitizeDiagnosticUrl(url)}]` : message);
    });
    page.on("requestfailed", (req) => {
      const reason = req.failure()?.errorText ?? "unknown";
      if (!reason.includes("ERR_ABORTED")) {
        failedRequests.push(`${req.method()} ${sanitizeDiagnosticUrl(req.url())} (${reason})`);
      }
    });
  }

  async function openPage(cookie?: Cookie) {
    const context = await browser.newContext(contextOptions);
    if (cookie) await context.addCookies([cookie]);
    const page = await context.newPage();
    attachPageGuards(page);
    await installPageTelemetry(page);
    return { context, page };
  }

  async function openAuthenticatedContext(launchUrl: string) {
    const { context, page } = await openPage();
    await page.goto(launchUrl);
    await page.waitForURL((url) => url.pathname !== "/pair", { timeout: 60_000 });
    await page
      .locator("[data-board-grid], [data-orbit-canvas]")
      .first()
      .waitFor({ timeout: 30_000 });
    const cdp = await createCdpProbe(page);
    return { context, page, cdp };
  }

  return {
    openPage,
    openAuthenticatedContext,
    sampleServer: () => (server.child.pid ? sampleProcessTree(server.child.pid) : null),
    diagnostics: () => ({
      pageErrorCount: pageErrors.length,
      consoleErrorCount: consoleErrors.length,
      failedRequestCount: failedRequests.length,
      pageErrors: pageErrors.slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 10),
      failedRequests: failedRequests.slice(0, 10),
    }),
  };
}
