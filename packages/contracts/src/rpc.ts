import { LaunchCheck } from "./launchCheck.ts";
import { RecentInspectionFailure } from "./inspectionDiagnostic.ts";
import { IssueReview, IssueReviewSelection } from "./issueReview.ts";
import {
  AuthAccessWriteScope,
  ProjectIconOverride,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import {
  Action,
  ActionResolution,
  RecoveryPage,
  ReportDecisionContext,
  ReportItemSelection,
  ReportRestartSelections,
  WorkerApprovalSource,
  WorkerQuestionContext,
} from "./action.ts";
import {
  Board,
  BoardLayoutCommit,
  BoardLayoutUpdate,
  BoardTemplate,
  BoardWidget,
  WidgetSize,
} from "./board.ts";
import { FileAccessPolicy, ProjectAccess } from "./fileAccess.ts";
import { ActivityEntry, EffectRecord, WakeRecord } from "./effect.ts";
import {
  Device,
  DeviceGrant,
  EnrolmentCredential,
  FleetEnvironment,
  FleetEvent,
  MachineOptionalScopes,
} from "./fleet.ts";
import {
  CheckDecider,
  CheckVerification,
  VerificationTarget,
  GoalReview,
  GoalRunResult,
  Goal,
  CommandVerifierConfig,
  GoalCheck,
  GoalCloseMode,
  LinkRemovalReview,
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
  SpaceId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  LearnedRuleId,
  NonNegativeInt,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
  ThreadLinkId,
  TrimmedNonEmptyString,
  WidgetId,
  WidgetSlug,
} from "./ids.ts";
import {
  DismissExtraction,
  DismissExtractions,
  OrchestratorWork,
  PendingReportCursor,
} from "./orchestratorWork.ts";
import { OrchestratorHistoryPage } from "./orchestratorHistory.ts";
import {
  LearnedRule,
  OrchestratorProfile,
  RootBudgets,
  RootModelSettings,
  RootModelOverride,
  SpacePolicy,
  SpacePolicyPatch,
} from "./policy.ts";
import { Space, ManagedThread, SpaceProject, ThreadAssignment } from "./space.ts";
import {
  WIDGET_LIMITS,
  WidgetAppearance,
  WidgetApproval,
  WidgetCheckResult,
  WidgetHistoryEntry,
  WidgetRecord,
  WidgetSnapshot,
} from "./widget.ts";

export class EchoRpcError extends Schema.TaggedError<
  EchoRpcError,
  { readonly brand: unique symbol }
>()("EchoRpcError", {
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
  /** Host clock at handshake, for displaying time-limited offers on remote devices. */
  serverTimeMs: Schema.optionalKey(NonNegativeInt),
  feedEpoch: Schema.optionalKey(Schema.String),
  apiVersion: Schema.Int,
  capabilities: Schema.Array(EchoCapability),
  masterEnvironmentId: EnvironmentId,
  workspaceName: Schema.optionalKey(Schema.String),
  workspaceIcon: Schema.optionalKey(Schema.String),
  permissions: Schema.optionalKey(Schema.Array(Schema.String)),
  canAddMachine: Schema.optionalKey(Schema.Boolean),
  machineGrantOptions: Schema.optionalKey(MachineOptionalScopes),
  supportsProjectFileAccess: Schema.optionalKey(Schema.Boolean),
  revision: NonNegativeInt,
});
export type EchoHello = typeof EchoHello.Type;

const WorkspaceDisplay = Schema.Struct({
  name: TrimmedNonEmptyString,
  icon: Schema.NullOr(TrimmedNonEmptyString),
});

export const EchoSnapshot = Schema.Struct({
  automationPause: Schema.optionalKey(Schema.NullOr(Schema.String)),
  workspace: Schema.optionalKey(WorkspaceDisplay),
  revision: NonNegativeInt,
  rootOrchestratorThreadId: Schema.NullOr(ThreadId),
  rootModels: Schema.optionalKey(RootModelSettings),
  rootBudgets: Schema.optionalKey(RootBudgets),
  spaces: Schema.Array(Space),
  members: Schema.Array(SpaceProject),
  policies: Schema.Array(SpacePolicy),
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
  threadAssignments: Schema.Array(ThreadAssignment),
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
  Schema.Struct({ kind: Schema.Literal("automation_pause"), value: Schema.NullOr(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal("space"), value: Space }),
  Schema.Struct({ kind: Schema.Literal("space_deleted"), id: SpaceId }),
  Schema.Struct({ kind: Schema.Literal("member"), value: SpaceProject }),
  Schema.Struct({
    kind: Schema.Literal("member_deleted"),
    spaceId: SpaceId,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  }),
  Schema.Struct({ kind: Schema.Literal("policy"), value: SpacePolicy }),
  Schema.Struct({ kind: Schema.Literal("rule"), value: LearnedRule }),
  Schema.Struct({ kind: Schema.Literal("rule_deleted"), id: LearnedRuleId }),
  Schema.Struct({ kind: Schema.Literal("goal"), value: Goal }),
  Schema.Struct({ kind: Schema.Literal("goal_deleted"), id: GoalId }),
  Schema.Struct({ kind: Schema.Literal("check"), value: GoalCheck }),
  Schema.Struct({ kind: Schema.Literal("link"), value: ThreadLink }),
  Schema.Struct({ kind: Schema.Literal("link_deleted"), id: ThreadLinkId }),
  Schema.Struct({ kind: Schema.Literal("action"), value: Action }),
  Schema.Struct({ kind: Schema.Literal("effect"), value: EffectRecord }),
  Schema.Struct({ kind: Schema.Literal("wake"), value: WakeRecord }),
  Schema.Struct({ kind: Schema.Literal("environment"), value: FleetEnvironment }),
  Schema.Struct({ kind: Schema.Literal("workspace"), value: WorkspaceDisplay }),
  Schema.Struct({ kind: Schema.Literal("device"), value: Device }),
  Schema.Struct({ kind: Schema.Literal("device_grant"), value: DeviceGrant }),
  Schema.Struct({
    kind: Schema.Literal("thread_assignments"),
    values: Schema.Array(ThreadAssignment),
  }),
  Schema.Struct({
    kind: Schema.Literal("thread_assignments_deleted"),
    environmentId: EnvironmentId,
    threadIds: Schema.Array(ThreadId),
  }),
  Schema.Struct({ kind: Schema.Literal("managed_thread"), value: ManagedThread }),
  Schema.Struct({
    kind: Schema.Literal("managed_thread_deleted"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({ kind: Schema.Literal("board"), value: Board }),
  Schema.Struct({ kind: Schema.Literal("board_deleted"), id: BoardId }),
  Schema.Struct({ kind: Schema.Literal("board_widget"), value: BoardWidget }),
  Schema.Struct({ kind: Schema.Literal("board_widget_deleted"), id: BoardWidgetId }),
  Schema.Struct({ kind: Schema.Literal("widget"), value: WidgetRecord }),
  Schema.Struct({ kind: Schema.Literal("widget_deleted"), id: WidgetId }),
  Schema.Struct({ kind: Schema.Literal("widget_approval"), value: WidgetApproval }),
  Schema.Struct({ kind: Schema.Literal("widget_snapshot"), value: WidgetSnapshot }),
  Schema.Struct({ kind: Schema.Literal("activity"), value: ActivityEntry }),
  Schema.Struct({ kind: Schema.Literal("fleet_event"), value: FleetEvent }),
  Schema.Struct({
    kind: Schema.Literal("root_orchestrator_thread"),
    threadId: Schema.NullOr(ThreadId),
  }),
  Schema.Struct({ kind: Schema.Literal("root_models"), value: RootModelSettings }),
  Schema.Struct({
    kind: Schema.Literal("root_budgets"),
    value: RootBudgets,
  }),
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
  actionsIssueAttempts: "echo.actions.issueAttempts",
  actionsIssueReview: "echo.actions.issueReview",
  actionsIssueSubmit: "echo.actions.issueSubmit",
  actionsLaunchCheck: "echo.actions.launchCheck",
  recentInspectionFailure: "echo.diagnostics.recentInspectionFailure",
  actionsRecheckLaunch: "echo.actions.recheckLaunch",
  actionsRecovery: "echo.actions.recovery",
  actionsResolve: "echo.actions.resolve",
  actionsSnooze: "echo.actions.snooze",
  actionsUnsnooze: "echo.actions.wake",
  actionsDismiss: "echo.actions.dismiss",
  actionsReopen: "echo.actions.reopen",
  actionsWorkerContext: "echo.actions.workerContext",
  actionsApprovalSource: "echo.actions.approvalSource",
  actionsAskFirst: "echo.actions.askFirst",
  actionsAttachSideChat: "echo.actions.attachSideChat",
  goalsCreate: "echo.goals.create",
  goalsUpdate: "echo.goals.update",
  goalsAchieve: "echo.goals.achieve",
  goalsReopen: "echo.goals.reopen",
  goalsDelete: "echo.goals.delete",
  goalsRunLoopNow: "echo.goals.runLoopNow",
  checksCreate: "echo.checks.create",
  checksAcceptProposal: "echo.checks.acceptProposal",
  checksDismissProposal: "echo.checks.dismissProposal",
  checksMarkMet: "echo.checks.markMet",
  checksMarkUnmet: "echo.checks.markUnmet",
  checksClearHold: "echo.checks.clearHold",
  checksUpdate: "echo.checks.update",
  checksRemove: "echo.checks.remove",
  checksRestore: "echo.checks.restore",
  checksApproveCommand: "echo.checks.approveCommand",
  checksVerifyNow: "echo.checks.verifyNow",
  linksCreate: "echo.links.create",
  linksAcceptSuggestion: "echo.links.acceptSuggestion",
  linksDismissSuggestion: "echo.links.dismissSuggestion",
  linksRemove: "echo.links.remove",
  spacesCreate: "echo.spaces.create",
  spacesUpdate: "echo.spaces.update",
  spacesSetImage: "echo.spaces.setImage",
  spacesGetImage: "echo.spaces.getImage",
  boardsReorder: "echo.boards.reorder",
  spacesDelete: "echo.spaces.delete",
  spacesInspectAccess: "echo.spaces.inspectAccess",
  spacesSetFileAccess: "echo.spaces.setFileAccess",
  spacesLinkProject: "echo.spaces.addMember",
  spacesUnlinkProject: "echo.spaces.removeMember",
  spacesAssignThread: "echo.spaces.assignThread",
  spacesSetThreadManaged: "echo.spaces.setThreadManaged",
  policyUpdate: "echo.policy.update",
  rulesCreate: "echo.rules.create",
  rulesToggle: "echo.rules.toggle",
  rulesDelete: "echo.rules.delete",
  orchestratorEnsureThread: "echo.orchestrator.ensureThread",
  orchestratorWork: "echo.orchestrator.work",
  orchestratorControlWorker: "echo.orchestrator.worker.control",
  orchestratorControlReportItems: "echo.orchestrator.reportItems.control",
  orchestratorRestartReportItems: "echo.orchestrator.reportItems.restart",
  orchestratorDismissExtraction: "echo.orchestrator.reportItems.dismissExtraction",
  orchestratorDismissExtractions: "echo.orchestrator.reportItems.dismissExtractions",
  orchestratorControlAutomation: "echo.orchestrator.automation.control",
  orchestratorSetWorkerRuntimeMode: "echo.orchestrator.worker.setRuntimeMode",
  orchestratorHistory: "echo.orchestrator.history",
  orchestratorSend: "echo.orchestrator.send",
  orchestratorSetProfile: "echo.orchestrator.setProfile",
  orchestratorSetRootModel: "echo.orchestrator.setRootModel",
  orchestratorSetRootBudgets: "echo.orchestrator.setRootBudgets",
  boardsInitialize: "echo.boards.initialize",
  boardsCreate: "echo.boards.create",
  boardsRename: "echo.boards.rename",
  boardsDelete: "echo.boards.delete",
  boardsPlaceWidget: "echo.boards.placeWidget",
  boardsUpdateWidget: "echo.boards.updateWidget",
  boardsSetLayout: "echo.boards.setLayout",
  boardsRemoveWidget: "echo.boards.removeWidget",
  widgetsListHistory: "echo.widgets.listHistory",
  widgetsReadFiles: "echo.widgets.readFiles",
  widgetsStartBuild: "echo.widgets.startBuild",
  widgetsSetAppearance: "echo.widgets.setAppearance",
  widgetsEnsureBuilderThread: "echo.widgets.ensureBuilderThread",
  widgetsCreate: "echo.widgets.create",
  widgetsSaveFiles: "echo.widgets.saveFiles",
  widgetsCheck: "echo.widgets.check",
  widgetsRefresh: "echo.widgets.refresh",
  widgetsRestore: "echo.widgets.restore",
  widgetsApproveCapabilities: "echo.widgets.approveCapabilities",
  widgetsApproveExec: "echo.widgets.approveExec",
  widgetsExport: "echo.widgets.export",
  widgetsPreviewImport: "echo.widgets.previewImport",
  widgetsCommitImport: "echo.widgets.commitImport",
  widgetsDelete: "echo.widgets.delete",
  workspaceUpdate: "echo.workspace.update",
  fleetAddMachine: "echo.fleet.addWorker",
  fleetRemoveMachine: "echo.fleet.removeWorker",
  fleetEnrolDevice: "echo.fleet.enrolDevice",
  fleetRevokeDevice: "echo.fleet.revokeDevice",
} as const;

export type EchoRpcMethod = (typeof ECHO_RPC_METHODS)[keyof typeof ECHO_RPC_METHODS];

export const ECHO_RPC_REQUIRED_SCOPES: Record<EchoRpcMethod, AuthEnvironmentScope> = {
  [ECHO_RPC_METHODS.hello]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.syncSubscribe]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.syncSnapshot]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsIssueAttempts]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsIssueReview]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsIssueSubmit]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsLaunchCheck]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.recentInspectionFailure]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsRecheckLaunch]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsRecovery]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsResolve]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsSnooze]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsUnsnooze]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsDismiss]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsReopen]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsWorkerContext]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsApprovalSource]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.actionsAskFirst]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.actionsAttachSideChat]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsAchieve]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsReopen]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsDelete]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.goalsRunLoopNow]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksAcceptProposal]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksDismissProposal]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksMarkMet]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksMarkUnmet]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksClearHold]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksRemove]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksRestore]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.checksApproveCommand]: AuthTerminalOperateScope,
  [ECHO_RPC_METHODS.checksVerifyNow]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksAcceptSuggestion]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksDismissSuggestion]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.linksRemove]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesUpdate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesSetImage]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesGetImage]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.boardsReorder]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesDelete]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesInspectAccess]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.spacesSetFileAccess]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.spacesLinkProject]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesUnlinkProject]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesAssignThread]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.spacesSetThreadManaged]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.policyUpdate]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.rulesCreate]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.rulesToggle]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.rulesDelete]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.orchestratorEnsureThread]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorWork]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.orchestratorControlWorker]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorControlReportItems]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorRestartReportItems]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorDismissExtraction]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorDismissExtractions]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorControlAutomation]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorSetWorkerRuntimeMode]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.orchestratorHistory]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.orchestratorSend]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.orchestratorSetProfile]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.orchestratorSetRootModel]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.orchestratorSetRootBudgets]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.boardsInitialize]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsRename]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsDelete]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsPlaceWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsUpdateWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsSetLayout]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.boardsRemoveWidget]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsListHistory]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsReadFiles]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsStartBuild]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsSetAppearance]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsEnsureBuilderThread]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsCreate]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsSaveFiles]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsCheck]: AuthOrchestrationReadScope,
  [ECHO_RPC_METHODS.widgetsRefresh]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsRestore]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsApproveCapabilities]: AuthSettingsWriteScope,
  [ECHO_RPC_METHODS.widgetsApproveExec]: AuthTerminalOperateScope,
  [ECHO_RPC_METHODS.widgetsExport]: AuthOrchestrationReadScope,
  // Previewing a remote source performs an outbound fetch on the workspace host.
  [ECHO_RPC_METHODS.widgetsPreviewImport]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsCommitImport]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.widgetsDelete]: AuthOrchestrationOperateScope,
  [ECHO_RPC_METHODS.workspaceUpdate]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetAddMachine]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetRemoveMachine]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetEnrolDevice]: AuthAccessWriteScope,
  [ECHO_RPC_METHODS.fleetRevokeDevice]: AuthAccessWriteScope,
};

