import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ActionDecisionPanel } from "./ActionDecisionPanel";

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
