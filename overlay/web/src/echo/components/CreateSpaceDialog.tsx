import { SpaceIcon } from "./SpaceIcon";
import { ECHO_RPC_METHODS, type Space } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, FolderGit2Icon } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { useEcho } from "../EchoProvider";
import { projectKey } from "../sidebar/internalProjects";
import { buildScratchRootsByEnvironment } from "../sidebar/newThread";
import {
  isRegisteredMachine,
  spaceDraftRows,
  type PickerProject,
} from "../sidebar/projectAssignments";
import { filterWorkT3Projects } from "../sidebar/scope";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Label,
  cn,
  toastManager,
  useT3Projects,
  useT3ServerConfigs,
  useT3ThreadShells,
} from "../t3";
import { SPACE_COLORS } from "./EchoBrand";
import { SpaceFolderPicker, usePickingSpaceFolder } from "./SpaceFolderPicker";

/**
 * Dialog to create a new Space and optionally attach existing repositories.
 */
export function CreateSpaceDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (space: Space) => void;
}) {
  const formId = useId();
  const nameId = useId();
  const folderButton = useRef<HTMLButtonElement>(null);
  const colorLabelId = useId();
  const navigate = useNavigate();
  const { state, mutate } = useEcho();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const serverConfigs = useT3ServerConfigs();
  const setActiveSpaceId = useSidebarScopeStore((s) => s.setActiveSpaceId);

  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(SPACE_COLORS[0]);
  const [selectedRepos, setSelectedRepos] = useState<ReadonlyMap<string, PickerProject>>(new Map());
  const [latestFolder, setLatestFolder] = useState<string | null>(null);
  const picking = usePickingSpaceFolder(formId, open);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setName("");
    setColor(SPACE_COLORS[0]);
    setSelectedRepos(new Map());
    setLatestFolder(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (picking || submitting) return;
    if (!next) {
      resetForm();
    }
    onOpenChange(next);
  };

  const selectRepo = (repo: PickerProject, checked: boolean) => {
    const key = projectKey(repo.environmentId, repo.id);
    setSelectedRepos((prev) => {
      const next = new Map(prev);
      if (checked) next.set(key, repo);
      else next.delete(key);
      return next;
    });
  };

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const workProjects = (projects: readonly PickerProject[]) =>
    filterWorkT3Projects(state, projects, t3Threads, scratchRootsByEnv).filter((repo) =>
      isRegisteredMachine(state, repo.environmentId),
    );
  const rows = spaceDraftRows(workProjects(t3Projects), selectedRepos, latestFolder);
  const unavailable = rows.some((row) => !row.available);
  const showMachine = new Set(rows.map(({ project }) => project.environmentId)).size > 1;
  const addFolder = (repo: PickerProject) => {
    const existing = t3Projects.find(
      (p) => p.environmentId === repo.environmentId && p.id === repo.id,
    );
    const [project] = workProjects([existing ? { ...existing, archivedAt: null } : repo]);
    if (!project) {
      toastManager.add({
        type: "error",
        title: "Choose a project folder outside Echo’s internal workspaces.",
      });
      return;
    }
    setLatestFolder(projectKey(project.environmentId, project.id));
    selectRepo(project, true);
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting || picking || unavailable) return;
    setSubmitting(true);

    let created: Space;
    try {
      created = await mutate<Space>(ECHO_RPC_METHODS.spacesCreate, {
        name: trimmed,
        color,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not create space",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      setSubmitting(false);
      return;
    }

    // Space is persisted — guard against duplicate creation even if linking a repo fails.
    let failedRepos = 0;
    for (const { project, checked } of rows) {
      if (!checked) continue;
      try {
        await mutate(ECHO_RPC_METHODS.spacesLinkProject, {
          spaceId: created.id,
          environmentId: project.environmentId,
          projectId: project.id,
        });
      } catch {
        failedRepos += 1;
      }
    }

    resetForm();
    setSubmitting(false);
    onOpenChange(false);

    if (failedRepos > 0) {
      toastManager.add({
        title: `Created "${created.name}"`,
        description: `${failedRepos} ${failedRepos === 1 ? "repository" : "repositories"} couldn't be linked. Link them in Space settings.`,
        type: "warning",
      });
    } else {
      toastManager.add({
        title: `Created "${created.name}"`,
        type: "success",
      });
    }

    if (onCreated) {
      onCreated(created);
    } else {
      setActiveSpaceId(created.id);
      void navigate({
        to: "/echo/spaces/$spaceId",
        params: { spaceId: created.id },
      });
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleCreate();
  };

  return (
    <Dialog open={open && !picking} onOpenChange={handleOpenChange}>
      <DialogPopup
        data-echo-new-space=""
        className="max-w-md"
        initialFocus={name.trim() ? folderButton : true}
      >
        <DialogHeader>
          <DialogTitle>New Space</DialogTitle>
          <DialogDescription>
            Group repositories, goals, rules, and an orchestrator into one workspace.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form id={formId} onSubmit={handleSubmit} inert={submitting} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor={nameId}>Name</Label>
              <div className="flex items-center gap-2.5">
                <SpaceIcon space={{ name: name || "New", color, icon: null }} size={32} />
                <Input
                  id={nameId}
                  autoFocus={!name.trim()}
                  placeholder="e.g. Payments, Web App, Mobile"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label id={colorLabelId} render={<span />}>
                Color
              </Label>
              <div
                role="radiogroup"
                aria-labelledby={colorLabelId}
                className="flex flex-wrap items-center gap-2"
              >
                {SPACE_COLORS.map((swatch) => {
                  const selected = color === swatch;
                  return (
                    <button
                      key={swatch}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={`Color ${swatch}`}
                      onClick={() => setColor(swatch)}
                      className={cn(
                        "inline-flex size-6 cursor-pointer items-center justify-center rounded-full border-2 text-white transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none",
                        selected
                          ? "scale-110 border-foreground ring-2 ring-ring/40"
                          : "border-transparent opacity-80 hover:opacity-100",
                      )}
                      style={{ backgroundColor: swatch }}
                    >
                      {selected ? (
                        <CheckIcon className="size-3.5 stroke-[2.5]" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label render={<span />}>Link repositories (optional)</Label>
                <SpaceFolderPicker ref={folderButton} formId={formId} select={addFolder} />
              </div>
              {rows.length > 0 ? (
                <div
                  key={latestFolder}
                  className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted p-1.5"
                >
                  {rows.map(({ key, project: repo, checked, available }) => {
                    return (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/50"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(value) => selectRepo(repo, value)}
                        />
                        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {repo.title}
                          </span>
                          {showMachine && (
                            <span className="block truncate text-muted-foreground">
                              {state.environments.get(repo.environmentId)?.name}
                            </span>
                          )}
                        </span>
                        {!available ? (
                          <span className="text-muted-foreground">Unavailable</span>
                        ) : (
                          <span
                            title={repo.workspaceRoot}
                            className="max-w-[42%] truncate font-mono text-2xs text-muted-foreground"
                          >
                            {repo.workspaceRoot}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Add a folder now or link repositories later in Space settings.
                </p>
              )}
              {rows.some((row) => row.checked) && (
                <p className="text-xs text-muted-foreground">
                  Linked Projects allow read-only Orchestrator file access on authorized machines by
                  default. You can restrict or turn it off in Space settings → Projects → File
                  access.
                </p>
              )}
              {unavailable && (
                <p role="status" className="text-xs text-muted-foreground">
                  Wait for the selected repositories to sync or uncheck unavailable ones.
                </p>
              )}
            </div>
          </form>
        </DialogPanel>

        <DialogFooter>
          <DialogClose
            render={
              <Button type="button" variant="outline" disabled={submitting}>
                Cancel
              </Button>
            }
          />
          <Button type="submit" form={formId} disabled={!name.trim() || submitting || unavailable}>
            {submitting ? "Creating…" : "Create Space"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
