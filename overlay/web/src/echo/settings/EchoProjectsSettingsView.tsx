import { selectProjectPolicy, selectProjectRules } from "@echo/client-runtime/state/policy";
import { selectProjectMembers } from "@echo/client-runtime/state/projects";
import {
  ECHO_RPC_METHODS,
  type EchoProject,
  type EchoProjectId,
} from "@echo/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  LayersIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import { ECHO_PROJECT_COLORS, ProjectMonogram } from "../components/EchoBrand";
import {
  buildScratchRootsByEnvironment,
  isT3ProjectScratch,
} from "../hooks/useEchoNewThread";
import { EchoProjectRulesSections } from "../rules/RulesView";
import {
  filterWorkT3Projects,
  isInternalEchoT3Project,
} from "../sidebar/EchoSidebar.logic";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  ALL_ENVIRONMENTS_VALUE,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Checkbox,
  ITEM_ROW_CLASSNAME,
  Input,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
  ProjectActionsSettings,
  ProjectFavicon,
  ProjectSettingsPanel,
  SettingsRow,
  SettingsSection,
  WorkspacePageContainer,
  cn,
  openCommandPalette,
  selectEnvironmentAxis,
  toastManager,
  useSettingsProjectGroups,
  useSettingsScope,
  useT3Projects,
  useT3ServerConfigs,
  useT3ThreadShells,
  type SidebarProjectSnapshot,
} from "../t3";

function isHiddenProjectGroup(
  group: SidebarProjectSnapshot,
  scratchRootsByEnv: ReadonlyMap<string, string>,
): boolean {
  if (isInternalEchoT3Project({ title: group.displayName, workspaceRoot: group.workspaceRoot })) {
    return true;
  }
  return group.memberProjects.every(
    (member) =>
      isInternalEchoT3Project({ title: member.title, workspaceRoot: member.workspaceRoot }) ||
      isT3ProjectScratch(member, scratchRootsByEnv),
  );
}

function summarizeEchoProjectRules(
  state: ReturnType<typeof useEcho>["state"],
  projectId: EchoProjectId,
): string {
  const members = selectProjectMembers(state, projectId);
  const policy = selectProjectPolicy(state, projectId);
  const activeRules = selectProjectRules(state, projectId).filter((r) => r.enabled).length;
  const parts: Array<string> = [
    members.length === 0
      ? "No repos linked"
      : `${members.length} ${members.length === 1 ? "repo" : "repos"}`,
  ];
  if (policy) {
    parts.push(policy.handleSmallThings ? "Auto-handle" : "Ask first");
    if (policy.reviewEnabled) {
      parts.push("2nd-agent review");
    }
  }
  if (activeRules > 0) {
    parts.push(`${activeRules} ${activeRules === 1 ? "rule" : "rules"}`);
  }
  return parts.join(" · ");
}

