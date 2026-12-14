import { isoAt, nowIso } from "../time.ts";
import * as Schema from "effect/Schema";
import {
  CheckDecider,
  ECHO_RPC_METHODS,
  EchoRpcError,
  GoalCloseMode,
  VerifierConfig,
  type SpaceId,
  type EnvironmentId,
  type GoalCheckId,
  type GoalId,
  type ThreadId,
  type ThreadLinkId,
} from "@echo/contracts";
import { isValidGoalSchedule, type GoalLoop } from "../engine/GoalLoop.ts";
import type { WakeDispatcher } from "../engine/WakeDispatcher.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { CheckVerifier, computeCommandApprovalDigest } from "../proof/CheckVerifier.ts";
import {
  requireSpace,
  requireGoal,
  requireCheck,
  requireRpcString,
  requireRpcBoolean,
  type RpcHandlers,
} from "./rpc.ts";

const isCheckDecider = Schema.is(CheckDecider);
const isVerifierConfig = Schema.is(VerifierConfig);
const decodeGoalCloseMode = Schema.decodeUnknownSync(GoalCloseMode);

function parseDueAt(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(value) &&
    Number.isFinite(Date.parse(value))
  ) {
    // Date.parse normalizes some invalid days into the next month.
    const day = value.slice(0, 10);
    if (isoAt(Date.parse(day)).startsWith(day)) return value;
  }
  throw new EchoRpcError({
    code: "invalid_input",
    reason: "Expected an ISO date and time with a time zone for dueAt.",
  });
}

function parseSchedule(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && isValidGoalSchedule(value)) return value.trim();
  throw new EchoRpcError({
    code: "invalid_input",
    reason: "Expected a valid five-field cron expression for loopSchedule.",
  });
}

function parseExpectedProof(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  throw new EchoRpcError({ code: "invalid_input", reason: "Expected text for expectedProof." });
}

function parseCheckConfiguration(decider: unknown, verifierConfig: unknown) {
  if (!isCheckDecider(decider) || !isVerifierConfig(verifierConfig)) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Invalid check decider or verifier configuration.",
    });
  }
  if (decider === "echo" && verifierConfig.kind === "none") {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Echo-decided checks require a verifier.",
    });
  }
  return { decider, verifierConfig };
}

interface GoalServices {
  readonly store: OrchestrationStore;
  readonly wakeDispatcher: WakeDispatcher;
  readonly goalLoop: GoalLoop;
  readonly checkVerifier: CheckVerifier;
  readonly metrics: { wakesEnqueued: number };
}

