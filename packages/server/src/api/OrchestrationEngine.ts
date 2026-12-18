// oxlint-disable effecttsgo/node-builtin-import -- Synchronous workspace and database paths are required during construction.
// oxlint-disable effecttsgo/global-timers -- Engine start and stop own these unref'ed maintenance intervals.
import { epochMillis, nowIso } from "../time.ts";
import * as Path from "node:path";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  assistanceExpiresAt,
  DEFAULT_ORCHESTRATOR_PROFILE,
  profileFromSelection,
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  EchoRpcError,
  OrchestratorProfile,
  orchestratorTitle,
  widgetBuilderTitle,
  widgetDisplayTitle,
  type Action,
  type BoardId,
  type SpaceId,
  type EchoRpcMethod,
  type EnvironmentId,
  type FleetEvent,
  type ProjectId,
  type ThreadId,
  type WidgetAppearance,
  type WidgetId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import { ActionFactory } from "../engine/ActionFactory.ts";
import { Budgets } from "../engine/Budgets.ts";
import { DecisionDelivery } from "../engine/DecisionDelivery.ts";
import { EffectExecutor } from "../engine/EffectExecutor.ts";
import { GoalLoop } from "../engine/GoalLoop.ts";
import { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import { WorkerJobs, WorkerJobPausedError, eventById } from "../engine/WorkerJobs.ts";
import { analyzeEvidence, analyzeLocalEvidence } from "../engine/WorkerAnalysis.ts";
import { workerInference } from "../engine/WorkerInference.ts";
import { ReviewLoop } from "../engine/ReviewLoop.ts";
import { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { EvidenceResolver } from "../evidence/EvidenceResolver.ts";
import { FleetEnrolment } from "../fleet/FleetEnrolment.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { OrchestrationMcpServer } from "../mcp/OrchestrationMcpServer.ts";
import type { PublicGitHubIssueVerifier } from "../mcp/publicGitHubIssueVerify.ts";
import type { PublicGitHubReaderOptions } from "../inspection/publicGitHub.ts";
import { migrateRootWorkspace } from "../persistence/rootWorkspaceMigration.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, sha256Hex, newId } from "../recordIdentity.ts";
import { assertCustomWidgetSlug, isBuiltinWidgetSlug } from "../widgets/widgetIdentity.ts";
import { assertSpaceWidgetAccess, type WidgetBuildRequester } from "../widgets/builderScope.ts";
import { CheckVerifier } from "../proof/CheckVerifier.ts";
import { WidgetRepository } from "../widgets/WidgetRepository.ts";
import { WidgetRunner } from "../widgets/WidgetRunner.ts";
import { SubprocessWidgetSandbox, type WidgetSandbox } from "../widgets/WidgetSandbox.ts";
import { ChangeFeed } from "./ChangeFeed.ts";
import {
  requireActiveSpace,
  requireSpace,
  requireRpcString,
  type RpcHandlers,
  type EnsureOrchestratorThread,
} from "./rpc.ts";
import { createActionHandlers } from "./actionRpc.ts";
import { automationControl } from "./automationControl.ts";
import { createGoalHandlers } from "./goalRpc.ts";
import { createSpaceHandlers } from "./spaceRpc.ts";
import { createOrchestratorHandlers } from "./orchestratorRpc.ts";
import { createBoardHandlers } from "./boardRpc.ts";
import { createWidgetHandlers } from "./widgetRpc.ts";
import { createWorkspaceHandlers } from "./workspaceRpc.ts";

const isEchoRpcError = Schema.is(EchoRpcError);

const ACTION_RECEIPTS = new Set<EchoRpcMethod>([
  ECHO_RPC_METHODS.actionsSnooze,
  ECHO_RPC_METHODS.actionsUnsnooze,
  ECHO_RPC_METHODS.actionsDismiss,
  ECHO_RPC_METHODS.actionsReopen,
  ECHO_RPC_METHODS.actionsResolve,
  ECHO_RPC_METHODS.actionsAttachSideChat,
]);

const ACTION_TRANSITIONS = new Set<EchoRpcMethod>([
  ECHO_RPC_METHODS.orchestratorDismissExtractions,
  ECHO_RPC_METHODS.actionsRecheckLaunch,
  ECHO_RPC_METHODS.actionsIssueSubmit,
  ECHO_RPC_METHODS.orchestratorControlReportItems,
  ECHO_RPC_METHODS.orchestratorRestartReportItems,
  ECHO_RPC_METHODS.actionsResolve,
  ECHO_RPC_METHODS.actionsReopen,
  ECHO_RPC_METHODS.actionsDismiss,
  ECHO_RPC_METHODS.actionsSnooze,
  ECHO_RPC_METHODS.actionsUnsnooze,
]);

export interface OrchestrationEngineOptions {
  readonly host: EchoHost;
  readonly gateway?: T3Gateway;
  readonly sandbox?: WidgetSandbox;
  readonly publicGitHub?: PublicGitHubReaderOptions;
  readonly verifyPublicGitHubIssue?: PublicGitHubIssueVerifier;
  readonly githubIssues?: import("../engine/GitHubIssues.ts").GitHubIssues;
  readonly dbPath?: string;
  readonly wakeCoalesceMs?: number;
  readonly wakeMaxCoalesceMs?: number;
  readonly disableBackgroundTimers?: boolean;
}

export interface OrchestrationMetrics {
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

function deriveWidgetSlug(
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

  let base = tokens
    .slice(0, 4)
    .join("-")
    .slice(0, 36)
    .replace(/^-+|-+$/gu, "");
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
  return `custom-widget-${epochMillis().toString(36)}` as WidgetSlug;
}

/** Owns server lifecycle, native event ingestion and the shared authorization and replay checks for RPC calls. */
export class OrchestrationEngine {
  readonly host: EchoHost;
  readonly gateway: T3Gateway;
  readonly database: OrchestrationDatabase;
  readonly feed: ChangeFeed;
  readonly store: OrchestrationStore;
  readonly budgets: Budgets;
  readonly mirror: FleetMirror;
  readonly enrolment: FleetEnrolment;
  readonly actionFactory: ActionFactory;
  readonly executor: EffectExecutor;
  readonly evidence: EvidenceResolver;
  readonly orchestratorThreads: OrchestratorThreads;
  readonly wakeDispatcher: WakeDispatcher;
  readonly reviewLoop: ReviewLoop;
  readonly workerJobs: WorkerJobs;
  readonly deliveries: DecisionDelivery;
  readonly goalLoop: GoalLoop;
  readonly checkVerifier: CheckVerifier;
  readonly widgetRepo: WidgetRepository;
  readonly widgetRunner: WidgetRunner;
  readonly mcpServer: OrchestrationMcpServer;
  readonly metrics: OrchestrationMetrics = {
    rpcCalls: 0,
    rpcErrors: 0,
    fleetEventsObserved: 0,
    actionsCreated: 0,
    wakesEnqueued: 0,
  };

  private backupTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private assistanceTimer: ReturnType<typeof setTimeout> | null = null;
  private stopWatchingAssistance?: () => void;
  private readonly disableBackgroundTimers: boolean;
  private readonly rpcHandlers: RpcHandlers;
  private readonly mutationDigests = new Map<string, string>();
  private readonly pendingMutations = new Map<string, Promise<unknown>>();
  private readonly pendingActionTransitions = new Set<string>();
  private readonly threadStarts = new Map<
    SpaceId | null,
    ReturnType<OrchestrationEngine["startOrchestratorThread"]>
  >();
  private readonly enrolmentReplies = new Map<
    string,
    Awaited<ReturnType<FleetEnrolment["enrolDevice"]>>
  >();

  constructor(options: OrchestrationEngineOptions) {
    this.host = options.host;
    this.disableBackgroundTimers = options.disableBackgroundTimers ?? false;

    this.database = new OrchestrationDatabase(
      options.dbPath ?? Path.join(options.host.echoHome, "echo.sqlite"),
      options.host.masterEnvironmentId,
    );
    this.feed = new ChangeFeed(() => this.store.actions.expireAssistance());
    this.store = new OrchestrationStore(this.database, this.feed);
    this.gateway = options.gateway ?? new T3GatewayLive(options.host, this.store);
    this.budgets = new Budgets(this.store);
    this.mirror = new FleetMirror(this.store, this.gateway);
    this.enrolment = new FleetEnrolment(this.store, this.host, this.gateway);
    this.actionFactory = new ActionFactory(this.store);
    this.executor = new EffectExecutor(
      this.store,
      this.gateway,
      this.budgets,
      (spaceId, environmentId, threadId, effect) => {
        this.reviewLoop.register(environmentId, threadId, effect);
        // A worker can ask or finish while the native launch RPC is in flight.
        this.reconcileLaunch(spaceId, environmentId, threadId);
      },
      (...args) => this.wakeDispatcher.inbox.operationSource(...args),
      (id) => this.deliveries.recovered(id),
    );
    this.evidence = new EvidenceResolver(this.gateway);
    this.orchestratorThreads = new OrchestratorThreads(this.host, this.store);
    this.wakeDispatcher = new WakeDispatcher(
      this.store,
      this.mirror,
      this.gateway,
      this.budgets,
      this.orchestratorThreads,
      {
        onIdle: (wake, failed) => this.goalLoop.onOrchestratorIdle(wake, failed),
        ...(options.wakeCoalesceMs === undefined ? {} : { coalesceMs: options.wakeCoalesceMs }),
        ...(options.wakeMaxCoalesceMs === undefined
          ? {}
          : { maxCoalesceMs: options.wakeMaxCoalesceMs }),
        ...(this.host.ensureMasterOrchestratorThread
          ? {
              ensureInitialThread: async (spaceId: SpaceId | null) =>
                (await this.ensureOrchestratorThreadInternal("system:wake_dispatcher", spaceId))
                  .threadId,
            }
          : {}),
      },
    );
    this.deliveries = new DecisionDelivery(this.store, this.executor, this.mirror, this.gateway);
    this.reviewLoop = new ReviewLoop(this.store, this.gateway, this.executor);
    this.goalLoop = new GoalLoop(this.store, this.mirror, this.wakeDispatcher);
    this.checkVerifier = new CheckVerifier(this.store, this.gateway, {
      onCheckChanged: (check) => {
        const goal = this.store.goals.getGoal(check.goalId);
        if (goal?.loopEnabled && goal.status === "active") {
          this.goalLoop.evaluateSpaceGoals(goal.spaceId, `check_changed:${check.id}`);
        }
      },
    });
    const inbox = this.wakeDispatcher.inbox;
    const analysisInput = (spaceId: SpaceId, { payload }: FleetEvent, signal: AbortSignal) => ({
      spaceId,
      signal,
      evidence: String(payload.latestReply || payload.failure || ""),
      sourceRevision: Number(payload.sourceRevision ?? 0),
      truncated: payload.replyTruncated === true || payload.captureState === "truncated",
    });
    this.workerJobs = new WorkerJobs(
      this.store,
      async (job, event, signal) => {
        if (!event.threadId) throw new Error("Missing worker identity.");
        if (job.kind === "analysis") {
          const result = await analyzeEvidence(
            analysisInput(job.space_id, event, signal),
            this.host.analyzeWorkerReport?.bind(this.host),
            workerInference(this.host, this.store, job, () =>
              this.workerJobs.authorized(job, event),
            ),
          );
          return () => inbox.analysisResult(job, event, result);
        }
        if (job.kind === "review") {
          await this.reviewLoop.onThreadSettled({
            signal,
            authorized: () => this.workerJobs.authorized(job, event),
            ownerRevision: job.owner_revision,
            sourceEventId: job.source_id,
            environmentId: event.environmentId,
            threadId: event.threadId,
            threadTitle: String(event.payload.threadTitle ?? "Worker"),
            projectId:
              (event.payload.projectId as ProjectId | undefined) ??
              this.mirror.getThreadShell(event.environmentId, event.threadId)?.projectId ??
              null,
            runId: event.runId,
            status:
              event.payload.status === "failed"
                ? "failed"
                : event.payload.status === "cancelled"
                  ? "cancelled"
                  : "completed",
          });
        } else {
          const results = await this.checkVerifier.verifyChecksForThread(
            event.environmentId,
            event.threadId,
            (check) =>
              !signal.aborted &&
              this.workerJobs.authorized(job, event) &&
              inbox.verificationCurrent(job, check.id),
            (result) => inbox.verificationResult(job, [result]),
            signal,
          );
          if (results.some(({ skippedReason }) => skippedReason === "paused"))
            throw new WorkerJobPausedError({ message: "Automation is paused." });
          if (
            results.some(
              ({ skippedReason }) =>
                skippedReason === "error" ||
                skippedReason === "inconclusive" ||
                skippedReason === "busy",
            )
          )
            throw new Error("Verification could not finish.");
        }
        return () => {};
      },
      (job) => {
        const event = eventById(this.store, job.source_id);
        if (!event) return;
        if (job.kind === "analysis") {
          const fallback = analyzeLocalEvidence(
            analysisInput(job.space_id, event, new AbortController().signal),
          );
          inbox.analysisResult(job, event, fallback, true);
        } else
          this.wakeDispatcher.enqueueWake({
            spaceId: job.space_id,
            events: [event],
            reason:
              "Worker " +
              job.kind +
              " needs attention after two attempts. Inspect the result and retry only the missing step.",
          });
      },
    );
    inbox.jobs = this.workerJobs;
    this.widgetRepo = new WidgetRepository(this.host.echoHome);
    const sandbox =
      options.sandbox ??
      new SubprocessWidgetSandbox({
        scratchDir: Path.join(this.host.echoHome, "cache", "widget-sandbox"),
      });
    this.widgetRunner = new WidgetRunner(this.store, this.widgetRepo, sandbox, {
      readEchoState: async (collection, status) => {
        // A scheduled widget that reads one collection must not decode unrelated history.
        switch (collection) {
          case "spaces":
            return { spaces: this.store.listSpaces() };
          case "goals":
            return { goals: this.store.goals.listGoals() };
          case "checks":
            return { checks: this.store.goals.listChecks() };
          case "actions":
            return { actions: this.store.actions.listActions(status ? { status } : undefined) };
        }
        const snap = collection === "environments" ? null : this.store.readCoreState();
        return {
          ...snap,
          environments: (snap?.environments ?? this.store.snapshotEnvironments()).map((e) => ({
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
        threads: this.mirror
          .listThreadShells()
          .map(({ latestReply: _privateReply, ...shell }) => shell),
      }),
    });
    this.mcpServer = new OrchestrationMcpServer({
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
      ensureHelperProject: this.host.ensureHelperProject,
      ...(options.publicGitHub ? { publicGitHub: options.publicGitHub } : {}),
    });

    this.rpcHandlers = {
      [ECHO_RPC_METHODS.orchestratorControlAutomation]: automationControl({
        store: this.store,
        gateway: this.gateway,
        host: this.host,
        onOrchestratorStopped: (threadId) => this.wakeDispatcher.threadStopped(threadId),
        hold: (interrupt) => {
          this.goalLoop.stop();
          this.widgetRunner.stopRefreshScheduler(interrupt);
          if (interrupt) {
            this.workerJobs.interrupt();
            this.checkVerifier.stop();
          }
        },
        resume: () => {
          this.startAutomationTimers();
          this.wakeSnoozedActions();
          this.reviewLoop.expire();
          this.deliveries.resume();
          this.deliveries.reconcile();
          this.workerJobs.pump();
          this.wakeDispatcher.resume();
          // Give new Goal triggers the normal coalescing window while worker
          // analysis and verification resume. Existing receipts can drain now.
          this.goalLoop.resume();
        },
      }),
      ...createActionHandlers({
        store: this.store,
        operations: this.mcpServer.operations,
        host: this.host,
        ensureOrchestratorThread: this.ensureOrchestratorThreadInternal.bind(this),
        mirror: this.mirror,
        wakeDispatcher: this.wakeDispatcher,
        gateway: this.gateway,
        database: this.database,
        deliveries: this.deliveries,
        metrics: this.metrics,
        executor: this.executor,
        ...(options.githubIssues ? { githubIssues: options.githubIssues } : {}),
        ...(options.verifyPublicGitHubIssue
          ? { verifyPublicGitHubIssue: options.verifyPublicGitHubIssue }
          : {}),
      }),
      ...createGoalHandlers(this),
      ...createSpaceHandlers({
        store: this.store,
        gateway: this.gateway,
        host: this.host,
        orchestratorThreads: this.orchestratorThreads,
        wakeDispatcher: this.wakeDispatcher,
        threadStarts: this.threadStarts,
        reviewLoop: this.reviewLoop,
        applyOrchestratorProfile: this.applyOrchestratorProfile.bind(this),
      }),
      ...createOrchestratorHandlers({
        gateway: this.gateway,
        host: this.host,
        store: this.store,
        mirror: this.mirror,
        reviewLoop: this.reviewLoop,
        wakeDispatcher: this.wakeDispatcher,
        database: this.database,
        budgets: this.budgets,
        orchestratorThreads: this.orchestratorThreads,
        ensureOrchestratorThread: this.ensureOrchestratorThreadInternal.bind(this),
        applyOrchestratorProfile: this.applyOrchestratorProfile.bind(this),
      }),
      ...createBoardHandlers(this),
      ...createWidgetHandlers({
        store: this.store,
        widgetRunner: this.widgetRunner,
        widgetRepo: this.widgetRepo,
        startWidgetBuild: this.startWidgetBuild.bind(this),
        orchestratorThreads: this.orchestratorThreads,
        ensureWidgetBuilderThread: this.ensureWidgetBuilderThread.bind(this),
      }),
      ...createWorkspaceHandlers({
        feedEpoch: this.feed.epoch,
        store: this.store,
        host: this.host,
        enrolment: this.enrolment,
        database: this.database,
        mirror: this.mirror,
        enrolmentReplies: this.enrolmentReplies,
      }),
    };
    this.wireFleetListeners();
  }

  private readonly rejecting = new Set<string>();

  private async applyOrchestratorProfile(
    spaceId: SpaceId | null,
    input: OrchestratorProfile,
  ): Promise<OrchestratorProfile> {
    if (input.options !== undefined && input.effort?.trim())
      throw new EchoRpcError({
        code: "invalid_input",
        reason: "Choose reasoning effort only once.",
      });
    const profile = {
      provider: input.provider.trim(),
      model: input.model.trim(),
      ...(input.options !== undefined ? { options: input.options } : {}),
      ...(input.effort?.trim() ? { effort: input.effort.trim() } : {}),
    };
    if (
      (!profile.provider || !profile.model) &&
      (profile.provider || profile.model || profile.options || profile.effort)
    )
      throw new EchoRpcError({ code: "invalid_input", reason: "Choose a provider and model." });
    const threadId = spaceId
      ? requireSpace(this.store, spaceId).orchestratorThreadId
      : this.orchestratorThreads.getRootThreadId();
    if (threadId) await this.host.setMasterOrchestratorModelSelection?.({ threadId, ...profile });
    else if (profile.provider) await this.host.resolveOrchestratorProfile?.(profile);
    return profile;
  }

  private async rejectInternalRequest(event: FleetEvent) {
    const threadId = event.threadId;
    if (!threadId || this.rejecting.has(event.id)) return;
    this.rejecting.add(event.id);
    try {
      if (this.store.automationPause && event.runId && this.host.interruptMasterRun) {
        await this.host.interruptMasterRun(threadId, event.runId);
      } else if (event.payload.kind === "approval" && typeof event.payload.requestId === "string") {
        await this.gateway.executeEffect(
          {
            kind: "answer_request",
            environmentId: event.environmentId,
            threadId,
            requestId: event.payload.requestId,
            source: "t3_request",
            decision: "reject",
            ...(event.payload.supportsFeedback === true
              ? { text: "Only scoped Echo tools are available. Delegate execution to a worker." }
              : {}),
          },
          "echo:orch-decline:" + event.id,
        );
      } else if (event.runId && this.host.interruptMasterRun) {
        await this.host.interruptMasterRun(threadId, event.runId);
      } else {
        throw new Error("Cannot interrupt this internal turn.");
      }
      this.store.commit(
        "system:orchestrator_guard",
        "orchestrator.approval_auto_declined",
        "thread",
        threadId,
        { environmentId: event.environmentId, kind: event.payload.kind },
        () => this.store.markFleetEventProcessed(event.id),
      );
    } catch {
      // Keep the durable event for replay after a transient native dispatch error.
      if (!this.stopped)
        this.store.commit(
          "system:orchestrator_guard",
          "orchestrator.request_recovery",
          "thread",
          threadId,
          { environmentId: event.environmentId },
          () => undefined,
        );
    } finally {
      this.rejecting.delete(event.id);
    }
  }

  private reconcileLaunch(spaceId: SpaceId, environmentId: EnvironmentId, threadId: ThreadId) {
    const shell = this.mirror.getThreadShell(environmentId, threadId);
    if (!shell) return;
    const links = this.store.goals.listOwnedWorkLinks(environmentId, threadId);
    for (const action of this.store.actions.pendingNativeRequests(environmentId, threadId)) {
      this.store.actions.updateAction("system:registration", {
        ...action,
        spaceId,
        checkId: links.length === 1 ? links[0]!.checkId : null,
      });
      const req = shell.pendingRequests.find((r) => r.requestId === action.sourceRef);
      if (req && !req.userOnly && req.kind === "input")
        this.wakeDispatcher.enqueueWake({
          spaceId,
          reason: "Worker needs input. Read Action [" + action.id + "]",
        });
    }
    const last = this.store.threadSettlements(environmentId, threadId);
    for (const event of last) this.processSettlement(spaceId, event, shell.title);
  }

  private processSettlement(spaceId: SpaceId, event: FleetEvent, title: string) {
    if (!event.threadId || !this.store.isCurrentFleetEvent(event)) return;
    const owner = this.store.getThreadAssignment(event.environmentId, event.threadId);
    if (!owner || owner.spaceId !== spaceId) return;
    const review = this.reviewLoop.isReviewChild(event.environmentId, event.threadId);
    const cancelled = event.payload.status === "cancelled";
    this.store.atomic(() => {
      if (!review) this.wakeDispatcher.inbox.capture(spaceId, event, title);
      this.deliveries.reconcile(false, {
        environmentId: owner.environmentId,
        threadId: owner.threadId,
      });
      if (event.payload.captureState !== "missing") {
        if (review || (!cancelled && event.payload.status === "completed"))
          this.workerJobs.enqueue("review", event, spaceId, owner.revision);
        if (!cancelled && !review)
          this.workerJobs.enqueue("verification", event, spaceId, owner.revision);
      }
      this.store.markFleetEventProcessed(event.id);
    });
    this.workerJobs.pump();
  }

  private stopped = false;

  private wireFleetListeners(): void {
    this.mirror.onEvent((event, thread) => {
      this.metrics.fleetEventsObserved += 1;

      // Handle events from Echo's own Master internal threads (Root/Space orchestrators + Widget Builder threads)
      const orchIds = this.orchestratorThreads.listOrchestratorThreadIds();
      if (
        event.environmentId === this.host.masterEnvironmentId &&
        event.threadId !== null &&
        (orchIds.has(event.threadId) ||
          thread.projectId?.startsWith("echo_internal_") ||
          event.threadId.startsWith("thr_clarification_"))
      ) {
        const matchingWidget = this.store.boards
          .listWidgets()
          .find((w) => w.builderThreadId === event.threadId);
        if (event.type === "run_settled") {
          if (!matchingWidget) {
            const matchingSpace = this.store
              .listSpaces()
              .find((p) => p.orchestratorThreadId === event.threadId);
            const isRoot = this.orchestratorThreads.getRootThreadId() === event.threadId;
            if (matchingSpace || isRoot) {
              this.wakeDispatcher.markWakeSettled(
                matchingSpace?.id ?? null,
                event.payload.status === "completed"
                  ? "settled"
                  : event.payload.status === "cancelled"
                    ? "cancelled"
                    : "failed",
                event.runId,
              );
            }
          }
        } else if (event.type === "needs_input" || event.type === "workflow_needs_input") {
          void this.rejectInternalRequest(event);
          return;
        }
        this.store.markFleetEventProcessed(event.id);
        return;
      }

      if (!this.store.isCurrentFleetEvent(event)) {
        this.store.markFleetEventProcessed(event.id);
        return;
      }
      // 1. Deterministic Action creation / external resolution (never waits on LLM)
      const action = this.actionFactory.handleFleetEvent(event);
      if (action && action.status === "open") {
        this.metrics.actionsCreated += 1;
      }

      // 2. Resolve space scope & managed state for review loop, goal loop, and orchestrator wake
      const managedThread = event.threadId
        ? this.store.getManagedThread(event.environmentId, event.threadId)
        : null;
      const spaceId = this.store.resolveThreadSpace(event.environmentId, event.threadId);

      if (event.type === "run_settled" && event.threadId) {
        const status =
          (event.payload.status as "completed" | "failed" | "cancelled") ?? "completed";
        if (spaceId) {
          const isManaged = managedThread?.managed === true && managedThread.spaceId === spaceId;
          const isLinkedToActiveGoal =
            this.store.goals.listOwnedWorkLinks(event.environmentId, event.threadId, true).length >
            0;
          if (isManaged || isLinkedToActiveGoal) {
            this.processSettlement(spaceId, event, thread.title);
            if (status !== "cancelled") this.metrics.wakesEnqueued += 1;
            return;
          }
        }
      } else if (
        (event.type === "needs_input" || event.type === "workflow_needs_input") &&
        spaceId
      ) {
        // Tool approvals are strictly human-only (ActionGate) and unmanaged threads cannot be
        // answered by the orchestrator; ActionFactory already opened the Action.
        const isApproval = event.payload.kind === "approval";
        const isManaged = managedThread?.managed === true && managedThread.spaceId === spaceId;
        if (!isApproval && isManaged && event.payload.userOnly !== true) {
          const reason = `Thread "${thread.title}" needs input`;
          const events = [event];
          // Either both the wake receipt and the event acknowledgement survive,
          // or the mirror retries the event without duplicating a wake.
          const receipt = this.store.atomic(() => {
            const id = this.store.queueWake(spaceId, reason, events);
            this.store.markFleetEventProcessed(event.id);
            return id;
          });
          this.wakeDispatcher.enqueueWake({ spaceId, reason, events, receipt });
          this.metrics.wakesEnqueued += 1;
          return;
        }
      }
      this.store.markFleetEventProcessed(event.id);
    });
  }

  private startAutomationTimers() {
    if (this.disableBackgroundTimers || this.store.automationPause) return;
    this.checkVerifier.start(5 * 60 * 1000);
    this.goalLoop.start(30_000);
    this.widgetRunner.startRefreshScheduler();
  }

  // Only one timer is needed. A newly issued request has the full TTL left,
  // so an already scheduled deadline always comes first.
  private scheduleAssistanceExpiry(deadline: number | null) {
    if (deadline === null || this.disableBackgroundTimers || this.assistanceTimer) return;
    this.assistanceTimer = setTimeout(
      () => {
        this.assistanceTimer = null;
        this.scheduleAssistanceExpiry(this.store.actions.expireAssistance());
      },
      // A host can suspend its timers while real time continues to elapse.
      Math.max(0, Math.min(30_000, deadline - epochMillis())),
    );
    this.assistanceTimer.unref?.();
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.scheduleAssistanceExpiry(this.store.actions.expireAssistance());
    if (!this.disableBackgroundTimers) {
      this.stopWatchingAssistance = this.feed.listen((event) => {
        if (event.type !== "delta" || this.assistanceTimer) return;
        for (const change of event.changes) {
          if (change.kind === "action" && change.value.status === "open")
            this.scheduleAssistanceExpiry(assistanceExpiresAt(change.value));
        }
      });
    }
    await migrateRootWorkspace(this.host, this.store);
    this.enrolment.ensureMasterEnvironment();
    this.widgetRunner.syncRepoToStore();
    await this.orchestratorThreads.ensureOrchestratorWorkspace(null);
    for (const space of this.store.listSpaces()) {
      if (space.status === "active") {
        await this.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
      }
    }
    for (const widget of this.store.boards.listWidgets()) {
      if (widget.kind === "custom" && widget.builderThreadId) {
        await this.orchestratorThreads.ensureWidgetBuilderWorkspace(widget.slug as WidgetSlug, {
          title: widgetDisplayTitle(widget),
          targetBoardLabel: this.describeBoardLabel(widget.pendingBoardId ?? null),
        });
      }
    }
    await this.executor.recoverInFlightEffects();
    this.reviewLoop.expire();
    this.mcpServer.operations.recover();
    this.workerJobs.resume();
    this.deliveries.reconcile(true);
    this.wakeSnoozedActions();

    if (!this.disableBackgroundTimers) {
      void this.enrolment.retryPendingRevocations().catch(() => {});
      this.wakeDispatcher.restorePending();
      this.mcpServer.operations.reconcileOutstanding();
      void this.mirror.pollAll();
      this.mirror.start(2_500);
      this.startAutomationTimers();
      this.maintenanceTimer = setInterval(() => {
        void this.enrolment.retryPendingRevocations().catch(() => {});
        if (this.store.automationPause) {
          this.store.actions.expireAssistance();
          return;
        }
        this.wakeDispatcher.expireDeliveredWakes();
        this.workerJobs.pump();
        this.deliveries.reconcile();
        this.reviewLoop.expire();
        this.mcpServer.operations.reconcileOutstanding();
        this.wakeDispatcher.inbox.recover();
        this.wakeSnoozedActions();
      }, 30_000);
      this.maintenanceTimer.unref?.();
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
    this.stopped = true;
    this.enrolmentReplies.clear();
    this.workerJobs.stop();
    this.mirror.stop();
    this.checkVerifier.stop();
    this.goalLoop.stop();
    this.widgetRunner.stopRefreshScheduler(true);
    this.wakeDispatcher.stop();
    this.orchestratorThreads.close();
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.stopWatchingAssistance?.();
    if (this.assistanceTimer) clearTimeout(this.assistanceTimer);
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.database.close();
  }

  wakeSnoozedActions(nowMs = epochMillis()): number {
    const snoozed = this.store.actions.listActions({ status: "snoozed" }, nowMs);
    let woken = 0;
    for (const action of snoozed) {
      if (action.snoozedUntil && Date.parse(action.snoozedUntil) <= nowMs) {
        this.store.actions.updateAction(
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
   * Central RPC dispatch enforcing T3 scopes + client mutation idempotency.
   */
  async handleRpc(
    user: EchoAuthenticatedUser,
    method: EchoRpcMethod,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    this.metrics.rpcCalls += 1;
    try {
      const requiredScope = ECHO_RPC_REQUIRED_SCOPES[method];
      if (!this.enrolment.deviceAuthorized(user.subject))
        throw new EchoRpcError({
          code: "forbidden",
          reason: "Access for this device has been revoked.",
        });
      if (
        !Object.hasOwn(ECHO_RPC_REQUIRED_SCOPES, method) ||
        method === ECHO_RPC_METHODS.syncSubscribe
      ) {
        throw new EchoRpcError({ code: "not_found", reason: `Unknown Echo RPC method: ${method}` });
      }
      const delegated =
        method === ECHO_RPC_METHODS.fleetAddMachine &&
        !!this.enrolment.delegatedDevice(user.subject);
      const requiredScopes =
        method === ECHO_RPC_METHODS.fleetAddMachine
          ? [
              AuthOrchestrationReadScope,
              AuthOrchestrationOperateScope,
              ...(delegated ? [] : [requiredScope]),
            ]
          : method === ECHO_RPC_METHODS.orchestratorDismissExtractions ||
              method === ECHO_RPC_METHODS.actionsIssueReview ||
              method === ECHO_RPC_METHODS.actionsIssueSubmit ||
              method === ECHO_RPC_METHODS.actionsLaunchCheck ||
              method === ECHO_RPC_METHODS.actionsRecheckLaunch
            ? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope]
            : [requiredScope];
      const missingScope = requiredScopes.find((scope) => !user.scopes.includes(scope));
      if (missingScope) {
        throw new EchoRpcError({
          code: "insufficient_scope",
          reason: `Method "${method}" requires scope "${missingScope}".`,
          requiredScope: missingScope,
        });
      }

      const actor = `user:${user.sessionId}`;
      const mutationId =
        requiredScope !== AuthOrchestrationReadScope &&
        typeof payload.mutationId === "string" &&
        payload.mutationId.length > 0
          ? payload.mutationId
          : null;
      const key = mutationId
        ? this.store.mutations.mutationCacheKey(mutationId, method, actor)
        : null;
      const requestDigest = key ? sha256Hex(canonicalJson(payload)) : null;
      if (mutationId && key) {
        const previous = this.mutationDigests.get(key);
        if (previous && previous !== requestDigest)
          throw new EchoRpcError({
            code: "conflict",
            reason: "Mutation ID reused with a different request.",
          });
        const envelope = this.store.mutations.getCachedMutation<unknown>(mutationId, method, actor);
        if (envelope !== null) {
          // Old Space creation receipts contain the complete normalized input.
          // Validate every field before returning the original Space on upgrade.
          if (
            method === ECHO_RPC_METHODS.spacesCreate &&
            typeof envelope === "object" &&
            !("requestDigest" in envelope)
          ) {
            const saved = envelope as Partial<{
              id: SpaceId;
              name: string;
              color: string;
              description: string;
            }>;
            if (
              saved.id &&
              typeof payload.name === "string" &&
              payload.name === saved.name &&
              typeof payload.color === "string" &&
              payload.color === saved.color &&
              (payload.description === undefined ? "" : payload.description) ===
                saved.description &&
              Object.keys(payload).every((field) =>
                ["name", "description", "color", "mutationId"].includes(field),
              )
            ) {
              const current = this.store.getSpace(saved.id);
              if (current) return current;
            }
          }
          // Other legacy receipts cannot prove which payload was applied. Do not
          // replay the write or present their response as the result of a new request.
          if (typeof envelope !== "object" || !("requestDigest" in envelope))
            throw new EchoRpcError({
              code: "conflict",
              reason: "This operation already completed. Refresh to see the current state.",
            });
          if (envelope.requestDigest !== requestDigest)
            throw new EchoRpcError({
              code: "conflict",
              reason: "Mutation ID reused with a different request.",
            });
          if (method === ECHO_RPC_METHODS.fleetEnrolDevice) {
            const reply = this.enrolmentReplies.get(key);
            if (
              reply &&
              this.store.fleet.getDevice(reply.device.id)?.revokedAt === null &&
              reply.credentials.every(
                ({ expiresAt }) => !expiresAt || Date.parse(expiresAt) > epochMillis(),
              )
            )
              return reply;
            this.enrolmentReplies.delete(key);
            throw new EchoRpcError({
              code: "conflict",
              reason:
                "This enrolment already completed. Its pairing links are no longer available.",
            });
          }
          // Keep the historical receipt immutable. RPCs returning an Action
          // always describe its current state, even after a later transition.
          const cached = "receipt" in envelope ? envelope.receipt : undefined;
          if (ACTION_RECEIPTS.has(method)) {
            const saved = cached as Action & {
              parentThreadId?: string;
              sideChatEnvironmentId?: string;
            };
            const current =
              saved?.id === payload.actionId && saved?.id && this.store.actions.getAction(saved.id);
            if (!current || current.spaceId !== saved.spaceId)
              throw new EchoRpcError({
                code: "conflict",
                reason: "The original decision is no longer available here.",
              });
            if (method !== ECHO_RPC_METHODS.actionsAttachSideChat) return current;
            if (
              !current.sideChatThreadId ||
              current.sideChatThreadId !== saved.sideChatThreadId ||
              !current.spaceId ||
              this.store.getSpace(current.spaceId)?.status !== "active" ||
              this.store.actions.findActionBySideChat(current.sideChatThreadId)?.id !== current.id
            )
              throw new EchoRpcError({
                code: "conflict",
                reason: "This conversation is no longer linked to this decision.",
              });
            return {
              ...current,
              parentThreadId: saved.parentThreadId,
              sideChatEnvironmentId: saved.sideChatEnvironmentId,
            };
          }
          return cached;
        }
      }

      // Join concurrent retries before the first request can populate the durable cache.
      const pending = key ? this.pendingMutations.get(key) : undefined;
      if (pending) return await pending;

      // Two clients can submit different mutation IDs for the same decision while
      // its effect is awaiting the worker. Only one transition may own that action.
      if (
        this.store.automationPause &&
        (method === ECHO_RPC_METHODS.orchestratorSend ||
          method === ECHO_RPC_METHODS.actionsAskFirst ||
          // Goal runs and verifications return typed pause outcomes from goalRpc,
          // including pauses arriving during verification.
          method === ECHO_RPC_METHODS.checksClearHold ||
          (method === ECHO_RPC_METHODS.actionsReopen && payload.sendUndoToThread === true) ||
          (method === ECHO_RPC_METHODS.orchestratorControlWorker &&
            payload.operation === "guidance"))
      )
        throw new EchoRpcError({
          code: "conflict",
          reason: "Automation is paused. Resume it before starting new work.",
        });
      const actionId = ACTION_TRANSITIONS.has(method)
        ? requireRpcString(payload, "actionId")
        : null;
      // A grouped submission can update reviews other than the one the user opened.
      const transitions = new Set(actionId ? [actionId] : []);
      if (method === ECHO_RPC_METHODS.actionsIssueSubmit && Array.isArray(payload.selection)) {
        for (const entry of payload.selection) {
          if (typeof entry?.actionId === "string") transitions.add(entry.actionId);
        }
      }
      if ([...transitions].some((id) => this.pendingActionTransitions.has(id))) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This action is already being updated.",
        });
      }
      for (const id of transitions) this.pendingActionTransitions.add(id);
      try {
        // Decision delivery records its receipt in the outbox transaction.
        const { commit, complete } = this.store.mutation(
          mutationId && method !== ECHO_RPC_METHODS.actionsResolve
            ? (value) =>
                this.store.mutations.saveCachedMutation(mutationId, method, actor, {
                  requestDigest,
                  receipt: value,
                })
            : undefined,
        );
        const request = Promise.resolve(
          this.rpcHandlers[method]({ actor, method, payload, user, commit }),
        );
        if (key) {
          this.pendingMutations.set(key, request);
          this.mutationDigests.set(key, requestDigest!);
        }
        const result = await request;
        complete(result);
        return result;
      } finally {
        if (key) {
          this.pendingMutations.delete(key);
          this.mutationDigests.delete(key);
        }
        for (const id of transitions) this.pendingActionTransitions.delete(id);
      }
    } catch (err) {
      this.metrics.rpcErrors += 1;
      if (
        Object.hasOwn(ECHO_RPC_REQUIRED_SCOPES, method) &&
        (ECHO_RPC_REQUIRED_SCOPES[method] === AuthAccessWriteScope ||
          (isEchoRpcError(err) && err.code === "insufficient_scope"))
      ) {
        this.store.commit(
          `user:${user.sessionId}`,
          "workspace.request_failed",
          "workspace",
          this.host.masterEnvironmentId,
          { method, code: isEchoRpcError(err) ? err.code : "unavailable" },
          () => {},
        );
      }
      if (isEchoRpcError(err)) throw err;
      throw new EchoRpcError({
        code: "internal",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async ensureOrchestratorThreadInternal(actor: string, spaceId: SpaceId | null) {
    if (spaceId) requireActiveSpace(this.store, spaceId);
    const pending = this.threadStarts.get(spaceId);
    if (pending) return pending;
    const started = this.startOrchestratorThread(actor, spaceId);
    this.threadStarts.set(spaceId, started);
    try {
      return await started;
    } finally {
      if (this.threadStarts.get(spaceId) === started) this.threadStarts.delete(spaceId);
    }
  }

  private async startOrchestratorThread(
    actor: string,
    spaceId: SpaceId | null,
  ): ReturnType<EnsureOrchestratorThread> {
    const binding = await this.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const space = spaceId === null ? null : requireActiveSpace(this.store, spaceId);
    const title = orchestratorTitle(space?.name ?? null);
    const existingThreadId = space
      ? space.orchestratorThreadId
      : this.orchestratorThreads.getRootThreadId();
    const profile = space
      ? (this.store.getPolicy(space.id)?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE)
      : this.store.getRootOrchestratorProfile();
    let threadId: ThreadId;

    if (this.host.ensureMasterOrchestratorThread) {
      const ensured = await this.host.ensureMasterOrchestratorThread({
        workspacePath: binding.workspacePath,
        title,
        existingThreadId,
        ...profile,
      });
      threadId = ensured.threadId;
    } else if (this.gateway.ensureMasterOrchestratorThread) {
      const ensured = await this.gateway.ensureMasterOrchestratorThread({
        existingThreadId,
        workspacePath: binding.workspacePath,
        title,
        ...profile,
      });
      threadId = ensured.threadId;
    } else {
      threadId = existingThreadId ?? (newId("thr") as ThreadId);
    }

    if (this.orchestratorThreads.resolveMcpToken(binding.token) !== binding) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "The Space changed while opening its conversation.",
      });
    }
    this.orchestratorThreads.setThreadId(spaceId, threadId, actor);

    return {
      environmentId: this.host.masterEnvironmentId,
      threadId,
      workspacePath: binding.workspacePath,
      title,
      ...profile,
    };
  }

  private describeBoardLabel(boardId: BoardId | null): string | null {
    if (!boardId) return null;
    const board = this.store.boards.getBoard(boardId);
    if (!board) return null;
    if (board.spaceId === null) {
      return `Root · ${board.title}`;
    }
    const space = this.store.getSpace(board.spaceId);
    return `${space?.name ?? board.spaceId} · ${board.title}`;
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
    readonly options?: OrchestratorProfile["options"];
    readonly widget: WidgetRecord;
  }> {
    const validSlug = assertCustomWidgetSlug(slug);
    const widget = this.store.boards.getWidgetBySlug(validSlug);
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

    const displayTitle = widgetDisplayTitle(widget);
    const threadTitle = widgetBuilderTitle(displayTitle);
    const targetBoardLabel = this.describeBoardLabel(widget.pendingBoardId ?? null);
    const binding = await this.orchestratorThreads.ensureWidgetBuilderWorkspace(validSlug, {
      title: displayTitle,
      targetBoardLabel,
    });

    const { widgetModelSelection, orchestratorProfile } = this.store.getRootModels();
    // Automatic records an empty profile. Inherit the actual Root account
    // instead of running provider discovery again on every Studio open.
    const rootThreadId = this.orchestratorThreads.getRootThreadId();
    const selection =
      widgetModelSelection ??
      (!orchestratorProfile.provider && rootThreadId
        ? await this.host.readMasterOrchestratorModelSelection?.(rootThreadId)
        : null);
    const profile = selection ? profileFromSelection(selection) : orchestratorProfile;
    const existingThreadId = widget.builderThreadId ?? null;

    let threadId: ThreadId;
    if (this.host.ensureMasterOrchestratorThread) {
      const ensured = await this.host.ensureMasterOrchestratorThread({
        workspacePath: binding.workspacePath,
        title: threadTitle,
        existingThreadId,
        ...profile,
      });
      threadId = ensured.threadId;
    } else if (this.gateway.ensureMasterOrchestratorThread) {
      const ensured = await this.gateway.ensureMasterOrchestratorThread({
        existingThreadId,
        workspacePath: binding.workspacePath,
        title: threadTitle,
        ...profile,
      });
      threadId = ensured.threadId;
    } else {
      threadId = existingThreadId ?? (newId("thr") as ThreadId);
    }

    let persistedWidget = this.store.boards.getWidget(widget.id);
    if (!persistedWidget || this.orchestratorThreads.resolveMcpToken(binding.token) !== binding) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Widget was deleted while opening its builder.",
      });
    }
    if (persistedWidget.builderThreadId !== threadId) {
      persistedWidget = this.store.boards.saveWidget(actor, {
        ...persistedWidget,
        builderThreadId: threadId,
        updatedAt: nowIso(),
      });
    }

    return {
      environmentId: this.host.masterEnvironmentId,
      threadId,
      workspacePath: binding.workspacePath,
      title: threadTitle,
      ...profile,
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
    readonly requester?: WidgetBuildRequester;
    readonly actor: string;
    readonly prompt: string;
    readonly slug?: WidgetSlug;
    readonly appearance?: WidgetAppearance;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnRootBoard?: boolean;
  }): Promise<{
    readonly widget: WidgetRecord;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }> {
    if (this.store.automationPause)
      throw new EchoRpcError({
        code: "conflict",
        reason: "Resume automation before building a widget.",
      });
    const trimmedPrompt = input.prompt.trim();
    if (!trimmedPrompt) {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: 'Missing or empty required field "prompt".',
      });
    }

    let resolvedTargetBoardId: BoardId | null = null;
    if (input.targetBoardId !== undefined && input.targetBoardId !== null) {
      const board = this.store.boards.getBoard(input.targetBoardId);
      if (!board) {
        throw new EchoRpcError({
          code: "not_found",
          reason: `Board not found: ${input.targetBoardId}`,
        });
      }
      resolvedTargetBoardId = board.id;
    } else if (input.placeOnRootBoard === true) {
      resolvedTargetBoardId = this.store.boards.listBoards(null)[0]?.id ?? null;
    }

    const slug =
      input.slug === undefined
        ? deriveWidgetSlug(trimmedPrompt, this.store.boards.listWidgets())
        : assertCustomWidgetSlug(input.slug);
    const existing = this.store.boards.getWidgetBySlug(slug);
    if (existing && existing.kind !== "custom") {
      throw new EchoRpcError({
        code: "forbidden",
        reason: `Built-in widget "${slug}" cannot be modified.`,
      });
    }
    const delegatedSpace = input.requester?.scope === "space" ? input.requester.spaceId : null;
    if (delegatedSpace)
      assertSpaceWidgetAccess(this.store, delegatedSpace, existing, resolvedTargetBoardId);
    // A previous provider must not retain its lease if a new request changes
    // the scope of this builder. Registration issues a fresh lease.
    if (existing && this.store.boards.getBuilderSpace(existing.id) !== delegatedSpace) {
      this.orchestratorThreads.revokeWorkspace({ widgetSlug: slug });
    }
    const isUpdate = existing && existing.gitCommitSha !== null && existing.status !== "building";
    const alreadyPlacedOnTarget =
      existing &&
      resolvedTargetBoardId !== null &&
      this.store.boards
        .listPlacements(existing.id)
        .some(
          (bw) => bw.boardId === resolvedTargetBoardId && bw.widgetId === existing.id && !bw.hidden,
        );
    const widget = this.store.boards.saveWidget(
      input.actor,
      {
        ...(existing ?? {
          id: newId("wdg") as WidgetId,
          kind: "custom",
          slug,
          origin: "local",
          status: "building",
          manifest: null,
          manifestDigest: "",
          codeDigest: "",
          gitCommitSha: null,
          builderThreadId: null,
        }),
        ...(input.appearance === undefined ? {} : { appearance: input.appearance }),
        pendingBoardId:
          resolvedTargetBoardId !== null && !alreadyPlacedOnTarget
            ? resolvedTargetBoardId
            : (existing?.pendingBoardId ?? null),
        buildPrompt: trimmedPrompt,
        updatedAt: nowIso(),
      },
      delegatedSpace,
    );

    const ensured = await this.ensureWidgetBuilderThreadInternal(
      input.actor,
      widget.slug as WidgetSlug,
    );
    if (
      this.store.boards.getBuilderSpace(ensured.widget.id) !== delegatedSpace ||
      ensured.widget.buildPrompt !== trimmedPrompt
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "The widget build request changed while opening its conversation.",
      });
    }
    if (delegatedSpace)
      assertSpaceWidgetAccess(this.store, delegatedSpace, ensured.widget, resolvedTargetBoardId);
    const targetBoardLabel = this.describeBoardLabel(ensured.widget.pendingBoardId ?? null);
    const requester =
      input.requester?.scope === "space"
        ? "Space orchestrator"
        : input.requester
          ? "Root orchestrator"
          : "User";
    const builderPrompt = [
      isUpdate
        ? `Update custom Echo widget \`${widget.slug}\` based on the request below.`
        : `Build custom Echo widget \`${widget.slug}\` based on the request below.`,
      "",
      `${requester} request: ${trimmedPrompt}`,
      "",
      `Target slug: ${widget.slug}`,
      ...(targetBoardLabel
        ? [`Target board (auto-placed once completed): ${targetBoardLabel}`]
        : []),
      isUpdate
        ? `First inspect the current files with echo_read_widget({ slug: "${widget.slug}" }), then save your update with echo_upsert_widget and verify with echo_check_widget until echo_upsert_widget returns completed: true.`
        : `Save valid @echo/widget-sdk files (widget.json + index.ts, NEVER raw HTML) using echo_upsert_widget({ slug: "${widget.slug}", ... }) and verify with echo_check_widget until echo_upsert_widget returns completed: true.`,
    ].join("\n");

    const release = this.store.automationDispatches.begin();
    try {
      await this.gateway.sendMasterOrchestratorWake({
        orchestratorThreadId: ensured.threadId,
        workspacePath: ensured.workspacePath,
        title: ensured.title,
        provider: ensured.provider,
        model: ensured.model,
        ...(ensured.options ? { options: ensured.options } : {}),
        ...(ensured.effort === undefined ? {} : { effort: ensured.effort }),
        prompt: builderPrompt,
      });
    } catch (err) {
      throw new EchoRpcError({
        code: "unavailable",
        reason: err instanceof Error ? err.message : String(err),
      });
    } finally {
      release();
    }

    const updatedWidget = this.store.boards.getWidget(ensured.widget.id) ?? ensured.widget;
    return {
      widget: updatedWidget,
      environmentId: ensured.environmentId,
      threadId: ensured.threadId,
    };
  }
}
