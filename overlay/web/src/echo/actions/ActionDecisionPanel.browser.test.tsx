import "../../index.css";
import { emptyEchoState } from "@echo/client/sync";
import { ECHO_RPC_METHODS } from "@echo/contracts";
import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { ReportHistory, ReportItemsDialog } from "./ActionReportItems";
import { ActionImpactDetails } from "./ActionImpact";
import { SnoozeMenu } from "./SnoozeMenu";
import { initialStepDrafts, stepAnswers, type StepDrafts } from "./actionSteps";
import type { QuestionFacts } from "./WorkerQuestionFacts";
import { StepWizard } from "./StepWizard";
import { useStepWizard } from "./useStepWizard";

const action: Action = {
  id: "handoff" as ActionId,
  spaceId: null,
  checkId: null,
  environmentId: "root" as EnvironmentId,
  threadId: null,
  source: "engine",
  sourceRef: null,
  dedupeKey: "proposal:test",
  kind: "approval",
  rank: 1,
  ask: "Let Echo help?",
  summary: "Verify setup",
  options: [
    { id: "approve", label: "Let Echo help on Laptop", recommended: true },
    { id: "manual", label: "I’ll do it myself" },
    { id: "decline", label: "Decline" },
  ],
  recommendation: { optionId: "approve", rationale: "Suggested" },
  effect: {
    kind: "launch_thread",
    supervisedAssistance: true,
    purpose: "helper",
    environmentId: "root" as EnvironmentId,
    projectId: "test" as ProjectId,
    prompt: "Verify setup",
  },
  status: "open",
  steps: [],
  evidence: [],
  resolution: null,
  resolvedAt: null,
  resolvedBy: null,
  snoozedUntil: null,
  createdAt: "2026-01-01T10:00:00.000Z" as IsoDateTime,
  undo: null,
  payloadDigest: null,
};

it("keeps checkout selection local until Continue and allows cancellation while paused", async () => {
  const picker: Action = {
    ...action,
    spaceId: "team" as SpaceId,
    kind: "input",
    effect: null,
    sourceRef: "request",
    dedupeKey: "launch-picker:request",
    options: [
      { id: "first", label: "Docs · Laptop", hint: "github.com/test/repo · /one" },
      { id: "second", label: "Docs · Laptop", hint: "github.com/test/repo · /two" },
      { id: "cancel", label: "Cancel launch" },
    ],
  };
  const choose = vi.fn();
  const panel = (paused: boolean) => (
    <ActionDecisionPanel
      action={picker}
      disabled={false}
      automation={paused ? "paused" : "running"}
      onChoose={choose}
      onOpenThread={() => {}}
    />
  );
  await using screen = await render(panel(false));
  const next = screen.getByRole("button", { name: "Continue" });
  await expect.element(next).toBeDisabled();
  await screen.getByRole("radio", { name: /Docs · Laptop.*two/ }).click();
  expect(choose).not.toHaveBeenCalled();
  await next.click();
  expect(choose).toHaveBeenCalledExactlyOnceWith("second");
  await screen.rerender(panel(true));
  await expect.element(next).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel launch" }).click();
  expect(choose).toHaveBeenLastCalledWith("cancel");
});

it("hides snooze and change-time menus for supervised assistance, even when opened by a shortcut", async () => {
  const pick = vi.fn();
  await using screen = await render(
    <SnoozeMenu action={action} disabled={false} onSelectPreset={pick} />,
  );
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await screen.rerender(
    <SnoozeMenu
      action={{ ...action, status: "snoozed" }}
      open
      triggerLabel="Change time"
      disabled={false}
      onSelectPreset={pick}
    />,
  );
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(pick).not.toHaveBeenCalled();
});

