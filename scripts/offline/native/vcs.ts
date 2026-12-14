// The native discovery service probes installed forge CLIs and account state.
// The fixture only uses Git against its temporary local repositories.
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as Layer from "../../../.build/t3code/apps/server/node_modules/effect/dist/Layer.js";
import { SourceControlDiscovery } from "../../../.build/t3code/apps/server/src/sourceControl/SourceControlDiscovery.ts";
export { SourceControlDiscovery };
export const layer = Layer.succeed(SourceControlDiscovery, {
  discover: Effect.succeed({ versionControlSystems: [], sourceControlProviders: [] }),
});
