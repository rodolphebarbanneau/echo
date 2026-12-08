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
  type DerivedCheckActivity,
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
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  Trash2Icon,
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
import { collectOrchestratorThreadIds } from "../sidebar/EchoSidebar.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Label,
  Menu,
  MenuItem,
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
  SettingsGroup,
  SharedTooltipTrigger,
  SidebarInset,
  Skeleton,
  Spinner,
  Switch,
  Textarea,
  Toggle,
  ToggleGroup,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  commitNumberFieldOnEnter,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import {
  LOOP_SCHEDULE_PRESETS,
  activityLabel,
  buildThreadStatusMap,
  buildVerifierConfigDraft,
  dateInputValueToIso,
  deriveGoalLoopRuns,
  formatActivityBreakdown,
  formatLoopScheduleLabel,
  formatVerifierSummary,
  isoToDateInputValue,
  latestVerifiedTimestamp,
  validateCronExpression,
} from "./GoalView.logic";

const BREADCRUMB_BUTTON_CLASS =
  "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden";

const ORCHESTRATOR_WORKSPACE_SEGMENT = /(?:^|[\\/])(?:orchestrators|widget-builders)(?:[\\/]|$)/i;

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
      return "Needs input";
    case "review":
      return "Review";
    case "failed":
      return "Failed";
  }
}

function actionKindBadgeVariant(
  kind: Action["kind"],
): "warning" | "info" | "success" | "error" {
  switch (kind) {
    case "approval":
      return "warning";
    case "input":
      return "info";
    case "review":
      return "success";
    case "failed":
      return "error";
  }
}

function activityStateTextClass(activity: DerivedCheckActivity): string {
  switch (activity) {
    case "met":
      return "text-muted-foreground";
    case "working":
      return "text-info-foreground";
    case "waiting_you":
    case "finished_unproven":
      return "text-warning-foreground";
    case "stopped":
      return "text-destructive-foreground";
    case "open":
      return "text-muted-foreground";
  }
}

interface TargetRepoOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly isMember: boolean;
}

interface VerifierFieldsState {
  readonly decider: CheckDecider;
  readonly verifierKind: VerifierKind;
  readonly targetKey: string | null;
  readonly prNumber: string;
  readonly branch: string;
  readonly repository: string;
  readonly relativePath: string;
  readonly command: string;
  readonly timeoutMs: number;
  readonly expectedProof: string;
}

function defaultVerifierFieldsState(): VerifierFieldsState {
  return {
    decider: "human",
    verifierKind: "none",
    targetKey: null,
    prNumber: "",
    branch: "",
    repository: "",
    relativePath: "",
    command: "",
    timeoutMs: 30_000,
    expectedProof: "",
  };
}

function verifierFieldsFromCheck(check: GoalCheck): VerifierFieldsState {
  const cfg = check.verifierConfig;
  const base: VerifierFieldsState = {
    decider: check.decider,
    verifierKind: cfg.kind,
    targetKey: cfg.kind === "none" ? null : `${cfg.environmentId}:${cfg.projectId}`,
    prNumber: "",
    branch: "",
    repository: "",
    relativePath: "",
    command: "",
    timeoutMs: 30_000,
    expectedProof: check.expectedProof ?? "",
  };
  switch (cfg.kind) {
    case "none":
      return base;
    case "pr_merged":
      return {
        ...base,
        prNumber: String(cfg.pullRequestNumber),
        repository: cfg.repository ?? "",
      };
    case "ci_green":
      return {
        ...base,
        prNumber: cfg.pullRequestNumber !== undefined ? String(cfg.pullRequestNumber) : "",
        branch: cfg.branch ?? "",
        repository: cfg.repository ?? "",
      };
    case "file_exists":
      return {
        ...base,
        relativePath: cfg.relativePath,
      };
    case "command":
      return {
        ...base,
        command: cfg.command,
        timeoutMs: cfg.timeoutMs,
      };
  }
}

function GoalViewSkeleton() {
  return (
    <div className="mx-auto max-w-[840px] space-y-7 px-6 pt-8 pb-20 sm:px-10">
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Skeleton shape="block" className="h-4 w-24" />
          <Skeleton shape="block" className="h-4 w-28" />
          <Skeleton shape="block" className="h-4 w-20" />
        </div>
        <Skeleton shape="block" className="h-8 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton shape="pill" className="h-2 w-56" />
          <Skeleton shape="block" className="h-4 w-28" />
        </div>
      </div>
      <div className="space-y-2.5">
        <Skeleton shape="block" className="h-3.5 w-20" />
        <Skeleton shape="card" className="h-48 w-full" />
      </div>
      <div className="space-y-2.5">
        <Skeleton shape="block" className="h-3.5 w-28" />
        <Skeleton shape="card" className="h-28 w-full" />
      </div>
    </div>
  );
}

