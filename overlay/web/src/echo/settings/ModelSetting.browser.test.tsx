import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ModelSettingView } from "./ModelSetting";

const master = EnvironmentId.make("fixture-master");
const account = ProviderInstanceId.make("codex");
const provider: ServerProvider = {
  instanceId: account,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-03T00:00:00.000Z",
  skills: [],
  slashCommands: [],
  models: [
    {
      slug: "fixture",
      name: "Simulated agent",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            role: "reasoning",
            label: "Reasoning effort",
            type: "select",
            options: [
              { id: "low", label: "Low", isDefault: true },
              { id: "high", label: "High" },
            ],
          },
          { id: "fastMode", label: "Fast mode", type: "boolean" },
        ],
      },
    },
  ],
};

it.each([
  { role: "action", title: "Action questions" },
  { role: "review", title: "Review model" },
] as const)(
  "round-trips $role reasoning effort with the selected account and resets to inheritance",
  async ({ role, title }) => {
    const save = vi.fn<(value: ModelSelection | null) => void>();
    const view = (selection: ModelSelection | null) => (
      <ModelSettingView
        providers={[provider]}
        settings={DEFAULT_SERVER_SETTINGS}
        environmentId={master}
        onConfigure={() => {
          throw new Error("Unexpected provider setup");
        }}
        id={`space-${role}-model`}
        {...(role === "review" ? { role, machines: [master] } : { role })}
        disabled={false}
        selection={selection}
        onChange={save}
      />
    );
    const model = (value: string): ModelSelection => ({
      instanceId: account,
      model: "fixture",
      options: [
        { id: "reasoningEffort", value },
        { id: "fastMode", value: false },
      ],
    });
    await using screen = await render(view(model("low")));
    const effort = (name: string) => screen.getByRole("button", { name, exact: true });
    await effort("Low").click();
    await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith(model("high"));

    // Remount from the actual saved selection so menu state cannot hide a lost option.
    await screen.rerender(null);
    await screen.rerender(view(save.mock.calls[0]![0]));
    await expect.element(effort("High")).toBeVisible();
    await screen
      .getByRole("button", { name: `Reset ${title.toLowerCase()} to Orchestrator model` })
      .click();
    expect(save).toHaveBeenLastCalledWith(null);
    await screen.rerender(view(null));
    await expect
      .element(screen.getByRole("button", { name: title }))
      .toHaveTextContent("Use Orchestrator model");
    await expect.element(effort("High")).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(2);
  },
);
