import {
  EchoRpcError,
  launchGuidanceCopy,
  type TargetProblem,
  type EffectId,
  type EnvironmentId,
  type McpEffectResult,
  type ProjectId,
  type SpaceId,
  type SpaceProject,
} from "@echo/contracts";
import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope } from "@t3tools/contracts";
import { classifyInspectionError, inspectMember } from "../inspection/access.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import type { WorkerInbox } from "../engine/WorkerInbox.ts";
import type { CheckoutGuard } from "../fleet/T3Gateway.ts";
import { inspectCheckoutRepository } from "../inspection/repositories.ts";
import type { InspectionSource } from "../inspection/types.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { canonicalJson, newId, sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import type { ToolServices } from "./tools.ts";
import { boundedWorkerRead } from "./WorkerOperations.ts";

export type { TargetProblem };

function guidanceCopy(store: OrchestrationStore, spaceId: SpaceId, problem: TargetProblem) {
  const locale = resolveServerActionLocale(store, { spaceId, preferLiveConversation: true });
  return launchGuidanceCopy(problem, locale);
}

export function unavailableTarget(
  store: OrchestrationStore,
  spaceId: SpaceId,
  problem: TargetProblem,
) {
  return new EchoRpcError({
    code: "unavailable",
    reason: guidanceCopy(store, spaceId, problem).detail,
  });
}

export function targetGuidance(
  store: OrchestrationStore,
  spaceId: SpaceId,
  problem: TargetProblem,
  operationId: string,
): McpEffectResult {
  const { fr, ask, detail, summary } = guidanceCopy(store, spaceId, problem);
  const prefix = `launch-guide:${spaceId}:${problem}:`;
  const prior = store.database.db
    .prepare(
      "SELECT id FROM action WHERE space_id=? AND source='engine' AND source_ref=? AND dedupe_key GLOB 'launch-guide:*' AND status IN ('open','snoozed') LIMIT 1",
    )
    .get(spaceId, problem);
  const actionId = prior
    ? String(prior.id)
    : store.actions.upsertAction("system:worker_target", {
        spaceId,
        environmentId: null,
        threadId: null,
        checkId: null,
        source: "engine",
        sourceRef: problem,
        dedupeKey: prefix + newId("guide"),
        kind: "failed",
        rank: 12,
        ask,
        summary,
        options: [
          { id: "dismiss", label: fr ? "Fermer sans réessayer" : "Close without retrying" },
        ],
        steps: [],
        evidence: [],
        recommendation: null,
        effect: null,
        status: "open",
        snoozedUntil: null,
        resolution: null,
        resolvedBy: null,
        resolvedAt: null,
        undo: null,
      }).id;
  return {
    outcome: "refused",
    blocker: problem,
    operationId,
    actionId: actionId as NonNullable<McpEffectResult["actionId"]>,
    actionPath: `/echo/actions/${encodeURIComponent(actionId)}`,
    reason:
      detail +
      (fr
        ? " Aucune autorisation possible. Ne pas réessayer automatiquement."
        : " No approval is available. Do not retry automatically."),
  };
}

export function machineProblem(
  store: OrchestrationStore,
  environmentId: EnvironmentId,
  write = false,
): TargetProblem | null {
  const machine = store.fleet.getEnvironment(environmentId);
  if (machine?.status === "auth_failed" || machine?.status === "revocation_pending")
    return "access";
  if (machine?.status !== "connected") return "offline";
  if (machine.role === "worker") {
    if (!machine.scopes.includes(AuthOrchestrationOperateScope)) return "access";
    if (write && !machine.scopes.includes(AuthSourceControlWriteScope)) return "source_control";
  }
  return null;
}

type Services = Pick<ToolServices, "store" | "gateway">;

export type LaunchTarget = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  id: string;
  label: string;
  hint: string;
};

// Only collisions need a technical suffix. Each option still carries its own
// opaque, checkout-bound value even when the visible names are distinct.
export function projectOptions(choices: LaunchTarget[]) {
  const key = ({ label, hint }: LaunchTarget) => JSON.stringify([label, hint]);
  const counts = new Map<string, number>();
  for (const choice of choices) counts.set(key(choice), (counts.get(key(choice)) ?? 0) + 1);
  return choices.map((choice, index) => {
    const { label, id, hint } = choice;
    return {
      id,
      label: counts.get(key(choice)) === 1 ? label : `${label} · #${index + 1}`,
      ...(hint && { hint }),
    };
  });
}

