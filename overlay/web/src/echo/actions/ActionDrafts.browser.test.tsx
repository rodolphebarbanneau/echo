import type { Action, ActionId, ActionStep, EnvironmentId, IsoDateTime } from "@echo/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { reconcileActionAttachments } from "./actionDiscussionState";
import { ActionContinuation } from "./ActionContinuation";
import { useHostActionDrafts } from "./ActionReply";
import { attachClarification, useActionDiscussion } from "./AskFirst";
import { useActionOptionPick } from "./useActionOptionPick";
import { useStepWizard } from "./useStepWizard";

const question: ActionStep = {
  id: "time",
  kind: "text",
  heading: "Start time",
  question: "When should the rollout start?",
};

function request(id: string): Action {
  return {
    id: id as ActionId,
    spaceId: null,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "t3_request",
    sourceRef: id,
    dedupeKey: id,
    kind: "input",
    rank: 1,
    ask: question.question,
    summary: "",
    options: [],
    steps: [question],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-01-01T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
  };
}

function Drafts({ action, host = "one" }: { action: Action; host?: string }) {
  const drafts = useHostActionDrafts(host, action);
  const wizard = useStepWizard(action, drafts, action.status !== "open", async () => {});
  if (action.status !== "open") {
    return (
      <ActionContinuation
        action={action}
        drafts={drafts}
        busy={false}
        queue={{
          origin: {
            presentation: "standard",
            masterId: host,
            spaceId: null,
            collection: { kind: "history" },
            returnTo: null,
          },
          available: true,
          actions: [],
          advance: vi.fn(),
          leave: vi.fn(),
        }}
      />
    );
  }
  return (
    <>
      <button type="button" onClick={() => drafts.setQuestion("Why now?")}>
        Ask
      </button>
      <button type="button" onClick={() => wizard.goToStep(1)}>
        Second
      </button>
      <button
        type="button"
        onClick={() =>
          drafts.clearAnswer(
            action.steps.length ? { answers: drafts.steps } : { note: drafts.answer },
          )
        }
      >
        Submitted
      </button>
      <button type="button" onClick={() => drafts.clearAnswer({ optionId: "later" })}>
        Choose option
      </button>
      <p>{drafts.question}</p>
      <p>{drafts.steps.time}</p>
      <p>{wizard.current?.question}</p>
      {wizard.editor && (
        <input
          value={wizard.editor.text}
          onChange={(event) => wizard.editor?.edit(event.target.value)}
        />
      )}
      {!action.steps.length && (
        <input value={drafts.answer} onChange={(event) => drafts.setAnswer(event.target.value)} />
      )}
      {drafts.previousAnswer && (
        <button onClick={() => drafts.setAnswer(drafts.previousAnswer)}>
          Restore earlier draft
        </button>
      )}
    </>
  );
}

it("keeps writing recoverable but never submits it automatically against a changed review", async () => {
  const action = { ...request("review-change"), steps: [], ask: "Check two items?" };
  await using screen = await render(<Drafts action={action} />);
  await screen.getByRole("textbox").fill("Both are ready.");
  await screen.rerender(
    <Drafts action={{ ...action, ask: "Check four items?", reviewRevision: 1 }} />,
  );
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  await screen.getByRole("button", { name: "Restore earlier draft" }).click();
  await expect.element(screen.getByRole("textbox")).toHaveValue("Both are ready.");
});

