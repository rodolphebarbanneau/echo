import type { SpaceId } from "@echo/contracts";
import { useLayoutEffect } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { attachComposerOverlay } from "../components/composerOverlay";
import { orchestratorDestination } from "../routes/echoRoutes";
import { FloatingOrchestratorComposer } from "../orchestrator/FloatingOrchestratorComposer";

const scrollByBoard = new Map<string, number>();

/** Preserve each board's scroll position when returning through history. */
export function useBoardConversation(spaceId: SpaceId | null) {
  const { activeMasterEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const location = useRouterState({ select: (s) => s.location });
  const boardKey = JSON.stringify([
    activeMasterEnvironmentId,
    location.state.__TSR_key,
    location.href,
  ]);
  useLayoutEffect(() => {
    const view = document.querySelector<HTMLElement>(
      '[data-board-scroll] [data-slot="scroll-area-viewport"]',
    );
    if (!view) return;
    const offset = scrollByBoard.get(boardKey);
    if (offset !== undefined) view.scrollTop = offset;
    const remember = () => {
      scrollByBoard.set(boardKey, view.scrollTop);
      if (scrollByBoard.size > 40) scrollByBoard.delete(scrollByBoard.keys().next().value ?? "");
    };
    view.addEventListener("scroll", remember, { passive: true });
    return () => view.removeEventListener("scroll", remember);
  }, [boardKey]);

  return () => void navigate(orchestratorDestination(spaceId));
}

export function BoardOrchestratorComposer({
  background,
  spaceId,
  onOpen,
}: {
  readonly spaceId: SpaceId | null;
  readonly background: boolean;
  readonly onOpen: () => void;
}) {
  const { state } = useEcho();
  const space = spaceId ? state.spaces.get(spaceId) : null;
  const placeholder = space
    ? `Ask Orchestrator about ${space.name}…`
    : "Ask Orchestrator anything across your spaces…";

  return (
    <div
      ref={attachComposerOverlay}
      data-board-orchestrator-composer=""
      data-echo-board-composer=""
      className="chat-composer-lane pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center"
    >
      <FloatingOrchestratorComposer
        spaceId={spaceId}
        placeholder={placeholder}
        variant="board"
        onOpenConversation={onOpen}
        background={background}
      />
    </div>
  );
}
