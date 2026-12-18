import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path helper exported for direct unit testing.
import * as NodePath from "node:path";
import { modelSelectionCommandType, withLegacyUltracodeEffort } from "@t3tools/shared/model";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  AuthAdministrativeClientScopes,
  McpServerName,
  type AuthSessionId,
  type CommandId,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type ProjectId as T3ProjectId,
  type ProviderInstanceId,
  type ProviderOptionDescriptor,
  type RunId as T3RunId,
  type RuntimeRequestId,
  type ThreadId as T3ThreadId,
} from "@t3tools/contracts";
import {
  EchoRpcError,
  ROOT_ORCHESTRATOR_TITLE,
  echoProviderReady,
  supportsEchoIsolation,
  workerLaunchMode,
  type EchoProviderCandidate,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import {
  captureWorkerRuns,
  hasActiveThreadRun,
  hasUnresolvedEchoQueuedMessage,
  isTransportOrAuthStopError,
  nativeThreadDigest,
  nativeThreadShell,
  selectQueuedEchoRunsToCancel,
  supervisedBrowserThreadId,
  workerRunSelection,
  narrowDeviceScopes,
  resolveRequestResponse,
  resolveWorkerModel,
  launchedWorkerRun,
  workerDelivery,
  workerOutput,
  isVerifiedPullRequestMiss,
  WakeNotDeliveredError,
} from "@echo/server";
import type {
  EchoHost,
  GatewayDiffSnapshot,
  GatewayPullRequestState,
  GatewayThreadDigest,
  GatewayThreadShell,
} from "@echo/server";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { ExecutionRoles, restrictedProject, sameModelSelection } from "./executionRoles.ts";
import { readLiveSupervisedBrowserStatus } from "./integration/supervisedPreview.ts";
import { readOrchestratorHistory } from "./orchestratorHistory.ts";
import {
  clarificationMessage,
  clarificationStatus,
  createClarificationOpener,
  waitForClarificationReply,
} from "./clarification.ts";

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

function unquoteGitDiffPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

export function parseUnifiedDiff(diffText: string): {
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

  for (const line of diffText.split(/\r?\n/u)) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      const quotedMatch =
        /^diff --git "(?:a\/)?((?:[^"\\]|\\.)+)" "(?:b\/)?((?:[^"\\]|\\.)+)"$/u.exec(line);
      const plainMatch = /^diff --git a\/.+ b\/(.+)$/u.exec(line);
      const filePath = quotedMatch
        ? unquoteGitDiffPath(`"${quotedMatch[2]!}"`)
        : plainMatch
          ? plainMatch[1]!
          : null;
      if (filePath) {
        current = { path: filePath, additions: 0, deletions: 0 };
        files.push(current);
      } else {
        current = null;
      }
      continue;
    }
    if (!current) continue;
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("+++ b/")) {
        const headerPath = unquoteGitDiffPath(line.slice("+++ b/".length));
        if (headerPath) current.path = headerPath;
      } else if (line.startsWith('+++ "b/')) {
        const headerPath = unquoteGitDiffPath(`"${line.slice('+++ "b/'.length)}`);
        if (headerPath) current.path = headerPath;
      }
      continue;
    }
    if (line.startsWith("+")) {
      current.additions += 1;
      totalAdditions += 1;
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      totalDeletions += 1;
    }
  }
  return { files, additions: totalAdditions, deletions: totalDeletions };
}

/**
 * Verifies that `relativePath` resolves strictly within `root` without prefix-collision
 * bypasses (e.g. `/srv/repo` vs `/srv/repo-secret/key`).
 */
export function isPathWithinRoot(root: string, relativePath: string): boolean {
  if (!relativePath || relativePath.includes("\0")) return false;
  const resolvedRoot = NodePath.resolve(root);
  const resolvedTarget = NodePath.resolve(resolvedRoot, relativePath);
  const rel = NodePath.relative(resolvedRoot, resolvedTarget);
  return !rel.startsWith("..") && !NodePath.isAbsolute(rel);
}

export const LOCKED_ORCHESTRATOR_RUNTIME_MODE = "approval-required" as const;

export const ECHO_MCP_SERVER_NAME = McpServerName.make("echo");

/**
 * Resolves the Master server's live loopback HTTP base URL from the bound `HttpServer` address
 * (falling back to `config.port` when no `HttpServer` service is present, e.g. in unit tests).
 * Always yields a loopback host (`127.0.0.1` or `[::1]`) even when the
 * server binds `0.0.0.0`, `::`, or an ephemeral `--port 0`.
 */
export function resolveMasterLoopbackUrl(
  address: HttpServer.HttpServer["Service"]["address"] | undefined,
  fallbackPort: number,
): string {
  if (address !== undefined && NetAddress.isInetAddress(address)) {
    const ipText = NetAddress.formatIp(address.address);
    const isLoopback =
      NetAddress.isUnspecified(address.address) ||
      ipText === "::1" ||
      ipText === "0:0:0:0:0:0:0:1" ||
      ipText.startsWith("127.");
    const host =
      NetAddress.isUnspecified(address.address) || !isLoopback
        ? "127.0.0.1"
        : NetAddress.formatUrlHostString(ipText);
    return `http://${host}:${address.port}`;
  }
  return `http://127.0.0.1:${fallbackPort}`;
}

/**
 * Every Echo Master orchestrator thread MUST stay locked
 * to `runtimeMode: "approval-required"`. Dispatches `thread.runtime-mode.set` whenever an
 * existing thread drifted to another mode (e.g. `full-access` or `auto`).
 */
export async function enforceOrchestratorThreadRuntimeMode(input: {
  readonly threadId: T3ThreadId;
  readonly currentRuntimeMode: string | undefined;
  readonly createCommandId: () => Promise<CommandId>;
  readonly dispatch: (command: {
    readonly type: "thread.runtime-mode.set";
    readonly commandId: CommandId;
    readonly threadId: T3ThreadId;
    readonly runtimeMode: typeof LOCKED_ORCHESTRATOR_RUNTIME_MODE;
  }) => Promise<unknown>;
}): Promise<boolean> {
  if (input.currentRuntimeMode === LOCKED_ORCHESTRATOR_RUNTIME_MODE) {
    return false;
  }
  const commandId = await input.createCommandId();
  await input.dispatch({
    type: "thread.runtime-mode.set",
    commandId,
    threadId: input.threadId,
    runtimeMode: LOCKED_ORCHESTRATOR_RUNTIME_MODE,
  });
  return true;
}

export interface ProviderCandidate extends EchoProviderCandidate {
  readonly instanceId: ProviderInstanceId;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly isLegacy?: boolean | undefined;
    readonly capabilities?: {
      readonly optionDescriptors?:
        | ReadonlyArray<
            | ProviderOptionDescriptor
            | { readonly id: string; readonly role?: string; readonly type?: undefined }
          >
        | undefined;
    } | null;
  }>;
}

