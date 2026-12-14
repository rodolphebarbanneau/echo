import { nowIso } from "../time.ts";
import {
  BOARD_LAYOUT_COLUMNS,
  BOARD_LAYOUT_MAX_ROW,
  BUILTIN_WIDGET_DEFS,
  EMPTY_WIDGET_CONFIG_DIGEST,
  EchoRpcError,
  boardColumnRows,
  boardColumnWidth,
  groupBoardColumns,
  normalizeBoardLayout,
  placeBoardWidgetBeside,
  removeBoardLayoutItem,
  resolveBoardLayout,
  sameBoardWidgetLayout,
  stackBoardWidget,
  type AnyWidgetSlug,
  type Board,
  type BoardId,
  type BoardLayoutCommit,
  type BoardLayoutItem,
  type BoardLayoutUpdate,
  type BoardSlug,
  type BoardTemplate,
  type BoardWidget,
  type BoardWidgetId,
  type BoardWidgetLayout,
  type EchoDeltaEntity,
  type SpaceId,
  type WidgetApproval,
  type WidgetId,
  type WidgetRecord,
  type WidgetSize,
  type WidgetSnapshot,
} from "@echo/contracts";
import { newId } from "../recordIdentity.ts";
import { isBuiltinWidgetSlug } from "../widgets/widgetIdentity.ts";
import {
  mapBoard,
  mapBoardWidget,
  mapWidget,
  mapWidgetApproval,
  storedLayout,
  type RestoreAnchor,
  type StackAnchor,
} from "./rows.ts";
import type { StoreTransactions } from "./StoreTransactions.ts";

function restoreAnchor(
  items: readonly BoardLayoutItem[],
  index: number,
): RestoreAnchor | undefined {
  const { id, layout } = items[index]!;
  const following = items[index + 1];
  if (layout.stack || following?.layout.stack) {
    const column = groupBoardColumns(items).find((group) => group.some((card) => card.id === id))!;
    const rows = boardColumnRows(column);
    const y = rows.findIndex((line) => line.some((card) => card.id === id));
    const line = rows[y]!;
    const x = line.findIndex((card) => card.id === id);
    // Hiding the only card above or below a split line dissolves the
    // remaining line into ordinary columns. Keep its membership privately.
    const peers = rows.length === 2 && line.length === 1 ? rows[1 - y] : undefined;
    return {
      above: rows[y - 1]?.at(-1)?.id ?? null,
      below: rows[y + 1]?.[0]?.id ?? null,
      ...(x > 0 && { left: line[x - 1]!.id }),
      ...(x + 1 < line.length && { right: line[x + 1]!.id }),
      ...(peers && peers.length > 1 && { peers: peers.map((peer) => peer.id) }),
    };
  }
  // When the whole row disappears, reopen it before the same successor.
  if (layout.column === 0 && following && following.layout.row > layout.row) {
    return { id: following.id, row: following.layout.row };
  }
  return undefined;
}

function restoreInStack(
  items: readonly BoardLayoutItem[],
  card: BoardLayoutItem,
  anchor: StackAnchor,
): readonly BoardLayoutItem[] | null {
  const right = items.find((item) => item.id === anchor.right);
  const horizontal = right ?? items.find((item) => item.id === anchor.left);
  const below = items.find((item) => item.id === anchor.below);
  const target = horizontal ?? below ?? items.find((item) => item.id === anchor.above);
  if (!target) return null;

  const side = target === right || target === below ? "before" : "after";
  const staged = [...items, card];
  const peers = anchor.peers;
  if (peers) {
    // Only regroup the original peers if they are still adjacent standalone
    // columns in order. Never capture another card or tear apart a new stack.
    const start = items.findIndex((item) => item.id === peers[0]);
    if (start < 0) return null;
    for (const [offset, id] of peers.entries()) {
      const peer = items[start + offset];
      if (
        peer?.id !== id ||
        peer.layout.row !== target.layout.row ||
        peer.layout.stack ||
        items[start + offset + 1]?.layout.stack
      ) {
        return null;
      }
      if (offset > 0) {
        staged[start + offset] = {
          id,
          layout: { ...peer.layout, stack: offset, beside: true },
        };
      }
    }
  }
  const next = horizontal
    ? placeBoardWidgetBeside(staged, card.id, target.id, side)
    : stackBoardWidget(staged, card.id, target.id, side, true);
  // A drag can fit a card into a smaller slot, but restoring should preserve
  // its saved width. A rejected insertion leaves the card on its staging row.
  const restored = next.find((item) => item.id === card.id)?.layout;
  return restored?.row === target.layout.row && restored.width === card.layout.width ? next : null;
}

