import { useOpenAction } from "../actions/useActionOrigin";
import { selectFleetEnvironments } from "@echo/client-runtime/state/fleet";
import { selectSpacePolicy, selectSpaceRules } from "@echo/client-runtime/state/policy";
import {
  DEFAULT_SPACE_BUDGETS,
  ECHO_RPC_METHODS,
  echoProviderReady,
  matchesBranchRule,
  type SpaceId,
  type EnvironmentId,
  type FleetEnvironment,
  type LandingMode,
  type LearnedRule,
  type SpaceBudgets,
  type SpacePolicy,
  type SpacePolicyPatch,
  type RuntimeMode,
} from "@echo/contracts";
import {
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  type ProviderInstanceId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import {
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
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
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import { WorkerModelSetting } from "./WorkerModelSetting";
import { useEcho } from "../EchoProvider";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  EMPTY_SERVER_PROVIDERS,
  InlineButton,
  Input,
  Label,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  ProviderModelPicker,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Switch,
  Toggle,
  ToggleGroup,
  cn,
  commitNumberFieldOnEnter,
  getCustomModelOptionsByInstance,
  providerInstanceEntriesFor,
  runtimeModeConfig,
  runtimeModeOptions,
  toastManager,
  useClientSettings,
  useEnvironmentProviders,
  useEnvironmentScopeDenied,
  useEnvironments,
  useGT,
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
  onCommit,
}: {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly disabled?: boolean;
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
      className="w-40 shrink-0"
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
    case "revocation_pending":
    case "removed":
      return "bg-destructive";
  }
}

