import { LaunchRecovery } from "./LaunchRecovery";
import { currentWorkers, WorkspaceDiagnostics } from "../settings/WorkspaceDiagnostics";
import { diagnosticText } from "../settings/DiagnosticReport";
import "../../index.css";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { emptyEchoState, type EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  scopedThreadIdentityKey,
  type Action,
  type ActionId,
  type ActivityId,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type ReportItemSelection,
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
import { ChatMarkdown, SidebarProvider } from "../t3";
import { useConversationActionLink, useLeaveAction, useActionOrigin } from "./useActionOrigin";
import { OrbitActionStage } from "../orbit/OrbitActionStage";
import type { OrbitMetrics, OrbitWorldModel } from "../orbit/orbitTypes";
import { ActionView } from "./ActionView";
import { ActionDetailSurface, ActionsSurface } from "./ActionsSurface";
import { ReportItemsDialog, useHostReportDecision } from "./ActionReportItems";
import { HostReportDecisionReceipt } from "./ReportDecisionReceipt";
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
  const initialState = emptyEchoState();
  function Picker({
    action = review,
    host = "master",
    background = false,
    disabled = false,
    state = initialState,
  }: {
    action?: Action;
    host?: string;
    background?: boolean;
    disabled?: boolean;
    state?: EchoClientState;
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
  await dialog.getByRole("button", { name: "Review stops (1)" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("checkbox", { name: /I want to stop/ })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save and stop 1 item" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    {
      optionId: "first",
      stopItems: [{ resultId: "Late task", revision: 1, itemIds: ["follow-up"] }],
    },
    { reportVersion: "current", answerOnly: false, reportCommand: "stop" },
  );
});

it("keeps an independent continuation after checking all tasks and backing out of stop confirmation", async () => {
  const { Picker, rpc, submit } = fixture();
  const width = window.innerWidth;
  const height = window.innerHeight;
  await using viewport = {
    resize: () => page.viewport(360, 640),
    [Symbol.asyncDispose]: () => page.viewport(width, height),
  };
  await viewport.resize();
  const action = {
    ...review,
    options: [{ id: "first", label: "Reprendre les trois publications" }],
  };
  rpc.mockResolvedValue({
    results: [report("Publish on GitHub"), report("Check the issue")],
    reportVersion: "current",
    reportItemCount: 2,
  });
  await using screen = await render(<Picker action={action} />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Select all" }).click();
  await dialog.getByRole("button", { name: "Review stops (2)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByText("Reprendre les trois publications")).toBeVisible();
  await expect.element(confirm.getByText(/cannot run until you restart/)).toBeVisible();
  expect(confirm.getByRole("listitem").elements()).toHaveLength(2);
  await expect.element(confirm.getByRole("button", { name: "Back" })).toHaveFocus();
  const confirmButton = confirm.getByRole("button", { name: "Save and stop 2 items" });
  await expect.element(confirmButton).toBeDisabled();
  await expect.element(confirmButton).toBeInViewport();
  expect(confirm.element().scrollWidth).toBeLessThanOrEqual(confirm.element().clientWidth);
  await page.viewport(640, 320);
  await expect.element(confirmButton).toBeInViewport();
  expect(submit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog.getByRole("checkbox", { name: "Publish on GitHub" })).toBeChecked();
  await dialog.getByRole("button", { name: "Continue without stopping" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    { optionId: "first" },
    { reportVersion: "current", answerOnly: true, reportCommand: "answer" },
  );
});

it("keeps all seven stops out of a restart choice and explains that a separate review is needed", async () => {
  const { Picker, rpc, submit } = fixture();
  const action: Action = {
    ...review,
    options: [{ id: "first", label: "Resume publishing", reportIntent: "restart" }],
  };
  rpc.mockResolvedValue({
    reportVersion: "current",
    results: Array.from({ length: 7 }, (_, i) => report(`Article ${i + 1}`)),
  });
  await using screen = await render(<Picker action={action} />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(/Nothing will stop or restart here/)).toBeVisible();
  await expect.element(dialog.getByRole("checkbox")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Select all" })).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Save answer only" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    { optionId: "first" },
    {
      reportVersion: "current",
      answerOnly: true,
      reportCommand: "answer",
    },
  );
});

it("explains the cost of suppressing reminders in French and stops only the confirmed selection", async () => {
  const { Picker, rpc, submit } = fixture();
  const action: Action = {
    ...review,
    ask: "Que souhaitez-vous faire des exemples dans ces rapports ?",
    summary:
      "Les quatre exemples de test restent en attente. Vous pouvez choisir les suivis à arrêter.",
    options: [
      {
        id: "first",
        label: "Éviter les rappels pour ces exemples",
        reportIntent: "suppress_reminders",
      },
    ],
  };
  rpc.mockResolvedValue({
    reportVersion: "current",
    results: Array.from({ length: 4 }, (_, i) => report(`Exemple ${i + 1}`)),
  });
  await using screen = await render(<Picker action={action} />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText(/Echo doit aussi arrêter le suivi/)).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Répondre et garder les rappels" }))
    .toBeVisible();
  await dialog.getByRole("checkbox", { name: "Exemple 3" }).click();
  await dialog.getByRole("button", { name: "Vérifier les arrêts (1)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect.element(confirm.getByText(/Suivis laissés en attente · 3/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await confirm.getByRole("button", { name: "Enregistrer et arrêter 1 élément" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    {
      optionId: "first",
      stopItems: [{ resultId: "Exemple 3", revision: 1, itemIds: ["follow-up"] }],
    },
    { reportVersion: "current", answerOnly: false, reportCommand: "stop" },
  );
});

it("never implicitly saves a stop request with an empty list", async () => {
  const { Picker, rpc, submit } = fixture();
  const action: Action = {
    ...review,
    options: [{ id: "first", label: "Stop following the examples", reportIntent: "stop" }],
  };
  rpc.mockResolvedValue({ reportVersion: "empty", reportItemCount: 0, results: [] });
  await using screen = await render(<Picker action={action} />);
  await screen.getByRole("button", { name: "Choose" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("No items are linked to this decision.")).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Answer only · Keep reminders" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    { optionId: "first" },
    {
      reportVersion: "empty",
      answerOnly: true,
      reportCommand: "answer",
    },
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
  await dialog.getByRole("button", { name: "Continue without stopping" }).click();
  expect(submit).toHaveBeenLastCalledWith(
    review,
    { optionId: "first" },
    { reportVersion: "updated", answerOnly: true, reportCommand: "answer" },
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
  await dialog.getByRole("button", { name: "Continue without stopping" }).click();
  // The host responded, so even this explicit fallback checks the returned version.
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    { optionId: "first" },
    { reportVersion: "missing-owner", answerOnly: true, reportCommand: "answer" },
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
  await dialog.getByRole("button", { name: "Continue without stopping" }).click();
  await expect.element(dialog.getByRole("button", { name: "Retry" })).toBeDisabled();
  saving.resolve(true);
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    review,
    { optionId: "first" },
    { reportVersion: undefined, answerOnly: true, reportCommand: "answer" },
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

it("requires a fresh read instead of auto-saving a late empty result after an access change", async () => {
  const { Picker, rpc, submit } = fixture();
  const late = Promise.withResolvers<unknown>();
  rpc.mockReturnValueOnce(late.promise).mockResolvedValueOnce({
    results: [],
    reportVersion: "fresh",
    reportItemCount: 0,
  });
  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose" }).click();
  await expect.element(screen.getByText(/Checking follow-ups/)).toBeVisible();
  await screen.rerender(<Picker state={emptyEchoState()} />);
  late.resolve({ results: [], reportVersion: "old", reportItemCount: 0 });
  await late.promise;
  await expect
    .element(page.getByRole("dialog").getByRole("button", { name: "Continue without stopping" }))
    .toBeEnabled();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(submit).not.toHaveBeenCalled();
});

it("hides the preview on access changes and only restores checked items after a fresh read", async () => {
  const { Picker, rpc, submit } = fixture();
  const state = emptyEchoState();
  const result = { ...report("Confidential follow-up"), title: "Confidential source" };
  rpc.mockResolvedValue({ results: [result], reportVersion: "v1", reportItemCount: 1 });
  await using screen = await render(<Picker state={state} />);
  const choose = screen.getByRole("button", { name: "Choose" });
  const dialog = page.getByRole("dialog");
  const item = dialog.getByRole("checkbox", { name: "Confidential follow-up" });
  await choose.click();
  await item.click();
  await expect.element(item).toBeChecked();
  await expect.element(dialog.getByText(/Confidential source/)).toBeVisible();
  const moved = {
    ...state,
    threadAssignments: new Map([
      [
        scopedThreadIdentityKey(HOST_ENV_ID, "worker" as ThreadId),
        {
          environmentId: HOST_ENV_ID,
          threadId: "worker" as ThreadId,
          spaceId: OTHER_SPACE_ID,
          revision: 3,
          source: "move" as const,
        },
      ],
    ]),
  };
  await screen.rerender(<Picker state={moved} />);
  const retry = dialog.getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Continue without stopping" }))
    .toBeEnabled();
  await expect.element(page.getByText(/Confidential source/)).not.toBeInTheDocument();
  await expect.element(page.getByText(/Confidential follow-up/)).not.toBeInTheDocument();
  const restored = Promise.withResolvers<unknown>();
  rpc.mockReturnValueOnce(restored.promise);
  await screen.rerender(<Picker state={state} />);
  await expect.element(dialog.getByText("Loading report items…")).toBeVisible();
  await expect.element(item).not.toBeInTheDocument();
  restored.resolve({ results: [result], reportVersion: "v2", reportItemCount: 1 });
  await expect.element(item).toBeChecked();
  expect(rpc).toHaveBeenCalledTimes(3);
  const unrelated = { ...state, threadAssignments: new Map(state.threadAssignments) };
  await screen.rerender(<Picker state={unrelated} />);
  await expect.element(item).toBeChecked();
  expect(rpc).toHaveBeenCalledTimes(4);
  await expect.element(retry).not.toBeInTheDocument();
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
  const save = dialog.getByRole("button", { name: "Review stops (2)" });
  await save.click();
  await page
    .getByRole("alertdialog")
    .getByRole("checkbox", { name: /I want to stop/ })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save and stop 2 items" })
    .click();
  await expect.element(dialog.getByText(/Follow-ups refreshed/)).toBeVisible();
  await expect.element(dialog.getByRole("checkbox", { name: first.id })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: edited.id })).toBeChecked();
  await save.click();
  await page
    .getByRole("alertdialog")
    .getByRole("checkbox", { name: /I want to stop/ })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save and stop 2 items" })
    .click();
  await expect.element(dialog.getByRole("checkbox", { name: first.id })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: edited.id })).not.toBeChecked();
  const stopOne = dialog.getByRole("button", { name: "Review stops (1)" });
  await expect.element(stopOne).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Clear outdated checks" }).click();
  await stopOne.click();
  await page
    .getByRole("alertdialog")
    .getByRole("checkbox", { name: /I want to stop/ })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save and stop 1 item" }).click();
  expect(submit).toHaveBeenLastCalledWith(
    review,
    {
      optionId: "first",
      stopItems: [{ resultId: first.id, revision: 1, itemIds: ["follow-up"] }],
    },
    { reportVersion: "updated", answerOnly: false, reportCommand: "stop" },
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
  await dialog.getByRole("button", { name: "Continue without stopping" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    action,
    { optionId: "first" },
    { reportVersion: "v1", answerOnly: true, reportCommand: "answer" },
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

it("keeps local reporting available through a disconnect and drops stale capability grants", async () => {
  const worker = "env_w" as EnvironmentId;
  const { state } = createEchoSurfaceContext({
    actions: [],
    configureState: (state) => ({
      ...state,
      environments: new Map([
        [
          worker,
          {
            environmentId: worker,
            role: "worker",
            name: "Private laptop",
            endpointUrl: "http://localhost",
            sessionSecretRef: "hidden",
            status: "connected",
            scopes: [AuthOrchestrationReadScope],
            t3Version: null,
            capabilities: [],
            versionWarning: null,
            lastSeenAt: null,
          },
        ],
      ]),
    }),
  });
  expect(currentWorkers(state, true)).toEqual([
    {
      environmentId: worker,
      name: "Private laptop",
      online: true,
      inspect: true,
      operate: false,
      write: false,
    },
  ]);
  expect(currentWorkers(state, false)).toEqual([]);
  expect(currentWorkers({ ...state, status: "disconnected" }, true)).toEqual([]);
  expect(currentWorkers({ ...state, otherWorkspaceHosts: new Set([worker]) }, true)).toEqual([]);
  const ctx = createEchoSurfaceContext({
    actions: [],
    status: "disconnected",
    configureState: () => ({ ...state, status: "disconnected" }),
  });
  await using screen = await render(
    <EchoSurfaceProvider value={ctx}>
      <WorkspaceDiagnostics fr />
    </EchoSurfaceProvider>,
  );
  await screen.getByText("Connexion et autorisations").click();
  await expect.element(screen.getByText(/Autorisations indisponibles/)).toBeVisible();
  await screen.getByText("Signaler un problème avec Echo").click();
  await expect.element(screen.getByText(/Étapes pour reproduire/)).toBeVisible();
  await expect.element(screen.getByText("Private laptop")).not.toBeInTheDocument();
  expect(ctx.rpc).not.toHaveBeenCalled();
  await expect
    .element(screen.getByText(/Connexion à l’espace de travail non établie/))
    .toBeVisible();

  const active = createEchoSurfaceContext({ actions: [] });
  await screen.rerender(
    <EchoSurfaceProvider value={active}>
      <WorkspaceDiagnostics fr selectedId="another-workspace" />
    </EchoSurfaceProvider>,
  );
  await expect.element(screen.getByText(/Ouvrez cet espace de travail/)).toBeVisible();
  const local = screen.getByText(/Étapes pour reproduire/);
  await expect.element(local).toBeVisible();
  expect(local.element().textContent).not.toMatch(
    /Espace de travail connecté|Connexion à l’espace de travail non établie/,
  );
  expect(active.rpc).not.toHaveBeenCalled();
});

it("exports only a chosen workspace failure and the same reviewed observations on both paths", async () => {
  const rpc = vi.fn().mockResolvedValue({
    operation: "repositories",
    diagnostic: "git_index_unreadable",
    durationMs: 742,
    checkedAt: GUIDE_CREATED_AT,
    raw: "Synthetic raw error",
    prompt: "Synthetic private request",
  });
  const ctx = createEchoSurfaceContext({ actions: [], rpc });
  const surface = (selectedId: string) => (
    <EchoSurfaceProvider value={ctx}>
      <WorkspaceDiagnostics fr={false} selectedId={selectedId} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(surface(HOST_ENV_ID));
  expect(rpc).not.toHaveBeenCalled();
  await screen.getByText("Report a problem with Echo").click();
  const include = screen.getByRole("checkbox", { name: /Include the last inspection failure/ });
  await expect.element(include).toBeVisible();
  await expect.element(screen.getByText(/git_index_unreadable/)).not.toBeInTheDocument();
  await include.click();
  await screen.getByText("Add observations").click();
  await screen
    .getByRole("textbox", { name: "What happened" })
    .fill(
      "Échec du premier contrôle\nC:\\Users\\Synthetic\\Documents\\repo\npassword=SensitiveString",
    );
  const preview = screen.getByText(/git_index_unreadable/);
  await expect.element(preview).toBeVisible();
  const text = preview.element().textContent;
  expect(text).toContain("Project repository inspection");
  expect(text).toContain("742 ms");
  expect(text).toContain("Échec du premier contrôle");
  expect(text).not.toMatch(/Synthetic|SensitiveString|Documents/);
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const files: HTMLAnchorElement[] = [];
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push(this);
  });
  try {
    await screen.getByRole("button", { name: "Copy diagnostic" }).click();
    expect(copy).toHaveBeenCalledExactlyOnceWith(text);
    await screen.getByRole("button", { name: "Download Markdown report" }).click();
    expect(download).toHaveBeenCalledOnce();
    const url = files[0]!.href;
    expect(await (await fetch(url)).text()).toBe(text + "\n");
  } finally {
    copy.mockRestore();
    download.mockRestore();
  }
  await screen.rerender(surface("other-workspace"));
  await expect.element(screen.getByText(/Open the selected workspace/)).toBeVisible();
  const other = screen.getByText(/Steps to reproduce/);
  expect(other.element().textContent).not.toMatch(/git_index_unreadable|742 ms|Échec/);
  expect(rpc).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.recentInspectionFailure, {});
});

it("explains grouped historical refusals and hides recheck without a verified saved target", async () => {
  const guide = makeGuideAction("legacy", {
    source: "engine",
    kind: "failed",
    dedupeKey: "launch-guide:team:unverified:guide_legacy",
    sourceRef: "unverified",
    ask: "Check project",
  });
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({
      recheck: "legacy",
      request: "",
      machines: [],
      projects: [],
      candidateCount: 0,
      checkedAt: "",
      history: ["work", "review"].map((purpose) => ({
        entryId: purpose,
        source: null,
        delivery: "refused",
        createdAt: GUIDE_CREATED_AT,
        finishedAt: null,
        purpose,
      })),
    })
    .mockRejectedValue(new Error("Hidden details"));
  const mutate = vi.fn();
  const surface = (action: Action) => (
    <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [action], rpc, mutate })}>
      <LaunchRecovery action={action} fr={false} canOperate paused={false} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(surface(guide));
  await expect.element(screen.getByText(/original project check was not saved/)).toBeVisible();
  await expect.element(screen.getByText(/Request history · 2/)).toBeVisible();
  await expect.element(screen.getByText(/1\. Work ·/)).toBeVisible();
  await expect.element(screen.getByText(/2\. Review ·/)).toBeVisible();
  const check = screen.getByRole("button", { name: "Check again" });
  await expect.element(check).not.toBeInTheDocument();
  await screen.rerender(
    surface({ ...guide, dedupeKey: "launch-guide:team:unverified:check:eff_demo" }),
  );
  await expect.element(screen.getByText(/Check again is unavailable/)).toBeVisible();
  await expect.element(check).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Hidden details/)).not.toBeInTheDocument();
  expect(mutate).not.toHaveBeenCalled();
});

it("preserves the last specific failure on disconnect without exporting private launch details", async () => {
  const guide = makeGuideAction("disconnected", {
    source: "engine",
    kind: "failed",
    dedupeKey: "launch-guide:team:unverified:check:eff_demo",
    sourceRef: "unverified",
  });
  const rpc = vi.fn().mockResolvedValue({
    request: "Private request",
    machines: ["Private machine"],
    projects: ["Private project"],
    candidateCount: 1,
    purpose: "review",
    recheck: "available",
    diagnostic: "vcs_timeout",
    durationMs: 742,
    checkedAt: GUIDE_CREATED_AT,
  });
  const mutate = vi.fn();
  const surface = (connected: boolean) => (
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [guide],
        rpc,
        mutate,
        status: connected ? "connected" : "disconnected",
      })}
    >
      <LaunchRecovery action={guide} fr={false} canOperate={connected} paused={false} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(surface(true));
  await expect.element(screen.getByText("Review", { exact: true })).toBeVisible();
  await screen.rerender(surface(false));
  await screen.getByText("Report a problem with Echo").click();
  const preview = screen.getByText(/Workspace connection unavailable/);
  await expect.element(preview).toBeVisible();
  expect(preview.element().textContent).toContain("vcs_timeout");
  expect(preview.element().textContent).toContain("742 ms");
  expect(preview.element().textContent).toContain(new Date(GUIDE_CREATED_AT).toISOString());
  expect(preview.element().textContent).not.toMatch(/Private|unverified/);
  await expect.element(screen.getByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  expect(rpc).toHaveBeenCalledOnce();
  expect(mutate).not.toHaveBeenCalled();
});

it("rechecks a launch without submitting a choice and never exports private context", async () => {
  const guide = makeGuideAction("check-project", {
    source: "engine",
    kind: "failed",
    dedupeKey: "launch-guide:team:unverified:check:eff_demo",
    sourceRef: "unverified",
    ask: "Vérifier le projet",
    summary: "Vérification en attente.",
    options: [{ id: "dismiss", label: "Fermer" }],
  });
  const rpc = vi.fn().mockResolvedValue({
    request: "Rechercher les doublons",
    repository: "github.com/PRIVATE/repo",
    machines: ["My private desktop"],
    projects: ["Customer"],
    candidateCount: 1,
    diagnostic: "git_index_locked",
    durationMs: 741,
    checkedAt: GUIDE_CREATED_AT,
  });
  const mutate = vi.fn().mockResolvedValue({ ready: false });
  const surface = (allowed: boolean) => (
    <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [guide], rpc, mutate })}>
      <LaunchRecovery action={guide} fr canOperate={allowed} paused={false} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(surface(true));
  await expect.element(screen.getByText("Rechercher les doublons")).toBeVisible();
  expect(mutate).not.toHaveBeenCalled();
  await screen.getByText("Signaler un problème avec Echo").click();
  const report = screen.getByText(/git_index_locked/);
  await expect.element(report).toBeVisible();
  const text = report.element().textContent;
  expect(text).not.toMatch(/PRIVATE|Customer|private desktop|doublons/);
  expect(text).toContain("Durée du contrôle · 741 ms");
  const files: HTMLAnchorElement[] = [];
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    files.push(this);
  });
  try {
    await screen.getByRole("button", { name: "Télécharger le rapport Markdown" }).click();
    expect(download).toHaveBeenCalledOnce();
    const file = files[0]!;
    expect(file.download).toBe("echo-diagnostic.md");
    expect(file.href).toMatch(/^blob:/);
    expect(await (await fetch(file.href)).text()).toBe(text + "\n");
  } finally {
    download.mockRestore();
  }
  expect(
    diagnosticText(false, "hostname", "Windows", {
      blocker: "my-leaked-log",
      diagnostic: undefined,
      durationMs: -1,
    }),
  ).not.toMatch(/hostname|my-leaked-log|Check duration/);
  await screen.getByRole("button", { name: "Vérifier à nouveau" }).click();
  await expect.element(screen.getByText(/Le lancement reste bloqué/)).toBeVisible();
  expect(mutate).toHaveBeenCalledExactlyOnceWith(ECHO_RPC_METHODS.actionsRecheckLaunch, {
    actionId: guide.id,
  });
  await screen.rerender(surface(false));
  await expect.element(screen.getByText("Rechercher les doublons")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Vérifier à nouveau" }))
    .not.toBeInTheDocument();
});

