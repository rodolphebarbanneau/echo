// oxlint-disable effecttsgo/global-timers -- Background proof checks use a cancellable interval tied to verifier lifetime.
import { nowIso } from "../time.ts";
import {
  verifierReadyCopy,
  type CommandVerificationResult,
  type EnvironmentId,
  type GoalCheck,
  type GoalCheckId,
  type ThreadId,
  type VerifierConfig,
} from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import { type OrchestrationStore } from "../persistence/OrchestrationStore.ts";

export interface VerificationResult {
  readonly checkId: GoalCheckId;
  readonly verified: boolean;
  /** Set only on the proof callback when this evaluation first satisfies the check. */
  readonly newlyMet?: boolean;
  readonly proofText: string;
  /**
   * `error`: the fact could not be read. `inconclusive`: an approved command never
   * produced an exit code. Neither is evidence, so neither changes the check.
   */
  readonly skippedReason?: string;
  readonly lastCommandResult?: CommandVerificationResult;
}

type Evaluation = Omit<VerificationResult, "checkId">;

/** An outage, timeout or malformed answer. The previous verdict stands. */
function indeterminate(evaluation: Evaluation): boolean {
  return evaluation.skippedReason === "error" || evaluation.skippedReason === "inconclusive";
}

function failure(err: unknown): string {
  return redactCredentials(err instanceof Error ? err.message : String(err)).slice(0, 500);
}

export function computeCommandApprovalDigest(config: VerifierConfig): string | null {
  if (config.kind !== "command") return null;
  return sha256Hex(canonicalJson(config));
}

/**
 * Deterministic GoalCheck verification engine.
 * Only `CheckVerifier` or an explicit user session can flip `check.met`.
 * Never auto-marks a `heldOpen` check met.
 * For `decider = "human"` with a verifier, opens an `input` Action when the verifier turns true
 * without flipping `met = true`.
 * If a previously met check's verifier later turns false, sets `met = false` and reopens any
 * achieved `all_checks` Goal automatically.
 * A verifier which cannot reach its source proves nothing. The proof, the Goal and any pending
 * confirmation stay as they were, and the outage is recorded once in the activity log.
 */