export function SpaceRulesSections({ spaceId }: { readonly spaceId: SpaceId }) {
  const { state, isInitialLoading: isLoading, mutate, activeMasterEnvironmentId } = useEcho();
  const gt = useGT();
  const automationId = useId();
  const reviewId = useId();
  const denied = useEnvironmentScopeDenied(activeMasterEnvironmentId, AuthSettingsWriteScope);
  const readOnlyReason = denied
    ? gt`You need permission to edit settings on the Master to change these rules.`
    : state.status !== "connected" || state.error !== null
      ? gt`Reconnect to the Master to change these rules.`
      : undefined;
  const openAction = useOpenAction();
  const navigate = useNavigate();
  const { environments: t3Environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const clientSettings = useClientSettings();

  const [landingBranchInput, setLandingBranchInput] = useState("");
  const [protectedBranchInput, setProtectedBranchInput] = useState("");
  const [newRuleInput, setNewRuleInput] = useState("");
  const [showAddRule, setShowAddRule] = useState(false);

  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlyMap<string, SpacePolicyPatch>>(() => new Map());
  const [acknowledged, setAcknowledged] = useState<SpacePolicy | null>(null);

  const space = state.spaces.get(spaceId) ?? null;
  const synced = selectSpacePolicy(state, spaceId);
  // The RPC and the live feed can arrive in either order. Bridge the interval
  // with the Master's response, without replacing a newer policy from another client.
  const policy =
    synced && acknowledged?.spaceId === spaceId && acknowledged.updatedAt > synced.updatedAt
      ? acknowledged
      : synced;
  const rules = selectSpaceRules(state, spaceId);
  const environments = selectFleetEnvironments(state);

  const isDisabled = (key: string) => !!readOnlyReason || pending.has(key);

  const runWithPending = async <T,>(
    key: string,
    fn: () => Promise<T>,
    patch: SpacePolicyPatch = {},
  ) => {
    if (readOnlyReason || inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setPending((prev) => new Map(prev).set(key, patch));
    try {
      return await fn();
    } finally {
      inFlight.current.delete(key);
      setPending((prev) => {
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton shape="card" className="h-32 w-full" />
        <Skeleton shape="card" className="h-28 w-full" />
      </div>
    );
  }
  if (!space || !policy) return null;

  const updatePolicy = async (
    key: keyof SpacePolicyPatch,
    patch: SpacePolicyPatch,
    message = "Rule saved",
  ) => {
    return runWithPending(
      key,
      async () => {
        try {
          const saved = await mutate<SpacePolicy>(ECHO_RPC_METHODS.policyUpdate, {
            spaceId,
            patch,
          });
          setAcknowledged((last) => (last && last.updatedAt > saved.updatedAt ? last : saved));
          toastManager.add({ title: message });
          return true;
        } catch (err) {
          toastManager.add({
            title:
              key === "handleSmallThings"
                ? gt`Couldn’t save worker automation`
                : gt`Couldn’t save change`,
            description: err instanceof Error ? err.message : String(err),
            type: "error",
          });
          return false;
        }
      },
      patch,
    );
  };

  const handleAddLandingBranch = async () => {
    const branch = landingBranchInput.trim();
    if (!branch || isDisabled("landingBranches")) return;
    const saved = await updatePolicy(
      "landingBranches",
      { landingBranches: [...new Set([...policy.landingBranches, branch])] },
      `Added "${branch}" to auto-merge branches`,
    );
    if (saved) setLandingBranchInput("");
  };

  const handleAddProtectedBranch = async () => {
    const branch = protectedBranchInput.trim();
    if (!branch || isDisabled("protectedBranches")) return;
    const saved = await updatePolicy(
      "protectedBranches",
      { protectedBranches: [...new Set([...policy.protectedBranches, branch])] },
      `Protected branch "${branch}"`,
    );
    if (saved) setProtectedBranchInput("");
  };

  const closeAddRuleForm = () => {
    setShowAddRule(false);
    setNewRuleInput("");
  };

  const handleAddRule = async () => {
    const text = newRuleInput.trim();
    if (!text || isDisabled("rule:create")) return;
    await runWithPending("rule:create", async () => {
      try {
        await mutate<LearnedRule>(ECHO_RPC_METHODS.rulesCreate, {
          spaceId,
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
                spaceId,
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
    const nextBudgets: SpaceBudgets = {
      ...policy.budgets,
      [key]: nextValue,
    };
    void updatePolicy("budgets", { budgets: nextBudgets }, "Budget updated");
  };

  const isDefaultBudgets =
    policy.budgets.orchestratorRunsPerHour === DEFAULT_SPACE_BUDGETS.orchestratorRunsPerHour &&
    policy.budgets.orchestratorRunsPerDay === DEFAULT_SPACE_BUDGETS.orchestratorRunsPerDay &&
    policy.budgets.maxAutoFollowUpsWithoutProgress ===
      DEFAULT_SPACE_BUDGETS.maxAutoFollowUpsWithoutProgress &&
    policy.budgets.maxToolCallsPerRun === DEFAULT_SPACE_BUDGETS.maxToolCallsPerRun;

  const conflictingBranches = policy.landingBranches.filter((branch) =>
    matchesBranchRule(policy.protectedBranches, branch),
  );

  // The Orchestrator always runs on the active Master, even when the native
  // settings target or the first connected environment is a worker.
  const masterPresentation = t3Environments.find(
    (env) => env.environmentId === activeMasterEnvironmentId,
  );
  const configureMasterProvider = (instanceId?: ProviderInstanceId) => {
    if (!masterPresentation) return;
    void navigate({
      to: "/settings/providers",
      search: { machine: masterPresentation.environmentId, instanceId },
    });
  };
  const rawMasterProviders = masterPresentation
    ? (providersByEnvironment.get(masterPresentation.environmentId) ?? EMPTY_SERVER_PROVIDERS)
    : EMPTY_SERVER_PROVIDERS;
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
  const pickerEntries = allProviderEntries.filter(
    (entry) => entry.enabled && echoProviderReady(entry.snapshot),
  );
  const preferred = policy.orchestratorProfile.provider;
  const matchedProviderEntry = preferred
    ? pickerEntries.find(
        (entry) => entry.instanceId === (preferred === "claude" ? "claudeAgent" : preferred),
      )
    : pickerEntries[0];
  const unavailable =
    preferred &&
    !matchedProviderEntry?.models.some(({ slug }) => slug === policy.orchestratorProfile.model);
  const selectedModel =
    policy.orchestratorProfile.model ||
    matchedProviderEntry?.models.find((entry) => !entry.isLegacy)?.slug ||
    "";
  const activeInstanceId =
    matchedProviderEntry?.instanceId ?? (policy.orchestratorProfile.provider as ProviderInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    unifiedSettings,
    rawMasterProviders,
    activeInstanceId,
    selectedModel,
  );

  const effortDescriptor = rawMasterProviders
    .find((provider) => provider.instanceId === activeInstanceId)
    ?.models.find((model) => model.slug === policy.orchestratorProfile.model)
    ?.capabilities?.optionDescriptors?.find(isReasoningControl);
  const effortChoices =
    effortDescriptor?.type === "select" ? selectableProviderOptionChoices(effortDescriptor) : [];
  const selectedEffort = effortChoices.find(
    (choice) => choice.id === policy.orchestratorProfile.effort,
  );

  const handleSelectOrchestratorModel = (instanceId: ProviderInstanceId, model: string) => {
    const trimmedModel = model.trim();
    if (!trimmedModel || isDisabled("orchestratorProfile")) return;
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
    (env) => env.status !== "revocation_pending" && !selectedMachineSet.has(env.environmentId),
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
    <div className="flex flex-col gap-6">
      <SettingsSection
        id="space-rules"
        title={gt`Automation & approvals`}
        description={readOnlyReason}
      >
        <SettingsRow
          title={
            <Label
              className="text-sm leading-5"
              htmlFor={automationId}
            >{gt`Automate routine worker tasks`}</Label>
          }
          description={
            <span id={automationId + "-description"}>
              {gt`Let Echo start workers, send follow-ups, answer routine questions and archive completed workers within this Space’s budgets. Turn this off to approve each task in Actions.`}
            </span>
          }
          control={
            <Switch
              id={automationId}
              aria-describedby={automationId + "-description"}
              aria-busy={pending.has("handleSmallThings")}
              checked={
                pending.get("handleSmallThings")?.handleSmallThings ?? policy.handleSmallThings
              }
              disabled={isDisabled("handleSmallThings")}
              aria-label={gt`Automate routine worker tasks`}
              onCheckedChange={(checked) =>
                void updatePolicy(
                  "handleSmallThings",
                  { handleSmallThings: checked },
                  checked
                    ? gt`Routine worker tasks are automatic`
                    : gt`Echo will ask before routine worker tasks`,
                )
              }
            />
          }
        />

        <SettingsRow
          title={
            <span className="inline-flex items-center gap-1.5">
              {gt`Always requires approval`}
              <LockIcon aria-hidden className="size-3.5 text-muted-foreground" />
            </span>
          }
          description={gt`Echo asks you about worker permission requests, supervised assistance, model overrides and force pushes. Other pushes and pull requests follow the branch rules below.`}
        />
      </SettingsSection>

      {/* 2. Review */}
      <SettingsSection title="Review">
        <SettingsRow
          title={
            <Label className="text-sm leading-5" htmlFor={reviewId}>
              A second agent reviews every result before you see it
            </Label>
          }
          description="Read-only review threads inspect settled work and send findings back to the worker. A Review Action opens once the review comes back clean or reaches the round limit."
          control={
            <Switch
              id={reviewId}
              aria-busy={pending.has("reviewEnabled")}
              checked={pending.get("reviewEnabled")?.reviewEnabled ?? policy.reviewEnabled}
              disabled={isDisabled("reviewEnabled")}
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
              disabled={
                !policy.reviewEnabled ||
                isDisabled("reviewEnabled") ||
                isDisabled("reviewMaxRounds")
              }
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
              disabled={isDisabled("landingMode")}
              onValueChange={(vals) => {
                const next = vals[0] as LandingMode | undefined;
                if (!next || next === policy.landingMode) return;
                void updatePolicy("landingMode", { landingMode: next });
              }}
            >
              <Toggle value="ask" variant="segmented" size="segmented">
                Prepare, then ask
              </Toggle>
              <Toggle value="merge" variant="segmented" size="segmented">
                Auto-merge listed
              </Toggle>
            </ToggleGroup>
          }
        />

        {policy.landingMode === "merge" ? (
          <SettingsRow
            title="Auto-merge target branches"
            description="Only pull requests targeting these branches can merge automatically."
          >
            <div className="space-y-2.5 pt-2.5 pb-2">
              <div className="flex flex-wrap gap-1.5">
                {policy.landingBranches.length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    No branches listed. Every merge will still ask first.
                  </span>
                ) : (
                  policy.landingBranches.map((branch) => {
                    const isConflict = conflictingBranches.includes(branch);
                    return (
                      <Badge
                        key={branch}
                        variant={isConflict ? "warning" : "secondary"}
                        className="gap-1 font-mono text-xs"
                      >
                        {isConflict ? <AlertTriangleIcon className="size-3" /> : null}
                        <span>{branch}</span>
                        <Button
                          variant="ghost-muted"
                          size="icon-tiny"
                          disabled={isDisabled("landingBranches")}
                          aria-label={`Remove ${branch} from auto-merge branches`}
                          className="ml-0.5 rounded-xs"
                          onClick={() =>
                            void updatePolicy("landingBranches", {
                              landingBranches: policy.landingBranches.filter((b) => b !== branch),
                            })
                          }
                        >
                          <XIcon className="size-3" />
                        </Button>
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
                  disabled={isDisabled("landingBranches")}
                  onChange={(e) => setLandingBranchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddLandingBranch();
                  }}
                />
                <Button
                  variant="outline"
                  size="compact"
                  disabled={!landingBranchInput.trim() || isDisabled("landingBranches")}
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
                      {conflictingBranches.length === 1 ? "matches" : "match"} a protected branch
                      rule. Merging still requires your approval.
                    </p>
                    <div>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={isDisabled("landingBranches")}
                        onClick={() =>
                          void updatePolicy(
                            "landingBranches",
                            {
                              landingBranches: policy.landingBranches.filter(
                                (b) => !conflictingBranches.includes(b),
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
          </SettingsRow>
        ) : null}

        {/* Protected branches (always visible, neutral styling) */}
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>Protected branches</span>
              <LockIcon className="size-3.5 text-muted-foreground" />
            </span>
          }
          description={gt`Echo can push unprotected branches and open pull requests automatically. For protected branches, Echo asks before pushing, opening a pull request from that branch or merging into it. Use a branch name, a prefix like release/* or * for all branches.`}
        >
          <div className="space-y-2.5 pt-2.5 pb-2">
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
                    <Button
                      variant="ghost-muted"
                      size="icon-tiny"
                      disabled={isDisabled("protectedBranches")}
                      aria-label={`Unprotect ${branch}`}
                      className="ml-0.5 rounded-xs"
                      onClick={() =>
                        void updatePolicy("protectedBranches", {
                          protectedBranches: policy.protectedBranches.filter((b) => b !== branch),
                        })
                      }
                    >
                      <XIcon className="size-3" />
                    </Button>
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
                disabled={isDisabled("protectedBranches")}
                onChange={(e) => setProtectedBranchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddProtectedBranch();
                }}
              />
              <Button
                variant="outline"
                size="compact"
                disabled={!protectedBranchInput.trim() || isDisabled("protectedBranches")}
                onClick={handleAddProtectedBranch}
              >
                <PlusIcon className="size-3.5" />
                <span>Protect</span>
              </Button>
            </div>

            {policy.landingMode !== "merge" && conflictingBranches.length > 0 ? (
              <p className="text-2xs text-warning-foreground">
                {conflictingBranches.join(", ")} {conflictingBranches.length === 1 ? "is" : "are"}{" "}
                protected even if you enable auto-merge.
              </p>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>

      {/* 4. Orchestrator & workers */}
      <SettingsSection title="Orchestrator & workers">
        <SettingsRow
          title="Orchestrator model"
          description={
            unavailable
              ? `The selected account or model is unavailable. Choose a signed-in Claude Code or Codex account on the Master to resume coordination.`
              : `${preferred ? "" : "Automatic selection. "}Claude Code and Codex support restricted orchestration and read-only side chats. Changes apply on the next turn. Workers can use other providers.`
          }
          control={
            masterPresentation && pickerEntries.length > 0 ? (
              <ProviderModelPicker
                environmentId={masterPresentation.environmentId}
                activeInstanceId={activeInstanceId}
                model={selectedModel}
                lockedProvider={null}
                instanceEntries={pickerEntries}
                modelOptionsByInstance={modelOptionsByInstance}
                disabled={isDisabled("orchestratorProfile")}
                popupAlign="end"
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                triggerAriaLabel="Orchestrator model"
                onOpenProviderSetup={configureMasterProvider}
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
                  disabled={!masterPresentation}
                  title={
                    masterPresentation
                      ? undefined
                      : "Connect to the Master to configure its providers."
                  }
                  onClick={() => configureMasterProvider()}
                >
                  Configure providers
                </Button>
              </div>
            )
          }
        />

        {effortChoices.length > 0 && (
          <SettingsRow
            title="Reasoning effort"
            description="Use the model default or choose an effort level for this Space’s orchestrator."
            control={
              <Select
                value={selectedEffort?.id ?? ""}
                disabled={isDisabled("orchestratorProfile")}
                onValueChange={(effort) => {
                  if (effort === null) return;
                  const { provider, model } = policy.orchestratorProfile;
                  void updatePolicy("orchestratorProfile", {
                    orchestratorProfile: { provider, model, ...(effort ? { effort } : {}) },
                  });
                }}
              >
                <SelectTrigger size="sm" aria-label="Reasoning effort">
                  <SelectValue>{selectedEffort?.label ?? "Model default"}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="">Model default</SelectItem>
                  {effortChoices.map((choice) => (
                    <SelectItem key={choice.id} value={choice.id}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )}

        <WorkerModelSetting
          machines={policy.machines}
          masterEnvironmentId={masterPresentation?.environmentId}
          selection={policy.workerModelSelection}
          disabled={isDisabled("workerModelSelection")}
          onChange={(workerModelSelection) =>
            void updatePolicy("workerModelSelection", { workerModelSelection })
          }
        />
        <SettingsRow
          title="Worker thread runtime mode"
          description="Default runtime mode when Echo launches new worker threads for this space."
          control={
            <Select
              value={policy.threadRuntimeMode}
              disabled={isDisabled("threadRuntimeMode")}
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
                  Workers can run commands without asking you. Echo’s branch rules apply to
                  operations the orchestrator requests through Echo. They cannot restrict commands a
                  worker runs directly.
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
                          {!env || env.status === "revocation_pending"
                            ? "Disabled"
                            : env.role === "master"
                              ? "Workspace host"
                              : env.status === "connected" ? "Ready" : "Offline"}
                        </Badge>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label="Move machine up"
                          disabled={isDisabled("machines") || idx === 0}
                          onClick={() => moveMachine(idx, -1)}
                        >
                          <ArrowUpIcon className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label="Move machine down"
                          disabled={isDisabled("machines") || idx === selectedMachineIds.length - 1}
                          onClick={() => moveMachine(idx, 1)}
                        >
                          <ArrowDownIcon className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label="Remove machine from order"
                          disabled={isDisabled("machines")}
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
                Automatic: Echo uses any connected server in your fleet.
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
                    disabled={isDisabled("machines")}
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
            disabled={isDisabled("budgets") || isDefaultBudgets}
            onClick={() =>
              void updatePolicy(
                "budgets",
                { budgets: DEFAULT_SPACE_BUDGETS },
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
                disabled={isDisabled("budgets")}
                onCommit={(next) => updateBudgetField(field.key, next)}
              />
            }
          />
        ))}
      </SettingsSection>

      {/* 6. Learned & manual rules */}
      <SettingsSection
        title={
          rules.length > 0 ? `Learned & manual rules (${rules.length})` : "Learned & manual rules"
        }
        description="Guides routine choices. Never overrides safeguards set above."
        headerAction={
          <Button
            variant="outline"
            size="xs"
            disabled={!!readOnlyReason}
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
          <div className="flex flex-col gap-2 bg-muted/40 px-3 py-3 sm:flex-row sm:items-center sm:px-4">
            <Input
              autoFocus
              size="compact"
              className="flex-1"
              placeholder="e.g. Rebase on main before opening a pull request"
              value={newRuleInput}
              disabled={isDisabled("rule:create")}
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
                size="compact"
                disabled={!newRuleInput.trim() || isDisabled("rule:create")}
                onClick={() => void handleAddRule()}
              >
                Save rule
              </Button>
              <Button variant="ghost-muted" size="compact" onClick={closeAddRuleForm}>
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
            const rulePending = isDisabled(`rule:${rule.id}`);
            return (
              <SettingsRow
                key={rule.id}
                title={
                  <span className={cn(!rule.enabled && "text-muted-foreground line-through")}>
                    {rule.text}
                  </span>
                }
                status={
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground tabular-nums">
                    {rule.sourceActionId ? (
                      <InlineButton
                        tone="muted"
                        className="text-2xs"
                        onClick={() => openAction(rule.sourceActionId!, { spaceId })}
                      >
                        <span>From Action</span>
                        <ArrowUpRightIcon className="size-3" />
                      </InlineButton>
                    ) : (
                      <span>Added manually</span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{relativeTime(rule.createdAt)}</span>
                  </div>
                }
                control={
                  <div className="flex items-center gap-2">
                    <Switch
                      size="sm"
                      checked={rule.enabled}
                      disabled={rulePending}
                      aria-label={`Toggle rule: ${rule.text}`}
                      onCheckedChange={(checked) => void handleToggleRule(rule, Boolean(checked))}
                    />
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
                }
              />
            );
          })
        )}
      </SettingsSection>
    </div>
  );
}
