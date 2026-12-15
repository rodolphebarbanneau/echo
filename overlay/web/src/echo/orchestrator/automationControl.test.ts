import { ECHO_RPC_METHODS, type EchoRpcMethod, type EnvironmentId } from "@echo/contracts";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  buildAutomationControlPayload,
  canOperateAutomation,
  executeAutomationControl,
  resolveVisibleAutomationIssue,
  summarizeStopResult,
  useAutomationControlStore,
  type AutomationControlResult,
  type AutomationToastNotification,
} from "./automationControl";

const hostA = "env_master_a" as EnvironmentId;
const hostB = "env_master_b" as EnvironmentId;

beforeEach(() => {
  useAutomationControlStore.getState().reset();
});

describe("canOperateAutomation", () => {
  it("gates controls on AuthOrchestrationOperateScope from hello permissions or native fallback", () => {
    const withOperate = {
      hello: {
        serverVersion: "0.1.0",
        apiVersion: 1,
        capabilities: [],
        masterEnvironmentId: hostA,
        permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        revision: 1,
      },
    };
    const readOnly = {
      hello: {
        ...withOperate.hello,
        permissions: [AuthOrchestrationReadScope],
      },
    };
    const legacy = {
      hello: {
        serverVersion: "0.1.0",
        apiVersion: 1,
        capabilities: [],
        masterEnvironmentId: hostA,
        revision: 1,
      },
    };

    expect(canOperateAutomation(withOperate, false)).toBe(true);
    expect(canOperateAutomation(readOnly, true)).toBe(false);
    expect(canOperateAutomation(legacy, true)).toBe(true);
    expect(canOperateAutomation(legacy, false)).toBe(false);
    expect(canOperateAutomation({ hello: null }, true)).toBe(true);
    expect(canOperateAutomation({ hello: null }, false)).toBe(false);
  });
});

describe("buildAutomationControlPayload", () => {
  it("builds exact pause, stop, and resume payloads and guards resume without a pause token", () => {
    expect(buildAutomationControlPayload("pause", null)).toEqual({ operation: "pause" });
    expect(buildAutomationControlPayload("stop", null)).toEqual({ operation: "stop" });
    expect(buildAutomationControlPayload("stop", "pause_1")).toEqual({ operation: "stop" });
    expect(buildAutomationControlPayload("resume", "pause_1")).toEqual({
      operation: "resume",
      pauseId: "pause_1",
    });
    expect(buildAutomationControlPayload("resume", null)).toBeNull();
  });
});

describe("resolveVisibleAutomationIssue", () => {
  it("clears stale issues once SSE automationPause moves past them", () => {
    const partial = {
      kind: "stop_partial" as const,
      interrupted: 1,
      failures: ["Laptop · Refactor API"],
    };
    expect(resolveVisibleAutomationIssue(partial, "pause_1")).toEqual(partial);
    expect(resolveVisibleAutomationIssue(partial, null)).toBeNull();

    const resumeError = {
      kind: "error" as const,
      operation: "resume" as const,
      message: "The pause changed. Refresh before resuming.",
    };
    expect(resolveVisibleAutomationIssue(resumeError, "pause_2")).toEqual(resumeError);
    expect(resolveVisibleAutomationIssue(resumeError, null)).toBeNull();

    const pauseError = {
      kind: "error" as const,
      operation: "pause" as const,
      message: "Network timeout",
    };
    expect(resolveVisibleAutomationIssue(pauseError, null)).toEqual(pauseError);
    expect(resolveVisibleAutomationIssue(pauseError, "pause_1")).toBeNull();
  });
});

describe("summarizeStopResult", () => {
  it("summarizes clean stops and partial failures clearly without em dashes", () => {
    const clean = summarizeStopResult({ paused: true, interrupted: 2, failures: [] });
    expect(clean.type).toBe("success");
    expect(clean.description).toContain("2 active Echo runs");
    expect(clean.title).not.toContain("—");
    expect(clean.description).not.toContain("—");

    const idle = summarizeStopResult({ paused: true, interrupted: 0, failures: [] });
    expect(idle.type).toBe("success");
    expect(idle.description).toContain("No Echo runs were active");

    const partial = summarizeStopResult({
      paused: true,
      interrupted: 1,
      failures: [
        "Worker A couldn’t be reached. Check the connection and stop again.",
        "Worker B · Deploy",
      ],
    });
    expect(partial.type).toBe("warning");
    expect(partial.description).toContain("Stopped 1, couldn’t stop 2.");
    expect(partial.description).toContain("Worker A couldn’t be reached");
    expect(partial.description).toContain("(+1 more)");
  });
});

