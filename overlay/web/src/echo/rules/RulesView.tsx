import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import {
  selectProjectPolicy,
  selectProjectRules,
} from "@echo/client-runtime/state/policy";
import {
  DEFAULT_PROJECT_BUDGETS,
  ECHO_RPC_METHODS,
  type EchoProjectId,
  type EnvironmentId,
  type FleetEnvironment,
  type LandingMode,
  type ProjectBudgets,
  type ProjectPolicyPatch,
  type RuntimeMode,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  LockIcon,
  PlusIcon,
  RotateCcwIcon,
  ServerIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { ProjectMonogram, relativeTime } from "../components/EchoBrand";
import { EchoPageHeader } from "../components/EchoPageHeader";
import { useEcho } from "../EchoProvider";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  ScrollArea,
  SidebarInset,
  Switch,
  Toggle,
  ToggleGroup,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  toastManager,
} from "../t3";

const RUNTIME_MODE_OPTIONS: ReadonlyArray<{
  readonly value: RuntimeMode;
  readonly label: string;
}> = [
  { value: "approval-required", label: "Supervised" },
  { value: "auto-accept-edits", label: "Auto-accept edits" },
  { value: "auto", label: "Auto" },
  { value: "full-access", label: "Full access" },
];

const BUDGET_FIELDS: ReadonlyArray<{
  readonly key:
    | "orchestratorRunsPerHour"
    | "orchestratorRunsPerDay"
    | "maxAutoFollowUpsWithoutProgress"
    | "maxToolCallsPerRun";
  readonly label: string;
  readonly hint: string;
  readonly min: number;
  readonly max: number;
}> = [
  {
    key: "orchestratorRunsPerHour",
    label: "Wakes / hour",
    hint: "Hourly cap",
    min: 1,
    max: 240,
  },
  {
    key: "orchestratorRunsPerDay",
    label: "Wakes / day",
    hint: "Daily cap",
    min: 1,
    max: 2000,
  },
  {
    key: "maxAutoFollowUpsWithoutProgress",
    label: "Follow-ups cap",
    hint: "Without progress",
    min: 1,
    max: 25,
  },
  {
    key: "maxToolCallsPerRun",
    label: "Tool calls / wake",
    hint: "Per run cap",
    min: 1,
    max: 250,
  },
];

function PolicyNumberStepper({
  id,
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  disabled = false,
  className,
  onCommit,
}: {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onCommit: (next: number) => void;
}) {
  const [edit, setEdit] = useState<{ readonly base: number; readonly val: number | null } | null>(
    null,
  );
  const displayValue = edit && edit.base === value ? edit.val : value;

  return (
    <NumberField
      id={id}
      size="sm"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={displayValue}
      onValueChange={(next) => {
        setEdit({ base: value, val: next });
      }}
      onValueCommitted={(next) => {
        setEdit(null);
        if (next === null || !Number.isFinite(next)) return;
        const clamped = Math.min(max, Math.max(min, Math.round(next)));
        if (clamped !== value) {
          onCommit(clamped);
        }
      }}
      className={className}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={`Decrease ${ariaLabel}`} />
        <NumberFieldInput aria-label={ariaLabel} />
        <NumberFieldIncrement aria-label={`Increase ${ariaLabel}`} />
      </NumberFieldGroup>
    </NumberField>
  );
}

function envStatusDotClass(status: FleetEnvironment["status"]): string {
  switch (status) {
    case "connected":
      return "bg-success";
    case "retrying":
      return "bg-warning";
    case "auth_failed":
    case "removed":
      return "bg-destructive";
  }
}

/**
 * Project Rules & Policy page (Spec 5.4, 6.4).
 * Edits deterministic `ProjectPolicy` switches and manages advisory `LearnedRule` entries.
 */
