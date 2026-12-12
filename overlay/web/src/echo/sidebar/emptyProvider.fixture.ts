import { emptyEchoState } from "@echo/client-runtime/sync";

/** Native browser fixtures have no Master or Echo provider. */
const fixture = { state: emptyEchoState() };
const readFixture = () => fixture;
export { readFixture as useEcho };
