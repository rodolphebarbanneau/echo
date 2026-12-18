import type { AuthEnvironmentScope, ModelSelection, ThreadGroup } from "@t3tools/contracts";
import type {
  ActionStep,
  CommandVerificationResult,
  CommandVerifierConfig,
  EffectPayload,
  EnvironmentId,
  MachineOptionalScopes,
  ProjectId,
  RunId,
  RuntimeMode,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import type { AssistanceBrowserStatus } from "../engine/assistanceDiagnostics.ts";

/** Project fields returned by either the native service or the remote inventory. */
export type CheckoutGuard = (project?: {
  readonly workspaceRoot?: unknown;
  readonly createdAt?: unknown;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
  readonly title?: unknown;
}) => void;

export interface NativeThreadIdentity {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly createdAt?: string;
}

export interface GatewayThreadShell extends NativeThreadIdentity {
  readonly runtimeMode?: RuntimeMode;
  readonly group?: ThreadGroup | null;
  readonly title: string;
  readonly status: "idle" | "working" | "waiting" | "completed" | "failed" | "cancelled";
  readonly latestRunId: RunId | null;
  readonly latestRunStopRequested?: boolean;
  readonly nativeStatus?: string;
  readonly activeRunId?: RunId | null;
  readonly latestReply?: string;
  readonly hasPendingWork?: boolean;
  readonly hasStopTargets?: boolean;
  readonly mayHaveHeldRuns?: boolean;
  readonly settled?: boolean;
  readonly branch: string | null;
  readonly pendingRequests: ReadonlyArray<GatewayPendingRequest>;
  /** False means the gateway could read only part of the pending set. */
  readonly pendingRequestsComplete?: boolean;
  readonly parentThreadId?: ThreadId;
  readonly runningSubagentCount?: number;
  readonly startedAt?: string;
  readonly failure?: string;
  readonly completedAt?: string;
  readonly updatedAt: string;
}

export interface GatewayStopOptions {
  readonly heldOnly: boolean;
  readonly polledSession: {
    readonly endpointUrl: string;
    readonly sessionSecretRef: string;
  } | null;
}

export interface GatewayRunCursor {
  readonly runId: RunId;
  readonly ordinal: number | null;
  readonly resultDigest?: string | null;
}

export interface GatewayRunQuery {
  readonly threadId: ThreadId;
  /** Scope returned by the shell which triggered this read, including explicit null. */
  readonly projectId?: ProjectId | null;
  readonly through: RunId;
  readonly after: GatewayRunCursor | null;
  /** Echo-created workers have no unrelated history prior to delegation. */
  readonly fromStart?: boolean;
  /** Inclusive first run of newly adopted work. Never import personal history. */
  readonly adoptRunId?: RunId;
  /** Inclusive native ordinal range for independent source repairs. */
  readonly firstOrdinal?: number;
  readonly lastOrdinal?: number;
  readonly fullHistory?: boolean;
}

export type WorkerCaptureState = "missing" | "empty" | "unavailable" | "truncated" | "complete";

export interface GatewayWorkerRun {
  readonly runId: RunId;
  /** Exact native launch/dispatch correlation. Never infer this from run order. */
  readonly userMessageId?: string;
  readonly status: "completed" | "failed" | "cancelled";
  readonly ordinal: number;
  readonly completedAt: string | null;
  readonly requestedAt?: string;
  readonly nativeStatus?: string;
  readonly nativeOutput?: unknown;
  readonly nativeOutputOmitted?: boolean;
  readonly nativeOutputPending?: boolean;
  readonly captureState?: WorkerCaptureState;
  readonly sourceDigest?: string;
  readonly totalChars?: number;
  readonly stopActor?: string;
  readonly latestReply: string;
  readonly replyTruncated: boolean;
  readonly resultDigest: string | null;
  readonly failure?: string;
}

export interface GatewayPendingRequest {
  readonly requestId: string;
  readonly runId?: RunId;
  readonly supportsFeedback?: boolean;
  readonly subagentId?: string;
  readonly incomplete?: boolean;
  readonly backgroundTask?: boolean;
  readonly userOnly?: boolean;
  /** Native-only forms, unlike private requests, need not contain sensitive data. */
  readonly nativeOnly?: boolean;
  readonly steps?: ReadonlyArray<ActionStep>;
  readonly source: "t3_request" | "t3_workflow";
  readonly kind: "approval" | "input";
  readonly title: string;
  readonly detail: string;
  readonly command?: string;
  readonly options?: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly hint?: string;
  }>;
}

