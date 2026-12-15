import {
  EchoRpcError,
  WORKER_REPORT_JSON_SCHEMA,
  WORKER_REPORT_SCHEMA_TAG,
  workerLaunchMode,
  type EffectPayload,
  type ManagedThreadPurpose,
  type RunId,
  type SpacePolicy,
} from "@echo/contracts";
import { isRuntimeModeAbove } from "@t3tools/contracts";
import { WORKER_REPORT_INSTRUCTION } from "./WorkerReport.ts";

/** An approval authorizes the original launch, never an exception to a newer permission limit. */
export function assertWorkerLaunchMode(
  launch: Extract<EffectPayload, { kind: "launch_thread" }>,
  policy: SpacePolicy | null,
) {
  if (!policy || isRuntimeModeAbove(workerLaunchMode(launch), policy.threadRuntimeMode))
    throw new EchoRpcError({
      code: "conflict",
      reason: "This launch exceeds the Space’s current worker permissions. Request a new launch.",
    });
}

/** Freeze the report request with the proposed operation, before consent and digest calculation.
 * A previously approved effect goes to the gateway unchanged. */
export function prepareWorkerEffect<P extends EffectPayload>(
  payload: P,
  purpose?: ManagedThreadPurpose,
): P {
  if (
    (payload.kind !== "launch_thread" && payload.kind !== "send_message") ||
    (payload.kind === "launch_thread" ? payload.purpose : purpose) === "review" ||
    "outputSchema" in payload
  )
    return payload;
  const text = payload.kind === "launch_thread" ? payload.prompt : payload.message;
  // Provider commands and messages tied to an existing turn cannot owe an output.
  if (text.trimStart().startsWith("/")) return payload;
  const requested = text.includes(WORKER_REPORT_INSTRUCTION)
    ? text
    : text + "\n\n" + WORKER_REPORT_INSTRUCTION;
  return {
    ...payload,
    workerReport: WORKER_REPORT_SCHEMA_TAG,
    ...(payload.kind === "launch_thread" ? { prompt: requested } : { message: requested }),
  };
}

type WorkerMessage = Extract<EffectPayload, { kind: "send_message" | "launch_thread" }>;

/** T3 interprets a schema as a request for a whole new run. Leave automatic delivery and
 * provider commands alone unless the approved operation explicitly requested a report. */
export function workerOutput(effect: WorkerMessage, supported: boolean) {
  if (
    !supported ||
    effect.workerReport !== WORKER_REPORT_SCHEMA_TAG ||
    (effect.kind === "launch_thread" && effect.purpose === "review")
  )
    return {};
  return { outputSchema: WORKER_REPORT_JSON_SCHEMA };
}

export function workerDelivery(
  effect: Extract<WorkerMessage, { kind: "send_message" }>,
  hasActiveRun: boolean,
  supported: boolean,
) {
  return {
    ...workerOutput(effect, supported),
    ...(effect.workerReport === WORKER_REPORT_SCHEMA_TAG
      ? hasActiveRun
        ? { explicitQueue: true as const }
        : {}
      : { deliveryIntent: "auto" as const }),
    dispatchMode: hasActiveRun
      ? { type: "queue_after_active" as const }
      : { type: "start_immediately" as const },
  };
}

/** Replayed receipts can include several newer runs. Never use the latest ordinal here. */
export function launchedWorkerRun(
  projection:
    | { readonly runs?: ReadonlyArray<{ readonly userMessageId?: string; readonly id?: RunId }> }
    | undefined,
  messageId: string,
) {
  const runs = projection?.runs;
  if (!Array.isArray(runs)) return {};
  const matches = runs.filter((candidate) => candidate?.userMessageId === messageId);
  const id: unknown = matches.length === 1 ? matches[0]?.id : undefined;
  return typeof id === "string" && id.trim() ? { runId: id as RunId } : {};
}
