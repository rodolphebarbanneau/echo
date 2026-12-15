// oxlint-disable effecttsgo/node-builtin-import -- real T3 ServerSettings + EchoHostLive integration test.
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId as T3EnvironmentId,
  ProjectId as T3ProjectId,
  PullRequestOperationError,
  ThreadId as T3ThreadId,
  type CommandId,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import type { WidgetSlug } from "@echo/contracts";
import { WORKER_REPORT_JSON_SCHEMA, WORKER_REPORT_SCHEMA_TAG } from "@echo/contracts";
import {
  isWakeNotDelivered,
  OrchestrationEngine,
  supervisedBrowserThreadId,
  WakeNotDeliveredError,
} from "@echo/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as ServerConfig from "../config.ts";
import { compileClaudeModelSelection } from "../claudeModelOptions.ts";
import { withUltracodeToggle } from "../provider/ClaudeModelCatalog.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import { sameModelSelection } from "./executionRoles.ts";
import {
  ECHO_MCP_SERVER_NAME,
  LOCKED_ORCHESTRATOR_RUNTIME_MODE,
  enforceOrchestratorThreadRuntimeMode,
  isPathWithinRoot,
  makeEchoHostLive,
  normalizeHttpBaseUrl,
  parseUnifiedDiff,
  resolveMasterDisplayName,
  resolveMasterLoopbackUrl,
  resolveModelSelectionFromProviders,
  resolvePublicPairingBaseUrl,
  type ProviderCandidate,
} from "./EchoHostLive.ts";