it("keeps every report item unchecked until the person selects its exact row", async () => {
  const spaceId = "project" as SpaceId;
  const review: Action = {
    ...action,
    spaceId,
    kind: "review",
    source: "orchestrator",
    effect: null,
    options: [{ id: "stop", label: "Stop" }],
  };
  const submit = vi.fn();
  const report = {
    id: "report",
    revision: 3,
    spaceId,
    environmentId: action.environmentId!,
    threadId: "worker" as ThreadId,
    runId: "run" as RunId,
    title: "Release checklist",
    completedAt: action.createdAt,
    handledAt: null,
    attempts: 0,
    summary: "",
    outcome: "blocked",
    truncated: false,
    checkIds: [],
    changes: [],
    verification: [],
    evidence: [],
    items: ["Check access", "Check billing"].map((text, index) => ({
      id: String(index),
      kind: "task" as const,
      text,
      canStop: true,
      disposition: {
        kind: "blocked",
        reference: review.id,
        at: review.createdAt,
        reason: "Waiting",
      },
    })),
  };
  await using screen = await render(
    <ReportItemsDialog
      action={review}
      optionLabel="Stop"
      reports={[report]}
      close={vi.fn()}
      disabled={false}
      onSubmit={submit}
    />,
  );
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByRole("button", { name: "Continue without stopping" }))
    .toBeVisible();
  await dialog.getByRole("checkbox", { name: /Check billing/ }).click();
  await expect.element(dialog.getByRole("checkbox", { name: /Check access/ })).not.toBeChecked();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("checkbox", { name: /I want to stop/ })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save and stop 1 item" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith([
    { resultId: "report", revision: 3, itemIds: ["1"] },
  ]);

  const restart = vi.fn();
  await screen.rerender(
    <ReportItemsDialog
      key="history"
      action={{
        ...review,
        status: "resolved",
        resolvedBy: "user",
        resolution: { optionId: "stop" },
      }}
      optionLabel="Stop"
      reports={[
        {
          ...report,
          revision: 4,
          items: report.items.map((item) => ({
            ...item,
            canStop: false,
            disposition: { ...item.disposition, kind: "stopped" },
            userDecisions: [
              {
                actionId: review.id,
                optionId: "stop",
                label: "Stop",
                operation: "stop",
                at: review.createdAt,
              },
            ],
          })),
        },
      ]}
      close={vi.fn()}
      disabled={false}
      onSubmit={submit}
      onRestart={restart}
    />,
  );
  await dialog.getByRole("checkbox", { name: "Restart Check access" }).click();
  await dialog.getByRole("button", { name: "Review restart (1)" }).click();
  expect(restart).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restart 1 item" }).click();
  expect(restart).toHaveBeenCalledExactlyOnceWith([
    {
      resultId: "report",
      revision: 4,
      itemIds: ["0"],
    },
  ]);
});

it("loads one fresh report list per view and retries only the selected view", async () => {
  const spaceId = "project" as SpaceId;
  const decision: Action = {
    ...action,
    spaceId,
    source: "orchestrator",
    kind: "review",
    effect: null,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "decline" },
  };
  const report = {
    id: "shared-report",
    spaceId,
    environmentId: action.environmentId,
    threadId: "archived",
    title: "Release checklist",
    completedAt: action.createdAt,
  };
  const linked = {
    id: "blocker",
    text: "Linked blocker",
    kind: "blocker",
    canStop: true,
    disposition: { kind: "blocked", reference: decision.id },
  };
  const sibling = { id: "independent", kind: "task", text: "Older task", canStop: true };
  const pending = Promise.withResolvers<unknown>();
  const returning = Promise.withResolvers<unknown>();
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ results: [{ ...report, revision: 1, items: [linked, sibling] }] })
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(returning.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [{ ...report, revision: 4, items: [sibling] }] })
    .mockResolvedValue({ results: [] });
  const mutate = vi.fn().mockResolvedValue({ revision: 5 });
  const client = {
    state: emptyEchoState(),
    activeHostEnvironmentId: action.environmentId,
    status: "connected" as const,
    rpc,
    mutate,
  };
  await using screen = await render(<ReportHistory action={decision} client={client} canOperate />);
  expect(rpc).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Manage report items" }).click();
  const dialog = page.getByRole("dialog");
  const showOther = dialog.getByRole("button", { name: /Show other pending items/ });
  const loading = dialog.getByText("Loading report items…");
  await expect.element(dialog.getByRole("checkbox", { name: linked.text })).toBeVisible();
  await expect
    .element(dialog.getByRole("checkbox", { name: sibling.text }))
    .not.toBeInTheDocument();

  await showOther.click();
  await expect.element(loading).toBeVisible();
  await dialog.getByRole("button", { name: "Back to linked items" }).click();
  await expect.element(loading).toBeVisible();
  await expect.element(dialog.getByRole("checkbox")).not.toBeInTheDocument();
  returning.resolve({ results: [{ ...report, revision: 3, items: [linked, sibling] }] });
  await expect.element(dialog.getByRole("checkbox", { name: linked.text })).toBeVisible();
  pending.resolve({ results: [{ ...report, revision: 2, items: [sibling] }] });

  await showOther.click();
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect.element(dialog.getByRole("checkbox", { name: sibling.text })).toBeVisible();
  const scope = { actionId: decision.id, spaceId };
  const other = { ...scope, includePending: true };
  expect(rpc.mock.calls).toEqual(
    [scope, other, scope, other, other].map((payload) => [
      ECHO_RPC_METHODS.orchestratorWork,
      payload,
    ]),
  );
  await expect.element(dialog.getByRole("checkbox", { name: linked.text })).not.toBeInTheDocument();
  await dialog.getByRole("checkbox", { name: sibling.text }).click();
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop 1 item" }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.orchestratorControlReportItems, {
    ...scope,
    optionId: "decline",
    operation: "stop",
    resultId: report.id,
    revision: 4,
    itemIds: [sibling.id],
  });
  await expect.element(dialog.getByText("No items are linked to this decision.")).toBeVisible();
});

