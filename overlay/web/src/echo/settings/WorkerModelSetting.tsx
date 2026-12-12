import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  Button,
  EMPTY_SERVER_PROVIDERS,
  ProviderModelPicker,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  TraitsPicker,
  createModelSelection,
  getCustomModelOptionsByInstance,
  pickModelSelection,
  providerInstanceEntriesFor,
  useClientSettings,
  useEnvironmentProviders,
  useEnvironments,
} from "../t3";

export function WorkerModelSetting({
  machines,
  masterEnvironmentId,
  selection,
  disabled,
  onChange,
}: {
  readonly machines: readonly EnvironmentId[];
  readonly masterEnvironmentId: EnvironmentId | undefined;
  readonly selection: ModelSelection | null;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection | null) => void;
}) {
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const byEnvironment = useEnvironmentProviders();
  const clientSettings = useClientSettings();
  // Only the picker uses a representative catalog. Launches always resolve and
  // validate against the actual target Project, including on remote machines.
  const candidates = [...machines, masterEnvironmentId].flatMap((id) =>
    environments.filter((environment) => environment.environmentId === id),
  );
  const source =
    candidates.find((environment) => byEnvironment.get(environment.environmentId)?.length) ??
    candidates[0];
  const providers = (source && byEnvironment.get(source.environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const settings = source?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const selectedEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const active = selectedEntry ?? entries.find((entry) => entry.enabled) ?? entries[0];
  const modelOptions = getCustomModelOptionsByInstance(
    {
      ...settings,
      ...clientSettings,
      favorites: settings.favorites ?? clientSettings.favorites,
      providerModelPreferences:
        settings.providerModelPreferences ?? clientSettings.providerModelPreferences,
    },
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const inherited = "Use Project settings";
  const label = selection ? `${selection.instanceId} / ${selection.model}` : inherited;
  return (
    <SettingsRow
      id="space-worker-model"
      title="Worker model"
      description={
        selection
          ? "Workers use this model across the Space. If it’s unavailable on the target machine, the launch stops."
          : "Use each Project’s New threads model, then the target machine’s default and fallback models."
      }
      resetAction={
        selection ? (
          <SettingResetButton
            ariaLabel="Reset worker model to Project settings"
            tooltip={inherited}
            disabled={disabled}
            onClick={() => onChange(null)}
          />
        ) : null
      }
      control={
        active && source ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={source.environmentId}
              activeInstanceId={active.instanceId}
              model={selectedEntry && selection ? selection.model : ""}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              disabled={disabled}
              popupAlign="end"
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel="Worker model"
              {...(!selectedEntry ? { triggerLabel: label } : {})}
              onOpenProviderSetup={(instanceId) =>
                void navigate({
                  to: "/settings/providers",
                  search: { machine: source.environmentId, instanceId },
                })
              }
              onInstanceModelChange={(instanceId, model) =>
                onChange(pickModelSelection(selection, instanceId, model))
              }
            />
            {selection && selectedEntry ? (
              <TraitsPicker
                provider={selectedEntry.driverKind}
                models={selectedEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                disabled={disabled}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  onChange(createModelSelection(selection.instanceId, selection.model, options))
                }
              />
            ) : null}
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <span className="break-all text-sm text-muted-foreground">{label}</span>
            <Button
              variant="outline"
              size="xs"
              disabled={!source}
              onClick={() => {
                if (source) {
                  void navigate({
                    to: "/settings/providers",
                    search: { machine: source.environmentId },
                  });
                }
              }}
            >
              Configure providers
            </Button>
          </div>
        )
      }
    />
  );
}
