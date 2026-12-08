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
  mapToneToAlertVariant,
  mapToneToBadgeVariant,
  parseSafeHttpUrl,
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
}

class WidgetErrorBoundary extends Component<WidgetErrorBoundaryProps, WidgetErrorBoundaryState> {
  override state: WidgetErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): WidgetErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error captured in boundary state for inline display without crashing the board.
  }

  override componentDidUpdate(prevProps: WidgetErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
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
  const navigate = useNavigate();

  const handleNav = (action: WidgetNavAction) => {
    switch (action.kind) {
      case "open_thread":
        void navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: action.threadRef.environmentId,
            threadId: action.threadRef.threadId,
          },
        });
        break;
      case "open_action":
        void navigate({
          to: "/echo/actions/$actionId",
          params: { actionId: action.actionId },
        });
        break;
      case "open_goal":
        void navigate({
          to: "/echo/projects/$projectId/goals/$goalId",
          params: { projectId: action.echoProjectId, goalId: action.goalId },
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
            node.direction === "horizontal"
              ? "flex-row flex-wrap items-start"
              : "flex-col",
            node.direction === "horizontal"
              ? node.gap === "md"
                ? "gap-x-6 gap-y-3"
                : "gap-x-3.5 gap-y-2"
              : node.gap === "md"
                ? "gap-3.5"
                : "gap-2",
          )}
        >
          {node.children.map((child, idx) => (
            <RenderNode key={`${child.type}-${idx}`} node={child} onNav={onNav} />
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
      return (
        <p className="py-3 text-xs text-muted-foreground">{node.message}</p>
      );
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
    case "table":
      return (
        <div className="w-full overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="border-border hover:bg-transparent">
                {node.columns.map((c, idx) => (
                  <TableHead
                    key={`${c}-${idx}`}
                    className="h-8 px-2 text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-0 last:pr-0"
                  >
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {node.rows.map((row, rIdx) => (
                <TableRow key={`row-${rIdx}-${row[0] ?? ""}`} className="border-border">
                  {row.map((cell, cIdx) => (
                    <TableCell
                      key={`cell-${rIdx}-${cIdx}`}
                      className={cn(
                        "max-w-[220px] truncate px-2 py-2 text-sm tabular-nums first:pl-0 last:pr-0",
                        cIdx === 0 ? "font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {cell}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      );
  }
}
