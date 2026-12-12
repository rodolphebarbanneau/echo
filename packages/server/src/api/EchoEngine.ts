import * as Path from "node:path";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  EchoRpcError,
  GoalCloseMode,
  OrchestratorProfile,
  ProjectPolicyPatch,
  WidgetSize,
  capabilitiesRequireApproval,
  type Action,
  type ActionId,
  type ActionResolution,
  type BoardId,
  type BoardSlug,
  type BoardWidgetId,
  type DeviceId,
  type EchoHello,
  type EchoProjectId,
  type EchoRpcMethod,
  type EchoSnapshot,
  type EffectPayload,
  type EnvironmentId,
  type GoalCheckId,
  type GoalId,
  type IsoDateTime,
  type LearnedRuleId,
  type ProjectId,
  type ThreadId,
  type ThreadLinkId,
  type VerifierConfig,
  type WidgetId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import { ActionFactory } from "../engine/ActionFactory.ts";
import { Budgets } from "../engine/Budgets.ts";
import { EffectExecutor } from "../engine/EffectExecutor.ts";
import { GoalLoop } from "../engine/GoalLoop.ts";
import { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import { ReviewLoop } from "../engine/ReviewLoop.ts";
import { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { EvidenceResolver } from "../evidence/EvidenceResolver.ts";
import { FleetEnrolment } from "../fleet/FleetEnrolment.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { EchoMcpServer } from "../mcp/EchoMcpServer.ts";
import { EchoDatabase } from "../persistence/EchoDatabase.ts";
import { EchoStore, isBuiltinWidgetSlug, newId, nowIso } from "../persistence/EchoStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "../proof/CheckVerifier.ts";
import {
  createWidgetJsonBundle,
  createWidgetZipBase64,
  parseWidgetJsonBundle,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
} from "../widgets/WidgetBundle.ts";
import { WidgetRepository } from "../widgets/WidgetRepository.ts";
import { WidgetRunner, type WidgetTemplate } from "../widgets/WidgetRunner.ts";
import { SubprocessWidgetSandbox, type WidgetSandbox } from "../widgets/WidgetSandbox.ts";
import { ChangeFeed } from "./ChangeFeed.ts";

const isEchoRpcError = Schema.is(EchoRpcError);
const decodeGoalCloseMode = Schema.decodeUnknownSync(GoalCloseMode);
const decodeOrchestratorProfile = Schema.decodeUnknownSync(OrchestratorProfile);
const decodeProjectPolicyPatch = Schema.decodeUnknownSync(ProjectPolicyPatch);
const decodeWidgetSize = Schema.decodeUnknownSync(WidgetSize);

export interface EchoEngineOptions {
  readonly host: EchoHost;
  readonly gateway?: T3Gateway;
  readonly sandbox?: WidgetSandbox;
  readonly dbPath?: string;
  readonly wakeCoalesceMs?: number;
  readonly wakeMaxCoalesceMs?: number;
  readonly disableBackgroundTimers?: boolean;
}

export interface EchoMetrics {
  rpcCalls: number;
  rpcErrors: number;
  fleetEventsObserved: number;
  actionsCreated: number;
  wakesEnqueued: number;
}

const WIDGET_SLUG_FILLER_WORDS = new Set<string>([
  "build",
  "create",
  "make",
  "me",
  "a",
  "an",
  "the",
  "widget",
  "for",
  "to",
  "custom",
  "echo",
  "please",
  "want",
  "new",
]);

export function deriveWidgetSlug(
  prompt: string,
  existingWidgets: ReadonlyArray<WidgetRecord>,
): WidgetSlug {
  const taken = new Set<string>(existingWidgets.map((w) => w.slug));
  const tokens = prompt
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0 && !WIDGET_SLUG_FILLER_WORDS.has(token));

  let base = tokens.slice(0, 4).join("-").slice(0, 36).replace(/^-+|-+$/gu, "");
  if (!base || !/^[a-z0-9]/u.test(base)) {
    base = "custom-widget";
  }
  if (isBuiltinWidgetSlug(base)) {
    base = `${base}-widget`.slice(0, 36).replace(/-+$/gu, "");
  }
  if (!taken.has(base) && !isBuiltinWidgetSlug(base)) {
    return base as WidgetSlug;
  }
  for (let n = 2; n < 10_000; n += 1) {
    const suffix = `-${n}`;
    const trimmedBase = base.slice(0, Math.max(1, 63 - suffix.length)).replace(/-+$/gu, "");
    const candidate = `${trimmedBase}${suffix}`;
    if (!taken.has(candidate) && !isBuiltinWidgetSlug(candidate)) {
      return candidate as WidgetSlug;
    }
  }
  return `custom-widget-${Date.now().toString(36)}` as WidgetSlug;
}

function requireRpcString(payload: Record<string, unknown>, key: string): string {
  const val = payload[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Missing or invalid required field "${key}".`,
    });
  }
  return val.trim();
}

function formatResolutionForForwarding(action: Action, resolution: ActionResolution): string | null {
  const parts: Array<string> = [];
  if (resolution.optionId) {
    const opt = action.options.find((o) => o.id === resolution.optionId);
    parts.push(`Selected option: ${opt?.label ?? resolution.optionId}`);
  }
  if (resolution.note && resolution.note.trim().length > 0) {
    parts.push(`User response: ${resolution.note.trim()}`);
  }
  if (resolution.answers && Object.keys(resolution.answers).length > 0) {
    const formattedAnswers = Object.entries(resolution.answers)
      .map(([k, v]) => `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join("\n");
    parts.push(`Answers:\n${formattedAnswers}`);
  }
  if (resolution.sideChatNote && resolution.sideChatNote.trim().length > 0) {
    parts.push(`Side-chat note: ${resolution.sideChatNote.trim()}`);
  }
  if (parts.length === 0) return null;
  return `Response to Action "${action.ask}":\n${parts.join("\n")}`;
}

/**
 * Top-level Echo server engine (Spec 3.1, 7.1, 7.2).
 * Owns SQLite persistence, ChangeFeed, FleetMirror, FleetEnrolment, ActionFactory,
 * EffectExecutor, ReviewLoop, GoalLoop, CheckVerifier, WakeDispatcher, WidgetRunner,
 * EchoMcpServer, and all authenticated `echo.*` RPC handlers.
 */
export class EchoEngine {
  readonly host: EchoHost;
  readonly gateway: T3Gateway;
  readonly database: EchoDatabase;
  readonly feed: ChangeFeed;
  readonly store: EchoStore;
  readonly budgets: Budgets;
  readonly mirror: FleetMirror;
  readonly enrolment: FleetEnrolment;
  readonly actionFactory: ActionFactory;
  readonly executor: EffectExecutor;
  readonly evidence: EvidenceResolver;
  readonly orchestratorThreads: OrchestratorThreads;
  readonly wakeDispatcher: WakeDispatcher;
  readonly reviewLoop: ReviewLoop;
  readonly goalLoop: GoalLoop;
  readonly checkVerifier: CheckVerifier;
  readonly widgetRepo: WidgetRepository;
  readonly widgetRunner: WidgetRunner;
  readonly mcpServer: EchoMcpServer;
  readonly metrics: EchoMetrics = {
    rpcCalls: 0,
    rpcErrors: 0,
    fleetEventsObserved: 0,
    actionsCreated: 0,
    wakesEnqueued: 0,
  };

  private backupTimer: ReturnType<typeof setInterval> | null = null;
  private snoozeTimer: ReturnType<typeof setInterval> | null = null;
  private readonly disableBackgroundTimers: boolean;

  constructor(options: EchoEngineOptions) {
    this.host = options.host;
    this.disableBackgroundTimers = options.disableBackgroundTimers ?? false;

    this.database = new EchoDatabase(
      options.dbPath ?? Path.join(options.host.echoHome, "echo.sqlite"),
    );
    this.feed = new ChangeFeed();
    this.store = new EchoStore(this.database, this.feed);
    this.gateway = options.gateway ?? new T3GatewayLive(options.host, this.store);
    this.budgets = new Budgets(this.store);
    this.mirror = new FleetMirror(this.store, this.gateway);
    this.enrolment = new FleetEnrolment(this.store, this.host, this.gateway);
    this.actionFactory = new ActionFactory(this.store);
    this.executor = new EffectExecutor(this.store, this.gateway, this.budgets);
    this.evidence = new EvidenceResolver(this.gateway);
    this.orchestratorThreads = new OrchestratorThreads(this.host, this.store);
    this.wakeDispatcher = new WakeDispatcher(
      this.store,
      this.mirror,
      this.gateway,
      this.budgets,
      this.orchestratorThreads,
      {
        ...(options.wakeCoalesceMs === undefined ? {} : { coalesceMs: options.wakeCoalesceMs }),
        ...(options.wakeMaxCoalesceMs === undefined ? {} : { maxCoalesceMs: options.wakeMaxCoalesceMs }),
      },
    );
    this.reviewLoop = new ReviewLoop(this.store, this.gateway, this.executor);
    this.goalLoop = new GoalLoop(this.store, this.mirror, this.wakeDispatcher);
    this.checkVerifier = new CheckVerifier(this.store, this.gateway, {
      onCheckChanged: (check) => {
        const goal = this.store.getGoal(check.goalId);
        if (goal?.loopEnabled && goal.status === "active") {
          this.goalLoop.evaluateProjectGoals(goal.echoProjectId, `check_changed:${check.id}`);
        }
      },
    });
    this.widgetRepo = new WidgetRepository(this.host.echoHome);
    const sandbox =
      options.sandbox ??
      new SubprocessWidgetSandbox({
        scratchDir: Path.join(this.host.echoHome, "cache", "widget-sandbox"),
      });
    this.widgetRunner = new WidgetRunner(this.store, this.widgetRepo, sandbox, {
      readEchoState: async () => {
        const snap = this.store.getSnapshot();
        return {
          revision: snap.revision,
          projects: snap.projects,
          goals: snap.goals,
          checks: snap.checks,
          actions: snap.actions,
          environments: snap.environments.map((e) => ({
            environmentId: e.environmentId,
            name: e.name,
            role: e.role,
            status: e.status,
            t3Version: e.t3Version,
            lastSeenAt: e.lastSeenAt,
          })),
        };
      },
      readT3State: async () => ({
        threads: this.mirror.listThreadShells(),
      }),
    });
    this.mcpServer = new EchoMcpServer({
      store: this.store,
      gateway: this.gateway,
      mirror: this.mirror,
      budgets: this.budgets,
      actionFactory: this.actionFactory,
      executor: this.executor,
      evidence: this.evidence,
      threads: this.orchestratorThreads,
      dispatcher: this.wakeDispatcher,
      widgets: this.widgetRunner,
      widgetRepo: this.widgetRepo,
      startWidgetBuild: (input) => this.startWidgetBuild(input),
    });

    this.wireFleetListeners();
  }

  private wireFleetListeners(): void {
    this.mirror.onEvent((event, thread) => {
      this.metrics.fleetEventsObserved += 1;

      // Handle events from Echo's own Master internal threads (Home/Project orchestrators + Widget Builder threads)
      const orchIds = this.orchestratorThreads.listOrchestratorThreadIds();
      if (
        event.environmentId === this.host.masterEnvironmentId &&
        event.threadId !== null &&
        orchIds.has(event.threadId)
      ) {
        const matchingWidget = this.store
          .getSnapshot()
          .widgets.find((w) => w.builderThreadId === event.threadId);
        if (event.type === "run_settled") {
          if (!matchingWidget) {
            const matchingProject = this.store
              .listProjects()
              .find((p) => p.orchestratorThreadId === event.threadId);
            const isHome = this.orchestratorThreads.getHomeThreadId() === event.threadId;
            if (matchingProject || isHome) {
              this.wakeDispatcher.markWakeSettled(
                matchingProject?.id ?? null,
                event.payload.status === "failed" ? "failed" : "settled",
              );
            }
          }
        } else if (
          event.type === "needs_input" &&
          event.payload.kind === "approval" &&
          typeof event.payload.requestId === "string"
        ) {
          // Spec 5.3: Master orchestrators & widget builders NEVER get host tool approvals — auto-decline and log activity.
          const requestId = event.payload.requestId;
          const orchThreadId = event.threadId;
          const rejectText = matchingWidget
            ? "Host shell, file, and search tools are disabled on Echo widget builder threads. Use echo_read_widget, echo_upsert_widget, and echo_check_widget only."
            : "Host shell, file, and search tools are disabled on Echo orchestrator threads. Use Echo MCP tools (echo_*) only. Call echo_build_widget to create or update custom widgets in their dedicated builder thread.";
          this.store.commit(
            "system:orchestrator_guard",
            "orchestrator.approval_auto_declined",
            "thread",
            orchThreadId,
            {
              environmentId: event.environmentId,
              requestId,
              title: event.payload.title ?? null,
              command: event.payload.command ?? null,
            },
            () => undefined,
          );
          void this.gateway
            .executeEffect(
              {
                kind: "answer_request",
                environmentId: event.environmentId,
                threadId: orchThreadId,
                requestId,
                source: "t3_request",
                decision: "reject",
                text: rejectText,
              },
              `echo:orch-decline:${event.id}`,
            )
            .catch(() => {
              // ignore transient decline delivery errors
            });
        }
        return;
      }

      // Wake any snoozed Actions associated with this thread as soon as new thread activity arrives
      if (event.threadId !== null) {
        const snoozedForThread = this.store
          .listActions({ status: "snoozed" })
          .filter(
            (a) => a.environmentId === event.environmentId && a.threadId === event.threadId,
          );
        for (const snoozedAction of snoozedForThread) {
          this.store.updateAction(
            "system:fleet_mirror",
            { ...snoozedAction, status: "open", snoozedUntil: null },
            "action.woken",
          );
        }
      }

      // 1. Deterministic Action creation / external resolution (never waits on LLM)
      const action = this.actionFactory.handleFleetEvent(event);
      if (action && action.status === "open") {
        this.metrics.actionsCreated += 1;
      }

      // 2. Resolve project scope & managed state for review loop, goal loop, and orchestrator wake
      const managedThread = event.threadId
        ? this.store.getManagedThread(event.environmentId, event.threadId)
        : null;
      const projectId =
        (thread.projectId !== null
          ? this.store.findEchoProjectForMember(event.environmentId, thread.projectId)
          : null) ??
        (managedThread?.echoProjectId ?? null);

      if (event.type === "run_settled" && event.threadId) {
        const status = (event.payload.status as "completed" | "failed" | "cancelled") ?? "completed";
        void this.reviewLoop
          .onThreadSettled({
            environmentId: event.environmentId,
            threadId: event.threadId,
            projectId: thread.projectId,
            status,
          })
          .catch((err) => {
            this.store.commit(
              "system:review_loop",
              "review_loop.error",
              "thread",
              event.threadId ?? "unknown",
              { error: err instanceof Error ? err.message : String(err) },
              () => undefined,
            );
          });

        // Verify deterministic checks promptly on settle (never let rejection bubble unhandled)
        void this.checkVerifier.verifyAllActive().catch(() => {
          // per-check errors are already isolated inside CheckVerifier
        });

        if (projectId) {
          const isManaged = managedThread?.managed === true;
          const isReviewThread = managedThread?.purpose === "review";
          const isLinkedToActiveGoal = this.isThreadLinkedToActiveGoal(
            event.environmentId,
            event.threadId,
            projectId,
          );
          // Avoid waking the orchestrator or goal loop on cancelled runs, ReviewLoop-owned reviewer
          // threads, or unmanaged solo developer threads unrelated to any active Goal (Issue #2).
          const shouldWakeOrchestrator =
            status !== "cancelled" && !isReviewThread && (isManaged || isLinkedToActiveGoal);
          if (shouldWakeOrchestrator) {
            this.goalLoop.evaluateProjectGoals(projectId, `thread_settled:${event.threadId}`);
            this.wakeDispatcher.enqueueWake({
              echoProjectId: projectId,
              reason: `Thread "${thread.title}" settled (${status})`,
              events: [event],
            });
            this.metrics.wakesEnqueued += 1;
          }
        }
      } else if (
        (event.type === "needs_input" || event.type === "workflow_needs_input") &&
        projectId
      ) {
        // Tool approvals are strictly human-only (ActionGate) and unmanaged threads cannot be
        // answered by the orchestrator (Invariant I8); ActionFactory already opened the Action.
        const isApproval = event.payload.kind === "approval";
        const isManaged = managedThread?.managed === true;
        if (!isApproval && isManaged) {
          this.wakeDispatcher.enqueueWake({
            echoProjectId: projectId,
            reason: `Thread "${thread.title}" needs input`,
            events: [event],
          });
          this.metrics.wakesEnqueued += 1;
        }
      }
    });
  }

  private isThreadLinkedToActiveGoal(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    echoProjectId: EchoProjectId,
  ): boolean {
    const snap = this.store.getSnapshot();
    const activeGoalIds = new Set(
      snap.goals
        .filter((g) => g.echoProjectId === echoProjectId && g.status === "active")
        .map((g) => g.id),
    );
    if (activeGoalIds.size === 0) return false;
    const activeCheckIds = new Set(
      snap.checks
        .filter((c) => activeGoalIds.has(c.goalId) && c.status !== "removed")
        .map((c) => c.id),
    );
    if (activeCheckIds.size === 0) return false;
    return snap.links.some(
      (link) =>
        link.status !== "dismissed" &&
        link.environmentId === environmentId &&
        link.threadId === threadId &&
        activeCheckIds.has(link.checkId),
    );
  }

  async start(): Promise<void> {
    this.enrolment.ensureMasterEnvironment();
    this.widgetRunner.syncRepoToStore();
    await this.orchestratorThreads.ensureOrchestratorWorkspace(null);
    for (const project of this.store.listProjects()) {
      if (project.status === "active") {
        await this.orchestratorThreads.ensureOrchestratorWorkspace(project.id);
      }
    }
    for (const widget of this.store.getSnapshot().widgets) {
      if (widget.kind === "custom" && widget.builderThreadId) {
        await this.orchestratorThreads.ensureWidgetBuilderWorkspace(widget.slug as WidgetSlug, {
          title: widget.manifest?.title ?? widget.slug,
          targetBoardLabel: this.describeBoardLabel(widget.pendingBoardId ?? null),
        });
      }
    }
    await this.executor.recoverInFlightEffects();
    this.wakeSnoozedActions();

    if (!this.disableBackgroundTimers) {
      void this.mirror.pollAll();
      this.mirror.start(2_500);
      this.checkVerifier.start(5 * 60 * 1000);
      this.goalLoop.start(30_000);
      this.widgetRunner.startRefreshScheduler();
      this.snoozeTimer = setInterval(() => this.wakeSnoozedActions(), 30_000);
      this.snoozeTimer.unref?.();
      this.backupTimer = setInterval(
        () => {
          try {
            this.database.createBackup("daily");
          } catch {
            // Backup failure logged in activity if needed
          }
        },
        24 * 60 * 60 * 1000,
      );
      this.backupTimer.unref?.();
    }
  }

  stop(): void {
    this.mirror.stop();
    this.checkVerifier.stop();
    this.goalLoop.stop();
    this.widgetRunner.stopRefreshScheduler();
    this.wakeDispatcher.stop();
    if (this.snoozeTimer) clearInterval(this.snoozeTimer);
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.database.close();
  }

  wakeSnoozedActions(nowMs = Date.now()): number {
    const snoozed = this.store.listActions({ status: "snoozed" });
    let woken = 0;
    for (const action of snoozed) {
      if (action.snoozedUntil && Date.parse(action.snoozedUntil) <= nowMs) {
        this.store.updateAction(
          "system:snooze_timer",
          { ...action, status: "open", snoozedUntil: null },
          "action.woken",
        );
        woken += 1;
      }
    }
    return woken;
  }

  /**
   * Central RPC dispatch enforcing T3 scopes (Spec 7.2) + client mutation idempotency.
   */
  async handleRpc(
    user: EchoAuthenticatedUser,
    method: EchoRpcMethod,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    this.metrics.rpcCalls += 1;
    try {
      const requiredScope = ECHO_RPC_REQUIRED_SCOPES[method];
      if (!requiredScope) {
        throw new EchoRpcError({ code: "not_found", reason: `Unknown Echo RPC method: ${method}` });
      }
      if (!user.scopes.includes(requiredScope)) {
        throw new EchoRpcError({
          code: "insufficient_scope",
          reason: `Method "${method}" requires scope "${requiredScope}".`,
          requiredScope,
        });
      }

      const actor = `user:${user.sessionId}`;
      const mutationId =
        typeof payload.mutationId === "string" && payload.mutationId.length > 0
          ? payload.mutationId
          : null;
      if (mutationId) {
        const cached = this.store.getCachedMutation<unknown>(mutationId, method, actor);
        if (cached !== null) {
          return cached;
        }
      }

      const result = await this.dispatchRpc(user, method, payload);
      if (mutationId) {
        this.store.saveCachedMutation(mutationId, method, actor, result);
      }
      return result;
    } catch (err) {
      this.metrics.rpcErrors += 1;
      if (isEchoRpcError(err)) throw err;
      throw new EchoRpcError({
        code: "internal",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async ensureOrchestratorThreadInternal(
    actor: string,
    echoProjectId: EchoProjectId | null,
  ): Promise<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
  }> {
    let title = "Echo Home Orchestrator";
    let existingThreadId: ThreadId | null = this.orchestratorThreads.getHomeThreadId();
    const homeProfile = this.store.getHomeOrchestratorProfile();
    let provider: string = homeProfile.provider ?? DEFAULT_ORCHESTRATOR_PROFILE.provider;
    let model: string = homeProfile.model ?? DEFAULT_ORCHESTRATOR_PROFILE.model;
    let effort: string | undefined = homeProfile.effort;

    if (echoProjectId !== null) {
      const project = this.store.getProject(echoProjectId);
      if (!project) {
        throw new EchoRpcError({ code: "not_found", reason: `Project not found: ${echoProjectId}` });
      }
      title = `Echo Orchestrator - ${project.name}`;
      existingThreadId = project.orchestratorThreadId;
      const policy = this.store.getPolicy(echoProjectId);
      if (policy) {
        provider = policy.orchestratorProfile.provider;
        model = policy.orchestratorProfile.model;
        effort = policy.orchestratorProfile.effort;
      }
    }

    const binding = await this.orchestratorThreads.ensureOrchestratorWorkspace(echoProjectId);
    let threadId: ThreadId;

    if (this.host.ensureMasterOrchestratorThread) {
      const ensured = await this.host.ensureMasterOrchestratorThread({
        workspacePath: binding.workspacePath,
        title,
        existingThreadId,
        provider,
        model,
        ...(effort === undefined ? {} : { effort }),
      });
      threadId = ensured.threadId;
    } else if (this.gateway.ensureMasterOrchestratorThread) {
      const ensured = await this.gateway.ensureMasterOrchestratorThread({
        existingThreadId,
        workspacePath: binding.workspacePath,
        title,
        provider,
        model,
        ...(effort === undefined ? {} : { effort }),
      });
      threadId = ensured.threadId;
    } else {
      threadId = existingThreadId ?? (newId("thr") as ThreadId);
    }

    this.orchestratorThreads.setThreadId(echoProjectId, threadId, actor);

    return {
      environmentId: this.host.masterEnvironmentId,
      threadId,
      workspacePath: binding.workspacePath,
      title,
      provider,
      model,
      ...(effort === undefined ? {} : { effort }),
    };
  }

  private describeBoardLabel(boardId: BoardId | null): string | null {
    if (!boardId) return null;
    const board = this.store.getBoard(boardId);
    if (!board) return null;
    if (board.echoProjectId === null) {
      return `Home · ${board.title}`;
    }
    const project = this.store.getProject(board.echoProjectId);
    return `${project?.name ?? board.echoProjectId} · ${board.title}`;
  }

  private async ensureWidgetBuilderThreadInternal(
    actor: string,
    slug: WidgetSlug,
  ): Promise<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly widget: WidgetRecord;
  }> {
    const validSlug = this.assertCustomWidgetSlug(slug);
    const widget = this.store.getWidgetBySlug(validSlug);
    if (!widget) {
      throw new EchoRpcError({
        code: "not_found",
        reason: `Custom widget not found: ${validSlug}`,
      });
    }
    if (widget.kind !== "custom") {
      throw new EchoRpcError({
        code: "forbidden",
        reason: `Built-in widget "${validSlug}" does not have a widget builder thread.`,
      });
    }

    const displayTitle = widget.manifest?.title ?? validSlug;
    const threadTitle = `Widget · ${displayTitle}`;
    const targetBoardLabel = this.describeBoardLabel(widget.pendingBoardId ?? null);
    const binding = await this.orchestratorThreads.ensureWidgetBuilderWorkspace(validSlug, {
      title: displayTitle,
      targetBoardLabel,
    });

    const homeProfile = this.store.getHomeOrchestratorProfile();
    const provider = homeProfile.provider ?? DEFAULT_ORCHESTRATOR_PROFILE.provider;
    const model = homeProfile.model ?? DEFAULT_ORCHESTRATOR_PROFILE.model;
    const effort = homeProfile.effort;
    const existingThreadId = widget.builderThreadId ?? null;

    let threadId: ThreadId;
    if (this.host.ensureMasterOrchestratorThread) {
      const ensured = await this.host.ensureMasterOrchestratorThread({
        workspacePath: binding.workspacePath,
        title: threadTitle,
        existingThreadId,
        provider,
        model,
        ...(effort === undefined ? {} : { effort }),
      });
      threadId = ensured.threadId;
    } else if (this.gateway.ensureMasterOrchestratorThread) {
      const ensured = await this.gateway.ensureMasterOrchestratorThread({
        existingThreadId,
        workspacePath: binding.workspacePath,
        title: threadTitle,
        provider,
        model,
        ...(effort === undefined ? {} : { effort }),
      });
      threadId = ensured.threadId;
    } else {
      threadId = existingThreadId ?? (newId("thr") as ThreadId);
    }

    let persistedWidget = widget;
    if (widget.builderThreadId !== threadId) {
      persistedWidget = this.store.saveWidget(actor, {
        ...widget,
        builderThreadId: threadId,
        updatedAt: nowIso(),
      });
    }

    return {
      environmentId: this.host.masterEnvironmentId,
      threadId,
      workspacePath: binding.workspacePath,
      title: threadTitle,
      provider,
      model,
      ...(effort === undefined ? {} : { effort }),
      widget: persistedWidget,
    };
  }

  async ensureWidgetBuilderThread(
    actor: string,
    slug: WidgetSlug,
  ): Promise<{ readonly environmentId: EnvironmentId; readonly threadId: ThreadId }> {
    const ensured = await this.ensureWidgetBuilderThreadInternal(actor, slug);
    return {
      environmentId: ensured.environmentId,
      threadId: ensured.threadId,
    };
  }

  async startWidgetBuild(input: {
    readonly actor: string;
    readonly prompt: string;
    readonly slug?: WidgetSlug;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnHomeBoard?: boolean;
  }): Promise<{
    readonly widget: WidgetRecord;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }> {
    const trimmedPrompt = input.prompt.trim();
    if (!trimmedPrompt) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: 'Missing or empty required field "prompt".',
      });
    }

    const snap = this.store.getSnapshot();
    let resolvedTargetBoardId: BoardId | null = null;
    if (input.targetBoardId !== undefined && input.targetBoardId !== null) {
      const board = this.store.getBoard(input.targetBoardId);
      if (!board) {
        throw new EchoRpcError({
          code: "not_found",
          reason: `Board not found: ${input.targetBoardId}`,
        });
      }
      resolvedTargetBoardId = board.id;
    } else if (input.placeOnHomeBoard === true) {
      const homeBoards = snap.boards.filter((b) => b.echoProjectId === null);
      const defaultHomeBoard = homeBoards.find((b) => b.slug === "board") ?? homeBoards[0] ?? null;
      resolvedTargetBoardId = defaultHomeBoard?.id ?? null;
    }

    let isUpdate = false;
    let widget: WidgetRecord;

    if (input.slug !== undefined) {
      const validSlug = this.assertCustomWidgetSlug(input.slug);
      const existing = this.store.getWidgetBySlug(validSlug);
      if (existing) {
        if (existing.kind !== "custom") {
          throw new EchoRpcError({
            code: "forbidden",
            reason: `Built-in widget "${validSlug}" cannot be modified.`,
          });
        }
        isUpdate = existing.gitCommitSha !== null && existing.status !== "building";
        const alreadyPlacedOnTarget =
          resolvedTargetBoardId !== null &&
          snap.boardWidgets.some(
            (bw) =>
              bw.boardId === resolvedTargetBoardId &&
              bw.widgetId === existing.id &&
              !bw.hidden,
          );
        const nextPendingBoardId =
          resolvedTargetBoardId !== null && !alreadyPlacedOnTarget
            ? resolvedTargetBoardId
            : (existing.pendingBoardId ?? null);
        widget = this.store.saveWidget(input.actor, {
          ...existing,
          pendingBoardId: nextPendingBoardId,
          buildPrompt: trimmedPrompt,
          updatedAt: nowIso(),
        });
      } else {
        widget = this.store.saveWidget(input.actor, {
          id: newId("wdg") as WidgetId,
          kind: "custom",
          slug: validSlug,
          origin: "local",
          status: "building",
          manifest: null,
          manifestDigest: "",
          codeDigest: "",
          gitCommitSha: null,
          builderThreadId: null,
          pendingBoardId: resolvedTargetBoardId,
          buildPrompt: trimmedPrompt,
          updatedAt: nowIso(),
        });
      }
    } else {
      const derivedSlug = deriveWidgetSlug(trimmedPrompt, snap.widgets);
      widget = this.store.saveWidget(input.actor, {
        id: newId("wdg") as WidgetId,
        kind: "custom",
        slug: derivedSlug,
        origin: "local",
        status: "building",
        manifest: null,
        manifestDigest: "",
        codeDigest: "",
        gitCommitSha: null,
        builderThreadId: null,
        pendingBoardId: resolvedTargetBoardId,
        buildPrompt: trimmedPrompt,
        updatedAt: nowIso(),
      });
    }

    const ensured = await this.ensureWidgetBuilderThreadInternal(
      input.actor,
      widget.slug as WidgetSlug,
    );
    const targetBoardLabel = this.describeBoardLabel(ensured.widget.pendingBoardId ?? null);
    const builderPrompt = [
      isUpdate
        ? `Update custom Echo widget \`${widget.slug}\` based on the user's request below.`
        : `Build custom Echo widget \`${widget.slug}\` based on the user's request below.`,
      "",
      `User request: ${trimmedPrompt}`,
      "",
      `Target slug: ${widget.slug}`,
      ...(targetBoardLabel
        ? [`Target board (auto-placed once completed): ${targetBoardLabel}`]
        : []),
      isUpdate
        ? `First inspect the current files with echo_read_widget({ slug: "${widget.slug}" }), then save your update with echo_upsert_widget and verify with echo_check_widget until echo_upsert_widget returns completed: true.`
        : `Save valid @echo/widget-sdk files (widget.json + index.ts, NEVER raw HTML) using echo_upsert_widget({ slug: "${widget.slug}", ... }) and verify with echo_check_widget until echo_upsert_widget returns completed: true.`,
    ].join("\n");

    try {
      await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: ensured.threadId,
        workspacePath: ensured.workspacePath,
        title: ensured.title,
        provider: ensured.provider,
        model: ensured.model,
        ...(ensured.effort === undefined ? {} : { effort: ensured.effort }),
        prompt: builderPrompt,
      });
    } catch (err) {
      throw new EchoRpcError({
        code: "unavailable",
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    const updatedWidget = this.store.getWidget(ensured.widget.id) ?? ensured.widget;
    return {
      widget: updatedWidget,
      environmentId: ensured.environmentId,
      threadId: ensured.threadId,
    };
  }

  private async dispatchRpc(
    user: EchoAuthenticatedUser,
    method: EchoRpcMethod,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    const actor = `user:${user.sessionId}`;

    switch (method) {
      case ECHO_RPC_METHODS.hello: {
        const hello: EchoHello = {
          serverVersion: "0.1.0",
          apiVersion: 1,
          capabilities: [
            "actions.inbox",
            "actions.ask_first",
            "goals.core",
            "orchestration.core",
            "boards.core",
            "widgets.custom",
            "fleet.enrol",
            "verifier.command",
            "widget.exec",
          ],
          masterEnvironmentId: this.host.masterEnvironmentId,
          revision: this.database.getRevision(),
        };
        return hello;
      }

      case ECHO_RPC_METHODS.syncSnapshot:
        return this.store.getSnapshot() satisfies EchoSnapshot;

      // ── Actions ─────────────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.actionsResolve: {
        const actionId = requireRpcString(payload, "actionId") as ActionId;
        if (!payload.resolution || typeof payload.resolution !== "object" || Array.isArray(payload.resolution)) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: 'Missing or invalid required field "resolution".',
          });
        }
        const resolution = payload.resolution as ActionResolution;
        const saveRuleText =
          typeof payload.saveRuleText === "string" ? payload.saveRuleText.trim() : "";

        const action = this.store.getAction(actionId);
        if (!action) {
          throw new EchoRpcError({ code: "not_found", reason: `Action not found: ${actionId}` });
        }
        if (action.status !== "open" && action.status !== "snoozed") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Action "${actionId}" is already ${action.status} and cannot be resolved again.`,
          });
        }

        const selectedOption = resolution.optionId
          ? action.options.find((o) => o.id === resolution.optionId)
          : undefined;
        let effectToRun: EffectPayload | null = selectedOption?.effect ?? null;
        let expectedDigest: string | null = null;

        // If user answered a t3_request / t3_workflow input with freeform note or multi-question answers
        // (and did not pick an option with its own effect), build `answer_request` carrying their input
        // BEFORE falling back to a blank default `action.effect`.
        const trimmedNote =
          typeof resolution.note === "string" && resolution.note.trim().length > 0
            ? resolution.note.trim()
            : undefined;
        const hasAnswers =
          resolution.answers !== undefined && Object.keys(resolution.answers).length > 0;
        if (
          !effectToRun &&
          action.kind === "input" &&
          (action.source === "t3_request" || action.source === "t3_workflow") &&
          action.environmentId &&
          action.threadId &&
          action.sourceRef &&
          (trimmedNote !== undefined || hasAnswers)
        ) {
          effectToRun = {
            kind: "answer_request",
            environmentId: action.environmentId,
            threadId: action.threadId,
            requestId: action.sourceRef,
            source: action.source,
            ...(trimmedNote !== undefined ? { text: trimmedNote } : {}),
            ...(hasAnswers ? { answers: resolution.answers } : {}),
          };
        }

        if (!effectToRun && action.effect) {
          if (action.kind === "approval") {
            // SAFETY: On an approval Action, NEVER auto-execute `decision: "approve"` when the user
            // only submitted a freeform note without explicitly selecting an approving option!
            if (resolution.optionId === "approve") {
              effectToRun = action.effect;
              expectedDigest = action.payloadDigest;
            }
          } else if (!resolution.optionId || resolution.optionId === "approve") {
            effectToRun = action.effect;
            expectedDigest = action.payloadDigest;
          }
        }

        // Execute primary effect FIRST and abort resolution if execution fails!
        let executedOnThread = false;
        if (effectToRun) {
          const execRes = await this.executor.executeUserApprovedEffect({
            actor,
            action,
            payload: effectToRun,
            expectedDigest,
          });
          if (execRes.effect.status === "failed") {
            throw new EchoRpcError({
              code: "unavailable",
              reason: execRes.error ?? "Failed to execute approved effect on T3 server.",
            });
          }
          executedOnThread = true;
        }

        // Special handling: verifier-ready human check Action
        if (
          action.checkId &&
          action.sourceRef === `verifier:${action.checkId}` &&
          resolution.optionId === "mark_met"
        ) {
          this.store.updateCheck(actor, "user", action.checkId, {
            met: true,
            heldOpen: false,
            proofKind: "attestation",
            proofText: resolution.note ?? "Confirmed after automated verifier check.",
            proofBy: user.subject,
            proofAt: nowIso(),
          });
        }

        // Special handling: proposed goal Action from echo_propose_goal
        if (action.sourceRef?.startsWith("goal_proposal:")) {
          const proposedGoalId = action.sourceRef.slice("goal_proposal:".length) as GoalId;
          const proposedGoal = this.store.getGoal(proposedGoalId);
          if (proposedGoal) {
            if (resolution.optionId === "accept_goal") {
              this.store.updateGoal(actor, proposedGoalId, { status: "active" });
              for (const c of this.store.listChecksForGoal(proposedGoalId)) {
                if (c.status === "proposed") {
                  this.store.updateCheck(actor, "user", c.id, { status: "active" });
                }
              }
            } else if (resolution.optionId === "dismiss_goal") {
              // Clean up the paused proposed goal and its checks/links
              this.store.deleteGoal(actor, proposedGoalId);
            }
          }
        }

        // For orchestrator/engine Actions resolved with freeform text, multi-step answers, or side-chat note:
        // forward response to the managed thread (through EffectExecutor) if managed, AND wake the project orchestrator!
        const hasRichUserResponse = Boolean(
          (resolution.note && resolution.note.trim().length > 0) ||
            (resolution.answers && Object.keys(resolution.answers).length > 0) ||
            (resolution.sideChatNote && resolution.sideChatNote.trim().length > 0),
        );
        if (
          (action.source === "orchestrator" || action.source === "engine") &&
          hasRichUserResponse
        ) {
          const forwardedMessage = formatResolutionForForwarding(action, resolution);
          if (forwardedMessage) {
            if (!executedOnThread && action.environmentId && action.threadId) {
              const managed = this.store.getManagedThread(action.environmentId, action.threadId);
              if (managed && managed.managed) {
                const fwdRes = await this.executor.executeUserApprovedEffect({
                  actor,
                  action,
                  payload: {
                    kind: "send_message",
                    environmentId: action.environmentId,
                    threadId: action.threadId,
                    message: forwardedMessage,
                  },
                  expectedDigest: null,
                });
                if (fwdRes.effect.status === "failed") {
                  throw new EchoRpcError({
                    code: "unavailable",
                    reason: fwdRes.error ?? "Failed to forward response to managed thread.",
                  });
                }
              }
            }
            if (action.echoProjectId) {
              this.wakeDispatcher.enqueueWake({
                echoProjectId: action.echoProjectId,
                reason: `User resolved Action "${action.ask}": ${forwardedMessage.slice(0, 240)}`,
              });
              this.metrics.wakesEnqueued += 1;
            }
          }
        }

        if (saveRuleText && action.echoProjectId) {
          this.store.addLearnedRule(actor, action.echoProjectId, saveRuleText, action.id);
        }

        const latestAction = this.store.getAction(actionId) ?? action;
        const resolved: Action = {
          ...latestAction,
          status: "resolved",
          snoozedUntil: null,
          resolvedBy: "user",
          resolution: {
            ...resolution,
            ...(saveRuleText ? { savedRule: saveRuleText } : {}),
          },
          resolvedAt: nowIso(),
        };
        return this.store.updateAction(actor, resolved, "action.resolved");
      }

      case ECHO_RPC_METHODS.actionsSnooze: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        if (action.status !== "open" && action.status !== "snoozed") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Action "${action.id}" is ${action.status} and cannot be snoozed.`,
          });
        }
        const snoozedUntil = requireRpcString(payload, "snoozedUntil") as IsoDateTime;
        if (!Number.isFinite(Date.parse(snoozedUntil))) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Invalid ISO timestamp for "snoozedUntil": ${snoozedUntil}`,
          });
        }
        return this.store.updateAction(
          actor,
          {
            ...action,
            status: "snoozed",
            snoozedUntil,
          },
          "action.snoozed",
        );
      }

      case ECHO_RPC_METHODS.actionsWake: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        if (action.status === "resolved" || action.status === "dismissed") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Action "${action.id}" is ${action.status} and cannot be woken; reopen it instead.`,
          });
        }
        return this.store.updateAction(
          actor,
          { ...action, status: "open", snoozedUntil: null },
          "action.woken",
        );
      }

      case ECHO_RPC_METHODS.actionsDismiss: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        if (action.status !== "open" && action.status !== "snoozed") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Action "${action.id}" is already ${action.status} and cannot be dismissed.`,
          });
        }
        return this.store.updateAction(
          actor,
          {
            ...action,
            status: "dismissed",
            snoozedUntil: null,
            resolvedBy: "user",
            resolvedAt: nowIso(),
          },
          "action.dismissed",
        );
      }

      case ECHO_RPC_METHODS.actionsReopen: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        if (payload.sendUndoToThread === true && action.environmentId && action.threadId) {
          const undoInstruction =
            action.undo?.instruction ??
            action.undo?.description ??
            "Please revert or adjust the previous automated decision.";
          const undoRes = await this.executor.executeUndoMessage({
            actor,
            action,
            message: `Undo previous automated decision: ${undoInstruction}`,
          });
          if (undoRes.outcome === "refused") {
            throw new EchoRpcError({
              code: undoRes.effect.gateVerdict === "refuse" ? "gate_refused" : "unavailable",
              reason: undoRes.error ?? "Failed to send undo follow-up to thread.",
            });
          }
        }
        return this.store.updateAction(
          actor,
          {
            ...action,
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolvedAt: null,
            undo: action.undo ? { ...action.undo, undoneAt: nowIso() } : null,
          },
          "action.reopened",
        );
      }

      case ECHO_RPC_METHODS.actionsAskFirst: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        const question = requireRpcString(payload, "question");
        let answer: string;
        let sideChatThreadId: ThreadId | null = action.sideChatThreadId ?? null;
        if (action.environmentId && action.threadId) {
          const reply = await this.gateway.askSideChat({
            environmentId: action.environmentId,
            threadId: action.threadId,
            question,
          });
          answer = reply.answer;
          sideChatThreadId = reply.sideChatThreadId ?? sideChatThreadId;
        } else {
          const parts: Array<string> = [];
          if (action.summary.trim().length > 0) {
            parts.push(action.summary.trim());
          }
          if (action.recommendation?.rationale) {
            const recOpt = action.recommendation.optionId
              ? action.options.find((opt) => opt.id === action.recommendation?.optionId)
              : null;
            parts.push(
              recOpt
                ? `**Recommended (${recOpt.label}):** ${action.recommendation.rationale}`
                : `**Recommendation:** ${action.recommendation.rationale}`,
            );
          }
          if (action.options.length > 0) {
            const optionLines = action.options
              .map((opt) => (opt.hint ? `- **${opt.label}**: ${opt.hint}` : `- **${opt.label}**`))
              .join("\n");
            parts.push(`**Options:**\n${optionLines}`);
          }
          parts.push(
            "_No live worker thread is attached to this Action, so this summary is drawn from the Action context above._",
          );
          answer = parts.join("\n\n");
        }
        const exchange = {
          id: newId("ask"),
          question,
          answer,
          createdAt: nowIso(),
        };
        const updatedAction: Action = {
          ...action,
          sideChatThreadId,
          askHistory: [...(action.askHistory ?? []), exchange],
        };
        this.store.updateAction(actor, updatedAction, "action.asked");
        return {
          answer,
          sideChatThreadId,
        };
      }

      case ECHO_RPC_METHODS.actionsAttachSideChat: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        const sideChatThreadId = requireRpcString(payload, "sideChatThreadId") as ThreadId;
        const updatedAction: Action = {
          ...action,
          sideChatThreadId,
        };
        return this.store.updateAction(actor, updatedAction, "action.side_chat_linked");
      }

      // ── Goals, Checks & Links ───────────────────────────────────────────────
      case ECHO_RPC_METHODS.goalsCreate: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        this.requireProject(echoProjectId);
        const title = requireRpcString(payload, "title");
        return this.store.createGoal({
          actor,
          echoProjectId,
          title,
          dueAt: (payload.dueAt as IsoDateTime | null | undefined) ?? null,
          closeMode:
            (payload.closeMode as "all_checks" | "manual" | "standing" | undefined) ?? "all_checks",
          loopEnabled: Boolean(payload.loopEnabled),
          loopSchedule: (payload.loopSchedule as string | null | undefined) ?? null,
        });
      }

      case ECHO_RPC_METHODS.goalsUpdate: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        const goal = this.store.updateGoal(actor, goalId, {
          ...(payload.title === undefined ? {} : { title: requireRpcString(payload, "title") }),
          ...(payload.dueAt === undefined ? {} : { dueAt: payload.dueAt as IsoDateTime | null }),
          ...(payload.closeMode === undefined
            ? {}
            : { closeMode: this.parseGoalCloseMode(payload.closeMode) }),
          ...(payload.loopEnabled === undefined ? {} : { loopEnabled: Boolean(payload.loopEnabled) }),
          ...(payload.loopSchedule === undefined
            ? {}
            : { loopSchedule: payload.loopSchedule as string | null }),
          ...(payload.status === undefined ? {} : { status: payload.status as "active" | "paused" }),
        });
        if (goal.loopEnabled && goal.status === "active") {
          this.goalLoop.evaluateProjectGoals(goal.echoProjectId, `goal_updated:${goal.id}`);
        }
        return goal;
      }

      case ECHO_RPC_METHODS.goalsAchieve: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        return this.store.updateGoal(actor, goalId, {
          status: "achieved",
          achievedAt: nowIso(),
        });
      }

      case ECHO_RPC_METHODS.goalsReopen: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        return this.store.updateGoal(actor, goalId, {
          status: "active",
          achievedAt: null,
        });
      }

      case ECHO_RPC_METHODS.goalsDelete: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        return { removed: this.store.deleteGoal(actor, goalId) };
      }

      case ECHO_RPC_METHODS.goalsRunLoopNow: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        await this.checkVerifier.verifyChecksForGoal(goalId);
        const res = this.goalLoop.runGoalNow(goalId);
        if (res.triggered) {
          this.metrics.wakesEnqueued += 1;
        }
        return res;
      }

      case ECHO_RPC_METHODS.checksCreate: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        const text = requireRpcString(payload, "text");
        return this.store.createCheck({
          actor,
          goalId,
          text,
          status: "active",
          decider: (payload.decider as "echo" | "human" | undefined) ?? "human",
          verifierConfig:
            (payload.verifierConfig as VerifierConfig | undefined) ?? { kind: "none" },
          expectedProof: (payload.expectedProof as string | null | undefined) ?? null,
        });
      }

      case ECHO_RPC_METHODS.checksAcceptProposal: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, { status: "active" });
      }

      case ECHO_RPC_METHODS.checksDismissProposal: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, { status: "removed" });
      }

      case ECHO_RPC_METHODS.checksMarkMet: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, {
          met: true,
          heldOpen: false,
          proofKind: "attestation",
          proofText:
            typeof payload.proofText === "string" && payload.proofText.trim()
              ? payload.proofText.trim()
              : "Marked as met by user.",
          proofBy: user.subject,
          proofAt: nowIso(),
        });
      }

      case ECHO_RPC_METHODS.checksMarkUnmet: {
        // Invariant I3: "Not met after all" sets met=false AND heldOpen=true!
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, {
          met: false,
          heldOpen: true,
          proofKind: null,
          proofText: null,
          proofBy: null,
          proofAt: null,
        });
      }

      case ECHO_RPC_METHODS.checksClearHold: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        const cleared = this.store.updateCheck(actor, "user", checkId, { heldOpen: false });
        await this.checkVerifier.verifyCheck(cleared.id);
        return this.store.getCheck(cleared.id) ?? cleared;
      }

      case ECHO_RPC_METHODS.checksUpdate: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, {
          ...(payload.text === undefined ? {} : { text: requireRpcString(payload, "text") }),
          ...(payload.decider === undefined ? {} : { decider: payload.decider as "echo" | "human" }),
          ...(payload.verifierConfig === undefined
            ? {}
            : { verifierConfig: payload.verifierConfig as VerifierConfig }),
          ...(payload.expectedProof === undefined
            ? {}
            : { expectedProof: payload.expectedProof as string | null }),
        });
      }

      case ECHO_RPC_METHODS.checksRemove: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, { status: "removed" });
      }

      case ECHO_RPC_METHODS.checksApproveCommand: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        const check = this.requireCheck(checkId);
        if (check.verifierConfig.kind !== "command") {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Check "${checkId}" does not have a command verifier.`,
          });
        }
        const digest = computeCommandApprovalDigest(check.verifierConfig);
        return this.store.updateCheck(actor, "user", checkId, {
          verifierApprovalDigest: digest,
        });
      }

      case ECHO_RPC_METHODS.checksVerifyNow: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        await this.checkVerifier.verifyCheck(checkId);
        return this.requireCheck(checkId);
      }

      case ECHO_RPC_METHODS.linksCreate: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        const role = payload.role;
        if (role !== "works_for" && role !== "proof") {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: 'Field "role" must be "works_for" or "proof".',
          });
        }
        const link = this.store.upsertThreadLink({
          actor,
          checkId,
          environmentId: requireRpcString(payload, "environmentId") as EnvironmentId,
          threadId: requireRpcString(payload, "threadId") as ThreadId,
          role,
          status: "linked",
          createdBy: "user",
        });
        if (!link) throw new EchoRpcError({ code: "conflict", reason: "Failed to link thread." });
        return link;
      }

      case ECHO_RPC_METHODS.linksAcceptSuggestion: {
        const existing = this.store.getThreadLink(requireRpcString(payload, "linkId") as ThreadLinkId);
        if (!existing) throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
        return this.store.upsertThreadLink({
          actor,
          checkId: existing.checkId,
          environmentId: existing.environmentId,
          threadId: existing.threadId,
          role: existing.role,
          status: "linked",
          createdBy: "user",
        });
      }

      case ECHO_RPC_METHODS.linksDismissSuggestion: {
        const existing = this.store.getThreadLink(requireRpcString(payload, "linkId") as ThreadLinkId);
        if (!existing) throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
        return this.store.upsertThreadLink({
          actor,
          checkId: existing.checkId,
          environmentId: existing.environmentId,
          threadId: existing.threadId,
          role: existing.role,
          status: "dismissed",
          createdBy: "user",
        });
      }

      case ECHO_RPC_METHODS.linksRemove:
        return { removed: this.store.removeThreadLink(actor, requireRpcString(payload, "linkId") as ThreadLinkId) };

      // ── Projects, Policy, Rules & Orchestrator ──────────────────────────────
      case ECHO_RPC_METHODS.projectsCreate: {
        const name = requireRpcString(payload, "name");
        const color = requireRpcString(payload, "color");
        const project = this.store.createProject({ actor, name, color });
        await this.orchestratorThreads.ensureOrchestratorWorkspace(project.id);
        return project;
      }

      case ECHO_RPC_METHODS.projectsUpdate: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        this.requireProject(echoProjectId);
        return this.store.updateProject(actor, echoProjectId, {
          ...(payload.name === undefined ? {} : { name: requireRpcString(payload, "name") }),
          ...(payload.color === undefined ? {} : { color: requireRpcString(payload, "color") }),
          ...(payload.status === undefined ? {} : { status: payload.status as "active" | "archived" }),
        });
      }

      case ECHO_RPC_METHODS.projectsDelete: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        return { removed: this.store.deleteProject(actor, echoProjectId) };
      }

      case ECHO_RPC_METHODS.projectsAddMember: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        this.requireProject(echoProjectId);
        if (!this.store.getEnvironment(environmentId)) {
          throw new EchoRpcError({
            code: "not_found",
            reason: `Environment not found: ${environmentId}`,
          });
        }
        return this.store.addProjectMember(
          actor,
          echoProjectId,
          environmentId,
          requireRpcString(payload, "t3ProjectId") as ProjectId,
        );
      }

      case ECHO_RPC_METHODS.projectsRemoveMember:
        return {
          removed: this.store.removeProjectMember(
            actor,
            requireRpcString(payload, "echoProjectId") as EchoProjectId,
            requireRpcString(payload, "environmentId") as EnvironmentId,
            requireRpcString(payload, "t3ProjectId") as ProjectId,
          ),
        };

      case ECHO_RPC_METHODS.projectsSetThreadManaged: {
        const envId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const threadId = requireRpcString(payload, "threadId") as ThreadId;
        const existing = this.store.getManagedThread(envId, threadId);
        return this.store.upsertManagedThread(actor, {
          environmentId: envId,
          threadId,
          echoProjectId:
            (payload.echoProjectId as EchoProjectId | null) ?? existing?.echoProjectId ?? null,
          launchedByEcho: existing?.launchedByEcho ?? false,
          managed: Boolean(payload.managed),
          purpose: existing?.purpose ?? "work",
          autoFollowUps: existing?.autoFollowUps ?? 0,
          reviewRound: existing?.reviewRound ?? 0,
        });
      }

      case ECHO_RPC_METHODS.policyUpdate: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        this.requireProject(echoProjectId);
        let patch: ProjectPolicyPatch;
        try {
          patch = decodeProjectPolicyPatch(payload.patch);
        } catch (err) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Invalid policy patch: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        return this.store.updatePolicy(actor, echoProjectId, patch);
      }

      case ECHO_RPC_METHODS.rulesCreate: {
        const echoProjectId = requireRpcString(payload, "echoProjectId") as EchoProjectId;
        const text = requireRpcString(payload, "text");
        this.requireProject(echoProjectId);
        return this.store.addLearnedRule(actor, echoProjectId, text, null);
      }

      case ECHO_RPC_METHODS.rulesToggle: {
        const ruleId = requireRpcString(payload, "ruleId") as LearnedRuleId;
        if (!this.store.getLearnedRule(ruleId)) {
          throw new EchoRpcError({ code: "not_found", reason: `Rule not found: ${ruleId}` });
        }
        return this.store.toggleLearnedRule(actor, ruleId, Boolean(payload.enabled));
      }

      case ECHO_RPC_METHODS.rulesDelete:
        return { removed: this.store.deleteLearnedRule(actor, requireRpcString(payload, "ruleId") as LearnedRuleId) };

      case ECHO_RPC_METHODS.orchestratorEnsureThread: {
        const rawProjectId = payload.echoProjectId;
        const echoProjectId =
          rawProjectId === null || rawProjectId === undefined
            ? null
            : (requireRpcString(payload, "echoProjectId") as EchoProjectId);
        const ensured = await this.ensureOrchestratorThreadInternal(actor, echoProjectId);
        return {
          environmentId: ensured.environmentId,
          threadId: ensured.threadId,
        };
      }

      case ECHO_RPC_METHODS.orchestratorSend: {
        const rawProjectId = payload.echoProjectId;
        const echoProjectId =
          rawProjectId === null || rawProjectId === undefined
            ? null
            : (requireRpcString(payload, "echoProjectId") as EchoProjectId);
        const message = requireRpcString(payload, "message");
        const contextNote =
          typeof payload.contextNote === "string" && payload.contextNote.trim().length > 0
            ? payload.contextNote.trim()
            : null;

        const ensured = await this.ensureOrchestratorThreadInternal(actor, echoProjectId);
        const prompt = contextNote
          ? `[Context]\n${contextNote}\n\n[User message]\n${message}`
          : message;

        try {
          const sent = await this.gateway.sendMasterOrchestratorWake({
            orchestratorThreadId: ensured.threadId,
            workspacePath: ensured.workspacePath,
            title: ensured.title,
            provider: ensured.provider,
            model: ensured.model,
            ...(ensured.effort === undefined ? {} : { effort: ensured.effort }),
            prompt,
          });
          this.orchestratorThreads.recordWakeDelivered(echoProjectId, sent.threadId);
          return {
            environmentId: ensured.environmentId,
            threadId: sent.threadId,
            runId: sent.runId ?? null,
          };
        } catch (err) {
          throw new EchoRpcError({
            code: "unavailable",
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }

      case ECHO_RPC_METHODS.orchestratorSetProfile: {
        const rawProjectId = payload.echoProjectId;
        const echoProjectId =
          rawProjectId === null || rawProjectId === undefined
            ? null
            : (requireRpcString(payload, "echoProjectId") as EchoProjectId);
        let decoded: OrchestratorProfile;
        try {
          decoded = decodeOrchestratorProfile(payload.profile);
        } catch (err) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Invalid orchestrator profile: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        const trimmedEffort = decoded.effort?.trim();
        const normalizedProfile: OrchestratorProfile = {
          provider: decoded.provider.trim(),
          model: decoded.model.trim(),
          ...(trimmedEffort ? { effort: trimmedEffort } : {}),
        };

        let existingThreadId: ThreadId | null = null;
        if (echoProjectId === null) {
          this.store.setHomeOrchestratorProfile(actor, normalizedProfile);
          existingThreadId = this.orchestratorThreads.getHomeThreadId();
        } else {
          const project = this.requireProject(echoProjectId);
          this.store.updatePolicy(actor, echoProjectId, {
            orchestratorProfile: normalizedProfile,
          });
          existingThreadId = project.orchestratorThreadId;
        }

        if (existingThreadId && this.host.setMasterOrchestratorModelSelection) {
          await this.host.setMasterOrchestratorModelSelection({
            threadId: existingThreadId,
            provider: normalizedProfile.provider,
            model: normalizedProfile.model,
            ...(normalizedProfile.effort === undefined ? {} : { effort: normalizedProfile.effort }),
          });
        }

        return normalizedProfile;
      }

      // ── Boards & Widgets ────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.boardsCreate: {
        const rawProjectId = payload.echoProjectId;
        const echoProjectId =
          rawProjectId === null || rawProjectId === undefined
            ? null
            : (requireRpcString(payload, "echoProjectId") as EchoProjectId);
        if (echoProjectId !== null) {
          this.requireProject(echoProjectId);
        }
        return this.store.createBoard(
          actor,
          echoProjectId,
          requireRpcString(payload, "slug") as BoardSlug,
          requireRpcString(payload, "title"),
        );
      }

      case ECHO_RPC_METHODS.boardsRename: {
        const boardId = requireRpcString(payload, "boardId") as BoardId;
        if (!this.store.getBoard(boardId)) {
          throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
        }
        return this.store.renameBoard(actor, boardId, requireRpcString(payload, "title"));
      }

      case ECHO_RPC_METHODS.boardsDelete: {
        const boardId = requireRpcString(payload, "boardId") as BoardId;
        const board = this.store.getBoard(boardId);
        if (board && (board.slug === "board" || board.id === "board_home_default")) {
          throw new EchoRpcError({
            code: "forbidden",
            reason: "The default board cannot be deleted.",
          });
        }
        return { removed: this.store.deleteBoard(actor, boardId) };
      }

      case ECHO_RPC_METHODS.boardsPlaceWidget: {
        const boardId = requireRpcString(payload, "boardId") as BoardId;
        const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
        if (!this.store.getBoard(boardId)) {
          throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
        }
        const widget = this.store.getWidget(widgetId);
        if (!widget) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
        }
        if (widget.status === "building") {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Widget is still building and will be placed once its build completes.",
          });
        }
        const size = this.parseWidgetSize(payload.size);
        return this.store.placeBoardWidget(
          actor,
          boardId,
          widgetId,
          size,
          payload.position === undefined ? undefined : Number(payload.position),
        );
      }

      case ECHO_RPC_METHODS.boardsUpdateWidget: {
        const boardWidgetId = requireRpcString(payload, "boardWidgetId") as BoardWidgetId;
        if (!this.store.getBoardWidget(boardWidgetId)) {
          throw new EchoRpcError({
            code: "not_found",
            reason: `Board widget placement not found: ${boardWidgetId}`,
          });
        }
        const size = payload.size === undefined ? undefined : this.parseWidgetSize(payload.size);
        return this.store.updateBoardWidget(actor, boardWidgetId, {
          ...(size === undefined ? {} : { size }),
          ...(payload.position === undefined ? {} : { position: Number(payload.position) }),
          ...(payload.hidden === undefined ? {} : { hidden: Boolean(payload.hidden) }),
          ...(payload.config === undefined
            ? {}
            : { config: payload.config as Record<string, unknown> }),
        });
      }

      case ECHO_RPC_METHODS.boardsRemoveWidget:
        return {
          removed: this.store.removeBoardWidget(
            actor,
            requireRpcString(payload, "boardWidgetId") as BoardWidgetId,
          ),
        };

      case ECHO_RPC_METHODS.widgetsListHistory: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.widgetRepo.listHistory(slug);
      }

      case ECHO_RPC_METHODS.widgetsReadFiles: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.widgetRepo.readFiles(slug);
      }

      case ECHO_RPC_METHODS.widgetsStartBuild: {
        const prompt = requireRpcString(payload, "prompt");
        const slug =
          payload.slug === undefined || payload.slug === null
            ? undefined
            : this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const targetBoardId =
          payload.targetBoardId === undefined || payload.targetBoardId === null
            ? null
            : (requireRpcString(payload, "targetBoardId") as BoardId);
        return this.startWidgetBuild({
          actor,
          prompt,
          ...(slug === undefined ? {} : { slug }),
          targetBoardId,
        });
      }

      case ECHO_RPC_METHODS.widgetsEnsureBuilderThread: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.ensureWidgetBuilderThread(actor, slug);
      }

      case ECHO_RPC_METHODS.widgetsCreate: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const defaultSize =
          payload.defaultSize === undefined
            ? undefined
            : this.parseWidgetSize(payload.defaultSize);
        return this.widgetRunner.createWidget(actor, {
          slug,
          title: requireRpcString(payload, "title"),
          ...(typeof payload.description === "string" ? { description: payload.description } : {}),
          ...(typeof payload.template === "string"
            ? { template: payload.template as WidgetTemplate }
            : {}),
          ...(defaultSize === undefined ? {} : { defaultSize }),
        });
      }

      case ECHO_RPC_METHODS.widgetsSaveFiles: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        if (!payload.files || typeof payload.files !== "object" || Array.isArray(payload.files)) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: 'Field "files" must be a map of relative path to UTF-8 string.',
          });
        }
        const filesMap: Record<string, string> = {};
        for (const [k, v] of Object.entries(payload.files as Record<string, unknown>)) {
          if (typeof v !== "string") {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: `Widget file "${k}" must have string content.`,
            });
          }
          filesMap[k] = v;
        }
        return this.widgetRunner.saveWidgetFiles({
          actor,
          slug,
          files: filesMap,
          commitMessage: requireRpcString(payload, "commitMessage"),
        });
      }

      case ECHO_RPC_METHODS.widgetsCheck: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.widgetRunner.checkWidget(slug);
      }

      case ECHO_RPC_METHODS.widgetsRefresh: {
        const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
        if (!this.store.getWidget(widgetId)) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
        }
        const size = this.parseWidgetSize(payload.size);
        return this.widgetRunner.refreshWidget({
          actor,
          widgetId,
          size,
          ...(payload.config === undefined
            ? {}
            : { config: payload.config as Record<string, unknown> }),
        });
      }

      case ECHO_RPC_METHODS.widgetsRestore: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.widgetRunner.restoreWidgetCommit(
          actor,
          slug,
          requireRpcString(payload, "commitSha"),
        );
      }

      case ECHO_RPC_METHODS.widgetsDelete: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return { removed: this.widgetRunner.deleteWidget(actor, slug) };
      }

      case ECHO_RPC_METHODS.widgetsApproveCapabilities: {
        const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
        const widget = this.store.getWidget(widgetId);
        if (!widget) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
        }
        if (widget.kind === "builtin" || isBuiltinWidgetSlug(widget.slug)) {
          throw new EchoRpcError({
            code: "forbidden",
            reason: `Built-in widget "${widget.slug}" does not accept capability approval.`,
          });
        }
        await this.widgetRunner.approveCapabilities({
          actor,
          widgetId,
          sessionId: user.sessionId,
        });
        const approval = this.store.getActiveWidgetApproval(widgetId);
        if (!approval) throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
        return approval;
      }

      case ECHO_RPC_METHODS.widgetsApproveExec: {
        const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
        const widget = this.store.getWidget(widgetId);
        if (!widget || !widget.manifest) {
          throw new EchoRpcError({
            code: "not_found",
            reason: `Widget not found or invalid manifest: ${widgetId}`,
          });
        }
        if (widget.kind === "builtin" || isBuiltinWidgetSlug(widget.slug)) {
          throw new EchoRpcError({
            code: "forbidden",
            reason: `Built-in widget "${widget.slug}" does not accept exec approval.`,
          });
        }
        const req = capabilitiesRequireApproval(widget.manifest.capabilities);
        if (req.needsSettingsWrite && !user.scopes.includes(AuthSettingsWriteScope)) {
          throw new EchoRpcError({
            code: "insufficient_scope",
            reason: `Widget "${widget.slug}" also declares http/mcp capabilities and requires scope "${AuthSettingsWriteScope}".`,
            requiredScope: AuthSettingsWriteScope,
          });
        }
        await this.widgetRunner.approveExec({
          actor,
          widgetId,
          sessionId: user.sessionId,
        });
        const approval = this.store.getActiveWidgetApproval(widgetId);
        if (!approval) throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
        return approval;
      }

      case ECHO_RPC_METHODS.widgetsExport: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const files = this.widgetRepo.readFiles(slug);
        if (Object.keys(files).length === 0) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget files not found for "${slug}".` });
        }
        return {
          fileName: `${slug}.echo-widget.zip`,
          zipBase64: createWidgetZipBase64(files),
          bundleJson: createWidgetJsonBundle(slug, files),
        };
      }

      case ECHO_RPC_METHODS.widgetsPreviewImport: {
        const preview =
          typeof payload.jsonBundle === "string" && payload.jsonBundle.trim().length > 0
            ? parseWidgetJsonBundle(payload.jsonBundle)
            : typeof payload.zipBase64 === "string" && payload.zipBase64.trim().length > 0
              ? parseWidgetZipBase64(payload.zipBase64)
              : typeof payload.gitUrl === "string" && payload.gitUrl.trim().length > 0
                ? await previewWidgetFromGitUrl(payload.gitUrl)
                : null;
        if (!preview) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Provide zipBase64, jsonBundle, or gitUrl to preview a widget import.",
          });
        }
        return {
          slug: preview.slug,
          manifestJson: JSON.stringify(preview.manifest, null, 2),
          fileNames: Object.keys(preview.files).sort(),
          warnings: [...preview.warnings],
        };
      }

      case ECHO_RPC_METHODS.widgetsCommitImport: {
        const preview =
          typeof payload.jsonBundle === "string" && payload.jsonBundle.trim().length > 0
            ? parseWidgetJsonBundle(payload.jsonBundle)
            : typeof payload.zipBase64 === "string" && payload.zipBase64.trim().length > 0
              ? parseWidgetZipBase64(payload.zipBase64)
              : typeof payload.gitUrl === "string" && payload.gitUrl.trim().length > 0
                ? await previewWidgetFromGitUrl(payload.gitUrl)
                : null;
        if (!preview) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Provide zipBase64, jsonBundle, or gitUrl to import a widget.",
          });
        }
        const rawTargetSlug =
          typeof payload.slugOverride === "string" && payload.slugOverride.trim().length > 0
            ? payload.slugOverride.trim()
            : preview.slug;
        const targetSlug = this.assertCustomWidgetSlug(rawTargetSlug);
        const files = { ...preview.files };
        if (targetSlug !== preview.slug) {
          files["widget.json"] = JSON.stringify({ ...preview.manifest, id: targetSlug }, null, 2);
        }
        return this.widgetRunner.saveWidgetFiles({
          actor,
          slug: targetSlug,
          files,
          commitMessage: `Import widget "${targetSlug}"`,
          origin: "imported",
        });
      }

      // ── Fleet ───────────────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.fleetAddWorker:
        return this.enrolment.addWorker(
          actor,
          requireRpcString(payload, "pairingUrl"),
          typeof payload.name === "string" ? payload.name : undefined,
        );

      case ECHO_RPC_METHODS.fleetRemoveWorker:
        return {
          removed: await this.enrolment.removeWorker(
            actor,
            requireRpcString(payload, "environmentId") as EnvironmentId,
          ),
        };

      case ECHO_RPC_METHODS.fleetEnrolDevice:
        return this.enrolment.enrolDevice({
          actor,
          label: requireRpcString(payload, "label"),
          callerScopes: user.scopes,
          ...(user.requestOrigin ? { publicBaseUrl: user.requestOrigin } : {}),
        });

      case ECHO_RPC_METHODS.fleetRevokeDevice: {
        const res = await this.enrolment.revokeDevice(
          actor,
          requireRpcString(payload, "deviceId") as DeviceId,
          { excludeSessionId: user.sessionId },
        );
        return { revoked: res.device.revokedAt !== null };
      }

      default:
        throw new EchoRpcError({
          code: "not_found",
          reason: `Unhandled Echo RPC method: ${method}`,
        });
    }
  }

  private requireAction(actionId: ActionId): Action {
    const action = this.store.getAction(actionId);
    if (!action) {
      throw new EchoRpcError({ code: "not_found", reason: `Action not found: ${actionId}` });
    }
    return action;
  }

  private requireProject(echoProjectId: EchoProjectId) {
    const project = this.store.getProject(echoProjectId);
    if (!project) {
      throw new EchoRpcError({ code: "not_found", reason: `Project not found: ${echoProjectId}` });
    }
    return project;
  }

  private requireGoal(goalId: GoalId) {
    const goal = this.store.getGoal(goalId);
    if (!goal) {
      throw new EchoRpcError({ code: "not_found", reason: `Goal not found: ${goalId}` });
    }
    return goal;
  }

  private requireCheck(checkId: GoalCheckId) {
    const check = this.store.getCheck(checkId);
    if (!check) {
      throw new EchoRpcError({ code: "not_found", reason: `Check not found: ${checkId}` });
    }
    return check;
  }

  private parseGoalCloseMode(raw: unknown): GoalCloseMode {
    try {
      return decodeGoalCloseMode(raw);
    } catch {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: `Invalid goal closeMode: ${String(raw)} (expected "all_checks", "manual", or "standing").`,
      });
    }
  }

  private parseWidgetSize(raw: unknown): WidgetSize {
    try {
      return decodeWidgetSize(raw);
    } catch {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: `Invalid widget size: ${String(raw)} (expected "s", "l", or "xl").`,
      });
    }
  }

  private assertCustomWidgetSlug(rawSlug: string): WidgetSlug {
    const slug = rawSlug.trim();
    if (isBuiltinWidgetSlug(slug)) {
      throw new EchoRpcError({
        code: "forbidden",
        reason: `Built-in widget "${slug}" is reserved and cannot be modified or deleted.`,
      });
    }
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(slug)) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: `Invalid widget slug: "${slug}".`,
      });
    }
    return slug as WidgetSlug;
  }
}
