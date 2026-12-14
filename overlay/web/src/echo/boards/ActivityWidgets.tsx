import { decisionHistoryLabel, resolvedOptionLabel } from "../actions/ActionView.logic";
import { threadRouteState } from "../sidebar/threadRouteState";
import { SpaceIcon } from "../components/SpaceIcon";
import { selectPastActions } from "@echo/client/state/actions";
import { selectThreadSpaceId } from "@echo/client/state/spaces";
import type { EchoClientState } from "@echo/client/sync";
import { ECHO_RPC_METHODS, type ActionId, type SpaceId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2Icon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { EchoMark, shortAge } from "../components/EchoBrand";
import type { ActionsSurfaceFilter } from "../stores/orchestratorPanelStore";
import { Button, cn, toastManager, useT3Projects, useT3ThreadShells } from "../t3";
import { projectKey } from "../sidebar/internalProjects";
import { useBoardNavigation } from "./useBoardNavigation";
import {
  isThreadRunning,
  isThreadWaiting,
  isThreadFailed,
  isThreadLiveInProgress,
  selectScopedWorkThreads,
  selectScopedMergedEffects,
} from "./boardActivity";
import { useClockMs } from "./useClockMs";

export function InProgressWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();
  const nowMs = useClockMs(60_000);

  const scoped = selectScopedWorkThreads(state, t3Threads, spaceId);
  const liveThreads = scoped.filter(isThreadLiveInProgress).slice(0, 7);

  if (liveThreads.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        Nothing is running right now.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {liveThreads.map((t) => {
        const running = isThreadRunning(t);
        const waiting = isThreadWaiting(t);
        const failed = isThreadFailed(t);
        const owner = selectThreadSpaceId(state, t.environmentId, t.id);
        const echoProj = spaceId === null && owner ? state.spaces.get(owner) : null;
        const repoName =
          t3Projects.find((p) => p.environmentId === t.environmentId && p.id === t.projectId)
            ?.title ?? null;

        return (
          <li key={projectKey(t.environmentId, t.id)}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  state: threadRouteState(spaceId),
                  params: { environmentId: t.environmentId, threadId: t.id },
                })
              }
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 rounded-full",
                    waiting
                      ? "bg-warning"
                      : running
                        ? "bg-info"
                        : failed
                          ? "bg-destructive"
                          : "bg-muted-foreground/45",
                  )}
                />
              </span>

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm leading-snug font-medium text-foreground">
                  {t.title || "Untitled thread"}
                </p>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  {echoProj ? (
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <SpaceIcon space={echoProj} size={14} />
                      <span className="truncate">{echoProj.name}</span>
                    </span>
                  ) : null}
                  {echoProj && (t.branch || repoName) ? (
                    <span className="opacity-50">·</span>
                  ) : null}
                  {t.branch ? (
                    <span className="truncate font-mono text-2xs">{t.branch}</span>
                  ) : repoName ? (
                    <span className="truncate font-mono text-2xs">{repoName}</span>
                  ) : null}
                </div>
              </div>

              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {shortAge(t.updatedAt, nowMs)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function LandedWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const { navigate, openAction } = useBoardNavigation({ spaceId });
  const t3Threads = useT3ThreadShells();
  const nowMs = useClockMs(60_000);
  const mergedEffects = selectScopedMergedEffects(state, spaceId).slice(0, 6);

  if (mergedEffects.length === 0) {
    return (
      <p className="border-t border-border py-3 text-xs text-muted-foreground">
        Nothing landed yet.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border border-t border-border">
      {mergedEffects.map((eff) => {
        const prNum = eff.payload.kind === "merge_pr" ? eff.payload.pullRequestNumber : null;
        const targetBranch = eff.payload.kind === "merge_pr" ? eff.payload.targetBranch : null;
        const threadId = eff.payload.kind === "merge_pr" ? eff.payload.threadId : undefined;
        const envId = eff.payload.environmentId;

        const linkedThread = threadId
          ? t3Threads.find((t) => t.environmentId === envId && t.id === threadId)
          : undefined;
        const matchingPrTitle =
          linkedThread?.pullRequests.find((pr) => pr.number === prNum)?.snapshot?.title ??
          linkedThread?.title ??
          (eff.actionId ? state.actions.get(eff.actionId)?.ask : null) ??
          (prNum !== null ? `Pull request #${prNum}` : "Pull request merged");

        const withinRules = eff.gateVerdict === "allow" && eff.actionId === null;
        const subtitleParts = [
          withinRules ? "merged · within rules" : "merged · your call",
          prNum !== null ? `#${prNum}` : null,
          targetBranch ? targetBranch : null,
        ].filter(Boolean);

        const handleOpen = () => {
          if (threadId) {
            void navigate({
              to: "/$environmentId/$threadId",
              state: threadRouteState(spaceId),
              params: { environmentId: envId, threadId },
            });
          } else if (eff.actionId) {
            openAction(eff.actionId);
          }
        };

        const clickable = Boolean(threadId || eff.actionId);
        const content = (
          <div className="flex w-full items-center gap-2.5 py-2.5 text-left">
            <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success/16 text-success-foreground">
              <CheckIcon className="size-2.5 stroke-[2.75]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium text-foreground">
                {matchingPrTitle}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {subtitleParts.join(" · ")}
              </p>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {shortAge(eff.finishedAt ?? eff.createdAt, nowMs)}
            </span>
          </div>
        );

        return (
          <li key={eff.id}>
            {clickable ? (
              <button
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={handleOpen}
              >
                {content}
              </button>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function HandledForYouWidget({
  state,
  spaceId,
}: {
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
}) {
  const { openAction, openActionsSurface } = useBoardNavigation({ spaceId });
  const { mutate } = useEcho();
  const nowMs = useClockMs(60_000);
  const [undoingId, setUndoingId] = useState<ActionId | null>(null);
  const [tab, setTab] = useState<"all" | "user" | "echo">("all");

  const allPast = selectPastActions(state, spaceId);
  const filtered = allPast
    .filter((act) => {
      if (tab === "user") return act.status === "resolved" && act.resolvedBy === "user";
      if (tab === "echo") return act.status === "resolved" && act.resolvedBy === "echo";
      return true;
    })
    .slice(0, 6);

  const handleUndo = async (actionId: ActionId) => {
    setUndoingId(actionId);
    try {
      await mutate(ECHO_RPC_METHODS.actionsReopen, {
        actionId,
        sendUndoToThread: true,
      });
      toastManager.add({
        title: "Action reopened",
        description: "Sent undo instruction to the thread.",
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: "Could not undo action",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setUndoingId(null);
    }
  };

  if (allPast.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 border-t border-border py-3 text-xs text-muted-foreground">
        <span>No recent decisions yet.</span>
        <button
          type="button"
          onClick={() => openActionsSurface("all")}
          className="cursor-pointer font-medium text-foreground/80 transition-colors hover:text-foreground"
        >
          View all
        </button>
      </div>
    );
  }

  const tabs: ReadonlyArray<{ readonly id: "all" | "user" | "echo"; readonly label: string }> = [
    { id: "all", label: "All" },
    { id: "user", label: "By you" },
    { id: "echo", label: "By Echo" },
  ];

  const surfaceFilterForTab: ActionsSurfaceFilter =
    tab === "user" ? "by_you" : tab === "echo" ? "by_echo" : "all";

  return (
    <div className="border-t border-border">
      <div className="flex items-center justify-between gap-2 py-2">
        <div className="flex items-center gap-1">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                "cursor-pointer rounded-md px-2 py-0.5 text-2xs font-medium transition-colors",
                tab === item.id
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-recent-decisions-view-all=""
          onClick={() => openActionsSurface(surfaceFilterForTab)}
          className="inline-flex cursor-pointer items-center gap-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span>View all</span>
          <ChevronRightIcon className="size-3" />
        </button>
      </div>

      {filtered.length === 0 ? (
        <p className="py-3 text-xs text-muted-foreground">
          {tab === "echo"
            ? "Nothing handled automatically by Echo yet."
            : "No decisions by you yet."}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {filtered.map((act) => {
            const undone = Boolean(act.undo?.undoneAt);
            const isEchoHandled = act.status === "resolved" && act.resolvedBy === "echo";
            const isDismissed = act.status === "dismissed" || act.status === "expired";
            const rationale =
              resolvedOptionLabel(act) ??
              act.resolution?.note ??
              act.resolution?.rationale ??
              act.recommendation?.rationale ??
              act.summary;

            return (
              <li key={act.id} className="flex items-center gap-2.5 py-2.5">
                {isEchoHandled ? (
                  <EchoMark size={14} className="shrink-0" />
                ) : (
                  <CheckCircle2Icon
                    className={cn(
                      "size-3.5 shrink-0",
                      isDismissed ? "text-muted-foreground" : "text-success",
                    )}
                  />
                )}
                <button
                  type="button"
                  className="group min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none"
                  onClick={() => openAction(act.id)}
                >
                  <p
                    className={cn(
                      "truncate text-sm leading-snug font-medium underline-offset-2 group-hover:underline",
                      undone ? "text-muted-foreground line-through" : "text-foreground",
                    )}
                  >
                    {act.ask}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="shrink-0 font-medium text-foreground/70">
                      {decisionHistoryLabel(act)}
                    </span>
                    {rationale ? (
                      <>
                        <span className="opacity-50">·</span>
                        <span className="truncate">{rationale}</span>
                      </>
                    ) : null}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  {act.resolvedAt ? (
                    <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
                      {shortAge(act.resolvedAt, nowMs)}
                    </span>
                  ) : null}
                  {undone ? (
                    <span className="text-xs text-muted-foreground">Undone</span>
                  ) : isEchoHandled ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={undoingId === act.id}
                      onClick={() => void handleUndo(act.id)}
                    >
                      {undoingId === act.id ? "Undoing…" : "Undo"}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
