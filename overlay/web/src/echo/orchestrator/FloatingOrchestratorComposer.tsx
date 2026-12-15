import type { SpaceId } from "@echo/contracts";
import { ArrowRightIcon, MicIcon } from "lucide-react";
import { useEcho } from "../EchoProvider";
import { hasRunningWake } from "../sidebar/scope";
import { Badge, Button, Kbd, SharedTooltipTrigger, Spinner, useThreadHasUnsentDraft } from "../t3";
import { requestComposerEntry } from "./composerEntry";
import { FloatingComposerSurface } from "./FloatingComposerSurface";
import {
  conversationBadges,
  conversationStatus,
  pendingConversationRequest,
} from "./threadSession";
import { useOrchestratorSession } from "./useOrchestratorSession";

/** The board is an entry point. Only the full conversation owns an editor. */
export function FloatingOrchestratorComposer({
  spaceId,
  placeholder,
  variant,
  background,
  onOpenConversation,
}: {
  readonly spaceId: SpaceId | null;
  readonly placeholder: string;
  readonly variant: "board" | "orbit";
  readonly background: boolean;
  readonly onOpenConversation: () => void;
}) {
  const { state, status, activeHostEnvironmentId } = useEcho();
  const { threadShell, liveThreadRef, pending, ensureError } = useOrchestratorSession(spaceId, {
    background,
  });
  const draft = useThreadHasUnsentDraft(liveThreadRef) || Boolean(pending?.draft);
  const orbit = variant === "orbit";
  const isPaused = state.automationPause !== null;
  const request = pendingConversationRequest(threadShell);
  const activity = conversationStatus(
    threadShell,
    hasRunningWake(state, spaceId),
    status,
    !!ensureError,
    isPaused,
  );
  const [statusLabel, variantColor] = conversationBadges[activity];
  const label =
    request === "approval"
      ? "Review approval in Orchestrator"
      : request === "input"
        ? "Answer in Orchestrator"
        : isPaused
          ? draft
            ? "Automation paused · Continue draft…"
            : "Automation paused · Open Orchestrator…"
          : draft
            ? "Continue draft in Orchestrator…"
            : placeholder;
  const open = (voice: boolean) => {
    if (background) return;
    requestComposerEntry(activeHostEnvironmentId, spaceId, voice);
    onOpenConversation();
  };

  return (
    <FloatingComposerSurface expanded={false} orbit={orbit}>
      <div
        data-echo-floating-composer-pill=""
        data-echo-composer-paused={isPaused ? "true" : undefined}
        className="relative z-10 flex min-h-11 items-center gap-1.5 p-1.5"
      >
        {!request && (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm-pill"
                aria-label="Start voice input"
                data-echo-floating-composer-mic=""
                onClick={() => open(true)}
                className="bg-foreground/5 hover:bg-foreground/10 sm:size-8"
              />
            }
            label={
              orbit ? (
                <span className="inline-flex items-center gap-1.5">
                  <span>Start voice input</span>
                  <Kbd>Space</Kbd>
                </span>
              ) : (
                "Start voice input"
              )
            }
            side="top"
          >
            <MicIcon className="size-4" />
          </SharedTooltipTrigger>
        )}
        <button
          type="button"
          data-echo-floating-composer-trigger=""
          data-board-orchestrator-input={orbit ? undefined : ""}
          data-board-orchestrator-open={orbit ? undefined : ""}
          data-orbit-conv-toggle={orbit ? "" : undefined}
          data-echo-conversation-request={request ?? undefined}
          onClick={() => open(false)}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-full pl-1 text-left text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <Badge
            data-echo-composer-status=""
            role="status"
            variant={variantColor}
            className="shrink-0"
          >
            {activity === "working" && <Spinner size="xs" />}
            {statusLabel}
          </Badge>
          <span
            data-echo-composer-arrow=""
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/5 text-foreground transition-colors group-hover:bg-foreground/10"
            aria-hidden="true"
          >
            <ArrowRightIcon className="size-4" />
          </span>
        </button>
      </div>
    </FloatingComposerSurface>
  );
}
