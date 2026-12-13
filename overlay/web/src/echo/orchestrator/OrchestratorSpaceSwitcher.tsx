import type { SpaceId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { BreadcrumbTrigger } from "../components/BreadcrumbMenu";
import { Breadcrumb } from "../components/WorkspacePath";
import { orchestratorDestination } from "../routes/echoRoutes";
import { SpacePicker } from "../sidebar/SpaceSwitcher";
import { pendingActionCounts } from "../sidebar/spacePicker";
import { useGT } from "../t3";

export function OrchestratorSpaceSwitcher({
  spaceId,
  onSwitch,
}: {
  readonly spaceId: SpaceId | null;
  readonly onSwitch: (id: SpaceId | null) => void;
}) {
  const { state } = useEcho();
  const gt = useGT();
  return (
    <SpacePicker
      mode="orchestrator"
      spaceId={spaceId}
      pending={pendingActionCounts(state.actions.values())}
      onSwitch={onSwitch}
    >
      <BreadcrumbTrigger
        orchestrator
        label={gt`Orchestrator`}
        ariaLabel={gt`Switch Orchestrator`}
      />
    </SpacePicker>
  );
}

export function OrchestratorBreadcrumb({ spaceId }: { readonly spaceId: SpaceId | null }) {
  const { state } = useEcho();
  const navigate = useNavigate();
  const space = spaceId === null ? null : state.spaces.get(spaceId);
  return (
    <Breadcrumb
      ariaLabel="Orchestrator path"
      space={space}
      label="Orchestrator"
      current={
        space !== undefined ? (
          <OrchestratorSpaceSwitcher
            key={spaceId}
            spaceId={spaceId}
            onSwitch={(id) => void navigate(orchestratorDestination(id))}
          />
        ) : undefined
      }
    />
  );
}
