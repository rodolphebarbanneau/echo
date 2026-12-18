import { normalizeProviderInputAction, withoutWorkerContext } from "@echo/contracts";
import type {
  Action,
  ActionId,
  ActivityEntry,
  ActivityId,
  AnyWidgetSlug,
  Board,
  BoardId,
  BoardSlug,
  BoardWidget,
  BoardWidgetId,
  BoardWidgetLayout,
  Device,
  DeviceGrant,
  DeviceId,
  Space,
  SpaceId,
  EffectId,
  EffectRecord,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  LearnedRule,
  LearnedRuleId,
  ManagedThread,
  ProjectId,
  SpaceProject,
  SpacePolicy,
  ThreadAssignment,
  ThreadId,
  ThreadLink,
  ThreadLinkId,
  WakeId,
  WakeRecord,
  WidgetAppearance,
  WidgetApproval,
  WidgetId,
  WidgetManifest,
  WidgetRecord,
  WidgetSize,
  WidgetSnapshot,
} from "@echo/contracts";
import { widgetConfigDigest } from "../widgets/widgetIdentity.ts";
import { normalizeStoredBudgets } from "./budgetDefaultsMigration.ts";

// Hidden placements keep their neighbours privately. A saved column alone
// cannot distinguish a new line in a stack from a card beside another.
export type StackAnchor = {
  above: BoardWidgetId | null;
  below: BoardWidgetId | null;
  left?: BoardWidgetId;
  right?: BoardWidgetId;
  peers?: readonly BoardWidgetId[];
};
export type RestoreAnchor = { id: BoardWidgetId; row: number } | StackAnchor;
export function storedLayout(value: unknown) {
  if (!value) return {};
  const { anchor, ...layout } = JSON.parse(String(value)) as BoardWidgetLayout & {
    anchor?: RestoreAnchor;
  };
  return { layout, anchor };
}

export function mapSpace(r: Record<string, unknown>): Space {
  return {
    id: r.id as SpaceId,
    name: String(r.name),
    color: String(r.color),
    description: String(r.description),
    pinned: r.pinned === 1,
    icon: r.icon_json === null ? null : (JSON.parse(String(r.icon_json)) as Space["icon"]),
    position: Number(r.position),
    updatedAt: r.updated_at as IsoDateTime,
    status: r.status as Space["status"],
    orchestratorThreadId: (r.orchestrator_thread_id as ThreadId | null) ?? null,
    createdAt: r.created_at as IsoDateTime,
  };
}

export function mapMember(r: Record<string, unknown>): SpaceProject {
  return {
    spaceId: r.space_id as SpaceId,
    project: {
      environmentId: r.environment_id as EnvironmentId,
      projectId: r.project_id as ProjectId,
    },
    addedAt: r.added_at as IsoDateTime,
  };
}

export function mapPolicy(r: Record<string, unknown>): SpacePolicy {
  return {
    spaceId: r.space_id as SpaceId,
    handleSmallThings: Boolean(r.handle_small_things),
    reviewEnabled: Boolean(r.review_enabled),
    reviewMaxRounds:
      r.review_max_rounds === null || r.review_max_rounds === undefined
        ? null
        : Number(r.review_max_rounds),
    landingMode: r.landing_mode as SpacePolicy["landingMode"],
    landingBranches: JSON.parse(String(r.landing_branches_json)),
    protectedBranches: JSON.parse(String(r.protected_branches_json)),
    threadRuntimeMode: r.thread_runtime_mode as SpacePolicy["threadRuntimeMode"],
    workerModelSelection:
      r.worker_model_selection_json === null
        ? null
        : JSON.parse(String(r.worker_model_selection_json)),
    actionModelSelection:
      r.action_model_selection_json == null
        ? null
        : JSON.parse(String(r.action_model_selection_json)),
    reviewModelSelection:
      r.review_model_selection_json == null
        ? null
        : JSON.parse(String(r.review_model_selection_json)),
    machines: JSON.parse(String(r.machines_json)),
    orchestratorProfile: JSON.parse(String(r.orchestrator_profile_json)),
    budgets: normalizeStoredBudgets(JSON.parse(String(r.budgets_json))),
    updatedAt: r.updated_at as IsoDateTime,
  };
}

