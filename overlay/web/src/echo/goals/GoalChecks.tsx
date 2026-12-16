import {
  ECHO_RPC_METHODS,
  type DerivedCheckActivity,
  type Goal,
  type GoalCheck,
} from "@echo/contracts";
import { CheckIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { relativeTime } from "../components/EchoBrand";
import { Button, SettingsSection } from "../t3";
import { formatVerifierSummary, latestVerifiedTimestamp } from "./GoalView.logic";
import type { ReactNode } from "react";
import type { CheckContext } from "./checkContext";
import type { CheckEditor } from "./checkEditor";
import { type CheckNavigation, GoalCheckRow } from "./GoalCheckRow";
import { AddCheckForm } from "./CheckForms";
import { UnlinkThreadReview } from "./UnlinkThreadButton";
import type { useGoalVisit } from "./goalVisits";
import { useVerification } from "./useVerification";
import type { GoalMutations } from "./useGoalMutations";

export function GoalChecks({
  goal,
  visit,
  navigation,
  context,
  editor,
  mutations,
  checks,
  proposedChecks,
  children,
}: {
  readonly goal: Goal;
  readonly visit: ReturnType<typeof useGoalVisit>;
  readonly navigation: CheckNavigation;
  readonly context: CheckContext;
  readonly children: ReactNode;
  readonly editor: CheckEditor;
  readonly mutations: GoalMutations;
  readonly checks: readonly {
    readonly check: GoalCheck;
    readonly activity: DerivedCheckActivity;
  }[];
  readonly proposedChecks: readonly GoalCheck[];
}) {
  const { isPending, mutate, runMutation } = mutations;
  const verification = useVerification(goal, mutations);
  const activeChecks = checks.map(({ check }) => check);
  const latestVerifiedAt = latestVerifiedTimestamp(activeChecks);
  const verifiableChecks = activeChecks.filter((c) => c.verifierKind !== "none");

  return (
    <UnlinkThreadReview key={goal.id}>
      {/* Checks Section ("Done when") */}
      <div className="space-y-3" data-echo-goal-checks="" tabIndex={-1}>
        <SettingsSection
          title="Done when"
          titleAction={
            latestVerifiedAt ? (
              <span className="ml-1.5 text-xs text-muted-foreground/80 tabular-nums">
                Last verified {relativeTime(latestVerifiedAt)}
              </span>
            ) : null
          }
          headerAction={
            verifiableChecks.length > 0 ? (
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={verification.pending || !!verification.restriction}
                aria-description={verification.restriction ?? undefined}
                onClick={() => void verification.verify(verifiableChecks)}
              >
                <RefreshCwIcon className="size-3.5" />
                <span>Verify all</span>
              </Button>
            ) : null
          }
        >
          {verification.restriction && verifiableChecks.length > 0 && (
            <p className="px-4 py-2 text-xs text-foreground">{verification.restriction}</p>
          )}
          {activeChecks.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              No checks yet. Add the first condition that must be true below.
            </div>
          ) : (
            checks.map(({ check, activity }) => (
              <GoalCheckRow
                key={check.id}
                navigation={navigation}
                expanded={visit.expanded.has(check.id)}
                onExpandedChange={(open) => visit.expand(check.id, open)}
                verify={() => void verification.verify([check])}
                verificationUnavailable={verification.restriction}
                verificationNotice={verification.results.get(check.id)?.text}
                check={check}
                activity={activity}
                context={context}
                editor={editor}
                mutations={mutations}
              />
            ))
          )}

          <AddCheckForm isPending={isPending} editor={editor} />
        </SettingsSection>

        {/* Proposed Checks Banner */}
        {proposedChecks.length > 0 ? (
          <SettingsSection
            title={`Proposed checks (${proposedChecks.length})`}
            icon={<SparklesIcon className="size-4 text-info" />}
            aria-label="Proposed checks"
          >
            {proposedChecks.map((check) => {
              const summary = formatVerifierSummary(check.verifierConfig);
              const proposalPending = isPending(`proposal:${check.id}`);
              return (
                <div
                  key={check.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-[1_1_12rem] space-y-0.5">
                    <p className="text-sm font-medium text-foreground">{check.text}</p>
                    <p className="text-xs text-muted-foreground">
                      {check.decider === "human" ? "Only I can say" : "Echo verifies"}
                      {summary ? ` · ${summary}` : ""}
                      {check.expectedProof ? ` · Expected evidence ·  ${check.expectedProof}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      disabled={proposalPending}
                      onClick={() =>
                        void runMutation(`proposal:${check.id}`, "Proposed check accepted", () =>
                          mutate(ECHO_RPC_METHODS.checksAcceptProposal, {
                            checkId: check.id,
                          }),
                        )
                      }
                    >
                      <CheckIcon className="size-3.5" />
                      <span>Accept</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={proposalPending}
                      onClick={() =>
                        void runMutation(`proposal:${check.id}`, "Proposal dismissed", () =>
                          mutate(ECHO_RPC_METHODS.checksDismissProposal, {
                            checkId: check.id,
                          }),
                        )
                      }
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              );
            })}
          </SettingsSection>
        ) : null}

        {children}
      </div>
    </UnlinkThreadReview>
  );
}
