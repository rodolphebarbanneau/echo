import type { EnvironmentId, SpaceId } from "@echo/contracts";
import type { SidebarT3Project } from "./scope";
import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  isScratchProject,
  openCommandPalette,
} from "../t3";

/** Capture the initiating Space, which can differ from the route behind Settings. */
export function openAddProject(spaceId: SpaceId | null) {
  if (spaceId === null) return openCommandPalette({ open: "add-project" });
  if (isCommandPaletteMounted()) dispatchCommandPalette({ _tag: "OpenAddProject", spaceId });
}

/** The native picker owns environment, checkout, scratch and draft selection. */
export function startNewThread() {
  openCommandPalette({ open: "new-thread-in" });
}

export function buildScratchRootsByEnvironment(
  serverConfigs: ReadonlyMap<
    EnvironmentId,
    { readonly scratchWorkspaceRoot?: string | null } | undefined
  >,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [envId, config] of serverConfigs) {
    if (config?.scratchWorkspaceRoot) {
      map.set(envId, config.scratchWorkspaceRoot);
    }
  }
  return map;
}

export function isT3ProjectScratch(
  project: Pick<SidebarT3Project, "environmentId" | "workspaceRoot">,
  scratchRootsByEnv: ReadonlyMap<string, string>,
): boolean {
  const scratchRoot = scratchRootsByEnv.get(project.environmentId);
  return isScratchProject({ workspaceRoot: project.workspaceRoot }, scratchRoot);
}
