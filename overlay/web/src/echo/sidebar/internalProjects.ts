import {
  ROOT_ORCHESTRATOR_TITLE,
  SPACE_ORCHESTRATOR_PREFIX,
  WIDGET_BUILDER_PREFIX,
} from "@echo/contracts";

/** Presentation filters only. The native store and direct record lookups remain authoritative. */
interface ProjectIdentity {
  readonly id?: string;
  readonly isScratch?: boolean;
  readonly title: string;
  readonly workspaceRoot: string;
}

export function isInternalProject(project: ProjectIdentity): boolean {
  if (project.isScratch) return false;
  if (project.id?.startsWith("echo_internal_")) return true;
  // Native projects are created under <base-dir>/projects, including in ~/.echo/demo/t3.
  // Reserve only coordination directories. A title alone never makes a repository private.
  const path = project.workspaceRoot.replace(/\\/gu, "/").replace(/\/+$/u, "");
  if (/(?:^|\/)\.echo(?:\/(?:local|demo))?$/iu.test(path)) return true;
  if (
    /(?:^|\/)\.echo\/(?:local\/|demo\/echo\/)?(?:orchestrators|widget-builders)(?:\/|$)/iu.test(
      path,
    )
  ) {
    return true;
  }
  // Existing custom data directories may predate the reserved ID prefix.
  const title = project.title.trim();
  return (
    (/\/orchestrators\/[^/]+$/iu.test(path) &&
      (title === ROOT_ORCHESTRATOR_TITLE || title.startsWith(SPACE_ORCHESTRATOR_PREFIX))) ||
    (/\/widget-builders\/[^/]+$/iu.test(path) && title.startsWith(WIDGET_BUILDER_PREFIX))
  );
}

export function projectKey(environmentId: string, projectId: string) {
  return JSON.stringify([environmentId, projectId]);
}

export function internalProjectKeys(
  projects: ReadonlyArray<
    ProjectIdentity & { readonly environmentId: string; readonly id: string }
  >,
) {
  return new Set(projects.filter(isInternalProject).map((p) => projectKey(p.environmentId, p.id)));
}

export function publicThreads<
  T extends { readonly environmentId: string; readonly projectId: string },
>(threads: readonly T[], hidden: ReadonlySet<string>): readonly T[] {
  return hidden.size === 0
    ? threads
    : threads.filter((thread) => !hidden.has(projectKey(thread.environmentId, thread.projectId)));
}
