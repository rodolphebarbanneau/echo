/** Ordered site views, their navigation steps and the evidence expected in each one. */
import type { Page } from "../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts";
import {
  CLARIFICATIONS,
  CONVERSATION,
  ROLLOUT_ASK,
  SETTINGS_ASK,
  WORKERS,
} from "../offline/story/script.ts";

export interface CaptureIds {
  readonly spaces: { readonly loftline: string; readonly kestrel: string };
  readonly goals: { readonly release: string };
  readonly actions: { readonly rollout: string; readonly settings: string };
}

export interface Capture {
  readonly name: string;
  /** Describes the image for someone who cannot see it. */
  readonly alt: string;
  /** One sentence for the page that shows it. */
  readonly caption: string;
  readonly device?: "phone";
  /** Text that must be on screen, which proves the view shows the story and not an empty state. */
  readonly shows: ReadonlyArray<string>;
  /** Limits the image to one region of the page. */
  readonly clip?: string;
  /** The view states this machine's own loopback address, which names no network and no person. */
  readonly loopback?: true;
  readonly open: (page: Page, ids: CaptureIds) => Promise<void>;
}

const visit = (page: Page, path: string) => page.goto(path, { waitUntil: "domcontentloaded" });
const seen = (page: Page, text: string) => page.getByText(text, { exact: false }).first().waitFor();
// What the story's participants say is written once, in offline/story/script.ts. The captures
// wait for those same words, so a change to the story cannot leave a stale check here.
const opening = (text: string) => text.split("\n", 1)[0]!;
const SAID = {
  risk: CONVERSATION.loftlineRisk.ask,
  riskAnswer: opening(CONVERSATION.loftlineRisk.reply),
  rollback: CLARIFICATIONS.rollbackSessions.ask,
  rollbackAnswer: CLARIFICATIONS.rollbackSessions.reply.split(". ", 1)[0] + ".",
  benchmark: WORKERS.benchmark.title,
  benchmarkResult: opening(WORKERS.benchmark.reply),
} as const;
const top = (page: Page) =>
  page
    .locator('[data-action-scroll] [data-slot="scroll-area-viewport"]')
    .first()
    .evaluate((node) => node.scrollTo({ top: 0 }));

async function openOrchestrator(page: Page, ids: CaptureIds) {
  await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/orchestrator");
  await page.locator("[data-echo-orchestrator-chat]").waitFor();
}

