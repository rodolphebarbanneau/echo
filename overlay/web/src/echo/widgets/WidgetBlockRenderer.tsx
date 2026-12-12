import { threadRouteState } from "../sidebar/threadRouteState";
import { useEffectiveSpaceId } from "../sidebar/useEffectiveSpaceId";
import { useOpenAction } from "../actions/useActionOrigin";
import type { WidgetNavAction, WidgetUiNode } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useOrchestratorPanelStore } from "../stores/orchestratorPanelStore";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "../t3";
import {
  assignStableKeys,
  mapToneToAlertVariant,
  mapToneToBadgeVariant,
  parseSafeHttpUrl,
  widgetNodeKeySignature,
} from "./WidgetBlockRenderer.logic";
import { AudioBlock } from "./blocks/AudioBlock";
import { ChartBlock } from "./blocks/ChartBlock";
import { KvBlock } from "./blocks/KvBlock";
import { ListBlock } from "./blocks/ListBlock";
import { ProgressBlock } from "./blocks/ProgressBlock";
import { StatBlock } from "./blocks/StatBlock";
import { TimelineBlock } from "./blocks/TimelineBlock";

interface WidgetErrorBoundaryProps {
  readonly resetKey: WidgetUiNode;
  readonly onRefresh?: (() => void) | undefined;
  readonly children: ReactNode;
}

interface WidgetErrorBoundaryState {
  readonly error: Error | null;
  readonly prevResetKey: WidgetUiNode;
}

class WidgetErrorBoundary extends Component<WidgetErrorBoundaryProps, WidgetErrorBoundaryState> {
  constructor(props: WidgetErrorBoundaryProps) {
    super(props);
    this.state = { error: null, prevResetKey: props.resetKey };
  }

  static getDerivedStateFromError(error: Error): Partial<WidgetErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: WidgetErrorBoundaryProps,
    state: WidgetErrorBoundaryState,
  ): Partial<WidgetErrorBoundaryState> | null {
    if (state.prevResetKey !== props.resetKey) {
      return { error: null, prevResetKey: props.resetKey };
    }
    return null;
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error captured in boundary state for inline display without crashing the board.
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon className="size-3.5" />
          <AlertTitle>Widget failed to render</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="text-xs leading-snug">
              {this.state.error.message || "Unexpected widget tree structure."}
            </p>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onRefresh?.();
                }}
              >
                <RefreshCwIcon className="size-3" />
                <span>Retry</span>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      );
    }
    return this.props.children;
  }
}

/**
 * Pure declarative renderer for custom widget UI trees (Spec 8.1, 8.2).
 * Never executes arbitrary widget JS or raw HTML in the browser.
 * Strictly validates `http:`/`https:` on `open_url` and prefills (never auto-sends) `ask_orchestrator`.
 */
export function WidgetBlockRenderer({
  node,
  onRefresh,
}: {
  readonly node: WidgetUiNode;
  readonly onRefresh?: (() => void) | undefined;
}) {
  const openAction = useOpenAction();
  const originSpaceId = useEffectiveSpaceId();
  const navigate = useNavigate();

  const handleNav = (action: WidgetNavAction) => {
    switch (action.kind) {
      case "open_thread":
        void navigate({
          to: "/$environmentId/$threadId",
          state: threadRouteState(originSpaceId),
          params: {
            environmentId: action.threadRef.environmentId,
            threadId: action.threadRef.threadId,
          },
        });
        break;
      case "open_action":
        openAction(action.actionId, { spaceId: originSpaceId });
        break;
      case "open_goal":
        void navigate({
          to: "/echo/spaces/$spaceId/goals/$goalId",
          params: { spaceId: action.spaceId, goalId: action.goalId },
        });
        break;
      case "open_url": {
        const safeHref = parseSafeHttpUrl(action.url);
        if (safeHref) {
          window.open(safeHref, "_blank", "noopener,noreferrer");
        }
        break;
      }
      case "refresh":
        onRefresh?.();
        break;
      case "ask_orchestrator":
        useOrchestratorPanelStore.getState().prefillPrompt(action.prompt);
        break;
    }
  };

  return (
    <WidgetErrorBoundary resetKey={node} onRefresh={onRefresh}>
      <RenderNode node={node} onNav={handleNav} />
    </WidgetErrorBoundary>
  );
}

function RenderNode({
  node,
  onNav,
}: {
  readonly node: WidgetUiNode;
  readonly onNav: (action: WidgetNavAction) => void;
}) {
  switch (node.type) {
    case "stack":
      return (
        <div
          className={cn(
            "flex min-w-0",
            node.direction === "horizontal" ? "flex-row flex-wrap items-start" : "flex-col",
            node.direction === "horizontal"
              ? node.gap === "md"
                ? "gap-x-6 gap-y-3"
                : "gap-x-3.5 gap-y-2"
              : node.gap === "md"
                ? "gap-3.5"
                : "gap-2",
          )}
        >
          {assignStableKeys(node.children, widgetNodeKeySignature).map(({ key, item }) => (
            <RenderNode key={key} node={item} onNav={onNav} />
          ))}
        </div>
      );
    case "stat":
      return <StatBlock node={node} />;
    case "kv":
      return <KvBlock node={node} />;
    case "list":
      return <ListBlock node={node} onNav={onNav} />;
    case "timeline":
      return <TimelineBlock node={node} onNav={onNav} />;
    case "progress":
      return <ProgressBlock node={node} />;
    case "chart":
      return <ChartBlock node={node} />;
    case "audio":
      return <AudioBlock node={node} />;
    case "badge":
      return (
        <Badge variant={mapToneToBadgeVariant(node.tone)} size="sm">
          {node.label}
        </Badge>
      );
    case "alert":
      return (
        <Alert variant={mapToneToAlertVariant(node.tone)} size="compact">
          <AlertTitle>{node.title}</AlertTitle>
          {node.description ? <AlertDescription>{node.description}</AlertDescription> : null}
        </Alert>
      );
    case "empty":
      return <p className="py-3 text-xs text-muted-foreground">{node.message}</p>;
    case "button":
      return (
        <Button
          size="xs"
          variant={node.variant ?? "outline"}
          className="self-start"
          onClick={() => onNav(node.onPress)}
        >
          {node.label}
        </Button>
      );
    case "table": {
      const keyedColumns = assignStableKeys(node.columns, (col) => col);
      const keyedRows = assignStableKeys(node.rows, (row) => row.join("\0"));
      return (
        <div className="w-full overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                {keyedColumns.map(({ key: colKey, item: colLabel }) => (
                  <TableHead
                    key={colKey}
                    className="h-8 px-2 text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-0 last:pr-0"
                  >
                    {colLabel}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {keyedRows.map(({ key: rowKey, item: row }) => {
                const keyedCells = assignStableKeys(
                  row.map((cell, pos) => ({ cell, colKey: keyedColumns[pos]?.key ?? "" })),
                  (entry) => `${entry.colKey}\0${entry.cell}`,
                );
                return (
                  <TableRow key={rowKey} className="border-border">
                    {keyedCells.map(({ key: cellKey, item }, cIdx) => (
                      <TableCell
                        key={cellKey}
                        className={cn(
                          "max-w-[220px] truncate px-2 py-2 text-sm tabular-nums first:pl-0 last:pr-0",
                          cIdx === 0 ? "font-medium text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {item.cell}
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      );
    }
  }
}
