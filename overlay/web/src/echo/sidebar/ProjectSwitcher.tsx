import { selectOpenActions } from "@echo/client-runtime/state/actions";
import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
import { selectProjectGoals } from "@echo/client-runtime/state/goals";
import { selectActiveProjects, selectProjectMembers } from "@echo/client-runtime/state/projects";
import type { Board, EchoProject, EchoProjectId } from "@echo/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  HomeIcon,
  InboxIcon,
  LayoutDashboardIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  TargetIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateProjectDialog } from "../components/CreateProjectDialog";
import { ProjectMonogram } from "../components/EchoBrand";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { EditProjectDialog } from "../components/EditProjectDialog";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Separator,
  cn,
  scopeProjectRef,
  toastManager,
  useHandleNewThread,
  useSidebarMobile,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import {
  countElsewhereOpenActions,
  filterWorkT3Projects,
  formatRepoSummary,
} from "./EchoSidebar.logic";

interface ProjectSwitcherRow {
  readonly project: EchoProject;
  readonly openActionCount: number;
}

export function ProjectSwitcher({
  activeProjectId,
  projects: providedProjects,
  onOpenCreateGoal,
  onOpenCreateProject,
}: {
  readonly activeProjectId: EchoProjectId | null;
  readonly projects?: ReadonlyArray<EchoProject>;
  readonly onOpenCreateGoal?: () => void;
  readonly onOpenCreateProject?: () => void;
}) {
  const { state } = useEcho();
  const { pathname: shownPathname } = useShownWorkspacePathname();
  const navigate = useNavigate();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const setActiveProjectId = useSidebarScopeStore((s) => s.setActiveProjectId);
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [localCreateGoalOpen, setLocalCreateGoalOpen] = useState(false);
  const [localCreateProjectOpen, setLocalCreateProjectOpen] = useState(false);
  const [editProjectOpen, setEditProjectOpen] = useState(false);

  if (activeProjectId === null) {
    return null;
  }

  const activeProjects = providedProjects
    ? providedProjects.filter((p) => p.status === "active")
    : selectActiveProjects(state);

  const activeProject =
    state.projects.get(activeProjectId) ??
    activeProjects.find((p) => p.id === activeProjectId) ??
    null;

  if (!activeProject) {
    return null;
  }

  const members = selectProjectMembers(state, activeProject.id);
  const activeGoalCount = selectProjectGoals(state, activeProject.id).length;
  const projectBoards = selectBoardsForScope(state, activeProject.id);
  const machineNames = [
    ...new Set(
      members
        .map((m) => state.environments.get(m.environmentId)?.name)
        .filter((name): name is string => Boolean(name)),
    ),
  ];
  const baseRepoLabel = formatRepoSummary(members.length, activeGoalCount);
  const subtitle =
    members.length > 0 && machineNames.length > 0 && state.environments.size > 1
      ? `${baseRepoLabel} · ${machineNames.join(", ")}`
      : baseRepoLabel;

  const elsewhereCount = countElsewhereOpenActions(state, activeProject.id);

  const normalizedQuery = query.trim().toLowerCase();
  const rows: ReadonlyArray<ProjectSwitcherRow> = activeProjects
    .filter((p) => !normalizedQuery || p.name.toLowerCase().includes(normalizedQuery))
    .map((project) => ({
      project,
      openActionCount: selectOpenActions(state, project.id).length,
    }));

  const waitingRows = normalizedQuery
    ? []
    : rows.filter((r) => r.openActionCount > 0);
  const regularRows = normalizedQuery
    ? rows
    : rows.filter((r) => r.openActionCount === 0);

  const isDefaultBoardRoute =
    shownPathname === `/echo/projects/${activeProject.id}` ||
    shownPathname === `/echo/projects/${activeProject.id}/board` ||
    shownPathname === `/echo/projects/${activeProject.id}/board/`;
  const isRulesRoute = shownPathname.startsWith(`/echo/projects/${activeProject.id}/rules`);

  const isProjectBoardActive = (board: Board, index: number): boolean => {
    if (shownPathname === `/echo/projects/${activeProject.id}/boards/${board.slug}`) {
      return true;
    }
    return (board.slug === "board" || index === 0) && isDefaultBoardRoute;
  };

  const openProjectBoard = (board: Board) => {
    closeAll();
    if (board.slug === "board") {
      void navigate({
        to: "/echo/projects/$projectId/board",
        params: { projectId: activeProject.id },
      });
    } else {
      void navigate({
        to: "/echo/projects/$projectId/boards/$slug",
        params: { projectId: activeProject.id, slug: board.slug },
      });
    }
  };

  const closeAll = () => {
    setOpen(false);
    setQuery("");
    if (isMobile) setOpenMobile(false);
  };

  const handleOpenGoalDialog = () => {
    setOpen(false);
    setQuery("");
    if (onOpenCreateGoal) {
      onOpenCreateGoal();
    } else {
      setLocalCreateGoalOpen(true);
    }
  };

  const handleOpenProjectDialog = () => {
    setOpen(false);
    setQuery("");
    if (onOpenCreateProject) {
      onOpenCreateProject();
    } else {
      setLocalCreateProjectOpen(true);
    }
  };

  const handleStartProjectThread = () => {
    closeAll();
    const workRepos = filterWorkT3Projects(state, t3Projects, t3Threads);
    const liveRepoKeys = new Set(workRepos.map((p) => `${p.environmentId}:${p.id}`));
    const primaryMember =
      members.find((m) => liveRepoKeys.has(`${m.environmentId}:${m.t3ProjectId}`)) ?? null;
    const validDefaultRef =
      defaultProjectRef &&
      liveRepoKeys.has(`${defaultProjectRef.environmentId}:${defaultProjectRef.projectId}`)
        ? defaultProjectRef
        : null;
    const firstAvailableRepo = workRepos[0] ?? null;
    const targetRef = primaryMember
      ? scopeProjectRef(primaryMember.environmentId, primaryMember.t3ProjectId)
      : (validDefaultRef ??
        (firstAvailableRepo
          ? scopeProjectRef(firstAvailableRepo.environmentId, firstAvailableRepo.id)
          : null));

    if (targetRef) {
      void handleNewThread(targetRef);
      return;
    }

    toastManager.add({
      title: "Add a repository first",
      description: "Link a folder in Settings → Projects to start a new thread.",
    });
    void router.navigate({ href: "/?draft=1" });
  };

  const jumpToProject = (projectId: EchoProjectId) => {
    closeAll();
    setActiveProjectId(projectId);
    void navigate({
      to: "/echo/projects/$projectId",
      params: { projectId },
    });
  };

  const renderProjectRow = ({ project, openActionCount }: ProjectSwitcherRow) => {
    const isCurrent = project.id === activeProject.id;
    return (
      <button
        key={project.id}
        type="button"
        onClick={() => jumpToProject(project.id)}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
          isCurrent && "bg-accent/70 font-medium",
        )}
      >
        <ProjectMonogram name={project.name} color={project.color} size="sm" />
        <span className="min-w-0 flex-1 truncate text-foreground">{project.name}</span>
        {openActionCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/16 px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning-foreground tabular-nums">
            <InboxIcon className="size-2.5" />
            {openActionCount}
          </span>
        ) : null}
        {isCurrent ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
      </button>
    );
  };

  const rowButtonClass = (active: boolean) =>
    cn(
      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
      active && "bg-accent/70 font-medium",
    );

  return (
    <>
      <div className="px-2 pb-1">
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery("");
          }}
        >
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={`${activeProject.name} pages and project switcher`}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none data-popup-open:bg-sidebar-row-selected"
              />
            }
          >
            <ProjectMonogram name={activeProject.name} color={activeProject.color} size="lg" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-tight font-semibold tracking-[-0.01em] text-sidebar-foreground">
                {activeProject.name}
              </span>
              <span className="mt-0.5 block truncate text-xs leading-tight text-sidebar-muted-foreground">
                {subtitle}
              </span>
            </span>
            <ChevronsUpDownIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
          </PopoverTrigger>

          <PopoverPopup
            width="sm"
            align="start"
            padding="none"
            sideOffset={4}
            className="w-(--anchor-width) min-w-60"
          >
            <div className="flex flex-col">
              {/* 1. Project pages (all boards + Settings and rules + Project settings) */}
              <div className="space-y-0.5 p-1.5">
                {projectBoards.length > 0 ? (
                  projectBoards.map((board, index) => (
                    <button
                      key={board.id}
                      type="button"
                      className={rowButtonClass(isProjectBoardActive(board, index))}
                      onClick={() => openProjectBoard(board)}
                    >
                      <LayoutDashboardIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{board.title}</span>
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    className={rowButtonClass(isDefaultBoardRoute)}
                    onClick={() => {
                      closeAll();
                      void navigate({
                        to: "/echo/projects/$projectId/board",
                        params: { projectId: activeProject.id },
                      });
                    }}
                  >
                    <LayoutDashboardIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">Board</span>
                  </button>
                )}

                <button
                  type="button"
                  className={rowButtonClass(isRulesRoute)}
                  onClick={() => {
                    closeAll();
                    void navigate({
                      to: "/echo/projects/$projectId/rules",
                      params: { projectId: activeProject.id },
                    });
                  }}
                >
                  <SlidersHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">Settings and rules</span>
                </button>

                <button
                  type="button"
                  className={rowButtonClass(false)}
                  onClick={() => {
                    setOpen(false);
                    setQuery("");
                    setEditProjectOpen(true);
                  }}
                >
                  <Settings2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">Project settings</span>
                </button>
              </div>

              <Separator />

              {/* 2. Project actions */}
              <div className="space-y-0.5 p-1.5">
                <button
                  type="button"
                  className={rowButtonClass(false)}
                  onClick={handleOpenGoalDialog}
                >
                  <TargetIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">New goal</span>
                </button>

                <button
                  type="button"
                  className={rowButtonClass(false)}
                  onClick={handleStartProjectThread}
                >
                  <SquarePenIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">New thread</span>
                </button>
              </div>

              <Separator />

              {/* 3. Searchable Project Jumper */}
              <div className="p-1.5">
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    autoFocus
                    size="compact"
                    placeholder="Switch project..."
                    aria-label="Switch project"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && rows.length > 0) {
                        e.preventDefault();
                        jumpToProject(rows[0]!.project.id);
                      }
                    }}
                    className="[&_input]:ps-7.5"
                  />
                </div>

                <div className="mt-1.5 max-h-56 space-y-2 overflow-y-auto">
                  {rows.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                      No project matches &ldquo;{query.trim()}&rdquo;.
                    </p>
                  ) : normalizedQuery ? (
                    <div className="space-y-0.5">{rows.map(renderProjectRow)}</div>
                  ) : (
                    <>
                      {waitingRows.length > 0 ? (
                        <div className="space-y-0.5">
                          <div className="px-2 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
                            Waiting on you
                          </div>
                          {waitingRows.map(renderProjectRow)}
                        </div>
                      ) : null}

                      {regularRows.length > 0 ? (
                        <div className="space-y-0.5">
                          <div className="px-2 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
                            Projects
                          </div>
                          {regularRows.map(renderProjectRow)}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>

              <Separator />

              {/* 4. Home & New project */}
              <div className="space-y-0.5 p-1.5">
                <button
                  type="button"
                  className={rowButtonClass(false)}
                  onClick={() => {
                    closeAll();
                    clearScope();
                    void navigate({ to: "/echo" });
                  }}
                >
                  <HomeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">Home (all projects)</span>
                  {elsewhereCount > 0 ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {elsewhereCount}
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  className={rowButtonClass(false)}
                  onClick={handleOpenProjectDialog}
                >
                  <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">New project</span>
                </button>
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      </div>

      <EditProjectDialog
        project={activeProject}
        open={editProjectOpen}
        onOpenChange={setEditProjectOpen}
      />

      {!onOpenCreateGoal ? (
        <CreateGoalDialog
          echoProjectId={activeProject.id}
          open={localCreateGoalOpen}
          onOpenChange={setLocalCreateGoalOpen}
        />
      ) : null}

      {!onOpenCreateProject ? (
        <CreateProjectDialog
          open={localCreateProjectOpen}
          onOpenChange={setLocalCreateProjectOpen}
        />
      ) : null}
    </>
  );
}