function VerifierFieldsForm({
  idPrefix,
  value,
  targetOptions,
  validationError,
  onChange,
}: {
  readonly idPrefix: string;
  readonly value: VerifierFieldsState;
  readonly targetOptions: ReadonlyArray<TargetRepoOption>;
  readonly validationError: string | null;
  readonly onChange: (next: VerifierFieldsState) => void;
}) {
  const effectiveTarget =
    (value.targetKey ? targetOptions.find((o) => o.key === value.targetKey) : null) ??
    targetOptions[0] ??
    null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* Verified by segmented control */}
        <div className="space-y-1">
          <span className="block text-2xs font-medium text-muted-foreground">Verified by</span>
          <ToggleGroup
            variant="segmented"
            value={[value.decider]}
            onValueChange={(vals) => {
              const next = vals[0] as CheckDecider | undefined;
              if (!next) return;
              onChange({
                ...value,
                decider: next,
                verifierKind:
                  next === "echo" && value.verifierKind === "none"
                    ? "pr_merged"
                    : value.verifierKind,
              });
            }}
          >
            <Toggle value="human">Only I can say</Toggle>
            <Toggle value="echo">Echo verifies</Toggle>
          </ToggleGroup>
        </div>

        {/* Automated verifier select */}
        <div className="min-w-44 space-y-1">
          <span className="block text-2xs font-medium text-muted-foreground">
            Automated verifier
          </span>
          <Select
            value={value.verifierKind}
            onValueChange={(val) => {
              if (!val) return;
              const nextKind = val as VerifierKind;
              onChange({
                ...value,
                verifierKind: nextKind,
                decider: nextKind === "none" && value.decider === "echo" ? "human" : value.decider,
              });
            }}
          >
            <SelectTrigger size="compact" aria-label="Automated verifier">
              <SelectValue>{VERIFIER_KIND_LABELS[value.verifierKind]}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {(Object.keys(VERIFIER_KIND_LABELS) as Array<VerifierKind>).map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {VERIFIER_KIND_LABELS[kind]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        {/* Target repository selector */}
        {value.verifierKind !== "none" ? (
          <div className="min-w-52 flex-1 space-y-1">
            <span className="block text-2xs font-medium text-muted-foreground">
              Target repository
            </span>
            {targetOptions.length > 0 ? (
              <Select
                value={effectiveTarget?.key ?? null}
                onValueChange={(val) => {
                  if (val) onChange({ ...value, targetKey: String(val) });
                }}
              >
                <SelectTrigger size="compact" aria-label="Target repository">
                  <SelectValue>{effectiveTarget?.label ?? "Select repository"}</SelectValue>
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
                No repositories available yet. Link a repository to this project to enable automated
                verifiers.
              </p>
            )}
          </div>
        ) : null}
      </div>

      {value.verifierKind === "pr_merged" ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-pr-num`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Pull request number
            </Label>
            <Input
              id={`${idPrefix}-pr-num`}
              size="compact"
              type="number"
              min={1}
              placeholder="e.g. 147"
              value={value.prNumber}
              onChange={(e) => onChange({ ...value, prNumber: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-pr-repo`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Repository (optional)
            </Label>
            <Input
              id={`${idPrefix}-pr-repo`}
              size="compact"
              font="mono"
              placeholder="owner/repo"
              value={value.repository}
              onChange={(e) => onChange({ ...value, repository: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {value.verifierKind === "ci_green" ? (
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-branch`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Branch (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-branch`}
              size="compact"
              font="mono"
              placeholder="main"
              value={value.branch}
              onChange={(e) => onChange({ ...value, branch: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-pr`}
              className="text-2xs font-medium text-muted-foreground"
            >
              PR # (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-pr`}
              size="compact"
              type="number"
              min={1}
              placeholder="147"
              value={value.prNumber}
              onChange={(e) => onChange({ ...value, prNumber: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-repo`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Repository (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-repo`}
              size="compact"
              font="mono"
              placeholder="owner/repo"
              value={value.repository}
              onChange={(e) => onChange({ ...value, repository: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {value.verifierKind === "file_exists" ? (
        <div className="space-y-1">
          <Label
            htmlFor={`${idPrefix}-file-path`}
            className="text-2xs font-medium text-muted-foreground"
          >
            Relative file path
          </Label>
          <Input
            id={`${idPrefix}-file-path`}
            size="compact"
            font="mono"
            placeholder="e.g. docs/release-notes.md"
            value={value.relativePath}
            onChange={(e) => onChange({ ...value, relativePath: e.target.value })}
          />
        </div>
      ) : null}

      {value.verifierKind === "command" ? (
        <div className="space-y-2">
          <div className="grid gap-2.5 sm:grid-cols-[1fr_160px]">
            <div className="space-y-1">
              <Label
                htmlFor={`${idPrefix}-cmd`}
                className="text-2xs font-medium text-muted-foreground"
              >
                Command
              </Label>
              <Input
                id={`${idPrefix}-cmd`}
                size="compact"
                font="mono"
                placeholder="e.g. pnpm test"
                value={value.command}
                onChange={(e) => onChange({ ...value, command: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label
                htmlFor={`${idPrefix}-timeout`}
                className="text-2xs font-medium text-muted-foreground"
              >
                Timeout (ms)
              </Label>
              <NumberField
                id={`${idPrefix}-timeout`}
                size="sm"
                min={1000}
                max={300_000}
                step={5000}
                value={value.timeoutMs}
                onValueChange={(val) => {
                  if (val !== null) onChange({ ...value, timeoutMs: val });
                }}
              >
                <NumberFieldGroup>
                  <NumberFieldDecrement aria-label="Decrease timeout" />
                  <NumberFieldInput onKeyDown={commitNumberFieldOnEnter} />
                  <NumberFieldIncrement aria-label="Increase timeout" />
                </NumberFieldGroup>
              </NumberField>
            </div>
          </div>
          <p className="text-2xs text-muted-foreground">
            Command verifiers require one-time approval on this check before Echo can run them.
          </p>
        </div>
      ) : null}

      <div className="space-y-1">
        <Label
          htmlFor={`${idPrefix}-expected-proof`}
          className="text-2xs font-medium text-muted-foreground"
        >
          Expected proof (optional)
        </Label>
        <Input
          id={`${idPrefix}-expected-proof`}
          size="compact"
          placeholder="e.g. Passing staging smoke run and link to release artifact"
          value={value.expectedProof}
          onChange={(e) => onChange({ ...value, expectedProof: e.target.value })}
        />
      </div>

      {validationError ? (
        <p className="text-xs text-warning-foreground">{validationError}</p>
      ) : null}
    </div>
  );
}

function LinkThreadPopover({
  checkId,
  existingThreadKeys,
  threads,
  projectMemberKeys,
  envNames,
  disabled,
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
  readonly disabled: boolean;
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
      <SharedTooltipTrigger
        side="top"
        label="Link thread"
        render={
          <PopoverTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                disabled={disabled}
                aria-label="Link thread"
                className={cn(
                  "transition-opacity focus-visible:opacity-100 pointer-coarse:opacity-100",
                  open ? "opacity-100" : "opacity-0 group-hover/check:opacity-100",
                )}
              />
            }
          />
        }
      >
        <Link2Icon className="size-3.5" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="md" padding="compact" className="space-y-2.5">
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
            <Toggle value="works_for" className="h-5 px-2 text-2xs">
              Works for
            </Toggle>
            <Toggle value="proof" className="h-5 px-2 text-2xs">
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
                ? "No work threads available yet."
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
                  disabled={disabled}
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
                  <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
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
  const { state, status, mutate } = useEcho();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  // Per-item pending keys eliminate page-wide disable flicker
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  // Title inline rename state (scoped to current goalId)
  const [editingGoalId, setEditingGoalId] = useState<GoalId | null>(null);
  const [titleDraft, setTitleDraft] = useState("");

  // Due date popover state
  const [dueOpen, setDueOpen] = useState(false);
  const [dueDraft, setDueDraft] = useState("");

  // Continuous loop custom cron draft & disclosure (null = follow server value)
  const [cronDraft, setCronDraft] = useState<{
    readonly goalId: GoalId;
    readonly value: string;
  } | null>(null);
  const [customScheduleOpenFor, setCustomScheduleOpenFor] = useState<GoalId | null>(null);

  // Structured Add Check form state (collapsed by default — expands ONLY via SlidersHorizontal button)
  const [newCheckText, setNewCheckText] = useState("");
  const [showAddConfig, setShowAddConfig] = useState(false);
  const [addFields, setAddFields] = useState<VerifierFieldsState>(() =>
    defaultVerifierFieldsState(),
  );

  // Edit Check dialog state
  const [editingCheck, setEditingCheck] = useState<GoalCheck | null>(null);
  const [editCheckText, setEditCheckText] = useState("");
  const [editFields, setEditFields] = useState<VerifierFieldsState>(() =>
    defaultVerifierFieldsState(),
  );

  // Mark met with proof note dialog state
  const [markMetTarget, setMarkMetTarget] = useState<GoalCheck | null>(null);
  const [markMetNote, setMarkMetNote] = useState("");

  // Delete goal confirmation dialog state
  const [deleteGoalOpen, setDeleteGoalOpen] = useState(false);

  const isLoading = (status === "connecting" || status === "disconnected") && state.revision === 0;
  const project = state.projects.get(echoProjectId) ?? null;
  const goal = state.goals.get(goalId) ?? null;

  const isPending = (key: string) => pendingKeys.has(key);

  const runWithPending = async <T = unknown,>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<T | undefined> => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      return await fn();
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  if (isLoading) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <EchoPageHeader
          left={
            <WorkspaceBreadcrumb ariaLabel="Goal path">
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>Goal</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          }
        />
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="topbar-scroll-fade min-h-0 flex-1"
        >
          <GoalViewSkeleton />
        </ScrollArea>
      </SidebarInset>
    );
  }

  if (!goal) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <EchoPageHeader
          left={
            <WorkspaceBreadcrumb ariaLabel="Goal path">
              {project ? (
                <>
                  <WorkspaceBreadcrumbItem>
                    <button
                      type="button"
                      className={BREADCRUMB_BUTTON_CLASS}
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
                  <WorkspaceBreadcrumbSeparator>
                    <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
                  </WorkspaceBreadcrumbSeparator>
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

  // Lookup tables for thread shells, orchestrator threads, and environments
  const orchestratorThreadIds = collectOrchestratorThreadIds(state);
  const orchestratorProjectKeys = new Set<string>();

  const threadShellMap = new Map<string, (typeof t3Threads)[number]>();
  const linkableThreads: Array<(typeof t3Threads)[number]> = [];
  for (const shell of t3Threads) {
    threadShellMap.set(`${shell.environmentId}:${shell.id}`, shell);
    if (orchestratorThreadIds.has(shell.id)) {
      orchestratorProjectKeys.add(`${shell.environmentId}:${shell.projectId}`);
      continue;
    }
    if (!shell.deletedAt && !shell.archivedAt) {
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

  const loopRuns = deriveGoalLoopRuns({
    goal,
    checks: allChecks,
    wakes: state.wakes.values(),
    recentActivity: state.recentActivity,
  });

  // Resolve target repository options for structured verifier creation/editing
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
  if (targetOptions.length === 0) {
    for (const tp of t3Projects) {
      if (tp.archivedAt != null) continue;
      const key = `${tp.environmentId}:${tp.id}`;
      if (seenTargets.has(key)) continue;
      // Filter Master orchestrator workspaces out of fallback target repository options
      if (
        orchestratorProjectKeys.has(key) ||
        ORCHESTRATOR_WORKSPACE_SEGMENT.test(tp.workspaceRoot)
      ) {
        continue;
      }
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

  const resolveVerifierDraft = (fields: VerifierFieldsState) => {
    const target =
      (fields.targetKey ? targetOptions.find((o) => o.key === fields.targetKey) : null) ??
      targetOptions[0] ??
      null;
    return buildVerifierConfigDraft({
      kind: fields.verifierKind,
      environmentId: target?.environmentId ?? null,
      projectId: target?.projectId ?? null,
      pullRequestNumber: fields.prNumber,
      branch: fields.branch,
      repository: fields.repository,
      relativePath: fields.relativePath,
      command: fields.command,
      timeoutMs: fields.timeoutMs,
    });
  };

  const addVerifierDraftResult = resolveVerifierDraft(addFields);
  const canSubmitNewCheck = Boolean(newCheckText.trim()) && addVerifierDraftResult.ok;

  const editVerifierDraftResult = resolveVerifierDraft(editFields);
  const canSaveEditCheck = Boolean(editCheckText.trim()) && editVerifierDraftResult.ok;

  const runMutation = async (key: string, label: string, fn: () => Promise<unknown>) => {
    await runWithPending(key, async () => {
      try {
        await fn();
        toastManager.add({ title: label });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const editingTitle = editingGoalId === goal.id;

  const handleSaveTitle = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === goal.title) {
      setEditingGoalId(null);
      return;
    }
    await runMutation("goal:title", "Goal renamed", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        title: trimmed,
      }),
    );
    setEditingGoalId(null);
  };

  const handleSaveDueDate = async (nextIso: string | null) => {
    await runMutation("goal:due", nextIso ? "Due date updated" : "Due date cleared", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        dueAt: nextIso,
      }),
    );
    setDueOpen(false);
  };

  const handleVerifyAll = async () => {
    if (verifiableChecks.length === 0 || isPending("checks:verifyAll")) return;
    await runWithPending("checks:verifyAll", async () => {
      try {
        for (const check of verifiableChecks) {
          await mutate(ECHO_RPC_METHODS.checksVerifyNow, { checkId: check.id });
        }
        toastManager.add({
          title: `Verified ${verifiableChecks.length} check${verifiableChecks.length === 1 ? "" : "s"}`,
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleRunLoopNow = async () => {
    if (isPending("loop:runNow")) return;
    await runWithPending("loop:runNow", async () => {
      try {
        const res = await mutate<{ readonly triggered: boolean }>(
          ECHO_RPC_METHODS.goalsRunLoopNow,
          { goalId: goal.id },
        );
        toastManager.add({
          title: res.triggered ? "Loop run triggered" : "Loop checked",
          description: res.triggered
            ? "The orchestrator is evaluating unmet checks now."
            : "All unmet checks already have active work or are held open.",
          type: res.triggered ? "success" : "info",
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleAddCheck = async () => {
    const trimmed = newCheckText.trim();
    if (!trimmed || isPending("check:create")) return;
    if (!addVerifierDraftResult.ok) {
      toastManager.add({
        title: "Incomplete verifier",
        description: addVerifierDraftResult.error,
        type: "error",
      });
      return;
    }
    const effectiveDecider: CheckDecider =
      addVerifierDraftResult.config.kind === "none" ? "human" : addFields.decider;
    const expectedProof = addFields.expectedProof.trim();

    await runMutation("check:create", "Check added", () =>
      mutate(ECHO_RPC_METHODS.checksCreate, {
        goalId: goal.id,
        text: trimmed,
        decider: effectiveDecider,
        verifierConfig: addVerifierDraftResult.config,
        ...(expectedProof ? { expectedProof } : {}),
      }),
    );

    setNewCheckText("");
    setAddFields(defaultVerifierFieldsState());
    setShowAddConfig(false);
  };

  const openEditCheckDialog = (check: GoalCheck) => {
    setEditingCheck(check);
    setEditCheckText(check.text);
    setEditFields(verifierFieldsFromCheck(check));
  };

  const handleSaveEditCheck = async () => {
    if (!editingCheck || isPending(`check:${editingCheck.id}`)) return;
    const trimmed = editCheckText.trim();
    if (!trimmed) return;
    if (!editVerifierDraftResult.ok) {
      toastManager.add({
        title: "Incomplete verifier",
        description: editVerifierDraftResult.error,
        type: "error",
      });
      return;
    }
    const effectiveDecider: CheckDecider =
      editVerifierDraftResult.config.kind === "none" ? "human" : editFields.decider;
    const expectedProof = editFields.expectedProof.trim();

    await runMutation(`check:${editingCheck.id}`, "Check updated", () =>
      mutate(ECHO_RPC_METHODS.checksUpdate, {
        checkId: editingCheck.id,
        text: trimmed,
        decider: effectiveDecider,
        verifierConfig: editVerifierDraftResult.config,
        expectedProof: expectedProof || null,
      }),
    );
    setEditingCheck(null);
  };

  const handleConfirmMarkMetWithNote = async () => {
    if (!markMetTarget) return;
    const note = markMetNote.trim();
    const target = markMetTarget;
    setMarkMetTarget(null);
    setMarkMetNote("");
    await runMutation(`check:${target.id}`, "Check marked met", () =>
      mutate(ECHO_RPC_METHODS.checksMarkMet, {
        checkId: target.id,
        ...(note ? { proofText: note } : {}),
      }),
    );
  };

  const handleRemoveCheck = async (check: GoalCheck) => {
    await runWithPending(`check:${check.id}`, async () => {
      try {
        await mutate(ECHO_RPC_METHODS.checksRemove, { checkId: check.id });
        const toastId = toastManager.add({
          title: "Check removed",
          description: check.text,
          actionProps: {
            children: "Undo",
            onClick: () => {
              toastManager.close(toastId);
              void mutate<GoalCheck>(ECHO_RPC_METHODS.checksCreate, {
                goalId: goal.id,
                text: check.text,
                decider: check.decider,
                verifierConfig: check.verifierConfig,
                ...(check.expectedProof ? { expectedProof: check.expectedProof } : {}),
              })
                .then((recreated) => {
                  if (check.met) {
                    return mutate(ECHO_RPC_METHODS.checksMarkMet, {
                      checkId: recreated.id,
                      ...(check.proofText ? { proofText: check.proofText } : {}),
                    });
                  }
                  return undefined;
                })
                .then(() => {
                  toastManager.add({ title: "Check restored" });
                })
                .catch((undoErr) => {
                  toastManager.add({
                    title: "Couldn't save change",
                    description: undoErr instanceof Error ? undoErr.message : String(undoErr),
                    type: "error",
                  });
                });
            },
          },
        });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleConfirmDeleteGoal = async () => {
    if (isPending("goal:delete")) return;
    await runWithPending("goal:delete", async () => {
      try {
        await mutate(ECHO_RPC_METHODS.goalsDelete, { goalId: goal.id });
        setDeleteGoalOpen(false);
        toastManager.add({ title: "Goal deleted" });
        if (project) {
          void navigate({
            to: "/echo/projects/$projectId/board",
            params: { projectId: echoProjectId },
          });
        } else {
          void navigate({ to: "/echo" });
        }
      } catch (err) {
        toastManager.add({
          title: "Couldn't delete goal",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleLinkThread = async (input: {
    readonly checkId: GoalCheckId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly role: ThreadLinkRole;
  }) => {
    await runMutation(`link:${input.checkId}`, "Thread linked", () =>
      mutate(ECHO_RPC_METHODS.linksCreate, input),
    );
  };

  const pastDue = goal.status !== "achieved" && isPastDue(goal.dueAt);
  const currentScheduleMatchesPreset = LOOP_SCHEDULE_PRESETS.some(
    (preset) => preset.value === (goal.loopSchedule ?? null),
  );
  const showCustomSchedule =
    customScheduleOpenFor === goal.id || !currentScheduleMatchesPreset;

  const effectiveCronInput =
    cronDraft?.goalId === goal.id ? cronDraft.value : (goal.loopSchedule ?? "");
  const trimmedCronInput = effectiveCronInput.trim();
  const cronValidation = trimmedCronInput ? validateCronExpression(trimmedCronInput) : null;
  const cronChanged = (trimmedCronInput || null) !== (goal.loopSchedule ?? null);
  const canSaveCron =
    !isPending("loop:schedule") &&
    cronChanged &&
    (cronValidation === null || cronValidation.ok);

  const handleSaveCronSchedule = () => {
    if (!canSaveCron) return;
    const next = cronValidation?.ok ? cronValidation.normalized : null;
    setCronDraft(null);
    if (LOOP_SCHEDULE_PRESETS.some((p) => p.value === next)) {
      setCustomScheduleOpenFor(null);
    }
    void runMutation("loop:schedule", "Loop schedule saved", () =>
      mutate(ECHO_RPC_METHODS.goalsUpdate, {
        goalId: goal.id,
        loopSchedule: next,
      }),
    );
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
      <EchoPageHeader
        left={
          <WorkspaceBreadcrumb ariaLabel="Goal path">
            <WorkspaceBreadcrumbItem>
              <button
                type="button"
                className={BREADCRUMB_BUTTON_CLASS}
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
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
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
            ) : goal.status === "paused" ? (
              <Badge variant="warning" size="sm">
                Paused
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

            {goal.status !== "achieved" ? (
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={isPending("goal:status")}
                onClick={() =>
                  void runMutation(
                    "goal:status",
                    goal.status === "paused" ? "Goal resumed" : "Goal paused",
                    () =>
                      mutate(ECHO_RPC_METHODS.goalsUpdate, {
                        goalId: goal.id,
                        status: goal.status === "paused" ? "active" : "paused",
                      }),
                  )
                }
              >
                {goal.status === "paused" ? (
                  <>
                    <PlayIcon className="size-3" />
                    <span>Resume goal</span>
                  </>
                ) : (
                  <>
                    <PauseIcon className="size-3" />
                    <span>Pause goal</span>
                  </>
                )}
              </Button>
            ) : null}

            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label="Goal options"
                    disabled={isPending("goal:delete")}
                  />
                }
              >
                <MoreHorizontalIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end" sideOffset={4} className="w-44">
                <MenuItem
                  onClick={() => {
                    setTitleDraft(goal.title);
                    setEditingGoalId(goal.id);
                  }}
                >
                  <PencilIcon className="size-3.5" />
                  <span>Rename goal</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => setDeleteGoalOpen(true)}>
                  <Trash2Icon className="size-3.5" />
                  <span>Delete goal</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        }
      />

      <ScrollArea
        scrollFade
        focusRing={false}
        viewportTabIndex={-1}
        className="topbar-scroll-fade min-h-0 flex-1"
      >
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
                      disabled={isPending("goal:due")}
                      className={cn(
                        "-ml-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent",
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
                        disabled={isPending("goal:due")}
                        onClick={() => void handleSaveDueDate(null)}
                      >
                        Clear
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button
                      size="xs"
                      disabled={isPending("goal:due") || !dueDraft}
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
                  goal.loopEnabled && goal.status === "active"
                    ? "text-info-foreground"
                    : "text-muted-foreground",
                )}
              >
                <RefreshCwIcon
                  className={cn(
                    "size-3.5",
                    goal.loopEnabled && goal.status === "active"
                      ? "text-info"
                      : "text-muted-foreground/70",
                  )}
                />
                <span>
                  {goal.status === "paused"
                    ? "Paused"
                    : goal.loopEnabled
                      ? goal.loopSchedule
                        ? `Loop on · ${formatLoopScheduleLabel(goal.loopSchedule)}`
                        : "Loop on"
                      : "Loop off"}
                </span>
              </span>

              {goal.status === "achieved" && goal.achievedAt ? (
                <>
                  <span aria-hidden="true" className="text-border">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-success-foreground tabular-nums">
                    <CheckCircle2Icon className="size-3.5 text-success" />
                    <span>
                      Achieved {formatShortDate(goal.achievedAt)} ({relativeTime(goal.achievedAt)})
                    </span>
                  </span>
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
                  disabled={isPending("goal:title") || !titleDraft.trim()}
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
                  className="mt-1 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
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

          {/* Waiting Actions Callout (neutral card rows; kind badge carries color) */}
          {waitingActions.length > 0 ? (
            <section aria-label="Waiting actions" className="space-y-2">
              <h2 className="text-xs font-medium text-muted-foreground">Waiting on you</h2>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {waitingActions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-accent"
                    onClick={() =>
                      void navigate({
                        to: "/echo/actions/$actionId",
                        params: { actionId: action.id },
                      })
                    }
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Badge variant={actionKindBadgeVariant(action.kind)} size="sm">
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
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {proposedChecks.map((check) => {
                  const summary = formatVerifierSummary(check.verifierConfig);
                  const proposalPending = isPending(`proposal:${check.id}`);
                  return (
                    <div
                      key={check.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-sm font-medium text-foreground">{check.text}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {check.decider === "human" ? "Only I can say" : "Echo verifies"}
                          {summary ? ` · ${summary}` : ""}
                          {check.expectedProof ? ` · Proof: ${check.expectedProof}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          disabled={proposalPending}
                          onClick={() =>
                            void runMutation(
                              `proposal:${check.id}`,
                              "Proposed check accepted",
                              () =>
                                mutate(ECHO_RPC_METHODS.checksAcceptProposal, {
                                  checkId: check.id,
                                }),
                            )
                          }
                        >
                          <CheckIcon className="size-3.5" />
                          <span>Accept</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={proposalPending}
                          onClick={() =>
                            void runMutation(
                              `proposal:${check.id}`,
                              "Proposal dismissed",
                              () =>
                                mutate(ECHO_RPC_METHODS.checksDismissProposal, {
                                  checkId: check.id,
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
                  disabled={isPending("checks:verifyAll")}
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
                  const showInlineMarkMet =
                    !check.met && (activity === "waiting_you" || check.decider === "human");
                  const checkPending =
                    isPending(`check:${check.id}`) || isPending("checks:verifyAll");
                  const showActiveStatusLabel =
                    activity !== "open" || (!showInlineMarkMet && !needsCmdApproval);

                  // Subtle 1-line metadata / proof line beneath check title
                  const metaParts: Array<string> = [];
                  if (check.met && check.proofText) {
                    metaParts.push(check.proofText);
                  } else if (!check.met && check.expectedProof) {
                    metaParts.push(`Proof: ${check.expectedProof}`);
                  }
                  if (verifierSummary) {
                    metaParts.push(verifierSummary);
                  }
                  if (check.decider === "human" && !check.met && !check.expectedProof) {
                    metaParts.push("Only I can say");
                  }
                  if (check.met && check.proofAt) {
                    metaParts.push(relativeTime(check.proofAt));
                  }

                  return (
                    <div key={check.id} className="group/check space-y-2 px-4 py-3.5">
                      {/* Clean de-cluttered check row */}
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

                          <div className="min-w-0 flex-1 space-y-0.5">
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
                            {metaParts.length > 0 || check.heldOpen ? (
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                {check.heldOpen ? (
                                  <span className="inline-flex items-center gap-1 font-medium text-warning-foreground">
                                    <LockIcon className="size-3" />
                                    <span>Held open</span>
                                  </span>
                                ) : null}
                                {metaParts.length > 0 ? (
                                  <span className="truncate">{metaParts.join(" · ")}</span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {/* Concise right-aligned state text preserved beside primary action + hover link + ... menu */}
                        <div className="flex shrink-0 items-center gap-2">
                          {showActiveStatusLabel ? (
                            <span
                              className={cn(
                                "text-xs font-medium whitespace-nowrap",
                                activityStateTextClass(activity),
                              )}
                            >
                              {activityLabel(activity)}
                            </span>
                          ) : null}

                          {needsCmdApproval ? (
                            <Button
                              variant="warning-outline"
                              size="xs"
                              disabled={checkPending}
                              onClick={() =>
                                void runMutation(
                                  `check:${check.id}`,
                                  "Command verifier approved",
                                  () =>
                                    mutate(ECHO_RPC_METHODS.checksApproveCommand, {
                                      checkId: check.id,
                                    }),
                                )
                              }
                            >
                              <ShieldAlertIcon className="size-3.5" />
                              <span>Approve command</span>
                            </Button>
                          ) : showInlineMarkMet ? (
                            <Button
                              variant={activity === "waiting_you" ? "default" : "outline"}
                              size="xs"
                              disabled={checkPending}
                              onClick={() =>
                                void runMutation(`check:${check.id}`, "Check marked met", () =>
                                  mutate(ECHO_RPC_METHODS.checksMarkMet, { checkId: check.id }),
                                )
                              }
                            >
                              Mark met
                            </Button>
                          ) : null}

                          <LinkThreadPopover
                            checkId={check.id}
                            existingThreadKeys={existingKeys}
                            threads={linkableThreads}
                            projectMemberKeys={projectMemberKeys}
                            envNames={envNames}
                            disabled={isPending(`link:${check.id}`)}
                            onLink={handleLinkThread}
                          />

                          <Menu>
                            <MenuTrigger
                              render={
                                <Button
                                  variant="ghost-muted"
                                  size="icon-xs"
                                  aria-label={`Options for "${check.text}"`}
                                  disabled={checkPending}
                                />
                              }
                            >
                              <MoreHorizontalIcon className="size-3.5" />
                            </MenuTrigger>
                            <MenuPopup align="end" sideOffset={4} className="w-52">
                              <MenuItem
                                disabled={checkPending}
                                onClick={() => openEditCheckDialog(check)}
                              >
                                <PencilIcon className="size-3.5" />
                                <span>Edit check</span>
                              </MenuItem>

                              {!check.met ? (
                                <MenuItem
                                  disabled={checkPending}
                                  onClick={() => {
                                    setMarkMetTarget(check);
                                    setMarkMetNote("");
                                  }}
                                >
                                  <CheckIcon className="size-3.5" />
                                  <span>Mark met with note…</span>
                                </MenuItem>
                              ) : (
                                <MenuItem
                                  disabled={checkPending}
                                  onClick={() =>
                                    void runMutation(
                                      `check:${check.id}`,
                                      "Marked unmet & held open",
                                      () =>
                                        mutate(ECHO_RPC_METHODS.checksMarkUnmet, {
                                          checkId: check.id,
                                        }),
                                    )
                                  }
                                >
                                  <RotateCcwIcon className="size-3.5" />
                                  <span>Not met after all</span>
                                </MenuItem>
                              )}

                              {check.verifierKind !== "none" ? (
                                <MenuItem
                                  disabled={checkPending}
                                  onClick={() =>
                                    void runMutation(
                                      `check:${check.id}`,
                                      "Verification finished",
                                      () =>
                                        mutate(ECHO_RPC_METHODS.checksVerifyNow, {
                                          checkId: check.id,
                                        }),
                                    )
                                  }
                                >
                                  <RefreshCwIcon className="size-3.5" />
                                  <span>Verify now</span>
                                </MenuItem>
                              ) : null}

                              {check.heldOpen ? (
                                <MenuItem
                                  disabled={checkPending}
                                  onClick={() =>
                                    void runMutation(`check:${check.id}`, "Hold cleared", () =>
                                      mutate(ECHO_RPC_METHODS.checksClearHold, {
                                        checkId: check.id,
                                      }),
                                    )
                                  }
                                >
                                  <LockIcon className="size-3.5" />
                                  <span>Clear hold</span>
                                </MenuItem>
                              ) : null}

                              <MenuSeparator />
                              <MenuItem
                                variant="destructive"
                                disabled={checkPending}
                                onClick={() => void handleRemoveCheck(check)}
                              >
                                <Trash2Icon className="size-3.5" />
                                <span>Remove check</span>
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        </div>
                      </div>

                      {/* Linked threads and suggested links (only rendered when present) */}
                      {linkedLinks.length > 0 || suggestedLinks.length > 0 ? (
                        <div className="space-y-1.5 pl-6">
                          {linkedLinks.map((link) => {
                            const shell = threadShellMap.get(
                              `${link.environmentId}:${link.threadId}`,
                            );
                            const displayTitle = shell
                              ? shell.title.trim() || "Untitled thread"
                              : link.threadId;
                            const linkPending = isPending(`unlink:${link.id}`);
                            return (
                              <div
                                key={link.id}
                                className="group/link flex items-center justify-between gap-2 rounded-lg border border-border bg-muted px-2.5 py-1.5 text-xs transition-colors hover:bg-accent"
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
                                      "truncate font-medium text-foreground group-hover/link:underline",
                                      !shell && "font-mono text-2xs",
                                    )}
                                  >
                                    {displayTitle}
                                  </span>
                                  {link.role === "proof" ? (
                                    <Badge variant="outline" size="sm">
                                      Proof
                                    </Badge>
                                  ) : null}
                                </button>
                                <Button
                                  variant="ghost-muted"
                                  size="xs"
                                  disabled={linkPending}
                                  className="h-5 px-1.5 text-2xs opacity-0 transition-opacity group-hover/link:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                                  onClick={() =>
                                    void runMutation(`unlink:${link.id}`, "Thread unlinked", () =>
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
                            const shell = threadShellMap.get(
                              `${link.environmentId}:${link.threadId}`,
                            );
                            const displayTitle = shell
                              ? shell.title.trim() || "Untitled thread"
                              : link.threadId;
                            const suggestPending = isPending(`suggest:${link.id}`);
                            return (
                              <div
                                key={link.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted px-2.5 py-1.5 text-xs"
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
                                      !shell && "font-mono text-2xs",
                                    )}
                                  >
                                    {displayTitle}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    size="xs"
                                    disabled={suggestPending}
                                    onClick={() =>
                                      void runMutation(
                                        `suggest:${link.id}`,
                                        "Thread link accepted",
                                        () =>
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
                                    disabled={suggestPending}
                                    onClick={() =>
                                      void runMutation(
                                        `suggest:${link.id}`,
                                        "Suggestion dismissed",
                                        () =>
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
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}

              {/* Crisp 1-line Add a check bar — expands verifier config ONLY via SlidersHorizontal button */}
              <div className="space-y-3 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Input
                    placeholder='Add a check (e.g. "PR #42 merged and CI green")...'
                    value={newCheckText}
                    onChange={(e) => setNewCheckText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSubmitNewCheck && !isPending("check:create")) {
                        e.preventDefault();
                        void handleAddCheck();
                      }
                    }}
                  />
                  <Button
                    variant={showAddConfig ? "secondary" : "ghost-muted"}
                    size="icon-sm"
                    aria-label="Configure automated verifier"
                    aria-expanded={showAddConfig}
                    onClick={() => setShowAddConfig((v) => !v)}
                  >
                    <SlidersHorizontalIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    disabled={!canSubmitNewCheck || isPending("check:create")}
                    onClick={() => void handleAddCheck()}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>Add</span>
                  </Button>
                </div>

                {showAddConfig ? (
                  <div className="rounded-lg border border-border bg-muted p-3">
                    <VerifierFieldsForm
                      idPrefix="echo-add-check"
                      value={addFields}
                      targetOptions={targetOptions}
                      validationError={
                        !addVerifierDraftResult.ok && newCheckText.trim().length > 0
                          ? addVerifierDraftResult.error
                          : null
                      }
                      onChange={setAddFields}
                    />
                  </div>
                ) : null}
              </div>
            </div>

            {/* Achieved / Close Mode Row (includes Mark as achieved / Reopen action) */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-muted-foreground">Achieved</span>
                <ToggleGroup
                  variant="segmented"
                  value={[goal.closeMode]}
                  disabled={isPending("goal:closeMode")}
                  onValueChange={(vals) => {
                    const next = vals[0] as GoalCloseMode | undefined;
                    if (!next || next === goal.closeMode) return;
                    void runMutation("goal:closeMode", "Close mode updated", () =>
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

              {goal.status === "achieved" ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={isPending("goal:achieve")}
                  onClick={() =>
                    void runMutation("goal:achieve", "Goal reopened", () =>
                      mutate(ECHO_RPC_METHODS.goalsReopen, { goalId: goal.id }),
                    )
                  }
                >
                  Reopen
                </Button>
              ) : goal.closeMode !== "standing" ? (
                <Button
                  variant={
                    progress.total > 0 && progress.met === progress.total ? "default" : "outline"
                  }
                  size="xs"
                  disabled={isPending("goal:achieve")}
                  onClick={() =>
                    void runMutation("goal:achieve", "Goal marked as achieved", () =>
                      mutate(ECHO_RPC_METHODS.goalsAchieve, { goalId: goal.id }),
                    )
                  }
                >
                  Mark as achieved
                </Button>
              ) : null}
            </div>
          </section>

          {/* Continuous Loop Card (neutral SettingsGroup; only loop icon gets text-info when enabled) */}
          <section className="space-y-2">
            <h2 className="text-xs font-medium text-muted-foreground">Continuous loop</h2>
            <SettingsGroup className="bg-card">
              <div className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
                    {goal.loopEnabled ? (
                      <RefreshCwIcon className="size-4 text-info" />
                    ) : (
                      <PauseIcon className="size-4 text-muted-foreground" />
                    )}
                  </span>
                  <div className="min-w-0 space-y-0.5">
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
                <div className="flex shrink-0 items-center gap-2.5">
                  {goal.status === "active" && goal.loopEnabled ? (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={isPending("loop:runNow")}
                      onClick={() => void handleRunLoopNow()}
                    >
                      <PlayIcon className="size-3" />
                      <span>Run now</span>
                    </Button>
                  ) : null}
                  <Switch
                    checked={goal.loopEnabled}
                    disabled={isPending("loop:toggle")}
                    aria-label="Toggle continuous loop"
                    onCheckedChange={(checked) =>
                      void runMutation(
                        "loop:toggle",
                        checked ? "Loop enabled" : "Loop paused",
                        () =>
                          mutate(ECHO_RPC_METHODS.goalsUpdate, {
                            goalId: goal.id,
                            loopEnabled: Boolean(checked),
                          }),
                      )
                    }
                  />
                </div>
              </div>

              {goal.loopEnabled ? (
                <div className="space-y-3 px-4 py-3">
                  <ToggleGroup
                    variant="segmented"
                    className="flex-wrap"
                    value={[
                      showCustomSchedule ? "__custom__" : (goal.loopSchedule ?? "__events__"),
                    ]}
                    disabled={isPending("loop:schedule")}
                    onValueChange={(vals) => {
                      const next = vals[0];
                      if (!next) return;
                      if (next === "__custom__") {
                        setCustomScheduleOpenFor(goal.id);
                        return;
                      }
                      const preset = LOOP_SCHEDULE_PRESETS.find(
                        (p) => (p.value ?? "__events__") === next,
                      );
                      if (!preset) return;
                      setCronDraft(null);
                      setCustomScheduleOpenFor(null);
                      void runMutation(
                        "loop:schedule",
                        `Loop schedule: ${preset.label}`,
                        () =>
                          mutate(ECHO_RPC_METHODS.goalsUpdate, {
                            goalId: goal.id,
                            loopSchedule: preset.value,
                          }),
                      );
                    }}
                  >
                    {LOOP_SCHEDULE_PRESETS.map((preset) => (
                      <Toggle key={preset.label} value={preset.value ?? "__events__"}>
                        {preset.label}
                      </Toggle>
                    ))}
                    <Toggle value="__custom__">Custom…</Toggle>
                  </ToggleGroup>

                  {showCustomSchedule ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <Input
                          size="compact"
                          font="mono"
                          aria-label="Custom cron schedule"
                          aria-invalid={cronValidation !== null && !cronValidation.ok}
                          placeholder="Custom 5-field cron (e.g. */30 * * * *)"
                          value={effectiveCronInput}
                          onChange={(e) =>
                            setCronDraft({ goalId: goal.id, value: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && canSaveCron) {
                              e.preventDefault();
                              handleSaveCronSchedule();
                            }
                          }}
                        />
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={!canSaveCron}
                          onClick={handleSaveCronSchedule}
                        >
                          Save schedule
                        </Button>
                      </div>

                      {cronValidation !== null ? (
                        cronValidation.ok ? (
                          <p className="text-2xs text-muted-foreground">
                            Schedule preview:{" "}
                            <span className="font-medium text-foreground">
                              {cronValidation.summary}
                            </span>
                          </p>
                        ) : (
                          <p className="text-2xs text-destructive-foreground">
                            {cronValidation.error}
                          </p>
                        )
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </SettingsGroup>
          </section>

          {/* What the loop did */}
          <section className="space-y-2">
            <h2 className="text-xs font-medium text-muted-foreground">What the loop did</h2>
            <div className="rounded-xl border border-border bg-card">
              {loopRuns.length === 0 ? (
                <p className="px-4 py-4 text-xs text-muted-foreground">
                  The loop hasn&apos;t run yet.
                </p>
              ) : (
                <ol className="divide-y divide-border/70">
                  {loopRuns.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-baseline gap-3 px-4 py-2.5 text-xs"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 translate-y-[-1px] rounded-full",
                          entry.tone === "success"
                            ? "bg-success"
                            : entry.tone === "error"
                              ? "bg-destructive"
                              : entry.tone === "info"
                                ? "bg-info"
                                : "bg-muted-foreground/50",
                        )}
                      />
                      <time className="min-w-18 shrink-0 whitespace-nowrap text-2xs text-muted-foreground tabular-nums">
                        {relativeTime(entry.at)}
                      </time>
                      <span className="min-w-0 flex-1 leading-relaxed text-foreground/90">
                        {entry.text}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>
        </div>
      </ScrollArea>

      {/* Edit Check Dialog */}
      <Dialog
        open={editingCheck !== null}
        onOpenChange={(open) => {
          if (!open) setEditingCheck(null);
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit check</DialogTitle>
            <DialogDescription>
              Update what must be true and how this check is verified.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveEditCheck();
            }}
          >
            <DialogPanel>
              <div className="space-y-1.5">
                <Label
                  htmlFor="echo-edit-check-text"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Check
                </Label>
                <Input
                  id="echo-edit-check-text"
                  autoFocus
                  value={editCheckText}
                  onChange={(e) => setEditCheckText(e.target.value)}
                />
              </div>

              <VerifierFieldsForm
                idPrefix="echo-edit-check"
                value={editFields}
                targetOptions={targetOptions}
                validationError={!editVerifierDraftResult.ok ? editVerifierDraftResult.error : null}
                onChange={setEditFields}
              />
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
              <Button
                type="submit"
                disabled={
                  !canSaveEditCheck ||
                  (editingCheck !== null && isPending(`check:${editingCheck.id}`))
                }
              >
                Save check
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Mark Met with Proof Note Dialog */}
      <Dialog
        open={markMetTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setMarkMetTarget(null);
            setMarkMetNote("");
          }
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark check as met</DialogTitle>
            <DialogDescription>{markMetTarget?.text}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirmMarkMetWithNote();
            }}
          >
            <DialogPanel>
              <div className="space-y-1.5">
                <Label
                  htmlFor="echo-mark-met-note"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Proof note (optional)
                </Label>
                <Textarea
                  id="echo-mark-met-note"
                  autoFocus
                  rows={3}
                  placeholder={
                    markMetTarget?.expectedProof
                      ? `Expected proof: ${markMetTarget.expectedProof}`
                      : "Record what verified this check (link, commit, test result)..."
                  }
                  value={markMetNote}
                  onChange={(e) => setMarkMetNote(e.target.value)}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
              <Button
                type="submit"
                disabled={markMetTarget !== null && isPending(`check:${markMetTarget.id}`)}
              >
                Mark met
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Delete Goal Confirmation Dialog */}
      <AlertDialog open={deleteGoalOpen} onOpenChange={setDeleteGoalOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{goal.title}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes this goal and its checks from Echo. Linked worker threads and
              git branches remain untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button variant="outline" disabled={isPending("goal:delete")} />}
            >
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={isPending("goal:delete")}
              onClick={() => void handleConfirmDeleteGoal()}
            >
              Delete goal
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}
