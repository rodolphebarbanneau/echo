import { epochMillis, nowIso } from "../time.ts";
import {
  ActionOption,
  ActionStep,
  actionSummaryContext,
  deriveProviderInputAsk,
  failedWorkerOptionCopy,
  scopedThreadIdentityKey,
  withoutWorkerContext,
  workerThreadTitle,
} from "@echo/contracts";
import { isPrivateSetup, redactCredentials } from "../redaction.ts";
import { failedWorkerSummary, failedWorkerTitle } from "./actionTitles.ts";
import { resolveServerActionLocale } from "./conversationLocale.ts";
import { prepareWorkerEffect } from "./workerDispatch.ts";
import * as Schema from "effect/Schema";
import type {
  Action,
  ActionKind,
  SpaceId,
  EnvironmentId,
  EvidenceBlock,
  FleetEvent,
  GoalCheckId,
  ThreadId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

const approvalDecisions = [
  "approve",
  "acceptForSession",
  "acceptAlways",
  "reject",
  "cancel",
] as const;
function approvalDecision(id: string) {
  if (id === "accept") return "approve";
  if (id === "decline") return "reject";
  return approvalDecisions.find((decision) => decision === id);
}

const isActionSteps = Schema.is(Schema.Array(ActionStep));
const isActionOptions = Schema.is(Schema.Array(ActionOption));

/**
 * Deterministic Action creation, ranking, and external reconciliation.
 * Creates immediate Actions from T3 requests, workflow inputs, and failed runs
 * BEFORE any orchestrator LLM wakes, so nothing is ever lost if the orchestrator is slow or offline.
 */
export class ActionFactory {
  private readonly store: OrchestrationStore;

  constructor(store: OrchestrationStore) {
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
      const hoursLeft = (Date.parse(input.dueAt) - epochMillis()) / (1000 * 60 * 60);
      if (hoursLeft < 24) base -= 4;
      else if (hoursLeft < 72) base -= 2;
    }
    return Math.max(1, base);
  }

  handleFleetEvent(event: FleetEvent): Action | null {
    if (!this.store.isCurrentFleetEvent(event)) return null;
    const spaceId = this.store.resolveThreadSpace(event.environmentId, event.threadId);
    const checkId = this.resolveCheckFromThread(event.environmentId, event.threadId, spaceId);

    if (event.type === "needs_input" || event.type === "workflow_needs_input") {
      return this.createFromPendingRequest(event, spaceId, checkId);
    }

    if (event.type === "input_resolved") {
      return this.closeExternallyResolved(event);
    }

    if (event.type === "run_settled" && event.payload.status === "failed") {
      return this.createFromFailedRun(event, spaceId, checkId);
    }

    return null;
  }

  private createFromPendingRequest(
    event: FleetEvent,
    spaceId: SpaceId | null,
    checkId: GoalCheckId | null,
  ): Action | null {
    if (!event.threadId) return null;
    const requestId = String(event.payload.requestId ?? "");
    if (!requestId) return null;

    const source = event.type === "workflow_needs_input" ? "t3_workflow" : "t3_request";
    const reqKind = event.payload.kind === "approval" ? "approval" : "input";
    const steps =
      reqKind === "input" && isActionSteps(event.payload.steps)
        ? event.payload.steps.map(withoutWorkerContext)
        : [];
    const threadTitle = workerThreadTitle(String(event.payload.threadTitle ?? ""), event.threadId);
    const title =
      workerThreadTitle(String(event.payload.title ?? ""), event.threadId) ??
      (reqKind === "approval" ? "Worker needs approval" : "Worker needs input");
    const detail = redactCredentials(String(event.payload.detail ?? ""));
    const command = event.payload.command ? redactCredentials(String(event.payload.command)) : null;
    const rawOptions = isActionOptions(event.payload.options) ? event.payload.options : [];
    const machine = redactCredentials(
      this.store.fleet.getEnvironment(event.environmentId)?.name ?? "the worker machine",
    );
    const background = event.payload.backgroundTask === true;

    // Never infer extra permission choices when the provider supplied a list.
    // Unknown or ambiguous decisions require the original native card.
    const offered: readonly ActionOption[] =
      event.payload.options !== undefined
        ? rawOptions
        : [
            { id: "approve", label: "Approve" },
            { id: "reject", label: "Reject" },
          ];
    const decisions = offered.map((choice) => approvalDecision(choice.id));
    const nativeOnly =
      event.payload.nativeOnly === true ||
      event.payload.incomplete === true ||
      (reqKind === "approval" &&
        (!offered.length ||
          decisions.includes(undefined) ||
          new Set(decisions).size !== offered.length));
    const userOnly = nativeOnly || event.payload.userOnly === true;
    const diagnostic = nativeOnly && requestId.startsWith("waiting:");
    const options: Array<ActionOption> =
      reqKind === "approval"
        ? approvalDecisions.flatMap((decision): ActionOption[] => {
            const choice = offered[decisions.indexOf(decision)];
            if (!choice) return [];
            return [
              {
                id: decision,
                label: redactCredentials(choice.label),
                ...(choice.hint ? { hint: redactCredentials(choice.hint) } : {}),
                effect: {
                  kind: "answer_request",
                  environmentId: event.environmentId,
                  threadId: event.threadId!,
                  requestId,
                  source,
                  decision,
                },
              },
            ];
          })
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
        where: threadTitle ?? "Worker thread",
        command,
        provenance: {
          source: "t3_command",
          environmentId: event.environmentId,
          threadId: event.threadId,
          ...(event.runId === null ? {} : { runId: event.runId }),
          readAt: nowIso(),
        },
      });
    }

    const safeSubject =
      threadTitle && !isPrivateSetup(threadTitle) && redactCredentials(threadTitle) === threadTitle
        ? threadTitle
        : null;
    const ask = event.payload.incomplete
      ? "Loading worker request"
      : background
        ? redactCredentials(title)
        : diagnostic
          ? "Check the waiting worker in T3"
          : userOnly
            ? "Continue in the worker thread"
            : redactCredentials(
                reqKind === "input" && steps.length > 0
                  ? deriveProviderInputAsk(
                      {
                        source,
                        kind: reqKind,
                        ask: title,
                        steps,
                        threadId: event.threadId,
                      },
                      { subject: safeSubject },
                    )
                  : title,
              );

    const draft = {
      spaceId,
      checkId,
      environmentId: event.environmentId,
      threadId: event.threadId,
      source,
      sourceRef: requestId,
      dedupeKey: `${source}:${scopedThreadIdentityKey(event.environmentId, event.threadId)}:${requestId}`,
      kind: reqKind,
      rank: this.computeRank({ kind: reqKind, blocked: true }),
      ask,
      summary: event.payload.incomplete
        ? "Waiting for request details from the worker. You can also open its thread."
        : background
          ? "Open the thread on " + machine + " to finish this step. T3 will resume automatically."
          : diagnostic
            ? "T3 reports a wait on " +
              machine +
              " without a request. Open the thread to inspect it."
            : userOnly
              ? "This step can only be completed directly in T3. Echo will pick up the result automatically."
              : actionSummaryContext(detail, command ? [ask, command] : [ask], steps),
      options: userOnly || steps.length ? [] : options,
      steps: userOnly
        ? [
            {
              id: "native",
              kind: nativeOnly ? "native" : "secret",
              heading: event.payload.incomplete
                ? "Loading worker request"
                : nativeOnly
                  ? "Worker question"
                  : "Private step",
              question: "Open the thread on " + machine + " to continue.",
            },
          ]
        : steps,
      recommendation: null,
      evidence: userOnly ? [] : evidence,
      // Only a permission approval carries a proposed effect. Input effects
      // are built from the answers at resolution time, never from a suggestion.
      effect:
        !userOnly && reqKind === "approval"
          ? (options.find((option) => option.id === "approve")?.effect ?? null)
          : null,
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    } satisfies Omit<Action, "id" | "createdAt" | "payloadDigest">;
    const { previousApprovalId } = event.payload;
    if (typeof previousApprovalId === "string" && reqKind === "approval" && !userOnly)
      return this.store.actions.refreshNativeApproval(previousApprovalId, draft);
    return this.store.actions.upsertAction("system:action_factory", draft);
  }

  private closeExternallyResolved(event: FleetEvent): Action | null {
    if (!event.threadId) return null;
    const requestId = String(event.payload.requestId ?? "");
    const source = event.payload.source === "t3_workflow" ? "t3_workflow" : "t3_request";
    const dedupeKey = `${source}:${scopedThreadIdentityKey(event.environmentId, event.threadId)}:${requestId}`;
    const existing = this.store.actions.findActionByDedupeKey(dedupeKey);
    if (!existing || (existing.status !== "open" && existing.status !== "snoozed")) {
      return null;
    }
    return this.store.actions.updateAction(
      "system:action_factory",
      {
        ...existing,
        status: "resolved",
        snoozedUntil: null,
        resolvedBy: "external",
        resolution: { note: "Answered directly in T3 Code." },
        resolvedAt: nowIso(),
      },
      "action.resolved_external",
    );
  }

  private createFromFailedRun(
    event: FleetEvent,
    spaceId: SpaceId | null,
    checkId: GoalCheckId | null,
  ): Action | null {
    if (!event.threadId || !event.runId) return null;
    const threadTitle = workerThreadTitle(String(event.payload.threadTitle ?? ""), event.threadId);
    const managed = this.store.getManagedThread(event.environmentId, event.threadId);
    const canRetry = managed?.managed === true && managed.spaceId === spaceId;
    const failureText = redactCredentials(
      String(event.payload.failure || event.payload.latestReply || ""),
    ).slice(0, 600);
    const locale = resolveServerActionLocale(this.store, {
      spaceId,
      primaryTexts: [threadTitle],
      secondaryTexts: [failureText],
    });
    const labels = failedWorkerOptionCopy(locale);
    const options: Array<ActionOption> = [];
    if (canRetry) {
      if (spaceId)
        options.push({
          id: "investigate",
          label: labels.investigateLabel,
          hint: labels.investigateHint,
        });
      options.push({
        id: "retry",
        label: labels.retryLabel,
        effect: prepareWorkerEffect(
          {
            kind: "send_message",
            environmentId: event.environmentId,
            threadId: event.threadId,
            message: "The previous run failed. Inspect the error, fix the root cause, and retry.",
          },
          managed?.purpose,
        ),
      });
    }
    options.push({ id: "dismiss", label: labels.dismissLabel });
    return this.store.actions.upsertAction("system:action_factory", {
      spaceId,
      checkId,
      environmentId: event.environmentId,
      threadId: event.threadId,
      source: "engine",
      sourceRef: event.runId,
      dedupeKey: `failed:${scopedThreadIdentityKey(event.environmentId, event.threadId)}:${event.runId}`,
      kind: "failed",
      rank: this.computeRank({ kind: "failed", blocked: true }),
      ask: failedWorkerTitle(threadTitle, canRetry, locale),
      summary: [failureText, failedWorkerSummary(canRetry, locale)].filter(Boolean).join("\n\n"),
      options,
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

  private resolveCheckFromThread(
    environmentId: EnvironmentId,
    threadId: ThreadId | null,
    spaceId: SpaceId | null,
  ): GoalCheckId | null {
    if (!threadId || !spaceId) return null;
    const links = this.store.goals.listOwnedWorkLinks(environmentId, threadId);
    return links.length === 1 ? links[0]!.checkId : null;
  }
}
