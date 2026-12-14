import "~/index.css";
import "~/echo/echo.css";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

it.each([
  { width: 1024, count: 3, multiSelect: false },
  { width: 390, count: 9, multiSelect: true },
])(
  "aligns question shortcuts with the header and first line at $width px",
  async ({ width, count, multiSelect }) => {
    await page.viewport(width, 800);
    const options = Array.from({ length: count }, (_, index) => ({
      label: `Option ${index + 1}`,
      description: "An explanation that can wrap independently of the answer and shortcut.",
    }));
    await using screen = await render(
      <ComposerBanner.Root>
        <ComposerPendingUserInputPanel
          pendingUserInputs={[
            {
              requestId: RuntimeRequestId.make("traffic"),
              createdAt: "2026-10-31T00:00:00.000Z",
              dismissible: true,
              responseCapability: "live",
              questions: [
                {
                  id: "split",
                  header: "Traffic split",
                  question: "How much traffic?",
                  options,
                  multiSelect,
                },
              ],
            },
          ]}
          cwd={undefined}
          threadRef={{
            environmentId: EnvironmentId.make("env"),
            threadId: ThreadId.make("thread"),
          }}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={vi.fn(() => true)}
          onAdvance={vi.fn()}
          onDismiss={vi.fn()}
        />
      </ComposerBanner.Root>,
    );
    await expect.element(screen.getByText("Option 1")).toBeVisible();
    await document.fonts.ready;
    const banner = screen.container.querySelector('[data-slot="composer-banner"]')!;
    const bounds = banner.getBoundingClientRect();
    const title = screen.getByText("Traffic split").element().getBoundingClientRect();
    const dismiss = banner
      .querySelector("[data-pending-user-input-dismiss]")!
      .getBoundingClientRect();
    const keys = banner.querySelectorAll("button[aria-pressed] kbd");
    expect(keys.length).toBe(count);
    for (const [index, key] of keys.entries()) {
      const box = key.getBoundingClientRect();
      const label = screen.getByText(options[index]!.label).element().getBoundingClientRect();
      expect(Math.abs(bounds.right - box.right - (title.left - bounds.left))).toBeLessThan(1);
      expect(Math.abs(box.x + box.width / 2 - (dismiss.x + dismiss.width / 2))).toBeLessThan(1);
      expect(Math.abs(box.y + box.height / 2 - (label.y + label.height / 2))).toBeLessThan(1);
    }
  },
);
