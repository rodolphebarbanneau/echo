import "../../index.css";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  ISSUE_DRAFT_OPTION_CONFIRM,
  ISSUE_DRAFT_OPTION_DISMISS,
  issueDraftActionCopy,
  issueDraftEvidenceBlocks,
  parsePublicGitHubRepository,
  type Action,
  type ActionId,
  type EnvironmentId,
  type IsoDateTime,
  type Space,
  type SpaceId,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EchoContext, type EchoContextValue } from "../EchoProvider";
import { OrbitActionStage } from "../orbit/OrbitActionStage";
import { buildOrbitWorldModel } from "../orbit/orbitSelectors";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { SidebarProvider } from "../t3";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { ActionDetailSurface } from "./ActionsSurface";
import { ActionView } from "./ActionView";
import { EvidenceBlocks } from "./EvidenceBlocks";
import { IssueDraftPanel } from "./IssueDraftPanel";
import { presentActionForDisplay } from "./actionLocale";

const NOW = "2026-12-18T12:00:00.000Z" as IsoDateTime;

it("uses the app fallback only when no conversation signal was recorded, then pins history", () => {
  const { conversationLocale: _signal, ...draft } = makeDraftAction("en");
  const fr = presentActionForDisplay(draft, { appLanguage: "fr" });
  expect(fr.ask).toContain("Vérifier le brouillon");
  expect(fr.optionLabel(draft.options[1]!)).toBe("Ne pas publier");
  expect(
    presentActionForDisplay({ ...draft, conversationLocale: "en" }, { appLanguage: "fr" }).locale,
  ).toBe("en");
  for (const optionId of ["confirm_published", "dismiss"]) {
    const saved: Action = {
      ...draft,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId, locale: "fr" },
    };
    expect(presentActionForDisplay(saved, { appLanguage: "en" }).ask).toBe(fr.ask);
  }
});

it("previews the account, selects only explicit posts and cancels without writing", async () => {
  const draft = makeDraftAction("fr");
  const mutate = vi.fn();
  const context = draftContext(draft, mutate);
  const items = [0, 1].map((index) => ({
    actionId: draft.id,
    index,
    approval: "proof" + index,
    title: "Report " + index,
    body: "Public text " + index,
    match: null,
    duplicates: [],
    url: null,
    status: "pending",
    detail: null,
  }));
  const review = { repository: draft.sourceRef, account: "alice", problem: null, items };
  const rpc = vi
    .fn()
    .mockImplementation(async (method: string) =>
      method === ECHO_RPC_METHODS.actionsIssueAttempts ? [] : review,
    );
  mutate.mockResolvedValue({
    ...review,
    items: [items[0], { ...items[1], status: "verified", url: draft.sourceRef + "/issues/2" }],
  });
  await using screen = await render(
    <EchoContext value={{ ...context, rpc }}>
      <IssueDraftPanel action={draft} disabled={false} locale="fr" onChoose={vi.fn()} />
    </EchoContext>,
  );
  expect(rpc).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsIssueAttempts, {
    actionId: draft.id,
  });
  const open = screen.getByRole("button", { name: "Vérifier le compte et les doublons" });
  await open.click();
  await expect.element(screen.getByText(/@alice/)).toBeVisible();
  await screen.getByRole("checkbox", { name: "Report 0" }).click();
  await screen.getByRole("button", { name: "Annuler" }).click();
  expect(mutate).not.toHaveBeenCalled();
  await open.click();
  await screen.getByRole("checkbox", { name: "Report 1" }).click();
  await screen.getByRole("button", { name: "Publier sur GitHub (1)" }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsIssueSubmit, {
    actionId: draft.id,
    related: false,
    locale: "fr",
    selection: [{ actionId: draft.id, index: 1, approval: "proof1", operation: "publish" }],
  });
});

it("recovers an uncertain post on open without contacting GitHub or starting another submission", async () => {
  const action = makeDraftAction("en");
  const mutate = vi.fn();
  const url = "https://github.com/rodolphebarbanneau/echo/issues/123";
  const rpc = vi.fn().mockResolvedValue([{ index: 0, url }]);
  await using screen = await render(
    <EchoContext value={{ ...draftContext(action, mutate), rpc }}>
      <IssueDraftPanel action={action} disabled={false} locale="en" onChoose={vi.fn()} />
    </EchoContext>,
  );
  await expect.element(screen.getByText(/GitHub may already have received/)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: url })).toHaveAttribute("href", url);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsIssueAttempts, {
    actionId: action.id,
  });
  expect(mutate).not.toHaveBeenCalled();
});

