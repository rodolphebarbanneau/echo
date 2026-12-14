// Exercise the direct spawner in the guarded process. A synthetic platform
// selects T3's portable path without probing the shell, /proc, power manager
// or launching an unguarded proxy. Only the services listed in the fixture
// entry point see this platform. Paths and the rest of the app stay native.
import * as Context from "../../../.build/t3code/apps/server/node_modules/effect/dist/Context.js";
export * from "../../../.build/t3code/packages/shared/src/HostProcess.ts";
export const Platform = Context.Reference("echo/fixture/ProcessPlatform", {
  defaultValue: () => "offline",
});
