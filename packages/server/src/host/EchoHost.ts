// The T3 process adapter for the workspace host. Existing RPC and storage contracts
// use master for this environment and worker for a linked execution machine.
// A worker thread is a delegated agent running on either kind of machine.
import type {
  AuthEnvironmentScope,
  ModelSelection,
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import type {
  ActionLocale,
  EffectPayload,
  OrchestratorHistoryPage,
  OrchestratorProfile,
  SpaceId,
} from "@echo/contracts";
import type { AssistanceBrowserStatus } from "../engine/assistanceDiagnostics.ts";
import type {
  CheckoutGuard,
  GatewayDeletionProbe,
  GatewayDiffSnapshot,
  GatewayPullRequestState,
  GatewayRunQuery,
  GatewayShellDelta,
  GatewayThreadShell,
  GatewayThreadDigest,
  GatewayWorkerRun,
  OrchestratorWakeNotification,
} from "../fleet/T3Gateway.ts";

export interface EchoAuthenticatedUser {
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  /** Reachable HTTP(S) origin observed on the incoming RPC request (e.g. a VPS or Tailscale URL). */
  readonly requestOrigin?: string;
  /** Socket provenance established at the native HTTP boundary, never by the client. */
  readonly directLoopback?: boolean;
}

/** Trusted native adapter input. Neither thread identity nor the active run comes from MCP arguments. */
export interface EchoProviderSession {
  readonly threadId: ThreadId;
  readonly providerInstanceId: string;
  readonly providerSessionId: string;
  readonly clarification: boolean;
  readonly activeRun: () => Promise<RunId | null>;
  /** Language of the user's native composer message in this exact turn. */
  readonly readUserLocale?: (runId: RunId) => Promise<ActionLocale | null>;
}

export interface EchoSessionLease {
  readonly token: string;
  readonly revoke: () => void;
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
  /** Register a capability issuer in the Master process. No bearer is stored in a Project or workspace. */
  readonly registerOrchestratorMcp: (input: {
    readonly workspacePath: string;
    readonly mcpUrl: string;
    readonly scope: "space" | "root" | "widget";
    readonly brief: () => string;
    /** Resolve the linked Action when the first question comes from the native composer. */
    readonly clarificationContext?: (threadId: ThreadId) => string | null;
    readonly issue: (session: EchoProviderSession) => EchoSessionLease;
    readonly title?: string;
    readonly existingThreadId?: ThreadId | null;
  }) => Promise<void>;
  readonly interruptMasterRun?: (threadId: ThreadId, runId: RunId) => Promise<void>;
  readonly stopMasterThread?: (
    threadId: ThreadId,
    commandId: string,
    checkOwner?: () => void,
    heldOnly?: boolean,
  ) => Promise<number | void>;
  /** Implement only with an authorized, isolated classifier with no tools or coordination credentials. */
  readonly analyzeWorkerReport?: (input: {
    readonly spaceId: SpaceId;
    readonly evidence: string;
    readonly signal: AbortSignal;
  }) => Promise<unknown>;
  /** Validate a profile and resolve Automatic or legacy traits on the Master without starting a thread. */
  readonly resolveOrchestratorProfile?: (profile: OrchestratorProfile) => Promise<ModelSelection>;
  readonly ensureHelperProject?: (spaceId: SpaceId) => Promise<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }>;
  /** Run a clarification on the Master without attaching to, steering or authorizing its parent. */
  readonly clarify?: (input: {
    readonly parentThreadId: ThreadId;
    readonly actionId: string;
    readonly modelSelection?: ModelSelection;
    /** The server's last verified fork, never an id supplied by the caller. */
    readonly linkedThreadId: ThreadId | null;
    readonly context: string;
    readonly question?: string;
    /** Recheck the Action after native lookups, immediately before creating a fork. */
    readonly beforeFork?: (threadId: ThreadId) => void;
    /** Register the fork just before dispatch. Release on native acknowledgement, before waiting for a reply. */
    readonly onReady?: (threadId: ThreadId) => () => void;
  }) => Promise<{ readonly threadId: ThreadId; readonly answer: string }>;
  /** Issues a dedicated fresh Master pairing credential for an enrolled device (never reuses admin's own session). */
  readonly issueMasterPairingCredential?: (input: {
    readonly label: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly subject?: string;
    readonly publicBaseUrl?: string;
  }) => Promise<{
    readonly pairingUrl: string;
    readonly sessionId: string;
    readonly expiresAt?: string;
  }>;
  readonly revokeMasterSession: (
    sessionId: string,
    options?: {
      readonly subject?: string;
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
  readonly setMasterWorkerRuntimeMode?: (
    shell: GatewayThreadShell,
    runtimeMode: RuntimeMode,
    commandId: string,
    ensureCurrent: () => void,
  ) => Promise<void>;
  /** In-process effect execution on Master via OrchestratorV2 / ThreadLaunchService / PullRequestService / GitWorkflowService. */
  readonly checksBeforeWorkerDispatch?: boolean;
  readonly executeMasterEffect?: (
    effect: EffectPayload,
    t3CommandId: string,
    workerModel?: ModelSelection | null,
    ensureRunning?: CheckoutGuard,
    targetThreadId?: ThreadId,
  ) => Promise<{ readonly threadId?: ThreadId; readonly runId?: RunId; readonly detail?: string }>;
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
    readonly options?: ModelSelection["options"];
  }) => Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>;
  /** Resolve the account chosen for an automatic conversation without creating a new one. */
  readonly readMasterOrchestratorModelSelection?: (
    threadId: ThreadId,
  ) => Promise<ModelSelection | null>;
  /** Applies a model or provider change to an existing Master orchestrator thread. */
  readonly setMasterOrchestratorModelSelection?: (input: {
    readonly threadId: ThreadId;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
  }) => Promise<void>;
  /** Ensures the Master orchestrator thread exists and dispatches a turn prompt into it. */
  readonly sendMasterOrchestratorMessage?: (input: {
    readonly ensureRunning?: () => void;
    readonly threadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
    readonly prompt: string;
    readonly notification?: OrchestratorWakeNotification;
  }) => Promise<{ readonly threadId: ThreadId; readonly runId: RunId | null }>;
  /** In-process thread digest reader for Master. */
  readonly readMasterThreadDigest?: (
    threadId: ThreadId,
    maxChars: number,
    runId?: RunId,
    offset?: number,
  ) => Promise<GatewayThreadDigest>;
  readonly readMasterWorkerRuns?: (
    query: GatewayRunQuery,
  ) => Promise<ReadonlyArray<GatewayWorkerRun>>;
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
  /** In-process live viewer status check for an exact supervised assistance helper on Master. */
  readonly readMasterSupervisedBrowserStatus?: (
    threadId: ThreadId,
  ) => Promise<AssistanceBrowserStatus>;
}
