import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { ECHO_RPC_METHODS, type EchoProject } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  CheckIcon,
  FolderGit2Icon,
  LayoutDashboardIcon,
  PlusIcon,
  ServerIcon,
} from "lucide-react";
import { useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  ScrollArea,
  SidebarInset,
  cn,
  toastManager,
  useT3Projects,
} from "../t3";
import { CreateProjectDialog } from "./CreateProjectDialog";
import { ECHO_PROJECT_COLORS, EchoMark } from "./EchoBrand";
import { EchoPageHeader } from "./EchoPageHeader";

/**
 * First-run onboarding view shown at `/echo` when no Echo projects exist yet
 * (mockup `.firstrun`: 60px Echo mark, 3-step checklist, detected T3 Code repositories import).
 */
export function FirstRunView() {
  const { state, status, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Projects = useT3Projects();
  const environments = selectFleetEnvironments(state);
  const [createOpen, setCreateOpen] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);

  const serverReady = status === "connected" && environments.some((e) => e.status === "connected");

  const handleQuickImport = async (t3Project: (typeof t3Projects)[number], index: number) => {
    if (importingId) return;
    setImportingId(t3Project.id);
    try {
      const color = ECHO_PROJECT_COLORS[index % ECHO_PROJECT_COLORS.length]!;
      const created = await mutate<EchoProject>(ECHO_RPC_METHODS.projectsCreate, {
        name: t3Project.title,
        color,
      });
      await mutate(ECHO_RPC_METHODS.projectsAddMember, {
        echoProjectId: created.id,
        environmentId: t3Project.environmentId,
        t3ProjectId: t3Project.id,
        role: "repo",
      });
      toastManager.add({
        title: `Imported "${created.name}" into Echo`,
        type: "success",
      });
      void navigate({
        to: "/echo/projects/$projectId",
        params: { projectId: created.id },
      });
    } catch (err) {
      toastManager.add({
        title: "Import failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setImportingId(null);
    }
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader
        left={<span className="text-sm font-medium text-foreground">Welcome</span>}
        right={
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void navigate({ to: "/echo/board" })}
          >
            <LayoutDashboardIcon className="size-3.5" />
            <span>Open board</span>
          </Button>
        }
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[620px] px-6 pt-[6vh] pb-20 sm:px-8">
          <div className="mb-8 space-y-3">
            <EchoMark size={52} />
            <h1 className="text-[28px] leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground">
              Welcome to Echo
            </h1>
            <p className="max-w-[54ch] text-sm leading-relaxed text-pretty text-muted-foreground">
              Echo sits above your T3 Code servers. Its orchestrator watches your threads, checks
              your goals, and brings you only the Actions that need your call.
            </p>
          </div>

          {/* 3-step onboarding checklist (mockup .first-steps) */}
          <ol className="divide-y divide-border rounded-xl border border-border bg-card">
            <li className="flex items-start gap-3.5 px-4 py-3.5">
              <span
                className={cn(
                  "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-medium",
                  serverReady
                    ? "bg-success/16 text-success-foreground"
                    : "border border-border text-muted-foreground",
                )}
              >
                {serverReady ? <CheckIcon className="size-3 stroke-[2.5]" /> : "1"}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">
                  {serverReady ? "Master server connected" : "Connect your Master server"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {environments.length > 0
                    ? `${environments.filter((e) => e.status === "connected").length} of ${environments.length} environment${environments.length === 1 ? "" : "s"} online.`
                    : "Waiting for Echo Master sync..."}
                </p>
              </div>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void navigate({ to: "/echo/fleet" })}
              >
                <ServerIcon className="size-3.5" />
                <span>Fleet</span>
              </Button>
            </li>

            <li className="flex items-start gap-3.5 px-4 py-4">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2 border-foreground text-[11px] font-semibold text-foreground">
                2
              </span>
              <div className="min-w-0 flex-1 space-y-2.5">
                <div>
                  <p className="text-sm font-medium text-foreground">Create your first project</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Group one or more T3 Code repositories with shared goals, rules, and an
                    orchestrator.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <PlusIcon className="size-3.5" />
                    <span>New project</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void navigate({ to: "/echo/fleet" })}
                  >
                    <span>Add a worker machine</span>
                  </Button>
                </div>
              </div>
            </li>

            <li className="flex items-start gap-3.5 px-4 py-3.5 opacity-60">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-[11px] font-medium text-muted-foreground">
                3
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">Set a goal or start a thread</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Define checks for what done means, or launch work directly in T3 Code — Echo
                  surfaces approvals, reviews, and failures automatically.
                </p>
              </div>
            </li>
          </ol>

          {/* Detected existing T3 Code repositories (mockup .found) */}
          {t3Projects.length > 0 ? (
            <div className="mt-6 rounded-xl border border-dashed border-input bg-muted/20 p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    Found {t3Projects.length} T3 Code{" "}
                    {t3Projects.length === 1 ? "repository" : "repositories"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Start an Echo project directly from an existing workspace.
                  </p>
                </div>
              </div>
              <ul className="divide-y divide-border/70 rounded-lg border border-border bg-card">
                {t3Projects.slice(0, 6).map((repo, idx) => (
                  <li
                    key={`${repo.environmentId}:${repo.id}`}
                    className="flex items-center justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{repo.title}</p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {repo.workspaceRoot}
                        </p>
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={importingId !== null}
                      onClick={() => void handleQuickImport(repo, idx)}
                    >
                      <span>{importingId === repo.id ? "Adding..." : "Use in Echo"}</span>
                      <ArrowRightIcon className="size-3" />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </ScrollArea>

      <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
    </SidebarInset>
  );
}
