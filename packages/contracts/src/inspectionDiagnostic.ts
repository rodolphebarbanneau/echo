import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt } from "./ids.ts";

/** Safe to include in a receipt. Never substitute gateway or provider error text. */
export const InspectionDiagnostic = Schema.Literals([
  "git_index_locked",
  "git_index_unreadable",
  "git_index_check",
  "git_file_access",
  "git_ownership",
  "git_status_failed",
  "git_diff_failed",
  "git_remote_failed",
  "vcs_timeout",
  "vcs_error",
  "timeout",
  "transport",
  "project_missing",
  "access_denied",
  "association_unknown",
  "invalid_snapshot",
  "unverified",
]);
export type InspectionDiagnostic = typeof InspectionDiagnostic.Type;

/** Anonymous facts, never a request, checkout name or machine identifier. */
export const RecentInspectionFailure = Schema.Struct({
  operation: Schema.Literals(["repositories", "tracked_folder", "launch"]),
  diagnostic: InspectionDiagnostic,
  checkedAt: IsoDateTime,
  durationMs: NonNegativeInt,
});
export type RecentInspectionFailure = typeof RecentInspectionFailure.Type;
