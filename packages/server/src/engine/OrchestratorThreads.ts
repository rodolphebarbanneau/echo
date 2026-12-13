// oxlint-disable effecttsgo/node-builtin-import -- MCP workspaces require native path checks and synchronous, private token files.
import { epochMillis } from "../time.ts";
import * as Crypto from "node:crypto";
import * as Fs from "node:fs";
import * as Path from "node:path";
import {
  orchestratorTitle,
  widgetBuilderTitle,
  widgetDisplayTitle,
  type Space,
  type SpaceId,
  type ThreadId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import { isBuiltinWidgetSlug, type OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import {
  buildRootOrchestratorBrief,
  buildSpaceOrchestratorBrief,
  buildWidgetBuilderBrief,
} from "./prompts.ts";

export interface OrchestratorTokenBinding {
  readonly token: string;
  readonly scope: "root" | "space" | "widget";
  readonly spaceId: SpaceId | null;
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

/** Space IDs must resolve to a single workspace, distinct from Root on every filesystem. */
export function isSpaceWorkspaceId(id: string): boolean {
  return /^[a-zA-Z0-9_-]+$/u.test(id) && id.toLowerCase() !== "root";
}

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

type WorkspaceKey = SpaceId | null | `widget:${string}`;

interface WorkspaceRegistration {
  readonly binding: OrchestratorTokenBinding;
  title: string;
  pendingTitle?: Promise<void>;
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
 * tool permissions, per-space MCP bearer tokens (I7, I10), and thread rotation (Spec 5.3).
 */
export class OrchestratorThreads {
  private readonly host: EchoHost;
  private readonly store: OrchestrationStore;
  private readonly workspaces = new Map<WorkspaceKey, WorkspaceRegistration>();
  private readonly tokensByHash = new Map<string, OrchestratorTokenBinding>();
  private readonly pendingWorkspaceInits = new Map<
    WorkspaceKey,
    Promise<OrchestratorTokenBinding>
  >();
  private readonly rotationState = new Map<SpaceId | null, ThreadRotationMeta>();

  constructor(host: EchoHost, store: OrchestrationStore) {
    this.host = host;
    this.store = store;
  }

  getRootThreadId(): ThreadId | null {
    return this.store.getRootOrchestratorThreadId();
  }

  setRootThreadId(threadId: ThreadId, actor = "system:orchestrator"): void {
    const existing = this.rotationState.get(null);
    if (!existing || existing.threadId !== threadId) {
      this.rotationState.set(null, { threadId, createdAtMs: epochMillis(), turns: 0 });
    }
    if (this.store.getRootOrchestratorThreadId() !== threadId) {
      this.store.setRootOrchestratorThreadId(actor, threadId);
    }
  }

  setThreadId(spaceId: SpaceId | null, threadId: ThreadId, actor = "system:orchestrator"): void {
    if (spaceId === null) {
      this.setRootThreadId(threadId, actor);
      return;
    }
    const existing = this.rotationState.get(spaceId);
    if (!existing || existing.threadId !== threadId) {
      this.rotationState.set(spaceId, { threadId, createdAtMs: epochMillis(), turns: 0 });
    }
    const space = this.store.getSpace(spaceId);
    if (space && space.orchestratorThreadId !== threadId) {
      this.store.updateSpace(actor, spaceId, { orchestratorThreadId: threadId });
    }
  }

  /** Resolves a bearer token sent to `/api/echo/mcp` into its locked space scope (I7). */
  resolveMcpToken(bearerToken: string): OrchestratorTokenBinding | null {
    if (!bearerToken) return null;
    return this.tokensByHash.get(hashMcpToken(bearerToken)) ?? null;
  }

  /** Revoke registered and still-registering workspaces without deleting the user's T3 threads. */
  revokeWorkspace(scope: { spaceId: SpaceId } | { widgetSlug: WidgetSlug }): void {
    const key: WorkspaceKey = "widgetSlug" in scope ? `widget:${scope.widgetSlug}` : scope.spaceId;
    if ("spaceId" in scope) this.rotationState.delete(scope.spaceId);
    this.workspaces.delete(key);
    this.pendingWorkspaceInits.delete(key);
    for (const [hash, binding] of this.tokensByHash) {
      if (
        "widgetSlug" in scope
          ? binding.widgetSlug === scope.widgetSlug
          : binding.spaceId === scope.spaceId
      ) {
        this.tokensByHash.delete(hash);
      }
    }
  }

  // A Space rename or the first widget manifest can change both native titles
  // while a token is in use. Keep the token and serialize writes per workspace.
  private async syncTitle(
    key: WorkspaceKey,
    title: string,
    existingThreadId: ThreadId | null,
  ): Promise<void> {
    const sync = this.host.syncInternalThreadTitle;
    const entry = this.workspaces.get(key);
    if (!sync || !entry || (!entry.pendingTitle && entry.title === title)) return;
    const update = (entry.pendingTitle ?? Promise.resolve())
      .then(async () => {
        if (this.workspaces.get(key) !== entry || entry.title === title) return;
        await sync({ workspacePath: entry.binding.workspacePath, title, existingThreadId });
        entry.title = title;
      })
      .catch(() => {
        // The Echo edit is committed. Leave the old title cached so the next open retries.
      });
    entry.pendingTitle = update;
    await update;
    if (entry.pendingTitle === update) delete entry.pendingTitle;
  }

  async syncSpaceTitle(space: Space): Promise<void> {
    if (space.status !== "active") return;
    const pending = this.pendingWorkspaceInits.get(space.id);
    if (pending) await pending.catch(() => undefined);
    const entry = this.workspaces.get(space.id);
    if (!entry || this.store.getSpace(space.id)?.name !== space.name) return;
    writeLockedWorkspaceFiles(
      entry.binding.workspacePath,
      buildSpaceOrchestratorBrief({ spaceName: space.name, spaceId: space.id }),
    );
    await this.syncTitle(space.id, orchestratorTitle(space.name), space.orchestratorThreadId);
  }

  async syncWidgetBuilderTitle(widget: WidgetRecord): Promise<void> {
    if (widget.kind !== "custom") return;
    await this.syncTitle(
      `widget:${widget.slug}`,
      widgetBuilderTitle(widgetDisplayTitle(widget)),
      widget.builderThreadId ?? null,
    );
  }

  /** Returns all known internal Echo thread IDs (Root/Space orchestrators + custom widget builder threads) so Echo isolates them from worker thread lists & Actions (Spec 6.1). */
  listOrchestratorThreadIds(): ReadonlySet<ThreadId> {
    return this.store.internalThreadIds();
  }

  /** Resolve the exact Master workspace without creating files, a Project, or MCP credentials. */
  orchestratorWorkspacePath(spaceId: SpaceId | null): string {
    if (spaceId !== null && !isSpaceWorkspaceId(spaceId)) {
      throw new Error("Invalid or reserved Space workspace ID.");
    }
    return Path.join(this.host.echoHome, "orchestrators", spaceId ?? "root");
  }

  /**
   * Ensures `<echo-home>/orchestrators/<scope>/` exists with standing brief,
   * restricted provider permission files (no shell/file writes/network),
   * and a freshly registered per-space MCP token in Master settings (I10).
   */
  async ensureOrchestratorWorkspace(spaceId: SpaceId | null): Promise<OrchestratorTokenBinding> {
    const workspacePath = this.orchestratorWorkspacePath(spaceId);
    const space = spaceId === null ? null : this.store.getSpace(spaceId);
    if (spaceId !== null && space?.status !== "active") {
      throw new Error("Cannot open a missing or archived Space.");
    }

    const briefContent =
      spaceId === null
        ? buildRootOrchestratorBrief()
        : buildSpaceOrchestratorBrief({
            spaceName: space?.name ?? spaceId,
            spaceId,
          });

    writeLockedWorkspaceFiles(workspacePath, briefContent);

    const title = orchestratorTitle(space?.name ?? spaceId);
    const existingThreadId =
      spaceId === null ? this.getRootThreadId() : (space?.orchestratorThreadId ?? null);
    return this.registerWorkspace(
      spaceId,
      { scope: spaceId === null ? "root" : "space", spaceId, widgetSlug: null, workspacePath },
      title,
      existingThreadId,
    );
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
    const workspacePath = Path.join(this.host.echoHome, "widget-builders", slug);

    const existingWidget = this.store.getWidgetBySlug(slug);
    const displayTitle =
      meta?.title?.trim() || (existingWidget ? widgetDisplayTitle(existingWidget) : slug);
    const title = widgetBuilderTitle(displayTitle);
    const existingThreadId = existingWidget?.builderThreadId ?? null;
    const briefContent = buildWidgetBuilderBrief({
      slug,
      title: displayTitle,
      ...(meta?.targetBoardLabel !== undefined ? { targetBoardLabel: meta.targetBoardLabel } : {}),
    });

    writeLockedWorkspaceFiles(workspacePath, briefContent);

    return this.registerWorkspace(
      `widget:${slug}`,
      { scope: "widget", spaceId: null, widgetSlug: slug, workspacePath },
      title,
      existingThreadId,
    );
  }

  private async registerWorkspace(
    key: WorkspaceKey,
    scope: Omit<OrchestratorTokenBinding, "token">,
    title: string,
    existingThreadId: ThreadId | null,
  ): Promise<OrchestratorTokenBinding> {
    const existing = this.workspaces.get(key);
    if (existing) {
      if (existing.pendingTitle || existing.title !== title) {
        await this.syncTitle(key, title, existingThreadId);
      }
      return existing.binding;
    }
    const inFlight = this.pendingWorkspaceInits.get(key);
    if (inFlight) return inFlight;

    const initPromise = (async (): Promise<OrchestratorTokenBinding> => {
      const token = `echo_mcp_${Crypto.randomBytes(24).toString("hex")}`;
      const tokenHash = hashMcpToken(token);
      const binding: OrchestratorTokenBinding = { ...scope, token };
      // Accept immediate probes but cache the workspace only after registration succeeds.
      this.tokensByHash.set(tokenHash, binding);
      const mcpUrl = `${this.host.masterLoopbackUrl.replace(/\/+$/, "")}/api/echo/mcp`;
      try {
        await this.host.registerOrchestratorMcp({
          workspacePath: scope.workspacePath,
          mcpUrl,
          bearerToken: token,
          title,
          existingThreadId,
        });
      } catch (err) {
        this.tokensByHash.delete(tokenHash);
        throw err;
      }
      if (!this.tokensByHash.has(tokenHash))
        throw new Error("Workspace was revoked during registration.");
      this.workspaces.set(key, { binding, title });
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
   * Returns the active orchestrator thread ID for a space (or null if it needs creation/rotation).
   * Rotates after 24h or when turn budget hits ~60% context (Spec 5.3).
   */
  getActiveThreadIdOrRotate(spaceId: SpaceId | null, nowMs = epochMillis()): ThreadId | null {
    const meta = this.rotationState.get(spaceId);
    const storedId =
      spaceId === null
        ? this.getRootThreadId()
        : (this.store.getSpace(spaceId)?.orchestratorThreadId ?? null);

    if (!storedId) return null;
    if (!meta || meta.threadId !== storedId) {
      this.rotationState.set(spaceId, { threadId: storedId, createdAtMs: nowMs, turns: 0 });
      return storedId;
    }
    if (nowMs - meta.createdAtMs >= ROTATION_MAX_AGE_MS || meta.turns >= ROTATION_MAX_TURNS) {
      this.rotationState.delete(spaceId);
      return null;
    }
    return storedId;
  }

  recordWakeDelivered(spaceId: SpaceId | null, threadId: ThreadId): void {
    const meta = this.rotationState.get(spaceId);
    if (meta && meta.threadId === threadId) {
      meta.turns += 1;
    } else {
      this.rotationState.set(spaceId, { threadId, createdAtMs: epochMillis(), turns: 1 });
    }
    if (spaceId === null) {
      if (this.store.getRootOrchestratorThreadId() !== threadId) {
        this.store.setRootOrchestratorThreadId("system:orchestrator", threadId);
      }
    } else {
      const space = this.store.getSpace(spaceId);
      if (space && space.orchestratorThreadId !== threadId) {
        this.store.updateSpace("system:orchestrator", spaceId, {
          orchestratorThreadId: threadId,
        });
      }
    }
  }
}
