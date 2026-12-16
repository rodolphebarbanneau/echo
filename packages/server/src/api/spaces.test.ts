// oxlint-disable effecttsgo/node-builtin-import -- The integration fixture creates and removes isolated, on-disk state synchronously.
import { nowIso } from "../time.ts";
import * as Fs from "node:fs";
import * as Os from "node:os";
import * as Path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import {
  BUILTIN_WIDGET_DEFS,
  DEFAULT_ROOT_BUDGETS,
  DEFAULT_SPACE_BUDGETS,
  ECHO_RPC_METHODS as rpc,
  type Board,
  type BoardLayoutUpdate,
  type BoardWidget,
  type BoardWidgetLayout,
  type EffectPayload,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type Space,
  type ThreadId,
  type WidgetId,
  type WidgetSlug,
} from "@echo/contracts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  ProviderInstanceId,
  type ModelSelection,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { GatewayThreadShell } from "../fleet/T3Gateway.ts";
import { WorkerModelConfigurationError } from "../fleet/workerModel.ts";
import type { EchoAuthenticatedUser, EchoHost } from "../host/EchoHost.ts";
import { OrchestrationEngine } from "./OrchestrationEngine.ts";
import { normalizeSpaceImage } from "./spaceImage.ts";

const user: EchoAuthenticatedUser = {
  sessionId: "test",
  subject: "user",
  scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
};
const environmentId = "master" as EnvironmentId;
const projectId = "native" as ProjectId;
const threadId = "worker" as ThreadId;
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function fixture(
  options: {
    readonly requireWorkerModel?: boolean;
    readonly listMasterOrchestratorHistory?: NonNullable<EchoHost["listMasterOrchestratorHistory"]>;
  } = {},
) {
  const echoHome = Fs.mkdtempSync(Path.join(Os.tmpdir(), "echo-spaces-"));
  cleanups.push(() => Fs.rmSync(echoHome, { recursive: true, force: true }));
  const launches: EffectPayload[] = [];
  const launchModels: Array<ModelSelection | null | undefined> = [];
  const shells: GatewayThreadShell[] = [];
  const created: ThreadId[] = [];
  const host: EchoHost = {
    echoHome,
    masterEnvironmentId: environmentId,
    masterLoopbackUrl: "http://127.0.0.1:3773",
    getMasterLoopbackToken: async () => "test",
    getSecret: async () => null,
    setSecret: async () => undefined,
    deleteSecret: async () => undefined,
    registerOrchestratorMcp: async () => undefined,
    ...(options.listMasterOrchestratorHistory
      ? { listMasterOrchestratorHistory: options.listMasterOrchestratorHistory }
      : {}),
    isInternalProject: async (id) => id === "old-internal",
    revokeMasterSession: async () => true,
    pollMasterShellDelta: async () => ({ environmentId, cursor: 1, threads: shells }),
    ensureMasterOrchestratorThread: async ({ existingThreadId }) => {
      const id = existingThreadId ?? (`orch_${created.length}` as ThreadId);
      if (!existingThreadId) created.push(id);
      return { threadId: id, projectId: "old-internal" as ProjectId };
    },
    sendMasterOrchestratorMessage: async (input) => {
      if (!input.threadId) throw new Error("Initial conversation was not allocated.");
      return { threadId: input.threadId, runId: null };
    },
    executeMasterEffect: async (effect, _commandId, workerModel) => {
      if (options.requireWorkerModel && !workerModel) {
        throw new WorkerModelConfigurationError({ message: "Choose an available model." });
      }
      launches.push(effect);
      launchModels.push(workerModel);
      return { threadId: `launched_${launches.length}` as ThreadId };
    },
  };
  const engine = new OrchestrationEngine({ host, disableBackgroundTimers: true });
  cleanups.push(() => engine.stop());
  await engine.start();
  const create = (name: string) =>
    engine.handleRpc(user, rpc.spacesCreate, {
      name,
      color: "#123456",
      description: "Corporate",
    }) as Promise<Space>;
  return { engine, create, host, launches, launchModels, shells, created };
}

