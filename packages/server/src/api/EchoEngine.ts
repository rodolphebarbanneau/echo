import * as Path from "node:path";
import * as Schema from "effect/Schema";
import {
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  EchoRpcError,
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
  type ProjectPolicyPatch,
  type ThreadId,
  type ThreadLinkId,
  type VerifierConfig,
  type WidgetId,
  type WidgetSize,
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
import { EchoStore, nowIso } from "../persistence/EchoStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "../proof/CheckVerifier.ts";
import {
  createWidgetZipBase64,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
} from "../widgets/WidgetBundle.ts";
import { WidgetRepository } from "../widgets/WidgetRepository.ts";
import { WidgetRunner } from "../widgets/WidgetRunner.ts";
import { SubprocessWidgetSandbox, type WidgetSandbox } from "../widgets/WidgetSandbox.ts";
import { ChangeFeed } from "./ChangeFeed.ts";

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
    const sandbox = options.sandbox ?? new SubprocessWidgetSandbox();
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
      actionFactory: this.actionFactory,
      executor: this.executor,
      evidence: this.evidence,
      threads: this.orchestratorThreads,
      dispatcher: this.wakeDispatcher,
      widgets: this.widgetRunner,
    });

    this.wireFleetListeners();
  }

  private wireFleetListeners(): void {
    this.mirror.onEvent((event, thread) => {
      this.metrics.fleetEventsObserved += 1;

      // Ignore events from Echo's own Master orchestrator threads except marking wakes settled!
      const orchIds = this.orchestratorThreads.listOrchestratorThreadIds();
      if (
        event.environmentId === this.host.masterEnvironmentId &&
        event.threadId !== null &&
        orchIds.has(event.threadId)
      ) {
        if (event.type === "run_settled") {
          const matchingProject = this.store
            .listProjects()
            .find((p) => p.orchestratorThreadId === event.threadId);
          this.wakeDispatcher.markWakeSettled(
            matchingProject?.id ?? null,
            event.payload.status === "failed" ? "failed" : "settled",
          );
        }
        return;
      }

      // 1. Deterministic Action creation / external resolution (never waits on LLM)
      const action = this.actionFactory.handleFleetEvent(event);
      if (action && action.status === "open") {
        this.metrics.actionsCreated += 1;
      }

      // 2. Resolve project scope for review loop, goal loop, and orchestrator wake
      const projectId =
        (thread.projectId !== null
          ? this.store.findEchoProjectForMember(event.environmentId, thread.projectId)
          : null) ??
        (event.threadId
          ? (this.store.getManagedThread(event.environmentId, event.threadId)?.echoProjectId ?? null)
          : null);

      if (event.type === "run_settled" && event.threadId) {
        const status = (event.payload.status as "completed" | "failed" | "cancelled") ?? "completed";
        void this.reviewLoop.onThreadSettled({
          environmentId: event.environmentId,
          threadId: event.threadId,
          projectId: thread.projectId,
          status,
        });
        if (projectId) {
          this.goalLoop.evaluateProjectGoals(projectId, `thread_settled:${event.threadId}`);
          this.wakeDispatcher.enqueueWake({
            echoProjectId: projectId,
            reason: `Thread "${thread.title}" settled (${status})`,
            events: [event],
          });
          this.metrics.wakesEnqueued += 1;
        }
      } else if (
        (event.type === "needs_input" || event.type === "workflow_needs_input") &&
        projectId
      ) {
        this.wakeDispatcher.enqueueWake({
          echoProjectId: projectId,
          reason: `Thread "${thread.title}" needs input`,
          events: [event],
        });
        this.metrics.wakesEnqueued += 1;
      }
    });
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
    await this.executor.recoverInFlightEffects();
    this.wakeSnoozedActions();

    if (!this.disableBackgroundTimers) {
      this.mirror.start(2_500);
      this.checkVerifier.start(5 * 60 * 1000);
      this.goalLoop.start(5 * 60 * 1000);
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

      const mutationId =
        typeof payload.mutationId === "string" && payload.mutationId.length > 0
          ? payload.mutationId
          : null;
      if (mutationId) {
        const cached = this.store.getCachedMutation<unknown>(mutationId);
        if (cached !== null) {
          return cached;
        }
      }

      const result = await this.dispatchRpc(user, method, payload);
      if (mutationId) {
        this.store.saveCachedMutation(mutationId, method, result);
      }
      return result;
    } catch (err) {
      this.metrics.rpcErrors += 1;
      if (Schema.is(EchoRpcError)(err)) throw err;
      throw new EchoRpcError({
        code: "invalid_input",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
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
        const actionId = payload.actionId as ActionId;
        const resolution = payload.resolution as ActionResolution;
        const saveRuleText =
          typeof payload.saveRuleText === "string" ? payload.saveRuleText.trim() : "";

        const action = this.store.getAction(actionId);
        if (!action) {
          throw new EchoRpcError({ code: "not_found", reason: `Action not found: ${actionId}` });
        }

        // Determine effect to execute (either option-specific effect, action's primary effect, or freeform reply)
        const selectedOption = resolution.optionId
          ? action.options.find((o) => o.id === resolution.optionId)
          : undefined;
        let effectToRun: EffectPayload | null = selectedOption?.effect ?? null;
        let expectedDigest: string | null = null;

        if (!effectToRun && action.effect && (!resolution.optionId || resolution.optionId === "approve")) {
          effectToRun = action.effect;
          expectedDigest = action.payloadDigest;
        }

        // If user answered a t3_request / t3_workflow input with freeform note or wizard step answers
        if (
          !effectToRun &&
          (action.source === "t3_request" || action.source === "t3_workflow") &&
          action.environmentId &&
          action.threadId &&
          action.sourceRef &&
          (resolution.note || resolution.answers)
        ) {
          effectToRun = {
            kind: "answer_request",
            environmentId: action.environmentId,
            threadId: action.threadId,
            requestId: action.sourceRef,
            source: action.source,
            ...(resolution.note ? { text: resolution.note } : {}),
            ...(resolution.answers ? { answers: resolution.answers } : {}),
          };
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

        if (effectToRun) {
          await this.executor.executeUserApprovedEffect({
            actor,
            action,
            payload: effectToRun,
            expectedDigest,
          });
        }

        if (saveRuleText && action.echoProjectId) {
          this.store.addLearnedRule(actor, action.echoProjectId, saveRuleText, action.id);
        }

        const resolved: Action = {
          ...action,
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
        const action = this.requireAction(payload.actionId as ActionId);
        return this.store.updateAction(
          actor,
          {
            ...action,
            status: "snoozed",
            snoozedUntil: payload.snoozedUntil as IsoDateTime,
          },
          "action.snoozed",
        );
      }

      case ECHO_RPC_METHODS.actionsWake: {
        const action = this.requireAction(payload.actionId as ActionId);
        return this.store.updateAction(
          actor,
          { ...action, status: "open", snoozedUntil: null },
          "action.woken",
        );
      }

      case ECHO_RPC_METHODS.actionsDismiss: {
        const action = this.requireAction(payload.actionId as ActionId);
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
        const action = this.requireAction(payload.actionId as ActionId);
        if (
          payload.sendUndoToThread === true &&
          action.environmentId &&
          action.threadId &&
          action.undo?.instruction
        ) {
          await this.gateway.executeEffect(
            {
              kind: "send_message",
              environmentId: action.environmentId,
              threadId: action.threadId,
              message: `Undo previous automated decision: ${action.undo.instruction}`,
            },
            `echo:undo:${action.id}:${Date.now()}`,
          );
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
        const action = this.requireAction(payload.actionId as ActionId);
        const question = String(payload.question);
        if (action.environmentId && action.threadId) {
          return this.gateway.askSideChat({
            environmentId: action.environmentId,
            threadId: action.threadId,
            question,
          });
        }
        return {
          answer: `Action context: ${action.ask}\n\n${action.summary}`,
          sideChatThreadId: null,
        };
      }

      // ── Goals, Checks & Links ───────────────────────────────────────────────
      case ECHO_RPC_METHODS.goalsCreate:
        return this.store.createGoal({
          actor,
          echoProjectId: payload.echoProjectId as EchoProjectId,
          title: String(payload.title),
          dueAt: (payload.dueAt as IsoDateTime | null | undefined) ?? null,
          closeMode: (payload.closeMode as "all_checks" | "manual" | "standing" | undefined) ?? "all_checks",
          loopEnabled: Boolean(payload.loopEnabled),
          loopSchedule: (payload.loopSchedule as string | null | undefined) ?? null,
        });

      case ECHO_RPC_METHODS.goalsUpdate: {
        const goal = this.store.updateGoal(actor, payload.goalId as GoalId, {
          ...(payload.title === undefined ? {} : { title: String(payload.title) }),
          ...(payload.dueAt === undefined ? {} : { dueAt: payload.dueAt as IsoDateTime | null }),
          ...(payload.closeMode === undefined ? {} : { closeMode: payload.closeMode as any }),
          ...(payload.loopEnabled === undefined ? {} : { loopEnabled: Boolean(payload.loopEnabled) }),
          ...(payload.loopSchedule === undefined ? {} : { loopSchedule: payload.loopSchedule as string | null }),
          ...(payload.status === undefined ? {} : { status: payload.status as "active" | "paused" }),
        });
        if (goal.loopEnabled && goal.status === "active") {
          this.goalLoop.evaluateProjectGoals(goal.echoProjectId, `goal_updated:${goal.id}`);
        }
        return goal;
      }

      case ECHO_RPC_METHODS.goalsAchieve:
        return this.store.updateGoal(actor, payload.goalId as GoalId, {
          status: "achieved",
          achievedAt: nowIso(),
        });

      case ECHO_RPC_METHODS.goalsReopen:
        return this.store.updateGoal(actor, payload.goalId as GoalId, {
          status: "active",
          achievedAt: null,
        });

      case ECHO_RPC_METHODS.checksCreate:
        return this.store.createCheck({
          actor,
          goalId: payload.goalId as GoalId,
          text: String(payload.text),
          status: "active",
          decider: payload.decider as "echo" | "human",
          verifierConfig: payload.verifierConfig as VerifierConfig,
          expectedProof: (payload.expectedProof as string | null | undefined) ?? null,
        });

      case ECHO_RPC_METHODS.checksAcceptProposal:
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          status: "active",
        });

      case ECHO_RPC_METHODS.checksDismissProposal:
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          status: "removed",
        });

      case ECHO_RPC_METHODS.checksMarkMet:
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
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

      case ECHO_RPC_METHODS.checksMarkUnmet:
        // Invariant I3: "Not met after all" sets met=false AND heldOpen=true!
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          met: false,
          heldOpen: true,
          proofKind: null,
          proofText: null,
          proofBy: null,
          proofAt: null,
        });

      case ECHO_RPC_METHODS.checksClearHold: {
        const cleared = this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          heldOpen: false,
        });
        await this.checkVerifier.verifyCheck(cleared.id);
        return this.store.getCheck(cleared.id) ?? cleared;
      }

      case ECHO_RPC_METHODS.checksUpdate:
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          ...(payload.text === undefined ? {} : { text: String(payload.text) }),
          ...(payload.decider === undefined ? {} : { decider: payload.decider as "echo" | "human" }),
          ...(payload.verifierConfig === undefined
            ? {}
            : { verifierConfig: payload.verifierConfig as VerifierConfig }),
          ...(payload.expectedProof === undefined
            ? {}
            : { expectedProof: payload.expectedProof as string | null }),
        });

      case ECHO_RPC_METHODS.checksRemove:
        return this.store.updateCheck(actor, "user", payload.checkId as GoalCheckId, {
          status: "removed",
        });

      case ECHO_RPC_METHODS.checksApproveCommand: {
        const checkId = payload.checkId as GoalCheckId;
        const check = this.store.getCheck(checkId);
        if (!check || check.verifierConfig.kind !== "command") {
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
        const checkId = payload.checkId as GoalCheckId;
        await this.checkVerifier.verifyCheck(checkId);
        const updated = this.store.getCheck(checkId);
        if (!updated) throw new EchoRpcError({ code: "not_found", reason: `Check not found: ${checkId}` });
        return updated;
      }

      case ECHO_RPC_METHODS.linksCreate: {
        const link = this.store.upsertThreadLink({
          actor,
          checkId: payload.checkId as GoalCheckId,
          environmentId: payload.environmentId as EnvironmentId,
          threadId: payload.threadId as ThreadId,
          role: payload.role as "works_for" | "proof",
          status: "linked",
          createdBy: "user",
        });
        if (!link) throw new EchoRpcError({ code: "conflict", reason: "Failed to link thread." });
        return link;
      }

      case ECHO_RPC_METHODS.linksAcceptSuggestion: {
        const existing = this.store.getThreadLink(payload.linkId as ThreadLinkId);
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
        const existing = this.store.getThreadLink(payload.linkId as ThreadLinkId);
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
        return { removed: this.store.removeThreadLink(actor, payload.linkId as ThreadLinkId) };

      // ── Projects & Policy ───────────────────────────────────────────────────
      case ECHO_RPC_METHODS.projectsCreate: {
        const project = this.store.createProject({
          actor,
          name: String(payload.name),
          color: String(payload.color),
        });
        await this.orchestratorThreads.ensureOrchestratorWorkspace(project.id);
        return project;
      }

      case ECHO_RPC_METHODS.projectsUpdate:
        return this.store.updateProject(actor, payload.echoProjectId as EchoProjectId, {
          ...(payload.name === undefined ? {} : { name: String(payload.name) }),
          ...(payload.color === undefined ? {} : { color: String(payload.color) }),
          ...(payload.status === undefined ? {} : { status: payload.status as "active" | "archived" }),
        });

      case ECHO_RPC_METHODS.projectsAddMember:
        return this.store.addProjectMember(
          actor,
          payload.echoProjectId as EchoProjectId,
          payload.environmentId as EnvironmentId,
          payload.t3ProjectId as ProjectId,
        );

      case ECHO_RPC_METHODS.projectsRemoveMember:
        return {
          removed: this.store.removeProjectMember(
            actor,
            payload.echoProjectId as EchoProjectId,
            payload.environmentId as EnvironmentId,
            payload.t3ProjectId as ProjectId,
          ),
        };

      case ECHO_RPC_METHODS.projectsSetThreadManaged: {
        const envId = payload.environmentId as EnvironmentId;
        const threadId = payload.threadId as ThreadId;
        const existing = this.store.getManagedThread(envId, threadId);
        return this.store.upsertManagedThread(actor, {
          environmentId: envId,
          threadId,
          echoProjectId: (payload.echoProjectId as EchoProjectId | null) ?? existing?.echoProjectId ?? null,
          launchedByEcho: existing?.launchedByEcho ?? false,
          managed: Boolean(payload.managed),
          purpose: existing?.purpose ?? "work",
          autoFollowUps: existing?.autoFollowUps ?? 0,
          reviewRound: existing?.reviewRound ?? 0,
        });
      }

      case ECHO_RPC_METHODS.policyUpdate:
        return this.store.updatePolicy(
          actor,
          payload.echoProjectId as EchoProjectId,
          payload.patch as ProjectPolicyPatch,
        );

      case ECHO_RPC_METHODS.rulesToggle:
        return this.store.toggleLearnedRule(
          actor,
          payload.ruleId as LearnedRuleId,
          Boolean(payload.enabled),
        );

      case ECHO_RPC_METHODS.rulesDelete:
        return { removed: this.store.deleteLearnedRule(actor, payload.ruleId as LearnedRuleId) };

      // ── Boards & Widgets ────────────────────────────────────────────────────
      case ECHO_RPC_METHODS.boardsCreate:
        return this.store.createBoard(
          actor,
          (payload.echoProjectId as EchoProjectId | null) ?? null,
          payload.slug as BoardSlug,
          String(payload.title),
        );

      case ECHO_RPC_METHODS.boardsRename:
        return this.store.renameBoard(actor, payload.boardId as BoardId, String(payload.title));

      case ECHO_RPC_METHODS.boardsDelete:
        return { removed: this.store.deleteBoard(actor, payload.boardId as BoardId) };

      case ECHO_RPC_METHODS.boardsPlaceWidget:
        return this.store.placeBoardWidget(
          actor,
          payload.boardId as BoardId,
          payload.widgetId as WidgetId,
          payload.size as WidgetSize,
          payload.position === undefined ? undefined : Number(payload.position),
        );

      case ECHO_RPC_METHODS.boardsUpdateWidget:
        return this.store.updateBoardWidget(actor, payload.boardWidgetId as BoardWidgetId, {
          ...(payload.size === undefined ? {} : { size: payload.size as WidgetSize }),
          ...(payload.position === undefined ? {} : { position: Number(payload.position) }),
          ...(payload.hidden === undefined ? {} : { hidden: Boolean(payload.hidden) }),
          ...(payload.config === undefined ? {} : { config: payload.config as Record<string, unknown> }),
        });

      case ECHO_RPC_METHODS.boardsRemoveWidget:
        return { removed: this.store.removeBoardWidget(actor, payload.boardWidgetId as BoardWidgetId) };

      case ECHO_RPC_METHODS.widgetsListHistory:
        return this.widgetRepo.listHistory(payload.slug as WidgetSlug);

      case ECHO_RPC_METHODS.widgetsReadFiles:
        return this.widgetRepo.readFiles(payload.slug as WidgetSlug);

      case ECHO_RPC_METHODS.widgetsSaveFiles:
        return this.widgetRunner.saveWidgetFiles({
          actor,
          slug: payload.slug as WidgetSlug,
          files: payload.files as Record<string, string>,
          commitMessage: String(payload.commitMessage),
        });

      case ECHO_RPC_METHODS.widgetsCheck:
        return this.widgetRunner.checkWidget(payload.slug as WidgetSlug);

      case ECHO_RPC_METHODS.widgetsRefresh:
        return this.widgetRunner.refreshWidget({
          actor,
          widgetId: payload.widgetId as WidgetId,
          size: payload.size as WidgetSize,
          ...(payload.config === undefined ? {} : { config: payload.config as Record<string, unknown> }),
        });

      case ECHO_RPC_METHODS.widgetsRestore:
        return this.widgetRunner.restoreWidgetCommit(
          actor,
          payload.slug as WidgetSlug,
          String(payload.commitSha),
        );

      case ECHO_RPC_METHODS.widgetsApproveCapabilities: {
        const widgetId = payload.widgetId as WidgetId;
        this.widgetRunner.approveWidget({
          actor,
          widgetId,
          sessionId: user.sessionId,
          includeExec: false,
        });
        const approval = this.store.getActiveWidgetApproval(widgetId);
        if (!approval) throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
        return approval;
      }

      case ECHO_RPC_METHODS.widgetsApproveExec: {
        const widgetId = payload.widgetId as WidgetId;
        this.widgetRunner.approveWidget({
          actor,
          widgetId,
          sessionId: user.sessionId,
          includeExec: true,
        });
        const approval = this.store.getActiveWidgetApproval(widgetId);
        if (!approval) throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
        return approval;
      }

      case ECHO_RPC_METHODS.widgetsExport: {
        const slug = payload.slug as WidgetSlug;
        const files = this.widgetRepo.readFiles(slug);
        if (Object.keys(files).length === 0) {
          throw new EchoRpcError({ code: "not_found", reason: `Widget files not found for "${slug}".` });
        }
        return {
          fileName: `${slug}.echo-widget.zip`,
          zipBase64: createWidgetZipBase64(files),
        };
      }

      case ECHO_RPC_METHODS.widgetsPreviewImport: {
        const preview =
          typeof payload.zipBase64 === "string"
            ? parseWidgetZipBase64(payload.zipBase64)
            : typeof payload.gitUrl === "string"
              ? previewWidgetFromGitUrl(payload.gitUrl)
              : null;
        if (!preview) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Provide either zipBase64 or gitUrl to preview a widget import.",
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
          typeof payload.zipBase64 === "string"
            ? parseWidgetZipBase64(payload.zipBase64)
            : typeof payload.gitUrl === "string"
              ? previewWidgetFromGitUrl(payload.gitUrl)
              : null;
        if (!preview) {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Provide either zipBase64 or gitUrl to import a widget.",
          });
        }
        const targetSlug = (payload.slugOverride as WidgetSlug | undefined) ?? preview.slug;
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
          String(payload.pairingUrl),
          typeof payload.name === "string" ? payload.name : undefined,
        );

      case ECHO_RPC_METHODS.fleetRemoveWorker:
        return {
          removed: await this.enrolment.removeWorker(actor, payload.environmentId as EnvironmentId),
        };

      case ECHO_RPC_METHODS.fleetEnrolDevice:
        return this.enrolment.enrolDevice({
          actor,
          label: String(payload.label),
          masterSessionId: user.sessionId,
        });

      case ECHO_RPC_METHODS.fleetRevokeDevice: {
        const res = await this.enrolment.revokeDevice(actor, payload.deviceId as DeviceId);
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
}
