import "../../index.css";
import { emptyEchoState, managedThreadKey } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  linkRemovalReview,
  type EnvironmentId,
  type Goal,
  type GoalCheck,
  type Space,
  type ThreadLink,
} from "@echo/contracts";
import { useState, type ReactNode, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { projectKey } from "../sidebar/internalProjects";
import { toastManager } from "../t3";
import { EchoContext, useEcho, type EchoContextValue } from "../EchoProvider";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";
import type { CheckNavigation } from "./GoalCheckRow";
import { CheckThreadLinkView, threadLinkRead, ThreadFamilyStatus } from "./CheckThreadLink";
import { LinkThreadPicker, ThreadChoiceList } from "./LinkThreadPopover";
import { UnlinkThreadReview } from "./UnlinkThreadButton";
import { ThreadEchoSection } from "./ThreadGoalStrip";
import { CheckDialogs } from "./CheckForms";
import { createCheckEditor, useCheckDrafts } from "./checkEditor";
import { buildCheckContext, type CheckContext } from "./checkContext";
import { useGoalMutations } from "./useGoalMutations";

const environmentId = "master" as EnvironmentId;
const goal = {
  id: "guide",
  title: "Prepare the guide",
  status: "achieved",
  closeMode: "all_checks",
  achievedAt: null,
  spaceId: "handbook",
} as Goal;
const check = {
  id: "examples",
  goalId: goal.id,
  text: "Review examples",
  met: true,
  status: "active",
  decider: "human",
  verifierKind: "none",
  verifierConfig: { kind: "none" },
  proofKind: "attestation",
  proofText: "Compared with the draft.",
  proofAt: null,
  proofBy: "reviewer",
  heldOpen: false,
  lastVerifiedAt: null,
  lastCommandResult: null,
  position: 0,
  expectedProof: null,
  verifierApprovalDigest: null,
} as GoalCheck;
const link = {
  id: "proof",
  checkId: check.id,
  environmentId,
  threadId: "draft-0",
  role: "proof",
  status: "linked",
  createdBy: "user",
  createdAt: "2026-10-10T09:00:00Z",
} as ThreadLink;

const suggested = { ...link, status: "suggested", createdBy: "echo" } as const;
const threadRef = { environmentId, threadId: link.threadId };

function snapshot(
  links: readonly ThreadLink[],
  current = check,
  owner = goal,
): ReturnType<typeof emptyEchoState> {
  const space = {
    id: owner.spaceId,
    status: "active",
    name: "Handbook",
    color: "#123456",
    icon: null,
  } as Space;
  return {
    ...emptyEchoState(),
    status: "connected",
    spaces: new Map([[space.id, space]]),
    goals: new Map([[owner.id, owner]]),
    checks: new Map([[current.id, current]]),
    links: new Map(links.map((l) => [l.id, l])),
  };
}

function fixture(initial = snapshot([link])) {
  const write = vi.fn().mockResolvedValue(undefined);
  const refresh = vi.fn().mockResolvedValue(undefined);
  const value: EchoContextValue = {
    state: initial,
    status: "connected",
    layout: createOrbitLayoutStore(environmentId, new Set([goal.spaceId])),
    isInitialLoading: false,
    error: null,
    activeHostEnvironmentId: environmentId,
    activeHostLabel: "Local",
    activeHostIsRemote: false,
    hostProbes: new Map(),
    localRole: "master",
    refreshHostProbes: vi.fn().mockResolvedValue(undefined),
    rpc: vi.fn(),
    mutate: write,
    refreshSnapshot: refresh,
    retryConnection: vi.fn().mockResolvedValue(undefined),
  };
  return {
    write,
    refresh,
    surface: (children: ReactNode, state = initial) => (
      <EchoContext value={{ ...value, state }}>{children}</EchoContext>
    ),
  };
}

type FamilyRead = ComponentProps<typeof ThreadFamilyStatus>;

function GoalThread({
  ctx,
  association,
  navigate = vi.fn(),
  allowed = true,
  phase = "connected",
  familyRead = "settled",
  retryFamily = vi.fn(),
}: {
  ctx: CheckContext;
  association?: ThreadLink;
  navigate?: CheckNavigation["navigate"];
  allowed?: boolean;
  phase?: string;
  familyRead?: FamilyRead["status"];
  retryFamily?: FamilyRead["retry"];
}) {
  const { state } = useEcho();
  const mutations = useGoalMutations();
  const [preview, setPreview] = useState(false);
  const context = { ...ctx, state };
  const read = threadLinkRead(
    { link: association ?? link, context, preview },
    { phase, granted: allowed, denied: !allowed },
  );
  return (
    <UnlinkThreadReview>
      <div
        data-goal-check-id={check.id}
        tabIndex={-1}
        data-family={read.family ? (read.shell ? "loaded" : "pending") : "off"}
        data-transcript={read.target ? "open" : "off"}
      >
        {association && (
          <CheckThreadLinkView
            link={association}
            check={state.checks.get(check.id)!}
            context={context}
            mutations={mutations}
            navigate={navigate}
            preview={preview}
            togglePreview={() => setPreview((value) => !value)}
            retry={retryFamily}
            read={read}
            status="live"
            error={null}
            excerpt={read.target ? "I checked the introduction." : null}
            missing={<ThreadFamilyStatus status={familyRead} retry={retryFamily} />}
          />
        )}
      </div>
    </UnlinkThreadReview>
  );
}

function context(count: number) {
  const state = {
    ...emptyEchoState(),
    goals: new Map([[goal.id, goal]]),
    checks: new Map([[check.id, check]]),
  };
  const ctx = buildCheckContext(state, goal.spaceId, [], []);
  ctx.envNames.set(environmentId, "Personal");
  for (let i = 0; i < count; i++) {
    const thread = {
      id: "draft-" + i,
      environmentId,
      projectId: "repo-" + i,
      title: "Draft review",
      updatedAt: link.createdAt,
      branch: "main",
      deletedAt: null,
      archivedAt: null,
    } as CheckContext["linkableThreads"][number];
    ctx.linkableThreads.push(thread);
    ctx.threadShellMap.set(managedThreadKey(environmentId, thread.id), thread);
    const key = projectKey(environmentId, thread.projectId);
    ctx.spaceMemberKeys.add(key);
    ctx.t3ProjectLookup.set(key, {
      title: i === count - 1 ? "Handbook" : "Tutorial " + i,
    } as Parameters<CheckContext["t3ProjectLookup"]["set"]>[1]);
  }
  return ctx;
}

it("paginates duplicate titles, keeps the selected role and links the last project once", async () => {
  const onLink = vi.fn().mockResolvedValue(true);
  await using view = await render(
    <LinkThreadPicker disabled={false}>
      {(close) => (
        <ThreadChoiceList
          close={close}
          readable={new Set([environmentId])}
          context={context(25)}
          checkId={check.id}
          disabled={false}
          existingThreadKeys={new Set()}
          onLink={onLink}
        />
      )}
    </LinkThreadPicker>,
  );
  await view.getByRole("button", { name: "Link thread" }).click();
  await expect.element(page.getByText("Showing 24 of 25 matches")).toBeVisible();
  await page.getByText("Proof", { exact: true }).click();
  await page.getByRole("button", { name: "Show 1 more" }).click();
  const last = page.getByRole("button", { name: /Draft review.*Handbook/u });
  await expect.element(last).toHaveFocus();
  await expect.element(page.getByText("Showing 25 of 25 matches")).toBeVisible();
  const search = page.getByRole("textbox", { name: "Find a thread" });
  await search.fill("missing");
  await expect.element(page.getByText("Showing 0 of 0 matches")).toBeVisible();
  await search.fill("Handbook");
  await expect.element(page.getByText("Showing 1 of 1 match")).toBeVisible();
  await expect.element(search).toHaveFocus();
  await last.click();
  expect(onLink).toHaveBeenCalledExactlyOnceWith({
    checkId: check.id,
    environmentId,
    threadId: "draft-24",
    role: "proof",
  });
});

it.each([false, true])(
  "confirms proof removal, restores focus on Escape and blocks double delivery (from thread=%s)",
  async (fromThread) => {
    const native = fixture();
    using toast = vi.spyOn(toastManager, "add");
    const pending = Promise.withResolvers<{
      removed: boolean;
      clearedProof: boolean;
      reopenedGoal: boolean;
    }>();
    native.write.mockReturnValue(pending.promise);
    await using view = await render(
      native.surface(
        fromThread ? (
          <ThreadEchoSection threadRef={threadRef} />
        ) : (
          <GoalThread ctx={context(1)} association={link} />
        ),
      ),
    );
    if (fromThread) await view.getByRole("button", { name: "Link another goal" }).click();
    const trigger = view.getByRole("button", { name: /Unlink/u });
    await trigger.click();
    await expect
      .element(page.getByText(/marks the check unmet and reopens the Goal/u))
      .toBeVisible();
    await expect.element(page.getByText("Compared with the draft.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    expect(native.write).not.toHaveBeenCalled();
    await trigger.click();
    const confirm = page.getByRole("button", { name: "Unlink and mark unmet" });
    await confirm.click();
    await expect.element(confirm).toBeDisabled();
    expect(native.write).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.linksRemove, {
      linkId: link.id,
      review: linkRemovalReview(link, check, goal),
    });
    pending.resolve({ removed: true, clearedProof: true, reopenedGoal: true });
    await expect.poll(() => toast.mock.calls[0]?.[0].title).toBe("Proof unlinked · Goal reopened");
  },
);

it("blocks a stale confirmation until the newest proof is reviewed, then refreshes on a rejected write", async () => {
  const native = fixture();
  using toast = vi.spyOn(toastManager, "add");
  native.write.mockRejectedValueOnce(new Error("Review the latest evidence."));
  await using view = await render(
    native.surface(<GoalThread ctx={context(1)} association={link} />),
  );
  await view.getByRole("button", { name: "Unlink" }).click();
  const changed = { ...check, proofText: "A newer note." };
  await view.rerender(
    native.surface(<GoalThread ctx={context(1)} association={link} />, snapshot([link], changed)),
  );
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "This link, check or Goal changed. Review the latest details before unlinking.",
    );
  const confirm = page.getByRole("button", { name: "Unlink and mark unmet" });
  await expect.element(confirm).toBeDisabled();
  expect(native.write).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Review changes" }).click();
  await expect.element(page.getByText("A newer note.")).toBeVisible();
  await confirm.click();
  expect(native.write).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.linksRemove, {
    linkId: link.id,
    review: linkRemovalReview(link, changed, goal),
  });
  await expect.poll(() => toast.mock.calls[0]?.[0].type).toBe("error");
  expect(native.refresh).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "keeps a removed link's confirmation open and restores focus outside the vanished row (from thread=%s)",
  async (fromThread) => {
    const native = fixture();
    await using view = await render(
      native.surface(
        fromThread ? (
          <ThreadEchoSection threadRef={threadRef} />
        ) : (
          <GoalThread ctx={context(1)} association={link} />
        ),
      ),
    );
    if (fromThread) await view.getByRole("button", { name: "Link another goal" }).click();
    await view.getByRole("button", { name: /Unlink/ }).click();
    await view.rerender(
      native.surface(
        fromThread ? <ThreadEchoSection threadRef={threadRef} /> : <GoalThread ctx={context(1)} />,
        snapshot([]),
      ),
    );
    await expect.element(page.getByText("Link no longer available")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Unlink and mark unmet" }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Close" }).click();
    await expect
      .poll(
        () =>
          document.activeElement?.closest(
            fromThread ? "[data-echo-thread-details-section]" : "[data-goal-check-id]",
          )?.isConnected,
      )
      .toBe(true);
    expect(native.write).not.toHaveBeenCalled();
  },
);

