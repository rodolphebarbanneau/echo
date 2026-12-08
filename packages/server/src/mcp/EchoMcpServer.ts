import {
  ECHO_MCP_TOOL_NAMES,
  type ActionId,
  type EchoMcpEffectResult,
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
import type { EffectExecutor } from "../engine/EffectExecutor.ts";
import type { OrchestratorThreads, OrchestratorTokenBinding } from "../engine/OrchestratorThreads.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
import type { EvidenceResolver } from "../evidence/EvidenceResolver.ts";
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

const HOME_ALLOWED_TOOLS = new Set<string>(["echo_get_context", "echo_read_thread", "echo_route"]);

/**
 * Loopback-only Streamable HTTP MCP server for Master orchestrators (Spec 5.3, 7.1, I1, I7).
 * - Authenticates every request with a per-project bearer token bound at workspace setup.
 * - Enforces strict project scoping (I7): a project orchestrator can ONLY read/mutate its own project.
 * - Home orchestrator is read-only + `echo_route`.
 * - Exposes ZERO tools to set `check.met` (I1) or alter `ProjectPolicy`.
 * - Deduplicates mutating tool calls using `idempotencyKey`.
 */
export class EchoMcpServer {
  private readonly store: EchoStore;
  private readonly gateway: T3Gateway;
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
    readonly actionFactory: ActionFactory;
    readonly executor: EffectExecutor;
    readonly evidence: EvidenceResolver;
    readonly threads: OrchestratorThreads;
    readonly dispatcher: WakeDispatcher;
    readonly widgets: WidgetRunner;
  }) {
    this.store = deps.store;
    this.gateway = deps.gateway;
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
  }): Promise<{ readonly status: number; readonly response: McpJsonRpcResponse }> {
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

      case "tools/list": {
        const tools = ECHO_MCP_TOOL_NAMES.filter((name) =>
          binding.scope === "home" ? HOME_ALLOWED_TOOLS.has(name) : name !== "echo_route",
        ).map((name) => ({
          name,
          description: TOOL_DESCRIPTIONS[name],
          inputSchema: { type: "object", properties: {} },
        }));
        return {
          status: 200,
          response: { jsonrpc: "2.0", id: reqId, result: { tools } },
        };
      }

      case "tools/call": {
        const params = input.body.params ?? {};
        const name = String(params.name ?? "");
        const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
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
        return {
          scope: binding.scope,
          project: pid ? snap.projects.find((p) => p.id === pid) ?? null : null,
          projects: pid ? undefined : snap.projects,
          policy: pid ? snap.policies.find((p) => p.echoProjectId === pid) ?? null : null,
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
          members: snap.members.filter((m) => pid === null || m.echoProjectId === pid),
          environments: snap.environments.filter((e) => e.status !== "removed"),
        };
      }

      case "echo_read_thread": {
        const environmentId = args.environmentId as EnvironmentId;
        const threadId = args.threadId as ThreadId;
        const maxChars = typeof args.maxChars === "number" ? Math.min(16_000, Math.max(500, args.maxChars)) : 8_000;
        if (binding.echoProjectId !== null) {
          this.assertThreadInProject(binding.echoProjectId, environmentId, threadId);
        }
        const digest = await this.gateway.readThreadDigest(environmentId, threadId, maxChars);
        return {
          ...digest,
          latestReply: wrapUntrustedWorkerOutput(`thread:${environmentId}:${threadId}`, digest.latestReply),
        };
      }

      case "echo_create_action": {
        const pid = this.requireProjectScope(binding);
        if (args.checkId) this.assertCheckInProject(pid, args.checkId as GoalCheckId);
        const refs = (args.evidenceRefs as ReadonlyArray<EvidenceReference> | undefined) ?? [];
        const evidenceBlocks = await this.evidence.resolve(refs);
        const kind = (args.kind as "approval" | "input" | "review" | "failed") ?? "input";
        const action = this.store.upsertAction(actor, {
          echoProjectId: pid,
          checkId: (args.checkId as GoalCheckId | undefined) ?? null,
          environmentId: (args.environmentId as EnvironmentId | undefined) ?? null,
          threadId: (args.threadId as ThreadId | undefined) ?? null,
          source: "orchestrator",
          sourceRef: activeWake?.id ?? null,
          dedupeKey:
            typeof args.dedupeKey === "string" && args.dedupeKey.trim()
              ? args.dedupeKey.trim()
              : `orch:${pid}:${newId("key")}`,
          kind,
          rank: this.actionFactory.computeRank({ kind, blocked: kind === "approval" || kind === "failed" }),
          ask: String(args.ask),
          summary: String(args.summary ?? ""),
          options: Array.isArray(args.options) ? args.options : [],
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
        const actionId = args.actionId as ActionId;
        const existing = this.store.getAction(actionId);
        if (!existing || existing.echoProjectId !== pid) {
          throw new Error(`Invariant I7: Action "${actionId}" is outside project scope "${pid}".`);
        }
        const extraEvidence = Array.isArray(args.evidenceRefs)
          ? await this.evidence.resolve(args.evidenceRefs as ReadonlyArray<EvidenceReference>)
          : null;
        const updated = this.store.updateAction(actor, {
          ...existing,
          summary: typeof args.summary === "string" ? args.summary : existing.summary,
          options: Array.isArray(args.options) ? args.options : existing.options,
          steps: Array.isArray(args.steps) ? args.steps : existing.steps,
          recommendation: args.recommendation !== undefined ? (args.recommendation as any) : existing.recommendation,
          evidence: extraEvidence ? [...existing.evidence, ...extraEvidence] : existing.evidence,
        });
        return { actionId: updated.id, status: updated.status };
      }

      case "echo_note": {
        const pid = this.requireProjectScope(binding);
        if (args.checkId) this.assertCheckInProject(pid, args.checkId as GoalCheckId);
        this.store.commit(
          actor,
          "orchestrator.note",
          "project",
          pid,
          {
            text: String(args.text),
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
        const goal = this.store.createGoal({
          actor,
          echoProjectId: pid,
          title: String(args.title),
        });
        const checks = Array.isArray(args.checks) ? args.checks : [];
        const createdChecks = checks.map((c: Record<string, unknown>) =>
          this.store.createCheck({
            actor,
            goalId: goal.id,
            text: String(c.text),
            status: "proposed",
            decider: c.decider === "echo" ? "echo" : "human",
            verifierConfig: (c.verifierConfig as VerifierConfig | undefined) ?? { kind: "none" },
            expectedProof: typeof c.expectedProof === "string" ? c.expectedProof : null,
          }),
        );
        return { goalId: goal.id, checkIds: createdChecks.map((c) => c.id) };
      }

      case "echo_propose_check": {
        const pid = this.requireProjectScope(binding);
        const goalId = args.goalId as GoalId;
        const goal = this.store.getGoal(goalId);
        if (!goal || goal.echoProjectId !== pid) {
          throw new Error(`Invariant I7: Goal "${goalId}" is outside project scope "${pid}".`);
        }
        const check = this.store.createCheck({
          actor,
          goalId,
          text: String(args.text),
          status: "proposed",
          decider: args.decider === "echo" ? "echo" : "human",
          verifierConfig: (args.verifierConfig as VerifierConfig | undefined) ?? { kind: "none" },
          expectedProof: typeof args.expectedProof === "string" ? args.expectedProof : null,
        });
        return { checkId: check.id, status: check.status };
      }

      case "echo_suggest_link": {
        const pid = this.requireProjectScope(binding);
        const checkId = args.checkId as GoalCheckId;
        this.assertCheckInProject(pid, checkId);
        const link = this.store.upsertThreadLink({
          actor,
          checkId,
          environmentId: args.environmentId as EnvironmentId,
          threadId: args.threadId as ThreadId,
          role: args.role === "proof" ? "proof" : "works_for",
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
        const environmentId = args.environmentId as EnvironmentId;
        const projectId = args.projectId as ProjectId;
        this.assertMemberInProject(pid, environmentId, projectId);
        if (args.checkId) this.assertCheckInProject(pid, args.checkId as GoalCheckId);
        const policy = this.store.getPolicy(pid);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "launch_thread",
            environmentId,
            projectId,
            prompt: String(args.prompt),
            ...(typeof args.title === "string" ? { title: args.title } : {}),
            purpose: (args.purpose as "work" | "review" | "helper") ?? "work",
            ...(args.checkId ? { checkId: args.checkId as GoalCheckId } : {}),
            ...(policy ? { runtimeMode: policy.threadRuntimeMode } : {}),
            ...(typeof args.baseBranch === "string" ? { baseBranch: args.baseBranch } : {}),
            ...(typeof args.useWorktree === "boolean" ? { useWorktree: args.useWorktree } : {}),
          },
          askTitle: `Launch thread "${String(args.title ?? "New worker thread")}"?`,
          summary: String(args.prompt).slice(0, 300),
        });
        return formatEffectResult(res);
      }

      case "echo_send_message": {
        const pid = this.requireProjectScope(binding);
        const environmentId = args.environmentId as EnvironmentId;
        const threadId = args.threadId as ThreadId;
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "send_message",
            environmentId,
            threadId,
            message: String(args.message),
          },
          askTitle: `Send follow-up message to thread ${threadId}?`,
          summary: String(args.message).slice(0, 300),
        });
        return formatEffectResult(res);
      }

      case "echo_answer_input": {
        const pid = this.requireProjectScope(binding);
        const environmentId = args.environmentId as EnvironmentId;
        const threadId = args.threadId as ThreadId;
        this.assertThreadInProject(pid, environmentId, threadId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "answer_request",
            environmentId,
            threadId,
            requestId: String(args.requestId),
            source: "t3_request",
            text: String(args.answer),
          },
          askTitle: `Answer worker question on ${threadId}`,
          summary: `Answered: "${String(args.answer)}"`,
          rationale: String(args.rationale ?? ""),
          undoInstruction: String(args.undoInstruction ?? ""),
        });
        return formatEffectResult(res);
      }

      case "echo_publish_branch": {
        const pid = this.requireProjectScope(binding);
        const environmentId = args.environmentId as EnvironmentId;
        const projectId = args.projectId as ProjectId;
        this.assertMemberInProject(pid, environmentId, projectId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "publish_branch",
            environmentId,
            projectId,
            threadId: args.threadId as ThreadId,
            branch: String(args.branch),
            force: Boolean(args.force),
          },
          askTitle: `Push branch "${String(args.branch)}"${args.force ? " (force)" : ""}?`,
          summary: `Publish branch ${String(args.branch)} on project ${projectId}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_open_pr": {
        const pid = this.requireProjectScope(binding);
        const environmentId = args.environmentId as EnvironmentId;
        const projectId = args.projectId as ProjectId;
        this.assertMemberInProject(pid, environmentId, projectId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "open_pr",
            environmentId,
            projectId,
            threadId: args.threadId as ThreadId,
            branch: String(args.branch),
            baseBranch: String(args.baseBranch),
            title: String(args.title),
            body: String(args.body ?? ""),
            ...(typeof args.draft === "boolean" ? { draft: args.draft } : {}),
          },
          askTitle: `Open pull request "${String(args.title)}"?`,
          summary: `Open PR from ${String(args.branch)} into ${String(args.baseBranch)}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_merge_pr": {
        const pid = this.requireProjectScope(binding);
        const environmentId = args.environmentId as EnvironmentId;
        const projectId = args.projectId as ProjectId;
        this.assertMemberInProject(pid, environmentId, projectId);
        const res = await this.executor.proposeAutomatedEffect({
          actor,
          echoProjectId: pid,
          wakeId: activeWake?.id ?? null,
          payload: {
            kind: "merge_pr",
            environmentId,
            projectId,
            ...(args.threadId ? { threadId: args.threadId as ThreadId } : {}),
            pullRequestNumber: Number(args.pullRequestNumber),
            targetBranch: String(args.targetBranch),
            expectedHeadSha: String(args.expectedHeadSha),
            method: (args.method as "merge" | "squash" | "rebase") ?? "squash",
          },
          askTitle: `Merge PR #${Number(args.pullRequestNumber)} into ${String(args.targetBranch)}?`,
          summary: `Merge PR #${Number(args.pullRequestNumber)} (head ${String(args.expectedHeadSha).slice(0, 7)}) into ${String(args.targetBranch)}.`,
        });
        return formatEffectResult(res);
      }

      case "echo_upsert_widget": {
        this.requireProjectScope(binding);
        const slug = args.slug as WidgetSlug;
        const files = args.files as Record<string, string>;
        const commitMessage = String(args.commitMessage ?? `Update widget ${slug}`);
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
        return this.widgets.checkWidget(args.slug as WidgetSlug);
      }

      case "echo_route": {
        const targetProjectId = args.targetProjectId as EchoProjectId;
        const project = this.store.getProject(targetProjectId);
        if (!project) {
          throw new Error(`Target project not found: ${targetProjectId}`);
        }
        this.dispatcher.enqueueWake({
          echoProjectId: targetProjectId,
          reason: `Routed from Home orchestrator: ${String(args.message)}`,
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

  private assertThreadInProject(
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ): void {
    const managed = this.store.getManagedThread(environmentId, threadId);
    if (managed && managed.echoProjectId && managed.echoProjectId !== echoProjectId) {
      throw new Error(
        `Invariant I7: Thread "${environmentId}/${threadId}" belongs to another project ("${managed.echoProjectId}").`,
      );
    }
    const links = this.store.listLinksForThread(environmentId, threadId);
    if (links.length > 0) {
      const belongs = links.some((l) => {
        const check = this.store.getCheck(l.checkId);
        const goal = check ? this.store.getGoal(check.goalId) : null;
        return goal?.echoProjectId === echoProjectId;
      });
      if (!belongs && (!managed || managed.echoProjectId !== echoProjectId)) {
        throw new Error(
          `Invariant I7: Thread "${environmentId}/${threadId}" is outside project "${echoProjectId}".`,
        );
      }
    }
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

const TOOL_DESCRIPTIONS: Record<(typeof ECHO_MCP_TOOL_NAMES)[number], string> = {
  echo_get_context: "Read this project's goals, checks, open Actions, policy, learned rules, and linked threads.",
  echo_read_thread: "Read a bounded digest of a worker thread's latest messages, pending requests, and PRs.",
  echo_create_action: "Create an Action for the user with crisp options and server-resolved evidence refs.",
  echo_update_action: "Enrich an open Action's summary, options, steps, or evidence.",
  echo_note: "Record an activity note in Echo's audit trail without interrupting the user.",
  echo_propose_goal: "Propose a new Goal with proposed checks for user acceptance.",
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
