import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  isProjectPicker,
  projectPickerAsk,
  workerThreadTitle,
  type Action,
  type ActionLocale,
  type EffectId,
  type EnvironmentId,
  type GoalCheckId,
  type McpEffectResult,
  type ProjectId,
  type SpaceId,
  type ThreadId,
  type WakeId,
} from "@echo/contracts";
import { shortWorkerName } from "../engine/actionTitles.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import { readWorkerOverride } from "../fleet/workerModel.ts";
import { canonicalJson } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";
import { cutUtf16Safe } from "./mcpResponseBudget.ts";
import {
  checkLaunchSource,
  inspectLaunchTarget,
  machineProblem,
  projectOptions,
  targetGuidance,
  unavailableTarget,
  type LaunchTarget,
  type TargetProblem,
} from "./launchTargets.ts";
import {
  assertCheckInSpace,
  assertMemberInSpace,
  requireEnum,
  requireNonEmptyString,
  requireSpaceScope,
  type ToolCall,
  type ToolServices,
} from "./tools.ts";
import type { WorkerOperations } from "./WorkerOperations.ts";

type Services = Pick<
  ToolServices,
  "store" | "gateway" | "mirror" | "executor" | "dispatcher" | "ensureHelperProject"
>;
type Target = Pick<LaunchTarget, "environmentId" | "projectId"> &
  Partial<Pick<LaunchTarget, "id" | "label" | "hint">>;

function promptPreview(prompt: string) {
  const safe = redactCredentials(prompt);
  return safe.length > 300 ? cutUtf16Safe(safe, 299).trimEnd() + "…" : safe;
}

function launchRequest(args: ToolCall["args"]) {
  const title = workerThreadTitle(typeof args.title === "string" ? args.title : null, null);
  const override = readWorkerOverride(args.provider, args.model);
  return {
    ...(args.environmentId !== undefined && {
      environmentId: requireNonEmptyString(args, "environmentId") as EnvironmentId,
    }),
    ...(args.projectId !== undefined && {
      projectId: requireNonEmptyString(args, "projectId") as ProjectId,
    }),
    ...(args.repository !== undefined && { repository: requireNonEmptyString(args, "repository") }),
    ...(args.groupWithThreadId !== undefined && {
      groupWithThreadId: requireNonEmptyString(args, "groupWithThreadId") as ThreadId,
    }),
    launch: {
      kind: "launch_thread" as const,
      purpose: requireEnum(args, "purpose", ["work", "review", "helper"] as const),
      prompt: requireNonEmptyString(args, "prompt"),
      ...(override && { provider: override.instanceId, model: override.model }),
      ...(title && { title }),
      ...(args.checkId !== undefined && {
        checkId: requireNonEmptyString(args, "checkId") as GoalCheckId,
      }),
      ...(typeof args.baseBranch === "string" && { baseBranch: args.baseBranch }),
      ...(typeof args.useWorktree === "boolean" && { useWorktree: args.useWorktree }),
    },
  };
}

type Request = ReturnType<typeof launchRequest>;

function groupForLaunch(
  { store, mirror }: Services,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  threadId?: ThreadId,
) {
  if (!threadId) return null;
  const managed = store.getManagedThread(environmentId, threadId);
  if (!managed?.managed || managed.spaceId !== spaceId) return null;
  const shell = mirror?.getThreadShell(environmentId, threadId);
  return shell?.projectId === projectId ? (shell.group ?? null) : null;
}

function checkSource({ store, dispatcher }: Services, spaceId: SpaceId, operationId: EffectId) {
  checkLaunchSource(
    store,
    dispatcher.inbox.operationSource.bind(dispatcher.inbox),
    spaceId,
    operationId,
  );
}

