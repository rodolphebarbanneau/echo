import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Path from "node:path";
import type { EchoProjectId, ThreadId, WidgetSlug } from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import { isBuiltinWidgetSlug, type EchoStore } from "../persistence/EchoStore.ts";
import {
  buildHomeOrchestratorBrief,
  buildProjectOrchestratorBrief,
  buildWidgetBuilderBrief,
} from "./prompts.ts";

export interface OrchestratorTokenBinding {
  readonly token: string;
  readonly scope: "home" | "project" | "widget";
  readonly echoProjectId: EchoProjectId | null;
  readonly widgetSlug?: WidgetSlug | null;
  readonly workspacePath: string;
}

const LOCKED_CLAUDE_SETTINGS = {
  enableAllProjectMcpServers: true,
  permissions: {
    disableBypassPermissionsMode: "disable",
    disableAutoMode: "disable",
    allow: ["mcp__echo__*"],
    deny: [
      "Bash(*)",
      "Edit(*)",
      "Write(*)",
      "MultiEdit(*)",
      "NotebookEdit(*)",
      "WebFetch(*)",
      "WebSearch(*)",
      "Read(*)",
      "Glob(*)",
      "Grep(*)",
      "LS(*)",
      "Agent(*)",
      "Task(*)",
    ],
  },
} as const;

const WIDGET_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function writeLockedWorkspaceFiles(workspacePath: string, briefContent: string): void {
  Fs.mkdirSync(workspacePath, { recursive: true });

  // Write standing brief for Claude (CLAUDE.md), Codex/OpenCode (AGENTS.md), and Gemini (GEMINI.md)
  Fs.writeFileSync(Path.join(workspacePath, "CLAUDE.md"), briefContent, "utf8");
  Fs.writeFileSync(Path.join(workspacePath, "AGENTS.md"), briefContent, "utf8");
  Fs.writeFileSync(Path.join(workspacePath, "GEMINI.md"), briefContent, "utf8");

  // Provider-side hard tool & permission mode restrictions (Spec 5.3, Control C1):
  // Disable full-access / auto bypass modes and deny all host shell, file, search, web, and subagent tools.
  const claudeDir = Path.join(workspacePath, ".claude");
  Fs.mkdirSync(claudeDir, { recursive: true });
  Fs.writeFileSync(
    Path.join(claudeDir, "settings.local.json"),
    JSON.stringify(LOCKED_CLAUDE_SETTINGS, null, 2),
    "utf8",
  );
}

interface ThreadRotationMeta {
  readonly threadId: ThreadId;
  readonly createdAtMs: number;
  turns: number;
}

const ROTATION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours (Spec 5.3)
const ROTATION_MAX_TURNS = 24; // proxy for ~60% context budget