describe("EchoHostLive security & bridge helpers", () => {
  it("prevents sibling-prefix path traversal in isPathWithinRoot", () => {
    const root = Path.resolve("/srv/repo");
    expect(isPathWithinRoot(root, "README.md")).toBe(true);
    expect(isPathWithinRoot(root, "src/index.ts")).toBe(true);
    expect(isPathWithinRoot(root, "./src/../README.md")).toBe(true);

    // Classic sibling-prefix bypass: /srv/repo vs /srv/repo-secret/key
    expect(isPathWithinRoot(root, "../repo-secret/key")).toBe(false);
    expect(isPathWithinRoot(root, "../../etc/passwd")).toBe(false);
    expect(isPathWithinRoot(root, Path.resolve("/srv/repo-secret/key"))).toBe(false);
    expect(isPathWithinRoot(root, "foo\0bar")).toBe(false);
    expect(isPathWithinRoot(root, "")).toBe(false);
  });

  it("keeps legacy Claude Ultracode threads usable after the catalog splits effort and toggle", () => {
    const instanceId = "claudeAgent" as ProviderInstanceId;
    const capabilities = withUltracodeToggle({
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          options: [{ id: "ultracode", label: "Ultracode" }],
        },
      ],
    })!;
    const model = { slug: "fixture", name: "Fixture", isCustom: false, capabilities };
    const provider: ProviderCandidate = {
      instanceId,
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [model],
    };
    const legacy = {
      instanceId,
      model: model.slug,
      options: [{ id: "effort", value: "ultracode" }],
    };
    const selection = resolveModelSelectionFromProviders(
      [provider],
      "claude",
      model.slug,
      "ultracode",
    );
    expect(sameModelSelection(selection, legacy)).toBe(true);
    expect(
      compileClaudeModelSelection(selection, {
        models: [{ model, runtime: {}, compatibility: {} }],
      }),
    ).toMatchObject({ effort: "xhigh", settings: { ultracode: true } });
    const resolve = (candidate: ProviderCandidate) =>
      resolveModelSelectionFromProviders([candidate], instanceId, model.slug, "ultracode");
    for (const id of ["effort", "ultracode"]) {
      const optionDescriptors = capabilities.optionDescriptors!.filter(
        (option) => option.id !== id,
      );
      expect(() =>
        resolve({
          ...provider,
          models: [{ ...model, capabilities: { optionDescriptors } }],
        }),
      ).toThrow(/options/);
    }
    expect(() => resolve({ ...provider, driver: "codex" })).toThrow(/options/);
  });

  it("keeps all advertised model traits and rejects stale or privileged options", () => {
    const instanceId = "claudeAgent" as ProviderInstanceId;
    const catalog: ProviderCandidate[] = [
      {
        instanceId,
        driver: "claudeAgent",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: [
          {
            slug: "light",
            capabilities: {
              optionDescriptors: [
                {
                  id: "effort",
                  label: "Effort",
                  role: "reasoning",
                  type: "select",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "injected", label: "Injected" },
                  ],
                  promptInjectedValues: ["injected"],
                },
                { id: "fastMode", label: "Fast", type: "boolean" },
                { id: "session", label: "Session", role: "mode", type: "boolean" },
              ],
            },
          },
        ],
      },
    ];
    const pick = (
      options: NonNullable<ReturnType<typeof resolveModelSelectionFromProviders>["options"]>,
    ) => resolveModelSelectionFromProviders(catalog, instanceId, "light", undefined, options);
    const traits = [
      { id: "effort", value: "low" },
      { id: "fastMode", value: false },
    ];
    expect(() =>
      resolveModelSelectionFromProviders(catalog, "claude", "light", undefined, []),
    ).toThrow(/Settings/);
    expect(() =>
      resolveModelSelectionFromProviders(catalog, instanceId, "light", "injected"),
    ).toThrow();
    expect(() =>
      resolveModelSelectionFromProviders(catalog, instanceId, "light", "low", traits),
    ).toThrow();
    expect(pick(traits)).toEqual({ instanceId, model: "light", options: traits });
    for (const invalid of [
      { id: "effort", value: "removed" },
      { id: "effort", value: "injected" },
      { id: "unknown", value: true },
      { id: "fastMode", value: "yes" },
      { id: "session", value: true },
    ])
      expect(() => pick([invalid])).toThrow();
    expect(() => pick([...traits, ...traits])).toThrow();
  });

  it("prefers status='ready' providers and maps effort into ModelSelection.options", () => {
    const providers: ReadonlyArray<ProviderCandidate> = [
      {
        instanceId: "claudeAgent" as ProviderInstanceId,
        driver: "claudeAgent",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        status: "error",
        models: [
          {
            slug: "claude-sonnet-4-6",
            capabilities: {
              optionDescriptors: [{ id: "effort", role: "reasoning" }],
            },
          },
        ],
      },
      {
        instanceId: "codex" as ProviderInstanceId,
        driver: "codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        status: "ready",
        models: [
          {
            slug: "gpt-5.4",
            capabilities: {
              optionDescriptors: [{ id: "reasoningEffort", role: "reasoning" }],
            },
          },
        ],
      },
    ];

    // An automatic choice may use a ready provider. An explicit account must never change.
    const fallbackToReady = resolveModelSelectionFromProviders(
      providers,
      undefined,
      undefined,
      "high",
    );
    expect(fallbackToReady.instanceId).toBe("codex");
    expect(fallbackToReady.model).toBe("gpt-5.4");
    expect(fallbackToReady.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
    expect(() =>
      resolveModelSelectionFromProviders(providers, "claudeAgent", "claude-sonnet-4-6"),
    ).toThrow(/Settings/);
    expect(() => resolveModelSelectionFromProviders(providers, "codex", "unknown")).toThrow(
      /unavailable/,
    );
    expect(() => resolveModelSelectionFromProviders([])).toThrow(
      expect.objectContaining({ code: "unavailable", reason: expect.stringMatching(/Settings/) }),
    );
    const alternate = { ...providers[1]!, instanceId: "other-codex-account" as ProviderInstanceId };
    expect(() => resolveModelSelectionFromProviders([alternate], "codex", "gpt-5.4")).toThrow(
      /Settings/,
    );
    for (const change of [
      { enabled: false },
      { installed: false },
      { auth: { status: "unauthenticated" } },
      { status: "warning" },
      { models: [] },
      { availability: "unavailable" },
    ]) {
      expect(() =>
        resolveModelSelectionFromProviders([{ ...providers[1]!, ...change }, alternate], "codex"),
      ).toThrow(/Settings/);
    }

    // When preferred provider IS ready, selects it and respects custom reasoning descriptor id
    const readyProviders: ReadonlyArray<ProviderCandidate> = [
      {
        instanceId: "claudeAgent" as ProviderInstanceId,
        driver: "claudeAgent",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        status: "ready",
        models: [
          {
            slug: "claude-opus-4-6",
            capabilities: {
              optionDescriptors: [{ id: "thought_level", role: "reasoning" }],
            },
          },
        ],
      },
      ...providers.slice(1),
    ];
    const matched = resolveModelSelectionFromProviders(
      readyProviders,
      "claude",
      "claude-opus-4-6",
      "max",
    );
    const unsupported = {
      instanceId: "other" as ProviderInstanceId,
      driver: "other",
      enabled: true,
      status: "ready",
      models: [{ slug: "model" }],
    };
    expect(() =>
      resolveModelSelectionFromProviders([unsupported, ...readyProviders], "other"),
    ).toThrow(/cannot isolate/);
    expect(resolveModelSelectionFromProviders([unsupported, ...readyProviders]).instanceId).toBe(
      "claudeAgent",
    );
    expect(matched.instanceId).toBe("claudeAgent");
    expect(matched.model).toBe("claude-opus-4-6");
    expect(matched.options).toEqual([{ id: "thought_level", value: "max" }]);
  });

  it("parses unified diffs with ++/-- code lines inside hunks and quoted git paths", () => {
    const diff = [
      'diff --git "a/dir with space/counter.ts" "b/dir with space/counter.ts"',
      "index 1111111..2222222 100644",
      '--- "a/dir with space/counter.ts"',
      '+++ "b/dir with space/counter.ts"',
      "@@ -1,3 +1,4 @@",
      " let n = 0;",
      "---n;",
      "+++n;",
      "+const divider = '+++';",
      "-const oldDivider = '---';",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files).toEqual([
      {
        path: "dir with space/counter.ts",
        additions: 2,
        deletions: 2,
      },
    ]);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);
  });

  it("pins drifted Master orchestrator threads back to runtimeMode='approval-required'", async () => {
    expect(LOCKED_ORCHESTRATOR_RUNTIME_MODE).toBe("approval-required");

    const dispatched: Array<{
      readonly type: string;
      readonly commandId: string;
      readonly threadId: string;
      readonly runtimeMode: string;
    }> = [];

    // Already locked -> no-op (no command dispatched)
    const noopResult = await enforceOrchestratorThreadRuntimeMode({
      threadId: "thr_orch_1" as ThreadId,
      currentRuntimeMode: "approval-required",
      createCommandId: async () => "cmd_unused" as CommandId,
      dispatch: async (cmd) => {
        dispatched.push(cmd);
      },
    });
    expect(noopResult).toBe(false);
    expect(dispatched).toHaveLength(0);

    // Drifted to full-access, auto, or auto-accept-edits -> dispatches thread.runtime-mode.set
    for (const driftedMode of ["full-access", "auto", "auto-accept-edits"] as const) {
      const pinned = await enforceOrchestratorThreadRuntimeMode({
        threadId: "thr_orch_1" as ThreadId,
        currentRuntimeMode: driftedMode,
        createCommandId: async () => `cmd_pin_${driftedMode}` as CommandId,
        dispatch: async (cmd) => {
          dispatched.push(cmd);
        },
      });
      expect(pinned).toBe(true);
    }

    expect(dispatched).toEqual([
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_full-access",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_auto",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_auto-accept-edits",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
    ]);
  });

  it("resolves non-loopback VPS/Tailscale pairing URLs and real master host names", () => {
    expect(normalizeHttpBaseUrl("https://vps.example.com/")).toBe("https://vps.example.com");
    expect(normalizeHttpBaseUrl("echo://app")).toBeNull();
    expect(normalizeHttpBaseUrl("javascript:alert(1)")).toBeNull();

    // Explicit ECHO_PUBLIC_URL always wins
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: "https://echo.my-vps.ts.net/",
        requestOrigin: "http://10.0.0.5:3773",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("https://echo.my-vps.ts.net");

    // Otherwise non-loopback incoming request origin is used instead of 127.0.0.1
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: null,
        requestOrigin: "https://vps.tailnet.ts.net",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("https://vps.tailnet.ts.net");

    // Loopback or desktop-scheme origins fall back cleanly to loopbackUrl
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: null,
        requestOrigin: "http://127.0.0.1:3773",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");

    expect(
      resolveMasterDisplayName({
        configuredName: "Production VPS",
        descriptorLabel: "Local environment",
        hostname: "ubuntu-s-1",
      }),
    ).toBe("Production VPS");

    expect(
      resolveMasterDisplayName({
        configuredName: null,
        descriptorLabel: "Local environment",
        hostname: "eu-vps-01",
      }),
    ).toBe("eu-vps-01");
  });

  it("resolves live loopback URLs from HttpServer addresses including ephemeral ports and IPv6", () => {
    const v4Loopback = NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 51234);
    const v4Any = NetAddress.inetAddressFromIpStringUnsafe("0.0.0.0", 54321);
    const v4Lan = NetAddress.inetAddressFromIpStringUnsafe("100.64.0.10", 3773);
    const v6Loopback = NetAddress.inetAddressFromIpStringUnsafe("::1", 55555);
    const v6Any = NetAddress.inetAddressFromIpStringUnsafe("::", 56666);

    expect(resolveMasterLoopbackUrl(v4Loopback, 3773)).toBe("http://127.0.0.1:51234");
    expect(resolveMasterLoopbackUrl(v4Any, 3773)).toBe("http://127.0.0.1:54321");
    // Non-loopback bind addresses stay pinned to loopback while keeping the live port
    expect(resolveMasterLoopbackUrl(v4Lan, 3773)).toBe("http://127.0.0.1:3773");
    expect(resolveMasterLoopbackUrl(v6Loopback, 3773)).toBe("http://[::1]:55555");
    expect(resolveMasterLoopbackUrl(v6Any, 3773)).toBe("http://127.0.0.1:56666");
    expect(resolveMasterLoopbackUrl(undefined, 4100)).toBe("http://127.0.0.1:4100");
  });

  it("removes legacy project credentials and keeps all Echo sessions out of Project settings across restarts", async () => {
    const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-host-mcp-integration-"));
    const baseDir = Path.join(tmpRoot, "base");
    Fs.mkdirSync(baseDir, { recursive: true });

    const projectsById = new Map<
      string,
      { id: T3ProjectId; title: string; workspaceRoot: string; deletedAt: null }
    >();
    const projectsByRoot = new Map<string, T3ProjectId>();
    const threadsById = new Map<
      string,
      {
        id: T3ThreadId;
        projectId: T3ProjectId;
        title: string;
        deletedAt: null;
        runtimeMode: string;
        archived?: boolean;
      }
    >();
    const renamedThreads: T3ThreadId[] = [];

    // Pre-seed a normal user repository project (must NEVER receive Echo MCP tools)
    const userRepoProjectId = T3ProjectId.make("proj_user_repo");
    projectsById.set(userRepoProjectId, {
      id: userRepoProjectId,
      title: "my-app",
      workspaceRoot: Path.join(tmpRoot, "my-app"),
      deletedAt: null,
    });
    projectsByRoot.set(Path.resolve(Path.join(tmpRoot, "my-app")), userRepoProjectId);

    // Pre-seed a legacy Alpha 3 thread on a distinct T3 project ID to prove upgrade-path registration
    const legacyProjectId = T3ProjectId.make("proj_legacy_alpha3");
    const legacyThreadId = T3ThreadId.make("thr_legacy_alpha3");
    projectsById.set(legacyProjectId, {
      id: legacyProjectId,
      title: "Echo Orchestrator - Legacy",
      workspaceRoot: Path.join(tmpRoot, "legacy-workspace"),
      deletedAt: null,
    });
    threadsById.set(legacyThreadId, {
      id: legacyThreadId,
      projectId: legacyProjectId,
      title: "Echo Orchestrator - Legacy",
      deletedAt: null,
      runtimeMode: "approval-required",
    });

    const mockProjectService = Layer.succeed(ProjectService.ProjectService, {
      snapshot: Effect.sync(() => ({ projects: [...projectsById.values()] })),
      update: (input: { projectId: T3ProjectId; workspaceRoot?: string; title: string }) =>
        Effect.sync(() => {
          const project = projectsById.get(input.projectId)!;
          projectsByRoot.delete(project.workspaceRoot);
          project.workspaceRoot = input.workspaceRoot ?? project.workspaceRoot;
          project.title = input.title;
          projectsByRoot.set(project.workspaceRoot, project.id);
          return project;
        }),
      getByWorkspaceRoot: (workspaceRoot: string) =>
        Effect.sync(() => {
          const id = projectsByRoot.get(Path.resolve(workspaceRoot));
          const found = id ? projectsById.get(id) : undefined;
          return found ? Option.some(found) : Option.none();
        }),
      getById: (id: T3ProjectId) =>
        Effect.sync(() => {
          const found = projectsById.get(id);
          return found ? Option.some(found) : Option.none();
        }),
      bootstrap: (input: { projectId: T3ProjectId; title: string; workspaceRoot: string }) =>
        Effect.sync(() => {
          const resolved = Path.resolve(input.workspaceRoot);
          const existingId = projectsByRoot.get(resolved);
          if (existingId) {
            return { project: projectsById.get(existingId)!, created: false };
          }
          const rec = {
            id: input.projectId,
            title: input.title,
            workspaceRoot: resolved,
            deletedAt: null,
          };
          projectsById.set(rec.id, rec);
          projectsByRoot.set(resolved, rec.id);
          return { project: rec, created: true };
        }),
    } as unknown as ProjectService.ProjectService["Service"]);

    const asSession = (thread: { id: T3ThreadId }) => ({
      ...thread,
      createdBy: "user",
      creationSource: "server",
      createdAt: DateTime.makeUnsafe(1),
      updatedAt: DateTime.makeUnsafe(2),
      lineage: { rootThreadId: thread.id, parentThreadId: null },
      forkedFrom: null,
    });
    const mockProjections = Layer.succeed(ProjectionStoreV2.ProjectionStoreV2, {
      getShellSnapshot: () =>
        Effect.sync(() => ({
          threads: [...threadsById.values()].filter((thread) => !thread.archived).map(asSession),
          archivedThreads: [...threadsById.values()]
            .filter((thread) => thread.archived)
            .map(asSession),
        })),
      findThread: (id: T3ThreadId) => Effect.sync(() => threadsById.get(id) ?? null),
      getThreadRecords: (threadId: T3ThreadId) =>
        Effect.sync(() => {
          const found = threadsById.get(threadId);
          if (!found) {
            throw new Error(`Thread not found: ${threadId}`);
          }
          return {
            thread: asSession(found),
            runs: [],
            messages: [],
            turnItems: [],
            runtimeRequests: [],
            checkpoints: [],
          };
        }),
    } as unknown as ProjectionStoreV2.ProjectionStoreV2["Service"]);

    const unusedService = <T>() => ({}) as T;

    const stubServices = Layer.mergeAll(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getDescriptor: Effect.succeed({
          environmentId: T3EnvironmentId.make("env_master_test"),
          label: "Master Test",
          serverVersion: "0.1.0-alpha.4",
        }),
      } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
      Layer.succeed(EnvironmentAuth.EnvironmentAuth, unusedService()),
      mockProjections,
      Layer.succeed(Orchestrator.OrchestratorV2, {
        dispatch: (command: { type: string; threadId: T3ThreadId; title: string }) =>
          Effect.sync(() => {
            expect(command.type).toBe("thread.metadata.update");
            renamedThreads.push(command.threadId);
            threadsById.get(command.threadId)!.title = command.title;
          }),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Layer.succeed(ThreadLaunchService.ThreadLaunchService, unusedService()),
      mockProjectService,
      Layer.succeed(ProviderRegistry.ProviderRegistry, unusedService()),
      Layer.succeed(PullRequestService.PullRequestService, unusedService()),
      Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, unusedService()),
      Layer.succeed(GitWorkflowService.GitWorkflowService, unusedService()),
    );

    const makeRuntimeLayer = (port: number) => {
      const serverConfigLayer = Layer.fresh(ServerConfig.layerTest(tmpRoot, baseDir));

      const httpServerLayer = Layer.succeed(HttpServer.HttpServer, {
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", port),
      } as unknown as HttpServer.HttpServer["Service"]);

      const sqliteLayer = Layer.fresh(SqlitePersistence.layerMemory);
      const settingsLayer = ServerSettings.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(sqliteLayer),
        Layer.provideMerge(serverConfigLayer),
      );

      return Layer.mergeAll(settingsLayer, httpServerLayer, stubServices).pipe(
        Layer.provideMerge(NodeCrypto.layer),
        Layer.provideMerge(NodeServices.layer),
      );
    };

    try {
      const program = Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const host1 = yield* makeEchoHostLive;
        // Proves live HttpServer port overrides ServerConfig.port === 0 (ephemeral Desktop port!)
        expect(config.port).toBe(0);
        expect(host1.masterLoopbackUrl).toBe("http://127.0.0.1:48111");

        const engine1 = new OrchestrationEngine({
          host: host1,
          dbPath: Path.join(host1.echoHome, "echo.sqlite"),
          disableBackgroundTimers: true,
        });
        try {
          // A stopped Master with an existing Project and a rotated thread. The database
          // step can also have been completed separately by the offline migration.
          const previous = Path.join(host1.echoHome, "orchestrators", "home");
          Fs.mkdirSync(previous, { recursive: true });
          const originalProject = T3ProjectId.make("echo_internal_original");
          const originalThread = T3ThreadId.make("thr_echo_current");
          const archivedThread = T3ThreadId.make("thr_echo_rotated");
          const userThread = T3ThreadId.make("thr_personal");
          projectsByRoot.set(previous, originalProject);
          projectsById.set(originalProject, {
            id: originalProject,
            title: "Echo Home Orchestrator",
            workspaceRoot: previous,
            deletedAt: null,
          });
          for (const id of [originalThread, archivedThread, userThread]) {
            threadsById.set(id, {
              id,
              projectId: originalProject,
              deletedAt: null,
              archived: id === archivedThread,
              title: "Echo Home Orchestrator",
              runtimeMode: "approval-required",
            });
          }
          engine1.store.setRootOrchestratorThreadId("test", originalThread);
          engine1.store.database.db.exec(
            "INSERT INTO schema_meta VALUES ('root_workspace_pending', '1')",
          );
          yield* Effect.promise(() => engine1.start());
          expect(projectsByRoot.has(previous)).toBe(false);
          expect(projectsById.get(originalProject)).toMatchObject({
            title: "Echo Orchestrator",
            workspaceRoot: Path.join(host1.echoHome, "orchestrators", "root"),
          });
          expect(renamedThreads).toEqual([originalThread, archivedThread]);
          expect(threadsById.get(originalThread)?.title).toBe("Echo Orchestrator");
          expect(threadsById.get(archivedThread)?.title).toBe("Echo Orchestrator");
          expect(threadsById.get(userThread)?.title).toBe("Echo Home Orchestrator");

          const projA = engine1.store.createSpace({
            actor: "test",
            name: "Project A",
            color: "#111",
          });
          const projB = engine1.store.createSpace({
            actor: "test",
            name: "Project B",
            color: "#222",
          });
          yield* settingsService.updateProjectMcpServer(legacyProjectId, ECHO_MCP_SERVER_NAME, {
            enabled: true,
            transport: {
              type: "http",
              url: "http://127.0.0.1:3800/api/echo/mcp",
              headers: [
                { name: "Authorization", value: "Bearer echo_mcp_legacy", sensitive: true },
              ],
            },
          });
          // Attach legacy Alpha 3 thread ID to Project B before registering its workspace
          engine1.store.updateSpace("test", projB.id, {
            orchestratorThreadId: legacyThreadId as unknown as ThreadId,
          });

          const rootBinding = yield* Effect.promise(() =>
            engine1.orchestratorThreads.ensureOrchestratorWorkspace(null),
          );
          const projABinding = yield* Effect.promise(() =>
            engine1.orchestratorThreads.ensureOrchestratorWorkspace(projA.id),
          );
          const projBBinding = yield* Effect.promise(() =>
            engine1.orchestratorThreads.ensureOrchestratorWorkspace(projB.id),
          );
          const widgetBinding = yield* Effect.promise(() =>
            engine1.orchestratorThreads.ensureWidgetBuilderWorkspace("fip-radio" as WidgetSlug, {
              title: "FIP Radio",
            }),
          );

          const rootT3Id = projectsByRoot.get(Path.resolve(rootBinding.workspacePath))!;
          const projAT3Id = projectsByRoot.get(Path.resolve(projABinding.workspacePath))!;
          const projBT3Id = projectsByRoot.get(Path.resolve(projBBinding.workspacePath))!;
          const widgetT3Id = projectsByRoot.get(Path.resolve(widgetBinding.workspacePath))!;

          expect(rootT3Id).toBe(originalProject);
          expect(projectsById.get(widgetT3Id)?.title).toBe("Echo Widget - FIP Radio");
          expect(projectsById.get(projAT3Id)?.title).toBe("Echo Orchestrator - Project A");
          expect(projAT3Id).toBeTruthy();
          expect(projBT3Id).toBeTruthy();
          expect(widgetT3Id).toBeTruthy();

          // The projection stub deliberately returns every scope. The host must enforce
          // exact workspace ownership even when the archived session has the same title.
          const history = (workspacePath: string) =>
            Effect.promise(() =>
              host1.listMasterOrchestratorHistory!({
                workspacePath,
                currentThreadId: originalThread,
                cursor: null,
              }),
            );
          const rootHistory = yield* history(rootBinding.workspacePath);
          expect(rootHistory.conversations.map((entry) => entry.threadId)).toEqual([
            archivedThread,
          ]);
          expect((yield* history(projABinding.workspacePath)).conversations).toEqual([]);
          const missing = Path.join(host1.echoHome, "orchestrators", "empty");
          expect((yield* history(missing)).conversations).toEqual([]);
          expect(Fs.existsSync(missing)).toBe(false);

          const materialized1 = yield* settingsService.getSettings;
          for (const projectId of [
            rootT3Id,
            projAT3Id,
            projBT3Id,
            legacyProjectId,
            widgetT3Id,
            userRepoProjectId,
          ]) {
            expect(
              resolveAgentTools(materialized1, projectId).servers.some(
                (server) => server.name === ECHO_MCP_SERVER_NAME,
              ),
            ).toBe(false);
          }
          const persisted = Fs.readFileSync(config.settingsPath, "utf8");
          for (const binding of [rootBinding, projABinding, projBBinding, widgetBinding]) {
            expect(persisted).not.toContain(binding.token);
            expect(Fs.existsSync(Path.join(binding.workspacePath, ".mcp.json"))).toBe(false);
          }
          expect(persisted).not.toContain("/api/echo/mcp");

          const host2 = yield* makeEchoHostLive.pipe(
            Effect.provideService(HttpServer.HttpServer, {
              address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 59123),
            } as unknown as HttpServer.HttpServer["Service"]),
          );
          expect(host2.masterLoopbackUrl).toBe("http://127.0.0.1:59123");

          // A restart releases the workspace writer before the next host starts.
          engine1.stop();
          const engine2 = new OrchestrationEngine({
            host: host2,
            dbPath: Path.join(host2.echoHome, "echo.sqlite"),
            disableBackgroundTimers: true,
          });
          try {
            yield* Effect.promise(() => engine2.start());
            expect(renamedThreads).toEqual([originalThread, archivedThread]);
            expect(engine2.store.getRootOrchestratorThreadId()).toBe(originalThread);
            const projABindingAfterRestart = yield* Effect.promise(() =>
              engine2.orchestratorThreads.ensureOrchestratorWorkspace(projA.id),
            );
            expect(projABindingAfterRestart.token).not.toBe(projABinding.token);

            const materialized2 = yield* settingsService.getSettings;
            const resolvedAfterRestart = resolveAgentTools(materialized2, projAT3Id);
            const echoAfterRestart = resolvedAfterRestart.servers.find(
              (s) => s.name === ECHO_MCP_SERVER_NAME,
            );
            expect(echoAfterRestart).toBeUndefined();
            // Old token from prior boot is rejected by the restarted OrchestrationEngine
            expect(engine2.orchestratorThreads.resolveMcpToken(projABinding.token)).toBeNull();
            expect(
              engine2.orchestratorThreads.resolveMcpToken(projABindingAfterRestart.token),
            ).not.toBeNull();
          } finally {
            engine2.stop();
          }
        } finally {
          engine1.stop();
        }
      }).pipe(Effect.scoped, Effect.provide(makeRuntimeLayer(48111)));

      await Effect.runPromise(program);
    } finally {
      Fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves Master conversations across read failures and routes automated wakes and human messages", async () => {
    const tmpRoot = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-host-wake-notif-"));
    const baseDir = Path.join(tmpRoot, "base");
    Fs.mkdirSync(baseDir, { recursive: true });

    const dispatchedCommands: Array<Record<string, unknown>> = [];
    const projId = T3ProjectId.make("proj_orch_notif");
    const thrId = T3ThreadId.make("thr_orch_notif");
    const deletedProject = T3ProjectId.make("deleted-project");
    const deletedThread = T3ThreadId.make("deleted-thread");
    const missingThread = T3ThreadId.make("missing-thread");
    const archivedThread = T3ThreadId.make("archived-thread");
    const unavailableThread = T3ThreadId.make("unavailable-thread");
    const workerProject = T3ProjectId.make("project_worker");

    const mockProjectService = Layer.succeed(ProjectService.ProjectService, {
      getByWorkspaceRoot: () =>
        Effect.succeedSome({
          id: projId,
          title: "Echo Orchestrator",
          workspaceRoot: Path.join(tmpRoot, "orch"),
          deletedAt: null,
        }),
      getById: (id: T3ProjectId, options?: { includeDeleted?: boolean }) =>
        id === deletedProject && !options?.includeDeleted
          ? Effect.succeedNone
          : Effect.succeedSome({
              id,
              title: "Echo Orchestrator",
              workspaceRoot: id === workerProject ? baseDir : Path.join(tmpRoot, "orch"),
              repositoryIdentity: id === workerProject ? { displayName: "team/project" } : null,
              deletedAt:
                id === deletedProject && options?.includeDeleted ? "2026-03-16T08:00:00Z" : null,
            }),
      bootstrap: (input: { projectId: T3ProjectId; title: string; workspaceRoot: string }) =>
        Effect.succeed({
          project: {
            id: projId,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
            deletedAt: null,
          },
          created: false,
        }),
    } as unknown as ProjectService.ProjectService["Service"]);

    const readFailure = { _tag: "TemporarilyUnavailable" } as const;
    let readUnavailable = true;
    const planThread = T3ThreadId.make("legacy_plan");
    const worktreeThread = T3ThreadId.make("legacy_worktree");
    const workerThread = T3ThreadId.make("worker");
    const launches: ThreadLaunchService.ThreadLaunchInput[] = [];
    let activeWorker = false;
    const threadRecord = (id: T3ThreadId) => ({
      id,
      projectId: id === workerThread ? workerProject : projId,
      modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-6" },
      interactionMode: id === planThread ? "plan" : "default",
      worktreePath: id === worktreeThread ? "/old-checkout" : null,
      runtimeMode: "approval-required",
      deletedAt: id === deletedThread ? "2026-03-16T08:00:00Z" : null,
    });
    const mockProjections = Layer.succeed(ProjectionStoreV2.ProjectionStoreV2, {
      getThread: (id: T3ThreadId) => Effect.succeed(threadRecord(id)),
      getShellSnapshot: () =>
        Effect.succeed({
          snapshotSequence: 6,
          threads: [],
          archivedThreads: [{ id: archivedThread }],
        }),
      findThread: (id: T3ThreadId) =>
        id === unavailableThread && readUnavailable
          ? Effect.fail(readFailure)
          : Effect.succeed(id === missingThread ? null : threadRecord(id)),
      getThreadRecords: (id: T3ThreadId) => {
        if (id === unavailableThread && readUnavailable) {
          return Effect.fail(readFailure);
        }
        return Effect.succeed({
          thread: threadRecord(id),
          runs: id === workerThread && activeWorker ? [{ id: "running", status: "running" }] : [],
          messages: [],
          turnItems: [],
          runtimeRequests: [],
          checkpoints: [],
        });
      },
    } as unknown as ProjectionStoreV2.ProjectionStoreV2["Service"]);

    const mockOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
      dispatch: (command: Record<string, unknown>) =>
        Effect.sync(() => {
          if (command.text === "Lost acknowledgement") throw new Error("transport interrupted");
          dispatchedCommands.push(command);
          return {
            storedEvents: [
              {
                event: {
                  type: "run.created",
                  payload: { id: `run_test_${dispatchedCommands.length}` },
                },
              },
            ],
          };
        }),
    } as unknown as Orchestrator.OrchestratorV2["Service"]);

    const mockProviderRegistry = Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          instanceId: "claudeAgent" as ProviderInstanceId,
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          status: "ready",
          models: [{ slug: "claude-sonnet-4-6", capabilities: { optionDescriptors: [] } }],
        },
      ]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

    const unusedService = <T>() => ({}) as T;
    const serverConfigLayer = Layer.fresh(ServerConfig.layerTest(tmpRoot, baseDir));
    const sqliteLayer = Layer.fresh(SqlitePersistence.layerMemory);
    const settingsLayer = ServerSettings.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(sqliteLayer),
      Layer.provideMerge(serverConfigLayer),
    );
    const runtimeLayer = Layer.mergeAll(
      settingsLayer,
      Layer.succeed(HttpServer.HttpServer, {
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 49123),
      } as unknown as HttpServer.HttpServer["Service"]),
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getDescriptor: Effect.succeed({
          environmentId: T3EnvironmentId.make("env_master_notif"),
          label: "Master",
          serverVersion: "0.1.0-alpha.5",
        }),
      } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
      Layer.succeed(EnvironmentAuth.EnvironmentAuth, unusedService()),
      mockProjections,
      mockOrchestrator,
      Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
        launch: (input: ThreadLaunchService.ThreadLaunchInput) =>
          Effect.sync(() => {
            launches.push(input);
            return {
              threadId: input.threadId ?? workerThread,
              projection: {
                runs: [
                  {
                    id: "initial",
                    userMessageId: input.initialMessage?.messageId,
                    outputSchema: input.initialMessage?.outputSchema,
                  },
                  { id: "later", userMessageId: "unrelated" },
                ],
              },
            };
          }),
      } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
      mockProjectService,
      mockProviderRegistry,
      Layer.succeed(PullRequestService.PullRequestService, {
        detail: ({ number }: { number: number }) =>
          Effect.fail(
            new PullRequestOperationError({
              operation: "detail",
              detail: "Read failed",
              ...(number === 404 ? { reason: "not-found" as const } : {}),
            }),
          ),
      } as unknown as PullRequestService.PullRequestService["Service"]),
      Layer.succeed(CheckpointDiffQuery.CheckpointDiffQuery, unusedService()),
      Layer.succeed(GitWorkflowService.GitWorkflowService, unusedService()),
    ).pipe(Layer.provideMerge(NodeCrypto.layer), Layer.provideMerge(NodeServices.layer));

    try {
      const program = Effect.gen(function* () {
        const host = yield* makeEchoHostLive;
        const shell = yield* Effect.promise(() =>
          host.pollMasterShellDelta!(0, {
            afterSequence: 0,
            offset: 0,
            projectIds: [projId, deletedProject],
            threadIds: [thrId, archivedThread, unavailableThread, deletedThread],
          }),
        );
        expect(shell.deletions).toEqual({
          projectIds: [deletedProject],
          threadIds: [deletedThread],
        });

        yield* Effect.promise(async () => {
          const workspacePath = Path.join(tmpRoot, "orch");
          Fs.writeFileSync(Path.join(baseDir, "present.txt"), "");
          expect(await host.checkMasterFileExists!(workerProject, "present.txt")).toBe(true);
          expect(await host.checkMasterFileExists!(workerProject, "absent.txt")).toBe(false);
          await expect(host.checkMasterFileExists!(workerProject, "../outside")).rejects.toThrow(
            /inside/,
          );
          await expect(host.checkMasterFileExists!(deletedProject, "absent.txt")).rejects.toThrow(
            /workspace/,
          );
          expect(await host.readMasterPullRequest!(workerProject, 404)).toBeNull();
          await expect(host.readMasterPullRequest!(workerProject, 503)).rejects.toMatchObject({
            _tag: "PullRequestOperationError",
          });
          await expect(host.readMasterPullRequest!(deletedProject, 404)).rejects.toThrow(
            /repository/,
          );
          const send = (threadId: T3ThreadId, prompt: string) =>
            host.sendMasterOrchestratorMessage!({
              workspacePath,
              title: "Echo Orchestrator",
              provider: "claudeAgent",
              model: "claude-sonnet-4-6",
              threadId,
              prompt,
            });
          const beforeSend = await send(unavailableThread, "Not sent").catch(
            (error: unknown) => error,
          );
          expect(beforeSend).toBeInstanceOf(WakeNotDeliveredError);
          expect(isWakeNotDelivered(beforeSend)).toBe(true);
          const uncertain = await send(thrId, "Lost acknowledgement").catch(
            (error: unknown) => error,
          );
          expect(uncertain).toBeInstanceOf(Error);
          expect(isWakeNotDelivered(uncertain)).toBe(false);
          expect(dispatchedCommands).toEqual([]);
          const ensure = (existingThreadId: T3ThreadId) =>
            host.ensureMasterOrchestratorThread!({
              workspacePath,
              title: "Echo Orchestrator",
              existingThreadId,
            });
          await expect(
            host.registerOrchestratorMcp({
              workspacePath,
              existingThreadId: unavailableThread,
              mcpUrl: "http://127.0.0.1:49123/api/echo/mcp",
              scope: "root",
              brief: () => "Root",
              issue: () => {
                throw new Error("unexpected issue");
              },
            }),
          ).rejects.toEqual(readFailure);
          await expect(ensure(unavailableThread)).rejects.toEqual(readFailure);
          readUnavailable = false;
          expect((await ensure(unavailableThread)).threadId).toBe(unavailableThread);
          expect(dispatchedCommands).toEqual([]);

          expect((await ensure(planThread)).threadId).toBe(planThread);
          expect(dispatchedCommands.at(-1)).toMatchObject({
            type: "thread.interaction-mode.set",
            threadId: planThread,
            interactionMode: "default",
          });
          for (const id of [deletedThread, missingThread, worktreeThread]) {
            const replacement = await ensure(id);
            expect(replacement.threadId).not.toBe(id);
            expect(dispatchedCommands.at(-1)).toMatchObject({
              type: "thread.create",
              threadId: replacement.threadId,
              projectId: projId,
            });
          }
          expect(dispatchedCommands).toHaveLength(4);
          // A native Project may have been redirected since the launch was approved.
          const launch = {
            kind: "launch_thread",
            purpose: "helper",
            prompt: "Check progress",
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
            environmentId: host.masterEnvironmentId,
            projectId: T3ProjectId.make("echo_helper_example"),
          } as const;
          for (const runtimeMode of ["approval-required", "full-access"] as const) {
            await expect(
              host.executeMasterEffect!({ ...launch, runtimeMode }, "try-helper"),
            ).rejects.toThrow(/isolated helper/);
          }
          const worker = {
            ...launch,
            projectId: workerProject,
            purpose: "work",
            workerReport: WORKER_REPORT_SCHEMA_TAG,
          } as const;
          const receipt = await host.executeMasterEffect!(worker, "start");
          expect(receipt).toEqual({ threadId: workerThread, runId: "initial" });
          expect(launches[0]?.threadId).toBeUndefined();
          expect(launches[0]?.initialMessage).toEqual({
            messageId: "msg_start",
            text: worker.prompt,
            attachments: [],
            outputSchema: WORKER_REPORT_JSON_SCHEMA,
          });
          await host.executeMasterEffect!({ ...worker, purpose: "review" }, "review");
          expect(launches[1]?.initialMessage?.outputSchema).toBeUndefined();
          const assistance = await host.executeMasterEffect!(
            {
              ...worker,
              purpose: "helper",
              supervisedAssistance: true,
              runtimeMode: "approval-required",
            },
            "open-browser",
          );
          expect(launches[2]?.threadId).toBe(supervisedBrowserThreadId("open-browser"));
          expect(assistance.threadId).toBe(launches[2]?.threadId);
          for (activeWorker of [false, true]) {
            const result = await host.executeMasterEffect!(
              {
                kind: "send_message",
                threadId: workerThread,
                environmentId: worker.environmentId,
                message: "Continue",
                workerReport: WORKER_REPORT_SCHEMA_TAG,
              },
              activeWorker ? "queue" : "next",
            );
            const request = dispatchedCommands.at(-1)!;
            expect(result.runId).toBe("run_test_" + dispatchedCommands.length);
            expect(request).toMatchObject({
              type: "message.dispatch",
              threadId: workerThread,
              text: "Continue",
              dispatchMode: { type: activeWorker ? "queue_after_active" : "start_immediately" },
              outputSchema: WORKER_REPORT_JSON_SCHEMA,
            });
            expect(request.deliveryIntent).toBeUndefined();
            expect(request.explicitQueue).toBe(activeWorker || undefined);
          }
        });

        // 1. Automated wake with notification -> createdBy="agent", queue_after_active, NO deliveryIntent, native notification
        yield* Effect.promise(() =>
          host.sendMasterOrchestratorMessage!({
            threadId: thrId as unknown as ThreadId,
            workspacePath: Path.join(tmpRoot, "orch"),
            title: "Echo Orchestrator",
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
            prompt: "# Wake Packet\nFull structured wake prompt",
            notification: {
              source: "system",
              outcome: "completed",
              summary: 'Worker "Fix widget sandbox" finished',
            },
          }),
        );

        // 2. Human composer message (no notification) -> createdBy="user", deliveryIntent="auto", start_immediately
        yield* Effect.promise(() =>
          host.sendMasterOrchestratorMessage!({
            threadId: thrId as unknown as ThreadId,
            workspacePath: Path.join(tmpRoot, "orch"),
            title: "Echo Orchestrator",
            provider: "claudeAgent",
            model: "claude-sonnet-4-6",
            prompt: "What is currently blocked?",
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(runtimeLayer));

      await Effect.runPromise(program);

      const messageDispatches = dispatchedCommands.filter(
        (c) => c.type === "message.dispatch" && c.threadId === thrId,
      );
      expect(messageDispatches).toHaveLength(2);
      expect(messageDispatches.every((c) => !c.outputSchema)).toBe(true);

      // Automated wake assertions (must satisfy Orchestrator.ts:8197-8212)
      const wakeCmd = messageDispatches[0]!;
      expect(wakeCmd.createdBy).toBe("agent");
      expect(wakeCmd.creationSource).toBe("server");
      expect(wakeCmd.dispatchMode).toEqual({ type: "queue_after_active" });
      expect(wakeCmd.deliveryIntent).toBeUndefined();
      expect(wakeCmd.notification).toEqual({
        source: { kind: "system" },
        outcome: "completed",
        summary: 'Worker "Fix widget sandbox" finished',
      });
      expect(wakeCmd.text).toContain("# Wake Packet");

      // Human send assertions
      const humanCmd = messageDispatches[1]!;
      expect(humanCmd.createdBy).toBe("user");
      expect(humanCmd.creationSource).toBe("server");
      expect(humanCmd.deliveryIntent).toBe("auto");
      expect(humanCmd.dispatchMode).toEqual({ type: "start_immediately" });
      expect(humanCmd.notification).toBeUndefined();
    } finally {
      Fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
