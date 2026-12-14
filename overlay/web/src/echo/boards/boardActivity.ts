import { filterThreadsForSpace } from "../sidebar/scope";
import { selectPastActions } from "@echo/client/state/actions";
import type { EchoClientState } from "@echo/client/sync";
import type { BuiltinWidgetSlug, SpaceId, EffectRecord } from "@echo/contracts";
import type { useT3ThreadShells } from "../t3";
import { projectKey } from "../sidebar/internalProjects";

type ThreadShell = ReturnType<typeof useT3ThreadShells>[number];

export function isThreadRunning(thread: ThreadShell): boolean {
  if (thread.remoteWorking) return true;
  const status = thread.runtime?.status;
  return (
    status === "running" || status === "starting" || status === "preparing" || status === "queued"
  );
}

export function isThreadWaiting(thread: ThreadShell): boolean {
  return (
    thread.runtime?.status === "waiting" || thread.hasPendingApprovals || thread.hasPendingUserInput
  );
}

export function isThreadFailed(thread: ThreadShell): boolean {
  return (
    thread.runtime?.status === "failed" ||
    thread.latestRun?.status === "failed" ||
    Boolean(thread.runtime?.lastError)
  );
}

export function isThreadWorking(thread: ThreadShell): boolean {
  return isThreadRunning(thread) || isThreadWaiting(thread);
}

export function isThreadLiveInProgress(thread: ThreadShell): boolean {
  return isThreadRunning(thread) || isThreadWaiting(thread) || isThreadFailed(thread);
}

export function memberKeySetForSpace(
  state: EchoClientState,
  spaceId: SpaceId,
): ReadonlySet<string> {
  const set = new Set<string>();
  for (const m of state.members) {
    if (m.spaceId === spaceId) {
      set.add(projectKey(m.project.environmentId, m.project.projectId));
    }
  }
  return set;
}

export function selectScopedWorkThreads(
  state: EchoClientState,
  t3Threads: ReadonlyArray<ThreadShell>,
  spaceId: SpaceId | null,
): ReadonlyArray<ThreadShell> {
  return filterThreadsForSpace(state, t3Threads, spaceId, true)
    .filter((thread) => thread.deletedAt === null && thread.archivedAt === null)
    .sort((a, b) => {
      const aRank = isThreadWorking(a) ? 2 : isThreadFailed(a) ? 1 : 0;
      const bRank = isThreadWorking(b) ? 2 : isThreadFailed(b) ? 1 : 0;
      if (aRank !== bRank) return bRank - aRank;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export function effectMatchesScope(
  state: EchoClientState,
  effect: EffectRecord,
  spaceId: SpaceId | null,
  memberKeys: ReadonlySet<string> | null,
): boolean {
  if (spaceId === null) return true;
  if (effect.actionId) {
    const act = state.actions.get(effect.actionId);
    if (act) return act.spaceId === spaceId;
  }
  if (effect.wakeId) {
    const wake = state.wakes.get(effect.wakeId);
    if (wake) return wake.spaceId === spaceId;
  }
  if ("projectId" in effect.payload && memberKeys) {
    return memberKeys.has(projectKey(effect.payload.environmentId, effect.payload.projectId));
  }
  return false;
}

export function selectScopedMergedEffects(
  state: EchoClientState,
  spaceId: SpaceId | null,
): ReadonlyArray<EffectRecord> {
  const memberKeys = spaceId ? memberKeySetForSpace(state, spaceId) : null;
  const out: Array<EffectRecord> = [];
  for (const eff of state.effects.values()) {
    if (eff.kind !== "merge_pr" || eff.status !== "done") continue;
    if (!effectMatchesScope(state, eff, spaceId, memberKeys)) continue;
    out.push(eff);
  }
  return out.sort((a, b) =>
    (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
  );
}

export function getBuiltinWidgetHeaderCount(
  slug: BuiltinWidgetSlug,
  state: EchoClientState,
  spaceId: SpaceId | null,
  t3Threads: ReadonlyArray<ThreadShell>,
): { readonly count: number | null; readonly spinning: boolean } {
  switch (slug) {
    case "in_progress": {
      const scoped = selectScopedWorkThreads(state, t3Threads, spaceId);
      const live = scoped.filter(isThreadLiveInProgress);
      const working = scoped.filter(isThreadWorking).length;
      return { count: live.length > 0 ? live.length : null, spinning: working > 0 };
    }
    case "landed": {
      const merged = selectScopedMergedEffects(state, spaceId).length;
      return { count: merged > 0 ? merged : null, spinning: false };
    }
    case "handled_for_you": {
      const past = selectPastActions(state, spaceId).length;
      return { count: past > 0 ? past : null, spinning: false };
    }
    case "goals": {
      const goals = [...state.goals.values()].filter(
        (g) => spaceId === null || g.spaceId === spaceId,
      );
      return { count: goals.length > 0 ? goals.length : null, spinning: false };
    }
    default:
      return { count: null, spinning: false };
  }
}
