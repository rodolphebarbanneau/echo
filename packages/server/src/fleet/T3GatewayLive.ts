// oxlint-disable effecttsgo/node-builtin-import -- The native Git bridge and socket transport use Node paths, processes and hashes.
// oxlint-disable effecttsgo/global-timers -- The native WebSocket promise cancels its deadline when the socket settles.
// oxlint-disable effecttsgo/global-fetch -- The pairing and session token transport uses the host fetch API and AbortSignal.
import {
  AutomationPausedError,
  isAutomationPausedError,
  isNativeDenial,
} from "../AutomationDispatches.ts";
import { requireAssistanceTarget } from "../engine/ActionProposals.ts";
import {
  SUPERVISED_BROWSER_UNAVAILABLE,
  isSupervisedBrowserThread,
  supervisedBrowserThreadId,
} from "../engine/assistanceThread.ts";
import {
  shortAssistanceTabLabel,
  unavailableAssistanceStatus,
  type AssistanceBrowserStatus,
  type AssistanceViewState,
} from "../engine/assistanceDiagnostics.ts";
import { epochMillis, nowIso } from "../time.ts";
import * as NodeCrypto from "node:crypto";
import { runCommandVerifier } from "../proof/runCommandVerifier.ts";
import { redactCredentials } from "../redaction.ts";
import * as NodePath from "node:path";
import { is } from "effect/Schema";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthTokenExchangeGrantType,
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationProjectShell,
  OrchestrationV2DispatchCommandResult,
  OrchestrationGetFullThreadDiffResult,
  WS_METHODS,
  type AuthEnvironmentScope,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  MACHINE_EXECUTION_SCOPES,
  MachineOptionalScopes,
  effectClassOf,
  workerLaunchMode,
  ROOT_ORCHESTRATOR_TITLE,
  type MachineOptionalScope,
} from "@echo/contracts";
import {
  assertWorkerLaunchMode,
  launchedWorkerRun,
  prepareWorkerEffect,
  workerDelivery,
  workerOutput,
} from "../engine/workerDispatch.ts";
import type {
  CommandVerifierConfig,
  EffectPayload,
  EnvironmentId,
  ProjectId,
  RunId,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import { InspectionError, type InspectionSource } from "../inspection/types.ts";
import { INSPECTION_READ_TIMEOUT_MS } from "../inspection/diagnostics.ts";
import { isVerifiedPullRequestMiss } from "../inspection/repositories.ts";
import { MAX_INSPECTION_FILE_BYTES, type VerifiedProjectFile } from "../inspection/projectFile.ts";
import { workerDeletions, type WorkerSnapshot } from "./workerDeletions.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import {
  readRemoteWorkerConfig,
  resolveWorkerModel,
  WorkerModelConfigurationError,
} from "./workerModel.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import {
  MachineRequestError,
  WakeNotDeliveredError,
  WorkerNotDeliveredError,
  type WorkerCommand,
} from "./T3Gateway.ts";
import type {
  CheckoutGuard,
  GatewayDeletionProbe,
  GatewayDiffSnapshot,
  GatewayPullRequestState,
  GatewayRunQuery,
  GatewayShellDelta,
  GatewayThreadDigest,
  GatewayThreadShell,
  GatewayWorkerRun,
  NativeThreadIdentity,
  T3Gateway,
} from "./T3Gateway.ts";

import {
  captureWorkerRuns,
  nativeRequestTarget,
  nativeThreadDigest,
  nativeThreadShell,
  needsPendingHistory,
  resolveRequestResponse,
  workerRunSelection,
} from "./nativeProjection.ts";
import {
  hasActiveThreadRun,
  hasUnresolvedEchoQueuedMessage,
  hasUnstoppableFallbackWork,
  isLiveRunStatus,
  isTerminalRunStatus,
  isTransportOrAuthStopError,
  isUnsupportedThreadStopError,
  selectQueuedEchoRunsToCancel,
  type ThreadQueueMessage,
  type ThreadQueueRun,
} from "./threadQueue.ts";
export { extractPendingRequestDetail, resolveRequestResponse } from "./nativeProjection.ts";

function nativeIdentity(
  environmentId: EnvironmentId,
  record: Record<string, unknown>,
): NativeThreadIdentity | null {
  const threadId = record.id ?? record.threadId;
  const projectId = record.projectId;
  // A partial response is not proof of an explicit null Project.
  if (
    record.deletedAt != null ||
    typeof threadId !== "string" ||
    !threadId ||
    (projectId !== null && (typeof projectId !== "string" || !projectId))
  )
    return null;
  return {
    environmentId,
    threadId: threadId as ThreadId,
    projectId: projectId as ProjectId | null,
    ...(typeof record.createdAt === "string" ? { createdAt: record.createdAt } : {}),
  };
}

const HTTP_FETCH_TIMEOUT_MS = 15_000;
const WS_RPC_TIMEOUT_MS = 30_000;
const isDispatchReceipt = is(OrchestrationV2DispatchCommandResult);
const isThreadDiff = is(OrchestrationGetFullThreadDiffResult);

function supportsRemoteLaunch(
  config: unknown,
  capability: "echoWorkerReportV1" | "echoSupervisedBrowserV1",
): boolean {
  return (
    typeof config === "object" &&
    config !== null &&
    Object.hasOwn(config, capability) &&
    (config as Record<string, unknown>)[capability] === true
  );
}

export function normalizeCapabilities(raw: unknown): ReadonlyArray<string> {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string");
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([, value]) => Boolean(value))
      .map(([key]) => key);
  }
  return [];
}

