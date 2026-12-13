import {
  effectClassOf,
  matchesBranchRule,
  type EffectClass,
  type EffectPayload,
  type GateVerdict,
  type ManagedThread,
  type SpacePolicy,
} from "@echo/contracts";

export interface GateFacts {
  readonly budgetsRemaining: boolean;
  readonly budgetReason?: string;
  readonly managedThread: ManagedThread | null;
  readonly reviewClean?: boolean;
  readonly ciGreen?: boolean;
  readonly headShaMatches?: boolean;
}

export interface GateDecision {
  readonly effectClass: EffectClass;
  readonly verdict: GateVerdict;
  readonly reason: string;
}

/**
 * Pure deterministic policy gate (Spec 5.4, P4, C2).
 * Reads typed effect fields, SpacePolicy switches, and verified facts ONLY.
 * Never reads prose or LearnedRules (LearnedRules cannot unlock anything).
 */
export function evaluateActionGate(
  effect: EffectPayload,
  policy: SpacePolicy,
  facts: GateFacts,
): GateDecision {
  const effectClass = effectClassOf(effect.kind);

  switch (effect.kind) {
    case "launch_thread": {
      if (effect.supervisedAssistance) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Supervised assistance requires explicit permission for each task.",
        };
      }
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      if (effect.provider !== undefined || effect.model !== undefined) {
        if (!effect.provider?.trim() || !effect.model?.trim()) {
          return {
            effectClass,
            verdict: "refuse",
            reason: "A worker model override needs both a provider instance ID and a model.",
          };
        }
        return {
          effectClass,
          verdict: "ask",
          reason: `Use ${effect.provider} / ${effect.model} for this worker on ${effect.environmentId} instead of the configured model?`,
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Space policy requires asking before steering or starting threads.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "This Space allows Echo to start workers within its automation budget.",
      };
    }

    case "settle_thread": {
      const thread = facts.managedThread;
      if (
        !thread?.managed ||
        !thread.launchedByEcho ||
        thread.spaceId !== policy.spaceId ||
        thread.environmentId !== effect.environmentId ||
        thread.threadId !== effect.threadId
      ) {
        return {
          effectClass,
          verdict: "refuse",
          reason: "Only a worker launched and still managed by this Space can be archived.",
        };
      }
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      return policy.handleSmallThings
        ? {
            effectClass,
            verdict: "allow",
            reason: "Space policy allows archiving a completed worker.",
          }
        : {
            effectClass,
            verdict: "ask",
            reason: "Space policy requires approval to archive this worker.",
          };
    }

    case "send_message": {
      // Invariant I8: Echo never sends a message into a thread that is not managed.
      if (!facts.managedThread || !facts.managedThread.managed) {
        return {
          effectClass,
          verdict: "refuse",
          reason: "Invariant I8: Echo never sends a message into a thread that is not managed.",
        };
      }
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Space policy requires asking before sending follow-up messages.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Allowed follow-up in a managed thread under space policy.",
      };
    }

    case "answer_request": {
      // Permission approvals ALWAYS go to the person (Spec 5.4).
      if (effect.decision !== undefined) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Worker permission prompts always require the person's approval.",
        };
      }
      // Invariant I8: Echo never automatically answers prompts in an unmanaged thread.
      if (!facts.managedThread || !facts.managedThread.managed) {
        return {
          effectClass,
          verdict: "refuse",
          reason: "Invariant I8: Echo never answers prompts automatically in an unmanaged thread.",
        };
      }
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "ask",
          reason: facts.budgetReason ?? "Budget exhausted; bringing input request to the person.",
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "This Space requires approval before Echo answers worker questions.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "This Space allows Echo to answer routine worker questions.",
      };
    }

    case "publish_branch": {
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      if (!facts.managedThread || !facts.managedThread.managed) {
        return {
          effectClass,
          verdict: "refuse",
          reason:
            "Invariant I8: Echo never automatically publishes branches from an unmanaged thread.",
        };
      }
      if (effect.force) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Force-pushing a branch always requires the person's approval.",
        };
      }
      if (matchesBranchRule(policy.protectedBranches, effect.branch)) {
        return {
          effectClass,
          verdict: "ask",
          reason: `Branch "${effect.branch}" is protected and requires approval before pushing.`,
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Pushing a non-protected work branch is allowed (D7).",
      };
    }

    case "open_pr": {
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      if (!facts.managedThread || !facts.managedThread.managed) {
        return {
          effectClass,
          verdict: "refuse",
          reason:
            "Invariant I8: Echo never automatically opens pull requests from an unmanaged thread.",
        };
      }
      // T3's create_pr action can push unpushed commits on the source branch.
      // The base branch is checked separately when a merge is requested.
      if (matchesBranchRule(policy.protectedBranches, effect.branch)) {
        return {
          effectClass,
          verdict: "ask",
          reason: `Opening this pull request may push protected branch "${effect.branch}" and requires approval.`,
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Opening or updating a work branch pull request is allowed (D7).",
      };
    }

    case "merge_pr": {
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Space automation budget exhausted.",
        };
      }
      if (effect.threadId !== undefined && (!facts.managedThread || !facts.managedThread.managed)) {
        return {
          effectClass,
          verdict: "refuse",
          reason:
            "Invariant I8: Echo never automatically merges a PR linked to an unmanaged thread.",
        };
      }
      if (matchesBranchRule(policy.protectedBranches, effect.targetBranch)) {
        return {
          effectClass,
          verdict: "ask",
          reason: `Target branch "${effect.targetBranch}" is protected and always requires explicit human approval before merging.`,
        };
      }
      if (policy.landingMode !== "merge") {
        return {
          effectClass,
          verdict: "ask",
          reason: "Landing mode is set to 'Prepare, then ask'.",
        };
      }
      if (!matchesBranchRule(policy.landingBranches, effect.targetBranch)) {
        return {
          effectClass,
          verdict: "ask",
          reason: `Target branch "${effect.targetBranch}" is not in the policy's auto-merge list.`,
        };
      }
      if (facts.headShaMatches !== true) {
        return {
          effectClass,
          verdict: "ask",
          reason: "The pull request head could not be verified against expectedHeadSha.",
        };
      }
      if (facts.reviewClean !== true) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Auto-merge requires a clean review verified by the engine.",
        };
      }
      if (facts.ciGreen !== true) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Auto-merge requires green CI verified by the engine at merge time.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: `Auto-merge allowed into listed branch "${effect.targetBranch}" with clean review and green CI.`,
      };
    }
  }
}
