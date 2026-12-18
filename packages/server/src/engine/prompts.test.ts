import { expect, it } from "vite-plus/test";
import type { EnvironmentId, ProjectId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "../mcp/toolCatalog.ts";
import { nowIso } from "../time.ts";
import { proposeAssistance } from "./ActionProposals.ts";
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
  expect(brief).toContain("assistanceStatus");
  expect(brief).toContain("blocker for investigation");
  expect(brief).toContain("reconnect button");
});

it("forbids helper viewer diagnostics while preserving genuine choices and private setup", () => {
  const db = new OrchestrationDatabase(":memory:");
  try {
    const store = new OrchestrationStore(db, new ChangeFeed());
    const space = store.createSpace({ actor: "test", name: "Docs", color: "#2563eb" });
    const environmentId = "master" as EnvironmentId;
    const projectId = "proj_docs" as ProjectId;
    store.fleet.saveEnvironment("test", {
      environmentId,
      name: "Master",
      role: "master",
      endpointUrl: "http://127.0.0.1:3773",
      status: "connected",
      sessionSecretRef: "master:loopback",
      scopes: [],
      capabilities: [],
      t3Version: null,
      versionWarning: null,
      lastSeenAt: nowIso(),
    });
    store.addSpaceProject("test", space.id, environmentId, projectId);
    const { actionId } = proposeAssistance(
      store,
      "test",
      space.id,
      environmentId,
      projectId,
      "Guide preview check",
    );
    const effect = store.actions.getAction(actionId)?.effect;
    const prompt = effect?.kind === "launch_thread" ? effect.prompt : "";
    expect(prompt).toContain("record the display issue under blockers (never decisions)");
    expect(prompt).toContain(
      "Never ask the user to confirm visibility or diagnose viewer controls",
    );
    expect(prompt).toContain("Reserve decisions for genuine user choices");
    expect(prompt).toContain("hand control to the user in the browser");
  } finally {
    db.close();
  }
});

it("distinguishes a saved answer from an explicit stop without requesting a repeat review", () => {
  const brief = buildSpaceOrchestratorBrief({ spaceId: "test", spaceName: "Test" });
  expect(brief).toContain(
    "Continue without stopping saves the answer and leaves the items pending",
  );
  expect(brief).toContain("reportRecovery.path");
  expect(brief).toContain("reportRecovery.restartPath");
  expect(brief).toContain("restartWithPrerequisitesPath");
  expect(brief).toContain("exclude items already restarted or completed");
  expect(brief).toContain("Opening the link never restarts work automatically");
  expect(brief).toContain("choose Review restart and confirm");
  expect(brief).toContain("Verify existing external results and authorization before any write");
  expect(brief).toContain("Do not reopen the same review");
  expect(brief).toContain("Show other pending items in this Space");

  const root = buildRootOrchestratorBrief();
  expect(root).toContain("hasReportStopHistory");
  expect(root).toContain("reportRecovery.restartPath");
  expect(root).toContain("restartWithPrerequisitesPath");
  expect(root).toContain("exclude items already restarted or completed");
  expect(root).toContain("never try to bypass a stop via `echo_route`");
  expect(root).toContain("Verify existing external results and authorization before any write");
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

it("aligns standing brief and MCP tool descriptions around self-contained decision context", () => {
  const space = buildSpaceOrchestratorBrief({ spaceId: "test", spaceName: "Documentation" });
  for (const requirement of [
    "standing preference already resolves the choice",
    "latest relevant fact or prior choice",
    "what step is blocked, who acts next",
    "explicit uncertainty",
    "waiting cost or deadline only when known; never fabricate urgency",
    "Separate a recommendation (recommendation.rationale) from a guaranteed effect",
    "prose never grants execution authority",
    "Report delivery or publication only when that specific outcome is confirmed",
  ]) {
    expect(space).toContain(requirement);
  }
  expect(TOOL_DESCRIPTIONS.echo_create_action).toContain("option consequences");
  expect(TOOL_DESCRIPTIONS.echo_create_action).toContain("standing instructions");
  expect(TOOL_DESCRIPTIONS.echo_update_action).toContain("native approvals");
  const createProps = TOOL_INPUT_SCHEMAS.echo_create_action.properties as Record<
    string,
    { description?: string; items?: { required?: readonly string[] } }
  >;
  expect(createProps.summary?.description).toContain("blocked step");
  expect(createProps.options?.items?.required).toEqual(["id", "label", "hint"]);
});
