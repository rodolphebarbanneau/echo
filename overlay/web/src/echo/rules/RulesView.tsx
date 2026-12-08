import { selectBoardsForScope } from "@echo/client-runtime/state/boards";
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
  type LearnedRule,
  type ProjectBudgets,
  type ProjectPolicyPatch,
  type RuntimeMode,
} from "@echo/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  type ProviderInstanceId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  LockIcon,
  PlusIcon,
  RotateCcwIcon,
  ServerIcon,
  SlidersHorizontalIcon,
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
  EMPTY_SERVER_PROVIDERS,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Label,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  ProviderModelPicker,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsRow,
  SettingsSection,
  SidebarInset,
  Skeleton,
  Switch,
  Toggle,
  ToggleGroup,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
  cn,
  commitNumberFieldOnEnter,
  getCustomModelOptionsByInstance,
  providerInstanceEntriesFor,
  runtimeModeConfig,
  runtimeModeOptions,
  toastManager,
  useClientSettings,
  useEnvironmentProviders,
  useEnvironments,
} from "../t3";

const RUNTIME_MODE_COPY: Record<
  RuntimeMode,
  { readonly label: string; readonly description: string }
> = {
  "approval-required": {
    label: "Supervised",
    description: "Ask before commands and file changes.",
  },
  "auto-accept-edits": {
    label: "Auto-accept edits",
    description: "Auto-approve edits, ask before other actions.",
  },
  auto: {
    label: "Auto",
    description: "Supported providers approve routine actions; others still ask.",
  },
  "full-access": {
    label: "Full access",
    description: "Allow commands and edits without prompts.",
  },
};

