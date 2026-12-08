import { createFileRoute } from "@tanstack/react-router";
import { useEcho } from "../echo/EchoProvider";
import { BoardView } from "../echo/boards/BoardView";
import { FirstRunView } from "../echo/components/FirstRunView";

export const Route = createFileRoute("/_chat/echo/")({
  component: EchoHomeRoute,
});

function EchoHomeRoute() {
  const { state, status } = useEcho();
  if (status === "connected" && state.projects.size === 0) {
    return <FirstRunView />;
  }
  return <BoardView echoProjectId={null} />;
}
