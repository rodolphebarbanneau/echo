import {
  WIDGET_LIMITS,
  capabilitiesRequireApproval,
  type WidgetCapabilities,
  type WidgetCheckResult,
  type WidgetId,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSlug,
  type WidgetSnapshot,
} from "@echo/contracts";
import * as Schema from "effect/Schema";
import { WidgetManifest as WidgetManifestSchema } from "@echo/contracts";
import { canonicalJson, newId, nowIso, sha256Hex, type EchoStore } from "../persistence/EchoStore.ts";
import type { WidgetRepository } from "./WidgetRepository.ts";
import type { WidgetHostBridge, WidgetSandbox } from "./WidgetSandbox.ts";

/**
 * Runs custom widgets via `WidgetSandbox` while enforcing capability + code digest approvals
 * and limiting concurrency to at most 4 simultaneous refreshes (Spec 8.2).
 */
export class WidgetRunner {
  private readonly store: EchoStore;
  private readonly repo: WidgetRepository;
  private readonly sandbox: WidgetSandbox;
  private readonly bridge: WidgetHostBridge;
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(
    store: EchoStore,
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
      const files = this.repo.readFiles(slug);
      const record = this.upsertRecordFromFiles(actor, slug, files, "local", null);
      synced.push(record);
    }
    return synced;
  }

  saveWidgetFiles(input: {
    readonly actor: string;
    readonly slug: WidgetSlug;
    readonly files: Readonly<Record<string, string>>;
    readonly commitMessage: string;
    readonly origin?: "local" | "imported";
  }): WidgetRecord {
    const saved = this.repo.saveFiles(input.slug, input.files, input.commitMessage);
    return this.upsertRecordFromFiles(
      input.actor,
      input.slug,
      input.files,
      input.origin ?? "local",
      saved.commitSha,
    );
  }

  restoreWidgetCommit(actor: string, slug: WidgetSlug, commitSha: string): WidgetRecord {
    const restored = this.repo.restore(slug, commitSha);
    return this.upsertRecordFromFiles(actor, slug, restored.files, "local", restored.commitSha);
  }

  private upsertRecordFromFiles(
    actor: string,
    slug: WidgetSlug,
    files: Readonly<Record<string, string>>,
    origin: "local" | "imported",
    commitSha: string | null,
  ): WidgetRecord {
    const existing = this.store.getWidgetBySlug(slug);
    const id = existing?.id ?? (newId("wdg") as WidgetId);
    const manifestRaw = files["widget.json"] ?? "";
    const manifestDigest = sha256Hex(manifestRaw);
    const codeEntries = Object.fromEntries(
      Object.entries(files).filter(([k]) => k !== "widget.json"),
    );
    const codeDigest = sha256Hex(canonicalJson(codeEntries));

    let manifest: WidgetManifest | null = null;
    let status: WidgetRecord["status"] = "invalid";

    try {
      const parsed = JSON.parse(manifestRaw) as unknown;
      manifest = Schema.decodeUnknownSync(WidgetManifestSchema)(parsed);
      const req = capabilitiesRequireApproval(manifest.capabilities);
      if (req.needsSettingsWrite || req.needsTerminalOperate) {
        const approval = this.store.getActiveWidgetApproval(id);
        const capDigest = sha256Hex(canonicalJson(manifest.capabilities));
        const approved =
          approval !== null &&
          approval.capabilitiesDigest === capDigest &&
          (!req.bindsCodeDigest || approval.codeDigest === codeDigest);
        status = approved ? "ok" : "needs_approval";
      } else {
        status = "ok";
      }
    } catch {
      status = "invalid";
    }

    return this.store.saveWidget(actor, {
      id,
      kind: "custom",
      slug,
      origin: existing?.origin ?? origin,
      status,
      manifest,
      manifestDigest,
      codeDigest,
      gitCommitSha: commitSha ?? existing?.gitCommitSha ?? null,
      updatedAt: nowIso(),
    });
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

  async checkWidget(slug: WidgetSlug): Promise<WidgetCheckResult> {
    const files = this.repo.readFiles(slug);
    const errors: Array<string> = [];
    const warnings: Array<string> = [];
    const sizesChecked: Array<WidgetSize> = [];

    if (!files["widget.json"]) {
      return { ok: false, errors: ["Missing widget.json"], warnings, sizesChecked };
    }
    let manifest: WidgetManifest;
    try {
      manifest = Schema.decodeUnknownSync(WidgetManifestSchema)(JSON.parse(files["widget.json"]));
    } catch (err) {
      return {
        ok: false,
        errors: [`Invalid widget.json: ${err instanceof Error ? err.message : String(err)}`],
        warnings,
        sizesChecked,
      };
    }

    // Dry-run each declared size using read-only capabilities (no outbound http/exec during check)
    const dryCapabilities: WidgetCapabilities = {
      ...(manifest.capabilities.echoRead ? { echoRead: true } : {}),
      ...(manifest.capabilities.t3Read ? { t3Read: true } : {}),
    };

    for (const size of manifest.sizes) {
      try {
        await this.withSlot(() =>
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
        sizesChecked.push(size);
      } catch (err) {
        errors.push(`Size "${size}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if ((manifest.capabilities.http?.length ?? 0) > 0) {
      warnings.push("Requires settings.write approval for http capabilities before live refresh.");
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

    const req = capabilitiesRequireApproval(widget.manifest.capabilities);
    const capDigest = sha256Hex(canonicalJson(widget.manifest.capabilities));
    const approval = this.store.getActiveWidgetApproval(widget.id);

    if (req.needsSettingsWrite || req.needsTerminalOperate) {
      const valid =
        approval !== null &&
        approval.capabilitiesDigest === capDigest &&
        (!req.bindsCodeDigest || approval.codeDigest === widget.codeDigest);
      if (!valid) {
        if (widget.status !== "needs_approval") {
          this.store.saveWidget(input.actor, { ...widget, status: "needs_approval", updatedAt: nowIso() });
        }
        throw new Error(
          `Widget "${widget.slug}" requires fresh capability approval (code or capabilities changed).`,
        );
      }
    }

    const files = this.repo.readFiles(widget.slug);
    const config = input.config ?? {};
    const configDigest = sha256Hex(canonicalJson(config));
    const startMs = Date.now();

    try {
      const result = await this.withSlot(() =>
        this.sandbox.run({
          slug: widget.slug,
          files,
          manifest: widget.manifest!,
          approvedCapabilities: widget.manifest!.capabilities,
          size: input.size,
          config,
          bridge: this.bridge,
        }),
      );
      return this.store.saveWidgetSnapshot(input.actor, {
        widgetId: widget.id,
        size: input.size,
        configDigest,
        tree: result.tree,
        data: result.data,
        error: null,
        refreshedAt: nowIso(),
        durationMs: result.durationMs,
      });
    } catch (err) {
      return this.store.saveWidgetSnapshot(input.actor, {
        widgetId: widget.id,
        size: input.size,
        configDigest,
        tree: null,
        data: null,
        error: err instanceof Error ? err.message : String(err),
        refreshedAt: nowIso(),
        durationMs: Math.max(1, Date.now() - startMs),
      });
    }
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeCount >= WIDGET_LIMITS.maxConcurrentRefreshes) {
      await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount += 1;
    try {
      return await fn();
    } finally {
      this.activeCount -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }
}
