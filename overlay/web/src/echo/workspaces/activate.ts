import type { EnvironmentId } from "@echo/contracts";
import { probeWorkspaceHost } from "../workspaceConnection";
import {
  beginWorkspaceSwitch,
  activateVerifiedWorkspace,
  saveSetup,
  useWorkspaceStore,
} from "../stores/workspaceStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import type { Setup } from "../stores/workspaceRegistry";

export async function activateWorkspace(id: EnvironmentId, setup: Setup | null = null) {
  const path = await activateVerifiedWorkspace(id, probeWorkspaceHost(id), setup);
  if (path) useSidebarScopeStore.getState().clearScope();
  return path;
}

export async function handlePairedMachine(id: EnvironmentId) {
  const isCurrent = beginWorkspaceSwitch(id);
  const probe = await probeWorkspaceHost(id);
  if (!isCurrent()) return false;
  if (probe.status === "worker_only") return false;
  if (probe.status !== "master" && useWorkspaceStore.getState().preferredHostEnvironmentId)
    return false;
  saveSetup({ kind: "verify", id });
  return true;
}