function memberVersion(store: OrchestrationStore, member: SpaceProject) {
  const {
    spaceId,
    project: { environmentId, projectId },
  } = member;
  const machine = store.fleet.getEnvironment(environmentId);
  return sha256Hex(
    canonicalJson([
      member,
      machine?.name,
      machine?.endpointUrl,
      machine?.sessionSecretRef,
      // A fresh revision distinguishes an unlink/relink in the same millisecond.
      store.getFileAccess(spaceId, environmentId, projectId)?.revision,
    ]),
  );
}

function visible(value: string) {
  return redactCredentials(value)
    .replace(/[\r\n\t]+/g, " ")
    .trim();
}

export async function inspectLaunchTarget(
  { store, gateway }: Services,
  member: SpaceProject,
  repository: string | undefined,
  request: object,
): Promise<{ target: LaunchTarget; ensureCurrent: CheckoutGuard } | { problem: TargetProblem }> {
  const {
    spaceId,
    project: { environmentId, projectId },
  } = member;
  const problem = machineProblem(store, environmentId);
  if (problem) return { problem };
  const version = memberVersion(store, member);
  let source: InspectionSource | undefined;
  let association: string | undefined;
  if (gateway.openInspection) {
    try {
      source = await boundedWorkerRead(
        inspectMember(store, gateway, { spaceId, ...member.project }, request),
      );
      association = await boundedWorkerRead(inspectCheckoutRepository(source));
      source.ensureCurrent();
    } catch (error) {
      const status = classifyInspectionError(error).status;
      if (status === "inaccessible") return { problem: "access" };
      return {
        problem: status === "absent" || status === "not_associated" ? "not_member" : "unverified",
      };
    }
  }
  if (repository && repository !== association)
    return { problem: association ? "repository" : "unverified" };
  const name = visible(source?.project.name ?? "") || visible(projectId);
  const machine =
    visible(store.fleet.getEnvironment(environmentId)?.name ?? "") || visible(environmentId);
  const checkout = source?.project.workspaceRoot;
  const id = sha256Hex(canonicalJson([version, source?.createdAt, checkout, name, association]));
  return {
    target: {
      environmentId,
      projectId,
      id,
      label: `${name} · ${machine}`,
      hint: [association, checkout && visible(checkout)].filter(Boolean).join(" · "),
    },
    ensureCurrent(project) {
      source?.ensureCurrent();
      if (
        (project &&
          source &&
          (project.workspaceRoot !== checkout ||
            project.createdAt !== source.createdAt ||
            project.title !== source.project.name ||
            project.archivedAt ||
            project.deletedAt)) ||
        !store.hasSpaceProject(spaceId, environmentId, projectId) ||
        machineProblem(store, environmentId) ||
        memberVersion(store, member) !== version
      )
        throw new Error("The Project or machine changed. Review the current checkout.");
    },
  };
}

export const CHECKOUT_CHANGED =
  "Echo could not verify the selected checkout. Check the Project and its connection before requesting a new launch.";

export function checkLaunchSource(
  store: OrchestrationStore,
  operationSource: WorkerInbox["operationSource"] | undefined,
  spaceId: SpaceId,
  operationId: EffectId,
) {
  const row = store.database.db
    .prepare(
      "SELECT result_id,item_id,owner_revision,prior_run_id FROM worker_operation WHERE id=? AND space_id=?",
    )
    .get(operationId, spaceId);
  if (!row?.result_id) return;
  const changed = () =>
    new EchoRpcError({
      code: "conflict",
      reason: "The original task changed. Review it before starting a worker.",
    });
  let source;
  try {
    source = operationSource?.(spaceId, String(row.result_id), String(row.item_id));
  } catch {
    throw changed();
  }
  if (!source || source.ownerRevision !== row.owner_revision || source.runId !== row.prior_run_id)
    throw changed();
}

/** Re-read the selected checkout on every dispatch, including saved decisions.
 * The returned guard also covers link and authority changes while the gateway
 * resolves the model, reconnects or refreshes the remote Project list. */
export async function verifyCheckout(
  services: Services,
  spaceId: SpaceId,
  target: Pick<LaunchTarget, "environmentId" | "projectId">,
  digest: string,
) {
  const member = services.store
    .listSpaceProjects(spaceId)
    .find(
      ({ project }) =>
        project.environmentId === target.environmentId && project.projectId === target.projectId,
    );
  const changed = () => new EchoRpcError({ code: "conflict", reason: CHECKOUT_CHANGED });
  if (!member) throw changed();
  const current = await inspectLaunchTarget(services, member, undefined, {});
  if ("problem" in current) throw unavailableTarget(services.store, spaceId, current.problem);
  if (current.target.id !== digest) throw changed();
  const ensureCurrent: CheckoutGuard = (project) => {
    try {
      current.ensureCurrent(project);
    } catch {
      throw changed();
    }
  };
  ensureCurrent();
  return ensureCurrent;
}
