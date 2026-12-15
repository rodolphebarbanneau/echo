import {
  DEFAULT_ROOT_BUDGETS,
  LEGACY_DEFAULT_SPACE_BUDGETS,
  type RootBudgets,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { RootBudgetsSectionView } from "./RootBudgetsSection";

it.each(["feed first", "reply first"])(
  "honors a remote reset after opting in to a Root limit (%s)",
  async (order) => {
    const enabled = {
      ...DEFAULT_ROOT_BUDGETS,
      orchestratorRunsPerHour: LEGACY_DEFAULT_SPACE_BUDGETS.orchestratorRunsPerHour,
    };
    const reply = Promise.withResolvers<RootBudgets>();
    const save = vi.fn().mockReturnValueOnce(reply.promise);
    const view = (synced: RootBudgets) => <RootBudgetsSectionView synced={synced} save={save} />;
    await using screen = await render(view({ ...DEFAULT_ROOT_BUDGETS }));
    const reset = screen.getByRole("button", { name: "Turn all off" });
    const hourly = screen.getByRole("switch", { name: "Root Wakes / hour", exact: true });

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
