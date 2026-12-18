import "../../index.css";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  scopedThreadIdentityKey,
  type Action,
  type ActionId,
  type EnvironmentId,
  type IsoDateTime,
  type RunId,
  type Space,
  type SpaceId,
  type ThreadId,
  type WorkerResult,
} from "@echo/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EchoContext, type EchoContextValue } from "../EchoProvider";
import { ChatMarkdown } from "../t3";
import { ReportHistory } from "./ActionReportItems";
import { useActionOrigin, useConversationActionLink, useLeaveAction } from "./useActionOrigin";

const ENV_ID = "env_local" as EnvironmentId;
const SPACE_ID = "space_docs" as SpaceId;
const OTHER_SPACE_ID = "space_other" as SpaceId;
const THREAD_ID = "thr_docs" as ThreadId;
const AT = "2026-12-18T12:00:00.000Z" as IsoDateTime;

function makeSpace(id: SpaceId, name: string, description = ""): Space {
  return {
    id,
    name,
    color: "#2563eb",
    description,
    pinned: false,
    position: 0,
    icon: null,
    createdAt: AT,
    updatedAt: AT,
    status: "active",
    orchestratorThreadId: null,
  };
}

function makeSavedAction(id: string, overrides: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    rank: 1,
    status: "resolved",
    spaceId: SPACE_ID,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    checkId: null,
    createdAt: AT,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `review:${id}`,
    ask: "How should we proceed with publication?",
    kind: "review",
    summary: "Stopped follow-ups for review.",
    options: [{ id: "pause", label: "Pause publication", hint: "Keep drafts internal." }],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    snoozedUntil: null,
    resolvedAt: AT,
    resolvedBy: "user",
    resolution: {
      optionId: "pause",
      stopItems: [{ resultId: "r1", revision: 2, itemIds: ["a", "b", "restarted", "done"] }],
    },
    undo: null,
    ...overrides,
  };
}

function makeReport(
  actionId: ActionId,
  optionLabel: string,
  revision = 4,
  fr = false,
): WorkerResult {
  return {
    id: "r1",
    spaceId: SPACE_ID,
    environmentId: ENV_ID,
    threadId: THREAD_ID,
    runId: "run_1" as RunId,
    title: fr ? "Notes de version" : "Release notes worker",
    summary: fr ? "Brouillon préparé." : "Prepared draft.",
    completedAt: AT,
    handledAt: null,
    attempts: 1,
    outcome: "completed",
    assignmentRevision: 1,
    revision,
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items: [
      {
        id: "a",
        kind: "task",
        text: fr ? "Préparer les notes" : "Prepare release notes",
        canStop: false,
        disposition: { kind: "stopped", reference: actionId, reason: "Stopped", at: AT },
        userDecisions: [
          {
            actionId,
            optionId: "pause",
            label: optionLabel,
            operation: "stop",
            at: AT,
          },
        ],
      },
      {
        id: "b",
        kind: "task",
        text: fr ? "Publier le journal" : "Publish changelog",
        canStop: false,
        dependsOn: ["a"],
        prerequisiteState: {
          status: "stopped",
          stoppedIds: ["a"],
          hasWaiting: false,
          hasReview: false,
        },
        disposition: { kind: "stopped", reference: actionId, reason: "Stopped", at: AT },
        userDecisions: [
          {
            actionId,
            optionId: "pause",
            label: optionLabel,
            operation: "stop",
            at: AT,
          },
        ],
      },
      {
        id: "restarted",
        kind: "task",
        text: fr ? "Vérifier les liens" : "Verify links",
        canStop: true,
        userDecisions: [
          {
            actionId,
            optionId: "pause",
            label: optionLabel,
            operation: "stop",
            at: AT,
          },
          {
            actionId,
            optionId: "pause",
            label: optionLabel,
            operation: "restart",
            at: AT,
          },
        ],
      },
      {
        id: "done",
        kind: "task",
        text: fr ? "Archiver le paquet" : "Build archive",
        canStop: false,
        disposition: { kind: "verification", reference: "chk_1", reason: "Verified", at: AT },
        userDecisions: [
          {
            actionId,
            optionId: "pause",
            label: optionLabel,
            operation: "stop",
            at: AT,
          },
        ],
      },
    ],
  };
}

