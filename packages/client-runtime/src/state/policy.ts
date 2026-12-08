import type { EchoProjectId, LearnedRule, ProjectPolicy } from "@echo/contracts";
import type { EchoClientState } from "../sync/changeFeed.ts";

export function selectProjectPolicy(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): ProjectPolicy | null {
  return state.policies.get(echoProjectId) ?? null;
}

export function selectProjectRules(
  state: EchoClientState,
  echoProjectId: EchoProjectId,
): ReadonlyArray<LearnedRule> {
  const out: Array<LearnedRule> = [];
  for (const rule of state.rules.values()) {
    if (rule.echoProjectId === echoProjectId) out.push(rule);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
