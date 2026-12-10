import {
  ECHO_MCP_TOOL_NAMES,
  type ActionId,
  type ActionOption,
  type ActionRecommendation,
  type BoardId,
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
  type WidgetRecord,
  type WidgetSize,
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
import { isBuiltinWidgetSlug, newId, nowIso, type EchoStore } from "../persistence/EchoStore.ts";
import type { WidgetRepository } from "../widgets/WidgetRepository.ts";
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

export interface McpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

const DEFAULT_MCP_PROTOCOL_VERSION = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];

const READ_ONLY_ECHO_MCP_TOOLS = new Set<EchoMcpToolName>([
  "echo_get_context",
  "echo_read_thread",
  "echo_read_widget",
  "echo_check_widget",
]);

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as ReadonlyArray<string>).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function toolAnnotationsFor(name: EchoMcpToolName): McpToolAnnotations {
  if (READ_ONLY_ECHO_MCP_TOOLS.has(name)) {
    return {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
  }
  return {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  };
}

const HOME_ALLOWED_TOOLS = new Set<string>([
  "echo_get_context",
  "echo_read_thread",
  "echo_route",
  "echo_build_widget",
]);

const WIDGET_BUILDER_ALLOWED_TOOLS = new Set<string>([
  "echo_get_context",
  "echo_read_widget",
  "echo_upsert_widget",
  "echo_check_widget",
]);

const PROJECT_DISALLOWED_TOOLS = new Set<string>([
  "echo_route",
  "echo_read_widget",
  "echo_upsert_widget",
  "echo_check_widget",
]);

function isToolAllowedForScope(
  scope: OrchestratorTokenBinding["scope"],
  toolName: string,
): boolean {
  switch (scope) {
    case "home":
      return HOME_ALLOWED_TOOLS.has(toolName);
    case "widget":
      return WIDGET_BUILDER_ALLOWED_TOOLS.has(toolName);
    case "project":
      return !PROJECT_DISALLOWED_TOOLS.has(toolName);
  }
}

const WIDGET_ENTRYPOINT_FILES = [
  "index.ts",
  "index.tsx",
  "index.js",
  "widget.ts",
  "widget.tsx",
  "widget.js",
] as const;

const WIDGET_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/u;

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

function sanitizeActionRecommendation(raw: unknown): ActionRecommendation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.rationale !== "string") return null;
  const optionId = typeof obj.optionId === "string" ? obj.optionId : undefined;
  const suggestedRule =
    typeof obj.suggestedRule === "string" && obj.suggestedRule.trim().length > 0
      ? obj.suggestedRule.trim()
      : undefined;
  return {
    ...(optionId === undefined ? {} : { optionId }),
    rationale: obj.rationale,
    ...(suggestedRule === undefined ? {} : { suggestedRule }),
  };
}

export interface EchoMcpServerDeps {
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
  readonly widgetRepo?: WidgetRepository;
  readonly startWidgetBuild?: (input: {
    readonly actor: string;
    readonly prompt: string;
    readonly slug?: WidgetSlug;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnHomeBoard?: boolean;
  }) => Promise<{
    readonly widget: WidgetRecord;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }>;
}