function makeContext({
  actions,
  spaces = [makeSpace(SPACE_ID, "Docs"), makeSpace(OTHER_SPACE_ID, "Other")],
  rpc = vi.fn().mockResolvedValue({ results: [] }),
  mutate = vi.fn().mockResolvedValue({ restarted: 2 }),
}: {
  readonly actions: readonly Action[];
  readonly spaces?: readonly Space[];
  readonly rpc?: EchoContextValue["rpc"];
  readonly mutate?: EchoContextValue["mutate"];
}): EchoContextValue {
  const state: EchoClientState = {
    ...emptyEchoState(),
    hydrated: true,
    spaces: new Map(spaces.map((space) => [space.id, space])),
    actions: new Map(actions.map((action) => [action.id, action])),
    threadAssignments: new Map([
      [
        scopedThreadIdentityKey(ENV_ID, THREAD_ID),
        {
          environmentId: ENV_ID,
          threadId: THREAD_ID,
          spaceId: SPACE_ID,
          source: "bind",
          revision: 1,
        },
      ],
    ]),
  };
  return {
    activeHostEnvironmentId: ENV_ID,
    status: "connected",
    state,
    getState: () => state,
    rpc,
    mutate,
    refreshSnapshot: vi.fn().mockResolvedValue(undefined),
    retryConnection: vi.fn().mockResolvedValue(undefined),
  } as unknown as EchoContextValue;
}

function Provider({
  value,
  children,
}: {
  readonly value: EchoContextValue;
  readonly children: ReactNode;
}) {
  return <EchoContext value={value}>{children}</EchoContext>;
}