it("keeps the family loaded after preview and exposes only authorized evidence while reviewing untitled threads", async () => {
  const native = fixture(snapshot([suggested]));
  const navigate = vi.fn();
  const retryFamily = vi.fn();
  const row = (ctx: CheckContext, familyRead: FamilyRead["status"] = "settled", allowed = true) =>
    native.surface(
      <GoalThread
        ctx={ctx}
        association={suggested}
        navigate={navigate}
        familyRead={familyRead}
        retryFamily={retryFamily}
        allowed={allowed}
      />,
    );
  await using view = await render(row(context(0), "pending"));
  await expect.element(view.getByText("Loading thread…")).toBeVisible();
  expect(view.container.querySelector("[data-family=pending]")).not.toBeNull();
  expect(view.container.textContent).not.toContain(link.threadId);
  const accept = view.getByRole("button", { name: "Link as proof" });
  await expect.element(accept).toBeDisabled();
  await view.rerender(row(context(0), "failed"));
  await view.getByRole("button", { name: "Retry loading thread" }).click();
  expect(retryFamily).toHaveBeenCalledOnce();
  const loaded = context(1);
  const key = managedThreadKey(environmentId, link.threadId);
  loaded.threadShellMap.set(key, { ...loaded.threadShellMap.get(key)!, title: link.threadId });
  await view.rerender(row(loaded));
  await expect
    .element(view.getByRole("button", { name: "Open thread Untitled thread" }))
    .toBeVisible();
  await expect.element(view.getByText(/Handbook.*Proof suggested by Echo/u)).toBeVisible();
  await expect.element(accept).toBeDisabled();
  expect(view.container.querySelector("[data-transcript=off]")).not.toBeNull();
  await view.getByRole("button", { name: "Preview" }).click();
  await expect.element(view.getByText(/No reason supplied/u)).toBeVisible();
  await expect.element(view.getByText(/I checked the introduction/u)).toBeVisible();
  await expect.element(accept).toBeEnabled();
  await view.getByRole("button", { name: "Hide preview" }).click();
  expect(view.container.querySelector("[data-family=loaded]")).not.toBeNull();
  expect(view.container.querySelector("[data-transcript=off]")).not.toBeNull();
  await view.rerender(row(context(1)));
  await view.getByRole("button", { name: /Open thread.*Draft review/u }).click();
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: threadRef }));
  await view.getByRole("button", { name: "Preview" }).click();
  await view.rerender(row(context(1), "settled", false));
  expect(view.container.textContent).not.toContain("Handbook");
  expect(view.container.textContent).not.toContain("I checked");
  expect(view.container.textContent).toContain("Access unavailable");
  expect(view.container.querySelector("[data-family=off]")).not.toBeNull();
  await expect.element(accept).toBeDisabled();
  expect(native.write).not.toHaveBeenCalled();
});

