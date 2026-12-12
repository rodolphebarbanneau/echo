import * as Schema from "effect/Schema";
import {
  BoardId,
  BoardSlug,
  BoardWidgetId,
  SpaceId,
  NonNegativeInt,
  TrimmedNonEmptyString,
  WidgetId,
} from "./ids.ts";

export const WidgetSize = Schema.Literals(["s", "l", "xl"]);
export type WidgetSize = typeof WidgetSize.Type;

export const BuiltinWidgetSlug = Schema.Literals([
  "brief",
  "by_space",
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
  spaceId: Schema.NullOr(SpaceId),
  slug: BoardSlug,
  title: TrimmedNonEmptyString,
  position: NonNegativeInt,
});
export type Board = typeof Board.Type;

// SHA-256 of canonical JSON "{}". Studio previews run with this configuration.
export const EMPTY_WIDGET_CONFIG_DIGEST =
  "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

export const BoardWidget = Schema.Struct({
  id: BoardWidgetId,
  boardId: BoardId,
  widgetId: WidgetId,
  size: WidgetSize,
  position: NonNegativeInt,
  hidden: Schema.Boolean,
  config: Schema.Record(Schema.String, Schema.Unknown),
  configDigest: TrimmedNonEmptyString,
});
export type BoardWidget = typeof BoardWidget.Type;
