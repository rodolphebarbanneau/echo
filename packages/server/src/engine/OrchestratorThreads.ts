import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type { EchoProjectId, ThreadId } from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { EchoStore } from "../persistence/EchoStore.ts";
import { buildHomeOrchestratorBrief, buildProjectOrchestratorBrief } from "./prompts.ts";

export interface OrchestratorTokenBinding {
  readonly token: string;
  readonly scope: "home" | "project";
  readonly echoProjectId: EchoProjectId | null;
  readonly workspacePath: string;
}

interface ThreadRotationMeta {
  readonly threadId: ThreadId;
  readonly createdAtMs: number;
  turns: number;
}

const ROTATION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours (Spec 5.3)
const ROTATION_MAX_TURNS = 24; // proxy for ~60% context budget

/**
 * Manages Master-side orchestrator workspaces, standing briefs, restricted provider
 * tool permissions, per-project MCP bearer tokens (I7, I10), and thread rotation (Spec 5.3).
 */
export class OrchestratorThreads {
  private readonly host: EchoHost;
  private readonly store: EchoStore;
  private readonly tokensByScope = new Map<string, OrchestratorTokenBinding>();
  private readonly tokensByValue = new Map<string, OrchestratorTokenBinding>();
  private readonly rotationState = new Map<string, ThreadRotationMeta>();
  private homeThreadId: ThreadId | null = null;

  constructor(host: EchoHost, store: EchoStore) {
    this.host = host;
    this.store = store;
    this.homeThreadId = this.store.getHomeOrchestratorThreadId();
  }

  getHomeThreadId(): ThreadId | null {
    if (this.homeThreadId === null) {
      this.homeThreadId = this.store.getHomeOrchestratorThreadId();
    }
    return this.homeThreadId;
  }

  setHomeThreadId(threadId: ThreadId, actor = "system:orchestrator"): void {
    this.homeThreadId = threadId;
    const existing = this.rotationState.get("home");
    if (!existing || existing.threadId !== threadId) {
      this.rotationState.set("home", { threadId, createdAtMs: Date.now(), turns: 0 });
    }
    if (this.store.getHomeOrchestratorThreadId() !== threadId) {
      this.store.setHomeOrchestratorThreadId(actor, threadId);
    }
  }

  setThreadId(echoProjectId: EchoProjectId | null, threadId: ThreadId, actor = "system:orchestrator"): void {
    if (echoProjectId === null) {
      this.setHomeThreadId(threadId, actor);
      return;
    }
    const existing = this.rotationState.get(echoProjectId);
    if (!existing || existing.threadId !== threadId) {
      this.rotationState.set(echoProjectId, { threadId, createdAtMs: Date.now(), turns: 0 });
    }
    const project = this.store.getProject(echoProjectId);
    if (project && project.orchestratorThreadId !== threadId) {
      this.store.updateProject(actor, echoProjectId, { orchestratorThreadId: threadId });
    }
  }

  /** Resolves a bearer token sent to `/api/echo/mcp` into its locked project scope (I7). */
  resolveMcpToken(bearerToken: string): OrchestratorTokenBinding | null {
    return this.tokensByValue.get(bearerToken) ?? null;
  }

  /** Returns all known orchestrator thread IDs so EchoSidebar can hide them from work thread lists (Spec 6.1). */
  listOrchestratorThreadIds(): ReadonlySet<ThreadId> {
    const ids = new Set<ThreadId>();
    if (this.homeThreadId) ids.add(this.homeThreadId);
    for (const project of this.store.listProjects()) {
      if (project.orchestratorThreadId) {
        ids.add(project.orchestratorThreadId);
      }
    }
    return ids;
  }