it("reaches the oldest pending report, refreshes its revision and stops only the selected item", async () => {
  const spaceId = "project" as SpaceId;
  const decision: Action = {
    ...action,
    spaceId,
    source: "orchestrator",
    kind: "review",
    effect: null,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "decline" },
  };
  const report = (index: number, revision = 1) => ({
    id: `report-${index}`,
    revision,
    spaceId,
    environmentId: action.environmentId,
    threadId: "worker",
    title: `Release ${index}`,
    completedAt: action.createdAt,
    items: [{ id: "task", kind: "task", text: `Check release ${index}`, canStop: true }],
  });
  const next = {
    spaceId,
    actionId: decision.id,
    receivedAt: action.createdAt,
    resultId: "report-1",
  };
  const first = {
    results: Array.from({ length: 80 }, (_, i) => report(80 - i)),
    nextPendingCursor: next,
  };
  const tail = Promise.withResolvers<unknown>();
  const refresh = Promise.withResolvers<unknown>();
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ results: [] })
    .mockResolvedValueOnce(first)
    .mockReturnValueOnce(tail.promise)
    .mockReturnValueOnce(refresh.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [report(0, 7)], nextPendingCursor: null })
    .mockResolvedValue({ results: [] });
  const mutate = vi.fn().mockResolvedValue({ revision: 8 });
  const client = {
    state: emptyEchoState(),
    activeHostEnvironmentId: action.environmentId,
    status: "connected" as const,
    rpc,
    mutate,
  };
  await using screen = await render(<ReportHistory action={decision} client={client} canOperate />);
  await screen.getByRole("button", { name: "Manage report items" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Show other pending items/ }).click();
  const older = dialog.getByRole("button", { name: "Older reports" });
  const newer = dialog.getByRole("button", { name: "Newer" });
  await expect.element(older).toBeVisible();
  const latest = dialog.getByRole("checkbox", { name: "Check release 80", exact: true });
  await latest.click();
  await expect.element(older).toBeDisabled();
  await expect.element(dialog.getByRole("checkbox", { name: "Check release 79" })).toBeDisabled();
  await latest.click();
  await older.click();
  await expect.element(dialog.getByText("Loading report items…")).toBeVisible();
  await newer.click();
  await expect.element(dialog.getByText("Loading report items…")).toBeVisible();
  await expect.element(latest).not.toBeInTheDocument();
  tail.resolve({ results: [report(0, 1)], nextPendingCursor: null });
  await tail.promise;
  await expect.element(dialog.getByRole("checkbox")).not.toBeInTheDocument();
  refresh.resolve(first);
  await expect.element(latest).toBeVisible();
  await older.click();
  await dialog.getByRole("button", { name: "Retry" }).click();
  const scope = { spaceId, actionId: decision.id };
  expect(rpc).toHaveBeenLastCalledWith(ECHO_RPC_METHODS.orchestratorWork, {
    ...scope,
    includePending: true,
    pendingCursor: next,
  });
  await expect.element(dialog.getByText("Page 2")).toBeVisible();
  await expect.element(older).toBeDisabled();
  await expect.element(latest).not.toBeInTheDocument();
  await dialog.getByRole("checkbox", { name: "Check release 0" }).click();
  await expect.element(newer).toBeDisabled();
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop 1 item" }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.orchestratorControlReportItems, {
    ...scope,
    optionId: "decline",
    operation: "stop",
    resultId: "report-0",
    revision: 7,
    itemIds: ["task"],
  });
  await expect.element(dialog.getByText("No items are linked to this decision.")).toBeVisible();
  expect(rpc).toHaveBeenLastCalledWith(ECHO_RPC_METHODS.orchestratorWork, scope);
});

