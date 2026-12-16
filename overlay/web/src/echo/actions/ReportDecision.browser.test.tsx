import "../../index.css";
import { emptyEchoState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionId,
  type EnvironmentId,
  type SpaceId,
  type IsoDateTime,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { useHostReportDecision } from "./ActionReportItems";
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
