import { managedThreadKey, type EchoClientState } from "@echo/client-runtime/sync";
import type { Goal, Space, SpaceId } from "@echo/contracts";
import { resolveThreadSpaceId, type SidebarThreadShell } from "./scope";

const TOKENS = [
  "spaceIcon",
  "spaceName",
  "linkedGoal",
  "managed",
  "pendingActions",
  "review",
] as const;
export type ThreadField = (typeof TOKENS)[number];
export type ThreadLines = Record<"top" | "middle" | "bottom", readonly { readonly id: string }[]>;
type ThreadRef = Pick<SidebarThreadShell, "id" | "environmentId" | "projectId">;

export interface ThreadMetadata {
  readonly space: (Pick<Space, "name" | "color" | "icon"> & Partial<Pick<Space, "id">>) | null;
  readonly managed: boolean;
  readonly reviewRound: number | null;
  readonly goals: string;
  readonly pending: number;
}

/** No extra work per native row until a field is enabled. Resolve memberships once per
 * list and look up goals and Actions by scoped thread key, never by title or bare ID. */
export function threadMetadata(
  state: EchoClientState,
  threads: readonly ThreadRef[],
  active: SpaceId | null,
  lines: ThreadLines,
) {
  const visible = new Set(
    [...lines.top, ...lines.middle, ...lines.bottom].map((token) => token.id),
  );
  if (!TOKENS.some((id) => visible.has(id))) return null;

  const pending = new Map<string, number>();
  if (visible.has("pendingActions")) {
    for (const action of state.actions.values()) {
      if (action.status !== "open" || !action.threadId || !action.environmentId) continue;
      if (active && action.spaceId !== active) continue;
      const key = managedThreadKey(action.environmentId, action.threadId);
      pending.set(key, (pending.get(key) ?? 0) + 1);
    }
  }

  const goals = new Map<string, Set<Goal>>();
  if (visible.has("linkedGoal")) {
    for (const link of state.links.values()) {
      if (link.status !== "linked") continue;
      const check = state.checks.get(link.checkId);
      if (check?.status !== "active") continue;
      const goal = state.goals.get(check.goalId);
      if (
        !goal ||
        (active && goal.spaceId !== active) ||
        state.spaces.get(goal.spaceId)?.status !== "active"
      )
        continue;
      const key = managedThreadKey(link.environmentId, link.threadId);
      const linked = goals.get(key) ?? new Set<Goal>();
      linked.add(goal);
      goals.set(key, linked);
    }
  }

  const details = new Map<string, ThreadMetadata>();
  for (const thread of threads) {
    const key = managedThreadKey(thread.environmentId, thread.id);
    const spaceId = resolveThreadSpaceId(state, thread);
    const managed = state.managedThreads.get(key);
    const count = pending.get(key) ?? 0;
    const linked = goals.get(key);
    if (!spaceId && !managed?.managed && !count && !linked) continue;
    details.set(key, {
      space: spaceId ? (state.spaces.get(spaceId) ?? null) : null,
      managed: managed?.managed ?? false,
      reviewRound:
        managed?.managed && (managed.purpose === "review" || managed.reviewRound > 0)
          ? managed.reviewRound
          : null,
      pending: count,
      goals: linked ? Array.from(linked, (goal) => goal.title).join(" · ") : "",
    });
  }
  return (thread: ThreadRef) => details.get(managedThreadKey(thread.environmentId, thread.id));
}
