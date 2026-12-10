// @effect-diagnostics-next-line nodeBuiltinImport:off -- pure path boundary unit test.
import * as Path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type { CommandId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  LOCKED_ORCHESTRATOR_RUNTIME_MODE,
  enforceOrchestratorThreadRuntimeMode,
  isPathWithinRoot,
  normalizeHttpBaseUrl,
  parseUnifiedDiff,
  resolveMasterDisplayName,
  resolveModelSelectionFromProviders,
  resolvePublicPairingBaseUrl,
  type ProviderCandidate,
} from "./EchoHostLive.ts";

describe("EchoHostLive security & bridge helpers", () => {
  it("prevents sibling-prefix path traversal in isPathWithinRoot", () => {
    const root = Path.resolve("/srv/repo");
    expect(isPathWithinRoot(root, "README.md")).toBe(true);
    expect(isPathWithinRoot(root, "src/index.ts")).toBe(true);
    expect(isPathWithinRoot(root, "./src/../README.md")).toBe(true);

    // Classic sibling-prefix bypass: /srv/repo vs /srv/repo-secret/key
    expect(isPathWithinRoot(root, "../repo-secret/key")).toBe(false);
    expect(isPathWithinRoot(root, "../../etc/passwd")).toBe(false);
    expect(isPathWithinRoot(root, Path.resolve("/srv/repo-secret/key"))).toBe(false);
    expect(isPathWithinRoot(root, "foo\0bar")).toBe(false);
    expect(isPathWithinRoot(root, "")).toBe(false);
  });

  it("prefers status='ready' providers and maps effort into ModelSelection.options", () => {
    const providers: ReadonlyArray<ProviderCandidate> = [
      {
        instanceId: "claudeAgent" as ProviderInstanceId,
        driver: "claudeAgent",
        enabled: true,
        status: "error",
        models: [
          {
            slug: "claude-sonnet-4-6",
            capabilities: {
              optionDescriptors: [{ id: "effort", role: "reasoning" }],
            },
          },
        ],
      },
      {
        instanceId: "codex" as ProviderInstanceId,
        driver: "codex",
        enabled: true,
        status: "ready",
        models: [
          {
            slug: "gpt-5.4",
            capabilities: {
              optionDescriptors: [{ id: "reasoningEffort", role: "reasoning" }],
            },
          },
        ],
      },
    ];

    // Default preference is claudeAgent (status="error"), so it prefers the ready codex provider!
    const fallbackToReady = resolveModelSelectionFromProviders(
      providers,
      "claudeAgent",
      "claude-sonnet-4-6",
      "high",
    );
    expect(fallbackToReady.instanceId).toBe("codex");
    expect(fallbackToReady.model).toBe("gpt-5.4");
    expect(fallbackToReady.options).toEqual([{ id: "reasoningEffort", value: "high" }]);

    // When preferred provider IS ready, selects it and respects custom reasoning descriptor id
    const readyProviders: ReadonlyArray<ProviderCandidate> = [
      {
        instanceId: "claudeAgent" as ProviderInstanceId,
        driver: "claudeAgent",
        enabled: true,
        status: "ready",
        models: [
          {
            slug: "claude-opus-4-6",
            capabilities: {
              optionDescriptors: [{ id: "thought_level", role: "reasoning" }],
            },
          },
        ],
      },
      ...providers.slice(1),
    ];
    const matched = resolveModelSelectionFromProviders(
      readyProviders,
      "claude",
      "claude-opus-4-6",
      "max",
    );
    expect(matched.instanceId).toBe("claudeAgent");
    expect(matched.model).toBe("claude-opus-4-6");
    expect(matched.options).toEqual([{ id: "thought_level", value: "max" }]);
  });

  it("parses unified diffs with ++/-- code lines inside hunks and quoted git paths", () => {
    const diff = [
      'diff --git "a/dir with space/counter.ts" "b/dir with space/counter.ts"',
      "index 1111111..2222222 100644",
      '--- "a/dir with space/counter.ts"',
      '+++ "b/dir with space/counter.ts"',
      "@@ -1,3 +1,4 @@",
      " let n = 0;",
      "---n;",
      "+++n;",
      "+const divider = '+++';",
      "-const oldDivider = '---';",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files).toEqual([
      {
        path: "dir with space/counter.ts",
        additions: 2,
        deletions: 2,
      },
    ]);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);
  });

  it("pins drifted Master orchestrator threads back to runtimeMode='approval-required'", async () => {
    expect(LOCKED_ORCHESTRATOR_RUNTIME_MODE).toBe("approval-required");

    const dispatched: Array<{
      readonly type: string;
      readonly commandId: string;
      readonly threadId: string;
      readonly runtimeMode: string;
    }> = [];

    // Already locked -> no-op (no command dispatched)
    const noopResult = await enforceOrchestratorThreadRuntimeMode({
      threadId: "thr_orch_1" as ThreadId,
      currentRuntimeMode: "approval-required",
      createCommandId: async () => "cmd_unused" as CommandId,
      dispatch: async (cmd) => {
        dispatched.push(cmd);
      },
    });
    expect(noopResult).toBe(false);
    expect(dispatched).toHaveLength(0);

    // Drifted to full-access, auto, or auto-accept-edits -> dispatches thread.runtime-mode.set
    for (const driftedMode of ["full-access", "auto", "auto-accept-edits"] as const) {
      const pinned = await enforceOrchestratorThreadRuntimeMode({
        threadId: "thr_orch_1" as ThreadId,
        currentRuntimeMode: driftedMode,
        createCommandId: async () => `cmd_pin_${driftedMode}` as CommandId,
        dispatch: async (cmd) => {
          dispatched.push(cmd);
        },
      });
      expect(pinned).toBe(true);
    }

    expect(dispatched).toEqual([
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_full-access",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_auto",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
      {
        type: "thread.runtime-mode.set",
        commandId: "cmd_pin_auto-accept-edits",
        threadId: "thr_orch_1",
        runtimeMode: "approval-required",
      },
    ]);
  });

  it("resolves non-loopback VPS/Tailscale pairing URLs and real master host names", () => {
    expect(normalizeHttpBaseUrl("https://vps.example.com/")).toBe("https://vps.example.com");
    expect(normalizeHttpBaseUrl("echo://app")).toBeNull();
    expect(normalizeHttpBaseUrl("javascript:alert(1)")).toBeNull();

    // Explicit ECHO_PUBLIC_URL always wins
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: "https://echo.my-vps.ts.net/",
        requestOrigin: "http://10.0.0.5:3773",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("https://echo.my-vps.ts.net");

    // Otherwise non-loopback incoming request origin is used instead of 127.0.0.1
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: null,
        requestOrigin: "https://vps.tailnet.ts.net",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("https://vps.tailnet.ts.net");

    // Loopback or desktop-scheme origins fall back cleanly to loopbackUrl
    expect(
      resolvePublicPairingBaseUrl({
        configuredPublicUrl: null,
        requestOrigin: "http://127.0.0.1:3773",
        loopbackUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("http://127.0.0.1:3773");

    expect(
      resolveMasterDisplayName({
        configuredName: "Production VPS",
        descriptorLabel: "Local environment",
        hostname: "ubuntu-s-1",
      }),
    ).toBe("Production VPS");

    expect(
      resolveMasterDisplayName({
        configuredName: null,
        descriptorLabel: "Local environment",
        hostname: "eu-vps-01",
      }),
    ).toBe("eu-vps-01");
  });
});