function proposal(
  services: Services,
  spaceId: SpaceId,
  operationId: EffectId,
  wakeId: WakeId | null,
  request: Request,
  target: Target,
  isolated = false,
) {
  const { store } = services;
  if (store.getSpace(spaceId)?.status !== "active" || store.automationPause)
    throw new EchoRpcError({
      code: "conflict",
      reason: "The Space is inactive or automation is paused.",
    });
  const { environmentId, projectId } = target;
  if (!isolated) assertMemberInSpace(store, spaceId, environmentId, projectId);
  if (machineProblem(store, environmentId))
    throw new EchoRpcError({
      code: "unavailable",
      reason: "Check the worker connection and permissions under Environments.",
    });
  checkSource(services, spaceId, operationId);
  const group = groupForLaunch(
    services,
    spaceId,
    environmentId,
    projectId,
    request.groupWithThreadId,
  );
  if (request.groupWithThreadId && !group)
    throw new Error(
      "Choose a managed thread with an available native group in this Space and environment.",
    );
  const { launch } = request;
  if (launch.checkId) assertCheckInSpace(store, spaceId, launch.checkId);
  const policy = store.getPolicy(spaceId);
  if (!policy) throw new Error("The Space policy is unavailable.");
  const input = {
    operationId,
    actor: `orchestrator:${spaceId}`,
    spaceId,
    wakeId,
    payload: {
      ...launch,
      environmentId,
      projectId,
      ...(target.id && { checkoutDigest: target.id }),
      ...(target.id &&
        target.label && { checkoutLabel: [target.label, target.hint].filter(Boolean).join(" · ") }),
      ...(group && { group }),
      runtimeMode: isolated ? ("approval-required" as const) : policy.threadRuntimeMode,
    },
    askTitle: launch.title
      ? `Start “${shortWorkerName(redactCredentials(launch.title))}”?`
      : "Start a new worker?",
    summary: promptPreview(launch.prompt),
  };
  return async (): Promise<McpEffectResult> => {
    const result = await services.executor.proposeAutomatedEffect(input);
    if (result.outcome === "refused" && result.failure === "limit") {
      const guidance = targetGuidance(store, spaceId, "limit", operationId);
      return {
        ...guidance,
        effectId: result.effect.id,
        reason: result.reason + " " + guidance.reason,
      };
    }
    return {
      outcome: result.outcome,
      effectId: result.effect.id,
      ...(result.action && {
        actionId: result.action.id,
        actionPath: `/echo/actions/${encodeURIComponent(result.action.id)}`,
      }),
      ...(result.threadId && { threadId: result.threadId }),
      reason: result.reason,
    };
  };
}

type PendingLaunch = {
  request: Request;
  targets: Array<Target & { id: string; linkRevision: string | null }>;
};

