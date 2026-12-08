import type {
  Action,
  ActionKind,
  ActionOption,
  EchoProjectId,
  EffectPayload,
  EnvironmentId,
  EvidenceBlock,
  FleetEvent,
  GoalCheckId,
  ProjectId,
  ThreadId,
} from "@echo/contracts";
import { nowIso, type EchoStore } from "../persistence/EchoStore.ts";

/**
 * Deterministic Action creation, ranking, and external reconciliation (Spec 5.1, 6.2).
 * Creates immediate Actions from T3 requests, workflow inputs, and failed runs
 * BEFORE any orchestrator LLM wakes, so nothing is ever lost if the orchestrator is slow or offline.
 */
export class ActionFactory {
  private readonly store: EchoStore;

  constructor(store: EchoStore) {
    this.store = store;
  }

  computeRank(input: {
    readonly kind: ActionKind;
    readonly blocked: boolean;
    readonly dueAt?: string | null;
  }): number {
    // Lower number = higher priority in inbox
    let base = input.blocked ? 10 : 50;
    if (input.kind === "approval") base -= 5;
    if (input.kind === "failed") base -= 3;
    if (input.dueAt) {
      const hoursLeft = (Date.parse(input.dueAt) - Date.now()) / (1000 * 60 * 60);
      if (hoursLeft < 24) base -= 4;
      else if (hoursLeft < 72) base -= 2;
    }
    return Math.max(1, base);
  }

  handleFleetEvent(event: FleetEvent): Action | null {
    const projectId = (event.payload.projectId as ProjectId | null | undefined) ?? null;
    const echoProjectId =
      projectId !== null
        ? this.store.findEchoProjectForMember(event.environmentId, projectId)
        : this.resolveProjectFromThread(event.environmentId, event.threadId);

    const checkId = this.resolveCheckFromThread(event.environmentId, event.threadId);

    if (event.type === "needs_input" || event.type === "workflow_needs_input") {
      return this.createFromPendingRequest(event, echoProjectId, checkId);
    }

    if (event.type === "input_resolved") {
      return this.closeExternallyResolved(event);
    }

    if (event.type === "run_settled" && event.payload.status === "failed") {
      return this.createFromFailedRun(event, echoProjectId, checkId);
    }

    return null;
  }

