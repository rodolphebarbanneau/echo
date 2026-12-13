// oxlint-disable effecttsgo/global-timers -- Background proof checks use a cancellable interval tied to verifier lifetime.
import { nowIso } from "../time.ts";
import type {
  CommandVerificationResult,
  EnvironmentId,
  GoalCheck,
  GoalCheckId,
  ThreadId,
  VerifierConfig,
} from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import {
  canonicalJson,
  sha256Hex,
  type OrchestrationStore,
} from "../persistence/OrchestrationStore.ts";

export interface VerificationResult {
  readonly checkId: GoalCheckId;
  readonly verified: boolean;
  readonly proofText: string;
  readonly skippedReason?: string;
  readonly lastCommandResult?: CommandVerificationResult;
}

export function computeCommandApprovalDigest(config: VerifierConfig): string | null {
  if (config.kind !== "command") return null;
  return sha256Hex(canonicalJson(config));
}

/**
 * Deterministic GoalCheck verification engine (Spec 5.2, I1, I2, I3).
 * Only `CheckVerifier` or an explicit user session can flip `check.met` (I1).
 * Never auto-marks a `heldOpen` check met (I3).
 * For `decider = "human"` with a verifier, opens an `input` Action when the verifier turns true
 * without flipping `met = true`.
 * If a previously met check's verifier later turns false, sets `met = false` and reopens any
 * achieved `all_checks` Goal automatically.
 */
