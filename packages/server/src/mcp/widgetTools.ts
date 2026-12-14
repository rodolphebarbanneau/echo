import { nowIso } from "../time.ts";
import {
  widgetDisplayTitle,
  type BoardId,
  type WidgetSize,
  type WidgetSlug,
} from "@echo/contracts";
import type { OrchestratorTokenBinding } from "../engine/OrchestratorThreads.ts";
import { assertCustomWidgetSlug } from "../widgets/widgetIdentity.ts";
import { requireBuilderAccess } from "../widgets/builderScope.ts";
import {
  MAX_MCP_RESULT_BYTES,
  enforceMcpByteBudget,
  sliceUtf16Safe,
  truncateChars,
  truncateStringToUtf8Bytes,
  utf8ByteLength,
} from "./mcpResponseBudget.ts";
import {
  requireNonEmptyString,
  requireSpaceScope,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

const WIDGET_ENTRYPOINT_FILES = [
  "index.ts",
  "index.tsx",
  "index.js",
  "widget.ts",
  "widget.tsx",
  "widget.js",
] as const;

export function createWidgetTools({
  store,
  startWidgetBuild,
  widgetRepo,
  widgets,
  threads,
}: Pick<ToolServices, "store" | "startWidgetBuild" | "widgetRepo" | "widgets" | "threads">) {
  function requireWidgetScope(binding: OrchestratorTokenBinding, slug: string): WidgetSlug {
    if (binding.scope !== "widget" || !binding.widgetSlug) {
      throw new Error(
        "Scope violation: Only a dedicated widget builder thread may read, edit, or check custom widgets directly.",
      );
    }
    if (slug !== binding.widgetSlug) {
      throw new Error(
        `Scope violation: Widget builder thread is locked to "${binding.widgetSlug}" and cannot access "${slug}".`,
      );
    }
    return assertCustomWidgetSlug(binding.widgetSlug);
  }

  return {
    async echo_build_widget({ binding, args, actor }) {
      if (binding.scope !== "root" && binding.scope !== "space") {
        throw new Error("Only Root and Space orchestrators can call echo_build_widget.");
      }
      const prompt = requireNonEmptyString(args, "prompt");
      const slug =
        args.slug === undefined
          ? undefined
          : assertCustomWidgetSlug(requireNonEmptyString(args, "slug"));
      const requestedBoardId =
        args.targetBoardId === undefined || args.targetBoardId === null
          ? null
          : (requireNonEmptyString(args, "targetBoardId") as BoardId);
      const placeOnRootBoard = args.placeOnRootBoard === true;

      if (requestedBoardId !== null) {
        const board = store.boards.getBoard(requestedBoardId);
        if (!board) {
          throw new Error(`Board not found: "${requestedBoardId}".`);
        }
        if (binding.scope === "space" && board.spaceId !== binding.spaceId) {
          throw new Error(
            `Scope violation: Board "${requestedBoardId}" is outside space scope "${binding.spaceId}".`,
          );
        }
      }
      if (binding.scope === "space" && placeOnRootBoard) {
        throw new Error(
          `Scope violation: Space orchestrator "${binding.spaceId}" cannot place widgets on the Root board.`,
        );
      }

      if (!startWidgetBuild) {
        throw new Error("Widget build launcher is not configured on this Echo server.");
      }
      const res = await startWidgetBuild({
        actor,
        requester:
          binding.scope === "space"
            ? { scope: "space", spaceId: requireSpaceScope(binding) }
            : { scope: "root" },
        prompt,
        ...(slug !== undefined ? { slug } : {}),
        ...(requestedBoardId !== null ? { targetBoardId: requestedBoardId } : {}),
        ...(placeOnRootBoard ? { placeOnRootBoard: true } : {}),
      });
      return {
        widgetId: res.widget.id,
        slug: res.widget.slug,
        status: res.widget.status,
        builderThreadId: res.threadId,
        settingsPath: `/settings/widgets/${res.widget.slug}`,
      };
    },

    echo_read_widget({ binding, args }) {
      const slug = requireWidgetScope(binding, requireNonEmptyString(args, "slug"));
      const widget = store.boards.getWidgetBySlug(slug);
      const allFiles = widgetRepo ? widgetRepo.readFiles(slug) : {};
      if (!widget && Object.keys(allFiles).length === 0) {
        throw new Error(`Custom widget not found: "${slug}".`);
      }

      const widgetMeta = widget
        ? {
            id: widget.id,
            slug: widget.slug,
            title: widgetDisplayTitle(widget),
            status: widget.status,
            manifest: widget.manifest,
            gitCommitSha: widget.gitCommitSha,
            builderThreadId: widget.builderThreadId ?? null,
            pendingBoardId: widget.pendingBoardId ?? null,
            buildPrompt: widget.buildPrompt ? truncateChars(widget.buildPrompt, 1_000) : null,
            updatedAt: widget.updatedAt,
          }
        : null;

      const fileSizes = Object.fromEntries(
        Object.entries(allFiles).map(([k, v]) => [k, utf8ByteLength(v)]),
      );

      const requestedFile =
        typeof args.file === "string" && args.file.trim().length > 0 ? args.file.trim() : null;
      if (requestedFile !== null) {
        if (!Object.hasOwn(allFiles, requestedFile)) {
          throw new Error(
            `Widget file "${requestedFile}" not found in "${slug}" (available: ${Object.keys(allFiles).join(", ") || "none"}).`,
          );
        }
        const rawContent = allFiles[requestedFile]!;
        const textOffset =
          typeof args.textOffset === "number" && Number.isFinite(args.textOffset)
            ? Math.max(0, Math.floor(args.textOffset))
            : 0;
        const maxChars =
          typeof args.maxChars === "number" && Number.isFinite(args.maxChars)
            ? Math.min(16_000, Math.max(500, Math.floor(args.maxChars)))
            : 12_000;
        const sliced = sliceUtf16Safe(rawContent, textOffset, maxChars);
        const singleFilePayload = {
          widget: widgetMeta,
          file: requestedFile,
          content: sliced.slice,
          totalChars: rawContent.length,
          textOffset: sliced.startOffset,
          nextTextOffset: sliced.nextOffset,
          fileSizes,
        };
        return enforceMcpByteBudget(singleFilePayload, MAX_MCP_RESULT_BYTES, [
          () => {
            const smaller = sliceUtf16Safe(rawContent, textOffset, 6_000);
            singleFilePayload.content = smaller.slice;
            singleFilePayload.nextTextOffset = smaller.nextOffset;
          },
          () => {
            const tiny = sliceUtf16Safe(rawContent, textOffset, 2_500);
            singleFilePayload.content = tiny.slice;
            singleFilePayload.nextTextOffset = tiny.nextOffset;
          },
        ]).value;
      }

      // Pack all widget files within MAX_MCP_RESULT_BYTES, keeping widget.json & entrypoint prioritized.
      const sortedEntries = Object.entries(allFiles).sort(([a], [b]) => {
        const priority = (name: string) =>
          name === "widget.json"
            ? 0
            : (WIDGET_ENTRYPOINT_FILES as ReadonlyArray<string>).includes(name)
              ? 1
              : 2;
        return priority(a) - priority(b) || a.localeCompare(b);
      });
      const files: Record<string, string> = {};
      const truncatedFiles: Array<string> = [];
      const baseOverhead = utf8ByteLength(
        JSON.stringify({ widget: widgetMeta, fileSizes, files: {}, truncatedFiles: [] }),
      );
      let remainingBytes = Math.max(2_000, MAX_MCP_RESULT_BYTES - baseOverhead - 512);
      for (const [name, content] of sortedEntries) {
        const fileBytes = utf8ByteLength(content);
        if (fileBytes <= remainingBytes) {
          files[name] = content;
          remainingBytes -= fileBytes + utf8ByteLength(name) + 16;
        } else if (remainingBytes > 512) {
          const perFileCap = Math.max(256, Math.floor(remainingBytes * 0.7));
          files[name] = truncateStringToUtf8Bytes(
            content,
            perFileCap,
            `\n/* ... [truncated; call echo_read_widget({ slug: "${slug}", file: "${name}", textOffset }) to read more] */`,
          );
          truncatedFiles.push(name);
          remainingBytes -= utf8ByteLength(files[name]!) + utf8ByteLength(name) + 16;
        } else {
          truncatedFiles.push(name);
        }
      }
      const multiFilePayload: Record<string, unknown> = {
        widget: widgetMeta,
        files,
        ...(truncatedFiles.length > 0
          ? {
              fileSizes,
              truncatedFiles,
              hint: `Some files were truncated to stay under 20 KB. Call echo_read_widget({ slug: "${slug}", file, textOffset }) to read full contents.`,
            }
          : {}),
      };
      return enforceMcpByteBudget(multiFilePayload, MAX_MCP_RESULT_BYTES).value;
    },

    async echo_upsert_widget({ binding, args, actor }) {
      const slug = requireWidgetScope(binding, requireNonEmptyString(args, "slug"));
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
      const placeOnRootBoard = args.placeOnRootBoard === true;

      let explicitBoardId: BoardId | null = null;
      if (requestedBoardId !== null) {
        const board = store.boards.getBoard(requestedBoardId);
        if (!board) {
          throw new Error(`Board not found: "${requestedBoardId}".`);
        }
        explicitBoardId = board.id;
      } else if (placeOnRootBoard) {
        explicitBoardId = store.boards.listBoards(null)[0]?.id ?? null;
      }

      const existingBefore = store.boards.getWidgetBySlug(slug);
      const hadCompletedBefore = Boolean(
        existingBefore &&
        existingBefore.gitCommitSha !== null &&
        existingBefore.status !== "building",
      );
      const pendingBoardId = existingBefore?.pendingBoardId ?? null;
      const targetBoardId: BoardId | null = explicitBoardId ?? pendingBoardId;

      const originalScope = requireBuilderAccess(store, slug, targetBoardId);
      const record = widgets.saveWidgetFiles({
        actor,
        slug,
        files,
        commitMessage,
      });
      await threads.syncWidgetBuilderTitle(record);

      const check = await widgets.checkWidget(slug).catch((err: unknown) => ({
        ok: false,
        errors: [err instanceof Error ? err.message : String(err)],
        warnings: [],
        sizesChecked: [] as ReadonlyArray<WidgetSize>,
      }));
      widgets.requireCurrentWidget(record);

      let refreshed = false;
      let refreshError: string | null = null;
      if (record.status === "ok" && check.ok) {
        const defaultSize: WidgetSize = record.manifest?.defaultSize ?? "l";
        const validSizes = new Set<WidgetSize>(record.manifest?.sizes ?? [defaultSize]);
        const sizesToRefreshSet = new Set<WidgetSize>([defaultSize]);
        for (const bw of store.boards.listPlacements(record.id)) {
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
          const snapshot = await widgets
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
      let finalRecord = widgets.requireCurrentWidget(record);
      if (
        originalScope !== requireBuilderAccess(store, slug, targetBoardId) ||
        finalRecord.pendingBoardId !== record.pendingBoardId
      ) {
        throw new Error(`The target board for widget "${slug}" changed during validation.`);
      }

      if (completed) {
        if (targetBoardId !== null && store.boards.getBoard(targetBoardId) !== null) {
          const existingPlacement = store.boards
            .listPlacements(record.id)
            .find((bw) => bw.boardId === targetBoardId);
          if (!existingPlacement) {
            store.boards.placeBoardWidget(
              actor,
              targetBoardId,
              record.id,
              record.manifest?.defaultSize ?? "l",
            );
          } else if (existingPlacement.hidden) {
            store.boards.updateBoardWidget(actor, existingPlacement.id, { hidden: false });
          }
          placedOnBoardId = targetBoardId;
        }
        if (finalRecord.pendingBoardId !== null && finalRecord.pendingBoardId !== undefined) {
          finalRecord = store.boards.saveWidget(actor, {
            ...finalRecord,
            pendingBoardId: null,
            updatedAt: nowIso(),
          });
        }
      } else {
        // NEVER place on any board while incomplete!
        placedOnBoardId = null;
        if (!hadCompletedBefore && (record.status !== "needs_approval" || !check.ok)) {
          finalRecord = store.boards.saveWidget(actor, {
            ...finalRecord,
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
          finalRecord = store.boards.saveWidget(actor, {
            ...finalRecord,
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
    },

    echo_check_widget({ binding, args }) {
      const slug = requireWidgetScope(binding, requireNonEmptyString(args, "slug"));
      return widgets.checkWidget(slug);
    },
  } satisfies Partial<ToolHandlers>;
}
