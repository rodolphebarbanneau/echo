import {
  MAX_ACTION_EVIDENCE_BYTES,
  type Action,
  type EchoProjectId,
  type EnvironmentId,
  type EvidenceBlock,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { enforceEvidenceByteCap } from "../evidence/EvidenceResolver.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { EffectExecutor } from "./EffectExecutor.ts";

export interface ReviewLoopResult {
  readonly state: "skipped" | "launched_review" | "sent_findings" | "ready_for_human";
  readonly reviewThreadId?: ThreadId;
  readonly action?: Action;
  readonly round: number;
}

/**
 * Automated review-until-clean state machine (Spec 5.5).
 * When a managed `work` thread settles and `policy.reviewEnabled` is true:
 *   1. Launches a separate read-only `review` thread on the diff.
 *   2. When the review thread settles:
 *      - If findings exist and `reviewRound < policy.reviewMaxRounds`, sends findings back to the work thread.
 *      - Otherwise opens a `review` Action for the user with the live diff and round count.
 */
export class ReviewLoop {
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
  private readonly executor: EffectExecutor;
  private readonly activeReviews = new Map<
    string,
    {
      readonly echoProjectId: EchoProjectId;
      readonly workEnvironmentId: EnvironmentId;
      readonly workThreadId: ThreadId;
      readonly workProjectId: ProjectId;
      readonly round: number;
    }
  >();

  constructor(store: EchoStore, gateway: T3Gateway, executor: EffectExecutor) {
    this.store = store;
    this.gateway = gateway;
    this.executor = executor;
  }

  async onThreadSettled(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId | null;
    readonly status: "completed" | "failed" | "cancelled";
  }): Promise<ReviewLoopResult> {
    if (input.status !== "completed") {
      return { state: "skipped", round: 0 };
    }

    const reviewKey = `${input.environmentId}:${input.threadId}`;
    const pendingReview = this.activeReviews.get(reviewKey);
    if (pendingReview) {
      this.activeReviews.delete(reviewKey);
      return this.handleReviewCompleted(pendingReview, input.environmentId, input.threadId);
    }

    const managed = this.store.getManagedThread(input.environmentId, input.threadId);
    if (!managed || !managed.managed || managed.purpose !== "work" || !managed.echoProjectId) {
      return { state: "skipped", round: 0 };
    }

    const policy = this.store.getPolicy(managed.echoProjectId);
    if (!policy || !policy.reviewEnabled || !input.projectId) {
      return { state: "skipped", round: managed.reviewRound };
    }

    const nextRound = managed.reviewRound + 1;
    if (nextRound > policy.reviewMaxRounds) {
      const action = await this.openHumanReviewAction(
        managed.echoProjectId,
        input.environmentId,
        input.threadId,
        managed.reviewRound,
        "Reached maximum automated review rounds.",
      );
      return { state: "ready_for_human", action, round: managed.reviewRound };
    }

    const diff = await this.gateway.readThreadDiff(input.environmentId, input.threadId);
    if (diff.files.length === 0 && diff.additions === 0 && diff.deletions === 0) {
      return { state: "skipped", round: managed.reviewRound };
    }

    const launchRes = await this.executor.proposeAutomatedEffect({
      actor: "system:review_loop",
      echoProjectId: managed.echoProjectId,
      wakeId: null,
      payload: {
        kind: "launch_thread",
        environmentId: input.environmentId,
        projectId: input.projectId,
        purpose: "review",
        title: `Review round ${nextRound} for ${input.threadId}`,
        prompt: [
          `Review the changes produced by thread ${input.threadId} (round ${nextRound}/${policy.reviewMaxRounds}).`,
          `Inspect the diff for bugs, security issues, missing tests, or contract drift.`,
          `If the diff is clean and ready to land, start your final reply with "REVIEW_CLEAN".`,
          `Otherwise list concrete, actionable findings starting with "REVIEW_FINDINGS:".`,
          `Changed files: ${diff.files.map((f) => `${f.path} (+${f.additions}/-${f.deletions})`).join(", ")}.`,
        ].join("\n"),
        runtimeMode: "approval-required",
      },
      askTitle: `Start review round ${nextRound}?`,
      summary: `Automated review round ${nextRound} of ${policy.reviewMaxRounds} for ${input.threadId}.`,
    });

    if (launchRes.outcome === "executed" && launchRes.threadId) {
      this.store.upsertManagedThread("system:review_loop", {
        ...managed,
        reviewRound: nextRound,
      });
      this.activeReviews.set(`${input.environmentId}:${launchRes.threadId}`, {
        echoProjectId: managed.echoProjectId,
        workEnvironmentId: input.environmentId,
        workThreadId: input.threadId,
        workProjectId: input.projectId,
        round: nextRound,
      });
      return {
        state: "launched_review",
        reviewThreadId: launchRes.threadId,
        round: nextRound,
      };
    }

    return { state: "skipped", round: managed.reviewRound };
  }

  private async handleReviewCompleted(
    meta: {
      readonly echoProjectId: EchoProjectId;
      readonly workEnvironmentId: EnvironmentId;
      readonly workThreadId: ThreadId;
      readonly workProjectId: ProjectId;
      readonly round: number;
    },
    reviewEnvironmentId: EnvironmentId,
    reviewThreadId: ThreadId,
  ): Promise<ReviewLoopResult> {
    const policy = this.store.getPolicy(meta.echoProjectId);
    const digest = await this.gateway.readThreadDigest(reviewEnvironmentId, reviewThreadId, 8_000);
    const reply = digest.latestReply.trim();
    const isErrorOrEmpty =
      reply.length === 0 ||
      digest.status === "failed" ||
      digest.status === "cancelled" ||
      /^(?:error|exception|failed)\b/iu.test(reply);
    const isClean = !isErrorOrEmpty && /^REVIEW_CLEAN\b/u.test(reply);

    if (!isClean && !isErrorOrEmpty && policy && meta.round < policy.reviewMaxRounds) {
      const followUp = await this.executor.proposeAutomatedEffect({
        actor: "system:review_loop",
        echoProjectId: meta.echoProjectId,
        wakeId: null,
        payload: {
          kind: "send_message",
          environmentId: meta.workEnvironmentId,
          threadId: meta.workThreadId,
          message: `Automated review round ${meta.round} found issues to fix:\n\n${reply}\n\nPlease address these findings and verify tests pass.`,
        },
        askTitle: `Send review round ${meta.round} findings to worker?`,
        summary: `Review round ${meta.round} reported issues to fix before landing.`,
      });
      if (followUp.outcome === "executed") {
        return { state: "sent_findings", round: meta.round };
      }
    }

    const summary = isClean
      ? `Passed automated review after ${meta.round} round${meta.round === 1 ? "" : "s"}. Ready for your review.`
      : isErrorOrEmpty
        ? `Automated review round ${meta.round} did not produce a clean verdict (${reply ? reply.slice(0, 400) : "empty reply"}). Please review the changes directly.`
        : `Completed ${meta.round} automated review rounds with remaining notes:\n\n${reply.slice(0, 1200)}`;
    const action = await this.openHumanReviewAction(
      meta.echoProjectId,
      meta.workEnvironmentId,
      meta.workThreadId,
      meta.round,
      summary,
    );
    return { state: "ready_for_human", action, round: meta.round };
  }

  private async openHumanReviewAction(
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    roundCount: number,
    summary: string,
  ): Promise<Action> {
    const diff = await this.gateway.readThreadDiff(environmentId, threadId);
    const evidence = enforceEvidenceByteCap(
      [
        {
          kind: "change",
          repository: diff.repository,
          fromBranch: diff.fromBranch,
          toBranch: diff.toBranch,
          additions: diff.additions,
          deletions: diff.deletions,
          files: [...diff.files],
          patch: diff.patch,
          truncated: diff.truncated,
          provenance: {
            source: "t3_diff",
            environmentId,
            threadId,
            readAt: nowIso(),
          },
        },
      ],
      MAX_ACTION_EVIDENCE_BYTES,
    );

    const branchLabel = diff.fromBranch.trim() || threadId;
    const links = this.store.listLinksForThread(environmentId, threadId);
    return this.store.upsertAction("system:review_loop", {
      echoProjectId,
      checkId: links[0]?.checkId ?? null,
      environmentId,
      threadId,
      source: "engine",
      sourceRef: `review:${threadId}:r${roundCount}`,
      dedupeKey: `review:${environmentId}:${threadId}:r${roundCount}`,
      kind: "review",
      rank: 20,
      ask: `Review changes from ${branchLabel} (${roundCount} automated review round${roundCount === 1 ? "" : "s"})`,
      summary,
      options: [
        { id: "approve_review", label: "Looks good — mark reviewed", recommended: true },
        {
          id: "request_changes",
          label: "Send follow-up changes",
          replyTemplate: "Please update the implementation based on my notes.",
        },
      ],
      steps: [],
      recommendation: {
        optionId: "approve_review",
        rationale: summary,
      },
      evidence: [...evidence],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
  }
}
