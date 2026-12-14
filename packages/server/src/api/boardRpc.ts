import * as Schema from "effect/Schema";
import {
  BoardLayoutUpdate,
  BoardTemplate,
  ECHO_RPC_METHODS,
  EchoRpcError,
  type BoardId,
  type BoardSlug,
  type BoardWidgetId,
  type SpaceId,
  type WidgetId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import {
  requireActiveSpace,
  requireSpace,
  requireRpcString,
  requireRpcBoolean,
  requireScope,
  type RpcHandlers,
} from "./rpc.ts";
import { parseWidgetConfig, parseWidgetSize } from "./widgetInput.ts";

const isBoardTemplate = Schema.is(BoardTemplate);
const decodeBoardLayoutUpdate = Schema.decodeUnknownSync(BoardLayoutUpdate);

function widgetPosition(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new EchoRpcError({ code: "invalid_input", reason: "Invalid widget position." });
  }
  return value;
}

interface BoardServices {
  readonly store: OrchestrationStore;
}

export function createBoardHandlers({ store }: BoardServices) {
  return {
    [ECHO_RPC_METHODS.boardsInitialize]({ commit, actor, payload }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      const template = payload.template;
      if (!isBoardTemplate(template)) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Choose the default board or a blank canvas.",
        });
      }
      requireActiveSpace(store, spaceId);
      return commit(() => store.boards.initializeBoard(actor, spaceId, template));
    },

    [ECHO_RPC_METHODS.boardsCreate]({ commit, actor, payload }) {
      const spaceId = requireScope(payload);
      if (spaceId !== null) {
        requireSpace(store, spaceId);
      }
      return commit(() =>
        store.boards.createBoard(
          actor,
          spaceId,
          requireRpcString(payload, "slug") as BoardSlug,
          requireRpcString(payload, "title"),
        ),
      );
    },

    [ECHO_RPC_METHODS.boardsRename]({ commit, actor, payload }) {
      const boardId = requireRpcString(payload, "boardId") as BoardId;
      if (!store.boards.getBoard(boardId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
      }
      return commit(() =>
        store.boards.renameBoard(actor, boardId, requireRpcString(payload, "title")),
      );
    },

    [ECHO_RPC_METHODS.boardsReorder]({ commit, actor, payload }) {
      const spaceId = requireScope(payload);
      if (spaceId) requireSpace(store, spaceId);
      if (
        !Array.isArray(payload.boardIds) ||
        payload.boardIds.some((id) => typeof id !== "string" || !id.trim())
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Expected a list of board IDs.",
        });
      }
      return commit(() =>
        store.boards.reorderBoards(actor, spaceId, payload.boardIds as BoardId[]),
      );
    },

    [ECHO_RPC_METHODS.boardsDelete]({ commit, actor, payload }) {
      const boardId = requireRpcString(payload, "boardId") as BoardId;
      const board = store.boards.getBoard(boardId);
      if (board && (board.slug === "board" || board.id === "board_root_default")) {
        throw new EchoRpcError({
          code: "forbidden",
          reason: "The default board cannot be deleted.",
        });
      }
      return commit(() => ({ removed: store.boards.deleteBoard(actor, boardId) }));
    },

    [ECHO_RPC_METHODS.boardsPlaceWidget]({ commit, actor, payload }) {
      const boardId = requireRpcString(payload, "boardId") as BoardId;
      const widgetId = requireRpcString(payload, "widgetId") as WidgetId;
      if (!store.boards.getBoard(boardId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
      }
      const widget = store.boards.getWidget(widgetId);
      if (!widget) {
        throw new EchoRpcError({ code: "not_found", reason: `Widget not found: ${widgetId}` });
      }
      if (widget.status === "building") {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Widget is still building and will be placed once its build completes.",
        });
      }
      const size = parseWidgetSize(payload.size);
      return commit(() =>
        store.boards.placeBoardWidget(
          actor,
          boardId,
          widgetId,
          size,
          payload.position === undefined ? undefined : widgetPosition(payload.position),
        ),
      );
    },

    [ECHO_RPC_METHODS.boardsUpdateWidget]({ commit, actor, payload }) {
      const boardWidgetId = requireRpcString(payload, "boardWidgetId") as BoardWidgetId;
      if (!store.boards.getBoardWidget(boardWidgetId)) {
        throw new EchoRpcError({
          code: "not_found",
          reason: `Board widget placement not found: ${boardWidgetId}`,
        });
      }
      const size = payload.size === undefined ? undefined : parseWidgetSize(payload.size);
      return commit(() =>
        store.boards.updateBoardWidget(actor, boardWidgetId, {
          ...(size === undefined ? {} : { size }),
          ...(payload.position === undefined ? {} : { position: widgetPosition(payload.position) }),
          ...(payload.hidden === undefined ? {} : { hidden: requireRpcBoolean(payload, "hidden") }),
          ...(payload.config === undefined ? {} : { config: parseWidgetConfig(payload.config) }),
        }),
      );
    },

    [ECHO_RPC_METHODS.boardsSetLayout]({ commit, actor, payload }) {
      let update: BoardLayoutUpdate;
      try {
        update = decodeBoardLayoutUpdate(payload);
      } catch {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "Invalid board layout. Check the widget IDs, sizes and grid coordinates.",
        });
      }
      return commit(() => store.boards.setBoardLayout(actor, update));
    },

    [ECHO_RPC_METHODS.boardsRemoveWidget]({ commit, actor, payload }) {
      return commit(() => ({
        removed: store.boards.removeBoardWidget(
          actor,
          requireRpcString(payload, "boardWidgetId") as BoardWidgetId,
        ),
      }));
    },
  } satisfies Partial<RpcHandlers>;
}
