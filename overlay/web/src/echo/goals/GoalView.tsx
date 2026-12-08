import {
  deriveCheckActivity,
  selectCheckLinks,
  selectGoalChecks,
  selectGoalProgress,
} from "@echo/client-runtime/state/goals";
import { selectProjectMembers } from "@echo/client-runtime/state/projects";
import {
  ECHO_RPC_METHODS,
  type Action,
  type CheckDecider,
  type EchoProjectId,
  type EnvironmentId,
  type GoalCheck,
  type GoalCheckId,
  type GoalCloseMode,
  type GoalId,
  type ProjectId,
  type ThreadId,
  type ThreadLinkRole,
  type VerifierKind,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  FlagIcon,
  Link2Icon,
  LockIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  Trash2Icon,
  UserCheckIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import {
  GoalMeter,
  ProjectMonogram,
  formatShortDate,
  isPastDue,
  relativeTime,
} from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useEcho } from "../EchoProvider";
import {
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SidebarInset,
  Spinner,
  Switch,
  Toggle,
  ToggleGroup,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import {
  LOOP_SCHEDULE_PRESETS,
  activityBadgeVariant,
  activityLabel,
  buildThreadStatusMap,
  buildVerifierConfigDraft,
  dateInputValueToIso,
  formatActivityBreakdown,
  formatLoopScheduleLabel,
  formatVerifierSummary,
  isoToDateInputValue,
  latestVerifiedTimestamp,
} from "./GoalView.logic";

const VERIFIER_KIND_LABELS: Record<VerifierKind, string> = {
  none: "None (manual)",
  pr_merged: "PR merged",
  ci_green: "CI green",
  file_exists: "File exists",
  command: "Command",
};

function actionKindLabel(kind: Action["kind"]): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "input":
      return "Input";
    case "review":
      return "Review";
    case "failed":
      return "Failed";
  }
}

interface TargetRepoOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly isMember: boolean;
}

