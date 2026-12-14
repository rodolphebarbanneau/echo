import * as Schema from "effect/Schema";
import { nowIso } from "../time.ts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  capabilitiesRequireApproval,
  widgetDisplayTitle,
  type BoardId,
  type EnvironmentId,
  type ThreadId,
  type WidgetAppearance,
  type WidgetId,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import type { OrchestratorThreads } from "../engine/OrchestratorThreads.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { assertCustomWidgetSlug, isBuiltinWidgetSlug } from "../widgets/widgetIdentity.ts";
import {
  WidgetImportChangedError,
  assertPreviewedImport,
  createWidgetJsonBundle,
  createWidgetZipBase64,
  parseWidgetJsonBundle,
  parseWidgetZipBase64,
  previewWidgetFromGitUrl,
} from "../widgets/WidgetBundle.ts";
import {
  decodeWidgetAppearance,
  decodeWidgetManifest,
  portableWidgetPathProblem,
} from "../widgets/WidgetFiles.ts";
import type { WidgetRepository } from "../widgets/WidgetRepository.ts";
import {
  WidgetImportConflictError,
  WidgetRunner,
  type WidgetTemplate,
} from "../widgets/WidgetRunner.ts";
import { requireRpcString, type RpcHandlers, type RpcRequest } from "./rpc.ts";
import { parseWidgetConfig, parseWidgetSize } from "./widgetInput.ts";

const isWidgetImportChangedError = Schema.is(WidgetImportChangedError);
const isWidgetImportConflictError = Schema.is(WidgetImportConflictError);

function widgetAppearance(value: unknown): WidgetAppearance {
  try {
    return decodeWidgetAppearance(value);
  } catch {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid widget appearance." });
  }
}

/**
 * Reads the widget an import request names, for both the preview and the import itself.
 * `requireBinding` refuses a Git address that comes without the digest of a preview, before
 * anything is fetched: a repository can change between the preview and the import.
 */
async function loadImport(payload: RpcRequest["payload"], requireBinding = false) {
  const sources = [payload.zipBase64, payload.jsonBundle, payload.gitUrl].filter(
    (value) => value !== undefined,
  );
  const source = sources[0];
  if (sources.length !== 1 || typeof source !== "string" || !source.trim()) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Choose exactly one JSON bundle, ZIP archive or HTTPS Git URL.",
    });
  }
  if (
    requireBinding &&
    payload.gitUrl !== undefined &&
    typeof payload.expectedContentDigest !== "string"
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Preview the repository before importing it.",
    });
  }
  try {
    if (payload.gitUrl !== undefined) return await previewWidgetFromGitUrl(source);
    if (payload.jsonBundle !== undefined) return parseWidgetJsonBundle(source);
    return parseWidgetZipBase64(source);
  } catch {
    // Git, DNS and schema errors can contain private addresses, paths, or raw input.
    throw new EchoRpcError({
      code: "invalid_input",
      reason:
        payload.gitUrl !== undefined
          ? "Could not import this repository. Check the public HTTPS address and widget files."
          : "Invalid widget bundle. Check the manifest, file names, UTF-8 encoding and size limits.",
    });
  }
}

function replacementVersion(payload: RpcRequest["payload"]) {
  const base = payload.expectedBase;
  if (payload.replaceExisting !== true && base === undefined) return null;
  if (
    payload.replaceExisting !== true ||
    !base ||
    typeof base !== "object" ||
    Array.isArray(base)
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Confirm replacement of the current widget version.",
    });
  }
  const record = base as Record<string, unknown>;
  return {
    codeDigest: requireRpcString(record, "codeDigest"),
    manifestDigest: requireRpcString(record, "manifestDigest"),
  };
}