const WidgetApprovalRequest = Schema.Struct({
  mutationId: ClientMutationId,
  widgetId: WidgetId,
  codeDigest: TrimmedNonEmptyString,
  manifestDigest: TrimmedNonEmptyString,
});

/**
 * Largest `.echo-widget.json` or `.echo-widget.zip` an import request may carry, in bytes of the
 * file. The files inside stay limited by `WIDGET_LIMITS.maxImportBytes`: a bundle is larger than
 * them because JSON escapes its content and an archive adds headers.
 */
export const WIDGET_IMPORT_BUNDLE_MAX_BYTES = WIDGET_LIMITS.maxImportBytes * 4;

/** Where an import reads the widget from. A request names exactly one. */
const WidgetImportSource = {
  zipBase64: Schema.optionalKey(Schema.String),
  jsonBundle: Schema.optionalKey(Schema.String),
  gitUrl: Schema.optionalKey(Schema.String),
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
  Rpc.make(ECHO_RPC_METHODS.actionsIssueAttempts, {
    payload: Schema.Struct({ actionId: ActionId }),
    success: Schema.Array(Schema.Struct({ index: Schema.Int, url: Schema.NullOr(Schema.String) })),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsIssueReview, {
    payload: Schema.Struct({ actionId: ActionId, related: Schema.Boolean }),
    success: IssueReview,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsIssueSubmit, {
    payload: Schema.Struct({
      actionId: ActionId,
      related: Schema.Boolean,
      locale: Schema.Literals(["en", "fr"]),
      selection: Schema.Array(IssueReviewSelection),
      mutationId: ClientMutationId,
    }),
    success: IssueReview,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsLaunchCheck, {
    payload: Schema.Struct({ actionId: ActionId }),
    success: LaunchCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.recentInspectionFailure, {
    payload: Schema.Struct({}),
    success: Schema.NullOr(RecentInspectionFailure),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsRecheckLaunch, {
    payload: Schema.Struct({ actionId: ActionId, mutationId: ClientMutationId }),
    success: Schema.Struct({ ready: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsRecovery, {
    payload: Schema.Struct({ actionId: ActionId, offset: Schema.optionalKey(NonNegativeInt) }),
    success: RecoveryPage,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsResolve, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
      resolution: ActionResolution,
      recoveryVersion: Schema.optionalKey(TrimmedNonEmptyString),
      /** Separate from the option's authored intent. Stops also require a version and selection. */
      reportCommand: Schema.optionalKey(Schema.Literals(["answer", "stop"])),
      /** Compare the follow-ups shown in the picker without persisting the read token. */
      reportVersion: Schema.optionalKey(TrimmedNonEmptyString),
      expectedDecision: Schema.optionalKey(ReportDecisionContext),
      expectedReviewRevision: Schema.optionalKey(NonNegativeInt),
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
  Rpc.make(ECHO_RPC_METHODS.actionsUnsnooze, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      actionId: ActionId,
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsDismiss, {
    payload: Schema.Struct({
      expectedLaunchKey: Schema.optionalKey(TrimmedNonEmptyString),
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
      expectedUndo: Schema.optionalKey(
        Schema.Struct({
          environmentId: EnvironmentId,
          threadId: ThreadId,
          resolvedAt: Schema.NullOr(IsoDateTime),
          instruction: Schema.String,
        }),
      ),
    }),
    success: Action,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsWorkerContext, {
    payload: Schema.Struct({ actionId: ActionId }),
    success: Schema.Array(WorkerQuestionContext),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsApprovalSource, {
    payload: Schema.Struct({ actionId: ActionId }),
    success: Schema.NullOr(WorkerApprovalSource),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsAskFirst, {
    payload: Schema.Struct({
      expectedReviewRevision: Schema.optionalKey(NonNegativeInt),
      mutationId: ClientMutationId,
      actionId: ActionId,
      question: TrimmedNonEmptyString,
    }),
    success: Schema.Struct({
      answer: Schema.String,
      sideChatThreadId: Schema.NullOr(ThreadId),
      exchangeId: Schema.optionalKey(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.actionsAttachSideChat, {
    payload: Schema.Struct({
      expectedReviewRevision: Schema.optionalKey(NonNegativeInt),
      mutationId: ClientMutationId,
      actionId: ActionId,
      sideChatThreadId: Schema.optionalKey(ThreadId),
    }),
    success: Schema.Struct({
      ...Action.fields,
      sideChatThreadId: ThreadId,
      parentThreadId: ThreadId,
      sideChatEnvironmentId: EnvironmentId,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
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
      expectedReview: Schema.optionalKey(GoalReview),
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
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
      expectedReview: Schema.optionalKey(GoalReview),
    }),
    success: Goal,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsReopen, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
      expectedReview: Schema.optionalKey(GoalReview),
    }),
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
      expectedTarget: Schema.optionalKey(VerificationTarget),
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
    success: Schema.Struct({ ...GoalCheck.fields, restoreVersion: TrimmedNonEmptyString }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksRestore, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      restoreVersion: TrimmedNonEmptyString,
    }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksApproveCommand, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      verifierConfig: CommandVerifierConfig,
    }),
    success: GoalCheck,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.checksVerifyNow, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      checkId: GoalCheckId,
      expectedTarget: Schema.optionalKey(VerificationTarget),
    }),
    success: Schema.Struct({
      ...GoalCheck.fields,
      verification: Schema.optionalKey(CheckVerification),
    }),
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
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      linkId: ThreadLinkId,
      role: ThreadLinkRole,
    }),
    success: ThreadLink,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksDismissSuggestion, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      linkId: ThreadLinkId,
      role: ThreadLinkRole,
    }),
    success: ThreadLink,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.linksRemove, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      linkId: ThreadLinkId,
      review: LinkRemovalReview,
    }),
    success: Schema.Struct({
      removed: Schema.Boolean,
      clearedProof: Schema.Boolean,
      reopenedGoal: Schema.Boolean,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      name: TrimmedNonEmptyString,
      color: Schema.String,
      description: Schema.optionalKey(Schema.String),
    }),
    success: Space,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      name: Schema.optionalKey(TrimmedNonEmptyString),
      color: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      pinned: Schema.optionalKey(Schema.Boolean),
      position: Schema.optionalKey(NonNegativeInt),
      swapWith: Schema.optionalKey(SpaceId),
      icon: Schema.optionalKey(Schema.NullOr(ProjectIconOverride)),
      status: Schema.optionalKey(Schema.Literals(["active", "archived"])),
    }),
    success: Space,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesSetImage, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      pngBase64: Schema.String.check(Schema.isMaxLength(436908)),
    }),
    success: Space,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesGetImage, {
    payload: Schema.Struct({
      spaceId: SpaceId,
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    }),
    success: Schema.NullOr(Schema.Struct({ pngBase64: Schema.String })),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsReorder, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: Schema.NullOr(SpaceId),
      boardIds: Schema.Array(BoardId),
    }),
    success: Schema.Array(Board),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesInspectAccess, {
    payload: Schema.Struct({
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      projectId: ProjectId,
      relativePath: Schema.optional(Schema.String),
    }),
    success: ProjectAccess,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesSetFileAccess, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      projectId: ProjectId,
      expectedRevision: Schema.NullOr(Schema.String),
      workspaceRoot: Schema.NullOr(Schema.String),
      projectCreatedAt: Schema.NullOr(Schema.String),
      policy: FileAccessPolicy,
    }),
    success: Schema.Struct({ saved: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesLinkProject, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      projectId: ProjectId,
    }),
    success: SpaceProject,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesUnlinkProject, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      projectId: ProjectId,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesAssignThread, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      projectId: Schema.NullOr(ProjectId),
      spaceId: Schema.NullOr(SpaceId),
      mode: Schema.Literals(["bind", "move"]),
      expectedRevision: Schema.optionalKey(NonNegativeInt),
    }),
    success: ThreadAssignment,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesSetThreadManaged, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      spaceId: Schema.NullOr(SpaceId),
      managed: Schema.Boolean,
    }),
    success: ManagedThread,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.policyUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      patch: SpacePolicyPatch,
    }),
    success: SpacePolicy,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.rulesCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      text: TrimmedNonEmptyString,
    }),
    success: LearnedRule,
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
  Rpc.make(ECHO_RPC_METHODS.orchestratorEnsureThread, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: Schema.NullOr(SpaceId),
    }),
    success: Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorControlAutomation, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      operation: Schema.Literals(["pause", "stop", "resume"]),
      pauseId: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({
      paused: Schema.Boolean,
      pauseId: Schema.NullOr(Schema.String),
      interrupted: NonNegativeInt,
      failures: Schema.Array(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorControlWorker, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      runId: RunId,
      operation: Schema.Literals(["guidance", "stop", "archive"]),
      message: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({ accepted: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorControlReportItems, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      actionId: ActionId,
      optionId: TrimmedNonEmptyString,
      ...ReportItemSelection.fields,
      operation: Schema.Literals(["stop", "restart"]),
    }),
    success: Schema.Struct({ revision: NonNegativeInt }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorDismissExtraction, {
    payload: Schema.Struct({ mutationId: ClientMutationId, ...DismissExtraction.fields }),
    success: Schema.Struct({ revision: NonNegativeInt }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorDismissExtractions, {
    payload: Schema.Struct({ mutationId: ClientMutationId, ...DismissExtractions.fields }),
    success: Schema.Struct({ corrected: NonNegativeInt }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorRestartReportItems, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      actionId: ActionId,
      optionId: TrimmedNonEmptyString,
      selections: ReportRestartSelections,
    }),
    success: Schema.Struct({ restarted: NonNegativeInt }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorSetWorkerRuntimeMode, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      environmentId: EnvironmentId,
      threadId: ThreadId,
      assignmentRevision: NonNegativeInt,
      expectedRuntimeMode: RuntimeMode,
      runtimeMode: RuntimeMode,
    }),
    success: Schema.Struct({ runtimeMode: RuntimeMode }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorWork, {
    payload: Schema.Struct({
      spaceId: Schema.NullOr(SpaceId),
      resultId: Schema.optionalKey(TrimmedNonEmptyString),
      actionId: Schema.optionalKey(ActionId),
      includePending: Schema.optionalKey(Schema.Boolean),
      pendingCursor: Schema.optionalKey(PendingReportCursor),
      selectedPendingId: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: OrchestratorWork,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorHistory, {
    payload: Schema.Struct({
      spaceId: Schema.NullOr(SpaceId),
      cursor: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: OrchestratorHistoryPage,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorSend, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: Schema.NullOr(SpaceId),
      message: TrimmedNonEmptyString,
      contextNote: Schema.optionalKey(Schema.String),
    }),
    success: Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      runId: Schema.NullOr(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsRunLoopNow, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
    }),
    success: GoalRunResult,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.goalsDelete, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      goalId: GoalId,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.spacesDelete, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorSetProfile, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: Schema.NullOr(SpaceId),
      profile: OrchestratorProfile,
    }),
    success: OrchestratorProfile,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorSetRootModel, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      override: RootModelOverride,
    }),
    success: RootModelSettings,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.orchestratorSetRootBudgets, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      budgets: RootBudgets,
    }),
    success: RootBudgets,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsDelete, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
    }),
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsInitialize, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: SpaceId,
      template: BoardTemplate,
    }),
    success: Board,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.boardsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      spaceId: Schema.NullOr(SpaceId),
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
  Rpc.make(ECHO_RPC_METHODS.boardsSetLayout, {
    payload: Schema.Struct({ mutationId: ClientMutationId, ...BoardLayoutUpdate.fields }),
    success: BoardLayoutCommit,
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
  Rpc.make(ECHO_RPC_METHODS.widgetsStartBuild, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      prompt: TrimmedNonEmptyString,
      slug: Schema.optionalKey(WidgetSlug),
      appearance: Schema.optionalKey(WidgetAppearance),
      targetBoardId: Schema.optionalKey(Schema.NullOr(BoardId)),
    }),
    success: Schema.Struct({
      widget: WidgetRecord,
      environmentId: EnvironmentId,
      threadId: ThreadId,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsSetAppearance, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      widgetId: WidgetId,
      appearance: Schema.NullOr(WidgetAppearance),
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsEnsureBuilderThread, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
    }),
    success: Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsCreate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
      title: TrimmedNonEmptyString,
      description: Schema.optionalKey(Schema.String),
      template: Schema.optionalKey(Schema.Literals(["status", "prs", "actions", "blank"])),
      defaultSize: Schema.optionalKey(WidgetSize),
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsSaveFiles, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      slug: WidgetSlug,
      files: Schema.Record(Schema.String, Schema.String),
      commitMessage: TrimmedNonEmptyString,
      baseCommitSha: Schema.optionalKey(Schema.String),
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
    payload: WidgetApprovalRequest,
    success: WidgetApproval,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsApproveExec, {
    payload: WidgetApprovalRequest,
    success: WidgetApproval,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsExport, {
    payload: Schema.Struct({ slug: WidgetSlug }),
    success: Schema.Struct({
      fileName: Schema.String,
      zipBase64: Schema.String,
      bundleJson: Schema.optionalKey(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsPreviewImport, {
    payload: Schema.Struct(WidgetImportSource),
    success: Schema.Struct({
      slug: WidgetSlug,
      /** `widget.json` exactly as the source provides it, including fields Echo does not know. */
      manifestJson: Schema.String,
      fileNames: Schema.Array(Schema.String),
      warnings: Schema.Array(Schema.String),
      /** Identifies the previewed files. Send it back as `expectedContentDigest`. */
      contentDigest: Schema.String,
      gitCommitSha: Schema.optionalKey(Schema.String),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.widgetsCommitImport, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      ...WidgetImportSource,
      slugOverride: Schema.optionalKey(WidgetSlug),
      /**
       * `contentDigest` of the preview being confirmed. The import fails if the source differs.
       * Required for `gitUrl`, whose content can change between preview and import. A bundle
       * carries its own bytes, so it may omit the digest.
       */
      expectedContentDigest: Schema.optionalKey(Schema.String),
      /** Must be true to import over a widget that already uses the slug. */
      replaceExisting: Schema.optionalKey(Schema.Boolean),
      /**
       * Digests of the widget being replaced, as its record showed them when the user confirmed.
       * Required with `replaceExisting`. The import fails if that widget changed since.
       */
      expectedBase: Schema.optionalKey(
        Schema.Struct({
          codeDigest: TrimmedNonEmptyString,
          manifestDigest: TrimmedNonEmptyString,
        }),
      ),
    }),
    success: WidgetRecord,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.workspaceUpdate, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      name: TrimmedNonEmptyString,
      icon: Schema.NullOr(TrimmedNonEmptyString),
    }),
    success: WorkspaceDisplay,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetAddMachine, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      pairingUrl: TrimmedNonEmptyString,
      expectedEnvironmentId: Schema.optionalKey(EnvironmentId),
      additionalScopes: Schema.optionalKey(MachineOptionalScopes),
      expectedSessionSecretRef: Schema.optionalKey(TrimmedNonEmptyString),
      name: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: FleetEnvironment,
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetRemoveMachine, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      environmentId: EnvironmentId,
      expectedSessionSecretRef: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({ removed: Schema.Boolean, pending: Schema.Boolean }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetEnrolDevice, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      label: TrimmedNonEmptyString,
      environmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
      allowExecution: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.Struct({
      device: Device,
      credentials: Schema.Array(EnrolmentCredential),
      failedWorkerIds: Schema.Array(EnvironmentId),
    }),
    error: EchoRpcError,
  }),
  Rpc.make(ECHO_RPC_METHODS.fleetRevokeDevice, {
    payload: Schema.Struct({
      mutationId: ClientMutationId,
      deviceId: DeviceId,
    }),
    success: Schema.Struct({
      revoked: Schema.Boolean,
      failedWorkerIds: Schema.Array(EnvironmentId),
    }),
    error: EchoRpcError,
  }),
);
