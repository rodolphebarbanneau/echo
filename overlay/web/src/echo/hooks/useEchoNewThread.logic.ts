import { selectProjectMembers } from "@echo/client-runtime/state/projects";
import type { EchoClientState } from "@echo/client-runtime/sync";
import type { EchoProjectId, EnvironmentId, ProjectId } from "@echo/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { ScopedProjectRef } from "@t3tools/contracts";
import {
  filterWorkT3Projects,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "../sidebar/EchoSidebar.logic";

export type EchoNewThreadPlan =
  | { readonly kind: "project"; readonly projectRef: ScopedProjectRef }
  | { readonly kind: "scratch"; readonly environmentId: EnvironmentId }
  | { readonly kind: "no-environment" };

/**
 * Pure deterministic target resolution for clicking "New thread" anywhere in Echo.
 *
 * Priority:
 * 1. When inside an Echo project with linked live repositories, open a new thread in its primary repo.
 * 2. Otherwise, if a valid default or existing work repository is available, open a thread in it.
 * 3. When ZERO repositories exist (fresh install or brand-new project), immediately open a Scratch
 *    thread — just like T3 Code — instead of blocking the user with "Add a repository first".
 * 4. Only if ZERO environments are connected at all, return `no-environment` so the caller can guide
 *    the user to Settings → Environments.
 */
export function resolveEchoNewThreadPlan(input: {
  readonly state: EchoClientState;
  readonly t3Projects: ReadonlyArray<SidebarT3Project>;
  readonly t3Threads: ReadonlyArray<Pick<SidebarThreadShell, "environmentId" | "id" | "projectId">>;
  readonly activeProjectId: EchoProjectId | null;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly preferredEnvironmentId: EnvironmentId | null;
  readonly scratchWorkspaceRootFor: (environmentId: EnvironmentId | null) => string | null;
  readonly resolveScratchEnvironmentId: (fallback: EnvironmentId | null) => EnvironmentId | null;
  readonly availableEnvironmentIds: ReadonlyArray<EnvironmentId>;
}): EchoNewThreadPlan {
  const scratchRootsByEnv = new Map<string, string>();
  for (const envId of input.availableEnvironmentIds) {
    const root = input.scratchWorkspaceRootFor(envId);
    if (root) scratchRootsByEnv.set(envId, root);
  }

  const workRepos = filterWorkT3Projects(
    input.state,
    input.t3Projects,
    input.t3Threads,
    scratchRootsByEnv,
  );
  const liveRepoKeys = new Set(workRepos.map((p) => `${p.environmentId}:${p.id}`));

  let targetRef: ScopedProjectRef | null = null;

  if (input.activeProjectId !== null) {
    const members = selectProjectMembers(input.state, input.activeProjectId);
    const primaryMember =
      members.find((m) => liveRepoKeys.has(`${m.environmentId}:${m.t3ProjectId}`)) ?? null;
    if (primaryMember) {
      targetRef = scopeProjectRef(primaryMember.environmentId, primaryMember.t3ProjectId);
    }
  } else {
    if (
      input.defaultProjectRef &&
      liveRepoKeys.has(
        `${input.defaultProjectRef.environmentId}:${input.defaultProjectRef.projectId}`,
      )
    ) {
      targetRef = input.defaultProjectRef;
    }

    if (!targetRef) {
      const firstRepo = workRepos[0] ?? null;
      if (firstRepo) {
        targetRef = scopeProjectRef(
          firstRepo.environmentId as EnvironmentId,
          firstRepo.id as ProjectId,
        );
      }
    }
  }

  if (targetRef) {
    return { kind: "project", projectRef: targetRef };
  }

  // No real work repositories exist yet — immediately launch a Scratch thread just like T3 Code.
  const directScratchEnvId = input.resolveScratchEnvironmentId(input.preferredEnvironmentId);
  if (directScratchEnvId !== null) {
    return { kind: "scratch", environmentId: directScratchEnvId };
  }

  // Multi-remote fallback: if multiple remote servers offer scratch, prefer the active Master
  // first, then fall back to the first connected environment offering a scratch workspace root.
  if (
    input.preferredEnvironmentId !== null &&
    input.scratchWorkspaceRootFor(input.preferredEnvironmentId) !== null
  ) {
    return { kind: "scratch", environmentId: input.preferredEnvironmentId };
  }
  for (const envId of input.availableEnvironmentIds) {
    if (input.scratchWorkspaceRootFor(envId) !== null) {
      return { kind: "scratch", environmentId: envId };
    }
  }

  return { kind: "no-environment" };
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
