import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import {
  clampManagedRuntimeMode,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ProjectId,
  type RuntimeMode,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { useState } from "react";
import { ScheduledTaskPermissions } from "../settings/ScheduledTaskPermissions";
import { Input, runtimeModeConfig, runtimeModeOptions, useGT, useMessages } from "../t3";

export interface ScheduledTaskRuntimeModeInput {
  readonly pickedMode: RuntimeMode | null;
  readonly editing: boolean;
  readonly draftRuntimeMode: RuntimeMode;
  readonly boundThreadRuntimeMode: RuntimeMode | undefined;
  readonly bound: boolean;
  readonly settings: ServerSettings;
  readonly project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | undefined;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
}

export function resolveScheduledTaskRuntimeMode(input: ScheduledTaskRuntimeModeInput) {
  const permitted = runtimeModeOptions.filter(
    (mode) =>
      managedRuntimeModeDenial(input.managedPolicy, mode) === undefined &&
      (!input.supportedRuntimeModes?.length || input.supportedRuntimeModes.includes(mode)),
  );
  const preferred =
    input.pickedMode ??
    (input.editing
      ? input.draftRuntimeMode
      : resolveProjectSettings(input.settings, input.project?.id ?? null, input.project).settings
          .defaultRuntimeMode);
  const clamped = clampManagedRuntimeMode(input.managedPolicy, preferred) ?? preferred;
  const selectedMode = input.bound
    ? input.boundThreadRuntimeMode
    : (permitted.find((mode) => mode === clamped) ??
      permitted.find((mode) => mode === "approval-required"));
  return { permitted, selectedMode };
}

export interface ScheduledTaskLaunchInput {
  readonly scopeKey: string;
  readonly draft: {
    readonly editingId: string | null;
    readonly threadId: string;
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | null;
  };
  readonly settings: ServerSettings;
  readonly selectedProject:
    | (LegacyProjectSettingsFields & { readonly id: ProjectId; readonly workspaceRoot: string })
    | undefined;
  readonly boundThread:
    | {
        readonly runtimeMode?: RuntimeMode | undefined;
        readonly modelSelection?: ModelSelection | null | undefined;
        readonly worktreePath?: string | null | undefined;
      }
    | null
    | undefined;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly activeSelection: ModelSelection | null;
  readonly disabled: boolean;
}

export function useScheduledTaskLaunch(input: ScheduledTaskLaunchInput) {
  const gt = useGT();
  const messages = useMessages();
  const [picked, setPicked] = useState<{
    readonly scopeKey: string;
    readonly mode: RuntimeMode | null;
  }>({
    scopeKey: input.scopeKey,
    mode: null,
  });
  if (picked.scopeKey !== input.scopeKey) {
    setPicked({ scopeKey: input.scopeKey, mode: null });
  }
  const pickedMode = picked.scopeKey === input.scopeKey ? picked.mode : null;
  const bound = Boolean(input.draft.threadId);
  const choices = runtimeModeOptions.map((mode) => {
    const config = runtimeModeConfig[mode];
    const base = {
      mode,
      icon: config.icon,
      label: messages(config.label),
      description: messages(config.description),
    };
    const disabledReason = managedRuntimeModeDenial(input.managedPolicy, mode, messages);
    return disabledReason === undefined ? base : { ...base, disabledReason };
  });
  const { permitted, selectedMode } = resolveScheduledTaskRuntimeMode({
    pickedMode,
    editing: Boolean(input.draft.editingId),
    draftRuntimeMode: input.draft.runtimeMode,
    boundThreadRuntimeMode: input.boundThread?.runtimeMode,
    bound,
    settings: input.settings,
    project: input.selectedProject,
    managedPolicy: input.managedPolicy,
    supportedRuntimeModes: input.supportedRuntimeModes,
  });

  const blocked = !bound && !selectedMode;
  const selection = bound
    ? (input.boundThread?.modelSelection ?? input.draft.modelSelection)
    : input.activeSelection;
  const boundWorkspace = bound ? (
    <Input
      id="scheduled-task-workspace"
      readOnly
      value={
        input.boundThread?.worktreePath ??
        input.selectedProject?.workspaceRoot ??
        gt`Thread checkout`
      }
    />
  ) : null;
  const permissions = (
    <ScheduledTaskPermissions
      choices={choices}
      selectedMode={selectedMode}
      supported={input.supportedRuntimeModes}
      permitted={permitted}
      disabled={input.disabled}
      bound={bound}
      onChange={(mode) => setPicked({ scopeKey: input.scopeKey, mode })}
    />
  );

  return {
    blocked,
    boundWorkspace,
    permissions,
    runtimeMode: selectedMode ?? input.draft.runtimeMode,
    selection,
    workspaceStrategy: (
      strategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
    ): OrchestrationV2ThreadLaunchWorkspaceStrategy => (bound ? { type: "root" } : strategy),
  };
}
