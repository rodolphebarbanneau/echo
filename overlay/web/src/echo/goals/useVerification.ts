import {
  ECHO_RPC_METHODS,
  verificationTarget,
  type CheckVerification,
  type Goal,
  type GoalCheck,
  type GoalCheckId,
} from "@echo/contracts";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { toastManager } from "../t3";
import {
  verificationNotice,
  verificationRestriction,
  verificationSummary,
  type VerificationNotice,
} from "./goalFeedback";
import type { GoalMutations } from "./useGoalMutations";

type Report = ReadonlyMap<
  GoalCheckId,
  { readonly target: string; readonly notice: VerificationNotice }
>;
function reviewedTarget(check: GoalCheck) {
  return JSON.stringify([verificationTarget(check), check.lastVerifiedAt]);
}

export function useVerification(goal: Goal, { mutate, runWithPending, isPending }: GoalMutations) {
  const { state, refreshSnapshot } = useEcho();
  const [report, setReport] = useState<Report>(new Map());
  const results = new Map<GoalCheckId, VerificationNotice>();
  for (const [id, entry] of report) {
    const current = state.checks.get(id);
    if (
      current?.goalId === goal.id &&
      current.status === "active" &&
      reviewedTarget(current) === entry.target
    ) {
      results.set(id, entry.notice);
    }
  }
  const restriction = verificationRestriction(
    goal,
    !!state.automationPause,
    state.spaces.get(goal.spaceId)?.status === "active",
  );
  const pending = isPending("checks:verifyAll");

  const verify = async (checks: readonly GoalCheck[]) => {
    if (!checks.length || restriction) return;
    await runWithPending("checks:verifyAll", async () => {
      const completed = new Map<GoalCheckId, VerificationNotice>();
      // Only replace the notices for the checks being retried.
      const display = new Map(report);
      for (const check of checks) display.delete(check.id);
      setReport(new Map(display));
      const record = (check: GoalCheck, notice: VerificationNotice) => {
        completed.set(check.id, notice);
        display.set(check.id, { target: reviewedTarget(check), notice });
      };
      for (const [index, check] of checks.entries()) {
        try {
          const result = await mutate<GoalCheck & { verification?: CheckVerification }>(
            ECHO_RPC_METHODS.checksVerifyNow,
            {
              checkId: check.id,
              expectedTarget: verificationTarget(check),
            },
          );
          record(result, verificationNotice(result));
          setReport(new Map(display));
        } catch (error) {
          record(check, {
            outcome: "unconfirmed",
            text:
              "Couldn’t confirm verification. " +
              (error instanceof Error ? error.message : String(error)),
          });
          for (const later of checks.slice(index + 1)) {
            record(later, {
              outcome: "unattempted",
              text: "Not attempted · An earlier request failed.",
            });
          }
          setReport(new Map(display));
          await refreshSnapshot().catch(() => undefined);
          break;
        }
      }
      const notices = Array.from(completed.values());
      toastManager.add({
        title: "Check results · " + verificationSummary(notices),
        description:
          notices.length === 1 ? notices[0]!.text : "See individual results under Done when.",
        type: notices.some((item) => item.outcome === "unconfirmed") ? "error" : "info",
      });
    });
  };
  return { restriction, verify, pending, results };
}
