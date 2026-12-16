import {
  isWorkerQuestion,
  workerQuestionAccess,
  workerFactPreview,
  workerChoiceNotes,
} from "./workerQuestions";
import {
  ECHO_RPC_METHODS,
  type Action,
  type ActionStep,
  type ActionStepChoice,
  type WorkerQuestionContext,
} from "@echo/contracts";
import { useEffect, useState } from "react";
import { useEcho } from "../EchoProvider";
import { useOpenAction } from "./useActionOrigin";

export interface QuestionFacts {
  readonly byStep: ReadonlyMap<string, WorkerQuestionContext>;
  readonly status: "loading" | "ready" | "unavailable";
  readonly retry?: () => void;
  readonly unavailableReason?: string;
}

// Evidence belongs to the source run, not the snapshot. Discard a response
// immediately on a connection, permission, assignment or membership change.
export function useWorkerQuestionFacts(action: Action | null): QuestionFacts | undefined {
  const { activeHostEnvironmentId, state, status, rpc } = useEcho();
  const [attempt, setAttempt] = useState(0);
  const target =
    isWorkerQuestion(action) && action.steps.some((step) => step.workerContext) ? action : null;
  const environment = target?.environmentId
    ? state.environments.get(target.environmentId)
    : undefined;
  const offline =
    status !== "connected" ||
    !activeHostEnvironmentId ||
    (!!environment && environment.status !== "connected");
  const access = !offline && target ? workerQuestionAccess(state, target) : null;
  const actionId = target?.id;
  const request =
    access && target
      ? JSON.stringify([
          activeHostEnvironmentId,
          access,
          actionId,
          target.sourceRef,
          target.status,
          target.steps,
          environment?.scopes,
          attempt,
        ])
      : null;
  const { hello, members } = state;
  const [result, setResult] = useState<{
    request: string;
    hello: typeof hello;
    members: typeof members;
    rpc: typeof rpc;
    rows: readonly WorkerQuestionContext[];
  }>();
  // Invalidate before rendering, including a disconnect followed by a reconnect
  // with the same IDs. A late response cannot restore the old worker's facts.
  const current =
    result &&
    result.request === request &&
    result.rpc === rpc &&
    result.hello === hello &&
    result.members === members;
  if (result && !current) setResult(undefined);
  useEffect(() => {
    if (!request || !actionId) return;
    let active = true;
    const finish = (rows: readonly WorkerQuestionContext[]) => {
      if (active) setResult({ request, rpc, hello, members, rows });
    };
    void rpc<readonly WorkerQuestionContext[]>(ECHO_RPC_METHODS.actionsWorkerContext, {
      actionId,
    }).then(finish, () => finish([]));
    return () => {
      active = false;
    };
  }, [request, actionId, rpc, hello, members]);
  if (!target) return;
  const rows = current ? result.rows : undefined;
  const byStep = new Map(rows?.map((row) => [row.stepId, row]));
  return {
    byStep,
    status:
      request && !rows
        ? "loading"
        : target.steps.every((s) => !s.workerContext || byStep.has(s.id))
          ? "ready"
          : "unavailable",
    ...(request
      ? { retry: () => setAttempt((previous) => previous + 1) }
      : {
          unavailableReason: offline
            ? "Waiting for the worker’s machine to reconnect. Details will refresh automatically."
            : "Access to the source changed. Check this worker’s Space and Goal links.",
        }),
  };
}

function PreviousChoice({
  previous,
}: {
  readonly previous: NonNullable<WorkerQuestionContext["previous"]>;
}) {
  const openAction = useOpenAction();
  const { state } = useEcho();
  const original = state.actions.get(previous.actionId);
  if (!original) return <p>{previous.change}</p>;
  return (
    <p>
      {previous.change}{" "}
      <button
        type="button"
        className="cursor-pointer underline underline-offset-2 hover:text-foreground"
        onClick={() => openAction(original.id, { spaceId: original.spaceId })}
      >
        {previous.answer ? "Previous answer · " + previous.answer : "See earlier decision"}
      </button>
    </p>
  );
}

export function WorkerQuestionFacts({
  facts,
  stepId,
  id,
  withOptions = false,
}: {
  readonly facts: QuestionFacts | undefined;
  readonly stepId: string;
  readonly id?: string;
  readonly withOptions?: boolean;
}) {
  if (!facts) return null;
  const context = facts.byStep.get(stepId);
  if (!context)
    return facts.status === "loading" ? (
      <span role="status" className="text-xs text-muted-foreground">
        Loading worker details…
      </span>
    ) : (
      <div role="status" className="text-xs leading-relaxed text-muted-foreground">
        {facts.unavailableReason ?? "Worker details are unavailable."}{" "}
        {facts.retry && (
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2 hover:text-foreground"
            onClick={facts.retry}
          >
            Retry
          </button>
        )}
      </div>
    );
  const [lead, ...other] = context.facts;
  const preview = lead && workerFactPreview(lead);
  const long = preview !== lead;
  return (
    <div
      id={id}
      className="min-w-0 space-y-1.5 text-xs leading-relaxed wrap-anywhere text-muted-foreground"
      aria-live="polite"
    >
      {context.subject ? <p className="font-medium text-foreground">{context.subject}</p> : null}
      {lead ? <p>Worker report · {preview}</p> : null}
      {long || other.length ? (
        <details key={stepId}>
          <summary className="cursor-pointer font-medium hover:text-foreground">
            Supporting details
          </summary>
          <ul className="mt-1 list-disc space-y-1 ps-4">
            {(long ? context.facts : other).map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {context.redacted ? <p>Some worker details were withheld.</p> : null}
      {context.previous ? <PreviousChoice previous={context.previous} /> : null}
      {withOptions
        ? context.consequences.map(({ label, detail }) => (
            <p key={label}>
              <strong className="font-medium text-foreground">{label}</strong> · {detail}
            </p>
          ))
        : null}
    </div>
  );
}

export function workerStepTitle(
  step: ActionStep,
  facts: QuestionFacts | undefined,
  fallback: string,
) {
  const context = facts?.byStep.get(step.id);
  return context?.subject ?? context?.facts[0] ?? fallback;
}

export function ChoiceDetails({
  choice,
  context,
}: {
  readonly choice: ActionStepChoice;
  readonly context: WorkerQuestionContext | undefined;
}) {
  const { consequence, description, rationale } = workerChoiceNotes(choice, context);
  return (
    <>
      {consequence && (
        <span className="mt-0.5 block text-xs leading-relaxed wrap-anywhere text-muted-foreground">
          {consequence}
        </span>
      )}
      {description && (
        <span className="mt-0.5 block text-xs leading-relaxed wrap-anywhere text-muted-foreground">
          {rationale && <span className="font-medium text-foreground/80">Why recommended: </span>}
          {description}
        </span>
      )}
    </>
  );
}