export function createGoalHandlers({
  store,
  wakeDispatcher,
  goalLoop,
  checkVerifier,
  metrics,
}: GoalServices) {
  function parseGoalCloseMode(raw: unknown): GoalCloseMode {
    try {
      return decodeGoalCloseMode(raw);
    } catch {
      throw new EchoRpcError({
        code: "invalid_input",
        reason: `Invalid goal closeMode: ${String(raw)} (expected "all_checks", "manual", or "standing").`,
      });
    }
  }

  return {
    [ECHO_RPC_METHODS.goalsCreate]({ actor, payload, commit }) {
      const spaceId = requireRpcString(payload, "spaceId") as SpaceId;
      requireSpace(store, spaceId);
      const title = requireRpcString(payload, "title");
      let pending: { spaceId: SpaceId; reason: string; receipt: string } | undefined;
      const goal = commit(() => {
        const created = store.goals.createGoal({
          actor,
          spaceId,
          title,
          dueAt: parseDueAt(payload.dueAt),
          closeMode:
            payload.closeMode === undefined ? "all_checks" : parseGoalCloseMode(payload.closeMode),
          loopEnabled:
            payload.loopEnabled === undefined ? true : requireRpcBoolean(payload, "loopEnabled"),
          loopSchedule: parseSchedule(payload.loopSchedule),
        });
        if (created.loopEnabled && store.getSpace(spaceId)?.status === "active") {
          const reason = `New Goal [${created.id}]. Inspect its checks, propose missing checks and start the next safe step.`;
          pending = { spaceId, reason, receipt: store.queueWake(spaceId, reason, []) };
        }
        return created;
      });
      if (pending) wakeDispatcher.enqueueWake(pending);
      return goal;
    },

    [ECHO_RPC_METHODS.goalsUpdate]({ commit, actor, payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      requireGoal(store, goalId);
      const status = payload.status;
      if (status !== undefined && status !== "active" && status !== "paused") {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: 'Goal status must be "active" or "paused".',
        });
      }
      const goal = commit(() =>
        store.goals.updateGoal(actor, goalId, {
          ...(payload.title === undefined ? {} : { title: requireRpcString(payload, "title") }),
          ...(payload.dueAt === undefined ? {} : { dueAt: parseDueAt(payload.dueAt) }),
          ...(payload.closeMode === undefined
            ? {}
            : { closeMode: parseGoalCloseMode(payload.closeMode) }),
          ...(payload.loopEnabled === undefined
            ? {}
            : { loopEnabled: requireRpcBoolean(payload, "loopEnabled") }),
          ...(payload.loopSchedule === undefined
            ? {}
            : { loopSchedule: parseSchedule(payload.loopSchedule) }),
          ...(status === undefined ? {} : { status }),
        }),
      );
      if (goal.loopEnabled && goal.status === "active") {
        goalLoop.evaluateSpaceGoals(goal.spaceId, `goal_updated:${goal.id}`);
      }
      return goal;
    },

    [ECHO_RPC_METHODS.goalsAchieve]({ commit, actor, payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      if (requireGoal(store, goalId).closeMode === "standing") {
        throw new EchoRpcError({
          code: "conflict",
          reason: "Standing goals cannot be marked achieved.",
        });
      }
      return commit(() =>
        store.goals.updateGoal(actor, goalId, {
          status: "achieved",
          achievedAt: nowIso(),
        }),
      );
    },

    [ECHO_RPC_METHODS.goalsReopen]({ commit, actor, payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      requireGoal(store, goalId);
      return commit(() =>
        store.goals.updateGoal(actor, goalId, {
          status: "active",
          achievedAt: null,
        }),
      );
    },

    [ECHO_RPC_METHODS.goalsDelete]({ commit, actor, payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      return commit(() => ({ removed: store.goals.deleteGoal(actor, goalId) }));
    },

    async [ECHO_RPC_METHODS.goalsRunLoopNow]({ payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      requireGoal(store, goalId);
      await checkVerifier.verifyChecksForGoal(goalId);
      const res = goalLoop.runGoalNow(goalId);
      if (res.triggered) {
        metrics.wakesEnqueued += 1;
      }
      return res;
    },

    [ECHO_RPC_METHODS.checksCreate]({ commit, actor, payload }) {
      const goalId = requireRpcString(payload, "goalId") as GoalId;
      requireGoal(store, goalId);
      const text = requireRpcString(payload, "text");
      const created = commit(() =>
        store.goals.createCheck({
          actor,
          goalId,
          text,
          status: "active",
          ...parseCheckConfiguration(
            payload.decider === undefined ? "human" : payload.decider,
            payload.verifierConfig === undefined ? { kind: "none" } : payload.verifierConfig,
          ),
          expectedProof: parseExpectedProof(payload.expectedProof),
        }),
      );
      goalLoop.evaluateSpaceGoals(
        requireGoal(store, goalId).spaceId,
        `check_created:${created.id}`,
      );
      return created;
    },

    [ECHO_RPC_METHODS.checksAcceptProposal]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "proposed");
      const accepted = commit(() =>
        store.goals.updateCheck(actor, "user", checkId, { status: "active" }),
      );
      goalLoop.evaluateSpaceGoals(
        requireGoal(store, accepted.goalId).spaceId,
        `check_accepted:${checkId}`,
      );
      return accepted;
    },

    [ECHO_RPC_METHODS.checksDismissProposal]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "proposed");
      return commit(() => store.goals.updateCheck(actor, "user", checkId, { status: "removed" }));
    },

    [ECHO_RPC_METHODS.checksMarkMet]({ commit, actor, payload, user }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "active");
      return commit(() =>
        store.goals.updateCheck(actor, "user", checkId, {
          met: true,
          heldOpen: false,
          proofKind: "attestation",
          proofText:
            typeof payload.proofText === "string" && payload.proofText.trim()
              ? payload.proofText.trim()
              : "Marked as met by user.",
          proofBy: user.subject,
          proofAt: nowIso(),
        }),
      );
    },

    [ECHO_RPC_METHODS.checksMarkUnmet]({ commit, actor, payload }) {
      // "Not met after all" sets met=false AND heldOpen=true!
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "active");
      return commit(() =>
        store.goals.updateCheck(actor, "user", checkId, {
          met: false,
          heldOpen: true,
          proofKind: null,
          proofText: null,
          proofBy: null,
          proofAt: null,
        }),
      );
    },

    async [ECHO_RPC_METHODS.checksClearHold]({ actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "active");
      const cleared = store.goals.updateCheck(actor, "user", checkId, { heldOpen: false });
      await checkVerifier.verifyCheck(cleared.id);
      return store.goals.getCheck(cleared.id) ?? cleared;
    },

    [ECHO_RPC_METHODS.checksUpdate]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      const check = requireCheck(store, checkId);
      if (check.status === "removed")
        throw new EchoRpcError({ code: "conflict", reason: "The check was removed." });
      return commit(() =>
        store.goals.updateCheck(actor, "user", checkId, {
          ...(payload.text === undefined ? {} : { text: requireRpcString(payload, "text") }),
          ...parseCheckConfiguration(
            payload.decider === undefined ? check.decider : payload.decider,
            payload.verifierConfig === undefined ? check.verifierConfig : payload.verifierConfig,
          ),
          ...(payload.expectedProof === undefined
            ? {}
            : { expectedProof: parseExpectedProof(payload.expectedProof) }),
        }),
      );
    },

    [ECHO_RPC_METHODS.checksRemove]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      const check = requireCheck(store, checkId);
      if (check.status === "removed")
        throw new EchoRpcError({ code: "conflict", reason: "The check was removed." });
      return commit(() => store.goals.updateCheck(actor, "user", checkId, { status: "removed" }));
    },

    [ECHO_RPC_METHODS.checksApproveCommand]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      const check = requireCheck(store, checkId, "active");
      if (check.verifierConfig.kind !== "command") {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: `Check "${checkId}" does not have a command verifier.`,
        });
      }
      const digest = computeCommandApprovalDigest(check.verifierConfig);
      if (
        !isVerifierConfig(payload.verifierConfig) ||
        computeCommandApprovalDigest(payload.verifierConfig) !== digest
      ) {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: "The command has changed. Review the current configuration before approving.",
        });
      }
      return commit(() =>
        store.goals.updateCheck(actor, "user", checkId, {
          verifierApprovalDigest: digest,
        }),
      );
    },

    async [ECHO_RPC_METHODS.checksVerifyNow]({ payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId, "active");
      await checkVerifier.verifyCheck(checkId);
      return requireCheck(store, checkId);
    },

    [ECHO_RPC_METHODS.linksCreate]({ commit, actor, payload }) {
      const checkId = requireRpcString(payload, "checkId") as GoalCheckId;
      requireCheck(store, checkId);
      const role = payload.role;
      if (role !== "works_for" && role !== "proof") {
        throw new EchoRpcError({
          code: "invalid_input",
          reason: 'Field "role" must be "works_for" or "proof".',
        });
      }
      return commit(() => {
        const link = store.goals.upsertThreadLink({
          actor,
          checkId,
          environmentId: requireRpcString(payload, "environmentId") as EnvironmentId,
          threadId: requireRpcString(payload, "threadId") as ThreadId,
          role,
          status: "linked",
          createdBy: "user",
        });
        if (!link) throw new EchoRpcError({ code: "conflict", reason: "Failed to link thread." });
        return link;
      });
    },

    [ECHO_RPC_METHODS.linksAcceptSuggestion]({ commit, actor, payload }) {
      const existing = store.goals.getThreadLink(
        requireRpcString(payload, "linkId") as ThreadLinkId,
      );
      if (!existing)
        throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
      return commit(() =>
        store.goals.upsertThreadLink({
          actor,
          checkId: existing.checkId,
          environmentId: existing.environmentId,
          threadId: existing.threadId,
          role: existing.role,
          status: "linked",
          createdBy: "user",
        }),
      );
    },

    [ECHO_RPC_METHODS.linksDismissSuggestion]({ commit, actor, payload }) {
      const existing = store.goals.getThreadLink(
        requireRpcString(payload, "linkId") as ThreadLinkId,
      );
      if (!existing)
        throw new EchoRpcError({ code: "not_found", reason: "Thread link not found." });
      return commit(() =>
        store.goals.upsertThreadLink({
          actor,
          checkId: existing.checkId,
          environmentId: existing.environmentId,
          threadId: existing.threadId,
          role: existing.role,
          status: "dismissed",
          createdBy: "user",
        }),
      );
    },

    [ECHO_RPC_METHODS.linksRemove]({ commit, actor, payload }) {
      return commit(() => ({
        removed: store.goals.removeThreadLink(
          actor,
          requireRpcString(payload, "linkId") as ThreadLinkId,
        ),
      }));
    },
  } satisfies Partial<RpcHandlers>;
}