interface WidgetServices {
  readonly store: OrchestrationStore;
  readonly widgetRunner: WidgetRunner;
  readonly widgetRepo: WidgetRepository;
  readonly startWidgetBuild: (input: {
    readonly actor: string;
    readonly prompt: string;
    readonly slug?: WidgetSlug;
    readonly appearance?: WidgetAppearance;
    readonly targetBoardId?: BoardId | null;
    readonly placeOnRootBoard?: boolean;
  }) => Promise<{
    readonly widget: WidgetRecord;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }>;
  readonly orchestratorThreads: OrchestratorThreads;
  readonly ensureWidgetBuilderThread: (
    actor: string,
    slug: WidgetSlug,
  ) => Promise<{ readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>;
}

export function createWidgetHandlers({
  store,
  widgetRunner,
  widgetRepo,
  startWidgetBuild,
  orchestratorThreads,
  ensureWidgetBuilderThread,
}: WidgetServices) {
  async function approveWidgetCapabilities({ actor, method, payload, user }: RpcRequest) {
    const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
    const widget = store.boards.getWidget(widgetId);
    if (!widget || !widget.manifest) {
      throw new EchoRpcError({
        code: "not_found",
        reason: `Widget not found or invalid manifest: ${widgetId}`,
      });
    }
    if (widget.kind === "builtin" || isBuiltinWidgetSlug(widget.slug)) {
      throw new EchoRpcError({
        code: "forbidden",
        reason: `Built-in widget "${widget.slug}" does not accept capability approval.`,
      });
    }
    const req = capabilitiesRequireApproval(widget.manifest.capabilities);
    if (req.needsSettingsWrite && !user.scopes.includes(AuthSettingsWriteScope)) {
      throw new EchoRpcError({
        code: "insufficient_scope",
        reason: `Widget "${widget.slug}" also declares http/mcp capabilities and requires scope "${AuthSettingsWriteScope}".`,
        requiredScope: AuthSettingsWriteScope,
      });
    }
    // widget.json and the source files have independent digests. Both must
    // still describe the version that was visible when the user approved.
    if (
      requireRpcString(payload, "codeDigest") !== widget.codeDigest ||
      requireRpcString(payload, "manifestDigest") !== widget.manifestDigest
    ) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "The widget changed. Review the current code and capabilities before approving.",
      });
    }
    const request = { actor, widgetId, sessionId: user.sessionId };
    if (method === ECHO_RPC_METHODS.widgetsApproveExec) {
      await widgetRunner.approveExec(request);
    } else {
      await widgetRunner.approveCapabilities(request);
    }
    const approval = store.boards.getActiveWidgetApproval(widgetId);
    if (!approval) throw new EchoRpcError({ code: "internal", reason: "Approval not persisted." });
    return approval;
  }

  return {
    [ECHO_RPC_METHODS.widgetsListHistory]({ payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      return widgetRepo.listHistory(slug);
    },

    [ECHO_RPC_METHODS.widgetsReadFiles]({ payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      return widgetRepo.readFiles(slug);
    },

    [ECHO_RPC_METHODS.widgetsStartBuild]({ actor, payload }) {
      const prompt = requireRpcString(payload, "prompt");
      const slug =
        payload.slug === undefined || payload.slug === null
          ? undefined
          : assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      const targetBoardId =
        payload.targetBoardId === undefined || payload.targetBoardId === null
          ? null
          : (requireRpcString(payload, "targetBoardId") as BoardId);
      return startWidgetBuild({
        actor,
        prompt,
        ...(slug === undefined ? {} : { slug }),
        ...(payload.appearance === undefined
          ? {}
          : { appearance: widgetAppearance(payload.appearance) }),
        targetBoardId,
      });
    },

    async [ECHO_RPC_METHODS.widgetsSetAppearance]({ commit, actor, payload }) {
      const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
      const widget = store.boards.getWidget(widgetId);
      if (!widget) {
        throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
      }
      assertCustomWidgetSlug(widget.slug);
      const appearance = payload.appearance === null ? null : widgetAppearance(payload.appearance);
      const saved = commit(() =>
        store.boards.saveWidget(actor, { ...widget, appearance, updatedAt: nowIso() }),
      );
      if (widgetDisplayTitle(saved) !== widgetDisplayTitle(widget)) {
        await orchestratorThreads.syncWidgetBuilderTitle(saved);
      }
      return saved;
    },

    [ECHO_RPC_METHODS.widgetsEnsureBuilderThread]({ actor, payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      return ensureWidgetBuilderThread(actor, slug);
    },

    [ECHO_RPC_METHODS.widgetsCreate]({ actor, payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      const defaultSize =
        payload.defaultSize === undefined ? undefined : parseWidgetSize(payload.defaultSize);
      return widgetRunner.createWidget(actor, {
        slug,
        title: requireRpcString(payload, "title"),
        ...(typeof payload.description === "string" ? { description: payload.description } : {}),
        ...(typeof payload.template === "string"
          ? { template: payload.template as WidgetTemplate }
          : {}),
        ...(defaultSize === undefined ? {} : { defaultSize }),
      });
    },

    async [ECHO_RPC_METHODS.widgetsSaveFiles]({ actor, payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      if (
        payload.baseCommitSha !== undefined &&
        store.boards.getWidgetBySlug(slug)?.gitCommitSha !==
          requireRpcString(payload, "baseCommitSha")
      ) {
        throw new EchoRpcError({
          code: "conflict",
          reason:
            "This widget changed since you opened it. Refresh and review the current files before saving.",
        });
      }
      if (!payload.files || typeof payload.files !== "object" || Array.isArray(payload.files)) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: 'Field "files" must be a map of relative path to UTF-8 string.',
        });
      }
      const filesMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(payload.files as Record<string, unknown>)) {
        if (typeof v !== "string") {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: `Widget file "${k}" must have string content.`,
          });
        }
        filesMap[k] = v;
      }
      const saved = widgetRunner.saveWidgetFiles({
        actor,
        slug,
        files: filesMap,
        commitMessage: requireRpcString(payload, "commitMessage"),
      });
      await orchestratorThreads.syncWidgetBuilderTitle(saved);
      return saved;
    },

    [ECHO_RPC_METHODS.widgetsCheck]({ payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      return widgetRunner.checkWidget(slug);
    },

    [ECHO_RPC_METHODS.widgetsRefresh]({ actor, payload }) {
      const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
      if (!store.boards.getWidget(widgetId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
      }
      const size = parseWidgetSize(payload.size);
      return widgetRunner.refreshWidget({
        actor,
        widgetId,
        size,
        ...(payload.config === undefined ? {} : { config: parseWidgetConfig(payload.config) }),
      });
    },

    async [ECHO_RPC_METHODS.widgetsRestore]({ actor, payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      const restored = widgetRunner.restoreWidgetCommit(
        actor,
        slug,
        requireRpcString(payload, "commitSha"),
      );
      await orchestratorThreads.syncWidgetBuilderTitle(restored);
      return restored;
    },

    [ECHO_RPC_METHODS.widgetsDelete]({ actor, payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      const removed = widgetRunner.deleteWidget(actor, slug);
      if (removed) orchestratorThreads.revokeWorkspace({ widgetSlug: slug });
      return { removed };
    },

    [ECHO_RPC_METHODS.widgetsApproveCapabilities]: approveWidgetCapabilities,

    [ECHO_RPC_METHODS.widgetsApproveExec]: approveWidgetCapabilities,

    [ECHO_RPC_METHODS.widgetsExport]({ payload }) {
      const slug = assertCustomWidgetSlug(requireRpcString(payload, "slug"));
      const files = widgetRepo.readFiles(slug);
      if (Object.keys(files).length === 0) {
        throw new EchoRpcError({
          code: "not_found",
          reason: `Widget files not found for "${slug}".`,
        });
      }
      // Customize the exported copy only. The repository and granted digests stay untouched.
      const appearance = store.boards.getWidgetBySlug(slug)?.appearance;
      if (appearance) {
        try {
          const raw = JSON.parse(files["widget.json"] ?? "") as Record<string, unknown>;
          decodeWidgetManifest(raw);
          files["widget.json"] = JSON.stringify({ ...raw, ...appearance }, null, 2) + "\n";
        } catch {
          throw new EchoRpcError({
            code: "invalid_input",
            reason: "Invalid widget.json for export.",
          });
        }
      }
      try {
        return {
          fileName: `${slug}.echo-widget.zip`,
          zipBase64: createWidgetZipBase64(files),
          bundleJson: createWidgetJsonBundle(slug, files),
        };
      } catch {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Check file names and size limits before exporting this widget.",
        });
      }
    },

    async [ECHO_RPC_METHODS.widgetsPreviewImport]({ payload }) {
      const preview = await loadImport(payload);
      return {
        slug: preview.slug,
        manifestJson: preview.files["widget.json"]!,
        fileNames: Object.keys(preview.files).sort(),
        warnings: [...preview.warnings],
        // The client sends this digest back with the import, which is accepted only if the
        // source still yields exactly these files.
        contentDigest: preview.contentDigest,
        ...(preview.gitCommitSha === undefined ? {} : { gitCommitSha: preview.gitCommitSha }),
      };
    },

    async [ECHO_RPC_METHODS.widgetsCommitImport]({ actor, payload }) {
      const preview = await loadImport(payload, true);
      // A Git source is fetched again here and may have changed since the preview.
      try {
        if (payload.gitUrl !== undefined || payload.expectedContentDigest !== undefined) {
          assertPreviewedImport(preview, payload.expectedContentDigest);
        }
      } catch (error) {
        if (!isWidgetImportChangedError(error)) throw error;
        throw new EchoRpcError({ code: "conflict", reason: error.message });
      }
      const rawTargetSlug =
        typeof payload.slugOverride === "string" && payload.slugOverride.trim().length > 0
          ? payload.slugOverride.trim()
          : preview.slug;
      const targetSlug = assertCustomWidgetSlug(rawTargetSlug);
      if (portableWidgetPathProblem(targetSlug)) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose a widget slug that can be used as a folder name on all platforms.",
        });
      }
      const files = { ...preview.files };
      if (targetSlug !== preview.slug) {
        files["widget.json"] = JSON.stringify(
          { ...(JSON.parse(files["widget.json"]!) as Record<string, unknown>), id: targetSlug },
          null,
          2,
        );
      }
      let imported: WidgetRecord;
      try {
        imported = widgetRunner.importWidget({
          actor,
          slug: targetSlug,
          files,
          commitMessage: `Import widget "${targetSlug}"`,
          replace: replacementVersion(payload),
        });
      } catch (error) {
        if (!isWidgetImportConflictError(error)) throw error;
        throw new EchoRpcError({ code: "conflict", reason: error.message });
      }
      // The builder that wrote the replaced code keeps no access to the imported files.
      orchestratorThreads.revokeWorkspace({ widgetSlug: targetSlug });
      return imported;
    },
  } satisfies Partial<RpcHandlers>;
}
