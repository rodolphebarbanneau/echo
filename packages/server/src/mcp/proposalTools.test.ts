import { describe, expect, it } from "vite-plus/test";
import type { ActionId } from "@echo/contracts";
import { createMcpHarness } from "./mcp.fixture.ts";

const changed = {
  summary: "Additional context",
  options: [
    { id: "approve_review", label: "Show details" },
    { id: "pause", label: "Continue" },
  ],
  steps: [{ id: "detail", kind: "text", heading: "Feedback", question: "Any details?" }],
  recommendation: { rationale: "Consider the evidence" },
};

describe("echo_update_action", () => {
  it("keeps engine-owned review, pause and retry controls fixed while accepting context", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "One", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    for (const kind of ["review", "failed"] as const) {
      const action = engine.store.actions.upsertAction("test", {
        spaceId: space.id,
        environmentId: null,
        threadId: null,
        checkId: null,
        source: "engine",
        sourceRef: kind === "review" ? "review:worker:r1" : "goal",
        dedupeKey: kind === "review" ? "review:worker" : "stalled_goal:goal",
        kind,
        rank: 15,
        ask: "How should Echo continue?",
        summary: "Original",
        options:
          kind === "review"
            ? [{ id: "approve_review", label: "I reviewed the changes" }]
            : [
                { id: "retry", label: "Try again" },
                { id: "pause", label: "Pause Goal" },
              ],
        steps: [],
        recommendation: null,
        evidence: [],
        effect: null,
        status: "open",
        snoozedUntil: null,
        resolvedBy: null,
        resolution: null,
        undo: null,
        resolvedAt: null,
      });
      await engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: action.id,
        ...changed,
        evidenceRefs: [],
      });
      expect(engine.store.actions.getAction(action.id)).toMatchObject({
        summary: changed.summary,
        recommendation: changed.recommendation,
        options: action.options,
        steps: action.steps,
        effect: null,
      });
    }
  });

  it("allows the orchestrator to revise its own ordinary questions and choices", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "One", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const { actionId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "input",
      ask: "Choose an option",
      summary: "Original",
    })) as { actionId: ActionId };
    await engine.mcpServer.callTool(binding, "echo_update_action", { actionId, ...changed });
    expect(engine.store.actions.getAction(actionId)).toMatchObject(changed);
  });
});
