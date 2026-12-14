// The isolated Master has no preview servers. Keep both the initial snapshot
// and the live subscription independent of the host's listeners and processes.
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as Layer from "../../../.build/t3code/apps/server/node_modules/effect/dist/Layer.js";
import { PortDiscovery } from "../../../.build/t3code/apps/server/src/preview/PortScanner.ts";
import { PreviewStopLocalServerError } from "../../../.build/t3code/packages/contracts/src/preview.ts";
export {
  AGENT_THREAD_ENV,
  PortDiscovery,
} from "../../../.build/t3code/apps/server/src/preview/PortScanner.ts";

export const layer = Layer.succeed(PortDiscovery, {
  scan: () => Effect.succeed([]),
  subscribe: () => Effect.void,
  retain: Effect.void,
  registerTerminalProcesses: () => Effect.void,
  unregisterTerminal: () => Effect.void,
  trackAgent: () => () => undefined,
  watchAgentCommandStops: () => Effect.void,
  hasAgentServerForThreads: () => Effect.succeed(false),
  stopServer: () => Effect.fail(new PreviewStopLocalServerError({ reason: "not-found" })),
});
