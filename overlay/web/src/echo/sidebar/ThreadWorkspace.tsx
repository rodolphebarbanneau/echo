import type { ScopedThreadRef } from "@echo/contracts";
import { useOptionalEcho } from "../EchoProvider";
import { SpaceSettingsButton, WorkspaceIdentity } from "../components/WorkspacePath";
import { intentFor, useDraftIntents } from "./draftAssignment";
import { WorkspaceBreadcrumbSeparator } from "../t3";
import { resolveThreadBreadcrumbSpace } from "./threadBreadcrumbScope";
import type { SidebarT3Project } from "./scope";

/** Native ChatHeader retains the Project launcher, parent links and editable thread title. */
export function ThreadWorkspace({
  thread,
  project,
  settings = false,
}: {
  readonly thread: ScopedThreadRef;
  readonly project: Pick<SidebarT3Project, "id" | "environmentId" | "isScratch"> | null;
  readonly settings?: boolean;
}) {
  const echo = useOptionalEcho();
  const draft = useDraftIntents((s) =>
    intentFor(s.drafts, echo?.activeMasterEnvironmentId ?? null, thread),
  );
  if (!echo) return null;
  const space = resolveThreadBreadcrumbSpace(echo.state, thread, project, draft?.spaceId);
  if (!space) return null;
  if (settings) return <SpaceSettingsButton space={space} />;
  return (
    <>
      <WorkspaceIdentity space={space} />
      <WorkspaceBreadcrumbSeparator />
    </>
  );
}
