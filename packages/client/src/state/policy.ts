import type { SpaceId, LearnedRule, RootBudgets, SpacePolicy } from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectRootBudgets(state: EchoClientState): RootBudgets {
  return state.rootBudgets;
}

export function selectSpacePolicy(state: EchoClientState, spaceId: SpaceId): SpacePolicy | null {
  return state.policies.get(spaceId) ?? null;
}

export function selectSpaceRules(
  state: EchoClientState,
  spaceId: SpaceId,
): ReadonlyArray<LearnedRule> {
  const out: Array<LearnedRule> = [];
  for (const rule of state.rules.values()) {
    if (rule.spaceId === spaceId) out.push(rule);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
