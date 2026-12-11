import type { AuthEnvironmentScope } from "@t3tools/contracts";
import type {
  EffectPayload,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@echo/contracts";

export interface GatewayThreadShell {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly title: string;
  readonly status: "idle" | "working" | "waiting" | "completed" | "failed" | "cancelled";
  readonly latestRunId: RunId | null;
  readonly branch: string | null;
  readonly pendingRequests: ReadonlyArray<GatewayPendingRequest>;
  readonly updatedAt: string;
}

export interface GatewayPendingRequest {
  readonly requestId: string;
  readonly source: "t3_request" | "t3_workflow";
  readonly kind: "approval" | "input";
  readonly title: string;
  readonly detail: string;
  readonly command?: string;
  readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string; readonly hint?: string }>;
}

export interface GatewayThreadDigest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string;
  readonly latestReply: string;
  readonly pendingRequests: ReadonlyArray<GatewayPendingRequest>;
  readonly changedFiles: ReadonlyArray<{ readonly path: string; readonly additions: number; readonly deletions: number }>;
  readonly pullRequests: ReadonlyArray<{ readonly number: number; readonly title: string; readonly state: string; readonly url: string }>;
}

export interface GatewayPullRequestState {
  readonly number: number;
  readonly repository: string;
  readonly title: string;
  readonly state: "open" | "closed" | "merged";
  readonly headSha: string;
  readonly baseBranch: string;
  readonly url: string;
  readonly checks: ReadonlyArray<{
    readonly name: string;
    readonly status: "ok" | "warn" | "fail" | "pending";
    readonly detail: string;
    readonly url?: string;
  }>;
  readonly allChecksGreen: boolean;
}

export interface GatewayDiffSnapshot {
  readonly repository: string;
  readonly fromBranch: string;
  readonly toBranch: string;
  readonly additions: number;
  readonly deletions: number;
  readonly files: ReadonlyArray<{ readonly path: string; readonly additions: number; readonly deletions: number }>;
  readonly patch: string;
  readonly truncated: boolean;
}

export interface GatewayShellDelta {
  readonly environmentId: EnvironmentId;
  readonly cursor: number;
  readonly threads: ReadonlyArray<GatewayThreadShell>;
}

/**
 * Native T3 Code notification metadata for automated Echo orchestrator wakes (Issue #2).
 * When present, T3 renders a compact borderless system row (`summary`) in the timeline while
 * passing the full structured wake `prompt` to the orchestrator model.
 */
export interface OrchestratorWakeNotification {
  readonly source: "system" | "background_task" | "monitor";
  readonly outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown";
  readonly summary: string;
  readonly detail?: string;
}

/**
 * Clean abstraction over T3 Code worker & Master servers.
 * Implemented by T3GatewayLive in production and FakeT3Gateway in scenario tests.
 */
export interface T3Gateway {
  readonly redeemPairingUrl: (pairingUrl: string) => Promise<{
    readonly environmentId: EnvironmentId;
    readonly endpointUrl: string;
    readonly name: string;
    readonly sessionToken: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly t3Version: string | null;
    readonly capabilities: ReadonlyArray<string>;
  }>;

  readonly createScopedPairingCredential: (input: {
    readonly environmentId: EnvironmentId;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly label: string;
  }) => Promise<{ readonly pairingUrl: string; readonly sessionId: string }>;

  readonly revokeWorkerSession: (
    environmentId: EnvironmentId,
    workerSessionId: string,
    options?: {
      readonly matchLabels?: ReadonlyArray<string>;
    },
  ) => Promise<boolean>;

  readonly revokeCurrentWorkerSession?: (environmentId: EnvironmentId) => Promise<boolean>;

  readonly pollShellDelta: (
    environmentId: EnvironmentId,
    cursor: number,
  ) => Promise<GatewayShellDelta>;

  readonly readThreadDigest: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    maxChars: number,
  ) => Promise<GatewayThreadDigest>;

  readonly readThreadDiff: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId?: RunId,
  ) => Promise<GatewayDiffSnapshot>;

  readonly readPullRequest: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: number,
  ) => Promise<GatewayPullRequestState | null>;

  readonly checkFileExists: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: string,
  ) => Promise<boolean>;

  readonly runApprovedCommand: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    command: string,
    timeoutMs: number,
  ) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;

  readonly executeEffect: (
    effect: EffectPayload,
    t3CommandId: string,
  ) => Promise<{ readonly threadId?: ThreadId; readonly detail?: string }>;

  readonly askSideChat: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly question: string;
  }) => Promise<{ readonly answer: string; readonly sideChatThreadId: ThreadId | null }>;

  readonly ensureMasterOrchestratorThread?: (input: {
    readonly existingThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
  }) => Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>;

  readonly sendMasterOrchestratorWake: (input: {
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title?: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly prompt: string;
    readonly notification?: OrchestratorWakeNotification;
  }) => Promise<{ readonly threadId: ThreadId; readonly runId: RunId }>;
}
