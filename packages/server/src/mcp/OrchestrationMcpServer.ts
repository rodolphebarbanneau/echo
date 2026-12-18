import { WorkerOperations, isWorkerOperation } from "./WorkerOperations.ts";
import { redactCredentials } from "../redaction.ts";
import { requireBuilderAccess } from "../widgets/builderScope.ts";
import {
  ECHO_MCP_TOOL_NAMES,
  ECHO_SERVER_VERSION,
  type ActionId,
  type McpToolName,
  type RunId,
  type EffectId,
} from "@echo/contracts";
import { proposalReceipt } from "../engine/ActionProposals.ts";
import type {
  OrchestratorThreads,
  OrchestratorTokenBinding,
} from "../engine/OrchestratorThreads.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { MAX_MCP_RESULT_BYTES, enforceMcpByteBudget } from "./mcpResponseBudget.ts";
import {
  requireNonEmptyString,
  type ToolCall,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";
import {
  READ_ONLY_ECHO_MCP_TOOLS,
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  toolAnnotationsFor,
} from "./toolCatalog.ts";
import { createInspectionTools } from "./inspectionTools.ts";
import { createPublicGitHubTools } from "./publicGitHubTools.ts";
import { createIssueDraftTools, issueDraftReplayOutcome } from "./issueDraftTools.ts";
import { createContextTools } from "./contextTools.ts";
import { createWorkerInboxTools } from "./workerInboxTools.ts";
import { createRouteTools } from "./routeTools.ts";
import { createProposalTools } from "./proposalTools.ts";
import { createWorkerEffectTools } from "./workerEffectTools.ts";
import { createWidgetTools } from "./widgetTools.ts";
import {
  assertToolAccess,
  clarificationTool,
  isToolName,
  isToolAllowedForScope,
} from "./toolAccess.ts";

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

const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

const DEFAULT_MCP_PROTOCOL_VERSION = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as ReadonlyArray<string>).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

/** Authenticates loopback requests and applies session, scope, budget and replay checks before dispatch. */
export class OrchestrationMcpServer {
  private readonly store: OrchestrationStore;
  readonly operations: WorkerOperations;
  private readonly threads: OrchestratorThreads;
  private readonly dispatcher: WakeDispatcher;
  private readonly handlers: ToolHandlers;
  // Revoking a workspace also retires its cached replies, even if its slug is reused.
  private readonly idempotencyCache = new WeakMap<
    OrchestratorTokenBinding,
    Map<string, { digest: string; value: Promise<unknown>; settled: boolean }>
  >();

