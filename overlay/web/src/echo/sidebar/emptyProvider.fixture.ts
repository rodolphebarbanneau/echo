import { emptyEchoState } from "@echo/client-runtime/sync";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";

/** Native browser fixtures have no Master or Echo provider. */
const fixture = {
  state: emptyEchoState(),
  activeMasterEnvironmentId: null,
  layout: createOrbitLayoutStore(null),
};
const readFixture = () => fixture;
export { readFixture as useEcho };
