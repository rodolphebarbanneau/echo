import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import {
  AutomationHeaderControlView,
  AutomationStatusBannerView,
  StopAllAutomationDialog,
} from "./AutomationControls";

it("opens header automation menu, distinguishes pause from stop all, and does not toggle optimistically", async () => {
  const onPause = vi.fn();
  const onResume = vi.fn();
  const onRequestStop = vi.fn();
  const onRetryStop = vi.fn();

  await using screen = await render(
    <AutomationHeaderControlView
      isPaused={false}
      offline={false}
      pending={null}
      visibleIssue={null}
      onPause={onPause}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryStop={onRetryStop}
    />,
  );

  const trigger = screen.getByRole("button", { name: "Pause or stop workspace automation" });
  await expect.element(trigger).toBeVisible();
  await trigger.click();

  const pauseItem = page.getByRole("menuitem", { name: /^Pause automation/ });
  const stopItem = page.getByRole("menuitem", { name: /^Stop all/ });
  await expect.element(pauseItem).toBeVisible();
  await expect.element(stopItem).toBeVisible();
  await expect
    .element(page.getByText(/Turns already queued in threads can still run/))
    .toBeVisible();

  await pauseItem.click();
  expect(onPause).toHaveBeenCalledOnce();
  // Remains unpaused until SSE updates isPaused.
  await expect
    .element(screen.getByRole("button", { name: "Pause or stop workspace automation" }))
    .toBeVisible();

  await screen.rerender(
    <AutomationHeaderControlView
      isPaused
      offline={false}
      pending={null}
      visibleIssue={{
        kind: "stop_partial",
        interrupted: 1,
        failures: ["Worker box · Lint"],
      }}
      onPause={onPause}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryStop={onRetryStop}
    />,
  );

  await screen.getByRole("button", { name: /Automation paused/ }).click();
  await expect.element(page.getByRole("menuitem", { name: /^Resume automation/ })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: /^Retry stop all/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /^Resume automation/ }).click();
  expect(onResume).toHaveBeenCalledOnce();
});

it("confirms destructive Stop all opened from the menu with concise scope explanation", async () => {
  const onConfirm = vi.fn();

  function Harness() {
    const [confirmOpen, setConfirmOpen] = useState(false);
    return (
      <>
        <AutomationHeaderControlView
          isPaused={false}
          offline={false}
          pending={null}
          visibleIssue={null}
          onPause={vi.fn()}
          onResume={vi.fn()}
          onRequestStop={() => setConfirmOpen(true)}
          onRetryStop={vi.fn()}
        />
        <StopAllAutomationDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onConfirm={() => {
            setConfirmOpen(false);
            onConfirm();
          }}
        />
      </>
    );
  }

  await using screen = await render(<Harness />);

  await screen.getByRole("button", { name: "Pause or stop workspace automation" }).click();
  await page.getByRole("menuitem", { name: /^Stop all/ }).click();

  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByText("Stop all automation in this workspace?")).toBeVisible();
  await expect.element(page.getByText(/Root and every Space/)).toBeVisible();
  await expect.element(page.getByText(/Echo-managed workers/)).toBeVisible();
  await expect.element(page.getByText(/Other conversations can keep running/i)).toBeVisible();

  // Initial focus lands on Cancel so accidental Enter never triggers destructive Stop all.
  await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(onConfirm).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Pause or stop workspace automation" }).click();
  await page.getByRole("menuitem", { name: /^Stop all/ }).click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Stop all", exact: true })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("renders slim paused banner with operator Resume, hides controls when read-only, and surfaces failures for retry", async () => {
  const onResume = vi.fn();
  const onRequestStop = vi.fn();
  const onRetryOperation = vi.fn();
  const onDismissIssue = vi.fn();

  await using screen = await render(
    <AutomationStatusBannerView
      isPaused={false}
      canOperate
      offline={false}
      pending="stop"
      visibleIssue={null}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryOperation={onRetryOperation}
      onDismissIssue={onDismissIssue}
    />,
  );

  // Stopping shows progress without optimistically claiming automation is already paused.
  await expect.element(screen.getByText(/Stopping Echo automation/)).toBeVisible();
  await expect.element(screen.getByText("Automation paused")).not.toBeInTheDocument();

  await screen.rerender(
    <AutomationStatusBannerView
      isPaused
      canOperate={false}
      offline={false}
      pending={null}
      visibleIssue={null}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryOperation={onRetryOperation}
      onDismissIssue={onDismissIssue}
    />,
  );

  await expect.element(screen.getByText("Automation paused")).toBeVisible();
  await expect
    .element(screen.getByText(/Turns already sent to threads can still run/))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Resume" })).not.toBeInTheDocument();

  await screen.rerender(
    <AutomationStatusBannerView
      isPaused
      canOperate
      offline={false}
      pending={null}
      visibleIssue={null}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryOperation={onRetryOperation}
      onDismissIssue={onDismissIssue}
    />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  expect(onResume).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Stop all" }).click();
  expect(onRequestStop).toHaveBeenCalledOnce();

  // Partial stop failure exposes every real failure and a 1-click Retry stop all button.
  await screen.rerender(
    <AutomationStatusBannerView
      isPaused
      canOperate
      offline={false}
      pending={null}
      visibleIssue={{
        kind: "stop_partial",
        interrupted: 1,
        failures: [
          "Laptop · Build PR",
          "VPS couldn’t be reached. Check the connection and stop again.",
        ],
      }}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryOperation={onRetryOperation}
      onDismissIssue={onDismissIssue}
    />,
  );

  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("Laptop · Build PR")).toBeVisible();
  await expect.element(screen.getByText(/VPS couldn’t be reached/)).toBeVisible();
  await screen.getByRole("button", { name: "Retry stop all" }).click();
  expect(onRetryOperation).toHaveBeenCalledWith("stop");

  // RPC error exposes exact message and retries the failed operation.
  await screen.rerender(
    <AutomationStatusBannerView
      isPaused
      canOperate
      offline={false}
      pending={null}
      visibleIssue={{
        kind: "error",
        operation: "resume",
        message: "The pause changed. Refresh before resuming.",
      }}
      onResume={onResume}
      onRequestStop={onRequestStop}
      onRetryOperation={onRetryOperation}
      onDismissIssue={onDismissIssue}
    />,
  );

  await expect
    .element(screen.getByText("The pause changed. Refresh before resuming."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(onRetryOperation).toHaveBeenLastCalledWith("resume");
  await screen.getByRole("button", { name: "Dismiss error" }).click();
  expect(onDismissIssue).toHaveBeenCalledOnce();
});