export function resolveModelSelectionFromProviders(
  candidates: ReadonlyArray<ProviderCandidate>,
  preferredProvider?: string,
  preferredModel?: string,
  preferredEffort?: string,
  preferredOptions?: ModelSelection["options"],
): ModelSelection {
  const preference = preferredProvider?.trim();
  const normalizedPref =
    preferredOptions === undefined &&
    preference === "claude" &&
    !candidates.some((entry) => entry.instanceId === preference)
      ? "claudeAgent"
      : preference || undefined;
  const trimmedModel = preferredModel?.trim() || undefined;
  const trimmedEffort = preferredEffort?.trim() || undefined;

  // Driver names are not account identities. A saved instance must resolve exactly.
  const chosenProvider = normalizedPref
    ? candidates.find((candidate) => candidate.instanceId === normalizedPref)
    : candidates.find(echoProviderReady);
  if (chosenProvider && !supportsEchoIsolation(chosenProvider.driver ?? "")) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "This provider cannot isolate Echo tools. Choose Claude Code or Codex.",
    });
  }
  if (!chosenProvider || !echoProviderReady(chosenProvider) || (!normalizedPref && trimmedModel)) {
    throw new EchoRpcError({
      code: "unavailable",
      reason:
        "Choose an enabled, signed-in Claude Code or Codex account in Settings → Providers on the Master.",
    });
  }

  const buildEffortOptions = (
    provider: ProviderCandidate | undefined,
    modelEntry: ProviderCandidate["models"][number] | undefined,
  ): ModelSelection["options"] | undefined => {
    if (!trimmedEffort) return undefined;
    const descriptors = modelEntry?.capabilities?.optionDescriptors ?? [];
    const matchedDescriptor = descriptors.find(
      (d) => d.role === "reasoning" || d.id === "effort" || d.id === "reasoningEffort",
    );
    const optionId =
      matchedDescriptor?.id ??
      (provider?.driver === "codex" ||
      provider?.instanceId === ("codex" as ProviderInstanceId) ||
      normalizedPref === "codex"
        ? "reasoningEffort"
        : "effort");
    return [{ id: optionId, value: trimmedEffort }];
  };

  const selectedModel = chosenProvider.models.find(
    (entry) =>
      !entry.isLegacy && entry.slug.trim() && (!trimmedModel || entry.slug === trimmedModel),
  );
  if (!selectedModel) {
    throw new Error(
      "The selected model is unavailable on this account. Choose another Orchestrator model in Settings.",
    );
  }
  // Traits are provider data. Session permissions and prompt injection are not
  // model preferences, even when a provider advertises them as options.
  if (trimmedEffort && preferredOptions !== undefined)
    throw new EchoRpcError({ code: "invalid_input", reason: "Choose reasoning effort only once." });
  const options = preferredOptions?.length
    ? preferredOptions
    : buildEffortOptions(chosenProvider, selectedModel);
  const descriptors = selectedModel.capabilities?.optionDescriptors ?? [];
  const effort = descriptors.find((entry) => entry.id === "effort");
  // Validate both current Claude traits, but keep the saved representation for
  // exact comparisons with existing threads. The native compiler converts it on use.
  const checkedOptions =
    chosenProvider.driver === "claudeAgent" &&
    effort?.type === "select" &&
    !effort.promptInjectedValues?.includes("ultracode")
      ? withLegacyUltracodeEffort(
          descriptors.filter((entry) => entry.type !== undefined),
          options,
        )
      : options;
  const seen = new Set<string>();
  for (const { id, value } of checkedOptions ?? []) {
    const descriptor = descriptors.find((entry) => entry.id === id);
    // Older servers advertised only an effort id, with no choice metadata.
    if (
      trimmedEffort &&
      !descriptor?.type &&
      descriptor?.role !== "mode" &&
      (descriptor || descriptors.length === 0)
    )
      continue;
    const valid =
      descriptor?.type === "boolean"
        ? typeof value === "boolean"
        : descriptor?.type === "select" &&
          typeof value === "string" &&
          descriptor.options?.some((choice) => choice.id === value) &&
          !descriptor.promptInjectedValues?.includes(value);
    if (!valid || descriptor?.role === "mode" || seen.has(id)) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason:
          "These model options are unavailable. Choose the model and its traits again in Settings.",
      });
    }
    seen.add(id);
  }
  return {
    instanceId: chosenProvider.instanceId,
    model: selectedModel.slug,
    ...(options ? { options } : {}),
  };
}

/**
 * Validates and normalizes an HTTP(S) base URL (origin + optional path prefix without trailing slash).
 * Rejects non-HTTP schemes (e.g. `echo://`, `javascript:`) and invalid URLs.
 */
export function normalizeHttpBaseUrl(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/u, "");
    return cleanPath.length > 0 ? `${parsed.origin}${cleanPath}` : parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the reachable base URL used for Master device-enrolment pairing links:
 * 1. Explicit `ECHO_PUBLIC_URL` when configured.
 * 2. The incoming request's non-loopback HTTP(S) origin (e.g. Tailscale Serve / VPS domain / LAN IP).
 * 3. Fallback to Master's local loopback URL.
 */
export function resolvePublicPairingBaseUrl(input: {
  readonly configuredPublicUrl?: string | null | undefined;
  readonly requestOrigin?: string | null | undefined;
  readonly loopbackUrl: string;
}): string {
  const configured = normalizeHttpBaseUrl(input.configuredPublicUrl);
  if (configured !== null) return configured;

  const observed = normalizeHttpBaseUrl(input.requestOrigin);
  if (observed !== null) {
    try {
      const host = new URL(observed).hostname;
      if (!isLocalLoopbackHost(host)) {
        return observed;
      }
    } catch {
      // fall through to loopback
    }
  }

  return input.loopbackUrl.replace(/\/+$/u, "");
}

const GENERIC_MASTER_LABELS = new Set(["local environment", "local", "windows", "master"]);

export function resolveMasterDisplayName(input: {
  readonly configuredName?: string | null | undefined;
  readonly descriptorLabel?: string | null | undefined;
  readonly hostname?: string | null | undefined;
}): string {
  const explicit = input.configuredName?.trim();
  if (explicit) return explicit;

  const descriptorLabel = input.descriptorLabel?.trim();
  if (descriptorLabel && !GENERIC_MASTER_LABELS.has(descriptorLabel.toLowerCase())) {
    return descriptorLabel;
  }

  const host = input.hostname?.trim();
  if (host && host.toLowerCase() !== "localhost") {
    return host;
  }

  return descriptorLabel || "Master";
}

/**
 * Sole adapter connecting `@echo/server` to the Master T3 Code server process.
 * Implements `EchoHost` using T3's in-process services directly.
 */
