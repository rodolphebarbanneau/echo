import "../../index.css";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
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
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EchoContext, type EchoContextValue } from "../EchoProvider";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";
import { SidebarProvider } from "../t3";
import { OrbitActionStage } from "../orbit/OrbitActionStage";
import type { OrbitMetrics, OrbitWorldModel } from "../orbit/orbitTypes";
import { ActionView } from "./ActionView";
import { ActionDetailSurface, ActionsSurface } from "./ActionsSurface";
import { ReportItemsDialog, useHostReportDecision } from "./ActionReportItems";
import { decisionReports } from "./reportItems";
import { useActionRule } from "./useActionRule";
import { useActionOptionPick } from "./useActionOptionPick";

const review: Action = {
  id: "review" as ActionId,
  spaceId: "team" as SpaceId,
  checkId: null,
  environmentId: null,
  threadId: null,
  source: "orchestrator",
  sourceRef: null,
  dedupeKey: "work",
  kind: "review",
  rank: 1,
  ask: "Which milestones should we keep?",
  summary: "",
  options: [
    { id: "first", label: "Keep the first" },
    { id: "all", label: "Keep all" },
  ],
  steps: [],
  recommendation: null,
  evidence: [],
  effect: null,
  payloadDigest: null,
  status: "open",
  snoozedUntil: null,
  resolvedBy: null,
  resolution: null,
  undo: null,
  createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
  resolvedAt: null,
};

function report(id: string, revision = 1) {
  return {
    id,
    revision,
    spaceId: review.spaceId,
    environmentId: "master",
    threadId: "worker",
    title: "Next steps",
    completedAt: review.createdAt,
    items: [
      {
        id: "follow-up",
        kind: "task",
        canStop: true,
        text: id,
        disposition: { kind: "blocked", reference: review.id },
      },
    ],
  };
}

function fixture() {
  const rpc = vi.fn();
  const submit = vi.fn().mockResolvedValue(true);
  const state = emptyEchoState();
  function Picker({
    action = review,
    host = "master",
    background = false,
    disabled = false,
  }: {
    action?: Action;
    host?: string;
    background?: boolean;
    disabled?: boolean;
  }) {
    const rule = useActionRule(true);
    const picker = useHostReportDecision(
      {
        activeHostEnvironmentId: host as EnvironmentId,
        state,
        status: "connected",
        rpc,
        mutate: vi.fn(),
      },
      true,
      { action, submit, disabled, background, validateRule: rule.validateRuleSelection },
    );
    const options = useActionOptionPick({
      action,
      asking: false,
      disabled: disabled || picker.disabled,
      automation: "running",
      delay: 0,
      onChoose: picker.onChoose,
    });
    return (
      <>
        <label>
          <input
            type="checkbox"
            checked={rule.saveRule}
            onChange={(e) => rule.onSaveRuleChange(e.target.checked)}
          />
          Save rule
        </label>
        {rule.saveRule && (
          <input
            ref={rule.ruleInputRef}
            aria-label="Rule"
            aria-invalid={rule.ruleError}
            value={rule.ruleText}
            onChange={(e) => rule.onRuleTextChange(e.target.value)}
          />
        )}
        <button
          type="button"
          disabled={disabled || picker.disabled}
          onClick={() => options.pickOptionWithBeat("first")}
        >
          Choose
        </button>
        <button
          type="button"
          onClick={() => {
            picker.onChoose(action, "first");
            picker.onChoose(action, "all");
          }}
        >
          Rapid choices
        </button>
        {picker.controls}
      </>
    );
  }
  return { Picker, rpc, submit };
}

