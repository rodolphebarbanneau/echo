import {
  AutomationPausedError,
  isAutomationPausedError,
  isUserDenial,
} from "../AutomationDispatches.ts";
import { assertReviewDispatch } from "./ReviewLoop.ts";
import { assertWorkerLaunchMode, prepareWorkerEffect } from "./workerDispatch.ts";
export { prepareWorkerEffect } from "./workerDispatch.ts";
import { SUPERVISED_APPROVAL_EXPIRED, supervisedBrowserThreadId } from "./assistanceThread.ts";
import { assistanceProposalExpired, requireAssistanceTarget } from "./ActionProposals.ts";
import * as Schema from "effect/Schema";
import { nowIso } from "../time.ts";
import { readPullRequestEvidence } from "../evidence/EvidenceResolver.ts";
import {
  effectClassOf,
  scopedThreadIdentityKey,
  workerModelCopy,
  workerThreadTitle,
  type Action,
  type SpaceId,
  type EffectId,
  type EnvironmentId,
  type EffectPayload,
  type EffectRecord,
  type SpacePolicy,
  type ThreadId,
  type RunId,
  type WakeId,
} from "@echo/contracts";
import type { CheckoutGuard, T3Gateway } from "../fleet/T3Gateway.ts";
import { WorkerNotDeliveredError } from "../fleet/T3Gateway.ts";
import { sourceControlFailure, type SourceControlFailure } from "../fleet/sourceControlFailure.ts";
import { WorkerModelConfigurationError } from "../fleet/workerModel.ts";
import { canonicalJson, newId, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { evaluateActionGate, type GateFacts } from "./ActionGate.ts";
import type { Budgets } from "./Budgets.ts";
import { checkWorkerApproval, finishWorkerApproval, workerApprovalKey } from "./WorkerApproval.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
import { shortWorkerName } from "./actionTitles.ts";
import { redactCredentials } from "../redaction.ts";
import type { WorkerInbox } from "./WorkerInbox.ts";
import { CHECKOUT_CHANGED, checkLaunchSource, verifyCheckout } from "../mcp/launchTargets.ts";

export interface EffectRequestResult {
  readonly outcome: "executed" | "needs_approval" | "refused" | "unknown";
  readonly failure?: "limit" | SourceControlFailure;
  readonly effect: EffectRecord;
  readonly action?: Action;
  readonly threadId?: ThreadId;
  readonly reason: string;
}

type WorkerLaunch = Extract<EffectPayload, { kind: "launch_thread" }>;
const isWorkerModelConfigurationError = Schema.is(WorkerModelConfigurationError);
const isWorkerNotDeliveredError = Schema.is(WorkerNotDeliveredError);

function workerModelActionKey(spaceId: SpaceId, launch: WorkerLaunch): string {
  const role = launch.purpose === "review" ? "review-model" : "worker-model";
  return `${role}:${sha256Hex(canonicalJson([spaceId, launch.environmentId, launch.projectId]))}`;
}

/**
 * Single gatekeeper & executor for all side effects on worker T3 servers.
 * Every effect commits an EFFECT row BEFORE execution and uses an idempotent `t3CommandId`.
 */
export class EffectExecutor {
  private readonly store: OrchestrationStore;
  private readonly gateway: T3Gateway;
  private readonly budgets: Budgets;
  private readonly operationSource: WorkerInbox["operationSource"] | undefined;
  private readonly deliveryRecovered: ((id: EffectId) => void) | undefined;

  private readonly onWorkerRegistered?:
    | ((
        spaceId: SpaceId,
        environmentId: EnvironmentId,
        threadId: ThreadId,
        effect: EffectRecord,
      ) => void)
    | undefined;

  constructor(
    store: OrchestrationStore,
    gateway: T3Gateway,
    budgets: Budgets,
    onWorkerRegistered?: (
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      effect: EffectRecord,
    ) => void,
    operationSource?: WorkerInbox["operationSource"],
    deliveryRecovered?: (id: EffectId) => void,
  ) {
    this.deliveryRecovered = deliveryRecovered;
    this.operationSource = operationSource;
    this.onWorkerRegistered = onWorkerRegistered;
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
    readonly spaceId: SpaceId;
    readonly wakeId: WakeId | null;
    readonly payload: EffectPayload;
    readonly operationId?: EffectId | undefined;
    readonly askTitle: string;
    readonly handledTitle?: string;
    readonly summary: string;
    readonly rationale?: string;
    readonly undoInstruction?: string;
    readonly reviewClean?: boolean;
    readonly ciGreen?: boolean;
  }): Promise<EffectRequestResult> {
    if (this.store.getSpace(input.spaceId)?.status !== "active") {
      throw new Error("Cannot automate work in a missing or archived Space.");
    }
    const purpose =
      input.payload.kind === "send_message"
        ? this.store.getManagedThread(input.payload.environmentId, input.payload.threadId)?.purpose
        : undefined;
    // Detect language from the original request, before the worker protocol
    // appends its English reporting instructions to the prompt.
    const request = input.payload;
    input = { ...input, payload: prepareWorkerEffect(request, purpose) };
    // Load the policy and mutable worker facts after the network round trip.
    // A user can change permissions while the pull request is being read.
    const pr =
      input.payload.kind === "merge_pr"
        ? await readPullRequestEvidence(
            this.gateway,
            input.payload.environmentId,
            input.payload.projectId,
            input.payload.pullRequestNumber,
          )
        : null;
    const policy = this.store.getPolicy(input.spaceId);
    if (!policy) {
      throw new Error(`SpacePolicy not found for space: ${input.spaceId}`);
    }

    const facts = this.buildFacts(input.spaceId, policy, input.payload, {
      wakeId: input.wakeId,
      ...(input.reviewClean === undefined ? {} : { reviewClean: input.reviewClean }),
      ...(input.ciGreen === undefined ? {} : { ciGreen: input.ciGreen }),
    });

    // For merge_pr, always verify live CI AND headSha from T3Gateway before evaluating gate.
    if (input.payload.kind === "merge_pr") {
      const headShaMatches =
        pr !== null && pr.headSha.length > 0 && pr.headSha === input.payload.expectedHeadSha;
      facts.headShaMatches = headShaMatches;
      facts.ciGreen =
        facts.ciGreen !== false &&
        pr !== null &&
        pr.state === "open" &&
        pr.number === input.payload.pullRequestNumber &&
        pr.baseBranch === input.payload.targetBranch &&
        pr.allChecksGreen;
    }

    const decision = evaluateActionGate(input.payload, policy, facts);
    const payloadDigest = sha256Hex(canonicalJson(input.payload));
    const effectId = input.operationId ?? (newId("eff") as EffectId);
    const t3CommandId = `echo:${effectId}`;

    if (decision.verdict === "refuse") {
      const record = this.store.actions.recordEffect(input.actor, {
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
      return {
        outcome: "refused",
        effect: record,
        reason: decision.reason,
        ...(decision.failure && { failure: decision.failure }),
      };
    }

    const nativeQuestion =
      input.payload.kind === "answer_request"
        ? this.store.actions.findActionByDedupeKey(
            input.payload.source +
              ":" +
              scopedThreadIdentityKey(input.payload.environmentId, input.payload.threadId) +
              ":" +
              input.payload.requestId,
          )
        : null;
    if (
      input.payload.kind === "answer_request" &&
      (!nativeQuestion ||
        nativeQuestion.spaceId !== input.spaceId ||
        nativeQuestion.status !== "open")
    ) {
      throw new Error("Wait for a current open worker question in this Space.");
    }
    if (decision.verdict === "ask") {
      const proposed = input.payload;
      if (proposed.kind === "answer_request") {
        const native = nativeQuestion;
        if (
          native?.spaceId === input.spaceId &&
          (native.status === "open" || native.status === "snoozed")
        ) {
          const record = this.store.actions.recordEffect(
            input.actor,
            {
              id: effectId,
              actionId: native.id,
              wakeId: input.wakeId,
              effectClass: decision.effectClass,
              kind: proposed.kind,
              payload: proposed,
              payloadDigest,
              gateVerdict: "ask",
              gateReason: decision.reason,
              status: "planned",
              t3CommandId,
              attempts: 0,
              createdAt: nowIso(),
              finishedAt: null,
            },
            input.spaceId,
          );
          return {
            outcome: "needs_approval",
            effect: record,
            action: native,
            reason: decision.reason,
          };
        }
        throw new Error("Wait for the current worker question before proposing an answer.");
      }
      const assignment =
        "threadId" in input.payload && input.payload.threadId
          ? this.store.getThreadAssignment(input.payload.environmentId, input.payload.threadId)
          : null;
      const generation = assignment?.source === "move" ? `:${assignment.revision}` : "";
      const approvalKey = workerApprovalKey(this.store, effectId);
      const launch = approvalKey && request.kind === "launch_thread" ? request : null;
      const french =
        (launch || request.kind === "send_message" || request.kind === "settle_thread") &&
        resolveServerActionLocale(this.store, {
          spaceId: input.spaceId,
          primaryTexts: launch
            ? [launch.prompt, launch.title]
            : request.kind === "send_message"
              ? [request.message]
              : [],
          preferLiveConversation: true,
        }) === "fr";
      const gate =
        request.kind === "send_message"
          ? "Les règles de cet espace exigent votre accord avant d’envoyer un message de suivi."
          : request.kind === "settle_thread"
            ? "Les règles de cet espace exigent votre accord avant d’archiver ce worker."
            : launch?.supervisedAssistance
              ? "Chaque demande d’assistance supervisée nécessite votre accord."
              : launch?.provider && launch.model
                ? `Utiliser ${launch.provider} / ${launch.model} sur ${launch.environmentId} à la place du modèle configuré ?`
                : "Les règles de cet espace exigent votre accord avant de démarrer ou de guider un worker.";
      const approveLabel =
        request.kind === "send_message"
          ? "Autoriser et envoyer"
          : request.kind === "settle_thread"
            ? "Autoriser et archiver"
            : "Autoriser et démarrer";
      return this.store.atomic(() => {
        const action = this.store.actions.upsertAction(input.actor, {
          spaceId: input.spaceId,
          checkId: input.payload.kind === "launch_thread" ? (input.payload.checkId ?? null) : null,
          environmentId: input.payload.environmentId,
          threadId: "threadId" in input.payload ? (input.payload.threadId ?? null) : null,
          source: "orchestrator",
          sourceRef: effectId,
          dedupeKey: approvalKey ?? `effect:${input.spaceId}:${payloadDigest}${generation}`,
          kind: input.payload.kind === "merge_pr" ? "review" : "approval",
          rank: 15,
          ask:
            french && launch
              ? launch.title
                ? `Démarrer « ${shortWorkerName(redactCredentials(launch.title))} » ?`
                : "Démarrer un nouveau worker ?"
              : input.askTitle,
          summary: french
            ? `${input.summary}\n\nAutorisation requise. ${gate}`
            : `${input.summary}\n\nPolicy gate: ${decision.reason}`,
          options: [
            {
              id: "approve",
              label: french ? approveLabel : "Approve and run",
              effect: input.payload,
            },
            { id: "dismiss", label: french ? "Pas maintenant" : "Not now" },
          ],
          steps: [],
          recommendation: null,
          evidence: [],
          effect: input.payload,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        if (approvalKey && (action.sourceRef !== effectId || action.status !== "open"))
          throw new Error("This worker request already has a decision. Inspect its operation.");
        const record = this.store.actions.recordEffect(
          input.actor,
          {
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
          },
          input.spaceId,
        );

        return {
          outcome: "needs_approval" as const,
          effect: record,
          action,
          reason: decision.reason,
        };
      });
    }

    // Verdict === "allow": commit EFFECT row BEFORE calling T3Gateway
    const executing = this.store.actions.recordEffect(
      input.actor,
      {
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
      },
      input.spaceId,
    );

    const executed = await this.executeCommittedEffect(
      input.actor,
      executing,
      input.spaceId,
      facts.reviewClean,
    );

    // Record a "Handled for you" Action (resolvedBy = "echo") for transparency & undo
    let handledAction = executed.action;
    if (
      executed.record.status === "done" &&
      (input.payload.kind === "answer_request" ||
        input.payload.kind === "merge_pr" ||
        input.payload.kind === "send_message")
    ) {
      handledAction = this.store.actions.upsertAction(input.actor, {
        spaceId: input.spaceId,
        checkId: null,
        environmentId: input.payload.environmentId,
        threadId: "threadId" in input.payload ? (input.payload.threadId ?? null) : null,
        source: "orchestrator",
        sourceRef: executing.id,
        dedupeKey: `handled:${executing.id}`,
        kind: input.payload.kind === "merge_pr" ? "review" : "input",
        rank: 99,
        ask: input.handledTitle ?? input.askTitle,
        summary: input.summary,
        options: [],
        steps: [],
        recommendation: null,
        evidence: [],
        ...(nativeQuestion
          ? {
              checkId: nativeQuestion.checkId,
              source: nativeQuestion.source,
              sourceRef: nativeQuestion.sourceRef,
              dedupeKey: nativeQuestion.dedupeKey,
              ask: nativeQuestion.ask,
              options: nativeQuestion.options,
              steps: nativeQuestion.steps,
              evidence: nativeQuestion.evidence,
            }
          : {}),
        effect: input.payload,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "echo",
        resolution: {
          note: input.summary,
          ...(input.rationale === undefined ? {} : { rationale: input.rationale }),
        },
        undo: {
          description:
            input.undoInstruction ?? "Reopen and send a corrective follow-up to the thread.",
          ...(input.undoInstruction === undefined ? {} : { instruction: input.undoInstruction }),
        },
        resolvedAt: nowIso(),
      });
    }

    return {
      outcome:
        executed.record.status === "done" ? "executed" : executed.uncertain ? "unknown" : "refused",
      effect: executed.record,
      ...(executed.failure && { failure: executed.failure }),
      ...(handledAction === undefined ? {} : { action: handledAction }),
      ...(executed.threadId === undefined ? {} : { threadId: executed.threadId }),
      reason:
        executed.record.status === "done"
          ? decision.reason
          : (executed.error ?? "Execution failed."),
    };
  }

  workerApproval(action: Action, payloadDigest: string, deliveryId?: EffectId) {
    return checkWorkerApproval(this.store, action, payloadDigest, this.operationSource, deliveryId);
  }

  /**
   * Called when the user explicitly resolves an Action with an effect.
   * compares SHA-256 of canonical payload against stored `action.payloadDigest`.
   */
  planApprovedEffect(input: {
    readonly actor: string;
    readonly action: Action;
    readonly payload: EffectPayload;
    readonly expectedDigest?: string | null;
    readonly effectId?: EffectId;
  }): EffectRecord {
    const actualDigest = sha256Hex(canonicalJson(input.payload));
    const expected =
      input.expectedDigest !== undefined ? input.expectedDigest : input.action.payloadDigest;
    if (expected !== null && actualDigest !== expected) {
      throw new Error(
        `Approved effect payload digest (${actualDigest}) does not match stored Action digest (${expected}).`,
      );
    }

    const effectId = input.effectId ?? (newId("eff") as EffectId);
    const t3CommandId = `echo:user:${input.action.id}:${effectId}`;
    const executing = this.store.actions.recordEffect(
      input.actor,
      {
        id: effectId,
        actionId: input.action.id,
        wakeId: null,
        effectClass: effectClassOf(input.payload.kind),
        kind: input.payload.kind,
        payload: input.payload,
        payloadDigest: actualDigest,
        gateVerdict: "allow",
        gateReason: "Explicit user approval on Action.",
        status: "planned",
        t3CommandId,
        attempts: 0,
        createdAt: nowIso(),
        finishedAt: null,
      },
      input.action.spaceId,
    );

    return executing;
  }

  async executeUserApprovedEffect(input: Parameters<EffectExecutor["planApprovedEffect"]>[0]) {
    const effect = this.planApprovedEffect(input);
    return this.dispatchPlannedEffect(input.actor, effect, input.action.spaceId);
  }
  async dispatchPlannedEffect(actor: string, plan: EffectRecord, spaceId: SpaceId | null) {
    if (
      plan.status !== "planned" ||
      plan.gateVerdict !== "allow" ||
      !plan.actionId ||
      plan.payloadDigest !== sha256Hex(canonicalJson(plan.payload))
    )
      throw new Error("Missing or altered authorization.");
    const executing = this.store.actions.recordEffect(
      actor,
      { ...plan, attempts: plan.attempts + 1, status: "executing" },
      spaceId,
    );
    const result = await this.executeCommittedEffect(actor, executing, spaceId);
    return {
      effect: result.record,
      notSent: result.notSent === true,
      ...(result.threadId === undefined ? {} : { threadId: result.threadId }),
      ...(result.error === undefined ? {} : { error: result.error }),
    };
  }

  /**
   * Sends a user-requested undo follow-up message into a thread while enforcing
   * Commit the effect before execution and require a managed thread.
   */
  async executeUndoMessage(input: {
    readonly actor: string;
    readonly action: Action;
    readonly message: string;
    readonly mutationId?: string;
  }): Promise<{
    readonly outcome: "executed" | "refused";
    readonly effect: EffectRecord;
    readonly threadId?: ThreadId;
    readonly error?: string;
  }> {
    if (!input.action.environmentId || !input.action.threadId) {
      throw new Error("Cannot send undo message: Action has no associated environment or thread.");
    }
    const payload = prepareWorkerEffect(
      {
        kind: "send_message",
        environmentId: input.action.environmentId,
        threadId: input.action.threadId,
        message: input.message,
      },
      this.store.getManagedThread(input.action.environmentId, input.action.threadId)?.purpose,
    );
    const payloadDigest = sha256Hex(canonicalJson(payload));
    // The worker can accept the message before the Action and its RPC reply
    // are committed. A retry may finish that local change, never resend an
    // already attempted message with an uncertain outcome.
    const effectId = (
      input.mutationId
        ? "eff_" +
          sha256Hex(canonicalJson(["undo", input.actor, input.action.id, input.mutationId]))
        : newId("eff")
    ) as EffectId;
    const t3CommandId = `echo:undo:${input.action.id}:${effectId}`;
    const previous = input.mutationId && this.store.actions.getEffect(effectId);
    if (previous) {
      if (
        previous.payloadDigest !== payloadDigest ||
        (input.action.resolvedAt && previous.createdAt < input.action.resolvedAt)
      ) {
        return {
          outcome: "refused",
          effect: previous,
          error: "This undo request belongs to a different decision.",
        };
      }
      if (previous.status === "done") {
        return { outcome: "executed", effect: previous, threadId: input.action.threadId };
      }
      return {
        outcome: "refused",
        effect: previous,
        error:
          previous.gateVerdict === "refuse"
            ? previous.gateReason
            : "The previous undo message could not be confirmed. Check the worker before sending a new request.",
      };
    }

    // Echo never sends a message into a thread that is not managed.
    const managed = this.store.getManagedThread(input.action.environmentId, input.action.threadId);
    if (!managed || !managed.managed) {
      const reason = "Echo never sends a message into a thread that is not managed.";
      const refused = this.store.actions.recordEffect(input.actor, {
        id: effectId,
        actionId: input.action.id,
        wakeId: null,
        effectClass: effectClassOf(payload.kind),
        kind: payload.kind,
        payload,
        payloadDigest,
        gateVerdict: "refuse",
        gateReason: reason,
        status: "failed",
        t3CommandId,
        attempts: 0,
        createdAt: nowIso(),
        finishedAt: nowIso(),
      });
      return { outcome: "refused", effect: refused, error: reason };
    }

    // commit EFFECT row BEFORE calling gateway.executeEffect
    const executing = this.store.actions.recordEffect(
      input.actor,
      {
        id: effectId,
        actionId: input.action.id,
        wakeId: null,
        effectClass: effectClassOf(payload.kind),
        kind: payload.kind,
        payload,
        payloadDigest,
        gateVerdict: "allow",
        gateReason: "User-requested undo follow-up in a managed thread.",
        status: "executing",
        t3CommandId,
        attempts: 1,
        createdAt: nowIso(),
        finishedAt: null,
      },
      input.action.spaceId,
    );

    const result = await this.executeCommittedEffect(input.actor, executing, input.action.spaceId);
    return {
      outcome: result.record.status === "done" ? "executed" : "refused",
      effect: result.record,
      ...(result.threadId === undefined ? {} : { threadId: result.threadId }),
      ...(result.error === undefined ? {} : { error: result.error }),
    };
  }

  // A crash between remote acceptance and a local receipt can affect any
  // command, including a queued message. A command ID alone is not proof that
  // the remote adapter supports replay. Saved, unsent decisions resume separately.
  async recoverInFlightEffects(): Promise<number> {
    const pending = this.store.actions.listExecutingEffects();
    for (const effect of pending) {
      this.store.atomic(() => {
        this.store.actions.recordEffect("system:recovery", {
          ...effect,
          status: "failed",
          attempts: effect.attempts + 1,
          finishedAt: nowIso(),
        });
        this.store.database.db
          .prepare(
            "UPDATE worker_operation SET state='unknown' WHERE effect_id=? AND finished_at IS NULL",
          )
          .run(effect.id);
      });
    }
    return pending.length;
  }

  private async executeCommittedEffect(
    actor: string,
    effect: EffectRecord,
    spaceId: SpaceId | null,
    reviewClean?: boolean,
  ): Promise<{
    readonly record: EffectRecord;
    readonly uncertain?: boolean;
    readonly notSent?: boolean;
    readonly threadId?: ThreadId;
    readonly error?: string;
    readonly failure?: "limit" | SourceControlFailure;
    readonly action?: Action;
  }> {
    const automatic = effect.actionId === null;
    let failure: EffectRequestResult["failure"];
    let commandAccepted = false;
    let target: ThreadId | undefined;
    let guardRejected = false;
    let release: (() => void) | undefined;
    let releaseFollowUp: (() => void) | undefined;
    try {
      if (effect.payload.kind === "send_message") {
        const managed = this.store.getManagedThread(
          effect.payload.environmentId,
          effect.payload.threadId,
        );
        if (!managed?.managed || managed.spaceId !== spaceId) {
          throw new Error("The thread is no longer managed by this space.");
        }
      }
      if (effect.payload.kind === "settle_thread") {
        const payload = effect.payload;
        const { environmentId, threadId, expectedLatestRunId } = payload;
        // Both approvals and crash recovery may be delayed. Recheck the live shell,
        // then ownership and policy after the asynchronous read. T3 also checks
        // expectedLatestRunId atomically when dispatching thread.settle.
        const snapshot = await this.gateway.pollShellDelta(environmentId, 0, undefined, threadId);
        const shell = snapshot.threads.find(
          (thread) => thread.environmentId === environmentId && thread.threadId === threadId,
        );
        if (
          !shell ||
          shell.latestRunId !== expectedLatestRunId ||
          shell.status !== "completed" ||
          shell.hasPendingWork ||
          shell.pendingRequests.length > 0 ||
          shell.settled
        ) {
          throw new Error(
            "The worker has changed, is already archived, or still has pending work. Review its latest run before archiving.",
          );
        }
      }
      let mergeFacts: Pick<GateFacts, "headShaMatches" | "ciGreen" | "reviewClean"> = {};
      if (effect.payload.kind === "merge_pr") {
        const pr = await readPullRequestEvidence(
          this.gateway,
          effect.payload.environmentId,
          effect.payload.projectId,
          effect.payload.pullRequestNumber,
        );
        if (!pr || pr.state !== "open" || pr.number !== effect.payload.pullRequestNumber) {
          throw new Error("Refused merge_pr: could not verify the open pull request.");
        }
        if (!pr.headSha || pr.headSha !== effect.payload.expectedHeadSha) {
          throw new Error(
            `Refused merge_pr: PR #${effect.payload.pullRequestNumber} headSha (${pr.headSha}) does not match expectedHeadSha (${effect.payload.expectedHeadSha}).`,
          );
        }
        if (pr.baseBranch !== effect.payload.targetBranch) {
          throw new Error("Refused merge_pr: the pull request target branch changed.");
        }
        // A restart loses the live review proof. The old verdict alone cannot
        // authorize an automatic merge, even when the head still matches.
        mergeFacts = {
          headShaMatches: true,
          ciGreen: pr.allChecksGreen,
          reviewClean: reviewClean === true,
        };
      }

      // Startup and resume can dispatch a saved decision long after its
      // approval. Verify the original checkout before the final policy and
      // ownership checks, including automatically allowed picker launches.
      let ensureCheckout: CheckoutGuard | undefined;
      if (effect.payload.kind === "launch_thread" && effect.payload.checkoutDigest && spaceId) {
        const check = await verifyCheckout(
          { store: this.store, gateway: this.gateway },
          spaceId,
          effect.payload,
          effect.payload.checkoutDigest,
        ).catch(() => {
          throw new Error(CHECKOUT_CHANGED);
        });
        ensureCheckout = (project) => {
          try {
            check(project);
          } catch {
            throw new Error(CHECKOUT_CHANGED);
          }
          if (automatic) checkLaunchSource(this.store, this.operationSource, spaceId, effect.id);
        };
      }

      // The user can explicitly undo a decision in a managed, unscoped worker.
      // Never use this exception for an automated message or a retired Space.
      const unscopedUndo =
        spaceId === null &&
        effect.actionId !== null &&
        effect.payload.kind === "send_message" &&
        effect.t3CommandId.startsWith("echo:undo:");
      if (!unscopedUndo && (effect.payload.kind !== "answer_request" || !effect.actionId)) {
        if (!spaceId || this.store.getSpace(spaceId)?.status !== "active") {
          throw new Error("Cannot execute a worker operation outside an active Space.");
        }
      }
      if (effect.payload.kind === "launch_thread") {
        const payload = effect.payload;
        if (!spaceId) throw new Error("A worker must belong to an active Space.");
        assertWorkerLaunchMode(payload, this.store.getPolicy(spaceId));
        if (payload.projectId.startsWith("echo_internal_"))
          throw new Error("Workers cannot launch in a coordination workspace.");
        if (payload.projectId.startsWith("echo_helper_"))
          this.requireIsolatedHelper(spaceId, payload);
        const override = payload.provider !== undefined || payload.model !== undefined;
        if (override) {
          const approval = effect.actionId && this.store.actions.getAction(effect.actionId);
          if (
            !approval ||
            approval.spaceId !== spaceId ||
            approval.kind !== "approval" ||
            approval.payloadDigest !== effect.payloadDigest ||
            approval.effect?.kind !== "launch_thread" ||
            !payload.provider?.trim() ||
            !payload.model?.trim()
          ) {
            throw new Error("The worker model override needs approval for this exact launch.");
          }
        }
        if (payload.supervisedAssistance) {
          const consent = effect.actionId && this.store.actions.getAction(effect.actionId);
          if (
            !consent ||
            consent.spaceId !== spaceId ||
            consent.status !== "resolved" ||
            consent.resolvedBy !== "user" ||
            consent.resolution?.optionId !== "approve" ||
            consent.payloadDigest !== effect.payloadDigest ||
            consent.effect?.kind !== "launch_thread" ||
            !consent.effect.supervisedAssistance ||
            override ||
            payload.runtimeMode !== "approval-required" ||
            payload.purpose !== "helper"
          ) {
            throw new Error("This task requires a supervised worker and explicit approval.");
          }
          if (assistanceProposalExpired(consent)) {
            throw new Error(SUPERVISED_APPROVAL_EXPIRED);
          }
          if (!payload.projectId.startsWith("echo_helper_"))
            requireAssistanceTarget(this.store, spaceId, payload.environmentId, payload.projectId);
        }
        if (payload.checkId) {
          const check = this.store.goals.getCheck(payload.checkId);
          if (!check || this.store.goals.getGoal(check.goalId)?.spaceId !== spaceId)
            throw new Error("This check is no longer available.");
        }
      }
      // Check the bound decision again after asynchronous reads. A person's
      // exact native answer is still theirs to give, independent of management.
      const payload = effect.payload;
      const approval = effect.actionId ? this.store.actions.getAction(effect.actionId) : null;
      const approvedOperation =
        approval && effect.t3CommandId.startsWith("echo:user:")
          ? this.workerApproval(approval, effect.payloadDigest, effect.id)
          : undefined;
      const nativeAnswer =
        payload.kind === "answer_request" &&
        approval?.source === payload.source &&
        approval.sourceRef === payload.requestId &&
        approval.threadId === payload.threadId &&
        approval.environmentId === payload.environmentId;
      if ("threadId" in payload && payload.threadId && !nativeAnswer) {
        const assignment = this.store.getThreadAssignment(payload.environmentId, payload.threadId);
        if (
          !assignment ||
          assignment.spaceId !== spaceId ||
          (effect.actionId && this.store.actions.actionPredatesMove(effect.actionId, assignment))
        ) {
          throw new Error(
            "The conversation’s Space changed. Request a fresh decision in its current Space.",
          );
        }
        if (payload.kind === "answer_request") {
          const managed = this.store.getManagedThread(payload.environmentId, payload.threadId);
          if (!managed?.managed || managed.spaceId !== spaceId) {
            throw new Error("The thread is no longer managed by this Space.");
          }
        }
      }
      if (
        "projectId" in payload &&
        spaceId &&
        !(
          payload.kind === "launch_thread" &&
          payload.purpose === "helper" &&
          payload.projectId === "echo_helper_" + spaceId &&
          this.store.fleet.getEnvironment(payload.environmentId)?.role === "master" &&
          payload.runtimeMode === "approval-required"
        ) &&
        !this.store.hasSpaceProject(spaceId, payload.environmentId, payload.projectId)
      ) {
        throw new Error("The target Project is no longer linked to this Space.");
      }

      // Recheck all automatic work after asynchronous reads and on crash recovery.
      // An explicit approval still authorizes the exact requested operation.
      // Archiving additionally requires a managed Echo worker even with approval.
      const checkGate = () => {
        const policy = spaceId && this.store.getPolicy(spaceId);
        if (!spaceId || !policy) throw new Error("The worker’s Space no longer exists.");
        const gate = evaluateActionGate(payload, policy, {
          ...this.buildFacts(spaceId, policy, payload, { wakeId: effect.wakeId }),
          ...mergeFacts,
        });
        if (gate.verdict === "refuse" || (automatic && gate.verdict === "ask")) {
          failure = gate.failure;
          throw new Error(gate.reason);
        }
      };
      if (automatic || payload.kind === "settle_thread") checkGate();

      const launchPolicy =
        effect.payload.kind === "launch_thread" && spaceId ? this.store.getPolicy(spaceId) : null;
      const workerModel =
        effect.payload.kind === "launch_thread" && effect.payload.purpose === "review"
          ? launchPolicy?.reviewModelSelection
          : launchPolicy?.workerModelSelection;
      const ownerAtDispatch =
        "threadId" in payload && payload.threadId
          ? this.store.getThreadAssignment(payload.environmentId, payload.threadId)
          : null;
      assertReviewDispatch(this.store, effect);
      const pauseId = this.store.automationPause;
      if (pauseId && (this.store.automationDispatches.stopping || !isUserDenial(approval, payload)))
        throw new AutomationPausedError({ message: "Automation is paused." });
      if (automatic && payload.kind === "send_message")
        releaseFollowUp = this.budgets.reserveFollowUp(payload.environmentId, payload.threadId);
      ensureCheckout?.();
      // The gateway can await model or connection setup before submitting a
      // command. Recheck the source at that boundary, even for messages with
      // no checkout. Once sent, the original receipt remains authoritative.
      let beforeSend = ensureCheckout;
      if (automatic && payload.kind === "launch_thread") {
        beforeSend = (project) => {
          ensureCheckout?.(project);
          // Project selection grants no consent. Read the current policy with
          // the original wake so a stricter gate can stop an unsent launch.
          checkGate();
        };
      } else if (approvedOperation && approval) {
        beforeSend = (project) => {
          ensureCheckout?.(project);
          const current = this.store.actions.getAction(approval.id);
          if (
            !current ||
            this.workerApproval(current, effect.payloadDigest, effect.id) !== approvedOperation
          )
            throw new Error("The approved worker request changed before dispatch.");
        };
      }
      release = this.store.automationDispatches.begin();
      const guard = beforeSend;
      if (guard)
        beforeSend = (project) => {
          try {
            guard(project);
          } catch (error) {
            guardRejected = true;
            throw error;
          }
        };
      // Record the exact native destination before the gateway can submit.
      // Outstanding attempts survive a process exit, lost reply or local
      // commit failure. They are never instructions to send again.
      if (
        spaceId &&
        (payload.kind === "launch_thread" || payload.kind === "send_message") &&
        this.store.database.db
          .prepare("SELECT 1 FROM worker_operation WHERE effect_id=? AND space_id=?")
          .get(effect.id, spaceId)
      ) {
        target =
          payload.kind === "send_message"
            ? payload.threadId
            : payload.supervisedAssistance
              ? supervisedBrowserThreadId(effect.t3CommandId)
              : (("thr_echo_worker_" + sha256Hex(effect.t3CommandId)) as ThreadId);
        const revision =
          payload.kind === "send_message"
            ? String(ownerAtDispatch?.revision)
            : (this.store.getFileAccess(spaceId, payload.environmentId, payload.projectId)
                ?.revision ?? null);
        this.store.database.db
          .prepare(
            "INSERT INTO worker_dispatch_attempt(effect_id, target_revision, thread_id, attempted_at) VALUES (?,?,?,?)",
          )
          .run(effect.id, revision, target, nowIso());
      }
      const result = await this.gateway.executeEffect(
        payload,
        effect.t3CommandId,
        workerModel,
        spaceId,
        pauseId,
        beforeSend,
        target,
      );
      if (payload.kind === "launch_thread" && !result.threadId)
        throw new Error("Worker launch returned no thread.");
      commandAccepted = true;
      return this.recordAcceptance(actor, effect, spaceId, result, ownerAtDispatch);
    } catch (err) {
      // A native receipt is authoritative. Leave the effect executing if persistence
      // fails so recovery treats delivery as uncertain and never repeats the command.
      if (commandAccepted) throw err;
      const notSent =
        !target ||
        guardRejected ||
        isAutomationPausedError(err) ||
        isWorkerModelConfigurationError(err) ||
        isWorkerNotDeliveredError(err);
      if (target && notSent) this.clearAttempt(effect.id);
      if (
        isAutomationPausedError(err) &&
        this.store.database.db
          .prepare(
            automatic
              ? "SELECT 1 FROM (SELECT id FROM worker_operation WHERE effect_id=id AND state='running' UNION ALL SELECT operation_id FROM review_intent) WHERE id=?"
              : "SELECT 1 FROM action_delivery WHERE id=? AND state='sending'",
          )
          .get(effect.id)
      ) {
        // Only a pause raised before submission can refund an attempt. A saved
        // answer resumes itself. MCP must explicitly request the task again.
        const record = this.store.actions.recordEffect(
          actor,
          { ...effect, status: "planned", attempts: Math.max(0, effect.attempts - 1) },
          spaceId,
        );
        if (automatic) throw err;
        return { record };
      }
      const message = err instanceof Error ? err.message : String(err);
      const failed = this.store.actions.recordEffect(actor, {
        ...effect,
        status: "failed",
        finishedAt: nowIso(),
      });
      if (!notSent) {
        return {
          record: failed,
          uncertain: true,
          error:
            "The worker may have accepted the command. Use echo_read_operation to check the original delivery. Do not send it again.",
        };
      }
      if (
        isWorkerModelConfigurationError(err) &&
        effect.payload.kind === "launch_thread" &&
        !effect.actionId &&
        spaceId &&
        this.store.getSpace(spaceId)?.status === "active"
      ) {
        const action = this.openWorkerModelAction(spaceId, effect.payload, message);
        return { record: failed, error: message, action };
      }
      // Only a gateway write can yield a repository rejection. In particular,
      // the merge evidence read and policy checks happen before dispatch.
      if (
        release &&
        (effect.kind === "publish_branch" ||
          effect.kind === "open_pr" ||
          effect.kind === "merge_pr")
      )
        failure = sourceControlFailure(err);
      return {
        record: failed,
        error: message,
        notSent: Boolean(target),
        ...(failure && { failure }),
      };
    } finally {
      releaseFollowUp?.();
      release?.();
    }
  }

  private clearAttempt(id: EffectId) {
    this.store.database.db.prepare("DELETE FROM worker_dispatch_attempt WHERE effect_id=?").run(id);
  }

  private requireIsolatedHelper(spaceId: SpaceId, payload: WorkerLaunch) {
    if (
      payload.purpose !== "helper" ||
      payload.runtimeMode !== "approval-required" ||
      payload.useWorktree ||
      payload.baseBranch
    )
      throw new Error("An isolated helper must stay supervised in its original workspace.");
    requireAssistanceTarget(this.store, spaceId, payload.environmentId, payload.projectId);
  }

  /** Reconcile from the original destination only. Neither a different
   * assignment nor a different command can acquire the original receipt. */
  async reconcileWorkerCommand(spaceId: SpaceId, id: EffectId, currentSource: () => boolean) {
    if (!this.gateway.readWorkerCommand) return false;
    const db = this.store.database.db;
    const effect = this.store.actions.getEffect(id);
    if (
      !effect ||
      this.store.actions.getEffectSpace(id) !== spaceId ||
      effect.payloadDigest !== sha256Hex(canonicalJson(effect.payload)) ||
      (effect.status !== "failed" && effect.status !== "executing")
    )
      return false;
    const payload = effect.payload;
    if (payload.kind !== "launch_thread" && payload.kind !== "send_message") return false;
    const attempt = db.prepare("SELECT * FROM worker_dispatch_attempt WHERE effect_id=?").get(id);
    if (!attempt?.thread_id) return false;
    const threadId = attempt.thread_id as ThreadId;
    const { environmentId } = payload;
    const usable = () => {
      if (
        !db.isOpen ||
        this.store.getSpace(spaceId)?.status !== "active" ||
        !currentSource() ||
        !db.prepare("SELECT 1 FROM worker_dispatch_attempt WHERE effect_id=?").get(id)
      )
        return false;
      const owner = this.store.getThreadAssignment(environmentId, threadId);
      if (payload.kind === "launch_thread") {
        // The mirror may have discovered an unassigned thread first, for
        // example when two Spaces share a Project or a helper has no link.
        if (
          owner &&
          (owner.source !== "discovery" || (owner.spaceId !== null && owner.spaceId !== spaceId))
        )
          return false;
        const { projectId } = payload;
        if (projectId.startsWith("echo_helper_")) {
          // An isolated workspace is valid only while this Space has no linked Projects.
          try {
            this.requireIsolatedHelper(spaceId, payload);
          } catch {
            return false;
          }
        } else if (!this.store.hasSpaceProject(spaceId, environmentId, projectId)) return false;
        if (
          (this.store.getFileAccess(spaceId, environmentId, projectId)?.revision ?? null) !==
          attempt.target_revision
        )
          return false;
        if (payload.checkId) {
          const check = this.store.goals.getCheck(payload.checkId);
          if (!check || this.store.goals.getGoal(check.goalId)?.spaceId !== spaceId) return false;
        }
      } else if (
        owner?.spaceId !== spaceId ||
        String(owner.revision) !== attempt.target_revision ||
        !this.store.getManagedThread(environmentId, threadId)?.managed
      )
        return false;
      return true;
    };
    if (!usable()) return false;
    const result = await this.gateway.readWorkerCommand(
      spaceId,
      payload,
      effect.t3CommandId,
      threadId,
    );
    if (result?.threadId !== threadId || !usable()) return false;
    return this.store.atomic(() => {
      if (
        !db
          .prepare(`UPDATE worker_operation SET state='executed',finished_at=?,
        response_json=json_set(coalesce(response_json,'{}'),'$.outcome','executed','$.operationId',id,'$.effectId',effect_id,
          '$.threadId',?,'$.reason','The original command was confirmed on the worker.')
        WHERE effect_id=? AND space_id=? AND state='unknown'`)
          .run(nowIso(), threadId, id, spaceId).changes
      )
        return false;
      this.recordAcceptance("system:delivery", effect, spaceId, result);
      if (effect.actionId) this.deliveryRecovered?.(id);
      return true;
    });
  }

  private recordAcceptance(
    actor: string,
    effect: EffectRecord,
    spaceId: SpaceId | null,
    result: { readonly threadId?: ThreadId; readonly runId?: RunId },
    ownerAtDispatch?: { readonly revision: number; readonly spaceId: SpaceId | null } | null,
  ) {
    const payload = effect.payload;
    const automatic = effect.actionId === null;
    return this.store.atomic(() => {
      // Never attach a receipt or a follow-up counter to a new owner after an A → B → A move.
      if ("threadId" in payload && payload.threadId && ownerAtDispatch) {
        const owner = this.store.getThreadAssignment(payload.environmentId, payload.threadId);
        if (
          owner?.revision !== ownerAtDispatch.revision ||
          owner.spaceId !== ownerAtDispatch.spaceId
        )
          throw new Error("The worker changed hands while the command was in flight.");
      }
      // Registration, Goal links and the effect receipt commit together.
      if (effect.payload.kind === "launch_thread" && result.threadId) {
        if (spaceId && !effect.payload.model) {
          const blocker = this.store.actions.findActionByDedupeKey(
            workerModelActionKey(spaceId, effect.payload),
          );
          if (blocker && (blocker.status === "open" || blocker.status === "snoozed")) {
            this.store.actions.updateAction(
              actor,
              {
                ...blocker,
                status: "resolved",
                resolvedBy: "external",
                snoozedUntil: null,
                resolution: { note: "The configured model is available again." },
                resolvedAt: nowIso(),
              },
              "action.resolved",
            );
          }
        }
        this.store.upsertManagedThread(actor, {
          environmentId: effect.payload.environmentId,
          threadId: result.threadId,
          spaceId,
          launchedByEcho: true,
          managed: true,
          purpose: effect.payload.purpose,
          ...(effect.payload.supervisedAssistance && effect.actionId
            ? { assistanceActionId: effect.actionId }
            : {}),
          autoFollowUps: 0,
          reviewRound: 0,
        });
        if (effect.payload.checkId) {
          this.store.goals.upsertThreadLink({
            actor,
            checkId: effect.payload.checkId,
            environmentId: effect.payload.environmentId,
            threadId: result.threadId,
            role: "works_for",
            status: "linked",
            createdBy: "echo",
          });
        }
        this.store.recordWorkerDispatch(effect, result.threadId, result.runId ?? null);
        if (spaceId) {
          this.onWorkerRegistered?.(spaceId, effect.payload.environmentId, result.threadId, effect);
        }
      } else if (effect.payload.kind === "send_message" && automatic) {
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

      if (payload.kind === "send_message" && result.runId) {
        this.store.recordWorkerDispatch(effect, payload.threadId, result.runId);
      }
      const acceptedAt = nowIso();
      if (
        payload.kind === "launch_thread" ||
        payload.kind === "send_message" ||
        payload.kind === "answer_request"
      ) {
        const threadId = payload.kind === "launch_thread" ? result.threadId! : payload.threadId;
        const owner = this.store.getThreadAssignment(payload.environmentId, threadId);
        this.store.database.db
          .prepare(
            `INSERT INTO worker_command_receipt(effect_id, environment_id, thread_id, run_id, accepted_at, assignment_revision)
             VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(effect_id) DO NOTHING`,
          )
          .run(
            effect.id,
            payload.environmentId,
            threadId,
            result.runId ?? null,
            acceptedAt,
            owner?.revision ?? null,
          );
      }
      this.clearAttempt(effect.id);
      const done = this.store.actions.recordEffect(actor, {
        ...effect,
        status: "done",
        finishedAt: acceptedAt,
      });
      if (
        payload.kind === "launch_thread" ||
        payload.kind === "send_message" ||
        payload.kind === "answer_request"
      )
        this.store.workerCapture.reconcileCommand(effect.id);
      if (effect.actionId) finishWorkerApproval(this.store, effect.id, "executed");
      return {
        record: done,
        ...(result.threadId === undefined ? {} : { threadId: result.threadId }),
      };
    });
  }

  private openWorkerModelAction(spaceId: SpaceId, launch: WorkerLaunch, reason: string): Action {
    const machine = this.store.fleet.getEnvironment(launch.environmentId)?.name.trim();
    const machineName = machine && machine !== launch.environmentId ? machine : null;
    const title = workerThreadTitle(launch.title, null);
    const role = launch.purpose === "review" ? "review" : "worker";
    const locale = resolveServerActionLocale(this.store, {
      spaceId,
      primaryTexts: [title, launch.prompt],
      preferLiveConversation: true,
    });
    const copy = workerModelCopy(role, machineName, title, reason, locale);
    return this.store.actions.upsertAction("system:worker_model", {
      spaceId,
      environmentId: launch.environmentId,
      threadId: null,
      checkId: launch.checkId ?? null,
      source: "engine",
      sourceRef: launch.purpose === "review" ? "review-model" : "worker-model",
      dedupeKey: workerModelActionKey(spaceId, launch),
      kind: "failed",
      rank: 12,
      ask: copy.ask,
      summary: copy.summary,
      options: copy.options,
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
  }

  checkWakeBudget(spaceId: SpaceId, policy: SpacePolicy, wakeId: WakeId | null) {
    // A delivered wake has already consumed one slot, including the last slot of the hour.
    const wake = wakeId ? this.store.getWake(wakeId) : null;
    const charged =
      wake?.spaceId === spaceId && (wake.status === "delivered" || wake.status === "queued");
    return charged ? null : this.budgets.checkWakeBudget(spaceId, policy);
  }

  private buildFacts(
    spaceId: SpaceId,
    policy: SpacePolicy,
    payload: EffectPayload,
    overrides: {
      readonly reviewClean?: boolean;
      readonly ciGreen?: boolean;
      readonly wakeId: WakeId | null;
    },
  ): {
    budgetsRemaining: boolean;
    budgetReason?: string;
    managedThread: GateFacts["managedThread"];
    reviewClean?: boolean;
    ciGreen?: boolean;
    headShaMatches?: boolean;
  } {
    const wakeBudget = this.checkWakeBudget(spaceId, policy, overrides.wakeId);
    let budgetsRemaining = wakeBudget?.ok ?? true;
    let budgetReason = wakeBudget?.reason;

    let managedThread: GateFacts["managedThread"] = null;
    if ("threadId" in payload && payload.threadId) {
      const managed = this.store.getManagedThread(payload.environmentId, payload.threadId);
      if (
        managed?.spaceId === spaceId &&
        this.store.resolveThreadSpace(payload.environmentId, payload.threadId) === spaceId
      ) {
        managedThread = managed;
      }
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
