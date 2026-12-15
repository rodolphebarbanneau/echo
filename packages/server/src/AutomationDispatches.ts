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

// Scope to one open workspace. A stop takes a snapshot of submissions that
// already passed their final check. The snapshot must include registration
// of the resulting worker and its receipt, but never waits for a model turn.
export class AutomationDispatches {
  private readonly pending = new Set<Promise<void>>();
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