it("reads on choice, includes late siblings and requires explicit confirmation with the current version", async () => {
  const { Picker, rpc, submit } = fixture();
  const first = report("Site review");
  rpc.mockResolvedValueOnce({ results: [first], reportVersion: "before", reportItemCount: 1 });
  await using screen = await render(<Picker />);
  const choose = screen.getByRole("button", { name: "Choose" });
  expect(rpc).not.toHaveBeenCalled();
  await choose.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("checkbox", { name: first.id })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  rpc.mockResolvedValueOnce({
    results: [first, report("Late task")],
    reportVersion: "current",
    reportItemCount: 2,
  });
  await choose.click();
  await expect.element(dialog.getByRole("checkbox", { name: "Late task" })).not.toBeChecked();
  await expect.element(dialog.getByText("0 of 2 selected to stop")).toBeVisible();
  expect(rpc).toHaveBeenLastCalledWith(ECHO_RPC_METHODS.orchestratorWork, {
    spaceId: review.spaceId,
    actionId: review.id,
  });
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Select all" }).click();
  await dialog.getByRole("checkbox", { name: first.id }).click();
  await dialog.getByRole("button", { name: "Save and stop 1 item" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    {
      optionId: "first",
      stopItems: [{ resultId: "Late task", revision: 1, itemIds: ["follow-up"] }],
    },
    { reportVersion: "current", answerOnly: false },
  );
});

it("checks an empty response at commit, then presents new work if the host reports a conflict", async () => {
  const { Picker, rpc, submit } = fixture();
  const pending = Promise.withResolvers<unknown>();
  rpc
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ results: [report("Late link")], reportVersion: "updated" });
  submit.mockResolvedValueOnce(false);
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Rapid choices" }).click();
  expect(rpc).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  pending.resolve({ results: [], reportVersion: "empty", reportItemCount: 0 });
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("checkbox", { name: "Late link" })).not.toBeChecked();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    { optionId: "first" },
    { reportVersion: "empty", answerOnly: false },
  );
  await dialog.getByRole("button", { name: "Save answer only" }).click();
  expect(submit).toHaveBeenLastCalledWith(
    review,
    { optionId: "first" },
    { reportVersion: "updated", answerOnly: true },
  );
});

it("offers retry for failed and incomplete lookups and never interprets either as an empty answer", async () => {
  const { Picker, rpc, submit } = fixture();
  rpc
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce({ results: [], reportVersion: "partial", reportItemCount: 1 })
    .mockResolvedValueOnce({
      results: [{ ...report("Archived"), assignmentRevision: 7 }],
      reportVersion: "missing-owner",
    });
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  const retry = dialog.getByRole("button", { name: "Retry" });
  await retry.click();
  await retry.click();
  await expect.element(dialog.getByText(/Couldn't verify all follow-ups/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Save answer only" }).click();
  // The host responded, so even this explicit fallback checks the returned version.
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    { optionId: "first" },
    { reportVersion: "missing-owner", answerOnly: true },
  );
});

it("offers an explicit answer without a version only when the report read failed", async () => {
  const { Picker, rpc, submit } = fixture();
  rpc.mockRejectedValue(new Error("network"));
  const saving = Promise.withResolvers<boolean>();
  submit.mockReturnValueOnce(saving.promise);
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Save answer only" }).click();
  await expect.element(dialog.getByRole("button", { name: "Retry" })).toBeDisabled();
  saving.resolve(true);
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    { optionId: "first" },
    { reportVersion: undefined, answerOnly: true },
  );
});

it("returns to the original choice after an empty save fails without retrying the answer", async () => {
  const { Picker, rpc, submit } = fixture();
  rpc.mockResolvedValue({ results: [], reportVersion: "empty", reportItemCount: 0 });
  submit.mockResolvedValue(false);
  await using screen = await render(<Picker />);
  const choose = screen.getByRole("button", { name: "Choose" });
  await choose.click();
  await expect.poll(() => rpc.mock.calls.length).toBe(2);
  await expect.element(choose).toBeEnabled();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(submit).toHaveBeenCalledOnce();
});

