import type { EchoClientState } from "@echo/client/sync";
import type { BuiltinWidgetSlug, SpaceId } from "@echo/contracts";
import { type ReactNode, useContext } from "react";
import { UsageAndLimitsWidget } from "./UsageAndLimitsWidget";
import { OrbitBoardEmbedContext } from "./useBoardNavigation";
import { BriefWidget } from "./BriefWidget";
import { BySpaceWidget, GoalsWidget, WhereItWorksWidget, RulesWidget } from "./SpaceWidgets";
import { InProgressWidget, LandedWidget, HandledForYouWidget } from "./ActivityWidgets";
import { PullRequestsWidget, BuildsWidget } from "./RepositoryWidgets";

/** Built-in widgets consume live projections directly. Custom widgets use the sandbox. */
export function BuiltinWidgetContent({
  slug,
  state,
  spaceId,
  hideNewSpaceCta = false,
  optionsMenu,
  embeddedInOrbit,
  onAskOrchestrator,
}: {
  readonly slug: BuiltinWidgetSlug;
  readonly state: EchoClientState;
  readonly spaceId: SpaceId | null;
  readonly hideNewSpaceCta?: boolean | undefined;
  readonly optionsMenu?: ReactNode;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  const parentEmbed = useContext(OrbitBoardEmbedContext);
  const content = (() => {
    switch (slug) {
      case "brief":
        return (
          <BriefWidget
            state={state}
            spaceId={spaceId}
            hideNewSpaceCta={hideNewSpaceCta}
            optionsMenu={optionsMenu}
          />
        );
      case "by_space":
        return <BySpaceWidget state={state} />;
      case "goals":
        return <GoalsWidget state={state} spaceId={spaceId} />;
      case "in_progress":
        return <InProgressWidget state={state} spaceId={spaceId} />;
      case "landed":
        return <LandedWidget state={state} spaceId={spaceId} />;
      case "handled_for_you":
        return <HandledForYouWidget state={state} spaceId={spaceId} />;
      case "pull_requests":
        return <PullRequestsWidget state={state} spaceId={spaceId} />;
      case "builds":
        return <BuildsWidget state={state} spaceId={spaceId} />;
      case "usage_and_limits":
        return <UsageAndLimitsWidget />;
      case "where_it_works":
        return <WhereItWorksWidget state={state} spaceId={spaceId} />;
      case "rules":
        return <RulesWidget state={state} spaceId={spaceId} />;
    }
  })();

  if (embeddedInOrbit === undefined && onAskOrchestrator === undefined) {
    return content;
  }

  const nextOnAsk = onAskOrchestrator ?? parentEmbed.onAskOrchestrator;
  return (
    <OrbitBoardEmbedContext
      value={{
        embeddedInOrbit: embeddedInOrbit ?? parentEmbed.embeddedInOrbit,
        ...(nextOnAsk ? { onAskOrchestrator: nextOnAsk } : {}),
      }}
    >
      {content}
    </OrbitBoardEmbedContext>
  );
}