it("revalidates only the chosen report at 79, 80 and 81 and after reconnect", async () => {
  const spaceId = "project" as SpaceId;
  const decision: Action = {
    ...action,
    spaceId,
    source: "orchestrator",
    kind: "review",
    effect: null,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "decline" },
  };
  const row = (n: number) => ({
    id: `row-${n}`,
    spaceId,
    revision: 7,
    environmentId: action.environmentId,
    threadId: "worker",
    title: `Release ${n}`,
    completedAt: action.createdAt,
    items: [
      { id: "task", kind: "task", text: `Publish version ${n}`, canStop: true },
      { id: "sibling", kind: "task", text: `Verify version ${n}`, canStop: true },
    ],
  });
  let total = 79;
  let revision = 7;
  const rpc = vi.fn().mockImplementation(async (_method, params) => {
    if (!params.includePending) return { results: [] };
    const results = Array.from({ length: Math.min(total, 80) }, (_, i) => row(total - i));
    return {
      results,
      selectedPendingReport:
        total > 80 && params.selectedPendingId === "row-1" ? { ...row(1), revision } : null,
      nextPendingCursor:
        total > 80
          ? { spaceId, actionId: decision.id, receivedAt: action.createdAt, resultId: "row-2" }
          : null,
    };
  });
  const mutate = vi.fn().mockResolvedValue({ revision: 8 });
  const view = (status: "connected" | "disconnected" = "connected") => (
    <ReportHistory
      action={decision}
      canOperate
      client={{
        activeHostEnvironmentId: action.environmentId,
        state: emptyEchoState(),
        status,
        rpc,
        mutate,
      }}
    />
  );
  await using screen = await render(view());
  await screen.getByRole("button", { name: "Manage report items" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Show other pending items/ }).click();
  const check = dialog.getByRole("checkbox", { name: "Publish version 1", exact: true });
  await check.click();
  total = 80;
  await screen.rerender(view());
  await expect.element(check).toBeChecked();
  await expect.element(dialog.getByText(/Selected on another page/)).not.toBeInTheDocument();
  total = 81;
  await screen.rerender(view());
  await expect.element(dialog.getByText(/Selected on another page/)).toBeVisible();
  await expect.element(check).toBeChecked();
  await screen.rerender(view("disconnected"));
  await expect.element(check).not.toBeInTheDocument();
  await screen.rerender(view());
  await expect.element(check).toBeChecked();
  await expect
    .element(dialog.getByRole("checkbox", { name: "Verify version 1", exact: true }))
    .not.toBeChecked();
  expect(rpc).toHaveBeenLastCalledWith(ECHO_RPC_METHODS.orchestratorWork, {
    spaceId,
    actionId: decision.id,
    includePending: true,
    selectedPendingId: "row-1",
  });
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByText("Publish version 1")).toBeVisible();
  await expect.element(confirm.getByText("Verify version 1")).not.toBeInTheDocument();
  await confirm.getByRole("button", { name: "Stop 1 item" }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.orchestratorControlReportItems, {
    spaceId,
    actionId: decision.id,
    optionId: "decline",
    operation: "stop",
    resultId: "row-1",
    revision: 7,
    itemIds: ["task"],
  });
  total = 79;
  await dialog.getByRole("button", { name: /Show other pending items/ }).click();
  await check.click();
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  total = 81;
  revision = 8;
  await screen.rerender(view());
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Clear outdated checks" })).toBeVisible();
  await expect.element(check).not.toBeChecked();
  expect(mutate).toHaveBeenCalledOnce();
});

