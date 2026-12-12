import type { EchoClientState } from "@echo/client-runtime/sync";
import type { ScopedThreadRef, Space, SpaceId } from "@echo/contracts";
import { resolveThreadSpaceId, type SidebarT3Project } from "./scope";

/** Match the sidebar even in a collapsed window, a draft or a direct thread link.
 * A missing Project during navigation must not borrow another machine's membership. */
export function resolveThreadBreadcrumbSpace(
  state: EchoClientState,
  thread: ScopedThreadRef,
  project: Pick<SidebarT3Project, "id" | "environmentId" | "isScratch"> | null | undefined,
  draftOwner?: SpaceId | null,
): Space | null {
  const id =
    draftOwner !== undefined &&
    project?.environmentId === thread.environmentId &&
    !project.isScratch
      ? draftOwner
      : resolveThreadSpaceId(state, { environmentId: thread.environmentId, id: thread.threadId });
  const space = id && state.spaces.get(id);
  return space && space.status === "active" ? space : null;
}
