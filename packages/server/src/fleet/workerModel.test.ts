import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { readRemoteWorkerConfig, readWorkerOverride, resolveWorkerModel } from "./workerModel.ts";

const launch = { projectId: ProjectId.make("project") };
const instanceId = ProviderInstanceId.make("codex");
const premium = { instanceId, model: "premium" };
const cheap = { instanceId, model: "cheap", options: [{ id: "effort", value: "low" }] };
const provider = {
  instanceId,
  driver: "codex",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [premium, cheap].map(({ model }) => ({
    slug: model,
    name: model,
    isCustom: false,
    capabilities: null,
  })),
};
function config(settings: Record<string, unknown>, project: Record<string, unknown> = {}) {
  return { launch, ...readRemoteWorkerConfig({ settings, providers: [provider] }, project) };
}

describe("worker model selection", () => {
  it("uses the Project override written by grouped settings, including traits", () => {
    const input = config(
      {
        projectSettingsFolded: true,
        projectSettingsOverrides: { project: { defaultModelSelection: cheap } },
        defaultModelSelection: premium,
      },
      { defaultModelSelection: null },
    );
    expect(resolveWorkerModel(input)).toEqual(cheap);
    expect(resolveWorkerModel({ ...input, workerModel: premium })).toEqual(premium);
    expect(
      resolveWorkerModel({
        ...input,
        workerModel: premium,
        launch: { ...launch, provider: instanceId, model: "cheap" },
      }),
    ).toEqual({ instanceId, model: "cheap" });
  });

  it("respects T3’s migration of defaults from Projects into settings", () => {
    const project = { defaultModelSelection: premium };
    expect(resolveWorkerModel(config({ defaultModelSelection: cheap }, project))).toEqual(premium);
    expect(
      resolveWorkerModel(
        config(
          {
            projectSettingsFolded: true,
            defaultModelSelection: cheap,
          },
          project,
        ),
      ),
    ).toEqual(cheap);
  });

  it("uses only configured defaults and fallbacks, never catalog order", () => {
    expect(resolveWorkerModel(config({ defaultModelSelection: cheap }))).toEqual(cheap);
    expect(
      resolveWorkerModel(
        config({
          defaultModelSelection: { ...premium, model: "retired" },
          fallbackModelSelection: cheap,
        }),
      ),
    ).toEqual(cheap);
    expect(() => resolveWorkerModel(config({}))).toThrow(/No usable worker model/);
    expect(() =>
      resolveWorkerModel(
        config({
          defaultModelSelection: cheap,
          projectSettingsOverrides: {
            project: { providerInstances: { codex: { enabled: false } } },
          },
        }),
      ),
    ).toThrow(/No usable worker model/);
  });

  it("skips hidden defaults and unavailable backends when a fallback is configured", () => {
    const settings = { defaultModelSelection: premium, fallbackModelSelection: cheap };
    expect(
      resolveWorkerModel(
        config({
          ...settings,
          providerModelPreferences: { codex: { hiddenModels: ["premium"] } },
        }),
      ),
    ).toEqual(cheap);
    const providers = [
      {
        ...provider,
        models: provider.models.map((model) =>
          model.slug === "premium" ? { ...model, subProvider: "offline" } : model,
        ),
        subProviders: [{ name: "offline", unavailableReason: "Sign in first" }],
      },
    ];
    expect(
      resolveWorkerModel({
        launch,
        ...readRemoteWorkerConfig({ settings, providers }, {}),
      }),
    ).toEqual(cheap);
  });

  it("never substitutes a different model for a fixed choice", () => {
    const input = config({ defaultModelSelection: premium });
    expect(() =>
      resolveWorkerModel({ ...input, workerModel: { ...cheap, model: "retired" } }),
    ).toThrow(/Change the Space/);
    expect(() =>
      resolveWorkerModel({ ...input, launch: { ...launch, provider: "other", model: "cheap" } }),
    ).toThrow(/Remove the launch override/);
    expect(() => readWorkerOverride(undefined, "cheap")).toThrow(/both/);
    expect(() => readWorkerOverride(instanceId, "  ")).toThrow(/both/);
  });

  it("never falls through to a Project or machine default for a review", () => {
    const input = {
      ...config({ defaultModelSelection: premium }),
      launch: { ...launch, purpose: "review" },
    };
    expect(() => resolveWorkerModel(input)).toThrow(/Review model/);
    expect(resolveWorkerModel({ ...input, workerModel: cheap })).toEqual(cheap);
    expect(
      resolveWorkerModel({
        ...input,
        workerModel: cheap,
        launch: { ...input.launch, provider: instanceId, model: premium.model },
      }),
    ).toEqual(premium);
  });

  it("does not include private configuration in a decoding error", () => {
    expect(() => readRemoteWorkerConfig({ settings: "sensitive configuration" }, {})).toThrow(
      /^Cannot read the target machine’s T3 Code model settings\. Check the connection and provider configuration\.$/,
    );
  });
});
