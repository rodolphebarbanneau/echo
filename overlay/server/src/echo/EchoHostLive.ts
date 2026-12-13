import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path helper exported for direct unit testing.
import * as NodePath from "node:path";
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
  type RuntimeRequestId,
  type ThreadId as T3ThreadId,
} from "@t3tools/contracts";
import {
  ROOT_ORCHESTRATOR_TITLE,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@echo/contracts";
import {
  extractPendingRequestDetail,
  narrowDeviceScopes,
  resolveRequestResponse,
  resolveWorkerModel,
} from "@echo/server";
import type {
  EchoHost,
  GatewayDiffSnapshot,
  GatewayPendingRequest,
  GatewayPullRequestState,
  GatewayThreadDigest,
  GatewayThreadShell,
} from "@echo/server";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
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
import { readOrchestratorHistory } from "./orchestratorHistory.ts";

function mapShellStatus(status: string | undefined | null): GatewayThreadShell["status"] {
  switch (status) {
    case "queued":
    case "preparing":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "cancelled";
    default:
      return "idle";
  }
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
 * Builds the T3 Code project-scoped MCP server override for an Echo orchestrator workspace.
 * Marks `Authorization` as `sensitive: true` so T3 persists the bearer token in `ServerSecretStore`
 * (never plaintext in `settings.json` or WebSocket snapshots) while materializing it into every
 * provider session (Codex, Claude, ACP/Antigravity, Cursor, OpenCode).
 */
export function buildEchoMcpProjectOverride(input: {
  readonly mcpUrl: string;
  readonly bearerToken: string;
}) {
  return {
    enabled: true,
    transport: {
      type: "http" as const,
      url: input.mcpUrl,
      headers: [
        {
          name: "Authorization",
          value: `Bearer ${input.bearerToken}`,
          sensitive: true,
        },
      ],
    },
  };
}

/**
 * Resolves the Master server's live loopback HTTP base URL from the bound `HttpServer` address
 * (falling back to `config.port` when no `HttpServer` service is present, e.g. in unit tests).
 * Always yields a loopback host (`127.0.0.1` or `[::1]`) to preserve Invariant I10 even when the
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
 * Enforces Spec 5.3 / Control C1: every Echo Master orchestrator thread MUST stay locked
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

export interface ProviderCandidate {
  readonly instanceId: ProviderInstanceId;
  readonly driver?: string;
  readonly enabled?: boolean;
  readonly status?: string;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly capabilities?: {
      readonly optionDescriptors?: ReadonlyArray<{
        readonly id: string;
        readonly role?: string;
      }>;
    };
  }>;
}

export function resolveModelSelectionFromProviders(
  providers: ReadonlyArray<ProviderCandidate>,
  preferredProvider?: string,
  preferredModel?: string,
  preferredEffort?: string,
): ModelSelection {
  const normalizedPref =
    preferredProvider === "claude" ? "claudeAgent" : preferredProvider?.trim() || undefined;
  const trimmedModel = preferredModel?.trim() || undefined;
  const trimmedEffort = preferredEffort?.trim() || undefined;

  const matchesPref = (p: ProviderCandidate) =>
    normalizedPref !== undefined &&
    (p.instanceId === normalizedPref || p.driver === normalizedPref);

  const readyMatchingPref = normalizedPref
    ? providers.find(
        (p) => matchesPref(p) && p.enabled !== false && p.status === "ready" && p.models.length > 0,
      )
    : undefined;
  const anyReadyProvider = providers.find(
    (p) => p.enabled !== false && p.status === "ready" && p.models.length > 0,
  );
  const enabledMatchingPref = normalizedPref
    ? providers.find((p) => matchesPref(p) && p.enabled !== false && p.models.length > 0)
    : undefined;

  const chosenProvider =
    readyMatchingPref ??
    anyReadyProvider ??
    enabledMatchingPref ??
    providers.find((p) => p.enabled !== false && p.models.length > 0) ??
    providers[0];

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

  if (chosenProvider) {
    const matchingModel = trimmedModel
      ? chosenProvider.models.find((m) => m.slug === trimmedModel)
      : undefined;
    const selectedModel = matchingModel ?? chosenProvider.models[0];
    const modelSlug = selectedModel?.slug ?? trimmedModel ?? "claude-sonnet-4-6";
    const options = buildEffortOptions(chosenProvider, selectedModel);
    return {
      instanceId: chosenProvider.instanceId,
      model: modelSlug,
      ...(options ? { options } : {}),
    };
  }

  const fallbackOptions = buildEffortOptions(undefined, undefined);
  return {
    instanceId: (normalizedPref || "claudeAgent") as ProviderInstanceId,
    model: trimmedModel || "claude-sonnet-4-6",
    ...(fallbackOptions ? { options: fallbackOptions } : {}),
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
 * Sole adapter connecting `@echo/server` to the Master T3 Code server process (Spec 3.1, G14).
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
  const registeredMcpByWorkspace = new Map<
    string,
    {
      readonly mcpUrl: string;
      readonly bearerToken: string;
      readonly projectIds: Set<T3ProjectId>;
    }
  >();
  const newUuid = () => runPromise(randomUuidV4);

  const upsertProjectEchoMcp = async (
    projectId: T3ProjectId,
    mcpUrl: string,
    bearerToken: string,
  ): Promise<void> => {
    await runPromise(
      serverSettings.updateProjectMcpServer(
        projectId,
        ECHO_MCP_SERVER_NAME,
        buildEchoMcpProjectOverride({ mcpUrl, bearerToken }),
      ),
    );
  };

  const encodeSecretName = (key: string) => key.replace(/[^a-zA-Z0-9._-]/g, "_");

  const resolveModelSelection = async (
    preferredProvider?: string,
    preferredModel?: string,
    preferredEffort?: string,
  ): Promise<ModelSelection> => {
    const providers = await runPromise(providerRegistry.getProviders);
    return resolveModelSelectionFromProviders(
      providers as unknown as ReadonlyArray<ProviderCandidate>,
      preferredProvider,
      preferredModel,
      preferredEffort,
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
  ): Promise<T3ProjectId> => {
    await runPromise(fileSystem.makeDirectory(workspacePath, { recursive: true }));
    const existingOpt = await runPromise(projectService.getByWorkspaceRoot(workspacePath));
    if (Option.isSome(existingOpt) && existingOpt.value.deletedAt === null) {
      if (existingOpt.value.title !== title) {
        await syncProject(existingOpt.value, title, workspacePath);
      }
      return existingOpt.value.id;
    }
    const projectId = `echo_internal_${await newUuid()}` as T3ProjectId;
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

  const host: EchoHost = {
    echoHome,
    masterEnvironmentId,
    masterLoopbackUrl,
    ...(masterPublicUrl ? { masterPublicUrl } : {}),
    masterName,
    masterVersion,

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
      // 1. Write workspace-scoped `.mcp.json` as defense-in-depth for external/local MCP discovery (I7, I10)
      const mcpConfigPath = path.join(input.workspacePath, ".mcp.json");
      const mcpConfig = {
        mcpServers: {
          echo: {
            type: "http",
            url: input.mcpUrl,
            headers: {
              Authorization: `Bearer ${input.bearerToken}`,
            },
          },
        },
      };
      await runPromise(
        fileSystem
          .makeDirectory(input.workspacePath, { recursive: true })
          .pipe(
            Effect.andThen(
              fileSystem.writeFileString(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`),
            ),
            Effect.andThen(fileSystem.chmod(mcpConfigPath, 0o600).pipe(Effect.ignore)),
          ),
      );

      // 2. Register `echo` in T3 Code's native per-project MCP server settings so EVERY provider
      //    (Codex, Claude, ACP/Antigravity, Cursor, OpenCode) receives the live loopback URL and
      //    per-scope bearer token via T3's official ProviderSessionManager / resolveAgentTools pipeline.
      const workspaceProjectId = await ensureWorkspaceProject(
        input.workspacePath,
        input.title ?? ROOT_ORCHESTRATOR_TITLE,
      );
      const targetProjectIds = new Set<T3ProjectId>([workspaceProjectId]);

      if (existing) targetProjectIds.add(existing.projectId);

      for (const projectId of targetProjectIds) {
        await upsertProjectEchoMcp(projectId, input.mcpUrl, input.bearerToken);
      }

      registeredMcpByWorkspace.set(path.resolve(input.workspacePath), {
        mcpUrl: input.mcpUrl,
        bearerToken: input.bearerToken,
        projectIds: targetProjectIds,
      });
    },

    issueMasterPairingCredential: async (input) => {
      const scopes = narrowDeviceScopes(input.scopes, undefined, undefined);
      if (scopes.length === 0) throw new Error("No grantable device scopes.");
      const issued = await runPromise(
        auth.issuePairingCredential({
          label: input.label,
          scopes,
        }),
      );
      const pairingBaseUrl = resolvePublicPairingBaseUrl({
        configuredPublicUrl: masterPublicUrl,
        requestOrigin: input.publicBaseUrl,
        loopbackUrl: masterLoopbackUrl,
      });
      return {
        pairingUrl: `${pairingBaseUrl}/pair?token=${encodeURIComponent(issued.credential)}`,
        sessionId: issued.id,
      };
    },

    revokeMasterSession: async (sessionId, options) => {
      let revokedAny = false;
      const excludeSessionId = options?.excludeSessionId;

      if (sessionId && sessionId !== excludeSessionId) {
        const directRevoked = await runPromise(
          auth.revokeClient(sessionId as AuthSessionId).pipe(
            Effect.catch(() => auth.revokeSession(sessionId as AuthSessionId)),
            Effect.orElseSucceed(() => false),
          ),
        );
        if (directRevoked) revokedAny = true;

        const pairingRevoked = await runPromise(
          auth.revokePairingLink(sessionId).pipe(Effect.orElseSucceed(() => false)),
        );
        if (pairingRevoked) revokedAny = true;
      }

      const matchLabels = new Set(
        (options?.matchLabels ?? [])
          .map((label) => label.trim())
          .filter((label) => label.length > 0),
      );
      if (matchLabels.size > 0) {
        const activeSessions = await runPromise(
          auth.listSessions().pipe(Effect.orElseSucceed(() => [])),
        );
        for (const sess of activeSessions) {
          if (sess.sessionId === excludeSessionId) continue;
          if (sess.subject === "echo-master-loopback") continue;
          const label = sess.client?.label?.trim();
          if (!label || !matchLabels.has(label)) continue;
          const ok = await runPromise(
            (excludeSessionId
              ? auth.revokeClientSession(excludeSessionId as AuthSessionId, sess.sessionId)
              : auth.revokeClient(sess.sessionId)
            ).pipe(Effect.orElseSucceed(() => false)),
          );
          if (ok) revokedAny = true;
        }
      }

      return revokedAny;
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
        const pendingRequests: Array<GatewayPendingRequest> = [];
        if (thread.pendingRuntimeRequest !== null) {
          const req = thread.pendingRuntimeRequest;
          let turnItems: ReadonlyArray<Record<string, unknown>> = [];
          try {
            const records = await runPromise(
              projections.getThreadRecords(thread.id, ["turnItems"], {
                turnItemRequestIds: [req.id],
              }),
            );
            turnItems = records.turnItems as unknown as ReadonlyArray<Record<string, unknown>>;
          } catch {
            // fallback to summary if projection read fails
          }
          pendingRequests.push(
            extractPendingRequestDetail(
              thread.title || "thread",
              Boolean(thread.workflowRun),
              req,
              { turnItems },
              thread.latestVisibleMessage?.text,
            ),
          );
        }

        threads.push({
          environmentId: masterEnvironmentId,
          threadId: thread.id as unknown as ThreadId,
          projectId: thread.projectId as unknown as ProjectId,
          createdAt: DateTime.formatIso(thread.createdAt),
          ...(thread.group ? { group: thread.group } : {}),
          title: thread.title || "Untitled thread",
          status: mapShellStatus(thread.status),
          hasPendingWork: Boolean(
            thread.status === "queued" ||
            thread.activityRunStatus ||
            thread.activeRunId ||
            thread.pendingBackgroundTasks?.length ||
            thread.runningSubagentCount,
          ),
          settled: thread.settledAt != null,
          ...(thread.latestVisibleMessage?.role === "assistant"
            ? { latestReply: thread.latestVisibleMessage.text.slice(-1200) }
            : {}),
          latestRunId: (thread.latestRunId as unknown as RunId | null) ?? null,
          branch: thread.branch ?? null,
          pendingRequests,
          updatedAt: DateTime.formatIso(thread.updatedAt),
        });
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

    executeMasterEffect: async (effect, t3CommandId, workerModel) => {
      const commandId = t3CommandId as CommandId;
      switch (effect.kind) {
        case "answer_request": {
          const threadId = effect.threadId as unknown as T3ThreadId;
          const requestId = effect.requestId as unknown as RuntimeRequestId;
          const response = await resolveRequestResponse(effect, async () => {
            const rec = await runPromise(
              projections.getThreadRecords(threadId, ["turnItems"], {
                turnItemRequestIds: [requestId],
              }),
            );
            return { turnItems: rec.turnItems };
          });
          await runPromise(
            orchestrator.dispatch({
              type: "runtime-request.respond",
              commandId,
              threadId,
              requestId,
              ...response,
            }),
          );
          return { threadId: effect.threadId };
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
          let hasActiveRun = false;
          try {
            const rec = await runPromise(projections.getThreadRecords(threadId, ["runs"]));
            hasActiveRun = rec.runs.some(
              (r) =>
                r.status === "preparing" ||
                r.status === "queued" ||
                r.status === "starting" ||
                r.status === "running" ||
                r.status === "waiting",
            );
          } catch {
            // default to start_immediately
          }

          await runPromise(
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "server",
              commandId,
              threadId,
              messageId: `msg_${t3CommandId}` as MessageId,
              text: effect.message,
              attachments: [],
              deliveryIntent: "auto",
              dispatchMode: hasActiveRun
                ? { type: "queue_after_active" }
                : { type: "start_immediately" },
            }),
          );
          return { threadId: effect.threadId };
        }

        case "launch_thread": {
          const projectId = effect.projectId as unknown as T3ProjectId;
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
          const launched = await runPromise(
            threadLauncher.launch({
              commandId,
              createdBy: "agent",
              creationSource: "server",
              projectId,
              ...(effect.group ? { group: effect.group } : {}),
              title: effect.title?.trim() || effect.prompt.slice(0, 72).trim() || "Echo thread",
              modelSelection,
              runtimeMode: effect.runtimeMode ?? "auto-accept-edits",
              interactionMode: "default",
              workspaceStrategy: shouldUseWorktree
                ? { type: "worktree", baseRef: trimmedBaseBranch || "HEAD" }
                : { type: "root" },
              initialMessage: {
                text: effect.prompt,
                attachments: [],
              },
            }),
          );
          return { threadId: launched.threadId as unknown as ThreadId };
        }

        case "publish_branch": {
          const projectId = effect.projectId as unknown as T3ProjectId;
          const threadId = effect.threadId as unknown as T3ThreadId;
          const cwd = await resolveCwdForEffect(projectId, threadId);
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
          let headSha: string | undefined = effect.expectedHeadSha;
          if (!headSha) {
            const detail = await runPromise(
              pullRequestService
                .detail({
                  projectId,
                  repository,
                  number: effect.pullRequestNumber,
                })
                .pipe(Effect.orElseSucceed(() => null)),
            );
            headSha = detail?.headSha;
          }
          await runPromise(
            pullRequestService.runAction({
              projectId,
              repository,
              number: effect.pullRequestNumber,
              action: "merge",
              mergeMethod: effect.method,
              ...(headSha ? { expectedHeadSha: headSha } : {}),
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
      if (project.deletedAt !== null || path.relative(project.workspaceRoot, workspacePath) !== "") {
        return empty;
      }
      return runPromise(readOrchestratorHistory(projections, project.id, currentThreadId, cursor));
    },

    ensureMasterOrchestratorThread: async (input) => {
      const existing = await findLiveOrchestratorThread(input.existingThreadId);
      const projectId = await ensureWorkspaceProject(input.workspacePath, input.title);
      const workspaceRegistration = registeredMcpByWorkspace.get(path.resolve(input.workspacePath));
      const ensureRegisteredOnProject = async (targetProjectId: T3ProjectId) => {
        if (!workspaceRegistration || workspaceRegistration.projectIds.has(targetProjectId)) {
          return;
        }
        await upsertProjectEchoMcp(
          targetProjectId,
          workspaceRegistration.mcpUrl,
          workspaceRegistration.bearerToken,
        );
        workspaceRegistration.projectIds.add(targetProjectId);
      };

      if (existing) {
        await ensureRegisteredOnProject(existing.projectId);
        await enforceOrchestratorThreadRuntimeMode({
          threadId: existing.id,
          currentRuntimeMode: existing.runtimeMode,
          createCommandId: async () => `cmd_echo_mode_${await newUuid()}` as CommandId,
          dispatch: (command) => runPromise(orchestrator.dispatch(command)),
        });
        return { threadId: existing.id, projectId: existing.projectId };
      }

      await ensureRegisteredOnProject(projectId);

      const modelSelection = await resolveModelSelection(input.provider, input.model, input.effort);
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

      return {
        threadId: threadId as unknown as ThreadId,
        projectId: projectId as unknown as ProjectId,
      };
    },

    setMasterOrchestratorModelSelection: async (input) => {
      const modelSelection = await resolveModelSelection(input.provider, input.model, input.effort);
      const commandId = `cmd_echo_model_${await newUuid()}` as CommandId;
      await runPromise(
        orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId,
          threadId: input.threadId as unknown as T3ThreadId,
          modelSelection,
        }),
      );
    },

    sendMasterOrchestratorMessage: async (input) => {
      const ensured = await host.ensureMasterOrchestratorThread!({
        workspacePath: input.workspacePath,
        title: input.title,
        existingThreadId: input.threadId,
        provider: input.provider,
        model: input.model,
        ...(input.effort === undefined ? {} : { effort: input.effort }),
      });

      const t3ThreadId = ensured.threadId as unknown as T3ThreadId;
      let hasActiveRun = false;
      try {
        const rec = await runPromise(projections.getThreadRecords(t3ThreadId, ["runs"]));
        hasActiveRun = rec.runs.some(
          (r) =>
            r.status === "preparing" ||
            r.status === "queued" ||
            r.status === "starting" ||
            r.status === "running" ||
            r.status === "waiting",
        );
      } catch {
        // default to start_immediately
      }

      const commandId = `cmd_echo_msg_${await newUuid()}` as CommandId;
      const messageId = `msg_echo_${await newUuid()}` as MessageId;
      const notificationSummary = input.notification?.summary.trim() ?? "";
      const notificationDetail = input.notification?.detail?.trim() ?? "";

      try {
        // Automated wakes use T3's native server notification contract (`createdBy: "agent"`,
        // `queue_after_active`, no `deliveryIntent`) so they render as a compact system row in
        // the chat timeline instead of a giant raw `# Wake Packet` user bubble (Issue #2) and
        // never steer an active turn (Spec 5.3). Human composer sends stay `createdBy: "user"`.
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
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Orchestrator thread ${ensured.threadId} is ready on Master, but dispatching the turn failed (ensure an AI provider is configured and signed in on Master): ${reason}`,
          { cause: err },
        );
      }
    },

    readMasterThreadDigest: async (threadId, maxChars): Promise<GatewayThreadDigest> => {
      const t3ThreadId = threadId as unknown as T3ThreadId;
      const rec = await runPromise(
        projections.getThreadRecords(t3ThreadId, [
          "runs",
          "runtimeRequests",
          "messages",
          "turnItems",
          "checkpoints",
        ]),
      );
      const title = rec.thread.title || threadId;
      const isWorkflow = Boolean(rec.thread.workflowRun);
      const latestRun = rec.runs[rec.runs.length - 1];
      const status = mapShellStatus(latestRun?.status);

      const turnItems = rec.turnItems as unknown as ReadonlyArray<Record<string, unknown>>;
      const lastAssistantItem = [...turnItems]
        .reverse()
        .find((i) => i.type === "assistant_message" && typeof i.text === "string");
      const lastAssistantMsg = [...rec.messages]
        .reverse()
        .find((m) => m.role === "assistant" && typeof m.text === "string");
      const rawReply =
        (typeof lastAssistantItem?.text === "string" ? lastAssistantItem.text : undefined) ??
        lastAssistantMsg?.text ??
        "";

      const boundedFallbackReply =
        rawReply.length > 1_500 ? `${rawReply.slice(0, 1_500)}…` : rawReply;
      const pendingRequests = rec.runtimeRequests
        .filter((r) => r.status === "pending")
        .map((r) =>
          extractPendingRequestDetail(title, isWorkflow, r, { turnItems }, boundedFallbackReply),
        );

      const fileMap = new Map<string, { path: string; additions: number; deletions: number }>();
      for (const cp of rec.checkpoints) {
        for (const f of cp.files) {
          fileMap.set(f.path, {
            path: f.path,
            additions: f.additions,
            deletions: f.deletions,
          });
        }
      }

      const pullRequests: Array<{ number: number; title: string; state: string; url: string }> = [];
      const seenPr = new Set<number>();
      for (const pr of rec.thread.pullRequests ?? []) {
        if (seenPr.has(pr.number)) continue;
        seenPr.add(pr.number);
        pullRequests.push({
          number: pr.number,
          title: pr.snapshot?.title ?? `PR #${pr.number}`,
          state: pr.snapshot?.state ?? "open",
          url: pr.url,
        });
      }
      for (const linked of [rec.thread.linkedPullRequest, rec.thread.branchPullRequest]) {
        if (!linked || seenPr.has(linked.number)) continue;
        seenPr.add(linked.number);
        pullRequests.push({
          number: linked.number,
          title: `PR #${linked.number} (${linked.repository})`,
          state: "open",
          url: linked.url,
        });
      }

      return {
        environmentId: masterEnvironmentId,
        threadId,
        title,
        status,
        latestReply: rawReply.slice(0, maxChars),
        pendingRequests,
        changedFiles: [...fileMap.values()],
        pullRequests,
      };
    },

    readMasterThreadDiff: async (threadId, runId): Promise<GatewayDiffSnapshot> => {
      const t3ThreadId = threadId as unknown as T3ThreadId;
      const rec = await runPromise(projections.getThreadRecords(t3ThreadId, ["runs"]));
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
      const toTurnCount = Math.max(1, targetRun?.ordinal ?? rec.runs.length);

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
      if (!repository) return null;
      const detail = await runPromise(
        pullRequestService
          .detail({
            projectId,
            repository,
            number: pullRequestNumber,
          })
          .pipe(Effect.orElseSucceed(() => null)),
      );
      if (!detail) return null;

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
        projectService
          .getById(projectId as unknown as T3ProjectId)
          .pipe(Effect.orElseSucceed(() => Option.none())),
      );
      if (Option.isNone(projectOpt)) return false;
      const root = path.resolve(projectOpt.value.workspaceRoot);
      if (!isPathWithinRoot(root, relativePath)) return false;
      const resolved = path.resolve(root, relativePath);
      return runPromise(fileSystem.exists(resolved).pipe(Effect.orElseSucceed(() => false)));
    },
  };

  return host;
});
