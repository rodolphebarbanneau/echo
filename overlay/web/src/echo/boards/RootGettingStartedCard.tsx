import { selectFleetEnvironments } from "@echo/client/state/fleet";
import { selectActiveSpaces } from "@echo/client/state/spaces";
import type { EchoClientState } from "@echo/client/sync";
import { ECHO_RPC_METHODS, type Space } from "@echo/contracts";
import {
  FolderGit2Icon,
  FolderPlusIcon,
  PlusIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  XIcon,
  TargetIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { SPACE_COLORS } from "../components/EchoBrand";
import { buildScratchRootsByEnvironment, isT3ProjectScratch } from "../sidebar/newThread";
import {
  Button,
  openCommandPalette,
  toastManager,
  useT3Projects,
  useEnvironmentProviders,
  welcomeAgentState,
  useT3ServerConfigs,
} from "../t3";
import { projectKey } from "../sidebar/internalProjects";
import { rememberWorkspace, useWorkspaceStore } from "../stores/workspaceStore";
import { useBoardNavigation } from "./useBoardNavigation";

const COORDINATION_PATH = /(?:^|[\\/])(?:orchestrators|widget-builders)(?:[\\/]|$)/;

function isHostCoordinationProject(
  state: EchoClientState,
  repo: { readonly environmentId: string; readonly workspaceRoot: string },
): boolean {
  if (!COORDINATION_PATH.test(repo.workspaceRoot)) return false;
  const hostEnvironmentId = state.hello?.masterEnvironmentId ?? null;
  if (hostEnvironmentId !== null) {
    return repo.environmentId === hostEnvironmentId;
  }
  const env = [...state.environments.values()].find((e) => e.environmentId === repo.environmentId);
  return !env || env.role === "master";
}

/**
 * Calm first-run card shown on Root Board when the workspace has no spaces, no open Actions,
 * and no work threads yet. Surfaces `+ New space`, 1-click import for detected T3 repositories,
 * and a compact link to connect a worker machine.
 */
export function RootGettingStartedCard({
  state,
  embeddedInOrbit,
  onAskOrchestrator,
}: {
  readonly state: EchoClientState;
  readonly embeddedInOrbit?: boolean | undefined;
  readonly onAskOrchestrator?: (() => void) | undefined;
}) {
  const {
    navigate,
    embeddedInOrbit: isEmbedded,
    openSpace,
  } = useBoardNavigation({ embeddedInOrbit, onAskOrchestrator });
  const { mutate } = useEcho();
  const t3Projects = useT3Projects();
  const serverConfigs = useT3ServerConfigs();
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [newGoal, setNewGoal] = useState(false);
  const hostId = state.hello?.masterEnvironmentId;
  const entry = useWorkspaceStore((store) =>
    store.profile.entries.find((item) => item.id === hostId),
  );
  const providers = useEnvironmentProviders();
  const firstSpace = selectActiveSpaces(state)[0];
  const hasMachine = selectFleetEnvironments(state).some((machine) => machine.role === "worker");
  const ready =
    hostId &&
    providers
      .get(hostId)
      ?.some(
        (provider) => welcomeAgentState(provider, serverConfigs.get(hostId)?.settings) === "ready",
      );
  const [importingKey, setImportingKey] = useState<string | null>(null);

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const linkedKeys = new Set(
    state.members.map((m) => projectKey(m.project.environmentId, m.project.projectId)),
  );
  const unlinkedRepos = t3Projects.filter(
    (repo) =>
      state.environments.has(repo.environmentId) &&
      !linkedKeys.has(projectKey(repo.environmentId, repo.id)) &&
      !isHostCoordinationProject(state, repo) &&
      !isT3ProjectScratch(repo, scratchRootsByEnv),
  );

  const steps = [
    {
      id: "space",
      label: "Create a space",
      icon: PlusIcon,
      done: !!firstSpace,
      action: () => setCreateSpaceOpen(true),
    },
    {
      id: "project",
      label: "Add a project",
      icon: FolderPlusIcon,
      done: state.members.length > 0 || unlinkedRepos.length > 0,
      action: () => openCommandPalette({ open: "add-project" }),
    },
    {
      id: "machine",
      label: "Connect another machine",
      icon: ServerIcon,
      done: hasMachine,
      action: () => void navigate({ to: "/settings/connections" }),
    },
    {
      id: "agent",
      label: "Configure an agent",
      icon: SlidersHorizontalIcon,
      done: ready,
      action: () =>
        void navigate({
          to: "/settings/providers",
          search: hostId ? { environmentId: hostId } : {},
        }),
    },
    {
      id: "goal",
      label: "Create a goal",
      icon: TargetIcon,
      done: state.goals.size > 0,
      action: () => (firstSpace ? setNewGoal(true) : setCreateSpaceOpen(true)),
    },
  ].filter((step) => !step.done && !entry?.dismissed.includes(step.id));
  if (!steps.length) return null;
  const handleQuickImportRepo = async (repo: (typeof t3Projects)[number], colorIndex: number) => {
    const key = projectKey(repo.environmentId, repo.id);
    if (importingKey) return;
    setImportingKey(key);
    try {
      const color = SPACE_COLORS[colorIndex % SPACE_COLORS.length]!;
      const created = await mutate<Space>(ECHO_RPC_METHODS.spacesCreate, {
        name: repo.title,
        color,
      });
      await mutate(ECHO_RPC_METHODS.spacesLinkProject, {
        spaceId: created.id,
        environmentId: repo.environmentId,
        projectId: repo.id,
      });
      toastManager.add({
        title: `Created "${created.name}"`,
        description: "Linked repository and prepared its board.",
        type: "success",
      });
      openSpace(created.id, "board");
    } catch (err) {
      toastManager.add({
        title: "Could not import repository",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setImportingKey(null);
    }
  };

  return (
    <>
      <div className="space-y-4">
        <div className="rounded-2xl border border-border bg-card p-5">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-medium">Get started</h2>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                hostId &&
                rememberWorkspace(hostId, { dismissed: [...(entry?.dismissed ?? []), "all"] })
              }
            >
              Dismiss
            </Button>
          </div>
          <div className="divide-y divide-border/50">
            {steps.map(({ id, label, icon: Icon, action }) => (
              <div key={id} className="flex items-center gap-2 py-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-w-0 flex-1 justify-start"
                  onClick={action}
                >
                  <Icon className="size-4 text-muted-foreground" /> {label}
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={"Dismiss " + label}
                  onClick={() =>
                    hostId &&
                    rememberWorkspace(hostId, {
                      dismissed: [
                        ...(entry?.dismissed ?? []),
                        id,
                        ...(steps.length === 1 ? ["all"] : []),
                      ],
                    })
                  }
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
          {firstSpace && (
            <CreateGoalDialog open={newGoal} onOpenChange={setNewGoal} spaceId={firstSpace.id} />
          )}
          {unlinkedRepos.length > 0 && steps.some((step) => step.id === "project") ? (
            <div className="mt-4 border-t border-border pt-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Detected repositories ready to import
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {unlinkedRepos.length}
                </span>
              </div>
              <ul className="divide-y divide-border rounded-xl border border-border bg-muted">
                {unlinkedRepos.slice(0, 5).map((repo, idx) => {
                  const key = projectKey(repo.environmentId, repo.id);
                  const busy = importingKey === key;
                  return (
                    <li
                      key={key}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            {repo.title}
                          </p>
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {repo.workspaceRoot}
                          </p>
                        </div>
                      </div>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={importingKey !== null}
                        onClick={() => void handleQuickImportRepo(repo, idx)}
                      >
                        <PlusIcon className="size-3" />
                        <span>{busy ? "Importing…" : "Create space"}</span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      </div>

      <CreateSpaceDialog
        open={createSpaceOpen}
        onOpenChange={setCreateSpaceOpen}
        {...(isEmbedded ? { onCreated: (created) => openSpace(created.id, "board") } : {})}
      />
    </>
  );
}
