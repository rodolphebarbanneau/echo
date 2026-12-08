import {
  effectClassOf,
  type Action,
  type ActionId,
  type EchoProjectId,
  type EffectId,
  type EffectPayload,
  type EffectRecord,
  type ProjectPolicy,
  type ThreadId,
  type WakeId,
} from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { canonicalJson, newId, nowIso, sha256Hex, type EchoStore } from "../persistence/EchoStore.ts";
import { evaluateActionGate, type GateFacts } from "./ActionGate.ts";
import type { Budgets } from "./Budgets.ts";

export interface EffectRequestResult {
  readonly outcome: "executed" | "needs_approval" | "refused";
  readonly effect: EffectRecord;
  readonly action?: Action;
  readonly threadId?: ThreadId;
  readonly reason: string;
}

/**
 * Single gatekeeper & executor for all side effects on worker T3 servers (Spec 5.4, I4, I5, I6, I8).
 * Every effect commits an EFFECT row BEFORE execution and uses an idempotent `t3CommandId`.
 */
export class EffectExecutor {
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
  private readonly budgets: Budgets;

  constructor(store: EchoStore, gateway: T3Gateway, budgets: Budgets) {
    this.store = store;
    this.gateway = gateway;
    this.budgets = budgets;
  }

  /**
   * Called by orchestrator MCP tools (automated path).
   * Evaluates ActionGate; executes immediately if allowed, opens an Action if ask, or refuses.
   */
  async proposeAutomatedEffect(input: {
    readonly actor: string;
    readonly echoProjectId: EchoProjectId;
    readonly wakeId: WakeId | null;
    readonly payload: EffectPayload;
    readonly askTitle: string;
    readonly summary: string;
    readonly rationale?: string;
    readonly undoInstruction?: string;
    readonly reviewClean?: boolean;
    readonly ciGreen?: boolean;
  }): Promise<EffectRequestResult> {
    const policy = this.store.getPolicy(input.echoProjectId);
    if (!policy) {
      throw new Error(`ProjectPolicy not found for project: ${input.echoProjectId}`);
    }

    const facts = this.buildFacts(input.echoProjectId, policy, input.payload, {
      ...(input.reviewClean === undefined ? {} : { reviewClean: input.reviewClean }),
      ...(input.ciGreen === undefined ? {} : { ciGreen: input.ciGreen }),
    });

    // For merge_pr, always verify live CI from T3Gateway before evaluating gate (Spec 5.4).
    if (input.payload.kind === "merge_pr" && facts.ciGreen === undefined) {
      const pr = await this.gateway.readPullRequest(
        input.payload.environmentId,
        input.payload.projectId,
        input.payload.pullRequestNumber,
      );
      facts.ciGreen = pr !== null && pr.state === "open" && pr.allChecksGreen;
    }

    const decision = evaluateActionGate(input.payload, policy, facts);
    const payloadDigest = sha256Hex(canonicalJson(input.payload));
    const effectId = newId("eff") as EffectId;
    const t3CommandId = `echo:${effectId}`;

    if (decision.verdict === "refuse") {
      const record = this.store.recordEffect(input.actor, {
        id: effectId,
        actionId: null,
        wakeId: input.wakeId,
        effectClass: decision.effectClass,
        kind: input.payload.kind,
        payload: input.payload,
        payloadDigest,
        gateVerdict: "refuse",
        gateReason: decision.reason,
        status: "failed",
        t3CommandId,
        attempts: 0,
        createdAt: nowIso(),
        finishedAt: nowIso(),
      });
      return { outcome: "refused", effect: record, reason: decision.reason };
    }

    if (decision.verdict === "ask") {
      const action = this.store.upsertAction(input.actor, {
        echoProjectId: input.echoProjectId,
        checkId: input.payload.kind === "launch_thread" ? (input.payload.checkId ?? null) : null,
        environmentId: input.payload.environmentId,
        threadId: "threadId" in input.payload ? (input.payload.threadId ?? null) : null,
        source: "orchestrator",
        sourceRef: effectId,
        dedupeKey: `effect:${payloadDigest}`,
        kind: input.payload.kind === "merge_pr" ? "review" : "approval",
        rank: 15,
        ask: input.askTitle,
        summary: `${input.summary}\n\nPolicy gate: ${decision.reason}`,
        options: [
          { id: "approve", label: "Approve and run", recommended: true, effect: input.payload },
          { id: "dismiss", label: "Not now" },
        ],
        steps: [],
        recommendation: input.rationale
          ? { optionId: "approve", rationale: input.rationale }
          : null,
        evidence: [],
        effect: input.payload,
        status: "open",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });

      const record = this.store.recordEffect(input.actor, {
        id: effectId,
        actionId: action.id,
        wakeId: input.wakeId,
        effectClass: decision.effectClass,
        kind: input.payload.kind,
        payload: input.payload,
        payloadDigest,
        gateVerdict: "ask",
        gateReason: decision.reason,
        status: "planned",
        t3CommandId,
        attempts: 0,
        createdAt: nowIso(),
        finishedAt: null,
      });

      return { outcome: "needs_approval", effect: record, action, reason: decision.reason };
    }

    // Verdict === "allow": commit EFFECT row (I4) BEFORE calling T3Gateway
    const executing = this.store.recordEffect(input.actor, {
      id: effectId,
      actionId: null,
      wakeId: input.wakeId,
      effectClass: decision.effectClass,
      kind: input.payload.kind,
      payload: input.payload,
      payloadDigest,
      gateVerdict: "allow",
      gateReason: decision.reason,
      status: "executing",
      t3CommandId,
      attempts: 1,
      createdAt: nowIso(),
      finishedAt: null,
    });

    const executed = await this.executeCommittedEffect(input.actor, executing, input.echoProjectId);

    // Record a "Handled for you" Action (resolvedBy = "echo") for transparency & undo (Spec 6.2)
    let handledAction: Action | undefined;
    if (
      executed.record.status === "done" &&
      (input.payload.kind === "answer_request" ||
        input.payload.kind === "merge_pr" ||
        input.payload.kind === "send_message")
    ) {
      handledAction = this.store.upsertAction(input.actor, {
        echoProjectId: input.echoProjectId,
        checkId: null,
        environmentId: input.payload.environmentId,
        threadId: "threadId" in input.payload ? (input.payload.threadId ?? null) : null,
        source: "orchestrator",
        sourceRef: executing.id,
        dedupeKey: `handled:${executing.id}`,
        kind: input.payload.kind === "merge_pr" ? "review" : "input",
        rank: 99,
        ask: input.askTitle,
        summary: input.summary,
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: input.payload,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "echo",
        resolution: {
          note: input.summary,
          ...(input.rationale === undefined ? {} : { rationale: input.rationale }),
        },
        undo: {
          description: input.undoInstruction ?? "Reopen and send a corrective follow-up to the thread.",
          ...(input.undoInstruction === undefined ? {} : { instruction: input.undoInstruction }),
        },
        resolvedAt: nowIso(),
      });
    }

    return {
      outcome: executed.record.status === "done" ? "executed" : "refused",
      effect: executed.record,
      ...(handledAction === undefined ? {} : { action: handledAction }),
      ...(executed.threadId === undefined ? {} : { threadId: executed.threadId }),
      reason: executed.record.status === "done" ? decision.reason : (executed.error ?? "Execution failed."),
    };
  }

