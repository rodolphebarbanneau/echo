import {
  DEFAULT_ORCHESTRATOR_PROFILE,
  ECHO_RPC_METHODS,
  profileFromSelection,
  type OrchestratorProfile,
  type RootModelSettings,
} from "@echo/contracts";
import { AuthSettingsWriteScope, type ModelSelection } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import { SettingsSection, toastManager, useEnvironmentScopeDenied } from "../t3";
import { ModelSetting } from "./ModelSetting";

export function RootModelsSection() {
  const { state, mutate, activeHostEnvironmentId } = useEcho();
  const denied = useEnvironmentScopeDenied(activeHostEnvironmentId, AuthSettingsWriteScope);
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState<{ base: RootModelSettings; next: RootModelSettings } | null>(
    null,
  );
  const synced = state.rootModels;
  const models = edit?.base === synced ? edit.next : synced;
  const offline = state.status !== "connected" || state.error !== null;
  const disabled = denied || offline || saving;

  const save = async (
    role: "orchestrator" | "action" | "widget",
    selection: ModelSelection | null,
  ) => {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      // Save one role at a time. A concurrent change from another device must
      // never be overwritten by a stale settings form.
      const next =
        role === "orchestrator"
          ? {
              ...models,
              orchestratorProfile: await mutate<OrchestratorProfile>(
                ECHO_RPC_METHODS.orchestratorSetProfile,
                {
                  spaceId: null,
                  profile: selection
                    ? profileFromSelection(selection)
                    : DEFAULT_ORCHESTRATOR_PROFILE,
                },
              ),
            }
          : await mutate<RootModelSettings>(ECHO_RPC_METHODS.orchestratorSetRootModel, {
              override: { role, selection },
            });
      setEdit({ base: synced, next });
    } catch (error) {
      toastManager.add({
        title: "Couldn’t save model",
        description: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };
  const common = { masterEnvironmentId: activeHostEnvironmentId, disabled };
  return (
    <SettingsSection
      id="root-models"
      title="Root models"
      description={
        denied
          ? "You need permission to edit settings on the Master."
          : offline
            ? "Reconnect to the Master to change these models."
            : "Choose models for Root and Widget Studio. Open a Space to set its Orchestrator, workers, reviews and Action questions."
      }
    >
      <ModelSetting
        {...common}
        id="root-orchestrator-model"
        role="orchestrator"
        profile={models.orchestratorProfile}
        onChange={(selection) => void save("orchestrator", selection)}
      />
      <ModelSetting
        {...common}
        id="root-action-model"
        role="action"
        selection={models.actionModelSelection}
        onChange={(selection) => void save("action", selection)}
      />
      <ModelSetting
        {...common}
        id="root-widget-model"
        role="widget"
        selection={models.widgetModelSelection}
        onChange={(selection) => void save("widget", selection)}
      />
    </SettingsSection>
  );
}
