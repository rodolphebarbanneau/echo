import {
  isProjectFileLocation,
  type FileAccessPolicy,
  type FileLocation,
  type ProjectAccess,
} from "@echo/contracts";

export type AccessMode = "off" | "locations" | "whole";
export const locationLimit = 32;

export function accessMode(policy: FileAccessPolicy): AccessMode {
  return policy.wholeProject ? "whole" : policy.locations.length ? "locations" : "off";
}

export function grantUnavailable(access: ProjectAccess): string | null {
  if (!access.user.canManage) return "A workspace administrator can change file access.";
  if (!access.user.canReadFiles)
    return "You need file read permission on the workspace to grant access.";
  if (!access.machine.connected) return "Reconnect the machine before granting access.";
  if (!access.machine.canReadFiles)
    return "In Settings → Environments, choose Edit permissions and enable Read project files.";
  if (!access.machine.fileReaderAvailable) return access.orchestrator.reason;
  if (!access.machine.canInspect || !access.workspaceRoot)
    return "The current project folder could not be verified. Check the machine connection and permissions.";
  return null;
}

export function locationProblem(
  path: string,
  locations: readonly FileLocation[],
  workspaceRoot?: string | null,
): string | null {
  if (locations.length >= locationLimit) return "You can allow up to 32 files and folders.";
  if (!isProjectFileLocation(path, workspaceRoot ?? ""))
    return "Use a relative path with forward slashes. Protected files, wildcards and parent paths are excluded.";
  if (locations.some((item) => item.path === path)) return "This location is already listed.";
  return null;
}

/** A missing root or an incomplete selection is never interpreted as a revocation. */
export function prepareFileAccess(
  access: ProjectAccess,
  mode: AccessMode,
  locations: readonly FileLocation[],
  pendingPath: string,
) {
  if (!access.user.canManage) return null;
  const expectedRevision = access.revision;
  if (mode === "off")
    return accessMode(access.policy) === "off"
      ? null
      : {
          expectedRevision,
          workspaceRoot: null,
          projectCreatedAt: null,
          policy: { wholeProject: false, locations: [] },
        };
  if (grantUnavailable(access) || !access.workspaceRoot || !access.projectCreatedAt) return null;
  if (
    mode === "locations" &&
    (pendingPath ||
      !locations.length ||
      locations.length > locationLimit ||
      locations.some(
        (location) => !isProjectFileLocation(location.path, access.workspaceRoot ?? ""),
      ) ||
      new Set(locations.map(({ path }) => path)).size !== locations.length)
  )
    return null;
  const policy = {
    wholeProject: mode === "whole",
    locations: mode === "locations" ? locations : [],
  };
  const rootMatches =
    access.approvedRoot === access.workspaceRoot ||
    (access.source === "default" && access.approvedRoot === null);
  if (
    access.orchestrator.status === "available" &&
    rootMatches &&
    access.policy.wholeProject === policy.wholeProject &&
    access.policy.locations.length === policy.locations.length &&
    policy.locations.every(
      ({ path, kind }, index) =>
        path === access.policy.locations[index]?.path &&
        kind === access.policy.locations[index]?.kind,
    )
  )
    return null;
  return {
    expectedRevision,
    workspaceRoot: access.workspaceRoot,
    projectCreatedAt: access.projectCreatedAt,
    policy,
  };
}
