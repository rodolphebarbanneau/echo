import { managedThreadKey } from "@echo/client/sync";
import type { useOpenAction } from "../actions/useActionOrigin";
import { selectActionsForCheck } from "@echo/client/state/actions";
import { selectCheckLinks } from "@echo/client/state/goals";
import { ECHO_RPC_METHODS, type DerivedCheckActivity, type GoalCheck } from "@echo/contracts";
import type { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  HistoryIcon,
  LockIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { relativeTime } from "../components/EchoBrand";
import { projectKey } from "../sidebar/internalProjects";
import { threadRouteState } from "../sidebar/threadRouteState";
import {
  Badge,
  Button,
  InlineButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Spinner,
  cn,
} from "../t3";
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
    case "finished_unproven":
      return "text-warning-foreground";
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
  check,
  activity,
  context,
  editor,
  mutations,
}: {
  readonly navigation: CheckNavigation;
  readonly check: GoalCheck;
  readonly activity: DerivedCheckActivity;
  readonly context: CheckContext;
  readonly editor: CheckEditor;
  readonly mutations: GoalMutations;
}) {
  const { goalId } = check;
  const {
    spaceId,
    state,
    t3ProjectLookup,
    envNames,
    linkableThreads,
    spaceMemberKeys,
    threadShellMap,
  } = context;
  const { mutate, isPending, runMutation } = mutations;
  const {
    handleLinkThread,
    openEditCheckDialog,
    setMarkMetTarget,
    setMarkMetNote,
    handleRemoveCheck,
  } = editor;
  const links = selectCheckLinks(state, check.id);
  const pastCheckActions = selectActionsForCheck(state, check.id)
    .filter((a) => a.status !== "open")
    .slice(0, 3);
  const linkedLinks = links.filter((l) => l.status === "linked");
  const suggestedLinks = links.filter((l) => l.status === "suggested");
  const existingKeys = new Set(links.map((l) => managedThreadKey(l.environmentId, l.threadId)));
  const verifierSummary = formatVerifierSummary(check.verifierConfig);
  const needsCmdApproval = check.verifierConfig.kind === "command" && !check.verifierApprovalDigest;
  const showInlineMarkMet = !check.met && (activity === "waiting_you" || check.decider === "human");
  const checkPending = isPending(`check:${check.id}`) || isPending("checks:verifyAll");
  const showActiveStatusLabel = activity !== "open" || (!showInlineMarkMet && !needsCmdApproval);

  // Subtle 1-line metadata / proof line beneath check title
  const metaParts: Array<string> = [];
  if (check.met && check.proofText) {
    metaParts.push(check.proofText);
  } else if (!check.met && check.expectedProof) {
    metaParts.push(`Proof: ${check.expectedProof}`);
  }
  if (verifierSummary) {
    metaParts.push(verifierSummary);
  }
  if (check.decider === "human" && !check.met && !check.expectedProof) {
    metaParts.push("Only I can say");
  }
  if (check.met && check.proofAt) {
    metaParts.push(relativeTime(check.proofAt));
  }

  return (
    <div key={check.id} className="group/check space-y-2 px-4 py-3.5">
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
            ) : activity === "waiting_you" || activity === "finished_unproven" ? (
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
            {metaParts.length > 0 || check.heldOpen ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                {check.heldOpen ? (
                  <span className="inline-flex items-center gap-1 font-medium text-warning-foreground">
                    <LockIcon className="size-3" />
                    <span>Held open</span>
                  </span>
                ) : null}
                {metaParts.length > 0 ? (
                  <span className="truncate">{metaParts.join(" · ")}</span>
                ) : null}
              </div>
            ) : null}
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
              size="xs"
              disabled={checkPending}
              onClick={() =>
                void runMutation(`check:${check.id}`, "Check marked met", () =>
                  mutate(ECHO_RPC_METHODS.checksMarkMet, { checkId: check.id }),
                )
              }
            >
              Mark met
            </Button>
          ) : null}

          <LinkThreadPopover
            checkId={check.id}
            existingThreadKeys={existingKeys}
            threads={linkableThreads}
            spaceMemberKeys={spaceMemberKeys}
            envNames={envNames}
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
                    setMarkMetTarget(check);
                    setMarkMetNote("");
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
                  disabled={checkPending}
                  onClick={() =>
                    void runMutation(`check:${check.id}`, "Verification finished", () =>
                      mutate(ECHO_RPC_METHODS.checksVerifyNow, {
                        checkId: check.id,
                      }),
                    )
                  }
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span>Verify now</span>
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

      {check.lastCommandResult && (
        <LastCommandRun result={check.lastCommandResult} at={check.lastVerifiedAt} />
      )}

      {/* Linked threads, suggested links, and past decisions */}
      {linkedLinks.length > 0 || suggestedLinks.length > 0 || pastCheckActions.length > 0 ? (
        <div className="space-y-1.5 pl-6">
          {pastCheckActions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {pastCheckActions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() =>
                    openAction(act.id, { spaceId, collection: { kind: "goal", goalId } })
                  }
                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-card/60 px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <HistoryIcon className="size-3 shrink-0" />
                  <span className="truncate">{act.ask}</span>
                  <span className="shrink-0 opacity-75">
                    {act.status === "snoozed"
                      ? "Snoozed"
                      : act.resolvedBy === "echo"
                        ? "By Echo"
                        : act.status === "dismissed"
                          ? "Dismissed"
                          : "By you"}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {linkedLinks.map((link) => {
            const shell = threadShellMap.get(managedThreadKey(link.environmentId, link.threadId));
            const displayTitle = shell ? shell.title.trim() || "Untitled thread" : link.threadId;
            const linkPending = isPending(`unlink:${link.id}`);
            return (
              <div
                key={link.id}
                className="group/link flex items-center justify-between gap-2 rounded-lg border border-border bg-muted px-2.5 py-1.5 text-xs transition-colors hover:bg-accent"
              >
                <InlineButton
                  className="min-w-0 flex-1 justify-start gap-2 text-left text-xs hover:no-underline"
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      state: threadRouteState(spaceId),
                      params: {
                        environmentId: link.environmentId,
                        threadId: link.threadId,
                      },
                    })
                  }
                >
                  <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span
                    className={cn(
                      "truncate font-medium text-foreground group-hover/link:underline",
                      !shell && "font-mono text-2xs",
                    )}
                  >
                    {displayTitle}
                  </span>
                  {link.role === "proof" ? (
                    <Badge variant="outline" size="sm">
                      Proof
                    </Badge>
                  ) : null}
                </InlineButton>
                <Button
                  variant="ghost-muted"
                  size="xs"
                  disabled={linkPending}
                  className="h-5 px-1.5 text-2xs opacity-0 transition-opacity group-hover/link:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  onClick={() =>
                    void runMutation(`unlink:${link.id}`, "Thread unlinked", () =>
                      mutate(ECHO_RPC_METHODS.linksRemove, { linkId: link.id }),
                    )
                  }
                >
                  Unlink
                </Button>
              </div>
            );
          })}

          {suggestedLinks.map((link) => {
            const shell = threadShellMap.get(managedThreadKey(link.environmentId, link.threadId));
            const displayTitle = shell ? shell.title.trim() || "Untitled thread" : link.threadId;
            const suggestPending = isPending(`suggest:${link.id}`);
            return (
              <div
                key={link.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted px-2.5 py-1.5 text-xs"
              >
                <InlineButton
                  className="min-w-0 flex-1 justify-start gap-1.5 text-left text-xs"
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      state: threadRouteState(spaceId),
                      params: {
                        environmentId: link.environmentId,
                        threadId: link.threadId,
                      },
                    })
                  }
                >
                  <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                  <Badge variant="info" size="sm">
                    Suggested
                  </Badge>
                  <span
                    className={cn(
                      "truncate font-medium text-foreground",
                      !shell && "font-mono text-2xs",
                    )}
                  >
                    {displayTitle}
                  </span>
                </InlineButton>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="xs"
                    disabled={suggestPending}
                    onClick={() =>
                      void runMutation(`suggest:${link.id}`, "Thread link accepted", () =>
                        mutate(ECHO_RPC_METHODS.linksAcceptSuggestion, {
                          linkId: link.id,
                        }),
                      )
                    }
                  >
                    Link
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={suggestPending}
                    onClick={() =>
                      void runMutation(`suggest:${link.id}`, "Suggestion dismissed", () =>
                        mutate(ECHO_RPC_METHODS.linksDismissSuggestion, {
                          linkId: link.id,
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
        </div>
      ) : null}
    </div>
  );
}
