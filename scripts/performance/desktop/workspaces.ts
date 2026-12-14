import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "../../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import { waitTwoFrames } from "../shared/client-metrics.ts";
import { sampleProcessTree, type ProcessTreeSample } from "../shared/processes.ts";
import { round2 } from "../shared/statistics.ts";
import { seedLocalWorkspace, waitForDistinctBackends } from "./fixtures.ts";
import { sampleElectronMetrics } from "./resources.ts";
import type { LaunchedDesktop } from "./session.ts";

const hosts = (page: Page) => page.evaluate(() => window.desktopBridge!.getEchoHosts!().hosts);
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const menu = (page: Page) => page.locator("[data-echo-corner-menu]:visible").first();
export const launcher = (page: Page) =>
  page.locator("[data-echo-floating-composer-trigger]:visible");
const conversationEditor =
  '[data-echo-orchestrator-chat] [contenteditable="true"], [data-echo-orchestrator-draft] textarea';

export type Route = "/echo" | "/echo/orbit";

export async function expectRoute(page: Page, path: Route) {
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === path);
  if (path === "/echo/orbit") {
    await page
      .locator("[data-orbit-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.locator("[data-orbit-topbar]:visible").waitFor();
    await page.locator("[data-orbit-canvas]").waitFor();
  } else {
    await page
      .locator("[data-board-loading]")
      .waitFor({ state: "detached" })
      .catch(() => undefined);
    await page.getByRole("navigation", { name: "Board path" }).waitFor();
    await page.locator("[data-board-grid], [data-board-scroll]").first().waitFor();
  }
}

export async function expectSelected(page: Page, id: string) {
  await page.waitForFunction((expected) => {
    const profile = JSON.parse(localStorage.getItem("echo.workspaces.v2") ?? "{}");
    return (
      profile.selected === expected && profile.setup === null && !location.hash.includes("welcome")
    );
  }, id);
  try {
    await menu(page).waitFor();
  } catch (err) {
    const diag = await page
      .evaluate(() => ({
        url: location.href,
        text: document.body.innerText.slice(0, 300),
      }))
      .catch(() => null);
    throw new Error(
      `expectSelected(${id}) failed waiting for corner menu: ${JSON.stringify(diag)}`,
      { cause: err },
    );
  }
}

export async function expectDraft(page: Page, draft: string) {
  await page.waitForFunction(
    ({ selector, expected }) => {
      const editor = document.activeElement;
      if (
        !(editor instanceof HTMLElement) ||
        !editor.matches(selector) ||
        !editor.getClientRects().length
      ) {
        return false;
      }
      return (
        (editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText.trim()) ===
        expected
      );
    },
    { selector: conversationEditor, expected: draft },
  );
}

async function createWorkspaceViaUi(page: Page, name: string) {
  const t0 = performance.now();
  await page.getByLabel("Workspace name").fill(name);
  await button(page, "Create workspace").click();
  await button(page, "Continue without an agent").click();
  const host = (await hosts(page)).find((item) => item.name === name);
  assert(host && !host.primary && host.running && host.id === host.environmentId);
  await expectSelected(page, host.id);
  await expectRoute(page, "/echo");
  await waitTwoFrames(page);
  const createToReadyMs = round2(performance.now() - t0);
  return { host, createToReadyMs };
}