it.each([
  ["/echo/orchestrator", null, "/echo/actions/act_root_en"],
  ["/echo/orbit", null, "/echo/orbit/actions/act_root_en"],
  ["/echo/spaces/space_docs/orchestrator", SPACE_ID, "/echo/actions/act_root_en"],
])(
  "opens a prefilled user-confirmed restart review from %s without silent mutations and preserves return scope",
  async (startPath, conversationSpaceId, expectedPath) => {
    const saved = makeSavedAction("act_root_en");
    const liveReport = makeReport(saved.id, "Pause publication", 4, false);
    const rpc = vi.fn().mockResolvedValue({ results: [liveReport] });
    const mutate = vi.fn().mockResolvedValue({ restarted: 2 });
    const ctx = makeContext({ actions: [saved], rpc, mutate });
    const linkParams = new URLSearchParams({ reportReview: "restart" });
    linkParams.append("item", "r1/b");
    linkParams.append("item", "r1/restarted");
    linkParams.append("item", "r1/done");
    linkParams.append("item", "moved_report/secret_item");
    const markdown = `[Review restart](/echo/actions/${saved.id}?${linkParams.toString()})`;

    function Harness() {
      const openLink = useConversationActionLink(conversationSpaceId);
      const origin = useActionOrigin();
      const leave = useLeaveAction();
      if (origin) {
        return (
          <div>
            <button type="button" onClick={() => leave(origin, false)}>
              Return to conversation
            </button>
            <ReportHistory client={ctx} action={saved} canOperate />
          </div>
        );
      }
      return (
        <div onClickCapture={openLink}>
          <ChatMarkdown text={markdown} cwd={undefined} renderInsights={false} />
        </div>
      );
    }

    await using screen = await render(
      <Provider value={ctx}>
        <Harness />
      </Provider>,
      { router: startPath },
    );

    await screen.getByRole("link", { name: "Review restart" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe(expectedPath);
    const origin = screen.router?.state.location.state.echoAction?.origin;
    expect(origin?.spaceId).toBe(SPACE_ID);
    expect(origin?.returnTo?.href).toBe(startPath);
    expect(origin?.returnTo?.conversationSpaceId).toBe(conversationSpaceId);

    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Review items to restart")).toBeVisible();
    await expect
      .element(
        dialog.getByText(
          "3 requested items are no longer stopped and were excluded from this selection.",
        ),
      )
      .toBeVisible();
    // Moved/private coordinates must never appear in the UI.
    await expect.element(dialog.getByText(/secret_item|moved_report/)).not.toBeInTheDocument();

    // Only Publish changelog is preselected; Prepare release notes is unchecked and surfaced as a prerequisite.
    await expect
      .element(dialog.getByRole("checkbox", { name: "Restart Publish changelog" }))
      .toBeChecked();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Restart Prepare release notes" }))
      .not.toBeChecked();
    await expect
      .element(dialog.getByText("Blocked by stopped prerequisite: Prepare release notes"))
      .toBeVisible();
    // Opening the link must NEVER execute a mutation RPC.
    expect(mutate).not.toHaveBeenCalled();

    // Opt-in inclusion of the stopped prerequisite updates the count before confirmation.
    await dialog.getByRole("button", { name: "Include prerequisite" }).click();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Restart Prepare release notes" }))
      .toBeChecked();
    expect(mutate).not.toHaveBeenCalled();

    await dialog.getByRole("button", { name: "Review restart (2)" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect.element(confirm.getByText("Restart 2 items?")).toBeVisible();
    expect(mutate).not.toHaveBeenCalled();

    await confirm.getByRole("button", { name: "Restart 2 items" }).click();
    await expect.poll(() => mutate.mock.calls.length).toBe(1);
    expect(mutate).toHaveBeenCalledWith(ECHO_RPC_METHODS.orchestratorRestartReportItems, {
      spaceId: SPACE_ID,
      actionId: saved.id,
      optionId: "pause",
      selections: [{ resultId: "r1", revision: 4, itemIds: ["a", "b"] }],
    });
    await expect.element(dialog).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Return to conversation" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe(startPath);
  },
);

it("localizes restart review in French and denies cross-Space deep links without leaking", async () => {
  const savedFr = makeSavedAction("act_fr", {
    ask: "Comment poursuivre la publication ?",
    summary: "Les tâches suivantes ont été arrêtées.",
    options: [
      { id: "pause", label: "Mettre la publication en pause", hint: "Garder en brouillon." },
    ],
    resolution: {
      optionId: "pause",
      locale: "fr",
      stopItems: [{ resultId: "r1", revision: 2, itemIds: ["a", "b", "done"] }],
    },
  });
  const otherSpaceAction = makeSavedAction("act_other_space", {
    spaceId: OTHER_SPACE_ID,
    threadId: null,
  });
  const liveReport = makeReport(savedFr.id, "Mettre la publication en pause", 6, true);
  const rpc = vi.fn().mockResolvedValue({ results: [liveReport] });
  const mutate = vi.fn().mockResolvedValue({ restarted: 2 });
  const ctx = makeContext({
    actions: [savedFr, otherSpaceAction],
    spaces: [
      makeSpace(SPACE_ID, "Documentation", "Guide de publication en français"),
      makeSpace(OTHER_SPACE_ID, "Secret"),
    ],
    rpc,
    mutate,
  });

  const md = [
    `[Autre espace](/echo/actions/${otherSpaceAction.id}?reportReview=restart)`,
    `[Vérifier la relance](/echo/actions/${savedFr.id}?reportReview=restart&item=r1%2Fb&item=r1%2Fdone)`,
  ].join("\n\n");

  function FrenchSpaceHarness() {
    const openLink = useConversationActionLink(SPACE_ID);
    const origin = useActionOrigin();
    if (origin) return <ReportHistory client={ctx} action={savedFr} canOperate />;
    return (
      <div onClickCapture={openLink}>
        <ChatMarkdown text={md} cwd={undefined} renderInsights={false} />
      </div>
    );
  }

  await using screen = await render(
    <Provider value={ctx}>
      <FrenchSpaceHarness />
    </Provider>,
    { router: `/echo/spaces/${SPACE_ID}/orchestrator` },
  );

  // Cross-Space link is denied: stays on current route with zero RPCs.
  await screen.getByRole("link", { name: "Autre espace" }).click();
  expect(screen.router?.state.location.pathname).toBe(`/echo/spaces/${SPACE_ID}/orchestrator`);
  expect(rpc).not.toHaveBeenCalled();

  // Same-Space French deep link opens localized review dialog.
  await screen.getByRole("link", { name: "Vérifier la relance" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Examiner la relance des éléments")).toBeVisible();
  await expect.element(dialog.getByText("Preuve enregistrée")).toBeVisible();
  await expect.element(dialog.getByText(/Reprise confirmée plus tard/)).toBeVisible();
  await expect
    .element(
      dialog.getByText("1 élément demandé n’est plus à l’arrêt et a été exclu de cette sélection."),
    )
    .toBeVisible();
  await expect
    .element(dialog.getByText("Bloqué par un prérequis à l’arrêt : Préparer les notes"))
    .toBeVisible();

  await dialog.getByRole("button", { name: "Inclure le prérequis" }).click();
  await dialog.getByRole("button", { name: "Vérifier la relance (2)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByRole("button", { name: "Relancer 2 éléments" })).toBeVisible();
  await confirm.getByRole("button", { name: "Relancer 2 éléments" }).click();
  await expect.poll(() => mutate.mock.calls.length).toBe(1);
});

it("enforces read-only permission, stale revision guard, single-open close, and plain-link no-auto-RPC", async () => {
  const saved = makeSavedAction("act_guards");
  const rev4 = makeReport(saved.id, "Pause publication", 4, false);
  const rev5 = makeReport(saved.id, "Pause publication", 5, false);

  // 1. Plain action link (no reportReview) must NOT open review dialog or run any RPC.
  const plainRpc = vi.fn().mockResolvedValue({ results: [rev4] });
  const plainCtx = makeContext({ actions: [saved], rpc: plainRpc });
  await using plainScreen = await render(
    <Provider value={plainCtx}>
      <ReportHistory client={plainCtx} action={saved} canOperate />
    </Provider>,
    { router: `/echo/actions/${saved.id}` },
  );
  expect(plainRpc).not.toHaveBeenCalled();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await plainScreen.unmount();

  // 2. Read-only user sees permission notice, zero checked boxes, and no confirm button.
  const readOnlyRpc = vi.fn().mockResolvedValue({ results: [rev4] });
  const readOnlyMutate = vi.fn();
  const readOnlyCtx = makeContext({ actions: [saved], rpc: readOnlyRpc, mutate: readOnlyMutate });
  await using readOnlyScreen = await render(
    <Provider value={readOnlyCtx}>
      <ReportHistory client={readOnlyCtx} action={saved} canOperate={false} />
    </Provider>,
    { router: `/echo/actions/${saved.id}?reportReview=restart&item=r1%2Fb` },
  );
  const roDialog = page.getByRole("dialog");
  await expect
    .element(roDialog.getByText("You need permission to operate this workspace to restart items."))
    .toBeVisible();
  await expect
    .element(roDialog.getByRole("checkbox", { name: "Restart Publish changelog" }))
    .not.toBeChecked();
  await expect
    .element(roDialog.getByRole("button", { name: /Review restart/ }))
    .not.toBeInTheDocument();
  expect(readOnlyMutate).not.toHaveBeenCalled();
  await readOnlyScreen.unmount();

  // 3. Revision change while dialog is open blocks confirmation until outdated checks are cleared,
  //    and closing consumes the request so rerenders do not reopen it.
  let currentReport = rev4;
  const staleRpc = vi.fn().mockImplementation(async () => ({ results: [currentReport] }));
  const staleMutate = vi.fn().mockRejectedValueOnce(new Error("Revision conflict."));
  const staleCtx = makeContext({ actions: [saved], rpc: staleRpc, mutate: staleMutate });
  await using staleScreen = await render(
    <Provider value={staleCtx}>
      <ReportHistory client={staleCtx} action={saved} canOperate />
    </Provider>,
    { router: `/echo/actions/${saved.id}?reportReview=restart&item=r1%2Fa` },
  );
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByRole("checkbox", { name: "Restart Prepare release notes" }))
    .toBeChecked();
  currentReport = rev5;
  await dialog.getByRole("button", { name: "Review restart (1)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restart 1 item" }).click();
  // Failed commit reloads revision 5; old rev 4 selection becomes outdated and hides Review restart.
  await expect.poll(() => staleMutate.mock.calls.length).toBe(1);
  await expect.poll(() => staleRpc.mock.calls.length).toBe(2);
  await expect
    .element(
      dialog.getByText("Some selected items changed. Review the current list before restarting."),
    )
    .toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: /Review restart/ }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Clear outdated checks" })).toBeVisible();
  // The dialog also has an icon-only Close button. Exercise the visible footer control.
  await dialog.getByText("Close", { exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();

  await staleScreen.rerender(
    <Provider value={staleCtx}>
      <ReportHistory client={staleCtx} action={saved} canOperate />
    </Provider>,
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
