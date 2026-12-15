import { DEFAULT_ROOT_BUDGETS, type RootBudgets } from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { BudgetLimitControl } from "./BudgetLimitControl";
import { RootBudgetsSectionView } from "./RootBudgetsSection";

it.each(["feed first", "reply first"])(
  "honors a remote reset after opting in to a Root limit (%s)",
  async (order) => {
    const enabled = {
      ...DEFAULT_ROOT_BUDGETS,
      orchestratorRunsPerHour: 120,
    };
    const reply = Promise.withResolvers<RootBudgets>();
    const save = vi.fn().mockReturnValueOnce(reply.promise);
    const view = (synced: RootBudgets) => (
      <RootBudgetsSectionView hostId={order} synced={synced} save={save} />
    );
    await using screen = await render(view({ ...DEFAULT_ROOT_BUDGETS }));
    const reset = screen.getByRole("button", { name: "Turn all off" });
    const hourly = screen.getByRole("switch", { name: "Limit Root Wakes / hour", exact: true });

    await expect.element(reset).toBeDisabled();
    hourly.element().focus();
    await expect.element(hourly).toHaveFocus();
    await userEvent.keyboard(" ");
    expect(save).toHaveBeenCalledExactlyOnceWith(enabled);
    if (order === "feed first") await screen.rerender(view(enabled));
    await act(() => reply.resolve(enabled));
    await expect.element(reset).toBeEnabled();
    if (order === "reply first") await screen.rerender(view(enabled));

    await screen.rerender(view({ ...DEFAULT_ROOT_BUDGETS }));
    await expect.element(reset).toBeDisabled();
    await expect.element(hourly).toHaveAttribute("aria-checked", "false");
    expect(save).toHaveBeenCalledOnce();
  },
);

it("previews a Root value without saving and remembers only the last successful value", async () => {
  const hostId = "test-host-preview";
  const save = vi.fn(async (budgets: RootBudgets) => budgets);
  const view = () => (
    <RootBudgetsSectionView hostId={hostId} synced={DEFAULT_ROOT_BUDGETS} save={save} />
  );
  await using screen = await render(view());
  const amount = screen.getByLabelText("Root Wakes / hour", { exact: true });
  const increase = screen.getByRole("button", { name: "Increase Root Wakes / hour" });
  const toggle = screen.getByRole("switch", { name: "Limit Root Wakes / hour" });
  const reset = screen.getByRole("button", { name: "Turn all off" });
  await expect.element(amount).toHaveValue("120");
  await increase.click();
  await expect.element(amount).toHaveValue("121");
  await expect.element(reset).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(reset).toBeEnabled();
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...DEFAULT_ROOT_BUDGETS,
    orchestratorRunsPerHour: 121,
  });
  await reset.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await increase.click();
  save.mockRejectedValueOnce(new Error("Conflict"));
  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toBeEnabled();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await screen.rerender(null);
  await screen.rerender(view());
  await expect.element(amount).toHaveValue("121");
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  expect(save).toHaveBeenCalledTimes(3);
});

it("separates saved values by host, Space and field without re-enabling a limit", async () => {
  const host = "test-host-scoping";
  const onCommit = vi.fn();
  const view = (
    hostId: string,
    spaceId: string | null,
    value: number | null,
    field: "reviewMaxRounds" | "maxToolCallsPerRun" = "maxToolCallsPerRun",
  ) => (
    <BudgetLimitControl
      hostId={hostId}
      spaceId={spaceId}
      field={field}
      id="test-limit"
      ariaLabel="Amount"
      disabled={false}
      value={value}
      onCommit={onCommit}
    />
  );
  await using screen = await render(view(host, "a", 40));
  const amount = screen.getByLabelText("Amount", { exact: true });
  await expect.element(amount).toHaveValue("40");
  await screen.rerender(view(host, "b", null));
  await expect.element(amount).toHaveValue("250");
  await screen.rerender(view(host, null, null));
  await expect.element(amount).toHaveValue("250");
  await screen.rerender(view(host + "2", "a", null));
  await expect.element(amount).toHaveValue("250");
  await screen.rerender(view(host, "a", null, "reviewMaxRounds"));
  await expect.element(amount).toHaveValue("5");
  await screen.rerender(view(host, "a", null));
  await expect.element(amount).toHaveValue("40");
  await expect.element(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect(onCommit).not.toHaveBeenCalled();
});

it("keeps typed edits local while off and commits an enabled field on Enter", async () => {
  const save = vi.fn(async (budgets: RootBudgets) => budgets);
  await using screen = await render(
    <RootBudgetsSectionView hostId="test-host-typing" synced={DEFAULT_ROOT_BUDGETS} save={save} />,
  );
  const amount = screen.getByLabelText("Root Tool calls / wake", { exact: true });
  const toggle = screen.getByRole("switch", { name: "Limit Root Tool calls / wake" });
  await amount.fill("900");
  await userEvent.keyboard("{Enter}");
  await expect.element(amount).toHaveValue("900");
  expect(save).not.toHaveBeenCalled();
  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...DEFAULT_ROOT_BUDGETS,
    maxToolCallsPerRun: 900,
  });
  await amount.fill("999");
  await userEvent.keyboard("{Enter}");
  await expect.element(amount).toHaveValue("999");
  expect(save).toHaveBeenLastCalledWith({ ...DEFAULT_ROOT_BUDGETS, maxToolCallsPerRun: 999 });
  expect(save).toHaveBeenCalledTimes(2);
});
