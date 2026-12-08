import type { WidgetNavAction, WidgetTone, WidgetUiNode } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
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
import { ChartBlock } from "./blocks/ChartBlock";
import { KvBlock } from "./blocks/KvBlock";
import { ListBlock } from "./blocks/ListBlock";
import { ProgressBlock } from "./blocks/ProgressBlock";
import { StatBlock } from "./blocks/StatBlock";
import { TimelineBlock } from "./blocks/TimelineBlock";

function mapToneToAlert(tone: WidgetTone): "default" | "info" | "success" | "warning" | "error" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "bad":
      return "error";
    case "run":
      return "info";
    default:
      return "default";
  }
}

function mapToneToBadge(tone: WidgetTone): "secondary" | "success" | "info" | "warning" | "error" {
  switch (tone) {
    case "ok":
      return "success";
    case "warn":
      return "warning";
    case "bad":
      return "error";
    case "run":
      return "info";
    default:
      return "secondary";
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
        try {
          const parsed = new URL(action.url);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            window.open(parsed.href, "_blank", "noopener,noreferrer");
          }
        } catch {
          // Reject malformed or non-HTTP URLs silently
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

  return <RenderNode node={node} onNav={handleNav} />;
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
              ? "flex-row flex-wrap items-center"
              : "flex-col",
            node.gap === "md" ? "gap-3.5" : "gap-2",
          )}
        >
          {node.children.map((child, idx) => (
            <RenderNode key={idx} node={child} onNav={onNav} />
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
    case "badge":
      return (
        <Badge variant={mapToneToBadge(node.tone)} size="sm">
          {node.label}
        </Badge>
      );
    case "alert":
      return (
        <Alert variant={mapToneToAlert(node.tone)} size="compact">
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
        <Table>
          <TableHeader>
            <TableRow className="border-border/70 hover:bg-transparent">
              {node.columns.map((c, idx) => (
                <TableHead
                  key={`${c}-${idx}`}
                  className="h-8 px-2 first:pl-0 last:pr-0 text-xs font-medium text-muted-foreground"
                >
                  {c}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {node.rows.map((row, rIdx) => (
              <TableRow key={rIdx} className="border-border/70">
                {row.map((cell, cIdx) => (
                  <TableCell
                    key={cIdx}
                    className={cn(
                      "px-2 py-2 first:pl-0 last:pr-0 text-[13px] tabular-nums",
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
      );
  }
}