/**
 * Loopback-only Streamable HTTP MCP server for Master orchestrators and dedicated Widget Builder threads (Spec 5.3, 7.1, I1, I7).
 * - Authenticates every request with a scoped bearer token bound at workspace setup.
 * - Enforces strict 3-scope isolation (I7):
 *   - Home orchestrator: read-only visibility + `echo_route` + `echo_build_widget` (4 tools).
 *   - Project orchestrator: project-scoped read/action/effect tools + `echo_build_widget` (15 tools; never edits widgets inline).
 *   - Widget Builder thread: strictly locked to one widget slug with `echo_get_context`, `echo_read_widget`, `echo_upsert_widget`, `echo_check_widget` (4 tools).
 * - Exposes ZERO tools to set `check.met` (I1) or alter `ProjectPolicy`.
 * - Emits full JSON Schema `inputSchema` definitions for all 19 tools and validates required args.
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
  private readonly widgetRepo: WidgetRepository | undefined;
  private readonly startWidgetBuild: EchoMcpServerDeps["startWidgetBuild"];
  private readonly idempotencyCache = new Map<string, unknown>();

  constructor(deps: EchoMcpServerDeps) {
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
    this.widgetRepo = deps.widgetRepo;
    this.startWidgetBuild = deps.startWidgetBuild;
  }

  /**
   * Authenticates a loopback-only Streamable HTTP MCP request before protocol dispatch (I10).
   * Shared across POST, GET, and DELETE `/api/echo/mcp` handlers.
   */
  authenticateRequest(input: {
    readonly bearerToken: string | null;
    readonly isLoopback: boolean;
    readonly reqId?: string | number | null;
  }):
    | { readonly ok: true; readonly binding: OrchestratorTokenBinding }
    | { readonly ok: false; readonly status: 401 | 403; readonly response: McpJsonRpcResponse } {
    const reqId = input.reqId ?? null;
    if (!input.isLoopback) {
      return {
        ok: false,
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
        ok: false,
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
        ok: false,
        status: 401,
        response: {
          jsonrpc: "2.0",
          id: reqId,
          error: { code: -32003, message: "Invalid or expired orchestrator bearer token." },
        },
      };
    }
    return { ok: true, binding };
  }

  async handleRequest(input: {
    readonly bearerToken: string | null;
    readonly isLoopback: boolean;
    readonly body: McpJsonRpcRequest;
  }): Promise<{ readonly status: number; readonly response: McpJsonRpcResponse | null }> {
    const hasId = input.body.id !== undefined;
    const reqId = input.body.id ?? null;

    const auth = this.authenticateRequest({
      bearerToken: input.bearerToken,
      isLoopback: input.isLoopback,
      reqId,
    });
    if (!auth.ok) {
      return { status: auth.status, response: auth.response };
    }
    const { binding } = auth;

    // Any JSON-RPC notification (no id, or notifications/*) returns 202 Accepted with an empty body
    // per the MCP Streamable HTTP specification (2025-03-26 & 2025-06-18).
    if (!hasId || input.body.method.startsWith("notifications/")) {
      return {
        status: 202,
        response: null,
      };
    }

    switch (input.body.method) {
      case "initialize": {
        const requestedVersion = input.body.params?.protocolVersion;
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: {
              protocolVersion: negotiateProtocolVersion(requestedVersion),
              capabilities: { tools: {} },
              serverInfo: { name: "echo-orchestrator-mcp", version: "0.1.0" },
            },
          },
        };
      }

      case "ping":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: {},
          },
        };

      case "resources/list":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: { resources: [] },
          },
        };

      case "resources/templates/list":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: { resourceTemplates: [] },
          },
        };

      case "prompts/list":
        return {
          status: 200,
          response: {
            jsonrpc: "2.0",
            id: reqId,
            result: { prompts: [] },
          },
        };

      case "tools/list": {
        const tools = ECHO_MCP_TOOL_NAMES.filter((name) =>
          isToolAllowedForScope(binding.scope, name),
        ).map((name) => ({
          name,
          description: TOOL_DESCRIPTIONS[name],
          inputSchema: TOOL_INPUT_SCHEMAS[name],
          annotations: toolAnnotationsFor(name),
        }));
        return {
          status: 200,
          response: { jsonrpc: "2.0", id: reqId, result: { tools } },
        };
      }

      case "tools/call": {
        const params = input.body.params ?? {};
        const name = typeof params.name === "string" ? params.name : "";
        if (!name || !(ECHO_MCP_TOOL_NAMES as ReadonlyArray<string>).includes(name)) {
          return {
            status: 200,
            response: {
              jsonrpc: "2.0",
              id: reqId,
              error: {
                code: -32602,
                message: name ? `Unknown Echo MCP tool: ${name}` : 'Missing required "name" parameter.',
              },
            },
          };
        }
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
              result: {
                isError: true,
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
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
        `Invariant I7: Home orchestrator cannot mutate project work or edit widgets inline and may only call ${[...HOME_ALLOWED_TOOLS].join(", ")}.`,
      );
    }
    if (binding.scope === "widget" && !WIDGET_BUILDER_ALLOWED_TOOLS.has(toolName)) {
      throw new Error(
        `Invariant I7: Widget builder thread may only call ${[...WIDGET_BUILDER_ALLOWED_TOOLS].join(", ")}.`,
      );
    }
    if (binding.scope === "project") {
      if (toolName === "echo_route") {
        throw new Error("Only the Home orchestrator can call echo_route.");
      }
      if (PROJECT_DISALLOWED_TOOLS.has(toolName)) {
        throw new Error(
          `Invariant I7: Project orchestrator cannot edit widgets inline (${toolName}); call echo_build_widget instead.`,
        );
      }
    }

    if (binding.scope !== "widget") {
      const budget = this.dispatcher.recordToolCall(binding.echoProjectId);
      if (!budget.ok) {
        throw new Error(budget.reason ?? "Tool call budget exceeded for this wake.");
      }
    }

    const scopeIdentity =
      binding.scope === "widget"
        ? (binding.widgetSlug ?? "unknown")
        : (binding.echoProjectId ?? "home");
    const idempotencyKey =
      typeof args.idempotencyKey === "string" && args.idempotencyKey.trim().length > 0
        ? `${binding.scope}:${scopeIdentity}:${toolName}:${args.idempotencyKey}`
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
    const actor =
      binding.scope === "widget"
        ? `widget_builder:${binding.widgetSlug ?? "unknown"}`
        : `orchestrator:${binding.echoProjectId ?? "home"}`;
    const activeWake =
      binding.scope === "widget" ? null : this.dispatcher.getActiveWake(binding.echoProjectId);

    switch (toolName) {
      case "echo_get_context": {
        const snap = this.store.getSnapshot();
        if (binding.scope === "widget") {
          const widgetSlug = binding.widgetSlug ?? null;
          const widget = widgetSlug ? this.store.getWidgetBySlug(widgetSlug) : null;
          const boards = snap.boards.map((b) => ({
            id: b.id,
            slug: b.slug,
            title: b.title,
            echoProjectId: b.echoProjectId,
          }));
          return {
            scope: "widget",
            widgetSlug,
            widget: widget
              ? {
                  id: widget.id,
                  slug: widget.slug,
                  title: widget.manifest?.title ?? widget.slug,
                  status: widget.status,
                  manifest: widget.manifest,
                  gitCommitSha: widget.gitCommitSha,
                  builderThreadId: widget.builderThreadId ?? null,
                  pendingBoardId: widget.pendingBoardId ?? null,
                  buildPrompt: widget.buildPrompt ?? null,
                  updatedAt: widget.updatedAt,
                }
              : null,
            boards,
          };
        }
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

        const widgets = snap.widgets
          .filter((w) => w.kind === "custom")
          .map((w) => ({
            id: w.id,
            slug: w.slug,
            title: w.manifest?.title ?? w.slug,
            status: w.status,
            updatedAt: w.updatedAt,
          }));
        const boards = snap.boards
          .filter((b) => pid === null || b.echoProjectId === pid)
          .map((b) => ({
            id: b.id,
            slug: b.slug,
            title: b.title,
            echoProjectId: b.echoProjectId,
          }));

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
          widgets,
          boards,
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
          recommendation: sanitizeActionRecommendation(args.recommendation),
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
            args.recommendation === undefined
              ? existing.recommendation
              : sanitizeActionRecommendation(args.recommendation),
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

      case "echo_build_widget": {
        if (binding.scope !== "home" && binding.scope !== "project") {
          throw new Error("Only Home and Project orchestrators can call echo_build_widget.");
        }
        const prompt = requireNonEmptyString(args, "prompt");
        const rawSlug = args.slug === undefined ? undefined : requireNonEmptyString(args, "slug");
        if (rawSlug !== undefined) {
          if (isBuiltinWidgetSlug(rawSlug)) {
            throw new Error(`Built-in widget slug "${rawSlug}" is reserved and cannot be modified.`);
          }
          if (!WIDGET_SLUG_RE.test(rawSlug)) {
            throw new Error(
              `Invalid widget slug "${rawSlug}" (use lowercase letters, numbers, and hyphens).`,
            );
          }
        }
        const slug = rawSlug as WidgetSlug | undefined;
        const requestedBoardId =
          args.targetBoardId === undefined || args.targetBoardId === null
            ? null
            : (requireNonEmptyString(args, "targetBoardId") as BoardId);
        const placeOnHomeBoard = args.placeOnHomeBoard === true;

        if (requestedBoardId !== null) {
          const board = this.store.getBoard(requestedBoardId);
          if (!board) {
            throw new Error(`Board not found: "${requestedBoardId}".`);
          }
          if (binding.scope === "project" && board.echoProjectId !== binding.echoProjectId) {
            throw new Error(
              `Invariant I7: Board "${requestedBoardId}" is outside project scope "${binding.echoProjectId}".`,
            );
          }
        }
        if (binding.scope === "project" && placeOnHomeBoard) {
          throw new Error(
            `Invariant I7: Project orchestrator "${binding.echoProjectId}" cannot place widgets on the Home board.`,
          );
        }

        if (!this.startWidgetBuild) {
          throw new Error("Widget build launcher is not configured on this Echo server.");
        }
        const res = await this.startWidgetBuild({
          actor,
          prompt,
          ...(slug !== undefined ? { slug } : {}),
          ...(requestedBoardId !== null ? { targetBoardId: requestedBoardId } : {}),
          ...(placeOnHomeBoard ? { placeOnHomeBoard: true } : {}),
        });
        return {
          widgetId: res.widget.id,
          slug: res.widget.slug,
          status: res.widget.status,
          builderThreadId: res.threadId,
          settingsPath: `/settings/widgets/${res.widget.slug}`,
        };
      }

      case "echo_read_widget": {
        const slug = requireNonEmptyString(args, "slug") as WidgetSlug;
        this.requireWidgetScope(binding, slug);
        if (isBuiltinWidgetSlug(slug)) {
          throw new Error(
            `Built-in widget "${slug}" is not a custom widget and has no editable source files.`,
          );
        }
        if (!WIDGET_SLUG_RE.test(slug)) {
          throw new Error(
            `Invalid widget slug "${slug}" (use lowercase letters, numbers, and hyphens).`,
          );
        }
        const widget = this.store.getWidgetBySlug(slug);
        const files = this.widgetRepo ? this.widgetRepo.readFiles(slug) : {};
        if (!widget && Object.keys(files).length === 0) {
          throw new Error(`Custom widget not found: "${slug}".`);
        }
        return {
          widget: widget
            ? {
                id: widget.id,
                slug: widget.slug,
                title: widget.manifest?.title ?? widget.slug,
                status: widget.status,
                manifest: widget.manifest,
                gitCommitSha: widget.gitCommitSha,
                builderThreadId: widget.builderThreadId ?? null,
                pendingBoardId: widget.pendingBoardId ?? null,
                buildPrompt: widget.buildPrompt ?? null,
                updatedAt: widget.updatedAt,
              }
            : null,
          files,
        };
      }

      case "echo_upsert_widget": {
        const slug = requireNonEmptyString(args, "slug") as WidgetSlug;
        this.requireWidgetScope(binding, slug);
        if (isBuiltinWidgetSlug(slug)) {
          throw new Error(`Built-in widget slug "${slug}" is reserved and cannot be modified.`);
        }
        if (!WIDGET_SLUG_RE.test(slug)) {
          throw new Error(
            `Invalid widget slug "${slug}" (use lowercase letters, numbers, and hyphens).`,
          );
        }
        const commitMessage = requireNonEmptyString(args, "commitMessage");
        if (!args.files || typeof args.files !== "object" || Array.isArray(args.files)) {
          throw new Error('Invalid or missing required argument "files" (expected string map).');
        }
        const rawFiles = args.files as Record<string, unknown>;
        const files: Record<string, string> = {};
        for (const [filePath, content] of Object.entries(rawFiles)) {
          if (typeof content !== "string") {
            throw new Error(`Invalid content for widget file "${filePath}" (expected string).`);
          }
          files[filePath] = content;
        }
        if (typeof files["widget.json"] !== "string" || files["widget.json"].trim().length === 0) {
          throw new Error(
            'Widget files must include a non-empty "widget.json" manifest (use @echo/widget-sdk format, never raw HTML).',
          );
        }
        const hasEntrypoint = WIDGET_ENTRYPOINT_FILES.some(
          (name) => typeof files[name] === "string" && files[name].trim().length > 0,
        );
        if (!hasEntrypoint) {
          throw new Error(
            `Widget files must include an entrypoint (${WIDGET_ENTRYPOINT_FILES.join(", ")}) exporting defineWidget({ read, render }) from "@echo/widget-sdk", never raw HTML.`,
          );
        }

        const requestedBoardId =
          args.placeOnBoardId === undefined
            ? null
            : (requireNonEmptyString(args, "placeOnBoardId") as BoardId);
        const placeOnHomeBoard = args.placeOnHomeBoard === true;

        let explicitBoardId: BoardId | null = null;
        if (requestedBoardId !== null) {
          const board = this.store.getBoard(requestedBoardId);
          if (!board) {
            throw new Error(`Board not found: "${requestedBoardId}".`);
          }
          explicitBoardId = board.id;
        } else if (placeOnHomeBoard) {
          const homeBoards = this.store
            .getSnapshot()
            .boards.filter((b) => b.echoProjectId === null);
          const defaultHomeBoard =
            homeBoards.find((b) => b.slug === "board") ?? homeBoards[0] ?? null;
          if (defaultHomeBoard) {
            explicitBoardId = defaultHomeBoard.id;
          }
        }

        const existingBefore = this.store.getWidgetBySlug(slug);
        const hadCompletedBefore = Boolean(
          existingBefore &&
            existingBefore.gitCommitSha !== null &&
            existingBefore.status !== "building",
        );
        const pendingBoardId = existingBefore?.pendingBoardId ?? null;
        const targetBoardId: BoardId | null = explicitBoardId ?? pendingBoardId;

        const record = this.widgets.saveWidgetFiles({
          actor,
          slug,
          files,
          commitMessage,
        });

        const check = await this.widgets.checkWidget(slug).catch((err: unknown) => ({
          ok: false,
          errors: [err instanceof Error ? err.message : String(err)],
          warnings: [],
          sizesChecked: [] as ReadonlyArray<WidgetSize>,
        }));

        let refreshed = false;
        let refreshError: string | null = null;
        if (record.status === "ok" && check.ok) {
          const defaultSize: WidgetSize = record.manifest?.defaultSize ?? "l";
          const validSizes = new Set<WidgetSize>(record.manifest?.sizes ?? [defaultSize]);
          const sizesToRefreshSet = new Set<WidgetSize>([defaultSize]);
          const snapBeforePlace = this.store.getSnapshot();
          for (const bw of snapBeforePlace.boardWidgets) {
            if (
              bw.widgetId === record.id &&
              (!bw.hidden || bw.boardId === targetBoardId) &&
              validSizes.has(bw.size)
            ) {
              sizesToRefreshSet.add(bw.size);
            }
          }

          let allSucceeded = true;
          for (const size of sizesToRefreshSet) {
            const snapshot = await this.widgets
              .refreshWidget({
                actor,
                widgetId: record.id,
                size,
              })
              .catch((err: unknown) => {
                refreshError = err instanceof Error ? err.message : String(err);
                return null;
              });
            if (!snapshot || snapshot.error !== null) {
              allSucceeded = false;
              if (snapshot?.error) {
                refreshError = snapshot.error;
              }
            }
          }
          refreshed = allSucceeded;
        }

        const completed = record.status === "ok" && check.ok && refreshed;

        let placedOnBoardId: BoardId | null = null;
        let finalRecord = record;

        if (completed) {
          if (targetBoardId !== null && this.store.getBoard(targetBoardId) !== null) {
            const existingPlacement = this.store
              .getSnapshot()
              .boardWidgets.find(
                (bw) => bw.boardId === targetBoardId && bw.widgetId === record.id,
              );
            if (!existingPlacement) {
              this.store.placeBoardWidget(
                actor,
                targetBoardId,
                record.id,
                record.manifest?.defaultSize ?? "l",
              );
            } else if (existingPlacement.hidden) {
              this.store.updateBoardWidget(actor, existingPlacement.id, { hidden: false });
            }
            placedOnBoardId = targetBoardId;
          }
          if (finalRecord.pendingBoardId !== null && finalRecord.pendingBoardId !== undefined) {
            finalRecord = this.store.saveWidget(actor, {
              ...finalRecord,
              pendingBoardId: null,
              updatedAt: nowIso(),
            });
          }
        } else {
          // NEVER place on any board while incomplete!
          placedOnBoardId = null;
          if (!hadCompletedBefore && (record.status !== "needs_approval" || !check.ok)) {
            finalRecord = this.store.saveWidget(actor, {
              ...record,
              status: "building",
              pendingBoardId: pendingBoardId ?? explicitBoardId,
              updatedAt: nowIso(),
            });
          } else if (
            record.status === "needs_approval" &&
            check.ok &&
            pendingBoardId === null &&
            explicitBoardId !== null
          ) {
            finalRecord = this.store.saveWidget(actor, {
              ...record,
              pendingBoardId: explicitBoardId,
              updatedAt: nowIso(),
            });
          }
        }

        let validationErrors: ReadonlyArray<string> | null = null;
        if (record.status === "invalid") {
          validationErrors =
            check.errors.length > 0
              ? check.errors
              : [
                  'widget.json must match { schemaVersion: 1, id: "<slug>", title, description?, icon, sizes: ["s"|"l"|"xl"], defaultSize, refreshSeconds: >=30, capabilities: {} }.',
                ];
        }

        return {
          widgetId: finalRecord.id,
          slug: finalRecord.slug,
          status: finalRecord.status,
          completed,
          gitCommitSha: finalRecord.gitCommitSha,
          placedOnBoardId,
          refreshed,
          checkOk: check.ok,
          ...(check.ok ? {} : { checkErrors: check.errors }),
          ...(validationErrors !== null ? { validationErrors } : {}),
          ...(refreshError !== null ? { refreshError } : {}),
        };
      }

      case "echo_check_widget": {
        const slug = requireNonEmptyString(args, "slug") as WidgetSlug;
        this.requireWidgetScope(binding, slug);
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

  private requireWidgetScope(binding: OrchestratorTokenBinding, slug: WidgetSlug): WidgetSlug {
    if (binding.scope !== "widget" || !binding.widgetSlug) {
      throw new Error(
        "Invariant I7: Only a dedicated widget builder thread may read, edit, or check custom widgets directly.",
      );
    }
    if (slug !== binding.widgetSlug) {
      throw new Error(
        `Invariant I7: Widget builder thread is locked to "${binding.widgetSlug}" and cannot access "${slug}".`,
      );
    }
    return binding.widgetSlug;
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
  echo_build_widget: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description:
          "Clear description of the custom widget to create or the changes to make to an existing widget.",
      },
      slug: {
        type: "string",
        description:
          "Optional lowercase hyphenated slug of an existing custom widget to update, or a desired slug for a new widget.",
      },
      targetBoardId: {
        type: "string",
        description:
          "Optional board ID (from echo_get_context or the user's request) where the widget should appear automatically once its build completes.",
      },
      placeOnHomeBoard: {
        type: "boolean",
        description:
          "Home orchestrator only: set true to place the widget on the default Home board automatically once its build completes.",
      },
      ...IDEMPOTENCY_PROP,
    },
    required: ["prompt"],
  },
  echo_read_widget: {
    type: "object",
    properties: {
      slug: {
        type: "string",
        description: "Slug of the custom widget locked to this widget builder thread.",
      },
      ...IDEMPOTENCY_PROP,
    },
    required: ["slug"],
  },
  echo_upsert_widget: {
    type: "object",
    properties: {
      slug: {
        type: "string",
        description: "Lowercase hyphenated custom widget slug locked to this widget builder thread (e.g. 'fip-radio').",
      },
      files: {
        type: "object",
        description:
          "Map of relative filenames to UTF-8 contents. Must include 'widget.json' (WidgetManifest) and an entrypoint ('index.ts' exporting defineWidget({ read, render }) from '@echo/widget-sdk', NEVER raw HTML).",
        additionalProperties: { type: "string" },
      },
      commitMessage: {
        type: "string",
        description: "Short git commit message describing this widget update.",
      },
      placeOnBoardId: {
        type: "string",
        description:
          "Optional board ID to place or unhide the widget on once completed === true (overrides pendingBoardId).",
      },
      placeOnHomeBoard: {
        type: "boolean",
        description:
          "Optional: set true to place or unhide the widget on the default Home board once completed === true.",
      },
      ...IDEMPOTENCY_PROP,
    },
    required: ["slug", "files", "commitMessage"],
  },
  echo_check_widget: {
    type: "object",
    properties: {
      slug: {
        type: "string",
        description: "Slug of the custom widget locked to this widget builder thread to validate and dry-run across declared sizes.",
      },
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
  echo_get_context:
    "Read goals, checks, open Actions, policy, learned rules, budgets, managed threads, custom widgets, and boards in scope.",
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
  echo_build_widget:
    "Launch or message a custom widget's dedicated Widget Builder thread to create or update the widget. Returns /settings/widgets/<slug>; the widget appears on the target board automatically once its build completes.",
  echo_read_widget:
    "Widget builder only: read this custom widget's metadata and source files (widget.json, index.ts, helpers) before modifying it.",
  echo_upsert_widget:
    "Widget builder only: save this custom @echo/widget-sdk widget (widget.json + index.ts, NEVER raw HTML) in Echo's git-backed repository, validate all declared sizes, refresh its live snapshot, and auto-place it onto its target board ONLY when completed === true.",
  echo_check_widget:
    "Widget builder only: validate widget.json and dry-run this custom @echo/widget-sdk widget across all declared sizes (s/l/xl).",
  echo_route: "Home orchestrator only: forward a user request to a specific project orchestrator.",
};