export function mapRule(r: Record<string, unknown>): LearnedRule {
  return {
    id: r.id as LearnedRuleId,
    spaceId: r.space_id as SpaceId,
    text: String(r.text),
    enabled: Boolean(r.enabled),
    sourceActionId: (r.source_action_id as ActionId | null) ?? null,
    createdAt: r.created_at as IsoDateTime,
  };
}

export function mapGoal(r: Record<string, unknown>): Goal {
  return {
    id: r.id as GoalId,
    spaceId: r.space_id as SpaceId,
    title: String(r.title),
    dueAt: (r.due_at as IsoDateTime | null) ?? null,
    closeMode: r.close_mode as Goal["closeMode"],
    status: r.status as Goal["status"],
    loopEnabled: Boolean(r.loop_enabled),
    loopSchedule: (r.loop_schedule as string | null) ?? null,
    createdAt: r.created_at as IsoDateTime,
    achievedAt: (r.achieved_at as IsoDateTime | null) ?? null,
  };
}

export function mapCheck(r: Record<string, unknown>): GoalCheck {
  return {
    id: r.id as GoalCheckId,
    goalId: r.goal_id as GoalId,
    text: String(r.text),
    position: Number(r.position),
    status: r.status as GoalCheck["status"],
    decider: r.decider as GoalCheck["decider"],
    verifierKind: r.verifier_kind as GoalCheck["verifierKind"],
    verifierConfig: JSON.parse(String(r.verifier_config_json)),
    verifierApprovalDigest: (r.verifier_approval_digest as string | null) ?? null,
    expectedProof: (r.expected_proof as string | null) ?? null,
    met: Boolean(r.met),
    heldOpen: Boolean(r.held_open),
    proofKind: (r.proof_kind as GoalCheck["proofKind"]) ?? null,
    proofText: (r.proof_text as string | null) ?? null,
    proofBy: (r.proof_by as string | null) ?? null,
    proofAt: (r.proof_at as IsoDateTime | null) ?? null,
    lastVerifiedAt: (r.last_verified_at as IsoDateTime | null) ?? null,
    lastCommandResult: r.last_command_result_json
      ? JSON.parse(String(r.last_command_result_json))
      : null,
  };
}

export function mapLink(r: Record<string, unknown>): ThreadLink {
  return {
    id: r.id as ThreadLinkId,
    checkId: r.check_id as GoalCheckId,
    environmentId: r.environment_id as EnvironmentId,
    threadId: r.thread_id as ThreadId,
    role: r.role as ThreadLink["role"],
    status: r.status as ThreadLink["status"],
    createdBy: r.created_by as ThreadLink["createdBy"],
    createdAt: r.created_at as IsoDateTime,
  };
}

export function mapAction(r: Record<string, unknown>): Action {
  const effect: Action["effect"] = r.effect_json ? JSON.parse(String(r.effect_json)) : null;
  const steps: Action["steps"] = JSON.parse(String(r.steps_json));
  // Older providers or authored forms could set this internal flag and
  // permanently block their own submission on a non-existent report.
  const reportQuestion =
    r.source === "engine" && String(r.dedupe_key).startsWith("report-question:");
  // Earlier hosts retained the original approval choices when retiring an offer.
  const expiredAssistance =
    r.status === "expired" && effect?.kind === "launch_thread" && effect.supervisedAssistance;
  return normalizeProviderInputAction({
    id: r.id as ActionId,
    ...(typeof r.delivery_id === "string" ? { deliveryId: r.delivery_id } : {}),
    spaceId: (r.space_id as SpaceId | null) ?? null,
    checkId: (r.check_id as GoalCheckId | null) ?? null,
    environmentId: (r.environment_id as EnvironmentId | null) ?? null,
    threadId: (r.thread_id as ThreadId | null) ?? null,
    source: r.source as Action["source"],
    sourceRef: (r.source_ref as string | null) ?? null,
    dedupeKey: String(r.dedupe_key),
    kind: r.kind as Action["kind"],
    rank: Number(r.rank),
    ask: String(r.ask),
    summary: String(r.summary),
    options: expiredAssistance ? [] : JSON.parse(String(r.options_json)),
    steps: reportQuestion ? steps : steps.map(withoutWorkerContext),
    recommendation: r.recommendation_json ? JSON.parse(String(r.recommendation_json)) : null,
    evidence: JSON.parse(String(r.evidence_json)),
    ...(r.proposal_json ? { proposal: JSON.parse(String(r.proposal_json)) } : {}),
    effect,
    payloadDigest: (r.payload_digest as string | null) ?? null,
    status: r.status as Action["status"],
    snoozedUntil: (r.snoozed_until as IsoDateTime | null) ?? null,
    resolvedBy: (r.resolved_by as Action["resolvedBy"]) ?? null,
    resolution: r.resolution_json ? JSON.parse(String(r.resolution_json)) : null,
    undo: r.undo_json ? JSON.parse(String(r.undo_json)) : null,
    sideChatThreadId: (r.side_chat_thread_id as ThreadId | null) ?? null,
    askHistory: r.ask_history_json ? JSON.parse(String(r.ask_history_json)) : [],
    ...(r.created_revision !== undefined && r.created_revision !== null
      ? { createdRevision: Number(r.created_revision) }
      : {}),
    ...(r.review_revision ? { reviewRevision: Number(r.review_revision) } : {}),
    ...(r.conversation_locale === "fr" || r.conversation_locale === "en"
      ? { conversationLocale: r.conversation_locale }
      : {}),
    createdAt: r.created_at as IsoDateTime,
    resolvedAt: (r.resolved_at as IsoDateTime | null) ?? null,
  });
}