  /**
   * Ensures `<echo-home>/orchestrators/<scope>/` exists with standing brief,
   * restricted provider permission files (no shell/file writes/network),
   * and a freshly registered per-project MCP token in Master settings (I10).
   */
  async ensureOrchestratorWorkspace(
    echoProjectId: EchoProjectId | null,
  ): Promise<OrchestratorTokenBinding> {
    const key = echoProjectId ?? "home";
    const existing = this.tokensByScope.get(key);
    const workspacePath = Path.join(this.host.echoHome, "orchestrators", key);
    Fs.mkdirSync(workspacePath, { recursive: true });

    const briefContent =
      echoProjectId === null
        ? buildHomeOrchestratorBrief()
        : buildProjectOrchestratorBrief({
            projectName: this.store.getProject(echoProjectId)?.name ?? echoProjectId,
            echoProjectId,
          });

    // Write standing brief for Claude (CLAUDE.md), Codex/OpenCode (AGENTS.md), and Gemini (GEMINI.md)
    Fs.writeFileSync(Path.join(workspacePath, "CLAUDE.md"), briefContent, "utf8");
    Fs.writeFileSync(Path.join(workspacePath, "AGENTS.md"), briefContent, "utf8");
    Fs.writeFileSync(Path.join(workspacePath, "GEMINI.md"), briefContent, "utf8");

    // Provider-side hard tool restrictions: deny Bash, Edit, Write, WebFetch, WebSearch (Spec 5.3)
    const claudeDir = Path.join(workspacePath, ".claude");
    Fs.mkdirSync(claudeDir, { recursive: true });
    Fs.writeFileSync(
      Path.join(claudeDir, "settings.local.json"),
      JSON.stringify(
        {
          enableAllProjectMcpServers: true,
          permissions: {
            allow: ["mcp__echo__*"],
            deny: ["Bash(*)", "Edit(*)", "Write(*)", "MultiEdit(*)", "WebFetch(*)", "WebSearch(*)"],
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    if (existing) {
      return existing;
    }

    const token = `echo_mcp_${Crypto.randomBytes(24).toString("hex")}`;
    const binding: OrchestratorTokenBinding = {
      token,
      scope: echoProjectId === null ? "home" : "project",
      echoProjectId,
      workspacePath,
    };
    this.tokensByScope.set(key, binding);
    this.tokensByValue.set(token, binding);

    const mcpUrl = `${this.host.masterLoopbackUrl.replace(/\/+$/, "")}/api/echo/mcp`;
    await this.host.registerOrchestratorMcp({
      workspacePath,
      mcpUrl,
      bearerToken: token,
    });

    return binding;
  }

  /**
   * Returns the active orchestrator thread ID for a project (or null if it needs creation/rotation).
   * Rotates after 24h or when turn budget hits ~60% context (Spec 5.3).
   */
  getActiveThreadIdOrRotate(echoProjectId: EchoProjectId | null, nowMs = Date.now()): ThreadId | null {
    const key = echoProjectId ?? "home";
    const meta = this.rotationState.get(key);
    const storedId =
      echoProjectId === null
        ? this.getHomeThreadId()
        : (this.store.getProject(echoProjectId)?.orchestratorThreadId ?? null);

    if (!storedId) return null;
    if (!meta || meta.threadId !== storedId) {
      this.rotationState.set(key, { threadId: storedId, createdAtMs: nowMs, turns: 0 });
      return storedId;
    }
    if (nowMs - meta.createdAtMs >= ROTATION_MAX_AGE_MS || meta.turns >= ROTATION_MAX_TURNS) {
      this.rotationState.delete(key);
      return null;
    }
    return storedId;
  }

  recordWakeDelivered(echoProjectId: EchoProjectId | null, threadId: ThreadId): void {
    const key = echoProjectId ?? "home";
    const meta = this.rotationState.get(key);
    if (meta && meta.threadId === threadId) {
      meta.turns += 1;
    } else {
      this.rotationState.set(key, { threadId, createdAtMs: Date.now(), turns: 1 });
    }
    if (echoProjectId === null) {
      this.homeThreadId = threadId;
      if (this.store.getHomeOrchestratorThreadId() !== threadId) {
        this.store.setHomeOrchestratorThreadId("system:orchestrator", threadId);
      }
    } else {
      const project = this.store.getProject(echoProjectId);
      if (project && project.orchestratorThreadId !== threadId) {
        this.store.updateProject("system:orchestrator", echoProjectId, {
          orchestratorThreadId: threadId,
        });
      }
    }
  }
}