it("restarts exactly the confirmed items across linked reports in one request", async () => {
  const spaceId = "project" as SpaceId;
  const decision: Action = {
    ...action,
    spaceId,
    source: "orchestrator",
    kind: "review",
    effect: null,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "decline" },
  };
  const results = [1, 2, 3].map((n) => ({
    id: `report-${n}`,
    spaceId,
    revision: n,
    environmentId: action.environmentId,
    threadId: "worker",
    title: `Report ${n}`,
    completedAt: action.createdAt,
    items: [
      {
        id: "task",
        kind: "task",
        text: `Publication ${n}`,
        canStop: false,
        disposition: { kind: "stopped", reference: decision.id },
        userDecisions: [
          {
            operation: "stop",
            actionId: decision.id,
            optionId: "decline",
            at: action.createdAt,
            label: "Decline",
          },
        ],
      },
    ],
  }));
  const rpc = vi.fn().mockResolvedValue({ results });
  const mutate = vi.fn().mockResolvedValue({ restarted: 2 });
  await using screen = await render(
    <ReportHistory
      action={decision}
      canOperate
      client={{
        activeHostEnvironmentId: action.environmentId,
        state: emptyEchoState(),
        status: "connected",
        rpc,
        mutate,
      }}
    />,
  );
  await screen.getByRole("button", { name: "Manage report items" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Select all stopped items" }).click();
  await dialog.getByRole("checkbox", { name: "Restart Publication 2" }).click();
  await dialog.getByRole("button", { name: "Review restart (2)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByText("Publication 1")).toBeVisible();
  await expect.element(confirm.getByText("Publication 2")).not.toBeInTheDocument();
  await expect.element(confirm.getByText("Publication 3")).toBeVisible();
  await expect.element(confirm.getByText(/does not repeat/)).toBeVisible();
  expect(mutate).not.toHaveBeenCalled();
  await confirm.getByRole("button", { name: "Restart 2 items" }).click();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.orchestratorRestartReportItems, {
    spaceId,
    actionId: decision.id,
    optionId: "decline",
    selections: [
      { resultId: "report-1", revision: 1, itemIds: ["task"] },
      { resultId: "report-3", revision: 3, itemIds: ["task"] },
    ],
  });
});

it("keeps the active view and rechecks the list on reconnect and grouped recovery changes", async () => {
  const spaceId = "project" as SpaceId;
  const decision: Action = {
    ...action,
    spaceId,
    source: "orchestrator",
    kind: "review",
    effect: null,
    status: "resolved",
    resolvedBy: "user",
    resolution: { optionId: "manual" },
  };
  const recovery: Action = {
    ...action,
    id: "recovery" as ActionId,
    spaceId,
    dedupeKey: "worker-recovery:docs",
  };
  const state = emptyEchoState();
  const recovering = { ...state, actions: new Map([[recovery.id, recovery]]) };
  const result = {
    id: "other",
    spaceId,
    environmentId: action.environmentId,
    threadId: "archived",
    revision: 2,
    title: "Review notes",
    completedAt: action.createdAt,
    items: [{ id: "item", kind: "task", text: "Confirm address", canStop: true }],
  };
  const reconnect = Promise.withResolvers<unknown>();
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ results: [] })
    .mockResolvedValueOnce({ results: [result], nextPendingCursor: null })
    .mockReturnValueOnce(reconnect.promise)
    .mockResolvedValue({ results: [], nextPendingCursor: null });
  const retryConnection = vi.fn().mockResolvedValue(undefined);
  const mutate = vi.fn();
  const view = (status: "connected" | "connecting" | "disconnected", active = true) => (
    <ReportHistory
      action={decision}
      canOperate
      client={{
        activeHostEnvironmentId: action.environmentId,
        state: active ? recovering : state,
        status,
        rpc,
        retryConnection,
        mutate,
      }}
    />
  );
  await using screen = await render(view("connected"));
  await screen.getByRole("button", { name: "Manage report items" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Show other pending items/ }).click();
  const item = dialog.getByRole("checkbox", { name: "Confirm address" });
  await item.click();
  await screen.rerender(view("disconnected"));
  await expect.element(item).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Retry" }).click();
  expect(retryConnection).toHaveBeenCalledOnce();
  await screen.rerender(view("connecting"));
  await expect.element(dialog.getByText("Loading report items…")).toBeVisible();
  await screen.rerender(view("connected"));
  await expect.element(item).not.toBeInTheDocument();
  reconnect.resolve({ results: [result], nextPendingCursor: null });
  await expect.element(item).toBeChecked();
  await screen.rerender(view("connected", false));
  await expect.element(dialog.getByText("No other pending items.")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Back to linked items" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Clear outdated checks" }).click();
  await expect.element(dialog.getByRole("button", { name: "Back to linked items" })).toBeEnabled();
  expect(mutate).not.toHaveBeenCalled();
});

it("shows equal choices without a default and sends only a deliberate decision", async () => {
  const choose = vi.fn();
  await using screen = await render(
    <ActionDecisionPanel
      action={action}
      disabled={false}
      onChoose={choose}
      onOpenThread={vi.fn()}
    />,
  );
  await expect.element(screen.getByRole("group", { name: "Your decision" })).toBeVisible();
  await userEvent.keyboard("1{Enter}");
  expect(choose).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /I’ll do it myself/ }).click();
  expect(choose).toHaveBeenCalledExactlyOnceWith("manual");
});

