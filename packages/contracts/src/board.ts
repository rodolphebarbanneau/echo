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

export const BOARD_LAYOUT_COLUMNS = 12;
export const BOARD_LAYOUT_MIN_WIDTH = 3;
export const BOARD_LAYOUT_MAX_ROW = 4095;
export const BOARD_LAYOUT_MIN_HEIGHT = 3;
export const BOARD_LAYOUT_MAX_HEIGHT = 24;

// Each group starts with an unnumbered card. Subsequent cards are numbered
// in reading order. A card marked beside continues the preceding line.
export const BoardWidgetLayout = Schema.Struct({
  stack: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  beside: Schema.optionalKey(Schema.Literal(true)),
  column: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: BOARD_LAYOUT_COLUMNS - 1 })),
  row: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: BOARD_LAYOUT_MAX_ROW })),
  width: Schema.Int.check(
    Schema.isBetween({ minimum: BOARD_LAYOUT_MIN_WIDTH, maximum: BOARD_LAYOUT_COLUMNS }),
  ),
  height: Schema.Union([
    Schema.Literal(0),
    Schema.Int.check(
      Schema.isBetween({ minimum: BOARD_LAYOUT_MIN_HEIGHT, maximum: BOARD_LAYOUT_MAX_HEIGHT }),
    ),
  ]),
}).check(
  Schema.makeFilter(({ column, width }) => column + width <= BOARD_LAYOUT_COLUMNS, {
    expected: "a widget that fits within the board",
  }),
);
export type BoardWidgetLayout = typeof BoardWidgetLayout.Type;

const placement = {
  boardWidgetId: BoardWidgetId,
  size: WidgetSize,
  layout: Schema.NullOr(BoardWidgetLayout),
};

// Compare the visible layout only, so concurrent widget configuration changes survive a save.
export const BoardLayoutUpdate = Schema.Struct({
  boardId: BoardId,
  expected: Schema.Array(Schema.Struct({ ...placement, position: NonNegativeInt })),
  placements: Schema.Array(Schema.Struct(placement)),
});
export type BoardLayoutUpdate = typeof BoardLayoutUpdate.Type;

// The request already contains the complete layout. A revision lets the editor
// distinguish delayed change feed events from newer edits in another window.
export const BoardLayoutCommit = Schema.Struct({ revision: NonNegativeInt });
export type BoardLayoutCommit = typeof BoardLayoutCommit.Type;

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

// This order seeds fresh boards and identifies the untouched Root layout.
export const BUILTIN_WIDGET_DEFS: ReadonlyArray<{
  readonly slug: BuiltinWidgetSlug;
  readonly defaultSize: WidgetSize;
  readonly rootDefault?: boolean;
  readonly spaceDefault?: boolean;
}> = [
  { slug: "brief", defaultSize: "xl", rootDefault: true, spaceDefault: true },
  { slug: "by_space", defaultSize: "xl", rootDefault: true },
  { slug: "goals", defaultSize: "xl", spaceDefault: true },
  { slug: "in_progress", defaultSize: "l", rootDefault: true, spaceDefault: true },
  { slug: "landed", defaultSize: "l", rootDefault: true, spaceDefault: true },
  { slug: "handled_for_you", defaultSize: "l", rootDefault: true, spaceDefault: true },
  { slug: "pull_requests", defaultSize: "l", rootDefault: true, spaceDefault: true },
  { slug: "builds", defaultSize: "l", rootDefault: true, spaceDefault: true },
  { slug: "usage_and_limits", defaultSize: "l", rootDefault: true },
  { slug: "where_it_works", defaultSize: "s", spaceDefault: true },
  { slug: "rules", defaultSize: "s", spaceDefault: true },
];

export const BoardTemplate = Schema.Literals(["default", "blank"]);
export type BoardTemplate = typeof BoardTemplate.Type;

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
  layout: Schema.optionalKey(BoardWidgetLayout),
  hidden: Schema.Boolean,
  config: Schema.Record(Schema.String, Schema.Unknown),
  configDigest: TrimmedNonEmptyString,
});
export type BoardWidget = typeof BoardWidget.Type;
