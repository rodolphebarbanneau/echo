// oxlint-disable effecttsgo/global-timers -- Widget refresh owns an unref'ed interval cancelled on shutdown.
import { epochMillis, nowIso } from "../time.ts";
import {
  WIDGET_LIMITS,
  WidgetUiNode as WidgetUiNodeSchema,
  capabilitiesRequireApproval,
  type WidgetCapabilities,
  type WidgetCheckResult,
  type WidgetId,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
  type WidgetSnapshot,
  type WidgetUiNode,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import {
  canonicalJson,
  isBuiltinWidgetSlug,
  newId,
  sha256Hex,
  widgetConfigDigest,
  type OrchestrationStore,
} from "../persistence/OrchestrationStore.ts";
import type { WidgetRepository } from "./WidgetRepository.ts";
import { decodeWidgetManifest, widgetFileDigests } from "./WidgetFiles.ts";
import type { WidgetHostBridge, WidgetSandbox } from "./WidgetSandbox.ts";

const decodeWidgetUiNode = Schema.decodeUnknownSync(WidgetUiNodeSchema);

function readManifest(slug: WidgetSlug, raw: string): WidgetManifest {
  const manifest = decodeWidgetManifest(JSON.parse(raw));
  if (manifest.id !== slug) {
    throw new Error(`Manifest id "${manifest.id}" must match widget slug "${slug}".`);
  }
  if (!manifest.sizes.includes(manifest.defaultSize)) {
    throw new Error(`defaultSize "${manifest.defaultSize}" must be included in sizes`);
  }
  return manifest;
}

export type WidgetTemplate = "status" | "prs" | "actions" | "blank";

export interface CreateWidgetInput {
  readonly slug: WidgetSlug;
  readonly title: string;
  readonly description?: string;
  readonly template?: WidgetTemplate;
  readonly defaultSize?: WidgetSize;
}

function buildTemplateFiles(input: {
  readonly slug: WidgetSlug;
  readonly title: string;
  readonly description?: string;
  readonly template: WidgetTemplate;
  readonly defaultSize: WidgetSize;
}): Record<string, string> {
  const safeTitle = JSON.stringify(input.title);
  const safeDescription = JSON.stringify(
    input.description?.trim() || "Edit index.ts to customize this widget.",
  );

  const iconByTemplate: Record<WidgetTemplate, string> = {
    status: "activity",
    prs: "git-pull-request",
    actions: "inbox",
    blank: "layout-grid",
  };
  if (!Object.hasOwn(iconByTemplate, input.template)) {
    throw new Error(`Unknown widget template: ${input.template}`);
  }

  const capabilitiesByTemplate: Record<WidgetTemplate, WidgetCapabilities> = {
    status: { echoRead: true, t3Read: true },
    prs: { t3Read: true },
    actions: { echoRead: true },
    blank: { echoRead: true },
  };

  const manifest: WidgetManifest = {
    schemaVersion: 1,
    id: input.slug,
    title: input.title,
    ...(input.description === undefined ? {} : { description: input.description }),
    icon: iconByTemplate[input.template],
    sizes: ["s", "l", "xl"],
    defaultSize: input.defaultSize,
    refreshSeconds: 60,
    capabilities: capabilitiesByTemplate[input.template],
  };

  let indexTs: string;
  switch (input.template) {
    case "status":
      indexTs = `import { defineWidget, ui, nav } from "@echo/widget-sdk";
import type { WidgetContext, WidgetRenderOptions } from "@echo/widget-sdk";

interface StatusData {
  readonly spacesCount: number;
  readonly activeGoalsCount: number;
  readonly openActionsCount: number;
  readonly workingThreadsCount: number;
  readonly checkedAt: string;
}

export default defineWidget<StatusData>({
  async read(ctx: WidgetContext): Promise<StatusData> {
    const [spaces, goals, openActions, threads] = await Promise.all([
      ctx.echo?.spaces() ?? Promise.resolve([]),
      ctx.echo?.goals() ?? Promise.resolve([]),
      ctx.echo?.actions({ status: "open" }) ?? Promise.resolve([]),
      ctx.t3?.threads() ?? Promise.resolve([]),
    ]);
    return {
      spacesCount: spaces.length,
      activeGoalsCount: goals.filter((goal) => goal.status === "active").length,
      openActionsCount: openActions.length,
      workingThreadsCount: threads.filter((thread) => thread.status === "working").length,
      checkedAt: ctx.now.replace("T", " ").slice(0, 19) + " UTC",
    };
  },
  render(data: StatusData, { size }: WidgetRenderOptions) {
    const openActions = data.openActionsCount ?? 0;
    const activeGoals = data.activeGoalsCount ?? 0;
    const spaces = data.spacesCount ?? 0;
    const working = data.workingThreadsCount ?? 0;
    if (size === "s") {
      return ui.stat(String(openActions), "Open Actions", {
        tone: openActions > 0 ? "warn" : "ok",
      });
    }
    return ui.stack(
      [
        ui.row(
          [
            ui.stat(String(openActions), "Open Actions", {
              tone: openActions > 0 ? "warn" : "ok",
            }),
            ui.stat(String(activeGoals), "Active Goals", { tone: "neutral" }),
            ui.stat(String(working), "Working Threads", {
              tone: working > 0 ? "run" : "muted",
            }),
          ],
          "sm",
        ),
        ui.kv([
          { key: "Spaces", value: String(spaces) },
          { key: "Updated", value: data.checkedAt ?? "just now" },
        ]),
        ui.button("Refresh", nav.refresh(), "outline"),
      ],
      { direction: "vertical", gap: "sm" },
    );
  },
});
`;
      break;

    case "prs":
      indexTs = `import { defineWidget, ui, nav } from "@echo/widget-sdk";
import type {
  WidgetContext,
  WidgetPullRequestSummary,
  WidgetRenderOptions,
} from "@echo/widget-sdk";

interface PullRequestsData {
  readonly prs: ReadonlyArray<WidgetPullRequestSummary>;
  readonly checkedAt: string;
}

export default defineWidget<PullRequestsData>({
  async read(ctx: WidgetContext): Promise<PullRequestsData> {
    const prs = (await ctx.t3?.pullRequests({ state: "open" })) ?? [];
    return { prs, checkedAt: ctx.now };
  },
  render(data: PullRequestsData, { size }: WidgetRenderOptions) {
    const prs = data.prs ?? [];
    if (prs.length === 0) {
      return ui.empty("No open pull requests.");
    }
    const limit = size === "s" ? 3 : size === "l" ? 6 : 12;
    return ui.stack(
      [
        ui.list(
          prs.slice(0, limit).map((pr) => ({
            title: pr.title,
            subtitle: \`\${pr.repository} #\${pr.number}\`,
            badge: ui.badge(
              pr.checksState,
              pr.checksState === "fail" ? "bad" : pr.checksState === "ok" ? "ok" : "warn",
            ),
            ...(pr.url && /^https?:\\/\\//i.test(pr.url) ? { onPress: nav.openUrl(pr.url) } : {}),
          })),
        ),
        ...(size === "s" ? [] : [ui.button("Refresh", nav.refresh(), "outline")]),
      ],
      { direction: "vertical", gap: "sm" },
    );
  },
});
`;
      break;

    case "actions":
      indexTs = `import { defineWidget, ui, nav } from "@echo/widget-sdk";
import type { WidgetContext, WidgetRenderOptions } from "@echo/widget-sdk";

interface ActionSummaryItem {
  readonly id: string;
  readonly ask: string;
  readonly summary: string;
  readonly kind: string;
}

interface ActionsData {
  readonly actions: ReadonlyArray<ActionSummaryItem>;
  readonly checkedAt: string;
}

export default defineWidget<ActionsData>({
  async read(ctx: WidgetContext): Promise<ActionsData> {
    const actions = (await ctx.echo?.actions({ status: "open" })) ?? [];
    return {
      actions: actions.map((action) => ({
        id: action.id,
        ask: action.ask,
        summary: action.summary,
        kind: action.kind,
      })),
      checkedAt: ctx.now.replace("T", " ").slice(0, 19) + " UTC",
    };
  },
  render(data: ActionsData, { size }: WidgetRenderOptions) {
    const actions = data.actions ?? [];
    if (actions.length === 0) {
      return ui.empty("All clear. No open actions.");
    }
    const limit = size === "s" ? 3 : size === "l" ? 6 : 12;
    return ui.stack(
      [
        ui.stat(String(actions.length), "Waiting on you", { tone: "warn" }),
        ui.list(
          actions.slice(0, limit).map((action) => ({
            title: action.ask,
            subtitle: action.summary,
            badge: ui.badge(action.kind, action.kind === "failed" ? "bad" : "warn"),
            onPress: nav.openAction(action.id as never),
          })),
        ),
      ],
      { direction: "vertical", gap: "sm" },
    );
  },
});
`;
      break;

    case "blank":
      indexTs = `import { defineWidget, ui, nav } from "@echo/widget-sdk";
import type { WidgetContext, WidgetRenderOptions } from "@echo/widget-sdk";

interface BlankData {
  readonly checkedAt: string;
}

export default defineWidget<BlankData>({
  async read(ctx: WidgetContext): Promise<BlankData> {
    return { checkedAt: ctx.now };
  },
  render(data: BlankData, { size }: WidgetRenderOptions) {
    return ui.stack(
      [
        ui.alert("neutral", ${safeTitle}, ${safeDescription}),
        ui.kv([
          { key: "Size", value: size },
          { key: "Updated", value: data.checkedAt ?? "just now" },
        ]),
        ui.button("Refresh", nav.refresh(), "outline"),
      ],
      { direction: "vertical", gap: "sm" },
    );
  },
});
`;
      break;
  }

  return {
    "widget.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "index.ts": indexTs,
  };
}

/**
 * Runs custom widgets via `WidgetSandbox` while enforcing capability + code digest approvals,
 * validating returned UI trees, preserving last good snapshots on error, scheduling periodic refreshes,
 * and limiting concurrency to at most 4 simultaneous refreshes (Spec 5.6, 8.2).
 */
export class WidgetRunner {
  private readonly store: OrchestrationStore;
  private readonly repo: WidgetRepository;
  private readonly sandbox: WidgetSandbox;
  private readonly bridge: WidgetHostBridge;
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private readonly inFlightRefreshes = new Set<string>();

  constructor(
    store: OrchestrationStore,
    repo: WidgetRepository,
    sandbox: WidgetSandbox,
    bridge: WidgetHostBridge,
  ) {
    this.store = store;
    this.repo = repo;
    this.sandbox = sandbox;
    this.bridge = bridge;
  }

  syncRepoToStore(actor = "system:widgets"): ReadonlyArray<WidgetRecord> {
    const slugs = this.repo.listSlugs();
    const synced: Array<WidgetRecord> = [];
    for (const slug of slugs) {
      if (isBuiltinWidgetSlug(slug)) continue;
      const existing = this.store.getWidgetBySlug(slug);
      if (existing?.status === "building") continue;
      const files = this.repo.readFiles(slug);
      const record = this.upsertRecordFromFiles(actor, slug, files, "local", null);
      synced.push(record);
    }
    return synced;
  }

  async createWidget(actor: string, input: CreateWidgetInput): Promise<WidgetRecord> {
    if (isBuiltinWidgetSlug(input.slug)) {
      throw new Error(`Built-in widget slug "${input.slug}" is reserved and cannot be used for a custom widget.`);
    }
    const title = input.title.trim();
    if (title.length === 0) {
      throw new Error("Widget title must be non-empty.");
    }
    if (
      this.store.getWidgetBySlug(input.slug) !== null ||
      Object.keys(this.repo.readFiles(input.slug)).length > 0
    ) {
      throw new Error(`Widget "${input.slug}" already exists.`);
    }

    const template: WidgetTemplate = input.template ?? "status";
    const defaultSize: WidgetSize = input.defaultSize ?? "l";
    const files = buildTemplateFiles({
      slug: input.slug,
      title,
      ...(input.description === undefined ? {} : { description: input.description }),
      template,
      defaultSize,
    });

    const record = this.saveWidgetFiles({
      actor,
      slug: input.slug,
      files,
      commitMessage: `Create widget "${input.slug}" (${template})`,
      origin: "local",
    });

    if (record.status === "ok") {
      await this.refreshWidget({
        actor,
        widgetId: record.id,
        size: defaultSize,
      });
    }

    return record;
  }

  saveWidgetFiles(input: {
    readonly actor: string;
    readonly slug: WidgetSlug;
    readonly files: Readonly<Record<string, string>>;
    readonly commitMessage: string;
    readonly origin?: "local" | "imported";
  }): WidgetRecord {
    if (isBuiltinWidgetSlug(input.slug)) {
      throw new Error(`Built-in widget slug "${input.slug}" is reserved and cannot be modified.`);
    }
    const saved = this.repo.saveFiles(input.slug, input.files, input.commitMessage);
    // An explicit import replaces the trust decision, even for an identical bundle.
    if (input.origin === "imported") {
      const previous = this.store.getWidgetBySlug(input.slug);
      if (previous) this.store.revokeWidgetApproval(input.actor, previous.id);
    }
    return this.upsertRecordFromFiles(
      input.actor,
      input.slug,
      saved.files,
      input.origin ?? "local",
      saved.commitSha,
    );
  }

  restoreWidgetCommit(actor: string, slug: WidgetSlug, commitSha: string): WidgetRecord {
    if (isBuiltinWidgetSlug(slug)) {
      throw new Error(`Built-in widget slug "${slug}" is reserved and cannot be restored.`);
    }
    const restored = this.repo.restore(slug, commitSha);
    return this.upsertRecordFromFiles(actor, slug, restored.files, "local", restored.commitSha);
  }

  deleteWidget(actor: string, slug: WidgetSlug): boolean {
    if (isBuiltinWidgetSlug(slug)) {
      throw new Error(`Built-in widget "${slug}" cannot be deleted.`);
    }
    const existing = this.store.getWidgetBySlug(slug);
    if (existing?.kind === "builtin") {
      throw new Error(`Built-in widget "${slug}" cannot be deleted.`);
    }
    const removedFromRepo = this.repo.delete(slug);
    const removedFromStore = existing ? this.store.deleteWidget(actor, existing.id) : false;
    return removedFromRepo || removedFromStore;
  }

  private hasRequiredApproval(
    id: WidgetId,
    capabilities: WidgetCapabilities,
    codeDigest: string,
  ): boolean {
    const req = capabilitiesRequireApproval(capabilities);
    if (!req.needsSettingsWrite && !req.needsTerminalOperate) return true;
    const approval = this.store.getActiveWidgetApproval(id);
    return (
      approval !== null &&
      approval.capabilitiesDigest === sha256Hex(canonicalJson(capabilities)) &&
      (!req.bindsCodeDigest || approval.codeDigest === codeDigest)
    );
  }

  private upsertRecordFromFiles(
    actor: string,
    slug: WidgetSlug,
    files: Readonly<Record<string, string>>,
    origin: "local" | "imported",
    commitSha: string | null,
  ): WidgetRecord {
    if (isBuiltinWidgetSlug(slug)) {
      throw new Error(`Built-in widget slug "${slug}" is reserved and cannot be overwritten.`);
    }
    const existing = this.store.getWidgetBySlug(slug);
    if (existing?.kind === "builtin") {
      throw new Error(`Built-in widget "${slug}" cannot be overwritten by a custom widget.`);
    }
    const id = existing?.id ?? (newId("wdg") as WidgetId);
    const source = origin === "imported" ? origin : (existing?.origin ?? origin);
    const { manifestDigest, codeDigest } = widgetFileDigests(files);

    let manifest: WidgetManifest | null = null;
    let status: WidgetRecord["status"] = "invalid";

    try {
      manifest = readManifest(slug, files["widget.json"] ?? "");
    } catch {
      // Keep invalid edits in history, but never expose them as approvable manifests.
      manifest = null;
    }
    if (manifest) {
      status = this.hasRequiredApproval(id, manifest.capabilities, codeDigest) ? "ok" : "needs_approval";
    }
    if (existing?.status === "disabled") status = "disabled";
    if (
      existing &&
      existing.origin === source &&
      existing.status === status &&
      existing.codeDigest === codeDigest &&
      existing.manifestDigest === manifestDigest &&
      (commitSha === null || commitSha === existing.gitCommitSha)
    ) return existing;

    return this.store.saveWidget(actor, {
      id,
      kind: "custom",
      slug,
      origin: source,
      status,
      manifest,
      manifestDigest,
      codeDigest,
      gitCommitSha: commitSha ?? existing?.gitCommitSha ?? null,
      builderThreadId: existing?.builderThreadId ?? null,
      pendingBoardId: existing?.pendingBoardId ?? null,
      buildPrompt: existing?.buildPrompt ?? null,
      updatedAt: nowIso(),
    });
  }

  /** Approvals and execution must refer to the exact same bytes, even after external edits. */
  private readCurrentFiles(actor: string, widget: WidgetRecord): Record<string, string> {
    const slug = widget.slug as WidgetSlug;
    const files = this.repo.readFiles(slug);
    const { codeDigest, manifestDigest } = widgetFileDigests(files);
    if (codeDigest !== widget.codeDigest || manifestDigest !== widget.manifestDigest) {
      this.upsertRecordFromFiles(actor, slug, files, widget.origin, null);
      throw new Error(`Widget "${slug}" changed on disk. Review the current files before retrying.`);
    }
    return files;
  }

  requireCurrentWidget(widget: WidgetRecord): WidgetRecord {
    const current = this.store.getWidget(widget.id);
    if (
      !current ||
      current.status !== widget.status ||
      current.gitCommitSha !== widget.gitCommitSha ||
      current.manifestDigest !== widget.manifestDigest ||
      current.codeDigest !== widget.codeDigest
    ) {
      throw new Error(`Widget "${widget.slug}" changed during refresh.`);
    }
    return current;
  }

  approveWidget(input: {
    readonly actor: string;
    readonly widgetId: WidgetId;
    readonly sessionId: string;
    readonly includeExec: boolean;
  }): WidgetRecord {
    const widget = this.store.getWidget(input.widgetId);
    if (!widget || !widget.manifest) {
      throw new Error(`Widget not found or invalid manifest: ${input.widgetId}`);
    }
    if (widget.kind === "builtin" || isBuiltinWidgetSlug(widget.slug)) {
      throw new Error(`Built-in widget "${widget.slug}" does not require or accept custom capability approval.`);
    }
    if (widget.status !== "ok" && widget.status !== "needs_approval") {
      throw new Error(`Cannot approve widget "${widget.slug}" while ${widget.status}.`);
    }
    this.readCurrentFiles(input.actor, widget);
    const req = capabilitiesRequireApproval(widget.manifest.capabilities);
    if (req.needsTerminalOperate && !input.includeExec) {
      throw new Error("Widget declares exec capabilities; call widgets.approveExec (terminal.operate).");
    }

    const capDigest = sha256Hex(canonicalJson(widget.manifest.capabilities));
    this.store.saveWidgetApproval(input.actor, {
      widgetId: widget.id,
      capabilitiesDigest: capDigest,
      codeDigest: req.bindsCodeDigest ? widget.codeDigest : null,
      approvedBySessionId: input.sessionId,
      approvedAt: nowIso(),
      revokedAt: null,
    });

    return this.store.saveWidget(input.actor, {
      ...widget,
      status: "ok",
      updatedAt: nowIso(),
    });
  }

  async approveCapabilities(input: {
    readonly actor: string;
    readonly widgetId: WidgetId;
    readonly sessionId: string;
  }): Promise<WidgetRecord> {
    return this.approveAndRefresh({ ...input, includeExec: false });
  }

  async approveExec(input: {
    readonly actor: string;
    readonly widgetId: WidgetId;
    readonly sessionId: string;
  }): Promise<WidgetRecord> {
    return this.approveAndRefresh({ ...input, includeExec: true });
  }

  private async approveAndRefresh(input: {
    readonly actor: string;
    readonly widgetId: WidgetId;
    readonly sessionId: string;
    readonly includeExec: boolean;
  }): Promise<WidgetRecord> {
    const updated = this.approveWidget(input);
    if (updated.status !== "ok" || !updated.manifest) {
      return updated;
    }

    const defaultSize = updated.manifest.defaultSize;
    const snapshot = await this.refreshWidget({
      actor: input.actor,
      widgetId: updated.id,
      size: defaultSize,
    }).catch(() => null);

    const current = this.requireCurrentWidget(updated);
    const pendingBoardId = current.pendingBoardId ?? null;
    if (pendingBoardId !== null && snapshot !== null && snapshot.error === null) {
      if (this.store.getBoard(pendingBoardId) !== null) {
        const existingPlacement = this.store
          .getSnapshot()
          .boardWidgets.find(
            (bw) => bw.boardId === pendingBoardId && bw.widgetId === updated.id,
          );
        if (!existingPlacement) {
          this.store.placeBoardWidget(input.actor, pendingBoardId, updated.id, defaultSize);
        } else if (existingPlacement.hidden) {
          this.store.updateBoardWidget(input.actor, existingPlacement.id, { hidden: false });
        }
      }
      return this.store.saveWidget(input.actor, {
        ...current,
        pendingBoardId: null,
        updatedAt: nowIso(),
      });
    }

    return current;
  }

  async checkWidget(slug: WidgetSlug): Promise<WidgetCheckResult> {
    if (isBuiltinWidgetSlug(slug)) {
      return {
        ok: false,
        errors: [`Built-in widget "${slug}" cannot be checked as a custom widget.`],
        warnings: [],
        sizesChecked: [],
      };
    }
    const files = this.repo.readFiles(slug);
    const errors: Array<string> = [];
    const warnings: Array<string> = [];
    const sizesChecked: Array<WidgetSize> = [];

    if (!files["widget.json"]) {
      return { ok: false, errors: ["Missing widget.json"], warnings, sizesChecked };
    }
    let manifest: WidgetManifest;
    try {
      manifest = readManifest(slug, files["widget.json"]);
    } catch (err) {
      return {
        ok: false,
        errors: [`Invalid widget.json: ${err instanceof Error ? err.message : String(err)}`],
        warnings,
        sizesChecked,
      };
    }

    // Dry-run each declared size using read-only capabilities (no outbound http/mcp/exec during check)
    const dryCapabilities: WidgetCapabilities = {
      ...(manifest.capabilities.echoRead ? { echoRead: true } : {}),
      ...(manifest.capabilities.t3Read ? { t3Read: true } : {}),
    };

    for (const size of manifest.sizes) {
      try {
        const result = await this.withSlot(() =>
          this.sandbox.run({
            slug,
            files,
            manifest,
            approvedCapabilities: dryCapabilities,
            size,
            config: {},
            bridge: this.bridge,
          }),
        );
        decodeWidgetUiNode(result.tree);
        sizesChecked.push(size);
      } catch (err) {
        errors.push(`Size "${size}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if ((manifest.capabilities.http?.length ?? 0) > 0) {
      warnings.push("Requires settings.write approval for http capabilities before live refresh.");
    }
    if ((manifest.capabilities.mcp?.length ?? 0) > 0) {
      warnings.push("Requires settings.write approval for mcp capabilities before live refresh.");
    }
    if ((manifest.capabilities.exec?.length ?? 0) > 0) {
      warnings.push("Requires terminal.operate approval for exec capabilities before live refresh.");
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      sizesChecked,
    };
  }

  private getExistingSnapshotData(
    widgetId: WidgetId,
    size: WidgetSize,
    configDigest: string,
  ): { readonly tree: WidgetUiNode | null; readonly data: unknown } | null {
    const row = this.store.database.db
      .prepare(
        `SELECT tree_json, data_json FROM widget_snapshot
         WHERE widget_id = ? AND size = ? AND config_digest = ?`,
      )
      .get(widgetId, size, configDigest) as
      | { readonly tree_json: string | null; readonly data_json: string | null }
      | undefined;
    if (!row) return null;
    return {
      tree: row.tree_json ? (JSON.parse(row.tree_json) as WidgetUiNode) : null,
      data: row.data_json ? (JSON.parse(row.data_json) as unknown) : null,
    };
  }

  async refreshWidget(input: {
    readonly actor: string;
    readonly widgetId: WidgetId;
    readonly size: WidgetSize;
    readonly config?: Readonly<Record<string, unknown>>;
  }): Promise<WidgetSnapshot> {
    const widget = this.store.getWidget(input.widgetId);
    if (!widget || widget.kind !== "custom" || !widget.manifest) {
      throw new Error(`Custom widget not found or invalid: ${input.widgetId}`);
    }

    if (isBuiltinWidgetSlug(widget.slug)) {
      throw new Error(`Built-in widget "${widget.slug}" cannot be refreshed via custom sandbox.`);
    }
    if (widget.status === "needs_approval") {
      throw new Error(`Widget "${widget.slug}" requires fresh capability approval (code or capabilities changed).`);
    }
    if (widget.status !== "ok") {
      throw new Error(`Cannot refresh widget "${widget.slug}" while ${widget.status}.`);
    }
    const manifest = widget.manifest;
    const config = input.config ?? {};
    const configDigest = widgetConfigDigest(config);
    const startMs = epochMillis();

    return this.withSlot(async () => {
      const current = this.requireCurrentWidget(widget);
      const files = this.readCurrentFiles(input.actor, widget);
      if (!this.hasRequiredApproval(widget.id, manifest.capabilities, widget.codeDigest)) {
        this.store.saveWidget(input.actor, { ...current, status: "needs_approval", updatedAt: nowIso() });
        throw new Error(`Widget "${widget.slug}" requires fresh capability approval (code or capabilities changed).`);
      }
      let snapshot: WidgetSnapshot;
      try {
        const result = await this.sandbox.run({
          slug: widget.slug,
          files,
          manifest,
          approvedCapabilities: manifest.capabilities,
          size: input.size,
          config,
          bridge: this.bridge,
        });
        snapshot = {
          widgetId: widget.id,
          size: input.size,
          configDigest,
          tree: decodeWidgetUiNode(result.tree),
          data: result.data,
          error: null,
          refreshedAt: nowIso(),
          durationMs: result.durationMs,
        };
      } catch (err) {
        const previous = this.getExistingSnapshotData(widget.id, input.size, configDigest);
        snapshot = {
          widgetId: widget.id,
          size: input.size,
          configDigest,
          tree: previous?.tree ?? null,
          data: previous?.data ?? null,
          error: err instanceof Error ? err.message : String(err),
          refreshedAt: nowIso(),
          durationMs: Math.max(1, epochMillis() - startMs),
        };
      }
      this.requireCurrentWidget(widget);
      return this.store.saveWidgetSnapshot(input.actor, snapshot);
    });
  }

  /**
   * Starts periodic background refresh checks for approved custom widgets placed on boards.
   * Respects each widget's `manifest.refreshSeconds` (minimum 30s) and runs up to 4 concurrent refreshes.
   */
  startRefreshScheduler(pollMs = 15_000): void {
    this.stopRefreshScheduler();
    const interval = Math.max(1_000, pollMs);
    this.refreshTimer = setInterval(() => {
      void this.runScheduledRefreshes();
    }, interval);
    this.refreshTimer.unref?.();
  }

  stopRefreshScheduler(): void {
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  async runScheduledRefreshes(nowMs = epochMillis()): Promise<number> {
    const snap = this.store.getSnapshot();
    const customWidgets = new Map<WidgetId, WidgetRecord>();
    for (const widget of snap.widgets) {
      if (widget.kind === "custom" && widget.status === "ok" && widget.manifest !== null) {
        customWidgets.set(widget.id, widget);
      }
    }
    if (customWidgets.size === 0) return 0;

    const snapshotsByKey = new Map<string, WidgetSnapshot>();
    for (const s of snap.widgetSnapshots) {
      snapshotsByKey.set(`${s.widgetId}:${s.size}:${s.configDigest}`, s);
    }

    const dueTargets: Array<{
      readonly key: string;
      readonly widgetId: WidgetId;
      readonly size: WidgetSize;
      readonly config: Readonly<Record<string, unknown>>;
    }> = [];
    const seenKeys = new Set<string>();

    for (const bw of snap.boardWidgets) {
      if (bw.hidden) continue;
      const widget = customWidgets.get(bw.widgetId);
      if (!widget || !widget.manifest) continue;

      const config = bw.config ?? {};
      const key = `${widget.id}:${bw.size}:${bw.configDigest}`;
      if (seenKeys.has(key) || this.inFlightRefreshes.has(key)) continue;
      seenKeys.add(key);

      const minIntervalMs =
        Math.max(WIDGET_LIMITS.minRefreshSeconds, widget.manifest.refreshSeconds) * 1_000;
      const existing = snapshotsByKey.get(key);
      if (existing) {
        const refreshedAtMs = Date.parse(existing.refreshedAt);
        if (Number.isFinite(refreshedAtMs) && nowMs - refreshedAtMs < minIntervalMs) {
          continue;
        }
      }

      dueTargets.push({
        key,
        widgetId: widget.id,
        size: bw.size,
        config,
      });
    }

    if (dueTargets.length === 0) return 0;

    const tasks = dueTargets.map(async (target) => {
      this.inFlightRefreshes.add(target.key);
      try {
        await this.refreshWidget({
          actor: "system:widget-scheduler",
          widgetId: target.widgetId,
          size: target.size,
          config: target.config,
        });
      } catch {
        // Errors are captured in widget_snapshot or due to revoked approval
      } finally {
        this.inFlightRefreshes.delete(target.key);
      }
    });

    await Promise.allSettled(tasks);
    return dueTargets.length;
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeCount >= WIDGET_LIMITS.maxConcurrentRefreshes) {
      await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    } else {
      this.activeCount += 1;
    }
    try {
      return await fn();
    } finally {
      // Hand the reserved slot directly to the next waiter.
      const next = this.waitQueue.shift();
      if (next) next();
      else this.activeCount -= 1;
    }
  }
}
