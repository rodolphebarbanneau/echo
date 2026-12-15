import { ECHO_LOCAL_BACKEND_PREFIX } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Pool from "../backend/DesktopBackendPool.ts";

export const echoHostBackendId = (id: string) =>
  Pool.BackendInstanceId(ECHO_LOCAL_BACKEND_PREFIX + id);

const runningPid = Effect.fn("echo.hosts.runningPid")(function* (
  host: Pool.DesktopBackendInstance,
) {
  const { desiredRunning, ready, activePid } = yield* host.snapshot;
  return desiredRunning && ready ? Option.getOrNull(activePid) : null;
});

// The primary setting governs T3's own targets, including WSL. An Echo workspace
// has its own lifecycle, and a native dialog can outlive the process that opened it.
export const resolveFolderPicker = Effect.fn("echo.hosts.resolveFolderPicker")(function* (
  targetId: string | undefined,
  primaryEnabled: boolean,
) {
  if (!targetId?.startsWith(ECHO_LOCAL_BACKEND_PREFIX)) {
    return primaryEnabled ? { isCurrent: Effect.succeed(true) } : null;
  }
  const pool = yield* Pool.DesktopBackendPool;
  const id = Pool.BackendInstanceId(targetId);
  const host = Option.getOrNull(yield* pool.get(id));
  if (!host) return null;
  const pid = yield* runningPid(host);
  if (pid === null) return null;

  return {
    isCurrent: Effect.gen(function* () {
      const current = Option.getOrNull(yield* pool.get(id));
      return current === host && (yield* runningPid(host)) === pid;
    }),
  };
});
