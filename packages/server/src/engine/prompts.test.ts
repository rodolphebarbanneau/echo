import { expect, it } from "vite-plus/test";
import {
  buildRootOrchestratorBrief,
  buildSpaceOrchestratorBrief,
  buildWidgetBuilderBrief,
} from "./prompts.ts";

it("gives worker follow-through and proposal tools exclusively to the Space orchestrator", () => {
  const space = buildSpaceOrchestratorBrief({ spaceId: "test", spaceName: "Test" });
  const widget = buildWidgetBuilderBrief({ slug: "sample" });
  const root = buildRootOrchestratorBrief();
  for (const instruction of [
    "Keep work moving",
    "echo_request_assistance",
    "echo_propose_goal_change",
    "echo_archive_thread",
    "recommendation.suggestedRule",
    "Linked Projects allow read-only file reads on authorized machines by default",
    "use echo_read_file directly without asking the user to enable reads unless access is inaccessible",
  ]) {
    expect(space).toContain(instruction);
    expect(widget).not.toContain(instruction);
    expect(root).not.toContain(instruction);
  }
});