  /**
   * Called when the user explicitly resolves an Action with an effect.
   * Enforces Invariant I5: compares SHA-256 of canonical payload against stored `action.payloadDigest`.
   */
  async executeUserApprovedEffect(input: {
    readonly actor: string;
    readonly action: Action;
    readonly payload: EffectPayload;
    readonly expectedDigest?: string | null;
  }): Promise<{ readonly effect: EffectRecord; readonly threadId?: ThreadId }> {
    const actualDigest = sha256Hex(canonicalJson(input.payload));
    const expected = input.expectedDigest ?? input.action.payloadDigest;
    if (expected !== null && actualDigest !== expected) {
      throw new Error(
        `Invariant I5 violation: approved effect payload digest (${actualDigest}) does not match stored Action digest (${expected}).`,
      );
    }

    const effectId = newId("eff") as EffectId;
    const t3CommandId = `echo:user:${input.action.id}:${effectId}`;
    const executing = this.store.recordEffect(input.actor, {
      id: effectId,
      actionId: input.action.id,
      wakeId: null,
      effectClass: effectClassOf(input.payload.kind),
      kind: input.payload.kind,
      payload: input.payload,
      payloadDigest: actualDigest,
      gateVerdict: "allow",
      gateReason: "Explicit user approval on Action.",
      status: "executing",
      t3CommandId,
      attempts: 1,
      createdAt: nowIso(),
      finishedAt: null,
    });

    const result = await this.executeCommittedEffect(
      input.actor,
      executing,
      input.action.echoProjectId,
    );
    return {
      effect: result.record,
      ...(result.threadId === undefined ? {} : { threadId: result.threadId }),
    };
  }