function EchoProjectGeneralAndRepos({
  project,
  workGroups,
  onSelectRepoGroup,
}: {
  readonly project: EchoProject;
  readonly workGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly onSelectRepoGroup: (projectKey: string) => void;
}) {
  const { state, mutate } = useEcho();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const serverConfigs = useT3ServerConfigs();
  const clearScope = useSidebarScopeStore((s) => s.clearScope);
  const activeScopeId = useSidebarScopeStore((s) => s.activeProjectId);

  const [nameDraft, setNameDraft] = useState(project.name);
  const [savingName, setSavingName] = useState(false);
  const [savingColor, setSavingColor] = useState(false);
  const [pendingRepoKeys, setPendingRepoKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const members = selectProjectMembers(state, project.id);
  const memberKeys = new Set(members.map((m) => `${m.environmentId}:${m.t3ProjectId}`));
  const availableRepos = filterWorkT3Projects(state, t3Projects, t3Threads, scratchRootsByEnv);

  const commitName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(project.name);
      return;
    }
    if (trimmed === project.name || savingName) return;
    setSavingName(true);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        name: trimmed,
      });
      toastManager.add({ title: `Renamed project to "${trimmed}"`, type: "success" });
    } catch (err) {
      setNameDraft(project.name);
      toastManager.add({
        title: "Couldn't rename project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSavingName(false);
    }
  };

  const handleSelectColor = async (nextColor: string) => {
    if (nextColor === project.color || savingColor) return;
    setSavingColor(true);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        color: nextColor,
      });
    } catch (err) {
      toastManager.add({
        title: "Couldn't update project color",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSavingColor(false);
    }
  };

  const handleToggleRepo = async (
    repo: (typeof availableRepos)[number],
    currentlyLinked: boolean,
  ) => {
    const key = `${repo.environmentId}:${repo.id}`;
    if (pendingRepoKeys.has(key)) return;
    setPendingRepoKeys((prev) => new Set(prev).add(key));
    try {
      if (currentlyLinked) {
        await mutate(ECHO_RPC_METHODS.projectsRemoveMember, {
          echoProjectId: project.id,
          environmentId: repo.environmentId,
          t3ProjectId: repo.id,
        });
      } else {
        await mutate(ECHO_RPC_METHODS.projectsAddMember, {
          echoProjectId: project.id,
          environmentId: repo.environmentId,
          t3ProjectId: repo.id,
        });
      }
    } catch (err) {
      toastManager.add({
        title: currentlyLinked ? "Couldn't unlink repository" : "Couldn't link repository",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setPendingRepoKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleSetArchived = async (archived: boolean) => {
    if (archiving) return;
    setArchiving(true);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        status: archived ? "archived" : "active",
      });
      setArchiveConfirmOpen(false);
      if (archived && activeScopeId === project.id) {
        clearScope();
      }
      toastManager.add({
        title: archived ? `Archived "${project.name}"` : `Restored "${project.name}"`,
        type: "success",
      });
    } catch (err) {
      toastManager.add({
        title: archived ? "Couldn't archive project" : "Couldn't restore project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setArchiving(false);
    }
  };

  const findGroupForRepo = (environmentId: string, t3ProjectId: string) =>
    workGroups.find((g) =>
      g.memberProjects.some(
        (m) => m.environmentId === environmentId && m.id === t3ProjectId,
      ),
    ) ?? null;

  return (
    <>
      <SettingsSection title="Project">
        <SettingsRow
          title="Name"
          description="Shared name for this Echo project across boards, goals, and the orchestrator."
          control={
            <Input
              aria-label="Project name"
              value={nameDraft}
              disabled={savingName}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => void commitName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setNameDraft(project.name);
                  e.currentTarget.blur();
                }
              }}
              className="w-52 sm:w-64"
            />
          }
        />

        <SettingsRow
          title="Color"
          description="Monogram accent color shown in the sidebar and project switchers."
          control={
            <div className="flex items-center gap-2">
              <ProjectMonogram name={nameDraft || project.name} color={project.color} size="md" />
              <div
                role="radiogroup"
                aria-label="Project color"
                className="flex items-center gap-1.5"
              >
                {ECHO_PROJECT_COLORS.map((swatch) => {
                  const selected = (project.color || ECHO_PROJECT_COLORS[0]) === swatch;
                  return (
                    <button
                      key={swatch}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={savingColor}
                      aria-label={`Set project color ${swatch}`}
                      onClick={() => void handleSelectColor(swatch)}
                      className={cn(
                        "inline-flex size-5 cursor-pointer items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        selected ? "border-foreground ring-2 ring-ring/40" : "border-transparent",
                      )}
                      style={{ backgroundColor: swatch }}
                    >
                      {selected ? <CheckIcon className="size-3 text-white" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          }
        />

        <SettingsRow
          title={project.status === "archived" ? "Restore" : "Archive"}
          description={
            project.status === "archived"
              ? "Return this project to the active sidebar list."
              : "Hide this project from active pickers. Goals, rules, and threads are kept."
          }
          control={
            project.status === "archived" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={archiving}
                onClick={() => void handleSetArchived(false)}
              >
                <RotateCcwIcon className="size-3.5" />
                <span>Restore</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={archiving}
                onClick={() => setArchiveConfirmOpen(true)}
              >
                <ArchiveIcon className="size-3.5" />
                <span>Archive</span>
              </Button>
            )
          }
        />
      </SettingsSection>

      <SettingsSection
        title="Repositories"
        description="Link local or remote repositories to this project, or open a repository's model, workspace, and action settings."
        headerAction={
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openCommandPalette({ open: "add-project" })}
          >
            <FolderPlusIcon className="size-3.5" />
            <span>Add repository</span>
          </Button>
        }
      >
        {availableRepos.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm text-muted-foreground">
            <span>
              No repositories available yet. Add a local or remote folder to link it to{" "}
              {project.name}.
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              <FolderPlusIcon className="size-3.5" />
              <span>Add repository</span>
            </Button>
          </div>
        ) : (
          availableRepos.map((repo) => {
            const key = `${repo.environmentId}:${repo.id}`;
            const linked = memberKeys.has(key);
            const busy = pendingRepoKeys.has(key);
            const group = findGroupForRepo(repo.environmentId, repo.id);
            const envName = state.environments.get(repo.environmentId as EnvironmentId)?.name;

            return (
              <div
                key={key}
                className={cn(
                  ITEM_ROW_CLASSNAME,
                  "flex min-w-0 items-center justify-between gap-3",
                )}
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <Checkbox
                    checked={linked}
                    disabled={busy}
                    onCheckedChange={() => void handleToggleRepo(repo, linked)}
                  />
                  <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <span className="truncate">{repo.title}</span>
                      {envName && state.environments.size > 1 ? (
                        <Badge variant="secondary" size="sm">
                          {envName}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {repo.workspaceRoot}
                    </span>
                  </span>
                </label>

                {group ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => onSelectRepoGroup(group.projectKey)}
                  >
                    <span>Repo settings</span>
                    <ChevronRightIcon className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            );
          })
        )}
      </SettingsSection>

      <AlertDialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive &ldquo;{project.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              The project will be hidden from active pickers. Goals, rules, boards, and linked
              threads are preserved and can be restored anytime.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
            <Button
              type="button"
              variant="destructive"
              disabled={archiving}
              onClick={() => void handleSetArchived(true)}
            >
              {archiving ? "Archiving…" : "Archive project"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Cohesive Settings → Projects view combining Echo projects (general settings, linked
 * repositories, orchestrator autonomy & rules) with native T3 Code repository settings
 * while hiding internal Echo orchestrator / widget-builder workspaces.
 */
export function EchoProjectsSettingsView({
  selectedEchoProjectId,
}: {
  readonly selectedEchoProjectId?: string | undefined;
}) {
  const { state } = useEcho();
  const navigate = useNavigate();
  const { search: value, scope, selectScope } = useSettingsScope();
  const allGroups = useSettingsProjectGroups();
  const serverConfigs = useT3ServerConfigs();
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const workGroups = allGroups.filter((group) => !isHiddenProjectGroup(group, scratchRootsByEnv));

  const echoProjects = [...state.projects.values()].sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const selectedEchoProject = selectedEchoProjectId
    ? (state.projects.get(selectedEchoProjectId as EchoProjectId) ?? null)
    : null;

  const selectedRepoGroup = value.project
    ? (workGroups.find((g) => g.projectKey === value.project) ?? null)
    : null;

  const findLinkedEchoProjectForGroup = (group: SidebarProjectSnapshot): EchoProject | null => {
    for (const member of group.memberProjects) {
      for (const project of echoProjects) {
        const members = selectProjectMembers(state, project.id);
        if (
          members.some(
            (m) => m.environmentId === member.environmentId && m.t3ProjectId === member.id,
          )
        ) {
          return project;
        }
      }
    }
    return null;
  };

  const openEchoProject = (echoProjectId: EchoProjectId | null) => {
    void navigate({
      to: "/settings/projects",
      search: () => ({
        project: undefined,
        machine: undefined,
        checkout: undefined,
        ...(echoProjectId ? { echoProject: echoProjectId } : {}),
      }),
      replace: false,
    });
  };

  const openRepoGroup = (projectKey: string) => {
    void navigate({
      to: "/settings/projects",
      search: () => ({
        project: projectKey,
        machine: value.machine,
        checkout: undefined,
        echoProject: undefined,
      }),
      replace: false,
    });
  };

  // If a real T3 repository is selected (and not an Echo project), show native ProjectSettingsPanel
  // plus a direct link to its parent Echo project rules if linked.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));

  if (!selectedEchoProject && value.project && projectScope && selectedRepoGroup) {
    const linkedEchoProject = findLinkedEchoProjectForGroup(selectedRepoGroup);
    const unavailable =
      scope.kind === "unavailable" ? (
        <div className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto">
          <WorkspacePageContainer width="readable" className="gap-4">
            <p className="text-sm text-muted-foreground">{scope.message}</p>
            {value.machine || value.checkout ? (
              <Button
                variant="outline"
                size="xs"
                onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
              >
                <LayersIcon />
                <span>Show all environments</span>
              </Button>
            ) : null}
          </WorkspacePageContainer>
        </div>
      ) : null;

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {linkedEchoProject ? (
          <div className="shrink-0 border-b border-border bg-muted/30">
            <WorkspacePageContainer
              width="readable"
              className="flex-row flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
                <ProjectMonogram
                  name={linkedEchoProject.name}
                  color={linkedEchoProject.color}
                  size="xs"
                />
                <span className="truncate">
                  Part of{" "}
                  <strong className="font-medium text-foreground">{linkedEchoProject.name}</strong>
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => openEchoProject(linkedEchoProject.id)}
              >
                <SlidersHorizontalIcon className="size-3" />
                <span>Orchestrator &amp; rules</span>
              </Button>
            </WorkspacePageContainer>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">
          <ProjectSettingsPanel
            projectKey={value.project}
            environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
            checkoutKey={value.checkout ?? null}
            unavailable={unavailable}
          />
        </div>
      </div>
    );
  }

  const scopeMenuValue = selectedEchoProject ? `echo:${selectedEchoProject.id}` : "all";
  const scopeLabel = selectedEchoProject ? selectedEchoProject.name : "All projects";

  return (
    <>
      <div
        className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
        data-settings-page-scroll
      >
        <WorkspacePageContainer width="readable" className="gap-8">
          {/* Unified Echo + Repository scope selector (never leaks internal Echo workspaces) */}
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-3 text-sm text-muted-foreground sm:px-4">
            <span className="shrink-0">Applying settings for</span>
            <Menu>
              <MenuTrigger
                aria-label={`Project scope: ${scopeLabel}`}
                render={<Button type="button" variant="outline" size="sm" />}
                className="min-w-0 max-w-[min(100%,18rem)]"
              >
                {selectedEchoProject ? (
                  <ProjectMonogram
                    name={selectedEchoProject.name}
                    color={selectedEchoProject.color}
                    size="xs"
                  />
                ) : null}
                <span className="min-w-0 truncate">{scopeLabel}</span>
                <ChevronDownIcon
                  aria-hidden
                  strokeWidth={1.75}
                  className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
                />
              </MenuTrigger>
              <MenuPopup align="start" sideOffset={4}>
                <div className="w-72 max-w-full">
                  <MenuRadioGroup
                    value={scopeMenuValue}
                    onValueChange={(next) => {
                      if (typeof next !== "string") return;
                      if (next === "all") {
                        openEchoProject(null);
                      } else if (next.startsWith("echo:")) {
                        openEchoProject(next.slice("echo:".length) as EchoProjectId);
                      } else if (next.startsWith("repo:")) {
                        openRepoGroup(next.slice("repo:".length));
                      }
                    }}
                  >
                    <MenuRadioItem value="all" closeOnClick>
                      <span className="flex min-w-0 items-center gap-2">
                        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">All projects</span>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>

                    {echoProjects.length > 0 ? (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>Echo projects</MenuGroupLabel>
                          {echoProjects.map((proj) => (
                            <MenuRadioItem key={proj.id} value={`echo:${proj.id}`} closeOnClick>
                              <span className="flex min-w-0 items-center gap-2">
                                <ProjectMonogram name={proj.name} color={proj.color} size="xs" />
                                <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                                {proj.status === "archived" ? (
                                  <span className="shrink-0 text-2xs text-muted-foreground">
                                    Archived
                                  </span>
                                ) : null}
                                <MenuRadioItemIndicator />
                              </span>
                            </MenuRadioItem>
                          ))}
                        </MenuGroup>
                      </>
                    ) : null}

                    {workGroups.length > 0 ? (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>Repositories</MenuGroupLabel>
                          {workGroups.map((group) => (
                            <MenuRadioItem
                              key={group.projectKey}
                              value={`repo:${group.projectKey}`}
                              closeOnClick
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <ProjectFavicon project={group} className="size-3.5 shrink-0" />
                                <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
                                <MenuRadioItemIndicator />
                              </span>
                            </MenuRadioItem>
                          ))}
                        </MenuGroup>
                      </>
                    ) : null}
                  </MenuRadioGroup>
                </div>
              </MenuPopup>
            </Menu>
          </p>

          {selectedEchoProject ? (
            <>
              <EchoProjectGeneralAndRepos
                key={selectedEchoProject.id}
                project={selectedEchoProject}
                workGroups={workGroups}
                onSelectRepoGroup={openRepoGroup}
              />
              <EchoProjectRulesSections
                key={`rules:${selectedEchoProject.id}`}
                echoProjectId={selectedEchoProject.id}
              />
            </>
          ) : (
            <>
              {/* Echo Projects list */}
              <SettingsSection
                title="Projects"
                description="Manage each project's repositories, orchestrator autonomy, review rounds, and learned rules."
                headerAction={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setCreateProjectOpen(true)}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>New project</span>
                  </Button>
                }
              >
                {echoProjects.length === 0 ? (
                  <div className="px-4 py-4 text-sm text-muted-foreground">
                    No Echo projects yet. Create a project to group repositories, goals, and
                    orchestrator rules.
                  </div>
                ) : (
                  echoProjects.map((proj) => (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => openEchoProject(proj.id)}
                      className={cn(
                        ITEM_ROW_CLASSNAME,
                        "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      )}
                    >
                      <ProjectMonogram name={proj.name} color={proj.color} size="md" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                          <span className="truncate">{proj.name}</span>
                          {proj.status === "archived" ? (
                            <Badge variant="secondary" size="sm">
                              Archived
                            </Badge>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {summarizeEchoProjectRules(state, proj.id)}
                        </span>
                      </span>
                      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/70" />
                    </button>
                  ))
                )}
              </SettingsSection>

              {/* T3 Repositories list (always visible with Add repository action, excludes internal Echo & scratch workspaces) */}
              <SettingsSection
                title="Repositories"
                description="Add local or remote folders (including git clones or folders on your VPS), then configure icon, default model, workspace, checkouts, and actions."
                headerAction={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => openCommandPalette({ open: "add-project" })}
                  >
                    <FolderPlusIcon className="size-3.5" />
                    <span>Add repository</span>
                  </Button>
                }
              >
                {workGroups.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-sm text-muted-foreground">
                    <span>
                      No repositories added yet. Add a folder from this computer or any connected
                      remote server.
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => openCommandPalette({ open: "add-project" })}
                    >
                      <FolderPlusIcon className="size-3.5" />
                      <span>Add repository</span>
                    </Button>
                  </div>
                ) : (
                  workGroups.map((group) => {
                    const linked = findLinkedEchoProjectForGroup(group);
                    return (
                      <button
                        key={group.projectKey}
                        type="button"
                        onClick={() => openRepoGroup(group.projectKey)}
                        className={cn(
                          ITEM_ROW_CLASSNAME,
                          "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        )}
                      >
                        <ProjectFavicon project={group} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                            <span className="truncate">{group.displayName}</span>
                            {linked ? (
                              <Badge variant="secondary" size="sm">
                                {linked.name}
                              </Badge>
                            ) : null}
                          </span>
                          <span className="block truncate font-mono text-xs text-muted-foreground">
                            {group.workspaceRoot}
                          </span>
                        </span>
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/70" />
                      </button>
                    );
                  })
                )}
              </SettingsSection>

              {/* Global repository actions */}
              <ProjectActionsSettings />
            </>
          )}
        </WorkspacePageContainer>
      </div>

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreated={(created) => {
          openEchoProject(created.id);
        }}
      />
    </>
  );
}
