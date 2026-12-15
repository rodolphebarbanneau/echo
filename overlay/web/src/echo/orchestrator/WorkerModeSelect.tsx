import type { EnvironmentId, RuntimeMode, SpacePolicy } from "@echo/contracts";
import { useEcho } from "../EchoProvider";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  requestConfirmDialog,
  resolveRuntimeModeOptions,
  runtimeModeOptions,
  useEnvironmentProviders,
  useEnvironments,
  useGT,
  useMessages,
} from "../t3";
import { workerModeRestrictions, type Worker } from "./workerPermissions";

interface Props {
  readonly policy: SpacePolicy;
  readonly worker?: Worker;
  readonly modes: ReturnType<ReturnType<typeof useWorkerModeOptions>>;
  readonly value: RuntimeMode;
  readonly disabled: boolean;
  readonly onChange: (mode: RuntimeMode) => void;
}

/** Use the same native limits for each row and for the bulk action. A Space can span
 * machines, so warn on partial support and disable a default only if none can use it. */
export function useWorkerModeOptions() {
  const gt = useGT();
  const messages = useMessages();
  const { state, activeHostEnvironmentId } = useEcho();
  const { presentationById } = useEnvironments();
  const providers = useEnvironmentProviders();
  const options = resolveRuntimeModeOptions(runtimeModeOptions, undefined, messages);
  return (policy: SpacePolicy, worker?: Worker, workerProvider?: string) => {
    const targets = new Set<EnvironmentId>();
    if (worker) targets.add(worker.environmentId);
    else {
      for (const member of state.members) {
        if (member.spaceId === policy.spaceId) targets.add(member.project.environmentId);
      }
      if (!targets.size && activeHostEnvironmentId) targets.add(activeHostEnvironmentId);
    }
    const providerId = worker ? workerProvider : policy.workerModelSelection?.instanceId;
    const limits = [...targets].map((id) => {
      const config = presentationById.get(id)?.serverConfig;
      const provider = providers.get(id)?.find((item) => item.instanceId === providerId);
      return {
        name: state.environments.get(id)?.name ?? id,
        modes: resolveRuntimeModeOptions(runtimeModeOptions, config?.managedPolicy, messages),
        supported: provider?.supportedRuntimeModes,
        unverified: !config || !provider,
      };
    });
    return options.map((option, index) => ({
      ...option,
      ...workerModeRestrictions(
        option.mode,
        limits.map(({ name, modes, supported }) => ({
          name,
          machineDenial: modes[index]?.disabledReason,
          supported,
        })),
        gt`This provider falls back to Supervised for this mode.`,
      ),
      unverified: limits.some((limit) => limit.unverified),
    }));
  };
}

export function WorkerModeSelect({ policy, worker, value, modes, disabled, onChange }: Props) {
  const gt = useGT();
  const { state } = useEcho();
  const selected = modes.find((option) => option.mode === value);

  const select = async (mode: RuntimeMode | null) => {
    const option = modes.find((item) => item.mode === mode);
    if (!mode || !option || disabled || mode === value || option.disabled) return;
    if (mode === "full-access") {
      const name = worker ? worker.title : state.spaces.get(policy.spaceId)?.name;
      const prompt = worker
        ? gt`Give “${name}” full access? It can run commands and change files without asking you.`
        : gt`Give new workers in “${name}” full access? They can run commands and change files without asking you. Existing workers keep their permissions.`;
      if (!(await requestConfirmDialog([prompt, option.warning].filter(Boolean).join("\n\n"))))
        return;
    }
    onChange(mode);
  };
  const picker = (
    <Select value={value} disabled={disabled} onValueChange={(mode) => void select(mode)}>
      <SelectTrigger
        size="sm"
        aria-label={worker ? gt`Permissions for ${worker.title}` : gt`New worker permissions`}
      >
        {selected && <selected.icon className="size-3.5 shrink-0 text-muted-foreground" />}
        <SelectValue>{selected?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {modes.map((option) => {
          return (
            <SelectItem key={option.mode} value={option.mode} disabled={option.disabled}>
              <span className="grid max-w-72 gap-0.5">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <option.icon className="size-3.5 shrink-0 text-muted-foreground" />
                  {option.label}
                </span>
                <span className="text-xs leading-4 text-muted-foreground">
                  {option.description}
                </span>
                {option.warning && (
                  <span className="text-xs leading-4 whitespace-pre-line text-warning-foreground">
                    {option.warning}
                  </span>
                )}
              </span>
            </SelectItem>
          );
        })}
      </SelectPopup>
    </Select>
  );
  return selected?.warning ? (
    <div className="flex max-w-56 flex-col items-end gap-1">
      {picker}
      <p className="text-right text-xs whitespace-pre-line text-warning-foreground">
        {selected.warning}
      </p>
    </div>
  ) : (
    picker
  );
}
