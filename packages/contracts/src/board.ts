import * as Schema from "effect/Schema";
import {
  BoardId,
  BoardSlug,
  BoardWidgetId,
  EchoProjectId,
  NonNegativeInt,
  TrimmedNonEmptyString,
  WidgetId,
} from "./ids.ts";

export const WidgetSize = Schema.Literals(["s", "l", "xl"]);
export type WidgetSize = typeof WidgetSize.Type;

export const BuiltinWidgetSlug = Schema.Literals([
  "brief",
  "by_project",
  "goals",
  "in_progress",
  "landed",
  "handled_for_you",
  "pull_requests",
  "builds",
  "usage_and_limits",
  "where_it_works",
  "rules",
]);
export type BuiltinWidgetSlug = typeof BuiltinWidgetSlug.Type;

export const Board = Schema.Struct({
  id: BoardId,
  echoProjectId: Schema.NullOr(EchoProjectId),
  slug: BoardSlug,
  title: TrimmedNonEmptyString,
  position: NonNegativeInt,
});
export type Board = typeof Board.Type;

export const BoardWidget = Schema.Struct({
  id: BoardWidgetId,
  boardId: BoardId,
  widgetId: WidgetId,
  size: WidgetSize,
  position: NonNegativeInt,
  hidden: Schema.Boolean,
  config: Schema.Record(Schema.String, Schema.Unknown),
});
export type BoardWidget = typeof BoardWidget.Type;
