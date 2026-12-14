import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AddEnvironmentDialog } from "../t3";

it("fills the native host and code from a one-time link and waits for confirmation", async () => {
  const connected = vi.fn();
  await using _screen = await render(
    <AddEnvironmentDialog
      open
      hideTrigger
      routeTarget={null}
      savedEnvironments={[]}
      error={null}
      onConnected={connected}
      onOpenChange={vi.fn()}
      onErrorChange={vi.fn()}
    />,
  );
  const host = page.getByRole("textbox", { name: "Host" });
  const code = page.getByRole("textbox", { name: "Pairing code" });
  await expect.element(host).toBeVisible();
  await host.fill("https://office.example/pair#token=once");
  await expect.element(host).toHaveValue("https://office.example");
  await expect.element(code).toHaveValue("once");
  await expect
    .element(page.getByRole("button", { name: "Add environment", exact: true }))
    .toBeVisible();
  expect(connected).not.toHaveBeenCalled();
});

it("does not present a second connection form for an already connected machine", async () => {
  await using _screen = await render(
    <AddEnvironmentDialog
      open
      hideTrigger
      routeTarget={null}
      savedEnvironments={[]}
      error={null}
      onOpenChange={vi.fn()}
      onErrorChange={vi.fn()}
      machine={{
        title: "Allow execution on Laptop?",
        description: "Authorize Personal",
        controls: <button type="button">Allow workspace execution</button>,
        showConnectionFields: false,
        authorizeExecution: true,
      }}
    />,
  );
  await expect
    .element(page.getByRole("button", { name: "Allow workspace execution" }))
    .toBeVisible();
  await expect.element(page.getByRole("textbox", { name: "Host" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Add machine" })).not.toBeInTheDocument();
});
