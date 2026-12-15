import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ProjectId } from "@t3tools/contracts";
import { expect, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import type { Screen } from "../../../test/render";
import { scopeThreadRef, useQuietThreadShells, useT3Projects } from "../t3";

const activeToggle = () => page.getByTestId("sidebar-active-shelf-toggle");

export async function expand() {
  const toggle = activeToggle();
  await expect.element(toggle).toBeInTheDocument();
  if (toggle.element().getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
}

export function preparePendingRequest(
  project: EnvironmentProject,
  threadShell: (projectId: ProjectId, index: number) => EnvironmentThreadShell,
) {
  const current = threadShell(project.id, 0);
  const threadRef = scopeThreadRef(project.environmentId, current.id);
  vi.mocked(useT3Projects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    current,
    threadShell(project.id, 1),
    { ...threadShell(project.id, 2), hasPendingApprovals: true },
  ]);
  return {
    route: { kind: "server" as const, threadRef },
    actions: {
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(() => Promise.resolve(null)),
      routeDraftId: null,
      routeThreadRef: threadRef,
    },
  };
}

export async function expectClosedWithPendingRequest(screen: Screen) {
  const toggle = activeToggle().element();
  expect(toggle.textContent?.replace(/[^0-9]/g, "")).toBe("3");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
  await expect.element(screen.getByText("Thread 2").first()).toBeVisible();
  expect(screen.container.querySelector('[data-thread-item$="thread-1"]')).toBeNull();
}

export async function verifySelectionOnCollapse(
  screen: Screen,
  currentRow: () => Locator,
  hiddenKey: string,
  readSelection: () => { selectedThreadKeys: ReadonlySet<string> },
) {
  const toggle = activeToggle();
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(currentRow()).toHaveAttribute("aria-current", "page");
  expect(readSelection().selectedThreadKeys.has(hiddenKey)).toBe(false);
  expect(screen.container.querySelector(`[data-sidebar-row="${hiddenKey}"]`)).toBeNull();
  await userEvent.click(toggle);
}