it("shows only the current source task in approval detail and drops it on reassignment", async () => {
  const approval = makeGuideAction("launch-approval", {
    kind: "approval",
    dedupeKey: "effect:operation:task:guide",
    sourceRef: "guide-operation",
    ask: "Start a new worker?",
    summary: "Review changes.",
    options: [{ id: "approve", label: "Approve and run" }],
  });
  const source = {
    environmentId: HOST_ENV_ID,
    threadId: GUIDE_THREAD_ID,
    runId: "guide-run",
    itemId: "draft",
    assignmentRevision: 7,
    title: "North guide",
    task: "Verify the North compatibility table.",
  };
  const rpc = vi.fn().mockResolvedValue(source);
  const detail = (revision: number) => (
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [approval],
        rpc,
        configureState: (state) => ({
          ...state,
          hello: { ...state.hello!, permissions: [AuthOrchestrationReadScope] },
          threadAssignments: new Map([
            [
              scopedThreadIdentityKey(HOST_ENV_ID, GUIDE_THREAD_ID),
              {
                environmentId: HOST_ENV_ID,
                threadId: GUIDE_THREAD_ID,
                spaceId: GUIDE_SPACE_ID,
                revision,
                source: "move",
              },
            ],
          ]),
        }),
      })}
    >
      <ActionView selectedActionId={approval.id} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(detail(7));
  await expect.element(screen.getByText(source.task)).toBeVisible();
  await expect.element(screen.getByText(/North guide/)).toBeVisible();
  expect(rpc).toHaveBeenCalledWith(ECHO_RPC_METHODS.actionsApprovalSource, {
    actionId: approval.id,
  });
  await screen.rerender(detail(9));
  await expect.element(screen.getByText(source.task)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/North guide/)).not.toBeInTheDocument();
});