function openPicker(
  services: Services,
  spaceId: SpaceId,
  operationId: EffectId,
  request: Request,
  choices: LaunchTarget[],
): McpEffectResult {
  const { store } = services;
  return store.atomic(() => {
    checkSource(services, spaceId, operationId);
    const title = request.launch.title;
    const locale = resolveServerActionLocale(store, {
      spaceId,
      primaryTexts: [title, request.launch.prompt],
      preferLiveConversation: true,
    });
    const subject = title && shortWorkerName(redactCredentials(title));
    const action = store.actions.upsertAction("system:worker_target", {
      spaceId,
      environmentId: null,
      threadId: null,
      checkId: request.launch.checkId ?? null,
      source: "engine",
      sourceRef: operationId,
      dedupeKey: `launch-picker:${operationId}`,
      kind: "input",
      rank: 15,
      ask: projectPickerAsk(subject, locale),
      summary: promptPreview(request.launch.prompt),
      options: [
        ...projectOptions(choices),
        { id: "cancel", label: locale === "fr" ? "Annuler le lancement" : "Cancel launch" },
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
    const pending: PendingLaunch = {
      request,
      targets: choices.map(({ id, projectId, environmentId }) => ({
        id,
        projectId,
        environmentId,
        linkRevision: store.getFileAccess(spaceId, environmentId, projectId)?.revision ?? null,
      })),
    };
    const receipt: McpEffectResult = {
      outcome: "needs_project",
      operationId,
      actionId: action.id,
      actionPath: `/echo/actions/${encodeURIComponent(action.id)}`,
      reason:
        "Ask the user to choose a checkout in this Action. Selection grants no permission. Wait for the operation outcome and do not resubmit.",
    };
    const saved = store.database.db
      .prepare(
        `UPDATE worker_operation SET project_request_json=?,state='needs_project',response_json=?,finished_at=?
       WHERE id=? AND space_id=? AND state='running' AND tool='echo_launch_thread' AND finished_at IS NULL`,
      )
      .run(JSON.stringify(pending), JSON.stringify(receipt), nowIso(), operationId, spaceId);
    if (!saved.changes) throw new Error("The launch is no longer pending.");
    return receipt;
  });
}

export async function launchWorker(services: Services, call: ToolCall) {
  const { store } = services;
  const spaceId = requireSpaceScope(call.binding);
  const { operationId } = call;
  if (!operationId) throw new Error("A reserved worker operation is required.");
  const wakeId = call.activeWake?.id ?? null;
  const request = launchRequest(call.args);
  if (request.launch.checkId) assertCheckInSpace(store, spaceId, request.launch.checkId);
  const members = store.listSpaceProjects(spaceId);
  const guide = (problem: TargetProblem) => targetGuidance(store, spaceId, problem, operationId);
  if (
    !members.length &&
    request.launch.purpose === "helper" &&
    !request.environmentId &&
    !request.projectId &&
    !request.repository
  ) {
    if (request.launch.useWorktree || request.launch.baseBranch)
      throw new Error("An isolated helper must stay in its original workspace.");
    const target = await services.ensureHelperProject?.(spaceId);
    if (!target) return guide("no_member");
    if (store.listSpaceProjects(spaceId).length) throw stale();
    return proposal(services, spaceId, operationId, wakeId, request, target, true)();
  }
  const matches = members.filter(
    ({ project }) =>
      !/^echo_(internal|helper)_/u.test(project.projectId) &&
      (!request.projectId || request.projectId === project.projectId) &&
      (!request.environmentId || request.environmentId === project.environmentId),
  );
  if (!matches.length) {
    if (request.environmentId && request.projectId)
      throw new Error(
        "Scope violation: Project is not a member of this Space. Check the linked Projects under Space settings.",
      );
    return guide(members.length ? "not_member" : "no_member");
  }
  // An inaccessible connected candidate may be the requested repository.
  // Only ignore disconnected siblings after applying explicit selectors.
  if (matches.some(({ project }) => machineProblem(store, project.environmentId) === "access"))
    return guide("access");
  const available = matches.filter(({ project }) => !machineProblem(store, project.environmentId));
  if (!available.length) return guide("offline");
  const grouped = request.groupWithThreadId
    ? available.filter(({ project }) =>
        groupForLaunch(
          services,
          spaceId,
          project.environmentId,
          project.projectId,
          request.groupWithThreadId,
        ),
      )
    : available;
  if (!grouped.length)
    throw new Error(
      "Choose a managed thread with an available native group in this Space and environment.",
    );
  if (grouped.length === 1 && !request.repository)
    return proposal(services, spaceId, operationId, wakeId, request, grouped[0]!.project)();

  const beforeInspection = store.getPolicy(spaceId);
  if (!beforeInspection) throw new Error("The Space policy is unavailable.");
  if (services.executor.checkWakeBudget(spaceId, beforeInspection, wakeId)?.ok === false)
    return guide("limit");
  const inspection = {};
  const results = await Promise.all(
    grouped.map((member) => inspectLaunchTarget(services, member, request.repository, inspection)),
  );
  if (store.getSpace(spaceId)?.status !== "active" || store.automationPause)
    throw new Error("The Space is inactive or automation is paused.");
  const choices: LaunchTarget[] = [];
  const problems = new Set<TargetProblem>();
  for (const result of results) {
    if ("problem" in result) problems.add(result.problem);
    else {
      result.ensureCurrent();
      choices.push(result.target);
    }
  }
  // An incomplete inventory cannot disambiguate connected candidates. Only
  // exclude known non-members, disconnected machines and verified mismatches.
  if (problems.has("access")) return guide("access");
  if (problems.has("unverified")) return guide("unverified");
  if (!choices.length) return guide(problems.has("repository") ? "repository" : "not_member");
  if (choices.length === 1)
    return proposal(services, spaceId, operationId, wakeId, request, choices[0]!)();
  const policy = store.getPolicy(spaceId);
  if (!policy) throw new Error("The Space policy is unavailable.");
  if (services.executor.checkWakeBudget(spaceId, policy, wakeId)?.ok === false)
    return guide("limit");
  const rank = (target: LaunchTarget) => {
    const index = policy.machines.indexOf(target.environmentId);
    return index < 0 ? policy.machines.length : index;
  };
  choices.sort((a, b) => rank(a) - rank(b));
  return openPicker(services, spaceId, operationId, request, choices);
}

function stale() {
  return new EchoRpcError({
    code: "conflict",
    reason: "The Project or launch changed. Check the current Projects or cancel this request.",
  });
}

export function cancelLaunch(store: Services["store"], action: Action) {
  if (!action.spaceId || store.getSpace(action.spaceId)?.status !== "active") throw stale();
  const receipt: McpEffectResult = {
    outcome: "refused",
    blocker: "cancelled",
    operationId: action.sourceRef!,
    reason: "The user cancelled Project selection. Nothing was launched. Do not retry.",
  };
  const update = store.database.db
    .prepare(
      `UPDATE worker_operation SET state='refused',response_json=?,project_request_json=NULL,finished_at=?
     WHERE id=? AND space_id=? AND state='needs_project' AND json_extract(response_json,'$.actionId')=?`,
    )
    .run(JSON.stringify(receipt), nowIso(), action.sourceRef, action.spaceId, action.id);
  if (!update.changes) throw stale();
  const reason = `The user cancelled worker launch ${action.sourceRef}. Nothing was launched. Do not retry. Read echo_read_operation for this operationId and update the user.`;
  return { spaceId: action.spaceId, reason, receipt: store.queueWake(action.spaceId, reason, []) };
}

export async function selectLaunchProject(
  services: Services & { operations: WorkerOperations },
  action: Action,
  actor: string,
  optionId: string,
  mutationId: unknown,
  locale?: ActionLocale,
) {
  const { store } = services;
  const spaceId = action.spaceId;
  const id = action.sourceRef as EffectId;
  if (!spaceId || store.getSpace(spaceId)?.status !== "active") throw stale();
  const read = () =>
    store.database.db
      .prepare(
        `SELECT project_request_json,wake_id FROM worker_operation WHERE id=? AND effect_id=id AND space_id=?
       AND tool='echo_launch_thread' AND state='needs_project' AND json_extract(response_json,'$.actionId')=?`,
      )
      .get(id, spaceId, action.id);
  const row = read();
  if (!row || typeof row.project_request_json !== "string") throw stale();
  const { request, targets } = JSON.parse(row.project_request_json) as PendingLaunch;
  let execute: ReturnType<typeof proposal> | undefined;
  if (optionId !== "cancel") {
    const target = targets.find((choice) => choice.id === optionId);
    if (!target || store.getSpace(spaceId)?.status !== "active") throw stale();
    checkSource(services, spaceId, id);
    const member = store
      .listSpaceProjects(spaceId)
      .find(
        ({ project }) =>
          project.environmentId === target.environmentId && project.projectId === target.projectId,
      );
    const result = member
      ? await inspectLaunchTarget(services, member, request.repository, {})
      : { problem: "not_member" as const };
    if (store.getSpace(spaceId)?.status !== "active") throw stale();
    if ("problem" in result) throw unavailableTarget(store, spaceId, result.problem);
    result.ensureCurrent();
    if (result.target.id !== optionId) throw stale();
    const selected = action.options.find((item) => item.id === optionId);
    if (!selected) throw stale();
    execute = proposal(services, spaceId, id, row.wake_id as WakeId | null, request, {
      ...result.target,
      label: selected.label,
    });
  }
  let wake: ReturnType<typeof cancelLaunch> | undefined;
  const saved = store.atomic(() => {
    const current = store.actions.getAction(action.id);
    if (
      store.getSpace(spaceId)?.status !== "active" ||
      !current ||
      !isProjectPicker(current) ||
      current.spaceId !== spaceId ||
      current.status !== action.status ||
      current.sourceRef !== id ||
      canonicalJson(current.options) !== canonicalJson(action.options) ||
      read()?.project_request_json !== row.project_request_json
    )
      throw stale();
    if (execute)
      store.database.db
        .prepare(
          "UPDATE worker_operation SET project_request_json=NULL,state='running',response_json=NULL,finished_at=NULL WHERE id=?",
        )
        .run(id);
    else wake = cancelLaunch(store, current);
    const updated = store.actions.updateAction(
      actor,
      {
        ...current,
        status: "resolved",
        resolvedAt: nowIso(),
        snoozedUntil: null,
        resolution: { optionId, ...(locale && { locale }) },
        resolvedBy: "user",
      },
      "action.resolved",
    );
    if (typeof mutationId === "string" && mutationId)
      store.mutations.saveCachedMutation(
        mutationId,
        ECHO_RPC_METHODS.actionsResolve,
        actor,
        updated,
      );
    return updated;
  });
  // Claim the original operation before the first possible dispatch. A crash
  // leaves an interrupted/uncertain receipt, never an automatic retry.
  if (execute) void services.operations.resumeLaunch(spaceId, id, execute);
  if (wake) services.dispatcher.enqueueWake(wake);
  return saved;
}