it("offers both native permission decisions without choosing a default", async () => {
  const choose = vi.fn();
  const permission: Action = {
    ...action,
    source: "t3_request",
    threadId: "worker" as ThreadId,
    effect: null,
    options: [
      { id: "approve", label: "Approve", recommended: true },
      { id: "reject", label: "Reject" },
    ],
  };
  await using screen = await render(
    <ActionDecisionPanel
      action={permission}
      disabled={false}
      onChoose={choose}
      onOpenThread={vi.fn()}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Approve/ })).toBeVisible();
  await userEvent.keyboard("1{Enter}");
  expect(choose).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Reject/ }).click();
  expect(choose).toHaveBeenCalledExactlyOnceWith("reject");
});

it("shows the worker mode and its scope on the launch approval", async () => {
  const effect = {
    kind: "launch_thread",
    environmentId: "root" as EnvironmentId,
    projectId: "test" as ProjectId,
    purpose: "work",
    checkoutDigest: "verified",
    checkoutLabel: "Library · Laptop · github.com/test/repo · /two",
    prompt:
      "Review this change\nBearer hidden-value\n" + "a".repeat(310) + "\n<em>last instruction</em>",
  } as const;
  const approval = (runtimeMode?: "full-access") => (
    <ActionImpactDetails
      environments={new Map()}
      projects={[]}
      threads={[]}
      action={{
        ...action,
        source: "orchestrator",
        effect,
        options: [
          {
            id: "approve",
            label: "Start",
            effect: runtimeMode ? { ...effect, runtimeMode } : effect,
          },
        ],
      }}
    />
  );
  await using screen = await render(approval("full-access"));
  await expect.element(screen.getByText("Full access")).toBeVisible();
  await expect.element(screen.getByText(/Allow commands and edits without prompts/)).toBeVisible();
  await expect.element(screen.getByText(effect.checkoutLabel)).toBeVisible();
  await screen.getByText("Full worker prompt").click();
  await expect.element(screen.getByText(/<em>last instruction<\/em>/)).toBeVisible();
  expect(screen.getByText(/<em>last instruction<\/em>/).element().textContent).toContain(
    "Bearer [redacted]",
  );
  expect(screen.getByText(/<em>last instruction<\/em>/).element().textContent).not.toContain(
    "hidden-value",
  );
  await screen.rerender(approval());
  await expect.element(screen.getByText("Auto-accept edits")).toBeVisible();
});

it("explains restricted rules and still allows declining them", async () => {
  const choose = vi.fn();
  const proposal: Action = {
    ...action,
    effect: null,
    proposal: { kind: "preference", text: "Ask first" },
    options: [
      { id: "approve", label: "Save rule" },
      { id: "decline", label: "Decline" },
    ],
  };
  await using screen = await render(
    <ActionDecisionPanel
      action={proposal}
      disabled={false}
      onChoose={choose}
      onOpenThread={vi.fn()}
    />,
  );
  const approve = screen.getByRole("button", { name: "Save rule", exact: true });
  await expect.element(approve).toBeDisabled();
  await expect
    .element(approve)
    .toHaveAccessibleDescription("Changing Space rules requires access to workspace settings.");
  await screen.getByRole("button", { name: /Decline/ }).click();
  expect(choose).toHaveBeenCalledWith("decline");
});

it("keeps a safe denial available on pause but holds all replies during Stop all", async () => {
  const choose = vi.fn();
  const permission: Action = {
    ...action,
    source: "t3_request",
    threadId: "worker" as ThreadId,
    effect: null,
    options: (["approve", "reject", "cancel"] as const).map((decision) => ({
      id: decision,
      label: decision,
      effect: {
        kind: "answer_request",
        decision,
        environmentId: "root" as EnvironmentId,
        threadId: "worker" as ThreadId,
        source: "t3_request",
        requestId: "req",
      },
    })),
  };
  const renderPanel = (automation: "stopping" | "paused") => (
    <ActionDecisionPanel
      action={permission}
      disabled={false}
      automation={automation}
      onChoose={choose}
      onOpenThread={vi.fn()}
    />
  );
  await using screen = await render(renderPanel("paused"));
  await expect.element(screen.getByRole("button", { name: "approve", exact: true })).toBeDisabled();
  await screen.getByRole("button", { name: "reject", exact: true }).click();
  expect(choose).toHaveBeenCalledWith("reject");
  await expect.element(screen.getByRole("button", { name: "cancel", exact: true })).toBeEnabled();
  await screen.rerender(renderPanel("stopping"));
  await expect.element(screen.getByRole("button", { name: "reject", exact: true })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "cancel", exact: true })).toBeDisabled();
});

