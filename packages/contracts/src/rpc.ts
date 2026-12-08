import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import { Action, ActionResolution } from "./action.ts";
import { Board, BoardWidget, WidgetSize } from "./board.ts";
import { ActivityEntry, EffectRecord, WakeRecord } from "./effect.ts";
import {
  Device,
  DeviceGrant,
  EnrolmentCredential,
  FleetEnvironment,
  FleetEvent,
} from "./fleet.ts";
import {
  CheckDecider,
  Goal,
  GoalCheck,
  GoalCloseMode,
  ThreadLink,
  ThreadLinkRole,
  VerifierConfig,
} from "./goal.ts";
import {
  ActionId,
  BoardId,
  BoardSlug,
  BoardWidgetId,
  ClientMutationId,
  DeviceId,
  EchoCapability,
  EchoProjectId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  LearnedRuleId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  ThreadLinkId,
  TrimmedNonEmptyString,
  WidgetId,
  WidgetSlug,
} from "./ids.ts";
import { LearnedRule, ProjectPolicy, ProjectPolicyPatch } from "./policy.ts";
import { EchoProject, ManagedThread, ProjectMember } from "./project.ts";
import {
  WidgetApproval,
  WidgetCheckResult,
  WidgetHistoryEntry,
  WidgetRecord,
  WidgetSnapshot,
} from "./widget.ts";

export class EchoRpcError extends Schema.TaggedError<EchoRpcError>()("EchoRpcError", {
  code: Schema.Literals([
    "not_found",
    "invalid_input",
    "conflict",
    "forbidden",
    "insufficient_scope",
    "gate_refused",
    "unavailable",
    "internal",
  ]),
  reason: Schema.String,
  requiredScope: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    return this.reason;
  }
}

export const EchoHello = Schema.Struct({
  serverVersion: Schema.String,
  apiVersion: Schema.Int,
  capabilities: Schema.Array(EchoCapability),
  masterEnvironmentId: EnvironmentId,
  revision: NonNegativeInt,
});
export type EchoHello = typeof EchoHello.Type;

export const EchoSnapshot = Schema.Struct({
  revision: NonNegativeInt,
  projects: Schema.Array(EchoProject),
  members: Schema.Array(ProjectMember),
  policies: Schema.Array(ProjectPolicy),
  rules: Schema.Array(LearnedRule),
  goals: Schema.Array(Goal),
  checks: Schema.Array(GoalCheck),
  links: Schema.Array(ThreadLink),
  actions: Schema.Array(Action),
  effects: Schema.Array(EffectRecord),
  wakes: Schema.Array(WakeRecord),
  environments: Schema.Array(FleetEnvironment),
  devices: Schema.Array(Device),
  deviceGrants: Schema.Array(DeviceGrant),
  managedThreads: Schema.Array(ManagedThread),
  boards: Schema.Array(Board),
  boardWidgets: Schema.Array(BoardWidget),
  widgets: Schema.Array(WidgetRecord),
  widgetApprovals: Schema.Array(WidgetApproval),
  widgetSnapshots: Schema.Array(WidgetSnapshot),
  recentActivity: Schema.Array(ActivityEntry),
});
export type EchoSnapshot = typeof EchoSnapshot.Type;

export const EchoDeltaEntity = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("project"), value: EchoProject }),
  Schema.Struct({ kind: Schema.Literal("project_deleted"), id: EchoProjectId }),
  Schema.Struct({ kind: Schema.Literal("member"), value: ProjectMember }),
  Schema.Struct({
    kind: Schema.Literal("member_deleted"),
    echoProjectId: EchoProjectId,
    environmentId: EnvironmentId,
    t3ProjectId: ProjectId,
  }),
  Schema.Struct({ kind: Schema.Literal("policy"), value: ProjectPolicy }),
  Schema.Struct({ kind: Schema.Literal("rule"), value: LearnedRule }),
  Schema.Struct({ kind: Schema.Literal("rule_deleted"), id: LearnedRuleId }),
  Schema.Struct({ kind: Schema.Literal("goal"), value: Goal }),
  Schema.Struct({ kind: Schema.Literal("check"), value: GoalCheck }),
  Schema.Struct({ kind: Schema.Literal("link"), value: ThreadLink }),
  Schema.Struct({ kind: Schema.Literal("link_deleted"), id: ThreadLinkId }),
  Schema.Struct({ kind: Schema.Literal("action"), value: Action }),
  Schema.Struct({ kind: Schema.Literal("effect"), value: EffectRecord }),
  Schema.Struct({ kind: Schema.Literal("wake"), value: WakeRecord }),
  Schema.Struct({ kind: Schema.Literal("environment"), value: FleetEnvironment }),
  Schema.Struct({ kind: Schema.Literal("device"), value: Device }),
  Schema.Struct({ kind: Schema.Literal("device_grant"), value: DeviceGrant }),
  Schema.Struct({ kind: Schema.Literal("managed_thread"), value: ManagedThread }),
  Schema.Struct({ kind: Schema.Literal("board"), value: Board }),
  Schema.Struct({ kind: Schema.Literal("board_deleted"), id: BoardId }),
  Schema.Struct({ kind: Schema.Literal("board_widget"), value: BoardWidget }),
  Schema.Struct({ kind: Schema.Literal("board_widget_deleted"), id: BoardWidgetId }),
  Schema.Struct({ kind: Schema.Literal("widget"), value: WidgetRecord }),
  Schema.Struct({ kind: Schema.Literal("widget_approval"), value: WidgetApproval }),
  Schema.Struct({ kind: Schema.Literal("widget_snapshot"), value: WidgetSnapshot }),
  Schema.Struct({ kind: Schema.Literal("activity"), value: ActivityEntry }),
  Schema.Struct({ kind: Schema.Literal("fleet_event"), value: FleetEvent }),
]);
export type EchoDeltaEntity = typeof EchoDeltaEntity.Type;