export function mapEffect(r: Record<string, unknown>): EffectRecord {
  return {
    id: r.id as EffectId,
    actionId: (r.action_id as ActionId | null) ?? null,
    wakeId: (r.wake_id as WakeId | null) ?? null,
    effectClass: r.effect_class as EffectRecord["effectClass"],
    kind: r.kind as EffectRecord["kind"],
    payload: JSON.parse(String(r.payload_json)),
    payloadDigest: String(r.payload_digest),
    gateVerdict: r.gate_verdict as EffectRecord["gateVerdict"],
    gateReason: String(r.gate_reason),
    status: r.status as EffectRecord["status"],
    t3CommandId: String(r.t3_command_id),
    attempts: Number(r.attempts),
    createdAt: r.created_at as IsoDateTime,
    finishedAt: (r.finished_at as IsoDateTime | null) ?? null,
  };
}

export function mapWake(r: Record<string, unknown>): WakeRecord {
  return {
    id: r.id as WakeId,
    spaceId: (r.space_id as SpaceId | null) ?? null,
    reason: String(r.reason),
    eventIds: JSON.parse(String(r.events_json)),
    status: r.status as WakeRecord["status"],
    orchestratorThreadId: (r.orchestrator_thread_id as ThreadId | null) ?? null,
    runId: (r.run_id as WakeRecord["runId"]) ?? null,
    toolCalls: Number(r.tool_calls),
    createdAt: r.created_at as IsoDateTime,
    settledAt: (r.settled_at as IsoDateTime | null) ?? null,
  };
}

export function mapEnvironment(r: Record<string, unknown>): FleetEnvironment {
  return {
    environmentId: r.environment_id as EnvironmentId,
    name: String(r.name),
    role: r.role as FleetEnvironment["role"],
    endpointUrl: String(r.endpoint_url),
    sessionSecretRef: String(r.session_secret_ref),
    scopes: JSON.parse(String(r.scopes_json)),
    status: r.status as FleetEnvironment["status"],
    t3Version: (r.t3_version as string | null) ?? null,
    capabilities: JSON.parse(String(r.capabilities_json)),
    versionWarning: (r.version_warning as string | null) ?? null,
    lastSeenAt: (r.last_seen_at as IsoDateTime | null) ?? null,
  };
}

export function mapDevice(r: Record<string, unknown>): Device {
  return {
    id: r.id as DeviceId,
    label: String(r.label),
    masterSessionId: String(r.master_session_id),
    enrolledAt: r.enrolled_at as IsoDateTime,
    lastSeenAt: (r.last_seen_at as IsoDateTime | null) ?? null,
    revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
  };
}

export function mapDeviceGrant(r: Record<string, unknown>): DeviceGrant {
  return {
    deviceId: r.device_id as DeviceId,
    environmentId: r.environment_id as EnvironmentId,
    workerSessionId: String(r.worker_session_id),
    scopes: JSON.parse(String(r.scopes_json)),
    issuedAt: r.issued_at as IsoDateTime,
    revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
  };
}

