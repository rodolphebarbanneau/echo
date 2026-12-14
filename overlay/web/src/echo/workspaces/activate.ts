import type { EnvironmentId } from "@echo/contracts";
import { probeEnvironmentEchoMaster } from "../echoMasterConnection";
import {
  beginWorkspaceSwitch,
  activateVerifiedWorkspace,
  saveSetup,
  useEchoMasterStore,
} from "../stores/echoMasterStore";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import type { Setup } from "../stores/workspaceRegistry";

export async function activateWorkspace(id: EnvironmentId, setup: Setup | null = null) {
  const path = await activateVerifiedWorkspace(id, probeEnvironmentEchoMaster(id), setup);
  if (path) useSidebarScopeStore.getState().clearScope();
  return path;
}

export async function handlePairedMachine(id: EnvironmentId) {
  const isCurrent = beginWorkspaceSwitch(id);
  const probe = await probeEnvironmentEchoMaster(id);
  if (!isCurrent()) return false;
  if (probe.status === "worker_only") return false;
  if (probe.status !== "master" && useEchoMasterStore.getState().preferredMasterEnvironmentId)
    return false;
  saveSetup({ kind: "verify", id });
  return true;
}