function makeDraftAction(locale: "en" | "fr", redacted = false): Action {
  const repo = parsePublicGitHubRepository("github.com/rodolphebarbanneau/echo")!;
  const copy = issueDraftActionCopy(repo, locale);
  return {
    id: "act_issue_ui" as ActionId,
    spaceId: "spc_1" as SpaceId,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "engine",
    sourceRef: repo.canonical,
    dedupeKey: "issue-draft:spc_1:content:ui",
    kind: "review",
    conversationLocale: locale,
    rank: 18,
    ask: copy.ask,
    summary: copy.summary,
    options: [...copy.options],
    steps: [],
    recommendation: null,
    evidence: [
      ...issueDraftEvidenceBlocks({
        repository: repo,
        title: "Git index lock surfaces generic error",
        body: "Steps to reproduce without private paths.",
        redacted,
        possibleDuplicates: [
          {
            url: "https://github.com/rodolphebarbanneau/echo/issues/17",
            number: 17,
            title: "Git lock handling",
          },
        ],
        locale,
        readAt: NOW,
      }),
    ],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: NOW,
    resolvedAt: null,
  };
}

it("keeps issue evidence literal in history without loading embedded media", async () => {
  const markdown = "![screenshot](https://example.org/report.png)";
  const blocks = makeDraftAction("en").evidence.map((block) =>
    block.kind === "excerpt" ? { ...block, markdown } : block,
  );
  await using screen = await render(<EvidenceBlocks blocks={blocks} issueDraft />);
  await expect.element(screen.getByText(markdown)).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "screenshot" })).not.toBeInTheDocument();
});