export class CheckVerifier {
  private readonly store: OrchestrationStore;
  private readonly gateway: T3Gateway;
  private readonly onCheckChanged: ((check: GoalCheck) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private readonly pending = new Map<
    GoalCheckId,
    {
      readonly snapshot: string;
      readonly result: Promise<VerificationResult>;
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
    this.pending.clear();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async verifyAllActive(): Promise<ReadonlyArray<VerificationResult>> {
    return this.verifyChecks(this.store.listActiveVerifiableChecks());
  }

  async verifyChecksForThread(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
  ) {
    const revision = this.store.getThreadAssignment(environmentId, threadId)?.revision;
    const links = this.store.listOwnedWorkLinks(environmentId, threadId, true);
    if (!revision || links.length === 0) return [];
    const checkLinks = new Map(links.map((link) => [link.checkId, link.id]));
    return this.verifyChecks(
      this.store.listActiveVerifiableChecks().filter((c) => checkLinks.has(c.id)),
      (check) =>
        (!current || current(check)) &&
        this.store.getThreadAssignment(environmentId, threadId)?.revision === revision &&
        this.store
          .listOwnedWorkLinks(environmentId, threadId, true)
          .some((link) => link.checkId === check.id && checkLinks.get(check.id) === link.id),
      saveProof,
    );
  }

  async verifyChecksForGoal(
    goalId: GoalCheck["goalId"],
  ): Promise<ReadonlyArray<VerificationResult>> {
    return this.verifyChecks(this.store.listChecksForGoal(goalId));
  }

  private async verifyChecks(
    checks: ReadonlyArray<GoalCheck>,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
  ) {
    const generation = this.generation;
    const results: Array<VerificationResult> = [];
    for (const check of checks) {
      if (check.status !== "active" || check.verifierConfig.kind === "none") continue;
      try {
        // An existing check may be mid-flight. A scoped verification cannot adopt
        // evidence collected before the worker settled.
        if (current && this.pending.has(check.id)) await this.pending.get(check.id)!.result;
        if (generation !== this.generation) break;
        results.push(await this.verifyCheck(check.id, current, saveProof));
      } catch (err) {
        results.push({
          checkId: check.id,
          verified: false,
          proofText: `Verification failed: ${err instanceof Error ? err.message : String(err)}`,
          skippedReason: "error",
        });
      }
    }
    return results;
  }

  async verifyCheck(
    checkId: GoalCheckId,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
  ): Promise<VerificationResult> {
    const check = this.store.getCheck(checkId);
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
    if (pending?.snapshot === snapshot) {
      if (!current) return pending.result;
      return {
        checkId,
        verified: false,
        proofText: "A verification is in progress.",
        skippedReason: "busy",
      };
    }
    const result = this.verifySnapshot(check, snapshot, current, saveProof);
    this.pending.set(checkId, { snapshot, result });
    try {
      return await result;
    } finally {
      if (this.pending.get(checkId)?.result === result) this.pending.delete(checkId);
    }
  }

  private hasActiveSpace(check: GoalCheck): boolean {
    const goal = this.store.getGoal(check.goalId);
    return (
      !!goal && goal.status !== "paused" && this.store.getSpace(goal.spaceId)?.status === "active"
    );
  }

  private async verifySnapshot(
    check: GoalCheck,
    snapshot: string,
    current?: (check: GoalCheck) => boolean,
    saveProof?: (result: VerificationResult) => void,
  ): Promise<VerificationResult> {
    const generation = this.generation;
    const checkId = check.id;
    const evaluation: Omit<VerificationResult, "checkId"> = await this.evaluateConfig(check).catch(
      (err: unknown) => ({
        verified: false,
        proofText: `Verification failed: ${err instanceof Error ? err.message : String(err)}`,
        skippedReason: "error",
      }),
    );
    // Checks can be edited, held, manually attested or deleted during the worker round trip.
    if (
      this.generation !== generation ||
      !this.store.database.db.isOpen ||
      (current && !current(check)) ||
      canonicalJson(this.store.getCheck(checkId)) !== snapshot ||
      !this.hasActiveSpace(check)
    ) {
      return {
        checkId,
        verified: false,
        proofText: "Check changed during verification.",
        skippedReason: "stale",
      };
    }
    if (evaluation.skippedReason && evaluation.skippedReason !== "error") {
      return {
        checkId,
        verified: false,
        proofText: evaluation.proofText,
        skippedReason: evaluation.skippedReason,
      };
    }

    // Saving a final passing check can auto-achieve the Goal. A restart
    // would then skip the Goal, leaving the originating worker without proof.
    const result = this.store.atomic(() => {
      const applied = this.applyEvaluation(check, evaluation);
      saveProof?.(applied);
      return applied;
    });
    const updated = this.store.getCheck(check.id);
    if (updated && updated.met !== check.met) this.onCheckChanged?.(updated);
    return result;
  }

  private applyEvaluation(
    check: GoalCheck,
    evaluation: Omit<VerificationResult, "checkId">,
  ): VerificationResult {
    const checkId = check.id;
    const now = nowIso();
    const run = { lastVerifiedAt: now, lastCommandResult: evaluation.lastCommandResult ?? null };

    if (evaluation.verified) {
      if (check.heldOpen) {
        // Invariant I3: heldOpen blocks automatic marking as met.
        this.store.updateCheck("system:check_verifier", "verifier", check.id, {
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
        // Spec 5.2: verifier turned true on human-decided check -> open input Action, don't flip met.
        const goal = this.store.getGoal(check.goalId);
        this.store.updateCheck("system:check_verifier", "verifier", check.id, {
          ...run,
        });
        if (!check.met && goal) {
          this.store.upsertAction("system:check_verifier", {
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
            ask: `Check looks satisfied. Mark "${check.text}" as met?`,
            summary: `Deterministic verifier (${check.verifierKind}) passed: ${evaluation.proofText}`,
            options: [
              { id: "mark_met", label: "Mark as met", recommended: true },
              { id: "keep_open", label: "Keep open for now" },
            ],
            steps: [],
            recommendation: {
              optionId: "mark_met",
              rationale: evaluation.proofText,
            },
            evidence: [
              {
                kind: "note",
                tone: "info",
                title: `Verifier (${check.verifierKind})`,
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
      this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        met: true,
        proofKind: "verifier",
        proofText: evaluation.proofText,
        proofBy: `verifier:${check.verifierKind}`,
        proofAt: now,
        ...run,
      });
      return { checkId, verified: true, proofText: evaluation.proofText };
    }

    // Verifier returned false: if previously met via verifier, reopen check (and all_checks Goal)!
    if (check.met && check.proofKind === "verifier") {
      this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        met: false,
        proofKind: null,
        proofText: `Reopened: ${evaluation.proofText}`,
        proofBy: null,
        proofAt: null,
        ...run,
      });
    } else {
      this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        ...(!check.met ? { met: false } : {}),
        ...run,
      });
    }

    return { checkId, ...evaluation };
  }

  private async evaluateConfig(check: GoalCheck): Promise<Omit<VerificationResult, "checkId">> {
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
        const result = await this.gateway.runApprovedCommand(cfg).catch((err: unknown) => ({
          exitCode: null,
          stderr: "",
          stdout: "",
          cwd: null,
          durationMs: 0,
          error: err instanceof Error ? err.message : "Command could not start.",
        }));
        return {
          verified: result.exitCode === 0 && result.error === null,
          proofText: result.error ?? `Command exited ${result.exitCode ?? "without a status"}.`,
          lastCommandResult: result,
        };
      }
    }
  }
}
