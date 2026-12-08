import { ECHO_RPC_METHODS, type EchoProject } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { FolderGit2Icon } from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
  cn,
  toastManager,
  useT3Projects,
} from "../t3";
import { ECHO_PROJECT_COLORS, ProjectMonogram } from "./EchoBrand";

/**
 * Dialog to create a new Echo project and optionally attach existing T3 Code repositories.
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
  const navigate = useNavigate();
  const { mutate } = useEcho();
  const t3Projects = useT3Projects();

  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(ECHO_PROJECT_COLORS[0]);
  const [selectedRepoKeys, setSelectedRepoKeys] = useState<ReadonlyArray<string>>([]);
  const [submitting, setSubmitting] = useState(false);

  const toggleRepo = (key: string) => {
    setSelectedRepoKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const created = await mutate<EchoProject>(ECHO_RPC_METHODS.projectsCreate, {
        name: trimmed,
        color,
      });

      for (const repoKey of selectedRepoKeys) {
        const match = t3Projects.find((p) => `${p.environmentId}:${p.id}` === repoKey);
        if (!match) continue;
        await mutate(ECHO_RPC_METHODS.projectsAddMember, {
          echoProjectId: created.id,
          environmentId: match.environmentId,
          t3ProjectId: match.id,
          role: "repo",
        });
      }

      setName("");
      setSelectedRepoKeys([]);
      onOpenChange(false);
      toastManager.add({
        title: `Created "${created.name}"`,
        type: "success",
      });
      if (onCreated) {
        onCreated(created);
      } else {
        void navigate({
          to: "/echo/projects/$projectId",
          params: { projectId: created.id },
        });
      }
    } catch (err) {
      toastManager.add({
        title: "Could not create project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            Group repositories, goals, rules, and an orchestrator into one workspace.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-4">
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="echo-new-proj-name">
              Name
            </label>
            <div className="flex items-center gap-2.5">
              <ProjectMonogram name={name || "New"} color={color} size="lg" />
              <Input
                id="echo-new-proj-name"
                autoFocus
                placeholder="e.g. Payments, Web App, Mobile"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreate();
                }}
              />
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-muted-foreground">Color</span>
            <div className="flex flex-wrap items-center gap-2">
              {ECHO_PROJECT_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={`Color ${swatch}`}
                  onClick={() => setColor(swatch)}
                  className={cn(
                    "size-6 cursor-pointer rounded-full border-2 transition-transform",
                    color === swatch
                      ? "scale-110 border-foreground ring-2 ring-ring/40"
                      : "border-transparent opacity-80 hover:opacity-100",
                  )}
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>

          {t3Projects.length > 0 ? (
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">
                Link T3 Code repositories (optional)
              </span>
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted/20 p-1.5">
                {t3Projects.map((repo) => {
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
                      <span className="max-w-36 truncate font-mono text-[11px] text-muted-foreground">
                        {repo.workspaceRoot}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <DialogClose render={<Button variant="outline">Cancel</Button>} />
          <Button disabled={!name.trim() || submitting} onClick={() => void handleCreate()}>
            {submitting ? "Creating..." : "Create project"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
