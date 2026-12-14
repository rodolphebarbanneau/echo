import { applyProposal, assistanceProposalExpired } from "../engine/ActionProposals.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Synchronous workspace and database paths are required during construction.
// oxlint-disable effecttsgo/global-timers -- Engine start and stop own these unref'ed maintenance intervals.
import { epochMillis, nowIso } from "../time.ts";
import * as Path from "node:path";
import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  ProjectIconOverride,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ActionResolution,
  isManualSetupAction,
  BoardLayoutUpdate,
  BoardTemplate,
  CheckDecider,
  DEFAULT_ORCHESTRATOR_PROFILE,
  ECHO_API_VERSION,
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  ECHO_SERVER_VERSION,
  EchoRpcError,
  GoalCloseMode,
  OrchestratorProfile,
  SpacePolicyPatch,
  SpaceStatus,
  VerifierConfig,
  WidgetSize,
  acceptsStepAnswer,
  capabilitiesRequireApproval,
  orchestratorTitle,
  orchestratorUserPrompt,
  widgetBuilderTitle,
  widgetDisplayTitle,
  type Action,
  type ActionId,
  type BoardId,
  type BoardSlug,
  type BoardWidgetId,
  type DeviceId,
  type EchoHello,
  type SpaceId,
  type EchoRpcMethod,
  type EchoSnapshot,
  type EffectPayload,
  type EnvironmentId,
  type GoalCheckId,
  type GoalId,
  type IsoDateTime,
  type LearnedRuleId,
  type FleetEvent,
  type RunId,
  type ProjectId,
  type ThreadId,
  type ThreadLinkId,
  type WidgetAppearance,
  type WidgetId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import { ActionFactory } from "../engine/ActionFactory.ts";
