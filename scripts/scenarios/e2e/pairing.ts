/** First contact with a workspace: served brand assets, the pairing screen and pairing itself. */
import { assert, sleep, type E2eSession } from "./support.ts";

export async function verifyBrandAssets(baseUrl: string): Promise<void> {
  // Verify Echo favicon and Inter Variable font stylesheet are served
  const favRes = await fetch(`${baseUrl}/favicon.ico`);
  assert(favRes.ok, `/favicon.ico returned ${favRes.status}`);
  const fontCssRes = await fetch(`${baseUrl}/fonts/inter.css`);
  assert(fontCssRes.ok, `/fonts/inter.css returned ${fontCssRes.status}`);
}

export async function verifyPairingScreen({ page, baseUrl }: E2eSession): Promise<void> {
  // 1. Pairing screen branding check
  await page.goto(baseUrl, 1500);
  const pairReady = await page.waitFor(
    `document.body.innerText.includes("Pair with this environment")`,
    30_000,
  );
  if (!pairReady) {
    const url = await page.eval<string>("location.href");
    const text = await page.eval<string>("document.body.innerText.slice(0, 500)");
    throw new Error(
      `E2E ASSERTION FAILED: Pairing screen did not render (url=${url}, text=${JSON.stringify(text)}, consoleErrors=${JSON.stringify(page.consoleErrors)})`,
    );
  }
  const pairText = await page.eval<string>("document.body.innerText");
  const pairTitle = await page.eval<string>("document.title");
  assert(pairTitle.startsWith("Echo"), `Expected Echo page title, got: ${pairTitle}`);
  assert(pairText.includes("Echo"), "Pairing screen missing Echo branding");
  assert(!pairText.includes("T3 Code"), "Pairing screen leaked 'T3 Code'");
  const beforePairing = await page.eval<boolean>(
    `performance.getEntriesByType("resource").some(entry => new URL(entry.name).pathname.startsWith("/api/echo/"))`,
  );
  assert(!beforePairing, "Echo requested workspace data before pairing");
  await page.shot("e2e-01-pairing");
}

export async function pairInBrowser({ page }: E2eSession, pairingToken: string): Promise<void> {
  // 2. Real in-browser pairing flow (no manual page reload!) -> auto-connects EchoConnection!
  await page.eval(`(() => {
    const input = document.querySelector('input');
    if (!input) throw new Error('Pairing input missing');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(pairingToken)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Continue');
    if (!btn) throw new Error('Continue button missing');
    btn.click();
  })()`);

  const landedOnEcho = await page.waitFor(
    `location.pathname.startsWith('/echo') && document.body.innerText.includes('Board')`,
    15_000,
  );
  assert(
    landedOnEcho,
    `Did not auto-navigate to /echo after pairing (at ${await page.eval("location.href")})`,
  );

  // Pairing opens the workspace connection without a hard reload.
  const connectedAfterPair = await page.waitFor(
    `document.body.innerText.includes('1/1') || !document.body.innerText.includes('Offline')`,
    10_000,
  );
  assert(connectedAfterPair, "Echo did not auto-connect after in-browser pairing");
  await sleep(600);
  await page.shot("e2e-02-root-empty");
}