export function RulesView({ echoProjectId }: { readonly echoProjectId: EchoProjectId }) {
  const { state, mutate } = useEcho();
  const navigate = useNavigate();

  const [landingBranchInput, setLandingBranchInput] = useState("");
  const [protectedBranchInput, setProtectedBranchInput] = useState("");
  const [busy, setBusy] = useState(false);

  const project = state.projects.get(echoProjectId) ?? null;
  const policy = selectProjectPolicy(state, echoProjectId);
  const rules = selectProjectRules(state, echoProjectId);
  const environments = selectFleetEnvironments(state);

  if (!project || !policy) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <EchoPageHeader
          left={
            <WorkspaceBreadcrumb ariaLabel="Rules path">
              <WorkspaceBreadcrumbItem current>
                <WorkspaceBreadcrumbText>Rules &amp; Policy</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          }
          right={
            <Badge variant="outline" size="sm">
              Deterministic ActionGate
            </Badge>
          }
        />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Project policy unavailable</EmptyTitle>
            <EmptyDescription>Select an active Echo project to edit its rules.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const updatePolicy = async (patch: ProjectPolicyPatch, message = "Policy saved") => {
    setBusy(true);
    try {
      await mutate(ECHO_RPC_METHODS.policyUpdate, {
        echoProjectId,
        patch,
      });
      toastManager.add({ title: message });
    } catch (err) {
      toastManager.add({
        title: "Failed to update policy",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const runRuleMutation = async (message: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toastManager.add({ title: message });
    } catch (err) {
      toastManager.add({
        title: "Failed to update learned rule",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddLandingBranch = () => {
    const branch = landingBranchInput.trim();
    if (!branch || busy) return;
    setLandingBranchInput("");
    void updatePolicy(
      { landingBranches: [...new Set([...policy.landingBranches, branch])] },
      `Added "${branch}" to auto-merge branches`,
    );
  };

  const handleAddProtectedBranch = () => {
    const branch = protectedBranchInput.trim();
    if (!branch || busy) return;
    setProtectedBranchInput("");
    void updatePolicy(
      { protectedBranches: [...new Set([...policy.protectedBranches, branch])] },
      `Protected branch "${branch}"`,
    );
  };

  const updateBudgetField = (
    key:
      | "orchestratorRunsPerHour"
      | "orchestratorRunsPerDay"
      | "maxAutoFollowUpsWithoutProgress"
      | "maxToolCallsPerRun",
    nextValue: number,
  ) => {
    const nextBudgets: ProjectBudgets = {
      ...policy.budgets,
      [key]: nextValue,
    };
    void updatePolicy({ budgets: nextBudgets }, "Budget updated");
  };

  const isDefaultBudgets =
    policy.budgets.orchestratorRunsPerHour === DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerHour &&
    policy.budgets.orchestratorRunsPerDay === DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerDay &&
    policy.budgets.maxAutoFollowUpsWithoutProgress ===
      DEFAULT_PROJECT_BUDGETS.maxAutoFollowUpsWithoutProgress &&
    policy.budgets.maxToolCallsPerRun === DEFAULT_PROJECT_BUDGETS.maxToolCallsPerRun;

  const envMap = new Map<EnvironmentId, FleetEnvironment>(
    environments.map((env) => [env.environmentId, env]),
  );
  const selectedMachineIds = policy.machines;
  const selectedMachineSet = new Set(selectedMachineIds);
  const unselectedEnvironments = environments.filter(
    (env) => !selectedMachineSet.has(env.environmentId),
  );

  const moveMachine = (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= selectedMachineIds.length) return;
    const next = [...selectedMachineIds];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(targetIndex, 0, moved);
    void updatePolicy({ machines: next }, "Machine order updated");
  };

  const toggleMachine = (environmentId: EnvironmentId) => {
    if (selectedMachineSet.has(environmentId)) {
      void updatePolicy(
        { machines: selectedMachineIds.filter((id) => id !== environmentId) },
        "Machine removed from order",
      );
    } else {
      void updatePolicy(
        { machines: [...selectedMachineIds, environmentId] },
        "Machine added to order",
      );
    }
  };

  return (
    <SidebarInset className="flex h-dvh min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <EchoPageHeader
        left={
          <WorkspaceBreadcrumb ariaLabel="Rules path">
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
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>Rules &amp; Policy</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        }
        right={
          <Badge variant="outline" size="sm">
            Deterministic ActionGate
          </Badge>
        }
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-[820px] space-y-7 px-6 pt-8 pb-20 sm:px-10">
          {/* Header */}
          <header className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-[-0.022em] text-foreground">
              How far the orchestrator goes by itself
            </h1>
            <p className="max-w-[66ch] text-sm leading-relaxed text-muted-foreground">
              Every side effect is evaluated deterministically by Echo&apos;s ActionGate before it
              executes. Learned preferences can guide choices, but can never bypass a gate set here.
            </p>
          </header>

          {/* 1. Asking you */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Asking you</h2>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium text-foreground">Decide small things itself</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Launch work threads, steer managed threads, and answer routine worker questions
                    within budgets. Every automatic choice appears under Handled for you with an
                    undo.
                  </p>
                </div>
                <Switch
                  checked={policy.handleSmallThings}
                  disabled={busy}
                  aria-label="Decide small things itself"
                  onCheckedChange={(checked) =>
                    void updatePolicy({ handleSmallThings: Boolean(checked) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0 space-y-0.5">
                  <p className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <span>Always ask before anything leaves this computer</span>
                    <LockIcon className="size-3.5 text-muted-foreground" />
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Pushes, deploys, external messages, and worker permission prompts always open an
                    Action for your approval. Enforced by ActionGate and cannot be switched off.
                  </p>
                </div>
                <Switch
                  checked
                  disabled
                  aria-label="Always ask before anything leaves this computer (locked on)"
                />
              </div>
            </div>
          </section>

          {/* 2. Review */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Review</h2>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium text-foreground">
                    A second agent reviews every result before you see it
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Read-only review threads inspect settled work and send findings back to the
                    worker. A Review Action opens once the review comes back clean or reaches the
                    round limit.
                  </p>
                </div>
                <Switch
                  checked={policy.reviewEnabled}
                  disabled={busy}
                  aria-label="A second agent reviews every result before you see it"
                  onCheckedChange={(checked) =>
                    void updatePolicy({ reviewEnabled: Boolean(checked) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0 space-y-0.5">
                  <label
                    htmlFor="echo-policy-review-rounds"
                    className={cn(
                      "block text-sm font-medium",
                      policy.reviewEnabled ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    Maximum review rounds
                  </label>
                  <p className="text-xs text-muted-foreground">
                    Number of review-and-fix passes allowed before surfacing the work to you (1–10).
                  </p>
                </div>
                <PolicyNumberStepper
                  id="echo-policy-review-rounds"
                  ariaLabel="Maximum review rounds"
                  value={policy.reviewMaxRounds}
                  min={1}
                  max={10}
                  disabled={!policy.reviewEnabled || busy}
                  className="w-28 shrink-0"
                  onCommit={(next) =>
                    void updatePolicy({ reviewMaxRounds: next }, `Max review rounds set to ${next}`)
                  }
                />
              </div>
            </div>
          </section>

          {/* 3. Landing & protected branches */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">
              Landing &amp; protected branches
            </h2>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium text-foreground">Landing mode</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Choose whether Echo always opens an Action before merging PRs, or may auto-merge
                    into listed branches once review is clean and CI is green.
                  </p>
                </div>
                <ToggleGroup
                  variant="segmented"
                  value={[policy.landingMode]}
                  disabled={busy}
                  onValueChange={(vals) => {
                    const next = vals[0] as LandingMode | undefined;
                    if (!next || next === policy.landingMode) return;
                    void updatePolicy({ landingMode: next });
                  }}
                >
                  <Toggle value="ask">Prepare, then ask</Toggle>
                  <Toggle value="merge">Auto-merge listed</Toggle>
                </ToggleGroup>
              </div>

              {policy.landingMode === "merge" ? (
                <div className="space-y-2.5 bg-muted/15 px-4 py-3.5">
                  <div>
                    <p className="text-xs font-medium text-foreground">Auto-merge target branches</p>
                    <p className="text-[11px] text-muted-foreground">
                      Only pull requests targeting these branches can merge automatically.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {policy.landingBranches.length === 0 ? (
                      <span className="text-xs text-muted-foreground">
                        No branches listed — every merge will still ask first.
                      </span>
                    ) : (
                      policy.landingBranches.map((branch) => (
                        <Badge key={branch} variant="secondary" className="gap-1 font-mono text-xs">
                          <span>{branch}</span>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Remove ${branch} from auto-merge branches`}
                            className="ml-0.5 cursor-pointer rounded-xs opacity-65 transition-opacity hover:opacity-100"
                            onClick={() =>
                              void updatePolicy({
                                landingBranches: policy.landingBranches.filter((b) => b !== branch),
                              })
                            }
                          >
                            <XIcon className="size-3" />
                          </button>
                        </Badge>
                      ))
                    )}
                  </div>

                  <div className="flex max-w-sm items-center gap-2">
                    <Input
                      size="compact"
                      font="mono"
                      placeholder="Add branch (e.g. staging)"
                      value={landingBranchInput}
                      onChange={(e) => setLandingBranchInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleAddLandingBranch();
                      }}
                    />
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={!landingBranchInput.trim() || busy}
                      onClick={handleAddLandingBranch}
                    >
                      <PlusIcon className="size-3.5" />
                      <span>Add</span>
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* Protected branches (always visible) */}
              <div className="space-y-2.5 px-4 py-3.5">
                <div className="space-y-0.5">
                  <p className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <span>Protected branches</span>
                    <LockIcon className="size-3.5 text-warning" />
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Merges and pushes targeting these branches always open an Action for your
                    explicit approval, even when auto-merge is enabled.
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {policy.protectedBranches.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      No protected branches configured.
                    </span>
                  ) : (
                    policy.protectedBranches.map((branch) => (
                      <Badge key={branch} variant="warning" className="gap-1 font-mono text-xs">
                        <LockIcon className="size-3" />
                        <span>{branch}</span>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Unprotect ${branch}`}
                          className="ml-0.5 cursor-pointer rounded-xs opacity-70 transition-opacity hover:opacity-100"
                          onClick={() =>
                            void updatePolicy({
                              protectedBranches: policy.protectedBranches.filter(
                                (b) => b !== branch,
                              ),
                            })
                          }
                        >
                          <XIcon className="size-3" />
                        </button>
                      </Badge>
                    ))
                  )}
                </div>

                <div className="flex max-w-sm items-center gap-2">
                  <Input
                    size="compact"
                    font="mono"
                    placeholder="Add protected branch (e.g. production)"
                    value={protectedBranchInput}
                    onChange={(e) => setProtectedBranchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddProtectedBranch();
                    }}
                  />
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!protectedBranchInput.trim() || busy}
                    onClick={handleAddProtectedBranch}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>Protect</span>
                  </Button>
                </div>
              </div>
            </div>
          </section>

          {/* 4. Worker runtime & machines */}
          <section>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">
              Worker runtime &amp; machines
            </h2>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              <div className="space-y-3 px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      Worker thread runtime mode
                    </p>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Default T3 Code runtime mode when Echo launches new worker threads for this
                      project.
                    </p>
                  </div>
                  <ToggleGroup
                    variant="segmented"
                    value={[policy.threadRuntimeMode]}
                    disabled={busy}
                    onValueChange={(vals) => {
                      const next = vals[0] as RuntimeMode | undefined;
                      if (!next || next === policy.threadRuntimeMode) return;
                      void updatePolicy({ threadRuntimeMode: next });
                    }}
                  >
                    {RUNTIME_MODE_OPTIONS.map((opt) => (
                      <Toggle key={opt.value} value={opt.value}>
                        {opt.label}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>

                {policy.threadRuntimeMode === "full-access" ? (
                  <Alert variant="warning" size="compact">
                    <AlertTriangleIcon className="size-4" />
                    <AlertTitle>Full access enabled for worker threads</AlertTitle>
                    <AlertDescription>
                      Worker agents will execute local commands on the host without prompting T3
                      Code for approval. Echo&apos;s protected branch and merge gates still apply.
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>

              <div className="space-y-3 px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-foreground">Machines, in order</p>
                    <p className="text-xs text-muted-foreground">
                      Preferred server order when launching worker threads. Leave empty to let Echo
                      pick any connected server.
                    </p>
                  </div>
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => void navigate({ to: "/echo/fleet" })}
                  >
                    <ServerIcon className="size-3.5" />
                    <span>Manage fleet</span>
                  </Button>
                </div>

                {selectedMachineIds.length > 0 ? (
                  <ol className="divide-y divide-border/70 rounded-lg border border-border bg-background">
                    {selectedMachineIds.map((envId, idx) => {
                      const env = envMap.get(envId);
                      return (
                        <li
                          key={envId}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="w-4 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                              {idx + 1}.
                            </span>
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-2 shrink-0 rounded-full",
                                env ? envStatusDotClass(env.status) : "bg-muted-foreground/40",
                              )}
                            />
                            <span className="truncate font-medium text-foreground">
                              {env?.name ?? envId}
                            </span>
                            <Badge variant="outline" size="sm">
                              {env ? (env.role === "master" ? "Master" : "Worker") : "Unknown"}
                            </Badge>
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label="Move machine up"
                              disabled={busy || idx === 0}
                              onClick={() => moveMachine(idx, -1)}
                            >
                              <ArrowUpIcon className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label="Move machine down"
                              disabled={busy || idx === selectedMachineIds.length - 1}
                              onClick={() => moveMachine(idx, 1)}
                            >
                              <ArrowDownIcon className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label="Remove machine from order"
                              disabled={busy}
                              onClick={() => toggleMachine(envId)}
                            >
                              <XIcon className="size-3.5" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Automatic — Echo uses any connected server in your fleet.
                  </p>
                )}

                {unselectedEnvironments.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-muted-foreground">Add to order:</span>
                    {unselectedEnvironments.map((env) => (
                      <Button
                        key={env.environmentId}
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => toggleMachine(env.environmentId)}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            envStatusDotClass(env.status),
                          )}
                        />
                        <span>{env.name}</span>
                        <PlusIcon className="size-3 text-muted-foreground" />
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          {/* 5. Circuit breakers & budgets */}
          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-muted-foreground">
                Circuit breakers &amp; budgets
              </h2>
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={busy || isDefaultBudgets}
                onClick={() =>
                  void updatePolicy(
                    { budgets: DEFAULT_PROJECT_BUDGETS },
                    "Budgets reset to defaults",
                  )
                }
              >
                <RotateCcwIcon className="size-3" />
                <span>Reset defaults</span>
              </Button>
            </div>
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {BUDGET_FIELDS.map((field) => (
                  <div
                    key={field.key}
                    className="flex flex-col justify-between gap-2.5 rounded-lg border border-border/80 bg-background p-3"
                  >
                    <div className="space-y-0.5">
                      <label
                        htmlFor={`echo-budget-${field.key}`}
                        className="block text-xs font-medium text-foreground"
                      >
                        {field.label}
                      </label>
                      <p className="text-[11px] text-muted-foreground">{field.hint}</p>
                    </div>
                    <PolicyNumberStepper
                      id={`echo-budget-${field.key}`}
                      ariaLabel={field.label}
                      value={policy.budgets[field.key]}
                      min={field.min}
                      max={field.max}
                      disabled={busy}
                      onCommit={(next) => updateBudgetField(field.key, next)}
                    />
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 6. Learned from you */}
          <section>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-xs font-medium text-muted-foreground">
                Learned from you{rules.length > 0 ? ` (${rules.length})` : ""}
              </h2>
              <span className="text-[11px] text-muted-foreground">
                Advisory guidance — never overrides ActionGate
              </span>
            </div>
            <div className="divide-y divide-border rounded-xl border border-border bg-card">
              {rules.length === 0 ? (
                <p className="px-4 py-5 text-xs text-muted-foreground">
                  No learned rules yet. Save one from &ldquo;Do this yourself next time&rdquo; when
                  resolving an Action.
                </p>
              ) : (
                rules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <Switch
                        size="sm"
                        className="mt-0.5"
                        checked={rule.enabled}
                        disabled={busy}
                        aria-label={`Toggle learned rule: ${rule.text}`}
                        onCheckedChange={(checked) =>
                          void runRuleMutation(
                            checked ? "Rule enabled" : "Rule paused",
                            () =>
                              mutate(ECHO_RPC_METHODS.rulesToggle, {
                                ruleId: rule.id,
                                enabled: Boolean(checked),
                              }),
                          )
                        }
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p
                          className={cn(
                            "text-sm leading-snug",
                            rule.enabled ? "text-foreground" : "text-muted-foreground line-through",
                          )}
                        >
                          {rule.text}
                        </p>
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          Added {relativeTime(rule.createdAt)}
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost-destructive"
                      size="icon-xs"
                      disabled={busy}
                      aria-label={`Delete rule: ${rule.text}`}
                      onClick={() =>
                        void runRuleMutation("Learned rule removed", () =>
                          mutate(ECHO_RPC_METHODS.rulesDelete, { ruleId: rule.id }),
                        )
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </ScrollArea>
    </SidebarInset>
  );
}
