import type { BoardWidgetLayout } from "@echo/contracts";
import {
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  ChevronDownIcon,
  LayoutGridIcon,
  Redo2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingsGroup,
  SharedTooltipTrigger,
} from "../t3";
import { BoardHeightPicker } from "./BoardHeightPicker";
import { BoardWidthPicker } from "./BoardWidthSelect";

export function BoardTool({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={label}
          disabled={disabled ?? false}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

interface BoardLayoutToolbarProps {
  selection: {
    moveMenu: ReactNode;
    layout: BoardWidgetLayout;
    maxWidth: number;
  } | null;
  measureRows: () => number;
  singleColumn: boolean;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canCompact: boolean;
  canReset: boolean;
  canSpace: boolean;
  spaced: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCompact: () => void;
  onReset: () => void;
  onToggleSpace: () => void;
  onResize: (size: Pick<BoardWidgetLayout, "width" | "height">) => void;
}

export function BoardLayoutToolbar({
  selection,
  measureRows,
  singleColumn,
  saving,
  canUndo,
  canRedo,
  canCompact,
  canReset,
  canSpace,
  spaced,
  onUndo,
  onRedo,
  onCompact,
  onReset,
  onToggleSpace,
  onResize,
}: BoardLayoutToolbarProps) {
  const size = selection?.layout;
  return (
    <div data-board-layout-toolbar="" className="sticky top-0 z-10 mb-4 bg-background py-2">
      <SettingsGroup
        divided={false}
        role="group"
        aria-label="Board layout"
        className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5"
      >
        <div className="flex items-center">
          <BoardTool label="Undo layout change" onClick={onUndo} disabled={!canUndo}>
            <Undo2Icon className="size-4" />
          </BoardTool>
          <BoardTool label="Redo layout change" onClick={onRedo} disabled={!canRedo}>
            <Redo2Icon className="size-4" />
          </BoardTool>
        </div>
        <span className="h-4 w-px bg-border" />
        <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 text-xs text-muted-foreground">
          {selection ? (
            selection.moveMenu
          ) : (
            <span className="truncate">
              <span className="@min-[45rem]/board:hidden">Edit widgets</span>
              <span className="hidden @min-[45rem]/board:inline">
                Drag to move or select a widget for more options
              </span>
            </span>
          )}
          {saving && (
            <span role="status" className="shrink-0 text-xs">
              Saving…
            </span>
          )}
        </div>
        {size ? (
          <div className="order-last flex w-full items-center justify-center gap-2 whitespace-nowrap border-t border-border/60 pt-1 @min-[45rem]/board:order-none @min-[45rem]/board:w-auto @min-[45rem]/board:border-0 @min-[45rem]/board:pt-0">
            {!singleColumn && (
              <BoardWidthPicker
                toolbar
                label="Set widget width"
                width={size.width}
                maxWidth={selection.maxWidth}
                onChange={(width) => onResize({ width, height: size.height })}
              />
            )}
            <BoardHeightPicker
              height={size.height}
              measureRows={measureRows}
              onChange={(height) => onResize({ width: size.width, height })}
            />
          </div>
        ) : (
          <div className="order-last w-full border-t border-border/60 pt-1 text-center text-xs text-muted-foreground @min-[45rem]/board:hidden">
            <span className="flex h-8 items-center justify-center sm:h-7">
              {singleColumn ? "Drag the handle or tap a widget" : "Select a widget to resize"}
            </span>
          </div>
        )}
        {!singleColumn && (
          <>
            {size && <span className="hidden h-4 w-px bg-border @min-[45rem]/board:inline" />}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    aria-label="Layout options"
                    className="gap-1 px-2 data-popup-open:bg-accent"
                  />
                }
              >
                Layout
                <ChevronDownIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end" width="content" className="min-w-52">
                {canSpace && (
                  <>
                    <MenuItem onClick={onToggleSpace}>
                      {spaced ? <ArrowUpFromLineIcon /> : <ArrowDownToLineIcon />}
                      <MenuItemLabel>
                        {spaced ? "Remove gap above row" : "Add gap above row"}
                      </MenuItemLabel>
                    </MenuItem>
                    <MenuSeparator />
                  </>
                )}
                <MenuItem
                  disabled={!canCompact}
                  onClick={onCompact}
                  title="Close gaps without changing widget sizes or order."
                >
                  <LayoutGridIcon />
                  <MenuItemLabel>Pack rows</MenuItemLabel>
                </MenuItem>
                <MenuItem
                  disabled={!canReset}
                  onClick={onReset}
                  title="Restore default widget sizes and spacing."
                >
                  <RotateCcwIcon />
                  <MenuItemLabel>Reset layout</MenuItemLabel>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        )}
      </SettingsGroup>
    </div>
  );
}
