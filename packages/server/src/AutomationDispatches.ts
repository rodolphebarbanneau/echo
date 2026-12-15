import type { Action, EffectPayload } from "@echo/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Only raise this before a native command leaves Echo. Once a send has
// started the receipt, even if it arrives during a pause, is authoritative.
export class AutomationPausedError extends Schema.TaggedError<AutomationPausedError>()(
  "AutomationPausedError",
  { message: Schema.String },
) {}

export const isAutomationPausedError = Schema.is(AutomationPausedError);

// T3 resolves both decisions as cancellation. Neither creates a message-mode
// follow-up. Never permit feedback or input fields through this exception.
export function isNativeDenial(payload: EffectPayload): payload is Extract<
  EffectPayload,
  { kind: "answer_request" }
> & {
  decision: "reject" | "cancel";
} {
  return (
    payload.kind === "answer_request" &&
    (payload.decision === "reject" || payload.decision === "cancel") &&
    payload.answers === undefined &&
    payload.text === undefined
  );
}

export function isUserDenial(action: Action | null, payload: EffectPayload) {
  return (
    isNativeDenial(payload) &&
    action?.kind === "approval" &&
    action.status === "resolved" &&
    action.resolvedBy === "user" &&
    action.resolution?.optionId === payload.decision &&
    action.source === payload.source &&
    action.sourceRef === payload.requestId &&
    action.environmentId === payload.environmentId &&
    action.threadId === payload.threadId
  );
}

// Scope to one open workspace. A stop takes a snapshot of submissions that
// already passed their final check. The snapshot must include registration
// of the resulting worker and its receipt, but never waits for a model turn.
export class AutomationDispatches {
  private readonly pending = new Set<Promise<void>>();
  stopping = false;
  begin() {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.pending.add(promise);
    return () => {
      this.pending.delete(promise);
      resolve();
    };
  }
  async drain(timeoutMs: number) {
    if (!this.pending.size) return true;
    const pending = Promise.all(this.pending);
    const result = await Effect.runPromise(
      Effect.promise(() => pending).pipe(Effect.timeoutOption(timeoutMs)),
    );
    return Option.isSome(result);
  }
}
