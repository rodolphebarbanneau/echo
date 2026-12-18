import * as Schema from "effect/Schema";

/** Safe to include in a receipt. Never substitute gateway or provider error text. */
export const InspectionDiagnostic = Schema.Literals([
  "git_index_locked",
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
