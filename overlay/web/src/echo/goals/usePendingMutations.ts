import { useRef, useState } from "react";

/** Disable only the control being saved. A second event (e.g. blur after
 * Enter) can arrive before React renders the disabled control. */
export function usePendingMutations() {
  const running = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const isPending = (key: string) => pending.has(key);
  async function runWithPending(key: string, operation: () => Promise<void>) {
    if (running.current.has(key)) return;
    running.current.add(key);
    setPending(new Set(running.current));
    try {
      await operation();
    } finally {
      running.current.delete(key);
      setPending(new Set(running.current));
    }
  }
  return { isPending, runWithPending };
}
