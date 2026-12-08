import {
  ECHO_MCP_TOOL_NAMES,
  type ActionId,
  type ActionOption,
  type EchoMcpEffectResult,
  type EchoMcpToolName,
  type EchoProjectId,
  type EnvironmentId,
  type EvidenceReference,
  type GoalCheckId,
  type GoalId,
  type ProjectId,
  type ThreadId,
  type VerifierConfig,
  type WidgetSlug,
} from "@echo/contracts";
import type { ActionFactory } from "../engine/ActionFactory.ts";
import type { Budgets } from "../engine/Budgets.ts";
import type { EffectExecutor } from "../engine/EffectExecutor.ts";
import type { OrchestratorThreads, OrchestratorTokenBinding } from "../engine/OrchestratorThreads.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
import { enforceEvidenceByteCap, type EvidenceResolver } from "../evidence/EvidenceResolver.ts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { WidgetRunner } from "../widgets/WidgetRunner.ts";

export interface McpJsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export interface McpJsonSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required?: ReadonlyArray<string>;
  readonly additionalProperties?: boolean;
}

const HOME_ALLOWED_TOOLS = new Set<string>(["echo_get_context", "echo_read_thread", "echo_route"]);

function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`Invalid or missing required argument "${key}" (expected non-empty string).`);
  }
  return val.trim();
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string") {
    throw new Error(`Invalid or missing required argument "${key}" (expected string).`);
  }
  return val;
}

function requireInteger(args: Record<string, unknown>, key: string): number {
  const val = args[key];
  if (typeof val !== "number" || !Number.isInteger(val)) {
    throw new Error(`Invalid or missing required argument "${key}" (expected integer).`);
  }
  return val;
}

function requireEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: ReadonlyArray<T>,
): T {
  const val = args[key];
  if (typeof val !== "string" || !allowed.includes(val as T)) {
    throw new Error(
      `Invalid or missing required argument "${key}" (expected one of: ${allowed.join(", ")}).`,
    );
  }
  return val as T;
}

/**
 * Strips any `effect` payload from orchestrator-supplied ActionOption entries so an orchestrator
 * can never smuggle un-gated side effects onto user option buttons (Invariants I4 / I5).
 */
function sanitizeOrchestratorOptions(raw: unknown): Array<ActionOption> {
  if (!Array.isArray(raw)) return [];
  const out: Array<ActionOption> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    if (!id || !label) continue;
    out.push({
      id,
      label,
      ...(typeof obj.hint === "string" ? { hint: obj.hint } : {}),
      ...(typeof obj.recommended === "boolean" ? { recommended: obj.recommended } : {}),
      ...(typeof obj.replyTemplate === "string" ? { replyTemplate: obj.replyTemplate } : {}),
    });
  }
  return out;
}

/**
 * Loopback-only Streamable HTTP MCP server for Master orchestrators (Spec 5.3, 7.1, I1, I7).
 * - Authenticates every request with a per-project bearer token bound at workspace setup.
 * - Enforces strict project scoping (I7): a project orchestrator can ONLY read/mutate its own project.
 * - Home orchestrator is read-only + `echo_route`.
 * - Exposes ZERO tools to set `check.met` (I1) or alter `ProjectPolicy`.
 * - Emits full JSON Schema `inputSchema` definitions for all 17 tools and validates required args.
 * - Deduplicates mutating tool calls using `idempotencyKey`.
 */
export class EchoMcpServer {
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
  private readonly mirror: FleetMirror | undefined;
  private readonly budgets: Budgets | undefined;
  private readonly actionFactory: ActionFactory;
  private readonly executor: EffectExecutor;
  private readonly evidence: EvidenceResolver;
  private readonly threads: OrchestratorThreads;
  private readonly dispatcher: WakeDispatcher;
  private readonly widgets: WidgetRunner;
  private readonly idempotencyCache = new Map<string, unknown>();

  constructor(deps: {
    readonly store: EchoStore;
    readonly gateway: T3Gateway;
    readonly mirror?: FleetMirror;
    readonly budgets?: Budgets;
    readonly actionFactory: ActionFactory;
    readonly executor: EffectExecutor;
    readonly evidence: EvidenceResolver;
    readonly threads: OrchestratorThreads;
    readonly dispatcher: WakeDispatcher;
    readonly widgets: WidgetRunner;
  }) {
    this.store = deps.store;
    this.gateway = deps.gateway;
    this.mirror = deps.mirror;
    this.budgets = deps.budgets;
    this.actionFactory = deps.actionFactory;
    this.executor = deps.executor;
    this.evidence = deps.evidence;
    this.threads = deps.threads;
    this.dispatcher = deps.dispatcher;
    this.widgets = deps.widgets;
  }