function extractUnifiedDiffPath(line: string): string | null {
  // Quoted git path form: diff --git "a/path with spaces" "b/path with spaces"
  const quoted = /^diff --git "(?:a\/)?(?:\\.|[^"\\])*" "b\/((?:\\.|[^"\\])*)"$/u.exec(line);
  if (quoted?.[1]) {
    return quoted[1].replace(/\\(["\\])/gu, "$1");
  }
  const plain = /^diff --git a\/.+ b\/(.+)$/u.exec(line);
  return plain?.[1] ?? null;
}

export function parseUnifiedDiffStats(diffText: string): {
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  readonly additions: number;
  readonly deletions: number;
} {
  const files: Array<{ path: string; additions: number; deletions: number }> = [];
  let current: { path: string; additions: number; deletions: number } | null = null;
  let inHunk = false;
  let totalAdditions = 0;
  let totalDeletions = 0;

  let lineStart = 0;
  const len = diffText.length;
  while (lineStart <= len) {
    let lineEnd = diffText.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = len;
    const rawEnd =
      lineEnd > lineStart && diffText.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    const lineLen = rawEnd - lineStart;
    if (lineLen > 0) {
      const firstCode = diffText.charCodeAt(lineStart);
      if (firstCode === 100 /* 'd' */ && diffText.startsWith("diff --git ", lineStart)) {
        const extractedPath = extractUnifiedDiffPath(diffText.slice(lineStart, rawEnd));
        if (extractedPath !== null) {
          current = { path: extractedPath, additions: 0, deletions: 0 };
          files.push(current);
          inHunk = false;
          lineStart = lineEnd + 1;
          continue;
        }
      }
      if (current) {
        if (firstCode === 64 /* '@' */ && diffText.startsWith("@@ ", lineStart)) {
          inHunk = true;
        } else if (inHunk) {
          if (firstCode === 43 /* '+' */) {
            current.additions += 1;
            totalAdditions += 1;
          } else if (firstCode === 45 /* '-' */) {
            current.deletions += 1;
            totalDeletions += 1;
          }
        } else if (firstCode === 43 /* '+' */ || firstCode === 45 /* '-' */) {
          // Skip +++ / --- metadata headers before hunks start; count stray +/- lines otherwise.
          if (!(
            (firstCode === 43 && diffText.startsWith("+++", lineStart)) ||
            (firstCode === 45 && diffText.startsWith("---", lineStart))
          )) {
            if (firstCode === 43) {
              current.additions += 1;
              totalAdditions += 1;
            } else {
              current.deletions += 1;
              totalDeletions += 1;
            }
          }
        }
      }
    }
    if (lineEnd === len) break;
    lineStart = lineEnd + 1;
  }

  return { files, additions: totalAdditions, deletions: totalDeletions };
}

function extractErrorMessageFromCause(cause: unknown, method?: string): string {
  if (typeof cause === "string") return cause;
  if (Array.isArray(cause)) {
    for (const entry of cause) {
      const msg = extractErrorMessageFromCause(entry, method);
      if (msg) return msg;
    }
    return "Remote T3 RPC failed.";
  }
  if (cause && typeof cause === "object") {
    const obj = cause as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.length > 0) return obj.message;
    if (obj.error !== undefined) return extractErrorMessageFromCause(obj.error, method);
    if (obj.failure !== undefined) return extractErrorMessageFromCause(obj.failure, method);
    if (obj.defect !== undefined) return extractErrorMessageFromCause(obj.defect, method);
    // Tagged T3 errors lose their message getter on the wire. Retain the
    // diagnostic only, never the command, account hint or full error object.
    if (
      (method === WS_METHODS.gitRunStackedAction || method === WS_METHODS.pullRequestsRunAction) &&
      typeof obj.detail === "string" &&
      (obj._tag === "GitCommandError" ||
        obj._tag === "GitManagerError" ||
        obj._tag === "PullRequestOperationError" ||
        obj._tag === "SourceControlProviderError")
    ) {
      const code = typeof obj.reason === "string" ? ` (${obj.reason})` : "";
      return `${obj._tag}${code}: ${obj.detail}`;
    }
    if (typeof obj._tag === "string") return obj._tag;
  }
  return "Remote T3 RPC failed.";
}

// Workers predating allowMissing may return a structured filesystem error.
// A missing checkout, permission failure or string message is inconclusive.
function missingProjectFile(cause: unknown, path: string, depth = 0): boolean {
  if (depth > 8 || typeof cause !== "object" || cause === null) return false;
  if (Array.isArray(cause))
    return cause.some((entry) => missingProjectFile(entry, path, depth + 1));
  const record = cause as Record<string, unknown>;
  if (record._tag === "ProjectReadFileError") {
    if (
      record.relativePath !== path ||
      (record.operation !== "realpath-target" && record.operation !== "open")
    )
      return false;
    const failure = record.cause as { code?: string; cause?: { code?: string } } | undefined;
    return failure?.code === "ENOENT" || failure?.cause?.code === "ENOENT";
  }
  return [record.error, record.failure, record.cause].some((entry) =>
    missingProjectFile(entry, path, depth + 1),
  );
}

function mapPullRequestCheckStatus(status: string): "ok" | "warn" | "fail" | "pending" {
  switch (status) {
    case "success":
    case "skipped":
    case "neutral":
      return "ok";
    case "failure":
    case "cancelled":
      return "fail";
    case "action-required":
      return "warn";
    default:
      return "pending";
  }
}

const ASSISTANCE_VIEW_STATES = new Set<AssistanceViewState>([
  "active",
  "human_control",
  "dialog",
  "paused",
  "stalled",
  "read_only",
  "disconnected",
  "missing",
  "ambiguous",
  "unavailable",
]);

function sanitizeSupervisedStatus(raw: unknown): AssistanceBrowserStatus {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return unavailableAssistanceStatus(
      "Echo received an unrecognized shared-view status response from the helper’s machine.",
    );
  }
  const obj = raw as Record<string, unknown>;
  const state =
    typeof obj.state === "string" && ASSISTANCE_VIEW_STATES.has(obj.state as AssistanceViewState)
      ? (obj.state as AssistanceViewState)
      : null;
  if (!state) {
    return unavailableAssistanceStatus(
      "Echo received an unrecognized shared-view status response from the helper’s machine.",
    );
  }
  const visible =
    typeof obj.visible === "boolean"
      ? obj.visible
      : state === "active" || state === "human_control" || state === "dialog";
  const tabLabels = Array.isArray(obj.tabLabels)
    ? obj.tabLabels
        .slice(0, 16)
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map((entry, position) => shortAssistanceTabLabel(entry, position))
    : [];
  const controlOwner =
    obj.controlOwner === "agent" || obj.controlOwner === "human" ? obj.controlOwner : null;
  // The guidance is delivered outside the untrusted worker excerpt. Never
  // reflect arbitrary status text (including an error or timestamp) there.
  const checkedAt =
    typeof obj.checkedAt === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(obj.checkedAt) &&
    Number.isFinite(Date.parse(obj.checkedAt))
      ? obj.checkedAt
      : nowIso();
  if (
    state === "unavailable" ||
    (state === "active" &&
      (obj.visible !== true || controlOwner !== "agent" || tabLabels.length !== 1)) ||
    (state === "human_control" && (obj.visible !== true || controlOwner !== "human"))
  ) {
    return unavailableAssistanceStatus(
      "Echo couldn’t verify the helper’s live shared-view status on this machine.",
      tabLabels,
      checkedAt,
    );
  }
  return {
    state,
    visible,
    tabLabels,
    controlOwner,
    checkedAt,
  };
}

/**
 * Live gateway talking to stock worker T3 Code servers (HTTP + WebSocket RPC)
 * and the Master T3 Code server (in-process via EchoHost).
 */
export class T3GatewayLive implements T3Gateway {
  private readonly host: EchoHost;
  private readonly store: OrchestrationStore;

  constructor(host: EchoHost, store: OrchestrationStore) {
    this.host = host;
    this.store = store;
  }

  private async resolveEndpoint(
    environmentId: EnvironmentId,
    revoking = false,
  ): Promise<{
    readonly endpointUrl: string;
    readonly token: string;
  }> {
    if (environmentId === this.host.masterEnvironmentId) {
      return {
        endpointUrl: this.host.masterLoopbackUrl.replace(/\/$/u, ""),
        token: await this.host.getMasterLoopbackToken(),
      };
    }
    const env = this.store.fleet.getEnvironment(environmentId);
    if (!env || env.status === "removed" || (env.status === "revocation_pending" && !revoking)) {
      throw new Error(`Worker environment not registered: ${environmentId}`);
    }
    const token = await this.host.getSecret(env.sessionSecretRef);
    const current = this.store.fleet.getEnvironment(environmentId);
    if (
      !current ||
      current.status === "removed" ||
      (current.status === "revocation_pending" && !revoking) ||
      current.endpointUrl !== env.endpointUrl ||
      current.sessionSecretRef !== env.sessionSecretRef
    ) {
      throw new Error("The worker connection changed while loading its session.");
    }
    if (!token) {
      throw new Error(
        `Missing stored session credential for worker ${env.name} (${environmentId})`,
      );
    }
    return { endpointUrl: env.endpointUrl.replace(/\/$/u, ""), token };
  }

  /** Model selection, projection hydration and the WS ticket are asynchronous.
   * Bind both reads and writes to the original session and assignment, including
   * moves away and back to the same Space. Check again in the socket handler. */
  private guardTarget(
    target: { environmentId: EnvironmentId; threadId?: ThreadId; projectId?: ProjectId | null },
    permission: typeof AuthOrchestrationOperateScope | typeof AuthOrchestrationReadScope,
    spaceId?: SpaceId | null,
    optionalScope?: MachineOptionalScope,
    allowUnassignedDiscovery = false,
  ) {
    const { environmentId, threadId } = target;
    const session = this.store.fleet.getEnvironment(environmentId);
    const owner = threadId && this.store.getThreadAssignment(environmentId, threadId);
    const worker = threadId && this.store.getManagedThread(environmentId, threadId);
    const scope = spaceId === undefined ? owner?.spaceId : spaceId;
    const ensureCurrent = (projectId = target.projectId) => {
      const current = this.store.fleet.getEnvironment(environmentId);
      const assignment = threadId && this.store.getThreadAssignment(environmentId, threadId);
      const managed = threadId && this.store.getManagedThread(environmentId, threadId);
      const provisional =
        allowUnassignedDiscovery &&
        permission === AuthOrchestrationReadScope &&
        assignment?.source === "discovery" &&
        assignment.spaceId === null;
      if (
        !session ||
        session.status !== "connected" ||
        current?.status !== "connected" ||
        (current.role === "worker" && !current.scopes.includes(permission)) ||
        current.endpointUrl !== session.endpointUrl ||
        current.sessionSecretRef !== session.sessionSecretRef ||
        assignment?.revision !== owner?.revision ||
        (assignment && assignment.spaceId !== scope && !provisional) ||
        managed?.managed !== worker?.managed ||
        managed?.purpose !== worker?.purpose ||
        (scope && this.store.getSpace(scope)?.status !== "active") ||
        (scope && projectId && !this.store.hasSpaceProject(scope, environmentId, projectId))
      )
        throw new Error("The worker connection or assignment changed. Refresh before continuing.");
      if (current.role === "worker" && optionalScope && !current.scopes.includes(optionalScope)) {
        const label =
          optionalScope === AuthFilesystemReadScope
            ? "Read project files"
            : "Write to source control";
        throw new Error(
          `This machine needs ${optionalScope}. In Settings → Environments, choose Edit permissions and enable “${label}”.`,
        );
      }
    };
    ensureCurrent();
    return ensureCurrent;
  }

  private async fetchJson<T>(
    endpointUrl: string,
    path: string,
    token: string | null,
    init?: RequestInit,
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.body !== undefined && !(init.body instanceof URLSearchParams)
        ? { "content-type": "application/json" }
        : {}),
      ...(init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : {}),
    };
    const response = await fetch(`${endpointUrl}${path}`, {
      ...init,
      redirect: "error",
      headers,
      signal: init?.signal ?? AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      // Proxy and OAuth errors can echo the original credentials.
      await response.body?.cancel();
      throw new MachineRequestError({
        reason: response.status === 401 || response.status === 403 ? "access_denied" : "transport",
        message: `T3 server ${path} returned ${response.status}.`,
      });
    }
    return (await response.json()) as T;
  }

  /**
   * Calls a stock T3 Code WebSocket RPC method by minting a one-time WS ticket via
   * `POST /api/auth/websocket-ticket` and speaking Effect RPC JSON frames over `/ws`.
   */
  async callMachineWsRpc<T>(
    endpointUrl: string,
    token: string,
    tag: string,
    payload: unknown,
    options?: {
      readonly stream?: boolean;
      readonly firstChunkOnly?: boolean;
      readonly untilShellSynchronized?: boolean;
      readonly timeoutMs?: number;
      readonly ensureCurrent?: () => void;
      readonly beforeSend?: () => void;
    },
  ): Promise<T> {
    options?.ensureCurrent?.();
    // The passive status deadline includes ticket acquisition. Do not retain
    // a subscription after the inventory or launch check has stopped waiting.
    const statusDeadline =
      tag === WS_METHODS.subscribeVcsStatus
        ? epochMillis() + INSPECTION_READ_TIMEOUT_MS
        : undefined;
    const ticketRes = await this.fetchJson<{ readonly ticket: string }>(
      endpointUrl,
      "/api/auth/websocket-ticket",
      token,
      {
        method: "POST",
        body: JSON.stringify({}),
        ...(options?.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
      },
    );
    options?.ensureCurrent?.();
    if (!ticketRes.ticket) {
      throw new Error(`T3 server at ${endpointUrl} did not return a WebSocket ticket.`);
    }

    const baseWs = endpointUrl.replace(/^http:\/\//iu, "ws://").replace(/^https:\/\//iu, "wss://");
    const wsUrl = `${baseWs}/ws?wsTicket=${encodeURIComponent(ticketRes.ticket)}&orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION_TEXT}`;

    const WebSocketCtor = globalThis.WebSocket;
    if (typeof WebSocketCtor !== "function") {
      throw new Error("Node global WebSocket is unavailable in this runtime.");
    }

    const requestId = `echo_${NodeCrypto.randomUUID()}`;
    const timeoutMs = Math.min(
      options?.timeoutMs ?? WS_RPC_TIMEOUT_MS,
      statusDeadline === undefined ? Infinity : statusDeadline - epochMillis(),
    );
    if (timeoutMs <= 0)
      throw new MachineRequestError({
        reason: "timeout",
        message: "The WebSocket ticket arrived too late.",
      });

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const chunks: Array<unknown> = [];
      const ws = new WebSocketCtor(wsUrl);

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        fn();
      };

      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new MachineRequestError({
              reason: "timeout",
              message: `WebSocket RPC "${tag}" timed out after ${timeoutMs}ms`,
            }),
          ),
        );
      }, timeoutMs);

      ws.addEventListener("open", () => {
        if (settled) return;
        try {
          options?.ensureCurrent?.();
          options?.beforeSend?.();
          ws.send(
            JSON.stringify({
              _tag: "Request",
              id: requestId,
              tag,
              payload,
              headers: [],
            }),
          );
        } catch (error) {
          finish(() => reject(error));
        }
      });

      ws.addEventListener("message", (event) => {
        if (settled) return;
        const raw = typeof event.data === "string" ? event.data : String(event.data);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (!frame || typeof frame !== "object") continue;
          const msg = frame as Record<string, unknown>;
          if (msg._tag === "Ping") {
            try {
              ws.send(JSON.stringify({ _tag: "Pong" }));
            } catch {
              // ignore
            }
            continue;
          }
          if (msg._tag === "Defect") {
            finish(() =>
              reject(
                new Error(
                  redactCredentials(extractErrorMessageFromCause(msg.defect)).slice(0, 1000),
                ),
              ),
            );
            return;
          }
          if (String(msg.requestId ?? "") !== requestId) continue;

          if (msg._tag === "Chunk") {
            if (Array.isArray(msg.values)) {
              chunks.push(...msg.values);
              if (
                options?.untilShellSynchronized &&
                msg.values.some(
                  (item) => item?.kind === "synchronized" || item?.kind === "snapshot-required",
                )
              ) {
                finish(() => resolve(chunks as T));
                return;
              }
              if (options?.firstChunkOnly && chunks.length > 0) {
                finish(() => resolve(chunks[0] as T));
                return;
              }
            }
            try {
              ws.send(JSON.stringify({ _tag: "Ack", requestId }));
            } catch {
              // ignore
            }
            continue;
          }
          if (msg._tag === "Exit") {
            const exit = msg.exit as Record<string, unknown> | undefined;
            if (exit?._tag === "Success") {
              if (
                tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
                !isDispatchReceipt(exit.value)
              ) {
                finish(() => reject(new Error("The worker did not confirm the command.")));
                return;
              }
              try {
                options?.ensureCurrent?.();
              } catch (error) {
                finish(() => reject(error));
                return;
              }
              finish(() => resolve((options?.stream ? chunks : exit.value) as T));
            } else {
              // Keep the typed failure. Callers tell a negative answer from an outage with it.
              finish(() =>
                reject(
                  new Error(
                    redactCredentials(extractErrorMessageFromCause(exit?.cause, tag)).slice(
                      0,
                      1000,
                    ),
                    { cause: exit?.cause },
                  ),
                ),
              );
            }
            return;
          }
        }
      });

      ws.addEventListener("error", () => {
        finish(() =>
          reject(
            new MachineRequestError({
              reason: "transport",
              message: `WebSocket RPC "${tag}" connection error on ${endpointUrl}`,
            }),
          ),
        );
      });

      ws.addEventListener("close", (ev) => {
        if (!settled) {
          finish(() =>
            reject(
              new MachineRequestError({
                reason: "transport",
                message: `WebSocket RPC "${tag}" closed prematurely (code ${ev.code})`,
              }),
            ),
          );
        }
      });
    });
  }

  // One snapshot per machine per inspection. /api/projects hydrates and may
  // persist discovered folders. The native shell only reads the projection.
  private readonly inspectionSnapshots = new WeakMap<
    object,
    Map<EnvironmentId, Promise<WorkerSnapshot>>
  >();

  async openInspection(
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    request: object = {},
  ): Promise<InspectionSource> {
    const guardInspection = this.guardTarget(
      { environmentId, projectId },
      AuthOrchestrationReadScope,
      spaceId,
    );
    const ensureCurrent = () => {
      try {
        guardInspection();
      } catch {
        throw InspectionError.fromStatus(
          "inaccessible",
          "The Project or machine changed during this inspection.",
        );
      }
    };
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    ensureCurrent();
    const cache =
      this.inspectionSnapshots.get(request) ?? new Map<EnvironmentId, Promise<WorkerSnapshot>>();
    this.inspectionSnapshots.set(request, cache);
    const pending =
      cache.get(environmentId) ??
      this.fetchJson<WorkerSnapshot>(endpointUrl, "/api/orchestration/shell", token, {
        headers: { [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT },
      });
    cache.set(environmentId, pending);
    const snap = await pending;
    ensureCurrent();
    if (!Array.isArray(snap?.projects) || snap.projects.some((row) => typeof row?.id !== "string"))
      throw InspectionError.fromStatus(
        "unverifiable",
        "The machine did not return a valid Project inventory.",
      );
    const matches = snap.projects.filter((project) => project.id === projectId);
    const row: unknown = matches[0];
    if (!matches.length)
      throw InspectionError.fromStatus(
        "absent",
        "The linked Project is missing on its machine.",
        "project_missing",
      );
    if (matches.length !== 1 || !is(OrchestrationProjectShell)(row))
      throw InspectionError.fromStatus("unverifiable", "The Project record could not be verified.");
    const { workspaceRoot, trackedFolders } = row;
    if (
      row.archivedAt ||
      (environmentId === this.host.masterEnvironmentId &&
        [workspaceRoot, ...(trackedFolders ?? []).map((folder) => folder.path)].some((path) => {
          const relative = NodePath.relative(this.host.echoHome, path);
          return (
            relative !== ".." &&
            !relative.startsWith(".." + NodePath.sep) &&
            !NodePath.isAbsolute(relative)
          );
        }))
    )
      throw InspectionError.fromStatus(
        "inaccessible",
        "Archived and internal Projects cannot be inspected.",
      );
    const requestFile = async (relativePath: string | null) => {
      ensureCurrent();
      const guard = this.guardTarget(
        { environmentId, projectId },
        AuthOrchestrationReadScope,
        spaceId,
        AuthFilesystemReadScope,
      );
      // The stock file reader follows links. Require the verified reader
      // even when a machine has been granted filesystem:read.
      const result = await this.fetchJson<VerifiedProjectFile | { status: "supported" }>(
        endpointUrl,
        "/api/echo/project-file",
        token,
        {
          method: "POST",
          body: JSON.stringify({
            projectId,
            workspaceRoot,
            projectCreatedAt: row.createdAt,
            relativePath,
          }),
        },
      ).catch((error: unknown) => {
        if (
          error instanceof Error &&
          (error.message.endsWith(" returned 404.") || error.message.endsWith(" returned 405."))
        )
          throw InspectionError.fromStatus(
            "unverifiable",
            "This machine needs an Echo worker with verified file reads.",
          );
        throw error;
      });
      ensureCurrent();
      guard();
      return result;
    };
    return {
      createdAt: row.createdAt,
      checkFileSupport: async () => {
        if ((await requestFile(null))?.status !== "supported")
          throw InspectionError.fromStatus(
            "unverifiable",
            "The machine cannot verify file reads for this Project.",
          );
      },
      project: {
        name: row.title,
        workspaceRoot,
        repositoryIdentity: row.repositoryIdentity,
        ...(trackedFolders && { trackedFolders }),
      },
      ensureCurrent,
      rpc: async <T>(
        method: string,
        payload: unknown,
        options?: { stream?: boolean; firstChunkOnly?: boolean },
      ) => {
        const result = await this.callMachineWsRpc<T>(endpointUrl, token, method, payload, {
          ...options,
          ensureCurrent,
        });
        ensureCurrent();
        return result;
      },
      readThread: async (threadId) => {
        ensureCurrent();
        if (!Array.isArray(snap.threads))
          throw InspectionError.fromStatus("unverifiable", "Thread inventory unavailable.");
        const matches = [...snap.threads, ...(snap.archivedThreads ?? [])].filter(
          (thread) => thread.id === threadId,
        );
        if (matches.length > 1 || (matches[0] && matches[0].projectId !== projectId))
          throw InspectionError.fromStatus(
            "unverifiable",
            "The destination thread no longer matches this Project.",
          );
        return matches[0] ?? null;
      },
      readFile: async (relativePath) => {
        const result = await requestFile(relativePath);
        if (
          result?.status === "absent" ||
          result?.status === "inaccessible" ||
          result?.status === "unverifiable"
        )
          throw InspectionError.fromStatus(
            result.status,
            result.status === "absent"
              ? "The approved file does not exist."
              : result.status === "inaccessible"
                ? "The file is protected, linked, non-text or over 256 KiB."
                : "The machine could not verify the file.",
          );
        if (
          result?.status !== "available" ||
          typeof result.contents !== "string" ||
          Buffer.byteLength(result.contents) > MAX_INSPECTION_FILE_BYTES ||
          result.contents.includes("\0")
        )
          throw InspectionError.fromStatus(
            "unverifiable",
            "The machine returned an invalid file response.",
          );
        return result.contents;
      },
    };
  }

  private async listRemoteProjects(
    endpointUrl: string,
    token: string,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    const snap = await this.fetchJson<{
      readonly projects?: ReadonlyArray<Record<string, unknown>>;
    }>(endpointUrl, "/api/projects", token);
    return snap.projects ?? [];
  }

  private resolveRepositoryFromProject(
    project: Record<string, unknown> | undefined,
  ): string | null {
    if (!project) return null;
    const identity = project.repositoryIdentity as Record<string, unknown> | null | undefined;
    if (!identity) return null;
    if (typeof identity.displayName === "string" && identity.displayName.trim().length > 0) {
      return identity.displayName.trim();
    }
    if (typeof identity.owner === "string" && typeof identity.name === "string") {
      return `${identity.owner}/${identity.name}`;
    }
    return null;
  }

  private async workerDescriptor(endpointUrl: string, expectedEnvironmentId?: EnvironmentId) {
    const descriptor = await this.fetchJson<{
      readonly environmentId?: string;
      readonly label?: string;
      readonly serverVersion?: string;
      readonly capabilities?: unknown;
      readonly orchestrationProtocolVersion?: number;
    }>(endpointUrl, "/.well-known/t3/environment", null).catch(() => {
      throw new Error(
        "The workspace host cannot reach this machine. Check its address and network, then retry.",
      );
    });
    if (
      typeof descriptor?.environmentId !== "string" ||
      !/^[a-zA-Z0-9._:-]{1,256}$/u.test(descriptor.environmentId)
    )
      throw new Error("The machine did not report a stable environment identity.");
    if (expectedEnvironmentId && descriptor.environmentId !== expectedEnvironmentId)
      throw new Error("Machine identity mismatch. Check the pairing address before retrying.");
    if (descriptor.environmentId === this.host.masterEnvironmentId)
      throw new Error("The workspace host already runs work locally.");
    return { ...descriptor, environmentId: descriptor.environmentId as EnvironmentId };
  }

  async redeemPairingUrl(
    pairingUrl: string,
    expectedEnvironmentId?: EnvironmentId,
    additionalScopes: MachineOptionalScopes = [],
  ): Promise<{
    readonly environmentId: EnvironmentId;
    readonly endpointUrl: string;
    readonly name: string;
    readonly sessionToken: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly t3Version: string | null;
    readonly capabilities: ReadonlyArray<string>;
  }> {
    if (
      !is(MachineOptionalScopes)(additionalScopes) ||
      new Set(additionalScopes).size !== additionalScopes.length
    )
      throw new Error("Invalid machine permissions.");
    const scopes = [...MACHINE_EXECUTION_SCOPES, ...additionalScopes];
    if (!URL.canParse(pairingUrl)) throw new Error("Enter a valid pairing link.");
    const parsed = new URL(pairingUrl);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
      throw new Error("Use a T3 Code HTTP or HTTPS pairing link.");
    const fragment = new URLSearchParams(parsed.hash.slice(1));
    const credential =
      fragment.get("token") ??
      fragment.get("code") ??
      parsed.searchParams.get("token") ??
      parsed.searchParams.get("code") ??
      (parsed.hash.includes("=") ? "" : parsed.hash.slice(1));
    if (!credential?.trim()) throw new Error("Pairing URL does not contain a pairing token.");
    const endpointUrl = parsed.origin;
    // The host checks its own route, not the address or identity resolved by the device.
    // Reject mismatches before spending a single-use credential.
    const descriptor = await this.workerDescriptor(endpointUrl, expectedEnvironmentId);
    if (this.store.fleet.getEnvironment(descriptor.environmentId)?.status === "revocation_pending")
      throw new Error("Finish revoking the previous connection before pairing again.");
    if (
      (descriptor.orchestrationProtocolVersion !== undefined &&
        String(descriptor.orchestrationProtocolVersion) !== ORCHESTRATION_PROTOCOL_VERSION_TEXT) ||
      (typeof descriptor.capabilities === "object" &&
        descriptor.capabilities &&
        "threads" in descriptor.capabilities &&
        descriptor.capabilities.threads === false)
    )
      throw new Error("This machine does not support the required T3 Code orchestration protocol.");

    const form = new URLSearchParams({
      grant_type: AuthTokenExchangeGrantType,
      subject_token: credential,
      subject_token_type: AuthEnvironmentBootstrapTokenType,
      requested_token_type: AuthAccessTokenType,
      scope: scopes.join(" "),
      client_label: "Echo Master",
      client_device_type: "bot",
    });

    const exchange = await fetch(`${endpointUrl}/oauth/token`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
    });
    if (!exchange.ok) {
      await exchange.body?.cancel();
      if (exchange.status === 403 || (exchange.status === 400 && additionalScopes.length))
        throw new Error("Create a fresh pairing link with the selected machine permissions.");
      throw new Error(`Pairing exchange failed on ${endpointUrl} (${exchange.status}).`);
    }
    const tokenResult = (await exchange.json().catch(() => null)) as {
      readonly access_token?: string;
      readonly token_type?: string;
      readonly scope?: string;
    } | null;
    const sessionToken = tokenResult?.access_token;
    if (
      typeof sessionToken !== "string" ||
      !sessionToken.trim() ||
      (tokenResult?.token_type && tokenResult.token_type !== "Bearer")
    )
      throw new Error("This machine did not return a usable execution credential.");
    const granted = typeof tokenResult?.scope === "string" ? tokenResult.scope.split(/\s+/u) : [];
    if (granted.length !== scopes.length || !scopes.every((scope) => granted.includes(scope))) {
      await this.revokeRetiredCredential(endpointUrl, sessionToken, descriptor.environmentId).catch(
        () => false,
      );
      throw new Error(
        `Pairing must grant exactly these permissions: ${scopes.join(", ")}. Create a fresh link.`,
      );
    }
    return {
      environmentId: descriptor.environmentId as EnvironmentId,
      endpointUrl,
      name: descriptor.label?.trim() || parsed.hostname,
      sessionToken,
      scopes,
      t3Version: descriptor.serverVersion ?? null,
      capabilities: normalizeCapabilities(descriptor.capabilities),
    };
  }

  async createScopedPairingCredential(input: {
    readonly environmentId: EnvironmentId;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly label: string;
  }): Promise<{
    readonly pairingUrl: string;
    readonly sessionId: string;
    readonly expiresAt?: string;
  }> {
    if (
      input.environmentId === this.host.masterEnvironmentId &&
      this.host.issueMasterPairingCredential
    ) {
      return this.host.issueMasterPairingCredential({
        label: input.label,
        scopes: input.scopes,
      });
    }
    const { endpointUrl, token } = await this.resolveEndpoint(input.environmentId);
    const res = await this.fetchJson<{
      readonly id: string;
      readonly credential: string;
      readonly expiresAt?: string;
    }>(endpointUrl, "/api/auth/pairing-token", token, {
      method: "POST",
      body: JSON.stringify({
        label: input.label,
        scopes: input.scopes,
      }),
    });
    return {
      pairingUrl: `${endpointUrl}/pair#token=${encodeURIComponent(res.credential)}`,
      sessionId: res.id,
      ...(res.expiresAt ? { expiresAt: res.expiresAt } : {}),
    };
  }

  private async listWorkerClientSessions(
    endpointUrl: string,
    token: string,
  ): Promise<ReadonlyArray<{
    readonly sessionId: string;
    readonly current?: boolean;
    readonly client?: { readonly label?: string };
  }> | null> {
    // 1. Primary path: stock T3 Code WS RPC `subscribeAuthAccess` first snapshot chunk
    try {
      const event = await this.callMachineWsRpc<{
        readonly type?: string;
        readonly payload?: {
          readonly clientSessions?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
        };
      }>(
        endpointUrl,
        token,
        WS_METHODS.subscribeAuthAccess,
        {},
        {
          firstChunkOnly: true,
          timeoutMs: 8_000,
        },
      );
      if (Array.isArray(event?.payload?.clientSessions)) {
        return event.payload.clientSessions;
      }
    } catch {
      // Fall through to HTTP fallback
    }

    // 2. Fallback path: HTTP `GET /api/auth/clients` (if supported by worker / mock)
    try {
      const res = await this.fetchJson<
        | ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>
        | {
            readonly clientSessions?: ReadonlyArray<{
              readonly sessionId: string;
              readonly current?: boolean;
              readonly client?: { readonly label?: string };
            }>;
            readonly clients?: ReadonlyArray<{
              readonly sessionId: string;
              readonly current?: boolean;
              readonly client?: { readonly label?: string };
            }>;
          }
      >(endpointUrl, "/api/auth/clients", token);
      if (Array.isArray(res)) return res;
      if (res && typeof res === "object") {
        const record = res as {
          readonly clientSessions?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
          readonly clients?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
        };
        if (Array.isArray(record.clientSessions)) return record.clientSessions;
        if (Array.isArray(record.clients)) return record.clients;
      }
    } catch {
      // Not available on this worker
    }
    return null;
  }

  async revokeMachineSession(
    environmentId: EnvironmentId,
    workerSessionId: string,
    options?: { readonly matchLabels?: ReadonlyArray<string> },
  ): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId, true);
    // An unspent pairing link and its redeemed client have distinct native IDs.
    // Close the link first, then inspect active clients before declaring success.
    const link = await this.fetchJson<{ revoked: boolean }>(
      endpointUrl,
      "/api/auth/pairing-links/revoke",
      token,
      {
        method: "POST",
        body: JSON.stringify({ id: workerSessionId }),
      },
    );
    const revokeSession = (sessionId: string) =>
      this.fetchJson<{ revoked: boolean }>(endpointUrl, "/api/auth/clients/revoke", token, {
        method: "POST",
        body: JSON.stringify({ sessionId }),
      });
    if (!options?.matchLabels?.length) {
      const session = await revokeSession(workerSessionId);
      return session.revoked || link.revoked;
    }
    const labels = new Set(options.matchLabels);
    const sessions = await this.listWorkerClientSessions(endpointUrl, token);
    if (!sessions) return false;
    for (const session of sessions) {
      if (
        session.current ||
        (session.sessionId !== workerSessionId && !labels.has(session.client?.label ?? ""))
      )
        continue;
      if (!(await revokeSession(session.sessionId)).revoked) return false;
    }
    return true;
  }

  async revokeRetiredCredential(
    endpointUrl: string,
    token: string,
    environmentId: EnvironmentId,
  ): Promise<boolean> {
    await this.workerDescriptor(endpointUrl, environmentId);
    // Stock T3 does not permit a session to call clients/revoke on itself.
    // Echo workers expose only self-revocation. With stock T3, verify manual
    // revocation in Sharing & access or natural expiration on every retry.
    const response = await fetch(`${endpointUrl}/api/echo/session/revoke`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
    });
    if (
      response.ok &&
      ((await response.json().catch(() => null)) as { revoked?: boolean } | null)?.revoked === true
    )
      return true;
    await response.body?.cancel().catch(() => {});
    const session = await this.fetchJson<{ authenticated?: boolean }>(
      endpointUrl,
      "/api/auth/session",
      token,
    );
    return session.authenticated === false;
  }

  async revokeCurrentWorkerSession(environmentId: EnvironmentId): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId, true);
    return this.revokeRetiredCredential(endpointUrl, token, environmentId);
  }

  async pollShellDelta(
    environmentId: EnvironmentId,
    cursor: number,
    probe?: GatewayDeletionProbe,
    onlyThreadId?: ThreadId,
  ): Promise<GatewayShellDelta> {
    if (environmentId === this.host.masterEnvironmentId && this.host.pollMasterShellDelta) {
      return this.host.pollMasterShellDelta(cursor, probe, onlyThreadId);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const snap = await this.fetchJson<WorkerSnapshot>(
      endpointUrl,
      "/api/orchestration/shell",
      token,
      {
        headers: {
          [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        },
      },
    );

    const threads: Array<GatewayThreadShell> = [];
    for (const t of snap.threads ?? []) {
      const identity = nativeIdentity(environmentId, t);
      if (!identity || (onlyThreadId && identity.threadId !== onlyThreadId)) continue;
      threads.push(
        await nativeThreadShell(identity, t, async () => {
          const { projection } = await this.remoteProjection(
            endpointUrl,
            token,
            identity.threadId,
            false,
            identity.projectId,
          );
          if (needsPendingHistory(projection, t.pendingRuntimeRequest)) {
            return (
              await this.remoteProjection(
                endpointUrl,
                token,
                identity.threadId,
                true,
                identity.projectId,
              )
            ).projection;
          }
          return projection;
        }),
      );
    }

    const confirmed = await workerDeletions(snap, probe, endpointUrl, token, (afterSequence) =>
      this.callMachineWsRpc(
        endpointUrl,
        token,
        ORCHESTRATION_V2_WS_METHODS.subscribeShell,
        { afterSequence, requestCompletionMarker: true, httpSnapshotFallback: true },
        { stream: true, untilShellSynchronized: true, timeoutMs: 2500 },
      ),
    );
    return {
      environmentId,
      cursor: snap.snapshotSequence ?? cursor,
      threads,
      archivedThreads: (snap.archivedThreads ?? []).flatMap((record) => {
        const identity = nativeIdentity(environmentId, record);
        return identity && (!onlyThreadId || identity.threadId === onlyThreadId) ? [identity] : [];
      }),
      ...confirmed,
    };
  }

  private async remoteProjection(
    endpointUrl: string,
    token: string,
    threadId: ThreadId,
    full = false,
    projectId?: ProjectId | null,
  ) {
    const snapshot = await this.fetchJson<{
      readonly projection?: Record<string, unknown>;
      readonly hasMoreHistory?: boolean;
    }>(
      endpointUrl,
      "/api/orchestration/threads/" + encodeURIComponent(threadId) + (full ? "" : "/bounded"),
      token,
      { headers: { [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT } },
    );
    const projection = snapshot.projection;
    const thread = projection?.thread as Record<string, unknown> | undefined;
    if (
      !projection ||
      !thread ||
      thread.id !== threadId ||
      thread.deletedAt != null ||
      (projectId !== undefined && (thread.projectId !== projectId || thread.archivedAt != null)) ||
      ["runs", "turnItems", "messages", "runtimeRequests"].some((key) => {
        const records = projection[key];
        return (
          Array.isArray(records) &&
          records.some((item) => item?.threadId != null && item.threadId !== threadId)
        );
      })
    ) {
      throw new Error("Missing or mismatched native thread projection.");
    }
    return { projection, thread, hasMoreHistory: snapshot.hasMoreHistory === true };
  }

  async readWorkerRuns(
    environmentId: EnvironmentId,
    query: GatewayRunQuery,
  ): Promise<ReadonlyArray<GatewayWorkerRun>> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterWorkerRuns) {
      return this.host.readMasterWorkerRuns(query);
    }
    const ensureCurrent = this.guardTarget({ environmentId, ...query }, AuthOrchestrationReadScope);
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    let { projection, hasMoreHistory } = await this.remoteProjection(
      endpointUrl,
      token,
      query.threadId,
      false,
      query.projectId,
    );
    ensureCurrent();
    let selection = workerRunSelection(query, projection);
    let reports = captureWorkerRuns(query, selection.runs, projection);
    // Stock T3 history pages contain timeline items but omit run records.
    // Recover a gap (or output outside the window) with the full read endpoint
    // only when necessary. Only the selected, bounded reports leave this method.
    if (
      query.fullHistory ||
      selection.incomplete ||
      (hasMoreHistory && reports.some((r) => r.captureState === "missing"))
    ) {
      projection = (
        await this.remoteProjection(endpointUrl, token, query.threadId, true, query.projectId)
      ).projection;
      ensureCurrent();
      selection = workerRunSelection(query, projection);
      // The mirror records missing ordinals independently. Do not lose later
      // settlements just because an older native record remains unavailable.
      reports = captureWorkerRuns(query, selection.runs, projection);
    }
    return reports;
  }

  async readThreadDigest(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    maxChars: number,
    runId?: RunId,
    offset?: number,
  ): Promise<GatewayThreadDigest> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterThreadDigest) {
      return this.host.readMasterThreadDigest(threadId, maxChars, runId, offset);
    }
    const ensureCurrent = this.guardTarget({ environmentId, threadId }, AuthOrchestrationReadScope);
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const { projection, thread, hasMoreHistory } = await this.remoteProjection(
      endpointUrl,
      token,
      threadId,
    );
    const identity = nativeIdentity(environmentId, thread);
    if (!identity) throw new Error("The worker did not report this thread’s project.");
    ensureCurrent(identity.projectId);
    const digest = () =>
      nativeThreadDigest(environmentId, threadId, projection, maxChars, runId, offset);
    if (!hasMoreHistory) return digest();
    if (
      !runId ||
      (Array.isArray(projection.runs) && projection.runs.some((run) => run.id === runId))
    ) {
      const current = digest();
      if (current.totalChars) return current;
    }
    const full = await this.remoteProjection(
      endpointUrl,
      token,
      threadId,
      true,
      identity.projectId,
    );
    ensureCurrent(identity.projectId);
    return nativeThreadDigest(environmentId, threadId, full.projection, maxChars, runId, offset);
  }

  async readThreadDiff(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId?: RunId,
  ): Promise<GatewayDiffSnapshot> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterThreadDiff) {
      return this.host.readMasterThreadDiff(threadId, runId);
    }
    const ensureCurrent = this.guardTarget({ environmentId, threadId }, AuthOrchestrationReadScope);
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const snapshot = await this.remoteProjection(endpointUrl, token, threadId);
    const identity = nativeIdentity(environmentId, snapshot.thread);
    if (!identity) throw new Error("The worker did not report this thread’s project.");
    ensureCurrent(identity.projectId);
    const boundedRuns = snapshot.projection.runs;
    const outsideWindow =
      runId &&
      snapshot.hasMoreHistory &&
      !(Array.isArray(boundedRuns) && boundedRuns.some((run) => run.id === runId));
    const projection = outsideWindow
      ? (await this.remoteProjection(endpointUrl, token, threadId, true, identity.projectId))
          .projection
      : snapshot.projection;
    ensureCurrent(identity.projectId);
    const thread = (projection.thread as Record<string, unknown> | undefined) ?? {};
    const runs = Array.isArray(projection.runs)
      ? (projection.runs as Array<Record<string, unknown>>)
      : [];
    const targetRun = runId ? runs.find((r) => String(r.id) === runId) : undefined;
    if (runId && !targetRun)
      throw new Error("The requested execution is unavailable in this thread.");
    if (runs.length === 0) {
      return {
        repository: "",
        fromBranch: typeof thread.branch === "string" ? thread.branch : "",
        toBranch: "main",
        additions: 0,
        deletions: 0,
        files: [],
        patch: "",
        truncated: false,
      };
    }
    const toTurnCount = Math.max(1, Number((targetRun ?? runs.at(-1))?.ordinal ?? runs.length));

    const diffRes = await this.callMachineWsRpc<unknown>(
      endpointUrl,
      token,
      ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
      {
        threadId,
        toTurnCount,
      },
      { ensureCurrent: () => ensureCurrent(identity.projectId) },
    );

    if (
      !isThreadDiff(diffRes) ||
      diffRes.threadId !== threadId ||
      diffRes.toTurnCount !== toTurnCount ||
      diffRes.fromTurnCount !== 0
    )
      throw new Error("The worker returned a diff for a different thread or run.");
    const patch = diffRes.diff;
    const stats = parseUnifiedDiffStats(patch);
    return {
      repository: "",
      fromBranch: typeof thread.branch === "string" ? thread.branch : "",
      toBranch: "main",
      additions: stats.additions,
      deletions: stats.deletions,
      files: stats.files,
      patch,
      truncated: patch.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER),
    };
  }

  async readPullRequest(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: number,
  ): Promise<GatewayPullRequestState | null> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterPullRequest) {
      return this.host.readMasterPullRequest(projectId, pullRequestNumber);
    }
    const ensureCurrent = this.guardTarget(
      { environmentId, projectId },
      AuthOrchestrationReadScope,
    );
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    // An unreachable worker, a missing project or an unreadable host says nothing
    // about the pull request. Only the host's own "not found" is a negative answer.
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId);
    const repository = this.resolveRepositoryFromProject(project);
    if (!repository) {
      throw new Error(`Repository identity unavailable on worker for project ${projectId}`);
    }

    type Detail = {
      readonly number: number;
      readonly repository: string;
      readonly title: string;
      readonly state: "open" | "closed" | "merged";
      readonly headSha?: string;
      readonly baseBranch: string;
      readonly url: string;
      readonly checks?: ReadonlyArray<{
        readonly name: string;
        readonly status: string;
        readonly description?: string | null;
        readonly url?: string | null;
        readonly placeholder?: boolean;
      }>;
    };
    let detail: Detail;
    try {
      detail = await this.callMachineWsRpc<Detail>(
        endpointUrl,
        token,
        WS_METHODS.pullRequestsDetail,
        {
          projectId,
          repository,
          number: pullRequestNumber,
        },
        { ensureCurrent },
      );
    } catch (error) {
      if (isVerifiedPullRequestMiss(error)) return null;
      throw error;
    }
    if (detail?.number !== pullRequestNumber || detail.repository !== repository) {
      throw new Error("The worker returned a different pull request.");
    }

    const realChecks = (detail.checks ?? []).filter((c) => !c.placeholder);
    const mappedChecks = realChecks.map((c) => ({
      name: c.name,
      status: mapPullRequestCheckStatus(c.status),
      detail: c.description ?? c.status,
      ...(c.url ? { url: c.url } : {}),
    }));
    const allChecksGreen = mappedChecks.length > 0 && mappedChecks.every((c) => c.status === "ok");

    return {
      number: detail.number,
      repository: detail.repository,
      title: detail.title,
      state: detail.state,
      headSha: detail.headSha ?? "",
      baseBranch: detail.baseBranch,
      url: detail.url,
      checks: mappedChecks,
      allChecksGreen,
    };
  }

  async checkFileExists(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: string,
  ): Promise<boolean> {
    if (environmentId === this.host.masterEnvironmentId && this.host.checkMasterFileExists) {
      return this.host.checkMasterFileExists(projectId, relativePath);
    }
    const ensureCurrent = this.guardTarget(
      { environmentId, projectId },
      AuthOrchestrationReadScope,
      undefined,
      AuthFilesystemReadScope,
    );
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    // Only a completed read of the workspace can say that a file is absent.
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId);
    const cwd = typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null;
    if (!cwd) throw new Error(`Project workspace not found on worker for ${projectId}`);

    const res = await this.callMachineWsRpc<{
      readonly exists?: boolean;
      readonly relativePath: string;
      readonly contents: string;
    }>(
      endpointUrl,
      token,
      WS_METHODS.projectsReadFile,
      {
        cwd,
        relativePath,
        allowMissing: true,
      },
      { ensureCurrent },
    ).catch((error: unknown) => {
      if (error instanceof Error && missingProjectFile(error.cause, relativePath)) {
        return { relativePath, contents: "", exists: false };
      }
      throw error;
    });
    if (
      res?.relativePath !== relativePath ||
      typeof res.contents !== "string" ||
      (res.exists !== undefined && typeof res.exists !== "boolean")
    ) {
      throw new Error("The worker returned an unexpected file result.");
    }
    // Older servers omit `exists` and fail the read of a missing file instead.
    return res.exists !== false;
  }

  async readSupervisedBrowserStatus(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    signal?: AbortSignal,
  ): Promise<AssistanceBrowserStatus> {
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    const managed = this.store.getManagedThread(environmentId, threadId);
    const isHelper = Boolean(
      owner?.spaceId &&
      this.store.getSpace(owner.spaceId)?.status === "active" &&
      managed?.managed &&
      managed.launchedByEcho &&
      managed.purpose === "helper" &&
      managed.spaceId === owner.spaceId &&
      (managed.assistanceActionId || isSupervisedBrowserThread(threadId)),
    );
    if (!isHelper || !owner?.spaceId || !managed) {
      throw new Error(
        "Scope violation: This is not a supervised assistance helper in an active Space.",
      );
    }
    const env = this.store.fleet.getEnvironment(environmentId);
    if (!env || env.status !== "connected") {
      return unavailableAssistanceStatus(
        "Echo couldn’t check this helper’s shared-view status because its machine is currently offline.",
      );
    }
    if (env.role === "worker" && !env.scopes.includes(AuthOrchestrationReadScope)) {
      return unavailableAssistanceStatus(
        "Echo couldn’t check this helper’s shared-view status because this machine connection lacks orchestration:read access.",
      );
    }
    // Bind status to the authorized launch (or the current capture on older
    // installations). A supervised thread ID alone grants no project access.
    const action =
      managed.assistanceActionId && this.store.actions.getAction(managed.assistanceActionId);
    const launch =
      action &&
      action.spaceId === owner.spaceId &&
      action.status === "resolved" &&
      action.resolution?.optionId === "approve" &&
      action.effect?.kind === "launch_thread" &&
      action.effect.supervisedAssistance &&
      action.effect.environmentId === environmentId
        ? action.effect
        : null;
    const db = this.store.database.db;
    const captured = db
      .prepare(
        "SELECT DISTINCT project_id FROM worker_capture WHERE environment_id=? AND thread_id=? AND assignment_revision=? AND space_id=? AND project_id IS NOT NULL LIMIT 2",
      )
      .all(environmentId, threadId, owner.revision, owner.spaceId);
    const projectId = launch?.projectId ?? (captured[0]?.project_id as ProjectId | undefined);
    if (
      !projectId ||
      (managed.assistanceActionId && !launch) ||
      captured.some((row) => row.project_id !== projectId)
    ) {
      return unavailableAssistanceStatus("Echo couldn’t verify the helper’s current Project.");
    }
    const isolated =
      environmentId === this.host.masterEnvironmentId &&
      projectId === "echo_helper_" + owner.spaceId;
    const guard = this.guardTarget(
      { environmentId, threadId, projectId: isolated ? null : projectId },
      AuthOrchestrationReadScope,
    );
    const ensureCurrent = () => {
      signal?.throwIfAborted();
      guard();
      if (!this.store.workerCapture.authorized(owner, projectId)) {
        throw new Error("The supervised helper was archived or access changed.");
      }
    };
    ensureCurrent();
    if (environmentId === this.host.masterEnvironmentId) {
      if (!this.host.readMasterSupervisedBrowserStatus) {
        return unavailableAssistanceStatus(
          "Echo couldn’t check this helper’s live shared-view status because this host does not expose viewer status.",
        );
      }
      try {
        const raw = await this.host.readMasterSupervisedBrowserStatus(threadId);
        ensureCurrent();
        return sanitizeSupervisedStatus(raw);
      } catch {
        ensureCurrent();
        return unavailableAssistanceStatus(
          "Echo couldn’t check this helper’s live shared-view status right now.",
        );
      }
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    ensureCurrent();
    try {
      const raw = await this.fetchJson<unknown>(
        endpointUrl,
        "/api/echo/supervised-browser-status",
        token,
        {
          method: "POST",
          ...(signal ? { signal } : {}),
          body: JSON.stringify({ threadId }),
        },
      );
      ensureCurrent();
      return sanitizeSupervisedStatus(raw);
    } catch (error) {
      ensureCurrent();
      const missingRoute =
        error instanceof Error &&
        (error.message.endsWith(" returned 404.") ||
          error.message.endsWith(" returned 405.") ||
          // Older non-prefixed helpers are only registered on the Master. The
          // worker route denies them, but scoped preview.list can still list tabs.
          (!isSupervisedBrowserThread(threadId) && error.message.endsWith(" returned 403.")));
      if (!missingRoute) {
        return unavailableAssistanceStatus(
          "Echo couldn’t reach the helper’s machine to check its live shared-view status.",
        );
      }
      // Older Echo or stock T3 workers still expose scoped preview.list under orchestration:read.
      try {
        const list = await this.callMachineWsRpc<{
          readonly sessions?: ReadonlyArray<{
            readonly threadId?: unknown;
            readonly tabId?: unknown;
            readonly runtime?: unknown;
            readonly automationOwner?: unknown;
            readonly reveal?: unknown;
          }>;
        }>(
          endpointUrl,
          token,
          WS_METHODS.previewList,
          { threadId },
          { ensureCurrent, timeoutMs: 2000 },
        );
        ensureCurrent();
        const sessions = Array.isArray(list?.sessions) ? list.sessions : null;
        if (!sessions) {
          return unavailableAssistanceStatus(
            "Echo couldn’t verify the helper’s shared tabs on this machine.",
          );
        }
        const matching = sessions.filter((tab) => {
          if (
            tab.threadId !== threadId ||
            tab.runtime !== "server" ||
            tab.reveal === false ||
            typeof tab.tabId !== "string" ||
            typeof tab.automationOwner !== "string"
          )
            return false;
          const parts = tab.automationOwner.split("\u0000");
          return (
            parts.length === 3 &&
            parts[0] === environmentId &&
            Boolean(parts[1]?.trim()) &&
            parts[2] === threadId
          );
        });
        const checkedAt = nowIso();
        if (matching.length === 0) {
          return {
            state: "missing",
            visible: false,
            tabLabels: [],
            controlOwner: null,
            checkedAt,
          };
        }
        const tabLabels = matching
          .slice(0, 16)
          .map((tab, position) => shortAssistanceTabLabel(String(tab.tabId), position));
        if (matching.length > 1) {
          return {
            state: "ambiguous",
            visible: false,
            tabLabels,
            controlOwner: null,
            checkedAt,
          };
        }
        return unavailableAssistanceStatus(
          "Echo found a shared tab on this machine, but couldn’t verify whether a viewer is currently displaying it.",
          tabLabels,
          checkedAt,
        );
      } catch {
        ensureCurrent();
        return unavailableAssistanceStatus(
          "Echo couldn’t check this helper’s live shared-view status right now.",
        );
      }
    }
  }

  async runApprovedCommand(config: CommandVerifierConfig, signal?: AbortSignal) {
    const { environmentId, projectId } = config;
    if (environmentId !== this.host.masterEnvironmentId) {
      throw new Error(
        "Command checks run on the Master. Use a Master project or a remote CI check.",
      );
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId && p.archivedAt == null);
    const cwd = project?.workspaceRoot;
    if (typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) {
      throw new Error(`Project workspace not found on Master for ${projectId}.`);
    }
    return runCommandVerifier(config, NodePath.resolve(cwd), signal);
  }

  async setWorkerRuntimeMode(
    shell: GatewayThreadShell,
    runtimeMode: RuntimeMode,
    commandId: string,
  ) {
    const ensureCurrent = this.guardTarget(shell, AuthOrchestrationOperateScope);
    if (shell.environmentId === this.host.masterEnvironmentId) {
      if (!this.host.setMasterWorkerRuntimeMode)
        throw new Error("This host cannot change worker permissions.");
      return this.host.setMasterWorkerRuntimeMode(shell, runtimeMode, commandId, ensureCurrent);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(shell.environmentId);
    await this.callMachineWsRpc(
      endpointUrl,
      token,
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      { type: "thread.runtime-mode.set", commandId, threadId: shell.threadId, runtimeMode },
      { ensureCurrent },
    );
  }

  async stopManagedThread(
    shell: GatewayThreadShell,
    commandId: string,
    checkOwner: () => void,
    options?: import("./T3Gateway.ts").GatewayStopOptions,
  ) {
    const { environmentId, threadId } = shell;
    checkOwner();
    if (environmentId === this.host.masterEnvironmentId) {
      if (!this.host.stopMasterThread) throw new Error("Stop is unavailable on this host.");
      return this.host.stopMasterThread(threadId, commandId, checkOwner, options?.heldOnly);
    }

    // Bind the stop to the current connected worker session and thread assignment without
    // broad guardTarget checks (active Space / linked Project) so Stop all can still halt
    // authorized workers belonging to archived Spaces or unlinked Projects.
    const session = this.store.fleet.getEnvironment(environmentId);
    const owner = this.store.getThreadAssignment(environmentId, threadId);
    const worker = this.store.getManagedThread(environmentId, threadId);
    // A successful live poll outranks cached reachability only for that same credential.
    const polled = options?.polledSession;
    const reached = Boolean(
      polled &&
      session?.endpointUrl === polled.endpointUrl &&
      session.sessionSecretRef === polled.sessionSecretRef,
    );
    const ensureStopAuthority = () => {
      checkOwner();
      const current = this.store.fleet.getEnvironment(environmentId);
      const assignment = this.store.getThreadAssignment(environmentId, threadId);
      const managed = this.store.getManagedThread(environmentId, threadId);
      if (
        !session ||
        (polled && !reached) ||
        (session.status !== "connected" && !(reached && session.status === "retrying")) ||
        !current ||
        (current.status !== "connected" && !(reached && current.status === "retrying")) ||
        (current.role === "worker" && !current.scopes.includes(AuthOrchestrationOperateScope)) ||
        current.endpointUrl !== session.endpointUrl ||
        current.sessionSecretRef !== session.sessionSecretRef ||
        assignment?.revision !== owner?.revision ||
        assignment?.spaceId !== owner?.spaceId ||
        managed?.managed !== worker?.managed ||
        managed?.purpose !== worker?.purpose
      ) {
        throw new Error("The worker connection or assignment changed. Refresh before continuing.");
      }
    };

    ensureStopAuthority();
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    ensureStopAuthority();

    const dispatchStopCommand = async (payload: Record<string, unknown>) => {
      ensureStopAuthority();
      await this.callMachineWsRpc(
        endpointUrl,
        token,
        ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
        payload,
        { beforeSend: ensureStopAuthority },
      );
    };

    const readStopProjection = async () => {
      ensureStopAuthority();
      let snapshot = await this.remoteProjection(endpointUrl, token, threadId);
      if (
        snapshot.thread.projectId !== undefined &&
        snapshot.thread.projectId !== shell.projectId
      ) {
        throw new Error("Missing or mismatched native thread projection.");
      }
      if (!Array.isArray(snapshot.projection.runs)) {
        throw new Error("Missing native runs for thread stop inspection.");
      }
      const initialMessages = Array.isArray(snapshot.projection.messages)
        ? snapshot.projection.messages
        : [];
      if (
        snapshot.hasMoreHistory &&
        hasUnresolvedEchoQueuedMessage(threadId, snapshot.projection.runs, initialMessages)
      ) {
        ensureStopAuthority();
        snapshot = await this.remoteProjection(endpointUrl, token, threadId, true);
        if (
          snapshot.thread.projectId !== undefined &&
          snapshot.thread.projectId !== shell.projectId
        ) {
          throw new Error("Missing or mismatched native thread projection.");
        }
        if (!Array.isArray(snapshot.projection.runs)) {
          throw new Error("Missing native runs for thread stop inspection.");
        }
      }
      return snapshot.projection;
    };

    const cancelEchoQueuedRuns = async (projection: Record<string, unknown>) => {
      const allRuns = projection.runs as ReadonlyArray<ThreadQueueRun>;
      const runs = options?.heldOnly ? allRuns.filter((run) => run?.queueHeld === true) : allRuns;
      const hasQueuedRuns = runs.some(
        (run) =>
          run != null &&
          run.status === "queued" &&
          (run.threadId == null || run.threadId === threadId),
      );
      if (!hasQueuedRuns) return new Set<string>();
      if (!Array.isArray(projection.messages)) {
        throw new Error("The worker did not return messages needed to inspect queued runs.");
      }
      const echoRunIds = selectQueuedEchoRunsToCancel(
        threadId,
        runs,
        projection.messages as ReadonlyArray<ThreadQueueMessage>,
      );
      const cancelled = new Set<string>();
      for (const runId of echoRunIds) {
        try {
          await dispatchStopCommand({
            type: "queued-run.cancel",
            commandId: `${commandId}:cancel:${runId}`,
            threadId,
            runId,
          });
          cancelled.add(runId);
        } catch (error) {
          if (isTransportOrAuthStopError(error)) throw error;
          const latest = await this.remoteProjection(endpointUrl, token, threadId).catch(
            () => null,
          );
          const latestRuns = Array.isArray(latest?.projection.runs)
            ? (latest.projection.runs as ReadonlyArray<ThreadQueueRun>)
            : [];
          const status = latestRuns.find((run) => run?.id === runId)?.status;
          if (status === "cancelled" || status === "rolled_back") {
            // Legacy fallback must exclude an already-cancelled run from remaining work.
            if (!options?.heldOnly) cancelled.add(runId);
            continue;
          }
          throw error;
        }
      }
      // An omitted message is not proof of ownership. Leave that draft alone
      // and report the incomplete stop, even if thread.stop already held it.
      if (hasUnresolvedEchoQueuedMessage(threadId, runs, projection.messages))
        throw new Error("The worker did not return all messages needed to inspect queued runs.");
      return cancelled;
    };

    if (options?.heldOnly) {
      return (await cancelEchoQueuedRuns(await readStopProjection())).size;
    }

    let stopError: unknown = null;
    try {
      await dispatchStopCommand({ type: "thread.stop", commandId, threadId });
    } catch (error) {
      if (!isUnsupportedThreadStopError(error)) throw error;
      stopError = error;
    }

    if (stopError === null) {
      const projection = await readStopProjection();
      await cancelEchoQueuedRuns(projection);
      return;
    }

    // Safe fallback for older T3 workers without `thread.stop`:
    // Cancel queued Echo runs before interrupting active runs so interruption cannot promote
    // them, and never overclaim if unheld non-Echo queued runs or background/subagent work remain.
    const projection = await readStopProjection();
    const cancelledEchoIds = await cancelEchoQueuedRuns(projection);
    const runs = projection.runs as ReadonlyArray<ThreadQueueRun>;
    const hasUnheldNonEchoQueued = runs.some(
      (run) =>
        run != null &&
        run.status === "queued" &&
        run.queueHeld !== true &&
        (run.threadId == null || run.threadId === threadId) &&
        !(typeof run.id === "string" && cancelledEchoIds.has(run.id)),
    );
    if (hasUnheldNonEchoQueued) {
      throw new Error(
        "This worker does not support thread.stop and cannot hold remaining queued runs.",
        { cause: stopError },
      );
    }
    const liveRuns = runs.filter(
      (run): run is ThreadQueueRun & { readonly id: string } =>
        run != null &&
        (run.threadId == null || run.threadId === threadId) &&
        typeof run.id === "string" &&
        run.id.length > 0 &&
        isLiveRunStatus(run.status),
    );
    for (const run of liveRuns) {
      try {
        await dispatchStopCommand({
          type: "run.interrupt",
          commandId: `${commandId}:interrupt:${run.id}`,
          threadId,
          runId: run.id,
        });
      } catch (error) {
        if (isTransportOrAuthStopError(error)) throw error;
        const latest = await this.remoteProjection(endpointUrl, token, threadId).catch(() => null);
        const latestRuns = Array.isArray(latest?.projection.runs)
          ? (latest.projection.runs as ReadonlyArray<ThreadQueueRun>)
          : [];
        const status = latestRuns.find((candidate) => candidate?.id === run.id)?.status;
        if (isTerminalRunStatus(status)) {
          continue;
        }
        throw error;
      }
    }
    const liveRunIds = new Set(liveRuns.map((run) => run.id));
    if (hasUnstoppableFallbackWork(shell, projection, liveRunIds)) {
      throw new Error(
        "This worker does not support thread.stop and could not confirm stopping background work or subagents.",
        { cause: stopError },
      );
    }
  }

  async controlRemoteWorker(
    shell: GatewayThreadShell,
    operation: "guidance" | "stop" | "archive",
    commandId: string,
    message?: string,
  ): Promise<void> {
    const { environmentId, threadId, latestRunId } = shell;
    if (environmentId === this.host.masterEnvironmentId || !latestRunId)
      throw new Error("Remote worker unavailable.");
    const ensureCurrent = this.guardTarget(shell, AuthOrchestrationOperateScope);
    const active =
      shell.activeRunId ??
      (shell.status === "working" || shell.status === "waiting" ? latestRunId : null);
    if (operation === "guidance" && active && active !== latestRunId) {
      throw new Error("The active worker run changed. Refresh the worker before steering.");
    }
    if (operation === "guidance" && active && message?.trimStart().startsWith("/")) {
      throw new Error("Send provider commands in the native thread after the current turn.");
    }
    if (operation === "guidance" && !active) {
      await this.executeEffect(
        prepareWorkerEffect({
          kind: "send_message",
          threadId,
          environmentId,
          message: message ?? "",
        }),
        commandId,
      );
      return;
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const command =
      operation === "stop"
        ? { type: "run.interrupt", commandId, threadId, runId: latestRunId }
        : operation === "archive"
          ? { type: "thread.archive", commandId, threadId }
          : {
              type: "message.dispatch",
              commandId,
              threadId,
              createdBy: "user",
              creationSource: "server",
              messageId: "msg_" + commandId,
              text: message,
              attachments: [],
              // T3 resolves a delivery intent against whichever run is active when it
              // receives the command. Preserve the user's explicit target across races.
              dispatchMode: { type: "steer_active", targetRunId: latestRunId },
            };
    await this.callMachineWsRpc(
      endpointUrl,
      token,
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      command,
      {
        beforeSend: () => {
          ensureCurrent();
          if (operation === "guidance" && this.store.automationPause)
            throw new AutomationPausedError({ message: "Automation is paused." });
        },
      },
    );
  }

  private async inheritedReviewModel(spaceId: SpaceId): Promise<ModelSelection> {
    const profile = this.store.getPolicy(spaceId)?.orchestratorProfile;
    const threadId = this.store.getSpace(spaceId)?.orchestratorThreadId;
    // Automatic keeps the account of the live Space conversation, even if the
    // Master's provider order changed. Never discover an account on the worker.
    try {
      if (profile) {
        const current =
          !profile.provider && threadId
            ? await this.host.readMasterOrchestratorModelSelection?.(threadId)
            : null;
        const selection = current ?? (await this.host.resolveOrchestratorProfile?.(profile));
        if (selection) return selection;
      }
    } catch {
      // Provider errors can contain private account configuration.
    }
    throw new WorkerModelConfigurationError({
      message:
        "Echo couldn’t determine this Space’s Orchestrator model. Check the Orchestrator account on the Master or choose a separate Review model.",
    });
  }

  async readWorkerCommand(
    spaceId: SpaceId,
    effect: WorkerCommand,
    commandId: string,
    threadId: ThreadId,
  ) {
    if (effect.kind === "send_message" && effect.threadId !== threadId) return null;
    const { environmentId } = effect;
    const helperProject = ("echo_helper_" + spaceId) as ProjectId;
    const managed =
      effect.kind === "send_message" && this.store.getManagedThread(environmentId, threadId);
    // Isolated helpers intentionally have no Project link. Bind their reads to
    // the same supervised Master workspace as the original dispatch.
    const isolated =
      environmentId === this.host.masterEnvironmentId &&
      (effect.kind === "launch_thread"
        ? effect.projectId === helperProject &&
          effect.purpose === "helper" &&
          effect.runtimeMode === "approval-required" &&
          !effect.useWorktree &&
          !effect.baseBranch
        : managed &&
          managed.managed &&
          managed.launchedByEcho &&
          managed.purpose === "helper" &&
          managed.spaceId === spaceId &&
          this.store.getThreadAssignment(environmentId, threadId)?.spaceId === spaceId &&
          !this.store.listSpaceProjects(spaceId).length);
    const projectId = isolated
      ? helperProject
      : effect.kind === "launch_thread"
        ? effect.projectId
        : undefined;
    const guard = this.guardTarget(
      { environmentId, threadId, ...(!isolated && projectId && { projectId }) },
      AuthOrchestrationReadScope,
      spaceId,
      undefined,
      effect.kind === "launch_thread",
    );
    const ensureCurrent = (project?: ProjectId | null) => {
      if (isolated) requireAssistanceTarget(this.store, spaceId, environmentId, helperProject);
      guard(isolated ? null : project);
    };
    ensureCurrent();
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const messageId = "msg_" + commandId;
    const text = effect.kind === "send_message" ? effect.message : effect.prompt;
    // Never use the latest run or text alone as evidence. Positive matches
    // require the original native message ID on this exact thread.
    for (const full of [false, true]) {
      ensureCurrent();
      const { projection, thread, hasMoreHistory } = await this.remoteProjection(
        endpointUrl,
        token,
        threadId,
        full,
        projectId,
      );
      const identity = nativeIdentity(environmentId, thread);
      if (!identity || thread.archivedAt != null) return null;
      if (isolated && (thread.runtimeMode !== "approval-required" || thread.worktreePath !== null))
        return null;
      ensureCurrent(identity.projectId);
      const messages = Array.isArray(projection.messages)
        ? projection.messages.filter((m) => m?.id === messageId)
        : [];
      const runs = Array.isArray(projection.runs)
        ? projection.runs.filter((run) => run?.userMessageId === messageId)
        : [];
      if (messages.length > 1 || runs.length > 1) return null;
      if (messages.length === 1 && (messages[0].role !== "user" || messages[0].text !== text))
        return null;
      const { runId } = launchedWorkerRun({ runs }, messageId);
      if (runId && messages[0]?.runId && messages[0].runId !== runId) return null;
      if (runId || messages.length === 1) return { threadId, ...(runId && { runId }) };
      if (!hasMoreHistory) break;
    }
    return null;
  }

  async executeEffect(
    effect: EffectPayload,
    t3CommandId: string,
    workerModel?: ModelSelection | null,
    spaceId?: SpaceId | null,
    denialPauseId?: string | null,
    ensureCheckout?: CheckoutGuard,
    targetThreadId?: ThreadId,
  ) {
    let submitted = false;
    try {
      return await this.executeNativeEffect(
        effect,
        t3CommandId,
        workerModel,
        spaceId,
        denialPauseId,
        ensureCheckout,
        targetThreadId,
        () => {
          submitted = true;
        },
      );
    } catch (error) {
      if (
        !targetThreadId ||
        submitted ||
        isAutomationPausedError(error) ||
        is(WorkerModelConfigurationError)(error)
      )
        throw error;
      throw new WorkerNotDeliveredError({
        message: error instanceof Error ? error.message : "The worker command could not be sent.",
      });
    }
  }

  private async executeNativeEffect(
    effect: EffectPayload,
    t3CommandId: string,
    workerModel: ModelSelection | null | undefined,
    spaceId: SpaceId | null | undefined,
    denialPauseId: string | null | undefined,
    ensureCheckout: CheckoutGuard | undefined,
    targetThreadId: ThreadId | undefined,
    submitted: () => void,
  ): Promise<{ readonly threadId?: ThreadId; readonly runId?: RunId; readonly detail?: string }> {
    const ensureRunning: CheckoutGuard = (project) => {
      ensureCheckout?.(project);
      // Provider lookup or remote connection setup can outlive a permission change.
      if (effect.kind === "launch_thread" && spaceId)
        assertWorkerLaunchMode(effect, this.store.getPolicy(spaceId));
      const pause = this.store.automationPause;
      const internalDecline =
        effect.kind === "answer_request" &&
        effect.decision === "reject" &&
        t3CommandId.startsWith("echo:orch-decline:");
      if (
        pause &&
        (this.store.automationDispatches.stopping ||
          !(internalDecline || (pause === denialPauseId && isNativeDenial(effect))))
      )
        throw new AutomationPausedError({ message: "Automation is paused." });
    };
    ensureRunning();
    const reviewSpaceId =
      effect.kind === "launch_thread" &&
      effect.purpose === "review" &&
      !workerModel &&
      effect.provider === undefined &&
      effect.model === undefined
        ? spaceId
        : null;
    if (effect.environmentId === this.host.masterEnvironmentId && this.host.executeMasterEffect) {
      // Local provider and repository lookups can outlive a Project link, even
      // for launches and merges without a thread. Internal replies omit the Space.
      let guard: (() => void) | undefined;
      if (spaceId !== undefined) {
        if (
          spaceId &&
          effect.kind === "launch_thread" &&
          effect.purpose === "helper" &&
          effect.runtimeMode === "approval-required" &&
          effect.projectId === "echo_helper_" + spaceId
        ) {
          // Isolated helpers require a Space with no linked Project.
          guard = () =>
            requireAssistanceTarget(this.store, spaceId, effect.environmentId, effect.projectId);
        } else {
          guard = this.guardTarget(effect, AuthOrchestrationOperateScope, spaceId);
        }
      }
      const model = reviewSpaceId ? await this.inheritedReviewModel(reviewSpaceId) : workerModel;
      // Older hosts have no explicit pre-send hook. Conservatively treat a
      // failure after entering such a host as possible acceptance.
      if (!this.host.checksBeforeWorkerDispatch) submitted();
      return this.host.executeMasterEffect(
        effect,
        t3CommandId,
        model,
        (project) => {
          ensureRunning(project);
          guard?.();
          submitted();
        },
        targetThreadId,
      );
    }

    const writesSourceControl = effectClassOf(effect.kind) !== "steer";
    const guard = this.guardTarget(
      effect,
      AuthOrchestrationOperateScope,
      spaceId,
      writesSourceControl ? AuthSourceControlWriteScope : undefined,
    );
    const ensureCurrent: typeof guard = (projectId) => {
      ensureRunning();
      guard(projectId);
    };
    const { endpointUrl, token } = await this.resolveEndpoint(effect.environmentId);

    switch (effect.kind) {
      case "answer_request": {
        let preSnapshot:
          | {
              readonly projection: Record<string, unknown>;
              readonly thread: Record<string, unknown>;
              readonly hasMoreHistory: boolean;
            }
          | undefined;
        const loadPreProjection = async (full = false) => {
          if (!full && preSnapshot) return preSnapshot;
          const snap = await this.remoteProjection(endpointUrl, token, effect.threadId, full);
          preSnapshot = snap;
          return snap;
        };
        const requestTarget = (projection?: Record<string, unknown>) =>
          nativeRequestTarget(projection, effect.requestId);
        const response = await resolveRequestResponse(effect, async () => {
          let snap = await loadPreProjection();
          if (
            !effect.decision &&
            snap.hasMoreHistory &&
            !requestTarget(snap.projection).hasInputCard
          ) {
            snap = await loadPreProjection(true);
          }
          return snap.projection;
        });
        if (!preSnapshot) await loadPreProjection().catch(() => undefined);
        let target = requestTarget(preSnapshot?.projection);
        if (
          preSnapshot?.hasMoreHistory &&
          (!target.found || (target.capability === "live" && !target.liveRunId))
        ) {
          const full = await loadPreProjection(true).catch(() => undefined);
          if (full) target = requestTarget(full.projection);
        }
        const { capability, liveRunId } = target;
        const preProjectId =
          preSnapshot && nativeIdentity(effect.environmentId, preSnapshot.thread)?.projectId;
        ensureCurrent();
        const receipt = await this.callMachineWsRpc<{ readonly runId?: RunId }>(
          endpointUrl,
          token,
          ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          {
            type: "runtime-request.respond",
            commandId: t3CommandId,
            threadId: effect.threadId,
            requestId: effect.requestId,
            ...response,
          },
          { beforeSend: ensureCurrent },
        );
        if (receipt?.runId) {
          guard();
          return { threadId: effect.threadId, runId: receipt.runId };
        }
        const declined = response.decision === "decline" || response.decision === "cancel";
        if (declined) return { threadId: effect.threadId };
        if (capability === "message" || !response.decision) {
          // Stock T3 only returns a sequence number. For message-mode replies, only
          // attribute a run explicitly created for `async-answer:<requestId>`; steered
          // replies and read misses stay uncorrelated instead of falling back to the old run.
          const accepted = await this.remoteProjection(endpointUrl, token, effect.threadId).catch(
            () => undefined,
          );
          guard();
          if (accepted) {
            const acceptedProjectId = nativeIdentity(
              effect.environmentId,
              accepted.thread,
            )?.projectId;
            if (preProjectId === undefined || acceptedProjectId === preProjectId) {
              const launched = launchedWorkerRun(
                accepted.projection as Parameters<typeof launchedWorkerRun>[0],
                `async-answer:${effect.requestId}`,
              );
              if (launched.runId) return { threadId: effect.threadId, runId: launched.runId };
              const resolved = requestTarget(accepted.projection);
              const resolvedCapability = resolved.capability;
              if (resolvedCapability === "message" || capability === "message") {
                return { threadId: effect.threadId };
              }
              if ((resolvedCapability ?? capability) === "live") {
                const resolvedLiveRunId = liveRunId ?? resolved.liveRunId;
                return {
                  threadId: effect.threadId,
                  ...(resolvedLiveRunId ? { runId: resolvedLiveRunId } : {}),
                };
              }
            }
            return { threadId: effect.threadId };
          }
          return {
            threadId: effect.threadId,
            ...(capability === "live" && liveRunId ? { runId: liveRunId } : {}),
          };
        }
        guard();
        return {
          threadId: effect.threadId,
          ...(capability === "live" && liveRunId ? { runId: liveRunId } : {}),
        };
      }

      case "settle_thread": {
        await this.callMachineWsRpc(
          endpointUrl,
          token,
          ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          {
            type: "thread.settle",
            commandId: t3CommandId,
            threadId: effect.threadId,
            expectedLatestRunId: effect.expectedLatestRunId,
          },
          { beforeSend: ensureCurrent },
        );
        return { threadId: effect.threadId };
      }

      case "send_message": {
        // Stock v0.1.16 exposes message.dispatch.outputSchema, but its launch decoder drops it.
        // Ask other versions for an explicit capability before issuing any command.
        let supported = /^v?0\.1\.16$/u.test(
          this.store.fleet.getEnvironment(effect.environmentId)?.t3Version ?? "",
        );
        if (effect.workerReport && !supported) {
          const config = await this.callMachineWsRpc<unknown>(
            endpointUrl,
            token,
            WS_METHODS.serverGetConfig,
            {},
          ).catch(() => null);
          supported = supportsRemoteLaunch(config, "echoWorkerReportV1");
        }
        const readProjection = async () => {
          const { projection, thread } = await this.remoteProjection(
            endpointUrl,
            token,
            effect.threadId,
          );
          const identity = nativeIdentity(effect.environmentId, thread);
          if (
            !identity ||
            thread.archivedAt != null ||
            !Array.isArray(projection.runs) ||
            projection.runs.some((run) => !run || typeof run.status !== "string")
          )
            throw new Error("The worker thread is unavailable or changed.");
          return { projectId: identity.projectId, runs: projection.runs };
        };
        const projection = await readProjection();
        const hasActiveRun = hasActiveThreadRun(projection.runs);
        const messageId = `msg_${t3CommandId}`;
        const receipt = await this.callMachineWsRpc<{ readonly runId?: RunId }>(
          endpointUrl,
          token,
          ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "server",
            commandId: t3CommandId,
            threadId: effect.threadId,
            messageId,
            text: effect.message,
            attachments: [],
            ...workerDelivery(effect, hasActiveRun, supported),
          },
          {
            beforeSend: () => {
              ensureCurrent(projection.projectId);
              submitted();
            },
          },
        );
        if (receipt?.runId) return { threadId: effect.threadId, runId: receipt.runId };
        // Stock T3 only returns a sequence number. A read miss after acceptance is not a
        // failed command and must not resend or associate the latest unrelated run.
        const accepted = effect.workerReport
          ? await readProjection().catch(() => undefined)
          : undefined;
        guard(projection.projectId);
        return {
          threadId: effect.threadId,
          ...(accepted && accepted.projectId === projection.projectId
            ? launchedWorkerRun(accepted, messageId)
            : {}),
        };
      }

      case "launch_thread": {
        const projects = await this.listRemoteProjects(endpointUrl, token);
        const project = projects.find((p) => String(p.id) === effect.projectId);
        if (!project) throw new Error("The worker Project no longer exists.");
        const config = await this.callMachineWsRpc<unknown>(
          endpointUrl,
          token,
          WS_METHODS.serverGetConfig,
          {},
        );
        const assistanceId = effect.supervisedAssistance
          ? supervisedBrowserThreadId(t3CommandId)
          : undefined;
        if (assistanceId && !supportsRemoteLaunch(config, "echoSupervisedBrowserV1"))
          throw new Error(SUPERVISED_BROWSER_UNAVAILABLE);
        const requestedThread = assistanceId ?? targetThreadId;
        const modelSelection = resolveWorkerModel({
          launch: effect,
          workerModel: reviewSpaceId ? await this.inheritedReviewModel(reviewSpaceId) : workerModel,
          ...readRemoteWorkerConfig(config, project),
        });

        const workspaceStrategy =
          effect.useWorktree === false
            ? { type: "root" as const }
            : effect.useWorktree === true ||
                (effect.baseBranch && effect.baseBranch.trim().length > 0)
              ? { type: "worktree" as const, baseRef: effect.baseBranch?.trim() || "HEAD" }
              : { type: "root" as const };

        const messageId = `msg_${t3CommandId}`;
        const launched = await this.callMachineWsRpc<{
          readonly threadId: ThreadId;
          readonly projection?: Parameters<typeof launchedWorkerRun>[0] & {
            readonly thread?: { id: ThreadId; projectId: ProjectId };
          };
        }>(
          endpointUrl,
          token,
          ORCHESTRATION_V2_WS_METHODS.launchThread,
          {
            commandId: t3CommandId,
            ...(requestedThread ? { threadId: requestedThread } : {}),
            creationSource: "server",
            projectId: effect.projectId,
            ...(effect.group ? { group: effect.group } : {}),
            title: effect.title?.trim() || effect.prompt.slice(0, 72).trim() || "Echo thread",
            modelSelection,
            runtimeMode: workerLaunchMode(effect),
            interactionMode: "default",
            workspaceStrategy,
            initialMessage: {
              messageId,
              text: effect.prompt,
              attachments: [],
              ...workerOutput(effect, supportsRemoteLaunch(config, "echoWorkerReportV1")),
            },
          },
          {
            beforeSend: () => {
              ensureRunning(project);
              guard();
              submitted();
            },
          },
        );
        if (
          typeof launched?.threadId !== "string" ||
          !launched.threadId.trim() ||
          (requestedThread && launched.threadId !== requestedThread) ||
          launched.projection?.thread?.id !== launched.threadId ||
          launched.projection.thread.projectId !== effect.projectId
        )
          throw new Error("The worker did not confirm the launched thread.");
        return {
          threadId: launched.threadId,
          ...launchedWorkerRun(launched.projection, messageId),
        };
      }

      case "publish_branch": {
        const cwd = await this.resolveRemoteCwdForEffect(
          endpointUrl,
          token,
          effect.projectId,
          effect.threadId,
        );
        await this.callMachineWsRpc(
          endpointUrl,
          token,
          WS_METHODS.gitRunStackedAction,
          {
            actionId: t3CommandId,
            cwd,
            action: "push",
            expectedBranch: effect.branch,
            threadId: effect.threadId,
            projectId: effect.projectId,
          },
          { stream: true, beforeSend: ensureCurrent },
        );
        return { threadId: effect.threadId, detail: `Pushed branch ${effect.branch}` };
      }

      case "open_pr": {
        const cwd = await this.resolveRemoteCwdForEffect(
          endpointUrl,
          token,
          effect.projectId,
          effect.threadId,
        );
        await this.callMachineWsRpc(
          endpointUrl,
          token,
          WS_METHODS.gitRunStackedAction,
          {
            actionId: t3CommandId,
            cwd,
            action: "create_pr",
            expectedBranch: effect.branch,
            threadId: effect.threadId,
            projectId: effect.projectId,
          },
          { stream: true, beforeSend: ensureCurrent },
        );
        return { threadId: effect.threadId, detail: `Opened PR from ${effect.branch}` };
      }

      case "merge_pr": {
        const projects = await this.listRemoteProjects(endpointUrl, token);
        const project = projects.find((p) => String(p.id) === effect.projectId);
        const repository = this.resolveRepositoryFromProject(project);
        if (!repository) {
          throw new Error(
            `Repository identity unavailable on worker for project ${effect.projectId}`,
          );
        }
        const expectedHeadSha =
          effect.expectedHeadSha ||
          (
            await this.readPullRequest(
              effect.environmentId,
              effect.projectId,
              effect.pullRequestNumber,
            )
          )?.headSha;
        await this.callMachineWsRpc(
          endpointUrl,
          token,
          WS_METHODS.pullRequestsRunAction,
          {
            projectId: effect.projectId,
            repository,
            number: effect.pullRequestNumber,
            action: "merge",
            mergeMethod: effect.method,
            ...(expectedHeadSha ? { expectedHeadSha } : {}),
            replyWithSummary: true,
          },
          { beforeSend: ensureCurrent },
        );
        return { detail: `Merged PR #${effect.pullRequestNumber} via ${effect.method}` };
      }
    }
  }

  private async resolveRemoteCwdForEffect(
    endpointUrl: string,
    token: string,
    projectId: ProjectId,
    threadId?: ThreadId,
  ): Promise<string> {
    if (threadId) {
      const { thread } = await this.remoteProjection(
        endpointUrl,
        token,
        threadId,
        false,
        projectId,
      );
      if (typeof thread.worktreePath === "string" && thread.worktreePath.trim())
        return thread.worktreePath;
      // Only an explicit null means this thread runs in the project checkout.
      if (thread.worktreePath !== null) throw new Error("The worker checkout is unknown.");
    }
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId);
    const cwd = typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null;
    if (!cwd) {
      throw new Error(`Project workspace not found on worker for ${projectId}`);
    }
    return cwd;
  }

  async ensureMasterOrchestratorThread(input: {
    readonly existingThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
  }): Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }> {
    if (!this.host.ensureMasterOrchestratorThread) {
      throw new Error("Master host does not implement ensureMasterOrchestratorThread.");
    }
    return this.host.ensureMasterOrchestratorThread(input);
  }

  async sendMasterOrchestratorWake(input: {
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title?: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly options?: ModelSelection["options"];
    readonly prompt: string;
    readonly notification?: import("./T3Gateway.ts").OrchestratorWakeNotification;
  }): Promise<{ readonly threadId: ThreadId; readonly runId: RunId | null }> {
    if (!this.host.sendMasterOrchestratorMessage) {
      throw new WakeNotDeliveredError({
        message:
          "Master host does not implement sendMasterOrchestratorMessage; cannot dispatch orchestrator turn.",
      });
    }
    // Host failures pass through unchanged. Only the host knows whether it dispatched.
    const res = await this.host.sendMasterOrchestratorMessage({
      ensureRunning: () => {
        if (this.store.automationPause) throw new Error("Automation is paused.");
      },
      threadId: input.orchestratorThreadId,
      workspacePath: input.workspacePath,
      title: input.title ?? ROOT_ORCHESTRATOR_TITLE,
      provider: input.provider,
      model: input.model,
      ...(input.options ? { options: input.options } : {}),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      prompt: input.prompt,
      ...(input.notification === undefined ? {} : { notification: input.notification }),
    });
    return {
      threadId: res.threadId,
      runId: res.runId ?? null,
    };
  }
}
