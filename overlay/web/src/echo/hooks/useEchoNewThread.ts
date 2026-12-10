import type { EchoProjectId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import {
  openCommandPalette,
  toastManager,
  useEnvironments,
  useHandleNewThread,
  useScratchProject,
  useT3Projects,
  useT3ServerConfigs,
  useT3ThreadShells,
} from "../t3";
import {
  buildScratchRootsByEnvironment,
  isT3ProjectScratch,
  resolveEchoNewThreadPlan,
  type EchoNewThreadPlan,
} from "./useEchoNewThread.logic";

export { buildScratchRootsByEnvironment, isT3ProjectScratch, resolveEchoNewThreadPlan };
export type { EchoNewThreadPlan };

/**
 * Unified "New thread" hook used across EchoSidebar, ProjectSwitcher, and Getting Started.
 * Never blocks with "Add a repository first" — starts a Scratch thread immediately when no repos exist.
 */
export function useEchoNewThread() {
  const { state, activeMasterEnvironmentId } = useEcho();
  const navigate = useNavigate();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const serverConfigs = useT3ServerConfigs();
  const { environments } = useEnvironments();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const { scratchEnvironmentId, scratchWorkspaceRootFor, startScratchThread } =
    useScratchProject();

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);

  const startNewThread = async (options?: {
    readonly echoProjectId?: EchoProjectId | null;
    readonly openPicker?: boolean;
  }) => {
    if (options?.openPicker) {
      openCommandPalette({ open: "new-thread-in" });
      return;
    }

    const availableEnvironmentIds = environments.map((e) => e.environmentId);
    const plan = resolveEchoNewThreadPlan({
      state,
      t3Projects,
      t3Threads,
      activeProjectId: options?.echoProjectId ?? null,
      defaultProjectRef,
      preferredEnvironmentId: activeMasterEnvironmentId,
      scratchWorkspaceRootFor,
      resolveScratchEnvironmentId: scratchEnvironmentId,
      availableEnvironmentIds,
    });

    if (plan.kind === "project") {
      await handleNewThread(plan.projectRef);
      return;
    }

    if (plan.kind === "scratch") {
      await startScratchThread(plan.environmentId);
      return;
    }

    toastManager.add({
      title: "Connect a server first",
      description:
        "No local or remote server is connected. Add a remote server or enable your local server in Settings → Environments.",
      type: "warning",
    });
    void navigate({ to: "/settings/connections" });
  };

  return {
    startNewThread,
    scratchRootsByEnv,
  };
}