function LinkThreadPopover({
  checkId,
  existingThreadKeys,
  threads,
  projectMemberKeys,
  envNames,
  busy,
  onLink,
}: {
  readonly checkId: GoalCheckId;
  readonly existingThreadKeys: ReadonlySet<string>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly branch: string | null;
  }>;
  readonly projectMemberKeys: ReadonlySet<string>;
  readonly envNames: ReadonlyMap<string, string>;
  readonly busy: boolean;
  readonly onLink: (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<ThreadLinkRole>("works_for");

  const query = search.trim().toLowerCase();
  const candidates = threads
    .filter((t) => {
      if (existingThreadKeys.has(`${t.environmentId}:${t.id}`)) return false;
      if (!query) return true;
      const title = t.title.toLowerCase();
      const branch = (t.branch ?? "").toLowerCase();
      return title.includes(query) || branch.includes(query);
    })
    .sort((a, b) => {
      const aIn = projectMemberKeys.has(`${a.environmentId}:${a.projectId}`) ? 0 : 1;
      const bIn = projectMemberKeys.has(`${b.environmentId}:${b.projectId}`) ? 0 : 1;
      return aIn - bIn;
    });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={busy}
            className="h-6 px-2 text-xs text-muted-foreground"
          />
        }
      >
        <Link2Icon className="size-3" />
        <span>+ Link thread</span>
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle className="text-xs">Link a thread</PopoverTitle>
          <ToggleGroup
            variant="segmented"
            value={[role]}
            onValueChange={(vals) => {
              const next = vals[0] as ThreadLinkRole | undefined;
              if (next) setRole(next);
            }}
          >
            <Toggle value="works_for" className="h-5 px-2 text-[11px]">
              Works for
            </Toggle>
            <Toggle value="proof" className="h-5 px-2 text-[11px]">
              Proof
            </Toggle>
          </ToggleGroup>
        </div>

        <Input
          size="compact"
          placeholder="Filter threads..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {candidates.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {threads.length === 0
                ? "No T3 Code work threads available yet."
                : "No matching unlinked threads."}
            </p>
          ) : (
            candidates.slice(0, 24).map((thread) => {
              const inProject = projectMemberKeys.has(`${thread.environmentId}:${thread.projectId}`);
              const envName = envNames.get(thread.environmentId);
              return (
                <button
                  key={`${thread.environmentId}:${thread.id}`}
                  type="button"
                  disabled={busy}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    void onLink({
                      checkId,
                      environmentId: thread.environmentId,
                      threadId: thread.id,
                      role,
                    });
                  }}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">
                      {thread.title.trim() || "Untitled thread"}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                    {!inProject ? <span>Other repo</span> : null}
                    {envName && envNames.size > 1 ? <span>· {envName}</span> : null}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function GoalView({
  echoProjectId,
  goalId,
}: {
  readonly echoProjectId: EchoProjectId;
  readonly goalId: GoalId;
}) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  const [busy, setBusy] = useState(false);

  // Title inline rename state (scoped to current goalId)
  const [editingGoalId, setEditingGoalId] = useState<GoalId | null>(null);
  const [titleDraft, setTitleDraft] = useState("");

  // Due date popover state
  const [dueOpen, setDueOpen] = useState(false);
  const [dueDraft, setDueDraft] = useState("");

  // Continuous loop custom cron draft (null = follow server value)
  const [cronDraft, setCronDraft] = useState<{ readonly goalId: GoalId; readonly value: string } | null>(
    null,
  );

  // Structured Add Check form state
  const [newCheckText, setNewCheckText] = useState("");
  const [showAddConfig, setShowAddConfig] = useState(false);
  const [newDecider, setNewDecider] = useState<CheckDecider>("human");
  const [newVerifierKind, setNewVerifierKind] = useState<VerifierKind>("none");
  const [newTargetKey, setNewTargetKey] = useState<string | null>(null);
  const [newPrNumber, setNewPrNumber] = useState("");
  const [newBranch, setNewBranch] = useState("");
  const [newRepository, setNewRepository] = useState("");
  const [newRelativePath, setNewRelativePath] = useState("");
  const [newCommand, setNewCommand] = useState("");
  const [newTimeoutMs, setNewTimeoutMs] = useState(30_000);
  const [newExpectedProof, setNewExpectedProof] = useState("");

  const project = state.projects.get(echoProjectId) ?? null;
  const goal = state.goals.get(goalId) ?? null;

  if (!goal) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <EchoPageHeader
          left={
            <WorkspaceBreadcrumb ariaLabel="Goal path">
              {project ? (
                <>
                  <WorkspaceBreadcrumbItem>
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      onClick={() =>
                        void navigate({
                          to: "/echo/projects/$projectId",
                          params: { projectId: echoProjectId },
                        })
                      }
                    >
                      <ProjectMonogram name={project.name} color={project.color} size="sm" />
                      <WorkspaceBreadcrumbText>{project.name}</WorkspaceBreadcrumbText>
                    </button>
                  </WorkspaceBreadcrumbItem>
                  <WorkspaceBreadcrumbSeparator />
                </>
              ) : null}
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>Goal</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          }
        />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Goal not found</EmptyTitle>
            <EmptyDescription>
              This goal may have been removed or belongs to another project.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              project
                ? void navigate({
                    to: "/echo/projects/$projectId",
                    params: { projectId: echoProjectId },
                  })
                : void navigate({ to: "/echo" })
            }
          >
            Back to {project ? project.name : "Echo"}
          </Button>
        </Empty>
      </SidebarInset>
    );
  }

  const allChecks = selectGoalChecks(state, goal.id, true);
  const activeChecks = allChecks.filter((c) => c.status === "active");
  const proposedChecks = allChecks.filter((c) => c.status === "proposed");
  const progress = selectGoalProgress(state, goal.id);

  // Build lookup tables for thread shells, orchestrator threads, and environments
  const orchestratorThreadIds = new Set<ThreadId>();
  for (const p of state.projects.values()) {
    if (p.orchestratorThreadId) orchestratorThreadIds.add(p.orchestratorThreadId);
  }

  const threadShellMap = new Map<string, (typeof t3Threads)[number]>();
  const linkableThreads: Array<(typeof t3Threads)[number]> = [];
  for (const shell of t3Threads) {
    threadShellMap.set(`${shell.environmentId}:${shell.id}`, shell);
    if (!orchestratorThreadIds.has(shell.id) && !shell.deletedAt && !shell.archivedAt) {
      linkableThreads.push(shell);
    }
  }

  const envNames = new Map<string, string>();
  for (const env of state.environments.values()) {
    if (env.status !== "removed") envNames.set(env.environmentId, env.name);
  }

  const threadStatusMap = buildThreadStatusMap(t3Threads);
  const activeCheckActivities = activeChecks.map((check) =>
    deriveCheckActivity(state, check, threadStatusMap),
  );
  const activityBreakdown = formatActivityBreakdown(activeCheckActivities);

  const activeCheckIdSet = new Set(activeChecks.map((c) => c.id));
  const waitingActions = [...state.actions.values()]
    .filter((a) => a.status === "open" && a.checkId !== null && activeCheckIdSet.has(a.checkId))
    .sort((a, b) => a.rank - b.rank || a.createdAt.localeCompare(b.createdAt));

  const latestVerifiedAt = latestVerifiedTimestamp(activeChecks);
  const verifiableChecks = activeChecks.filter((c) => c.verifierKind !== "none");

  // Resolve target repository options for structured verifier creation
  const projectMembers = selectProjectMembers(state, echoProjectId);
  const projectMemberKeys = new Set(
    projectMembers.map((m) => `${m.environmentId}:${m.t3ProjectId}`),
  );
  const t3ProjectLookup = new Map<string, (typeof t3Projects)[number]>();
  for (const tp of t3Projects) {
    t3ProjectLookup.set(`${tp.environmentId}:${tp.id}`, tp);
  }

  const targetOptions: Array<TargetRepoOption> = [];
  const seenTargets = new Set<string>();
  for (const member of projectMembers) {
    const key = `${member.environmentId}:${member.t3ProjectId}`;
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    const tp = t3ProjectLookup.get(key);
    const envLabel = envNames.get(member.environmentId);
    const baseLabel = tp?.title ?? member.t3ProjectId;
    targetOptions.push({
      key,
      environmentId: member.environmentId,
      projectId: member.t3ProjectId,
      label: envLabel && envNames.size > 1 ? `${baseLabel} · ${envLabel}` : baseLabel,
      isMember: true,
    });
  }
  // Graceful fallback if 0 members mapped yet: surface available T3 projects
  if (targetOptions.length === 0) {
    for (const tp of t3Projects) {
      const key = `${tp.environmentId}:${tp.id}`;
      if (seenTargets.has(key)) continue;
      seenTargets.add(key);
      const envLabel = envNames.get(tp.environmentId);
      targetOptions.push({
        key,
        environmentId: tp.environmentId,
        projectId: tp.id,
        label: envLabel && envNames.size > 1 ? `${tp.title} · ${envLabel}` : tp.title,
        isMember: false,
      });
    }
  }

  const effectiveTarget =
    (newTargetKey ? targetOptions.find((o) => o.key === newTargetKey) : null) ??
    targetOptions[0] ??
    null;

  const verifierDraftResult = buildVerifierConfigDraft({
    kind: newVerifierKind,
    environmentId: effectiveTarget?.environmentId ?? null,
    projectId: effectiveTarget?.projectId ?? null,
    pullRequestNumber: newPrNumber,
    branch: newBranch,
    repository: newRepository,
    relativePath: newRelativePath,
    command: newCommand,
    timeoutMs: newTimeoutMs,
  });

  const canSubmitCheck = Boolean(newCheckText.trim()) && verifierDraftResult.ok;

  const runMutation = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toastManager.add({ title: label });
    } catch (err) {
      toastManager.add({
        title: "Action failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const editingTitle = editingGoalId === goal.id;

  const handleSaveTitle = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === goal.title) {
      setEditingGoalId(null);
      return;
    }
    await runMutation("Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        title: trimmed,
      }),
    );
    setEditingGoalId(null);
  };

  const handleSaveDueDate = async (nextIso: string | null) => {
    await runMutation(nextIso ? "Due date updated" : "Due date cleared", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        dueAt: nextIso,
      }),
    );
    setDueOpen(false);
  };

  const handleVerifyAll = async () => {
    if (verifiableChecks.length === 0) return;
    setBusy(true);
    try {
      for (const check of verifiableChecks) {
        await mutate(ECHO_RPC_METHODS.checksVerifyNow, { checkId: check.id });
      }
      toastManager.add({
        title: `Verified ${verifiableChecks.length} check${verifiableChecks.length === 1 ? "" : "s"}`,
      });
    } catch (err) {
      toastManager.add({
        title: "Verification failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddCheck = async () => {
    const trimmed = newCheckText.trim();
    if (!trimmed) return;
    if (!verifierDraftResult.ok) {
      toastManager.add({
        title: "Incomplete verifier",
        description: verifierDraftResult.error,
        type: "error",
      });
      return;
    }
    const effectiveDecider: CheckDecider =
      verifierDraftResult.config.kind === "none" ? "human" : newDecider;
    const expectedProof = newExpectedProof.trim();

    await runMutation("Check added", () =>
      mutate(ECHO_RPC_METHODS.checksCreate, {
        goalId: goal.id,
        text: trimmed,
        decider: effectiveDecider,
        verifierConfig: verifierDraftResult.config,
        ...(expectedProof ? { expectedProof } : {}),
      }),
    );

    setNewCheckText("");
    setNewPrNumber("");
    setNewBranch("");
    setNewRepository("");
    setNewRelativePath("");
    setNewCommand("");
    setNewExpectedProof("");
    setNewDecider("human");
    setNewVerifierKind("none");
    setShowAddConfig(false);
  };

  const handleLinkThread = async (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => {
    await runMutation("Thread linked", () => mutate(ECHO_RPC_METHODS.linksCreate, input));
  };

  const pastDue = goal.status !== "achieved" && isPastDue(goal.dueAt);
  const effectiveCronInput =
    cronDraft?.goalId === goal.id ? cronDraft.value : (goal.loopSchedule ?? "");

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader
        left={
          <WorkspaceBreadcrumb ariaLabel="Goal path">
            <WorkspaceBreadcrumbItem>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() =>
                  void navigate({
                    to: "/echo/projects/$projectId",
                    params: { projectId: echoProjectId },
                  })
                }
              >
                {project ? (
                  <ProjectMonogram name={project.name} color={project.color} size="sm" />
                ) : null}
                <WorkspaceBreadcrumbText>{project?.name ?? "Project"}</WorkspaceBreadcrumbText>
              </button>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>{goal.title}</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        }
        right={
          <div className="flex items-center gap-1.5">
            {goal.status === "achieved" ? (
              <Badge variant="success" size="sm">
                Achieved
              </Badge>
            ) : goal.closeMode === "standing" ? (
              <Badge variant="secondary" size="sm">
                Standing
              </Badge>
            ) : (
              <Badge variant="secondary" size="sm" className="tabular-nums">
                {progress.met}/{progress.total} met
              </Badge>
            )}

            {goal.status === "achieved" ? (
              <Button
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() =>
                  void runMutation("Goal reopened", () =>
                    mutate(ECHO_RPC_METHODS.goalsReopen, { goalId: goal.id }),
                  )
                }
              >
                Reopen
              </Button>
            ) : goal.closeMode !== "standing" ? (
              <Button
                variant={progress.total > 0 && progress.met === progress.total ? "default" : "outline"}
                size="xs"
                disabled={busy}
                onClick={() =>
                  void runMutation("Goal marked as achieved", () =>
                    mutate(ECHO_RPC_METHODS.goalsAchieve, { goalId: goal.id }),
                  )
                }
              >
                Mark as achieved
              </Button>
            ) : null}
          </div>
        }
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[840px] space-y-7 px-6 pt-8 pb-20 sm:px-10">
          {/* Header block: facts strip, editable H1 title, progress meter */}
          <header className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              {/* Editable Due Date Popover */}
              <Popover
                open={dueOpen}
                onOpenChange={(next) => {
                  if (next) setDueDraft(isoToDateInputValue(goal.dueAt));
                  setDueOpen(next);
                }}
              >
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      disabled={busy}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 -ml-1.5 transition-colors hover:bg-accent",
                        pastDue
                          ? "font-medium text-destructive-foreground"
                          : goal.dueAt
                            ? "font-medium text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                      )}
                    />
                  }
                >
                  <FlagIcon
                    className={cn(
                      "size-3.5",
                      pastDue
                        ? "text-destructive"
                        : goal.dueAt
                          ? "text-warning"
                          : "text-muted-foreground/70",
                    )}
                  />
                  {goal.dueAt ? (
                    <span className="tabular-nums">
                      {pastDue ? "Overdue · " : "Due "}
                      {formatShortDate(goal.dueAt)}
                    </span>
                  ) : (
                    <span>+ Set due date</span>
                  )}
                </PopoverTrigger>
                <PopoverPopup align="start" width="sm" padding="compact" className="space-y-3">
                  <PopoverTitle className="text-xs">Due date</PopoverTitle>
                  <Input
                    size="compact"
                    type="date"
                    value={dueDraft}
                    onChange={(e) => setDueDraft(e.target.value)}
                  />
                  <div className="flex items-center justify-between gap-2">
                    {goal.dueAt ? (
                      <Button
                        variant="ghost-muted"
                        size="xs"
                        disabled={busy}
                        onClick={() => void handleSaveDueDate(null)}
                      >
                        Clear
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button
                      size="xs"
                      disabled={busy || !dueDraft}
                      onClick={() => void handleSaveDueDate(dateInputValueToIso(dueDraft))}
                    >
                      Save
                    </Button>
                  </div>
                </PopoverPopup>
              </Popover>

              <span aria-hidden="true" className="text-border">
                ·
              </span>

              {/* Loop status chip */}
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  goal.loopEnabled ? "text-info-foreground" : "text-muted-foreground",
                )}
              >
                <RefreshCwIcon
                  className={cn("size-3.5", goal.loopEnabled ? "text-info" : "text-muted-foreground/70")}
                />
                <span>
                  {goal.loopEnabled
                    ? goal.loopSchedule
                      ? `Loop on · ${formatLoopScheduleLabel(goal.loopSchedule)}`
                      : "Loop on"
                    : "Loop off"}
                </span>
              </span>

              {project ? (
                <>
                  <span aria-hidden="true" className="text-border">
                    ·
                  </span>
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() =>
                      void navigate({
                        to: "/echo/projects/$projectId",
                        params: { projectId: echoProjectId },
                      })
                    }
                  >
                    <ProjectMonogram name={project.name} color={project.color} size="xs" />
                    <span>{project.name}</span>
                  </button>
                </>
              ) : null}
            </div>

            {/* Goal Title with subtle inline rename */}
            {editingTitle ? (
              <div className="flex items-center gap-2">
                <Input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveTitle();
                    if (e.key === "Escape") setEditingGoalId(null);
                  }}
                  className="text-lg font-semibold"
                />
                <Button
                  size="sm"
                  disabled={busy || !titleDraft.trim()}
                  onClick={() => void handleSaveTitle()}
                >
                  Save
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Cancel rename"
                  onClick={() => setEditingGoalId(null)}
                >
                  <XIcon className="size-4" />
                </Button>
              </div>
            ) : (
              <div className="group flex items-start gap-2">
                <h1 className="text-2xl leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground sm:text-[30px]">
                  {goal.title}
                </h1>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label="Rename goal"
                  className="mt-1 opacity-50 transition-opacity hover:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => {
                    setTitleDraft(goal.title);
                    setEditingGoalId(goal.id);
                  }}
                >
                  <PencilIcon className="size-3.5" />
                </Button>
              </div>
            )}

            {/* Progress Meter Row */}
            {goal.closeMode === "standing" ? (
              <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                <RefreshCwIcon className="size-3.5 text-muted-foreground" />
                <span>Standing goal — kept true continuously</span>
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <GoalMeter
                  met={progress.met}
                  total={progress.total}
                  widthClass="w-56 sm:w-64"
                  heightClass="h-1.5"
                />
                <span className="text-sm font-semibold text-foreground tabular-nums">
                  {progress.met} of {progress.total}
                </span>
                <span
                  className={cn(
                    "text-xs",
                    activityBreakdown.allMet
                      ? "font-medium text-success-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {activityBreakdown.label}
                </span>
              </div>
            )}
          </header>

          {/* Waiting Actions Callout */}
          {waitingActions.length > 0 ? (
            <section aria-label="Waiting actions" className="space-y-2">
              <h2 className="text-xs font-medium text-muted-foreground">Waiting on you</h2>
              <div className="divide-y divide-warning/20 overflow-hidden rounded-xl border border-warning/32 bg-warning-surface/70">
                {waitingActions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-warning/10"
                    onClick={() =>
                      void navigate({
                        to: "/echo/actions/$actionId",
                        params: { actionId: action.id },
                      })
                    }
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AlertCircleIcon className="size-4 shrink-0 text-warning" />
                      <Badge
                        variant={action.kind === "failed" ? "error" : "warning"}
                        size="sm"
                      >
                        {actionKindLabel(action.kind)}
                      </Badge>
                      <span className="truncate text-sm font-medium text-foreground">
                        {action.ask}
                      </span>
                    </div>
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {/* Proposed Checks Banner */}
          {proposedChecks.length > 0 ? (
            <section aria-label="Proposed checks" className="space-y-2">
              <div className="flex items-center gap-1.5">
                <SparklesIcon className="size-3.5 text-info" />
                <h2 className="text-xs font-medium text-muted-foreground">
                  Proposed checks ({proposedChecks.length})
                </h2>
              </div>
              <div className="divide-y divide-info/20 overflow-hidden rounded-xl border border-info/32 bg-info/[0.05]">
                {proposedChecks.map((check) => {
                  const summary = formatVerifierSummary(check.verifierConfig);
                  return (
                    <div
                      key={check.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-sm font-medium text-foreground">{check.text}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <Badge variant="outline" size="sm">
                            {check.decider === "human" ? "Only I can say" : "Echo decides"}
                          </Badge>
                          {summary ? (
                            <Badge variant="secondary" size="sm" className="font-mono text-[10px]">
                              {summary}
                            </Badge>
                          ) : null}
                          {check.expectedProof ? (
                            <span className="truncate">Expected proof: {check.expectedProof}</span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={busy}
                          onClick={() =>
                            void runMutation("Proposed check accepted", () =>
                              mutate(ECHO_RPC_METHODS.checksAcceptProposal, { checkId: check.id }),
                            )
                          }
                        >
                          <CheckIcon className="size-3.5" />
                          <span>Accept</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() =>
                            void runMutation("Proposal dismissed", () =>
                              mutate(ECHO_RPC_METHODS.checksDismissProposal, { checkId: check.id }),
                            )
                          }
                        >
                          Dismiss
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Checks Section ("Done when") */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h2 className="text-xs font-medium text-muted-foreground">Done when</h2>
                {latestVerifiedAt ? (
                  <span className="text-xs text-muted-foreground/80 tabular-nums">
                    Last verified {relativeTime(latestVerifiedAt)}
                  </span>
                ) : null}
              </div>
              {verifiableChecks.length > 0 ? (
                <Button
                  variant="ghost-muted"
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleVerifyAll()}
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span>Verify all</span>
                </Button>
              ) : null}
            </div>

            <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              {activeChecks.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  No checks yet. Add the first condition that must be true below.
                </div>
              ) : (
                activeChecks.map((check: GoalCheck) => {
                  const activity = deriveCheckActivity(state, check, threadStatusMap);
                  const links = selectCheckLinks(state, check.id);
                  const linkedLinks = links.filter((l) => l.status === "linked");
                  const suggestedLinks = links.filter((l) => l.status === "suggested");
                  const existingKeys = new Set(
                    links.map((l) => `${l.environmentId}:${l.threadId}`),
                  );
                  const verifierSummary = formatVerifierSummary(check.verifierConfig);
                  const needsCmdApproval =
                    check.verifierConfig.kind === "command" && !check.verifierApprovalDigest;
                  const canSwitchToEcho = check.verifierKind !== "none";

                  return (
                    <div key={check.id} className="space-y-2.5 p-4">
                      {/* Check top row */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                            {activity === "met" ? (
                              <CheckCircle2Icon className="size-4 text-success" />
                            ) : activity === "working" ? (
                              <Spinner size="md" className="text-info" />
                            ) : activity === "waiting_you" || activity === "finished_unproven" ? (
                              <span
                                aria-hidden="true"
                                className="inline-flex size-4 items-center justify-center rounded-full border-2 border-warning bg-warning/15"
                              >
                                <span className="size-1.5 rounded-full bg-warning" />
                              </span>
                            ) : activity === "stopped" ? (
                              <XCircleIcon className="size-4 text-destructive" />
                            ) : (
                              <CircleIcon className="size-4 text-muted-foreground/60" />
                            )}
                          </span>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <p
                              className={cn(
                                "text-sm leading-snug font-medium",
                                check.met
                                  ? "text-muted-foreground line-through decoration-muted-foreground/50"
                                  : "text-foreground",
                              )}
                            >
                              {check.text}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={activityBadgeVariant(activity)} size="sm">
                                {activityLabel(activity)}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {check.decider === "human" ? "Only I can say" : "Echo decides"}
                              </Badge>
                              {verifierSummary ? (
                                <Badge
                                  variant="secondary"
                                  size="sm"
                                  className="max-w-64 truncate font-mono text-[10px]"
                                  title={verifierSummary}
                                >
                                  {verifierSummary}
                                </Badge>
                              ) : null}
                              {check.heldOpen ? (
                                <Badge variant="warning" size="sm">
                                  <LockIcon className="size-3" />
                                  <span>Held open</span>
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        {/* Inline check controls */}
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          {needsCmdApproval ? (
                            <Button
                              variant="warning-outline"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void runMutation("Command verifier approved", () =>
                                  mutate(ECHO_RPC_METHODS.checksApproveCommand, {
                                    checkId: check.id,
                                  }),
                                )
                              }
                            >
                              <ShieldAlertIcon className="size-3.5" />
                              <span>Approve command</span>
                            </Button>
                          ) : null}

                          {check.verifierKind !== "none" ? (
                            <Button
                              variant="ghost-muted"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void runMutation("Verification finished", () =>
                                  mutate(ECHO_RPC_METHODS.checksVerifyNow, { checkId: check.id }),
                                )
                              }
                            >
                              <RefreshCwIcon className="size-3.5" />
                              <span>Verify</span>
                            </Button>
                          ) : null}

                          {check.heldOpen ? (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void runMutation("Hold cleared", () =>
                                  mutate(ECHO_RPC_METHODS.checksClearHold, { checkId: check.id }),
                                )
                              }
                            >
                              Clear hold
                            </Button>
                          ) : null}

                          {check.met ? (
                            <Button
                              variant="ghost-muted"
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void runMutation("Marked unmet & held open", () =>
                                  mutate(ECHO_RPC_METHODS.checksMarkUnmet, { checkId: check.id }),
                                )
                              }
                            >
                              Not met after all
                            </Button>
                          ) : (
                            <Button
                              variant={
                                activity === "waiting_you" || check.decider === "human"
                                  ? "default"
                                  : "outline"
                              }
                              size="xs"
                              disabled={busy}
                              onClick={() =>
                                void runMutation("Check marked met", () =>
                                  mutate(ECHO_RPC_METHODS.checksMarkMet, { checkId: check.id }),
                                )
                              }
                            >
                              Mark met
                            </Button>
                          )}

                          <Menu>
                            <MenuTrigger
                              render={
                                <Button
                                  variant="ghost-muted"
                                  size="icon-xs"
                                  aria-label={`Options for "${check.text}"`}
                                  disabled={busy}
                                />
                              }
                            >
                              <MoreHorizontalIcon className="size-3.5" />
                            </MenuTrigger>
                            <MenuPopup align="end" sideOffset={4} className="w-56">
                              {check.decider === "human" ? (
                                <MenuItem
                                  disabled={!canSwitchToEcho || busy}
                                  onClick={() =>
                                    void runMutation("Echo will decide this check", () =>
                                      mutate(ECHO_RPC_METHODS.checksUpdate, {
                                        checkId: check.id,
                                        decider: "echo",
                                      }),
                                    )
                                  }
                                >
                                  <UserCheckIcon className="size-3.5" />
                                  <span>Let Echo decide</span>
                                  {!canSwitchToEcho ? (
                                    <MenuItemDetail className="text-[11px]">
                                      Needs verifier
                                    </MenuItemDetail>
                                  ) : null}
                                </MenuItem>
                              ) : (
                                <MenuItem
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation("Set to Only I can say", () =>
                                      mutate(ECHO_RPC_METHODS.checksUpdate, {
                                        checkId: check.id,
                                        decider: "human",
                                      }),
                                    )
                                  }
                                >
                                  <UserCheckIcon className="size-3.5" />
                                  <span>Only I can say</span>
                                </MenuItem>
                              )}
                              <MenuSeparator />
                              <MenuItem
                                variant="destructive"
                                disabled={busy}
                                onClick={() =>
                                  void runMutation("Check removed", () =>
                                    mutate(ECHO_RPC_METHODS.checksRemove, { checkId: check.id }),
                                  )
                                }
                              >
                                <Trash2Icon className="size-3.5" />
                                <span>Remove check</span>
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        </div>
                      </div>

                      {/* Proof box */}
                      {check.met && (check.proofText || check.proofKind) ? (
                        <div className="pl-6">
                          <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                            <div className="min-w-0 flex-1">
                              <span className="font-medium text-foreground">
                                {check.proofKind === "verifier" ? "Verifier proof" : "Attestation"}:{" "}
                              </span>
                              <span>{check.proofText ?? "Confirmed"}</span>
                            </div>
                            {check.proofAt ? (
                              <span className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums">
                                {relativeTime(check.proofAt)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : !check.met && check.expectedProof ? (
                        <div className="pl-6">
                          <div className="rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
                            <span className="font-medium text-foreground/80">Expected proof: </span>
                            <span>{check.expectedProof}</span>
                          </div>
                        </div>
                      ) : null}

                      {/* Linked threads, suggested links, and + Link thread trigger */}
                      <div className="space-y-1.5 pl-6">
                        {linkedLinks.map((link) => {
                          const shell = threadShellMap.get(`${link.environmentId}:${link.threadId}`);
                          const displayTitle = shell
                            ? shell.title.trim() || "Untitled thread"
                            : link.threadId;
                          return (
                            <div
                              key={link.id}
                              className="group flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-xs transition-colors hover:border-border hover:bg-accent/40"
                            >
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                onClick={() =>
                                  void navigate({
                                    to: "/$environmentId/$threadId",
                                    params: {
                                      environmentId: link.environmentId,
                                      threadId: link.threadId,
                                    },
                                  })
                                }
                              >
                                <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                <span
                                  className={cn(
                                    "truncate font-medium text-foreground group-hover:underline",
                                    !shell && "font-mono text-[11px]",
                                  )}
                                >
                                  {displayTitle}
                                </span>
                                <Badge variant="outline" size="sm">
                                  {link.role === "proof" ? "Proof" : "Works for"}
                                </Badge>
                              </button>
                              <Button
                                variant="ghost-muted"
                                size="xs"
                                disabled={busy}
                                className="h-5 px-1.5 text-[11px] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                                onClick={() =>
                                  void runMutation("Thread unlinked", () =>
                                    mutate(ECHO_RPC_METHODS.linksRemove, { linkId: link.id }),
                                  )
                                }
                              >
                                Unlink
                              </Button>
                            </div>
                          );
                        })}

                        {suggestedLinks.map((link) => {
                          const shell = threadShellMap.get(`${link.environmentId}:${link.threadId}`);
                          const displayTitle = shell
                            ? shell.title.trim() || "Untitled thread"
                            : link.threadId;
                          return (
                            <div
                              key={link.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-primary/35 bg-primary/[0.04] px-2.5 py-1.5 text-xs"
                            >
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left hover:underline"
                                onClick={() =>
                                  void navigate({
                                    to: "/$environmentId/$threadId",
                                    params: {
                                      environmentId: link.environmentId,
                                      threadId: link.threadId,
                                    },
                                  })
                                }
                              >
                                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                                <Badge variant="info" size="sm">
                                  Suggested
                                </Badge>
                                <span
                                  className={cn(
                                    "truncate font-medium text-foreground",
                                    !shell && "font-mono text-[11px]",
                                  )}
                                >
                                  {displayTitle}
                                </span>
                              </button>
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation("Thread link accepted", () =>
                                      mutate(ECHO_RPC_METHODS.linksAcceptSuggestion, {
                                        linkId: link.id,
                                      }),
                                    )
                                  }
                                >
                                  Link
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void runMutation("Suggestion dismissed", () =>
                                      mutate(ECHO_RPC_METHODS.linksDismissSuggestion, {
                                        linkId: link.id,
                                      }),
                                    )
                                  }
                                >
                                  Dismiss
                                </Button>
                              </div>
                            </div>
                          );
                        })}

                        <div>
                          <LinkThreadPopover
                            checkId={check.id}
                            existingThreadKeys={existingKeys}
                            threads={linkableThreads}
                            projectMemberKeys={projectMemberKeys}
                            envNames={envNames}
                            busy={busy}
                            onLink={handleLinkThread}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Structured Add Check Form */}
              <div className="space-y-3 bg-muted/15 p-4">
                <div className="flex items-center gap-2">
                  <Input
                    placeholder='Add a check (e.g. "PR #42 merged and CI green")...'
                    value={newCheckText}
                    onFocus={() => setShowAddConfig(true)}
                    onChange={(e) => setNewCheckText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSubmitCheck && !busy) {
                        void handleAddCheck();
                      }
                    }}
                  />
                  <Button
                    variant={showAddConfig ? "secondary" : "ghost-muted"}
                    size="icon-sm"
                    aria-label="Toggle check verifier options"
                    aria-expanded={showAddConfig || newCheckText.trim().length > 0}
                    onClick={() => setShowAddConfig((v) => !v)}
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    disabled={!canSubmitCheck || busy}
                    onClick={() => void handleAddCheck()}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>Add check</span>
                  </Button>
                </div>

                {showAddConfig || newCheckText.trim().length > 0 ? (
                  <div className="space-y-3 rounded-lg border border-border/80 bg-background/80 p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      {/* Decider segmented control */}
                      <div className="space-y-1">
                        <span className="block text-[11px] font-medium text-muted-foreground">
                          Who decides
                        </span>
                        <ToggleGroup
                          variant="segmented"
                          value={[newDecider]}
                          onValueChange={(vals) => {
                            const next = vals[0] as CheckDecider | undefined;
                            if (!next) return;
                            setNewDecider(next);
                            // Invariant I2: decider === "echo" requires verifierKind !== "none"
                            if (next === "echo" && newVerifierKind === "none") {
                              setNewVerifierKind("pr_merged");
                            }
                          }}
                        >
                          <Toggle value="human">Only I can say</Toggle>
                          <Toggle value="echo">Echo decides</Toggle>
                        </ToggleGroup>
                      </div>

                      {/* Verifier kind select */}
                      <div className="min-w-44 space-y-1">
                        <span className="block text-[11px] font-medium text-muted-foreground">
                          Automated verifier
                        </span>
                        <Select
                          value={newVerifierKind}
                          onValueChange={(val) => {
                            if (!val) return;
                            const nextKind = val as VerifierKind;
                            setNewVerifierKind(nextKind);
                            if (nextKind === "none" && newDecider === "echo") {
                              setNewDecider("human");
                            }
                          }}
                        >
                          <SelectTrigger size="compact" aria-label="Automated verifier">
                            <SelectValue>{VERIFIER_KIND_LABELS[newVerifierKind]}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup alignItemWithTrigger={false}>
                            {(Object.keys(VERIFIER_KIND_LABELS) as Array<VerifierKind>).map(
                              (kind) => (
                                <SelectItem key={kind} value={kind}>
                                  {VERIFIER_KIND_LABELS[kind]}
                                </SelectItem>
                              ),
                            )}
                          </SelectPopup>
                        </Select>
                      </div>

                      {/* Target repository selector when verifierKind !== "none" */}
                      {newVerifierKind !== "none" ? (
                        <div className="min-w-52 flex-1 space-y-1">
                          <span className="block text-[11px] font-medium text-muted-foreground">
                            Target repository
                          </span>
                          {targetOptions.length > 0 ? (
                            <Select
                              value={effectiveTarget?.key ?? null}
                              onValueChange={(val) => {
                                if (val) setNewTargetKey(String(val));
                              }}
                            >
                              <SelectTrigger size="compact" aria-label="Target repository">
                                <SelectValue>
                                  {effectiveTarget?.label ?? "Select repository"}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup alignItemWithTrigger={false}>
                                {targetOptions.map((opt) => (
                                  <SelectItem key={opt.key} value={opt.key}>
                                    {opt.label}
                                    {!opt.isMember ? " (unmapped)" : ""}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                          ) : (
                            <p className="py-1 text-xs text-warning-foreground">
                              No T3 Code repositories available yet. Link a repository to this
                              project to enable automated verifiers.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>

                    {/* Verifier-specific configuration fields */}
                    {newVerifierKind === "pr_merged" ? (
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label
                            htmlFor="echo-check-pr-num"
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Pull request number
                          </label>
                          <Input
                            id="echo-check-pr-num"
                            size="compact"
                            type="number"
                            min={1}
                            placeholder="e.g. 147"
                            value={newPrNumber}
                            onChange={(e) => setNewPrNumber(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="echo-check-pr-repo"
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Repository (optional)
                          </label>
                          <Input
                            id="echo-check-pr-repo"
                            size="compact"
                            font="mono"
                            placeholder="owner/repo"
                            value={newRepository}
                            onChange={(e) => setNewRepository(e.target.value)}
                          />
                        </div>
                      </div>
                    ) : null}

                    {newVerifierKind === "ci_green" ? (
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <div className="space-y-1">
                          <label
                            htmlFor="echo-check-ci-branch"
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Branch (optional)
                          </label>
                          <Input
                            id="echo-check-ci-branch"
                            size="compact"
                            font="mono"
                            placeholder="main"
                            value={newBranch}
                            onChange={(e) => setNewBranch(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="echo-check-ci-pr"
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            PR # (optional)
                          </label>
                          <Input
                            id="echo-check-ci-pr"
                            size="compact"
                            type="number"
                            min={1}
                            placeholder="147"
                            value={newPrNumber}
                            onChange={(e) => setNewPrNumber(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="echo-check-ci-repo"
                            className="block text-[11px] font-medium text-muted-foreground"
                          >
                            Repository (optional)
                          </label>
                          <Input
                            id="echo-check-ci-repo"
                            size="compact"
                            font="mono"
                            placeholder="owner/repo"
                            value={newRepository}
                            onChange={(e) => setNewRepository(e.target.value)}
                          />
                        </div>
                      </div>
                    ) : null}

                    {newVerifierKind === "file_exists" ? (
                      <div className="space-y-1">
                        <label
                          htmlFor="echo-check-file-path"
                          className="block text-[11px] font-medium text-muted-foreground"
                        >
                          Relative file path
                        </label>
                        <Input
                          id="echo-check-file-path"
                          size="compact"
                          font="mono"
                          placeholder="e.g. docs/release-notes.md"
                          value={newRelativePath}
                          onChange={(e) => setNewRelativePath(e.target.value)}
                        />
                      </div>
                    ) : null}

                    {newVerifierKind === "command" ? (
                      <div className="space-y-2">
                        <div className="grid gap-2.5 sm:grid-cols-[1fr_160px]">
                          <div className="space-y-1">
                            <label
                              htmlFor="echo-check-cmd"
                              className="block text-[11px] font-medium text-muted-foreground"
                            >
                              Command
                            </label>
                            <Input
                              id="echo-check-cmd"
                              size="compact"
                              font="mono"
                              placeholder="e.g. pnpm test"
                              value={newCommand}
                              onChange={(e) => setNewCommand(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="echo-check-timeout"
                              className="block text-[11px] font-medium text-muted-foreground"
                            >
                              Timeout (ms)
                            </label>
                            <NumberField
                              id="echo-check-timeout"
                              size="sm"
                              min={1000}
                              max={300_000}
                              step={5000}
                              value={newTimeoutMs}
                              onValueChange={(val) => {
                                if (val !== null) setNewTimeoutMs(val);
                              }}
                            >
                              <NumberFieldGroup>
                                <NumberFieldDecrement aria-label="Decrease timeout" />
                                <NumberFieldInput />
                                <NumberFieldIncrement aria-label="Increase timeout" />
                              </NumberFieldGroup>
                            </NumberField>
                          </div>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Command verifiers require one-time approval on this check before Echo can
                          run them.
                        </p>
                      </div>
                    ) : null}

                    {/* Optional expected proof */}
                    <div className="space-y-1">
                      <label
                        htmlFor="echo-check-expected-proof"
                        className="block text-[11px] font-medium text-muted-foreground"
                      >
                        Expected proof (optional)
                      </label>
                      <Input
                        id="echo-check-expected-proof"
                        size="compact"
                        placeholder="e.g. Passing staging smoke run and link to release artifact"
                        value={newExpectedProof}
                        onChange={(e) => setNewExpectedProof(e.target.value)}
                      />
                    </div>

                    {!verifierDraftResult.ok && newCheckText.trim().length > 0 ? (
                      <p className="text-xs text-warning-foreground">{verifierDraftResult.error}</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Close Mode Row */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs font-medium text-muted-foreground">Achieved</span>
              <ToggleGroup
                variant="segmented"
                value={[goal.closeMode]}
                disabled={busy}
                onValueChange={(vals) => {
                  const next = vals[0] as GoalCloseMode | undefined;
                  if (!next || next === goal.closeMode) return;
                  void runMutation("Close mode updated", () =>
                    mutate(ECHO_RPC_METHODS.goalsUpdate, {
                      goalId: goal.id,
                      closeMode: next,
                    }),
                  );
                }}
              >
                <Toggle value="all_checks">When every check is met</Toggle>
                <Toggle value="manual">When I say</Toggle>
                <Toggle value="standing">Standing</Toggle>
              </ToggleGroup>
            </div>
          </section>

          {/* Continuous Loop Card */}
          <section className="space-y-2">
            <h2 className="text-xs font-medium text-muted-foreground">Continuous loop</h2>
            <div
              className={cn(
                "space-y-4 rounded-xl border bg-card p-4 transition-colors",
                goal.loopEnabled ? "border-info/35 bg-info/[0.04]" : "border-border",
              )}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span
                    className={cn(
                      "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border",
                      goal.loopEnabled
                        ? "border-info/30 bg-info/12 text-info"
                        : "border-border bg-secondary/60 text-muted-foreground",
                    )}
                  >
                    {goal.loopEnabled ? (
                      <RefreshCwIcon className="size-3.5" />
                    ) : (
                      <PauseIcon className="size-3.5" />
                    )}
                  </span>
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      {goal.loopEnabled ? "Loop is active" : "Loop is off"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {goal.loopEnabled
                        ? `Echo watches linked threads and wakes ${
                            goal.loopSchedule
                              ? `on schedule (${formatLoopScheduleLabel(goal.loopSchedule)})`
                              : "on events only"
                          } until every check is met.`
                        : "Turn on to let Echo automatically re-evaluate checks and keep unmet work moving."}
                    </p>
                  </div>
                </div>
                <Switch
                  checked={goal.loopEnabled}
                  disabled={busy}
                  aria-label="Toggle continuous loop"
                  onCheckedChange={(checked) =>
                    void runMutation(checked ? "Loop enabled" : "Loop paused", () =>
                      mutate(ECHO_RPC_METHODS.goalsUpdate, {
                        goalId: goal.id,
                        loopEnabled: Boolean(checked),
                      }),
                    )
                  }
                />
              </div>

              {goal.loopEnabled ? (
                <div className="space-y-3 border-t border-border/70 pt-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {LOOP_SCHEDULE_PRESETS.map((preset) => {
                      const active = (goal.loopSchedule ?? null) === preset.value;
                      return (
                        <Button
                          key={preset.label}
                          size="xs"
                          variant={active ? "default" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            setCronDraft(null);
                            void runMutation(`Loop schedule: ${preset.label}`, () =>
                              mutate(ECHO_RPC_METHODS.goalsUpdate, {
                                goalId: goal.id,
                                loopSchedule: preset.value,
                              }),
                            );
                          }}
                        >
                          {preset.label}
                        </Button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    <Input
                      size="compact"
                      font="mono"
                      placeholder="Custom cron expression (e.g. */30 * * * *)"
                      value={effectiveCronInput}
                      onChange={(e) => setCronDraft({ goalId: goal.id, value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !busy) {
                          const next = effectiveCronInput.trim() || null;
                          setCronDraft(null);
                          void runMutation("Loop schedule saved", () =>
                            mutate(ECHO_RPC_METHODS.goalsUpdate, {
                              goalId: goal.id,
                              loopSchedule: next,
                            }),
                          );
                        }
                      }}
                    />
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={
                        busy ||
                        (effectiveCronInput.trim() || null) === (goal.loopSchedule ?? null)
                      }
                      onClick={() => {
                        const next = effectiveCronInput.trim() || null;
                        setCronDraft(null);
                        void runMutation("Loop schedule saved", () =>
                          mutate(ECHO_RPC_METHODS.goalsUpdate, {
                            goalId: goal.id,
                            loopSchedule: next,
                          }),
                        );
                      }}
                    >
                      Save schedule
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </ScrollArea>
    </SidebarInset>
  );
}
