import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { spaceStatus } from "./spaceStatus";

const ready = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  runtime: null,
  latestRun: null,
};
const runId = RunId.make("run-1");
const before = "2026-01-01T10:00:00Z";
const after = "2026-01-01T10:01:00Z";
const running = {
  ...ready,
  runtime: {
    status: "running",
    activeRunId: runId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: before,
  },
} as const;
const completed = {
  ...ready,
  lastVisitedAt: before,
  latestRun: {
    runId,
    status: "completed",
    requestedAt: before,
    startedAt: before,
    completedAt: after,
    assistantMessageId: null,
  },
} as const;

describe("Space Orchestrator status", () => {
  it("uses the native priorities for sync, requests, connectivity, waits and work", () => {
    expect(spaceStatus(ready, false)).toBeNull();
    expect(spaceStatus(running, false)).toBe("working");
    expect(spaceStatus({ ...ready, remoteWorking: true }, false)).toBe("working");
    expect(spaceStatus({ ...running, goal: { status: "active" } }, false)).toBe("goal");
    expect(spaceStatus({ ...running, blockedOnThreadWait: true }, false)).toBe("waiting");
    const reconnecting = { ...running, connectionPhase: "reconnecting" } as const;
    expect(spaceStatus(reconnecting, false)).toBe("reconnecting");
    const input = { ...reconnecting, hasPendingUserInput: true };
    expect(spaceStatus(input, false)).toBe("input");
    expect(spaceStatus({ ...input, hasPendingApprovals: true }, false)).toBe("approval");
    expect(spaceStatus(input, true)).toBe("pending");
  });

  it("clears seen completions and failures and never marks interrupted runs Done", () => {
    expect(spaceStatus(completed, false)).toBe("done");
    expect(spaceStatus({ ...completed, lastVisitedAt: after }, false)).toBeNull();
    const interrupted = { ...completed.latestRun, status: "interrupted" } as const;
    expect(spaceStatus({ ...completed, latestRun: interrupted }, false)).toBeNull();
    const failed = {
      ...completed,
      runtime: { ...running.runtime, status: "failed", activeRunId: null },
      latestRun: { ...completed.latestRun, status: "failed" },
    } as const;
    expect(spaceStatus(failed, false)).toBe("failed");
    expect(spaceStatus({ ...failed, lastVisitedAt: after }, false)).toBeNull();
  });
});