async function saveDraft(page: Page, draft: string) {
  await launcher(page).click();
  await page.waitForURL((url) => url.hash.slice(1).split(/[?#]/u)[0] === "/echo/orchestrator");
  await expectDraft(page, "");
  await page.keyboard.insertText(draft);
  await expectDraft(page, draft);
  await page.goBack();
  await expectRoute(page, "/echo");
}

export type Workspaces = Awaited<ReturnType<typeof provisionWorkspaces>>["workspaces"];

export async function provisionWorkspaces(
  { app, page, rootPid }: LaunchedDesktop,
  coldOsTree: ProcessTreeSample,
) {
  // 2. Provision Workspace 1 & Workspace 2 and measure resource scaling per local server
  console.log(
    "[desktop-bench] 2/6 Provisioning 2 local workspaces & measuring per-server memory scaling...",
  );
  await button(page, "Create a workspace").click();
  const firstCreated = await createWorkspaceViaUi(page, "Bench Workspace One");
  const first = firstCreated.host;
  await waitForDistinctBackends(page, [first.id]);
  const oneWorkspaceElectron = await sampleElectronMetrics(app);
  const oneWorkspaceTree = sampleProcessTree(rootPid);

  const firstDraft = "Workspace one unsent planning draft";
  await saveDraft(page, firstDraft);

  // Create Workspace 2
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Create workspace" }).click();
  const secondCreated = await createWorkspaceViaUi(page, "Bench Workspace Two");
  const second = secondCreated.host;
  const bootstraps = await waitForDistinctBackends(page, [first.id, second.id]);

  // Seed realistic spaces/goals/boards into both local workspace backends
  const seedResults: Record<string, unknown> = {};
  for (const b of bootstraps) {
    const label = b.id === "echo:" + first.id ? "Alpha" : "Beta";
    seedResults[label] = await seedLocalWorkspace(b.url, b.token, label);
  }
  await delay(500); // allow SSE snapshots to sync seeded state into renderer

  const secondDraft = "Workspace two unsent review draft";
  await saveDraft(page, secondDraft);

  // Switch to Workspace 1 and put it on Orbit so switches exercise Orbit <-> Board transitions
  await menu(page).click();
  await page.getByRole("menuitem", { name: first.name, exact: true }).click();
  await expectSelected(page, first.id);
  await expectRoute(page, "/echo");
  await page.locator("[data-echo-overview-trigger]:visible").click();
  await expectRoute(page, "/echo/orbit");

  const twoWorkspaceElectron = await sampleElectronMetrics(app);
  const twoWorkspaceTree = sampleProcessTree(rootPid);

  const backend1WS = oneWorkspaceTree.byRole["local-backend-server"]?.workingSetMB ?? 0;
  const backend2WS = twoWorkspaceTree.byRole["local-backend-server"]?.workingSetMB ?? 0;
  const workspaceProvisioning = {
    workspace1CreateMs: firstCreated.createToReadyMs,
    workspace2CreateMs: secondCreated.createToReadyMs,
    seededWorkspaces: seedResults,
    resourceScaling: {
      zeroWorkspaces: {
        processCount: coldOsTree.processCount,
        totalWorkingSetMB: coldOsTree.totalWorkingSetMB,
        totalPrivateMB: coldOsTree.totalPrivateMB,
      },
      oneWorkspace: {
        processCount: oneWorkspaceTree.processCount,
        totalWorkingSetMB: oneWorkspaceTree.totalWorkingSetMB,
        totalPrivateMB: oneWorkspaceTree.totalPrivateMB,
        localBackendServers: oneWorkspaceTree.byRole["local-backend-server"] ?? null,
        electronAppMetrics: oneWorkspaceElectron,
      },
      twoWorkspaces: {
        processCount: twoWorkspaceTree.processCount,
        totalWorkingSetMB: twoWorkspaceTree.totalWorkingSetMB,
        totalPrivateMB: twoWorkspaceTree.totalPrivateMB,
        localBackendServers: twoWorkspaceTree.byRole["local-backend-server"] ?? null,
        electronAppMetrics: twoWorkspaceElectron,
      },
      estimatedPerLocalBackendMB: {
        incrementalTotalWorkingSetMB: round2(
          twoWorkspaceTree.totalWorkingSetMB - oneWorkspaceTree.totalWorkingSetMB,
        ),
        incrementalBackendWorkingSetMB: round2(backend2WS - backend1WS),
        avgBackendWorkingSetMB: round2(backend2WS / 2),
      },
    },
  };
  return { workspaceProvisioning, workspaces: { first, second, firstDraft, secondDraft } };
}