it("discards a late empty lookup after cancellation, navigation, a host change or moving to the background", async () => {
  const { Picker, rpc, submit } = fixture();
  await using screen = await render(<Picker />);
  const choose = screen.getByRole("button", { name: "Choose" });
  for (const changed of [
    null,
    { action: { ...review, id: "next" as ActionId } },
    { action: { ...review, summary: "A new condition" } },
    {
      action: {
        ...review,
        recommendation: { optionId: "first", rationale: "Updated", suggestedRule: "Keep one." },
      },
    },
    { disabled: true },
    { host: "other" },
    { background: true },
  ]) {
    const late = Promise.withResolvers<unknown>();
    rpc.mockReturnValueOnce(late.promise);
    await choose.click();
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await expect.element(cancel).toBeVisible();
    if (changed) await screen.rerender(<Picker {...changed} />);
    else await cancel.click();
    await screen.rerender(<Picker />);
    late.resolve({ results: [], reportVersion: "old" });
    await late.promise;
    await expect.element(choose).toBeEnabled();
  }
  expect(submit).not.toHaveBeenCalled();
});

it("validates a blank rule before collecting checks and preserves unchanged selections on failed saves", async () => {
  const { Picker, rpc, submit } = fixture();
  const first = report("Keep this selection");
  const edited = report("Recheck this selection");
  const work = { results: [first, edited], reportVersion: "initial" };
  rpc
    .mockResolvedValueOnce(work)
    .mockResolvedValueOnce(work)
    .mockResolvedValueOnce({ results: [first, report(edited.id, 2)], reportVersion: "updated" });
  submit.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  await using screen = await render(<Picker />);
  await screen.getByRole("checkbox", { name: "Save rule" }).click();
  const rule = screen.getByRole("textbox", { name: "Rule" });
  await rule.fill("  ");
  const choose = screen.getByRole("button", { name: "Choose" });
  await choose.click();
  await expect.element(rule).toHaveAttribute("aria-invalid", "true");
  await expect.element(rule).toHaveFocus();
  expect(rpc).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  await rule.fill("Use this same schedule.");
  await choose.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Select all" }).click();
  const save = dialog.getByRole("button", { name: "Save and stop 2 items" });
  await save.click();
  await expect.element(dialog.getByText(/Follow-ups refreshed/)).toBeVisible();
  await expect.element(dialog.getByRole("checkbox", { name: first.id })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: edited.id })).toBeChecked();
  await save.click();
  await expect.element(dialog.getByRole("checkbox", { name: first.id })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: edited.id })).not.toBeChecked();
  const stopOne = dialog.getByRole("button", { name: "Save and stop 1 item" });
  await expect.element(stopOne).toBeDisabled();
  await dialog.getByRole("button", { name: "Clear outdated checks" }).click();
  await stopOne.click();
  expect(submit).toHaveBeenLastCalledWith(
    review,
    {
      optionId: "first",
      stopItems: [{ resultId: first.id, revision: 1, itemIds: ["follow-up"] }],
    },
    { reportVersion: "updated", answerOnly: false },
  );
});

it("accepts a suggested rule and the keyboard path without silently stopping items", async () => {
  const { Picker, rpc, submit } = fixture();
  const action = {
    ...review,
    recommendation: {
      optionId: "first",
      rationale: "Weekly",
      suggestedRule: "Keep a weekly reminder.",
    },
  };
  rpc.mockResolvedValue({ results: [report("First")], reportVersion: "v1" });
  await using screen = await render(<Picker action={action} />);
  await screen.getByRole("checkbox", { name: "Save rule" }).click();
  screen.getByRole("button", { name: "Choose" }).element().focus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("checkbox", { name: "First" })).not.toBeChecked();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Save answer only" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    { optionId: "first" },
    { reportVersion: "v1", answerOnly: true },
  );
});

const GUIDE_SPACE_ID = "team" as SpaceId;
const OTHER_SPACE_ID = "other_space" as SpaceId;
const HOST_ENV_ID = "master" as EnvironmentId;
const GUIDE_THREAD_ID = "guide-worker" as ThreadId;
const GUIDE_CREATED_AT = "2026-12-16T10:00:00.000Z" as IsoDateTime;
const GUIDE_RESOLVED_AT = "2026-12-16T10:05:00.000Z" as IsoDateTime;
const GUIDE_RESTARTED_AT = "2026-12-16T10:20:00.000Z" as IsoDateTime;