export const EchoSyncEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    snapshot: EchoSnapshot,
  }),
  Schema.Struct({
    type: Schema.Literal("delta"),
    revision: NonNegativeInt,
    changes: Schema.Array(EchoDeltaEntity),
  }),
]);
export type EchoSyncEvent = typeof EchoSyncEvent.Type;

export const ECHO_RPC_METHODS = {
  hello: "echo.hello",
  syncSubscribe: "echo.sync.subscribe",
  syncSnapshot: "echo.sync.snapshot",
  actionsResolve: "echo.actions.resolve",
  actionsSnooze: "echo.actions.snooze",
  actionsWake: "echo.actions.wake",
  actionsDismiss: "echo.actions.dismiss",
  actionsReopen: "echo.actions.reopen",
  actionsAskFirst: "echo.actions.askFirst",
  goalsCreate: "echo.goals.create",
  goalsUpdate: "echo.goals.update",
  goalsAchieve: "echo.goals.achieve",
  goalsReopen: "echo.goals.reopen",
  checksCreate: "echo.checks.create",
  checksAcceptProposal: "echo.checks.acceptProposal",
  checksDismissProposal: "echo.checks.dismissProposal",
  checksMarkMet: "echo.checks.markMet",
  checksMarkUnmet: "echo.checks.markUnmet",
  checksClearHold: "echo.checks.clearHold",
  checksUpdate: "echo.checks.update",
  checksRemove: "echo.checks.remove",
  checksApproveCommand: "echo.checks.approveCommand",
  checksVerifyNow: "echo.checks.verifyNow",
  linksCreate: "echo.links.create",
  linksAcceptSuggestion: "echo.links.acceptSuggestion",
  linksDismissSuggestion: "echo.links.dismissSuggestion",
  linksRemove: "echo.links.remove",
  projectsCreate: "echo.projects.create",
  projectsUpdate: "echo.projects.update",
  projectsAddMember: "echo.projects.addMember",
  projectsRemoveMember: "echo.projects.removeMember",
  projectsSetThreadManaged: "echo.projects.setThreadManaged",
  policyUpdate: "echo.policy.update",
  rulesToggle: "echo.rules.toggle",
  rulesDelete: "echo.rules.delete",
  boardsCreate: "echo.boards.create",
  boardsRename: "echo.boards.rename",
  boardsDelete: "echo.boards.delete",
  boardsPlaceWidget: "echo.boards.placeWidget",
  boardsUpdateWidget: "echo.boards.updateWidget",
  boardsRemoveWidget: "echo.boards.removeWidget",
  widgetsListHistory: "echo.widgets.listHistory",
  widgetsReadFiles: "echo.widgets.readFiles",
  widgetsSaveFiles: "echo.widgets.saveFiles",
  widgetsCheck: "echo.widgets.check",
  widgetsRefresh: "echo.widgets.refresh",
  widgetsRestore: "echo.widgets.restore",
  widgetsApproveCapabilities: "echo.widgets.approveCapabilities",
  widgetsApproveExec: "echo.widgets.approveExec",
  widgetsExport: "echo.widgets.export",
  widgetsPreviewImport: "echo.widgets.previewImport",
  widgetsCommitImport: "echo.widgets.commitImport",
  fleetAddWorker: "echo.fleet.addWorker",
  fleetRemoveWorker: "echo.fleet.removeWorker",
  fleetEnrolDevice: "echo.fleet.enrolDevice",
  fleetRevokeDevice: "echo.fleet.revokeDevice",
} as const;

