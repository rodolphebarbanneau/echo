import { ModelSelection, ProviderOptionSelections } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ActionId,
  SpaceId,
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
  // Legacy profiles stored only the effort trait.
  effort: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(ProviderOptionSelections),
});
export type OrchestratorProfile = typeof OrchestratorProfile.Type;

export function profileFromSelection(selection: ModelSelection): OrchestratorProfile {
  return {
    provider: selection.instanceId,
    model: selection.model,
    // Native selections always carry their option list, even when empty.
    // Only older provider-name profiles may use "claude" as a driver alias.
    options: selection.options ?? [],
  };
}

export const RootModelSettings = Schema.Struct({
  orchestratorProfile: OrchestratorProfile,
  actionModelSelection: Schema.NullOr(ModelSelection),
  widgetModelSelection: Schema.NullOr(ModelSelection),
});
export type RootModelSettings = typeof RootModelSettings.Type;
export const RootModelOverride = Schema.Struct({
  role: Schema.Literals(["action", "widget"]),
  selection: Schema.NullOr(ModelSelection),
});
export type RootModelOverride = typeof RootModelOverride.Type;

/** Capabilities for coordinator, clarification and builder sessions. Worker availability is
 * evaluated separately against the worker's own Project and runtime permissions. */
export function supportsEchoIsolation(driver: string): boolean {
  return driver === "codex" || driver === "claudeAgent";
}

export interface EchoProviderCandidate {
  readonly instanceId: string;
  readonly driver?: string;
  readonly enabled?: boolean;
  readonly installed?: boolean;
  readonly availability?: string | undefined;
  readonly auth?: { readonly status: string };
  readonly status?: string;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly isLegacy?: boolean | undefined;
  }>;
}

export function echoProviderReady(candidate: EchoProviderCandidate | null | undefined): boolean {
  return Boolean(
    candidate &&
    candidate.instanceId.trim() &&
    supportsEchoIsolation(candidate.driver ?? "") &&
    candidate.enabled === true &&
    candidate.installed === true &&
    candidate.availability !== "unavailable" &&
    candidate.status === "ready" &&
    candidate.auth?.status === "authenticated" &&
    candidate.models.some((model) => !model.isLegacy && model.slug.trim()),
  );
}

export const PositiveSafeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export const BudgetLimit = Schema.NullOr(PositiveSafeInt);
export type BudgetLimit = typeof BudgetLimit.Type;

export const SpaceBudgets = Schema.Struct({
  orchestratorRunsPerHour: BudgetLimit,
  orchestratorRunsPerDay: BudgetLimit,
  maxAutoFollowUpsWithoutProgress: BudgetLimit,
  maxToolCallsPerRun: BudgetLimit,
  dailyTokenBudget: Schema.optionalKey(BudgetLimit),
});
export type SpaceBudgets = typeof SpaceBudgets.Type;

export const RootBudgets = Schema.Struct({
  orchestratorRunsPerHour: BudgetLimit,
  orchestratorRunsPerDay: BudgetLimit,
  maxToolCallsPerRun: BudgetLimit,
});
export type RootBudgets = typeof RootBudgets.Type;

export const DEFAULT_SPACE_BUDGETS: SpaceBudgets = {
  orchestratorRunsPerHour: null,
  orchestratorRunsPerDay: null,
  maxAutoFollowUpsWithoutProgress: null,
  maxToolCallsPerRun: null,
};

export const DEFAULT_ROOT_BUDGETS: RootBudgets = {
  orchestratorRunsPerHour: null,
  orchestratorRunsPerDay: null,
  maxToolCallsPerRun: null,
};

export const LEGACY_DEFAULT_SPACE_BUDGETS = {
  orchestratorRunsPerHour: 12,
  orchestratorRunsPerDay: 150,
  maxAutoFollowUpsWithoutProgress: 3,
  maxToolCallsPerRun: 40,
} as const;

export const LEGACY_DEFAULT_REVIEW_MAX_ROUNDS = 3;

export const SpacePolicy = Schema.Struct({
  spaceId: SpaceId,
  handleSmallThings: Schema.Boolean,
  reviewEnabled: Schema.Boolean,
  reviewMaxRounds: BudgetLimit,
  landingMode: LandingMode,
  landingBranches: Schema.Array(TrimmedNonEmptyString),
  protectedBranches: Schema.Array(TrimmedNonEmptyString),
  threadRuntimeMode: RuntimeMode,
  workerModelSelection: Schema.NullOr(ModelSelection),
  reviewModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  actionModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  machines: Schema.Array(EnvironmentId),
  orchestratorProfile: OrchestratorProfile,
  budgets: SpaceBudgets,
  updatedAt: IsoDateTime,
});
export type SpacePolicy = typeof SpacePolicy.Type;

export const SpacePolicyPatch = Schema.Struct({
  handleSmallThings: Schema.optionalKey(Schema.Boolean),
  reviewEnabled: Schema.optionalKey(Schema.Boolean),
  reviewMaxRounds: Schema.optionalKey(BudgetLimit),
  landingMode: Schema.optionalKey(LandingMode),
  landingBranches: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  protectedBranches: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  threadRuntimeMode: Schema.optionalKey(RuntimeMode),
  workerModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  reviewModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  actionModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  machines: Schema.optionalKey(Schema.Array(EnvironmentId)),
  orchestratorProfile: Schema.optionalKey(OrchestratorProfile),
  budgets: Schema.optionalKey(SpaceBudgets),
});
export type SpacePolicyPatch = typeof SpacePolicyPatch.Type;

export const LearnedRule = Schema.Struct({
  id: LearnedRuleId,
  spaceId: SpaceId,
  text: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  sourceActionId: Schema.NullOr(ActionId),
  createdAt: IsoDateTime,
});
export type LearnedRule = typeof LearnedRule.Type;

export const DEFAULT_PROTECTED_BRANCHES: ReadonlyArray<string> = ["main", "master", "production"];

/** Space branch rules support exact names or a single trailing prefix wildcard. */
export function matchesBranchRule(patterns: readonly string[], branch: string): boolean {
  return patterns.some(
    (pattern) =>
      pattern === branch || (pattern.endsWith("*") && branch.startsWith(pattern.slice(0, -1))),
  );
}

export const DEFAULT_ORCHESTRATOR_PROFILE: OrchestratorProfile = {
  // An empty pair is automatic. Never reinterpret an existing saved account as a default.
  provider: "",
  model: "",
};

export const DEFAULT_ROOT_MODELS: RootModelSettings = {
  orchestratorProfile: DEFAULT_ORCHESTRATOR_PROFILE,
  actionModelSelection: null,
  widgetModelSelection: null,
};
