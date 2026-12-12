import { managedThreadKey } from "@echo/client-runtime/sync";
import { useOpenAction } from "../actions/useActionOrigin";
import { selectActionsForCheck, selectOpenActions } from "@echo/client-runtime/state/actions";
import {
  deriveCheckActivity,
  selectCheckLinks,
  selectGoalChecks,
  selectGoalProgress,
} from "@echo/client-runtime/state/goals";
import { selectSpaceProjects } from "@echo/client-runtime/state/spaces";
import {
  ECHO_RPC_METHODS,
  type Action,
  type CheckDecider,
  type DerivedCheckActivity,
  type SpaceId,
  type EnvironmentId,
  type Goal,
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
  HistoryIcon,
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
  SlidersHorizontalIcon,
  SparklesIcon,
  TargetIcon,
  Trash2Icon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import {
  GoalMeter,
  formatShortDate,
  isPastDue,
  relativeTime,
} from "../components/EchoBrand";
import { PageHeader } from "../components/PageHeader";
import { Breadcrumb } from "../components/WorkspacePath";
import { useEcho } from "../EchoProvider";
import { internalThreadPredicate } from "../sidebar/scope";
import { projectKey } from "../sidebar/workspaces";
import { threadRouteState } from "../sidebar/threadRouteState";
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
  InlineButton,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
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
  SettingsSection,
  SharedTooltipTrigger,
  SidebarInset,
  Skeleton,
  Spinner,
  Switch,
  Textarea,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
  useT3Projects,
  useT3ThreadShells,
} from "../t3";
import { CommandEditor, CommandApproval, LastCommandRun } from "./CommandCheck";
import { GoalDueDatePicker } from "./GoalDueDatePicker";
import {
  type CommandFields,
  LOOP_SCHEDULE_PRESETS,
  activityLabel,
  buildThreadStatusMap,
  buildVerifierConfigDraft,
  deriveGoalLoopRuns,
  formatActivityBreakdown,
  formatLoopScheduleLabel,
  formatVerifierSummary,
  latestVerifiedTimestamp,
  validateCronExpression,
} from "./GoalView.logic";

const ORCHESTRATOR_WORKSPACE_SEGMENT = /(?:^|[\\/])(?:orchestrators|widget-builders)(?:[\\/]|$)/i;

const CLOSE_MODES = [
  { value: "all_checks", label: "When every check is met" },
  { value: "manual", label: "When I say" },
  { value: "standing", label: "Standing" },
] as const satisfies readonly { value: GoalCloseMode; label: string }[];

const SCHEDULE_OPTIONS = [
  ...LOOP_SCHEDULE_PRESETS.map(({ value, label }) => ({ value: value ?? "__events__", label })),
  { value: "__custom__", label: "Custom…" },
];

// Keep each set of choices on one row, even in a narrow split pane.
function GoalOptions<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { value: Value; label: string }[];
  readonly disabled: boolean;
  readonly onChange: (value: Value) => void;
}) {
  const change = (next: string | null | undefined) => {
    const option = options.find((entry) => entry.value === next);
    if (option && option.value !== value) onChange(option.value);
  };
  return (
    <>
      <Select value={value} disabled={disabled} onValueChange={change}>
        <SelectTrigger aria-label={label} size="sm" className="min-w-0 @min-[34rem]/goal:hidden">
          <SelectValue>{options.find((entry) => entry.value === value)?.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <ToggleGroup
        aria-label={label}
        variant="segmented"
        className="hidden @min-[34rem]/goal:flex"
        value={[value]}
        disabled={disabled}
        onValueChange={(values) => change(values[0])}
      >
        {options.map((option) => (
          <Toggle key={option.value} value={option.value}>{option.label}</Toggle>
        ))}
      </ToggleGroup>
    </>
  );
}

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

interface VerifierFieldsState extends CommandFields {
  readonly decider: CheckDecider;
  readonly verifierKind: VerifierKind;
  readonly targetKey: string | null;
  readonly prNumber: string;
  readonly branch: string;
  readonly repository: string;
  readonly relativePath: string;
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
    commandMode: "exec",
    executable: "",
    args: [],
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
    targetKey: cfg.kind === "none" ? null : projectKey(cfg.environmentId, cfg.projectId),
    prNumber: "",
    branch: "",
    repository: "",
    relativePath: "",
    commandMode: "exec",
    executable: "",
    args: [],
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
        commandMode: cfg.mode,
        ...(cfg.mode === "shell"
          ? { command: cfg.command }
          : { executable: cfg.executable, args: cfg.args.map((value, id) => ({ id, value })) }),
        timeoutMs: cfg.timeoutMs,
      };
  }
}