const ECHO_ORCHESTRATOR_DRIVERS = new Set(["claudeAgent", "codex"]);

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
    hint: "Maximum orchestrator runs per hour.",
    min: 1,
    max: 240,
  },
  {
    key: "orchestratorRunsPerDay",
    label: "Wakes / day",
    hint: "Maximum orchestrator runs per day.",
    min: 1,
    max: 2000,
  },
  {
    key: "maxAutoFollowUpsWithoutProgress",
    label: "Follow-ups cap",
    hint: "Automatic nudges without progress.",
    min: 1,
    max: 25,
  },
  {
    key: "maxToolCallsPerRun",
    label: "Tool calls / wake",
    hint: "Maximum tool calls in a single wake.",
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
        <NumberFieldInput aria-label={ariaLabel} onKeyDown={commitNumberFieldOnEnter} />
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

function RulesViewSkeleton() {
  return (
    <div className="mx-auto max-w-[840px] space-y-7 px-6 pt-8 pb-20 sm:px-10">
      <div className="space-y-2">
        <Skeleton shape="block" className="h-8 w-2/3" />
        <Skeleton shape="block" className="h-4 w-full max-w-[560px]" />
      </div>
      <div className="space-y-2">
        <Skeleton shape="block" className="h-4 w-28" />
        <Skeleton shape="card" className="h-32 w-full" />
      </div>
      <div className="space-y-2">
        <Skeleton shape="block" className="h-4 w-24" />
        <Skeleton shape="card" className="h-28 w-full" />
      </div>
      <div className="space-y-2">
        <Skeleton shape="block" className="h-4 w-44" />
        <Skeleton shape="card" className="h-44 w-full" />
      </div>
    </div>
  );
}

/**
 * Project Rules & Policy page.
 * Configures project safeguards, orchestrator model, runtime, budgets, and learned rules.
 */
export function RulesView({ echoProjectId }: { readonly echoProjectId: EchoProjectId }) {
  const { state, status, mutate } = useEcho();
  const navigate = useNavigate();
  const { environments: t3Environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const clientSettings = useClientSettings();

  const [landingBranchInput, setLandingBranchInput] = useState("");
  const [protectedBranchInput, setProtectedBranchInput] = useState("");
  const [newRuleInput, setNewRuleInput] = useState("");
  const [showAddRule, setShowAddRule] = useState(false);

  // Per-field pending keys eliminate page-wide disable flicker
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  const isLoading = (status === "connecting" || status === "disconnected") && state.revision === 0;
  const project = state.projects.get(echoProjectId) ?? null;
  const policy = selectProjectPolicy(state, echoProjectId);
  const rules = selectProjectRules(state, echoProjectId);
  const projectBoards = selectBoardsForScope(state, echoProjectId);
  const environments = selectFleetEnvironments(state);

  const isPending = (key: string) => pendingKeys.has(key);

  const runWithPending = async (key: string, fn: () => Promise<void>) => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    try {
      await fn();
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
          left={<span className="text-sm font-medium text-foreground">Settings and rules</span>}
        />
        <ScrollArea
          scrollFade
          focusRing={false}
          viewportTabIndex={-1}
          className="topbar-scroll-fade min-h-0 flex-1"
        >
          <RulesViewSkeleton />
        </ScrollArea>
      </SidebarInset>
    );
  }

  if (!project || !policy) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
        <EchoPageHeader
          left={<span className="text-sm font-medium text-foreground">Settings and rules</span>}
        />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Project settings unavailable</EmptyTitle>
            <EmptyDescription>Select an active Echo project to edit its rules.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const updatePolicy = async (
    key: string,
    patch: ProjectPolicyPatch,
    message = "Rule saved",
  ) => {
    await runWithPending(key, async () => {
      try {
        await mutate(ECHO_RPC_METHODS.policyUpdate, {
          echoProjectId,
          patch,
        });
        toastManager.add({ title: message });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleAddLandingBranch = () => {
    const branch = landingBranchInput.trim();
    if (!branch || isPending("landingBranches")) return;
    setLandingBranchInput("");
    void updatePolicy(
      "landingBranches",
      { landingBranches: [...new Set([...policy.landingBranches, branch])] },
      `Added "${branch}" to auto-merge branches`,
    );
  };

  const handleAddProtectedBranch = () => {
    const branch = protectedBranchInput.trim();
    if (!branch || isPending("protectedBranches")) return;
    setProtectedBranchInput("");
    void updatePolicy(
      "protectedBranches",
      { protectedBranches: [...new Set([...policy.protectedBranches, branch])] },
      `Protected branch "${branch}"`,
    );
  };

  const closeAddRuleForm = () => {
    setShowAddRule(false);
    setNewRuleInput("");
  };

  const handleAddRule = async () => {
    const text = newRuleInput.trim();
    if (!text || isPending("rule:create")) return;
    await runWithPending("rule:create", async () => {
      try {
        await mutate<LearnedRule>(ECHO_RPC_METHODS.rulesCreate, {
          echoProjectId,
          text,
        });
        setNewRuleInput("");
        setShowAddRule(false);
        toastManager.add({ title: "Rule added", type: "success" });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleToggleRule = async (rule: LearnedRule, enabled: boolean) => {
    await runWithPending(`rule:${rule.id}`, async () => {
      try {
        await mutate(ECHO_RPC_METHODS.rulesToggle, {
          ruleId: rule.id,
          enabled,
        });
        toastManager.add({ title: enabled ? "Rule enabled" : "Rule paused" });
      } catch (err) {
        toastManager.add({
          title: "Couldn't save change",
          description: err instanceof Error ? err.message : String(err),
          type: "error",
        });
      }
    });
  };

  const handleDeleteRule = async (rule: LearnedRule) => {
    await runWithPending(`rule:${rule.id}`, async () => {
      try {
        await mutate(ECHO_RPC_METHODS.rulesDelete, { ruleId: rule.id });
        const toastId = toastManager.add({
          title: "Rule removed",
          description: rule.text,
          actionProps: {
            children: "Undo",
            onClick: () => {
              toastManager.close(toastId);
              void mutate<LearnedRule>(ECHO_RPC_METHODS.rulesCreate, {
                echoProjectId,
                text: rule.text,
              })
                .then((recreated) => {
                  if (!rule.enabled) {
                    return mutate(ECHO_RPC_METHODS.rulesToggle, {
                      ruleId: recreated.id,
                      enabled: false,
                    });
                  }
                  return undefined;
                })
                .then(() => {
                  toastManager.add({ title: "Rule restored" });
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
    void updatePolicy(`budget:${key}`, { budgets: nextBudgets }, "Budget updated");
  };

  const isDefaultBudgets =
    policy.budgets.orchestratorRunsPerHour === DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerHour &&
    policy.budgets.orchestratorRunsPerDay === DEFAULT_PROJECT_BUDGETS.orchestratorRunsPerDay &&
    policy.budgets.maxAutoFollowUpsWithoutProgress ===
      DEFAULT_PROJECT_BUDGETS.maxAutoFollowUpsWithoutProgress &&
    policy.budgets.maxToolCallsPerRun === DEFAULT_PROJECT_BUDGETS.maxToolCallsPerRun;

  // Detect branches listed in both auto-merge targets and protected branches
  const protectedBranchSet = new Set(policy.protectedBranches);
  const conflictingBranches = policy.landingBranches.filter((b) => protectedBranchSet.has(b));

  // Resolve live T3 providers on the Master environment for ProviderModelPicker
  const masterFleetEnv = environments.find((env) => env.role === "master") ?? null;
  const masterPresentation =
    (masterFleetEnv
      ? t3Environments.find((env) => env.environmentId === masterFleetEnv.environmentId)
      : undefined) ?? t3Environments[0];
  const rawMasterProviders =
    (masterPresentation?.serverConfig
      ? providersByEnvironment.get(masterPresentation.environmentId)
      : masterPresentation
        ? providersByEnvironment.get(masterPresentation.environmentId)
        : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const masterServerSettings =
    masterPresentation?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const unifiedSettings: UnifiedSettings = {
    ...masterServerSettings,
    ...clientSettings,
    favorites: masterServerSettings.favorites ?? clientSettings.favorites,
    providerModelPreferences:
      masterServerSettings.providerModelPreferences ?? clientSettings.providerModelPreferences,
  };
  const allProviderEntries = providerInstanceEntriesFor(
    rawMasterProviders,
    masterServerSettings,
    null,
  );
  const echoSupportedEntries = allProviderEntries.filter((entry) =>
    ECHO_ORCHESTRATOR_DRIVERS.has(entry.driverKind),
  );
  const enabledFallbackEntries = allProviderEntries.filter((entry) => entry.enabled);
  const pickerEntries =
    echoSupportedEntries.length > 0
      ? echoSupportedEntries
      : enabledFallbackEntries.length > 0
        ? enabledFallbackEntries
        : allProviderEntries;

  const matchedProviderEntry =
    pickerEntries.find(
      (entry) =>
        entry.instanceId === policy.orchestratorProfile.provider ||
        entry.driverKind === policy.orchestratorProfile.provider,
    ) ??
    pickerEntries[0] ??
    null;
  const activeInstanceId =
    matchedProviderEntry?.instanceId ?? (policy.orchestratorProfile.provider as ProviderInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    unifiedSettings,
    rawMasterProviders,
    activeInstanceId,
    policy.orchestratorProfile.model,
  );

  const handleSelectOrchestratorModel = (instanceId: ProviderInstanceId, model: string) => {
    const trimmedModel = model.trim();
    if (!trimmedModel || isPending("orchestratorProfile")) return;
    const provider = String(instanceId);
    if (
      provider === policy.orchestratorProfile.provider &&
      trimmedModel === policy.orchestratorProfile.model
    ) {
      return;
    }
    void updatePolicy(
      "orchestratorProfile",
      {
        orchestratorProfile: {
          provider,
          model: trimmedModel,
        },
      },
      "Orchestrator model updated",
    );
  };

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
    void updatePolicy("machines", { machines: next }, "Machine order updated");
  };

  const toggleMachine = (environmentId: EnvironmentId) => {
    if (selectedMachineSet.has(environmentId)) {
      void updatePolicy(
        "machines",
        { machines: selectedMachineIds.filter((id) => id !== environmentId) },
        "Machine removed from order",
      );
    } else {
      void updatePolicy(
        "machines",
        { machines: [...selectedMachineIds, environmentId] },
        "Machine added to order",
      );
    }
  };

  const ActiveRuntimeModeIcon = runtimeModeConfig[policy.threadRuntimeMode].icon;
  const activeRuntimeModeCopy = RUNTIME_MODE_COPY[policy.threadRuntimeMode];

  return (
    <SidebarInset className="flex h-dvh min-h-0 w-auto flex-1 flex-col overflow-hidden [background-image:none]">
      <EchoPageHeader
        left={
          <div className="flex min-w-0 items-center gap-2">
            <WorkspaceBreadcrumb ariaLabel="Project path" className="min-w-0 shrink-0">
              <WorkspaceBreadcrumbItem>
                <button
                  type="button"
                  className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                  onClick={() =>
                    void navigate({
                      to: "/echo/projects/$projectId/board",
                      params: { projectId: echoProjectId },
                    })
                  }
                >
                  <ProjectMonogram name={project.name} color={project.color} size="sm" />
                  <WorkspaceBreadcrumbText className="max-w-44">
                    {project.name}
                  </WorkspaceBreadcrumbText>
                </button>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator>
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </WorkspaceBreadcrumb>

            <nav
              aria-label="Project sections"
              className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {projectBoards.length > 0 ? (
                projectBoards.map((board) => (
                  <button
                    key={board.id}
                    type="button"
                    onClick={() =>
                      board.slug && board.slug !== "board"
                        ? void navigate({
                            to: "/echo/projects/$projectId/boards/$slug",
                            params: { projectId: echoProjectId, slug: board.slug },
                          })
                        : void navigate({
                            to: "/echo/projects/$projectId/board",
                            params: { projectId: echoProjectId },
                          })
                    }
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {board.title}
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    void navigate({
                      to: "/echo/projects/$projectId/board",
                      params: { projectId: echoProjectId },
                    })
                  }
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  Board
                </button>
              )}
              <span aria-hidden="true" className="mx-1 h-3.5 w-px shrink-0 bg-border/80" />
              <span
                aria-current="page"
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-xs font-medium whitespace-nowrap text-foreground"
              >
                <SlidersHorizontalIcon className="size-3.5" />
                <span>Settings and rules</span>
              </span>
            </nav>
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
          {/* Header */}
          <header className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-[-0.022em] text-balance text-foreground">
              How far the orchestrator goes by itself in {project.name}
            </h1>
            <p className="max-w-[66ch] text-sm leading-relaxed text-muted-foreground">
              Choose what Echo can handle automatically and what always waits for your approval.
              Learned preferences guide routine choices, but never bypass a safeguard set here.
            </p>
          </header>

          {/* 1. Asking you */}
          <SettingsSection title="Asking you">
            <SettingsRow
              title="Handle small things itself"
              description="Launch work threads, steer managed threads, and answer routine worker questions within budgets. Every automatic choice appears under Handled for you with an undo."
              control={
                <Switch
                  checked={policy.handleSmallThings}
                  disabled={isPending("handleSmallThings")}
                  aria-label="Handle small things itself"
                  onCheckedChange={(checked) =>
                    void updatePolicy("handleSmallThings", {
                      handleSmallThings: Boolean(checked),
                    })
                  }
                />
              }
            />

            <SettingsRow
              title={
                <span className="inline-flex items-center gap-1.5">
                  <span>Always ask before anything leaves this computer</span>
                  <LockIcon className="size-3.5 text-muted-foreground" />
                </span>
              }
              description="Pushes, deploys, external messages, and worker permission prompts always open an Action for your approval. This cannot be switched off."
              control={
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        tabIndex={0}
                        className="inline-flex rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      />
                    }
                  >
                    <Switch
                      checked
                      disabled
                      aria-label="Always ask before anything leaves this computer (locked on)"
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    Locked on by Echo&apos;s safety guardrails: pushes, deploys, external messages,
                    and permission prompts always require your explicit approval.
                  </TooltipPopup>
                </Tooltip>
              }
            />
          </SettingsSection>

          {/* 2. Review */}
          <SettingsSection title="Review">
            <SettingsRow
              title="A second agent reviews every result before you see it"
              description="Read-only review threads inspect settled work and send findings back to the worker. A Review Action opens once the review comes back clean or reaches the round limit."
              control={
                <Switch
                  checked={policy.reviewEnabled}
                  disabled={isPending("reviewEnabled")}
                  aria-label="A second agent reviews every result before you see it"
                  onCheckedChange={(checked) =>
                    void updatePolicy("reviewEnabled", { reviewEnabled: Boolean(checked) })
                  }
                />
              }
            />

            <SettingsRow
              title={
                <Label
                  htmlFor="echo-policy-review-rounds"
                  className={cn(
                    "text-sm font-medium",
                    policy.reviewEnabled ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  Maximum review rounds
                </Label>
              }
              description="Number of review-and-fix passes allowed before surfacing the work to you (1–10)."
              control={
                <PolicyNumberStepper
                  id="echo-policy-review-rounds"
                  ariaLabel="Maximum review rounds"
                  value={policy.reviewMaxRounds}
                  min={1}
                  max={10}
                  disabled={!policy.reviewEnabled || isPending("reviewMaxRounds")}
                  className="w-28 shrink-0"
                  onCommit={(next) =>
                    void updatePolicy(
                      "reviewMaxRounds",
                      { reviewMaxRounds: next },
                      `Max review rounds set to ${next}`,
                    )
                  }
                />
              }
            />
          </SettingsSection>

          {/* 3. Landing & protected branches */}
          <SettingsSection title="Landing & protected branches">
            <SettingsRow
              title="Landing mode"
              description="Choose whether Echo always opens an Action before merging pull requests, or may auto-merge into listed branches once review is clean and CI is green."
              control={
                <ToggleGroup
                  variant="segmented"
                  value={[policy.landingMode]}
                  disabled={isPending("landingMode")}
                  onValueChange={(vals) => {
                    const next = vals[0] as LandingMode | undefined;
                    if (!next || next === policy.landingMode) return;
                    void updatePolicy("landingMode", { landingMode: next });
                  }}
                >
                  <Toggle value="ask">Prepare, then ask</Toggle>
                  <Toggle value="merge">Auto-merge listed</Toggle>
                </ToggleGroup>
              }
            />

            {policy.landingMode === "merge" ? (
              <div className="space-y-2.5 px-3 py-3.5 sm:px-4">
                <div>
                  <p className="text-xs font-medium text-foreground">Auto-merge target branches</p>
                  <p className="text-2xs text-muted-foreground">
                    Only pull requests targeting these branches can merge automatically.
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {policy.landingBranches.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      No branches listed — every merge will still ask first.
                    </span>
                  ) : (
                    policy.landingBranches.map((branch) => {
                      const isConflict = protectedBranchSet.has(branch);
                      return (
                        <Badge
                          key={branch}
                          variant={isConflict ? "warning" : "secondary"}
                          className="gap-1 font-mono text-xs"
                        >
                          {isConflict ? <AlertTriangleIcon className="size-3" /> : null}
                          <span>{branch}</span>
                          <button
                            type="button"
                            disabled={isPending("landingBranches")}
                            aria-label={`Remove ${branch} from auto-merge branches`}
                            className="ml-0.5 cursor-pointer rounded-xs opacity-65 transition-opacity hover:opacity-100"
                            onClick={() =>
                              void updatePolicy("landingBranches", {
                                landingBranches: policy.landingBranches.filter((b) => b !== branch),
                              })
                            }
                          >
                            <XIcon className="size-3" />
                          </button>
                        </Badge>
                      );
                    })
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
                    disabled={!landingBranchInput.trim() || isPending("landingBranches")}
                    onClick={handleAddLandingBranch}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>Add</span>
                  </Button>
                </div>

                {conflictingBranches.length > 0 ? (
                  <Alert variant="warning" size="compact">
                    <AlertTriangleIcon className="size-4" />
                    <AlertTitle>Protected branch override</AlertTitle>
                    <AlertDescription className="space-y-2">
                      <p>
                        {conflictingBranches.map((b) => `"${b}"`).join(", ")}{" "}
                        {conflictingBranches.length === 1 ? "is" : "are"} in both auto-merge and
                        protected branches. Protection always wins, so merges targeting{" "}
                        {conflictingBranches.length === 1 ? "this branch" : "these branches"} will
                        still ask for your approval.
                      </p>
                      <div>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={isPending("landingBranches")}
                          onClick={() =>
                            void updatePolicy(
                              "landingBranches",
                              {
                                landingBranches: policy.landingBranches.filter(
                                  (b) => !protectedBranchSet.has(b),
                                ),
                              },
                              "Removed protected branches from auto-merge",
                            )
                          }
                        >
                          Remove from auto-merge
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}

            {/* Protected branches (always visible, neutral styling) */}
            <div className="space-y-2.5 px-3 py-3.5 sm:px-4">
              <div className="space-y-0.5">
                <p className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <span>Protected branches</span>
                  <LockIcon className="size-3.5 text-muted-foreground" />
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
                    <Badge key={branch} variant="secondary" className="gap-1 font-mono text-xs">
                      <LockIcon className="size-3 text-muted-foreground" />
                      <span>{branch}</span>
                      <button
                        type="button"
                        disabled={isPending("protectedBranches")}
                        aria-label={`Unprotect ${branch}`}
                        className="ml-0.5 cursor-pointer rounded-xs opacity-70 transition-opacity hover:opacity-100"
                        onClick={() =>
                          void updatePolicy("protectedBranches", {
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
                  disabled={!protectedBranchInput.trim() || isPending("protectedBranches")}
                  onClick={handleAddProtectedBranch}
                >
                  <PlusIcon className="size-3.5" />
                  <span>Protect</span>
                </Button>
              </div>

              {policy.landingMode !== "merge" && conflictingBranches.length > 0 ? (
                <p className="text-2xs text-warning-foreground">
                  Note: {conflictingBranches.join(", ")}{" "}
                  {conflictingBranches.length === 1 ? "is" : "are"} also listed in your saved
                  auto-merge branches; protection always takes precedence.
                </p>
              ) : null}
            </div>
          </SettingsSection>

          {/* 4. Orchestrator & workers */}
          <SettingsSection title="Orchestrator & workers">
            <SettingsRow
              title="Orchestrator model"
              description={`Provider and model used when ${project.name}'s orchestrator evaluates goals, checks, and wakes.`}
              control={
                pickerEntries.length > 0 ? (
                  <ProviderModelPicker
                    environmentId={masterPresentation?.environmentId ?? null}
                    activeInstanceId={activeInstanceId}
                    model={policy.orchestratorProfile.model}
                    lockedProvider={null}
                    instanceEntries={pickerEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    disabled={isPending("orchestratorProfile")}
                    popupAlign="end"
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    triggerAriaLabel="Orchestrator model"
                    onOpenProviderSetup={(instanceId) => {
                      if (masterPresentation) {
                        void navigate({
                          to: "/settings/providers",
                          search: {
                            environmentId: masterPresentation.environmentId,
                            instanceId,
                          },
                        });
                      } else {
                        void navigate({ to: "/settings/providers" });
                      }
                    }}
                    onInstanceModelChange={handleSelectOrchestratorModel}
                  />
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">
                      {policy.orchestratorProfile.model || "No providers available"}
                    </span>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => void navigate({ to: "/settings/providers" })}
                    >
                      Configure providers
                    </Button>
                  </div>
                )
              }
            />

            <SettingsRow
              title="Worker thread runtime mode"
              description="Default runtime mode when Echo launches new worker threads for this project."
              control={
                <Select
                  value={policy.threadRuntimeMode}
                  disabled={isPending("threadRuntimeMode")}
                  onValueChange={(value) => {
                    if (!value) return;
                    const next = value as RuntimeMode;
                    if (next === policy.threadRuntimeMode) return;
                    void updatePolicy("threadRuntimeMode", { threadRuntimeMode: next });
                  }}
                >
                  <SelectTrigger size="sm" aria-label="Worker thread runtime mode">
                    <ActiveRuntimeModeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <SelectValue>{activeRuntimeModeCopy.label}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {runtimeModeOptions.map((mode) => {
                      const ModeIcon = runtimeModeConfig[mode].icon;
                      const copy = RUNTIME_MODE_COPY[mode];
                      return (
                        <SelectItem key={mode} value={mode} className="min-w-64">
                          <div className="grid gap-0.5">
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <ModeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              <span>{copy.label}</span>
                            </span>
                            <span className="text-xs leading-4 text-muted-foreground">
                              {copy.description}
                            </span>
                          </div>
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              }
            >
              {policy.threadRuntimeMode === "full-access" ? (
                <div className="pt-3 pb-2">
                  <Alert variant="warning" size="compact">
                    <AlertTriangleIcon className="size-4" />
                    <AlertTitle>Full access enabled for worker threads</AlertTitle>
                    <AlertDescription>
                      Worker agents will execute local commands on the host without prompting for
                      approval. Protected branch and merge safeguards still apply.
                    </AlertDescription>
                  </Alert>
                </div>
              ) : null}
            </SettingsRow>

            <SettingsRow
              title="Machines, in order"
              description="Preferred server order when launching worker threads. Leave empty to let Echo pick any connected server."
              control={
                <Button
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => void navigate({ to: "/settings/connections" })}
                >
                  <ServerIcon className="size-3.5" />
                  <span>Environments</span>
                </Button>
              }
            >
              <div className="space-y-2.5 pt-2.5 pb-2">
                {selectedMachineIds.length > 0 ? (
                  <ol className="divide-y divide-border rounded-lg border border-border bg-muted">
                    {selectedMachineIds.map((envId, idx) => {
                      const env = envMap.get(envId);
                      return (
                        <li
                          key={envId}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="w-4 text-right font-mono text-2xs text-muted-foreground tabular-nums">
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
                              disabled={isPending("machines") || idx === 0}
                              onClick={() => moveMachine(idx, -1)}
                            >
                              <ArrowUpIcon className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label="Move machine down"
                              disabled={
                                isPending("machines") || idx === selectedMachineIds.length - 1
                              }
                              onClick={() => moveMachine(idx, 1)}
                            >
                              <ArrowDownIcon className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost-muted"
                              size="icon-xs"
                              aria-label="Remove machine from order"
                              disabled={isPending("machines")}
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
                    <span className="text-2xs text-muted-foreground">Add to order:</span>
                    {unselectedEnvironments.map((env) => (
                      <Button
                        key={env.environmentId}
                        variant="outline"
                        size="xs"
                        disabled={isPending("machines")}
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
            </SettingsRow>
          </SettingsSection>

          {/* 5. Budgets */}
          <SettingsSection
            title="Budgets"
            headerAction={
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={isPending("budgets:reset") || isDefaultBudgets}
                onClick={() =>
                  void updatePolicy(
                    "budgets:reset",
                    { budgets: DEFAULT_PROJECT_BUDGETS },
                    "Budgets reset to defaults",
                  )
                }
              >
                <RotateCcwIcon className="size-3" />
                <span>Reset defaults</span>
              </Button>
            }
          >
            {BUDGET_FIELDS.map((field) => (
              <SettingsRow
                key={field.key}
                title={
                  <Label
                    htmlFor={`echo-budget-${field.key}`}
                    className="text-sm font-medium text-foreground"
                  >
                    {field.label}
                  </Label>
                }
                description={field.hint}
                control={
                  <PolicyNumberStepper
                    id={`echo-budget-${field.key}`}
                    ariaLabel={field.label}
                    value={policy.budgets[field.key]}
                    min={field.min}
                    max={field.max}
                    disabled={isPending(`budget:${field.key}`) || isPending("budgets:reset")}
                    className="w-28 shrink-0"
                    onCommit={(next) => updateBudgetField(field.key, next)}
                  />
                }
              />
            ))}
          </SettingsSection>

          {/* 6. Learned & manual rules */}
          <SettingsSection
            title={
              rules.length > 0
                ? `Learned & manual rules (${rules.length})`
                : "Learned & manual rules"
            }
            description="Guides routine choices — never overrides safeguards set above."
            headerAction={
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  if (showAddRule) {
                    closeAddRuleForm();
                  } else {
                    setShowAddRule(true);
                  }
                }}
              >
                <PlusIcon className="size-3.5" />
                <span>Add rule</span>
              </Button>
            }
          >
            {showAddRule ? (
              <div className="flex flex-col gap-2 bg-muted px-3 py-3 sm:flex-row sm:items-center sm:px-4">
                <Input
                  autoFocus
                  size="compact"
                  className="flex-1"
                  placeholder="e.g. Rebase on main before opening a pull request"
                  value={newRuleInput}
                  disabled={isPending("rule:create")}
                  onChange={(e) => setNewRuleInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newRuleInput.trim()) {
                      e.preventDefault();
                      void handleAddRule();
                    } else if (e.key === "Escape") {
                      closeAddRuleForm();
                    }
                  }}
                />
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="xs"
                    disabled={!newRuleInput.trim() || isPending("rule:create")}
                    onClick={() => void handleAddRule()}
                  >
                    Save rule
                  </Button>
                  <Button variant="ghost-muted" size="xs" onClick={closeAddRuleForm}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            {rules.length === 0 ? (
              <p className="px-3 py-5 text-xs text-muted-foreground sm:px-4">
                No rules yet. Add one above or check &ldquo;Do this yourself next time&rdquo; when
                resolving an Action.
              </p>
            ) : (
              rules.map((rule) => {
                const rulePending = isPending(`rule:${rule.id}`);
                return (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <Switch
                        size="sm"
                        className="mt-0.5"
                        checked={rule.enabled}
                        disabled={rulePending}
                        aria-label={`Toggle rule: ${rule.text}`}
                        onCheckedChange={(checked) =>
                          void handleToggleRule(rule, Boolean(checked))
                        }
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p
                          className={cn(
                            "text-sm leading-snug",
                            rule.enabled
                              ? "text-foreground"
                              : "text-muted-foreground line-through",
                          )}
                        >
                          {rule.text}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
                          {rule.sourceActionId ? (
                            <button
                              type="button"
                              onClick={() =>
                                void navigate({
                                  to: "/echo/actions/$actionId",
                                  params: { actionId: rule.sourceActionId! },
                                })
                              }
                              className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-muted-foreground transition-colors hover:text-foreground hover:underline"
                            >
                              <span>From Action</span>
                              <ArrowUpRightIcon className="size-3" />
                            </button>
                          ) : (
                            <span>Added manually</span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{relativeTime(rule.createdAt)}</span>
                        </div>
                      </div>
                    </div>
                    <Button
                      variant="ghost-destructive"
                      size="icon-xs"
                      disabled={rulePending}
                      aria-label={`Delete rule: ${rule.text}`}
                      onClick={() => void handleDeleteRule(rule)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                );
              })
            )}
          </SettingsSection>
        </div>
      </ScrollArea>
    </SidebarInset>
  );
}