export const makeEchoHostLive = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const httpServerOpt = yield* Effect.serviceOption(HttpServer.HttpServer);
  const serverEnv = yield* ServerEnvironment.ServerEnvironment;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadLauncher = yield* ThreadLaunchService.ThreadLaunchService;
  const projectService = yield* ProjectService.ProjectService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const pullRequestService = yield* PullRequestService.PullRequestService;
  const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(services);

  const descriptor = yield* serverEnv.getDescriptor;
  const masterEnvironmentId: EnvironmentId = descriptor.environmentId;
  const masterVersion = descriptor.serverVersion;

  const configuredHome = yield* Config.option(Config.String("ECHO_HOME")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const configuredPublicUrl = yield* Config.option(Config.String("ECHO_PUBLIC_URL")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const configuredMasterName = yield* Config.option(Config.String("ECHO_MASTER_NAME")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const echoHome = Option.match(configuredHome, {
    onNone: () => path.join(config.stateDir, "echo"),
    onSome: (val) => (val.trim().length > 0 ? val.trim() : path.join(config.stateDir, "echo")),
  });
  yield* fileSystem.makeDirectory(echoHome, { recursive: true }).pipe(Effect.ignore);

  const masterLoopbackUrl = resolveMasterLoopbackUrl(
    Option.isSome(httpServerOpt) ? httpServerOpt.value.address : undefined,
    config.port,
  );
  const masterPublicUrl = normalizeHttpBaseUrl(Option.getOrUndefined(configuredPublicUrl));
  const masterName = resolveMasterDisplayName({
    configuredName: Option.getOrUndefined(configuredMasterName),
    descriptorLabel: descriptor.label,
    hostname: NodeOS.hostname(),
  });
  let cachedLoopbackToken: string | null = null;
  const ownsWorkspace = async (id: T3ProjectId, workspace: string) => {
    // Native Project settings can change independently of the Echo registry. A
    // renamed or redirected root must never keep the old workspace's authority.
    const project = await runPromise(projectService.getById(id));
    if (
      Option.isNone(project) ||
      project.value.deletedAt !== null ||
      path.relative(project.value.workspaceRoot, workspace) !== ""
    )
      return false;
    const expected = path.join(
      await runPromise(fileSystem.realPath(echoHome)),
      path.relative(echoHome, workspace),
    );
    return path.relative(await runPromise(fileSystem.realPath(workspace)), expected) === "";
  };
  const roles = new ExecutionRoles(
    projections,
    masterEnvironmentId,
    runPromise,
    ownsWorkspace,
    async (selection, driver) => {
      const providers = await runPromise(providerRegistry.getProviders);
      const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
      if (
        !provider ||
        !echoProviderReady(provider) ||
        (driver && provider.driver !== driver) ||
        !provider.models.some((entry) => !entry.isLegacy && entry.slug === selection.model)
      ) {
        throw new Error(
          "The selected Echo account or model is unavailable. Check Settings → Providers on the Master.",
        );
      }
      return JSON.stringify([provider.driver, provider.auth.profileId, provider.auth.workspaceId]);
    },
    (thread) =>
      assertHelperWorkspace(thread.projectId, thread.runtimeMode, Boolean(thread.worktreePath)),
  );
  const newUuid = () => runPromise(randomUuidV4);
  const detachRetired = async (retired: ReturnType<ExecutionRoles["activate"]>) => {
    // Native providers can outlive the Echo lease. Force a fresh attachment on
    // unarchive rather than reusing a process configured with the expired bearer.
    for (const { threadId, providerSessionId } of retired) {
      const state = await runPromise(projections.getThreadRecords(threadId, ["providerSessions"]));
      const session = state.providerSessions.find((entry) => entry.id === providerSessionId);
      if (!session) continue;
      await runPromise(
        orchestrator.dispatch({
          type: "provider-session.detach",
          threadId,
          providerSessionId: session.id,
          commandId: `cmd_echo_detach_${await newUuid()}` as CommandId,
          reason: "Echo workspace authority changed.",
        }),
      );
    }
  };
  const assertHelperWorkspace = async (
    projectId: T3ProjectId,
    runtimeMode: string | undefined,
    redirected: boolean,
  ) => {
    if (!projectId.startsWith("echo_helper_")) return;
    const spaceId = projectId.slice("echo_helper_".length);
    if (
      !/^[a-zA-Z0-9_-]+$/.test(spaceId) ||
      runtimeMode !== "approval-required" ||
      redirected ||
      !(await ownsWorkspace(projectId, path.join(echoHome, "helpers", spaceId)))
    ) {
      throw new Error(
        "An isolated helper requires supervised access in its original Master workspace.",
      );
    }
  };

  const encodeSecretName = (key: string) => key.replace(/[^a-zA-Z0-9._-]/g, "_");

  const resolveModelSelection = async (
    preferredProvider?: string,
    preferredModel?: string,
    preferredEffort?: string,
    preferredOptions?: ModelSelection["options"],
  ): Promise<ModelSelection> => {
    const providers = await runPromise(providerRegistry.getProviders);
    return resolveModelSelectionFromProviders(
      providers,
      preferredProvider,
      preferredModel,
      preferredEffort,
      preferredOptions,
    );
  };

  const renameThread = async (threadId: T3ThreadId, title: string) => {
    await runPromise(
      orchestrator.dispatch({
        type: "thread.metadata.update",
        threadId,
        title,
        commandId: `cmd_echo_title_${await newUuid()}` as CommandId,
      }),
    );
  };

  const syncProject = async (
    project: { id: T3ProjectId; title: string; workspaceRoot: string },
    title: string,
    workspacePath: string,
    existingThreadId?: ThreadId | null,
  ) => {
    const moved = path.relative(project.workspaceRoot, workspacePath) !== "";
    if (moved || project.title !== title) {
      await runPromise(
        projectService.update({
          projectId: project.id,
          commandId: `cmd_echo_project_${await newUuid()}` as CommandId,
          title,
          ...(moved ? { workspaceRoot: workspacePath } : {}),
        }),
      );
    }
    // Include rotated conversations, even if the current thread is no longer available.
    // Never rename a user thread just because it has the same display name.
    const snapshot = await runPromise(projections.getShellSnapshot({ projectId: project.id }));
    for (const thread of [...snapshot.threads, ...snapshot.archivedThreads]) {
      if (
        thread.projectId === project.id &&
        thread.deletedAt === null &&
        thread.title !== title &&
        (thread.id === existingThreadId || thread.id.startsWith("thr_echo_"))
      ) {
        await renameThread(thread.id, title);
      }
    }
  };

  // Only a missing or deleted thread permits a replacement. Let read failures
  // reach the caller so a retry keeps the original Master conversation.
  const findLiveOrchestratorThread = async (id: ThreadId | null | undefined) => {
    if (id == null) return null;
    const thread = await runPromise(projections.findThread(id));
    return thread?.deletedAt === null ? thread : null;
  };

  const ensureWorkspaceProject = async (
    workspacePath: string,
    title: string,
    preferredId?: T3ProjectId,
  ): Promise<T3ProjectId> => {
    await runPromise(fileSystem.makeDirectory(workspacePath, { recursive: true }));
    const existingOpt = await runPromise(projectService.getByWorkspaceRoot(workspacePath));
    if (Option.isSome(existingOpt) && existingOpt.value.deletedAt === null) {
      if (existingOpt.value.title !== title) {
        await syncProject(existingOpt.value, title, workspacePath);
      }
      return existingOpt.value.id;
    }
    const projectId = preferredId ?? (`echo_internal_${await newUuid()}` as T3ProjectId);
    const commandId = `cmd_echo_workspace_${await newUuid()}` as CommandId;
    try {
      const bootstrapped = await runPromise(
        projectService.bootstrap({
          commandId,
          projectId,
          title: title.trim() || ROOT_ORCHESTRATOR_TITLE,
          workspaceRoot: workspacePath,
          createWorkspaceRootIfMissing: true,
        }),
      );
      return bootstrapped.project.id;
    } catch (err) {
      const conflictId = (err as { conflictingProjectId?: T3ProjectId } | null)
        ?.conflictingProjectId;
      if (conflictId) return conflictId;
      const retryOpt = await runPromise(projectService.getByWorkspaceRoot(workspacePath));
      if (Option.isSome(retryOpt)) return retryOpt.value.id;
      throw err;
    }
  };

  const resolveProjectRepository = async (projectId: T3ProjectId): Promise<string | null> => {
    const projectOpt = await runPromise(projectService.getById(projectId));
    if (Option.isNone(projectOpt)) return null;
    const identity = projectOpt.value.repositoryIdentity;
    if (!identity) return null;
    return identity.displayName || `${identity.owner}/${identity.name}`;
  };

  const resolveCwdForEffect = async (
    projectId: T3ProjectId,
    threadId?: T3ThreadId,
  ): Promise<string> => {
    if (threadId) {
      try {
        const rec = await runPromise(projections.getThreadRecords(threadId, []));
        if (rec.thread.worktreePath) {
          return rec.thread.worktreePath;
        }
      } catch {
        // fall through to project workspace root
      }
    }
    const projectOpt = await runPromise(projectService.getById(projectId));
    if (Option.isNone(projectOpt)) {
      throw new Error(`T3 project not found on Master: ${projectId}`);
    }
    return projectOpt.value.workspaceRoot;
  };

  const changeModel = async (
    threadId: T3ThreadId,
    current: ModelSelection,
    modelSelection: ModelSelection,
  ) => {
    if (sameModelSelection(current, modelSelection)) return;
    const command = {
      type: modelSelectionCommandType(current.instanceId, modelSelection),
      commandId: `cmd_echo_model_${await newUuid()}` as CommandId,
      threadId,
      modelSelection,
    };
    roles.modelChanges.add(command);
    await runPromise(orchestrator.dispatch(command));
  };
  const openClarification = createClarificationOpener();
  const host: EchoHost = {
    echoHome,
    masterEnvironmentId,
    masterLoopbackUrl,
    ...(masterPublicUrl ? { masterPublicUrl } : {}),
    masterName,
    masterVersion,

    resolveOrchestratorProfile: ({ provider, model, effort, options }) =>
      resolveModelSelection(provider, model, effort, options),

    isInternalProject: async (id) => {
      if (id.startsWith("echo_internal_")) return true;
      const found = await runPromise(projectService.getById(id));
      if (Option.isNone(found)) return false;
      const relative = NodePath.relative(echoHome, found.value.workspaceRoot);
      return ["orchestrators", "widget-builders"].includes(relative.split(NodePath.sep)[0] ?? "");
    },
    getMasterLoopbackToken: async () => {
      if (cachedLoopbackToken) return cachedLoopbackToken;
      const issued = await runPromise(
        auth.issueSession({
          subject: "echo-master-loopback",
          label: "Echo Engine (Master loopback)",
          scopes: [...AuthAdministrativeClientScopes],
        }),
      );
      cachedLoopbackToken = issued.token;
      return cachedLoopbackToken;
    },

    getSecret: async (key) => {
      const name = encodeSecretName(key);
      const opt = await runPromise(secretStore.get(name));
      if (Option.isNone(opt)) return null;
      return new TextDecoder().decode(opt.value);
    },

    setSecret: async (key, value) => {
      const name = encodeSecretName(key);
      await runPromise(secretStore.set(name, new TextEncoder().encode(value)));
    },

    deleteSecret: async (key) => {
      const name = encodeSecretName(key);
      await runPromise(secretStore.remove(name));
    },

    syncInternalThreadTitle: async ({
      workspacePath,
      previousWorkspacePath,
      title,
      existingThreadId,
    }) => {
      // The old folder may already have moved. A lookup by canonical path would
      // fail on the missing source and could accidentally bootstrap a second Project.
      const { projects } = await runPromise(projectService.snapshot);
      const matches = projects.filter(
        (project) =>
          project.deletedAt === null &&
          (path.relative(project.workspaceRoot, workspacePath) === "" ||
            (previousWorkspacePath !== undefined &&
              path.relative(project.workspaceRoot, previousWorkspacePath) === "")),
      );
      if (matches.length > 1) {
        throw new Error(`Multiple native Projects claim the Echo workspace at ${workspacePath}.`);
      }
      const project = matches[0];
      if (!project) return;
      if (previousWorkspacePath) {
        await runPromise(fileSystem.makeDirectory(workspacePath, { recursive: true }));
      }
      await syncProject(project, title, workspacePath, existingThreadId);
    },

    registerOrchestratorMcp: async (input) => {
      const existing = await findLiveOrchestratorThread(input.existingThreadId);
      const projectId = await ensureWorkspaceProject(
        input.workspacePath,
        input.title ?? ROOT_ORCHESTRATOR_TITLE,
      );
      // Alpha 3 could bind an orchestrator to another Project. Remove the old credential
      // from both, but never grant that other Project authority over this scope.
      const settings = await runPromise(serverSettings.getSettings);
      const retired =
        input.scope === "root"
          ? (Object.keys(settings.projectSettingsOverrides).filter((id) =>
              id.startsWith("echo_internal_"),
            ) as T3ProjectId[])
          : [];
      for (const id of new Set([projectId, existing?.projectId, ...retired])) {
        if (!id) continue;
        const old =
          settings.projectSettingsOverrides[id]?.mcpServers?.[ECHO_MCP_SERVER_NAME]?.transport;
        if (old?.type === "http" && old.url.endsWith("/api/echo/mcp")) {
          await runPromise(serverSettings.updateProjectMcpServer(id, ECHO_MCP_SERVER_NAME, null));
        }
      }
      await detachRetired(roles.register(projectId, input));
    },

    ensureHelperProject: async (spaceId) => {
      if (!/^[a-zA-Z0-9_-]+$/.test(spaceId)) throw new Error("Invalid helper Space.");
      const projectId = `echo_helper_${spaceId}` as T3ProjectId;
      const root = path.join(echoHome, "helpers", spaceId);
      await runPromise(fileSystem.makeDirectory(root, { recursive: true }));
      const expected = path.join(
        await runPromise(fileSystem.realPath(echoHome)),
        "helpers",
        spaceId,
      );
      if (path.relative(await runPromise(fileSystem.realPath(root)), expected) !== "") {
        throw new Error("The helper workspace must be local to this Master.");
      }
      const resolved = await ensureWorkspaceProject(root, "Echo helper", projectId);
      if (resolved !== projectId) throw new Error("The helper workspace is already in use.");
      return { environmentId: masterEnvironmentId, projectId };
    },

    stopMasterThread: async (threadId, commandId, checkOwner, heldOnly) => {
      checkOwner?.();
      if (!heldOnly) {
        await runPromise(
          orchestrator.dispatch({
            type: "thread.stop",
            threadId,
            commandId: commandId as CommandId,
          }),
        );
      }
      const queued = await runPromise(
        projections
          .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] })
          .pipe(
            Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
          ),
      );
      if (!queued || queued.thread?.deletedAt != null) return;
      const queuedRuns = queued.runs.filter(
        (run) =>
          (run.threadId == null || run.threadId === threadId) &&
          run.status === "queued" &&
          (!heldOnly || run.queueHeld === true),
      );
      if (queuedRuns.length === 0) return;
      const { messages } = await runPromise(
        projections.getThreadRecords(threadId, ["messages"], {
          messageIds: queuedRuns.map((run) => run.userMessageId),
          messageRoles: ["user"],
        }),
      );
      const echoRunIds = selectQueuedEchoRunsToCancel(threadId, queuedRuns, messages);
      let cancelled = 0;
      for (const runId of echoRunIds) {
        checkOwner?.();
        try {
          await runPromise(
            orchestrator.dispatch({
              type: "queued-run.cancel",
              threadId,
              runId: runId as T3RunId,
              commandId: `${commandId}:cancel:${runId}` as CommandId,
            }),
          );
          cancelled++;
        } catch (error) {
          if (isTransportOrAuthStopError(error)) throw error;
          const check = await runPromise(
            projections
              .getThreadRecords(threadId, ["runs"], { runIds: [runId as T3RunId] })
              .pipe(Effect.orElseSucceed(() => null)),
          );
          const status = check?.runs.find((run) => run.id === runId)?.status;
          if (
            check?.thread?.deletedAt != null ||
            status === "cancelled" ||
            status === "rolled_back"
          ) {
            continue;
          }
          throw error;
        }
      }
      if (hasUnresolvedEchoQueuedMessage(threadId, queuedRuns, messages))
        throw new Error("The Master did not return all messages needed to inspect queued runs.");
      return cancelled;
    },
    interruptMasterRun: async (threadId, runId) => {
      const record = await runPromise(
        projections.getThreadRecords(threadId, ["runs"], { runIds: [runId] }),
      );
      if (
        !record.runs.some(
          (run) =>
            run.id === runId &&
            ["running", "preparing", "starting", "waiting"].includes(run.status),
        )
      )
        return;
      await runPromise(
        orchestrator.dispatch({
          type: "run.interrupt",
          threadId,
          runId,
          commandId: `cmd_echo_interrupt_${await newUuid()}` as CommandId,
        }),
      );
    },

    clarify: async ({
      parentThreadId,
      actionId,
      linkedThreadId,
      beforeFork,
      context,
      question,
      onReady,
      modelSelection,
    }) => {
      const parent = await runPromise(projections.getThread(parentThreadId));
      if (
        parent.deletedAt ||
        parent.archivedAt ||
        roles.projects.get(parent.projectId)?.current !== parentThreadId
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Open this Space’s current Orchestrator to ask a question.",
        });
      }
      const selected = modelSelection
        ? await resolveModelSelection(
            modelSelection.instanceId,
            modelSelection.model,
            undefined,
            modelSelection.options ?? [],
          )
        : parent.modelSelection;
      const commandId = `cmd_echo_question_${await newUuid()}` as CommandId;
      const messageId = `msg_echo_${await newUuid()}` as MessageId;
      const threadId = await openClarification({
        actionId,
        parentThreadId,
        projectId: parent.projectId,
        linkedThreadId,
        newUuid,
        isCurrent: () => roles.projects.get(parent.projectId)?.current === parentThreadId,
        find: (id) => runPromise(projections.findThread(id)),
        fork: async (targetThreadId) => {
          const forkCommandId = `cmd_echo_clarify_${await newUuid()}` as CommandId;
          beforeFork?.(targetThreadId);
          await runPromise(
            orchestrator.dispatch({
              type: "thread.fork",
              sideChat: true,
              commandId: forkCommandId,
              sourceThreadId: parentThreadId,
              targetThreadId,
              sourcePoint: { type: "latest_stable" },
              title: context.split("\n")[0]?.slice(0, 72) || "Action clarification",
              createdBy: "user",
              creationSource: "server",
            }),
          );
        },
      });
      // The native fork inherits the parent's current selection. Pin only the
      // verified fork, including on reuse after a change or reset in Settings.
      const fork = await runPromise(projections.getThread(threadId));
      const { runs } = await runPromise(projections.getThreadRecords(threadId, ["runs"]));
      const busy = hasActiveThreadRun(runs);
      if (busy && !question) return { threadId, answer: "" };
      if (busy)
        throw new EchoRpcError({
          code: "conflict",
          reason: "A turn is already running. Check the side chat before asking again.",
        });
      if (!sameModelSelection(fork.modelSelection, selected)) {
        await changeModel(threadId, fork.modelSelection, selected);
      }
      if (!question) return { threadId, answer: "" };
      const release = onReady?.(threadId);
      let dispatched;
      try {
        dispatched = await runPromise(
          orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            commandId,
            messageId,
            createdBy: "user",
            creationSource: "server",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            modelSelection: selected,
            ...clarificationMessage(messageId, question, context),
          }),
        );
      } finally {
        release?.();
      }
      const created = dispatched.storedEvents.find(
        ({ event }) =>
          event.type === "run.created" &&
          event.payload.threadId === threadId &&
          event.payload.userMessageId === messageId,
      )?.event;
      if (created?.type !== "run.created")
        throw new EchoRpcError({
          code: "conflict",
          reason: "A turn is already running. Check the side chat before asking again.",
        });
      const runId = created.payload.id;
      const answer = await waitForClarificationReply({
        threadId,
        runId,
        status: async () => {
          const record = await runPromise(
            projections.getThreadRecords(threadId, ["runs", "runtimeRequests"], {
              runIds: [runId],
              runtimeRequestStatuses: ["pending"],
            }),
          );
          return clarificationStatus(
            record.runs.find((r) => r.id === runId),
            record.runtimeRequests,
          );
        },
        read: () => host.readMasterThreadDigest!(threadId, 12000, runId),
        sleep: (ms) => runPromise(Effect.sleep(Duration.millis(ms))),
      });
      return { threadId, answer };
    },

    issueMasterPairingCredential: async (input) => {
      const scopes = narrowDeviceScopes(input.scopes, undefined, undefined);
      if (scopes.length === 0) throw new Error("No grantable device scopes.");
      const issued = await runPromise(
        auth.createPairingLink({
          label: input.label,
          scopes,
          ttl: Duration.minutes(10),
          ...(input.subject ? { subject: input.subject } : {}),
        }),
      );
      const pairingBaseUrl = resolvePublicPairingBaseUrl({
        configuredPublicUrl: masterPublicUrl,
        requestOrigin: input.publicBaseUrl,
        loopbackUrl: masterLoopbackUrl,
      });
      return {
        pairingUrl: `${pairingBaseUrl}/pair#token=${encodeURIComponent(issued.credential)}`,
        sessionId: issued.id,
        expiresAt: DateTime.formatIso(issued.expiresAt),
      };
    },

    revokeMasterSession: async (sessionId, options) => {
      if (!sessionId || sessionId === options?.excludeSessionId) return false;
      // Disable the one-time link first. A redeemed link has a different native
      // session ID. Match its issuer-bound subject, and old links by their label.
      await runPromise(auth.revokePairingLink(sessionId));
      const labels = new Set(options?.matchLabels ?? []);
      for (const session of await runPromise(auth.listSessions())) {
        if (session.subject === "echo-master-loopback") continue;
        const matches =
          session.sessionId === sessionId ||
          session.subject === options?.subject ||
          (session.subject === "one-time-token" && labels.has(session.client?.label?.trim() ?? ""));
        if (!matches) continue;
        if (session.sessionId === options?.excludeSessionId) return false;
        // Revoke only this grant, preserving unrelated sessions sharing a proof key.
        await runPromise(auth.revokeSession(session.sessionId as AuthSessionId));
      }
      // An expired or previously revoked link with no active sessions is clean.
      return true;
    },

    pollMasterShellDelta: async (_cursor, probe, onlyThreadId) => {
      const snap = await runPromise(
        projections.getShellSnapshot(
          onlyThreadId ? { threadIds: [onlyThreadId as unknown as T3ThreadId] } : undefined,
        ),
      );
      const threads: Array<GatewayThreadShell> = [];

      for (const thread of snap.threads) {
        if (thread.deletedAt !== null) continue;
        const identity = {
          environmentId: masterEnvironmentId,
          threadId: thread.id,
          projectId: thread.projectId,
          createdAt: DateTime.formatIso(thread.createdAt),
        };
        threads.push(
          await nativeThreadShell(identity, thread, async () => {
            const pending = await runPromise(
              projections.getThreadRecords(thread.id, ["runtimeRequests", "runs", "subagents"], {
                runtimeRequestStatuses: ["pending"],
                runStatuses: ["preparing", "starting", "running", "waiting"],
                includeLatestExecutedRun: true,
              }),
            );
            const cards = await runPromise(
              projections.getThreadRecords(thread.id, ["turnItems"], {
                turnItemRequestIds: pending.runtimeRequests.map((request) => request.id),
                turnItemTypes: ["approval_request", "user_input_request"],
              }),
            );
            const privateCards = await runPromise(
              projections.getThreadRecords(thread.id, ["turnItems"], {
                turnItemTypes: ["secret_request", "link_request"],
                turnItemStatuses: ["waiting"],
              }),
            );
            return { ...pending, turnItems: [...cards.turnItems, ...privateCards.turnItems] };
          }),
        );
      }

      // An omitted row might be an archive or a partial read. The record APIs retain the native
      // deletion timestamps. A failed or empty lookup must leave the Echo reference untouched.
      const projectIds: ProjectId[] = [];
      const threadIds: ThreadId[] = [];
      if (probe) {
        const visible = new Set([...snap.threads, ...snap.archivedThreads].map((t) => t.id));
        for (const id of probe.projectIds) {
          const project = await runPromise(
            projectService
              .getById(id, { includeDeleted: true })
              .pipe(Effect.orElseSucceed(() => Option.none())),
          );
          if (
            Option.isSome(project) &&
            project.value.id === id &&
            project.value.deletedAt != null
          ) {
            projectIds.push(id);
          }
        }
        for (const id of probe.threadIds) {
          if (visible.has(id)) continue;
          const records = await runPromise(
            projections.getThreadRecords(id, []).pipe(Effect.orElseSucceed(() => null)),
          );
          if (records?.thread.id === id && records.thread.deletedAt != null) threadIds.push(id);
        }
      }
      return {
        environmentId: masterEnvironmentId,
        cursor: snap.snapshotSequence,
        threads,
        archivedThreads: snap.archivedThreads
          .filter((t) => t.deletedAt === null)
          .map((t) => ({
            environmentId: masterEnvironmentId,
            threadId: t.id as unknown as ThreadId,
            projectId: t.projectId as unknown as ProjectId,
            createdAt: DateTime.formatIso(t.createdAt),
          })),
        deletions: { projectIds, threadIds },
      };
    },

    setMasterWorkerRuntimeMode: async (shell, runtimeMode, commandId, ensureCurrent) => {
      const thread = await runPromise(projections.getThread(shell.threadId));
      if (
        thread.archivedAt ||
        thread.deletedAt ||
        thread.projectId !== shell.projectId ||
        thread.runtimeMode !== shell.runtimeMode ||
        restrictedProject(projections, thread.projectId) ||
        thread.projectId.startsWith("echo_helper_")
      )
        throw new Error("The worker changed. Refresh its permissions and try again.");
      ensureCurrent();
      await runPromise(
        orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: commandId as CommandId,
          threadId: thread.id,
          runtimeMode,
        }),
      );
    },

    // Both message and launch call ensureRunning immediately before submission.
    checksBeforeWorkerDispatch: true,
    executeMasterEffect: async (
      effect,
      t3CommandId,
      workerModel,
      ensureRunning,
      targetThreadId,
    ) => {
      const commandId = t3CommandId as CommandId;
      switch (effect.kind) {
        case "answer_request": {
          const threadId = effect.threadId as unknown as T3ThreadId;
          const thread = await runPromise(projections.getThread(threadId));
          await assertHelperWorkspace(
            thread.projectId,
            thread.runtimeMode,
            Boolean(thread.worktreePath),
          );
          const requestId = effect.requestId as unknown as RuntimeRequestId;
          const response = await resolveRequestResponse(effect, async () => {
            const rec = await runPromise(
              projections.getThreadRecords(threadId, ["turnItems", "runtimeRequests"], {
                turnItemRequestIds: [requestId],
                runtimeRequestStatuses: ["pending"],
              }),
            );
            return { turnItems: rec.turnItems, runtimeRequests: rec.runtimeRequests };
          });
          ensureRunning?.();
          const receipt = await runPromise(
            orchestrator.dispatch({
              type: "runtime-request.respond",
              commandId,
              threadId,
              requestId,
              ...response,
            }),
          );
          const created = receipt.storedEvents.find(
            ({ event }) => event.type === "run.created",
          )?.event;
          const resolved = receipt.storedEvents.find(
            ({ event }) =>
              event.type === "runtime-request.updated" &&
              (!event.payload?.id || event.payload.id === requestId),
          )?.event;
          const capability =
            resolved?.type === "runtime-request.updated"
              ? resolved.payload?.responseCapability?.type
              : undefined;
          const asyncAnswerId = `async-answer:${requestId}`;
          const messageMode =
            capability !== undefined
              ? capability !== "live"
              : receipt.storedEvents.some(
                  ({ event }) =>
                    (event.type === "message.updated" &&
                      String(event.payload?.id ?? "") === asyncAnswerId) ||
                    (event.type === "turn-item.updated" &&
                      event.payload?.type === "user_message" &&
                      String(event.payload.messageId ?? "") === asyncAnswerId),
                );
          const declined = response.decision === "decline" || response.decision === "cancel";
          const runId =
            created?.type === "run.created"
              ? created.payload.id
              : declined || messageMode
                ? undefined
                : receipt.storedEvents.find(({ event }) => event.runId)?.event.runId;
          return { threadId: effect.threadId, ...(runId ? { runId } : {}) };
        }

        case "settle_thread": {
          await runPromise(
            orchestrator.dispatch({
              type: "thread.settle",
              commandId,
              threadId: effect.threadId,
              expectedLatestRunId: effect.expectedLatestRunId,
            }),
          );
          return { threadId: effect.threadId };
        }

        case "send_message": {
          const threadId = effect.threadId as unknown as T3ThreadId;
          const thread = await runPromise(projections.getThread(threadId));
          if (restrictedProject(projections, thread.projectId))
            throw new Error("A worker cannot send messages in an Echo coordination workspace.");
          await assertHelperWorkspace(
            thread.projectId,
            thread.runtimeMode,
            Boolean(thread.worktreePath),
          );
          let hasActiveRun = false;
          try {
            const rec = await runPromise(projections.getThreadRecords(threadId, ["runs"]));
            hasActiveRun = hasActiveThreadRun(rec.runs);
          } catch {
            // default to start_immediately
          }

          ensureRunning?.();
          const receipt = await runPromise(
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "server",
              commandId,
              threadId,
              messageId: `msg_${t3CommandId}` as MessageId,
              text: effect.message,
              attachments: [],
              ...workerDelivery(effect, hasActiveRun, true),
            }),
          );
          const created = receipt.storedEvents.find(
            ({ event }) => event.type === "run.created",
          )?.event;
          return {
            threadId: effect.threadId,
            ...(created?.type === "run.created" ? { runId: created.payload.id } : {}),
          };
        }

        case "launch_thread": {
          const projectId = effect.projectId as unknown as T3ProjectId;
          if (restrictedProject(projections, projectId))
            throw new Error("A worker cannot launch in an Echo coordination workspace.");
          const projectOpt = await runPromise(projectService.getById(projectId));
          if (Option.isNone(projectOpt)) throw new Error("The worker Project no longer exists.");
          const [providers, settings] = await Promise.all([
            runPromise(providerRegistry.getProviders),
            runPromise(serverSettings.getSettings),
          ]);
          const modelSelection = resolveWorkerModel({
            launch: effect,
            workerModel,
            project: projectOpt.value,
            providers,
            settings,
          });
          const trimmedBaseBranch = effect.baseBranch?.trim();
          const shouldUseWorktree =
            effect.useWorktree === true ||
            (effect.useWorktree !== false && Boolean(trimmedBaseBranch));
          await assertHelperWorkspace(
            projectId,
            effect.runtimeMode,
            shouldUseWorktree || Boolean(trimmedBaseBranch) || effect.purpose !== "helper",
          );
          const messageId = `msg_${t3CommandId}` as MessageId;
          const assistanceId = effect.supervisedAssistance
            ? supervisedBrowserThreadId(t3CommandId)
            : targetThreadId;
          ensureRunning?.(projectOpt.value);
          const launched = await runPromise(
            threadLauncher.launch({
              commandId,
              ...(assistanceId ? { threadId: assistanceId } : {}),
              createdBy: "agent",
              creationSource: "server",
              projectId,
              ...(effect.group ? { group: effect.group } : {}),
              title: effect.title?.trim() || effect.prompt.slice(0, 72).trim() || "Echo thread",
              modelSelection,
              runtimeMode: workerLaunchMode(effect),
              interactionMode: "default",
              workspaceStrategy: shouldUseWorktree
                ? { type: "worktree", baseRef: trimmedBaseBranch || "HEAD" }
                : { type: "root" },
              initialMessage: {
                messageId,
                text: effect.prompt,
                attachments: [],
                ...workerOutput(effect, true),
              },
            }),
          );
          if (assistanceId && launched.threadId !== assistanceId)
            throw new Error("The worker did not confirm the requested thread.");
          return {
            threadId: launched.threadId,
            ...launchedWorkerRun(launched.projection, messageId),
          };
        }

        case "publish_branch": {
          const projectId = effect.projectId as unknown as T3ProjectId;
          const threadId = effect.threadId as unknown as T3ThreadId;
          const cwd = await resolveCwdForEffect(projectId, threadId);
          ensureRunning?.();
          await runPromise(
            gitWorkflow.runStackedAction({
              actionId: t3CommandId,
              cwd,
              action: "push",
              expectedBranch: effect.branch,
              threadId,
              projectId,
            }),
          );
          return { threadId: effect.threadId, detail: `Pushed branch ${effect.branch}` };
        }

        case "open_pr": {
          const projectId = effect.projectId as unknown as T3ProjectId;
          const threadId = effect.threadId as unknown as T3ThreadId;
          const cwd = await resolveCwdForEffect(projectId, threadId);
          ensureRunning?.();
          await runPromise(
            gitWorkflow.runStackedAction({
              actionId: t3CommandId,
              cwd,
              action: "create_pr",
              expectedBranch: effect.branch,
              threadId,
              projectId,
            }),
          );
          return { threadId: effect.threadId, detail: `Opened PR from ${effect.branch}` };
        }

        case "merge_pr": {
          const projectId = effect.projectId as unknown as T3ProjectId;
          const repository = await resolveProjectRepository(projectId);
          if (!repository) {
            throw new Error(`Repository identity unavailable for Master project ${projectId}.`);
          }
          const headSha = effect.expectedHeadSha;
          if (!headSha?.trim())
            throw new Error("Merge approval is missing a pull request revision.");
          ensureRunning?.();
          await runPromise(
            pullRequestService.runAction({
              projectId,
              repository,
              number: effect.pullRequestNumber,
              action: "merge",
              mergeMethod: effect.method,
              expectedHeadSha: headSha,
              replyWithSummary: true,
            }),
          );
          return { detail: `Merged PR #${effect.pullRequestNumber} via ${effect.method}` };
        }
      }
    },

    listMasterOrchestratorHistory: async ({ workspacePath, currentThreadId, cursor }) => {
      // New Spaces may not have a workspace yet. A history read must never bootstrap one.
      const empty = { conversations: [], nextCursor: null };
      if (!(await runPromise(fileSystem.exists(workspacePath)))) return empty;
      const found = await runPromise(projectService.getByWorkspaceRoot(workspacePath));
      if (Option.isNone(found)) return empty;
      const project = found.value;
      if (
        project.deletedAt !== null ||
        path.relative(project.workspaceRoot, workspacePath) !== ""
      ) {
        return empty;
      }
      return runPromise(readOrchestratorHistory(projections, project.id, currentThreadId, cursor));
    },

    readMasterOrchestratorModelSelection: async (threadId) => {
      const thread = await findLiveOrchestratorThread(threadId);
      return thread && !thread.archivedAt ? thread.modelSelection : null;
    },

    ensureMasterOrchestratorThread: async (input) => {
      const existing = await findLiveOrchestratorThread(input.existingThreadId);
      const projectId = await ensureWorkspaceProject(input.workspacePath, input.title);
      if (
        existing &&
        !existing.archivedAt &&
        existing.projectId === projectId &&
        !existing.worktreePath &&
        !existing.lineage?.parentThreadId &&
        !existing.lineage?.sideChat
      ) {
        await enforceOrchestratorThreadRuntimeMode({
          threadId: existing.id,
          currentRuntimeMode: existing.runtimeMode,
          createCommandId: async () => `cmd_echo_mode_${await newUuid()}` as CommandId,
          dispatch: (command) => runPromise(orchestrator.dispatch(command)),
        });
        if (existing.interactionMode !== "default") {
          await runPromise(
            orchestrator.dispatch({
              type: "thread.interaction-mode.set",
              commandId: `cmd_echo_interaction_${await newUuid()}` as CommandId,
              threadId: existing.id,
              interactionMode: "default",
            }),
          );
        }
        await detachRetired(roles.activate(projectId, existing.id));
        // Without a pinned or inherited account, keep the builder's existing
        // selection. Provider availability can change between Studio visits.
        if (
          roles.projects.get(projectId)?.registration.scope === "widget" &&
          (input.provider?.trim() || input.model?.trim())
        ) {
          const selected = await resolveModelSelection(
            input.provider,
            input.model,
            input.effort,
            input.options,
          );
          await changeModel(existing.id, existing.modelSelection, selected);
        }
        return { threadId: existing.id, projectId: existing.projectId };
      }

      const modelSelection = await resolveModelSelection(
        input.provider,
        input.model,
        input.effort,
        input.options,
      );
      const threadId = `thr_echo_${await newUuid()}` as T3ThreadId;
      const commandId = `cmd_echo_thr_${await newUuid()}` as CommandId;

      await runPromise(
        orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "server",
          commandId,
          threadId,
          projectId,
          title: input.title.trim() || ROOT_ORCHESTRATOR_TITLE,
          titleRenamed: true,
          modelSelection,
          runtimeMode: LOCKED_ORCHESTRATOR_RUNTIME_MODE,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        }),
      );

      await detachRetired(roles.activate(projectId, threadId));
      return {
        threadId: threadId as unknown as ThreadId,
        projectId: projectId as unknown as ProjectId,
      };
    },

    setMasterOrchestratorModelSelection: async (input) => {
      const modelSelection = await resolveModelSelection(
        input.provider,
        input.model,
        input.effort,
        input.options,
      );
      const threadId = input.threadId as unknown as T3ThreadId;
      const thread = await runPromise(projections.getThread(threadId));
      if (
        thread.archivedAt ||
        thread.deletedAt ||
        roles.projects.get(thread.projectId)?.current !== threadId
      )
        throw new Error("Open the current Orchestrator before changing its model.");
      await changeModel(threadId, thread.modelSelection, modelSelection);
    },

    sendMasterOrchestratorMessage: async (input) => {
      // Only failures before message.dispatch can be retried safely. A lost
      // response after that boundary may represent a running turn.
      let dispatchStarted = false;
      try {
        const ensured = await host.ensureMasterOrchestratorThread!({
          workspacePath: input.workspacePath,
          title: input.title,
          existingThreadId: input.threadId,
          provider: input.provider,
          model: input.model,
          ...(input.options ? { options: input.options } : {}),
          ...(input.effort === undefined ? {} : { effort: input.effort }),
        });

        const t3ThreadId = ensured.threadId as unknown as T3ThreadId;
        if (input.provider.trim() || input.model.trim()) {
          const selected = await resolveModelSelection(
            input.provider,
            input.model,
            input.effort,
            input.options,
          );
          const current = await runPromise(projections.getThread(t3ThreadId));
          if (!sameModelSelection(current.modelSelection, selected)) {
            throw new Error(
              "The Orchestrator account or model changed. Reapply your selection in Settings before retrying.",
            );
          }
        }
        const rec = await runPromise(projections.getThreadRecords(t3ThreadId, ["runs"]));
        const hasActiveRun = hasActiveThreadRun(rec.runs);

        const commandId = `cmd_echo_msg_${await newUuid()}` as CommandId;
        const messageId = `msg_echo_${await newUuid()}` as MessageId;
        const notificationSummary = input.notification?.summary.trim() ?? "";
        const notificationDetail = input.notification?.detail?.trim() ?? "";

        // Automated wakes are native notifications queued behind any active
        // turn. Human composer messages preserve their own delivery intent.
        const dispatchCommand =
          input.notification !== undefined
            ? {
                type: "message.dispatch" as const,
                createdBy: "agent" as const,
                creationSource: "server" as const,
                commandId,
                threadId: t3ThreadId,
                messageId,
                text: input.prompt,
                attachments: [],
                dispatchMode: { type: "queue_after_active" as const },
                notification: {
                  source: { kind: input.notification.source },
                  outcome: input.notification.outcome,
                  summary: notificationSummary || "Orchestrator update",
                  ...(notificationDetail.length > 0 ? { detail: notificationDetail } : {}),
                },
              }
            : {
                type: "message.dispatch" as const,
                createdBy: "user" as const,
                creationSource: "server" as const,
                commandId,
                threadId: t3ThreadId,
                messageId,
                text: input.prompt,
                attachments: [],
                deliveryIntent: "auto" as const,
                dispatchMode: hasActiveRun
                  ? { type: "queue_after_active" as const }
                  : { type: "start_immediately" as const },
              };

        input.ensureRunning?.();
        dispatchStarted = true;
        const dispatchRes = await runPromise(orchestrator.dispatch(dispatchCommand));

        let runId: RunId | null = null;
        for (const ev of dispatchRes.storedEvents) {
          if (ev.event.type === "run.created") {
            runId = ev.event.payload.id as unknown as RunId;
          }
        }
        if (!runId && !hasActiveRun) {
          const rec = await runPromise(
            projections
              .getThreadRecords(t3ThreadId, ["runs"])
              .pipe(Effect.orElseSucceed(() => null)),
          );
          const latest = rec?.runs[rec.runs.length - 1];
          runId = (latest?.id as unknown as RunId | undefined) ?? null;
        }
        return { threadId: ensured.threadId, runId };
      } catch (err) {
        if (!dispatchStarted) {
          throw new WakeNotDeliveredError({
            message:
              err instanceof Error
                ? err.message
                : "The Master could not prepare the Orchestrator turn.",
          });
        }
        throw new Error(
          "The Master could not confirm delivery. Check the Orchestrator conversation before retrying.",
          { cause: err },
        );
      }
    },

    readMasterWorkerRuns: async (query) => {
      // Read only control records until the exact batch is known. The first
      // window covers normal operation. Long offline periods can span more.
      const recent = await runPromise(
        projections.getThreadRecords(query.threadId, ["runs"], {
          latestRunLimit: 24,
        }),
      );
      let selection = workerRunSelection(query, recent);
      if (selection.incomplete) {
        const all = await runPromise(projections.getThreadRecords(query.threadId, ["runs"]));
        selection = workerRunSelection(query, all);
        // The mirror retains ordinal gaps and can process other runs meanwhile.
      }
      if (!selection.runs.length) return [];
      const runIds = selection.runs.map((run) => run.id as RunId);
      const records = await runPromise(
        projections.getThreadRecords(query.threadId, ["turnItems", "messages"], {
          turnItemRunIds: runIds,
          turnItemTypes: ["assistant_message"],
          messageRunIds: runIds,
          messageRoles: ["assistant"],
        }),
      );
      return captureWorkerRuns(query, selection.runs, records);
    },

    readMasterThreadDigest: async (
      threadId,
      maxChars,
      runId,
      offset,
    ): Promise<GatewayThreadDigest> => {
      const metadata = await runPromise(
        projections.getThreadRecords(threadId, ["runs", "runtimeRequests", "subagents"], {
          ...(runId ? { runIds: [runId] } : { latestRunLimit: 1 }),
          runtimeRequestStatuses: ["pending"],
        }),
      );
      const target = metadata.runs.at(-1);
      const runIds = target ? [target.id] : [];
      const records = await runPromise(
        projections.getThreadRecords(threadId, ["messages", "turnItems", "checkpoints"], {
          turnItemRunIds: runIds,
          turnItemTypes: [
            "assistant_message",
            "file_change",
            "user_input_request",
            "approval_request",
          ],
          messageRunIds: runIds,
          messageRoles: ["assistant"],
          checkpointIds: target?.checkpointId ? [target.checkpointId] : [],
        }),
      );
      return nativeThreadDigest(
        masterEnvironmentId,
        threadId,
        {
          ...records,
          runs: metadata.runs,
          runtimeRequests: metadata.runtimeRequests,
          subagents: metadata.subagents,
        },
        maxChars,
        runId,
        offset,
      );
    },

    readMasterThreadDiff: async (threadId, runId): Promise<GatewayDiffSnapshot> => {
      const t3ThreadId = threadId as unknown as T3ThreadId;
      const rec = await runPromise(projections.getThreadRecords(t3ThreadId, ["runs"]));
      if (runId && !rec.runs.some((run) => run.id === runId)) {
        throw new Error("The requested execution is unavailable in this thread.");
      }
      if (rec.runs.length === 0) {
        return {
          repository: "",
          fromBranch: rec.thread.branch ?? "",
          toBranch: "main",
          additions: 0,
          deletions: 0,
          files: [],
          patch: "",
          truncated: false,
        };
      }
      const targetRun = runId
        ? rec.runs.find((r) => (r.id as unknown as string) === (runId as unknown as string))
        : undefined;
      const toTurnCount = Math.max(1, targetRun?.ordinal ?? rec.runs.at(-1)?.ordinal ?? 1);

      const diffRes = await runPromise(
        checkpointDiffQuery.getFullThreadDiff({ threadId: t3ThreadId, toTurnCount }).pipe(
          Effect.orElseSucceed(() => ({
            threadId: t3ThreadId,
            fromTurnCount: 0,
            toTurnCount,
            diff: "",
          })),
        ),
      );
      const stats = parseUnifiedDiff(diffRes.diff);
      return {
        repository: "",
        fromBranch: rec.thread.branch ?? "",
        toBranch: "main",
        additions: stats.additions,
        deletions: stats.deletions,
        files: stats.files,
        patch: diffRes.diff,
        truncated: false,
      };
    },

    readMasterPullRequest: async (
      projectId,
      pullRequestNumber,
    ): Promise<GatewayPullRequestState | null> => {
      const repository = await resolveProjectRepository(projectId);
      if (!repository) throw new Error("The Master's project repository is unavailable.");
      const detail = await runPromise(
        pullRequestService
          .detail({
            projectId,
            repository,
            number: pullRequestNumber,
          })
          .pipe(
            Effect.catchTags({
              PullRequestOperationError: (error) =>
                isVerifiedPullRequestMiss(error) ? Effect.succeed(null) : Effect.fail(error),
            }),
          ),
      );
      if (detail === null) return null;
      if (detail.number !== pullRequestNumber || detail.repository !== repository)
        throw new Error("The Master returned a different pull request.");

      const realChecks = detail.checks.filter((c) => !c.placeholder);
      const mappedChecks = realChecks.map((c) => ({
        name: c.name,
        status: mapPullRequestCheckStatus(c.status),
        detail: c.description ?? c.status,
        ...(c.url ? { url: c.url } : {}),
      }));
      return {
        number: detail.number,
        repository: detail.repository,
        title: detail.title,
        state: detail.state,
        headSha: detail.headSha ?? "",
        baseBranch: detail.baseBranch,
        url: detail.url,
        checks: mappedChecks,
        allChecksGreen: mappedChecks.length > 0 && mappedChecks.every((c) => c.status === "ok"),
      };
    },

    checkMasterFileExists: async (projectId, relativePath): Promise<boolean> => {
      const projectOpt = await runPromise(
        projectService.getById(projectId as unknown as T3ProjectId),
      );
      if (Option.isNone(projectOpt) || !projectOpt.value.workspaceRoot)
        throw new Error("The Master's project workspace is unavailable.");
      const root = await runPromise(fileSystem.realPath(projectOpt.value.workspaceRoot));
      if (path.isAbsolute(relativePath) || !isPathWithinRoot(root, relativePath))
        throw new Error("Expected a file path inside the project workspace.");
      const resolved = path.resolve(root, relativePath);
      // FileSystem.exists maps only NotFound to false. Permission and I/O
      // faults must preserve the previous proof just like an offline worker.
      if (!(await runPromise(fileSystem.exists(resolved)))) return false;
      const target = await runPromise(fileSystem.realPath(resolved));
      if (!isPathWithinRoot(root, target))
        throw new Error("The file resolves outside the project workspace.");
      return true;
    },

    readMasterSupervisedBrowserStatus: async (threadId) =>
      readLiveSupervisedBrowserStatus(threadId),
  };

  return host;
});
