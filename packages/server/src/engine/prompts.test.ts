import { expect, it } from "vite-plus/test";
import {
  buildRootOrchestratorBrief,
  buildSpaceOrchestratorBrief,
  buildWidgetBuilderBrief,
} from "./prompts.ts";

it("points returning users to the approved Action and keeps browser ownership separate from visibility", () => {
  const brief = buildSpaceOrchestratorBrief({ spaceId: "test", spaceName: "Test" });
  expect(brief).toContain("Actions → By you");
  expect(brief).toContain("original approved assistance Action");
  expect(brief).toContain("Open shared browser");
  expect(brief).toContain("several tabs");
  expect(brief).toContain("Open helper thread");
  expect(brief).not.toContain("approved Action in History");
  expect(brief).toContain("Do not start another session, ask for a control handoff");
});

it("distinguishes a saved answer from an explicit stop without requesting a repeat review", () => {
  const brief = buildSpaceOrchestratorBrief({ spaceId: "test", spaceName: "Test" });
  expect(brief).toContain("Save answer only leaves the items pending");
  expect(brief).toContain("Do not reopen the same review");
  expect(brief).toContain("Show other pending items in this Space");
});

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
