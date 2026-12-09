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
  LayersIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import { ECHO_PROJECT_COLORS, ProjectMonogram } from "../components/EchoBrand";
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
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  ProjectActionsSettings,
  ProjectFavicon,
  ProjectSettingsPanel,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  WorkspacePageContainer,
  cn,
  selectEnvironmentAxis,
  toastManager,
  useSettingsProjectGroups,
  useSettingsScope,
  useT3Projects,
  useT3ThreadShells,
  type SidebarProjectSnapshot,
} from "../t3";

function isInternalProjectGroup(group: SidebarProjectSnapshot): boolean {
  if (isInternalEchoT3Project({ title: group.displayName, workspaceRoot: group.workspaceRoot })) {
    return true;
  }
  return group.memberProjects.every((member) =>
    isInternalEchoT3Project({ title: member.title, workspaceRoot: member.workspaceRoot }),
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
  const clearScope = useSidebarScopeStore((s) => s.clearScope);
  const activeScopeId = useSidebarScopeStore((s) => s.activeProjectId);

  const [nameDraft, setNameDraft] = useState(project.name);
  const [savingName, setSavingName] = useState(false);
  const [savingColor, setSavingColor] = useState(false);
  const [pendingRepoKeys, setPendingRepoKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const members = selectProjectMembers(state, project.id);
  const memberKeys = new Set(members.map((m) => `${m.environmentId}:${m.t3ProjectId}`));
  const availableRepos = filterWorkT3Projects(state, t3Projects, t3Threads);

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
              <div className="flex items-center gap-1.5">
                {ECHO_PROJECT_COLORS.map((swatch) => {
                  const selected = (project.color || ECHO_PROJECT_COLORS[0]) === swatch;
                  return (
                    <button
                      key={swatch}
                      type="button"
                      disabled={savingColor}
                      aria-label={`Set project color ${swatch}`}
                      aria-pressed={selected}
                      onClick={() => void handleSelectColor(swatch)}
                      className={cn(
                        "inline-flex size-5 cursor-pointer items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        selected ? "border-foreground ring-2 ring-ring/40" : "border-transparent",
                      )}
                      style={{ backgroundColor: swatch }}
                    >
                      {selected ? <CheckIcon className="size-3 text-white" /> : null}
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
      >
        {availableRepos.length === 0 ? (
          <div className="px-4 py-3 text-sm text-muted-foreground">
            No repositories available yet. Add a repository folder to link it to {project.name}.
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
              {archiving ? "Archiving..." : "Archive project"}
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
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  const workGroups = allGroups.filter((group) => !isInternalProjectGroup(group));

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
          <div className="shrink-0 border-b border-border bg-muted/30 px-6 py-2.5 sm:px-8">
            <div className="mx-auto flex max-w-[720px] flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
                <ProjectMonogram
                  name={linkedEchoProject.name}
                  color={linkedEchoProject.color}
                  size="xs"
                />
                <span className="truncate">
                  Part of <strong className="font-medium text-foreground">{linkedEchoProject.name}</strong>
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
            </div>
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

  const selectorTriggerLabel = selectedEchoProject ? (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProjectMonogram name={selectedEchoProject.name} color={selectedEchoProject.color} size="xs" />
      <span className="truncate">{selectedEchoProject.name}</span>
    </span>
  ) : (
    <span>All projects</span>
  );

  return (
    <>
      <div
        className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
        data-settings-page-scroll
      >
        <WorkspacePageContainer width="readable" className="gap-8">
          {/* Unified Echo + Repository scope selector (never leaks internal Echo workspaces) */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-1 text-sm text-muted-foreground">
            <span className="shrink-0">Applying settings for</span>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="max-w-64 gap-1.5 font-medium text-foreground"
                  />
                }
              >
                {selectorTriggerLabel}
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </MenuTrigger>
              <MenuPopup align="start" sideOffset={4} className="w-64">
                <MenuItem onClick={() => openEchoProject(null)}>
                  <LayersIcon className="size-3.5 text-muted-foreground" />
                  <span className="flex-1 truncate">All projects</span>
                  {!selectedEchoProject ? <CheckIcon className="size-3.5 text-primary" /> : null}
                </MenuItem>

                {echoProjects.length > 0 ? (
                  <>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>Echo projects</MenuGroupLabel>
                      {echoProjects.map((proj) => (
                        <MenuItem key={proj.id} onClick={() => openEchoProject(proj.id)}>
                          <ProjectMonogram name={proj.name} color={proj.color} size="xs" />
                          <span className="flex-1 truncate">{proj.name}</span>
                          {proj.status === "archived" ? (
                            <span className="text-2xs text-muted-foreground">Archived</span>
                          ) : null}
                          {selectedEchoProject?.id === proj.id ? (
                            <CheckIcon className="size-3.5 text-primary" />
                          ) : null}
                        </MenuItem>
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
                        <MenuItem
                          key={group.projectKey}
                          onClick={() => openRepoGroup(group.projectKey)}
                        >
                          <ProjectFavicon project={group} className="size-3.5 shrink-0" />
                          <span className="flex-1 truncate">{group.displayName}</span>
                        </MenuItem>
                      ))}
                    </MenuGroup>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          </div>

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
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div>
                    <h2 className="text-sm font-medium text-foreground">Projects</h2>
                    <p className="text-xs text-muted-foreground">
                      Manage each project&apos;s repositories, orchestrator autonomy, review
                      rounds, and learned rules.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setCreateProjectOpen(true)}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>New project</span>
                  </Button>
                </div>

                {echoProjects.length === 0 ? (
                  <SettingsGroup>
                    <div className="px-4 py-4 text-sm text-muted-foreground">
                      No Echo projects yet. Create a project to group repositories, goals, and
                      orchestrator rules.
                    </div>
                  </SettingsGroup>
                ) : (
                  <SettingsGroup>
                    {echoProjects.map((proj) => (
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
                    ))}
                  </SettingsGroup>
                )}
              </div>

              {/* Filtered T3 Repositories list (excludes internal Echo workspaces) */}
              {workGroups.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="px-1">
                    <h2 className="text-sm font-medium text-foreground">Repositories</h2>
                    <p className="text-xs text-muted-foreground">
                      Configure repository icon, default model, workspace, checkouts, and command
                      actions.
                    </p>
                  </div>
                  <SettingsGroup>
                    {workGroups.map((group) => {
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
                    })}
                  </SettingsGroup>
                </div>
              ) : null}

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
