import * as Schema from "effect/Schema";
import { ActionId } from "./ids.ts";
export const IssueReviewSelection = Schema.Struct({
  actionId: ActionId,
  index: Schema.Int,
  approval: Schema.String,
  operation: Schema.Literals(["publish", "match"]),
  url: Schema.optionalKey(Schema.String),
});
export type IssueReviewSelection = typeof IssueReviewSelection.Type;
export const IssueReviewProblem = Schema.Literals([
  "connection",
  "permission",
  "rate_limit",
  "unavailable",
  "incomplete",
  "paused",
]);
export const IssueReview = Schema.Struct({
  repository: Schema.String,
  account: Schema.NullOr(Schema.String),
  problem: Schema.NullOr(IssueReviewProblem),
  items: Schema.Array(
    Schema.Struct({
      actionId: ActionId,
      index: Schema.Int,
      title: Schema.String,
      body: Schema.String,
      approval: Schema.String,
      duplicates: Schema.Array(Schema.String),
      match: Schema.NullOr(Schema.String),
      url: Schema.NullOr(Schema.String),
      status: Schema.Literals([
        "pending",
        "verified",
        "recorded",
        "unknown",
        "failed",
        "changed",
        "blocked",
        "stopped",
        "review",
      ]),
      detail: Schema.NullOr(Schema.String),
    }),
  ),
});
export type IssueReview = typeof IssueReview.Type;