export type EchoRpcMethod = (typeof ECHO_RPC_METHODS)[keyof typeof ECHO_RPC_METHODS];

export const ECHO_RPC_REQUIRED_SCOPES: Record<EchoRpcMethod, AuthEnvironmentScope> = {
  [ECHO_RPC_METHODS.hello]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.syncSubscribe]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.syncSnapshot]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsResolve]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsSnooze]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsWake]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsDismiss]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsReopen]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsAskFirst]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsAchieve]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsReopen]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksAcceptProposal]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksDismissProposal]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksMarkMet]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksMarkUnmet]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksClearHold]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksRemove]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksApproveCommand]: AuthTerminalOperateScope,
  [ECHO_RPC_METHODS.checksVerifyNow]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksAcceptSuggestion]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksDismissSuggestion]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksRemove]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.projectsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.projectsUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.projectsAddMember]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.projectsRemoveMember]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.projectsSetThreadManaged]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.policyUpdate]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.rulesToggle]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.rulesDelete]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.boardsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsRename]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsDelete]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsPlaceWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsUpdateWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsRemoveWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsListHistory]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsReadFiles]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsSaveFiles]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsCheck]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsRefresh]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsRestore]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsApproveCapabilities]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.widgetsApproveExec]: AuthTerminalOperateScope,
  [ECHO_RPC_METHODS.widgetsExport]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsPreviewImport]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsCommitImport]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.fleetAddWorker]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetRemoveWorker]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetEnrolDevice]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetRevokeDevice]: AuthAccessWriteScope,
};

