import type { EchoClientState } from "@echo/client/sync";
import { ECHO_RPC_METHODS, type EchoRpcMethod, type EnvironmentId } from "@echo/contracts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { create } from "zustand";

export type AutomationOperation = "pause" | "resume" | "stop";

export interface AutomationControlResult {
  readonly paused: boolean;
  readonly interrupted: number;
  readonly failures: readonly string[];
}

export type AutomationIssue =
  | {
      readonly kind: "stop_partial";
      readonly interrupted: number;
      readonly failures: readonly string[];
    }
  | {
      readonly kind: "error";
      readonly operation: AutomationOperation;
      readonly message: string;
    };

export interface AutomationToastNotification {
  readonly title: string;
  readonly description?: string | undefined;
  readonly type: "success" | "warning" | "error";
}

export function canOperateAutomation(
  state: Pick<EchoClientState, "hello">,
  nativeCanOperate: boolean,
): boolean {
  return state.hello?.permissions?.includes(AuthOrchestrationOperateScope) ?? nativeCanOperate;
}

export function buildAutomationControlPayload(
  operation: AutomationOperation,
  pauseId: string | null,
): Record<string, unknown> | null {
  if (operation === "resume") {
    if (!pauseId) return null;
    return { operation: "resume", pauseId };
  }
  return { operation };
}

export function resolveVisibleAutomationIssue(
  issue: AutomationIssue | null,
  automationPause: string | null,
): AutomationIssue | null {
  if (!issue) return null;
  if (issue.kind === "stop_partial") {
    return automationPause === null ? null : issue;
  }
  if (issue.operation === "resume" && automationPause === null) {
    return null;
  }
  if (issue.operation === "pause" && automationPause !== null) {
    return null;
  }
  return issue;
}

export function formatAutomationError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : "Request failed. Try again.";
}

export function automationErrorTitle(operation: AutomationOperation): string {
  switch (operation) {
    case "pause":
      return "Couldn’t pause automation";
    case "resume":
      return "Couldn’t resume automation";
    case "stop":
      return "Couldn’t stop automation";
  }
}

export function summarizeStopResult(result: AutomationControlResult): AutomationToastNotification {
  const failedCount = result.failures.length;
  if (failedCount > 0) {
    const first = result.failures[0]!;
    const more = failedCount > 1 ? ` (+${failedCount - 1} more)` : "";
    const stoppedPrefix =
      result.interrupted > 0
        ? `Stopped ${result.interrupted}, couldn’t stop ${failedCount}. `
        : `Couldn’t stop ${failedCount} ${failedCount === 1 ? "item" : "items"}. `;
    return {
      title: "Automation paused with stop failures",
      description: `${stoppedPrefix}${first}${more}`,
      type: "warning",
    };
  }
  if (result.interrupted > 0) {
    const noun = result.interrupted === 1 ? "active Echo run" : "active Echo runs";
    return {
      title: "Automation paused",
      description: `Requested interruption of ${result.interrupted} ${noun}.`,
      type: "success",
    };
  }
  return {
    title: "Automation paused",
    description: "No Echo runs were active. New automation is on hold until you resume.",
    type: "success",
  };
}

interface AutomationControlStoreState {
  readonly hostEnvironmentId: EnvironmentId | null;
  readonly pending: AutomationOperation | null;
  readonly issue: AutomationIssue | null;
  readonly stopConfirmOpen: boolean;
  readonly bindHost: (hostEnvironmentId: EnvironmentId | null) => void;
  readonly requestStopConfirm: (hostEnvironmentId: EnvironmentId | null) => void;
  readonly closeStopConfirm: () => void;
  readonly setPending: (
    hostEnvironmentId: EnvironmentId | null,
    operation: AutomationOperation | null,
  ) => void;
  readonly setIssue: (
    hostEnvironmentId: EnvironmentId | null,
    issue: AutomationIssue | null,
  ) => void;
  readonly clearIssue: () => void;
  readonly reset: () => void;
}

