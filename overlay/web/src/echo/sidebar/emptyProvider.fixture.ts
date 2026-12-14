import { emptyEchoState } from "@echo/client/sync";
import { createOrbitLayoutStore } from "../stores/orbitLayoutStore";

/** Native browser fixtures have no Master or Echo provider. */
const fixture = {
  state: emptyEchoState(),
  activeHostEnvironmentId: null,
  layout: createOrbitLayoutStore(null),
};
const readFixture = () => fixture;
export { readFixture as useEcho };