it("renders IssueDraftPanel through ActionDecisionPanel with blank GitHub form, duplicate links, and EN/FR copy", async () => {
  const choose = vi.fn();
  await using screen = await render(
    <ActionDecisionPanel
      action={makeDraftAction("en", true)}
      disabled={false}
      decisionLocale="en"
      onChoose={choose}
      onOpenThread={() => {}}
    />,
  );

  await expect.element(screen.getByText("github.com/rodolphebarbanneau/echo")).toBeVisible();
  await expect.element(screen.getByText(/Echo never posts to GitHub automatically/)).toBeVisible();
  await expect.element(screen.getByText(/Sensitive values, local paths/)).toBeVisible();

  const newIssueLink = screen.getByRole("link", { name: "Open blank GitHub issue form" });
  await expect
    .element(newIssueLink)
    .toHaveAttribute("href", "https://github.com/rodolphebarbanneau/echo/issues/new");

  const browseLink = screen.getByRole("link", { name: "Browse existing issues" });
  await expect
    .element(browseLink)
    .toHaveAttribute("href", "https://github.com/rodolphebarbanneau/echo/issues");

  const dupLink = screen.getByRole("link", { name: /#17/ });
  await expect
    .element(dupLink)
    .toHaveAttribute("href", "https://github.com/rodolphebarbanneau/echo/issues/17");

  await screen.getByRole("button", { name: "Do not publish" }).click();
  expect(choose).toHaveBeenCalledExactlyOnceWith(ISSUE_DRAFT_OPTION_DISMISS);
});

it("validates published issue URL against target repository and supports FR localization", async () => {
  const confirm = vi.fn();
  const choose = vi.fn();
  await using screen = await render(
    <IssueDraftPanel
      action={makeDraftAction("fr", false)}
      disabled={false}
      locale="fr"
      onChoose={choose}
      onConfirmPublished={confirm}
    />,
  );

  await expect.element(screen.getByText(/Echo ne publie jamais automatiquement/)).toBeVisible();
  const input = screen.getByLabelText("URL publique du ticket publié");
  const submit = screen.getByRole("button", { name: "Confirmer le ticket publié" });

  await input.fill("ceci n’est pas une URL");
  await submit.click();
  await expect.element(screen.getByText(/Saisissez une URL publique/)).toBeVisible();

  await input.fill("https://github.com/other/repo/issues/9");
  await submit.click();
  expect(confirm).not.toHaveBeenCalled();
  await expect.element(screen.getByRole("alert")).toBeVisible();

  await input.fill("https://github.com/rodolphebarbanneau/echo/issues/55");
  await submit.click();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    "https://github.com/rodolphebarbanneau/echo/issues/55",
  );
});

function draftContext(action: Action, mutate: EchoContextValue["mutate"]): EchoContextValue {
  const host = "local" as EnvironmentId;
  const space: Space = {
    id: action.spaceId!,
    name: "Docs",
    color: "#3b82f6",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    status: "active",
    orchestratorThreadId: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const state: EchoClientState = {
    ...emptyEchoState(),
    hello: {
      serverVersion: "0.1.0-alpha.20",
      apiVersion: 1,
      capabilities: [],
      masterEnvironmentId: host,
      permissions: [AuthOrchestrationOperateScope],
      revision: 1,
    },
    status: "connected",
    hydrated: true,
    spaces: new Map([[space.id, space]]),
    actions: new Map([[action.id, action]]),
  };
  return {
    state,
    layout: createOrbitLayoutStore(host, new Set([space.id])),
    status: state.status,
    isInitialLoading: false,
    error: null,
    activeHostEnvironmentId: host,
    activeHostLabel: "Local",
    activeHostIsRemote: false,
    hostProbes: new Map(),
    localRole: "master",
    refreshHostProbes: vi.fn(),
    rpc: vi
      .fn()
      .mockImplementation(async (method: string) =>
        method === ECHO_RPC_METHODS.actionsIssueAttempts ? [] : { results: [] },
      ),
    mutate,
    refreshSnapshot: vi.fn(),
    retryConnection: vi.fn(),
  };
}

it.each(["full", "side", "orbit"])(
  "shows a single manual draft and blocks generic keyboard choices in the %s view",
  async (surface) => {
    const action = makeDraftAction("en");
    const mutate = vi.fn().mockResolvedValue({
      ...action,
      status: "resolved",
      resolution: { optionId: ISSUE_DRAFT_OPTION_DISMISS },
    });
    const context = draftContext(action, mutate);
    await using screen = await render(
      <EchoContext value={context}>
        <SidebarProvider>
          {surface === "full" ? (
            <ActionView selectedActionId={action.id} />
          ) : surface === "side" ? (
            <ActionDetailSurface actionId={action.id} onDiscussInChat={vi.fn()} />
          ) : (
            <OrbitActionStage
              action={action}
              world={buildOrbitWorldModel(context.state, [], [], [])}
              metrics={{ W: 1200, H: 800, turn: false, small: false, u: 10, k: 1 }}
              background={false}
              onOpenSpace={vi.fn()}
              onOpenGoal={vi.fn()}
              onOpenThread={vi.fn()}
            />
          )}
        </SidebarProvider>
      </EchoContext>,
    );
    const close = screen.getByRole("button", { name: "Do not publish" });
    await expect.element(close).toBeVisible();
    expect(screen.getByText("Steps to reproduce without private paths.").all()).toHaveLength(1);
    await expect
      .element(screen.getByRole("button", { name: "Dismiss", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("12{Enter}");
    expect(mutate).not.toHaveBeenCalled();
    await close.click();
    expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsResolve, {
      actionId: action.id,
      resolution: { optionId: ISSUE_DRAFT_OPTION_DISMISS, locale: "en" },
    });
  },
);

it("rejects a stale dismissal receipt and clears the typed URL on a change of draft", async () => {
  const action = makeDraftAction("fr");
  const mutate = vi.fn().mockResolvedValue({ ...action, status: "dismissed" });
  const context = draftContext(action, mutate);
  const panel = (draft: Action) => (
    <EchoContext value={context}>
      <ActionDecisionPanel
        action={draft}
        disabled={false}
        onChoose={vi.fn()}
        onOpenThread={vi.fn()}
      />
    </EchoContext>
  );
  await using screen = await render(panel(action));
  const input = screen.getByLabelText("URL publique du ticket publié");
  const url = "https://github.com/rodolphebarbanneau/echo/issues/18";
  await input.fill(url);
  await userEvent.keyboard("{Enter}");
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsResolve, {
    actionId: action.id,
    resolution: { optionId: ISSUE_DRAFT_OPTION_CONFIRM, note: url, locale: "fr" },
  });
  await expect.element(screen.getByText(/n’a pas pu confirmer/)).toBeVisible();
  await screen.rerender(panel({ ...action, id: "another" as ActionId }));
  await expect.element(input).toHaveValue("");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