  constructor(deps: ToolServices) {
    this.store = deps.store;
    this.operations = new WorkerOperations(deps.store, deps.dispatcher, deps.executor);
    this.threads = deps.threads;
    this.dispatcher = deps.dispatcher;
    this.handlers = {
      ...createContextTools(deps),
      ...createInspectionTools(deps),
      ...createPublicGitHubTools(deps),
      ...createIssueDraftTools(deps),
      ...createWorkerInboxTools(deps, this.operations),
      ...createRouteTools(deps),
      ...createProposalTools(deps),
      ...createWorkerEffectTools(deps),
      ...createWidgetTools(deps),
    };
  }
  /**
   * Authenticates a loopback-only Streamable HTTP MCP request before protocol dispatch.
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
    if (!binding?.session) {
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
              serverInfo: { name: "echo-orchestrator-mcp", version: ECHO_SERVER_VERSION },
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
        const tools = ECHO_MCP_TOOL_NAMES.filter(
          (name) =>
            isToolAllowedForScope(binding.scope, name) &&
            (!binding.session?.clarification || clarificationTool(name)),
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
        if (!name || !isToolName(name)) {
          return {
            status: 200,
            response: {
              jsonrpc: "2.0",
              id: reqId,
              error: {
                code: -32602,
                message: name
                  ? `Unknown Echo MCP tool: ${name}`
                  : 'Missing required "name" parameter.',
              },
            },
          };
        }
        const args =
          params.arguments &&
          typeof params.arguments === "object" &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const result = await this.callTool(binding, name, args);
          const bounded = enforceMcpByteBudget(result, MAX_MCP_RESULT_BYTES);
          return {
            status: 200,
            response: {
              jsonrpc: "2.0",
              id: reqId,
              result: {
                content: [{ type: "text", text: bounded.serialized }],
                structuredContent: bounded.value,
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
                content: [
                  {
                    type: "text",
                    text: redactCredentials(err instanceof Error ? err.message : String(err)),
                  },
                ],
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
    const builderSpace =
      binding.scope === "widget" && binding.widgetSlug
        ? requireBuilderAccess(this.store, binding.widgetSlug)
        : null;
    const activeRunId = binding.session
      ? await this.threads.requireActiveTurn(binding, builderSpace)
      : undefined;
    if (
      binding.scope === "widget" &&
      binding.widgetSlug &&
      binding.session &&
      builderSpace !== requireBuilderAccess(this.store, binding.widgetSlug)
    )
      throw new Error("Scope violation: Widget access changed during the request.");
    if (!isToolName(toolName)) throw new Error("Unknown Echo MCP tool: " + toolName);
    assertToolAccess(binding, toolName);
    if (this.store.automationPause && !READ_ONLY_ECHO_MCP_TOOLS.has(toolName))
      throw new Error("Automation is paused. Do not retry until the user resumes work.");
    if (
      binding.scope === "space" &&
      (!binding.spaceId || this.store.getSpace(binding.spaceId)?.status !== "active")
    )
      throw new Error("Cannot use tools for a missing or archived Space.");

    const explicitKey = typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim() : "";
    const key =
      explicitKey ||
      (isWorkerOperation(toolName) && args.resultId && args.itemId
        ? "task:" + sha256Hex(canonicalJson([args.resultId, args.itemId]))
        : "");
    const digest = key ? sha256Hex(canonicalJson(args)) : "";
    const idempotencyKey = key ? `${toolName}:${key}` : null;
    let cache = this.idempotencyCache.get(binding);
    if (idempotencyKey) {
      const cached = cache?.get(idempotencyKey);
      if (cached && cached.digest !== digest)
        throw new Error("This idempotency key was already used for a different request.");
      if (cached) {
        if (toolName === "echo_prepare_issue" && cached.settled) {
          const priorValue = (await cached.value) as { actionId?: ActionId };
          const action = priorValue.actionId
            ? this.store.actions.getAction(priorValue.actionId)
            : null;
          if (!action || action.spaceId !== binding.spaceId)
            throw new Error("This issue draft is no longer available.");
          return issueDraftReplayOutcome(action, this.store);
        }
        return cached.value;
      }
    }

    if (binding.scope !== "widget" && !binding.session?.clarification) {
      const budget = this.dispatcher.recordToolCall(binding.spaceId, activeRunId);
      if (!budget.ok) {
        throw new Error(budget.reason ?? "Tool call budget exceeded for this wake.");
      }
    }

    const durable =
      idempotencyKey &&
      binding.scope !== "widget" &&
      !READ_ONLY_ECHO_MCP_TOOLS.has(toolName) &&
      !isWorkerOperation(toolName);
    const cacheScope = "mcp:" + (binding.spaceId ?? "root");
    if (durable) {
      const prior = this.store.mutations.getCachedMutation<{ digest: string; value: unknown }>(
        key,
        toolName,
        cacheScope,
      );
      if (prior) {
        if (prior.digest !== digest)
          throw new Error("This idempotency key was already used for a different request.");
        if (toolName === "echo_create_action" || toolName === "echo_update_action") {
          const receipt = prior.value as { actionId: ActionId; status: string };
          const action = this.store.actions.getAction(receipt.actionId);
          if (!action || action.spaceId !== binding.spaceId)
            throw new Error("This decision is no longer available in this Space.");
          return {
            actionId: action.id,
            status: action.status,
            ...(action.reviewRevision && { reviewRevision: action.reviewRevision }),
            ...(receipt.status !== action.status && { statusAtCommit: receipt.status }),
          };
        }
        if (toolName === "echo_request_assistance") {
          // A retry identifies the same offer, even after it expires or is replaced.
          const action = this.store.actions.getAction(
            (prior.value as { actionId: ActionId }).actionId,
          );
          if (!action || action.spaceId !== binding.spaceId)
            throw new Error("This assistance request is no longer available.");
          return proposalReceipt(action);
        }
        if (toolName === "echo_prepare_issue") {
          const action = this.store.actions.getAction(
            (prior.value as { actionId: ActionId }).actionId,
          );
          if (!action || action.spaceId !== binding.spaceId)
            throw new Error("This issue draft is no longer available.");
          return issueDraftReplayOutcome(action, this.store);
        }
        return prior.value;
      }
    }
    const space = binding.spaceId;
    const source =
      space && isWorkerOperation(toolName) && (args.resultId || args.itemId)
        ? () => {
            const resultId = requireNonEmptyString(args, "resultId");
            // Validate read access even when replaying an already accepted operation.
            this.dispatcher.inbox.read(space, resultId);
            return () =>
              this.dispatcher.inbox.operationSource(
                space,
                resultId,
                requireNonEmptyString(args, "itemId"),
              );
          }
        : undefined;
    const { commit, complete } = this.store.mutation(
      durable
        ? (value) =>
            this.store.mutations.saveCachedMutation(key, toolName, cacheScope, { digest, value })
        : undefined,
    );
    const result =
      binding.spaceId && isWorkerOperation(toolName)
        ? this.operations.run(
            binding.spaceId,
            toolName,
            key,
            this.dispatcher.getActiveWake(binding.spaceId, activeRunId)?.id ?? null,
            (id) => this.executeTool(binding, toolName, args, commit, id, activeRunId),
            digest,
            source?.(),
          )
        : this.executeTool(binding, toolName, args, commit, undefined, activeRunId);
    if (!idempotencyKey) return result;
    if (!cache) {
      cache = new Map();
      this.idempotencyCache.set(binding, cache);
    }
    const entry = { digest, value: result, settled: false };
    cache.set(idempotencyKey, entry);
    try {
      const value = await result;
      complete(value);
      // Only a completed widget write needs an in-process replay. Reads may go
      // stale and durable operations already have their own receipts.
      if (binding.scope === "widget" && !READ_ONLY_ECHO_MCP_TOOLS.has(toolName)) {
        entry.settled = true;
        for (const [oldKey, old] of cache) {
          if (cache.size <= 64) break;
          if (old.settled) cache.delete(oldKey);
        }
      }
      return value;
    } finally {
      if (!entry.settled) cache.delete(idempotencyKey);
    }
  }

  private async executeTool(
    binding: OrchestratorTokenBinding,
    toolName: McpToolName,
    args: Record<string, unknown>,
    commit: ToolCall["commit"],
    operationId?: EffectId,
    activeRunId?: RunId,
  ): Promise<unknown> {
    const actor =
      binding.scope === "widget"
        ? `widget_builder:${binding.widgetSlug ?? "unknown"}`
        : `orchestrator:${binding.spaceId ?? "root"}`;
    const activeWake =
      binding.scope === "widget"
        ? null
        : this.dispatcher.getActiveWake(binding.spaceId, activeRunId);

    return this.handlers[toolName]({
      actor,
      binding,
      args,
      operationId,
      activeRunId,
      activeWake,
      commit,
    });
  }
}