it.each([
  ["/echo/spaces/team/orchestrator", "/echo/actions/act_restore"],
  ["/echo/orbit/spaces/team", "/echo/orbit/actions/act_restore"],
])("opens a saved decision from Markdown within %s", async (path, expected) => {
  const saved = { ...review, id: "act_restore" as ActionId, status: "resolved" as const };
  function Conversation() {
    const open = useConversationActionLink(saved.spaceId);
    return (
      <div onClickCapture={open}>
        <ChatMarkdown
          text="[View saved decision](/echo/actions/act_restore)"
          cwd={undefined}
          renderInsights={false}
        />
      </div>
    );
  }
  await using screen = await render(
    <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [saved] })}>
      <Conversation />
    </EchoSurfaceProvider>,
    { router: path },
  );
  await screen.getByRole("link", { name: "View saved decision" }).click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe(expected);
  expect(screen.router?.state.location.state.echoAction?.origin.collection.kind).toBe("history");
});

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
        /If you confirm the stop, “Prepare public preview” cannot run until restarted\. Leave “Check internal links” eligible\./,
      ),
    )
    .toBeVisible();

  await dialog.getByRole("checkbox", { name: "Check internal links" }).click();
  await expect
    .element(
      dialog.getByText(
        /If you confirm the stop, “Prepare public preview” and “Check internal links” cannot run until restarted\./,
      ),
    )
    .toBeVisible();

  await dialog.getByRole("checkbox", { name: "Prepare public preview" }).click();
  await expect
    .element(
      dialog.getByText(
        /If you confirm the stop, “Check internal links” cannot run until restarted\. Leave “Prepare public preview” eligible\./,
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

it.each([
  { stop: 0, sameName: true },
  { stop: 1, sameName: true },
  { stop: 0, sameName: false },
  { stop: 1, sameName: false },
])(
  "identifies the stopped and eligible guide before and after reload (stop $stop, matching names $sameName)",
  async ({ stop, sameName }) => {
    const action = makeGuideAction("guide-decision");
    const guides = ["Amber guide", "Indigo guide"].map((title, index) => {
      const text = sameName || !index ? "Review links" : "Check spelling";
      const source = makeGuideReport([
        {
          id: "task",
          kind: "task",
          text,
          canStop: true,
          disposition: {
            kind: "blocked",
            reference: action.id,
            reason: "Waiting",
            at: GUIDE_CREATED_AT,
          },
        },
      ]);
      return {
        label: sameName ? `${text} (${title})` : text,
        text,
        report: { ...source, id: `private-report-${index}`, title, runId: `run-${index}` as RunId },
      };
    });
    const chosen = guides[stop]!;
    const other = guides[1 - stop]!;
    const submit = vi.fn<(items: readonly ReportItemSelection[]) => void>();
    const option = action.options[0]!;
    await using screen = await render(
      <ReportItemsDialog
        action={action}
        optionLabel={option.label}
        reports={decisionReports(
          emptyEchoState(),
          action,
          guides.map(({ report }) => report),
        )}
        disabled={false}
        close={vi.fn()}
        onSubmit={submit}
      />,
    );
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: chosen.label, exact: true }).click();
    const preview = dialog.getByRole("region", { name: "Decision preview" });
    await expect
      .poll(() => preview.element().textContent)
      .toContain(
        `If you confirm the stop, “${chosen.label}” cannot run until restarted. Leave “${other.label}” eligible.`,
      );
    await dialog.getByRole("button", { name: "Review stops (1)" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("checkbox", { name: /I want to stop/ })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Save and stop 1 item" })
      .click();
    expect(submit).toHaveBeenCalledExactlyOnceWith([
      { resultId: chosen.report.id, revision: 2, itemIds: ["task"] },
    ]);
    const saved = makeGuideAction(action.id, {
      status: "resolved",
      resolvedAt: GUIDE_RESOLVED_AT,
      resolvedBy: "user",
      resolution: { optionId: option.id, stopItems: submit.mock.calls[0]![0] },
    });
    const stopEvent = {
      actionId: saved.id,
      optionId: option.id,
      label: option.label,
      operation: "stop" as const,
      phase: "initial" as const,
      at: GUIDE_RESOLVED_AT,
    };
    for (const restarted of [false, true]) {
      const results = guides.map(({ report }, index) => {
        const item = report.items[0]!;
        if (index !== stop) {
          return {
            ...report,
            items: [{ ...item, disposition: undefined, linkedToDecision: true }],
          };
        }
        return {
          ...report,
          revision: restarted ? 4 : 3,
          items: [
            {
              ...item,
              canStop: restarted,
              disposition: restarted ? undefined : { ...item.disposition!, kind: "stopped" },
              userDecisions: restarted
                ? [
                    stopEvent,
                    { ...stopEvent, operation: "restart", phase: "later", at: GUIDE_RESTARTED_AT },
                  ]
                : [stopEvent],
            },
          ],
        };
      });
      const rpc = vi.fn().mockResolvedValue({ results: restarted ? results.reverse() : results });
      await screen.rerender(
        <EchoSurfaceProvider
          key={String(restarted)}
          value={createEchoSurfaceContext({ actions: [saved], rpc })}
        >
          <ActionDetailSurface actionId={saved.id} />
        </EchoSurfaceProvider>,
      );
      const receipt = screen.getByRole("region", { name: "Decision receipt" });
      const stopped = receipt.getByRole("list", { name: "Stopped follow-ups" });
      const eligible = receipt.getByRole("list", { name: "Other linked follow-ups" });
      await expect.element(stopped).toBeVisible();
      await expect.element(eligible).toBeVisible();
      const stoppedText = stopped.element().textContent;
      const otherText = eligible.element().textContent;
      expect(stoppedText).toContain(`${chosen.text} · ${chosen.report.title}`);
      expect(stoppedText).toContain("Stopped with this answer");
      expect(stoppedText).not.toContain(other.report.title);
      if (restarted) expect(stoppedText).toContain("Restarted later");
      expect(otherText).toContain(`${other.text} · ${other.report.title} · Still eligible`);
      expect(otherText).not.toContain(chosen.report.title);
      expect(receipt.element().textContent).not.toContain("private-report");
    }
  },
);

it("keeps every source beyond the short preview available to keyboard users", async () => {
  const action = makeGuideAction("long-preview");
  const reports = ["Amber", "Blue", "Coral", "Indigo"].map((title, i) => ({
    ...makeGuideReport([
      {
        id: "links",
        kind: "task",
        text: "Review links",
        canStop: true,
        disposition: {
          kind: "blocked",
          reference: action.id,
          reason: "Waiting",
          at: GUIDE_CREATED_AT,
        },
      },
    ]),
    id: `hidden-${i}`,
    title,
  }));
  await using screen = await render(
    <ReportItemsDialog
      action={action}
      optionLabel="Keep the guide internal"
      reports={decisionReports(emptyEchoState(), action, reports)}
      disabled={false}
      close={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("region", { name: "Decision preview" });
  const more = preview.getByText("Review 2 more follow-ups");
  await more.click();
  await expect.element(preview.getByText(/Leave eligible · Review links \(Indigo\)/)).toBeVisible();
  await dialog.getByRole("button", { name: "Select all" }).click();
  await expect.element(preview.getByText(/Stop · Review links \(Coral\)/)).toBeVisible();
  await screen.unmount();
});

it("reconnects offline receipts and waits for fresh data before revealing names", async () => {
  const action = makeGuideAction("reconnect", {
    status: "resolved",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolvedBy: "user",
    resolution: { optionId: "internal" },
  });
  const late = Promise.withResolvers<unknown>();
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({
      results: [
        makeGuideReport([
          { id: "task", kind: "task", text: "Review links", canStop: true, linkedToDecision: true },
        ]),
      ],
    })
    .mockReturnValueOnce(late.promise);
  const client = createEchoSurfaceContext({ actions: [action], rpc });
  const renderAt = (status: EchoClientState["status"]) => (
    <HostReportDecisionReceipt action={action} client={{ ...client, status }} />
  );
  await using screen = await render(renderAt("connected"));
  const title = screen.getByText(/Guide follow-ups/);
  await expect.element(title).toBeVisible();
  await screen.rerender(renderAt("disconnected"));
  await expect.element(title).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Reconnect" }).click();
  expect(client.retryConnection).toHaveBeenCalledOnce();
  await screen.rerender(renderAt("connecting"));
  await expect.element(screen.getByText(/Checking linked follow-ups/)).toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await screen.rerender(renderAt("connected"));
  await expect.element(title).not.toBeInTheDocument();
  expect(rpc).toHaveBeenCalledTimes(2);
  late.resolve({ results: [] });
  await expect.element(screen.getByText("Answer saved · No follow-ups stopped")).toBeVisible();
  await expect.element(title).not.toBeInTheDocument();
});

it("keeps questions separate from explicit worker approval in full Actions and Orbit", async () => {
  const approval = makeGuideAction("operation", {
    kind: "approval",
    dedupeKey: "effect:operation:guide",
    ask: "Start the guide worker?",
    summary: "Build the private preview.",
    options: [
      { id: "approve", label: "Start worker" },
      { id: "dismiss", label: "Not now" },
    ],
    effect: {
      kind: "launch_thread",
      environmentId: HOST_ENV_ID,
      projectId: "docs" as ProjectId,
      purpose: "work",
      prompt: "Build the private preview.",
    },
  });
  const mutate = vi.fn();
  const context = createEchoSurfaceContext({ actions: [approval], mutate });
  for (const view of [
    <ActionView key="full" selectedActionId={approval.id} />,
    <OrbitActionStage
      key="orbit"
      action={approval}
      world={ORBIT_WORLD}
      metrics={ORBIT_METRICS}
      background={false}
      onOpenSpace={vi.fn()}
      onOpenGoal={vi.fn()}
      onOpenThread={vi.fn()}
    />,
  ]) {
    await using screen = await render(
      <EchoSurfaceProvider value={context}>{view}</EchoSurfaceProvider>,
    );
    await expect.element(screen.getByText("Choose an option to respond.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Send reply" }))
      .not.toBeInTheDocument();
    await screen.getByText("Ask first", { exact: true }).click();
    await expect.element(screen.getByRole("button", { name: "Ask question" })).toBeVisible();
    await screen.getByText("Back to answer", { exact: true }).click();
    await expect.element(screen.getByText("Choose an option to respond.")).toBeVisible();
    expect(mutate).not.toHaveBeenCalled();
  }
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
  await expect.element(listScreen.getByText("Answer saved · 1 stop recorded")).toBeVisible();
  await expect.element(listScreen.getByText("Answer saved · 2 stops recorded")).toBeVisible();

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
  await historyDialog.getByRole("checkbox", { name: "Restart Prepare public preview" }).click();
  await historyDialog.getByRole("button", { name: "Review restart (1)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restart 1 item" }).click();
  await historyDialog.getByText("Close", { exact: true }).click();

  await expect.element(stopScreen.getByText("Answer saved · 1 stop recorded")).toBeVisible();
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
  await expect.element(orbitScreen.getByText("Answer saved · 1 stop recorded")).toBeVisible();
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
  await expect.element(movedScreen.getByText("Answer saved · 1 stop recorded")).toBeVisible();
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

it.each([
  ["/echo/orchestrator", "/echo/actions/act_root_restore"],
  ["/echo/orbit", "/echo/orbit/actions/act_root_restore"],
])(
  "opens a visible Space recovery link from Root (%s) in its owning Space and preserves Root return destination (#69)",
  async (path, expected) => {
    const saved = makeGuideAction("act_root_restore", {
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: GUIDE_RESOLVED_AT,
      resolution: { optionId: "internal" },
    });
    function RootConversation() {
      const open = useConversationActionLink(null);
      const leave = useLeaveAction();
      const origin = useActionOrigin();
      if (origin) return <button onClick={() => leave(origin, true)}>Return to Root</button>;
      return (
        <div onClickCapture={open}>
          <ChatMarkdown
            text="[View saved decision](/echo/actions/act_root_restore)"
            cwd={undefined}
            renderInsights={false}
          />
        </div>
      );
    }
    await using screen = await render(
      <EchoSurfaceProvider value={createEchoSurfaceContext({ actions: [saved] })}>
        <RootConversation />
      </EchoSurfaceProvider>,
      { router: path },
    );
    await screen.getByRole("link", { name: "View saved decision" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe(expected);
    const origin = screen.router?.state.location.state.echoAction?.origin;
    expect(origin?.spaceId).toBe(GUIDE_SPACE_ID);
    expect(origin?.collection.kind).toBe("history");
    expect(origin?.returnTo?.href).toBe(path);
    expect(origin?.returnTo?.conversationSpaceId).toBeNull();
    await screen.getByRole("button", { name: "Return to Root" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe(path);
    if (path === "/echo/orbit")
      expect(screen.router?.state.location.state.echoOrbitConversation).toBe(true);
  },
);

it("keeps other prerequisites visible on batch restart and clears the selection when permission changes", async () => {
  const saved = makeGuideAction("locked", {
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 1, itemIds: ["a", "b"] }],
    },
  });
  const items = ["a", "b"].map((id) => ({
    id,
    kind: "task" as const,
    text: id === "a" ? "Prepare source" : "Build index",
    canStop: false,
    disposition: { kind: "stopped", reference: saved.id, reason: "Stopped", at: GUIDE_RESOLVED_AT },
    userDecisions: [
      {
        actionId: saved.id,
        optionId: "internal",
        label: "Keep the guide internal",
        operation: "stop" as const,
        at: GUIDE_RESOLVED_AT,
      },
    ],
  }));
  const report = makeGuideReport([
    items[0]!,
    {
      ...items[1]!,
      dependsOn: ["a", "c"],
      prerequisiteState: {
        status: "stopped",
        stoppedIds: ["a"],
        hasWaiting: true,
        hasReview: false,
      },
    },
  ]);
  const rpc = vi.fn().mockResolvedValue({ results: [report] });
  const view = (operate: boolean) => (
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [saved],
        rpc,
        configureState: (state) => ({
          ...state,
          hello: {
            ...state.hello!,
            permissions: operate ? [AuthOrchestrationOperateScope] : [AuthOrchestrationReadScope],
          },
        }),
      })}
    >
      <ActionView selectedActionId={saved.id} />
    </EchoSurfaceProvider>
  );
  await using screen = await render(view(true));
  await screen.getByRole("button", { name: "Report items and stop history" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Select all stopped items" }).click();
  await dialog.getByRole("button", { name: "Review restart (2)" }).click();
  await expect
    .element(page.getByRole("alertdialog").getByText(/A prerequisite is still open/))
    .toBeVisible();
  await screen.rerender(view(false));
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  await screen.rerender(view(true));
  await expect
    .element(dialog.getByRole("checkbox", { name: "Restart Prepare source" }))
    .not.toBeChecked();
  await dialog.getByRole("button", { name: "Show other pending items in this Space" }).click();
  await expect.element(dialog.getByRole("button", { name: "Back to linked items" })).toBeVisible();
  await screen.rerender(view(false));
  await expect
    .element(dialog.getByRole("checkbox", { name: "Restart Prepare source" }))
    .toBeDisabled();
  await expect
    .element(dialog.getByRole("button", { name: "Back to linked items" }))
    .not.toBeInTheDocument();
});

it("warns on split-decision partial restart and refreshes receipt prerequisite status when A changes (#70)", async () => {
  const first = makeGuideAction("split-first", {
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 1, itemIds: ["a"] }],
    },
  });
  const second = makeGuideAction("split-second", {
    status: "resolved",
    resolvedBy: "user",
    resolvedAt: GUIDE_RESOLVED_AT,
    resolution: {
      optionId: "internal",
      stopItems: [{ resultId: "guide-report", revision: 2, itemIds: ["b"] }],
    },
  });

  let aStopped = true;
  let bStopped = true;
  const makeSplitReport = () =>
    makeGuideReport(
      [
        {
          id: "a",
          kind: "task",
          text: "Prepare an export",
          canStop: !aStopped,
          ...(aStopped
            ? {
                disposition: {
                  kind: "stopped",
                  reference: first.id,
                  reason: "Stopped",
                  at: GUIDE_RESOLVED_AT,
                },
              }
            : {}),
          userDecisions: [
            {
              actionId: first.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: GUIDE_RESOLVED_AT,
            },
            ...(!aStopped
              ? [
                  {
                    actionId: first.id,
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
          id: "b",
          kind: "task",
          text: "Check the export",
          dependsOn: ["a"],
          canStop: !bStopped,
          ...(bStopped
            ? {
                disposition: {
                  kind: "stopped",
                  reference: second.id,
                  reason: "Stopped",
                  at: GUIDE_RESOLVED_AT,
                },
              }
            : {}),
          userDecisions: [
            {
              actionId: second.id,
              optionId: "internal",
              label: "Keep the guide internal",
              operation: "stop",
              phase: "initial",
              at: GUIDE_RESOLVED_AT,
            },
            ...(!bStopped
              ? [
                  {
                    actionId: second.id,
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
      ],
      { revision: aStopped ? (bStopped ? 3 : 4) : 5 },
    );

  const rpc = vi.fn().mockImplementation(async () => ({ results: [makeSplitReport()] }));
  const mutate = vi.fn().mockImplementation(async () => {
    bStopped = false;
    return { revision: 4 };
  });

  const makeView = (activityId?: string) => (
    <EchoSurfaceProvider
      value={createEchoSurfaceContext({
        actions: [first, second],
        rpc,
        mutate,
        configureState: (state) => ({
          ...state,
          recentActivity: activityId
            ? [
                {
                  id: activityId as ActivityId,
                  at: GUIDE_RESTARTED_AT,
                  actor: "user",
                  verb: "worker.item_restarted",
                  subjectType: "worker_result",
                  subjectId: "guide-report",
                  detail: { spaceId: GUIDE_SPACE_ID },
                },
              ]
            : [],
        }),
      })}
    >
      <ActionView selectedActionId={second.id} />
    </EchoSurfaceProvider>
  );

  await using screen = await render(makeView());
  await expect.element(screen.getByText(/Check the export/)).toBeVisible();
  await expect.element(screen.getByText("Prepare an export")).not.toBeInTheDocument();

  // Selecting B for restart under decision 2 warns about stopped prerequisite A from decision 1.
  await screen.getByRole("button", { name: "Report items and stop history" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Restart Check the export" }).click();
  await dialog.getByRole("button", { name: "Review restart (1)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect
    .element(confirm.getByText(/A prerequisite is still stopped\. This item may stay blocked\./))
    .toBeVisible();
  await confirm.getByRole("button", { name: "Restart 1 item" }).click();
  await dialog.getByText("Close", { exact: true }).click();

  // Receipt keeps "Restarted later" and shows the stopped prerequisite separately.
  await expect.element(screen.getByText("Prepare an export")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Review prerequisite" })).toBeVisible();
  await expect.element(screen.getByText(/Restarted later/)).toBeVisible();
  await expect
    .element(screen.getByText(/Current status: Blocked by a stopped prerequisite/))
    .toBeVisible();

  // When prerequisite A is later restarted under decision 1, receipt refreshes to open prerequisite.
  aStopped = false;
  await screen.rerender(makeView("act_ev_restart_a"));
  await expect
    .element(screen.getByText(/Current status: Waiting on an open prerequisite/))
    .toBeVisible();
  await expect
    .element(screen.getByText(/Blocked by a stopped prerequisite/))
    .not.toBeInTheDocument();
});
