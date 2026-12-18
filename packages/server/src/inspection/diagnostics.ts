// oxlint-disable effecttsgo/global-timers -- Bound the same passive read for inventory and dispatch.
import * as Schema from "effect/Schema";
import { inspectionRemedy } from "@echo/contracts";
import { MachineRequestError } from "../fleet/T3Gateway.ts";
import { InspectionError, isInspectionError, type InspectionDiagnostic } from "./types.ts";

const isMachineRequestError = Schema.is(MachineRequestError);

// Inspect only native error envelopes. In particular, do not inspect arbitrary payloads,
// stringify the cause, or use a command, path, provider message or stack as a diagnostic.
function* causes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (!value || typeof value !== "object" || depth > 8) return;
  if (Array.isArray(value)) {
    for (const entry of value) yield* causes(entry, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  yield record;
  for (const key of ["cause", "error", "failure", "defect"]) {
    yield* causes(record[key], depth + 1);
  }
}

function gitStage(operation: unknown, detail: unknown): InspectionDiagnostic {
  switch (operation) {
    case "GitVcsDriver.statusDetails.indexPath":
      return "git_index_check";
    case "GitVcsDriver.statusDetails.status":
      if (detail === "Git index unreadable.") return "git_index_unreadable";
      if (detail === "Git ownership check failed.") return "git_ownership";
      if (detail === "Git file access denied.") return "git_file_access";
      return "git_status_failed";
    case "GitVcsDriver.statusDetails.numstat":
      return "git_diff_failed";
    case "GitVcsDriver.statusDetails.primaryRemoteExists":
      return "git_remote_failed";
    default:
      return "vcs_error";
  }
}

export function inspectionDiagnostic(error: unknown): InspectionDiagnostic {
  if (isInspectionError(error)) {
    if (error.status === "inaccessible") return "access_denied";
    if (error.status === "not_associated") return "project_missing";
    return error.diagnostic ?? "unverified";
  }
  if (isMachineRequestError(error)) return error.reason;
  // Older gateways signal a rejected HTTP read with a fixed, body-free status line.
  if (error instanceof Error && /^T3 server .* returned (401|403)\.$/u.test(error.message))
    return "access_denied";
  let diagnostic: InspectionDiagnostic =
    error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unverified";
  for (const { _tag, operation, detail, code } of causes(error)) {
    // Permission loss invalidates the entire read even alongside a local Git failure.
    if (_tag === "EnvironmentAuthorizationError") return "access_denied";
    // The pinned Git driver uses the same operation when checking for a lock fails.
    // Distinguish only the two known constants. Unknown details remain generic.
    if (
      _tag === "GitCommandError" &&
      operation === "GitVcsDriver.statusDetails.indexPath" &&
      detail === "Git index is locked. Status will resume when the index lock is removed."
    )
      diagnostic = "git_index_locked";
    else if (
      _tag === "VcsProcessTimeoutError" ||
      (_tag === "GitCommandError" && detail === "Git command timed out.")
    )
      diagnostic = "vcs_timeout";
    else if (
      _tag === "GitCommandError" &&
      (diagnostic === "unverified" || diagnostic === "vcs_error")
    )
      diagnostic = gitStage(operation, detail);
    else if (
      (code === "EACCES" || code === "EPERM") &&
      (diagnostic === "git_index_check" || diagnostic === "git_status_failed")
    )
      diagnostic = "git_file_access";
    else if (diagnostic === "unverified") {
      if (_tag === "GitManagerError" || (typeof _tag === "string" && /^Vcs\w+Error$/.test(_tag)))
        diagnostic = "vcs_error";
      else if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") diagnostic = "timeout";
      else if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND")
        diagnostic = "transport";
    }
  }
  return diagnostic;
}

export function inspectionFailure(diagnostic: InspectionDiagnostic): InspectionError {
  return InspectionError.fromStatus(
    diagnostic === "access_denied"
      ? "inaccessible"
      : diagnostic === "project_missing"
        ? "absent"
        : "unverifiable",
    diagnostic === "unverified"
      ? "Echo could not verify this information. Check again later."
      : inspectionRemedy(diagnostic, false),
    diagnostic,
  );
}

export function classifyInspectionError(error: unknown): InspectionError {
  if (isInspectionError(error)) return error;
  return inspectionFailure(inspectionDiagnostic(error));
}

export const INSPECTION_READ_TIMEOUT_MS = 15_000;

export async function boundedInspectionRead<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(inspectionFailure("timeout")), INSPECTION_READ_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