export class CheckVerifier {
  private readonly store: OrchestrationStore;
  private readonly gateway: T3Gateway;
  private readonly onCheckChanged: ((check: GoalCheck) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  /** Stops approved commands with the verifier instead of at their own timeout. */
  private lifetime = new AbortController();
  /** Last outage recorded per check. A flapping source is logged on change only. */
  private readonly outages = new Map<GoalCheckId, string>();
  private readonly pending = new Map<
    GoalCheckId,
    {
      readonly snapshot: string;
      readonly result: Promise<VerificationResult>;
      readonly attempt: symbol;
    }
  >();

  constructor(
    store: OrchestrationStore,
    gateway: T3Gateway,
    options?: { readonly onCheckChanged?: (check: GoalCheck) => void },
  ) {
    this.store = store;
    this.gateway = gateway;
    this.onCheckChanged = options?.onCheckChanged;
  }

  start(intervalMs = 5 * 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.verifyAllActive();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.generation++;
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.outages.clear();
    this.pending.clear();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async verifyAllActive(): Promise<ReadonlyArray<VerificationResult>> {
    if (this.store.automationPause) return [];
    return this.verifyChecks(this.store.goals.listActiveVerifiableChecks());
  }

  async verifyChecksForThread(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
    signal?: AbortSignal,
  ) {
    const revision = this.store.getThreadAssignment(environmentId, threadId)?.revision;
    const links = this.store.goals.listOwnedWorkLinks(environmentId, threadId, true);
    if (!revision || links.length === 0) return [];
    const checkLinks = new Map(links.map((link) => [link.checkId, link.id]));
    const checks: Array<GoalCheck> = [];
    for (const checkId of checkLinks.keys()) {
      const check = this.store.goals.getCheck(checkId);
      if (
        check &&
        check.status === "active" &&
        check.verifierKind !== "none" &&
        this.hasActiveSpace(check)
      ) {
        checks.push(check);
      }
    }
    return this.verifyChecks(
      checks,
      (check) =>
        (!current || current(check)) &&
        this.store.getThreadAssignment(environmentId, threadId)?.revision === revision &&
        this.store.goals
          .listOwnedWorkLinks(environmentId, threadId, true)
          .some((link) => link.checkId === check.id && checkLinks.get(check.id) === link.id),
      saveProof,
      signal,
    );
  }

  async verifyChecksForGoal(
    goalId: GoalCheck["goalId"],
  ): Promise<ReadonlyArray<VerificationResult>> {
    return this.verifyChecks(this.store.goals.listChecksForGoal(goalId));
  }

  private async verifyChecks(
    checks: ReadonlyArray<GoalCheck>,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
    signal?: AbortSignal,
  ) {
    const generation = this.generation;
    const results: Array<VerificationResult> = [];
    for (const check of checks) {
      if (check.status !== "active" || check.verifierConfig.kind === "none") continue;
      try {
        // An existing check may be mid-flight. A scoped verification cannot adopt
        // evidence collected before the worker settled.
        if (!this.store.automationPause && current && this.pending.has(check.id))
          await this.pending.get(check.id)!.result;
        if (generation !== this.generation) break;
        results.push(await this.verifyCheck(check.id, current, saveProof, signal));
      } catch (err) {
        results.push({
          checkId: check.id,
          verified: false,
          proofText: `Verification failed: ${failure(err)}`,
          skippedReason: "error",
        });
      }
    }
    return results;
  }

  /** Removal and Undo can round-trip to an identical snapshot while a probe is in flight. */
  invalidatePending(checkId: GoalCheckId) {
    this.pending.delete(checkId);
    this.outages.delete(checkId);
  }

  async verifyCheck(
    checkId: GoalCheckId,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
    signal?: AbortSignal,
  ): Promise<VerificationResult> {
    const check = this.store.goals.getCheck(checkId);
    if (!check) {
      throw new Error(`GoalCheck not found: ${checkId}`);
    }
    if (
      check.status !== "active" ||
      check.verifierConfig.kind === "none" ||
      !this.hasActiveSpace(check)
    ) {
      return {
        checkId,
        verified: check.met,
        proofText: check.proofText ?? "No automated verifier configured.",
        skippedReason: "not_verifiable",
      };
    }

    const snapshot = canonicalJson(check);
    const pending = this.pending.get(checkId);
    if (current && !current(check))
      return {
        checkId,
        verified: false,
        proofText: "Worker or check changed.",
        skippedReason: "stale",
      };
    if (this.store.automationPause) {
      return {
        checkId,
        verified: false,
        proofText: "Automation is paused.",
        skippedReason: "paused",
      };
    }
    if (pending?.snapshot === snapshot) {
      if (!current) return pending.result;
      return {
        checkId,
        verified: false,
        proofText: "A verification is in progress.",
        skippedReason: "busy",
      };
    }
    const attempt = Symbol();
    const result = this.verifySnapshot(check, snapshot, attempt, current, saveProof, signal);
    this.pending.set(checkId, { snapshot, result, attempt });
    try {
      return await result;
    } finally {
      if (this.pending.get(checkId)?.result === result) this.pending.delete(checkId);
    }
  }

  private hasActiveSpace(check: GoalCheck): boolean {
    const goal = this.store.goals.getGoal(check.goalId);
    return (
      !!goal && goal.status !== "paused" && this.store.getSpace(goal.spaceId)?.status === "active"
    );
  }

  private async verifySnapshot(
    check: GoalCheck,
    snapshot: string,
    attempt: symbol,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
    signal?: AbortSignal,
  ): Promise<VerificationResult> {
    const generation = this.generation;
    const checkId = check.id;
    const lifetime = this.lifetime.signal;
    const evaluation: Evaluation = await this.evaluateConfig(
      check,
      signal ? AbortSignal.any([lifetime, signal]) : lifetime,
    ).catch((err: unknown) => ({
      verified: false,
      proofText: `Verification failed: ${failure(err)}`,
      skippedReason: "error",
    }));
    // Checks can be edited, held, manually attested or deleted during the worker round trip.
    if (
      this.generation !== generation ||
      this.pending.get(checkId)?.attempt !== attempt ||
      !this.store.database.db.isOpen ||
      (current && !current(check)) ||
      canonicalJson(this.store.goals.getCheck(checkId)) !== snapshot ||
      !this.hasActiveSpace(check)
    ) {
      return {
        checkId,
        verified: false,
        proofText: "Check changed during verification.",
        skippedReason: "stale",
      };
    }
    if (indeterminate(evaluation)) return this.recordOutage(check, evaluation);
    if (evaluation.skippedReason) {
      return {
        checkId,
        verified: false,
        proofText: evaluation.proofText,
        skippedReason: evaluation.skippedReason,
      };
    }
    this.outages.delete(checkId);

    // Saving a final passing check can auto-achieve the Goal. A restart
    // would then skip the Goal, leaving the originating worker without proof.
    const result = this.store.atomic(() => {
      const applied = this.applyEvaluation(check, evaluation);
      if (saveProof) {
        const newlyMet =
          !check.met && check.decider === "echo" && !check.heldOpen && applied.verified;
        saveProof(newlyMet ? { ...applied, newlyMet } : applied);
      }
      return applied;
    });
    const updated = this.store.goals.getCheck(check.id);
    if (updated && updated.met !== check.met) this.onCheckChanged?.(updated);
    return result;
  }

  /**
   * Nothing was learned about the fact. Leave `met`, the proof, the Goal and any pending
   * confirmation untouched, so no listener fires and no Orchestrator wakes.
   */
  private recordOutage(check: GoalCheck, evaluation: Evaluation): VerificationResult {
    const reason = redactCredentials(evaluation.proofText).slice(0, 500);
    const run = evaluation.lastCommandResult;
    this.store.atomic(() => {
      // The run itself is still worth showing next to the standing verdict.
      if (run) {
        this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
          lastVerifiedAt: nowIso(),
          lastCommandResult: run,
          verificationOutcome: "inconclusive",
        });
      }
      if (this.outages.get(check.id) === reason) return;
      this.store.commit(
        "system:check_verifier",
        "check.verification_unavailable",
        "check",
        check.id,
        { verifierKind: check.verifierKind, met: check.met, reason },
        () => undefined,
      );
    });
    this.outages.set(check.id, reason);
    return {
      checkId: check.id,
      verified: false,
      proofText: evaluation.proofText,
      skippedReason: evaluation.skippedReason ?? "error",
      ...(run ? { lastCommandResult: run } : {}),
    };
  }