it("keeps an unsent reply recoverable after an option is saved and clears it after sending it", async () => {
  const action = {
    ...request("choose-instead"),
    steps: [],
    options: [{ id: "later", label: "Later" }],
  };
  await using screen = await render(<Drafts action={action} />);
  await screen.getByRole("textbox").fill("Wait until Friday");
  await screen.getByRole("button", { name: "Choose option" }).click();
  await screen.rerender(
    <Drafts key="history" action={{ ...action, status: "resolved", resolvedBy: "user" }} />,
  );
  await screen.getByText("Unsent drafts").click();
  await expect.element(screen.getByText("Wait until Friday")).toBeVisible();
  await screen.rerender(<Drafts key="reopen" action={action} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("Wait until Friday");
  await screen.getByRole("button", { name: "Submitted" }).click();
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
});

it("blocks direct choices and cancels pending approval feedback during Ask first", async () => {
  const choose = vi.fn();
  const option = { id: "approve", label: "Approve and run" };
  const action: Action = {
    ...request("ask-first"),
    source: "orchestrator",
    kind: "approval",
    steps: [],
    options: [option],
  };
  function Choices() {
    const [asking, setAsking] = useState(true);
    const pick = useActionOptionPick({
      action,
      asking,
      disabled: false,
      automation: "running",
      delay: 0,
      onChoose: choose,
    });
    return (
      <>
        <button
          type="button"
          disabled={pick.optionDisabled(option)}
          onClick={() => pick.pickOptionWithBeat(option.id)}
        >
          Approve
        </button>
        <button type="button" onClick={() => pick.pickOptionWithBeat(option.id)}>
          Shortcut
        </button>
        <button type="button" onClick={() => setAsking(false)}>
          Back to answer
        </button>
        <button
          type="button"
          onClick={() => {
            pick.pickOptionWithBeat(option.id);
            setAsking(true);
          }}
        >
          Ask before submission
        </button>
        <span>{pick.pickingOptionId ?? "Idle"}</span>
      </>
    );
  }
  await using screen = await render(<Choices />);
  const approve = screen.getByRole("button", { name: "Approve" });
  const back = screen.getByRole("button", { name: "Back to answer" });
  await expect.element(approve).toBeDisabled();
  await screen.getByRole("button", { name: "Shortcut" }).click();
  await expect.element(screen.getByText("Idle")).toBeVisible();
  await back.click();
  await screen.getByRole("button", { name: "Ask before submission" }).click();
  await expect.element(screen.getByText("Idle")).toBeVisible();
  expect(choose).not.toHaveBeenCalled();
  await back.click();
  await approve.click();
  await expect.element(screen.getByText("Idle")).toBeVisible();
  expect(choose).toHaveBeenCalledExactlyOnceWith(action, option.id);
});

it("recovers a native draft after Echo answers without applying it to a new live proposal or host", async () => {
  const open = request("resolved");
  const changed = { ...open, payloadDigest: "effect" };
  await using screen = await render(<Drafts key="open" action={open} />);
  await screen.getByRole("textbox").fill("Tomorrow");
  await screen.getByRole("button", { name: "Ask" }).click();
  await screen.rerender(
    <Drafts key="effect" action={{ ...changed, status: "resolved", resolvedBy: "echo" }} />,
  );
  await screen.getByText("Unsent drafts").click();
  await expect.element(screen.getByText("Tomorrow")).toBeVisible();
  await expect.element(screen.getByText("Why now?")).toBeVisible();
  await screen.rerender(<Drafts key="effect" action={changed} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  await expect.element(screen.getByText("Why now?")).not.toBeInTheDocument();
  await screen.rerender(<Drafts action={open} host="two" />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  await screen.rerender(<Drafts action={open} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("Tomorrow");
  await screen.getByRole("button", { name: "Submitted" }).click();
  await screen.rerender(<Drafts key="return" action={open} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  await expect.element(screen.getByText("Why now?")).toBeVisible();
});

it("hydrates new fields without overwriting edits and clamps the wizard when a form shrinks", async () => {
  const action = request("enrich");
  const second = { ...question, id: "place", question: "Where?", draft: "Paris" };
  const enriched = { ...action, steps: [{ ...question, draft: "Monday" }, second] };
  await using screen = await render(<Drafts action={{ ...action, steps: [] }} />);
  await screen.rerender(<Drafts action={enriched} />);
  const input = screen.getByRole("textbox");
  await expect.element(input).toHaveValue("Monday");
  await input.fill("Friday");
  await screen.getByRole("button", { name: "Second" }).click();
  await expect.element(input).toHaveValue("Paris");
  await screen.rerender(<Drafts action={action} />);
  await expect.element(input).toHaveValue("Friday");
  await input.fill("");
  await screen.rerender(<Drafts action={enriched} />);
  await expect.element(screen.getByText("Friday")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Monday")).not.toBeInTheDocument();
});

function Discussion({ action, host = "one" }: { action: Action; host?: string }) {
  const sideChat = useActionDiscussion({
    action,
    actionId: action.id,
    activeHostEnvironmentId: host as EnvironmentId,
    mutate: vi.fn().mockResolvedValue({ exchangeId: "reply", answer: "Local reply" }),
  });
  return (
    <>
      <button type="button" onClick={() => void sideChat.submitQuestion("Why?")}>
        Ask
      </button>
      <button type="button" onClick={sideChat.clearAttached}>
        Detach
      </button>
      <p>{sideChat.attachedAnswer ? "Attached" : "No attachment"}</p>
      {sideChat.history.map((item) => (
        <p key={item.id}>{item.answer}</p>
      ))}
    </>
  );
}

it("retains a local side-chat note across sync, another question and its acknowledgement", async () => {
  const action = request("side-chat");
  attachClarification("one", action, "My local note");
  const first = { id: "first", question: "When?", answer: "Later", createdAt: action.createdAt };
  const updated = { ...action, askHistory: [first] };
  await using screen = await render(<Discussion action={updated} />);
  await expect.element(screen.getByText("My local note")).toBeVisible();
  await expect.element(screen.getByText("Attached")).toBeVisible();
  await expect.element(screen.getByText("Later")).toBeVisible();
  await screen.getByRole("button", { name: "Ask" }).click();
  await expect.element(screen.getByText("Local reply")).toBeVisible();
  const saved = { ...first, id: "reply", question: "Why?", answer: "Saved reply" };
  await screen.rerender(<Discussion action={{ ...action, askHistory: [first, saved] }} />);
  await expect.element(screen.getByText("My local note")).toBeVisible();
  await expect.element(screen.getByText("Saved reply")).toBeVisible();
  await expect.element(screen.getByText("Attached")).toBeVisible();
  await expect.element(screen.getByText("Local reply")).not.toBeInTheDocument();
  await screen.rerender(<Discussion action={action} host="two" />);
  await expect.element(screen.getByText("My local note")).not.toBeInTheDocument();
  await expect.element(screen.getByText("No attachment")).toBeVisible();
  await screen.rerender(<Discussion action={updated} />);
  await expect.element(screen.getByText("Attached")).toBeVisible();
  await screen.getByRole("button", { name: "Detach" }).click();
  await expect.element(screen.getByText("No attachment")).toBeVisible();
});

it("drops a settled attachment observed while its discussion was closed, preserving snoozed notes", async () => {
  const action = request("another-device");
  for (const host of ["one", "two"]) attachClarification(host, action, "A note");
  reconcileActionAttachments("one", new Map([[action.id, { ...action, status: "dismissed" }]]));
  reconcileActionAttachments("two", new Map([[action.id, { ...action, status: "snoozed" }]]));
  await using screen = await render(<Discussion action={action} />);
  await expect.element(screen.getByText("No attachment")).toBeVisible();
  await screen.rerender(<Discussion host="two" action={action} />);
  await expect.element(screen.getByText("Attached")).toBeVisible();
});

it("clears the attachment on settlement before a request is reopened", async () => {
  const action = request("reopen");
  attachClarification("one", action, "A note");
  await using screen = await render(<Discussion action={action} />);
  await expect.element(screen.getByText("Attached")).toBeVisible();
  await screen.rerender(<Discussion action={{ ...action, status: "resolved" }} />);
  await expect.element(screen.getByText("No attachment")).toBeVisible();
  await screen.rerender(<Discussion key="reopened" action={action} />);
  await expect.element(screen.getByText("No attachment")).toBeVisible();
  await expect.element(screen.getByText("A note")).toBeVisible();
});
