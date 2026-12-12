import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  ECHO_RPC_METHODS,
  ECHO_RPC_REQUIRED_SCOPES,
  EchoSnapshot,
  OrchestratorProfile,
  SafeHttpUrl,
  WidgetManifest,
  capabilitiesRequireApproval,
  effectClassOf,
} from "./index.ts";

const decodeSafeHttpUrl = Schema.decodeUnknownSync(SafeHttpUrl);
const decodeWidgetManifest = Schema.decodeSync(WidgetManifest);
const decodeOrchestratorProfile = Schema.decodeUnknownSync(OrchestratorProfile);
const decodeEchoSnapshot = Schema.decodeUnknownSync(EchoSnapshot);

describe("@echo/contracts schemas & policy helpers", () => {
  it("maps every ECHO_RPC_METHOD to a required T3 scope", () => {
    for (const method of Object.values(ECHO_RPC_METHODS)) {
      expect(ECHO_RPC_REQUIRED_SCOPES[method]).toBeDefined();
    }
  });

  it("classifies all 6 effect kinds strictly into steer | publish | land (I6)", () => {
    expect(effectClassOf("launch_thread")).toBe("steer");
    expect(effectClassOf("send_message")).toBe("steer");
    expect(effectClassOf("settle_thread")).toBe("steer");
    expect(effectClassOf("answer_request")).toBe("steer");
    expect(effectClassOf("publish_branch")).toBe("publish");
    expect(effectClassOf("open_pr")).toBe("publish");
    expect(effectClassOf("merge_pr")).toBe("land");
  });

  it("rejects javascript: and data: URLs in SafeHttpUrl", () => {
    expect(decodeSafeHttpUrl("https://example.com/status")).toBe("https://example.com/status");
    expect(() => decodeSafeHttpUrl("javascript:alert(1)")).toThrow();
    expect(() => decodeSafeHttpUrl("data:text/html,<script>1</script>")).toThrow();
  });

  it("detects privileged capabilities requiring settings.write or terminal.operate", () => {
    expect(capabilitiesRequireApproval({ echoRead: true })).toEqual({
      needsSettingsWrite: false,
      needsTerminalOperate: false,
      bindsCodeDigest: false,
    });
    expect(
      capabilitiesRequireApproval({
        http: ["https://api.example.com" as SafeHttpUrl],
      }),
    ).toEqual({
      needsSettingsWrite: true,
      needsTerminalOperate: false,
      bindsCodeDigest: true,
    });

    const manifest = decodeWidgetManifest({
      schemaVersion: 1,
      id: "build-health",
      title: "Build Health",
      icon: "activity",
      sizes: ["s", "l"],
      defaultSize: "l",
      refreshSeconds: 60,
      capabilities: { echoRead: true },
    });
    expect(manifest.id).toBe("build-health");
  });

  it("decodes EchoSnapshot with underscore built-in widget slugs, custom hyphen slugs, and OrchestratorProfile effort", () => {
    expect(
      decodeOrchestratorProfile({
        provider: "claudeAgent",
        model: "claude-sonnet-4-6",
        effort: "high",
      }),
    ).toEqual({
      provider: "claudeAgent",
      model: "claude-sonnet-4-6",
      effort: "high",
    });

    const decoded = decodeEchoSnapshot({
      revision: 3,
      rootOrchestratorThreadId: null,
      spaces: [],
      members: [],
      policies: [
        {
          spaceId: "proj_1",
          handleSmallThings: true,
          reviewEnabled: true,
          reviewMaxRounds: 3,
          landingMode: "ask",
          landingBranches: [],
          protectedBranches: ["main"],
          threadRuntimeMode: "auto-accept-edits",
          workerModelSelection: { instanceId: "codex", model: "gpt-5.4-mini" },
          machines: [],
          orchestratorProfile: { provider: "codex", model: "gpt-5.4", effort: "medium" },
          budgets: {
            orchestratorRunsPerHour: 12,
            orchestratorRunsPerDay: 100,
            maxAutoFollowUpsWithoutProgress: 3,
            maxToolCallsPerRun: 25,
          },
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      rules: [],
      goals: [],
      checks: [],
      links: [],
      actions: [],
      effects: [],
      wakes: [],
      environments: [],
      devices: [],
      deviceGrants: [],
      threadAssignments: [],
      managedThreads: [],
      boards: [],
      boardWidgets: [],
      widgets: [
        {
          id: "wdg_builtin_usage_and_limits",
          kind: "builtin",
          slug: "usage_and_limits",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m1",
          codeDigest: "c1",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "wdg_builtin_by_space",
          kind: "builtin",
          slug: "by_space",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m2",
          codeDigest: "c2",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "wdg_custom_1",
          kind: "custom",
          slug: "deploy-health",
          origin: "local",
          status: "ok",
          manifest: null,
          manifestDigest: "m3",
          codeDigest: "c3",
          gitCommitSha: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      widgetApprovals: [],
      widgetSnapshots: [],
      recentActivity: [],
    });
    expect(decoded.widgets.map((w) => w.slug)).toEqual([
      "usage_and_limits",
      "by_space",
      "deploy-health",
    ]);
    expect(decoded.policies[0]?.orchestratorProfile.effort).toBe("medium");
  });
});