const GOAL_CONTENT_CLASS =
  "@container/goal mx-auto max-w-[840px] space-y-7 px-4 pt-6 pb-20 wrap-anywhere sm:px-10 sm:pt-8";

function GoalViewSkeleton() {
  return (
    <div className={GOAL_CONTENT_CLASS}>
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
  const effectiveTarget = value.targetKey
    ? targetOptions.find((o) => o.key === value.targetKey)
    : targetOptions[0];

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
            <Toggle value="human" variant="segmented" size="segmented">
              Only I can say
            </Toggle>
            <Toggle value="echo" variant="segmented" size="segmented">
              Echo verifies
            </Toggle>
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
                No repositories available yet. Link a repository to this space to enable automated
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
        <CommandEditor
          idPrefix={idPrefix}
          value={value}
          onChange={(changes) => onChange({ ...value, ...changes })}
        />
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
  spaceMemberKeys,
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
  readonly spaceMemberKeys: ReadonlySet<string>;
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
      if (existingThreadKeys.has(managedThreadKey(t.environmentId, t.id))) return false;
      if (!query) return true;
      const title = t.title.toLowerCase();
      const branch = (t.branch ?? "").toLowerCase();
      return title.includes(query) || branch.includes(query);
    })
    .sort((a, b) => {
      const aIn = spaceMemberKeys.has(projectKey(a.environmentId, a.projectId)) ? 0 : 1;
      const bIn = spaceMemberKeys.has(projectKey(b.environmentId, b.projectId)) ? 0 : 1;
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
                  "transition-opacity focus-visible:opacity-100 pointer-coarse:opacity-100 @max-[30rem]/goal:opacity-100",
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
            <Toggle value="works_for" variant="segmented" size="segmented">
              Works for
            </Toggle>
            <Toggle value="proof" variant="segmented" size="segmented">
              Proof
            </Toggle>
          </ToggleGroup>
        </div>

        <Input
          size="compact"
          placeholder="Filter threads…"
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
              const inSpace = spaceMemberKeys.has(projectKey(thread.environmentId, thread.projectId));
              const envName = envNames.get(thread.environmentId);
              return (
                <Button
                  key={managedThreadKey(thread.environmentId, thread.id)}
                  variant="ghost"
                  size="sm-multiline"
                  disabled={disabled}
                  className="w-full justify-between px-2 py-1.5 text-left text-xs font-normal"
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
                    {!inSpace ? <span>Other repo</span> : null}
                    {envName && envNames.size > 1 ? <span>· {envName}</span> : null}
                  </span>
                </Button>
              );
            })
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function GoalView({
  spaceId,
  goalId,
}: {
  readonly spaceId: SpaceId;
  readonly goalId: GoalId;
}) {
  const { state, isInitialLoading: isLoading, mutate } = useEcho();
  const openAction = useOpenAction();
  const navigate = useNavigate();
  const t3Threads = useT3ThreadShells();
  const t3Projects = useT3Projects();

  // Per-item pending keys eliminate page-wide disable flicker
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  // Title inline rename state (scoped to current goalId)
  const [editingGoalId, setEditingGoalId] = useState<GoalId | null>(null);
  const [titleDraft, setTitleDraft] = useState("");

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

  const space = state.spaces.get(spaceId) ?? null;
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
        <PageHeader
          space={space}
          left={
            <Breadcrumb ariaLabel="Goal path" space={space ?? undefined} label="Goal" icon={<TargetIcon />} />
          }
        />
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="min-h-0 flex-1"
        >
          <GoalViewSkeleton />
        </ScrollArea>
      </SidebarInset>
    );
  }

  if (!goal) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <PageHeader
          space={space}
          left={
            <Breadcrumb ariaLabel="Goal path" space={space ?? undefined} label="Goal" icon={<TargetIcon />} />
          }
        />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Goal not found</EmptyTitle>
            <EmptyDescription>
              This goal may have been removed or belongs to another space.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              space
                ? void navigate({
                    to: "/echo/spaces/$spaceId",
                    params: { spaceId: spaceId },
                  })
                : void navigate({ to: "/echo" })
            }
          >
            Back to {space ? space.name : "Root"}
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
  const isInternalThread = internalThreadPredicate(state);
  const orchestratorProjectKeys = new Set<string>();

  const threadShellMap = new Map<string, (typeof t3Threads)[number]>();
  const linkableThreads: Array<(typeof t3Threads)[number]> = [];
  for (const shell of t3Threads) {
    threadShellMap.set(managedThreadKey(shell.environmentId, shell.id), shell);
    if (isInternalThread(shell)) {
      orchestratorProjectKeys.add(projectKey(shell.environmentId, shell.projectId));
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

  const waitingActions = selectOpenActions(state).filter(
    (action) => action.checkId && state.checks.get(action.checkId)?.goalId === goal.id,
  );

  const latestVerifiedAt = latestVerifiedTimestamp(activeChecks);
  const verifiableChecks = activeChecks.filter((c) => c.verifierKind !== "none");

  const loopRuns = deriveGoalLoopRuns({
    goal,
    checks: allChecks,
    wakes: state.wakes.values(),
    recentActivity: state.recentActivity,
  });

  // Resolve target repository options for structured verifier creation/editing
  const spaceMembers = selectSpaceProjects(state, spaceId);
  const spaceMemberKeys = new Set(
    spaceMembers.map((m) => projectKey(m.project.environmentId, m.project.projectId)),
  );
  const t3ProjectLookup = new Map<string, (typeof t3Projects)[number]>();
  for (const tp of t3Projects) {
    t3ProjectLookup.set(projectKey(tp.environmentId, tp.id), tp);
  }

  const targetOptions: Array<TargetRepoOption> = [];
  const seenTargets = new Set<string>();
  for (const member of spaceMembers) {
    const key = projectKey(member.project.environmentId, member.project.projectId);
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    const tp = t3ProjectLookup.get(key);
    const envLabel = envNames.get(member.project.environmentId);
    const baseLabel = tp?.title ?? member.project.projectId;
    targetOptions.push({
      key,
      environmentId: member.project.environmentId,
      projectId: member.project.projectId,
      label: envLabel && envNames.size > 1 ? `${baseLabel} · ${envLabel}` : baseLabel,
      isMember: true,
    });
  }
  if (targetOptions.length === 0) {
    for (const tp of t3Projects) {
      if (tp.archivedAt != null) continue;
      const key = projectKey(tp.environmentId, tp.id);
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
    const target = fields.targetKey
      ? targetOptions.find((o) => o.key === fields.targetKey)
      : targetOptions[0];
    if (fields.verifierKind === "command" && target && state.environments.get(target.environmentId)?.role !== "master") {
      return { ok: false, error: "Commands run on the Master. Select a Master repository or use a CI verifier." } as const;
    }
    return buildVerifierConfigDraft({
      kind: fields.verifierKind,
      environmentId: target?.environmentId ?? null,
      projectId: target?.projectId ?? null,
      pullRequestNumber: fields.prNumber,
      branch: fields.branch,
      repository: fields.repository,
      relativePath: fields.relativePath,
      commandMode: fields.commandMode,
      executable: fields.executable,
      args: fields.args,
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

  const handleSaveDueDate = async (dueAt: Goal["dueAt"]) => {
    await mutate(ECHO_RPC_METHODS.goalsUpdate, { goalId: goal.id, dueAt });
    toastManager.add({ title: dueAt ? "Due date updated" : "Due date cleared" });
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
        if (space) {
          void navigate({
            to: "/echo/spaces/$spaceId/board",
            params: { spaceId: spaceId },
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
      <PageHeader
        space={space}
        left={
          <Breadcrumb ariaLabel="Goal path" space={space ?? undefined} label={goal.title} icon={<TargetIcon />} />
        }
        right={
          <div className="flex items-center gap-1">
            {editingTitle ? (
              <>
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Delete goal"
                      disabled={isPending("goal:delete")}
                      className="hover:text-destructive-foreground"
                      onClick={() => setDeleteGoalOpen(true)}
                    />
                  }
                  label="Delete goal"
                  side="bottom"
                >
                  <Trash2Icon className="size-4" />
                </SharedTooltipTrigger>

                <Button
                  size="sm"
                  disabled={isPending("goal:title") || !titleDraft.trim()}
                  onClick={() => void handleSaveTitle()}
                >
                  Done
                </Button>
              </>
            ) : (
              <>
                {goal.status !== "achieved" ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        aria-label={goal.status === "paused" ? "Resume goal" : "Pause goal"}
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
                      />
                    }
                    label={goal.status === "paused" ? "Resume goal" : "Pause goal"}
                    side="bottom"
                  >
                    {goal.status === "paused" ? (
                      <PlayIcon className="size-4" />
                    ) : (
                      <PauseIcon className="size-4" />
                    )}
                  </SharedTooltipTrigger>
                ) : null}

                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-sm"
                      aria-label="Edit goal"
                      onClick={() => {
                        setTitleDraft(goal.title);
                        setEditingGoalId(goal.id);
                      }}
                    />
                  }
                  label="Edit goal"
                  side="bottom"
                >
                  <PencilIcon className="size-4" />
                </SharedTooltipTrigger>
              </>
            )}
          </div>
        }
      />

      <ScrollArea
        scrollFade
        focusRing={false}
        viewportTabIndex={-1}
        className="min-h-0 flex-1"
      >
        <div data-echo-goal-content="" className={GOAL_CONTENT_CLASS}>
          {/* Header block: facts strip, editable H1 title, progress meter */}
          <header className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <GoalDueDatePicker
                key={goal.id}
                variant="inline"
                overdue={pastDue}
                value={goal.dueAt}
                onChange={handleSaveDueDate}
              />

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
                  size="sm"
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
              <h1 className="text-2xl leading-[1.16] font-semibold tracking-[-0.024em] text-balance text-foreground sm:text-[30px]">
                {goal.title}
              </h1>
            )}

            {/* Progress Meter Row */}
            {goal.closeMode === "standing" ? (
              <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                <RefreshCwIcon className="size-3.5 text-muted-foreground" />
                <span>Standing goal: kept true continuously</span>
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

          {/* Waiting Actions Callout (neutral SettingsSection; kind badge carries color) */}
          {waitingActions.length > 0 ? (
            <SettingsSection title="Waiting on you" aria-label="Waiting actions">
              {waitingActions.map((action) => (
                <Button
                  key={action.id}
                  variant="ghost"
                  size="multiline"
                  className="w-full justify-between rounded-none border-0 px-4 py-2.5 text-left font-normal first:rounded-t-xl last:rounded-b-xl before:rounded-none"
                  onClick={() =>
                    openAction(action.id, { spaceId, collection: { kind: "goal", goalId } })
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
                </Button>
              ))}
            </SettingsSection>
          ) : null}

          {/* Proposed Checks Banner */}
          {proposedChecks.length > 0 ? (
            <SettingsSection
              title={`Proposed checks (${proposedChecks.length})`}
              icon={<SparklesIcon className="size-4 text-info" />}
              aria-label="Proposed checks"
            >
              {proposedChecks.map((check) => {
                const summary = formatVerifierSummary(check.verifierConfig);
                const proposalPending = isPending(`proposal:${check.id}`);
                return (
                  <div
                    key={check.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-[1_1_12rem] space-y-0.5">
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
            </SettingsSection>
          ) : null}

          {/* Checks Section ("Done when") */}
          <div className="space-y-3">
            <SettingsSection
              title="Done when"
              titleAction={
                latestVerifiedAt ? (
                  <span className="ml-1.5 text-xs text-muted-foreground/80 tabular-nums">
                    Last verified {relativeTime(latestVerifiedAt)}
                  </span>
                ) : null
              }
              headerAction={
                verifiableChecks.length > 0 ? (
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    disabled={isPending("checks:verifyAll")}
                    onClick={() => void handleVerifyAll()}
                  >
                    <RefreshCwIcon className="size-3.5" />
                    <span>Verify all</span>
                  </Button>
                ) : null
              }
            >
              {activeChecks.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  No checks yet. Add the first condition that must be true below.
                </div>
              ) : (
                activeChecks.map((check: GoalCheck) => {
                  const activity = deriveCheckActivity(state, check, threadStatusMap);
                  const links = selectCheckLinks(state, check.id);
                  const pastCheckActions = selectActionsForCheck(state, check.id)
                    .filter((a) => a.status !== "open")
                    .slice(0, 3);
                  const linkedLinks = links.filter((l) => l.status === "linked");
                  const suggestedLinks = links.filter((l) => l.status === "suggested");
                  const existingKeys = new Set(
                    links.map((l) => managedThreadKey(l.environmentId, l.threadId)),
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
                      <div data-goal-check-row="" className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                        <div className="flex min-w-0 flex-[1_1_14rem] items-start gap-2.5">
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

                        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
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

                          {needsCmdApproval && check.verifierConfig.kind === "command" ? (
                            <CommandApproval
                              config={check.verifierConfig}
                              project={t3ProjectLookup.get(projectKey(check.verifierConfig.environmentId, check.verifierConfig.projectId))}
                              environment={envNames.get(check.verifierConfig.environmentId)}
                              disabled={checkPending}
                              onApprove={(verifierConfig) =>
                                void runMutation(
                                  `check:${check.id}`,
                                  "Command verifier approved",
                                  () => mutate(ECHO_RPC_METHODS.checksApproveCommand, {
                                    checkId: check.id,
                                    verifierConfig,
                                  }),
                                )
                              }
                            />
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
                            spaceMemberKeys={spaceMemberKeys}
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

                      {check.lastCommandResult && (
                        <LastCommandRun result={check.lastCommandResult} at={check.lastVerifiedAt} />
                      )}

                      {/* Linked threads, suggested links, and past decisions */}
                      {linkedLinks.length > 0 ||
                      suggestedLinks.length > 0 ||
                      pastCheckActions.length > 0 ? (
                        <div className="space-y-1.5 pl-6">
                          {pastCheckActions.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {pastCheckActions.map((act) => (
                                <button
                                  key={act.id}
                                  type="button"
                                  onClick={() =>
                                    openAction(act.id, { spaceId, collection: { kind: "goal", goalId } })
                                  }
                                  className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-card/60 px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                                >
                                  <HistoryIcon className="size-3 shrink-0" />
                                  <span className="truncate">{act.ask}</span>
                                  <span className="shrink-0 opacity-75">
                                    {act.status === "snoozed"
                                      ? "Snoozed"
                                      : act.resolvedBy === "echo"
                                        ? "By Echo"
                                        : act.status === "dismissed"
                                          ? "Dismissed"
                                          : "By you"}
                                  </span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                          {linkedLinks.map((link) => {
                            const shell = threadShellMap.get(
                              managedThreadKey(link.environmentId, link.threadId),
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
                                <InlineButton
                                  className="min-w-0 flex-1 justify-start gap-2 text-left text-xs hover:no-underline"
                                  onClick={() =>
                                    void navigate({
                                      to: "/$environmentId/$threadId",
                                      state: threadRouteState(spaceId),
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
                                </InlineButton>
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
                              managedThreadKey(link.environmentId, link.threadId),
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
                                <InlineButton
                                  className="min-w-0 flex-1 justify-start gap-1.5 text-left text-xs"
                                  onClick={() =>
                                    void navigate({
                                      to: "/$environmentId/$threadId",
                                      state: threadRouteState(spaceId),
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
                                </InlineButton>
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

              <div className="space-y-3 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Input
                    size="compact"
                    aria-label="Add a check"
                    placeholder="Add a check…"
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
                    size="compact"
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
            </SettingsSection>

            {/* Achieved / Close Mode Row (includes Mark as achieved / Reopen action) */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-3 sm:px-4">
              <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 @min-[34rem]/goal:w-auto">
                <span className="text-xs font-medium text-muted-foreground">Achieved</span>
                <GoalOptions
                  label="Goal completion"
                  options={CLOSE_MODES}
                  value={goal.closeMode}
                  disabled={isPending("goal:closeMode")}
                  onChange={(next) => {
                    void runMutation("goal:closeMode", "Close mode updated", () =>
                      mutate(ECHO_RPC_METHODS.goalsUpdate, {
                        goalId: goal.id,
                        closeMode: next,
                      }),
                    );
                  }}
                />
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
          </div>

          {/* Continuous Loop Card (neutral SettingsSection; only loop icon gets text-info when enabled) */}
          <SettingsSection title="Continuous loop">
            <div className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5">
              <div className="flex min-w-0 flex-[1_1_14rem] items-start gap-3">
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
              <div className="ms-auto flex shrink-0 items-center gap-2.5">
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
                <GoalOptions
                  label="Loop schedule"
                  options={SCHEDULE_OPTIONS}
                  value={showCustomSchedule ? "__custom__" : (goal.loopSchedule ?? "__events__")}
                  disabled={isPending("loop:schedule")}
                  onChange={(next) => {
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
                />

                {showCustomSchedule ? (
                  <div className="space-y-1.5">
                    <div className="flex flex-col items-end gap-2 @min-[26rem]/goal:flex-row @min-[26rem]/goal:items-center">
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
                        size="compact"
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
          </SettingsSection>

          {/* What the loop did */}
          <SettingsSection title="What the loop did">
            {loopRuns.length === 0 ? (
              <p className="px-4 py-4 text-xs text-muted-foreground">
                The loop hasn&apos;t run yet.
              </p>
            ) : (
              <ol className="divide-y divide-border/50">
                {loopRuns.map((entry) => (
                  <li
                    key={entry.id}
                    className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-xs @min-[26rem]/goal:grid-cols-[auto_auto_1fr]"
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
                    <span className="col-start-2 min-w-0 leading-relaxed text-foreground/90 @min-[26rem]/goal:col-start-3">
                      {entry.text}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </SettingsSection>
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
          <DialogPanel>
            <form
              id="echo-edit-check-form"
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveEditCheck();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="echo-edit-check-text">Check</Label>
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
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
            <Button
              type="submit"
              form="echo-edit-check-form"
              disabled={
                !canSaveEditCheck ||
                (editingCheck !== null && isPending(`check:${editingCheck.id}`))
              }
            >
              Save check
            </Button>
          </DialogFooter>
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
          <DialogPanel>
            <form
              id="echo-mark-met-form"
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleConfirmMarkMetWithNote();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="echo-mark-met-note">Proof note (optional)</Label>
                <Textarea
                  id="echo-mark-met-note"
                  autoFocus
                  rows={3}
                  placeholder={
                    markMetTarget?.expectedProof
                      ? `Expected proof: ${markMetTarget.expectedProof}`
                      : "Record what verified this check (link, commit, test result)…"
                  }
                  value={markMetNote}
                  onChange={(e) => setMarkMetNote(e.target.value)}
                />
              </div>
            </form>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline">Cancel</Button>} />
            <Button
              type="submit"
              form="echo-mark-met-form"
              disabled={markMetTarget !== null && isPending(`check:${markMetTarget.id}`)}
            >
              Mark met
            </Button>
          </DialogFooter>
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