export function mapThreadAssignment(row: Record<string, unknown>): ThreadAssignment {
  return {
    environmentId: row.environment_id as EnvironmentId,
    threadId: row.thread_id as ThreadId,
    spaceId: row.space_id as SpaceId | null,
    revision: Number(row.revision),
    source: row.source as ThreadAssignment["source"],
  };
}

export function mapManagedThread(r: Record<string, unknown>): ManagedThread {
  return {
    environmentId: r.environment_id as EnvironmentId,
    threadId: r.thread_id as ThreadId,
    spaceId: (r.space_id as SpaceId | null) ?? null,
    launchedByEcho: Boolean(r.launched_by_echo),
    managed: Boolean(r.managed),
    purpose: r.purpose as ManagedThread["purpose"],
    ...(typeof r.assistance_action_id === "string"
      ? { assistanceActionId: r.assistance_action_id as ActionId }
      : {}),
    autoFollowUps: Number(r.auto_follow_ups),
    reviewRound: Number(r.review_round),
  };
}

export function mapBoard(r: Record<string, unknown>): Board {
  return {
    id: r.id as BoardId,
    spaceId: (r.space_id as SpaceId | null) ?? null,
    slug: r.slug as BoardSlug,
    title: String(r.title),
    position: Number(r.position),
  };
}

export function mapBoardWidget(r: Record<string, unknown>): BoardWidget {
  const config: BoardWidget["config"] = JSON.parse(String(r.config_json));
  const { layout } = storedLayout(r.layout_json);
  return {
    id: r.id as BoardWidgetId,
    boardId: r.board_id as BoardId,
    widgetId: r.widget_id as WidgetId,
    size: r.size as WidgetSize,
    position: Number(r.position),
    ...(layout && { layout }),
    hidden: Boolean(r.hidden),
    config,
    configDigest: widgetConfigDigest(config),
  };
}

export function mapWidget(r: Record<string, unknown>): WidgetRecord {
  return {
    id: r.id as WidgetId,
    kind: r.kind as WidgetRecord["kind"],
    slug: r.slug as AnyWidgetSlug,
    origin: r.origin as WidgetRecord["origin"],
    status: r.status as WidgetRecord["status"],
    appearance: r.appearance_json
      ? (JSON.parse(String(r.appearance_json)) as WidgetAppearance)
      : null,
    manifest: r.manifest_json ? (JSON.parse(String(r.manifest_json)) as WidgetManifest) : null,
    manifestDigest: String(r.manifest_digest),
    codeDigest: String(r.code_digest),
    gitCommitSha: (r.git_commit_sha as string | null) ?? null,
    builderThreadId: (r.builder_thread_id as ThreadId | null) ?? null,
    pendingBoardId: (r.pending_board_id as BoardId | null) ?? null,
    buildPrompt: (r.build_prompt as string | null) ?? null,
    updatedAt: r.updated_at as IsoDateTime,
  };
}

export function mapWidgetApproval(r: Record<string, unknown>): WidgetApproval {
  return {
    widgetId: r.widget_id as WidgetId,
    capabilitiesDigest: String(r.capabilities_digest),
    codeDigest: (r.code_digest as string | null) ?? null,
    approvedBySessionId: String(r.approved_by_session_id),
    approvedAt: r.approved_at as IsoDateTime,
    revokedAt: (r.revoked_at as IsoDateTime | null) ?? null,
  };
}

export function mapWidgetSnapshot(r: Record<string, unknown>): WidgetSnapshot {
  return {
    widgetId: r.widget_id as WidgetId,
    size: r.size as WidgetSize,
    configDigest: String(r.config_digest),
    tree: r.tree_json ? JSON.parse(String(r.tree_json)) : null,
    data: r.data_json ? JSON.parse(String(r.data_json)) : null,
    error: (r.error as string | null) ?? null,
    refreshedAt: r.refreshed_at as IsoDateTime,
    durationMs: Number(r.duration_ms),
  };
}

export function mapActivity(r: Record<string, unknown>): ActivityEntry {
  return {
    id: r.id as ActivityId,
    at: r.at as IsoDateTime,
    actor: String(r.actor),
    verb: String(r.verb),
    subjectType: String(r.subject_type),
    subjectId: String(r.subject_id),
    detail: JSON.parse(String(r.detail_json)),
  };
}
