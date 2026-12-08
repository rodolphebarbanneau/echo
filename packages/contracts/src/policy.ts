import * as Schema from "effect/Schema";
import {
  ActionId,
  EchoProjectId,
  EnvironmentId,
  IsoDateTime,
  LearnedRuleId,
  RuntimeMode,
  TrimmedNonEmptyString,
} from "./ids.ts";

export const LandingMode = Schema.Literals(["ask", "merge"]);
export type LandingMode = typeof LandingMode.Type;

export const OrchestratorProfile = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  effort: Schema.optionalKey(Schema.String),
});
export type OrchestratorProfile = typeof OrchestratorProfile.Type;

export const ProjectBudgets = Schema.Struct({
  orchestratorRunsPerHour: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  orchestratorRunsPerDay: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  maxAutoFollowUpsWithoutProgress: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  maxToolCallsPerRun: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  dailyTokenBudget: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});
export type ProjectBudgets = typeof ProjectBudgets.Type;

export const DEFAULT_PROJECT_BUDGETS: ProjectBudgets = {
  orchestratorRunsPerHour: 12,
  orchestratorRunsPerDay: 150,
  maxAutoFollowUpsWithoutProgress: 3,
  maxToolCallsPerRun: 40,
};

export const ProjectPolicy = Schema.Struct({
  echoProjectId: EchoProjectId,
  handleSmallThings: Schema.Boolean,
  reviewEnabled: Schema.Boolean,
  reviewMaxRounds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  landingMode: LandingMode,
  landingBranches: Schema.Array(TrimmedNonEmptyString),
  protectedBranches: Schema.Array(TrimmedNonEmptyString),
  threadRuntimeMode: RuntimeMode,
  machines: Schema.Array(EnvironmentId),
  orchestratorProfile: OrchestratorProfile,
  budgets: ProjectBudgets,
  updatedAt: IsoDateTime,
});
export type ProjectPolicy = typeof ProjectPolicy.Type;

export const ProjectPolicyPatch = Schema.Struct({
  handleSmallThings: Schema.optionalKey(Schema.Boolean),
  reviewEnabled: Schema.optionalKey(Schema.Boolean),
  reviewMaxRounds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  ),
  landingMode: Schema.optionalKey(LandingMode),
  landingBranches: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  protectedBranches: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  threadRuntimeMode: Schema.optionalKey(RuntimeMode),
  machines: Schema.optionalKey(Schema.Array(EnvironmentId)),
  orchestratorProfile: Schema.optionalKey(OrchestratorProfile),
  budgets: Schema.optionalKey(ProjectBudgets),
});
export type ProjectPolicyPatch = typeof ProjectPolicyPatch.Type;

export const LearnedRule = Schema.Struct({
  id: LearnedRuleId,
  echoProjectId: EchoProjectId,
  text: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  sourceActionId: Schema.NullOr(ActionId),
  createdAt: IsoDateTime,
});
export type LearnedRule = typeof LearnedRule.Type;

export const DEFAULT_PROTECTED_BRANCHES: ReadonlyArray<string> = ["main", "master", "production"];

export const DEFAULT_ORCHESTRATOR_PROFILE: OrchestratorProfile = {
  provider: "claudeAgent",
  model: "claude-sonnet-4-6",
};
