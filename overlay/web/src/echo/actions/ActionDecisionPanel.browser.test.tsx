import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@echo/contracts";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ActionDecisionPanel } from "./ActionDecisionPanel";
import { ActionImpactDetails } from "./ActionImpact";
import { initialStepDrafts, stepAnswers, type StepDrafts } from "./actionSteps";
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
    prompt: "Review this change",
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
  variant = "default",
}: {
  readonly target: Action;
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
      variant={variant}
      environmentId={target.environmentId}
      threadId={target.threadId}
    />
  );
}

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