export const CAPTURES: ReadonlyArray<Capture> = [
  {
    name: "orbit",
    alt: "Loftline in focus in Orbit, with three pending decisions beside it and five other Spaces in view.",
    caption:
      "Focus a Space to read its pending decisions while keeping the rest of the workspace in sight.",
    shows: ["Loftline", "Kestrel", "Atlas API", "Northstar", "Harbor Docs", "Vesper"],
    open: async (page, ids) => {
      await visit(page, "/echo/orbit");
      const overview = page.locator('[data-orbit-canvas][data-orbit-solo="false"]');
      const loftline = overview.locator(`[data-orbit-space-id="${ids.spaces.loftline}"]`);
      await loftline.locator('.ob-disc [data-space-icon="image"] img').waitFor();
      await loftline.locator(".ob-node-label").click();
      await page.mouse.move(0, 0);
      await loftline
        .locator(`[data-orbit-action-pill="${ids.actions.rollout}"].is-persistent`)
        .waitFor();
    },
  },
  {
    name: "space",
    alt: "The Loftline Space in Orbit, with its two Goals, their checks and the three decisions that wait on the person.",
    caption: "Open a Space to see its Goals, the checks behind them and what is blocking each one.",
    shows: ["Loftline", "Ship Loftline 2.4 with the new renderer"],
    open: async (page, ids) => {
      await visit(page, "/echo/orbit/spaces/" + ids.spaces.loftline);
      await page.locator("[data-orbit-space-view]").waitFor();
    },
  },
  {
    name: "board",
    alt: "The Root Board, a grid of widgets that summarises pending Actions, Goals and recent activity across all Spaces.",
    caption: "The Root Board gathers every Space into one page of widgets.",
    shows: ["Loftline"],
    open: async (page) => {
      await visit(page, "/echo");
      await page.locator("[data-board-grid]").waitFor();
    },
  },
  {
    name: "space-board",
    alt: "The Loftline Space Board with the Space's pending Actions, Goals and workers.",
    caption: "Each Space has its own Board, scoped to that Space's work.",
    shows: ["Loftline", ROLLOUT_ASK],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline);
      await page.locator("[data-board-grid]").waitFor();
    },
  },
  {
    name: "goal",
    alt: "The Goal “Ship Loftline 2.4 with the new renderer” with four checks. Two are met with their proof, one waits on an approval and one is open.",
    caption: "A Goal is done when its checks are met, and every check shows its proof.",
    shows: [
      "Ship Loftline 2.4 with the new renderer",
      "Mean frame time stays under 12 ms on the studio scene",
    ],
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline + "/goals/" + ids.goals.release);
      await seen(page, "Staged rollout approved");
    },
  },
  {
    name: "approval",
    alt: "An approval Action asking whether to start the staged rollout of Loftline 2.4, with a benchmark table comparing versions 2.3 and 2.4 as evidence.",
    caption: "An approval arrives with the evidence behind it and a recommended answer.",
    shows: [ROLLOUT_ASK, "Renderer benchmark, studio scene"],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      await seen(page, "Renderer benchmark, studio scene");
      await top(page);
    },
  },
  {
    name: "questions",
    alt: "A multi-step Action for the Kestrel Space. The first of three questions asks what share of production traffic Loftline 2.4 should take first.",
    caption: "When a decision has several parts, Echo asks them one step at a time.",
    shows: [SETTINGS_ASK, "What share of production traffic should 2.4 take first?"],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.settings);
      await seen(page, "What share of production traffic should 2.4 take first?");
    },
  },
  {
    name: "ask-first",
    alt: "The rollout approval with an Ask first exchange. The person asked what happens to people who are editing during a rollback, and Echo answered before any decision was made.",
    caption: "Ask first lets you question an Action without answering it.",
    shows: [SAID.rollback, SAID.rollbackAnswer],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      const answer = page.getByText(SAID.rollbackAnswer, { exact: false }).first();
      await answer.waitFor();
      await answer.scrollIntoViewIfNeeded();
    },
  },
  {
    name: "orchestrator",
    alt: "A conversation with the Loftline Orchestrator about the riskiest part of shipping 2.4, beside a panel listing the Space's workers, Actions and Goals.",
    caption:
      "Every Space has an Orchestrator you can talk to. It knows the Space's Goals, workers and open decisions.",
    shows: [SAID.risk, SAID.riskAnswer],
    open: async (page, ids) => {
      await openOrchestrator(page, ids);
      await seen(page, SAID.riskAnswer);
    },
  },
  {
    name: "activity",
    alt: "The activity panel of the Loftline Orchestrator, listing what workers and the Orchestrator did, newest first.",
    caption: "Activity records what Echo and its workers did while you were away.",
    shows: ["Activity"],
    open: async (page, ids) => {
      await openOrchestrator(page, ids);
      await seen(page, SAID.riskAnswer);
      await page
        .getByRole("button", { name: /^Activity/u })
        .first()
        .click();
    },
  },
  {
    name: "worker",
    alt: "The thread of a worker that benchmarked the 2.4 renderer, ending in a table of frame times for versions 2.3 and 2.4.",
    caption: "Workers are ordinary threads. Open one to read exactly what it did.",
    shows: [SAID.benchmarkResult],
    open: async (page, ids) => {
      await openOrchestrator(page, ids);
      await page
        .getByRole("button", { name: /^Workers/u })
        .first()
        .click();
      // The conversation and Activity can also mention this worker by name.
      await page
        .locator(
          "[data-echo-orchestrator-right-panel] [data-right-panel-surface-content] li button",
        )
        .getByTitle(SAID.benchmark, { exact: true })
        .click();
      await seen(page, SAID.benchmarkResult);
    },
  },
  {
    name: "edit-board",
    alt: "The Root Board in edit mode. Each widget shows handles to move, resize or remove it.",
    caption: "Boards are yours to arrange. Move, resize and add widgets in edit mode.",
    shows: ["Done"],
    open: async (page) => {
      await visit(page, "/echo");
      await page.locator("[data-board-grid]").waitFor();
      await page.getByRole("button", { name: "Edit the board" }).first().click();
    },
  },
  {
    name: "widget-studio",
    alt: "Widget Studio showing the custom “Release readiness” widget. Its preview counts the checks met and draws one progress bar for each Goal that gates the release.",
    caption: "Widget Studio is where a custom widget is described, built and previewed.",
    shows: ["Release readiness", "Checks met", "Declared capabilities"],
    open: async (page) => {
      await visit(page, "/settings/widgets/release-readiness");
      await seen(page, "Checks met");
      await seen(page, "Declared capabilities");
    },
  },
  {
    name: "environments",
    alt: "The Environments settings page showing the machine this workspace runs on.",
    caption: "Environments lists the machines Echo can run work on.",
    shows: ["Studio workstation"],
    open: async (page) => {
      await visit(page, "/settings/connections");
      await seen(page, "Studio workstation");
    },
  },
  {
    name: "settings",
    alt: "Automation, approval and review controls in the Loftline Space settings.",
    caption: "Each Space carries its own automation policy and learned preferences.",
    shows: ["Automation & approvals", "Always requires approval", "Review"],
    open: async (page, ids) => {
      await visit(page, "/settings/spaces?spaceId=" + ids.spaces.loftline);
      const automation = page
        .locator('[data-space-settings-id="' + ids.spaces.loftline + '"]')
        .getByText("Automation & approvals", { exact: true });
      // The heading goes to the top of the settings pane with a little room above it.
      await automation.evaluate((node) => {
        node.scrollIntoView({ block: "start", behavior: "instant" });
        for (let pane = node.parentElement; pane; pane = pane.parentElement) {
          if (pane.scrollHeight <= pane.clientHeight + 1) continue;
          if (!/auto|scroll/u.test(getComputedStyle(pane).overflowY)) continue;
          pane.scrollBy({ top: -28, behavior: "instant" });
          break;
        }
      });
    },
  },
  {
    name: "workspace",
    alt: "The settings of the Northlight workspace, with its name, the machine that hosts it and the devices that may reach it.",
    caption: "A workspace holds a studio's Spaces, Boards and devices.",
    shows: ["Northlight", "Studio workstation", "Workspace devices"],
    open: async (page) => {
      await visit(page, "/settings/workspaces");
      await page.getByText("Northlight", { exact: true }).first().click();
      await seen(page, "Workspace identity");
    },
  },
  {
    name: "sharing",
    alt: "Sharing and access for the Studio workstation. Network access is off, and one invited device, the Studio tablet, can reach the Northlight workspace.",
    caption:
      "Sharing & access shows which devices can reach a workspace and lets you revoke any of them.",
    shows: ["Sharing & access", "Workspace devices", "Studio tablet"],
    loopback: true,
    open: async (page) => {
      await visit(page, "/settings/access");
      await seen(page, "Studio tablet");
    },
  },
  {
    name: "sidebar",
    alt: "The Loftline sidebar with its Orchestrator card above Actions and Goals.",
    caption: "Open the Space's Orchestrator, answer an Action or check a Goal from the sidebar.",
    shows: ["Orchestrator", "Actions", "Start the staged rollout of Loftline"],
    clip: "[data-app-sidebar]",
    open: async (page, ids) => {
      await visit(page, "/echo/spaces/" + ids.spaces.loftline);
      await page.locator("[data-app-sidebar] [data-sidebar-row^='action:']").first().waitFor();
    },
  },
  {
    name: "mobile",
    alt: "The rollout approval on a phone, with the question, Echo's recommendation and the answers within reach of a thumb.",
    caption: "Decisions fit on a phone, so an approval does not have to wait for a desk.",
    device: "phone",
    shows: [ROLLOUT_ASK],
    open: async (page, ids) => {
      await visit(page, "/echo/actions/" + ids.actions.rollout);
      await seen(page, ROLLOUT_ASK);
      await top(page).catch(() => undefined);
    },
  },
];