function makeGuideAction(id: string, overrides: Partial<Action> = {}): Action {
  return {
    id: id as ActionId,
    spaceId: GUIDE_SPACE_ID,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `guide:${id}`,
    kind: "review",
    rank: 1,
    ask: "How should we handle the guide?",
    summary: "Keep it internal or plan a public edition.",
    options: [
      { id: "internal", label: "Keep the guide internal" },
      { id: "public", label: "Plan a public edition" },
    ],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: GUIDE_CREATED_AT,
    resolvedAt: null,
    ...overrides,
  };
}

function makeGuideReport(
  items: WorkerResult["items"],
  overrides: { readonly revision?: number; readonly assignmentRevision?: number } = {},
): WorkerResult {
  return {
    id: "guide-report",
    revision: overrides.revision ?? 2,
    spaceId: GUIDE_SPACE_ID,
    environmentId: HOST_ENV_ID,
    threadId: GUIDE_THREAD_ID,
    runId: "guide-run" as RunId,
    title: "Guide follow-ups",
    completedAt: GUIDE_CREATED_AT,
    handledAt: null,
    attempts: 0,
    summary: "",
    outcome: "blocked",
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items,
    ...(overrides.assignmentRevision !== undefined
      ? { assignmentRevision: overrides.assignmentRevision }
      : {}),
  };
}

function createEchoSurfaceContext({
  actions,
  rpc = vi.fn().mockResolvedValue({ results: [] }),
  mutate = vi.fn().mockResolvedValue({}),
  status = "connected",
  configureState,
}: {
  readonly actions: readonly Action[];
  readonly rpc?: EchoContextValue["rpc"];
  readonly mutate?: EchoContextValue["mutate"];
  readonly status?: EchoClientState["status"];
  readonly configureState?: (state: EchoClientState) => EchoClientState;
}): EchoContextValue {
  const space: Space = {
    id: GUIDE_SPACE_ID,
    name: "Docs",
    color: "#3b82f6",
    description: "",
    pinned: false,
    position: 0,
    icon: null,
    status: "active",
    orchestratorThreadId: null,
    createdAt: GUIDE_CREATED_AT,
    updatedAt: GUIDE_CREATED_AT,
  };
  const baseState: EchoClientState = {
    ...emptyEchoState(),
    hello: {
      serverVersion: "0.1.0-alpha.16",
      apiVersion: 1,
      capabilities: [],
      masterEnvironmentId: HOST_ENV_ID,
      permissions: [AuthOrchestrationOperateScope],
      revision: 1,
    },
    status,
    hydrated: true,
    spaces: new Map([[space.id, space]]),
    actions: new Map(actions.map((item) => [item.id, item])),
  };
  const state = configureState ? configureState(baseState) : baseState;
  return {
    state,
    layout: createOrbitLayoutStore(HOST_ENV_ID, new Set([space.id])),
    status,
    isInitialLoading: false,
    error: null,
    activeHostEnvironmentId: HOST_ENV_ID,
    activeHostLabel: "Local",
    activeHostIsRemote: false,
    hostProbes: new Map(),
    localRole: "master",
    refreshHostProbes: vi.fn().mockResolvedValue(undefined),
    rpc,
    mutate,
    refreshSnapshot: vi.fn().mockResolvedValue(undefined),
    retryConnection: vi.fn().mockResolvedValue(undefined),
  };
}

function EchoSurfaceProvider({
  value,
  children,
}: {
  readonly value: EchoContextValue;
  readonly children: ReactNode;
}) {
  return (
    <EchoContext value={value}>
      <SidebarProvider>{children}</SidebarProvider>
    </EchoContext>
  );
}

const ORBIT_WORLD: OrbitWorldModel = {
  spaces: [],
  spacesById: new Map(),
  looseSpace: null,
  clusters: [],
  openActions: [],
  snoozedActions: [],
  pastActions: [],
  totalWorkingThreads: 0,
  totalOpenActions: 0,
  totalSnoozedActions: 0,
  isEmptyRoot: false,
  hostName: "Local",
  headline: "Docs",
  headlineSub: null,
  headlineLinks: [],
};

const ORBIT_METRICS: OrbitMetrics = {
  W: 1200,
  H: 800,
  turn: false,
  small: false,
  u: 10,
  k: 1,
};

