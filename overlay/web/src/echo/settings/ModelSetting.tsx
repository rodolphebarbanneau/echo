import { echoProviderReady, type OrchestratorProfile } from "@echo/contracts";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProviders,
  type ServerSettings,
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

const roles = {
  orchestrator: {
    title: "Orchestrator model",
    fallback: "Automatic",
    description:
      "Plans work and coordinates threads. Choose a signed-in Claude Code or Codex account on the Master.",
  },
  worker: {
    title: "Worker model",
    fallback: "Use Project settings",
    description:
      "New workers use the Project’s New threads model, then the machine’s defaults, unless you choose a model here.",
  },
  review: {
    title: "Review model",
    fallback: "Use Orchestrator model",
    description:
      "New reviews use this Space’s Orchestrator model in a separate thread on the worker’s machine.",
  },
  action: {
    title: "Action questions",
    fallback: "Use Orchestrator model",
    description:
      "Answers Ask first in a read-only side chat. Choose a lighter model for quick explanations.",
  },
  widget: {
    title: "Widget Studio model",
    fallback: "Use Orchestrator model",
    description: "Builds and edits widgets. Refreshing a widget doesn’t use a model.",
  },
} as const;

type ModelSettingProps = {
  readonly id: string;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection | null) => void;
} & (
  | { role: "orchestrator"; profile: OrchestratorProfile }
  | { role: "action" | "widget"; selection: ModelSelection | null }
  | {
      role: "worker" | "review";
      machines: readonly EnvironmentId[];
      selection: ModelSelection | null;
    }
);

export function ModelSetting(
  props: ModelSettingProps & { readonly masterEnvironmentId: EnvironmentId | null | undefined },
) {
  const { masterEnvironmentId } = props;
  const machines = "machines" in props ? props.machines : [];
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const byEnvironment = useEnvironmentProviders();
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
  return (
    <ModelSettingView
      {...props}
      environmentId={source?.environmentId}
      providers={providers}
      settings={settings}
      onConfigure={(instanceId) => {
        if (source)
          void navigate({
            to: "/settings/providers",
            search: { machine: source.environmentId, instanceId },
          });
      }}
    />
  );
}

export function ModelSettingView(
  props: ModelSettingProps & {
    readonly environmentId: EnvironmentId | undefined;
    readonly providers: ServerProviders;
    readonly settings: ServerSettings;
    readonly onConfigure: (instanceId?: ProviderInstanceId) => void;
  },
) {
  const { id, role, disabled, onChange, providers, settings, environmentId, onConfigure } = props;
  const { title, fallback, description } = roles[role];
  const worker = "machines" in props;
  const clientSettings = useClientSettings();
  const catalog = providerInstanceEntriesFor(providers, settings, null);
  const entries = worker
    ? catalog
    : catalog.filter((entry) => entry.enabled && echoProviderReady(entry.snapshot));
  const profile = props.role === "orchestrator" ? props.profile : null;
  const preferred =
    profile?.options === undefined &&
    profile?.provider === "claude" &&
    !providers.some((p) => p.instanceId === "claude")
      ? "claudeAgent"
      : profile?.provider;
  const automatic = providers.find(echoProviderReady);
  const instanceId =
    props.role === "orchestrator"
      ? preferred || automatic?.instanceId
      : props.selection?.instanceId;
  const selectedEntry = entries.find((entry) => entry.instanceId === instanceId);
  const active = selectedEntry ?? entries.find((entry) => entry.enabled) ?? entries[0];
  const defaultSlug = automatic?.models.find((entry) => !entry.isLegacy && entry.slug.trim())?.slug;
  const slug =
    props.role === "orchestrator" ? profile?.model || defaultSlug : props.selection?.model;
  const model = selectedEntry?.models.find((entry) => entry.slug === slug && !entry.isLegacy);
  const legacyEffort =
    model?.capabilities?.optionDescriptors?.find(isReasoningControl)?.id ??
    (selectedEntry?.driverKind === "codex" ? "reasoningEffort" : "effort");
  const selection =
    props.role !== "orchestrator"
      ? props.selection
      : instanceId && slug
        ? createModelSelection(
            instanceId as ProviderInstanceId,
            slug,
            props.profile.options ??
              (props.profile.effort
                ? [{ id: legacyEffort, value: props.profile.effort }]
                : undefined),
          )
        : null;
  const explicit = props.role === "orchestrator" ? !!preferred : !!selection;
  const unavailable = explicit && (!selectedEntry || !model);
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
  const label = selection ? `${selection.instanceId} / ${selection.model}` : fallback;
  return (
    <SettingsRow
      id={id}
      title={title}
      description={
        unavailable
          ? worker
            ? "This model isn’t listed on the selected machine. Echo checks the target before launching and stops if the model is unavailable."
            : "This account or model is unavailable. Choose a signed-in Claude Code or Codex account on the Master."
          : role === "orchestrator" && !explicit
            ? "Automatic. Uses an available Claude Code or Codex account on the Master. Choose a model to pin it."
            : worker && explicit
              ? "New " +
                (role === "review" ? "reviews" : "workers") +
                " use this model. If it’s unavailable on the target machine, the launch stops."
              : description
      }
      resetAction={
        explicit ? (
          <SettingResetButton
            ariaLabel={`Reset ${title.toLowerCase()} to ${fallback.replace(/^Use /u, "")}`}
            tooltip={fallback}
            disabled={disabled}
            onClick={() => onChange(null)}
          />
        ) : null
      }
      control={
        active && environmentId ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={active.instanceId}
              model={selectedEntry && selection ? selection.model : ""}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              disabled={disabled}
              popupAlign="end"
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={title}
              {...(!selectedEntry || unavailable ? { triggerLabel: label } : {})}
              onOpenProviderSetup={onConfigure}
              onInstanceModelChange={(instanceId, model) =>
                onChange(pickModelSelection(selection, instanceId, model))
              }
            />
            {selection && selectedEntry && !unavailable ? (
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
              disabled={!environmentId}
              onClick={() => onConfigure()}
            >
              Configure providers
            </Button>
          </div>
        )
      }
    />
  );
}
