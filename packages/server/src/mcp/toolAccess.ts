import { ECHO_MCP_TOOL_NAMES, type McpToolName } from "@echo/contracts";
import type { OrchestratorTokenBinding } from "../engine/OrchestratorThreads.ts";

// Discovery and execution share this allowlist. Each new tool must choose its scopes.
const TOOL_SCOPES: Record<McpToolName, readonly OrchestratorTokenBinding["scope"][]> = {
  echo_list_projects: ["space"],
  echo_inspect_access: ["space"],
  echo_list_scheduled_tasks: ["space"],
  echo_list_repositories: ["space"],
  echo_list_pull_requests: ["space"],
  echo_read_file: ["space"],
  echo_read_public_github: ["space"],
  echo_prepare_issue: ["space"],
  echo_get_context: ["root", "space", "widget"],
  echo_read_action: ["root", "space"],
  echo_read_worker_result: ["space"],
  echo_account_item: ["space"],
  echo_propose_extraction_corrections: ["space"],
  echo_acknowledge_route: ["root"],
  echo_read_route: ["root", "space"],
  echo_report_route: ["space"],
  echo_read_operation: ["space"],
  echo_read_thread: ["root", "space"],
  echo_create_action: ["space"],
  echo_update_action: ["space"],
  echo_propose_goal_change: ["space"],
  echo_propose_rule: ["space"],
  echo_request_assistance: ["space"],
  echo_archive_thread: ["space"],
  echo_note: ["space"],
  echo_propose_goal: ["space"],
  echo_propose_check: ["space"],
  echo_suggest_link: ["space"],
  echo_launch_thread: ["space"],
  echo_send_message: ["space"],
  echo_answer_input: ["space"],
  echo_publish_branch: ["space"],
  echo_open_pr: ["space"],
  echo_merge_pr: ["space"],
  echo_build_widget: ["root", "space"],
  echo_read_widget: ["widget"],
  echo_upsert_widget: ["widget"],
  echo_check_widget: ["widget"],
  echo_route: ["root"],
};

export function isToolName(name: string): name is McpToolName {
  return Object.hasOwn(TOOL_SCOPES, name);
}

export function clarificationTool(name: string): boolean {
  return (
    name === "echo_get_context" ||
    name === "echo_read_action" ||
    name === "echo_read_worker_result" ||
    name === "echo_read_thread"
  );
}

export function isToolAllowedForScope(
  scope: OrchestratorTokenBinding["scope"],
  name: McpToolName,
): boolean {
  return TOOL_SCOPES[name].includes(scope);
}

export function assertToolAccess(binding: OrchestratorTokenBinding, name: McpToolName) {
  if (binding.session?.clarification && !clarificationTool(name))
    throw new Error("Side chats can explain work only. Send your request to the Orchestrator.");
  if (isToolAllowedForScope(binding.scope, name)) return;
  if (binding.scope === "space") {
    if (name === "echo_route" || name === "echo_acknowledge_route")
      throw new Error("Only the Root orchestrator can call echo_route.");
    throw new Error(
      "Scope violation: Space orchestrators must call echo_build_widget to edit widgets.",
    );
  }
  const allowed = ECHO_MCP_TOOL_NAMES.filter((tool) => isToolAllowedForScope(binding.scope, tool));
  const role = binding.scope === "root" ? "Root orchestrator" : "Widget builder thread";
  throw new Error("Scope violation: " + role + " may only call " + allowed.join(", ") + ".");
}