it("shows three distinct live preview lines before committing and distinguishes read failure from zero stops", async () => {
  const open = makeGuideAction("preview-live");
  const linkedReport = makeGuideReport([
    {
      id: "preview",
      kind: "task",
      text: "Prepare public preview",
      canStop: true,
      disposition: {
        kind: "blocked",
        reference: open.id,
        reason: "Waiting",
        at: GUIDE_CREATED_AT,
      },
    },
    {
      id: "links",
      kind: "task",
      text: "Check internal links",
      canStop: true,
      disposition: {
        kind: "blocked",
        reference: open.id,
        reason: "Waiting",
        at: GUIDE_CREATED_AT,
      },
    },
  ]);

  await using screen = await render(
    <ReportItemsDialog
      action={open}
      optionLabel="Keep the guide internal"
      reports={decisionReports(emptyEchoState(), open, [linkedReport])}
      disabled={false}
      close={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Keep the guide internal")).toBeVisible();
  await expect
    .element(
      dialog.getByText(
        /Queue this decision for the coordinator\. No automated operation is attached\./,
      ),
    )
    .toBeVisible();
  await expect
    .element(
      dialog.getByText(
        /No follow-ups stopped\. Leave “Prepare public preview” and “Check internal links” eligible/,
      ),
    )
    .toBeVisible();

  await dialog.getByRole("checkbox", { name: "Prepare public preview" }).click();
  await expect
    .element(
      dialog.getByText(
        /Stop reminders and retries for “Prepare public preview”\. Leave “Check internal links” eligible\./,
      ),
    )
    .toBeVisible();

  await dialog.getByRole("checkbox", { name: "Check internal links" }).click();
  await expect
    .element(
      dialog.getByText(
        /Stop reminders and retries for “Prepare public preview” and “Check internal links”\./,
      ),
    )
    .toBeVisible();

  await dialog.getByRole("checkbox", { name: "Prepare public preview" }).click();
  await expect
    .element(
      dialog.getByText(
        /Stop reminders and retries for “Check internal links”\. Leave “Prepare public preview” eligible\./,
      ),
    )
    .toBeVisible();

  await screen.rerender(
    <ReportItemsDialog
      action={open}
      optionLabel="Keep the guide internal"
      reports={[]}
      disabled={false}
      retry={vi.fn()}
      close={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
  await expect
    .element(dialog.getByText(/Current linked follow-ups couldn't be verified/))
    .toBeVisible();
});

it("shows pending impact and written-reply preview for open ordinary reviews in full Actions, side panel, and Orbit", async () => {
  const open = makeGuideAction("open-impact");
  const context = createEchoSurfaceContext({ actions: [open] });

  await using fullScreen = await render(
    <EchoSurfaceProvider value={context}>
      <ActionView selectedActionId={open.id} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(
      fullScreen.getByText(
        /Queue your decision for the coordinator\. No automated operation is attached\./,
      ),
    )
    .toBeVisible();
  await fullScreen.getByRole("textbox", { name: "Answer in your own words" }).fill("Keep internal");
  await expect
    .element(
      fullScreen.getByText(
        /Queue this reply for the coordinator\. No automated operation is attached\./,
      ),
    )
    .toBeVisible();
  await expect
    .element(
      fullScreen.getByText(
        /No follow-ups stopped\. Choose an option to review linked follow-ups\./,
      ),
    )
    .toBeVisible();

  await using sideScreen = await render(
    <EchoSurfaceProvider value={context}>
      <ActionDetailSurface actionId={open.id} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(
      sideScreen.getByText(
        /Queue your decision for the coordinator\. No automated operation is attached\./,
      ),
    )
    .toBeVisible();

  await using orbitScreen = await render(
    <EchoSurfaceProvider value={context}>
      <OrbitActionStage
        action={open}
        world={ORBIT_WORLD}
        metrics={ORBIT_METRICS}
        background={false}
        onOpenSpace={vi.fn()}
        onOpenGoal={vi.fn()}
        onOpenThread={vi.fn()}
      />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(
      orbitScreen.getByText(
        /Queue your decision for the coordinator\. No automated operation is attached\./,
      ),
    )
    .toBeVisible();
});

it("distinguishes written reply, answer-only, one stop, several stops, and live restarts across Actions → By you, full Actions, side panel, and Orbit", async () => {
  const written = makeGuideAction("written", {
    ask: "Written review",
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: { note: "Keep the guide internal" },
  });
  const answerOnly = makeGuideAction("answer-only", {
    ask: "Answer-only review",
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: { optionId: "internal" },
  });
  const oneStopped = makeGuideAction("one-stopped", {
    ask: "One-stop review",
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 1, itemIds: ["preview"] }],
    },
  });
  const twoStopped = makeGuideAction("two-stopped", {
    ask: "Two-stop review",
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 1, itemIds: ["preview", "links"] }],
    },
  });

  // 1. Actions → By you distinguishes all four saved answers cleanly.
  const listContext = createEchoSurfaceContext({
    actions: [written, answerOnly, oneStopped, twoStopped],
  });
  await using listScreen = await render(
    <EchoSurfaceProvider value={listContext}>
      <ActionsSurface spaceId={GUIDE_SPACE_ID} filter="by_you" onSelectAction={vi.fn()} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(listScreen.getByText("Written reply saved · No follow-ups stopped"))
    .toBeVisible();
  await expect.element(listScreen.getByText("Answer saved · No follow-ups stopped")).toBeVisible();
  await expect.element(listScreen.getByText("Answer saved · 1 follow-up stopped")).toBeVisible();
  await expect.element(listScreen.getByText("Answer saved · 2 follow-ups stopped")).toBeVisible();

  // 2. Full Actions: written reply shows receipt without querying orchestratorWork.
  const writtenRpc = vi.fn();
  await using writtenScreen = await render(
    <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [written], rpc: writtenRpc })}>
      <ActionView selectedActionId={written.id} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(writtenScreen.getByText("Written reply saved · No follow-ups stopped"))
    .toBeVisible();
  await expect
    .element(writtenScreen.getByText(/No follow-ups stopped by this answer\./))
    .toBeVisible();
  expect(writtenRpc).not.toHaveBeenCalled();

  // 3. Side panel: answer-only shows zero confirmed stops and lists still-eligible linked items.
  const answerOnlyRpc = vi.fn().mockResolvedValue({
    results: [
      makeGuideReport([
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: true,
          linkedToDecision: true,
        },
        {
          id: "links",
          kind: "task",
          text: "Check internal links",
          canStop: true,
          linkedToDecision: true,
        },
      ]),
    ],
  });
  await using answerOnlyScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({ actions: [answerOnly], rpc: answerOnlyRpc })}
    >
      <ActionDetailSurface actionId={answerOnly.id} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(answerOnlyScreen.getByText("Answer saved · No follow-ups stopped"))
    .toBeVisible();
  await expect
    .element(answerOnlyScreen.getByText(/No follow-ups stopped by this answer\./))
    .toBeVisible();
  await expect
    .element(answerOnlyScreen.getByText(/Coordinator execution is not confirmed here\./))
    .toBeVisible();
  await expect.element(answerOnlyScreen.getByText(/Prepare public preview/)).toBeVisible();

  // 4. Full Actions: 1 explicit stop, then restart via ReportHistory updates receipt in place,
  // retaining "Stopped with this answer" and showing "Restarted later" separately.
  let restarted = false;
  const liveRpc = vi.fn().mockImplementation(async () => ({
    results: [
      makeGuideReport(
        [
          {
            id: "preview",
            kind: "task",
            text: "Prepare public preview",
            canStop: restarted,
            ...(restarted
              ? {}
              : {
                  disposition: {
                    kind: "stopped",
                    reference: oneStopped.id,
                    reason: "The user stopped this item.",
                    at: GUIDE_RESOLVED_AT,
                  },
                }),
            userDecisions: [
              {
                actionId: oneStopped.id,
                optionId: "internal",
                label: "Keep the guide internal",
                operation: "stop",
                phase: "initial",
                at: GUIDE_RESOLVED_AT,
              },
              ...(restarted
                ? [
                    {
                      actionId: oneStopped.id,
                      optionId: "internal",
                      label: "Keep the guide internal",
                      operation: "restart" as const,
                      phase: "later" as const,
                      at: GUIDE_RESTARTED_AT,
                    },
                  ]
                : []),
            ],
          },
          {
            id: "links",
            kind: "task",
            text: "Check internal links",
            canStop: true,
            linkedToDecision: true,
          },
        ],
        { revision: restarted ? 3 : 2 },
      ),
    ],
  }));
  const liveMutate = vi.fn().mockImplementation(async () => {
    restarted = true;
    return { revision: 3 };
  });
  await using stopScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [oneStopped],
        rpc: liveRpc,
        mutate: liveMutate,
      })}
    >
      <ActionView selectedActionId={oneStopped.id} />
    </EchoSurfaceProvider>,
  );
  await expect.element(stopScreen.getByText("Answer saved · 1 follow-up stopped")).toBeVisible();
  await expect.element(stopScreen.getByText(/Prepare public preview/)).toBeVisible();
  await expect.element(stopScreen.getByText(/Stopped with this answer/)).toBeVisible();
  await expect.element(stopScreen.getByText(/Check internal links/)).toBeVisible();

  await stopScreen.getByRole("button", { name: "Report items and stop history" }).click();
  const historyDialog = page.getByRole("dialog");
  await historyDialog.getByRole("button", { name: "Restart Prepare public preview" }).click();
  await historyDialog.getByText("Close", { exact: true }).click();

  await expect.element(stopScreen.getByText("Answer saved · 1 follow-up stopped")).toBeVisible();
  await expect.element(stopScreen.getByText(/Stopped with this answer/)).toBeVisible();
  await expect.element(stopScreen.getByText(/Restarted later/)).toBeVisible();

  // 5. Orbit: after reload, shows the confirmed restarted receipt without reopening the thread,
  // even for a read-only viewer without operate permissions.
  await using orbitScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [oneStopped],
        rpc: liveRpc,
        configureState: (state) => ({
          ...state,
          hello: state.hello ? { ...state.hello, permissions: [] } : null,
        }),
      })}
    >
      <OrbitActionStage
        action={oneStopped}
        world={ORBIT_WORLD}
        metrics={ORBIT_METRICS}
        background={false}
        onOpenSpace={vi.fn()}
        onOpenGoal={vi.fn()}
        onOpenThread={vi.fn()}
      />
    </EchoSurfaceProvider>,
  );
  await expect.element(orbitScreen.getByText("Answer saved · 1 follow-up stopped")).toBeVisible();
  await expect.element(orbitScreen.getByText(/Prepare public preview/)).toBeVisible();
  await expect.element(orbitScreen.getByText(/Stopped with this answer/)).toBeVisible();
  await expect.element(orbitScreen.getByText(/Restarted later/)).toBeVisible();

  // 6. Side panel: several explicit stops list every confirmed stopped item name.
  const twoStoppedRpc = vi.fn().mockResolvedValue({
    results: [
      makeGuideReport([
        {
          id: "preview",
          kind: "task",
          text: "Prepare public preview",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: twoStopped.id,
            reason: "Stopped",
            at: GUIDE_RESOLVED_AT,
          },
          userDecisions: [
            {
              actionId: twoStopped.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: GUIDE_RESOLVED_AT,
            },
          ],
        },
        {
          id: "links",
          kind: "task",
          text: "Check internal links",
          canStop: false,
          disposition: {
            kind: "stopped",
            reference: twoStopped.id,
            reason: "Stopped",
            at: GUIDE_RESOLVED_AT,
          },
          userDecisions: [
            {
              actionId: twoStopped.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: GUIDE_RESOLVED_AT,
            },
          ],
        },
      ]),
    ],
  });
  await using twoStopScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({ actions: [twoStopped], rpc: twoStoppedRpc })}
    >
      <ActionDetailSurface actionId={twoStopped.id} />
    </EchoSurfaceProvider>,
  );
  await expect
    .element(twoStopScreen.getByText("Answer saved · 2 follow-ups stopped"))
    .toBeVisible();
  await expect.element(twoStopScreen.getByText(/Prepare public preview/)).toBeVisible();
  await expect.element(twoStopScreen.getByText(/Check internal links/)).toBeVisible();
});