  /** Startup crash recovery: retries any EFFECT rows still in `executing` with their original `t3CommandId` (I4). */
  async recoverInFlightEffects(): Promise<number> {
    const pending = this.store.listExecutingEffects();
    let recovered = 0;
    for (const effect of pending) {
      const next = this.store.recordEffect("system:recovery", {
        ...effect,
        attempts: effect.attempts + 1,
      });
      await this.executeCommittedEffect("system:recovery", next, null);
      recovered += 1;
    }
    return recovered;
  }

  private async executeCommittedEffect(
    actor: string,
    effect: EffectRecord,
    echoProjectId: EchoProjectId | null,
  ): Promise<{ readonly record: EffectRecord; readonly threadId?: ThreadId; readonly error?: string }> {
    try {
      const result = await this.gateway.executeEffect(effect.payload, effect.t3CommandId);
      const done = this.store.recordEffect(actor, {
        ...effect,
        status: "done",
        finishedAt: nowIso(),
      });

      // Bookkeeping on managed threads
      if (effect.payload.kind === "launch_thread" && result.threadId) {
        this.store.upsertManagedThread(actor, {
          environmentId: effect.payload.environmentId,
          threadId: result.threadId,
          echoProjectId,
          launchedByEcho: true,
          managed: true,
          purpose: effect.payload.purpose,
          autoFollowUps: 0,
          reviewRound: 0,
        });
        if (effect.payload.checkId) {
          this.store.upsertThreadLink({
            actor,
            checkId: effect.payload.checkId,
            environmentId: effect.payload.environmentId,
            threadId: result.threadId,
            role: "works_for",
            status: "linked",
            createdBy: "echo",
          });
        }
      } else if (effect.payload.kind === "send_message") {
        const managed = this.store.getManagedThread(
          effect.payload.environmentId,
          effect.payload.threadId,
        );
        if (managed) {
          this.store.upsertManagedThread(actor, {
            ...managed,
            autoFollowUps: managed.autoFollowUps + 1,
          });
        }
      }

      return {
        record: done,
        ...(result.threadId === undefined ? {} : { threadId: result.threadId }),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failed = this.store.recordEffect(actor, {
        ...effect,
        status: "failed",
        finishedAt: nowIso(),
      });
      return { record: failed, error: message };
    }
  }

  private buildFacts(
    echoProjectId: EchoProjectId,
    policy: ProjectPolicy,
    payload: EffectPayload,
    overrides: { readonly reviewClean?: boolean; readonly ciGreen?: boolean },
  ): {
    budgetsRemaining: boolean;
    budgetReason?: string;
    managedThread: GateFacts["managedThread"];
    reviewClean?: boolean;
    ciGreen?: boolean;
  } {
    const wakeBudget = this.budgets.checkWakeBudget(echoProjectId, policy);
    let budgetsRemaining = wakeBudget.ok;
    let budgetReason = wakeBudget.reason;

    let managedThread: GateFacts["managedThread"] = null;
    if ("threadId" in payload && payload.threadId) {
      managedThread = this.store.getManagedThread(payload.environmentId, payload.threadId);
      if (payload.kind === "send_message" && budgetsRemaining) {
        const followUpBudget = this.budgets.checkFollowUpBudget(
          payload.environmentId,
          payload.threadId,
          policy,
        );
        if (!followUpBudget.ok) {
          budgetsRemaining = false;
          budgetReason = followUpBudget.reason;
        }
      }
    }

    return {
      budgetsRemaining,
      ...(budgetReason === undefined ? {} : { budgetReason }),
      managedThread,
      ...(overrides.reviewClean === undefined ? {} : { reviewClean: overrides.reviewClean }),
      ...(overrides.ciGreen === undefined ? {} : { ciGreen: overrides.ciGreen }),
    };
  }
}
