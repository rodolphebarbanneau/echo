import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts";
import {
  isProjectCredentialFile,
  isProjectFileLocation as validLocation,
  isProtectedProjectRoot,
  FileAccessPolicy,
  type EnvironmentId,
  type ProjectId,
  type SpaceId,
  type ProjectAccess,
} from "@echo/contracts";
import { is } from "effect/Schema";
import type { EchoAuthenticatedUser } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { boundedInspectionRead, classifyInspectionError } from "./diagnostics.ts";
import { isInspectionError, InspectionError, type InspectionSource } from "./types.ts";

export { classifyInspectionError, inspectionDiagnostic } from "./diagnostics.ts";

export interface ProjectTarget {
  readonly spaceId: SpaceId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export const noFileAccess: FileAccessPolicy = { wholeProject: false, locations: [] };

const isFileAccessPolicy = is(FileAccessPolicy);

export function validPolicy(value: unknown, workspaceRoot?: string): value is FileAccessPolicy {
  return (
    isFileAccessPolicy(value) &&
    (!value.wholeProject || value.locations.length === 0) &&
    value.locations.every(({ path }) => validLocation(path, workspaceRoot)) &&
    new Set(value.locations.map(({ path }) => path)).size === value.locations.length
  );
}

// A legacy allowlist can contain a login file that used to be selectable.
// Remove only that entry. Never turn a malformed policy into a whole-project grant.
function effectivePolicy(value: unknown, workspaceRoot: string | null): FileAccessPolicy {
  if (!isFileAccessPolicy(value)) return noFileAccess;
  const policy = value.wholeProject
    ? value
    : {
        ...value,
        locations: value.locations.filter(
          ({ path }) => !isProjectCredentialFile(path, workspaceRoot ?? ""),
        ),
      };
  return validPolicy(policy) ? policy : noFileAccess;
}

export function machineAccess(store: OrchestrationStore, target: ProjectTarget) {
  const env = store.fleet.getEnvironment(target.environmentId);
  return {
    connected: env?.status === "connected",
    canReadFiles: env?.role === "master" || !!env?.scopes.includes(AuthFilesystemReadScope),
    canInspect: env?.role === "master" || !!env?.scopes.includes(AuthOrchestrationReadScope),
  };
}

export async function inspectMember(
  store: OrchestrationStore,
  gateway: T3Gateway,
  target: ProjectTarget,
  request?: object,
): Promise<InspectionSource> {
  const { spaceId, environmentId, projectId } = target;
  if (!store.hasSpaceProject(spaceId, environmentId, projectId))
    throw InspectionError.fromStatus("not_associated", "This Project is not linked to the Space.");
  const env = store.fleet.getEnvironment(environmentId);
  if (
    !env ||
    env.status === "removed" ||
    env.status === "revocation_pending" ||
    env.status === "auth_failed" ||
    !machineAccess(store, target).canInspect ||
    store.getSpace(spaceId)?.status !== "active"
  )
    throw InspectionError.fromStatus(
      "inaccessible",
      "The Space or machine does not allow inspection.",
    );
  if (env.status !== "connected" || !gateway.openInspection)
    throw InspectionError.fromStatus(
      "unverifiable",
      "The machine is unavailable. Reconnect it to verify the Project.",
      "transport",
    );
  if (/^echo_(internal|helper)_/u.test(projectId))
    throw InspectionError.fromStatus("inaccessible", "Internal Projects cannot be inspected.");
  // An unlink and relink in the same millisecond can keep the same addedAt.
  // Each new link has a fresh revision, including links without file access.
  const revision = store.getFileAccess(spaceId, environmentId, projectId)?.revision;
  const source = await boundedInspectionRead(
    gateway.openInspection(spaceId, environmentId, projectId, request),
  );
  const ensureCurrent = () => {
    if (
      !store.hasSpaceProject(spaceId, environmentId, projectId) ||
      store.getFileAccess(spaceId, environmentId, projectId)?.revision !== revision ||
      !machineAccess(store, target).canInspect
    )
      throw InspectionError.fromStatus(
        "inaccessible",
        "Project access changed during this inspection.",
      );
    source.ensureCurrent();
  };
  ensureCurrent();
  if (isProtectedProjectRoot(source.project.workspaceRoot))
    return {
      ...source,
      ensureCurrent,
      fileSupportError: InspectionError.fromStatus(
        "inaccessible",
        "This Project is inside a protected folder.",
      ),
    };
  return { ...source, ensureCurrent };
}

export async function inspectFileSource(
  store: OrchestrationStore,
  gateway: T3Gateway,
  target: ProjectTarget,
) {
  const source = await inspectMember(store, gateway, target);
  if (source.fileSupportError) return source;
  const fileSupportError = machineAccess(store, target).canReadFiles
    ? await source.checkFileSupport().catch(classifyInspectionError)
    : undefined;
  source.ensureCurrent();
  return fileSupportError ? { ...source, fileSupportError } : source;
}

export function inspectFileAccess(
  store: OrchestrationStore,
  target: ProjectTarget,
  source: InspectionSource | InspectionError,
  relativePath?: string,
) {
  const { spaceId, environmentId, projectId } = target;
  const grant = store.getFileAccess(spaceId, environmentId, projectId);
  const explicit = grant?.explicit ?? true;
  const policy = grant ? effectivePolicy(grant.policy, grant.workspaceRoot) : noFileAccess;
  const scopes = machineAccess(store, target);
  const machine = {
    ...scopes,
    fileReaderAvailable:
      scopes.canReadFiles && !isInspectionError(source) && !source.fileSupportError,
  };
  const denied = (reason: string) => ({ status: "inaccessible" as const, reason });
  const result = (): ProjectAccess["orchestrator"] => {
    if (isInspectionError(source)) return { status: source.status, reason: source.message };
    if (source.fileSupportError)
      return { status: source.fileSupportError.status, reason: source.fileSupportError.message };
    if (
      (explicit && !grant?.workspaceRoot) ||
      (!policy.wholeProject && policy.locations.length === 0)
    )
      return denied("File access is off for this Project.");
    if (!machine.canReadFiles)
      return denied("Enable Read project files in Settings → Environments for this machine.");
    if (
      grant?.workspaceRoot &&
      (grant.workspaceRoot !== source.project.workspaceRoot ||
        grant.projectCreatedAt !== source.createdAt)
    )
      return denied("The Project or its folder changed. Review access for the current Project.");
    if (
      relativePath !== undefined &&
      (!validLocation(relativePath, source.project.workspaceRoot) ||
        (!policy.wholeProject &&
          !policy.locations.some(({ path, kind }) =>
            kind === "file" ? relativePath === path : relativePath.startsWith(path + "/"),
          )))
    )
      return denied(
        policy.wholeProject
          ? "This path is protected or not a valid Project-relative path."
          : "This path is outside the approved locations or is protected.",
      );
    return {
      status: "available",
      reason: explicit
        ? policy.wholeProject
          ? "Read-only access across this Project (protected paths excluded). File availability is checked on each read."
          : "Read-only access within the approved locations. File availability is checked on each read."
        : "Read-only access to this linked Project by default (protected paths excluded). Turn off or narrow access in File access.",
    };
  };
  return { grant, policy, explicit, machine, orchestrator: result() };
}

export function canGrantFileAccess(user: EchoAuthenticatedUser): boolean {
  return (
    user.scopes.includes(AuthAccessWriteScope) &&
    user.scopes.includes(AuthOrchestrationReadScope) &&
    user.scopes.includes(AuthFilesystemReadScope)
  );
}

export function userAccess(user: EchoAuthenticatedUser) {
  return {
    canManage: user.scopes.includes(AuthAccessWriteScope),
    canReadFiles: user.scopes.includes(AuthFilesystemReadScope),
    canOperate: user.scopes.includes(AuthOrchestrationOperateScope),
  };
}