function matchesPlacement(
  widget: BoardWidget | undefined,
  position: number,
  size: WidgetSize,
  layout: BoardWidgetLayout | null,
): boolean {
  return (
    widget?.position === position &&
    widget.size === size &&
    sameBoardWidgetLayout(widget.layout, layout)
  );
}

function validateLayoutUpdate(
  current: ReadonlyMap<BoardWidgetId, BoardWidget>,
  { expected, placements }: BoardLayoutUpdate,
): void {
  if (
    expected.length !== current.size ||
    new Set(expected.map((entry) => entry.boardWidgetId)).size !== current.size ||
    expected.some(
      ({ boardWidgetId, position, size, layout }) =>
        !matchesPlacement(current.get(boardWidgetId), position, size, layout),
    )
  ) {
    throw new EchoRpcError({
      code: "conflict",
      reason: "The board layout changed while you were editing. Reload the layout and try again.",
    });
  }
  if (
    placements.length !== current.size ||
    new Set(placements.map((entry) => entry.boardWidgetId)).size !== current.size ||
    placements.some((entry) => !current.has(entry.boardWidgetId))
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Include each visible widget on this board exactly once.",
    });
  }
  // Undo can restore a mix of manual and automatic placements. Only the manual
  // slots reserve cells. Reject edits that would change when rendered.
  const manual = placements.flatMap(({ boardWidgetId: id, layout }) =>
    layout ? [{ id, layout }] : [],
  );
  const canonical = normalizeBoardLayout(manual);
  if (
    manual.some(
      ({ layout }, index) =>
        layout.column + layout.width > BOARD_LAYOUT_COLUMNS ||
        !sameBoardWidgetLayout(layout, canonical[index]?.layout),
    )
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason:
        "Place widgets from the top left without gaps or overlaps. Keep cards in reading order within each stack and leave at most one blank row between groups.",
    });
  }
}

export class BoardStore {
  private readonly transactions: StoreTransactions;
  private readonly snapshotVersions = new Map<WidgetId, symbol>();

  constructor(transactions: StoreTransactions) {
    this.transactions = transactions;
  }

  private get db() {
    return this.transactions.database.db;
  }

  seedDefaults(): void {
    const now = nowIso();
    this.transactions.database.transaction(() => {
      for (const def of BUILTIN_WIDGET_DEFS) {
        const id = `builtin_${def.slug}` as WidgetId;
        this.db
          .prepare(
            `INSERT OR IGNORE INTO widget (id, kind, slug, origin, status, manifest_json, manifest_digest, code_digest, git_commit_sha, updated_at)
             VALUES (?, 'builtin', ?, 'local', 'ok', NULL, 'builtin', 'builtin', NULL, ?)`,
          )
          .run(id, def.slug, now);
      }
      const existingRoot = this.db
        .prepare(`SELECT id FROM board WHERE space_id IS NULL AND slug = 'board'`)
        .get() as { readonly id: string } | undefined;
      if (!existingRoot) this.insertInitialBoard("board_root_default" as BoardId, null, "default");
    });
  }

