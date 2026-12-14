import { threadRouteState } from "../sidebar/threadRouteState";
import { commandSummary } from "../goals/GoalView.logic";
import type { EchoClientState } from "@echo/client/sync";
import type { SpaceId } from "@echo/contracts";
import { CheckCircle2Icon, ClockIcon, GitBranchIcon, ShieldAlertIcon } from "lucide-react";
import { shortAge } from "../components/EchoBrand";
import { Badge, cn, useT3ThreadShells } from "../t3";
import { projectKey } from "../sidebar/internalProjects";
import { useBoardNavigation } from "./useBoardNavigation";
import { memberKeySetForSpace, selectScopedWorkThreads, effectMatchesScope } from "./boardActivity";
import { useClockMs } from "./useClockMs";

interface PullRequestRow {
  readonly key: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badgeLabel: string;
  readonly badgeVariant: "success" | "info" | "warning" | "secondary";
  readonly timestamp: string | null;
  readonly onOpen?: (() => void) | undefined;
}

export function PullRequestsWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const { navigate, openGoal } = useBoardNavigation();
  const t3Threads = useT3ThreadShells();
  const nowMs = useClockMs(60_000);
  const memberKeys = spaceId ? memberKeySetForSpace(state, spaceId) : null;

  const rows: Array<PullRequestRow> = [];
  const seenRepoPrKeys = new Set<string>();
  const seenProjectPrKeys = new Set<string>();

  const normalizeRepo = (repo: string | null | undefined): string =>
    repo?.trim().toLowerCase() ?? "";

  // 1. Live pull requests attached to scoped T3 threads
  for (const thread of selectScopedWorkThreads(state, t3Threads, spaceId)) {
    for (const pr of thread.pullRequests) {
      const repoKey = normalizeRepo(pr.repository);
      const repoPrKey = repoKey ? `${repoKey}#${pr.number}` : null;
      const projectPrKey = `${projectKey(thread.environmentId, thread.projectId)}#${pr.number}`;
      if ((repoPrKey && seenRepoPrKeys.has(repoPrKey)) || seenProjectPrKeys.has(projectPrKey)) {
        continue;
      }
      if (repoPrKey) seenRepoPrKeys.add(repoPrKey);
      seenProjectPrKeys.add(projectPrKey);
      const prState = pr.snapshot?.state ?? "open";
      rows.push({
        key: `thread-pr:${repoPrKey ?? projectPrKey}`,
        title: pr.snapshot?.title ?? `Pull request #${pr.number}`,
        subtitle: `${pr.repository} #${pr.number}`,
        badgeLabel: prState === "merged" ? "Merged" : prState === "closed" ? "Closed" : "Open",
        badgeVariant:
          prState === "merged" ? "success" : prState === "closed" ? "secondary" : "info",
        timestamp: pr.snapshot?.updatedAt ?? pr.linkedAt,
        onOpen: () =>
          void navigate({
            to: "/$environmentId/$threadId",
            state: threadRouteState(spaceId),
            params: { environmentId: thread.environmentId, threadId: thread.id },
          }),
      });
    }
  }

  // 2. Tracked PR effects (open_pr / merge_pr)
  const prEffects = [...state.effects.values()]
    .filter(
      (e) =>
        (e.kind === "open_pr" || e.kind === "merge_pr") &&
        effectMatchesScope(state, e, spaceId, memberKeys),
    )
    .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));

  for (const eff of prEffects) {
    if (eff.payload.kind === "merge_pr") {
      const num = eff.payload.pullRequestNumber;
      const projectPrKey = `${projectKey(eff.payload.environmentId, eff.payload.projectId)}#${num}`;
      if (seenProjectPrKeys.has(projectPrKey)) continue;
      seenProjectPrKeys.add(projectPrKey);
      const envId = eff.payload.environmentId;
      const threadId = eff.payload.threadId;
      rows.push({
        key: `eff:${eff.id}`,
        title: `Pull request #${num}`,
        subtitle: `into ${eff.payload.targetBranch}`,
        badgeLabel:
          eff.status === "done" ? "Merged" : eff.status === "failed" ? "Failed" : "Pending",
        badgeVariant:
          eff.status === "done" ? "success" : eff.status === "failed" ? "secondary" : "warning",
        timestamp: eff.finishedAt ?? eff.createdAt,
        ...(threadId
          ? {
              onOpen: () =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  state: threadRouteState(spaceId),
                  params: { environmentId: envId, threadId },
                }),
            }
          : {}),
      });
    } else if (eff.payload.kind === "open_pr") {
      const envId = eff.payload.environmentId;
      const threadId = eff.payload.threadId;
      rows.push({
        key: `eff:${eff.id}`,
        title: eff.payload.title,
        subtitle: `${eff.payload.branch} -> ${eff.payload.baseBranch}`,
        badgeLabel: eff.status === "done" ? "Open" : eff.status === "failed" ? "Failed" : "Pending",
        badgeVariant:
          eff.status === "done" ? "info" : eff.status === "failed" ? "secondary" : "warning",
        timestamp: eff.finishedAt ?? eff.createdAt,
        onOpen: () =>
          void navigate({
            to: "/$environmentId/$threadId",
            state: threadRouteState(spaceId),
            params: { environmentId: envId, threadId },
          }),
      });
    }
  }

  // 3. Goal checks with pr_merged verifier
  for (const check of state.checks.values()) {
    if (check.status === "removed" || check.verifierConfig.kind !== "pr_merged") continue;
    const goal = state.goals.get(check.goalId);
    if (!goal) continue;
    if (spaceId !== null && goal.spaceId !== spaceId) continue;
    const num = check.verifierConfig.pullRequestNumber;
    const repoKey = normalizeRepo(check.verifierConfig.repository);
    const repoPrKey = repoKey ? `${repoKey}#${num}` : null;
    const projectPrKey = `${projectKey(check.verifierConfig.environmentId, check.verifierConfig.projectId)}#${num}`;
    if ((repoPrKey && seenRepoPrKeys.has(repoPrKey)) || seenProjectPrKeys.has(projectPrKey)) {
      continue;
    }
    if (repoPrKey) seenRepoPrKeys.add(repoPrKey);
    seenProjectPrKeys.add(projectPrKey);
    rows.push({
      key: `check:${check.id}`,
      title: check.text,
      subtitle: check.verifierConfig.repository
        ? `${check.verifierConfig.repository} #${num}`
        : `PR #${num}`,
      badgeLabel: check.met ? "Merged" : "Pending",
      badgeVariant: check.met ? "success" : "warning",
      timestamp: check.lastVerifiedAt ?? check.proofAt,
      onOpen: () => openGoal(goal.spaceId, goal.id),
    });
  }

  const visible = rows.slice(0, 6);
  if (visible.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        No tracked pull requests yet.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {visible.map((row) => {
        const inner = (
          <div className="flex w-full items-center gap-2.5 py-2.5 text-left">
            <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {row.title}
              </p>
              <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                {row.subtitle}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Badge variant={row.badgeVariant} size="sm">
                {row.badgeLabel}
              </Badge>
              {row.timestamp ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {shortAge(row.timestamp, nowMs)}
                </span>
              ) : null}
            </div>
          </div>
        );

        return (
          <li key={row.key}>
            {row.onOpen ? (
              <button
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={row.onOpen}
              >
                {inner}
              </button>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function BuildsWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const { openGoal } = useBoardNavigation();
  const nowMs = useClockMs(60_000);

  const verifiable = [...state.checks.values()]
    .filter((c) => {
      if (c.status === "removed") return false;
      if (c.verifierKind !== "ci_green" && c.verifierKind !== "command") return false;
      if (spaceId === null) return true;
      const goal = state.goals.get(c.goalId);
      return goal?.spaceId === spaceId;
    })
    .slice(0, 6);

  if (verifiable.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        No CI or command verifiers configured.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {verifiable.map((check) => {
        const goal = state.goals.get(check.goalId);
        const lastRun = check.lastCommandResult;
        const failed = !!lastRun && (lastRun.error !== null || lastRun.exitCode !== 0);
        const needsApproval =
          check.verifierConfig.kind === "command" && !check.verifierApprovalDigest;
        const subtitle =
          check.verifierConfig.kind === "command"
            ? commandSummary(check.verifierConfig)
            : check.verifierConfig.kind === "ci_green"
              ? (check.verifierConfig.branch ??
                (check.verifierConfig.pullRequestNumber
                  ? `PR #${check.verifierConfig.pullRequestNumber}`
                  : (check.verifierConfig.repository ?? goal?.title ?? "CI check")))
              : (goal?.title ?? "");

        return (
          <li key={check.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => {
                if (!goal) return;
                openGoal(goal.spaceId, goal.id);
              }}
            >
              {check.met ? (
                <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
              ) : needsApproval ? (
                <ShieldAlertIcon className="size-3.5 shrink-0 text-warning" />
              ) : (
                <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm leading-snug font-medium text-foreground">
                  {check.text}
                </p>
                {subtitle ? (
                  <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                    {subtitle}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={cn(
                    "text-xs font-medium",
                    check.met
                      ? "text-success-foreground"
                      : needsApproval
                        ? "text-warning-foreground"
                        : failed
                          ? "text-destructive"
                          : "text-muted-foreground",
                  )}
                >
                  {check.met
                    ? "Passed"
                    : needsApproval
                      ? "Needs approval"
                      : failed
                        ? lastRun.exitCode === null
                          ? "Failed"
                          : `Exit ${lastRun.exitCode}`
                        : lastRun
                          ? "Needs review"
                          : "Pending"}
                </span>
                {check.lastVerifiedAt ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {shortAge(check.lastVerifiedAt, nowMs)}
                  </span>
                ) : null}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
