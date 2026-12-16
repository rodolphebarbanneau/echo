import {
  isProviderAvailable,
  ModelSelection,
  resolveProjectProviderInstanceEnabled,
  ServerProviders,
  ServerSettings,
  type ProjectId,
} from "@t3tools/contracts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";
import { epochMillis } from "../time.ts";

const decodeRemoteSettings = Schema.decodeUnknownSync(
  Schema.toCodecJson(Schema.Struct({ settings: ServerSettings, providers: ServerProviders })),
);
const decodeProjectDefault = Schema.decodeUnknownSync(Schema.NullOr(ModelSelection));
const decodeOverride = Schema.decodeSync(ModelSelection);

export class WorkerModelConfigurationError extends Schema.TaggedError<
  WorkerModelConfigurationError,
  { readonly brand: unique symbol }
>()("WorkerModelConfigurationError", { message: Schema.String }) {}

/** Decode only the native data needed for a launch. Do not copy a worker's settings
 * or raw validation errors (which can include private configuration) into an Action. */
export function readRemoteWorkerConfig(config: unknown, project: Record<string, unknown>) {
  try {
    const snapshot = decodeRemoteSettings(config);
    return {
      ...snapshot,
      project: {
        defaultModelSelection: snapshot.settings.projectSettingsFolded
          ? null
          : decodeProjectDefault(project.defaultModelSelection ?? null),
      },
    };
  } catch {
    throw new WorkerModelConfigurationError({
      message:
        "Cannot read the target machine’s T3 Code model settings. Check the connection and provider configuration.",
    });
  }
}

export function readWorkerOverride(provider: unknown, model: unknown): ModelSelection | null {
  if (provider === undefined && model === undefined) return null;
  try {
    return decodeOverride({ instanceId: provider, model });
  } catch {
    throw new Error("A worker model override needs both a provider instance ID and a model.");
  }
}

/** Respect the native Project override map (including settings written for grouped
 * repositories). Never infer a provider account or model from catalog order. */
export function resolveWorkerModel(input: {
  readonly launch: {
    readonly projectId: ProjectId;
    readonly purpose?: string;
    readonly provider?: string;
    readonly model?: string;
  };
  readonly workerModel?: ModelSelection | null | undefined;
  readonly project: { readonly defaultModelSelection?: ModelSelection | null };
  readonly providers: ServerProviders;
  readonly settings: ServerSettings;
}): ModelSelection {
  const { launch, providers, settings } = input;
  const now = epochMillis();
  const available = (selection: ModelSelection) => {
    const { instanceId, model } = selection;
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    if (
      !provider?.enabled ||
      !provider.installed ||
      !isProviderAvailable(provider) ||
      provider.status === "error" ||
      provider.status === "disabled" ||
      provider.auth.status === "unauthenticated" ||
      !resolveProjectProviderInstanceEnabled(settings, launch.projectId, instanceId) ||
      exhaustedUsageWindow(provider, now, model)
    )
      return false;
    const advertised = provider.models.find(
      (entry) => entry.slug === model || entry.aliases?.includes(model),
    );
    if (
      advertised?.subProvider &&
      provider.subProviders?.some(
        (backend) => backend.name === advertised.subProvider && backend.unavailableReason,
      )
    )
      return false;
    const config = settings.providerInstances[instanceId]?.config as
      | { customModels?: unknown }
      | undefined;
    const custom =
      advertised?.isCustom ||
      readCustomModelEntries(config?.customModels).some((entry) => entry.slug === model);
    if (custom) return true;
    const hidden = settings.providerModelPreferences?.[instanceId]?.hiddenModels;
    return Boolean(
      advertised &&
      !advertised.isLegacy &&
      !hidden?.includes(model) &&
      !hidden?.includes(advertised.slug),
    );
  };

  // A fixed choice is a cost boundary. Never substitute another model for it.
  const override = readWorkerOverride(launch.provider, launch.model);
  const pinned = override ?? input.workerModel;
  const review = launch.purpose === "review";
  if (pinned) {
    if (available(pinned)) return pinned;
    const role = review ? "Review" : "Worker";
    const remedy = override ? "Remove the launch override" : `Change the Space’s ${role} model`;
    throw new WorkerModelConfigurationError({
      message: `${role} model ${pinned.instanceId} / ${pinned.model} is unavailable on the target machine. ${remedy} or enable that model for the Project.`,
    });
  }

  if (review)
    throw new WorkerModelConfigurationError({
      message: "Choose an Orchestrator model or a separate Review model in Settings → Spaces.",
    });

  const project = resolveProjectSettings(settings, launch.projectId, input.project);
  for (const candidate of [
    project.settings.defaultModelSelection,
    settings.defaultModelSelection,
    settings.fallbackModelSelection,
  ]) {
    if (candidate && available(candidate)) return candidate;
  }
  throw new WorkerModelConfigurationError({
    message:
      "No usable worker model is configured. Choose a Worker model in Settings → Spaces or set the target Project’s New threads model in T3 Code.",
  });
}