export interface GatewayThreadDigest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string;
  readonly latestReply: string;
  readonly runId?: RunId | null;
  readonly nextOffset?: number | null;
  readonly totalChars?: number;
  readonly truncated?: boolean;
  readonly pendingRequests: ReadonlyArray<GatewayPendingRequest>;
  readonly changedFiles: ReadonlyArray<{
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  readonly pullRequests: ReadonlyArray<{
    readonly number: number;
    readonly title: string;
    readonly state: string;
    readonly url: string;
  }>;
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
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  readonly patch: string;
  readonly truncated: boolean;
}

export interface GatewayNativeReferences {
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly threadIds: ReadonlyArray<ThreadId>;
}

export interface GatewayDeletionProbe extends GatewayNativeReferences {
  readonly afterSequence: number;
  readonly offset: number;
}

export interface GatewayShellDelta {
  /** Positive deletion records only. Shell snapshots can omit live or archived rows. */
  readonly deletions?: GatewayNativeReferences;
  readonly retryReplay?: boolean;
  readonly environmentId: EnvironmentId;
  readonly cursor: number;
  readonly threads: ReadonlyArray<GatewayThreadShell>;
  /** Archived identities participate in assignment, never in the worker event stream. */
  readonly archivedThreads?: ReadonlyArray<NativeThreadIdentity>;
}

/**
 * Native T3 Code notification metadata for automated Echo orchestrator wakes.
 * When present, T3 renders a compact borderless system row (`summary`) in the timeline while
 * passing the full structured wake `prompt` to the orchestrator model.
 */
export interface OrchestratorWakeNotification {
  readonly source: "system" | "background_task" | "monitor";
  readonly outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown";
  readonly summary: string;
  readonly detail?: string;
}

/** Transport failure before a typed T3 result. Keep RPC exit causes separate. */
export class MachineRequestError extends Schema.TaggedError<MachineRequestError>()(
  "MachineRequestError",
  {
    reason: Schema.Literals(["access_denied", "timeout", "transport"]),
    message: Schema.String,
  },
) {}

/** Only adapters that know the command never reached their send boundary may
 * report this. A disconnect or timeout by itself proves nothing about delivery. */
export class WorkerNotDeliveredError extends Schema.TaggedError<WorkerNotDeliveredError>()(
  "WorkerNotDeliveredError",
  { message: Schema.String },
) {}

export type WorkerCommand = Extract<EffectPayload, { kind: "send_message" | "launch_thread" }>;

/**
 * Raised by `sendMasterOrchestratorWake` only when the prompt provably never reached the
 * orchestrator thread. Any other failure leaves delivery unknown, and an unknown delivery is
 * never sent twice. Hosts may throw this class or any error carrying the same marker.
 */
export class WakeNotDeliveredError extends Schema.TaggedError<
  WakeNotDeliveredError,
  { readonly brand: unique symbol }
>()("WakeNotDeliveredError", { message: Schema.String }) {
  readonly wakeDelivery = "not_delivered";
}

/** Structural, so a host bundled with another copy of this module is still recognised. */
export function isWakeNotDelivered(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "wakeDelivery" in error &&
    error.wakeDelivery === "not_delivered"
  );
}

/**
 * Clean abstraction over T3 Code worker & Master servers.
 * Implemented by T3GatewayLive in production and FakeT3Gateway in scenario tests.
 */