  private createFromPendingRequest(
    event: FleetEvent,
    echoProjectId: EchoProjectId | null,
    checkId: GoalCheckId | null,
  ): Action | null {
    if (!event.threadId) return null;
    const requestId = String(event.payload.requestId ?? "");
    if (!requestId) return null;

    const source = event.type === "workflow_needs_input" ? "t3_workflow" : "t3_request";
    const reqKind = event.payload.kind === "approval" ? "approval" : "input";
    const title = String(event.payload.title ?? "Worker needs input");
    const detail = String(event.payload.detail ?? "");
    const command = event.payload.command ? String(event.payload.command) : null;
    const rawOptions = Array.isArray(event.payload.options)
      ? (event.payload.options as ReadonlyArray<{ id: string; label: string; hint?: string }>)
      : [];

    const options: Array<ActionOption> =
      reqKind === "approval"
        ? [
            {
              id: "approve",
              label: "Approve",
              recommended: true,
              effect: {
                kind: "answer_request",
                environmentId: event.environmentId,
                threadId: event.threadId,
                requestId,
                source,
                decision: "approve",
              },
            },
            {
              id: "reject",
              label: "Reject",
              effect: {
                kind: "answer_request",
                environmentId: event.environmentId,
                threadId: event.threadId,
                requestId,
                source,
                decision: "reject",
              },
            },
          ]
        : rawOptions.map((o) => ({
            id: o.id,
            label: o.label,
            ...(o.hint === undefined ? {} : { hint: o.hint }),
            effect: {
              kind: "answer_request",
              environmentId: event.environmentId,
              threadId: event.threadId!,
              requestId,
              source,
              text: o.label,
            },
          }));

    const evidence: Array<EvidenceBlock> = [];
    if (command) {
      evidence.push({
        kind: "command",
        where: String(event.payload.threadTitle ?? event.threadId),
        command,
        provenance: {
          source: "t3_command",
          environmentId: event.environmentId,
          threadId: event.threadId,
          ...(event.runId === null ? {} : { runId: event.runId }),
          readAt: nowIso(),
        },
      });
    } else if (detail) {
      evidence.push({
        kind: "excerpt",
        title: "Worker request",
        markdown: detail,
        provenance: {
          source: "t3_thread",
          environmentId: event.environmentId,
          threadId: event.threadId,
          ...(event.runId === null ? {} : { runId: event.runId }),
          readAt: nowIso(),
        },
      });
    }

    const defaultEffect: EffectPayload =
      reqKind === "approval"
        ? {
            kind: "answer_request",
            environmentId: event.environmentId,
            threadId: event.threadId,
            requestId,
            source,
            decision: "approve",
          }
        : {
            kind: "answer_request",
            environmentId: event.environmentId,
            threadId: event.threadId,
            requestId,
            source,
            text: rawOptions[0]?.label ?? "",
          };

    return this.store.upsertAction("system:action_factory", {
      echoProjectId,
      checkId,
      environmentId: event.environmentId,
      threadId: event.threadId,
      source,
      sourceRef: requestId,
      dedupeKey: `${source}:${event.environmentId}:${event.threadId}:${requestId}`,
      kind: reqKind,
      rank: this.computeRank({ kind: reqKind, blocked: true }),
      ask: title,
      summary: detail || title,
      options,
      steps: [],
      recommendation: null,
      evidence,
      effect: defaultEffect,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
  }

  private closeExternallyResolved(event: FleetEvent): Action | null {
    if (!event.threadId) return null;
    const requestId = String(event.payload.requestId ?? "");
    const source = event.payload.source === "t3_workflow" ? "t3_workflow" : "t3_request";
    const dedupeKey = `${source}:${event.environmentId}:${event.threadId}:${requestId}`;
    const existing = this.store.findActionByDedupeKey(dedupeKey);
    if (!existing || (existing.status !== "open" && existing.status !== "snoozed")) {
      return null;
    }
    return this.store.updateAction(
      "system:action_factory",
      {
        ...existing,
        status: "resolved",
        resolvedBy: "external",
        resolution: { note: "Answered directly in T3 Code." },
        resolvedAt: nowIso(),
      },
      "action.resolved_external",
    );
  }

  private createFromFailedRun(
    event: FleetEvent,
    echoProjectId: EchoProjectId | null,
    checkId: GoalCheckId | null,
  ): Action | null {
    if (!event.threadId || !event.runId) return null;
    const threadTitle = String(event.payload.threadTitle ?? event.threadId);
    return this.store.upsertAction("system:action_factory", {
      echoProjectId,
      checkId,
      environmentId: event.environmentId,
      threadId: event.threadId,
      source: "engine",
      sourceRef: event.runId,
      dedupeKey: `failed:${event.environmentId}:${event.threadId}:${event.runId}`,
      kind: "failed",
      rank: this.computeRank({ kind: "failed", blocked: true }),
      ask: `Thread "${threadTitle}" failed — retry or inspect?`,
      summary: `Run ${event.runId} ended in a failed state on "${threadTitle}".`,
      options: [
        {
          id: "retry",
          label: "Retry last step",
          effect: {
            kind: "send_message",
            environmentId: event.environmentId,
            threadId: event.threadId,
            message: "The previous run failed. Inspect the error, fix the root cause, and retry.",
          },
        },
        {
          id: "dismiss",
          label: "I'll inspect it in T3 Code",
        },
      ],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });
  }

  private resolveProjectFromThread(
    environmentId: EnvironmentId,
    threadId: ThreadId | null,
  ): EchoProjectId | null {
    if (!threadId) return null;
    const managed = this.store.getManagedThread(environmentId, threadId);
    return managed?.echoProjectId ?? null;
  }

  private resolveCheckFromThread(
    environmentId: EnvironmentId,
    threadId: ThreadId | null,
  ): GoalCheckId | null {
    if (!threadId) return null;
    const links = this.store.listLinksForThread(environmentId, threadId);
    return links[0]?.checkId ?? null;
  }
}
