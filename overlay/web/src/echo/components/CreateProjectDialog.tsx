import { ECHO_RPC_METHODS, type EchoProject } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, FolderGit2Icon, FolderPlusIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { useEcho } from "../EchoProvider";
import { buildScratchRootsByEnvironment } from "../hooks/useEchoNewThread";
import { filterWorkT3Projects } from "../sidebar/EchoSidebar.logic";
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
  openCommandPalette,
  toastManager,
  useT3Projects,
  useT3ServerConfigs,
  useT3ThreadShells,
} from "../t3";
import { ECHO_PROJECT_COLORS, ProjectMonogram } from "./EchoBrand";

/**
 * Dialog to create a new Echo project and optionally attach existing repositories.
 */
export function CreateProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (project: EchoProject) => void;
}) {
  const formId = useId();
  const colorLabelId = useId();
  const navigate = useNavigate();
  const { state, mutate } = useEcho();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const serverConfigs = useT3ServerConfigs();
  const setActiveProjectId = useSidebarScopeStore((s) => s.setActiveProjectId);

  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(ECHO_PROJECT_COLORS[0]);
  const [selectedRepoKeys, setSelectedRepoKeys] = useState<ReadonlyArray<string>>([]);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setName("");
    setColor(ECHO_PROJECT_COLORS[0]);
    setSelectedRepoKeys([]);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      resetForm();
    }
    onOpenChange(next);
  };

  const toggleRepo = (key: string) => {
    setSelectedRepoKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const scratchRootsByEnv = buildScratchRootsByEnvironment(serverConfigs);
  const availableRepos = filterWorkT3Projects(state, t3Projects, t3Threads, scratchRootsByEnv);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);

    let created: EchoProject;
    try {
      created = await mutate<EchoProject>(ECHO_RPC_METHODS.projectsCreate, {
        name: trimmed,
        color,
      });
    } catch (err) {
      toastManager.add({
        title: "Could not create project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
      setSubmitting(false);
      return;
    }

    // Project is persisted — guard against duplicate creation even if linking a repo fails.
    let failedRepos = 0;
    for (const repoKey of selectedRepoKeys) {
      const match = availableRepos.find((p) => `${p.environmentId}:${p.id}` === repoKey);
      if (!match) continue;
      try {
        await mutate(ECHO_RPC_METHODS.projectsAddMember, {
          echoProjectId: created.id,
          environmentId: match.environmentId,
          t3ProjectId: match.id,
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
        description: `${failedRepos} ${failedRepos === 1 ? "repository" : "repositories"} couldn't be linked. Link them in Project settings.`,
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
      setActiveProjectId(created.id);
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId: created.id },
      });
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleCreate();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            Group repositories, goals, rules, and an orchestrator into one workspace.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form id={formId} onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="echo-new-proj-name">Name</Label>
              <div className="flex items-center gap-2.5">
                <ProjectMonogram name={name || "New"} color={color} size="lg" />
                <Input
                  id="echo-new-proj-name"
                  autoFocus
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
                {ECHO_PROJECT_COLORS.map((swatch) => {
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
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => {
                    handleOpenChange(false);
                    openCommandPalette({ open: "add-project" });
                  }}
                >
                  <FolderPlusIcon className="size-3.5" />
                  <span>Add folder</span>
                </Button>
              </div>
              {availableRepos.length > 0 ? (
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted p-1.5">
                  {availableRepos.map((repo) => {
                    const key = `${repo.environmentId}:${repo.id}`;
                    const checked = selectedRepoKeys.includes(key);
                    return (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent/50"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => toggleRepo(key)}
                        />
                        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {repo.title}
                        </span>
                        <span className="max-w-36 truncate font-mono text-2xs text-muted-foreground">
                          {repo.workspaceRoot}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted px-3 py-2.5 text-xs">
                  <p className="text-muted-foreground">
                    No repositories added yet. Add a folder from this computer or any remote server.
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => {
                      handleOpenChange(false);
                      openCommandPalette({ open: "add-project" });
                    }}
                  >
                    <FolderPlusIcon className="size-3.5" />
                    <span>Add repo</span>
                  </Button>
                </div>
              )}
            </div>
          </form>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
          <Button type="submit" form={formId} disabled={!name.trim() || submitting}>
            {submitting ? "Creating…" : "Create project"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