export interface T3Gateway {
  readonly openInspection?: (
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    request?: object,
  ) => Promise<import("../inspection/types.ts").InspectionSource>;
  readonly redeemPairingUrl: (
    pairingUrl: string,
    expectedEnvironmentId?: EnvironmentId,
    additionalScopes?: MachineOptionalScopes,
  ) => Promise<{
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
  }) => Promise<{
    readonly pairingUrl: string;
    readonly sessionId: string;
    readonly expiresAt?: string;
  }>;

  readonly revokeMachineSession: (
    environmentId: EnvironmentId,
    workerSessionId: string,
    options?: {
      readonly matchLabels?: ReadonlyArray<string>;
    },
  ) => Promise<boolean>;

  readonly revokeCurrentWorkerSession?: (environmentId: EnvironmentId) => Promise<boolean>;
  readonly revokeRetiredCredential?: (
    endpointUrl: string,
    token: string,
    environmentId: EnvironmentId,
  ) => Promise<boolean>;

  readonly pollShellDelta: (
    environmentId: EnvironmentId,
    cursor: number,
    probe?: GatewayDeletionProbe,
    onlyThreadId?: ThreadId,
  ) => Promise<GatewayShellDelta>;

  readonly readThreadDigest: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    maxChars: number,
    runId?: RunId,
    offset?: number,
  ) => Promise<GatewayThreadDigest>;

  /** Scoped, leak-free viewer status for an exact supervised assistance helper. */
  readonly readSupervisedBrowserStatus?: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    signal?: AbortSignal,
  ) => Promise<AssistanceBrowserStatus>;

  /** Optional for older test and embedded adapters. Results are ordered oldest first. */
  readonly readWorkerRuns?: (
    environmentId: EnvironmentId,
    query: GatewayRunQuery,
  ) => Promise<ReadonlyArray<GatewayWorkerRun>>;

  readonly stopManagedThread?: (
    shell: GatewayThreadShell,
    commandId: string,
    ensureCurrent: () => void,
    options?: GatewayStopOptions,
  ) => Promise<number | void>;

  /** An explicit human choice on an existing managed worker, never available to model tools. */
  readonly setWorkerRuntimeMode?: (
    shell: GatewayThreadShell,
    runtimeMode: RuntimeMode,
    commandId: string,
  ) => Promise<void>;

  /** Explicit human operations on a remote worker. Not exposed to model tools. */
  readonly controlRemoteWorker?: (
    shell: GatewayThreadShell,
    operation: "guidance" | "stop" | "archive",
    commandId: string,
    message?: string,
  ) => Promise<void>;

  readonly readThreadDiff: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId?: RunId,
  ) => Promise<GatewayDiffSnapshot>;

  /**
   * `null` is a positive answer: the host confirmed that no such pull request exists.
   * Rejects when the worker, project, repository or host could not be read. A caller
   * must never treat a rejection as evidence about the pull request.
   */
  readonly readPullRequest: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: number,
  ) => Promise<GatewayPullRequestState | null>;

  /**
   * `false` is a positive answer: the workspace was read and the file is absent.
   * Rejects when the worker, project or workspace could not be read.
   */
  readonly checkFileExists: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: string,
  ) => Promise<boolean>;

  /** Aborting the signal stops the command and its process tree. */
  readonly runApprovedCommand: (
    config: CommandVerifierConfig,
    signal?: AbortSignal,
  ) => Promise<CommandVerificationResult>;

  readonly executeEffect: (
    effect: EffectPayload,
    t3CommandId: string,
    workerModel?: ModelSelection | null,
    spaceId?: SpaceId | null,
    /** A human denial may proceed only under the same pause it was approved under. */
    denialPauseId?: string | null,
    /** Recheck a verified launch after asynchronous provider and connection reads. */
    ensureCheckout?: CheckoutGuard,
    /** Journaled recovery destination. The initial message ID derives from t3CommandId. */
    targetThreadId?: ThreadId,
  ) => Promise<{ readonly threadId?: ThreadId; readonly runId?: RunId; readonly detail?: string }>;

  /** Read an exact command at its original destination. Never submit or repeat it.
   * Absence of a match leaves the command uncertain. */
  readonly readWorkerCommand?: (
    spaceId: SpaceId,
    effect: WorkerCommand,
    t3CommandId: string,
    targetThreadId: ThreadId,
  ) => Promise<{ readonly threadId: ThreadId; readonly runId?: RunId } | null>;

  readonly ensureMasterOrchestratorThread?: (input: {
    readonly existingThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
  }) => Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>;

  /** Rejects with `WakeNotDeliveredError` only when nothing was dispatched. */
  readonly sendMasterOrchestratorWake: (input: {
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title?: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
    readonly prompt: string;
    readonly notification?: OrchestratorWakeNotification;
  }) => Promise<{ readonly threadId: ThreadId; readonly runId: RunId | null }>;
}
