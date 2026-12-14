import type { ActionId, SpaceId, GoalId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { createContext, useContext } from "react";
import { useOpenAction } from "../actions/useActionOrigin";
import {
  useOrchestratorPanelStore,
  type ActionsSurfaceFilter,
} from "../stores/orchestratorPanelStore";

interface OrbitBoardEmbedContextValue {
  readonly embeddedInOrbit: boolean;
  readonly onAskOrchestrator?: (() => void) | undefined;
}

export const OrbitBoardEmbedContext = createContext<OrbitBoardEmbedContextValue>({
  embeddedInOrbit: false,
});

export function useBoardNavigation(overrides?: {
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
  readonly spaceId?: SpaceId | null | undefined;
}) {
  const navigate = useNavigate();
  const embed = useContext(OrbitBoardEmbedContext);
  const embeddedInOrbit = overrides?.embeddedInOrbit ?? embed.embeddedInOrbit;
  const onAskOrchestrator = overrides?.onAskOrchestrator ?? embed.onAskOrchestrator;
  const targetSpaceId = overrides?.spaceId ?? null;

  const launch = useOpenAction();
  const openAction = (actionId: ActionId) =>
    launch(actionId, {
      spaceId: targetSpaceId,
      presentation: embeddedInOrbit ? "orbit" : "standard",
    });

  const openSpace = (spaceId: SpaceId, face: "orbit" | "board" = "orbit") => {
    if (embeddedInOrbit) {
      void navigate({
        to: "/echo/orbit/spaces/$spaceId",
        params: { spaceId },
        search: { face: face === "board" ? "board" : undefined },
      });
    } else {
      void navigate({
        to: "/echo/spaces/$spaceId",
        params: { spaceId },
      });
    }
  };

  const openGoal = (spaceId: SpaceId, goalId: GoalId) => {
    if (embeddedInOrbit) {
      void navigate({
        to: "/echo/orbit/spaces/$spaceId/goals/$goalId",
        params: { spaceId, goalId },
      });
    } else {
      void navigate({
        to: "/echo/spaces/$spaceId/goals/$goalId",
        params: { spaceId, goalId },
      });
    }
  };

  const openOrchestratorRoute = () => {
    if (targetSpaceId) {
      void navigate({
        to: "/echo/spaces/$spaceId/orchestrator",
        params: { spaceId: targetSpaceId },
      });
    } else {
      void navigate({ to: "/echo/orchestrator" });
    }
  };

  const askOrchestrator = () => {
    if (embeddedInOrbit && onAskOrchestrator) {
      onAskOrchestrator();
    } else {
      openOrchestratorRoute();
      useOrchestratorPanelStore.getState().requestFocusComposer();
    }
  };

  const openActionsSurface = (filter: ActionsSurfaceFilter = "all") => {
    if (embeddedInOrbit) {
      if (targetSpaceId) {
        void navigate({
          to: "/echo/orbit/spaces/$spaceId",
          params: { spaceId: targetSpaceId },
        });
      } else if (onAskOrchestrator) {
        onAskOrchestrator();
      }
      return;
    }
    const scopeKey = targetSpaceId ?? "root";
    useOrchestratorPanelStore.getState().openScopePanel(scopeKey, {
      surface: { id: "actions", kind: "actions" },
      actionsFilter: filter,
    });
    openOrchestratorRoute();
  };

  return {
    navigate,
    embeddedInOrbit,
    openAction,
    openSpace,
    openGoal,
    askOrchestrator,
    openActionsSurface,
  };
}