function hashMcpToken(token: string): string {
  return Crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Manages Master-side orchestrator workspaces, standing briefs, restricted provider
 * tool permissions, per-project MCP bearer tokens (I7, I10), and thread rotation (Spec 5.3).
 */
export class OrchestratorThreads {
  private readonly host: EchoHost;
  private readonly store: EchoStore;
  private readonly tokensByScope = new Map<string, OrchestratorTokenBinding>();
  private readonly tokensByHash = new Map<string, OrchestratorTokenBinding>();
  private readonly pendingWorkspaceInits = new Map<string, Promise<OrchestratorTokenBinding>>();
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
    if (!bearerToken) return null;
    return this.tokensByHash.get(hashMcpToken(bearerToken)) ?? null;
  }

  /** Returns all known internal Echo thread IDs (Home/Project orchestrators + custom widget builder threads) so Echo isolates them from worker thread lists & Actions (Spec 6.1). */
  listOrchestratorThreadIds(): ReadonlySet<ThreadId> {
    const ids = new Set<ThreadId>();
    if (this.homeThreadId) ids.add(this.homeThreadId);
    for (const project of this.store.listProjects()) {
      if (project.orchestratorThreadId) {
        ids.add(project.orchestratorThreadId);
      }
    }
    for (const widget of this.store.getSnapshot().widgets) {
      if (widget.builderThreadId) {
        ids.add(widget.builderThreadId);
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

    const briefContent =
      echoProjectId === null
        ? buildHomeOrchestratorBrief()
        : buildProjectOrchestratorBrief({
            projectName: this.store.getProject(echoProjectId)?.name ?? echoProjectId,
            echoProjectId,
          });

    writeLockedWorkspaceFiles(workspacePath, briefContent);

    if (existing) {
      return existing;
    }

    const inFlight = this.pendingWorkspaceInits.get(key);
    if (inFlight) {
      return inFlight;
    }

    const initPromise = (async (): Promise<OrchestratorTokenBinding> => {
      const token = `echo_mcp_${Crypto.randomBytes(24).toString("hex")}`;
      const tokenHash = hashMcpToken(token);
      const binding: OrchestratorTokenBinding = {
        token,
        scope: echoProjectId === null ? "home" : "project",
        echoProjectId,
        widgetSlug: null,
        workspacePath,
      };
      const project = echoProjectId === null ? null : this.store.getProject(echoProjectId);
      const title =
        echoProjectId === null
          ? "Echo Home Orchestrator"
          : `Echo Orchestrator - ${project?.name ?? echoProjectId}`;
      const existingThreadId =
        echoProjectId === null ? this.getHomeThreadId() : (project?.orchestratorThreadId ?? null);

      // Register token digest before calling host so any immediate probe succeeds;
      // commit tokensByScope only after host registration completes so transient failures retry cleanly.
      this.tokensByHash.set(tokenHash, binding);
      const mcpUrl = `${this.host.masterLoopbackUrl.replace(/\/+$/, "")}/api/echo/mcp`;
      try {
        await this.host.registerOrchestratorMcp({
          workspacePath,
          mcpUrl,
          bearerToken: token,
          title,
          existingThreadId,
        });
      } catch (err) {
        this.tokensByHash.delete(tokenHash);
        throw err;
      }
      this.tokensByScope.set(key, binding);
      return binding;
    })();

    this.pendingWorkspaceInits.set(key, initPromise);
    try {
      return await initPromise;
    } finally {
      if (this.pendingWorkspaceInits.get(key) === initPromise) {
        this.pendingWorkspaceInits.delete(key);
      }
    }
  }

  /**
   * Ensures `<echo-home>/widget-builders/<slug>/` exists with a dedicated widget builder brief,
   * locked `.claude/settings.local.json`, and a dedicated widget-scoped MCP bearer token (I7, I10).
   */
  async ensureWidgetBuilderWorkspace(
    slug: WidgetSlug,
    meta?: {
      readonly title?: string | null;
      readonly targetBoardLabel?: string | null;
    },
  ): Promise<OrchestratorTokenBinding> {
    if (isBuiltinWidgetSlug(slug) || !WIDGET_SLUG_RE.test(slug)) {
      throw new Error(`Invalid or reserved widget slug for builder workspace: "${slug}".`);
    }
    const key = `widget:${slug}`;
    const existing = this.tokensByScope.get(key);
    const workspacePath = Path.join(this.host.echoHome, "widget-builders", slug);

    const briefContent = buildWidgetBuilderBrief({
      slug,
      ...(meta?.title !== undefined ? { title: meta.title } : {}),
      ...(meta?.targetBoardLabel !== undefined ? { targetBoardLabel: meta.targetBoardLabel } : {}),
    });

    writeLockedWorkspaceFiles(workspacePath, briefContent);

    if (existing) {
      return existing;
    }

    const inFlight = this.pendingWorkspaceInits.get(key);
    if (inFlight) {
      return inFlight;
    }

    const initPromise = (async (): Promise<OrchestratorTokenBinding> => {
      const token = `echo_mcp_${Crypto.randomBytes(24).toString("hex")}`;
      const tokenHash = hashMcpToken(token);
      const binding: OrchestratorTokenBinding = {
        token,
        scope: "widget",
        echoProjectId: null,
        widgetSlug: slug,
        workspacePath,
      };
      const existingWidget = this.store.getWidgetBySlug(slug);
      const displayTitle = meta?.title?.trim() || existingWidget?.manifest?.title || slug;
      const title = `Widget · ${displayTitle}`;
      const existingThreadId = existingWidget?.builderThreadId ?? null;

      this.tokensByHash.set(tokenHash, binding);
      const mcpUrl = `${this.host.masterLoopbackUrl.replace(/\/+$/, "")}/api/echo/mcp`;
      try {
        await this.host.registerOrchestratorMcp({
          workspacePath,
          mcpUrl,
          bearerToken: token,
          title,
          existingThreadId,
        });
      } catch (err) {
        this.tokensByHash.delete(tokenHash);
        throw err;
      }
      this.tokensByScope.set(key, binding);
      return binding;
    })();

    this.pendingWorkspaceInits.set(key, initPromise);
    try {
      return await initPromise;
    } finally {
      if (this.pendingWorkspaceInits.get(key) === initPromise) {
        this.pendingWorkspaceInits.delete(key);
      }
    }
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
