import type { EchoProjectId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { EchoFloatingOrchestratorComposer } from "../orchestrator/EchoFloatingOrchestratorComposer";

/**
 * Floating bottom Orchestrator composer layered cleanly over Home and Project Boards
 * in Standard View, sharing the exact same T3-native floating composer as Orbit View.
 * Resting state shows the compact pill; focusing expands into T3 Code's real composer;
 * submitting or clicking Open conversation opens the full-stage Orchestrator thread route.
 */
export function BoardOrchestratorComposer({
  echoProjectId = null,
}: {
  readonly echoProjectId?: EchoProjectId | null;
}) {
  const { state } = useEcho();
  const navigate = useNavigate();

  const project = echoProjectId ? (state.projects.get(echoProjectId) ?? null) : null;

  const openFullOrchestrator = () => {
    if (echoProjectId) {
      void navigate({
        to: "/echo/projects/$projectId/orchestrator",
        params: { projectId: echoProjectId },
      });
    } else {
      void navigate({ to: "/echo/orchestrator" });
    }
  };

  const placeholder = project
    ? `Ask Orchestrator about ${project.name}…`
    : "Ask Orchestrator anything across your projects…";

  return (
    <div
      data-board-orchestrator-composer=""
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center bg-gradient-to-t from-background via-background/85 to-transparent px-4 pt-8 pb-4 sm:px-6"
    >
      <EchoFloatingOrchestratorComposer
        echoProjectId={echoProjectId}
        placeholder={placeholder}
        variant="board"
        onOpenConversation={openFullOrchestrator}
        onSubmittedPrompt={openFullOrchestrator}
      />
    </div>
  );
}
