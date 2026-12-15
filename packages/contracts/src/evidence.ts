import * as Schema from "effect/Schema";
import { EnvironmentId, IsoDateTime, ProjectId, RunId, ThreadId } from "./ids.ts";

export const MAX_ACTION_EVIDENCE_BYTES = 256 * 1024;

export const EvidenceProvenance = Schema.Struct({
  source: Schema.Literals(["t3_diff", "t3_command", "t3_ci", "t3_thread", "orchestrator"]),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  runId: Schema.optionalKey(RunId),
  readAt: IsoDateTime,
});
export type EvidenceProvenance = typeof EvidenceProvenance.Type;

export const DiffFileSummary = Schema.Struct({
  path: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
});
export type DiffFileSummary = typeof DiffFileSummary.Type;

export const ChangeEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("change"),
  repository: Schema.String,
  fromBranch: Schema.String,
  toBranch: Schema.String,
  pullRequestNumber: Schema.optionalKey(Schema.Int),
  pullRequestUrl: Schema.optionalKey(Schema.String),
  additions: Schema.Int,
  deletions: Schema.Int,
  files: Schema.Array(DiffFileSummary),
  patch: Schema.String,
  truncated: Schema.Boolean,
  provenance: EvidenceProvenance,
});
export type ChangeEvidenceBlock = typeof ChangeEvidenceBlock.Type;

export const CommandCommitSummary = Schema.Struct({
  sha: Schema.String,
  message: Schema.String,
});
export type CommandCommitSummary = typeof CommandCommitSummary.Type;

export const CommandEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("command"),
  where: Schema.String,
  command: Schema.String,
  output: Schema.optionalKey(Schema.String),
  exitCode: Schema.optionalKey(Schema.Int),
  commits: Schema.optionalKey(Schema.Array(CommandCommitSummary)),
  note: Schema.optionalKey(Schema.String),
  provenance: EvidenceProvenance,
});
export type CommandEvidenceBlock = typeof CommandEvidenceBlock.Type;

export const CheckEvidenceRow = Schema.Struct({
  status: Schema.Literals(["ok", "warn", "fail", "pending"]),
  name: Schema.String,
  detail: Schema.String,
  url: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
});
export type CheckEvidenceRow = typeof CheckEvidenceRow.Type;

export const ChecksEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("checks"),
  title: Schema.String,
  rows: Schema.Array(CheckEvidenceRow),
  provenance: EvidenceProvenance,
});
export type ChecksEvidenceBlock = typeof ChecksEvidenceBlock.Type;

export const ExcerptEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("excerpt"),
  title: Schema.String,
  markdown: Schema.String,
  provenance: EvidenceProvenance,
});
export type ExcerptEvidenceBlock = typeof ExcerptEvidenceBlock.Type;

export const CompareEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("compare"),
  title: Schema.String,
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
  note: Schema.optionalKey(Schema.String),
  provenance: EvidenceProvenance,
});
export type CompareEvidenceBlock = typeof CompareEvidenceBlock.Type;

export const PlanThreadSpec = Schema.Struct({
  title: Schema.String,
  touches: Schema.String,
  model: Schema.optionalKey(Schema.String),
  environmentName: Schema.optionalKey(Schema.String),
});
export type PlanThreadSpec = typeof PlanThreadSpec.Type;

export const PlanEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("plan"),
  title: Schema.String,
  threads: Schema.Array(PlanThreadSpec),
  provenance: EvidenceProvenance,
});
export type PlanEvidenceBlock = typeof PlanEvidenceBlock.Type;

export const NoteEvidenceBlock = Schema.Struct({
  kind: Schema.Literal("note"),
  tone: Schema.Literals(["info", "warn", "error"]),
  title: Schema.String,
  body: Schema.String,
  provenance: EvidenceProvenance,
});
export type NoteEvidenceBlock = typeof NoteEvidenceBlock.Type;

export const EvidenceBlock = Schema.Union([
  ChangeEvidenceBlock,
  CommandEvidenceBlock,
  ChecksEvidenceBlock,
  ExcerptEvidenceBlock,
  CompareEvidenceBlock,
  PlanEvidenceBlock,
  NoteEvidenceBlock,
]);
export type EvidenceBlock = typeof EvidenceBlock.Type;

export const EvidenceReference = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("thread_diff"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId: Schema.optionalKey(RunId),
  }),
  Schema.Struct({
    kind: Schema.Literal("pull_request_checks"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread_excerpt"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId: Schema.optionalKey(RunId),
    maxChars: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    where: Schema.String,
    command: Schema.String,
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("compare"),
    title: Schema.String,
    columns: Schema.Array(Schema.String),
    rows: Schema.Array(Schema.Array(Schema.String)),
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("plan"),
    title: Schema.String,
    threads: Schema.Array(PlanThreadSpec),
  }),
  Schema.Struct({
    kind: Schema.Literal("note"),
    tone: Schema.Literals(["info", "warn", "error"]),
    title: Schema.String,
    body: Schema.String,
  }),
]);
export type EvidenceReference = typeof EvidenceReference.Type;
