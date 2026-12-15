import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { assert, expect, it } from "vite-plus/test";
import * as Pool from "../backend/DesktopBackendPool.ts";
import { echoHostBackendId, resolveFolderPicker } from "./EchoHostTarget.ts";

function host(
  id: string,
  desiredRunning: boolean,
  ready: boolean,
  pid: () => number | null = () => 123,
): Pool.DesktopBackendInstance {
  return {
    id: echoHostBackendId(id),
    label: Effect.succeed(id),
    start: Effect.void,
    stop: () => Effect.void,
    currentConfig: Effect.succeedNone,
    snapshot: Effect.sync(() => ({
      desiredRunning,
      ready,
      activePid: Option.fromNullishOr(pid()),
      restartAttempt: 0,
      restartScheduled: false,
    })),
    waitForReady: () => Effect.succeed(ready),
  };
}

it.each([false, true])(
  "routes the native folder picker with primary enabled = %s",
  async (enabled) => {
    const pool = Pool.layerTest([
      host("local", true, true),
      host("starting", true, false),
      host("stopping", false, true),
      host("exited", true, true, () => null),
    ]);
    const allowed = (id?: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const picker = yield* resolveFolderPicker(id, enabled);
          return picker !== null && (yield* picker.isCurrent);
        }).pipe(Effect.provide(pool)),
      );

    expect(await allowed("echo:local")).toBe(true);
    expect(await allowed("echo:unknown")).toBe(false);
    expect(await allowed("echo:starting")).toBe(false);
    expect(await allowed("echo:stopping")).toBe(false);
    expect(await allowed("echo:exited")).toBe(false);
    expect(await allowed()).toBe(enabled);
    expect(await allowed("primary")).toBe(enabled);
    expect(await allowed("wsl:default")).toBe(enabled);
  },
);

it("discards a folder picked across an automatic process restart in the same pool entry", async () => {
  let pid = 123;
  const pool = Pool.layerTest([host("local", true, true, () => pid)]);
  const picker = await Effect.runPromise(
    resolveFolderPicker("echo:local", false).pipe(Effect.provide(pool)),
  );
  assert(picker);
  expect(await Effect.runPromise(picker.isCurrent)).toBe(true);
  pid += 1;
  expect(await Effect.runPromise(picker.isCurrent)).toBe(false);
});
