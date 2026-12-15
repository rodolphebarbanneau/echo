import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import { ECHO_LOCAL_BACKEND_PREFIX, type DesktopEnvironmentBootstrap } from "@t3tools/contracts";
import { desktopLocalBackendId } from "../t3";

// Only the desktop's own registration identifies an Echo workspace on this
// computer. A saved connection or SSH tunnel can have the same loopback URL.
export function echoFolderBackendId(
  environmentId: string | null,
  target: ConnectionTarget | undefined,
) {
  if (!environmentId || target?.environmentId !== environmentId) return null;
  const id = desktopLocalBackendId(target);
  return id === ECHO_LOCAL_BACKEND_PREFIX + environmentId ? id : null;
}

// Keep native URL matching for T3 backends. Ports can be reused after a
// restart, so both sides must agree on the identity of an Echo host.
export function matchesFolderBackend(
  entry: DesktopEnvironmentBootstrap,
  displayUrl: string,
  environmentId: string | null,
  target: ConnectionTarget,
) {
  if (entry.httpBaseUrl !== displayUrl || target.environmentId !== environmentId) return false;
  const id = desktopLocalBackendId(target);
  if (id === null) return false;
  if (!id.startsWith(ECHO_LOCAL_BACKEND_PREFIX)) {
    return !entry.id.startsWith(ECHO_LOCAL_BACKEND_PREFIX);
  }
  return entry.id === echoFolderBackendId(environmentId, target) && Boolean(entry.bootstrapToken);
}
