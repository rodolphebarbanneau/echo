import type { SpaceId } from "@echo/contracts";
import { useLayoutEffect } from "react";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { attachComposerOverlay } from "../components/composerOverlay";
import { FloatingOrchestratorComposer } from "../orchestrator/FloatingOrchestratorComposer";

declare module "@tanstack/react-router" {
  interface HistoryState {
    fromBoard?: { readonly href: string; readonly spaceId: SpaceId | null; readonly index: number };
  }
}

const scrollByBoard = new Map<string, number>();

/** Both the workspace button and composer return to the exact tab and scroll offset. */
export function useBoardConversation(spaceId: SpaceId | null) {
  const { activeMasterEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const router = useRouter();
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

  return () => {
    const source = router.state.location;
    const navigation = {
      fromBoard: { href: source.href, spaceId, index: source.state.__TSR_index },
    };
    if (spaceId) {
      void navigate({
        to: "/echo/spaces/$spaceId/orchestrator",
        params: { spaceId },
        state: navigation,
      });
    } else {
      void navigate({ to: "/echo/orchestrator", state: navigation });
    }
  };
}

/**
 * Floating bottom Orchestrator composer layered cleanly over Root and Space Boards
 * in Standard View, sharing the exact same T3-native floating composer as Orbit View.
 * Resting state shows the compact pill; focusing expands into T3 Code's real composer;
 * submitting or clicking Open conversation opens the full-stage Orchestrator thread route.
 */
export function BoardOrchestratorComposer({
  spaceId,
  onOpen,
}: {
  readonly spaceId: SpaceId | null;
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
        onSubmittedPrompt={onOpen}
      />
    </div>
  );
}
