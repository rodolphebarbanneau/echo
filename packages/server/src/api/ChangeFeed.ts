import type { EchoDeltaEntity, EchoSnapshot, EchoSyncEvent } from "@echo/contracts";

import { newId } from "../recordIdentity.ts";

export type ChangeFeedListener = (event: EchoSyncEvent) => void;

interface StoredDelta {
  readonly revision: number;
  readonly changes: ReadonlyArray<EchoDeltaEntity>;
}

const MAX_RETAINED_DELTAS = 500;

export class ChangeFeed {
  /** Scope replay cursors to one running host, including after offline restore. */
  readonly epoch = newId("feed");
  private readonly deltas: Array<StoredDelta> = [];
  private readonly listeners = new Set<ChangeFeedListener>();

  private readonly beforeReplay: (() => void) | undefined;

  constructor(beforeReplay?: () => void) {
    this.beforeReplay = beforeReplay;
  }

  publish(revision: number, changes: ReadonlyArray<EchoDeltaEntity>): void {
    if (changes.length === 0) return;
    this.deltas.push({ revision, changes });
    if (this.deltas.length > MAX_RETAINED_DELTAS) {
      this.deltas.splice(0, this.deltas.length - MAX_RETAINED_DELTAS);
    }
    const event: EchoSyncEvent = { type: "delta", revision, changes };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate failing/disconnected listeners so remaining subscribers still receive deltas.
      }
    }
  }

  getDeltasSince(since: number, currentRevision?: number): ReadonlyArray<StoredDelta> | null {
    this.beforeReplay?.();
    if (this.deltas.length === 0) {
      if (currentRevision !== undefined) {
        return since === currentRevision ? [] : null;
      }
      return since === 0 ? [] : null;
    }
    const oldest = this.deltas[0]!;
    const latest = this.deltas[this.deltas.length - 1]!;
    const effectiveRevision = currentRevision ?? latest.revision;
    if (since > effectiveRevision) {
      return null;
    }
    if (since < oldest.revision - 1) {
      return null;
    }
    return this.deltas.filter((d) => d.revision > since);
  }

  subscribe(
    since: number | undefined,
    getSnapshot: () => EchoSnapshot,
    listener: ChangeFeedListener,
  ): () => void {
    if (since === undefined) {
      listener({ type: "snapshot", snapshot: getSnapshot() });
    } else if (this.deltas.length === 0) {
      const snapshot = getSnapshot();
      const missed = this.getDeltasSince(since, snapshot.revision);
      if (missed === null) {
        listener({ type: "snapshot", snapshot });
      } else {
        for (const delta of missed) {
          listener({ type: "delta", revision: delta.revision, changes: delta.changes });
        }
      }
    } else {
      const missed = this.getDeltasSince(since);
      if (missed === null) {
        listener({ type: "snapshot", snapshot: getSnapshot() });
      } else {
        for (const delta of missed) {
          listener({ type: "delta", revision: delta.revision, changes: delta.changes });
        }
      }
    }
    return this.listen(listener);
  }

  listen(listener: ChangeFeedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