it("confirms permanent permission and preserves the exact provider choice", async () => {
  const choose = vi.fn();
  const permission: Action = {
    ...action,
    source: "t3_workflow",
    ask: "Command approval · Release tools",
    summary: "Run the release checks against staging?\n\nNeeded for the rollout.",
    threadId: "worker" as ThreadId,
    effect: null,
    evidence: [
      {
        kind: "command",
        command: "npm run check",
        where: "Worker",
        provenance: { source: "t3_command", readAt: action.createdAt },
      },
    ],
    options: [
      { id: "acceptForSession", label: "This session" },
      {
        id: "acceptAlways",
        label: "Save this permission",
        hint: "Applies across projects",
        recommended: true,
      },
      { id: "cancel", label: "Cancel task" },
    ],
  };
  await using screen = await render(
    <ActionDecisionPanel
      action={permission}
      disabled={false}
      onChoose={choose}
      onOpenThread={vi.fn()}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /Save this permission/ })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: /This session/ })).toBeEnabled();
  await screen.rerender(
    <ActionDecisionPanel
      action={permission}
      disabled={false}
      canSavePermission
      onChoose={choose}
      onOpenThread={vi.fn()}
    />,
  );
  await userEvent.keyboard("2{Enter}");
  expect(choose).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Applies across projects")).toBeVisible();
  await screen.getByRole("button", { name: /Save this permission/ }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect
    .element(page.getByRole("alertdialog").getByText(/Command approval · Release tools/))
    .toBeVisible();
  await expect
    .element(page.getByRole("alertdialog").getByText(/Run the release checks against staging/))
    .toBeVisible();
  await expect
    .element(page.getByRole("alertdialog").getByText(/Needed for the rollout/))
    .toBeVisible();
  await expect.element(page.getByRole("alertdialog").getByText("npm run check")).toBeVisible();
  await expect
    .element(page.getByRole("alertdialog").getByText("Applies across projects"))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Go back" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(choose).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Save this permission/ }).click();
  await expect.element(page.getByRole("button", { name: "Go back" })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByRole("button", { name: "Always allow", exact: true }))
    .toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(choose).toHaveBeenCalledExactlyOnceWith("acceptAlways");
  await screen.getByRole("button", { name: /This session/ }).click();
  expect(choose).toHaveBeenLastCalledWith("acceptForSession");
  await screen.getByRole("button", { name: /Cancel task/ }).click();
  expect(choose).toHaveBeenLastCalledWith("cancel");
});

it("routes a private request to the worker without exposing an Echo reply field", async () => {
  const open = vi.fn();
  const choose = vi.fn();
  const native: Action = {
    ...action,
    source: "t3_request",
    threadId: "worker" as ThreadId,
    effect: null,
    options: [],
    steps: [{ id: "native", kind: "secret", heading: "Private", question: "Continue" }],
  };
  await using screen = await render(
    <ActionDecisionPanel action={native} disabled={false} onChoose={choose} onOpenThread={open} />,
  );
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Open worker thread" }).click();
  expect(open).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
});

function StepWizardHarness({
  target,
  facts,
  variant = "default",
}: {
  readonly target: Action;
  readonly facts?: QuestionFacts;
  readonly variant?: "default" | "orbit";
}) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [stepIndex, setStepIndex] = useState(0);
  const [stepDrafts, setStepDrafts] = useState<StepDrafts>(() => initialStepDrafts(target.steps));
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wizard = useStepWizard(
    target,
    {
      question,
      setQuestion,
      clearSentQuestion: () => {},
      answer,
      previousAnswer: "",
      setAnswer,
      steps: stepAnswers(target.steps, stepDrafts),
      stepDrafts,
      setStepDrafts,
      stepIndex,
      setStepIndex,
      clearAnswer: () => {
        setAnswer("");
        setStepDrafts({});
        setStepIndex(0);
      },
      inputRef,
    },
    false,
    async () => {},
  );
  return (
    <StepWizard
      wizard={wizard}
      facts={facts}
      variant={variant}
      environmentId={target.environmentId}
      threadId={target.threadId}
    />
  );
}

