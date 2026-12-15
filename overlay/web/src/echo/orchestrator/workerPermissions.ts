import { scopedThreadIdentityKey, type OrchestratorWork, type RuntimeMode } from "@echo/contracts";

export type Worker = OrchestratorWork["workers"][number];
export type EditableWorker = Worker & { assignmentRevision: number; runtimeMode: RuntimeMode };

export function workerModeRestrictions(
  mode: RuntimeMode,
  targets: readonly {
    name: string;
    machineDenial: string | undefined;
    supported: readonly RuntimeMode[] | undefined;
  }[],
  fallbackWarning: string,
) {
  const restrictions = targets.flatMap(({ name, machineDenial, supported }) => {
    const reason =
      machineDenial ??
      (supported?.length && !supported.includes(mode) ? fallbackWarning : undefined);
    return reason ? [targets.length > 1 ? `${name} · ${reason}` : reason] : [];
  });
  return {
    disabled: restrictions.length > 0 && restrictions.length === targets.length,
    warning: restrictions.join("\n"),
  };
}

export function editableWorker(worker: Worker): worker is EditableWorker {
  return (
    worker.canChangeRuntimeMode === true &&
    worker.managed &&
    !worker.settled &&
    worker.status !== "offline" &&
    worker.runtimeMode !== undefined &&
    worker.assignmentRevision !== undefined
  );
}

export function permissionKey(worker: Worker) {
  return JSON.stringify([
    scopedThreadIdentityKey(worker.environmentId, worker.threadId),
    worker.spaceId,
    worker.assignmentRevision,
  ]);
}

export interface SavedWorkerMode {
  readonly updatedAt: string;
  readonly runtimeMode: RuntimeMode;
}

/** A new work poll can finish while a bulk change is still running. Keep an acknowledged
 * mode only for the same assignment and native shell revision. */
export function withSavedMode(worker: Worker, saved: ReadonlyMap<string, SavedWorkerMode>): Worker {
  const entry = saved.get(permissionKey(worker));
  return entry && entry.updatedAt === worker.updatedAt && editableWorker(worker)
    ? { ...worker, runtimeMode: entry.runtimeMode }
    : worker;
}

/** Freeze exactly the workers shown at confirmation. Never re-enumerate after a user approves. */
export function permissionChanges(
  workers: readonly Worker[],
  runtimeMode: RuntimeMode,
  allowed?: (worker: EditableWorker, mode: RuntimeMode) => boolean,
) {
  return workers.filter(editableWorker).flatMap((worker) =>
    worker.runtimeMode === runtimeMode || allowed?.(worker, runtimeMode) === false
      ? []
      : [
          {
            worker,
            payload: {
              environmentId: worker.environmentId,
              threadId: worker.threadId,
              spaceId: worker.spaceId,
              assignmentRevision: worker.assignmentRevision,
              expectedRuntimeMode: worker.runtimeMode,
              runtimeMode,
            },
          },
        ],
  );
}