it("keeps the saved decision visible on read failure, respects access changes, and never renders a receipt on failed submission", async () => {
  // 1. Read failure on answer-only keeps decision visible and distinguishes unknown status from zero stops.
  const answerOnly = makeGuideAction("read-fail", {
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: { optionId: "internal" },
  });
  const flakyRpc = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [] });
  await using failScreen = await render(
    <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [answerOnly], rpc: flakyRpc })}>
      <ActionDetailSurface actionId={answerOnly.id} />
    </EchoSurfaceProvider>,
  );
  await expect.element(failScreen.getByText("Keep the guide internal")).toBeVisible();
  await expect
    .element(failScreen.getByText("Answer saved · Follow-up status unavailable"))
    .toBeVisible();
  await expect
    .element(failScreen.getByText(/No follow-ups stopped by this answer\./))
    .not.toBeInTheDocument();
  await failScreen.getByRole("button", { name: "Retry" }).click();
  await expect.element(failScreen.getByText("Answer saved · No follow-ups stopped")).toBeVisible();
  await expect
    .element(failScreen.getByText(/No follow-ups stopped by this answer\./))
    .toBeVisible();

  // 2. Access change (thread moved to another Space) hides the moved task name while keeping confirmed count.
  const movedStop = makeGuideAction("moved-stop", {
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 1, itemIds: ["preview"] }],
    },
  });
  const movedRpc = vi.fn().mockResolvedValue({
    results: [
      makeGuideReport(
        [
          {
            id: "preview",
            kind: "task",
            text: "Confidential preview",
            canStop: false,
            disposition: {
              kind: "stopped",
              reference: movedStop.id,
              reason: "Stopped",
              at: GUIDE_RESOLVED_AT,
            },
            userDecisions: [
              {
                actionId: movedStop.id,
                optionId: "internal",
                label: "Keep the guide internal",
                operation: "stop",
                phase: "initial",
                at: GUIDE_RESOLVED_AT,
              },
            ],
          },
        ],
        { assignmentRevision: 1 },
      ),
    ],
  });
  await using movedScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [movedStop],
        rpc: movedRpc,
        configureState: (state) => ({
          ...state,
          threadAssignments: new Map([
            ...state.threadAssignments,
            [
              scopedThreadIdentityKey(HOST_ENV_ID, GUIDE_THREAD_ID),
              {
                environmentId: HOST_ENV_ID,
                threadId: GUIDE_THREAD_ID,
                spaceId: OTHER_SPACE_ID,
                revision: 9,
                source: "move",
              },
            ],
          ]),
        }),
      })}
    >
      <ActionView selectedActionId={movedStop.id} />
    </EchoSurfaceProvider>,
  );
  await expect.element(movedScreen.getByText("Answer saved · 1 follow-up stopped")).toBeVisible();
  await expect.element(movedScreen.getByText(/no longer accessible in this Space/)).toBeVisible();
  await expect.element(movedScreen.getByText("Confidential preview")).not.toBeInTheDocument();

  // 3. Failed/stale submission leaves the Action open with no saved decision receipt.
  const open = makeGuideAction("stale-submit");
  const failingMutate = vi.fn().mockRejectedValue(new Error("Linked follow-ups changed."));
  const openRpc = vi
    .fn()
    .mockResolvedValue({ results: [], reportVersion: "empty", reportItemCount: 0 });
  await using staleScreen = await render(
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [open],
        rpc: openRpc,
        mutate: failingMutate,
      })}
    >
      <ActionDetailSurface actionId={open.id} />
    </EchoSurfaceProvider>,
  );
  await staleScreen.getByRole("button", { name: "Keep the guide internal" }).click();
  await expect.poll(() => failingMutate.mock.calls.length).toBe(1);
  await expect
    .element(staleScreen.getByRole("region", { name: "Decision receipt" }))
    .not.toBeInTheDocument();
  await expect.element(staleScreen.getByText(/Answer saved ·/)).not.toBeInTheDocument();
});