function pngBase64(width = 1, pixelCount = 1) {
  const chunk = (type: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4, "ascii");
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from("metadata")),
    chunk("IDAT", deflateSync(Buffer.alloc(1 + pixelCount * 4))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

async function boardFixture() {
  const { engine, host } = await fixture();
  const root = engine.store.getSnapshot().boardWidgets;
  const { id: boardId } = (await engine.handleRpc(user, rpc.boardsCreate, {
    spaceId: null,
    slug: "layout",
    title: "Layout",
  })) as Board;
  const place = (index: number) =>
    engine.store.boards.placeBoardWidget("test", boardId, root[index]!.widgetId, "l");
  const first = place(0);
  const second = place(1);
  const hidden = engine.store.boards.updateBoardWidget("test", place(2).id, { hidden: true });
  const request: BoardLayoutUpdate = {
    boardId,
    expected: [first, second].map(({ id, position, size }) => ({
      boardWidgetId: id,
      size,
      position,
      layout: null,
    })),
    placements: [
      { boardWidgetId: second.id, size: "s", layout: { column: 0, row: 0, width: 3, height: 0 } },
      { boardWidgetId: first.id, size: "l", layout: { column: 3, row: 0, width: 6, height: 24 } },
    ],
  };
  const arrange = (tiles: readonly [BoardWidget, BoardWidgetLayout][]) =>
    engine.store.boards.setBoardLayout("test", {
      boardId,
      expected: tiles.map(([{ id, position, size, layout }]) => ({
        boardWidgetId: id,
        position,
        size,
        layout: layout ?? null,
      })),
      placements: tiles.map(([{ id, size }, layout]) => ({ boardWidgetId: id, size, layout })),
    });
  return { engine, host, first, second, hidden, other: root[0]!, request, arrange };
}

describe("First Space board", () => {
  it("keeps new Spaces undecided and persists either choice independently across restarts", async () => {
    const { engine, create, host } = await fixture();
    const root = engine.store.getSnapshot();
    const first = await create("Default");
    const second = await create("Blank");
    await create("Later");
    const before = engine.store.getSnapshot();
    expect(before.boards).toEqual(root.boards);
    expect(before.boardWidgets).toEqual(root.boardWidgets);

    const request = { spaceId: first.id, template: "default", mutationId: "starter" };
    const initialize = () =>
      engine.handleRpc(user, rpc.boardsInitialize, request) as Promise<Board>;
    const [board, retry] = await Promise.all([initialize(), initialize()]);
    expect(board).toMatchObject({ spaceId: first.id, slug: "board", title: "Board", position: 0 });
    expect(retry).toEqual(board);
    const snapshot = engine.store.getSnapshot();
    const placements = snapshot.boardWidgets.filter((w) => w.boardId === board.id);
    expect(placements).toMatchObject(
      BUILTIN_WIDGET_DEFS.filter((def) => def.spaceDefault).map((def, position) => ({
        widgetId: `builtin_${def.slug}`,
        size: def.defaultSize,
        position,
        hidden: false,
        config: {},
      })),
    );
    expect(engine.feed.getDeltasSince(before.revision)).toMatchObject([
      {
        revision: before.revision + 1,
        changes: [
          { kind: "board", value: board },
          ...placements.map((value) => ({ kind: "board_widget", value })),
          { kind: "activity" },
        ],
      },
    ]);

    const blank = (await engine.handleRpc(user, rpc.boardsInitialize, {
      spaceId: second.id,
      template: "blank",
      mutationId: "empty",
    })) as Board;
    expect(blank).toMatchObject({ spaceId: second.id, slug: "board", title: "Board", position: 0 });
    expect(engine.store.getSnapshot().boardWidgets).toEqual(snapshot.boardWidgets);
    await expect(
      engine.handleRpc(user, rpc.boardsDelete, { boardId: blank.id }),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    await expect(restarted.handleRpc(user, rpc.boardsInitialize, request)).resolves.toEqual(board);
    const restored = restarted.store.getSnapshot();
    expect(restored.boardWidgets).toEqual(snapshot.boardWidgets);
    expect(restored.boards).toHaveLength(root.boards.length + 2);
    expect(restored.boards).toEqual(expect.arrayContaining([...root.boards, board, blank]));
  });

  it("protects the first choice from invalid input, unauthorized clients and conflicting saves", async () => {
    const { engine, create } = await fixture();
    const { id: spaceId } = await create("First");
    const reader = { ...user, scopes: [AuthOrchestrationReadScope] };
    const input = { spaceId, template: "blank", mutationId: "blank" };
    await expect(engine.handleRpc(reader, rpc.boardsInitialize, input)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    for (const patch of [{ template: "empty" }, { template: undefined }, { spaceId: null }]) {
      await expect(
        engine.handleRpc(user, rpc.boardsInitialize, { ...input, ...patch }),
      ).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
    await expect(
      engine.handleRpc(user, rpc.boardsInitialize, { ...input, spaceId: "unknown" }),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      engine.handleRpc(user, rpc.boardsCreate, { spaceId, slug: "new", title: "New" }),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    const before = engine.store.getSnapshot();
    const results = await Promise.allSettled([
      engine.handleRpc(user, rpc.boardsInitialize, input),
      engine.handleRpc(user, rpc.boardsInitialize, {
        spaceId,
        template: "default",
        mutationId: "other",
      }),
    ]);
    expect(results).toMatchObject([
      { status: "fulfilled", value: { spaceId, slug: "board" } },
      { status: "rejected", reason: { code: "conflict" } },
    ]);
    const after = engine.store.getSnapshot();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.boards.filter((board) => board.spaceId === spaceId)).toHaveLength(1);
    expect(after.boardWidgets).toEqual(before.boardWidgets);
  });

  it("rolls back a failed template in full so the Space still offers both choices", async () => {
    const { engine, create } = await fixture();
    const { id: spaceId } = await create("Retry");
    const before = engine.store.getSnapshot();
    const db = engine.store.database.db;
    db.exec(`CREATE TRIGGER interrupt_seed BEFORE INSERT ON board_widget
      WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
    const request = { spaceId, template: "default", mutationId: "retry" };
    await expect(engine.handleRpc(user, rpc.boardsInitialize, request)).rejects.toMatchObject({
      code: "internal",
    });
    expect(engine.store.getSnapshot()).toEqual(before);
    expect(engine.feed.getDeltasSince(before.revision)).toEqual([]);
    db.exec("DROP TRIGGER interrupt_seed");
    await expect(engine.handleRpc(user, rpc.boardsInitialize, request)).resolves.toMatchObject({
      spaceId,
    });
  });
});

describe("Board layouts", () => {
  it("persists one revision, preserving concurrent configuration and hidden widgets", async () => {
    const { engine, host, first, second, hidden, request } = await boardFixture();
    const configured = engine.store.boards.updateBoardWidget("test", first.id, {
      config: { limit: 3 },
    });
    const before = engine.store.getSnapshot().revision;
    const save = () =>
      engine.handleRpc(user, rpc.boardsSetLayout, { ...request, mutationId: "save" });
    await expect(save()).resolves.toEqual({ revision: before + 1 });
    const updated = [
      { ...second, position: 0, size: "s", layout: request.placements[0]!.layout },
      { ...configured, position: 1, layout: request.placements[1]!.layout },
    ];
    await expect(save()).resolves.toEqual({ revision: before + 1 });
    expect(engine.feed.getDeltasSince(before)).toMatchObject([
      {
        revision: before + 1,
        changes: [
          { kind: "board_widget", value: updated[0] },
          { kind: "board_widget", value: updated[1] },
          { kind: "activity" },
        ],
      },
    ]);
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    expect(
      restarted.store.getSnapshot().boardWidgets.filter((w) => w.boardId === request.boardId),
    ).toEqual([...updated, hidden]);
    const patch = (id: string, fields: Record<string, unknown>) =>
      restarted.handleRpc(user, rpc.boardsUpdateWidget, { boardWidgetId: id, ...fields });
    await expect(patch(first.id, { config: { limit: 7 } })).resolves.toMatchObject({
      layout: request.placements[1]!.layout,
      config: { limit: 7 },
    });
    await patch(first.id, { hidden: true });
    await expect(patch(first.id, { hidden: false, size: "l", position: 1 })).resolves.toMatchObject(
      {
        layout: request.placements[1]!.layout,
        config: { limit: 7 },
      },
    );
    await expect(patch(second.id, { size: "xl" })).resolves.not.toHaveProperty("layout");
  });

  it("slides a row left on hide, reverses the slide on restore and reflows the same way on removal", async () => {
    const { engine, request, first, second, hidden } = await boardFixture();
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    const left = engine.store.boards.getBoardWidget(second.id)!;
    const right = engine.store.boards.getBoardWidget(first.id)!;
    const shifted = { ...right, position: 0, layout: { ...right.layout, column: 0 } };
    const before = engine.store.getSnapshot().revision;
    engine.store.boards.updateBoardWidget("test", second.id, { hidden: true });
    expect(engine.store.boards.getBoardWidget(first.id)).toEqual(shifted);
    expect(engine.feed.getDeltasSince(before)).toMatchObject([
      {
        revision: before + 1,
        changes: [
          { kind: "board_widget", value: shifted },
          { kind: "board_widget", value: { ...left, hidden: true } },
          { kind: "activity" },
        ],
      },
    ]);
    engine.store.boards.updateBoardWidget("test", second.id, { hidden: false });
    expect(engine.store.boards.getBoardWidget(first.id)).toEqual(right);
    expect(engine.store.boards.getBoardWidget(second.id)).toEqual(left);
    engine.store.boards.removeBoardWidget("test", second.id);
    expect(engine.store.boards.getBoardWidget(first.id)).toEqual(shifted);
    expect(engine.store.boards.getBoardWidget(hidden.id)).toEqual(hidden);
  });

  it("restores the visible slot of a widget saved with old sparse coordinates", async () => {
    const { engine, first, second } = await boardFixture();
    const tile = { row: 3, column: 2, width: 3, height: 4 };
    const seed = engine.store.database.db.prepare(
      "UPDATE board_widget SET layout_json = ? WHERE id = ?",
    );
    seed.run(JSON.stringify(tile), first.id);
    seed.run(JSON.stringify({ ...tile, column: 7 }), second.id);
    engine.store.boards.updateBoardWidget("test", first.id, { hidden: true });
    const restored = engine.store.boards.updateBoardWidget("test", first.id, { hidden: false });
    expect(restored.layout).toEqual({ ...tile, row: 0, column: 0 });
    expect(engine.store.boards.getBoardWidget(second.id)?.layout).toEqual({
      ...tile,
      row: 0,
      column: 3,
    });
  });

  it("keeps a tall card beside three independent heights through hide, restart and restore", async () => {
    const { engine, host, first, second, hidden, request } = await boardFixture();
    const third = engine.store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const fourth = engine.store.boards.placeBoardWidget("test", first.boardId, first.widgetId, "l");
    const tiles = [first, second, third, fourth];
    const tall = { column: 0, row: 0, width: 5, height: 9 };
    const top = { column: 5, row: 0, width: 7, height: 0 };
    const slots = [tall, top, { ...top, stack: 1, height: 4 }, { ...top, stack: 2, height: 3 }];
    const placements = tiles.map(({ id, size }, i) => ({
      boardWidgetId: id,
      size,
      layout: slots[i]!,
    }));
    await engine.handleRpc(user, rpc.boardsSetLayout, {
      boardId: request.boardId,
      expected: tiles.map(({ id, position, size }) => ({
        boardWidgetId: id,
        position,
        size,
        layout: null,
      })),
      placements,
    });
    const expected = placements.map((item, position) => ({ ...item, position }));
    await expect(
      engine.handleRpc(user, rpc.boardsSetLayout, {
        boardId: request.boardId,
        expected: expected.map((item, i) =>
          i === 2 ? { ...item, layout: { ...item.layout, stack: 2 } } : item,
        ),
        placements,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    engine.store.boards.updateBoardWidget("test", third.id, { hidden: true });
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    const { store } = restarted;
    const read = () => tiles.map(({ id }) => store.boards.getBoardWidget(id));
    const saved = tiles.map((tile, position) => ({ ...tile, position, layout: slots[position] }));
    expect(store.boards.getBoardWidget(third.id)).toEqual({ ...saved[2], hidden: true });
    expect(store.boards.getBoardWidget(fourth.id)?.layout).toEqual({ ...top, stack: 1, height: 3 });
    store.boards.updateBoardWidget("test", third.id, { hidden: false });
    expect(read()).toEqual(saved);
    for (const tile of [second, fourth, first]) {
      store.boards.updateBoardWidget("test", tile.id, { hidden: true });
      if (tile === second) {
        expect(store.boards.getBoardWidget(third.id)?.layout).toEqual({ ...top, height: 4 });
      }
      store.boards.updateBoardWidget("test", tile.id, { hidden: false });
      expect(read()).toEqual(saved);
    }
  });

  it("preserves independent widths in a resized stack and never leaves orphaned members", async () => {
    const { engine, first, second, hidden, arrange } = await boardFixture();
    const { store } = engine;
    const third = store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const slot = { row: 0, column: 0, width: 7, height: 0 };
    arrange([
      [first, slot],
      [second, { ...slot, stack: 1, height: 5 }],
      [third, { ...slot, stack: 2 }],
    ]);
    store.boards.updateBoardWidget("test", second.id, { hidden: true });
    store.boards.removeBoardWidget("test", third.id);
    arrange([[store.boards.getBoardWidget(first.id)!, { ...slot, width: 9 }]]);
    expect(store.boards.updateBoardWidget("test", second.id, { hidden: false }).layout).toEqual({
      ...slot,
      stack: 1,
      height: 5,
    });
    store.boards.updateBoardWidget("test", first.id, { size: "xl" });
    expect(store.boards.getBoardWidget(second.id)).toMatchObject({ position: 0 });
    expect(store.boards.getBoardWidget(second.id)?.layout).toEqual({ ...slot, height: 5 });
    expect(store.boards.getBoardWidget(first.id)).not.toHaveProperty("layout");
  });

  it("saves a split line in a stack and checks its full footprint and reading order", async () => {
    const { engine, first, second, hidden, request } = await boardFixture();
    await expect(engine.handleRpc(user, rpc.hello, {})).resolves.toMatchObject({
      capabilities: expect.arrayContaining(["boards.layout.rows"]),
    });
    const { store } = engine;
    const third = store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const fourth = store.boards.placeBoardWidget("test", first.boardId, first.widgetId, "s");
    const tiles = [first, second, third, fourth];
    const slots: BoardWidgetLayout[] = [
      { row: 0, column: 0, width: 5, height: 0 },
      { row: 0, column: 0, width: 4, height: 4, stack: 1 },
      { row: 0, column: 4, width: 5, height: 3, stack: 2, beside: true },
      { row: 0, column: 9, width: 3, height: 9 },
    ];
    const placements = tiles.map(({ id, size }, i) => ({
      boardWidgetId: id,
      size,
      layout: slots[i]!,
    }));
    const boardId = request.boardId;
    await engine.handleRpc(user, rpc.boardsSetLayout, {
      boardId,
      expected: tiles.map(({ id, position, size }) => ({
        boardWidgetId: id,
        position,
        size,
        layout: null,
      })),
      placements,
    });
    const read = () => tiles.map(({ id }) => store.boards.getBoardWidget(id)!.layout);
    expect(read()).toEqual(slots);
    const before = store.getSnapshot().revision;
    const expected = placements.map((item, position) => ({ ...item, position }));
    const stale = expected.map((item) => {
      const { beside: _beside, ...layout } = item.layout;
      return { ...item, layout };
    });
    await expect(
      engine.handleRpc(user, rpc.boardsSetLayout, { boardId, expected: stale, placements }),
    ).rejects.toMatchObject({ code: "conflict" });
    for (const [index, patch] of [
      [0, { beside: true }],
      [2, { width: 6 }], // A wider inner line would overlap the last column.
      [2, { column: 3 }],
      [2, { column: 5 }],
      [2, { stack: 3 }],
      [3, { column: 5 }], // The widest line sets the group's width.
    ] as const) {
      const invalid = placements.map((p, i) =>
        i === index ? { ...p, layout: { ...p.layout, ...patch } } : p,
      );
      await expect(
        engine.handleRpc(user, rpc.boardsSetLayout, { boardId, expected, placements: invalid }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(read()).toEqual(slots);
    expect(store.getSnapshot().revision).toBe(before);
  });

  it("reopens a split line after restart without losing widths or shifting unrelated columns", async () => {
    const { engine, host, first, second, hidden, arrange } = await boardFixture();
    const third = engine.store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const fourth = engine.store.boards.placeBoardWidget("test", first.boardId, first.widgetId, "l");
    const fifth = engine.store.boards.placeBoardWidget("test", first.boardId, first.widgetId, "s");
    const tiles = [first, second, third, fourth, fifth];
    const slots: BoardWidgetLayout[] = [
      { row: 0, column: 0, width: 3, height: 12 },
      { row: 0, column: 3, width: 4, height: 0 },
      { row: 0, column: 3, width: 3, height: 4, stack: 1 },
      { row: 0, column: 6, width: 3, height: 5, stack: 2, beside: true },
      { row: 0, column: 9, width: 3, height: 0 },
    ];
    arrange(tiles.map((tile, i) => [tile, slots[i]!]));
    engine.store.boards.updateBoardWidget("test", fourth.id, { hidden: true });
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    const { store } = restarted;
    expect(store.boards.getBoardWidget(fifth.id)?.layout).toEqual({ ...slots[4], column: 7 });
    expect(store.boards.getBoardWidget(fourth.id)?.layout).toEqual(slots[3]);
    for (const tile of [fourth, third, second, first, fifth]) {
      if (tile !== fourth) store.boards.updateBoardWidget("test", tile.id, { hidden: true });
      store.boards.updateBoardWidget("test", tile.id, { hidden: false });
      const restored = tiles.map(({ id }) => store.boards.getBoardWidget(id)!);
      expect(restored.map((item) => item.layout)).toEqual(slots);
      expect(restored.map((item) => item.position)).toEqual([0, 1, 2, 3, 4]);
    }
  });

  it("restores a lone card above or below a dissolved split line only while the peers stay together", async () => {
    const { engine, first, second, hidden, arrange } = await boardFixture();
    const { store } = engine;
    const third = store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const fourth = store.boards.placeBoardWidget("test", first.boardId, first.widgetId, "l");
    const solo = { row: 0, column: 0, width: 8, height: 4 };
    const left = { ...solo, width: 3, height: 3 };
    const right = { ...solo, column: 3, width: 5, height: 6 };
    const outside = { ...solo, column: 8, width: 4, height: 12 };
    const get = (tile: BoardWidget) => store.boards.getBoardWidget(tile.id)!;
    const visible = () =>
      store
        .getSnapshot()
        .boardWidgets.filter((tile) => tile.boardId === first.boardId && !tile.hidden);
    const hide = () => store.boards.updateBoardWidget("test", first.id, { hidden: true });
    const restore = () => store.boards.updateBoardWidget("test", first.id, { hidden: false });
    for (const above of [true, false]) {
      arrange(
        above
          ? [
              [get(first), solo],
              [get(second), { ...left, stack: 1 }],
              [get(third), { ...right, stack: 2, beside: true }],
              [get(fourth), outside],
            ]
          : [
              [get(second), left],
              [get(third), { ...right, stack: 1, beside: true }],
              [get(first), { ...solo, stack: 2 }],
              [get(fourth), outside],
            ],
      );
      const before = visible();
      hide();
      expect(visible().map((tile) => tile.layout)).toEqual([left, right, outside]);
      restore();
      expect(visible()).toEqual(before);
    }
    hide();
    arrange([
      [get(second), left],
      [get(fourth), { ...outside, column: 3 }],
      [get(third), { ...right, column: 7 }],
    ]);
    const edited = visible();
    expect(restore().layout).toEqual({ ...solo, row: 1 });
    expect(visible().slice(0, 3)).toEqual(edited);
  });

  it("falls back to a standalone card when a hidden neighbor no longer fits beside an edit", async () => {
    const { engine, first, second, hidden, arrange } = await boardFixture();
    const { store } = engine;
    const third = store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const top = { row: 0, column: 0, width: 12, height: 0 };
    const bottom = { ...top, stack: 1, height: 4, width: 9 };
    arrange([
      [first, top],
      [second, { ...bottom, width: 6 }],
      [third, { ...bottom, width: 6, column: 6, stack: 2, beside: true }],
    ]);
    store.boards.updateBoardWidget("test", third.id, { hidden: true });
    arrange([
      [store.boards.getBoardWidget(first.id)!, top],
      [store.boards.getBoardWidget(second.id)!, bottom],
    ]);
    const restored = store.boards.updateBoardWidget("test", third.id, { hidden: false });
    expect(restored.layout).toEqual({ row: 1, column: 0, width: 6, height: 4 });
    expect(store.boards.getBoardWidget(first.id)?.layout).toEqual(top);
    expect(store.boards.getBoardWidget(second.id)?.layout).toEqual(bottom);
  });

  it("leaves at most one spacer between rows and none before the first widget", async () => {
    const { engine, first, second, arrange } = await boardFixture();
    const third = engine.store.boards.placeBoardWidget("test", first.boardId, second.widgetId, "l");
    const slot = { row: 0, column: 0, width: 6, height: 0 };
    arrange([
      [first, slot],
      [second, { ...slot, row: 2 }],
      [third, { ...slot, row: 4 }],
    ]);
    engine.store.boards.updateBoardWidget("test", second.id, { hidden: true });
    expect(engine.store.boards.getBoardWidget(third.id)).toMatchObject({
      position: 1,
      layout: { ...slot, row: 2 },
    });
    engine.store.boards.removeBoardWidget("test", first.id);
    expect(engine.store.boards.getBoardWidget(third.id)).toMatchObject({
      position: 0,
      layout: slot,
    });
  });

  it("reopens a hidden row before its successor and preserves its section spacing", async () => {
    const { engine, first, second, arrange } = await boardFixture();
    const third = engine.store.boards.placeBoardWidget("test", first.boardId, second.widgetId, "l");
    const top = { row: 0, column: 0, width: 9, height: 5 };
    const middle = { row: 1, column: 0, width: 12, height: 0 };
    const end = { row: 3, column: 0, width: 6, height: 0 };
    arrange([
      [first, top],
      [second, middle],
      [third, end],
    ]);
    for (const [tile, next] of [
      [first, second],
      [second, third],
    ] as const) {
      const before = engine.store.boards.getBoardWidget(tile.id)!;
      engine.store.boards.updateBoardWidget("test", tile.id, { hidden: true });
      expect(engine.store.boards.getBoardWidget(next.id)?.position).toBe(before.position);
      expect(engine.store.boards.getBoardWidget(tile.id)?.layout).toEqual(before.layout);
      expect(engine.store.boards.updateBoardWidget("test", tile.id, { hidden: false })).toEqual(
        before,
      );
      expect(engine.store.boards.getBoardWidget(second.id)?.layout).toEqual(middle);
      expect(engine.store.boards.getBoardWidget(third.id)?.layout).toEqual(end);
    }
  });

  it("rolls back all sibling moves if the hide fails", async () => {
    const { engine, request, second } = await boardFixture();
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    const before = engine.store.getSnapshot();
    engine.store.database.db
      .exec(`CREATE TRIGGER interrupt_hide BEFORE UPDATE OF hidden ON board_widget
      WHEN NEW.hidden = 1 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
    expect(() =>
      engine.store.boards.updateBoardWidget("test", second.id, { hidden: true }),
    ).toThrow("interrupted");
    expect(engine.store.getSnapshot()).toEqual(before);
    expect(engine.feed.getDeltasSince(before.revision)).toEqual([]);
  });

  it("keeps untouched boards automatic and does not move siblings when deleting a hidden widget", async () => {
    const { engine, first, second } = await boardFixture();
    engine.store.boards.updateBoardWidget("test", first.id, { hidden: true });
    expect(engine.store.boards.getBoardWidget(second.id)).toEqual(second);
    engine.store.boards.removeBoardWidget("test", first.id);
    expect(engine.store.boards.getBoardWidget(second.id)).toEqual(second);
  });

  it("closes every occurrence of a library widget in a single revision", async () => {
    const { engine, first, second, arrange } = await boardFixture();
    const widget = engine.store.boards.saveWidget("test", {
      ...engine.store.boards.getWidget(first.widgetId)!,
      kind: "custom",
      slug: "example" as WidgetSlug,
      id: "widget_example" as WidgetId,
    });
    const place = () => engine.store.boards.placeBoardWidget("test", first.boardId, widget.id, "s");
    const a = place();
    const b = place();
    const tiles = [first, a, b, second];
    arrange(tiles.map((tile, i) => [tile, { column: i * 3, row: 0, width: 3, height: 0 }]));
    const before = engine.store.getSnapshot().revision;
    engine.store.boards.deleteWidget("test", widget.id);
    expect(engine.store.boards.getBoardWidget(a.id)).toBeNull();
    expect(engine.store.boards.getBoardWidget(b.id)).toBeNull();
    expect(engine.store.boards.getBoardWidget(second.id)).toMatchObject({
      position: 1,
      layout: { column: 3, row: 0, width: 3, height: 0 },
    });
    const deltas = engine.feed.getDeltasSince(before)!;
    expect(deltas).toHaveLength(1);
    expect(deltas[0]!.changes.filter((entry) => entry.kind === "board_widget")).toHaveLength(1);
  });

  it("removes multiple copies from a stack in one revision and promotes the survivor", async () => {
    const { engine, first, second, arrange } = await boardFixture();
    const { store } = engine;
    const widget = store.boards.saveWidget("test", {
      ...store.boards.getWidget(first.widgetId)!,
      kind: "custom",
      slug: "stacked" as WidgetSlug,
      id: "widget_stacked" as WidgetId,
    });
    const place = () => store.boards.placeBoardWidget("test", first.boardId, widget.id, "l");
    const a = place();
    const b = place();
    const slot = { row: 0, column: 6, width: 6, height: 0 };
    arrange([
      [first, { ...slot, column: 0, height: 12 }],
      [a, slot],
      [b, { ...slot, stack: 1 }],
      [second, { ...slot, stack: 2, height: 5 }],
    ]);
    const before = store.getSnapshot().revision;
    store.boards.deleteWidget("test", widget.id);
    expect(store.boards.getBoardWidget(second.id)).toEqual({
      ...second,
      position: 1,
      layout: { ...slot, height: 5 },
    });
    expect(engine.feed.getDeltasSince(before)).toHaveLength(1);
  });

  it("restores a hidden tile at its saved size without evicting an edit made in its absence", async () => {
    const { engine, request, first, second } = await boardFixture();
    const [left, right] = request.placements;
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    engine.store.boards.updateBoardWidget("test", second.id, { hidden: true });
    const occupied = { ...right!.layout, column: 0, width: 12 };
    await engine.handleRpc(user, rpc.boardsSetLayout, {
      boardId: request.boardId,
      expected: [
        { ...right, position: 0, layout: engine.store.boards.getBoardWidget(first.id)!.layout },
      ],
      placements: [{ ...right, layout: occupied }],
    });
    const restored = engine.store.boards.updateBoardWidget("test", second.id, { hidden: false });
    expect(restored).toMatchObject({
      layout: { ...left!.layout, row: 1 },
      position: 1,
      hidden: false,
    });
    expect(engine.store.boards.getBoardWidget(first.id)).toMatchObject({
      layout: occupied,
      position: 0,
    });
  });

  it("reserves automatic additions before restoring a widget on a mixed board", async () => {
    const { engine, request, first, second } = await boardFixture();
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    engine.store.boards.updateBoardWidget("test", first.id, { hidden: true });
    const added = engine.store.boards.placeBoardWidget(
      "test",
      request.boardId,
      first.widgetId,
      "l",
    );
    const before = engine.store.getSnapshot().revision;
    const restored = engine.store.boards.updateBoardWidget("test", first.id, { hidden: false });
    expect(engine.store.boards.getBoardWidget(second.id)).toMatchObject({
      position: 0,
      layout: request.placements[0]!.layout,
    });
    expect(engine.store.boards.getBoardWidget(added.id)).toMatchObject({
      position: 1,
      layout: { row: 0, column: 3, width: 6, height: 0 },
    });
    expect(restored).toMatchObject({
      position: 2,
      layout: { row: 1, column: 0, width: 6, height: 24 },
    });
    expect(engine.feed.getDeltasSince(before)).toMatchObject([
      {
        revision: before + 1,
        changes: [
          { kind: "board_widget", value: { id: added.id } },
          { kind: "board_widget", value: { id: restored.id } },
          { kind: "activity" },
        ],
      },
    ]);
  });

  it("keeps a reset board automatic when restoring a previously positioned widget", async () => {
    const { engine, request, first, second } = await boardFixture();
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    engine.store.boards.updateBoardWidget("test", second.id, { hidden: true });
    const remaining = request.placements[1]!;
    await engine.handleRpc(user, rpc.boardsSetLayout, {
      boardId: request.boardId,
      expected: [
        { ...remaining, position: 0, layout: engine.store.boards.getBoardWidget(first.id)!.layout },
      ],
      placements: [{ ...remaining, layout: null }],
    });
    const restored = engine.store.boards.updateBoardWidget("test", second.id, { hidden: false });
    expect(restored).toMatchObject({ hidden: false, position: 1 });
    expect(restored).not.toHaveProperty("layout");
    expect(engine.store.boards.getBoardWidget(first.id)).toEqual(first);
  });

  it("checks the order of manual slots and allows undo to restore mixed automatic placements", async () => {
    const { engine, request, hidden } = await boardFixture();
    const third = engine.store.boards.updateBoardWidget("test", hidden.id, { hidden: false });
    const expected = [
      ...request.expected,
      { boardWidgetId: third.id, size: third.size, position: third.position, layout: null },
    ];
    const place = (index: number, row: number | null) => ({
      boardWidgetId: expected[index]!.boardWidgetId,
      size: expected[index]!.size,
      layout: row === null ? null : { row, column: 0, width: 6, height: 0 },
    });
    const save = (placements: BoardLayoutUpdate["placements"]) =>
      engine.handleRpc(user, rpc.boardsSetLayout, {
        boardId: request.boardId,
        expected,
        placements,
      });
    await expect(save([place(0, 0), place(1, 2), place(2, 1)])).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(save([place(0, 0), place(1, null), place(2, 2)])).resolves.toHaveProperty(
      "revision",
    );
    expect(engine.store.boards.getBoardWidget(expected[1]!.boardWidgetId)).not.toHaveProperty(
      "layout",
    );
    expect(engine.store.boards.getBoardWidget(third.id)?.layout?.row).toBe(2);
  });

  it("keeps activity in live feed order when several writes share a timestamp", async () => {
    const { engine, first } = await boardFixture();
    const before = engine.store.getSnapshot();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime("2099-01-01T00:00:00.000Z");
      for (const hidden of [true, false, true]) {
        engine.store.boards.updateBoardWidget("test", first.id, { hidden });
      }
      const entries = engine.feed
        .getDeltasSince(before.revision)!
        .flatMap(({ changes }) =>
          changes.flatMap((change) => (change.kind === "activity" ? [change.value] : [])),
        );
      expect(entries).toHaveLength(3);
      expect(new Set(entries.map(({ at }) => at)).size).toBe(1);
      expect(engine.store.getSnapshot().recentActivity).toEqual([
        ...entries.toReversed(),
        ...before.recentActivity,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects stale, incomplete, duplicate, foreign, sparse or overlapping placements atomically", async () => {
    const { engine, request, hidden, other } = await boardFixture();
    const before = engine.store.getSnapshot();
    const update = (patch: Record<string, unknown>) =>
      engine.handleRpc(user, rpc.boardsSetLayout, { ...request, ...patch });
    const a = request.expected[0]!;
    const b = request.expected[1]!;
    const left = request.placements[0]!;
    const right = request.placements[1]!;
    const reader = { ...user, scopes: [AuthOrchestrationReadScope] };
    await expect(engine.handleRpc(reader, rpc.boardsSetLayout, request)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    const denied = engine.store.getSnapshot();
    // Denials are audited. No request body or board change should be recorded.
    expect(denied).toEqual({
      ...before,
      revision: before.revision + 1,
      recentActivity: [
        expect.objectContaining({
          verb: "workspace.request_failed",
          detail: { method: rpc.boardsSetLayout, code: "insufficient_scope" },
        }),
        ...before.recentActivity,
      ],
    });
    for (const expected of [
      [a],
      [a, a],
      [a, { ...b, position: 9 }],
      [a, { ...b, size: "s" }],
      [a, { ...b, layout: left.layout }],
    ]) {
      await expect(update({ expected })).rejects.toMatchObject({ code: "conflict" });
    }
    for (const placements of [
      [left],
      [left, left],
      [left, { ...right, boardWidgetId: other.id }],
      [left, { ...right, boardWidgetId: hidden.id }],
      [right, left],
      [
        { ...left, layout: { ...left.layout, row: 1 } },
        { ...right, layout: { ...right.layout, row: 1 } },
      ],
      [
        { ...left, layout: { ...left.layout, column: 1 } },
        { ...right, layout: { ...right.layout, column: 4 } },
      ],
      [left, { ...right, layout: { ...right.layout, column: 4 } }],
      [left, { ...right, layout: { ...right.layout, row: 1, column: 1 } }],
      [left, { ...right, layout: { ...right.layout, row: 3, column: 0 } }],
      [left, { ...right, layout: { ...right.layout, column: 2 } }],
      [left, { ...right, layout: { ...right.layout, width: 10 } }],
      [left, { ...right, layout: { ...right.layout, row: -1 } }],
      [left, { ...right, layout: { ...right.layout, height: 1 } }],
      [left, { ...right, layout: { ...right.layout, height: 3.5 } }],
      [{ ...left, layout: { ...left.layout, stack: 1 } }, right],
      [left, { ...right, layout: { ...left.layout, stack: 0 } }],
      [left, { ...right, layout: { ...left.layout, stack: 1.5 } }],
      [left, { ...right, layout: { ...left.layout, stack: 2 } }],
      [left, { ...right, layout: { ...left.layout, stack: 1, beside: true } }],
      [left, { ...right, layout: { ...left.layout, stack: 1, row: 1 } }],
      [left, { ...right, layout: { ...right.layout, stack: 1 } }],
    ]) {
      await expect(update({ placements })).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(engine.store.getSnapshot()).toEqual(denied);
  });

  it("rolls back earlier moves on a write failure and can reset the whole board to automatic", async () => {
    const { engine, request, first, second } = await boardFixture();
    const before = engine.store.getSnapshot();
    const db = engine.store.database.db;
    db.exec(`CREATE TRIGGER interrupt_layout BEFORE UPDATE OF layout_json ON board_widget
      WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
    await expect(engine.handleRpc(user, rpc.boardsSetLayout, request)).rejects.toMatchObject({
      code: "internal",
    });
    expect(engine.store.getSnapshot()).toEqual(before);
    expect(engine.feed.getDeltasSince(before.revision)).toEqual([]);
    db.exec("DROP TRIGGER interrupt_layout");
    await engine.handleRpc(user, rpc.boardsSetLayout, request);
    await expect(engine.handleRpc(user, rpc.boardsSetLayout, request)).rejects.toMatchObject({
      code: "conflict",
    });
    const reset = {
      boardId: request.boardId,
      expected: request.placements.map((item, position) => ({ ...item, position })),
      placements: request.expected.map(({ boardWidgetId, size }) => ({
        boardWidgetId,
        size,
        layout: null,
      })),
    };
    await expect(engine.handleRpc(user, rpc.boardsSetLayout, reset)).resolves.toEqual({
      revision: before.revision + 2,
    });
    expect(
      engine.store
        .getSnapshot()
        .boardWidgets.filter((w) => w.boardId === request.boardId && !w.hidden),
    ).toEqual([first, second]);
  });
});

describe("Spaces", () => {
  it("opens one configuration Action per Project and clears it when a worker launches", async () => {
    const { engine, create } = await fixture({ requireWorkerModel: true });
    const { id: spaceId } = await create("Unconfigured models");
    await engine.handleRpc(user, rpc.spacesLinkProject, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const launch = () =>
      engine.mcpServer.callTool(token, "echo_launch_thread", {
        environmentId,
        projectId,
        prompt: "Check tests",
        purpose: "work",
      });
    await expect(launch()).resolves.toMatchObject({
      outcome: "refused",
      actionId: expect.any(String),
    });
    await launch();
    const blockers = engine.store
      .getSnapshot()
      .actions.filter((action) => action.sourceRef === "worker-model");
    expect(blockers).toMatchObject([
      {
        status: "open",
        spaceId,
        effect: null,
        summary: expect.stringContaining("Choose an available model."),
      },
    ]);
    await engine.handleRpc(
      { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] },
      rpc.policyUpdate,
      {
        spaceId,
        patch: { workerModelSelection: { instanceId: "codex", model: "configured" } },
      },
    );
    await expect(launch()).resolves.toMatchObject({ outcome: "executed" });
    expect(engine.store.actions.getAction(blockers[0]!.id)?.status).toBe("resolved");
  });

  it("inherits this Space’s Orchestrator account and traits for reviews until pinned", async () => {
    const { engine, create, host, launchModels, created } = await fixture();
    const { id: spaceId } = await create("Review models");
    await engine.handleRpc(user, rpc.spacesLinkProject, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const inherited = {
      instanceId: ProviderInstanceId.make("codex-plan"),
      model: "planner",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const automatic = { ...inherited, instanceId: ProviderInstanceId.make("codex-default") };
    const read = vi.fn(async () => inherited);
    const resolve = vi.fn(async () => automatic);
    Object.assign(host, {
      resolveOrchestratorProfile: resolve,
      readMasterOrchestratorModelSelection: read,
    });
    const update = (patch: Record<string, unknown>) =>
      engine.handleRpc(
        { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] },
        rpc.policyUpdate,
        {
          spaceId,
          patch,
        },
      );
    const launch = () =>
      engine.mcpServer.callTool(token, "echo_launch_thread", {
        environmentId,
        projectId,
        prompt: "Check tests",
        purpose: "review",
      });
    const worker = { instanceId: "codex-work", model: "worker" };
    await update({ workerModelSelection: worker });
    await launch();
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ provider: "", model: "" });
    expect(created).toHaveLength(0);
    await engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId });
    await launch();
    expect(read).toHaveBeenCalledExactlyOnceWith(created[0]);
    const review = { ...inherited, model: "reviewer", options: [{ id: "fastMode", value: true }] };
    await update({ reviewModelSelection: review });
    await launch();
    expect(read).toHaveBeenCalledTimes(1);
    await update({ reviewModelSelection: null });
    await launch();
    expect(launchModels).toEqual([automatic, inherited, review, inherited]);
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toEqual(worker);

    read.mockRejectedValueOnce(new Error("private provider details"));
    await expect(launch()).resolves.toMatchObject({ outcome: "refused" });
    const blocker = engine.store.getSnapshot().actions.find((a) => a.sourceRef === "review-model");
    expect(blocker?.summary).toContain("Orchestrator model");
    expect(blocker?.summary).not.toContain("private provider details");
    expect(launchModels).toHaveLength(4);
    expect(resolve).toHaveBeenCalledTimes(1);
    await update({ reviewModelSelection: review });
    await launch();
    expect(engine.store.actions.getAction(blocker!.id)?.status).toBe("resolved");
  });

  it("applies the saved worker choice and gates a one-off model change", async () => {
    const { engine, create, launchModels, launches } = await fixture();
    const admin = { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] };
    const { id: spaceId } = await create("Worker models");
    await engine.handleRpc(user, rpc.spacesLinkProject, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    const choice = {
      instanceId: "codex",
      model: "cheap",
      options: [{ id: "effort", value: "low" }],
    };
    await engine.handleRpc(admin, rpc.policyUpdate, {
      spaceId,
      patch: { workerModelSelection: choice },
    });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toEqual(choice);
    const args = { environmentId, projectId, prompt: "Check tests", purpose: "work" };
    await engine.mcpServer.callTool(token, "echo_launch_thread", args);
    expect(launchModels).toEqual([choice]);
    await expect(
      engine.mcpServer.callTool(token, "echo_launch_thread", { ...args, model: "other" }),
    ).rejects.toThrow(/both/);
    await expect(
      engine.mcpServer.callTool(token, "echo_launch_thread", {
        ...args,
        provider: "codex",
        model: "other",
      }),
    ).resolves.toMatchObject({ outcome: "needs_approval" });
    expect(engine.store.getSnapshot().actions).toContainEqual(
      expect.objectContaining({
        summary: expect.stringContaining("codex / other"),
      }),
    );
    expect(launchModels).toEqual([choice]);
    const requested = engine.store
      .getSnapshot()
      .actions.find((action) => action.effect?.kind === "launch_thread")!;
    await engine.handleRpc(user, rpc.actionsResolve, {
      actionId: requested.id,
      resolution: { optionId: "approve" },
    });
    expect(launches.at(-1)).toMatchObject({ provider: "codex", model: "other" });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toEqual(choice);
    await engine.mcpServer.callTool(token, "echo_launch_thread", {
      ...args,
      provider: "codex",
      model: "third",
    });
    const stale = engine.store
      .getSnapshot()
      .actions.find(
        (action) => action.effect?.kind === "launch_thread" && action.effect.model === "third",
      )!;
    await engine.handleRpc(user, rpc.spacesUnlinkProject, { spaceId, environmentId, projectId });
    await expect(
      engine.handleRpc(user, rpc.actionsResolve, {
        actionId: stale.id,
        resolution: { optionId: "approve" },
      }),
    ).rejects.toThrow(/no longer linked/);
    expect(launches).toHaveLength(2);
    await engine.handleRpc(admin, rpc.policyUpdate, {
      spaceId,
      patch: { workerModelSelection: null },
    });
    expect(engine.store.getPolicy(spaceId)?.workerModelSelection).toBeNull();
  });
  it("checks the live run before archiving and revokes launch authority on reassignment", async () => {
    const { engine, create, shells, launches } = await fixture();
    const { id: spaceId } = await create("Launch owner");
    const { id: otherSpace } = await create("New owner");
    const expectedLatestRunId = "completed-run" as RunId;
    const completed: GatewayThreadShell = {
      environmentId,
      threadId,
      projectId,
      title: "Complete",
      status: "completed",
      latestRunId: expectedLatestRunId,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    };
    engine.store.upsertManagedThread("test", {
      environmentId,
      threadId,
      spaceId,
      launchedByEcho: true,
      managed: true,
      purpose: "work",
      autoFollowUps: 0,
      reviewRound: 0,
    });
    const payload = {
      kind: "settle_thread",
      environmentId,
      threadId,
      expectedLatestRunId,
    } as const;
    const propose = () =>
      engine.executor.proposeAutomatedEffect({
        actor: "test",
        spaceId,
        wakeId: null,
        payload,
        askTitle: "Archive worker?",
        summary: "Review complete.",
      });
    const invalid: GatewayThreadShell[] = [
      { ...completed, latestRunId: "newer" as RunId },
      { ...completed, status: "working" },
      { ...completed, settled: true },
      { ...completed, hasPendingWork: true },
      {
        ...completed,
        pendingRequests: [
          {
            requestId: "input",
            source: "t3_request",
            kind: "input",
            title: "Wait",
            detail: "Details",
          },
        ],
      },
    ];
    for (const shell of invalid) {
      shells[0] = shell;
      await expect(propose()).resolves.toMatchObject({ outcome: "refused" });
    }
    expect(launches).toEqual([]);
    shells[0] = completed;
    await expect(propose()).resolves.toMatchObject({ outcome: "executed" });
    expect(launches).toEqual([payload]);
    await engine.handleRpc(
      { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] },
      rpc.policyUpdate,
      {
        spaceId,
        patch: { handleSmallThings: false },
      },
    );
    const pending = await propose();
    expect(pending.outcome).toBe("needs_approval");
    for (const nextSpaceId of [otherSpace, spaceId]) {
      engine.store.addSpaceProject("test", nextSpaceId, environmentId, projectId);
      await engine.handleRpc(user, rpc.spacesAssignThread, {
        spaceId: nextSpaceId,
        environmentId,
        threadId,
        projectId,
        mode: "move",
        expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
      });
      expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
      await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId: nextSpaceId,
        environmentId,
        threadId,
        managed: true,
      });
      expect(engine.store.getManagedThread(environmentId, threadId)?.launchedByEcho).toBe(false);
    }
    await expect(
      engine.executor.executeUserApprovedEffect({
        actor: "test",
        action: pending.action!,
        payload,
      }),
    ).resolves.toMatchObject({ effect: { status: "failed" } });
    expect(launches).toEqual([payload]);
  });

  it("swaps two visible Spaces without shifting hidden siblings or crossing pin groups", async () => {
    const { engine, create } = await fixture();
    const first = await create("First");
    const hidden = await create("Hidden");
    const last = await create("Last");
    const change = { spaceId: first.id, swapWith: last.id };
    const request = { ...change, mutationId: "sidebar-swap" };
    await engine.handleRpc(user, rpc.spacesUpdate, request);
    await engine.handleRpc(user, rpc.spacesUpdate, request);
    expect(engine.store.listSpaces().map((s) => s.id)).toEqual([last.id, hidden.id, first.id]);
    await expect(
      engine.handleRpc(user, rpc.spacesUpdate, { ...change, name: "Renamed" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, pinned: true });
    await expect(engine.handleRpc(user, rpc.spacesUpdate, change)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("expires Space decisions on deletion while preserving native requests", async () => {
    const { engine, create, shells } = await fixture();
    const { id: spaceId } = await create("Retiring");
    await engine.handleRpc(user, rpc.spacesLinkProject, { spaceId, environmentId, projectId });
    const token = await engine.orchestratorThreads.ensureOrchestratorWorkspace(spaceId);
    await engine.mcpServer.callTool(token, "echo_propose_rule", {
      kind: "ask_before_steering",
      text: "Ask before starting work",
    });
    shells.push({
      environmentId,
      projectId,
      threadId,
      title: "Worker",
      status: "waiting",
      latestRunId: "run" as RunId,
      pendingRequests: [
        {
          requestId: "question",
          source: "t3_request",
          kind: "input",
          title: "Choose a format",
          detail: "CSV or JSON?",
        },
      ],
      branch: null,
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    const actions = engine.store.actions.listActions({ spaceId, status: "open" });
    expect(actions).toHaveLength(2);
    const proposal = actions.find((a) => a.source === "engine")!;
    const native = actions.find((a) => a.source === "t3_request")!;
    await engine.handleRpc(user, rpc.actionsSnooze, {
      actionId: proposal.id,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    await engine.handleRpc(user, rpc.spacesDelete, { spaceId });
    expect(engine.store.actions.getAction(proposal.id)).toMatchObject({
      spaceId: null,
      status: "expired",
      snoozedUntil: null,
    });
    expect(engine.store.actions.getAction(native.id)).toMatchObject({
      spaceId: null,
      status: "open",
    });
  });

  it("supports empty Spaces, native icon modes, explicit ordering, pinning and ordered boards", async () => {
    const { engine, create } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    expect(first).toMatchObject({
      description: "Corporate",
      pinned: false,
      icon: null,
      position: 0,
    });
    expect(engine.store.getSnapshot().members).toEqual([]);
    await engine.handleRpc(user, rpc.spacesUpdate, {
      spaceId: second.id,
      position: 0,
      pinned: true,
    });
    expect(engine.store.listSpaces()).toMatchObject([
      { id: second.id, pinned: true, position: 0 },
      { id: first.id, position: 1 },
    ]);
    for (const icon of [
      { kind: "lucide", name: "banknote", color: "blue" },
      { kind: "emoji", emoji: "🌊" },
      { kind: "monogram", text: "CA", color: "violet" },
      null,
    ]) {
      await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, icon });
      expect(engine.store.getSpace(first.id)?.icon).toEqual(icon);
    }
    const current = engine.store.boards.initializeBoard("user", first.id, "default");
    const board = (await engine.handleRpc(user, rpc.boardsCreate, {
      spaceId: first.id,
      title: "Focus",
      slug: "focus",
    })) as Board;
    const reorder = (boardIds: string[]) =>
      engine.handleRpc(user, rpc.boardsReorder, { spaceId: first.id, boardIds });
    await expect(reorder([board.id, "board_root_default"])).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(reorder([board.id, board.id])).rejects.toMatchObject({ code: "conflict" });
    expect(engine.store.boards.getBoard(board.id)?.position).toBe(1);
    await expect(reorder([board.id, current.id])).resolves.toMatchObject([
      { id: board.id, position: 0 },
      { id: current.id, position: 1 },
    ]);
  });

  it("keeps image bytes out of snapshots and logs, scopes reads, persists and removes them", async () => {
    const { engine, create, host } = await fixture();
    const space = await create("Image");
    const other = await create("Other");
    const png = pngBase64();
    const reader = { ...user, scopes: [AuthOrchestrationReadScope] };
    const upload = { spaceId: space.id, pngBase64: png, mutationId: "upload" };
    await expect(engine.handleRpc(reader, rpc.spacesSetImage, upload)).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await engine.handleRpc(user, rpc.spacesSetImage, upload);
    const state = engine.store.getSnapshot();
    expect(JSON.stringify(state)).not.toContain("pngBase64");
    expect(JSON.stringify(state)).not.toContain(png);
    const icon = engine.store.getSpace(space.id)?.icon;
    if (icon?.kind !== "image") throw new Error("Missing image identity.");
    const query = { spaceId: space.id, digest: icon.digest };
    await expect(
      engine.handleRpc(reader, rpc.spacesGetImage, { ...query, spaceId: other.id }),
    ).resolves.toBeNull();
    await expect(
      engine.handleRpc({ ...reader, scopes: [] }, rpc.spacesGetImage, query),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(
      engine.handleRpc(user, rpc.spacesUpdate, { spaceId: other.id, icon }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    engine.stop();
    const restarted = new OrchestrationEngine({ host, disableBackgroundTimers: true });
    cleanups.push(() => restarted.stop());
    const restored = (await restarted.handleRpc(reader, rpc.spacesGetImage, query)) as {
      pngBase64: string;
    };
    expect(Buffer.from(restored.pngBase64, "base64").includes("metadata")).toBe(false);
    expect(normalizeSpaceImage(restored.pngBase64).digest).toBe(icon.digest);
    await restarted.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, icon: null });
    await expect(restarted.handleRpc(reader, rpc.spacesGetImage, query)).resolves.toBeNull();
  });

  it("rejects oversized dimensions, excess pixels, corrupt images and executable content", () => {
    for (const bytes of [
      pngBase64(257, 257),
      pngBase64(1, 20_000),
      pngBase64().slice(0, -8),
      Buffer.from("<svg><script/></svg>").toString("base64"),
      "AAAA".repeat(110_000),
    ]) {
      expect(() => normalizeSpaceImage(bytes)).toThrow(/PNG image/);
    }
  });

  it("reads only the requested active Master workspace and never provisions a conversation", async () => {
    const reads: Array<Parameters<NonNullable<EchoHost["listMasterOrchestratorHistory"]>>[0]> = [];
    const { engine, create, host, created } = await fixture({
      listMasterOrchestratorHistory: async (input) => {
        reads.push(input);
        return { conversations: [], nextCursor: null };
      },
    });
    const reader = { ...user, scopes: [AuthOrchestrationReadScope] };
    const space = await create("Scoped");
    const spaceId = space.id;
    const path = Path.join(host.echoHome, "orchestrators", spaceId);
    engine.orchestratorThreads.setRootThreadId("thr_echo_root" as ThreadId);
    const revision = engine.store.database.getRevision();
    await engine.handleRpc(reader, rpc.orchestratorHistory, { spaceId: null });
    await engine.handleRpc(reader, rpc.orchestratorHistory, { spaceId, cursor: "older" });
    expect(reads).toEqual([
      {
        workspacePath: Path.join(host.echoHome, "orchestrators", "root"),
        currentThreadId: "thr_echo_root",
        cursor: null,
      },
      { workspacePath: path, currentThreadId: null, cursor: "older" },
    ]);
    expect(created).toEqual([]);
    expect(Fs.existsSync(path)).toBe(false);
    expect(engine.store.database.getRevision()).toBe(revision);
    await expect(
      engine.handleRpc({ ...user, scopes: [] }, rpc.orchestratorHistory, { spaceId }),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(engine.handleRpc(reader, rpc.orchestratorHistory, {})).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      engine.handleRpc(reader, rpc.orchestratorHistory, { spaceId: "../../root" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId, status: "archived" });
    await expect(
      engine.handleRpc(reader, rpc.orchestratorHistory, { spaceId }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(reads).toHaveLength(2);
  });

  it("opens a single persistent conversation per scope without dispatching a turn", async () => {
    const { engine, create, launches, created } = await fixture();
    const space = await create("Persistent");
    const open = (mutationId: string) =>
      engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId: space.id, mutationId });
    const [a, b] = await Promise.all([open("first"), open("second")]);
    expect(a).toEqual(b);
    expect(created).toHaveLength(1);
    const root = await engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId: null });
    expect(root).not.toEqual(a);
    expect(created).toHaveLength(2);
    await expect(
      engine.handleRpc(user, rpc.orchestratorSend, { projectId: "native", message: "No scope" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, status: "archived" });
    expect(engine.orchestratorThreads.resolveMcpToken(binding.token)).toBeNull();
    await expect(open("archived")).rejects.toMatchObject({ code: "conflict" });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: space.id, status: "active" });
    await expect(open("restored")).resolves.toEqual(a);
    expect(created).toHaveLength(2);
    expect(launches).toEqual([]);
  });

  it("shares the first conversation with a simultaneous wake and ends only the wake on archive", async () => {
    const { engine, create, created } = await fixture();
    const space = await create("Concurrent");
    const spaceId = space.id;
    engine.wakeDispatcher.enqueueWake({ spaceId, reason: "first" });
    const [wake, opened] = await Promise.all([
      engine.wakeDispatcher.flushScope(spaceId),
      engine.handleRpc(user, rpc.orchestratorEnsureThread, { spaceId }),
    ]);
    expect(created).toHaveLength(1);
    expect(wake).toMatchObject({ status: "delivered", orchestratorThreadId: created[0] });
    expect(opened).toMatchObject({ threadId: created[0] });
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId, status: "archived" });
    expect(engine.wakeDispatcher.getActiveWake(spaceId)).toBeNull();
    expect(engine.store.getWake(wake!.id)?.status).toBe("failed");
    expect(engine.store.getSpace(spaceId)?.orchestratorThreadId).toBe(created[0]);
  });

  it("binds a promoted draft once, including explicit null, and rejects stale or unsafe moves", async () => {
    const { engine, create, shells } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    const worker: GatewayThreadShell = {
      environmentId,
      threadId,
      projectId,
      title: "Native",
      status: "idle",
      latestRunId: null,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    };
    const draft = { environmentId, threadId, projectId, mode: "bind", spaceId: null };
    const assign = (patch: Record<string, unknown> = {}) =>
      engine.handleRpc(user, rpc.spacesAssignThread, { ...draft, ...patch });
    const assignment = () => engine.store.getThreadAssignment(environmentId, threadId);
    await expect(
      engine.handleRpc(
        { ...user, scopes: [AuthOrchestrationReadScope] },
        rpc.spacesAssignThread,
        draft,
      ),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
    await expect(assign()).rejects.toMatchObject({ code: "unavailable" });
    expect(assignment()).toBeNull();
    engine.store.addSpaceProject("test", first.id, environmentId, projectId);
    shells.push(worker);
    await engine.mirror.pollEnvironment(environmentId);
    expect(assignment()).toMatchObject({ source: "discovery", spaceId: first.id });
    await expect(assign({ projectId: "another" })).rejects.toMatchObject({ code: "conflict" });
    await expect(assign({ spaceId: second.id })).rejects.toMatchObject({ code: "conflict" });
    await expect(assign()).resolves.toMatchObject({ source: "bind", spaceId: null });
    const bound = assignment()!;
    await expect(assign()).resolves.toEqual(bound);
    engine.store.addSpaceProject("test", second.id, environmentId, projectId);
    const move = { mode: "move", expectedRevision: bound.revision };
    await expect(assign({ ...move, spaceId: second.id })).resolves.toMatchObject({
      source: "move",
      spaceId: second.id,
    });
    await expect(assign({ ...move, spaceId: first.id })).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(assign()).rejects.toMatchObject({ code: "conflict" });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
      spaceId: second.id,
      environmentId,
      threadId,
      managed: true,
    });
    shells[0] = { ...worker, status: "working" };
    const next = { mode: "move", expectedRevision: assignment()!.revision };
    await expect(assign(next)).rejects.toThrow(/managed work/);
    shells[0] = worker;
    await engine.handleRpc(user, rpc.spacesUpdate, { spaceId: first.id, status: "archived" });
    await expect(assign({ ...next, spaceId: first.id })).rejects.toThrow(/Restore/);
    expect(assignment()?.spaceId).toBe(second.id);
    await expect(assign(next)).resolves.toMatchObject({ spaceId: null });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.mirror.pollEnvironment(environmentId);
    expect(assignment()).toMatchObject({ source: "move", spaceId: null });
  });

  it("keeps decisions in their original Space and refuses old approvals even after moving back", async () => {
    const { engine, create, shells, launches } = await fixture();
    const { id: spaceId } = await create("Original");
    engine.store.addSpaceProject("test", spaceId, environmentId, projectId);
    shells.push({
      environmentId,
      threadId,
      projectId,
      title: "Native",
      status: "idle",
      latestRunId: null,
      pendingRequests: [],
      branch: null,
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    const manage = () =>
      engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId,
        environmentId,
        threadId,
        managed: true,
      });
    await manage();
    engine.store.updatePolicy("test", spaceId, { handleSmallThings: false });
    const payload = { kind: "send_message", environmentId, threadId, message: "Proceed" } as const;
    const propose = () =>
      engine.executor.proposeAutomatedEffect({
        actor: "test",
        spaceId,
        wakeId: null,
        payload,
        askTitle: "Proceed?",
        summary: "Check changes",
      });
    const action = (await propose()).action!;
    for (const destination of [null, spaceId]) {
      await engine.handleRpc(user, rpc.spacesAssignThread, {
        environmentId,
        threadId,
        projectId,
        spaceId: destination,
        mode: "move",
        expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
      });
    }
    await manage();
    expect(engine.store.actions.getAction(action.id)).toMatchObject({
      spaceId,
      effect: { ...payload, message: expect.stringContaining("Proceed") },
      status: "open",
    });
    await expect(
      engine.executor.executeUserApprovedEffect({ actor: "test", action, payload: action.effect! }),
    ).resolves.toMatchObject({
      effect: { status: "failed" },
      error: expect.stringContaining("fresh decision"),
    });
    expect(launches).toHaveLength(0);
    const fresh = (await propose()).action!;
    expect(fresh.id).not.toBe(action.id);
    await engine.executor.executeUserApprovedEffect({
      actor: "test",
      action: fresh,
      payload: fresh.effect!,
    });
    expect(launches).toEqual([fresh.effect]);
  });

  it("requires explicit association for shared Projects and never uses groups to grant authority", async () => {
    const { engine, create, launches, shells } = await fixture();
    const first = await create("First");
    const second = await create("Second");
    const group = { id: "native-group", name: "Changes" };
    shells.push({
      environmentId,
      projectId,
      threadId,
      title: "Worker",
      group,
      status: "idle",
      latestRunId: null,
      branch: null,
      pendingRequests: [],
      updatedAt: nowIso(),
    });
    await engine.mirror.pollEnvironment(environmentId);
    for (const reserved of ["echo_internal_root", "echo_helper_space_A", "old-internal"]) {
      await expect(
        engine.handleRpc(user, rpc.spacesLinkProject, {
          spaceId: first.id,
          environmentId,
          projectId: reserved,
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    for (const spaceId of [first.id, second.id]) {
      await expect(
        engine.handleRpc(user, rpc.spacesLinkProject, { spaceId, environmentId, projectId }),
      ).resolves.toMatchObject({ spaceId, project: { environmentId, projectId } });
    }
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBeNull();
    const firstToken = await engine.orchestratorThreads.ensureOrchestratorWorkspace(first.id);
    const secondToken = await engine.orchestratorThreads.ensureOrchestratorWorkspace(second.id);
    await expect(
      engine.mcpServer.callTool(firstToken, "echo_read_thread", { environmentId, threadId }),
    ).rejects.toThrow(/Scope violation/);
    await expect(
      engine.handleRpc(user, rpc.spacesSetThreadManaged, {
        spaceId: second.id,
        environmentId,
        threadId,
        managed: true,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await engine.handleRpc(user, rpc.spacesAssignThread, {
      spaceId: second.id,
      environmentId,
      threadId,
      projectId,
      mode: "move",
      expectedRevision: engine.store.getThreadAssignment(environmentId, threadId)!.revision,
    });
    expect(engine.store.getManagedThread(environmentId, threadId)).toBeNull();
    await engine.handleRpc(user, rpc.spacesSetThreadManaged, {
      spaceId: second.id,
      environmentId,
      threadId,
      managed: true,
    });
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBe(second.id);
    const args = {
      environmentId,
      projectId,
      prompt: "Check tests",
      purpose: "helper",
      groupWithThreadId: threadId,
    };
    await expect(engine.mcpServer.callTool(firstToken, "echo_launch_thread", args)).rejects.toThrow(
      /managed thread/,
    );
    await engine.mcpServer.callTool(secondToken, "echo_launch_thread", args);
    expect(launches).toMatchObject([{ kind: "launch_thread", projectId, group }]);
    await engine.handleRpc(user, rpc.spacesUnlinkProject, {
      spaceId: second.id,
      environmentId,
      projectId,
    });
    await expect(
      engine.mcpServer.callTool(secondToken, "echo_launch_thread", args),
    ).rejects.toThrow(/not a member/);
    expect(engine.store.resolveThreadSpace(environmentId, threadId)).toBe(second.id);
    expect(engine.store.hasSpaceProject(first.id, environmentId, projectId)).toBe(true);
    expect(engine.store.getManagedThread(environmentId, threadId)?.managed).toBe(true);
    expect(launches).toHaveLength(1);
    await engine.handleRpc(user, rpc.spacesDelete, { spaceId: second.id });
    expect(engine.store.getManagedThread(environmentId, threadId)).toMatchObject({
      managed: false,
      spaceId: null,
    });
  });

  it("defaults Space and Root budgets to off and enforces opt-in positive safe integer limits", async () => {
    const { engine, create } = await fixture();
    const admin = { ...user, scopes: [...user.scopes, AuthSettingsWriteScope] };
    const { id: spaceId } = await create("Budgeted");

    expect(engine.store.getPolicy(spaceId)).toMatchObject({
      reviewMaxRounds: null,
      budgets: DEFAULT_SPACE_BUDGETS,
    });
    expect(engine.store.getRootBudgets()).toEqual(DEFAULT_ROOT_BUDGETS);
    expect(engine.store.getSnapshot().rootBudgets).toEqual(DEFAULT_ROOT_BUDGETS);

    const rootWorkBefore = (await engine.handleRpc(user, rpc.orchestratorWork, {
      spaceId: null,
    })) as { budget: Record<string, number | null> | null };
    expect(rootWorkBefore.budget).toEqual({
      orchestratorRunsRemainingThisHour: null,
      orchestratorRunsRemainingToday: null,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: null,
    });

    // Updating Space budgets accepts arbitrary positive safe integers and null.
    await engine.handleRpc(admin, rpc.policyUpdate, {
      spaceId,
      patch: {
        reviewMaxRounds: 500,
        budgets: {
          orchestratorRunsPerHour: Number.MAX_SAFE_INTEGER,
          orchestratorRunsPerDay: 100_000,
          maxAutoFollowUpsWithoutProgress: null,
          maxToolCallsPerRun: 5_000,
        },
      },
    });
    expect(engine.store.getPolicy(spaceId)).toMatchObject({
      reviewMaxRounds: 500,
      budgets: {
        orchestratorRunsPerHour: Number.MAX_SAFE_INTEGER,
        orchestratorRunsPerDay: 100_000,
        maxAutoFollowUpsWithoutProgress: null,
        maxToolCallsPerRun: 5_000,
      },
    });

    // Invalid budget values are rejected.
    await expect(
      engine.handleRpc(admin, rpc.policyUpdate, { spaceId, patch: { reviewMaxRounds: 0 } }),
    ).rejects.toThrow();
    await expect(
      engine.handleRpc(admin, rpc.policyUpdate, {
        spaceId,
        patch: { budgets: { ...DEFAULT_SPACE_BUDGETS, orchestratorRunsPerDay: -5 } },
      }),
    ).rejects.toThrow();

    // Updating Root budgets requires settings:write, persists, syncs, and updates orchestratorWork.
    await expect(
      engine.handleRpc(user, rpc.orchestratorSetRootBudgets, {
        budgets: { ...DEFAULT_ROOT_BUDGETS, orchestratorRunsPerDay: 1 },
      }),
    ).rejects.toThrow();
    await expect(
      engine.handleRpc(admin, rpc.orchestratorSetRootBudgets, {
        budgets: { ...DEFAULT_ROOT_BUDGETS, orchestratorRunsPerHour: 0 },
      }),
    ).rejects.toThrow();

    const savedRoot = await engine.handleRpc(admin, rpc.orchestratorSetRootBudgets, {
      budgets: {
        orchestratorRunsPerHour: 2_500,
        orchestratorRunsPerDay: 1,
        maxToolCallsPerRun: Number.MAX_SAFE_INTEGER,
      },
    });
    expect(savedRoot).toEqual({
      orchestratorRunsPerHour: 2_500,
      orchestratorRunsPerDay: 1,
      maxToolCallsPerRun: Number.MAX_SAFE_INTEGER,
    });
    expect(engine.store.getSnapshot().rootBudgets).toEqual(savedRoot);

    const rootWorkAfter = (await engine.handleRpc(user, rpc.orchestratorWork, {
      spaceId: null,
    })) as { budget: Record<string, number | null> | null };
    expect(rootWorkAfter).toMatchObject({
      wakeUsage: { hourCount: 0, dayCount: 0, hourLimit: 2500, dayLimit: 1, nextSlot: null },
    });
    expect(rootWorkAfter.budget).toEqual({
      orchestratorRunsRemainingThisHour: 2_500,
      orchestratorRunsRemainingToday: 1,
      maxAutoFollowUpsWithoutProgress: null,
      maxToolCallsPerRun: Number.MAX_SAFE_INTEGER,
    });

    // Exhausting an opted-in Root daily budget skips the wake and opens a deduped Root Action.
    engine.store.saveWake("test", {
      id: "wake_root_used" as any,
      spaceId: null,
      reason: "prior root wake",
      eventIds: [],
      status: "settled",
      orchestratorThreadId: null,
      runId: null,
      toolCalls: 0,
      createdAt: nowIso(),
      settledAt: nowIso(),
    });
    engine.wakeDispatcher.enqueueWake({ spaceId: null, reason: "exceed root daily cap" });
    const skipped = await engine.wakeDispatcher.flushScope(null);
    expect(skipped?.status).toBe("skipped");
    expect(
      engine.store.actions
        .listActions({ spaceId: null, status: "open" })
        .filter((a) => a.kind === "failed" && a.dedupeKey.startsWith("budget_daily:root:")),
    ).toHaveLength(1);
  });
});
