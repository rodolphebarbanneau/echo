import { AuthSourceControlWriteScope } from "@t3tools/contracts";

export type SourceControlFailure = "access" | "source_control" | "remote_rights";

// Local T3 errors carry the tag directly. A worker returns the same tagged
// error inside an RPC exit cause. Provider prose is never proof of a denial.
export function sourceControlFailure(error: unknown, depth = 0): SourceControlFailure | undefined {
  if (!error || typeof error !== "object" || depth > 8) return;
  if (Array.isArray(error)) {
    for (const entry of error) {
      const problem = sourceControlFailure(entry, depth + 1);
      if (problem) return problem;
    }
    return;
  }
  const cause = error as Record<string, unknown>;
  switch (cause._tag) {
    case "EnvironmentAuthorizationError":
      return cause.requiredScope === AuthSourceControlWriteScope ? "source_control" : "access";
    case "GitCommandError":
      if (cause.reason === "authentication_failed" || cause.reason === "push_rejected_by_remote")
        return "remote_rights";
      break;
    case "SourceControlProviderError":
    case "PullRequestProviderError":
      if (cause.reason === "forbidden" || cause.reason === "unauthenticated")
        return "remote_rights";
      break;
  }
  return (
    sourceControlFailure(cause.error, depth + 1) ??
    sourceControlFailure(cause.failure, depth + 1) ??
    sourceControlFailure(cause.cause, depth + 1)
  );
}
