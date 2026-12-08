import { selectProjectMembers } from "@echo/client-runtime/state/projects";
import { ECHO_RPC_METHODS, type EchoProject } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, CheckIcon, FolderGit2Icon, FolderPlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useEcho } from "../EchoProvider";
import { filterWorkT3Projects } from "../sidebar/EchoSidebar.logic";
import { useSidebarScopeStore } from "../stores/sidebarScopeStore";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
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
  useT3ThreadShells,
} from "../t3";
import { ECHO_PROJECT_COLORS, ProjectMonogram } from "./EchoBrand";

/**
 * Dialog to rename, recolor, link/unlink repositories, or archive an Echo project.
 */
export function EditProjectDialog({
  project,
  open,
  onOpenChange,
}: {
  readonly project: EchoProject | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const colorLabelId = useId();
  const navigate = useNavigate();
  const { state, mutate } = useEcho();
  const t3Projects = useT3Projects();
  const t3Threads = useT3ThreadShells();
  const clearScope = useSidebarScopeStore((s) => s.clearScope);

  const currentMembers = project ? selectProjectMembers(state, project.id) : [];
  const currentMemberKeys = currentMembers.map((m) => `${m.environmentId}:${m.t3ProjectId}`);

  const [name, setName] = useState(() => project?.name ?? "");
  const [color, setColor] = useState<string>(() => project?.color || ECHO_PROJECT_COLORS[0]);
  const [selectedRepoKeys, setSelectedRepoKeys] = useState<ReadonlyArray<string>>(
    () => currentMemberKeys,
  );
  const [saving, setSaving] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  // Initialize form drafts ONLY when the dialog transitions from closed -> open
  // so live Echo sync updates never clobber in-progress edits.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened || !project) return;
    setName(project.name);
    setColor(project.color || ECHO_PROJECT_COLORS[0]);
    setSelectedRepoKeys(currentMemberKeys);
  }, [open, project, currentMemberKeys]);

  if (!project) {
    return null;
  }

  const toggleRepo = (key: string) => {
    setSelectedRepoKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const trimmedName = name.trim();
  const initialColor = project.color || ECHO_PROJECT_COLORS[0];
  const existingSet = new Set(currentMemberKeys);
  const nextSet = new Set(selectedRepoKeys);
  const membersChanged =
    existingSet.size !== nextSet.size || [...nextSet].some((k) => !existingSet.has(k));
  const isDirty = trimmedName !== project.name || color !== initialColor || membersChanged;

  const availableRepos = filterWorkT3Projects(state, t3Projects, t3Threads);

  const handleSave = async () => {
    if (!trimmedName || !isDirty || saving) return;
    setSaving(true);
    try {
      if (trimmedName !== project.name || color !== initialColor) {
        await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
          echoProjectId: project.id,
          name: trimmedName,
          color,
        });
      }

      for (const key of nextSet) {
        if (existingSet.has(key)) continue;
        const match = availableRepos.find((p) => `${p.environmentId}:${p.id}` === key);
        if (!match) continue;
        await mutate(ECHO_RPC_METHODS.projectsAddMember, {
          echoProjectId: project.id,
          environmentId: match.environmentId,
          t3ProjectId: match.id,
        });
      }

      for (const member of currentMembers) {
        const key = `${member.environmentId}:${member.t3ProjectId}`;
        if (nextSet.has(key)) continue;
        await mutate(ECHO_RPC_METHODS.projectsRemoveMember, {
          echoProjectId: project.id,
          environmentId: member.environmentId,
          t3ProjectId: member.t3ProjectId,
        });
      }

      onOpenChange(false);
      toastManager.add({ title: `Saved "${trimmedName}"`, type: "success" });
    } catch (err) {
      toastManager.add({
        title: "Could not save project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };

  const handleConfirmArchive = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await mutate<EchoProject>(ECHO_RPC_METHODS.projectsUpdate, {
        echoProjectId: project.id,
        status: "archived",
      });
      setArchiveConfirmOpen(false);
      onOpenChange(false);
      clearScope();
      toastManager.add({ title: `Archived "${project.name}"` });
      void navigate({ to: "/echo" });
    } catch (err) {
      toastManager.add({
        title: "Could not archive project",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Project settings</DialogTitle>
            <DialogDescription>
              Update name, color, linked repositories, or archive this workspace.
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <form id={formId} onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="echo-edit-proj-name">Name</Label>
                <div className="flex items-center gap-2.5">
                  <ProjectMonogram name={name || project.name} color={color} size="lg" />
                  <Input
                    id="echo-edit-proj-name"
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
                <Label render={<span />}>Linked repositories</Label>
                {availableRepos.length > 0 ? (
                  <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted p-1.5">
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
                    <p className="text-muted-foreground">No repositories configured yet.</p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => {
                        onOpenChange(false);
                        void navigate({ to: "/settings/projects" });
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

          <DialogFooter className="justify-between sm:justify-between">
            <Button
              type="button"
              variant="destructive-outline"
              disabled={saving}
              onClick={() => setArchiveConfirmOpen(true)}
            >
              <ArchiveIcon className="size-3.5" />
              <span>Archive</span>
            </Button>

            <div className="flex items-center gap-2">
              <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
              <Button type="submit" form={formId} disabled={!trimmedName || !isDirty || saving}>
                {saving ? "Saving..." : "Save changes"}
              </Button>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive &ldquo;{project.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes &ldquo;{project.name}&rdquo; from your active workspaces and stops its
              orchestrator, goals, and rules from running. Archived projects cannot be restored from
              the app yet. Your repositories, git branches, and existing threads are not deleted and
              stay untouched on disk.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button type="button" variant="outline" disabled={saving}>Cancel</Button>}
            />
            <Button
              type="button"
              variant="destructive"
              disabled={saving}
              onClick={() => void handleConfirmArchive()}
            >
              {saving ? "Archiving..." : "Archive project"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
