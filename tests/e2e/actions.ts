/** Actions: the detail view, asking before answering, and where pending and snoozed Actions appear. */
import * as Fs from "node:fs";
import * as Path from "node:path";
import { fixtureBearer } from "../../scripts/offline/provider.ts";
import { verifyActionFooter } from "./composer.ts";
import { verifyCompactWorkspacePath, verifySpacePath } from "./navigation.ts";
import { assert, sleep, type E2eSession } from "./support.ts";
import type { SeededWorkspace } from "./workspace-data.ts";

/** Returns the new Action and the bearer of the Space Orchestrator that raised it. */
export async function createReviewAction(
  { baseUrl, echoHome, fixture: { child: srv } }: E2eSession,
  seeded: SeededWorkspace,
) {
  // 10. Real Action Detail View (via live MCP) + T3 Server Thread with ThreadGoalStrip (zero header collision!)
  const mcpFile = Path.join(echoHome, "orchestrators", seeded.spaceId, ".mcp.json");
  assert(!Fs.existsSync(mcpFile), "MCP credentials must stay out of workspaces.");
  const authHeader = await fixtureBearer(srv, Path.dirname(mcpFile));
  assert(authHeader.startsWith("Bearer "), "Missing space MCP bearer token");

  const createActionRes = await fetch(`${baseUrl}/api/echo/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: authHeader,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "echo_create_action",
        arguments: {
          kind: "review",
          ask: "Merge PR #48: eliminate per-frame allocations in WebGL viewport?",
          summary:
            "Review loop passed in 1 round with 0 remaining findings. Benchmarks dropped frame time from 19.4ms to 11.2ms across 500 frames.",
          options: [
            { id: "merge", label: "Merge to main", hint: "Squash merge PR #48 now" },
            { id: "revise", label: "Request changes", hint: "Send follow-up feedback to worker" },
            {
              id: "defer",
              label: "Leave open for now",
              hint: "Keep PR #48 open without merging or sending changes",
            },
          ],
          recommendation: {
            optionId: "merge",
            rationale: "All 48 renderer tests and frame budget checks pass with zero regressions.",
          },
          evidenceRefs: [
            {
              kind: "compare",
              title: "Benchmark delta (500 frames)",
              columns: ["Metric", "Before", "After"],
              rows: [
                ["Mean frame time", "19.4 ms", "11.2 ms"],
                ["Heap allocations / frame", "34", "0"],
                ["Renderer unit tests", "48 / 48", "48 / 48"],
              ],
              note: "Measured on desktop WebGL2 scene with 120k vertices.",
            },
            {
              kind: "command",
              where: "loftline/viewport",
              command: "pnpm --filter @loftline/viewport test:perf",
              note: "All 48 renderer tests passed with 0 regressions.",
            },
            {
              kind: "note",
              tone: "info",
              title: "Review agent verdict",
              body: "Checked ownership bounds and reset paths: buffer zeroing runs before reuse; no stale frame leakage possible.",
            },
          ],
        },
      },
    }),
  });
  const mcpActionJson = (await createActionRes.json()) as {
    result?: { content?: Array<{ text?: string }> };
  };
  const parsedAction = JSON.parse(mcpActionJson.result?.content?.[0]?.text ?? "{}") as {
    actionId?: string;
    action?: { id?: string };
    id?: string;
  };
  const createdActionId = parsedAction.actionId ?? parsedAction.action?.id ?? parsedAction.id;
  assert(
    createdActionId,
    `echo_create_action did not return action id: ${JSON.stringify(mcpActionJson)}`,
  );
  return { authHeader, createdActionId };
}

export async function verifyActionDetail(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
  createdActionId: string,
): Promise<void> {
  await page.goto(`${baseUrl}/echo/actions/${createdActionId}`, 1500);
  await verifySpacePath(page, "Action", seeded.spaceId, "lucide-circle-check");
  await verifyActionFooter(page, "Reply");
  await page.shot("e2e-13-action-detail");
  await verifyCompactWorkspacePath(page, "Action");
  await page.setColorScheme("light");
  await sleep(250);
  await page.shot("e2e-12b-action-light");
  await page.setColorScheme("dark");
  await sleep(250);
  const actionCheck = await page.eval<{
    hasAsk: boolean;
    hasEvidence: boolean;
    hasOptions: boolean;
    hasComposer: boolean;
    noJargon: boolean;
  }>(`(() => {
    const text = document.body.innerText;
    return {
      hasAsk: text.includes('eliminate per-frame allocations'),
      hasEvidence: text.includes('Benchmark delta') && text.includes('11.2 ms') && text.includes('Review agent verdict'),
      hasOptions: text.includes('Merge to main') && text.includes('Recommended'),
      hasComposer: Boolean(document.querySelector('main textarea')),
      noJargon: !text.includes('Invariant I9'),
    };
  })()`);
  assert(
    actionCheck.hasAsk &&
      actionCheck.hasEvidence &&
      actionCheck.hasOptions &&
      actionCheck.hasComposer &&
      actionCheck.noJargon,
    `ActionView check failed: ${JSON.stringify(actionCheck)}`,
  );

  // Verify inline "Before you answer" side-chat below Evidence (ZERO right slide-over <Sheet>)
  const clickedAskFirst = await page.eval<boolean>(`(() => {
    const btn = Array.from(document.querySelectorAll('main footer button')).find((el) =>
      el.textContent?.includes('Ask first'),
    );
    if (!(btn instanceof HTMLElement)) return false;
    btn.click();
    return true;
  })()`);
  assert(clickedAskFirst, "Could not find Ask first button in ActionView footer");
  await sleep(250);
  await verifyActionFooter(page, "Ask first");
  const inlineAskModeCheck = await page.eval<{
    noSheetPopup: boolean;
    hasInlineThread: boolean;
    modeIsAsk: boolean;
    singleAskControl: boolean;
    hasContextStrip: boolean;
    hasAskPlaceholder: boolean;
    hasSuggestions: boolean;
  }>(`(() => {
    const section = document.querySelector('main [data-action-side-chat]');
    const ta = document.querySelector('main footer textarea');
    const askButtons = document.querySelectorAll('main footer [data-action-composer-mode]');
    return {
      noSheetPopup: !document.querySelector('[data-slot="sheet-popup"]'),
      hasInlineThread: Boolean(section && section.textContent?.includes('Before you answer')),
      modeIsAsk: Boolean(document.querySelector('main footer [data-action-composer-mode="ask"]')),
      singleAskControl: askButtons.length === 1 && askButtons[0].textContent.includes('Back to answer'),
      hasContextStrip: Boolean(document.querySelector('main footer [data-slot="composer-context-strip"]')),
      hasAskPlaceholder: Boolean(ta && ta.getAttribute('placeholder')?.includes('Ask about it first')),
      hasSuggestions: Boolean(section && section.textContent?.includes('Why do you recommend this?')),
    };
  })()`);
  assert(
    inlineAskModeCheck.noSheetPopup &&
      inlineAskModeCheck.hasInlineThread &&
      inlineAskModeCheck.modeIsAsk &&
      inlineAskModeCheck.singleAskControl &&
      inlineAskModeCheck.hasContextStrip &&
      inlineAskModeCheck.hasAskPlaceholder &&
      inlineAskModeCheck.hasSuggestions,
    `Inline Ask mode check failed: ${JSON.stringify(inlineAskModeCheck)}`,
  );

  const clickedSuggestion = await page.eval<boolean>(`(() => {
    const chip = Array.from(document.querySelectorAll('main [data-action-side-chat] button')).find((el) =>
      el.textContent?.includes('Why do you recommend this?'),
    );
    if (!(chip instanceof HTMLElement)) return false;
    chip.click();
    return true;
  })()`);
  assert(
    clickedSuggestion,
    "Could not click suggested question chip inside inline Before you answer",
  );
  const askReplyReady = await page.waitFor(
    `(() => {
      const text = document.querySelector('main [data-action-side-chat]')?.innerText ?? "";
      return text.includes("Fixture answer for the offline UI test.") && text.includes("Add to my answer");
    })()`,
    12_000,
  );
  if (!askReplyReady) {
    const askDiag = await page.eval(`(() => ({
      sideChatText: (document.querySelector('main [data-action-side-chat]')?.textContent ?? '').slice(0, 400),
      toasts: Array.from(document.querySelectorAll('[data-slot="toast-popup"], [role="status"], [role="alert"]')).map((el) => el.textContent?.trim()).filter(Boolean).join(' | ').slice(0, 300),
      disconnected: !!document.querySelector('[data-echo-workspace-disconnected]'),
    }))()`);
    assert(
      false,
      `Inline Before you answer did not render a reply with 'Add to my answer': ${JSON.stringify(askDiag)} errors=${JSON.stringify(page.consoleErrors)}`,
    );
  }
  await sleep(300);
  await page.shot("e2e-13-action-ask-inline");

  await page.eval<void>(`(() => {
    const attachBtn = Array.from(document.querySelectorAll('main [data-action-side-chat] button')).find((el) =>
      el.textContent?.includes('Add to my answer'),
    );
    if (attachBtn instanceof HTMLElement) attachBtn.click();
    const modeBtn = document.querySelector('main footer [data-action-composer-mode="ask"]');
    if (modeBtn instanceof HTMLElement) modeBtn.click();
  })()`);
  await sleep(200);
  const attachedAndReturned = await page.eval<{
    stillNoSheet: boolean;
    attachedChipVisible: boolean;
    backToAnswerMode: boolean;
  }>(`(() => ({
    stillNoSheet: !document.querySelector('[data-slot="sheet-popup"]'),
    attachedChipVisible: Boolean(document.querySelector('main footer button[aria-label="Remove attached side-chat note"]')),
    backToAnswerMode: Boolean(document.querySelector('main footer [data-action-composer-mode="answer"]')),
  }))()`);
  assert(
    attachedAndReturned.stillNoSheet &&
      attachedAndReturned.attachedChipVisible &&
      attachedAndReturned.backToAnswerMode,
    `Inline Ask attach & mode toggle check failed: ${JSON.stringify(attachedAndReturned)}`,
  );

  const openSideChat = `Array.from(document.querySelectorAll('main [data-action-side-chat] button'))
    .find(el => el.innerText.trim() === 'Open side chat')`;
  assert(await page.waitFor(openSideChat), "Missing link to the Action side chat");
  await page.eval(`${openSideChat}.click()`);
  const sideChat = `(() => {
    const pane = document.querySelector('[data-echo-side-chat]');
    const nav = document.querySelector('nav[aria-label="Orchestrator path"]');
    const newChat=pane?.querySelector('[aria-label="New side chat"]')?.getBoundingClientRect();
    return location.pathname === '/echo/spaces/${seeded.spaceId}/orchestrator' &&
      nav?.querySelector('[data-echo-workspace="${seeded.spaceId}"]') &&
      nav.querySelectorAll('li[aria-hidden]').length === 1 &&
      !document.querySelector('nav[aria-label="Thread breadcrumb"]') &&
      !document.querySelector('[data-thread-details-block-id="git"]') &&
      pane?.querySelector('[aria-label="Back to Action"]') &&
      newChat?.width > 0 && newChat.right <= pane.getBoundingClientRect().right &&
      pane.querySelector('[contenteditable=true]') &&
      !Array.from(pane.querySelectorAll('[data-chat-provider-model-picker], [data-resting-block="mode"], [data-composer-permissions-trigger]'))
        .some(el => el.getBoundingClientRect().width > 0) &&
      pane.innerText.includes('Why do you recommend this?') &&
      pane.innerText.includes('Fixture answer for the offline UI test.') &&
      !/Echo Orchestrator|Action context|Answer the person’s question/.test(pane.innerText);
  })()`;
  assert(
    await page.waitFor(sideChat, 12_000),
    "The linked side chat lost its question, answer or Space, or exposed internal project controls",
  );
  await page.shot("e2e-13a-action-side-chat");
  const nativeLink = await page.eval<string>(`(() => {
    const entry = history.state.echoOrchestrator;
    return '/' + encodeURIComponent(entry.environmentId) + '/' + encodeURIComponent(entry.sideChatId);
  })()`);
  await page.eval(
    `document.querySelector('[data-echo-side-chat] [aria-label="Back to Action"]').click()`,
  );
  assert(
    await page.waitFor(`location.pathname === '/echo/actions/${createdActionId}' &&
      document.querySelector('main footer [aria-label="Remove attached side-chat note"]')`),
    "Returning from the side chat lost the Action or its attached note",
  );
  await page.eval("history.forward()");
  assert(await page.waitFor(sideChat), "Forward did not restore the linked side chat");
  await page.goto(baseUrl + nativeLink, 0);
  assert(
    await page.waitFor(`!history.state.echoOrchestrator?.fromAction && ${sideChat}`, 15_000),
    "A native link to the side chat lost its parent",
  );
}

export async function verifyActionBesideSpace(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
): Promise<void> {
  // An open Action must never reclassify the Space or promote it to a thread.
  await page.goto(`${baseUrl}/echo`, 0);
  // Navigation can finish before the first workspace snapshot populates the sidebar.
  const ready = await page.waitFor(`location.pathname === '/echo' &&
    document.querySelector('[data-app-sidebar] [data-sidebar-section="actions"] [data-sidebar-row]') &&
    document.querySelector('[data-app-sidebar] [data-sidebar-section="spaces"] [data-space-id]')`);
  await page.shot("e2e-13b-root-active-sidebar");
  assert(ready, "The Root sidebar did not load both the pending Actions and Spaces");
  const activeSidebarCheck = await page.eval<{
    hasActionCard: boolean;
    hasStableSpace: boolean;
  }>(`(() => {
    const sidebar = document.querySelector('[data-app-sidebar]');
    return {
      hasActionCard: Boolean(sidebar?.querySelector('[data-sidebar-section="actions"]')?.innerText.includes('Merge PR #48')),
      hasStableSpace: sidebar?.querySelectorAll('[data-sidebar-section="spaces"] [data-space-id="${seeded.spaceId}"]').length === 1,
    };
  })()`);
  assert(
    activeSidebarCheck.hasActionCard && activeSidebarCheck.hasStableSpace,
    `Action and Space rows failed to coexist: ${JSON.stringify(activeSidebarCheck)}`,
  );
}

export async function verifySnoozedActions(
  { page, baseUrl }: E2eSession,
  seeded: SeededWorkspace,
  orbitSpaceActionId: string,
): Promise<void> {
  // The Actions panel owns the pending count and Snoozed filter.
  await page.goto(`${baseUrl}/echo/spaces/${seeded.spaceId}/orchestrator`, 1200);
  const spaceTitleReady = await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-view] header [data-echo-orchestrator-switcher]')) && !document.querySelector('[data-echo-orch-waiting-badge]')`,
    8_000,
  );
  assert(
    spaceTitleReady,
    "Space Orchestrator must use the shared title switcher without status badges",
  );
  await verifyCompactWorkspacePath(page, "Orchestrator");
  await page.eval(
    `document.querySelector('[data-echo-orchestrator-view] header [data-right-panel-toggle][aria-pressed="false"]')?.click()`,
  );
  await page.waitFor(
    `Boolean(document.querySelector('[data-echo-surface-option="actions"], [data-echo-actions-surface]'))`,
    5_000,
  );
  await page.eval(`document.querySelector('[data-echo-surface-option="actions"]')?.click()`);
  await page.waitFor(
    `Boolean(document.querySelector('[data-echo-orchestrator-right-panel] [data-echo-actions-surface]'))`,
    5_000,
  );
  await sleep(250);
  await page.shot("e2e-14e-space-orch-waiting-actions");

  // Snoozed decisions live in the orchestrator panel. The native Snoozed shelf is for threads.
  await page.eval(`(async () => {
    await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'echo.actions.snooze',
        payload: {
          mutationId: 'e2e_snooze_check_' + Date.now(),
          actionId: '${orbitSpaceActionId}',
          snoozedUntil: new Date(Date.now() + 3600_000).toISOString(),
        },
      }),
    });
  })()`);
  const pendingRow = `[data-sidebar-section="actions"] [data-sidebar-row="action:${orbitSpaceActionId}"]`;
  const snoozedAction = `[data-echo-actions-surface] [data-action-surface-row="${orbitSpaceActionId}"]`;
  const snoozedTab = `Array.from(document.querySelectorAll('[data-echo-actions-surface] [role=tab]')).find(el=>el.textContent.includes('Snoozed'))`;
  assert(
    await page.waitFor(`!document.querySelector('${pendingRow}') && Boolean(${snoozedTab})`),
    "Snoozed Action did not leave the queue",
  );
  assert(
    await page.eval(
      `!document.querySelector('[data-app-sidebar] [data-sidebar-row^="action:"][data-sidebar-parent="section:snoozed"]')`,
    ),
    "Action leaked into native Snoozed",
  );
  await page.eval(`${snoozedTab}.click()`);
  assert(
    await page.waitFor(`Boolean(document.querySelector('${snoozedAction}'))`),
    "Snoozed Action is missing from Orchestrator",
  );
  await page.shot("e2e-14f-orchestrator-snoozed");
  // Wake the action back so Orbit tests see it as open
  await page.eval(`(async () => {
    await fetch('/api/echo/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'echo.actions.wake',
        payload: {
          mutationId: 'e2e_wake_check_' + Date.now(),
          actionId: '${orbitSpaceActionId}',
        },
      }),
    });
  })()`);
  assert(
    await page.waitFor(
      `!document.querySelector('${snoozedAction}') && document.querySelector('[data-sidebar-section="actions"] [data-sidebar-row="action:${orbitSpaceActionId}"]')`,
    ),
    "Waking an Action did not restore it to pending items",
  );
}