describe("executeAutomationControl", () => {
  it("executes pause without optimistic toggling and prevents concurrent duplicate submissions", async () => {
    const pendingRpc = Promise.withResolvers<AutomationControlResult>();
    const calls: Array<{ method: EchoRpcMethod; payload: Record<string, unknown> | undefined }> =
      [];
    const mutateMock = vi.fn(async (method: EchoRpcMethod, payload?: Record<string, unknown>) => {
      calls.push({ method, payload });
      return await pendingRpc.promise;
    });
    const mutate = async <TResult>(method: EchoRpcMethod, payload?: Record<string, unknown>) =>
      (await mutateMock(method, payload)) as TResult;

    const first = executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "pause",
      pauseId: null,
      mutate,
    });
    expect(useAutomationControlStore.getState().pending).toBe("pause");

    // Duplicate click while in flight is ignored.
    const second = await executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "stop",
      pauseId: null,
      mutate,
    });
    expect(second).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: ECHO_RPC_METHODS.orchestratorControlAutomation,
      payload: { operation: "pause" },
    });

    pendingRpc.resolve({ paused: true, interrupted: 0, failures: [] });
    expect(await first).toBe(true);
    expect(useAutomationControlStore.getState().pending).toBeNull();
    expect(useAutomationControlStore.getState().issue).toBeNull();
  });

  it("passes the current pauseId on resume and records conflict errors before retry", async () => {
    const notifications: AutomationToastNotification[] = [];
    const mutate = vi
      .fn()
      .mockRejectedValueOnce(new Error("The pause changed. Refresh before resuming."))
      .mockResolvedValueOnce({ paused: false, interrupted: 0, failures: [] });

    const failed = await executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "resume",
      pauseId: "pause_old",
      mutate,
      notify: (toast) => notifications.push(toast),
    });

    expect(failed).toBe(false);
    expect(mutate).toHaveBeenCalledWith(ECHO_RPC_METHODS.orchestratorControlAutomation, {
      operation: "resume",
      pauseId: "pause_old",
    });
    expect(useAutomationControlStore.getState().issue).toEqual({
      kind: "error",
      operation: "resume",
      message: "The pause changed. Refresh before resuming.",
    });
    expect(notifications[0]?.type).toBe("error");

    const retried = await executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "resume",
      pauseId: "pause_fresh",
      mutate,
      notify: (toast) => notifications.push(toast),
    });
    expect(retried).toBe(true);
    expect(mutate).toHaveBeenLastCalledWith(ECHO_RPC_METHODS.orchestratorControlAutomation, {
      operation: "resume",
      pauseId: "pause_fresh",
    });
    expect(useAutomationControlStore.getState().issue).toBeNull();
  });

  it("captures partial stop failures verbatim and clears them after a clean retry", async () => {
    const notifications: AutomationToastNotification[] = [];
    const mutate = vi
      .fn()
      .mockResolvedValueOnce({
        paused: true,
        interrupted: 1,
        failures: ["Build box · Run tests"],
      })
      .mockResolvedValueOnce({
        paused: true,
        interrupted: 1,
        failures: [],
      });

    await executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "stop",
      pauseId: null,
      mutate,
      notify: (toast) => notifications.push(toast),
    });

    expect(useAutomationControlStore.getState().issue).toEqual({
      kind: "stop_partial",
      interrupted: 1,
      failures: ["Build box · Run tests"],
    });
    expect(notifications[0]?.type).toBe("warning");

    await executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "stop",
      pauseId: "pause_1",
      mutate,
      notify: (toast) => notifications.push(toast),
    });

    expect(useAutomationControlStore.getState().issue).toBeNull();
    expect(notifications[1]?.type).toBe("success");
  });

  it("ignores late results after switching to a different workspace host", async () => {
    const pendingRpc = Promise.withResolvers<AutomationControlResult>();
    const mutateMock = vi.fn(async () => await pendingRpc.promise);
    const mutate = async <TResult>() => (await mutateMock()) as TResult;
    const notify = vi.fn();

    const promise = executeAutomationControl({
      hostEnvironmentId: hostA,
      operation: "stop",
      pauseId: null,
      mutate,
      notify,
    });

    useAutomationControlStore.getState().bindHost(hostB);
    pendingRpc.resolve({ paused: true, interrupted: 0, failures: ["Host A · Worker"] });
    expect(await promise).toBe(false);

    expect(useAutomationControlStore.getState().hostEnvironmentId).toBe(hostB);
    expect(useAutomationControlStore.getState().issue).toBeNull();
    expect(useAutomationControlStore.getState().pending).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });
});