  getBoard(boardId: BoardId): Board | null {
    const row = this.db.prepare(`SELECT * FROM board WHERE id = ?`).get(boardId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapBoard(row) : null;
  }

  getBoardWidget(boardWidgetId: BoardWidgetId): BoardWidget | null {
    const row = this.db.prepare(`SELECT * FROM board_widget WHERE id = ?`).get(boardWidgetId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapBoardWidget(row) : null;
  }

  initializeBoard(actor: string, spaceId: SpaceId, template: BoardTemplate): Board {
    const boardId = newId("brd") as BoardId;
    return this.transactions.commit(
      actor,
      "board.created",
      "board",
      boardId,
      { spaceId, template },
      (emit) => {
        // Check inside the write transaction so two clients cannot seed the same Space.
        if (this.db.prepare("SELECT 1 FROM board WHERE space_id = ? LIMIT 1").get(spaceId)) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "This Space already has a board. Refresh to see it.",
          });
        }
        return this.insertInitialBoard(boardId, spaceId, template, emit);
      },
    );
  }

  private insertInitialBoard(
    boardId: BoardId,
    spaceId: SpaceId | null,
    template: BoardTemplate,
    emit?: (delta: EchoDeltaEntity) => void,
  ): Board {
    const board: Board = {
      id: boardId,
      spaceId,
      slug: "board" as BoardSlug,
      title: "Board",
      position: 0,
    };
    this.insertBoard(board);
    emit?.({ kind: "board", value: board });
    if (template === "blank") return board;

    const root = spaceId === null;
    let position = 0;
    for (const def of BUILTIN_WIDGET_DEFS) {
      if (!(root ? def.rootDefault : def.spaceDefault)) continue;
      const placement = this.insertBoardWidget({
        id: (root ? `bw_root_${def.slug}` : newId("bw")) as BoardWidgetId,
        boardId,
        widgetId: this.getWidgetBySlug(def.slug)!.id,
        size: def.defaultSize,
        position: position++,
      });
      emit?.({ kind: "board_widget", value: placement });
    }
    return board;
  }

  private insertBoard(board: Board): void {
    this.db
      .prepare(`INSERT INTO board (id, space_id, slug, title, position) VALUES (?, ?, ?, ?, ?)`)
      .run(board.id, board.spaceId, board.slug, board.title, board.position);
  }

  createBoard(actor: string, spaceId: SpaceId | null, slug: BoardSlug, title: string): Board {
    const existingRows = this.db
      .prepare(
        spaceId === null
          ? `SELECT slug FROM board WHERE space_id IS NULL`
          : `SELECT slug FROM board WHERE space_id = ?`,
      )
      .all(...(spaceId === null ? [] : [spaceId])) as Array<{ readonly slug: string }>;
    if (spaceId !== null && existingRows.length === 0) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Choose the first board for this Space before adding another board.",
      });
    }
    const existingSlugs = new Set<string>(existingRows.map((r) => r.slug));
    // Reserve "board" exclusively for the default Root / space board.
    existingSlugs.add("board");

    let uniqueSlug: string = slug;
    if (existingSlugs.has(uniqueSlug)) {
      let suffix = 2;
      while (true) {
        const suffixText = `-${suffix}`;
        const candidate = `${slug.slice(0, Math.max(1, 63 - suffixText.length))}${suffixText}`;
        if (!existingSlugs.has(candidate)) {
          uniqueSlug = candidate;
          break;
        }
        suffix += 1;
      }
    }

    const maxRow = this.db
      .prepare(
        spaceId === null
          ? `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE space_id IS NULL`
          : `SELECT COALESCE(MAX(position), -1) AS maxPos FROM board WHERE space_id = ?`,
      )
      .get(...(spaceId === null ? [] : [spaceId])) as { readonly maxPos: number };
    const board: Board = {
      id: newId("brd") as BoardId,
      spaceId,
      slug: uniqueSlug as BoardSlug,
      title,
      position: maxRow.maxPos + 1,
    };
    return this.transactions.commit(
      actor,
      "board.created",
      "board",
      board.id,
      { slug: board.slug, title },
      (emit) => {
        this.insertBoard(board);
        emit({ kind: "board", value: board });
        return board;
      },
    );
  }

  renameBoard(actor: string, boardId: BoardId, title: string): Board {
    const row = this.db.prepare(`SELECT * FROM board WHERE id = ?`).get(boardId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`Board not found: ${boardId}`);
    const updated: Board = { ...mapBoard(row), title };
    return this.transactions.commit(actor, "board.renamed", "board", boardId, { title }, (emit) => {
      this.db.prepare(`UPDATE board SET title = ? WHERE id = ?`).run(title, boardId);
      emit({ kind: "board", value: updated });
      return updated;
    });
  }

  reorderBoards(actor: string, spaceId: SpaceId | null, ids: readonly BoardId[]): readonly Board[] {
    return this.transactions.commit(
      actor,
      "boards.reordered",
      "boards",
      spaceId ?? "root",
      { ids },
      (emit) => {
        const current = this.db.prepare("SELECT * FROM board WHERE space_id IS ?").all(spaceId);
        const byId = new Map(current.map((row) => [row.id, mapBoard(row)]));
        if (
          !ids.length ||
          ids.length !== current.length ||
          ids.some((id) => !byId.has(id)) ||
          new Set(ids).size !== ids.length
        ) {
          throw new EchoRpcError({
            code: "conflict",
            reason: "Supply each board in the selected scope exactly once. Refresh and retry.",
          });
        }
        const move = this.db.prepare("UPDATE board SET position = ? WHERE id = ?");
        return ids.map((id, position) => {
          const board = byId.get(id)!;
          if (board.position === position) return board;
          move.run(position, id);
          const updated = { ...board, position };
          emit({ kind: "board", value: updated });
          return updated;
        });
      },
    );
  }

  deleteBoard(actor: string, boardId: BoardId): boolean {
    const existing = this.getBoard(boardId);
    if (!existing) return false;
    if (existing.slug === "board" || existing.id === ("board_root_default" as BoardId)) {
      throw new Error("Cannot delete the default board.");
    }
    return this.transactions.commit(actor, "board.deleted", "board", boardId, {}, (emit) => {
      const placements = this.db
        .prepare(`SELECT id FROM board_widget WHERE board_id = ?`)
        .all(boardId) as Array<{ readonly id: string }>;
      const res = this.db.prepare(`DELETE FROM board WHERE id = ?`).run(boardId);
      if (Number(res.changes) > 0) {
        for (const p of placements) {
          emit({ kind: "board_widget_deleted", id: p.id as BoardWidgetId });
        }
        emit({ kind: "board_deleted", id: boardId });
        return true;
      }
      return false;
    });
  }

  private insertBoardWidget(
    placement: Pick<BoardWidget, "id" | "boardId" | "widgetId" | "size" | "position">,
  ): BoardWidget {
    this.db
      .prepare(
        `INSERT INTO board_widget (id, board_id, widget_id, size, position, hidden, config_json)
         VALUES (?, ?, ?, ?, ?, 0, '{}')`,
      )
      .run(placement.id, placement.boardId, placement.widgetId, placement.size, placement.position);
    return { ...placement, hidden: false, config: {}, configDigest: EMPTY_WIDGET_CONFIG_DIGEST };
  }

  placeBoardWidget(
    actor: string,
    boardId: BoardId,
    widgetId: WidgetId,
    size: WidgetSize,
    position?: number,
  ): BoardWidget {
    const maxRow = this.db
      .prepare(`SELECT COALESCE(MAX(position), -1) AS maxPos FROM board_widget WHERE board_id = ?`)
      .get(boardId) as { readonly maxPos: number };
    const id = newId("bw") as BoardWidgetId;
    return this.transactions.commit(
      actor,
      "board.widget_placed",
      "board_widget",
      id,
      { boardId, widgetId },
      (emit) => {
        const bw = this.insertBoardWidget({
          id,
          boardId,
          widgetId,
          size,
          position: position ?? maxRow.maxPos + 1,
        });
        emit({ kind: "board_widget", value: bw });
        return bw;
      },
    );
  }

  updateBoardWidget(
    actor: string,
    boardWidgetId: BoardWidgetId,
    patch: Partial<Pick<BoardWidget, "size" | "position" | "hidden" | "config">>,
  ): BoardWidget {
    const row = this.db.prepare(`SELECT * FROM board_widget WHERE id = ?`).get(boardWidgetId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`BoardWidget not found: ${boardWidgetId}`);
    const current = mapBoardWidget(row);
    const size = patch.size ?? current.size;
    const savedAnchor = current.hidden ? storedLayout(row.layout_json).anchor : undefined;
    return this.transactions.commit(
      actor,
      "board.widget_updated",
      "board_widget",
      boardWidgetId,
      { ...patch },
      (emit) => {
        let position = patch.position ?? current.position;
        let layout =
          size === current.size && position === current.position ? current.layout : undefined;
        let anchor = savedAnchor;
        if (!current.hidden && current.layout && (patch.hidden === true || !layout)) {
          // A direct size or position change returns this widget to automatic
          // placement. Its former stack still needs contiguous positions.
          const previous = this.closePlacementGaps([current], emit);
          // Older sparse layouts can differ from the normalized slots the user saw.
          if (layout) {
            const index = previous.findIndex((item) => item.id === boardWidgetId);
            layout = previous[index]!.layout;
            anchor = restoreAnchor(previous, index);
            if (anchor) position = index;
          } else if (patch.position === undefined) {
            position = previous.length - 1;
          }
        } else if (current.hidden && patch.hidden === false) {
          ({ position, layout } = this.restorePlacement(
            current,
            position,
            layout,
            savedAnchor,
            emit,
          ));
          anchor = undefined;
        }
        const row = this.db
          .prepare(
            `UPDATE board_widget SET size = ?, position = ?, hidden = ?, config_json = ?,
              layout_json = ?
             WHERE id = ? RETURNING *`,
          )
          .get(
            size,
            position,
            (patch.hidden ?? current.hidden) ? 1 : 0,
            JSON.stringify(patch.config ?? current.config),
            layout ? JSON.stringify({ ...layout, anchor }) : null,
            boardWidgetId,
          )!;
        const updated = mapBoardWidget(row);
        emit({ kind: "board_widget", value: updated });
        return updated;
      },
    );
  }

  private visibleBoardWidgets(boardId: BoardId): BoardWidget[] {
    return this.db
      .prepare("SELECT * FROM board_widget WHERE board_id = ? AND hidden = 0 ORDER BY position, id")
      .all(boardId)
      .map(mapBoardWidget);
  }

  private layoutWriter(emit: (delta: EchoDeltaEntity) => void) {
    const move = this.db.prepare(
      `UPDATE board_widget SET position = ?, size = ?, layout_json = ? WHERE id = ? RETURNING *`,
    );
    return (
      widget: BoardWidget,
      position: number,
      size: WidgetSize,
      layout: BoardWidgetLayout | null,
    ) => {
      if (matchesPlacement(widget, position, size, layout)) return;
      const updated = mapBoardWidget(
        move.get(position, size, layout && JSON.stringify(layout), widget.id)!,
      );
      emit({ kind: "board_widget", value: updated });
    };
  }

  // Resolve all removals on a single board before publishing its final sibling
  // positions, and return the original visual slots so hide can be reversed.
  private closePlacementGaps(
    removed: readonly BoardWidget[],
    emit: (delta: EchoDeltaEntity) => void,
  ): readonly BoardLayoutItem[] {
    const manual = removed.find((entry) => entry.layout && !entry.hidden);
    if (!manual) return [];
    const visible = this.visibleBoardWidgets(manual.boardId);
    const current = new Map(visible.map((entry) => [entry.id, entry]));
    const previous = resolveBoardLayout(visible);
    let next = previous;
    for (const entry of removed) {
      if (!entry.hidden) next = removeBoardLayoutItem(next, entry.id);
    }
    const move = this.layoutWriter(emit);
    next.forEach((item, index) => {
      const source = current.get(item.id)!;
      move(source, index, source.size, item.layout);
    });
    return previous;
  }

  private restorePlacement(
    widget: BoardWidget,
    position: number,
    layout: BoardWidgetLayout | undefined,
    anchor: RestoreAnchor | undefined,
    emit: (delta: EchoDeltaEntity) => void,
  ) {
    const visible = this.visibleBoardWidgets(widget.boardId);
    const append = (visible.at(-1)?.position ?? -1) + 1;
    if (!layout) {
      const taken = visible.some((entry) => entry.position === position);
      return { position: taken ? append : position, layout };
    }
    // A board reset while this widget was hidden removed all saved slots.
    // Reintroducing just this one would move every automatic widget below it.
    if (visible.length && visible.every((entry) => !entry.layout)) {
      return { position: append, layout: undefined };
    }

    const current = new Map(visible.map((entry) => [entry.id, entry]));
    const next = this.reinsertPlacement(current, widget, position, layout, anchor);
    if (next.at(-1)!.layout.row > BOARD_LAYOUT_MAX_ROW) {
      throw new EchoRpcError({
        code: "conflict",
        reason: "Make room on this board before restoring the widget.",
      });
    }
    const move = this.layoutWriter(emit);
    next.forEach((item, index) => {
      if (item.id === widget.id) return;
      const source = current.get(item.id)!;
      move(source, index, source.size, item.layout);
    });
    const index = next.findIndex((entry) => entry.id === widget.id);
    return { position: index, layout: next[index]!.layout };
  }

  private reinsertPlacement(
    current: ReadonlyMap<BoardWidgetId, BoardWidget>,
    widget: BoardWidget,
    position: number,
    saved: BoardWidgetLayout,
    anchor: RestoreAnchor | undefined,
  ): readonly BoardLayoutItem[] {
    // Reserve automatic additions too. If both neighbours disappeared, restore
    // as a standalone card rather than joining a different stack by accident.
    const items = resolveBoardLayout([...current.values()]);
    const { stack: _stack, beside: _beside, ...layout } = saved;
    if (anchor && "above" in anchor && items.length) {
      const row = items.at(-1)!.layout.row + 1;
      const card = { id: widget.id, layout: { ...layout, row, column: 0 } };
      const next = restoreInStack(items, card, anchor);
      if (next) return next;
    }
    // Only reopen a row when the same successor still starts at this position.
    // A shared row or an intervening rearrangement uses the available space below.
    const following = items[position];
    const reopen =
      anchor &&
      "row" in anchor &&
      following?.id === anchor.id &&
      following.layout.column === 0 &&
      following.layout.row <= anchor.row &&
      (items[position - 1]?.layout.row ?? -1) < layout.row
        ? anchor.row - following.layout.row
        : 0;
    // Reverse the slide only when the whole suffix still fits. A resized card
    // crossing the insertion point from the left must stay where it was put.
    const row = groupBoardColumns(items.filter((entry) => entry.layout.row === layout.row));
    const used = row.reduce((sum, column) => sum + boardColumnWidth(column), 0);
    const slide =
      row.some(([head]) => head!.layout.column === layout.column) &&
      used + layout.width <= BOARD_LAYOUT_COLUMNS;
    const reserved = items.map(({ id, layout: slot }, index) => ({
      ...current.get(id)!,
      layout:
        reopen && index >= position
          ? { ...slot, row: slot.row + reopen }
          : slide && slot.row === layout.row && slot.column >= layout.column
            ? { ...slot, column: slot.column + layout.width }
            : slot,
      position: index,
    }));
    return resolveBoardLayout([
      ...reserved,
      { ...widget, layout, position: reserved.length, hidden: false },
    ]);
  }

  setBoardLayout(actor: string, update: BoardLayoutUpdate): BoardLayoutCommit {
    const { boardId, placements } = update;
    this.transactions.commit(actor, "board.layout_updated", "board", boardId, {}, (emit) => {
      if (!this.getBoard(boardId)) {
        throw new EchoRpcError({ code: "not_found", reason: `Board not found: ${boardId}` });
      }
      const visible = this.visibleBoardWidgets(boardId);
      const current = new Map(visible.map((widget) => [widget.id, widget]));
      validateLayoutUpdate(current, update);
      const move = this.layoutWriter(emit);
      placements.forEach(({ boardWidgetId, size, layout }, position) => {
        move(current.get(boardWidgetId)!, position, size, layout);
      });
    });
    return { revision: this.transactions.database.getRevision() };
  }

  removeBoardWidget(actor: string, boardWidgetId: BoardWidgetId): boolean {
    return this.transactions.commit(
      actor,
      "board.widget_removed",
      "board_widget",
      boardWidgetId,
      {},
      (emit) => {
        const widget = this.getBoardWidget(boardWidgetId);
        if (!widget) return false;
        this.closePlacementGaps([widget], emit);
        this.db.prepare(`DELETE FROM board_widget WHERE id = ?`).run(boardWidgetId);
        emit({ kind: "board_widget_deleted", id: boardWidgetId });
        return true;
      },
    );
  }

  listBoards(spaceId?: SpaceId | null): readonly Board[] {
    const rows =
      spaceId === undefined
        ? this.db.prepare("SELECT * FROM board ORDER BY position ASC").all()
        : this.db
            .prepare("SELECT * FROM board WHERE space_id IS ? ORDER BY position ASC")
            .all(spaceId);
    return rows.map(mapBoard);
  }

  listWidgets(): readonly WidgetRecord[] {
    return this.db.prepare("SELECT * FROM widget ORDER BY slug ASC").all().map(mapWidget);
  }

  listPlacements(widgetId: WidgetId): readonly BoardWidget[] {
    return this.db
      .prepare("SELECT * FROM board_widget WHERE widget_id = ? ORDER BY position, id")
      .all(widgetId)
      .map(mapBoardWidget);
  }

  // Persist the restriction with the widget reservation. A process restart
  // must not give a Space's builder authority over every board.
  getBuilderSpace(widgetId: WidgetId): SpaceId | null {
    const row = this.db
      .prepare("SELECT value_json FROM echo_meta WHERE key = ?")
      .get("widget.builder.space:" + widgetId);
    if (!row) return null;
    const value: unknown = JSON.parse(String(row.value_json));
    if (typeof value !== "string" || !value.trim())
      throw new Error("Cannot verify widget builder scope.");
    return value as SpaceId;
  }

  // Only a running sandbox needs this identity. Even an identical reapproval in
  // the same millisecond must fence off a render started under the previous grant.
  widgetSnapshotVersion(widgetId: WidgetId): symbol {
    let version = this.snapshotVersions.get(widgetId);
    if (!version) {
      version = Symbol();
      this.snapshotVersions.set(widgetId, version);
    }
    return version;
  }

  private invalidateWidgetSnapshots(widgetId: WidgetId): void {
    this.db.prepare("DELETE FROM widget_snapshot WHERE widget_id = ?").run(widgetId);
    this.snapshotVersions.delete(widgetId);
  }

  saveWidget(actor: string, widget: WidgetRecord, builderSpace?: SpaceId | null): WidgetRecord {
    const existingById = this.getWidget(widget.id);
    const existingBySlug = this.getWidgetBySlug(widget.slug);
    const existing = existingById ?? existingBySlug;
    if (widget.kind === "custom") {
      if (isBuiltinWidgetSlug(widget.slug)) {
        throw new Error(`Cannot overwrite reserved built-in widget slug "${widget.slug}".`);
      }
      if (existingById?.kind === "builtin") {
        throw new Error(`Cannot overwrite built-in widget "${existingById.slug}".`);
      }
      if (existingBySlug?.kind === "builtin") {
        throw new Error(`Cannot overwrite built-in widget "${existingBySlug.slug}".`);
      }
    }
    const builderThreadId = Object.prototype.hasOwnProperty.call(widget, "builderThreadId")
      ? (widget.builderThreadId ?? null)
      : (existing?.builderThreadId ?? null);
    const pendingBoardId = Object.prototype.hasOwnProperty.call(widget, "pendingBoardId")
      ? (widget.pendingBoardId ?? null)
      : (existing?.pendingBoardId ?? null);
    const buildPrompt = Object.prototype.hasOwnProperty.call(widget, "buildPrompt")
      ? (widget.buildPrompt ?? null)
      : (existing?.buildPrompt ?? null);
    // Builder writes omit appearance. Only an explicit null clears the user's choices.
    const appearance =
      widget.appearance === undefined ? (existing?.appearance ?? null) : widget.appearance;
    const persisted: WidgetRecord = {
      ...widget,
      appearance,
      builderThreadId,
      pendingBoardId,
      buildPrompt,
    };
    return this.transactions.commit(
      actor,
      "widget.saved",
      "widget",
      persisted.id,
      { slug: persisted.slug, status: persisted.status },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO widget (
               id, kind, slug, origin, status, manifest_json, manifest_digest, code_digest, git_commit_sha,
               builder_thread_id, pending_board_id, build_prompt, appearance_json, updated_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               origin = excluded.origin,
               status = excluded.status,
               manifest_json = excluded.manifest_json,
               manifest_digest = excluded.manifest_digest,
               code_digest = excluded.code_digest,
               git_commit_sha = excluded.git_commit_sha,
               builder_thread_id = excluded.builder_thread_id,
               pending_board_id = excluded.pending_board_id,
               build_prompt = excluded.build_prompt,
               appearance_json = excluded.appearance_json,
               updated_at = excluded.updated_at`,
          )
          .run(
            persisted.id,
            persisted.kind,
            persisted.slug,
            persisted.origin,
            persisted.status,
            persisted.manifest ? JSON.stringify(persisted.manifest) : null,
            persisted.manifestDigest,
            persisted.codeDigest,
            persisted.gitCommitSha,
            builderThreadId,
            pendingBoardId,
            buildPrompt,
            appearance ? JSON.stringify(appearance) : null,
            persisted.updatedAt,
          );
        // The widget delta invalidates the same variants on connected clients.
        if (
          existing &&
          (existing.codeDigest !== persisted.codeDigest ||
            existing.manifestDigest !== persisted.manifestDigest ||
            existing.origin !== persisted.origin)
        ) {
          this.invalidateWidgetSnapshots(persisted.id);
        }
        if (builderSpace !== undefined) {
          const key = "widget.builder.space:" + persisted.id;
          if (builderSpace === null)
            this.db.prepare("DELETE FROM echo_meta WHERE key = ?").run(key);
          else
            this.db
              .prepare(
                "INSERT OR REPLACE INTO echo_meta (key, value_json, updated_at) VALUES (?, ?, ?)",
              )
              .run(key, JSON.stringify(builderSpace), persisted.updatedAt);
        }
        emit({ kind: "widget", value: persisted });
        return persisted;
      },
    );
  }

  deleteWidget(actor: string, widgetId: WidgetId): boolean {
    const existing = this.getWidget(widgetId);
    if (!existing) return false;
    if (existing.kind === "builtin" || isBuiltinWidgetSlug(existing.slug)) {
      throw new Error(`Cannot delete built-in widget "${existing.slug}".`);
    }
    return this.transactions.commit(
      actor,
      "widget.deleted",
      "widget",
      widgetId,
      { slug: existing.slug },
      (emit) => {
        const placements = this.db
          .prepare(
            `SELECT * FROM board_widget WHERE widget_id = ? ORDER BY board_id, position DESC, id DESC`,
          )
          .all(widgetId)
          .map(mapBoardWidget);
        for (const removed of Map.groupBy(placements, (entry) => entry.boardId).values()) {
          this.closePlacementGaps(removed, emit);
        }
        const res = this.db.prepare(`DELETE FROM widget WHERE id = ?`).run(widgetId);
        if (Number(res.changes) === 0) return false;
        this.snapshotVersions.delete(widgetId);
        for (const p of placements) {
          emit({ kind: "board_widget_deleted", id: p.id });
        }
        this.db
          .prepare("DELETE FROM echo_meta WHERE key = ?")
          .run("widget.builder.space:" + widgetId);
        emit({ kind: "widget_deleted", id: widgetId });
        return true;
      },
    );
  }

  getWidget(widgetId: WidgetId): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE id = ?`).get(widgetId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapWidget(row) : null;
  }

  getWidgetBySlug(slug: AnyWidgetSlug | string): WidgetRecord | null {
    const row = this.db.prepare(`SELECT * FROM widget WHERE slug = ?`).get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? mapWidget(row) : null;
  }

  revokeWidgetApproval(actor: string, widgetId: WidgetId): void {
    const approval = this.getActiveWidgetApproval(widgetId);
    if (!approval) return;
    this.transactions.commit(actor, "widget.approval_revoked", "widget", widgetId, {}, (emit) => {
      const revokedAt = nowIso();
      this.db
        .prepare(
          `UPDATE widget_approval SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`,
        )
        .run(revokedAt, widgetId);
      this.invalidateWidgetSnapshots(widgetId);
      emit({ kind: "widget_approval", value: { ...approval, revokedAt } });
    });
  }

  saveWidgetApproval(actor: string, approval: WidgetApproval): WidgetApproval {
    return this.transactions.commit(
      actor,
      "widget.approved",
      "widget",
      approval.widgetId,
      { capabilitiesDigest: approval.capabilitiesDigest, codeDigest: approval.codeDigest },
      (emit) => {
        this.db
          .prepare(
            `UPDATE widget_approval SET revoked_at = ? WHERE widget_id = ? AND revoked_at IS NULL`,
          )
          .run(nowIso(), approval.widgetId);
        this.db
          .prepare(
            `INSERT INTO widget_approval (widget_id, capabilities_digest, code_digest, approved_by_session_id, approved_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            approval.widgetId,
            approval.capabilitiesDigest,
            approval.codeDigest,
            approval.approvedBySessionId,
            approval.approvedAt,
          );
        this.invalidateWidgetSnapshots(approval.widgetId);
        emit({ kind: "widget_approval", value: approval });
        return approval;
      },
    );
  }

  getActiveWidgetApproval(widgetId: WidgetId): WidgetApproval | null {
    const row = this.db
      .prepare(
        `SELECT * FROM widget_approval WHERE widget_id = ? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1`,
      )
      .get(widgetId) as Record<string, unknown> | undefined;
    return row ? mapWidgetApproval(row) : null;
  }

  saveWidgetSnapshot(actor: string, snapshot: WidgetSnapshot): WidgetSnapshot {
    return this.transactions.commit(
      actor,
      "widget.refreshed",
      "widget",
      snapshot.widgetId,
      { size: snapshot.size, hasError: snapshot.error !== null },
      (emit) => {
        this.db
          .prepare(
            `INSERT INTO widget_snapshot (widget_id, size, config_digest, tree_json, data_json, error, refreshed_at, duration_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(widget_id, size, config_digest) DO UPDATE SET
               tree_json = excluded.tree_json,
               data_json = excluded.data_json,
               error = excluded.error,
               refreshed_at = excluded.refreshed_at,
               duration_ms = excluded.duration_ms`,
          )
          .run(
            snapshot.widgetId,
            snapshot.size,
            snapshot.configDigest,
            snapshot.tree ? JSON.stringify(snapshot.tree) : null,
            snapshot.data === undefined ? null : JSON.stringify(snapshot.data),
            snapshot.error,
            snapshot.refreshedAt,
            snapshot.durationMs,
          );
        emit({ kind: "widget_snapshot", value: snapshot });
        return snapshot;
      },
    );
  }
}
