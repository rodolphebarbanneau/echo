import { useId } from "react";
import { CheckThreadLink } from "./CheckThreadLink";
import { managedThreadKey } from "@echo/client/sync";
import type { useOpenAction } from "../actions/useActionOrigin";
import { selectActionsForCheck } from "@echo/client/state/actions";
import { selectCheckLinks } from "@echo/client/state/goals";
import {
  ECHO_RPC_METHODS,
  verificationTarget,
  type DerivedCheckActivity,
  type GoalCheck,
} from "@echo/contracts";
import type { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  HistoryIcon,
  LockIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { relativeTime } from "../components/EchoBrand";
import { projectKey } from "../sidebar/internalProjects";
import { Button, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, Spinner, cn } from "../t3";
import { CommandApproval, LastCommandRun } from "./CommandCheck";
import { activityLabel, formatVerifierSummary } from "./GoalView.logic";
import { LinkThreadPopover } from "./LinkThreadPopover";
import type { CheckContext } from "./checkContext";
import type { CheckEditor } from "./checkEditor";
import type { GoalMutations } from "./useGoalMutations";

function activityStateTextClass(activity: DerivedCheckActivity): string {
  switch (activity) {
    case "met":
      return "text-muted-foreground";
    case "working":
      return "text-info-foreground";
    case "waiting_you":
      return "text-warning-foreground";
    case "finished_unproven":
      return "text-foreground";
    case "stopped":
      return "text-destructive-foreground";
    case "open":
      return "text-muted-foreground";
  }
}

export interface CheckNavigation {
  readonly navigate: ReturnType<typeof useNavigate>;
  readonly openAction: ReturnType<typeof useOpenAction>;
}

export function GoalCheckRow({
  navigation: { navigate, openAction },
  expanded,
  onExpandedChange,
  verify,
  verificationUnavailable,
  verificationNotice,
  check,
  activity,
  context,
  editor,
  mutations,
}: {
  readonly navigation: CheckNavigation;
  readonly expanded: boolean;
  readonly onExpandedChange: (open: boolean) => void;
  readonly verify: () => void;
  readonly verificationUnavailable: string | null;
  readonly verificationNotice: string | undefined;
  readonly check: GoalCheck;
  readonly activity: DerivedCheckActivity;
  readonly context: CheckContext;
  readonly editor: CheckEditor;
  readonly mutations: GoalMutations;
}) {
  const { goalId } = check;
  const detailsId = useId();
  const { spaceId, state, t3ProjectLookup, envNames } = context;
  const { mutate, isPending, runMutation } = mutations;
  const { handleLinkThread, openEditCheckDialog, openProofNote, handleRemoveCheck } = editor;
  const links = selectCheckLinks(state, check.id);
  const checkActions = selectActionsForCheck(state, check.id);
  const waiting = checkActions.filter((a) => a.status === "open");
  const snoozed = checkActions.filter((a) => a.status === "snoozed");
  const past = checkActions.filter((a) => a.status !== "open" && a.status !== "snoozed");
  const linkedLinks = links.filter((l) => l.status === "linked");
  const suggestedLinks = links.filter((l) => l.status === "suggested");
  const existingKeys = new Set(links.map((l) => managedThreadKey(l.environmentId, l.threadId)));
  const verifierSummary = formatVerifierSummary(check.verifierConfig);
  const needsCmdApproval = check.verifierConfig.kind === "command" && !check.verifierApprovalDigest;
  const showInlineMarkMet = !check.met && (activity === "waiting_you" || check.decider === "human");
  const checkPending = isPending(`check:${check.id}`) || isPending("checks:verifyAll");
  const showActiveStatusLabel = activity !== "open" && activity !== "met";

  return (
    <div
      key={check.id}
      data-goal-check-id={check.id}
      tabIndex={-1}
      className="group/check space-y-2 px-4 py-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div
        data-goal-check-row=""
        className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2"
      >
        <div className="flex min-w-0 flex-[1_1_14rem] items-start gap-2.5">
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
            {activity === "met" ? (
              <CheckCircle2Icon className="size-4 text-success" />
            ) : activity === "working" ? (
              <Spinner size="md" className="text-info" />
            ) : activity === "waiting_you" ? (
              <span
                aria-hidden="true"
                className="inline-flex size-4 items-center justify-center rounded-full border-2 border-warning bg-warning/15"
              >
                <span className="size-1.5 rounded-full bg-warning" />
              </span>
            ) : activity === "stopped" ? (
              <XCircleIcon className="size-4 text-destructive" />
            ) : (
              <CircleIcon className="size-4 text-muted-foreground/60" />
            )}
          </span>

          <div className="min-w-0 flex-1 space-y-0.5">
            <p
              className={cn(
                "text-sm leading-snug font-medium",
                check.met
                  ? "text-muted-foreground line-through decoration-muted-foreground/50"
                  : "text-foreground",
              )}
            >
              {check.text}
            </p>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{check.met ? "Met" : "Unmet"}</span>
              <span>· {check.decider === "human" ? "You decide" : "Echo verifies"}</span>
              {check.heldOpen && (
                <span className="inline-flex items-center gap-1 font-medium text-warning-foreground">
                  <LockIcon className="size-3" />
                  Held open
                </span>
              )}
              {check.proofKind && (
                <span>
                  ·{" "}
                  {check.proofKind === "attestation" ? "Reviewer attestation" : "Verifier evidence"}
                </span>
              )}
              {check.expectedProof && !expanded && <span>· Expected evidence</span>}
            </div>
          </div>
        </div>

        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {showActiveStatusLabel ? (
            <span
              className={cn(
                "text-xs font-medium whitespace-nowrap",
                activityStateTextClass(activity),
              )}
            >
              {activityLabel(activity)}
            </span>
          ) : null}

          {needsCmdApproval && check.verifierConfig.kind === "command" ? (
            <CommandApproval
              config={check.verifierConfig}
              project={t3ProjectLookup.get(
                projectKey(check.verifierConfig.environmentId, check.verifierConfig.projectId),
              )}
              environment={envNames.get(check.verifierConfig.environmentId)}
              disabled={checkPending}
              onApprove={(verifierConfig) =>
                void runMutation(`check:${check.id}`, "Command verifier approved", () =>
                  mutate(ECHO_RPC_METHODS.checksApproveCommand, {
                    checkId: check.id,
                    verifierConfig,
                  }),
                )
              }
            />
          ) : showInlineMarkMet ? (
            <Button
              variant={activity === "waiting_you" ? "default" : "outline"}
              aria-description="Records your decision that this check is met. A note is optional."
              size="xs"
              disabled={checkPending}
              onClick={() =>
                void runMutation(`check:${check.id}`, "Check marked met", () =>
                  mutate(ECHO_RPC_METHODS.checksMarkMet, {
                    checkId: check.id,
                    expectedTarget: verificationTarget(check),
                  }),
                )
              }
            >
              Mark met
            </Button>
          ) : null}

          <LinkThreadPopover
            checkId={check.id}
            existingThreadKeys={existingKeys}
            context={context}
            disabled={isPending(`link:${check.id}`)}
            onLink={handleLinkThread}
          />

          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={`Options for "${check.text}"`}
                  disabled={checkPending}
                />
              }
            >
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" sideOffset={4} className="w-52">
              <MenuItem disabled={checkPending} onClick={() => openEditCheckDialog(check)}>
                <PencilIcon className="size-3.5" />
                <span>Edit check</span>
              </MenuItem>

              {!check.met ? (
                <MenuItem
                  disabled={checkPending}
                  onClick={() => {
                    openProofNote(check);
                  }}
                >
                  <CheckIcon className="size-3.5" />
                  <span>Mark met with note…</span>
                </MenuItem>
              ) : (
                <MenuItem
                  disabled={checkPending}
                  onClick={() =>
                    void runMutation(`check:${check.id}`, "Marked unmet & held open", () =>
                      mutate(ECHO_RPC_METHODS.checksMarkUnmet, {
                        checkId: check.id,
                      }),
                    )
                  }
                >
                  <RotateCcwIcon className="size-3.5" />
                  <span>Not met after all</span>
                </MenuItem>
              )}

              {check.verifierKind !== "none" ? (
                <MenuItem
                  disabled={checkPending || !!verificationUnavailable}
                  aria-description={verificationUnavailable ?? undefined}
                  onClick={verify}
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span className="whitespace-normal">
                    {verificationUnavailable
                      ? "Verify now · " + verificationUnavailable
                      : "Verify now"}
                  </span>
                </MenuItem>
              ) : null}

              {check.heldOpen ? (
                <MenuItem
                  disabled={checkPending}
                  onClick={() =>
                    void runMutation(`check:${check.id}`, "Hold cleared", () =>
                      mutate(ECHO_RPC_METHODS.checksClearHold, {
                        checkId: check.id,
                      }),
                    )
                  }
                >
                  <LockIcon className="size-3.5" />
                  <span>Clear hold</span>
                </MenuItem>
              ) : null}

              <MenuSeparator />
              <MenuItem
                variant="destructive"
                disabled={checkPending}
                onClick={() => void handleRemoveCheck(check)}
              >
                <Trash2Icon className="size-3.5" />
                <span>Remove check</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {verificationNotice && (
        <p role="status" className="pl-6 text-xs text-foreground">
          {verificationNotice}
        </p>
      )}
      <button
        type="button"
        data-check-history-trigger=""
        aria-expanded={expanded}
        aria-controls={detailsId}
        className="ms-6 flex cursor-pointer flex-wrap items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onExpandedChange(!expanded)}
      >
        <ChevronDownIcon className={cn("size-3.5", !expanded && "-rotate-90")} />
        Details
        {linkedLinks.length > 0 && (
          <span>
            · {linkedLinks.length} {linkedLinks.length === 1 ? "thread" : "threads"}
          </span>
        )}
        {suggestedLinks.length > 0 && (
          <span className="font-medium text-info-foreground">
            · {suggestedLinks.length} suggested
          </span>
        )}
        {waiting.length > 0 && (
          <span className="font-medium text-warning-foreground">· {waiting.length} waiting</span>
        )}
        {snoozed.length > 0 && <span>· {snoozed.length} snoozed</span>}
        {past.length > 0 && <span>· {past.length} past</span>}
      </button>
      <div id={detailsId} hidden={!expanded} className="space-y-2">
        {expanded && (
          <div className="max-w-prose space-y-1.5 pl-6 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
            {check.expectedProof && (
              <p>
                <strong>Expected evidence</strong> · {check.expectedProof}
              </p>
            )}
            {verifierSummary && (
              <p>
                <strong>Verifier</strong> · {verifierSummary}
                {check.lastVerifiedAt
                  ? " · Last checked " + relativeTime(check.lastVerifiedAt)
                  : ""}
              </p>
            )}
            {check.proofText && (
              <p>
                <strong>
                  {check.proofKind === "attestation" ? "Reviewer attestation" : "Verifier evidence"}
                </strong>
                {check.proofAt ? " · " + relativeTime(check.proofAt) : ""}
                <br />
                {check.proofText}
              </p>
            )}
            {!check.met && (
              <p>
                Mark met records your decision. A note is optional.
                {check.heldOpen
                  ? " Automatic verification cannot clear this hold."
                  : check.decider === "human" && verifierSummary
                    ? " A passing verifier still needs your decision."
                    : ""}
              </p>
            )}
            {verificationUnavailable && verifierSummary && <p>{verificationUnavailable}</p>}
          </div>
        )}
        {expanded && check.lastCommandResult && (
          <LastCommandRun result={check.lastCommandResult} at={check.lastVerifiedAt} />
        )}

        {expanded && (links.length > 0 || checkActions.length > 0) ? (
          <div className="space-y-2 pl-6">
            {[
              { title: "Waiting for you", actions: waiting },
              { title: "Snoozed", actions: snoozed },
              { title: "Past Actions", actions: past },
            ].map(
              ({ title, actions }) =>
                actions.length > 0 && (
                  <div key={title} className="space-y-1">
                    <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
                    <div className="flex flex-wrap gap-1">
                      {actions.map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          title={act.ask}
                          data-action-id={act.id}
                          onClick={() =>
                            openAction(act.id, { spaceId, collection: { kind: "goal", goalId } })
                          }
                          className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-card/60 px-2 py-1 text-xs transition-colors hover:bg-accent hover:text-foreground"
                        >
                          {act.status !== "open" && (
                            <HistoryIcon className="size-3 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate">{act.ask}</span>
                          <span className="shrink-0 text-muted-foreground">
                            {act.status === "open"
                              ? "Open Action"
                              : act.status === "snoozed"
                                ? "Snoozed"
                                : act.status === "expired"
                                  ? "Expired"
                                  : act.status === "dismissed"
                                    ? "Dismissed"
                                    : act.resolvedBy === "echo"
                                      ? "By Echo"
                                      : act.resolvedBy === "user"
                                        ? "By you"
                                        : "Resolved"}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ),
            )}
            {[...suggestedLinks, ...linkedLinks].map((link) => (
              <CheckThreadLink
                key={link.id}
                check={check}
                link={link}
                context={context}
                mutations={mutations}
                navigate={navigate}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
