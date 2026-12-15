import type { Action, ActionId, EnvironmentId, IsoDateTime } from "@echo/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import type { EchoContextValue } from "../EchoProvider";
import { AskFirst, useActionDiscussion } from "./AskFirst";

const question = "What information do you need from me, and why?";

function openRequest(id: string): Action {
  return {
    id: id as ActionId,
    spaceId: null,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: id,
    kind: "input",
    rank: 1,
    ask: "When should the rollout start?",
    summary: "",
    options: [],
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
    createdAt: "2026-01-01T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
  };
}

function Discussion(props: {
  readonly paused?: boolean;
  readonly action: Action;
  readonly mutate: EchoContextValue["mutate"];
  readonly onAnswered: (question: string) => void;
}) {
  const sideChat = useActionDiscussion({
    ...props,
    actionId: props.action.id,
    activeHostEnvironmentId: "test" as EnvironmentId,
    originSpaceId: null,
  });
  // Observe each exchange directly, independently of the lazy Markdown renderer.
  return (
    <>
      <AskFirst sideChat={{ ...sideChat, history: [] }} highlighted />
      {sideChat.history.map((item) => (
        <p key={item.id}>{item.answer}</p>
      ))}
    </>
  );
}

it("keeps questions on hold until workspace automation resumes", async () => {
  const props = { action: openRequest("paused"), mutate: vi.fn(), onAnswered: vi.fn() };
  await using screen = await render(<Discussion {...props} paused />);
  await expect.element(screen.getByText("Resume automation to ask a question.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: question })).not.toBeInTheDocument();
  expect(props.mutate).not.toHaveBeenCalled();
  await screen.rerender(<Discussion {...props} />);
  await expect.element(screen.getByRole("button", { name: question })).toBeVisible();
});

it("keeps a retry pending when the request the user stopped waiting for replies late", async () => {
  const action = openRequest("retry");
  const first = Promise.withResolvers<{ exchangeId: string; answer: string }>();
  const retry = Promise.withResolvers<{ exchangeId: string; answer: string }>();
  const mutate = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const onAnswered = vi.fn();
  await using screen = await render(
    <Discussion action={action} mutate={mutate} onAnswered={onAnswered} />,
  );
  await screen.getByRole("button", { name: question }).click();
  const stop = screen.getByRole("button", { name: "Stop waiting" });
  await stop.click();
  await screen.getByRole("button", { name: "Retry question" }).click();
  expect(mutate).toHaveBeenCalledTimes(2);
  await act(() => first.resolve({ exchangeId: "first", answer: "Old reply" }));
  await expect.element(stop).toBeVisible();
  expect(onAnswered).not.toHaveBeenCalled();
  await act(() => retry.resolve({ exchangeId: "retry", answer: "New reply" }));
  await expect.element(screen.getByText("New reply")).toBeVisible();
  await expect.element(screen.getByText("Old reply")).not.toBeInTheDocument();
  await expect.element(stop).not.toBeInTheDocument();
  expect(onAnswered).toHaveBeenCalledExactlyOnceWith(question);
});

it("finishes waiting on a live update and ignores a later RPC response", async () => {
  const action = openRequest("live-update");
  const rpc = Promise.withResolvers<{ exchangeId: string; answer: string }>();
  const mutate = vi.fn().mockReturnValueOnce(rpc.promise);
  const onAnswered = vi.fn();
  await using screen = await render(
    <Discussion action={action} mutate={mutate} onAnswered={onAnswered} />,
  );
  await screen.getByRole("button", { name: question }).click();
  const stop = screen.getByRole("button", { name: "Stop waiting" });
  await expect.element(stop).toBeVisible();
  const updated: Action = {
    ...action,
    askHistory: [{ id: "synced", question, answer: "Saved reply", createdAt: action.createdAt }],
  };
  await screen.rerender(<Discussion action={updated} mutate={mutate} onAnswered={onAnswered} />);
  await expect.element(screen.getByText("Saved reply")).toBeVisible();
  await expect.element(stop).not.toBeInTheDocument();
  expect(onAnswered).toHaveBeenCalledExactlyOnceWith(question);
  await act(() => rpc.resolve({ exchangeId: "synced", answer: "Saved reply" }));
  await expect.element(screen.getByText("Saved reply")).toBeVisible();
  expect(onAnswered).toHaveBeenCalledExactlyOnceWith(question);
});

it("removes clarification and side chat when an Orchestrator adds a private step", async () => {
  const action = openRequest("private-step");
  const mutate = vi.fn();
  const onAnswered = vi.fn();
  const stage = (current: Action) => (
    <Discussion action={current} mutate={mutate} onAnswered={onAnswered} />
  );
  await using screen = await render(stage(action));
  const thread = screen.getByRole("button", { name: "Ask in thread side-chat" });
  const ask = screen.getByRole("button", { name: question });
  await expect.element(thread).toBeVisible();
  await expect.element(ask).toBeVisible();
  await screen.rerender(
    stage({
      ...action,
      steps: [{ id: "token", kind: "secret", heading: "Sign in", question: "Use the worker" }],
    }),
  );
  await expect.element(thread).not.toBeInTheDocument();
  await expect.element(ask).not.toBeInTheDocument();
  expect(mutate).not.toHaveBeenCalled();
});
