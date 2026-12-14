// A UI connection normally probes SSH on every LAN address. The test only
// advertises its own loopback server and has no paired or remote hosts.
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as Layer from "../../../.build/t3code/apps/server/node_modules/effect/dist/Layer.js";
import { RemoteOpenTargets } from "../../../.build/t3code/apps/server/src/environment/RemoteOpenTargets.ts";
export { RemoteOpenTargets };
export const layer = Layer.succeed(RemoteOpenTargets, {
  resolveTargets: () => Effect.succeed([]),
  resolveSettledTargets: () => Effect.succeed([]),
});
