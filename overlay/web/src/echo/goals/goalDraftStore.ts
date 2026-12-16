export interface Draft {
  readonly value: string;
  readonly error?: string;
}

// Drafts live only for this Echo connection. A navigation or reconnect can remount
// a screen while its request is still in flight, including after another edit.
export function createGoalDraftStore() {
  const values = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(callback: () => void) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    read(key: string) {
      return values.get(key);
    },
    edit(key: string, value: string) {
      values.set(key, { value });
      publish();
    },
    finish(key: string, submitted: Draft | undefined, ok: boolean) {
      if (!submitted || values.get(key) !== submitted) return;
      if (ok) values.delete(key);
      else
        values.set(key, {
          value: submitted.value,
          error:
            "Save unconfirmed. Your draft is still here. Check the saved value before retrying.",
        });
      publish();
    },
  };
}
