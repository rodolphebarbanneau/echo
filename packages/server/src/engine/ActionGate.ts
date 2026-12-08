import {
  effectClassOf,
  type EffectClass,
  type EffectPayload,
  type GateVerdict,
  type ManagedThread,
  type ProjectPolicy,
} from "@echo/contracts";

export interface GateFacts {
  readonly budgetsRemaining: boolean;
  readonly budgetReason?: string;
  readonly managedThread: ManagedThread | null;
  readonly reviewClean?: boolean;
  readonly ciGreen?: boolean;
}

export interface GateDecision {
  readonly effectClass: EffectClass;
  readonly verdict: GateVerdict;
  readonly reason: string;
}

/**
 * Pure deterministic policy gate (Spec 5.4, P4, C2).
 * Reads typed effect fields, ProjectPolicy switches, and verified facts ONLY.
 * Never reads prose or LearnedRules (LearnedRules cannot unlock anything).
 */
export function evaluateActionGate(
  effect: EffectPayload,
  policy: ProjectPolicy,
  facts: GateFacts,
): GateDecision {
  const effectClass = effectClassOf(effect.kind);

  switch (effect.kind) {
    case "launch_thread": {
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "refuse",
          reason: facts.budgetReason ?? "Project automation budget exhausted.",
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Project policy requires asking before steering or starting threads.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Allowed under 'Decide small things itself' with remaining budget.",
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
          reason: facts.budgetReason ?? "Project automation budget exhausted.",
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Project policy requires asking before sending follow-up messages.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Allowed follow-up in a managed thread under project policy.",
      };
    }

    case "answer_request": {
      if (!facts.budgetsRemaining) {
        return {
          effectClass,
          verdict: "ask",
          reason: facts.budgetReason ?? "Budget exhausted; bringing input request to the person.",
        };
      }
      // Permission approvals ALWAYS go to the person (Spec 5.4).
      if (effect.decision !== undefined) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Worker permission prompts always require the person's approval.",
        };
      }
      if (!policy.handleSmallThings) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Project policy has 'Decide small things itself' turned off.",
        };
      }
      return {
        effectClass,
        verdict: "allow",
        reason: "Allowed answering a worker question under 'Decide small things itself'.",
      };
    }

    case "publish_branch": {
      if (effect.force) {
        return {
          effectClass,
          verdict: "ask",
          reason: "Force-pushing a branch always requires the person's approval.",
        };
      }
      if (policy.protectedBranches.includes(effect.branch)) {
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
      return {
        effectClass,
        verdict: "allow",
        reason: "Opening or updating a work branch pull request is allowed (D7).",
      };
    }

    case "merge_pr": {
      if (policy.landingMode !== "merge") {
        return {
          effectClass,
          verdict: "ask",
          reason: "Landing mode is set to 'Prepare, then ask'.",
        };
      }
      if (!policy.landingBranches.includes(effect.targetBranch)) {
        return {
          effectClass,
          verdict: "ask",
          reason: `Target branch "${effect.targetBranch}" is not in the policy's auto-merge list.`,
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