  private applyEvaluation(check: GoalCheck, evaluation: Evaluation): VerificationResult {
    const checkId = check.id;
    const now = nowIso();
    const run = {
      lastVerifiedAt: now,
      lastCommandResult: evaluation.lastCommandResult ?? null,
      verificationOutcome: evaluation.verified ? "passed" : "failed",
    } as const;

    if (evaluation.verified) {
      if (check.heldOpen) {
        // heldOpen blocks automatic marking as met.
        this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
          ...run,
        });
        return {
          checkId,
          verified: true,
          proofText: evaluation.proofText,
          skippedReason: "held_open",
        };
      }

      if (check.decider === "human") {
        // A passing verifier can request a human decision but cannot make it.
        const goal = this.store.goals.getGoal(check.goalId);
        this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
          ...run,
        });
        if (!check.met && goal) {
          const locale = resolveServerActionLocale(this.store, {
            spaceId: goal.spaceId,
            primaryTexts: [check.text, check.expectedProof],
            secondaryTexts: [goal.title],
          });
          const copy = verifierReadyCopy(
            check.text,
            check.verifierKind,
            evaluation.proofText,
            locale,
          );
          this.store.actions.upsertAction("system:check_verifier", {
            spaceId: goal.spaceId,
            checkId: check.id,
            environmentId:
              "environmentId" in check.verifierConfig ? check.verifierConfig.environmentId : null,
            threadId: null,
            source: "engine",
            sourceRef: `verifier:${check.id}`,
            dedupeKey: `verifier_ready:${check.id}`,
            kind: "input",
            rank: 25,
            ask: copy.ask,
            summary: copy.summary,
            options: copy.options,
            steps: [],
            recommendation: {
              optionId: "mark_met",
              rationale: evaluation.proofText,
            },
            evidence: [
              {
                kind: "note",
                tone: "info",
                title: copy.evidenceTitle,
                body: evaluation.proofText,
                provenance: { source: "t3_ci", readAt: now },
              },
            ],
            effect: null,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolution: null,
            undo: null,
            resolvedAt: null,
          });
        }
        return { checkId, verified: true, proofText: evaluation.proofText };
      }

      // decider === "echo" and not heldOpen -> mark met with verifier proof
      this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
        met: true,
        proofKind: "verifier",
        proofText: evaluation.proofText,
        proofBy: `verifier:${check.verifierKind}`,
        proofAt: now,
        ...run,
      });
      return { checkId, verified: true, proofText: evaluation.proofText };
    }

    // A definitive negative: if previously met via verifier, reopen check (and all_checks Goal)!
    if (check.met && check.proofKind === "verifier") {
      this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
        met: false,
        proofKind: null,
        proofText: `Reopened: ${evaluation.proofText}`,
        proofBy: null,
        proofAt: null,
        ...run,
      });
    } else {
      this.store.goals.updateCheck("system:check_verifier", "verifier", check.id, {
        ...(!check.met ? { met: false } : {}),
        ...run,
      });
    }

    return { checkId, ...evaluation };
  }

  /** Rejections and `error`/`inconclusive` results mean "unknown", never "false". */
  private async evaluateConfig(check: GoalCheck, signal: AbortSignal): Promise<Evaluation> {
    const cfg = check.verifierConfig;
    switch (cfg.kind) {
      case "none":
        return { verified: false, proofText: "No verifier.", skippedReason: "none" };

      case "pr_merged":
      case "ci_green": {
        if (cfg.pullRequestNumber === undefined) {
          return {
            verified: false,
            proofText:
              cfg.kind === "ci_green" && cfg.branch
                ? `CI check on branch "${cfg.branch}" awaits an associated pull request number to verify CI status.`
                : "CI verifier requires a pullRequestNumber (or branch with an open PR).",
          };
        }
        const pr = await this.gateway.readPullRequest(
          cfg.environmentId,
          cfg.projectId,
          cfg.pullRequestNumber,
        );
        // The gateway rejects when the host is unreachable. `null` is its confirmed absence.
        if (!pr) {
          return { verified: false, proofText: `PR #${cfg.pullRequestNumber} not found.` };
        }
        if (
          pr.number !== cfg.pullRequestNumber ||
          !pr.headSha.trim() ||
          (cfg.repository && pr.repository !== cfg.repository)
        ) {
          return {
            verified: false,
            proofText: "The pull request or its revision could not be verified.",
            skippedReason: "error",
          };
        }
        if (cfg.kind === "pr_merged") {
          return pr.state === "merged"
            ? {
                verified: true,
                proofText: `PR #${pr.number} (${pr.repository}) merged at ${pr.headSha.slice(0, 7)}.`,
              }
            : {
                verified: false,
                proofText: `PR #${pr.number} is currently "${pr.state}" (not merged).`,
              };
        }
        if (
          pr.allChecksGreen &&
          pr.checks.length > 0 &&
          pr.checks.every((c) => c.status === "ok")
        ) {
          return {
            verified: true,
            proofText: `All ${pr.checks.length} CI check(s) green on PR #${pr.number} (${pr.headSha.slice(0, 7)}).`,
          };
        }
        const failing = pr.checks
          .filter((c) => c.status !== "ok")
          .map((c) => `${c.name}=${c.status}`)
          .join(", ");
        return {
          verified: false,
          proofText: `CI not green on PR #${pr.number}: ${failing || "no checks yet"}.`,
        };
      }

      case "file_exists": {
        const exists = await this.gateway.checkFileExists(
          cfg.environmentId,
          cfg.projectId,
          cfg.relativePath,
        );
        return exists
          ? { verified: true, proofText: `File exists: ${cfg.relativePath}` }
          : { verified: false, proofText: `File not found: ${cfg.relativePath}` };
      }

      case "command": {
        const expectedDigest = computeCommandApprovalDigest(cfg);
        if (!check.verifierApprovalDigest || check.verifierApprovalDigest !== expectedDigest) {
          return {
            verified: false,
            proofText: "Command verifier awaits explicit user approval (terminal.operate).",
            skippedReason: "command_unapproved",
          };
        }
        const result = await this.gateway.runApprovedCommand(cfg, signal).catch((err: unknown) => ({
          exitCode: null,
          stderr: "",
          stdout: "",
          cwd: null,
          durationMs: 0,
          error: err instanceof Error ? failure(err) : "Command could not start.",
        }));
        // Only an exit code is a verdict. A command that could not start, timed out
        // or was stopped says nothing about the work it was meant to check.
        const conclusive = result.exitCode !== null && result.error === null;
        return {
          verified: conclusive && result.exitCode === 0,
          proofText: result.error ?? `Command exited ${result.exitCode ?? "without a status"}.`,
          lastCommandResult: result,
          ...(conclusive ? {} : { skippedReason: "inconclusive" }),
        };
      }
    }
  }
}