import { Budgets } from "../engine/Budgets.ts";
import { DecisionDelivery } from "../engine/DecisionDelivery.ts";
import { prepareWorkerEffect } from "../engine/workerDispatch.ts";
import { EffectExecutor } from "../engine/EffectExecutor.ts";
import { GoalLoop } from "../engine/GoalLoop.ts";
import { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import { WorkerJobs, eventById } from "../engine/WorkerJobs.ts";
import { analyzeEvidence, analyzeLocalEvidence } from "../engine/WorkerAnalysis.ts";
import { workerInference } from "../engine/WorkerInference.ts";
import { ReviewLoop } from "../engine/ReviewLoop.ts";
import { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { EvidenceResolver } from "../evidence/EvidenceResolver.ts";
import { FleetEnrolment } from "../fleet/FleetEnrolment.ts";
import { FleetMirror } from "../fleet/FleetMirror.ts";
import type { GatewayThreadShell, T3Gateway } from "../fleet/T3Gateway.ts";
import { T3GatewayLive } from "../fleet/T3GatewayLive.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { OrchestrationMcpServer } from "../mcp/OrchestrationMcpServer.ts";
import { migrateRootWorkspace } from "../persistence/rootWorkspaceMigration.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import {
  OrchestrationStore,
  canonicalJson,
  sha256Hex,
  isBuiltinWidgetSlug,
  newId,
} from "../persistence/OrchestrationStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "../proof/CheckVerifier.ts";
import {
  createWidgetJsonBundle,
  createWidgetZipBase64,
  parseWidgetJsonBundle,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
} from "../widgets/WidgetBundle.ts";
import { decodeWidgetAppearance, decodeWidgetManifest } from "../widgets/WidgetFiles.ts";
import { WidgetRepository } from "../widgets/WidgetRepository.ts";
import { WidgetRunner, type WidgetTemplate } from "../widgets/WidgetRunner.ts";
import { SubprocessWidgetSandbox, type WidgetSandbox } from "../widgets/WidgetSandbox.ts";
import { ChangeFeed } from "./ChangeFeed.ts";
import { normalizeSpaceImage } from "./spaceImage.ts";

const isEchoRpcError = Schema.is(EchoRpcError);
const isActionResolution = Schema.is(ActionResolution);
const isBoardTemplate = Schema.is(BoardTemplate);
const isCheckDecider = Schema.is(CheckDecider);
const isVerifierConfig = Schema.is(VerifierConfig);
const decodeGoalCloseMode = Schema.decodeUnknownSync(GoalCloseMode);
const decodeOrchestratorProfile = Schema.decodeUnknownSync(OrchestratorProfile);
const decodeSpacePolicyPatch = Schema.decodeUnknownSync(SpacePolicyPatch);
const decodeAppearance = Schema.decodeUnknownSync(Schema.NullOr(ProjectIconOverride));
const isSpaceStatus = Schema.is(SpaceStatus);
const decodeWidgetSize = Schema.decodeUnknownSync(WidgetSize);
const decodeBoardLayoutUpdate = Schema.decodeUnknownSync(BoardLayoutUpdate);

const ACTION_TRANSITIONS = new Set<EchoRpcMethod>([
  ECHO_RPC_METHODS.actionsResolve,
  ECHO_RPC_METHODS.actionsReopen,
  ECHO_RPC_METHODS.actionsDismiss,
  ECHO_RPC_METHODS.actionsSnooze,
  ECHO_RPC_METHODS.actionsWake,
]);

export interface OrchestrationEngineOptions {
  readonly host: EchoHost;
  readonly gateway?: T3Gateway;
  readonly sandbox?: WidgetSandbox;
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

function requireRpcBoolean(payload: Record<string, unknown>, key: string): boolean {
  const value = payload[key];
  if (typeof value !== "boolean") {
    throw new EchoRpcError({ code: "invalid_input", reason: `Expected a boolean for "${key}".` });
  }
  return value;
}

function workspaceText(payload: Record<string, unknown>, key: string, limit: number): string {
  const value = requireRpcString(payload, key);
  if ([...value].length > limit || /\p{Cc}/u.test(value))
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Enter a ${key} of at most ${limit} characters.`,
    });
  return value;
}

function widgetPosition(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid widget position." });
  }
  return value;
}

function requireScope(payload: Record<string, unknown>): SpaceId | null {
  // Only an explicit null targets Root. A missing or misspelled field must never broaden scope.
  return payload.spaceId === null ? null : (requireRpcString(payload, "spaceId") as SpaceId);
}

function spaceDescription(value: unknown): string {
  if (typeof value !== "string" || value.length > 4_000) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Description must be at most 4,000 characters.",
    });
  }
  return value.trim();
}

function spaceIcon(value: unknown) {
  try {
    return decodeAppearance(value);
  } catch {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space icon." });
  }
}

function widgetAppearance(value: unknown): WidgetAppearance {
  try {
    return decodeWidgetAppearance(value);
  } catch {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid widget appearance." });
  }
}

function parseCheckConfiguration(decider: unknown, verifierConfig: unknown) {
  if (!isCheckDecider(decider) || !isVerifierConfig(verifierConfig)) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Invalid check decider or verifier configuration.",
    });
  }
  if (decider === "echo" && verifierConfig.kind === "none") {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Echo-decided checks require a verifier.",
    });
  }
  return { decider, verifierConfig };
}

function proposedGoalIdForAction(action: Action): GoalId | null {
  // Worker request IDs are opaque and can have the same prefix as internal actions.
  if (
    action.source !== "orchestrator" ||
    action.sourceRef !== action.dedupeKey ||
    !action.dedupeKey.startsWith("goal_proposal:")
  )
    return null;
  return action.dedupeKey.slice("goal_proposal:".length) as GoalId;
}

function formatResolutionForForwarding(
  action: Action,
  resolution: ActionResolution,
): string | null {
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
 * OrchestrationMcpServer, and all authenticated `echo.*` RPC handlers.
 */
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
  private readonly disableBackgroundTimers: boolean;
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
    this.feed = new ChangeFeed();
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
        const goal = this.store.getGoal(check.goalId);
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
          );
          if (
            results.some(
              (result) => result.skippedReason === "error" || result.skippedReason === "busy",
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
      readEchoState: async () => {
        const snap = this.store.getSnapshot();
        return {
          revision: snap.revision,
          spaces: snap.spaces,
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
    });

    this.wireFleetListeners();
  }

  private readonly rejecting = new Set<string>();

  private async applyOrchestratorProfile(
    spaceId: SpaceId | null,
    input: OrchestratorProfile,
  ): Promise<OrchestratorProfile> {
    const profile = {
      provider: input.provider.trim(),
      model: input.model.trim(),
      ...(input.effort?.trim() ? { effort: input.effort.trim() } : {}),
    };
    if (!profile.provider || !profile.model)
      throw new EchoRpcError({ code: "invalid_input", reason: "Choose a provider and model." });
    const threadId = spaceId
      ? this.requireSpace(spaceId).orchestratorThreadId
      : this.orchestratorThreads.getRootThreadId();
    if (threadId) await this.host.setMasterOrchestratorModelSelection?.({ threadId, ...profile });
    else await this.host.validateOrchestratorProfile?.(profile);
    return profile;
  }

  private async rejectInternalRequest(event: FleetEvent) {
    const threadId = event.threadId;
    if (!threadId || this.rejecting.has(event.id)) return;
    this.rejecting.add(event.id);
    try {
      if (event.payload.kind === "approval" && typeof event.payload.requestId === "string") {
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
    const links = this.store.listOwnedWorkLinks(environmentId, threadId);
    for (const action of this.store.listActions()) {
      if (
        action.threadId !== threadId ||
        action.environmentId !== environmentId ||
        (action.status !== "open" && action.status !== "snoozed") ||
        (action.source !== "t3_request" && action.source !== "t3_workflow")
      )
        continue;
      this.store.updateAction("system:registration", {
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
        orchIds.has(event.threadId)
      ) {
        const matchingWidget = this.store
          .getSnapshot()
          .widgets.find((w) => w.builderThreadId === event.threadId);
        if (event.type === "run_settled") {
          if (!matchingWidget) {
            const matchingSpace = this.store
              .listSpaces()
              .find((p) => p.orchestratorThreadId === event.threadId);
            const isRoot = this.orchestratorThreads.getRootThreadId() === event.threadId;
            if (matchingSpace || isRoot) {
              const completedWake = this.wakeDispatcher.markWakeSettled(
                matchingSpace?.id ?? null,
                event.payload.status === "completed" ? "settled" : "failed",
                event.runId,
              );
              if (completedWake && event.payload.status !== "cancelled") {
                this.goalLoop.onOrchestratorIdle(completedWake, event.payload.status === "failed");
              }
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
          if (
            status === "completed" &&
            managedThread?.managed &&
            managedThread.autoFollowUps > 0 &&
            event.payload.progressed === true
          ) {
            this.store.upsertManagedThread("system:fleet_mirror", {
              ...managedThread,
              autoFollowUps: 0,
            });
          }
          const isManaged = managedThread?.managed === true && managedThread.spaceId === spaceId;
          const isLinkedToActiveGoal =
            this.store.listOwnedWorkLinks(event.environmentId, event.threadId, true).length > 0;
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
        // answered by the orchestrator (Invariant I8); ActionFactory already opened the Action.
        const isApproval = event.payload.kind === "approval";
        const isManaged = managedThread?.managed === true && managedThread.spaceId === spaceId;
        if (!isApproval && isManaged && event.payload.userOnly !== true) {
          this.wakeDispatcher.enqueueWake({
            spaceId,
            reason: `Thread "${thread.title}" needs input`,
            events: [event],
          });
          this.metrics.wakesEnqueued += 1;
        }
      }
      this.store.markFleetEventProcessed(event.id);
    });
  }

  async start(): Promise<void> {
    this.stopped = false;
    await migrateRootWorkspace(this.host, this.store);
    this.enrolment.ensureMasterEnvironment();
    this.widgetRunner.syncRepoToStore();
    await this.orchestratorThreads.ensureOrchestratorWorkspace(null);
    for (const space of this.store.listSpaces()) {
      if (space.status === "active") {
        await this.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
      }
    }
    for (const widget of this.store.getSnapshot().widgets) {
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
      void this.mirror.pollAll();
      this.mirror.start(2_500);
      this.checkVerifier.start(5 * 60 * 1000);
      this.goalLoop.start(30_000);
      this.widgetRunner.startRefreshScheduler();
      this.maintenanceTimer = setInterval(() => {
        void this.enrolment.retryPendingRevocations().catch(() => {});
        this.wakeDispatcher.expireDeliveredWakes();
        this.workerJobs.pump();
        this.deliveries.reconcile();
        this.reviewLoop.expire();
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
    this.widgetRunner.stopRefreshScheduler();
    this.wakeDispatcher.stop();
    this.orchestratorThreads.close();
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.database.close();
  }

  wakeSnoozedActions(nowMs = epochMillis()): number {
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
      if (!this.enrolment.deviceAuthorized(user.subject))
        throw new EchoRpcError({
          code: "forbidden",
          reason: "Access for this device has been revoked.",
        });
      if (!requiredScope) {
        throw new EchoRpcError({ code: "not_found", reason: `Unknown Echo RPC method: ${method}` });
      }
      const delegated =
        method === ECHO_RPC_METHODS.fleetAddWorker &&
        !!this.enrolment.delegatedDevice(user.subject);
      const requiredScopes =
        method === ECHO_RPC_METHODS.fleetAddWorker
          ? [
              AuthOrchestrationReadScope,
              AuthOrchestrationOperateScope,
              ...(delegated ? [] : [requiredScope]),
            ]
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
      const key = mutationId ? this.store.mutationCacheKey(mutationId, method, actor) : null;
      const requestDigest = key ? sha256Hex(canonicalJson(payload)) : null;
      if (mutationId && key) {
        const previous = this.mutationDigests.get(key);
        if (previous && previous !== requestDigest)
          throw new EchoRpcError({
            code: "conflict",
            reason: "Mutation ID reused with a different request.",
          });
        const cached = this.store.getCachedMutation<unknown>(mutationId, method, actor);
        if (cached !== null) {
          if (method === ECHO_RPC_METHODS.fleetEnrolDevice) {
            const reply = this.enrolmentReplies.get(key);
            if (
              reply &&
              this.store.getDevice(reply.device.id)?.revokedAt === null &&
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
          if (method === ECHO_RPC_METHODS.actionsResolve) {
            const saved = cached as Action;
            if (
              saved.id !== payload.actionId ||
              canonicalJson(saved.resolution) !==
                canonicalJson({
                  ...(payload.resolution as Record<string, unknown>),
                  ...(typeof payload.saveRuleText === "string" && payload.saveRuleText.trim()
                    ? { savedRule: payload.saveRuleText.trim() }
                    : {}),
                })
            )
              throw new EchoRpcError({
                code: "conflict",
                reason: "This mutation already recorded a different decision.",
              });
          }
          return cached;
        }
      }

      // Join concurrent retries before the first request can populate the durable cache.
      const pending = key ? this.pendingMutations.get(key) : undefined;
      if (pending) return await pending;

      // Two clients can submit different mutation IDs for the same decision while
      // its effect is awaiting the worker. Only one transition may own that action.
      const actionId = ACTION_TRANSITIONS.has(method)
        ? requireRpcString(payload, "actionId")
        : null;
      if (actionId && this.pendingActionTransitions.has(actionId)) {
        throw new EchoRpcError({
          code: "conflict",
          reason: "This action is already being updated.",
        });
      }
      if (actionId) this.pendingActionTransitions.add(actionId);
      try {
        const request = this.dispatchRpc(user, method, payload);
        if (key) {
          this.pendingMutations.set(key, request);
          this.mutationDigests.set(key, requestDigest!);
        }
        const result = await request;
        if (mutationId) this.store.saveCachedMutation(mutationId, method, actor, result);
        return result;
      } finally {
        if (key) {
          this.pendingMutations.delete(key);
          this.mutationDigests.delete(key);
        }
        if (actionId) this.pendingActionTransitions.delete(actionId);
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
    if (spaceId) this.requireActiveSpace(spaceId);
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
  ): Promise<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
  }> {
    const binding = await this.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const space = spaceId === null ? null : this.requireActiveSpace(spaceId);
    const title = orchestratorTitle(space?.name ?? null);
    const existingThreadId = space
      ? space.orchestratorThreadId
      : this.orchestratorThreads.getRootThreadId();
    const { provider, model, effort } = space
      ? (this.store.getPolicy(space.id)?.orchestratorProfile ?? DEFAULT_ORCHESTRATOR_PROFILE)
      : this.store.getRootOrchestratorProfile();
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
      provider,
      model,
      ...(effort === undefined ? {} : { effort }),
    };
  }

  private describeBoardLabel(boardId: BoardId | null): string | null {
    if (!boardId) return null;
    const board = this.store.getBoard(boardId);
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

    const displayTitle = widgetDisplayTitle(widget);
    const threadTitle = widgetBuilderTitle(displayTitle);
    const targetBoardLabel = this.describeBoardLabel(widget.pendingBoardId ?? null);
    const binding = await this.orchestratorThreads.ensureWidgetBuilderWorkspace(validSlug, {
      title: displayTitle,
      targetBoardLabel,
    });

    const rootProfile = this.store.getRootOrchestratorProfile();
    const provider = rootProfile.provider ?? DEFAULT_ORCHESTRATOR_PROFILE.provider;
    const model = rootProfile.model ?? DEFAULT_ORCHESTRATOR_PROFILE.model;
    const effort = rootProfile.effort;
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

    let persistedWidget = this.store.getWidget(widget.id);
    if (!persistedWidget) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Widget was deleted while opening its builder.",
      });
    }
    if (persistedWidget.builderThreadId !== threadId) {
      persistedWidget = this.store.saveWidget(actor, {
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
    readonly appearance?: WidgetAppearance;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnRootBoard?: boolean;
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
    } else if (input.placeOnRootBoard === true) {
      resolvedTargetBoardId = snap.boards.find((board) => board.spaceId === null)?.id ?? null;
    }

    const slug =
      input.slug === undefined
        ? deriveWidgetSlug(trimmedPrompt, snap.widgets)
        : this.assertCustomWidgetSlug(input.slug);
    const existing = this.store.getWidgetBySlug(slug);
    if (existing && existing.kind !== "custom") {
      throw new EchoRpcError({
        code: "forbidden",
        reason: `Built-in widget "${slug}" cannot be modified.`,
      });
    }
    const isUpdate = existing && existing.gitCommitSha !== null && existing.status !== "building";
    const alreadyPlacedOnTarget =
      existing &&
      resolvedTargetBoardId !== null &&
      snap.boardWidgets.some(
        (bw) => bw.boardId === resolvedTargetBoardId && bw.widgetId === existing.id && !bw.hidden,
      );
    const widget = this.store.saveWidget(input.actor, {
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
    });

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

  private remoteWorkerControls(
    user: EchoAuthenticatedUser,
    spaceId: SpaceId,
    shell: GatewayThreadShell | null,
  ): Array<"guidance" | "archive" | "stop"> {
    if (
      !user.scopes.includes(AuthOrchestrationOperateScope) ||
      !this.gateway.controlRemoteWorker ||
      !shell?.latestRunId ||
      shell.environmentId === this.host.masterEnvironmentId ||
      shell.parentThreadId
    )
      return [];
    const { environmentId, threadId } = shell;
    const env = this.store.getEnvironment(environmentId);
    const worker = this.store.getManagedThread(environmentId, threadId);
    if (
      !env ||
      env.status !== "connected" ||
      env.role !== "worker" ||
      !env.scopes.includes(AuthOrchestrationOperateScope) ||
      this.mirror.isArchived(environmentId, threadId) ||
      !worker?.managed ||
      worker.spaceId !== spaceId ||
      this.store.resolveThreadSpace(environmentId, threadId) !== spaceId
    )
      return [];
    const operations: Array<"guidance" | "archive" | "stop"> = [];
    if (
      worker.purpose !== "review" &&
      shell.pendingRequestsComplete &&
      !shell.pendingRequests.length
    )
      operations.push("guidance");
    if (
      shell.activeRunId === shell.latestRunId &&
      (shell.status === "working" || shell.status === "waiting")
    )
      operations.push("stop");
    if (
      shell.status === "completed" &&
      !shell.hasPendingWork &&
      shell.pendingRequestsComplete &&
      !shell.pendingRequests.length &&
      !this.reviewLoop.ownsReview(environmentId, threadId)
    )
      operations.push("archive");
    return operations;
  }

  private async dispatchRpc(
    user: EchoAuthenticatedUser,
    method: EchoRpcMethod,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    const actor = `user:${user.sessionId}`;

    switch (method) {
      case ECHO_RPC_METHODS.hello: {
        const workspace = this.store.getMeta<{ name: string; icon: string | null }>(
          "workspace.display",
        );
        const hello: EchoHello = {
          serverVersion: ECHO_SERVER_VERSION,
          apiVersion: ECHO_API_VERSION,
          capabilities: [
            "actions.inbox",
            "actions.ask_first",
            "goals.core",
            "orchestration.core",
            "boards.core",
            "boards.layout.rows",
            "widgets.custom",
            "fleet.enrol",
            "verifier.command",
            "widget.exec",
          ],
          masterEnvironmentId: this.host.masterEnvironmentId,
          workspaceName: workspace?.name ?? (this.host.masterName?.trim() || "Echo"),
          ...(workspace?.icon ? { workspaceIcon: workspace.icon } : {}),
          permissions: user.scopes,
          canAddMachine:
            user.scopes.includes(AuthOrchestrationReadScope) &&
            user.scopes.includes(AuthOrchestrationOperateScope) &&
            (user.scopes.includes(AuthAccessWriteScope) ||
              !!this.enrolment.delegatedDevice(user.subject)),
          revision: this.database.getRevision(),
        };
        return hello;
      }

      case ECHO_RPC_METHODS.syncSnapshot:
        return this.store.getSnapshot() satisfies EchoSnapshot;

      // ── Actions ─────────────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.actionsResolve: {
        const actionId = requireRpcString(payload, "actionId") as ActionId;
        const resolution = payload.resolution;
        if (!isActionResolution(resolution) || resolution.savedRule !== undefined) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: 'Missing or invalid required field "resolution".',
          });
        }
        const saveRuleText =
          typeof payload.saveRuleText === "string" ? payload.saveRuleText.trim() : "";
        if (saveRuleText && !user.scopes.includes(AuthSettingsWriteScope)) {
          throw new EchoRpcError({
            code: "insufficient_scope",
            requiredScope: AuthSettingsWriteScope,
            reason: "Saving a learned rule requires settings:write.",
          });
        }

        const action = this.requireAction(actionId);
        if (action.source === "orchestrator" && action.effect && !action.spaceId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "The space for this approval was removed.",
          });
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
        if (resolution.optionId !== undefined && !selectedOption) {
          throw new EchoRpcError({ code: "invalid_input", reason: "Unknown action option." });
        }
        if (
          isManualSetupAction(action) &&
          (!selectedOption ||
            saveRuleText ||
            Object.keys(resolution).some((field) => field !== "optionId"))
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason:
              "Complete private setup on the worker. Choose a listed option without including private information.",
          });
        }
        const assisted =
          action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance;
        if (
          (action.proposal || assisted) &&
          (!selectedOption || saveRuleText || resolution.note || resolution.answers)
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose one of the explicit options for this proposal.",
          });
        }
        const nativeRequest = action.source === "t3_request" || action.source === "t3_workflow";
        if (
          nativeRequest &&
          action.steps.some((step) => step.kind === "secret" || step.kind === "native")
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Complete this step in the worker thread.",
          });
        }
        // A note cannot answer a native permission prompt. Closing it without
        // dispatching its decision would leave the worker waiting indefinitely.
        if (
          nativeRequest &&
          action.kind === "approval" &&
          ((selectedOption?.id !== "approve" && selectedOption?.id !== "reject") ||
            selectedOption.effect?.kind !== "answer_request" ||
            selectedOption.effect.decision !== selectedOption.id ||
            resolution.note !== undefined ||
            resolution.answers !== undefined)
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose Approve or Reject to answer this worker request.",
          });
        }
        if (
          action.proposal &&
          selectedOption?.id === "approve" &&
          action.proposal.kind !== "goal" &&
          action.proposal.kind !== "check" &&
          !user.scopes.includes(AuthSettingsWriteScope)
        ) {
          throw new EchoRpcError({
            code: "insufficient_scope",
            requiredScope: AuthSettingsWriteScope,
            reason: "Changing Space rules requires settings access.",
          });
        }
        const failedRun =
          action.source === "engine" &&
          action.kind === "failed" &&
          action.dedupeKey.startsWith("failed:");
        if (failedRun && (selectedOption?.id === "retry" || selectedOption?.id === "investigate")) {
          const worker =
            action.environmentId && action.threadId
              ? this.store.getManagedThread(action.environmentId, action.threadId)
              : null;
          const shell = worker && this.mirror.getThreadShell(worker.environmentId, worker.threadId);
          if (
            !worker?.managed ||
            worker.spaceId !== action.spaceId ||
            !shell ||
            shell.status !== "failed" ||
            shell.latestRunId !== action.sourceRef ||
            this.store.resolveThreadSpace(worker.environmentId, worker.threadId) !== action.spaceId
          ) {
            throw new EchoRpcError({
              code: "conflict",
              reason:
                "The worker changed since this failure. Check its current run before retrying.",
            });
          }
        }
        const answers = resolution.answers;
        if (action.kind === "input" && action.steps.length && (!selectedOption || answers)) {
          // One string per visible question. Never fan a note out to a whole
          // provider form, or let another client bypass a closed list of choices.
          const questions = action.steps.filter((step) => step.kind !== "secret");
          if (
            !answers ||
            Object.keys(answers).length !== questions.length ||
            questions.some(
              (step) =>
                !Object.hasOwn(answers, step.id) || !acceptsStepAnswer(step, answers[step.id]!),
            )
          ) {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Provide a valid answer for each question.",
            });
          }
        }
        if (
          answers &&
          action.steps.some((step) => step.kind === "secret" && Object.hasOwn(answers, step.id))
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Secret steps must be completed directly in the worker thread.",
          });
        }
        // A stored effect describes what was proposed. Only an explicit option
        // can authorize it, including on reviews and reopened automated actions.
        let effectToRun: EffectPayload | null = selectedOption?.effect ?? null;
        const expectedDigest =
          selectedOption?.id === "approve" && action.kind !== "input" ? action.payloadDigest : null;

        // If user answered a t3_request / t3_workflow input with freeform note or multi-question answers
        // (and did not pick an option with its own effect), send their actual input.
        const trimmedNote =
          typeof resolution.note === "string" && resolution.note.trim().length > 0
            ? resolution.note.trim()
            : undefined;
        const hasAnswers =
          resolution.answers !== undefined && Object.keys(resolution.answers).length > 0;
        if (
          !effectToRun &&
          action.kind === "input" &&
          nativeRequest &&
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

        const secretStepsOnly =
          answers && action.steps.length > 0 && action.steps.every((s) => s.kind === "secret");
        if (
          !selectedOption &&
          !trimmedNote &&
          !hasAnswers &&
          !resolution.sideChatNote?.trim() &&
          !secretStepsOnly
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose an option or provide a response.",
          });
        }

        if (assisted && selectedOption?.id === "approve" && assistanceProposalExpired(action))
          throw new EchoRpcError({
            code: "conflict",
            reason: "Assistance expired. Request a fresh supervised session.",
          });
        if (
          effectToRun &&
          "projectId" in effectToRun &&
          action.spaceId &&
          !(
            effectToRun.kind === "launch_thread" &&
            effectToRun.purpose === "helper" &&
            effectToRun.projectId === "echo_helper_" + action.spaceId
          ) &&
          !this.store.hasSpaceProject(
            action.spaceId,
            effectToRun.environmentId,
            effectToRun.projectId,
          )
        )
          throw new EchoRpcError({
            code: "unavailable",
            reason: "The target Project is no longer linked to this Space.",
          });
        if (
          action.dedupeKey.startsWith("report-question:") &&
          !selectedOption &&
          action.spaceId &&
          action.sourceRef
        ) {
          const item = this.wakeDispatcher.inbox
            .read(action.spaceId, action.sourceRef)
            .items.find((i) => i.disposition?.reference === action.id);
          if (
            !item ||
            (item.allowCustom === false &&
              (!hasAnswers || action.steps.length === 0 || trimmedNote)) ||
            action.kind !== "input"
          )
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Choose one of the listed options.",
            });
        }
        // Validate consequential targets before recording consent. Recheck at dispatch.
        if (effectToRun?.kind === "merge_pr") {
          const pr = await this.gateway.readPullRequest(
            effectToRun.environmentId,
            effectToRun.projectId,
            effectToRun.pullRequestNumber,
          );
          if (
            !pr ||
            pr.state !== "open" ||
            pr.number !== effectToRun.pullRequestNumber ||
            !pr.headSha ||
            pr.headSha !== effectToRun.expectedHeadSha ||
            pr.baseBranch !== effectToRun.targetBranch
          )
            throw new EchoRpcError({
              code: "conflict",
              reason: "Refused merge_pr: the approved pull request target could not be verified.",
            });
        }
        const { saved, pending, delivery, resume } = this.store.atomic(() => {
          const current = this.requireAction(actionId);
          if (
            current.status !== action.status ||
            current.payloadDigest !== action.payloadDigest ||
            canonicalJson(current.options) !== canonicalJson(action.options)
          )
            throw new EchoRpcError({
              code: "conflict",
              reason: "The request changed. Refresh before answering.",
            });
          let waitForWorker =
            effectToRun?.kind === "launch_thread" ||
            effectToRun?.kind === "send_message" ||
            effectToRun?.kind === "answer_request";
          if (action.proposal && selectedOption?.id === "approve")
            applyProposal(this.store, actor, action);

          if (action.proposal?.kind === "check" && selectedOption?.id === "decline") {
            const check = this.requireCheck(action.proposal.checkId);
            if (
              check.status !== "proposed" ||
              this.requireGoal(check.goalId).spaceId !== action.spaceId
            ) {
              throw new EchoRpcError({
                code: "conflict",
                reason: "The check is no longer pending.",
              });
            }
            this.store.updateCheck(actor, "user", check.id, { status: "removed" });
          }
          const pauseIdle =
            action.source === "engine" &&
            action.sourceRef &&
            action.dedupeKey === `stalled_goal:${action.sourceRef}` &&
            selectedOption?.id === "pause";
          if (pauseIdle) {
            const goal = this.store.getGoal(action.sourceRef as GoalId);
            if (!goal || goal.spaceId !== action.spaceId || goal.status !== "active") {
              throw new EchoRpcError({ code: "conflict", reason: "The Goal is no longer active." });
            }
            this.store.updateGoal(actor, goal.id, { status: "paused" });
          }

          // Special handling: verifier-ready human check Action
          if (
            action.source === "engine" &&
            action.checkId &&
            action.dedupeKey === `verifier_ready:${action.checkId}` &&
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
          const proposedGoalId = proposedGoalIdForAction(action);
          if (proposedGoalId) {
            const proposedGoal = this.store.getGoal(proposedGoalId);
            if (proposedGoal?.status !== "paused" || proposedGoal.spaceId !== action.spaceId) {
              throw new EchoRpcError({
                code: "conflict",
                reason: "This goal proposal is no longer pending.",
              });
            }
            if (resolution.optionId === "accept_goal") {
              const receipt = this.database.db
                .prepare("SELECT checks_json FROM goal_consent WHERE goal_id=?")
                .get(proposedGoalId);
              const checks = this.store.listChecksForGoal(proposedGoalId);
              // Old proposals only carried a visible list. Match that text exactly or
              // require a new proposal. Never approve a later check by association.
              const legacy = checks.length
                ? "Proposed goal with " +
                  checks.length +
                  " check(s):\n" +
                  checks.map((c) => "- " + c.text).join("\n")
                : 'Proposed goal "' +
                  proposedGoal.title +
                  '" awaits your approval before becoming active.';
              const approved = receipt
                ? new Map<string, string>(JSON.parse(String(receipt.checks_json)))
                : new Map(checks.map((c) => [c.id, sha256Hex(canonicalJson(c))]));
              const selected = checks.filter((c) => approved.has(c.id));
              if (
                (!receipt && legacy !== action.summary) ||
                selected.length !== approved.size ||
                selected.some(
                  (c) =>
                    c.status !== "proposed" || approved.get(c.id) !== sha256Hex(canonicalJson(c)),
                )
              )
                throw new EchoRpcError({
                  code: "conflict",
                  reason: "The proposed checks changed. Request a fresh review.",
                });
              this.store.atomic(() => {
                this.store.updateGoal(actor, proposedGoalId, { status: "active" });
                for (const c of selected)
                  this.store.updateCheck(actor, "user", c.id, { status: "active" });
              });
            } else if (resolution.optionId === "dismiss_goal") {
              this.store.deleteGoal(actor, proposedGoalId);
            }
          }

          // Manual inspection ends the handoff. Accepting a review informs the
          // Orchestrator only. Messaging the worker would start another review.
          const manualInspection =
            action.source === "engine" &&
            action.kind === "failed" &&
            selectedOption?.id === "dismiss";
          const reviewAccepted =
            action.source === "engine" &&
            action.kind === "review" &&
            selectedOption?.id === "approve_review";
          const shouldContinue =
            (action.source === "orchestrator" || action.source === "engine") &&
            !action.steps.some((step) => step.kind === "secret") &&
            !manualInspection &&
            selectedOption?.id !== "dismiss" &&
            !(
              action.effect && ["dismiss", "decline", "reject"].includes(selectedOption?.id ?? "")
            ) &&
            !pauseIdle &&
            !action.dedupeKey.startsWith("budget_daily:");
          if (
            shouldContinue &&
            !reviewAccepted &&
            !(failedRun && selectedOption?.id === "investigate") &&
            !action.effect &&
            !action.proposal &&
            !proposedGoalId &&
            !action.dedupeKey.startsWith("delivery:") &&
            !action.dedupeKey.startsWith("worker-recovery:") &&
            !action.dedupeKey.startsWith("route-recovery:")
          ) {
            const forwardedMessage = formatResolutionForForwarding(action, resolution);
            if (forwardedMessage) {
              if (!waitForWorker && action.environmentId && action.threadId) {
                const managed = this.store.getManagedThread(action.environmentId, action.threadId);
                if (managed && managed.managed) {
                  effectToRun = prepareWorkerEffect(
                    {
                      kind: "send_message",
                      environmentId: action.environmentId,
                      threadId: action.threadId,
                      message: forwardedMessage,
                    },
                    managed.purpose,
                  );
                  waitForWorker = true;
                }
              }
            }
          }

          if (saveRuleText && action.spaceId) {
            this.store.addLearnedRule(actor, action.spaceId, saveRuleText, action.id);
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
          let continuation: { spaceId: SpaceId; reason: string; receipt: string } | null = null;
          const updated = this.store.updateAction(actor, resolved, "action.resolved");
          const delivery = effectToRun
            ? this.deliveries.reserve(actor, updated, effectToRun, expectedDigest)
            : null;
          if (action.dedupeKey.startsWith("route-recovery:") && action.sourceRef) {
            if (selectedOption?.id === "retry")
              this.wakeDispatcher.inbox.resumeRoute(action.sourceRef);
            else if (selectedOption?.id === "dismiss")
              this.wakeDispatcher.inbox.acknowledge(
                action.sourceRef,
                "User elected to stop coordination here.",
              );
            else
              throw new EchoRpcError({
                code: "invalid_input",
                reason: "Choose how to handle the response.",
              });
          } else if (action.dedupeKey.startsWith("worker-recovery:") && shouldContinue) {
            this.wakeDispatcher.inbox.resume(action);
          } else if (
            action.spaceId &&
            shouldContinue &&
            !waitForWorker &&
            !(assisted && resolution.optionId === "manual")
          ) {
            const reason = action.dedupeKey.startsWith("delivery:")
              ? `Check the delivery status for Action [${action.sourceRef}]. Inspect the current worker and receipt without resending the operation. Report the observed outcome or a specific blocker. No new execution is authorized.`
              : `Action [${action.id}] resolved by user. Read echo_read_action for the decision and continue accordingly. Choice: ${selectedOption?.id ?? "written answer"}.`;
            continuation = {
              spaceId: action.spaceId,
              reason,
              receipt: this.store.queueWake(action.spaceId, reason, []),
            };
          }
          if (assisted && resolution.optionId === "manual" && action.spaceId) {
            this.store.upsertAction(actor, {
              spaceId: action.spaceId,
              checkId: action.checkId,
              environmentId: null,
              threadId: null,
              source: "engine",
              sourceRef: action.id,
              dedupeKey: `handoff:${action.id}`,
              kind: "input",
              rank: 20,
              ask: "Is the manual step complete?",
              summary: action.summary.split("\n\nMachine:")[0] ?? action.ask,
              options: [
                { id: "ready", label: "Done, continue" },
                { id: "blocked", label: "I need help" },
              ],
              steps: [],
              recommendation: null,
              evidence: [],
              effect: null,
              status: "open",
              snoozedUntil: null,
              resolvedBy: null,
              resolution: null,
              undo: null,
              resolvedAt: null,
            });
          }
          const receipt = delivery ? { ...updated, deliveryId: delivery } : updated;
          if (typeof payload.mutationId === "string" && payload.mutationId)
            this.store.saveCachedMutation(payload.mutationId, method, actor, receipt);
          return {
            saved: receipt,
            delivery,
            pending: continuation,
            resume:
              (action.dedupeKey.startsWith("worker-recovery:") ||
                action.dedupeKey.startsWith("route-recovery:")) &&
              shouldContinue,
          };
        });
        if (delivery) void this.deliveries.dispatch(delivery);
        if (resume) this.wakeDispatcher.inbox.recover();
        if (pending) {
          this.wakeDispatcher.enqueueWake(pending);
          this.metrics.wakesEnqueued++;
        }
        return saved;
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
        if (action.status !== "snoozed" && action.status !== "open") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Action "${action.id}" is ${action.status} and cannot be woken.`,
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
        if (action.status !== "resolved" && action.status !== "dismissed") {
          throw new EchoRpcError({
            code: "conflict",
            reason: `Cannot reopen an action that is ${action.status}.`,
          });
        }
        if (action.source === "orchestrator" && action.effect && !action.spaceId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "The space for this approval was removed.",
          });
        }
        if (
          action.proposal ||
          (action.effect?.kind === "launch_thread" && action.effect.supervisedAssistance)
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Request a fresh proposal to review the current scope.",
          });
        }
        const sent = this.database.db
          .prepare(
            "SELECT state FROM action_delivery WHERE action_id=? ORDER BY rowid DESC LIMIT 1",
          )
          .get(action.id);
        if (sent && sent.state !== "retired")
          throw new EchoRpcError({
            code: "conflict",
            reason:
              "An answer has been saved for delivery. Check its outcome before requesting a new decision.",
          });
        const goalId = proposedGoalIdForAction(action);
        if (
          goalId &&
          (action.resolution?.optionId === "accept_goal" ||
            this.store.getGoal(goalId)?.status !== "paused")
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "This goal proposal is no longer pending.",
          });
        }
        if (action.source === "engine" && action.sourceRef?.startsWith("verifier:")) {
          const check = action.checkId && this.store.getCheck(action.checkId);
          if (
            !check ||
            check.status !== "active" ||
            check.decider !== "human" ||
            check.met ||
            check.heldOpen ||
            !check.lastVerifiedAt
          ) {
            throw new EchoRpcError({
              code: "conflict",
              reason: "This verifier confirmation is no longer pending.",
            });
          }
        }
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
            ...this.requireAction(action.id),
            status: "open",
            snoozedUntil: null,
            resolvedBy: null,
            resolvedAt: null,
            undo: action.undo ? { ...action.undo, undoneAt: nowIso() } : null,
          },
          "action.reopened",
        );
      }

      case ECHO_RPC_METHODS.actionsAttachSideChat:
      case ECHO_RPC_METHODS.actionsAskFirst: {
        const action = this.requireAction(requireRpcString(payload, "actionId") as ActionId);
        if (isManualSetupAction(action) || action.steps.some((step) => step.kind === "secret")) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Handle private setup directly on the worker.",
          });
        }
        if (!this.host.clarify) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "This Master cannot open a read-only clarification.",
          });
        }
        const question =
          method === ECHO_RPC_METHODS.actionsAskFirst
            ? requireRpcString(payload, "question")
            : undefined;
        const parent = await this.ensureOrchestratorThreadInternal(actor, action.spaceId);
        const context = [
          action.ask,
          action.summary,
          action.recommendation?.rationale,
          ...action.options.map((option) =>
            [option.label, option.hint].filter(Boolean).join(" · "),
          ),
          `Action ID for echo_read_action: ${action.id}`,
        ]
          .filter(Boolean)
          .join("\n");
        const { threadId: replyThreadId, answer } = await this.host.clarify({
          parentThreadId: parent.threadId,
          actionId: action.id,
          context,
          ...(question === undefined ? {} : { question }),
        });
        if (question === undefined) {
          if (
            payload.sideChatThreadId !== undefined &&
            payload.sideChatThreadId !== replyThreadId
          ) {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "This conversation does not belong to this Action.",
            });
          }
          const updated = this.store.updateAction(
            actor,
            { ...this.requireAction(action.id), sideChatThreadId: replyThreadId },
            "action.side_chat_linked",
          );
          return {
            ...updated,
            parentThreadId: parent.threadId,
            sideChatEnvironmentId: parent.environmentId,
          };
        }
        const exchange = {
          id: newId("ask"),
          question,
          answer,
          createdAt: nowIso(),
        };
        // The user can resolve, dismiss or ask another question while the worker replies.
        const latest = this.requireAction(action.id);
        const sideChatThreadId =
          latest.sideChatThreadId !== action.sideChatThreadId
            ? (latest.sideChatThreadId ?? null)
            : (replyThreadId ?? latest.sideChatThreadId ?? null);
        const updatedAction: Action = {
          ...latest,
          sideChatThreadId,
          askHistory: [...(latest.askHistory ?? []), exchange],
        };
        this.store.updateAction(actor, updatedAction, "action.asked");
        return {
          exchangeId: exchange.id,
          answer,
          sideChatThreadId,
        };
      }

      // ── Goals, Checks & Links ───────────────────────────────────────────────
      case ECHO_RPC_METHODS.goalsCreate: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        this.requireSpace(spaceId);
        const title = requireRpcString(payload, "title");
        const goal = this.store.createGoal({
          actor,
          spaceId,
          title,
          dueAt: (payload.dueAt as IsoDateTime | null | undefined) ?? null,
          closeMode:
            payload.closeMode === undefined
              ? "all_checks"
              : this.parseGoalCloseMode(payload.closeMode),
          loopEnabled:
            payload.loopEnabled === undefined ? true : requireRpcBoolean(payload, "loopEnabled"),
          loopSchedule: (payload.loopSchedule as string | null | undefined) ?? null,
        });
        if (goal.loopEnabled)
          this.wakeDispatcher.enqueueWake({
            spaceId,
            reason: `New Goal [${goal.id}]. Inspect its checks, propose missing checks and start the next safe step.`,
          });
        return goal;
      }

      case ECHO_RPC_METHODS.goalsUpdate: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        this.requireGoal(goalId);
        const status = payload.status;
        if (status !== undefined && status !== "active" && status !== "paused") {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: 'Goal status must be "active" or "paused".',
          });
        }
        const goal = this.store.updateGoal(actor, goalId, {
          ...(payload.title === undefined ? {} : { title: requireRpcString(payload, "title") }),
          ...(payload.dueAt === undefined ? {} : { dueAt: payload.dueAt as IsoDateTime | null }),
          ...(payload.closeMode === undefined
            ? {}
            : { closeMode: this.parseGoalCloseMode(payload.closeMode) }),
          ...(payload.loopEnabled === undefined
            ? {}
            : { loopEnabled: requireRpcBoolean(payload, "loopEnabled") }),
          ...(payload.loopSchedule === undefined
            ? {}
            : { loopSchedule: payload.loopSchedule as string | null }),
          ...(status === undefined ? {} : { status }),
        });
        if (goal.loopEnabled && goal.status === "active") {
          this.goalLoop.evaluateSpaceGoals(goal.spaceId, `goal_updated:${goal.id}`);
        }
        return goal;
      }

      case ECHO_RPC_METHODS.goalsAchieve: {
        const goalId = requireRpcString(payload, "goalId") as GoalId;
        if (this.requireGoal(goalId).closeMode === "standing") {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Standing goals cannot be marked achieved.",
          });
        }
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
        const created = this.store.createCheck({
          actor,
          goalId,
          text,
          status: "active",
          ...parseCheckConfiguration(
            payload.decider === undefined ? "human" : payload.decider,
            payload.verifierConfig === undefined ? { kind: "none" } : payload.verifierConfig,
          ),
          expectedProof: (payload.expectedProof as string | null | undefined) ?? null,
        });
        this.goalLoop.evaluateSpaceGoals(
          this.requireGoal(goalId).spaceId,
          `check_created:${created.id}`,
        );
        return created;
      }

      case ECHO_RPC_METHODS.checksAcceptProposal: {
        const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
        this.requireCheck(checkId);
        const accepted = this.store.updateCheck(actor, "user", checkId, { status: "active" });
        this.goalLoop.evaluateSpaceGoals(
          this.requireGoal(accepted.goalId).spaceId,
          `check_accepted:${checkId}`,
        );
        return accepted;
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
        const check = this.requireCheck(checkId);
        return this.store.updateCheck(actor, "user", checkId, {
          ...(payload.text === undefined ? {} : { text: requireRpcString(payload, "text") }),
          ...parseCheckConfiguration(
            payload.decider === undefined ? check.decider : payload.decider,
            payload.verifierConfig === undefined ? check.verifierConfig : payload.verifierConfig,
          ),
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
        if (
          !isVerifierConfig(payload.verifierConfig) ||
          computeCommandApprovalDigest(payload.verifierConfig) !== digest
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "The command has changed. Review the current configuration before approving.",
          });
        }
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
        const existing = this.store.getThreadLink(
          requireRpcString(payload, "linkId") as ThreadLinkId,
        );
        if (!existing)
          throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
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
        const existing = this.store.getThreadLink(
          requireRpcString(payload, "linkId") as ThreadLinkId,
        );
        if (!existing)
          throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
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
        return {
          removed: this.store.removeThreadLink(
            actor,
            requireRpcString(payload, "linkId") as ThreadLinkId,
          ),
        };

      // ── Spaces, Policy, Rules & Orchestrator ──────────────────────────────
      case ECHO_RPC_METHODS.spacesCreate: {
        const name = requireRpcString(payload, "name");
        const color = requireRpcString(payload, "color");
        const description =
          payload.description === undefined ? "" : spaceDescription(payload.description);
        // Creation does not require the provider or an internal native Project to be available.
        return this.store.createSpace({ actor, name, color, description });
      }

      case ECHO_RPC_METHODS.spacesUpdate: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const previous = this.requireSpace(spaceId);
        if (payload.status !== undefined && !isSpaceStatus(payload.status)) {
          throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space status." });
        }
        if (
          payload.position !== undefined &&
          (typeof payload.position !== "number" ||
            !Number.isSafeInteger(payload.position) ||
            payload.position < 0)
        ) {
          throw new EchoRpcError({ code: "invalid_input", reason: "Invalid Space position." });
        }
        if (payload.swapWith !== undefined) {
          const other = this.requireSpace(requireRpcString(payload, "swapWith") as SpaceId);
          if (
            previous.status !== "active" ||
            other.status !== "active" ||
            previous.pinned !== other.pinned ||
            previous.id === other.id ||
            Object.keys(payload).some(
              (key) => key !== "spaceId" && key !== "swapWith" && key !== "mutationId",
            )
          ) {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Choose two active Spaces in the same pin group.",
            });
          }
          return this.store.swapSpacePositions(actor, previous, other);
        }
        const updated = this.store.updateSpace(actor, spaceId, {
          ...(payload.name === undefined ? {} : { name: requireRpcString(payload, "name") }),
          ...(payload.color === undefined ? {} : { color: requireRpcString(payload, "color") }),
          ...(payload.description === undefined
            ? {}
            : { description: spaceDescription(payload.description) }),
          ...(payload.pinned === undefined ? {} : { pinned: requireRpcBoolean(payload, "pinned") }),
          ...(payload.position === undefined ? {} : { position: payload.position }),
          ...(payload.icon === undefined ? {} : { icon: spaceIcon(payload.icon) }),
          ...(payload.status === undefined ? {} : { status: payload.status }),
        });
        if (updated.status === "archived") {
          this.wakeDispatcher.forgetSpace(spaceId);
          this.orchestratorThreads.revokeWorkspace({ spaceId });
          this.threadStarts.delete(spaceId);
        } else if (previous.name !== updated.name) {
          await this.orchestratorThreads.syncSpaceTitle(updated);
        }
        return updated;
      }

      case ECHO_RPC_METHODS.spacesSetImage: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        this.requireSpace(spaceId);
        const { digest, png } = normalizeSpaceImage(requireRpcString(payload, "pngBase64"));
        return this.store.updateSpace(actor, spaceId, { icon: { kind: "image", digest } }, png);
      }

      case ECHO_RPC_METHODS.spacesGetImage: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const digest = requireRpcString(payload, "digest");
        if (!/^[a-f0-9]{64}$/.test(digest)) {
          throw new EchoRpcError({ code: "invalid_input", reason: "Invalid image digest." });
        }
        const pngBase64 = this.store.getSpaceImage(spaceId, digest);
        return pngBase64 ? { pngBase64 } : null;
      }

      case ECHO_RPC_METHODS.spacesDelete: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const removed = this.store.deleteSpace(actor, spaceId);
        if (removed) {
          this.threadStarts.delete(spaceId);
          this.wakeDispatcher.forgetSpace(spaceId);
          this.orchestratorThreads.revokeWorkspace({ spaceId });
        }
        return { removed };
      }

      case ECHO_RPC_METHODS.spacesAddMember: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const projectId = requireRpcString(payload, "projectId") as ProjectId;
        if (
          projectId.startsWith("echo_internal_") ||
          projectId.startsWith("echo_helper_") ||
          (environmentId === this.host.masterEnvironmentId &&
            (await this.host.isInternalProject?.(projectId)))
        ) {
          throw new EchoRpcError({
            code: "forbidden",
            reason: "Internal workspaces cannot be linked.",
          });
        }
        this.requireActiveSpace(spaceId);
        if (!this.store.getEnvironment(environmentId)) {
          throw new EchoRpcError({
            code: "not_found",
            reason: `Environment not found: ${environmentId}`,
          });
        }
        return this.store.addSpaceProject(actor, spaceId, environmentId, projectId);
      }

      case ECHO_RPC_METHODS.spacesRemoveMember:
        return {
          removed: this.store.removeSpaceProject(
            actor,
            requireRpcString(payload, "spaceId") as SpaceId,
            requireRpcString(payload, "environmentId") as EnvironmentId,
            requireRpcString(payload, "projectId") as ProjectId,
          ),
        };

      case ECHO_RPC_METHODS.spacesAssignThread: {
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const threadId = requireRpcString(payload, "threadId") as ThreadId;
        const projectId =
          payload.projectId === null ? null : (requireRpcString(payload, "projectId") as ProjectId);
        const spaceId = requireScope(payload);
        const { mode, expectedRevision } = payload;
        if (
          (mode !== "move" && mode !== "bind") ||
          (mode === "move" &&
            (typeof expectedRevision !== "number" ||
              !Number.isSafeInteger(expectedRevision) ||
              expectedRevision < 0))
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Specify a draft bind or a move with the current assignment revision.",
          });
        }
        const { thread, busy, latestRunId } = await this.requireNativeWorker(
          environmentId,
          threadId,
        );
        if (thread.projectId !== projectId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "This conversation’s Project changed. Refresh and retry.",
          });
        }
        const current = this.store.getThreadAssignment(environmentId, threadId);
        if (current?.source === mode && current.spaceId === spaceId) return current;
        this.requireEligibleDestination(spaceId, environmentId, projectId);
        if (
          current?.spaceId !== spaceId &&
          ((busy && this.store.getManagedThread(environmentId, threadId)?.managed) ||
            this.reviewLoop.isReviewing(environmentId, threadId))
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason:
              "Wait for managed work or its pending requests to finish before moving this conversation.",
          });
        }
        return this.store.assignThread(actor, {
          environmentId,
          threadId,
          spaceId,
          mode,
          boundaryRunId: latestRunId,
          ...(typeof expectedRevision === "number" ? { expectedRevision } : {}),
        });
      }

      case ECHO_RPC_METHODS.spacesSetThreadManaged: {
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const threadId = requireRpcString(payload, "threadId") as ThreadId;
        const spaceId = requireScope(payload);
        const managed = requireRpcBoolean(payload, "managed");
        let adoptionRunId: GatewayThreadShell["latestRunId"] | undefined;
        if (managed) {
          const { thread, latestRunId } = await this.requireNativeWorker(environmentId, threadId);
          this.requireEligibleDestination(spaceId, environmentId, thread.projectId);
          this.store.discoverThreads(environmentId, [thread]);
          adoptionRunId = latestRunId;
        }
        const assignment = this.store.getThreadAssignment(environmentId, threadId);
        if (!assignment || assignment.spaceId !== spaceId) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Move this conversation to the selected Space first.",
          });
        }
        const existing = this.store.getManagedThread(environmentId, threadId);
        return this.store.upsertManagedThread(
          actor,
          {
            environmentId,
            threadId,
            spaceId,
            launchedByEcho: existing?.spaceId === spaceId && existing.launchedByEcho,
            managed,
            purpose: existing?.purpose ?? "work",
            autoFollowUps: existing?.autoFollowUps ?? 0,
            reviewRound: existing?.reviewRound ?? 0,
          },
          existing?.managed ? undefined : adoptionRunId,
        );
      }

      case ECHO_RPC_METHODS.policyUpdate: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        this.requireSpace(spaceId);
        let patch: SpacePolicyPatch;
        try {
          patch = decodeSpacePolicyPatch(payload.patch);
        } catch (err) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Invalid policy patch: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        if (patch.orchestratorProfile) {
          patch = {
            ...patch,
            orchestratorProfile: await this.applyOrchestratorProfile(
              spaceId,
              patch.orchestratorProfile,
            ),
          };
        }
        return this.store.updatePolicy(actor, spaceId, patch);
      }

      case ECHO_RPC_METHODS.rulesCreate: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const text = requireRpcString(payload, "text");
        this.requireSpace(spaceId);
        return this.store.addLearnedRule(actor, spaceId, text, null);
      }

      case ECHO_RPC_METHODS.rulesToggle: {
        const ruleId = requireRpcString(payload, "ruleId") as LearnedRuleId;
        if (!this.store.getLearnedRule(ruleId)) {
          throw new EchoRpcError({ code: "not_found", reason: `Rule not found: ${ruleId}` });
        }
        return this.store.toggleLearnedRule(actor, ruleId, requireRpcBoolean(payload, "enabled"));
      }

      case ECHO_RPC_METHODS.rulesDelete:
        return {
          removed: this.store.deleteLearnedRule(
            actor,
            requireRpcString(payload, "ruleId") as LearnedRuleId,
          ),
        };

      case ECHO_RPC_METHODS.workerControl: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const threadId = requireRpcString(payload, "threadId") as ThreadId;
        const runId = requireRpcString(payload, "runId");
        const operation = requireRpcString(payload, "operation");
        const mutationId = requireRpcString(payload, "mutationId");
        if (operation !== "guidance" && operation !== "stop" && operation !== "archive") {
          throw new EchoRpcError({ code: "invalid_input", reason: "Unknown worker operation." });
        }
        const message = operation === "guidance" ? requireRpcString(payload, "message") : undefined;
        if (message && message.length > 16_000) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Keep guidance under 16,000 characters.",
          });
        }
        this.requireActiveSpace(spaceId);
        const stale = () =>
          new EchoRpcError({
            code: "conflict",
            reason: "Worker changed or is no longer available. Refresh and retry.",
          });
        const prior = this.mirror.getThreadShell(environmentId, threadId);
        const revision = this.store.getThreadAssignment(environmentId, threadId)?.revision;
        if (
          !this.gateway.controlRemoteWorker ||
          prior?.latestRunId !== runId ||
          !this.remoteWorkerControls(user, spaceId, prior).includes(operation)
        )
          throw stale();
        // Check the exact native execution again after the network round trip.
        // An old UI tab must never stop its successor or act across a transfer.
        const current = await this.gateway.pollShellDelta(environmentId, 0, undefined, threadId);
        const shell = current.threads.find(
          (t) => t.environmentId === environmentId && t.threadId === threadId,
        );
        this.requireActiveSpace(spaceId);
        if (
          !shell ||
          shell.latestRunId !== runId ||
          shell.projectId !== prior.projectId ||
          this.store.getThreadAssignment(environmentId, threadId)?.revision !== revision ||
          !this.remoteWorkerControls(user, spaceId, shell).includes(operation)
        )
          throw stale();
        const commandId =
          "cmd_echo_worker_" +
          sha256Hex(
            JSON.stringify([actor, mutationId, spaceId, environmentId, threadId, runId, operation]),
          );
        await this.gateway.controlRemoteWorker(shell, operation, commandId, message);
        // A rejected or stale command is not evidence that a worker was stopped.
        if (
          operation === "stop" &&
          this.store.getThreadAssignment(environmentId, threadId)?.revision === revision
        )
          this.store.recordWorkerStop(environmentId, threadId, runId as RunId, actor);
        void this.mirror.pollEnvironment(environmentId);
        return { accepted: true };
      }

      case ECHO_RPC_METHODS.orchestratorWork: {
        const spaceId = requireScope(payload);
        if (spaceId) this.requireActiveSpace(spaceId);
        const snapshot = this.store.getSnapshot();
        const policy = spaceId && this.store.getPolicy(spaceId);
        const active = new Set(
          snapshot.spaces
            .filter((s) => s.status === "active" && (!spaceId || s.id === spaceId))
            .map((s) => s.id),
        );
        const inbox = this.wakeDispatcher.inbox;
        const results = inbox.activity(
          spaceId,
          typeof payload.resultId === "string" ? payload.resultId : undefined,
        );
        const workers = snapshot.managedThreads.flatMap((t) => {
          if (
            !t.managed ||
            !t.spaceId ||
            !active.has(t.spaceId) ||
            this.store.resolveThreadSpace(t.environmentId, t.threadId) !== t.spaceId
          )
            return [];
          if (this.mirror.isArchived(t.environmentId, t.threadId)) return [];
          const shell = this.mirror.getThreadShell(t.environmentId, t.threadId);
          const latest = results.find(
            (r) => r.environmentId === t.environmentId && r.threadId === t.threadId,
          );
          return [
            {
              environmentId: t.environmentId,
              threadId: t.threadId,
              spaceId: t.spaceId,
              remoteControls: this.remoteWorkerControls(user, t.spaceId, shell),
              managed: t.managed,
              launchedByEcho: t.launchedByEcho,
              title: shell?.title || latest?.title || "Worker",
              projectId: shell?.projectId ?? null,
              assignmentRevision: this.store.getThreadAssignment(t.environmentId, t.threadId)
                ?.revision,
              ...this.store.workerCapture.diagnostics(
                t.environmentId,
                t.threadId,
                t.spaceId,
                shell?.projectId,
              ),
              status:
                this.store.getEnvironment(t.environmentId)?.status === "connected"
                  ? (shell?.status ?? "offline")
                  : "offline",
              latestRunId: shell?.latestRunId ?? latest?.runId ?? null,
              startedAt: shell?.startedAt ?? null,
              updatedAt: shell?.updatedAt ?? latest?.completedAt ?? "",
              runningSubagentCount: shell?.runningSubagentCount ?? 0,
              hasPendingWork: !!shell?.hasPendingWork,
              settled: !!shell?.settled,
            },
          ];
        });
        const pendingOperations = Number(
          this.database.db
            .prepare(
              "SELECT COUNT(*) AS n FROM worker_operation WHERE finished_at IS NULL AND (? IS NULL OR space_id=?)",
            )
            .get(spaceId, spaceId)?.n,
        );
        return {
          workers,
          results,
          budget: spaceId && policy ? this.budgets.getRemainingBudgets(spaceId, policy) : null,
          pendingOperations,
          pendingReports: inbox.pendingCount(spaceId),
          pendingReviews: workers.filter((w) =>
            this.reviewLoop.ownsReview(w.environmentId, w.threadId),
          ).length,
        };
      }

      case ECHO_RPC_METHODS.orchestratorHistory: {
        const spaceId = requireScope(payload);
        const currentThreadId =
          spaceId === null
            ? this.orchestratorThreads.getRootThreadId()
            : this.requireActiveSpace(spaceId).orchestratorThreadId;
        const cursor = payload.cursor === undefined ? null : requireRpcString(payload, "cursor");
        const workspacePath = this.orchestratorThreads.orchestratorWorkspacePath(spaceId);
        if (!this.host.listMasterOrchestratorHistory) {
          throw new EchoRpcError({
            code: "unavailable",
            reason: "History is unavailable on this Master.",
          });
        }
        try {
          return await this.host.listMasterOrchestratorHistory({
            workspacePath,
            currentThreadId,
            cursor,
          });
        } catch {
          throw new EchoRpcError({
            code: "unavailable",
            reason: "Could not load Orchestrator history.",
          });
        }
      }

      case ECHO_RPC_METHODS.orchestratorEnsureThread: {
        const spaceId = requireScope(payload);
        const ensured = await this.ensureOrchestratorThreadInternal(actor, spaceId);
        return {
          environmentId: ensured.environmentId,
          threadId: ensured.threadId,
        };
      }

      case ECHO_RPC_METHODS.orchestratorSend: {
        const spaceId = requireScope(payload);
        const message = requireRpcString(payload, "message");
        const contextNote =
          typeof payload.contextNote === "string" && payload.contextNote.trim().length > 0
            ? payload.contextNote.trim()
            : null;

        const ensured = await this.ensureOrchestratorThreadInternal(actor, spaceId);
        const prompt = orchestratorUserPrompt(message, contextNote);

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
          this.orchestratorThreads.recordWakeDelivered(spaceId, sent.threadId);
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
        const spaceId = requireScope(payload);
        let decoded: OrchestratorProfile;
        try {
          decoded = decodeOrchestratorProfile(payload.profile);
        } catch (err) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Invalid orchestrator profile: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        const profile = await this.applyOrchestratorProfile(spaceId, decoded);
        if (spaceId) this.store.updatePolicy(actor, spaceId, { orchestratorProfile: profile });
        else this.store.setRootOrchestratorProfile(actor, profile);
        return profile;
      }

      // ── Boards & Widgets ────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.boardsInitialize: {
        const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
        if (!isBoardTemplate(payload.template)) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Choose the default board or a blank canvas.",
          });
        }
        this.requireActiveSpace(spaceId);
        return this.store.initializeBoard(actor, spaceId, payload.template);
      }

      case ECHO_RPC_METHODS.boardsCreate: {
        const spaceId = requireScope(payload);
        if (spaceId !== null) {
          this.requireSpace(spaceId);
        }
        return this.store.createBoard(
          actor,
          spaceId,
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

      case ECHO_RPC_METHODS.boardsReorder: {
        const spaceId = requireScope(payload);
        if (spaceId) this.requireSpace(spaceId);
        if (
          !Array.isArray(payload.boardIds) ||
          payload.boardIds.some((id) => typeof id !== "string" || !id.trim())
        ) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Expected a list of board IDs.",
          });
        }
        return this.store.reorderBoards(actor, spaceId, payload.boardIds as BoardId[]);
      }

      case ECHO_RPC_METHODS.boardsDelete: {
        const boardId = requireRpcString(payload, "boardId") as BoardId;
        const board = this.store.getBoard(boardId);
        if (board && (board.slug === "board" || board.id === "board_root_default")) {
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
          payload.position === undefined ? undefined : widgetPosition(payload.position),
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
          ...(payload.position === undefined ? {} : { position: widgetPosition(payload.position) }),
          ...(payload.hidden === undefined ? {} : { hidden: requireRpcBoolean(payload, "hidden") }),
          ...(payload.config === undefined
            ? {}
            : { config: payload.config as Record<string, unknown> }),
        });
      }

      case ECHO_RPC_METHODS.boardsSetLayout: {
        let update: BoardLayoutUpdate;
        try {
          update = decodeBoardLayoutUpdate(payload);
        } catch {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Invalid board layout. Check the widget IDs, sizes and grid coordinates.",
          });
        }
        return this.store.setBoardLayout(actor, update);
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
          ...(payload.appearance === undefined
            ? {}
            : { appearance: widgetAppearance(payload.appearance) }),
          targetBoardId,
        });
      }

      case ECHO_RPC_METHODS.widgetsSetAppearance: {
        const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
        const widget = this.store.getWidget(widgetId);
        if (!widget) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
        }
        this.assertCustomWidgetSlug(widget.slug);
        const appearance =
          payload.appearance === null ? null : widgetAppearance(payload.appearance);
        const saved = this.store.saveWidget(actor, { ...widget, appearance, updatedAt: nowIso() });
        if (widgetDisplayTitle(saved) !== widgetDisplayTitle(widget)) {
          await this.orchestratorThreads.syncWidgetBuilderTitle(saved);
        }
        return saved;
      }

      case ECHO_RPC_METHODS.widgetsEnsureBuilderThread: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        return this.ensureWidgetBuilderThread(actor, slug);
      }

      case ECHO_RPC_METHODS.widgetsCreate: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const defaultSize =
          payload.defaultSize === undefined ? undefined : this.parseWidgetSize(payload.defaultSize);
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
        if (
          payload.baseCommitSha !== undefined &&
          this.store.getWidgetBySlug(slug)?.gitCommitSha !==
            requireRpcString(payload, "baseCommitSha")
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason:
              "This widget changed since you opened it. Refresh and review the current files before saving.",
          });
        }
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
        const saved = this.widgetRunner.saveWidgetFiles({
          actor,
          slug,
          files: filesMap,
          commitMessage: requireRpcString(payload, "commitMessage"),
        });
        await this.orchestratorThreads.syncWidgetBuilderTitle(saved);
        return saved;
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
        const restored = this.widgetRunner.restoreWidgetCommit(
          actor,
          slug,
          requireRpcString(payload, "commitSha"),
        );
        await this.orchestratorThreads.syncWidgetBuilderTitle(restored);
        return restored;
      }

      case ECHO_RPC_METHODS.widgetsDelete: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const removed = this.widgetRunner.deleteWidget(actor, slug);
        if (removed) this.orchestratorThreads.revokeWorkspace({ widgetSlug: slug });
        return { removed };
      }

      case ECHO_RPC_METHODS.widgetsApproveCapabilities:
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
            reason: `Built-in widget "${widget.slug}" does not accept capability approval.`,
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
        // widget.json and the source files have independent digests. Both must
        // still describe the version that was visible when the user approved.
        if (
          requireRpcString(payload, "codeDigest") !== widget.codeDigest ||
          requireRpcString(payload, "manifestDigest") !== widget.manifestDigest
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason:
              "The widget changed. Review the current code and capabilities before approving.",
          });
        }
        const request = { actor, widgetId, sessionId: user.sessionId };
        if (method === ECHO_RPC_METHODS.widgetsApproveExec) {
          await this.widgetRunner.approveExec(request);
        } else {
          await this.widgetRunner.approveCapabilities(request);
        }
        const approval = this.store.getActiveWidgetApproval(widgetId);
        if (!approval)
          throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
        return approval;
      }

      case ECHO_RPC_METHODS.widgetsExport: {
        const slug = this.assertCustomWidgetSlug(requireRpcString(payload, "slug"));
        const files = this.widgetRepo.readFiles(slug);
        if (Object.keys(files).length === 0) {
          throw new EchoRpcError({
            code: "not_found",
            reason: `Widget files not found for "${slug}".`,
          });
        }
        // Customize the exported copy only. The repository and granted digests stay untouched.
        const appearance = this.store.getWidgetBySlug(slug)?.appearance;
        if (appearance) {
          try {
            const raw = JSON.parse(files["widget.json"] ?? "") as Record<string, unknown>;
            decodeWidgetManifest(raw);
            files["widget.json"] = JSON.stringify({ ...raw, ...appearance }, null, 2) + "\n";
          } catch {
            throw new EchoRpcError({
              code: "invalid_input",
              reason: "Invalid widget.json for export.",
            });
          }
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
        const imported = this.widgetRunner.saveWidgetFiles({
          actor,
          slug: targetSlug,
          files,
          commitMessage: `Import widget "${targetSlug}"`,
          origin: "imported",
        });
        await this.orchestratorThreads.syncWidgetBuilderTitle(imported);
        return imported;
      }

      // ── Fleet ───────────────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.workspaceUpdate: {
        const workspace = {
          name: workspaceText(payload, "name", 120),
          icon: payload.icon === null ? null : workspaceText(payload, "icon", 32),
        };
        return this.store.setMeta(actor, "workspace.display", workspace, {
          kind: "workspace",
          value: workspace,
        });
      }

      case ECHO_RPC_METHODS.fleetAddWorker: {
        const delegated = user.scopes.includes(AuthAccessWriteScope)
          ? undefined
          : this.enrolment.delegatedDevice(user.subject);
        if (!user.scopes.includes(AuthAccessWriteScope) && !delegated)
          throw new EchoRpcError({
            code: "forbidden",
            reason: "You need permission to add a machine.",
          });
        const pairingUrl = requireRpcString(payload, "pairingUrl");
        const expectedId =
          payload.expectedEnvironmentId === undefined
            ? undefined
            : (requireRpcString(payload, "expectedEnvironmentId") as EnvironmentId);
        if (!URL.canParse(pairingUrl))
          throw new EchoRpcError({ code: "invalid_input", reason: "Enter a valid pairing link." });
        const hostname = normalizeHostname(new URL(pairingUrl).hostname);
        const localTarget =
          isLocalLoopbackHost(hostname) ||
          hostname.endsWith(".localhost") ||
          hostname === "0.0.0.0" ||
          hostname === "::" ||
          /^::ffff:(?:7f[\da-f]{2}:|0:0$)/u.test(hostname);
        if (localTarget && (delegated || !user.directLoopback || !expectedId))
          throw new EchoRpcError({
            code: "forbidden",
            reason:
              "A local machine requires a local workspace administrator and verified machine identity.",
          });
        const worker = await this.enrolment.addWorker(
          actor,
          pairingUrl,
          payload.name === undefined ? undefined : workspaceText(payload, "name", 120),
          expectedId,
          delegated,
        );
        this.mirror.forgetEnvironment(worker.environmentId);
        return worker;
      }

      case ECHO_RPC_METHODS.fleetRemoveWorker: {
        const environmentId = requireRpcString(payload, "environmentId") as EnvironmentId;
        const removed = await this.enrolment.removeWorker(
          actor,
          environmentId,
          payload.expectedSessionSecretRef === undefined
            ? undefined
            : requireRpcString(payload, "expectedSessionSecretRef"),
        );
        const pending = this.store.getEnvironment(environmentId)?.status === "revocation_pending";
        if (removed || pending) this.mirror.forgetEnvironment(environmentId);
        return { removed, pending };
      }

      case ECHO_RPC_METHODS.fleetEnrolDevice: {
        const selected = payload.environmentIds ?? [];
        if (
          !Array.isArray(selected) ||
          selected.some(
            (id) =>
              typeof id !== "string" ||
              !id.trim() ||
              this.store.getEnvironment(id as EnvironmentId)?.role !== "worker",
          )
        )
          throw new EchoRpcError({ code: "invalid_input", reason: "Select registered machines." });
        const reply = await this.enrolment.enrolDevice({
          actor,
          label: workspaceText(payload, "label", 80),
          environmentIds: selected,
          allowExecution:
            payload.allowExecution !== undefined && requireRpcBoolean(payload, "allowExecution"),
          callerScopes: user.scopes,
          ...(user.requestOrigin ? { publicBaseUrl: user.requestOrigin } : {}),
        });
        // Pairing URLs are credentials. Keep a bounded replay window in memory only.
        if (typeof payload.mutationId === "string" && payload.mutationId) {
          const key = this.store.mutationCacheKey(payload.mutationId, method, actor);
          this.enrolmentReplies.set(key, reply);
          if (this.enrolmentReplies.size > 64) {
            const oldest = this.enrolmentReplies.keys().next().value;
            if (oldest) this.enrolmentReplies.delete(oldest);
          }
        }
        return reply;
      }

      case ECHO_RPC_METHODS.fleetRevokeDevice: {
        const res = await this.enrolment.revokeDevice(
          actor,
          requireRpcString(payload, "deviceId") as DeviceId,
          { excludeSessionId: user.sessionId },
        );
        for (const [key, reply] of this.enrolmentReplies) {
          if (reply.device.id === res.device.id) this.enrolmentReplies.delete(key);
        }
        return { revoked: res.device.revokedAt !== null, failedWorkerIds: res.failedWorkerIds };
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

  private requireEligibleDestination(
    spaceId: SpaceId | null,
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
  ): void {
    if (spaceId === null) return;
    this.requireActiveSpace(spaceId);
    if (!projectId || !this.store.hasSpaceProject(spaceId, environmentId, projectId)) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Link the conversation’s Project to this Space first, or choose Outside Spaces.",
      });
    }
  }

  private async requireNativeWorker(environmentId: EnvironmentId, threadId: ThreadId) {
    const unavailable = () =>
      new EchoRpcError({
        code: "unavailable",
        reason:
          "The conversation could not be verified on its machine. Reconnect or wait for it to sync and retry.",
      });
    const environment = this.store.getEnvironment(environmentId);
    if (
      !environment ||
      environment.status === "removed" ||
      environment.status === "revocation_pending" ||
      environment.status === "auth_failed"
    )
      throw unavailable();
    const snapshot = await this.gateway
      .pollShellDelta(environmentId, 0, undefined, threadId)
      .catch(() => null);
    if (snapshot?.environmentId !== environmentId) throw unavailable();
    const matches = (item: { environmentId: EnvironmentId; threadId: ThreadId }) =>
      item.environmentId === environmentId && item.threadId === threadId;
    const candidates = snapshot.threads.filter(matches);
    const archived = snapshot.archivedThreads?.filter(matches) ?? [];
    if (candidates.length + archived.length !== 1) throw unavailable();
    const active = candidates[0];
    const thread = active ?? archived[0];
    if (!thread || thread.projectId === undefined) throw unavailable();
    if (
      thread.projectId?.startsWith("echo_internal_") ||
      thread.projectId?.startsWith("echo_helper_") ||
      (environmentId === this.host.masterEnvironmentId &&
        (this.orchestratorThreads.listOrchestratorThreadIds().has(threadId) ||
          (thread.projectId && (await this.host.isInternalProject?.(thread.projectId)))))
    ) {
      throw new EchoRpcError({
        code: "forbidden",
        reason: "Internal conversations cannot be assigned or managed.",
      });
    }
    const current = this.store.getEnvironment(environmentId);
    if (
      !current ||
      current.status === "removed" ||
      current.status === "revocation_pending" ||
      current.status === "auth_failed" ||
      current.endpointUrl !== environment.endpointUrl ||
      current.sessionSecretRef !== environment.sessionSecretRef
    ) {
      throw unavailable();
    }
    return {
      thread,
      latestRunId: active?.latestRunId ?? null,
      busy: Boolean(
        active &&
        (active.status === "working" ||
          active.status === "waiting" ||
          active.hasPendingWork ||
          active.pendingRequests.length),
      ),
    };
  }

  private requireActiveSpace(spaceId: SpaceId) {
    const space = this.requireSpace(spaceId);
    if (space.status !== "active") {
      throw new EchoRpcError({ code: "conflict", reason: "Restore this Space before using it." });
    }
    return space;
  }

  private requireSpace(spaceId: SpaceId) {
    const space = this.store.getSpace(spaceId);
    if (!space) {
      throw new EchoRpcError({ code: "not_found", reason: `Space not found: ${spaceId}` });
    }
    return space;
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