it.each(["default", "orbit"] as const)(
  "associates only the current worker evidence and consequences with %s choices and preserves drafts",
  async (variant) => {
    const target: Action = {
      ...action,
      kind: "input",
      ask: "Document formats",
      options: [],
      effect: null,
      steps: ["Guide", "Glossary"].map((id, i) => ({
        id,
        kind: "choice",
        heading: "Question " + (i + 1),
        question: "Which format?",
        workerContext: true,
        allowCustomAnswer: false,
        choices: [{ label: "HTML" }, { label: "PDF" }],
      })),
    };
    const facts: QuestionFacts = {
      byStep: new Map([
        [
          "Guide",
          {
            stepId: "Guide",
            subject: "Guide",
            facts: ["The examples need links."],
            consequences: [{ label: "HTML", detail: "Keep live links." }],
          },
        ],
        [
          "Glossary",
          {
            stepId: "Glossary",
            subject: "Glossary",
            facts: ["The index needs page numbers."],
            consequences: [{ label: "PDF", detail: "Keep fixed pages." }],
          },
        ],
      ]),
      status: "ready",
      retry: vi.fn(),
    };
    await using screen = await render(
      <div style={{ width: 320 }}>
        <StepWizardHarness target={target} variant={variant} facts={facts} />
      </div>,
    );
    const step = (name: RegExp) =>
      screen.getByRole(variant === "orbit" ? "tab" : "button", { name });
    const group = screen.getByRole("radiogroup", { name: "Which format?" });
    await expect.element(group).toHaveAccessibleDescription(/The examples need links/);
    await expect.element(screen.getByText(/Keep live links/)).toBeVisible();
    await expect.element(screen.getByText(/index needs/)).not.toBeInTheDocument();
    await screen.getByRole("radio", { name: /HTML/ }).click();
    await step(/Glossary/).click();
    await expect.element(group).toHaveAccessibleDescription(/The index needs page numbers/);
    await expect.element(screen.getByText(/Keep fixed pages/)).toBeVisible();
    await expect.element(screen.getByText(/examples need/)).not.toBeInTheDocument();
    await step(/Guide/).click();
    await expect
      .element(screen.getByRole("radio", { name: /HTML/ }))
      .toHaveAttribute("aria-checked", "true");
  },
);

it("hides a duplicate single-step heading in Orbit while keeping distinct questions and help visible", async () => {
  const singleStepSameTitle: Action = {
    ...action,
    kind: "input",
    ask: "Should I book a flight?",
    options: [],
    effect: null,
    steps: [
      {
        id: "flight",
        kind: "choice",
        heading: "Question 1",
        question: "Should I book a flight?",
        allowCustomAnswer: false,
        choices: [{ label: "Yes" }, { label: "No" }],
      },
    ],
  };
  await using screen = await render(
    <StepWizardHarness key="same" target={singleStepSameTitle} variant="orbit" />,
  );
  const sameHeading = screen.getByRole("heading", { level: 3, name: "Should I book a flight?" });
  await expect.element(sameHeading).toHaveClass("sr-only");
  await expect.element(screen.getByRole("radio", { name: /Yes/ })).toBeVisible();

  const singleStepWithHelp: Action = {
    ...singleStepSameTitle,
    steps: [{ ...singleStepSameTitle.steps[0]!, help: "The train takes two hours." }],
  };
  await screen.rerender(
    <StepWizardHarness key="help" target={singleStepWithHelp} variant="orbit" />,
  );
  await expect
    .element(screen.getByRole("heading", { level: 3, name: "Should I book a flight?" }))
    .toHaveClass("sr-only");
  await expect.element(screen.getByText("The train takes two hours.")).toBeVisible();

  const singleStepDistinctTitle: Action = {
    ...singleStepSameTitle,
    ask: "Travel mode",
  };
  await screen.rerender(
    <StepWizardHarness key="distinct" target={singleStepDistinctTitle} variant="orbit" />,
  );
  const distinctHeading = screen.getByRole("heading", {
    level: 3,
    name: "Should I book a flight?",
  });
  await expect.element(distinctHeading).toBeVisible();
  await expect.element(distinctHeading).not.toHaveClass("sr-only");

  const multiStep: Action = {
    ...singleStepSameTitle,
    steps: [
      singleStepSameTitle.steps[0]!,
      { id: "seat", kind: "text", heading: "Seat", question: "Window or aisle?" },
    ],
  };
  await screen.rerender(<StepWizardHarness key="multi" target={multiStep} variant="orbit" />);
  await expect
    .element(screen.getByRole("heading", { level: 3, name: "Should I book a flight?" }))
    .not.toHaveClass("sr-only");
});