it.each(["offline", "denied", "missing"])(
  "dismisses an unavailable suggestion once without reading or accepting the thread (%s)",
  async (reason) => {
    const native = fixture(snapshot([suggested]));
    const pending = Promise.withResolvers<void>();
    native.write.mockReturnValue(pending.promise);
    await using view = await render(
      native.surface(
        <GoalThread
          ctx={context(0)}
          association={suggested}
          phase={reason === "offline" ? "offline" : "connected"}
          allowed={reason !== "denied"}
        />,
      ),
    );
    await expect.element(view.getByRole("button", { name: "Link as proof" })).toBeDisabled();
    const dismiss = view.getByRole("button", { name: "Dismiss" });
    await dismiss.click();
    await expect.element(dismiss).toBeDisabled();
    expect(view.container.querySelector("[data-transcript=off]")).not.toBeNull();
    expect(native.write).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.linksDismissSuggestion, {
      linkId: link.id,
      role: "proof",
    });
    pending.resolve();
    await expect.element(dismiss).toBeEnabled();
  },
);

it("the thread picker explicitly changes role before accepting a proof suggestion and refreshes on conflict", async () => {
  const native = fixture(snapshot([suggested], check, { ...goal, status: "active" }));
  using toast = vi.spyOn(toastManager, "add");
  native.write.mockRejectedValueOnce(new Error("Already decided"));
  await using view = await render(native.surface(<ThreadEchoSection threadRef={threadRef} />));
  await view.getByRole("button", { name: "Link to a goal" }).click();
  await view.getByRole("button", { name: "Switch to proof" }).click();
  expect(native.write).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Link as proof" }).click();
  await expect.poll(() => native.refresh.mock.calls.length).toBe(1);
  expect(native.write).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.linksAcceptSuggestion, {
    linkId: link.id,
    role: "proof",
  });
  await expect.poll(() => toast.mock.calls[0]?.[0].type).toBe("error");
});

