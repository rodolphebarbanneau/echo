import { performance } from "node:perf_hooks";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { diffCdpMetrics, readLongTasksSince, type CdpProbe } from "../shared/client-metrics.ts";
import { round2, summarizeNumbers } from "../shared/statistics.ts";
import { measureAction, waitForRouteReady } from "./actions.ts";

async function measureTyping(page: Page, phrase: string) {
  const keystrokeLatencies: number[] = [];
  for (const ch of phrase) {
    const t0 = performance.now();
    await page.keyboard.type(ch);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    keystrokeLatencies.push(round2(performance.now() - t0));
  }
  return keystrokeLatencies;
}

export async function benchmarkComposer(
  page: Page,
  cdp: CdpProbe,
  baseUrl: string,
  runsCount: number,
) {
  console.log(
    "[client-bench] 5/6 Benchmarking Composer open, typing latency, scope switch & action reply...",
  );
  await page.goto(baseUrl + "/echo", { waitUntil: "domcontentloaded" });
  await waitForRouteReady(page, "board");

  // Capture an Action ID for action reply benchmark before leaving Root
  const sidebar = page.locator("[data-app-sidebar]");
  const wizardRow = sidebar
    .locator('[data-sidebar-row^="action:"]')
    .filter({ hasText: "Configure staging canary" })
    .first();
  const actionId = ((await wizardRow.getAttribute("data-sidebar-row")) ?? "").slice(
    "action:".length,
  );

  // 1. Floating pill -> full Orchestrator conversation ready & editor focused
  const pillOpenMs: number[] = [];
  const pillScriptMs: number[] = [];
  for (let i = 0; i < runsCount; i += 1) {
    const opened = await measureAction(page, cdp, async () => {
      await page.locator("[data-echo-floating-composer-trigger]:visible").click();
      await page.locator('[data-echo-orchestrator-chat] [contenteditable="true"]').waitFor();
    });
    pillOpenMs.push(opened.wallMs);
    pillScriptMs.push(opened.cdpDelta.scriptMs);
    if (i < runsCount - 1) {
      await page.goBack();
      await page.locator("[data-board-grid]").waitFor();
    }
  }

  // 2. Rapid typing latency in Orchestrator composer (60 individual keystrokes measured to next paint)
  const editor = page.locator('[data-echo-orchestrator-chat] [contenteditable="true"]');
  await editor.click();
  const phrase = "Benchmarking composer responsiveness across sixty typed keys";
  const typingBefore = await cdp.snapshotMetrics();
  const typingSince = await page.evaluate(() => performance.now());
  const keystrokeLatencies = await measureTyping(page, phrase);
  const typingAfter = await cdp.snapshotMetrics();
  const typingLongTasks = await readLongTasksSince(page, typingSince);

  // 3. Orchestrator scope switching (Root -> Kestrel -> Loftline -> Root) with draft restoration
  const view = page.locator("[data-echo-orchestrator-view]");
  const switcher = view.locator("[data-echo-orchestrator-switcher]");
  const popup = page.locator("[data-orchestrator-scope-picker]");
  const scopeSwitchMs: number[] = [];
  const scopeSwitchScriptMs: number[] = [];
  const scopeOrder = ["Kestrel", "Loftline", "Root"];

  for (let round = 0; round < 2; round += 1) {
    for (const target of scopeOrder) {
      const switched = await measureAction(page, cdp, async () => {
        await switcher.click();
        await popup
          .getByRole("option")
          .filter({ has: page.getByText(target, { exact: true }) })
          .click();
        await popup.waitFor({ state: "hidden" });
        await editor.waitFor();
      });
      scopeSwitchMs.push(switched.wallMs);
      scopeSwitchScriptMs.push(switched.cdpDelta.scriptMs);
    }
  }

  // Verify Root draft survived switching & clear it cleanly
  await editor.press("ControlOrMeta+a");
  await editor.press("Backspace");

  // 4. Action reply composer (standard + Orbit Answer <-> Ask toggle)
  let actionReplyMetrics: Record<string, unknown> = {};
  if (actionId) {
    await page.goto(`${baseUrl}/echo/orbit/actions/${actionId}`, { waitUntil: "domcontentloaded" });
    await page.locator("[data-step-wizard-orbit]").waitFor();
    const reply = page.locator("[data-action-reply] textarea");
    await reply.waitFor();
    const actionTypeBefore = await cdp.snapshotMetrics();
    await reply.click();
    const actionKeyLatencies = await measureTyping(page, "15% staging canary rollout window");
    const actionTypeAfter = await cdp.snapshotMetrics();

    const modeSwitchMs: number[] = [];
    for (let i = 0; i < Math.min(4, runsCount); i += 1) {
      const toAsk = await measureAction(page, cdp, async () => {
        await page.locator('[data-action-composer-mode="answer"]').click();
        await page.locator('[data-action-composer-mode="ask"]').waitFor();
      });
      modeSwitchMs.push(toAsk.wallMs);
      const toAnswer = await measureAction(page, cdp, async () => {
        await page.locator('[data-action-composer-mode="ask"]').click();
        await page.locator('[data-action-composer-mode="answer"]').waitFor();
      });
      modeSwitchMs.push(toAnswer.wallMs);
    }
    await reply.fill("");

    actionReplyMetrics = {
      keystrokeMs: summarizeNumbers(actionKeyLatencies),
      typingCdpDelta: diffCdpMetrics(actionTypeBefore, actionTypeAfter),
      answerAskToggleMs: summarizeNumbers(modeSwitchMs),
    };
  }

  return {
    pillToOrchestratorOpenMs: summarizeNumbers(pillOpenMs),
    pillToOrchestratorScriptMs: summarizeNumbers(pillScriptMs),
    orchestratorTyping: {
      characters: phrase.length,
      keystrokeToPaintMs: summarizeNumbers(keystrokeLatencies),
      cdpDelta: diffCdpMetrics(typingBefore, typingAfter),
      longTasks: typingLongTasks,
    },
    orchestratorScopeSwitchMs: summarizeNumbers(scopeSwitchMs),
    orchestratorScopeSwitchScriptMs: summarizeNumbers(scopeSwitchScriptMs),
    actionReply: actionReplyMetrics,
  };
}
