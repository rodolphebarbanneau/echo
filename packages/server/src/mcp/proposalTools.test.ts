import { describe, expect, it, vi } from "vite-plus/test";
import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { ECHO_RPC_METHODS, reportDecisionContext } from "@echo/contracts";
import type { ActionId, EnvironmentId, ThreadId } from "@echo/contracts";
import { createMcpHarness } from "./mcp.fixture.ts";

const changed = {
  summary: "Additional context explaining why this decision matters now.",
  options: [
    {
      id: "approve_review",
      label: "Show details",
      hint: "Keep the decision open while sharing supporting details.",
    },
    {
      id: "pause",
      label: "Continue",
      hint: "Proceed with the current plan without extra edits.",
    },
  ],
  steps: [{ id: "detail", kind: "text", heading: "Feedback", question: "Any details?" }],
  recommendation: { rationale: "Consider the evidence before finalizing." },
};

describe("echo_update_action", () => {
  it("round-trips an ordinary report intent and rejects invented commands or protected forms", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Guide", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const options = (reportIntent: string) => [
      {
        id: "original",
        label: "Resume publishing",
        hint: "Review previously stopped items before resuming.",
        reportIntent,
      },
    ];
    const create = (details: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_create_action", {
        kind: "review",
        ask: "What happens to our drafts?",
        summary: "The draft articles are ready for a final check.",
        options: options("restart"),
        ...details,
      });
    await expect(create({ options: options("execute") })).rejects.toThrow(/reportIntent/);
    await expect(create({ kind: "approval" })).rejects.toThrow(/reportIntent/);
    await expect(create({ steps: changed.steps })).rejects.toThrow(/reportIntent/);
    const { actionId } = (await create({})) as { actionId: ActionId };
    await expect(
      engine.mcpServer.callTool(binding, "echo_read_action", { actionId }),
    ).resolves.toMatchObject({ action: { options: options("restart") } });
    const edit = (fields: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        expectedReviewRevision: 0,
        ...fields,
      });
    await expect(edit({ options: options("write") })).rejects.toThrow(/reportIntent/);
    await expect(edit({ steps: changed.steps })).rejects.toThrow(/reportIntent/);
    await expect(edit({ options: options("answer") })).resolves.toMatchObject({
      reviewRevision: 1,
    });
    expect(engine.store.actions.getAction(actionId)?.options).toMatchObject(options("answer"));
  });

  it("keeps duplicate creates from overwriting edits and protects snoozed choices with the same IDs", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Guide", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const request = {
      kind: "review",
      ask: "Review two entries?",
      summary: "Two draft entries await the editor.",
      options: changed.options,
      dedupeKey: "entries",
    };
    const create = (details: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_create_action", details);
    const { actionId } = (await create(request)) as { actionId: ActionId };
    await expect(create(request)).resolves.toMatchObject({ actionId });
    await expect(create({ ...request, ask: "Review four entries?" })).rejects.toThrow(
      /echo_update_action/,
    );
    const original = engine.store.actions.getAction(actionId)!;
    engine.store.actions.updateAction("test", { ...original, status: "snoozed" });
    const update = (expectedReviewRevision: number) =>
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        summary: "Two draft entries need sign-off before the guide ships.",
        expectedReviewRevision,
      });
    await expect(update(0)).resolves.toMatchObject({ actionId, reviewRevision: 1 });
    await expect(update(0)).rejects.toThrow(/review changed/i);
    expect(engine.store.actions.getAction(actionId)).toMatchObject({
      status: "snoozed",
      ask: request.ask,
      reviewRevision: 1,
    });
    const user = {
      sessionId: "test",
      subject: "user",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    };
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.actionsAskFirst, {
        actionId,
        question: "Which entries?",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.actionsResolve, {
        actionId,
        resolution: { optionId: "pause" },
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("revises an open review in place and requires the new scope on submission", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Guide", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const { actionId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Review two entries?",
      summary: "Two pending entries are ready for a final check.",
      options: changed.options,
      evidenceRefs: [{ kind: "note", tone: "info", title: "Log", body: "Both scans passed." }],
    })) as { actionId: ActionId };
    const original = engine.store.actions.getAction(actionId)!;
    const edit = (fields: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_update_action", { actionId, ...fields });
    await expect(edit({ expectedReviewRevision: 0, ask: "  " })).rejects.toThrow(/ask/);
    await expect(edit({ expectedReviewRevision: 0, ask: original.summary })).rejects.toThrow(
      /summary/i,
    );
    await expect(
      edit({ expectedReviewRevision: 0, ask: changed.options[0]!.hint }),
    ).rejects.toThrow(/hint/i);
    const ask = "Review four entries?";
    const summary = "Two more entries arrived before the final check.";
    await edit({ expectedReviewRevision: 0, ask, summary });
    const current = engine.store.actions.getAction(actionId)!;
    expect(current).toMatchObject({
      ask,
      summary,
      reviewRevision: 1,
      evidence: original.evidence,
      createdAt: original.createdAt,
      dedupeKey: original.dedupeKey,
    });
    expect(engine.store.actions.listActions().filter((a) => a.id === actionId)).toEqual([current]);
    await edit({ expectedReviewRevision: 1, ask, summary });
    expect(engine.store.actions.getAction(actionId)?.reviewRevision).toBe(1);
    const resolve = (mutationId: string, fields: Record<string, unknown>) =>
      engine.handleRpc(
        {
          sessionId: "test",
          subject: "user",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        },
        ECHO_RPC_METHODS.actionsResolve,
        { mutationId, actionId, resolution: { optionId: "pause" }, ...fields },
      );
    await expect(
      resolve("old", { expectedDecision: reportDecisionContext(original) }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(resolve("stale", {})).rejects.toMatchObject({ code: "conflict" });
    await edit({
      expectedReviewRevision: 1,
      ask,
      summary: "Four entries are ready after a final source check.",
    });
    await expect(resolve("previous", { expectedReviewRevision: 1 })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(engine.store.actions.getAction(actionId)?.status).toBe("open");
    await resolve("current", { expectedReviewRevision: 2 });
    expect(engine.store.actions.getAction(actionId)?.status).toBe("resolved");
    await expect(
      edit({
        expectedReviewRevision: 2,
        ask: "Review five entries?",
        summary: "Five entries ready.",
      }),
    ).rejects.toThrow(/resolved/);
  });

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
      summary: "Original context explaining what is waiting.",
    })) as { actionId: ActionId };
    await engine.mcpServer.callTool(binding, "echo_update_action", { actionId, ...changed });
    expect(engine.store.actions.getAction(actionId)?.reviewRevision).toBe(1);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        expectedReviewRevision: 1,
        ask: "New question?",
      }),
    ).rejects.toThrow(/open Orchestrator review/);
    expect(engine.store.actions.getAction(actionId)).toMatchObject(changed);
  });

  it("validates the entire authored form after partial edits and reserves worker context for the engine", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Guide", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const question = {
      kind: "input",
      ask: "When should the team publish?",
      summary: "Review passed and the editor is waiting to schedule the guide.",
    };
    const create = (details: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_create_action", { ...question, ...details });
    const update = (actionId: ActionId, details: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_update_action", { actionId, ...details });
    const steps = [
      {
        id: "day",
        kind: "text",
        heading: "Date",
        question: "Which date?",
        help: "The launch window ends Friday.",
      },
      {
        id: "time",
        kind: "text",
        heading: "Time",
        question: "Which hour?",
        help: "The publisher works in UTC.",
      },
    ];
    const forged = [{ ...steps[0], workerContext: true }];
    await expect(create({ steps: forged })).rejects.toThrow(/workerContext/);
    const recommendation = {
      optionId: "mon",
      rationale: "It leaves two days to revise the announcement.",
    };
    await expect(create({ recommendation })).rejects.toThrow(/optionId/i);
    const option = {
      id: "mon",
      label: "Monday",
      hint: "Reserve the first available release slot.",
    };
    const choice = (await create({ options: [option], recommendation })) as { actionId: ActionId };
    await expect(
      update(choice.actionId, { options: [{ ...option, hint: recommendation.rationale }] }),
    ).rejects.toThrow(/rationale/i);
    const form = (await create({ steps })) as { actionId: ActionId };
    await expect(update(form.actionId, { steps: forged })).rejects.toThrow(/workerContext/);
    await expect(update(form.actionId, { summary: steps[0]!.help })).rejects.toThrow(/help/i);
    await expect(
      update(form.actionId, {
        evidenceRefs: [{ kind: "note", tone: "info", title: "Review", body: question.summary }],
      }),
    ).rejects.toThrow(/distinct context/i);
    expect(engine.store.actions.getAction(form.actionId)).toMatchObject({
      steps,
      summary: question.summary,
      evidence: [],
    });
    expect(engine.store.actions.getAction(choice.actionId)).toMatchObject({
      options: [option],
      recommendation,
    });
  });

  it("rejects empty or repeated context and bare options on creation and updates while allowing well-formed decisions", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({
      actor: "test",
      name: "Documentation",
      color: "#0ea5e9",
    });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);

    const create = (payload: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_create_action", payload);

    // Issue #29 producer-boundary repro: bare ask, empty/repeated summary, bare day labels.
    await expect(
      create({
        kind: "input",
        ask: "Which day?",
        summary: "",
        options: [
          { id: "mon", label: "Monday", hint: "Plan for the next release." },
          { id: "thu", label: "Thursday", hint: "Leave time for one more example." },
        ],
      }),
    ).rejects.toThrow(/non-empty "summary"/i);

    for (const summary of ["   ", "Which day?", "Which day ? Monday / Thursday"]) {
      await expect(
        create({
          kind: "input",
          ask: "Which day?",
          summary,
          options: [
            { id: "mon", label: "Monday", hint: "Plan for the next release." },
            { id: "thu", label: "Thursday", hint: "Leave time for one more example." },
          ],
        }),
      ).rejects.toThrow(/summary/i);
    }

    await expect(
      create({
        kind: "input",
        ask: "When should the team publish the guide?",
        summary:
          "You approved the draft and review is complete. Publication stays unscheduled until you pick a date.",
        options: [
          { id: "mon", label: "Monday 4 January 2027" },
          { id: "thu", label: "Thursday 7 January 2027" },
        ],
      }),
    ).rejects.toThrow(/hint/i);

    await expect(
      create({
        kind: "input",
        ask: "When should the team publish the guide?",
        summary:
          "You approved the draft and review is complete. Publication stays unscheduled until you pick a date.",
        options: [
          { id: "mon", label: "Monday 4 January 2027", hint: "Monday 4 January 2027." },
          { id: "thu", label: "Thursday 7 January 2027", hint: "Leave time for one more example." },
        ],
      }),
    ).rejects.toThrow(/repeating its label/i);

    // Summary repeating attached evidence verbatim adds no distinct context.
    await expect(
      create({
        kind: "input",
        ask: "When should the team publish the guide?",
        summary: "Review passed with zero remaining comments.",
        evidenceRefs: [
          {
            kind: "note",
            tone: "info",
            title: "Review status",
            body: "Review passed with zero remaining comments.",
          },
        ],
      }),
    ).rejects.toThrow(/distinct context/i);

    // Recommendation must reference a valid option and separate rationale from consequence hint.
    await expect(
      create({
        kind: "input",
        ask: "When should the team publish the guide?",
        summary:
          "You approved the draft and review is complete. Publication stays unscheduled until you pick a date.",
        options: [
          { id: "mon", label: "Monday 4 January 2027", hint: "Plan for the next release." },
          { id: "thu", label: "Thursday 7 January 2027", hint: "Leave time for one more example." },
        ],
        recommendation: { optionId: "missing", rationale: "Fits the release train." },
      }),
    ).rejects.toThrow(/optionId/i);

    await expect(
      create({
        kind: "input",
        ask: "When should the team publish the guide?",
        summary:
          "You approved the draft and review is complete. Publication stays unscheduled until you pick a date.",
        options: [
          { id: "mon", label: "Monday 4 January 2027", hint: "Plan for the next release." },
          { id: "thu", label: "Thursday 7 January 2027", hint: "Leave time for one more example." },
        ],
        recommendation: { optionId: "mon", rationale: "Plan for the next release." },
      }),
    ).rejects.toThrow(/rationale/i);

    // Multi-step decisions require per-step context and choice hints.
    await expect(
      create({
        kind: "input",
        ask: "Finalize documentation release plan",
        summary: "Review finished; two editorial decisions block the release plan.",
        steps: [
          {
            id: "date",
            kind: "choice",
            heading: "Target date",
            question: "Which publication date should the team plan for?",
            choices: [
              { label: "Monday 4 January 2027", hint: "Plan for the next release." },
              { label: "Thursday 7 January 2027", hint: "Leave time for one more example." },
            ],
          },
          {
            id: "channel",
            kind: "text",
            heading: "Announcement",
            question: "Which channel should receive the release note?",
          },
        ],
      }),
    ).rejects.toThrow(/per-step "help"/i);

    // Self-contained decision succeeds and persists every detail cleanly.
    const valid = {
      kind: "input",
      ask: "When should the team publish the guide?",
      summary: [
        "Documentation · Release planning",
        "You approved the draft. Review is complete. The team needs a target date to finish the plan. Until then, publication stays unscheduled.",
        "You asked to have the final say on the editorial calendar. No standing preference tells Echo which of these goals to prioritize.",
        "This answer does not publish the guide.",
      ].join("\n"),
      options: [
        {
          id: "mon",
          label: "Monday 4 January 2027",
          hint: "Plan for the next release. Does not publish the guide.",
          recommended: true,
        },
        {
          id: "thu",
          label: "Thursday 7 January 2027",
          hint: "Leave time for one more example before freezing the plan.",
        },
      ],
      recommendation: {
        optionId: "mon",
        rationale: "Matches the upcoming release window if no extra example is required.",
      },
    };
    const { actionId } = (await create(valid)) as { actionId: ActionId };
    expect(engine.store.actions.getAction(actionId)).toMatchObject({
      ask: valid.ask,
      summary: valid.summary,
      options: valid.options,
      recommendation: valid.recommendation,
    });

    // Updates cannot blank context, repeat ask, strip option consequences, or orphan recommendation.
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", { actionId, summary: "" }),
    ).rejects.toThrow(/summary/i);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        summary: "When should the team publish the guide?",
      }),
    ).rejects.toThrow(/summary/i);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        options: [
          { id: "mon", label: "Monday 4 January 2027" },
          { id: "thu", label: "Thursday 7 January 2027" },
        ],
      }),
    ).rejects.toThrow(/hint/i);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId,
        options: [
          {
            id: "fri",
            label: "Friday 8 January 2027",
            hint: "Schedule publication after the weekly QA pass.",
          },
        ],
      }),
    ).rejects.toThrow(/recommendation/i);

    // Resumed decision update with clarified context and updated options succeeds.
    await engine.mcpServer.callTool(binding, "echo_update_action", {
      actionId,
      summary:
        "You approved the draft and the extra example is ready. Pick the target date so the editorial team can schedule publication; this answer does not publish the guide.",
      options: [
        {
          id: "mon",
          label: "Monday 4 January 2027",
          hint: "Schedule for the next release with the new example included.",
          recommended: true,
        },
        {
          id: "thu",
          label: "Thursday 7 January 2027",
          hint: "Hold for an extra proofread before scheduling.",
        },
      ],
    });
    expect(engine.store.actions.getAction(actionId)?.summary).toContain("extra example is ready");
  });

  it("supports localized French decisions with English source material and explicit uncertainty on missing sources", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({
      actor: "test",
      name: "Documentation",
      color: "#0ea5e9",
    });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);

    const { actionId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "input",
      ask: "Quand l'équipe doit-elle publier le guide ?",
      summary:
        "Vous avez approuvé le brouillon et la revue anglaise est validée, mais le calendrier de sortie est introuvable dans cet espace (date limite exacte inconnue). L'équipe attend votre choix pour finaliser le plan ; aucune préférence enregistrée ne tranche. Cette réponse ne publie pas le guide.",
      options: [
        {
          id: "mon",
          label: "Lundi 4 janvier 2027",
          hint: "Planifier le guide pour la prochaine version sans le publier.",
        },
        {
          id: "thu",
          label: "Jeudi 7 janvier 2027",
          hint: "Garder le temps d'ajouter un exemple et de vérifier le calendrier manquant.",
        },
      ],
      evidenceRefs: [
        {
          kind: "note",
          tone: "info",
          title: "English review excerpt",
          body: "Release checklist: passed. Editorial schedule file not present in linked repository.",
        },
      ],
    })) as { actionId: ActionId };

    const stored = engine.store.actions.getAction(actionId)!;
    expect(stored.ask).toBe("Quand l'équipe doit-elle publier le guide ?");
    expect(stored.summary).toContain("date limite exacte inconnue");
    expect(stored.options).toHaveLength(2);
    expect(stored.evidence).toHaveLength(1);
  });

  it("keeps native approvals protected and preserves provider context on native inputs", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "One", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);

    const nativeApproval = engine.store.actions.upsertAction("system:action_factory", {
      spaceId: space.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      checkId: null,
      source: "t3_request",
      sourceRef: "req_approval",
      dedupeKey: "t3_request:env_master:thr_1:req_approval",
      kind: "approval",
      rank: 5,
      ask: "Command approval",
      summary: "Run git push origin main",
      options: [
        { id: "approve", label: "Approve" },
        { id: "reject", label: "Reject" },
      ],
      steps: [],
      recommendation: null,
      evidence: [],
      effect: {
        kind: "answer_request",
        environmentId: "env_master" as EnvironmentId,
        threadId: "thr_1" as ThreadId,
        requestId: "req_approval",
        source: "t3_request",
        decision: "approve",
      },
      status: "open",
      snoozedUntil: null,
      resolvedBy: null,
      resolution: null,
      undo: null,
      resolvedAt: null,
    });

    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: nativeApproval.id,
        summary: "Urgent: approve immediately!",
      }),
    ).rejects.toThrow(/protected/i);
    expect(engine.store.actions.getAction(nativeApproval.id)?.summary).toBe(
      "Run git push origin main",
    );

    const nativeInput = engine.store.actions.upsertAction("system:action_factory", {
      spaceId: space.id,
      environmentId: "env_master" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      checkId: null,
      source: "t3_request",
      sourceRef: "req_input",
      dedupeKey: "t3_request:env_master:thr_1:req_input",
      kind: "input",
      rank: 10,
      ask: "Target environment",
      summary: "Provider detail: choose staging or canary.",
      options: [],
      steps: [
        {
          id: "env",
          kind: "choice",
          heading: "Target environment",
          question: "Which environment?",
          choices: [{ label: "Staging" }, { label: "Canary" }],
        },
      ],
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

    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: nativeInput.id,
        summary: "Replaced provider summary without keeping original text.",
      }),
    ).rejects.toThrow(/native request context/i);
    expect(engine.store.actions.getAction(nativeInput.id)?.summary).toBe(
      "Provider detail: choose staging or canary.",
    );

    // The provider can replace the summary while Echo is reading evidence.
    // The edit was valid against the first version and stale against the second.
    const latestSummary = "The provider now requires an additional region.";
    const read = vi.spyOn(engine.evidence, "resolve").mockImplementationOnce(async () => {
      engine.store.actions.updateAction("test", { ...nativeInput, summary: latestSummary });
      return [];
    });
    const pending = engine.mcpServer.callTool(binding, "echo_update_action", {
      actionId: nativeInput.id,
      summary: nativeInput.summary + " The editor is ready to schedule.",
      evidenceRefs: [],
    });
    await expect(pending).rejects.toThrow(/native request context/i);
    expect(read).toHaveBeenCalledOnce();
    expect(engine.store.actions.getAction(nativeInput.id)?.summary).toBe(latestSummary);
  });

  it("prevents stale scope and missing or stale revisions on authored updates", async () => {
    const { engine } = createMcpHarness();
    await engine.start();
    const space = engine.store.createSpace({ actor: "test", name: "Audit", color: "#fff" });
    const binding = await engine.orchestratorThreads.ensureOrchestratorWorkspace(space.id);
    const { actionId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "review",
      ask: "Examiner deux exemples ?",
      summary: "Deux exemples de brouillon attendent votre décision.",
      options: [
        {
          id: "keep",
          label: "Garder les exemples",
          hint: "Conserver la liste actuelle sans arrêter de suivi.",
        },
        {
          id: "review",
          label: "Demander une revue",
          hint: "Laisser la revue ouverte pour une vérification complète.",
        },
      ],
    })) as { actionId: ActionId };

    const edit = (fields: Record<string, unknown>) =>
      engine.mcpServer.callTool(binding, "echo_update_action", { actionId, ...fields });

    // Revision safety: omitting or supplying an invalid/stale expectedReviewRevision is rejected.
    await expect(
      edit({
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples de brouillon attendent votre décision.",
      }),
    ).rejects.toThrow(/expectedReviewRevision/i);
    await expect(
      edit({
        expectedReviewRevision: -1,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples de brouillon attendent votre décision.",
      }),
    ).rejects.toThrow(/expectedReviewRevision/i);
    await expect(
      edit({
        expectedReviewRevision: 1,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples de brouillon attendent votre décision.",
      }),
    ).rejects.toThrow(/review changed/i);

    // Stale scope: summary-only update, ask-only update, and contradicting ask/summary counts are rejected.
    await expect(
      edit({
        expectedReviewRevision: 0,
        summary: "Quatre exemples de brouillon attendent maintenant votre décision.",
      }),
    ).rejects.toThrow(/ask.*summary/i);
    await expect(
      edit({
        expectedReviewRevision: 0,
        ask: "Examiner quatre exemples ?",
      }),
    ).rejects.toThrow(/summary.*ask/i);
    await expect(
      edit({
        expectedReviewRevision: 0,
        ask: "Examiner deux exemples ?",
        summary: "Quatre exemples de brouillon attendent maintenant votre décision.",
      }),
    ).rejects.toThrow(/scope mismatch/i);

    // Action stays untouched after all rejected attempts.
    expect(engine.store.actions.getAction(actionId)).toMatchObject({
      ask: "Examiner deux exemples ?",
      summary: "Deux exemples de brouillon attendent votre décision.",
    });

    // Updating ask and summary together with consistent counts succeeds (including container vs item nouns).
    await expect(
      edit({
        expectedReviewRevision: 0,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples de deux rapports attendent maintenant votre décision.",
      }),
    ).resolves.toMatchObject({ actionId, reviewRevision: 1 });

    // Once revised, omitting expectedReviewRevision or reusing revision 0 is rejected.
    await expect(
      edit({
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples mis à jour après contrôle des sources.",
      }),
    ).rejects.toThrow(/expectedReviewRevision/i);
    await expect(
      edit({
        expectedReviewRevision: 0,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples mis à jour après contrôle des sources.",
      }),
    ).rejects.toThrow(/review changed/i);

    // Replacing scope at the same count still advances reviewRevision and invalidates prior user submissions.
    const rev1 = engine.store.actions.getAction(actionId)!;
    await expect(
      edit({
        expectedReviewRevision: 1,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples d'un autre module remplacent la liste initiale.",
      }),
    ).resolves.toMatchObject({ actionId, reviewRevision: 2 });

    const user = {
      sessionId: "test",
      subject: "user",
      scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    };
    await expect(
      engine.handleRpc(user, ECHO_RPC_METHODS.actionsResolve, {
        mutationId: "stale-same-count",
        actionId,
        resolution: { optionId: "keep" },
        expectedReviewRevision: 1,
        expectedDecision: reportDecisionContext(rev1),
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    // Authored input also enforces scope consistency and revision safety once revised.
    const { actionId: inputId } = (await engine.mcpServer.callTool(binding, "echo_create_action", {
      kind: "input",
      ask: "Validate two tasks?",
      summary: "Two migration tasks await confirmation before scheduling.",
      options: changed.options,
    })) as { actionId: ActionId };
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: inputId,
        summary: "Four migration tasks now await confirmation before scheduling.",
      }),
    ).rejects.toThrow(/scope mismatch/i);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: inputId,
        summary: "Two migration tasks are verified and ready for scheduling.",
      }),
    ).resolves.toMatchObject({ actionId: inputId, reviewRevision: 1 });
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: inputId,
        summary: "Two migration tasks passed a second check before scheduling.",
      }),
    ).rejects.toThrow(/expectedReviewRevision/i);
    await expect(
      engine.mcpServer.callTool(binding, "echo_update_action", {
        actionId: inputId,
        expectedReviewRevision: 1,
        summary: "Two migration tasks passed a second check before scheduling.",
      }),
    ).resolves.toMatchObject({ actionId: inputId, reviewRevision: 2 });

    // Concurrent revision while loading evidenceRefs is rejected atomically.
    const concurrentSpy = vi.spyOn(engine.evidence, "resolve").mockImplementationOnce(async () => {
      const current = engine.store.actions.getAction(actionId)!;
      engine.store.actions.updateAction("test", { ...current, reviewRevision: 3 });
      return [];
    });
    await expect(
      edit({
        expectedReviewRevision: 2,
        ask: "Examiner quatre exemples ?",
        summary: "Quatre exemples vérifiés avec preuve jointe.",
        evidenceRefs: [],
      }),
    ).rejects.toThrow(/review changed/i);
    expect(concurrentSpy).toHaveBeenCalledOnce();
    expect(engine.store.actions.getAction(actionId)?.reviewRevision).toBe(3);
  });
});