it("retains a failed proof note for retry and never submits a changed target", async () => {
  const current = { ...check, met: false, proofKind: null, proofText: null, proofBy: null };
  const initial = context(0);
  const ctx = { ...initial, state: { ...initial.state, checks: new Map([[check.id, current]]) } };
  const native = fixture(snapshot([], current));
  native.write.mockRejectedValueOnce(new Error("Offline"));
  function Editor({ context }: { context: CheckContext }) {
    const mutations = useGoalMutations();
    const editor = createCheckEditor(goal, useCheckDrafts(goal.id), context, mutations);
    return (
      <>
        <button type="button" onClick={() => editor.openProofNote(current)}>
          Write
        </button>
        <CheckDialogs editor={editor} isPending={mutations.isPending} />
      </>
    );
  }
  await using view = await render(native.surface(<Editor context={ctx} />));
  await view.getByText("Write").click();
  const note = page.getByRole("textbox", { name: /Proof note/u });
  await note.fill("Checked each example.");
  await page.getByRole("button", { name: "Mark met" }).click();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeEnabled();
  await expect.element(note).toHaveValue("Checked each example.");
  await expect.element(note).toHaveFocus();
  await view.rerender(
    native.surface(
      <Editor
        context={{
          ...ctx,
          state: {
            ...ctx.state,
            checks: new Map([[check.id, { ...current, expectedProof: "Other evidence" }]]),
          },
        }}
      />,
    ),
  );
  await expect.element(page.getByText(/This check changed/u)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeDisabled();
  expect(native.write).toHaveBeenCalledOnce();
});