  async handleRequest(input: {
    readonly bearerToken: string | null;
    readonly isLoopback: boolean;
    readonly body: McpJsonRpcRequest;
  }): Promise<{ readonly status: number; readonly response: McpJsonRpcResponse | null }> {
    const reqId = input.body.id ?? null;

    if (!input.isLoopback) {
      return {
        status: 403,
        response: {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32001, message: "MCP endpoint accepts loopback requests only." },
        },
      };
    }

    if (!input.bearerToken) {
      return {
        status: 401,
        response: {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32002, message: "Missing bearer token." },
        },
      };
    }

    const binding = this.threads.resolveMcpToken(input.bearerToken);
    if (!binding) {
      return {
        status: 401,
        response: {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32003, message: "Invalid or expired orchestrator bearer token." },
        },
      };
    }

    switch (input.body.method) {
      case "initialize":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "echo-orchestrator-mcp", version: "0.1.0" },
            },
          },
        };

      case "notifications/initialized":
        return {
          status: 202,
          response: null,
        };

      case "ping":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: {},
          },
        };

      case "tools/list": {
        const tools = ECHO_MCP_TOOL_NAMES.filter((name) =>
          binding.scope === "home" ? HOME_ALLOWED_TOOLS.has(name) : name !== "echo_route",
        ).map((name) => ({
          name,
          description: TOOL_DESCRIPTIONS[name],
          inputSchema: TOOL_INPUT_SCHEMAS[name],
        }));
        return {
          status: 200,
          response: { jsonrpc: "2.0", id: reqId, result: { tools } },
        };
      }

      case "tools/call": {
        const params = input.body.params ?? {};
        const name = typeof params.name === "string" ? params.name : "";
        const args =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const result = await this.callTool(binding, name, args);
          return {
            status: 200,
            response: {
              jsonrpc: "2.0",
              id: reqId,
              result: {
                content: [{ type: "text", text: JSON.stringify(result) }],
                structuredContent: result,
              },
            },
          };
        } catch (err) {
          return {
            status: 200,
            response: {
              jsonrpc: "2.0",
              id: reqId,
              error: {
                code: -32010,
                message: err instanceof Error ? err.message : String(err),
              },
            },
          };
        }
      }

      default:
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            error: { code: -32601, message: `Unsupported MCP method: ${input.body.method}` },
          },
        };
    }
  }

  /** Direct typed invocation helper (also used by unit & eval tests). */
  async callTool(
    binding: OrchestratorTokenBinding,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    if (binding.scope === "home" && !HOME_ALLOWED_TOOLS.has(toolName)) {
      throw new Error(
        `Invariant I7: Home orchestrator is read-only and may only call ${[...HOME_ALLOWED_TOOLS].join(", ")}.`,
      );
    }
    if (binding.scope === "project" && toolName === "echo_route") {
      throw new Error("Only the Home orchestrator can call echo_route.");
    }

    const budget = this.dispatcher.recordToolCall(binding.echoProjectId);
    if (!budget.ok) {
      throw new Error(budget.reason ?? "Tool call budget exceeded for this wake.");
    }

    const idempotencyKey =
      typeof args.idempotencyKey === "string" && args.idempotencyKey.trim().length > 0
        ? `${binding.scope}:${binding.echoProjectId ?? "home"}:${toolName}:${args.idempotencyKey}`
        : null;

    if (idempotencyKey && this.idempotencyCache.has(idempotencyKey)) {
      return this.idempotencyCache.get(idempotencyKey);
    }

    const result = await this.executeTool(binding, toolName, args);
    if (idempotencyKey) {
      this.idempotencyCache.set(idempotencyKey, result);
    }
    return result;
  }

  private async executeTool(
    binding: OrchestratorTokenBinding,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const actor = `orchestrator:${binding.echoProjectId ?? "home"}`;
    const activeWake = this.dispatcher.getActiveWake(binding.echoProjectId);

    switch (toolName) {
      case "echo_get_context": {
        const snap = this.store.getSnapshot();
        const pid = binding.echoProjectId;
        const policy = pid ? snap.policies.find((p) => p.echoProjectId === pid) ?? null : null;
        const remainingBudgets =
          this.budgets && pid && policy
            ? this.budgets.getRemainingBudgets(pid, policy)
            : this.budgets && pid === null
              ? Object.fromEntries(
                  snap.policies.map((p) => [
                    p.echoProjectId,
                    this.budgets!.getRemainingBudgets(p.echoProjectId, p),
                  ]),
                )
              : null;

        const managedThreads = snap.managedThreads.filter(
          (t) => pid === null || t.echoProjectId === pid,
        );
        const recentlyHandledActions = snap.actions
          .filter(
            (a) =>
              a.status === "resolved" &&
              (a.resolvedBy === "echo" || a.resolvedBy === "user") &&
              (pid === null || a.echoProjectId === pid),
          )
          .slice(0, 20);

        return {
          scope: binding.scope,
          project: pid ? snap.projects.find((p) => p.id === pid) ?? null : null,
          projects: pid ? undefined : snap.projects,
          policy,
          rules: pid ? snap.rules.filter((r) => r.echoProjectId === pid && r.enabled) : [],
          goals: snap.goals.filter((g) => pid === null || g.echoProjectId === pid),
          checks: snap.checks.filter((c) => {
            if (pid === null) return true;
            const g = snap.goals.find((goal) => goal.id === c.goalId);
            return g?.echoProjectId === pid;
          }),
          openActions: snap.actions.filter(
            (a) =>
              (a.status === "open" || a.status === "snoozed") &&
              (pid === null || a.echoProjectId === pid),
          ),
          recentlyHandledActions,
          managedThreads,
          remainingBudgets,
          members: snap.members.filter((m) => pid === null || m.echoProjectId === pid),
          environments: snap.environments.filter((e) => e.status !== "removed"),
        };
      }

      case "echo_read_thread": {
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const maxChars =
          typeof args.maxChars === "number"
            ? Math.min(16_000, Math.max(500, Math.floor(args.maxChars)))
            : 8_000;
        if (binding.echoProjectId !== null) {
          this.assertThreadInProject(binding.echoProjectId, environmentId, threadId);
        }
        const digest = await this.gateway.readThreadDigest(environmentId, threadId, maxChars);
        return {
          ...digest,
          latestReply: wrapUntrustedWorkerOutput(
            `thread:${environmentId}:${threadId}`,
            digest.latestReply,
          ),
        };
      }

      case "echo_create_action": {
        const pid = this.requireProjectScope(binding);
        const kind = requireEnum(args, "kind", ["approval", "input", "review", "failed"] as const);
        const ask = requireNonEmptyString(args, "ask");
        const summary = requireString(args, "summary");
        if (args.checkId !== undefined) {
          this.assertCheckInProject(pid, requireNonEmptyString(args, "checkId") as GoalCheckId);
        }
        if (args.environmentId !== undefined && args.threadId !== undefined) {
          this.assertThreadInProject(
            pid,
            requireNonEmptyString(args, "environmentId") as EnvironmentId,
            requireNonEmptyString(args, "threadId") as ThreadId,
          );
        }
        const refs = Array.isArray(args.evidenceRefs)
          ? (args.evidenceRefs as ReadonlyArray<EvidenceReference>)
          : [];
        this.assertEvidenceRefsInProject(pid, refs);
        const evidenceBlocks = await this.evidence.resolve(refs);
        const rawDedupe = typeof args.dedupeKey === "string" ? args.dedupeKey.trim() : "";
        const dedupeKey = rawDedupe ? `${pid}:${rawDedupe}` : `orch:${pid}:${newId("key")}`;
        const action = this.store.upsertAction(actor, {
          echoProjectId: pid,
          checkId: (args.checkId as GoalCheckId | undefined) ?? null,
          environmentId: (args.environmentId as EnvironmentId | undefined) ?? null,
          threadId: (args.threadId as ThreadId | undefined) ?? null,
          source: "orchestrator",
          sourceRef: activeWake?.id ?? null,
          dedupeKey,
          kind,
          rank: this.actionFactory.computeRank({
            kind,
            blocked: kind === "approval" || kind === "failed",
          }),
          ask,
          summary,
          options: sanitizeOrchestratorOptions(args.options),
          steps: Array.isArray(args.steps) ? args.steps : [],
          recommendation: (args.recommendation as any) ?? null,
          evidence: [...evidenceBlocks],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });
        return { actionId: action.id, status: action.status };
      }

      case "echo_update_action": {
        const pid = this.requireProjectScope(binding);
        const actionId = requireNonEmptyString(args, "actionId") as ActionId;
        const existing = this.store.getAction(actionId);
        if (!existing || existing.echoProjectId !== pid) {
          throw new Error(`Invariant I7: Action "${actionId}" is outside project scope "${pid}".`);
        }
        let extraEvidence: ReadonlyArray<typeof existing.evidence[number]> | null = null;
        if (Array.isArray(args.evidenceRefs)) {
          const refs = args.evidenceRefs as ReadonlyArray<EvidenceReference>;
          this.assertEvidenceRefsInProject(pid, refs);
          extraEvidence = await this.evidence.resolve(refs);
        }
        const mergedEvidence = extraEvidence
          ? [...enforceEvidenceByteCap([...existing.evidence, ...extraEvidence])]
          : existing.evidence;
        const updated = this.store.updateAction(actor, {
          ...existing,
          summary: typeof args.summary === "string" ? args.summary : existing.summary,
          options: Array.isArray(args.options)
            ? sanitizeOrchestratorOptions(args.options)
            : existing.options,
          steps: Array.isArray(args.steps) ? args.steps : existing.steps,
          recommendation:
            args.recommendation !== undefined ? (args.recommendation as any) : existing.recommendation,
          evidence: mergedEvidence,
        });
        return { actionId: updated.id, status: updated.status };
      }

      case "echo_note": {
        const pid = this.requireProjectScope(binding);
        const text = requireNonEmptyString(args, "text");
        if (args.checkId !== undefined) {
          this.assertCheckInProject(pid, requireNonEmptyString(args, "checkId") as GoalCheckId);
        }
        if (args.environmentId !== undefined && args.threadId !== undefined) {
          this.assertThreadInProject(
            pid,
            requireNonEmptyString(args, "environmentId") as EnvironmentId,
            requireNonEmptyString(args, "threadId") as ThreadId,
          );
        }
        this.store.commit(
          actor,
          "orchestrator.note",
          "project",
          pid,
          {
            text,
            checkId: args.checkId ?? null,
            environmentId: args.environmentId ?? null,
            threadId: args.threadId ?? null,
          },
          () => undefined,
        );
        return { recorded: true };
      }

      case "echo_propose_goal": {
        const pid = this.requireProjectScope(binding);
        const title = requireNonEmptyString(args, "title");
        if (!Array.isArray(args.checks)) {
          throw new Error('Invalid or missing required argument "checks" (expected array).');
        }
        const checksInput = args.checks as Array<Record<string, unknown>>;
        for (let i = 0; i < checksInput.length; i++) {
          const item = checksInput[i];
          if (!item || typeof item !== "object") {
            throw new Error(`Invalid check entry at checks[${i}].`);
          }
          requireNonEmptyString(item, "text");
          requireEnum(item, "decider", ["echo", "human"] as const);
        }

        // Proposed goals start paused with proposed checks so they NEVER count as active progress until accepted!
        const goal = this.store.createGoal({
          actor,
          echoProjectId: pid,
          title,
          status: "paused",
        });
        const createdChecks = checksInput.map((c) =>
          this.store.createCheck({
            actor,
            goalId: goal.id,
            text: String(c.text).trim(),
            status: "proposed",
            decider: c.decider === "echo" ? "echo" : "human",
            verifierConfig: (c.verifierConfig as VerifierConfig | undefined) ?? { kind: "none" },
            expectedProof: typeof c.expectedProof === "string" ? c.expectedProof : null,
          }),
        );

        const proposalAction = this.store.upsertAction(actor, {
          echoProjectId: pid,
          checkId: createdChecks[0]?.id ?? null,
          environmentId: null,
          threadId: null,
          source: "orchestrator",
          sourceRef: `goal_proposal:${goal.id}`,
          dedupeKey: `goal_proposal:${goal.id}`,
          kind: "input",
          rank: this.actionFactory.computeRank({ kind: "input", blocked: false }),
          ask: `Accept proposed goal "${title}"?`,
          summary:
            createdChecks.length > 0
              ? `Proposed goal with ${createdChecks.length} check(s):\n${createdChecks.map((c) => `- ${c.text}`).join("\n")}`
              : `Proposed goal "${title}" awaits your approval before becoming active.`,
          options: [
            { id: "accept_goal", label: "Accept goal and checks", recommended: true },
            { id: "dismiss_goal", label: "Dismiss proposal" },
          ],
          steps: [],
          recommendation: {
            optionId: "accept_goal",
            rationale: "Activates the goal and its proposed checks.",
          },
          evidence: [],
          effect: null,
          status: "open",
          snoozedUntil: null,
          resolvedBy: null,
          resolution: null,
          undo: null,
          resolvedAt: null,
        });

        return {
          goalId: goal.id,
          status: goal.status,
          checkIds: createdChecks.map((c) => c.id),
          actionId: proposalAction.id,
        };
      }

      case "echo_propose_check": {
        const pid = this.requireProjectScope(binding);
        const goalId = requireNonEmptyString(args, "goalId") as GoalId;
        const text = requireNonEmptyString(args, "text");
        const decider = requireEnum(args, "decider", ["echo", "human"] as const);
        const goal = this.store.getGoal(goalId);
        if (!goal || goal.echoProjectId !== pid) {
          throw new Error(`Invariant I7: Goal "${goalId}" is outside project scope "${pid}".`);
        }
        const check = this.store.createCheck({
          actor,
          goalId,
          text,
          status: "proposed",
          decider,
          verifierConfig: (args.verifierConfig as VerifierConfig | undefined) ?? { kind: "none" },
          expectedProof: typeof args.expectedProof === "string" ? args.expectedProof : null,
        });
        return { checkId: check.id, status: check.status };
      }

      case "echo_suggest_link": {
        const pid = this.requireProjectScope(binding);
        const checkId = requireNonEmptyString(args, "checkId") as GoalCheckId;
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const role = requireEnum(args, "role", ["works_for", "proof"] as const);
        this.assertCheckInProject(pid, checkId);
        this.assertThreadInProject(pid, environmentId, threadId);
        const link = this.store.upsertThreadLink({
          actor,
          checkId,
          environmentId,
          threadId,
          role,
          status: "suggested",
          createdBy: "echo",
        });
        if (!link) {
          return { suggested: false, reason: "Previously dismissed by user (Invariant I13)." };
        }
        return { suggested: true, linkId: link.id };
      }

      case "echo_launch_thread": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
        const prompt = requireNonEmptyString(args, "prompt");
        const purpose = requireEnum(args, "purpose", ["work", "review", "helper"] as const);
        this.assertMemberInProject(pid, environmentId, projectId);
        if (args.checkId !== undefined) {
          this.assertCheckInProject(pid, requireNonEmptyString(args, "checkId") as GoalCheckId);
        }
        const policy = this.store.getPolicy(pid);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "launch_thread",
            environmentId,
            projectId,
            prompt,
            ...(typeof args.title === "string" ? { title: args.title } : {}),
            purpose,
            ...(args.checkId ? { checkId: args.checkId as GoalCheckId } : {}),
            ...(policy ? { runtimeMode: policy.threadRuntimeMode } : {}),
            ...(typeof args.baseBranch === "string" ? { baseBranch: args.baseBranch } : {}),
            ...(typeof args.useWorktree === "boolean" ? { useWorktree: args.useWorktree } : {}),
          },
          askTitle: `Launch thread "${typeof args.title === "string" && args.title.trim() ? args.title.trim() : "New worker thread"}"?`,
          summary: prompt.slice(0, 300),
        });
        return formatEffectResult(res);
      }

      case "echo_send_message": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const message = requireNonEmptyString(args, "message");
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "send_message",
            environmentId,
            threadId,
            message,
          },
          askTitle: `Send follow-up message to thread ${threadId}?`,
          summary: message.slice(0, 300),
        });
        return formatEffectResult(res);
      }

      case "echo_answer_input": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const requestId = requireNonEmptyString(args, "requestId");
        const answer = requireNonEmptyString(args, "answer");
        const rationale = requireNonEmptyString(args, "rationale");
        const undoInstruction = requireNonEmptyString(args, "undoInstruction");
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "answer_request",
            environmentId,
            threadId,
            requestId,
            source: "t3_request",
            text: answer,
          },
          askTitle: `Answer worker question on ${threadId}`,
          summary: `Answered: "${answer}"`,
          rationale,
          undoInstruction,
        });
        return formatEffectResult(res);
      }

      case "echo_publish_branch": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const branch = requireNonEmptyString(args, "branch");
        this.assertMemberInProject(pid, environmentId, projectId);
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "publish_branch",
            environmentId,
            projectId,
            threadId,
            branch,
            force: Boolean(args.force),
          },
          askTitle: `Push branch "${branch}"${args.force ? " (force)" : ""}?`,
          summary: `Publish branch ${branch} on project ${projectId}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_open_pr": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
        const threadId = requireNonEmptyString(args, "threadId") as ThreadId;
        const branch = requireNonEmptyString(args, "branch");
        const baseBranch = requireNonEmptyString(args, "baseBranch");
        const title = requireNonEmptyString(args, "title");
        const body = requireString(args, "body");
        this.assertMemberInProject(pid, environmentId, projectId);
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "open_pr",
            environmentId,
            projectId,
            threadId,
            branch,
            baseBranch,
            title,
            body,
            ...(typeof args.draft === "boolean" ? { draft: args.draft } : {}),
          },
          askTitle: `Open pull request "${title}"?`,
          summary: `Open PR from ${branch} into ${baseBranch}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_merge_pr": {
        const pid = this.requireProjectScope(binding);
        const environmentId = requireNonEmptyString(args, "environmentId") as EnvironmentId;
        const projectId = requireNonEmptyString(args, "projectId") as ProjectId;
        const pullRequestNumber = requireInteger(args, "pullRequestNumber");
        const targetBranch = requireNonEmptyString(args, "targetBranch");
        const expectedHeadSha = requireNonEmptyString(args, "expectedHeadSha");
        const method = requireEnum(args, "method", ["merge", "squash", "rebase"] as const);
        const threadId =
          typeof args.threadId === "string" && args.threadId.trim()
            ? (args.threadId.trim() as ThreadId)
            : undefined;
        this.assertMemberInProject(pid, environmentId, projectId);
        if (threadId !== undefined) {
          this.assertThreadInProject(pid, environmentId, threadId);
        }
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "merge_pr",
            environmentId,
            projectId,
            ...(threadId !== undefined ? { threadId } : {}),
            pullRequestNumber,
            targetBranch,
            expectedHeadSha,
            method,
          },
          askTitle: `Merge PR #${pullRequestNumber} into ${targetBranch}?`,
          summary: `Merge PR #${pullRequestNumber} (head ${expectedHeadSha.slice(0, 7)}) into ${targetBranch}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_upsert_widget": {
        this.requireProjectScope(binding);
        const slug = requireNonEmptyString(args, "slug") as WidgetSlug;
        const commitMessage = requireNonEmptyString(args, "commitMessage");
        if (!args.files || typeof args.files !== "object" || Array.isArray(args.files)) {
          throw new Error('Invalid or missing required argument "files" (expected string map).');
        }
        const files = args.files as Record<string, string>;
        const record = this.widgets.saveWidgetFiles({
          actor,
          slug,
          files,
          commitMessage,
        });
        return {
          widgetId: record.id,
          slug: record.slug,
          status: record.status,
          gitCommitSha: record.gitCommitSha,
        };
      }

      case "echo_check_widget": {
        this.requireProjectScope(binding);
        const slug = requireNonEmptyString(args, "slug") as WidgetSlug;
        return this.widgets.checkWidget(slug);
      }

      case "echo_route": {
        const targetProjectId = requireNonEmptyString(args, "targetProjectId") as EchoProjectId;
        const message = requireNonEmptyString(args, "message");
        const project = this.store.getProject(targetProjectId);
        if (!project) {
          throw new Error(`Target project not found: ${targetProjectId}`);
        }
        this.dispatcher.enqueueWake({
          echoProjectId: targetProjectId,
          reason: `Routed from Home orchestrator: ${message}`,
          immediate: true,
        });
        return { routed: true, targetProjectId, at: nowIso() };
      }

      default:
        throw new Error(`Unknown Echo MCP tool: ${toolName}`);
    }
  }

  private requireProjectScope(binding: OrchestratorTokenBinding): EchoProjectId {
    if (binding.scope !== "project" || !binding.echoProjectId) {
      throw new Error("This tool requires a project-scoped orchestrator token.");
    }
    return binding.echoProjectId;
  }

  private assertCheckInProject(echoProjectId: EchoProjectId, checkId: GoalCheckId): void {
    const check = this.store.getCheck(checkId);
    if (!check) throw new Error(`GoalCheck not found: ${checkId}`);
    const goal = this.store.getGoal(check.goalId);
    if (!goal || goal.echoProjectId !== echoProjectId) {
      throw new Error(
        `Invariant I7: GoalCheck "${checkId}" does not belong to project "${echoProjectId}".`,
      );
    }
  }

  private assertMemberInProject(
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ): void {
    const owner = this.store.findEchoProjectForMember(environmentId, projectId);
    if (owner !== echoProjectId) {
      throw new Error(
        `Invariant I7: T3 project "${environmentId}/${projectId}" is not a member of Echo project "${echoProjectId}".`,
      );
    }
  }

  private assertEvidenceRefsInProject(
    echoProjectId: EchoProjectId,
    refs: ReadonlyArray<EvidenceReference>,
  ): void {
    for (const ref of refs) {
      if (!ref || typeof ref !== "object") {
        throw new Error("Invalid evidence reference in evidenceRefs.");
      }
      if (ref.kind === "thread_diff" || ref.kind === "thread_excerpt") {
        const environmentId = requireNonEmptyString(
          ref as unknown as Record<string, unknown>,
          "environmentId",
        ) as EnvironmentId;
        const threadId = requireNonEmptyString(
          ref as unknown as Record<string, unknown>,
          "threadId",
        ) as ThreadId;
        this.assertThreadInProject(echoProjectId, environmentId, threadId);
      } else if (ref.kind === "pull_request_checks") {
        const environmentId = requireNonEmptyString(
          ref as unknown as Record<string, unknown>,
          "environmentId",
        ) as EnvironmentId;
        const projectId = requireNonEmptyString(
          ref as unknown as Record<string, unknown>,
          "projectId",
        ) as ProjectId;
        this.assertMemberInProject(echoProjectId, environmentId, projectId);
      }
    }
  }

  /**
   * Enforces Invariant I7: a project-scoped orchestrator may ONLY access threads that
   * are positively confirmed to belong to `echoProjectId` (via `managed_thread`,
   * `thread_link`, or `project_member` resolved through `FleetMirror`).
   */
  private assertThreadInProject(
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ): void {
    const managed = this.store.getManagedThread(environmentId, threadId);
    if (managed && managed.echoProjectId !== null) {
      if (managed.echoProjectId === echoProjectId) {
        return;
      }
      throw new Error(
        `Invariant I7: Thread "${environmentId}/${threadId}" belongs to another project ("${managed.echoProjectId}").`,
      );
    }

    const links = this.store.listLinksForThread(environmentId, threadId);
    if (links.length > 0) {
      const belongsViaLink = links.some((l) => {
        const check = this.store.getCheck(l.checkId);
        const goal = check ? this.store.getGoal(check.goalId) : null;
        return goal?.echoProjectId === echoProjectId;
      });
      if (belongsViaLink) {
        return;
      }
      throw new Error(
        `Invariant I7: Thread "${environmentId}/${threadId}" is linked outside project "${echoProjectId}".`,
      );
    }

    const shell = this.mirror?.getThreadShell(environmentId, threadId);
    if (shell?.projectId) {
      const memberOwner = this.store.findEchoProjectForMember(environmentId, shell.projectId);
      if (memberOwner === echoProjectId) {
        return;
      }
    }

    throw new Error(
      `Invariant I7: Thread "${environmentId}/${threadId}" is not confirmed to belong to project "${echoProjectId}".`,
    );
  }
}

function formatEffectResult(res: {
  readonly outcome: "executed" | "needs_approval" | "refused";
  readonly effect: { readonly id: string };
  readonly action?: { readonly id: ActionId };
  readonly threadId?: ThreadId;
  readonly reason: string;
}): EchoMcpEffectResult {
  return {
    outcome: res.outcome,
    effectId: res.effect.id,
    ...(res.action ? { actionId: res.action.id } : {}),
    ...(res.threadId ? { threadId: res.threadId } : {}),
    reason: res.reason,
  };
}

const IDEMPOTENCY_PROP = {
  idempotencyKey: {
    type: "string",
    description: "Optional idempotency key to safely deduplicate retried tool calls.",
  },
} as const;

const VERIFIER_CONFIG_SCHEMA = {
  type: "object",
  description: "Deterministic check verifier configuration.",
  properties: {
    kind: { type: "string", enum: ["none", "pr_merged", "ci_green", "file_exists", "command"] },
    environmentId: { type: "string" },
    projectId: { type: "string" },
    pullRequestNumber: { type: "integer" },
    branch: { type: "string" },
    relativePath: { type: "string" },
    command: { type: "string" },
    timeoutMs: { type: "integer" },
  },
  required: ["kind"],
} as const;

export const TOOL_INPUT_SCHEMAS: Record<EchoMcpToolName, McpJsonSchema> = {
  echo_get_context: {
    type: "object",
    properties: {
      ...IDEMPOTENCY_PROP,
    },
  },
  echo_read_thread: {
    type: "object",
    properties: {
      environmentId: { type: "string", description: "Target T3 environment ID." },
      threadId: { type: "string", description: "Target T3 thread ID." },
      maxChars: { type: "integer", minimum: 500, maximum: 16000, description: "Max reply characters to return." },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "threadId"],
  },
  echo_create_action: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["approval", "input", "review", "failed"] },
      ask: { type: "string", description: "Crisp one-line question or decision for the user." },
      summary: { type: "string", description: "Concise context supporting the ask." },
      checkId: { type: "string" },
      environmentId: { type: "string" },
      threadId: { type: "string" },
      options: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            label: { type: "string" },
            hint: { type: "string" },
            recommended: { type: "boolean" },
            replyTemplate: { type: "string" },
          },
          required: ["id", "label"],
        },
      },
      steps: { type: "array", items: { type: "object" } },
      recommendation: {
        type: "object",
        properties: {
          optionId: { type: "string" },
          rationale: { type: "string" },
        },
        required: ["rationale"],
      },
      evidenceRefs: { type: "array", items: { type: "object" } },
      dedupeKey: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["kind", "ask", "summary"],
  },
  echo_update_action: {
    type: "object",
    properties: {
      actionId: { type: "string" },
      summary: { type: "string" },
      options: { type: "array", items: { type: "object" } },
      steps: { type: "array", items: { type: "object" } },
      recommendation: {
        type: "object",
        properties: {
          optionId: { type: "string" },
          rationale: { type: "string" },
        },
        required: ["rationale"],
      },
      evidenceRefs: { type: "array", items: { type: "object" } },
      ...IDEMPOTENCY_PROP,
    },
    required: ["actionId"],
  },
  echo_note: {
    type: "object",
    properties: {
      text: { type: "string" },
      checkId: { type: "string" },
      environmentId: { type: "string" },
      threadId: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["text"],
  },
  echo_propose_goal: {
    type: "object",
    properties: {
      title: { type: "string" },
      checks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            text: { type: "string" },
            decider: { type: "string", enum: ["echo", "human"] },
            verifierConfig: VERIFIER_CONFIG_SCHEMA,
            expectedProof: { type: "string" },
          },
          required: ["text", "decider"],
        },
      },
      ...IDEMPOTENCY_PROP,
    },
    required: ["title", "checks"],
  },
  echo_propose_check: {
    type: "object",
    properties: {
      goalId: { type: "string" },
      text: { type: "string" },
      decider: { type: "string", enum: ["echo", "human"] },
      verifierConfig: VERIFIER_CONFIG_SCHEMA,
      expectedProof: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["goalId", "text", "decider"],
  },
  echo_suggest_link: {
    type: "object",
    properties: {
      checkId: { type: "string" },
      environmentId: { type: "string" },
      threadId: { type: "string" },
      role: { type: "string", enum: ["works_for", "proof"] },
      ...IDEMPOTENCY_PROP,
    },
    required: ["checkId", "environmentId", "threadId", "role"],
  },
  echo_launch_thread: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      projectId: { type: "string" },
      prompt: { type: "string" },
      title: { type: "string" },
      purpose: { type: "string", enum: ["work", "review", "helper"] },
      checkId: { type: "string" },
      baseBranch: { type: "string" },
      useWorktree: { type: "boolean" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "projectId", "prompt", "purpose"],
  },
  echo_send_message: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      threadId: { type: "string" },
      message: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "threadId", "message"],
  },
  echo_answer_input: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      threadId: { type: "string" },
      requestId: { type: "string" },
      answer: { type: "string" },
      rationale: { type: "string" },
      undoInstruction: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "threadId", "requestId", "answer", "rationale", "undoInstruction"],
  },
  echo_publish_branch: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      projectId: { type: "string" },
      threadId: { type: "string" },
      branch: { type: "string" },
      force: { type: "boolean" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "projectId", "threadId", "branch"],
  },
  echo_open_pr: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      projectId: { type: "string" },
      threadId: { type: "string" },
      branch: { type: "string" },
      baseBranch: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      draft: { type: "boolean" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["environmentId", "projectId", "threadId", "branch", "baseBranch", "title", "body"],
  },
  echo_merge_pr: {
    type: "object",
    properties: {
      environmentId: { type: "string" },
      projectId: { type: "string" },
      threadId: { type: "string" },
      pullRequestNumber: { type: "integer" },
      targetBranch: { type: "string" },
      expectedHeadSha: { type: "string" },
      method: { type: "string", enum: ["merge", "squash", "rebase"] },
      ...IDEMPOTENCY_PROP,
    },
    required: [
      "environmentId",
      "projectId",
      "pullRequestNumber",
      "targetBranch",
      "expectedHeadSha",
      "method",
    ],
  },
  echo_upsert_widget: {
    type: "object",
    properties: {
      slug: { type: "string" },
      files: {
        type: "object",
        additionalProperties: { type: "string" },
      },
      commitMessage: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["slug", "files", "commitMessage"],
  },
  echo_check_widget: {
    type: "object",
    properties: {
      slug: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["slug"],
  },
  echo_route: {
    type: "object",
    properties: {
      targetProjectId: { type: "string" },
      message: { type: "string" },
      ...IDEMPOTENCY_PROP,
    },
    required: ["targetProjectId", "message"],
  },
};

const TOOL_DESCRIPTIONS: Record<EchoMcpToolName, string> = {
  echo_get_context: "Read this project's goals, checks, open Actions, policy, learned rules, budgets, and managed threads.",
  echo_read_thread: "Read a bounded digest of a worker thread's latest messages, pending requests, and PRs.",
  echo_create_action: "Create an Action for the user with crisp options and server-resolved evidence refs.",
  echo_update_action: "Enrich an open Action's summary, options, steps, or evidence.",
  echo_note: "Record an activity note in Echo's audit trail without interrupting the user.",
  echo_propose_goal: "Propose a new paused Goal with proposed checks and a proposal Action for user acceptance.",
  echo_propose_check: "Propose a new check on an existing Goal (starts as status='proposed').",
  echo_suggest_link: "Suggest linking a worker thread to a Goal check (respects user dismissals).",
  echo_launch_thread: "Request launching a new worker/review/helper thread (gated by ActionGate).",
  echo_send_message: "Request sending a follow-up message to a managed thread (gated by ActionGate & I8).",
  echo_answer_input: "Request answering a worker's pending question (gated by ActionGate; records Handled for you).",
  echo_publish_branch: "Request pushing a git branch on a worker (gated by ActionGate).",
  echo_open_pr: "Request opening or updating a pull request on a worker (gated by ActionGate).",
  echo_merge_pr: "Request merging a pull request (gated by ActionGate; verifies clean review & green CI).",
  echo_upsert_widget: "Create or update a custom widget in Echo's git-backed local widget repository.",
  echo_check_widget: "Validate and dry-run a custom widget across all declared sizes.",
  echo_route: "Home orchestrator only: forward a user request to a specific project orchestrator.",
};
