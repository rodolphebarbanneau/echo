import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type ManagedPolicySummary,
  type RuntimeMode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveScheduledTaskRuntimeMode } from "./scheduledTaskForm";

const projectId = ProjectId.make("project-1");

describe("resolveScheduledTaskRuntimeMode", () => {
  it("inherits the bound thread runtime mode when bound", () => {
    const result = resolveScheduledTaskRuntimeMode({
      pickedMode: "full-access",
      editing: true,
      draftRuntimeMode: "full-access",
      boundThreadRuntimeMode: "approval-required",
      bound: true,
      settings: DEFAULT_SERVER_SETTINGS,
      project: { id: projectId },
      managedPolicy: undefined,
      supportedRuntimeModes: undefined,
    });
    expect(result.selectedMode).toBe("approval-required");
  });

  it("clamps preferred mode against managed policy ceiling and provider capabilities", () => {
    const managedPolicy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: { maxRuntimeMode: "auto-accept-edits" },
    };
    const result = resolveScheduledTaskRuntimeMode({
      pickedMode: "full-access",
      editing: false,
      draftRuntimeMode: "approval-required",
      boundThreadRuntimeMode: undefined,
      bound: false,
      settings: DEFAULT_SERVER_SETTINGS,
      project: { id: projectId },
      managedPolicy,
      supportedRuntimeModes: ["approval-required", "full-access"],
    });
    expect(result.permitted).toEqual(["approval-required"]);
    expect(result.selectedMode).toBe("approval-required");
  });

  it("returns undefined selectedMode when no permitted mode is available", () => {
    const managedPolicy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: { maxRuntimeMode: "approval-required" },
    };
    const unsupported: ReadonlyArray<RuntimeMode> = ["full-access"];
    const result = resolveScheduledTaskRuntimeMode({
      pickedMode: null,
      editing: false,
      draftRuntimeMode: "approval-required",
      boundThreadRuntimeMode: undefined,
      bound: false,
      settings: DEFAULT_SERVER_SETTINGS,
      project: { id: projectId },
      managedPolicy,
      supportedRuntimeModes: unsupported,
    });
    expect(result.permitted).toEqual([]);
    expect(result.selectedMode).toBeUndefined();
  });
});
