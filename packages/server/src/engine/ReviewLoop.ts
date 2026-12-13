import { nowIso } from "../time.ts";
import {
  MAX_ACTION_EVIDENCE_BYTES,
  scopedThreadIdentityKey,
  workerThreadTitle,
  type Action,
  type SpaceId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@echo/contracts";
import { enforceEvidenceByteCap } from "../evidence/EvidenceResolver.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { EffectExecutor } from "./EffectExecutor.ts";
import { reviewWorkerTitle, shortWorkerName } from "./actionTitles.ts";

interface ActiveReview {
  readonly spaceId: SpaceId;
  readonly workEnvironmentId: EnvironmentId;
  readonly workThreadId: ThreadId;
  readonly workTitle: string | null;
  readonly round: number;
}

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
  private readonly store: OrchestrationStore;
  private readonly gateway: T3Gateway;
  private readonly executor: EffectExecutor;
  private readonly activeReviews = new Map<string, ActiveReview>();

  constructor(store: OrchestrationStore, gateway: T3Gateway, executor: EffectExecutor) {
    this.store = store;
    this.gateway = gateway;
    this.executor = executor;
  }

  ownsReview(environmentId: EnvironmentId, threadId: ThreadId): boolean {
    return this.activeReviews.has(scopedThreadIdentityKey(environmentId, threadId));
  }

  isReviewing(environmentId: EnvironmentId, threadId: ThreadId): boolean {
    return (
      this.ownsReview(environmentId, threadId) ||
      [...this.activeReviews.values()].some(
        (review) => review.workEnvironmentId === environmentId && review.workThreadId === threadId,
      )
    );
  }

  async onThreadSettled(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly threadTitle?: string;
    readonly projectId: ProjectId | null;
    readonly status: "completed" | "failed" | "cancelled";
  }): Promise<ReviewLoopResult> {
    if (input.status !== "completed") {
      this.activeReviews.delete(scopedThreadIdentityKey(input.environmentId, input.threadId));
      return { state: "skipped", round: 0 };
    }

    const reviewKey = scopedThreadIdentityKey(input.environmentId, input.threadId);
    const pendingReview = this.activeReviews.get(reviewKey);
    if (pendingReview) {
      this.activeReviews.delete(reviewKey);
      if (this.store.getSpace(pendingReview.spaceId)?.status !== "active") {
        return { state: "skipped", round: pendingReview.round };
      }
      return this.handleReviewCompleted(pendingReview, input.environmentId, input.threadId);
    }

    const managed = this.store.getManagedThread(input.environmentId, input.threadId);
    if (!managed || !managed.managed || managed.purpose !== "work" || !managed.spaceId) {
      return { state: "skipped", round: 0 };
    }

    const policy = this.store.getPolicy(managed.spaceId);
    if (
      !policy ||
      !policy.reviewEnabled ||
      !input.projectId ||
      this.store.getSpace(managed.spaceId)?.status !== "active"
    ) {
      return { state: "skipped", round: managed.reviewRound };
    }

    const workTitle = workerThreadTitle(input.threadTitle, input.threadId);
    const nextRound = managed.reviewRound + 1;
    if (nextRound > policy.reviewMaxRounds) {
      const action = await this.openHumanReviewAction(
        managed.spaceId,
        input.environmentId,
        input.threadId,
        workTitle,
        managed.reviewRound,
        "Reached maximum automated review rounds.",
      );
      return { state: "ready_for_human", action, round: managed.reviewRound };
    }

    const diff = await this.gateway.readThreadDiff(input.environmentId, input.threadId);
    if (diff.files.length === 0 && diff.additions === 0 && diff.deletions === 0) {
      return { state: "skipped", round: managed.reviewRound };
    }
    // Both the diff read and the launch can outlive a worker reassignment.
    // Never restore another Space's launch authority from a stale record.
    const currentWorker = () => {
      const current = this.store.getManagedThread(input.environmentId, input.threadId);
      return current?.managed &&
        current.spaceId === managed.spaceId &&
        current.purpose === "work" &&
        current.reviewRound === managed.reviewRound
        ? current
        : null;
    };
    if (!currentWorker()) return { state: "skipped", round: managed.reviewRound };

    const subject = workTitle ?? workerThreadTitle(diff.fromBranch, input.threadId);
    const target = subject ? ` for “${shortWorkerName(subject)}”` : "";
    const launchRes = await this.executor.proposeAutomatedEffect({
      actor: "system:review_loop",
      spaceId: managed.spaceId,
      wakeId: null,
      payload: {
        kind: "launch_thread",
        environmentId: input.environmentId,
        projectId: input.projectId,
        purpose: "review",
        title: `Review round ${nextRound}${target}`,
        prompt: [
          `Review the changes produced by thread ${input.threadId} (round ${nextRound}/${policy.reviewMaxRounds}).`,
          `Inspect the diff for bugs, security issues, missing tests, or contract drift.`,
          `If the diff is clean and ready to land, start your final reply with "REVIEW_CLEAN".`,
          `Otherwise list concrete, actionable findings starting with "REVIEW_FINDINGS:".`,
          `Changed files: ${diff.files.map((f) => `${f.path} (+${f.additions}/-${f.deletions})`).join(", ")}.`,
        ].join("\n"),
        runtimeMode: "approval-required",
      },
      askTitle: `Start review round ${nextRound}${target}?`,
      summary: `Automated review round ${nextRound} of ${policy.reviewMaxRounds}.`,
    });

    if (launchRes.outcome === "executed" && launchRes.threadId) {
      const current = currentWorker();
      if (!current) return { state: "skipped", round: managed.reviewRound };
      this.store.upsertManagedThread("system:review_loop", {
        ...current,
        reviewRound: nextRound,
      });
      this.activeReviews.set(scopedThreadIdentityKey(input.environmentId, launchRes.threadId), {
        spaceId: managed.spaceId,
        workEnvironmentId: input.environmentId,
        workThreadId: input.threadId,
        workTitle,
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
    meta: ActiveReview,
    reviewEnvironmentId: EnvironmentId,
    reviewThreadId: ThreadId,
  ): Promise<ReviewLoopResult> {
    const policy = this.store.getPolicy(meta.spaceId);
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
        spaceId: meta.spaceId,
        wakeId: null,
        payload: {
          kind: "send_message",
          environmentId: meta.workEnvironmentId,
          threadId: meta.workThreadId,
          message: `Automated review round ${meta.round} found issues to fix:\n\n${reply}\n\nPlease address these findings and verify tests pass.`,
        },
        askTitle: `Send review round ${meta.round} findings to worker?`,
        handledTitle: `Sent round ${meta.round} review findings to the worker`,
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
      meta.spaceId,
      meta.workEnvironmentId,
      meta.workThreadId,
      meta.workTitle,
      meta.round,
      summary,
    );
    return { state: "ready_for_human", action, round: meta.round };
  }

  private async openHumanReviewAction(
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
    workTitle: string | null,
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

    const branchLabel = workerThreadTitle(diff.fromBranch, threadId);
    if (this.store.resolveThreadSpace(environmentId, threadId) !== spaceId) {
      throw new Error("The worker moved while its review was loading.");
    }
    const links = this.store.listOwnedWorkLinks(environmentId, threadId);
    return this.store.upsertAction("system:review_loop", {
      spaceId,
      checkId: links.length === 1 ? links[0]!.checkId : null,
      environmentId,
      threadId,
      source: "engine",
      sourceRef: `review:${threadId}:r${roundCount}`,
      dedupeKey: `review:${scopedThreadIdentityKey(environmentId, threadId)}:r${roundCount}`,
      kind: "review",
      rank: 20,
      ask: branchLabel ? `Review changes from ${branchLabel}` : reviewWorkerTitle(workTitle),
      summary,
      options: [
        { id: "approve_review", label: "Looks good, mark reviewed", recommended: true },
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
