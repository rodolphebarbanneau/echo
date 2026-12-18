import {
  ECHO_RPC_METHODS,
  EchoRpcError,
  isProjectPicker,
  isTargetGuidance,
  type LaunchRequestHistory,
  launchCheckOperation,
  type LaunchCheck,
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
import * as Schema from "effect/Schema";
import { shortWorkerName } from "../engine/actionTitles.ts";
import { resolveServerActionLocale } from "../engine/conversationLocale.ts";
import { readWorkerOverride } from "../fleet/workerModel.ts";
import { machineAccess } from "../inspection/access.ts";
import { recordInspectionFailure } from "../inspection/recentFailure.ts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";
import { redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";
import { cutUtf16Safe } from "./mcpResponseBudget.ts";
import {
  checkLaunchSource,
  inspectLaunchTarget,
  machineProblem,
  memberVersion,
  projectOptions,
  targetGuidance,
  unavailableTarget,
  type LaunchProblem,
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

const isRpcError = Schema.is(EchoRpcError);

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
  fromCheck?: boolean;
  targets: Array<Target & { id: string; linkRevision: string | null }>;
};

function openPicker(
  services: Services,
  spaceId: SpaceId,
  operationId: EffectId,
  request: Request,
  choices: LaunchTarget[],
  update?: { prior: Action; actor: string },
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
    const content = {
      spaceId,
      environmentId: null,
      threadId: null,
      checkId: request.launch.checkId ?? null,
      source: "engine" as const,
      sourceRef: operationId,
      dedupeKey: `launch-picker:${operationId}`,
      kind: "input" as const,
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
      status: "open" as const,
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    };
    const action = update
      ? store.actions.updateAction(
          update.actor,
          { ...update.prior, ...content },
          "action.launch_rechecked",
        )
      : store.actions.upsertAction("system:worker_target", content);
    const pending: PendingLaunch = {
      ...(update && { fromCheck: true }),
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
  const started = performance.now();
  const outcome = await inspectTargets(services, spaceId, wakeId, request, false);
  if ("problem" in outcome)
    return saveCheck(services, spaceId, operationId, request, outcome, started);
  if ("direct" in outcome)
    return proposal(services, spaceId, operationId, wakeId, request, outcome.direct)();
  if (outcome.choices.length === 1)
    return proposal(services, spaceId, operationId, wakeId, request, outcome.choices[0]!)();
  return openPicker(services, spaceId, operationId, request, outcome.choices);
}

function candidateProjects(store: Services["store"], spaceId: SpaceId, request: Request) {
  return store
    .listSpaceProjects(spaceId)
    .filter(
      ({ project }) =>
        !/^echo_(internal|helper)_/u.test(project.projectId) &&
        (!request.projectId || request.projectId === project.projectId) &&
        (!request.environmentId || request.environmentId === project.environmentId),
    );
}
async function inspectTargets(
  services: Services,
  spaceId: SpaceId,
  wakeId: WakeId | null,
  request: Request,
  recheck: boolean,
) {
  const { store } = services;
  const members = store.listSpaceProjects(spaceId);
  const guide = (problem: TargetProblem): LaunchProblem => ({
    problem,
    ...(problem === "access" && { diagnostic: "access_denied" as const }),
  });
  const matches = candidateProjects(store, spaceId, request);
  if (!matches.length) {
    if (!recheck && request.environmentId && request.projectId)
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
  const inGroup = ({ project }: (typeof matches)[number]) =>
    !request.groupWithThreadId ||
    !!groupForLaunch(
      services,
      spaceId,
      project.environmentId,
      project.projectId,
      request.groupWithThreadId,
    );
  const grouped = available.filter(inGroup);
  if (!grouped.length)
    throw new Error(
      "Choose a managed thread with an available native group in this Space and environment.",
    );
  if (!recheck && grouped.length === 1 && !request.repository)
    return { direct: grouped[0]!.project };

  const beforeInspection = store.getPolicy(spaceId);
  if (!beforeInspection) throw new Error("The Space policy is unavailable.");
  if (services.executor.checkWakeBudget(spaceId, beforeInspection, wakeId)?.ok === false)
    return guide("limit");
  // A new link or a changed candidate can invalidate uniqueness even when
  // that candidate already returned a mismatch while another read was pending.
  const inventory = (projects: typeof matches) =>
    canonicalJson(
      projects.map((member) => [
        memberVersion(store, member),
        machineProblem(store, member.project.environmentId),
        machineAccess(store, { spaceId, ...member.project }).canInspect,
        inGroup(member),
      ]),
    );
  const before = inventory(matches);
  const inspection = {};
  const results = await Promise.all(
    grouped.map((member) => inspectLaunchTarget(services, member, request.repository, inspection)),
  );
  if (store.getSpace(spaceId)?.status !== "active" || store.automationPause)
    throw new Error("The Space is inactive or automation is paused.");
  if (inventory(candidateProjects(store, spaceId, request)) !== before) return guide("unverified");
  const choices: LaunchTarget[] = [];
  const problems = new Map<TargetProblem, LaunchProblem>();
  const failedProjects: NonNullable<SavedCheck["failedProjects"]> = [];
  for (const result of results) {
    if ("problem" in result) {
      if (!problems.has(result.problem)) problems.set(result.problem, result);
      if (result.member && result.projectName && result.version && failedProjects.length < 8)
        failedProjects.push({
          ...result.member.project,
          name: promptPreview(result.projectName),
          version: result.version,
        });
    } else {
      result.ensureCurrent();
      choices.push(result.target);
    }
  }
  // An incomplete inventory cannot disambiguate connected candidates. Only
  // exclude known non-members, disconnected machines and verified mismatches.
  const failure =
    problems.get("access") ??
    problems.get("unverified") ??
    (!choices.length
      ? (problems.get("repository") ?? problems.get("not_member") ?? guide("not_member"))
      : undefined);
  if (failure) return { ...failure, failedProjects };

  const policy = store.getPolicy(spaceId);
  if (!policy) throw new Error("The Space policy is unavailable.");
  if (services.executor.checkWakeBudget(spaceId, policy, wakeId)?.ok === false)
    return guide("limit");
  const rank = (target: LaunchTarget) => {
    const index = policy.machines.indexOf(target.environmentId);
    return index < 0 ? policy.machines.length : index;
  };
  choices.sort((a, b) => rank(a) - rank(b));
  return { choices };
}

// Only refused preflight operations retain a request. A recheck can create a
// picker, never dispatch an effect. Selection still passes the normal gates.
interface SavedCheck {
  request: Request;
  durationMs?: number;
  diagnostic?: LaunchCheck["diagnostic"];
  failedProjects?: Array<{
    environmentId: EnvironmentId;
    projectId: ProjectId;
    name: string;
    version: string;
  }>;
}

function saveCheck(
  services: Services,
  spaceId: SpaceId,
  id: EffectId,
  request: Request,
  failure: LaunchProblem & Pick<SavedCheck, "failedProjects">,
  started: number,
  update?: { prior: Action; actor: string },
) {
  const { store } = services;
  const durationMs = Math.max(0, Math.round(performance.now() - started));
  return store.atomic(() => {
    checkSource(services, spaceId, id);
    const locale = resolveServerActionLocale(store, {
      spaceId,
      primaryTexts: [request.launch.title, request.launch.prompt],
      preferLiveConversation: true,
    });
    const { diagnostic, failedProjects, problem } = failure;
    const receipt = targetGuidance(store, spaceId, problem, id, {
      locale,
      ...(update && { update }),
      ...(diagnostic && { diagnostic }),
    });
    const pending: SavedCheck = {
      request,
      durationMs,
      ...(diagnostic && { diagnostic }),
      ...(failedProjects?.length && { failedProjects }),
    };
    const row = store.database.db
      .prepare(`UPDATE worker_operation SET project_request_json=?,state='refused',response_json=?,finished_at=?
      WHERE id=? AND space_id=? AND state='running' AND tool='echo_launch_thread' AND finished_at IS NULL`)
      .run(JSON.stringify(pending), JSON.stringify(receipt), nowIso(), id, spaceId);
    if (!row.changes) throw stale();
    if (diagnostic) recordInspectionFailure(store, "launch", diagnostic, durationMs);
    return receipt;
  });
}

function readCheck(services: Services, action: Action) {
  const { store } = services;
  const id = launchCheckOperation(action) as EffectId | null;
  const spaceId = action.spaceId;
  if (!id || !spaceId || action.status !== "open" || store.getSpace(spaceId)?.status !== "active")
    throw stale();
  const row = store.database.db
    .prepare(`SELECT o.project_request_json,o.wake_id,o.finished_at FROM worker_operation o
    WHERE o.id=? AND o.space_id=? AND o.tool='echo_launch_thread' AND o.effect_id=o.id AND o.state='refused'
    AND json_extract(o.response_json,'$.actionId')=? AND json_extract(o.response_json,'$.blocker')=?
    AND NOT EXISTS (SELECT 1 FROM effect_row e WHERE e.id=o.id)
    AND NOT EXISTS (SELECT 1 FROM worker_command_receipt r WHERE r.effect_id=o.id)
    AND NOT EXISTS (SELECT 1 FROM worker_dispatch_attempt d WHERE d.effect_id=o.id)
    AND NOT EXISTS (SELECT 1 FROM worker_operation other WHERE other.space_id=o.space_id AND other.result_id=o.result_id
      AND other.item_id=o.item_id AND other.owner_revision=o.owner_revision AND other.id<>o.id AND other.state NOT IN ('failed','refused','worker_failed'))`)
    .get(id, spaceId, action.id, action.sourceRef);
  if (
    !row ||
    typeof row.project_request_json !== "string" ||
    typeof row.finished_at !== "string" ||
    !row.finished_at
  )
    throw stale();
  checkSource(services, spaceId, id);
  let check: SavedCheck;
  try {
    check = JSON.parse(row.project_request_json) as SavedCheck;
    if (
      check?.request?.launch?.kind !== "launch_thread" ||
      typeof check.request.launch.prompt !== "string" ||
      !check.request.launch.prompt.trim() ||
      !["work", "review", "helper"].includes(check.request.launch.purpose) ||
      (check.request.launch.title !== undefined &&
        typeof check.request.launch.title !== "string") ||
      [
        check.request.repository,
        check.request.projectId,
        check.request.environmentId,
        check.request.groupWithThreadId,
        check.request.launch.checkId,
      ].some((value) => value !== undefined && (typeof value !== "string" || !value.trim()))
    )
      throw stale();
    if (check.request.launch.checkId)
      assertCheckInSpace(store, spaceId, check.request.launch.checkId);
  } catch {
    throw stale();
  }
  return {
    id,
    spaceId,
    check,
    wakeId: row.wake_id as WakeId | null,
    checkedAt: String(row.finished_at),
  };
}

// A pre-upgrade guide may have represented multiple operations. Only explicit
// receipt links in this Space can establish a relationship to the notice.
function launchHistory(services: Services, action: Action, spaceId: SpaceId) {
  const rows = services.store.database.db
    .prepare(`SELECT o.id,o.created_at,o.finished_at,o.result_id,o.item_id,
    o.owner_revision,o.prior_run_id, json_extract(o.response_json,'$.launchPurpose') AS purpose,
    r.effect_id AS accepted, e.attempts, d.effect_id AS attempted, COUNT(*) OVER () AS total
    FROM worker_operation o
    LEFT JOIN effect_row e ON e.id=o.effect_id AND e.space_id=o.space_id
    LEFT JOIN worker_command_receipt r ON r.effect_id=o.effect_id
    LEFT JOIN worker_dispatch_attempt d ON d.effect_id=o.effect_id
    WHERE o.space_id=? AND o.tool='echo_launch_thread' AND o.state='refused'
      AND json_valid(o.response_json) AND json_extract(o.response_json,'$.actionId')=?
      AND json_extract(o.response_json,'$.blocker') IN (?, 'cancelled')
    ORDER BY o.created_at,o.id LIMIT 40`)
    .all(spaceId, action.id, action.sourceRef);
  const history: LaunchRequestHistory[] = rows.map((row) => {
    const source = services.dispatcher.inbox.requestSource({
      space_id: spaceId,
      result_id: row.result_id as string | null,
      item_id: row.item_id as string | null,
      owner_revision: row.owner_revision as number | null,
      prior_run_id: row.prior_run_id as string | null,
    });
    const purpose = row.purpose;
    return {
      entryId: sha256Hex(JSON.stringify([action.id, row.id])).slice(0, 20),
      createdAt: String(row.created_at),
      finishedAt: row.finished_at as string | null,
      source: source && {
        ...source,
        task: promptPreview(source.task),
        title: promptPreview(source.title),
      },
      ...((purpose === "work" || purpose === "review" || purpose === "helper") && { purpose }),
      delivery: row.accepted
        ? "accepted"
        : row.attempted || Number(row.attempts) > 0
          ? "unconfirmed"
          : "refused",
    };
  });
  return { history, omitted: Number(rows[0]?.total ?? 0) - history.length };
}

export function launchCheckInfo(services: Services, action: Action): LaunchCheck {
  const spaceId = action.spaceId;
  if (
    !spaceId ||
    !isTargetGuidance(action) ||
    services.store.getSpace(spaceId)?.status !== "active"
  )
    throw stale();
  const history = launchHistory(services, action, spaceId);
  const singleCheck = !!launchCheckOperation(action);
  let saved;
  if (singleCheck && action.status === "open") {
    try {
      saved = readCheck(services, action);
    } catch (error) {
      if (!isRpcError(error) || error.code !== "conflict") throw error;
    }
  }
  if (!saved)
    return {
      ...history,
      recheck:
        action.status !== "open"
          ? "closed"
          : !singleCheck && history.history.some((row) => row.delivery === "refused")
            ? "legacy"
            : "unavailable",
      request: "",
      machines: [],
      projects: [],
      candidateCount: 0,
      checkedAt: "",
    };
  return { ...history, ...currentCheckInfo(services, saved) };
}

function currentCheckInfo(services: Services, saved: ReturnType<typeof readCheck>): LaunchCheck {
  const { store } = services;
  const { check, spaceId, checkedAt } = saved;
  const { request, diagnostic, failedProjects } = check;
  const matches = candidateProjects(store, spaceId, request);
  const machines = new Set<string>();
  const projects: string[] = [];
  for (const member of matches.slice(0, 8)) {
    const { project } = member;
    const machine = store.fleet.getEnvironment(project.environmentId);
    if (!machine || machine.status === "removed") continue;
    machines.add(promptPreview(machine.name));
    const failedProject = failedProjects?.find(
      (candidate) =>
        candidate.environmentId === project.environmentId &&
        candidate.projectId === project.projectId,
    );
    if (
      failedProject?.name &&
      failedProject.version === memberVersion(store, member) &&
      machineAccess(store, { spaceId, ...project }).canInspect &&
      !machineProblem(store, project.environmentId)
    )
      projects.push(
        machines.size > 1 || matches.length > 1
          ? failedProject.name + " · " + promptPreview(machine.name)
          : failedProject.name,
      );
  }
  return {
    recheck: "available",
    purpose: request.launch.purpose,
    checkedAt,
    ...(check.durationMs !== undefined && { durationMs: check.durationMs }),
    request: promptPreview(request.launch.title || request.launch.prompt),
    ...(request.repository && { repository: promptPreview(request.repository) }),
    machines: [...machines],
    projects,
    candidateCount: matches.length,
    ...(diagnostic && { diagnostic }),
  };
}

export async function recheckLaunch(
  services: Services,
  action: Action,
  commit: <T>(write: () => T) => T,
  actor: string,
) {
  const { store } = services;
  const {
    id,
    spaceId,
    check: { request },
    wakeId,
  } = readCheck(services, action);
  if (store.automationPause) throw stale();
  const started = performance.now();
  let outcome;
  try {
    outcome = await inspectTargets(services, spaceId, wakeId, request, true);
    if (request.launch.checkId) assertCheckInSpace(store, spaceId, request.launch.checkId);
  } catch (error) {
    if (isRpcError(error)) throw error;
    throw stale();
  }
  return commit(() => {
    const current = store.actions.getAction(action.id);
    if (
      !current ||
      current.dedupeKey !== action.dedupeKey ||
      store.automationPause ||
      "direct" in outcome
    )
      throw stale();
    readCheck(services, current);
    store.database.db
      .prepare("UPDATE worker_operation SET state='running',finished_at=NULL WHERE id=?")
      .run(id);
    if ("problem" in outcome)
      saveCheck(services, spaceId, id, request, outcome, started, { prior: current, actor });
    else openPicker(services, spaceId, id, request, outcome.choices, { prior: current, actor });
    // Mutation replays can outlive access to the project. Keep the receipt
    // free of names, paths and prompt text. Sync supplies the updated Action.
    return { ready: "choices" in outcome };
  });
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
  requestDigest: string,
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
      store.mutations.saveCachedMutation(mutationId, ECHO_RPC_METHODS.actionsResolve, actor, {
        requestDigest,
        receipt: updated,
      });
    return updated;
  });
  // Claim the original operation before the first possible dispatch. A crash
  // leaves an interrupted/uncertain receipt, never an automatic retry.
  if (execute) void services.operations.resumeLaunch(spaceId, id, execute);
  if (wake) services.dispatcher.enqueueWake(wake);
  return saved;
}
