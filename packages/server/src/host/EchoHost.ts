import type {
  AuthEnvironmentScope,
  ModelSelection,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type { EffectPayload, OrchestratorHistoryPage } from "@echo/contracts";
import type {
  GatewayDeletionProbe,
  GatewayDiffSnapshot,
  GatewayPullRequestState,
  GatewayShellDelta,
  GatewayThreadDigest,
  OrchestratorWakeNotification,
} from "../fleet/T3Gateway.ts";

export interface EchoAuthenticatedUser {
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  /** Reachable HTTP(S) origin observed on the incoming RPC request (e.g. a VPS or Tailscale URL). */
  readonly requestOrigin?: string;
}

/**
 * The ONLY contract between `@echo/server` and the Master T3 Code server process.
 * Implemented solely by `overlay/server/src/echo/EchoHostLive.ts`.
 */
export interface EchoHost {
  readonly echoHome: string;
  readonly masterEnvironmentId: EnvironmentId;
  readonly masterLoopbackUrl: string;
  /** Reachable non-loopback URL advertised by Master when configured (e.g. `ECHO_PUBLIC_URL`). */
  readonly masterPublicUrl?: string;
  /** Human-friendly label for the Master host (e.g. `ECHO_MASTER_NAME`, server label, or hostname). */
  readonly masterName?: string;
  /** Real T3 Code server version read from ServerEnvironment descriptor / package metadata. */
  readonly masterVersion?: string;
  /** Includes workspaces registered before internal Projects used reserved IDs. */
  readonly isInternalProject?: (projectId: ProjectId) => Promise<boolean>;
  readonly getMasterLoopbackToken: () => Promise<string>;
  readonly getSecret: (key: string) => Promise<string | null>;
  readonly setSecret: (key: string, value: string) => Promise<void>;
  readonly deleteSecret: (key: string) => Promise<void>;
  /** Reconcile an existing internal Project and its conversations without creating a thread. */
  readonly syncInternalThreadTitle?: (input: {
    readonly workspacePath: string;
    readonly previousWorkspacePath?: string;
    readonly title: string;
    readonly existingThreadId: ThreadId | null;
  }) => Promise<void>;
  /** Registers or updates Echo's loopback MCP server entry for an orchestrator workspace in Master settings (I10). */
  readonly registerOrchestratorMcp: (input: {
    readonly workspacePath: string;
    readonly mcpUrl: string;
    readonly bearerToken: string;
    readonly title?: string;
    readonly existingThreadId?: ThreadId | null;
  }) => Promise<void>;
  /** Issues a dedicated fresh Master pairing credential for an enrolled device (never reuses admin's own session). */
  readonly issueMasterPairingCredential?: (input: {
    readonly label: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly publicBaseUrl?: string;
  }) => Promise<{ readonly pairingUrl: string; readonly sessionId: string }>;
  readonly revokeMasterSession: (
    sessionId: string,
    options?: {
      readonly matchLabels?: ReadonlyArray<string>;
      readonly excludeSessionId?: string;
    },
  ) => Promise<boolean>;
  /** In-process shell snapshot reader for the Master T3 Code server (including pending runtime request details). */
  readonly pollMasterShellDelta?: (
    cursor: number,
    probe?: GatewayDeletionProbe,
    onlyThreadId?: ThreadId,
  ) => Promise<GatewayShellDelta>;
  /** In-process effect execution on Master via OrchestratorV2 / ThreadLaunchService / PullRequestService / GitWorkflowService. */
  readonly executeMasterEffect?: (
    effect: EffectPayload,
    t3CommandId: string,
    workerModel?: ModelSelection | null,
  ) => Promise<{ readonly threadId?: ThreadId; readonly detail?: string }>;
  /** Read rotated conversations from the existing Master workspace without starting a thread. */
  readonly listMasterOrchestratorHistory?: (input: {
    readonly workspacePath: string;
    readonly currentThreadId: ThreadId | null;
    readonly cursor: string | null;
  }) => Promise<OrchestratorHistoryPage>;
  /** Ensures a T3 project + thread exist on Master for an Echo orchestrator workspace. */
  readonly ensureMasterOrchestratorThread?: (input: {
    readonly workspacePath: string;
    readonly title: string;
    readonly existingThreadId: ThreadId | null;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
  }) => Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>;
  /** Dispatches `thread.model-selection.set` on an existing Master orchestrator thread. */
  readonly setMasterOrchestratorModelSelection?: (input: {
    readonly threadId: ThreadId;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
  }) => Promise<void>;
  /** Ensures the Master orchestrator thread exists and dispatches a turn prompt into it. */
  readonly sendMasterOrchestratorMessage?: (input: {
    readonly threadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly prompt: string;
    readonly notification?: OrchestratorWakeNotification;
  }) => Promise<{ readonly threadId: ThreadId; readonly runId: RunId | null }>;
  /** In-process thread digest reader for Master. */
  readonly readMasterThreadDigest?: (
    threadId: ThreadId,
    maxChars: number,
  ) => Promise<GatewayThreadDigest>;
  /** In-process thread diff reader for Master. */
  readonly readMasterThreadDiff?: (
    threadId: ThreadId,
    runId?: RunId,
  ) => Promise<GatewayDiffSnapshot>;
  /** In-process pull request state reader for Master. */
  readonly readMasterPullRequest?: (
    projectId: ProjectId,
    pullRequestNumber: number,
  ) => Promise<GatewayPullRequestState | null>;
  /** In-process workspace file existence check for Master. */
  readonly checkMasterFileExists?: (projectId: ProjectId, relativePath: string) => Promise<boolean>;
}