const INITIAL_STORE = {
  hostEnvironmentId: null as EnvironmentId | null,
  pending: null as AutomationOperation | null,
  issue: null as AutomationIssue | null,
  stopConfirmOpen: false,
};

export const useAutomationControlStore = create<AutomationControlStoreState>((set, get) => ({
  ...INITIAL_STORE,
  bindHost(hostEnvironmentId) {
    if (get().hostEnvironmentId === hostEnvironmentId) return;
    set({
      hostEnvironmentId,
      pending: null,
      issue: null,
      stopConfirmOpen: false,
    });
  },
  requestStopConfirm(hostEnvironmentId) {
    if (get().hostEnvironmentId !== hostEnvironmentId) {
      set({
        hostEnvironmentId,
        pending: null,
        issue: null,
        stopConfirmOpen: true,
      });
      return;
    }
    if (get().pending !== null) return;
    set({ stopConfirmOpen: true });
  },
  closeStopConfirm() {
    if (!get().stopConfirmOpen) return;
    set({ stopConfirmOpen: false });
  },
  setPending(hostEnvironmentId, operation) {
    if (get().hostEnvironmentId !== hostEnvironmentId) return;
    set({ pending: operation });
  },
  setIssue(hostEnvironmentId, issue) {
    if (get().hostEnvironmentId !== hostEnvironmentId) return;
    set({ issue });
  },
  clearIssue() {
    if (get().issue === null) return;
    set({ issue: null });
  },
  reset() {
    set({ ...INITIAL_STORE });
  },
}));

export interface ExecuteAutomationControlInput {
  readonly hostEnvironmentId: EnvironmentId | null;
  readonly operation: AutomationOperation;
  readonly pauseId: string | null;
  readonly mutate: <TResult>(
    method: EchoRpcMethod,
    payload?: Record<string, unknown>,
  ) => Promise<TResult>;
  readonly notify?: (toast: AutomationToastNotification) => void;
}

/**
 * Executes a workspace-wide automation control mutation without optimistic state toggling.
 * EchoConnection owns the live stream and the snapshot fallback.
 */
export async function executeAutomationControl({
  hostEnvironmentId,
  operation,
  pauseId,
  mutate,
  notify,
}: ExecuteAutomationControlInput): Promise<boolean> {
  const store = useAutomationControlStore.getState();
  store.bindHost(hostEnvironmentId);
  if (useAutomationControlStore.getState().pending !== null) return false;

  const payload = buildAutomationControlPayload(operation, pauseId);
  if (!payload) return false;

  useAutomationControlStore.getState().setPending(hostEnvironmentId, operation);
  try {
    const result = await mutate<AutomationControlResult>(
      ECHO_RPC_METHODS.orchestratorControlAutomation,
      payload,
    );
    if (useAutomationControlStore.getState().hostEnvironmentId !== hostEnvironmentId) {
      return false;
    }
    if (operation === "stop") {
      if (result.failures.length > 0) {
        useAutomationControlStore.getState().setIssue(hostEnvironmentId, {
          kind: "stop_partial",
          interrupted: result.interrupted,
          failures: [...result.failures],
        });
      } else {
        useAutomationControlStore.getState().setIssue(hostEnvironmentId, null);
      }
      notify?.(summarizeStopResult(result));
    } else {
      useAutomationControlStore.getState().setIssue(hostEnvironmentId, null);
    }
    return true;
  } catch (error) {
    if (useAutomationControlStore.getState().hostEnvironmentId !== hostEnvironmentId) {
      return false;
    }
    const message = formatAutomationError(error);
    useAutomationControlStore.getState().setIssue(hostEnvironmentId, {
      kind: "error",
      operation,
      message,
    });
    notify?.({
      title: automationErrorTitle(operation),
      description: message,
      type: "error",
    });
    return false;
  } finally {
    useAutomationControlStore.getState().setPending(hostEnvironmentId, null);
  }
}