export const EchoRpcs = RpcGroup.make(
  Rpc.make(ECHO_RPC_METHODS.hello, {
    payload: Schema.Struct({}),
    success: EchoHello,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.syncSnapshot, {
    payload: Schema.Struct({}),
    success: EchoSnapshot,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.syncSubscribe, {
    payload: Schema.Struct({ since: Schema.optionalKey(NonNegativeInt) }),
    success: EchoSyncEvent,
    error: EchoRpcError,
    stream: true,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsResolve, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
      resolution: ActionResolution,
      saveRuleText: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsSnooze, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
      snoozedUntil: IsoDateTime,
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsWake, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsDismiss, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsReopen, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
      sendUndoToThread: Schema.optionalKey(Schema.Boolean),
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsAskFirst, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
      question: TrimmedNonEmptyString,
    }),
    success: Schema.Struct({
      answer: Schema.String,
      sideChatThreadId: Schema.NullOr(ThreadId),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: EchoProjectId,
      title: TrimmedNonEmptyString,
      dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
      closeMode: Schema.optionalKey(GoalCloseMode),
      loopEnabled: Schema.optionalKey(Schema.Boolean),
      loopSchedule: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
    success: Goal,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
      title: Schema.optionalKey(TrimmedNonEmptyString),
      dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
      closeMode: Schema.optionalKey(GoalCloseMode),
      loopEnabled: Schema.optionalKey(Schema.Boolean),
      loopSchedule: Schema.optionalKey(Schema.NullOr(Schema.String)),
      status: Schema.optionalKey(Schema.Literals(["active", "paused"])),
    }),
    success: Goal,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsAchieve, {
    payload: Schema.Struct({ mutationId: ClientMutationId, goalId: GoalId }),
    success: Goal,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsReopen, {
    payload: Schema.Struct({ mutationId: ClientMutationId, goalId: GoalId }),
    success: Goal,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
      text: TrimmedNonEmptyString,
      decider: CheckDecider,
      verifierConfig: VerifierConfig,
      expectedProof: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksAcceptProposal, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksDismissProposal, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksMarkMet, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      proofText: Schema.optionalKey(Schema.String),
    }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksMarkUnmet, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksClearHold, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      text: Schema.optionalKey(TrimmedNonEmptyString),
      decider: Schema.optionalKey(CheckDecider),
      verifierConfig: Schema.optionalKey(VerifierConfig),
      expectedProof: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksRemove, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksApproveCommand, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksVerifyNow, {
    payload: Schema.Struct({ mutationId: ClientMutationId, checkId: GoalCheckId }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      role: ThreadLinkRole,
    }),
    success: ThreadLink,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksAcceptSuggestion, {
    payload: Schema.Struct({ mutationId: ClientMutationId, linkId: ThreadLinkId }),
    success: ThreadLink,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksDismissSuggestion, {
    payload: Schema.Struct({ mutationId: ClientMutationId, linkId: ThreadLinkId }),
    success: ThreadLink,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksRemove, {
    payload: Schema.Struct({ mutationId: ClientMutationId, linkId: ThreadLinkId }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.projectsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      name: TrimmedNonEmptyString,
      color: Schema.String,
    }),
    success: EchoProject,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.projectsUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: EchoProjectId,
      name: Schema.optionalKey(TrimmedNonEmptyString),
      color: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(Schema.Literals(["active", "archived"])),
    }),
    success: EchoProject,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.projectsAddMember, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: EchoProjectId,
      environmentId: EnvironmentId,
      t3ProjectId: ProjectId,
    }),
    success: ProjectMember,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.projectsRemoveMember, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: EchoProjectId,
      environmentId: EnvironmentId,
      t3ProjectId: ProjectId,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.projectsSetThreadManaged, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      echoProjectId: Schema.NullOr(EchoProjectId),
      managed: Schema.Boolean,
    }),
    success: ManagedThread,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.policyUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: EchoProjectId,
      patch: ProjectPolicyPatch,
    }),
    success: ProjectPolicy,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.rulesToggle, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      ruleId: LearnedRuleId,
      enabled: Schema.Boolean,
    }),
    success: LearnedRule,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.rulesDelete, {
    payload: Schema.Struct({ mutationId: ClientMutationId, ruleId: LearnedRuleId }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      echoProjectId: Schema.NullOr(EchoProjectId),
      slug: BoardSlug,
      title: TrimmedNonEmptyString,
    }),
    success: Board,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsRename, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      boardId: BoardId,
      title: TrimmedNonEmptyString,
    }),
    success: Board,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsDelete, {
    payload: Schema.Struct({ mutationId: ClientMutationId, boardId: BoardId }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsPlaceWidget, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      boardId: BoardId,
      widgetId: WidgetId,
      size: WidgetSize,
      position: Schema.optionalKey(NonNegativeInt),
    }),
    success: BoardWidget,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsUpdateWidget, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      boardWidgetId: BoardWidgetId,
      size: Schema.optionalKey(WidgetSize),
      position: Schema.optionalKey(NonNegativeInt),
      hidden: Schema.optionalKey(Schema.Boolean),
      config: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
    success: BoardWidget,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsRemoveWidget, {
    payload: Schema.Struct({ mutationId: ClientMutationId, boardWidgetId: BoardWidgetId }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsListHistory, {
    payload: Schema.Struct({ slug: WidgetSlug }),
    success: Schema.Array(WidgetHistoryEntry),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsReadFiles, {
    payload: Schema.Struct({ slug: WidgetSlug }),
    success: Schema.Record(Schema.String, Schema.String),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsSaveFiles, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
      files: Schema.Record(Schema.String, Schema.String),
      commitMessage: TrimmedNonEmptyString,
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsCheck, {
    payload: Schema.Struct({ slug: WidgetSlug }),
    success: WidgetCheckResult,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsRefresh, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      widgetId: WidgetId,
      size: WidgetSize,
      config: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
    success: WidgetSnapshot,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsRestore, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
      commitSha: TrimmedNonEmptyString,
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsApproveCapabilities, {
    payload: Schema.Struct({ mutationId: ClientMutationId, widgetId: WidgetId }),
    success: WidgetApproval,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsApproveExec, {
    payload: Schema.Struct({ mutationId: ClientMutationId, widgetId: WidgetId }),
    success: WidgetApproval,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsExport, {
    payload: Schema.Struct({ slug: WidgetSlug }),
    success: Schema.Struct({
      fileName: Schema.String,
      zipBase64: Schema.String,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsPreviewImport, {
    payload: Schema.Struct({
      zipBase64: Schema.optionalKey(Schema.String),
      gitUrl: Schema.optionalKey(Schema.String),
    }),
    success: Schema.Struct({
      slug: WidgetSlug,
      manifestJson: Schema.String,
      fileNames: Schema.Array(Schema.String),
      warnings: Schema.Array(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsCommitImport, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      zipBase64: Schema.optionalKey(Schema.String),
      gitUrl: Schema.optionalKey(Schema.String),
      slugOverride: Schema.optionalKey(WidgetSlug),
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetAddWorker, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      pairingUrl: TrimmedNonEmptyString,
      name: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: FleetEnvironment,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetRemoveWorker, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      environmentId: EnvironmentId,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetEnrolDevice, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      label: TrimmedNonEmptyString,
    }),
    success: Schema.Struct({
      device: Device,
      credentials: Schema.Array(EnrolmentCredential),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetRevokeDevice, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      deviceId: DeviceId,
    }),
    success: Schema.Struct({ revoked: Schema.Boolean }),
    error: EchoRpcError,
  }),
);
