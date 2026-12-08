import type { GoalCheck, GoalCheckId, VerifierConfig } from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { canonicalJson, nowIso, sha256Hex, type EchoStore } from "../persistence/EchoStore.ts";

export interface VerificationResult {
  readonly checkId: GoalCheckId;
  readonly verified: boolean;
  readonly proofText: string;
  readonly skippedReason?: string;
}

export function computeCommandApprovalDigest(config: VerifierConfig): string | null {
  if (config.kind !== "command") return null;
  return sha256Hex(
    canonicalJson({
      environmentId: config.environmentId,
      projectId: config.projectId,
      command: config.command,
    }),
  );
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
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
  private readonly onCheckChanged: ((check: GoalCheck) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    store: EchoStore,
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
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async verifyAllActive(): Promise<ReadonlyArray<VerificationResult>> {
    const checks = this.store.listActiveVerifiableChecks();
    const results: Array<VerificationResult> = [];
    for (const check of checks) {
      try {
        results.push(await this.verifyCheck(check.id));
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

  async verifyChecksForGoal(goalId: GoalCheck["goalId"]): Promise<ReadonlyArray<VerificationResult>> {
    const checks = this.store
      .listChecksForGoal(goalId)
      .filter((c) => c.status === "active" && c.verifierConfig.kind !== "none");
    const results: Array<VerificationResult> = [];
    for (const check of checks) {
      try {
        results.push(await this.verifyCheck(check.id));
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

  async verifyCheck(checkId: GoalCheckId): Promise<VerificationResult> {
    const check = this.store.getCheck(checkId);
    if (!check) {
      throw new Error(`GoalCheck not found: ${checkId}`);
    }
    if (check.status !== "active" || check.verifierConfig.kind === "none") {
      return {
        checkId,
        verified: check.met,
        proofText: check.proofText ?? "No automated verifier configured.",
        skippedReason: "not_verifiable",
      };
    }

    const evaluation = await this.evaluateConfig(check);
    if (evaluation.skippedReason) {
      return {
        checkId,
        verified: false,
        proofText: evaluation.proofText,
        skippedReason: evaluation.skippedReason,
      };
    }

    const now = nowIso();
    const prevMet = check.met;

    if (evaluation.verified) {
      if (check.heldOpen) {
        // Invariant I3: heldOpen blocks automatic marking as met.
        this.store.updateCheck("system:check_verifier", "verifier", check.id, {
          lastVerifiedAt: now,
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
          lastVerifiedAt: now,
        });
        if (!check.met && goal) {
          this.store.upsertAction("system:check_verifier", {
            echoProjectId: goal.echoProjectId,
            checkId: check.id,
            environmentId:
              "environmentId" in check.verifierConfig ? check.verifierConfig.environmentId : null,
            threadId: null,
            source: "engine",
            sourceRef: `verifier:${check.id}`,
            dedupeKey: `verifier_ready:${check.id}`,
            kind: "input",
            rank: 25,
            ask: `Check looks satisfied — mark "${check.text}" as met?`,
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
      const updated = this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        met: true,
        proofKind: "verifier",
        proofText: evaluation.proofText,
        proofBy: `verifier:${check.verifierKind}`,
        proofAt: now,
        lastVerifiedAt: now,
      });
      if (!prevMet) this.onCheckChanged?.(updated);
      return { checkId, verified: true, proofText: evaluation.proofText };
    }

    // Verifier returned false: if previously met via verifier, reopen check (and all_checks Goal)!
    if (check.met && check.proofKind === "verifier") {
      const updated = this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        met: false,
        proofKind: null,
        proofText: `Reopened: ${evaluation.proofText}`,
        proofBy: null,
        proofAt: null,
        lastVerifiedAt: now,
      });
      this.onCheckChanged?.(updated);
    } else {
      this.store.updateCheck("system:check_verifier", "verifier", check.id, {
        lastVerifiedAt: now,
      });
    }

    return { checkId, verified: false, proofText: evaluation.proofText };
  }

  private async evaluateConfig(check: GoalCheck): Promise<{
    readonly verified: boolean;
    readonly proofText: string;
    readonly skippedReason?: string;
  }> {
    const cfg = check.verifierConfig;
    switch (cfg.kind) {
      case "none":
        return { verified: false, proofText: "No verifier.", skippedReason: "none" };

      case "pr_merged": {
        const pr = await this.gateway.readPullRequest(
          cfg.environmentId,
          cfg.projectId,
          cfg.pullRequestNumber,
        );
        if (!pr) {
          return { verified: false, proofText: `PR #${cfg.pullRequestNumber} not found.` };
        }
        if (pr.state === "merged") {
          return {
            verified: true,
            proofText: `PR #${pr.number} (${pr.repository}) merged at ${pr.headSha.slice(0, 7)}.`,
          };
        }
        return {
          verified: false,
          proofText: `PR #${pr.number} is currently "${pr.state}" (not merged).`,
        };
      }

      case "ci_green": {
        if (cfg.pullRequestNumber === undefined) {
          return {
            verified: false,
            proofText: cfg.branch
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
        if (pr.allChecksGreen) {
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
        const res = await this.gateway.runApprovedCommand(
          cfg.environmentId,
          cfg.projectId,
          cfg.command,
          cfg.timeoutMs,
        );
        const snippet = (res.stdout || res.stderr).trim().slice(0, 240);
        if (res.exitCode === 0) {
          return {
            verified: true,
            proofText: `Command exited 0: ${cfg.command}${snippet ? ` — ${snippet}` : ""}`,
          };
        }
        return {
          verified: false,
          proofText: `Command exited ${res.exitCode}: ${cfg.command}${snippet ? ` — ${snippet}` : ""}`,
        };
      }
    }
  }
}
