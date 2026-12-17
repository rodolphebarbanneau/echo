import { afterEach, describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, FleetEvent, FleetEventId, RunId, ThreadId } from "@echo/contracts";
import { ChangeFeed } from "../api/ChangeFeed.ts";
import { OrchestrationDatabase } from "../persistence/OrchestrationDatabase.ts";
import { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import type { WakeDispatcher } from "./WakeDispatcher.ts";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { WorkerInbox } from "./WorkerInbox.ts";
import { workerProgress } from "./WorkerProgress.ts";
import { parseWorkerReport, proseLines } from "./WorkerReport.ts";

const databases: OrchestrationDatabase[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Operational requests beside examples and deliverables", () => {
  it.each([
    [
      "Draft PR is blocked waiting for your approval.",
      "Draft PR is blocked waiting for your approval.",
    ],
    ["Public release: should we deploy today?", "should we deploy today?"],
    ["Utilisateurs : faut-il migrer les anciens comptes ?", "faut-il migrer les anciens comptes ?"],
    [
      "Template migration: should we keep legacy placeholders?",
      "should we keep legacy placeholders?",
    ],
    [
      "Sample reader instructions:\n\nRead chapter 1.\n\nThe draft is ready for review.\nShould I send the draft?",
      "Should I send the draft?",
    ],
    [
      "Sample email:\n\nHi Alex,\nHow are you?\n\nWhich region should we deploy to?",
      "Which region should we deploy to?",
    ],
    [
      "## Interview questions\n\n1. How do you find the guide?\n\n---\n\nWhich format should we use for the guide?",
      "Which format should we use for the guide?",
    ],
    [
      "## Optional follow-ups\n\n- Translate into Spanish.\n\nShould I send the guide?",
      "Should I send the guide?",
    ],
  ])("preserves the work decision in %s", async (text, decision) => {
    const { saved, actions } = await fixture().runBothPasses("owner", text);
    expect(saved.items.filter((item) => item.kind === "decision").map((item) => item.text)).toEqual(
      [decision],
    );
    expect(actions.map((action) => action.ask)).toEqual([decision]);
  });
  it.each([
    "J’ai ajouté le libellé salle bloquée dans l’interface.",
    "Le cas de salle bloquée a bien été corrigé.",
    "Ajout de la gestion des comptes bloqués.",
    "Voici l’évaluation d’une maquette de réservation fictive.\n\n| Cas | Résultat | Commentaire |\n| --- | --- | --- |\n| salle bloquée | 4/5 | Clair |",
  ])("keeps descriptive mentions out of operational blockers in %s", async (text) => {
    const { saved, analysis } = await fixture().runBothPasses("description", text);
    for (const result of [saved, analysis])
      expect(result.items.filter((item) => item.kind === "blocker")).toEqual([]);
  });
  it.each([
    "Public API: blocked by missing credentials.",
    "Script failed: blocked by missing credentials.",
    "**Evaluation of a fictional booking mockup**\n| Simulated scenario | Readability |\n| --- | --- |\n| room blocked | 4/5 |\n\n**Operational status**\nPublication is blocked because the server is offline.",
  ])("retains a real blocker in %s", async (text) => {
    const { saved } = await fixture().runBothPasses("blocked", text);
    expect(saved.items.filter((item) => item.kind === "blocker").map((item) => item.text)).toEqual([
      text.split("\n").at(-1),
    ]);
  });
  it("preserves both the blocker and the owner question on a single row", async () => {
    const { saved } = await fixture().runBothPasses(
      "mixed",
      "| Component | Blocker | Decision |\n| --- | --- | --- |\n| Payments | Server is offline | Which fallback should we use? |",
    );
    expect(saved.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "blocker", text: "Server is offline" }),
        expect.objectContaining({ kind: "decision", text: "Which fallback should we use?" }),
      ]),
    );
  });
});

function fixture() {
  const database = new OrchestrationDatabase(":memory:");
  databases.push(database);
  const store = new OrchestrationStore(database, new ChangeFeed());
  const spaceId = store.createSpace({ actor: "test", name: "Prose", color: "#123" }).id;
  const environmentId = "local" as EnvironmentId;
  const threadId = "thread" as ThreadId;
  store.fleet.saveEnvironment("test", {
    environmentId,
    name: "Local",
    role: "worker",
    endpointUrl: "http://localhost",
    status: "connected",
    sessionSecretRef: "fixture",
    t3Version: null,
    scopes: ["orchestration:read", "orchestration:operate"],
    capabilities: [],
    versionWarning: null,
    lastSeenAt: null,
  });
  store.upsertManagedThread("test", {
    environmentId,
    threadId,
    spaceId,
    managed: true,
    launchedByEcho: true,
    purpose: "work",
    autoFollowUps: 0,
    reviewRound: 0,
  });
  const revision = store.getThreadAssignment(environmentId, threadId)!.revision;
  const inbox = new WorkerInbox(store, {
    hasEvent: () => false,
    enqueueWake: () => {},
  } as unknown as WakeDispatcher);

  async function runBothPasses(id: string, latestReply: string, nativeOutput?: unknown) {
    const parsed = parseWorkerReport(latestReply, "completed", false, nativeOutput);
    const event: FleetEvent = {
      environmentId,
      threadId,
      type: "run_settled",
      runId: id as RunId,
      id: id as FleetEventId,
      dedupeKey: id,
      observedAt: "2026-03-01T00:00:00Z",
      processedAt: null,
      payload: {
        latestReply,
        nativeOutput,
        status: "completed",
        spaceId,
        assignmentRevision: revision,
      },
    };
    store.recordFleetEvent(event);
    inbox.capture(spaceId, event, "Guide work");
    const analysis = await analyzeEvidence({
      spaceId,
      evidence: latestReply,
      signal: new AbortController().signal,
    });
    if (inbox.read(spaceId, id).analysis === "pending") {
      inbox.analysisResult(
        {
          kind: "analysis",
          source_id: id,
          space_id: spaceId,
          owner_revision: revision,
          attempts: 1,
          generation: 1,
        },
        event,
        analysis,
      );
    }
    const saved = inbox.read(spaceId, id);
    const actions = store.actions.listActions().filter((action) => action.sourceRef === id);
    const storedEvent = store.database.db
      .prepare("SELECT payload_json FROM fleet_event WHERE id=?")
      .get(id) as { payload_json: string } | undefined;
    return {
      parsed,
      analysis,
      saved,
      actions,
      sourcePreserved: storedEvent ? JSON.parse(storedEvent.payload_json).latestReply : undefined,
    };
  }

  return { store, spaceId, inbox, runBothPasses };
}

describe("Issue #20: document text, drafts and owner transitions across paragraphs", () => {
  it.each([
    {
      name: "with blank line after heading",
      reply: [
        "## Interview questions",
        "",
        "1. How do you find the guide?",
        "2. Choose a section to read first.",
        "",
        "For you: Should I send the guide for review?",
      ].join("\n"),
    },
    {
      name: "without blank line after heading",
      reply: [
        "## Interview questions",
        "1. How do you find the guide?",
        "2. Choose a section to read first.",
        "",
        "For you: Should I send the guide for review?",
      ].join("\n"),
    },
  ])("keeps interview lists out of Actions ($name)", async ({ reply }) => {
    const { runBothPasses } = fixture();
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
      "interview",
      reply,
    );
    expect(parsed.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Should I send the guide for review?",
    ]);
    expect(analysis.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Should I send the guide for review?",
    ]);
    expect(saved.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Should I send the guide for review?",
    ]);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      kind: "input",
      ask: "Should I send the guide for review?",
      summary: "",
      steps: [],
    });
    expect(JSON.stringify(actions)).not.toContain("How do you find the guide");
    expect(JSON.stringify(actions)).not.toContain("Choose a section to read first");
    expect(sourcePreserved).toBe(reply);
  });

  it("keeps multi-paragraph drafts, nested subheadings, quotes and declarative reader copy out of decisions in English and French", async () => {
    const { runBothPasses } = fixture();
    const english = [
      "I drafted the onboarding guide.",
      "",
      "## Draft guide for customers",
      "",
      "### Sample reader instructions",
      "",
      "Read the overview carefully.",
      "",
      "Publication requires your approval.",
      "Choose a section to read first.",
      "",
      "### Interview questions",
      "",
      "1. How do you find the guide?",
      "",
      "2. Which section do you prefer?",
      "",
      "### Draft email",
      "",
      "Hi Alex,",
      "",
      "Can I send you the updated proposal tomorrow?",
      "",
      "## Notes",
      'The onboarding copy reads: "Read step 1. Publication requires your approval."',
      "The guide states that publication requires your approval.",
      "",
      "For you: Should I send the guide for review?",
    ].join("\n");

    const en = await runBothPasses("en-mixed", english);
    expect(en.saved.items.filter((i) => i.kind !== "review").map((i) => [i.kind, i.text])).toEqual([
      ["decision", "Should I send the guide for review?"],
    ]);
    expect(en.actions).toHaveLength(1);
    expect(en.actions[0]?.ask).toBe("Should I send the guide for review?");
    expect(en.actions[0]?.summary).toContain("I drafted the onboarding guide.");
    expect(en.actions[0]?.summary).not.toContain("How do you find the guide");
    expect(en.actions[0]?.summary).not.toContain("Choose a section to read first");
    expect(en.actions[0]?.summary).not.toContain("Can I send you");
    expect(en.sourcePreserved).toBe(english);

    const french = [
      "J’ai rédigé le guide client.",
      "",
      "## Questions d’entretien",
      "",
      "1. Comment trouvez-vous le guide ?",
      "2. Choisissez une section à lire en premier.",
      "",
      "### Consignes pour le lecteur",
      "",
      "La publication nécessite votre accord.",
      "",
      "### Brouillon de courriel",
      "",
      "Bonjour Camille,",
      "",
      "Puis-je vous envoyer la proposition demain ?",
      "",
      "## Remarques",
      "Le guide indique « La publication nécessite votre validation. »",
      "Le guide précise que la publication dépend de votre accord.",
      "",
      "Pour vous : dois-je envoyer le guide pour relecture ?",
    ].join("\n");

    const fr = await runBothPasses("fr-mixed", french);
    expect(fr.saved.items.filter((i) => i.kind !== "review").map((i) => [i.kind, i.text])).toEqual([
      ["decision", "dois-je envoyer le guide pour relecture ?"],
    ]);
    expect(fr.actions).toHaveLength(1);
    expect(fr.actions[0]?.ask).toBe("dois-je envoyer le guide pour relecture ?");
    expect(fr.actions[0]?.summary).toContain("J’ai rédigé le guide client.");
    expect(fr.actions[0]?.summary).not.toContain("Comment trouvez-vous le guide");
    expect(fr.actions[0]?.summary).not.toContain("Choisissez une section");
    expect(fr.actions[0]?.summary).not.toContain("Puis-je vous envoyer");
    expect(fr.sourcePreserved).toBe(french);
  });

  it("handles colon-introduced draft blocks across blank lines while preserving blank-line send transitions", async () => {
    const { runBothPasses } = fixture();
    const colonDraft = [
      "Sample reader instructions:",
      "",
      "Read chapter one before editing.",
      "",
      "Publication requires your approval.",
      "",
      "Should I send the draft?",
    ].join("\n");

    const result = await runBothPasses("colon-draft", colonDraft);
    expect(result.saved.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Should I send the draft?",
    ]);
    expect(result.actions).toHaveLength(1);
    expect(result.actions[0]).toMatchObject({ ask: "Should I send the draft?", summary: "" });

    const exampleBlock = [
      "Example:",
      "",
      "Publication requires your approval.",
      "1. How do you find the guide?",
    ].join("\n");
    const ex = await runBothPasses("example-block", exampleBlock);
    expect(ex.saved.items.filter((i) => i.kind !== "review")).toEqual([]);
    expect(ex.actions).toEqual([]);
  });

  it("keeps optional offers after completion out of the Action queue while retaining ambiguous ones for review", async () => {
    const { runBothPasses } = fixture();
    const explicitOffers = [
      "All tests passed. Would you like me to help with anything else?",
      "The guide is complete. If you'd like, I can also translate it into Spanish.",
      "The guide is complete. Would you like me to also add a glossary?",
      "Le guide est terminé. Souhaitez-vous autre chose ?",
      "Tout est prêt. Si vous le souhaitez, voulez-vous que je prépare aussi une version courte ?",
      "## Optional follow-ups\n\nWould you like me to translate the guide?",
    ];
    for (const [index, reply] of explicitOffers.entries()) {
      const res = await runBothPasses("opt-" + index, reply);
      expect(
        res.saved.items.filter((i) => i.kind !== "review"),
        reply,
      ).toEqual([]);
      expect(res.actions, reply).toEqual([]);
    }

    const ambiguousEn = await runBothPasses(
      "ambiguous-en",
      "The guide is complete.\nWould you like me to draft a glossary?",
    );
    expect(ambiguousEn.actions).toEqual([]);
    expect(ambiguousEn.saved.items.filter((i) => i.kind === "decision")).toEqual([]);
    expect(
      ambiguousEn.analysis.items.some(
        (i) => i.kind === "review" && i.text === "Would you like me to draft a glossary?",
      ),
    ).toBe(true);

    const ambiguousFr = await runBothPasses(
      "ambiguous-fr",
      "Le guide est terminé.\nSouhaitez-vous que je prépare une version courte ?",
    );
    expect(ambiguousFr.actions).toEqual([]);
    expect(ambiguousFr.saved.items.filter((i) => i.kind === "decision")).toEqual([]);
    expect(
      ambiguousFr.analysis.items.some(
        (i) =>
          i.kind === "review" && i.text === "Souhaitez-vous que je prépare une version courte ?",
      ),
    ).toBe(true);
  });

  it("preserves genuine required approvals, private setup steps and structured draft review demotion", async () => {
    const { runBothPasses } = fixture();
    const approvalEn = await runBothPasses(
      "real-approval-en",
      [
        "## Interview questions",
        "",
        "1. How do you find the guide?",
        "",
        "## Release approval",
        "Publication requires your approval.",
      ].join("\n"),
    );
    expect(approvalEn.saved.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Publication requires your approval.",
    ]);
    expect(approvalEn.actions).toHaveLength(1);

    const approvalFr = await runBothPasses(
      "real-approval-fr",
      "La publication nécessite votre accord.",
    );
    expect(approvalFr.saved.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "La publication nécessite votre accord.",
    ]);
    expect(approvalFr.actions).toHaveLength(1);

    const privateStep = await runBothPasses(
      "private-step",
      [
        "## Interview questions",
        "",
        "1. How do you find the guide?",
        "",
        "## Access",
        "The vault requires sign-in before export.",
      ].join("\n"),
    );
    expect(privateStep.saved.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      "The vault requires sign-in before export.",
    ]);
    expect(privateStep.actions).toMatchObject([{ kind: "review" }]);

    const structuredDraft = await runBothPasses("structured-draft", "", {
      version: 1,
      outcome: "partial",
      summary: "Draft ready",
      changes: [],
      verification: [],
      evidence: [],
      blockers: [],
      nextSteps: [],
      decisions: [
        {
          key: "draft-q",
          question: "Interview questions: How do you find the guide?",
          allowCustom: true,
          options: [],
          evidenceKeys: [],
        },
      ],
    });
    expect(structuredDraft.actions).toEqual([]);
    expect(structuredDraft.saved.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "review",
          suggestedKind: "decision",
          text: "Interview questions: How do you find the guide?",
        }),
      ]),
    );
  });
});

describe("Issue #46: notes in operational status tables", () => {
  it.each([
    {
      heading: "État opérationnel",
      headers: ["Cas | Statut | Note", "Cas | Statut | Détail", "Module | Statut | Note"],
      blocked: "Publication | Bloquée | Serveur hors ligne",
      ready: "Publication | Prête | Serveur en ligne",
    },
    {
      heading: "Operational status",
      headers: ["Case | Status | Note", "Case | Status | Details", "Module | Status | Note"],
      blocked: "Publication | Blocked | Server offline",
      ready: "Publication | Ready | Server online",
    },
  ])("quotes only the actual blocker in $heading", async ({ heading, headers, blocked, ready }) => {
    const { runBothPasses } = fixture();
    let run = 0;
    for (const header of headers) {
      for (const gap of ["\n", "\n\n"]) {
        for (const row of [blocked, ready]) {
          const reply = `## ${heading}${gap}| ${header} |\n| --- | --- | --- |\n| ${row} |`;
          const { parsed, analysis, saved, sourcePreserved } = await runBothPasses(
            `status-${run++}`,
            reply,
          );
          for (const result of [parsed, analysis, saved]) {
            expect(
              result.items.filter((item) => item.kind === "blocker").map((item) => item.text),
              reply,
            ).toEqual(row === blocked ? [blocked] : []);
          }
          expect(sourcePreserved).toBe(reply);
        }
      }
    }
  });

  it("recognizes status and blocker columns after an unrelated scoring table", async () => {
    const reply = [
      "| Cas | Statut | Note sur 5 |",
      "| --- | --- | --- |",
      "| Salle | Bloquée | 4 |",
      "",
      "| **Cas** | **État** | **Note** |",
      "| --- | --- | --- |",
      "| Publication | Bloquée | Serveur hors ligne |",
      "",
      "| Case | Blocker | Note |",
      "| --- | --- | --- |",
      "| Billing | Missing account | Review tomorrow |",
    ].join("\n");
    const { parsed, analysis, saved, sourcePreserved } = await fixture().runBothPasses(
      "mixed",
      reply,
    );
    for (const result of [parsed, analysis, saved]) {
      expect(
        result.items.filter((item) => item.kind === "blocker").map((item) => item.text),
      ).toEqual([
        "Publication | Bloquée | Serveur hors ligne",
        "Billing | Missing account | Review tomorrow",
      ]);
    }
    expect(sourcePreserved).toBe(reply);
  });

  it.each([
    ["Test case | Status | Note", "Publication | `Blocked` | Server offline"],
    ["Cas de test | Statut | Note", "Publication | *Bloquée* | Serveur hors ligne"],
    ["Case | Status | Expected ETA", "Publication | ❌ Blocked | Unknown"],
    ["Cas | État | Note", "Publications | Bloquées | Serveur hors ligne"],
  ])("recognizes real status badges under %s", async (headers, row) => {
    const reply = `## Operational status\n| ${headers} |\n| --- | --- | --- |\n| ${row} |`;
    const { parsed, analysis, saved, sourcePreserved } = await fixture().runBothPasses(
      "badges",
      reply,
    );
    for (const result of [parsed, analysis, saved]) {
      expect(
        result.items.filter((item) => item.kind !== "review").map((item) => [item.kind, item.text]),
      ).toEqual([["blocker", row]]);
    }
    expect(sourcePreserved).toBe(reply);
  });

  it.each(["Decision confirmed", "Staging unblocked", "https://example.com/log"])(
    "keeps the safe blocker span when the note says %s",
    async (note) => {
      const reply = `| Case | Status | Note |\n| --- | --- | --- |\n| Publication | Blocked | ${note} |`;
      const { parsed, analysis, saved } = await fixture().runBothPasses("note", reply);
      for (const result of [parsed, analysis, saved]) {
        expect(
          result.items.filter((item) => item.kind === "blocker").map((item) => item.text),
        ).toEqual(["Publication | Blocked"]);
      }
    },
  );

  it("does not turn a ready row's subject or clear blocker field into work", async () => {
    const reply = [
      "| Case | Status | Blocker | Note |",
      "| --- | --- | --- | --- |",
      "| Blocked room screen | Ready | None | Tests passed |",
      "| Salle bloquée | Prêt | Aucun | OK |",
      "| Réservations bloquées | Résolues | Résolues | OK |",
      "| Publication | Terminées | Terminées | OK |",
    ].join("\n");
    const { parsed, analysis, saved } = await fixture().runBothPasses("ready", reply);
    for (const result of [parsed, analysis, saved]) {
      expect(result.items.filter((item) => item.kind !== "review")).toEqual([]);
    }
    expect(workerProgress({ outcome: "unverified", summary: reply })).toEqual(["tests passed"]);
  });

  it("keeps historical notes on ready rows out of both passes without losing new work", async () => {
    const reply = [
      "## Operational status",
      "| Case | Status | Note |",
      "| --- | --- | --- |",
      "| Publication | Ready | Blocked yesterday, fixed today |",
      "| Billing | Ready | Test passed |",
      "| Search | Ready | Review completed. Which region should we use? |",
      "| Portail | Prêt | Bloqué hier, résolu aujourd’hui |",
      "| Identity | Ready | Test passed. Review links. |",
    ].join("\n");
    const { parsed, analysis, saved, sourcePreserved } = await fixture().runBothPasses(
      "past",
      reply,
    );
    for (const result of [parsed, analysis, saved]) {
      expect(
        result.items.filter((item) => item.kind !== "review").map((item) => [item.kind, item.text]),
      ).toEqual([
        ["decision", "Which region should we use?"],
        ["task", "Review links."],
      ]);
    }
    expect(sourcePreserved).toBe(reply);
    expect(workerProgress({ outcome: "unverified", summary: reply })).toContain("test passed");
  });

  it("only treats the action field as an instruction in a Next steps table", async () => {
    const reply = [
      "## Next steps",
      "| Case | Status | Action |",
      "| --- | --- | --- |",
      "| Billing | Pending | Add regression tests |",
      "| Users | Ready | None |",
    ].join("\n");
    const { parsed, analysis, saved } = await fixture().runBothPasses("tasks", reply);
    for (const result of [parsed, analysis, saved]) {
      expect(
        result.items.filter((item) => item.kind !== "review").map((item) => [item.kind, item.text]),
      ).toEqual([["task", "Add regression tests"]]);
    }
  });

  it.each([
    "| Cas | Note |\n| --- | --- |\n| salle bloquée | 4/5 |",
    "| Cas | Statut | Note /5 |\n| --- | --- | --- |\n| Salle | Bloquée | 4 |",
    "| Simulated case | Status | Note |\n| --- | --- | --- |\n| Room | Blocked | 4/5 |",
    "| Test case | Status | Expected response |\n| --- | --- | --- |\n| Room | Blocked | Try again |",
    "| Cas de test | Statut | Réponse attendue |\n| --- | --- | --- |\n| Salle | Bloquée | Réessayer |",
    "## Fictional scenarios\n| Test case | Status | Note |\n| --- | --- | --- |\n| Room | Blocked | Try again |",
    "| Case | Status | Score |\n| --- | --- | --- |\n| Room | Blocked | 4/5 |",
    "## Grille d’évaluation\n| Cas | Statut | Note |\n| --- | --- | --- |\n| Salle | Bloquée | 4/5 |",
  ])("keeps scoring and simulated cases out of the queue in %s", async (reply) => {
    const { parsed, analysis, saved, actions } = await fixture().runBothPasses("rubric", reply);
    for (const result of [parsed, analysis, saved]) {
      expect(result.items.filter((item) => item.kind !== "review")).toEqual([]);
    }
    expect(actions).toEqual([]);
  });
});

describe("Issue #45: fictional evaluation tables vs operational status tables", () => {
  const frenchFictionalCompact = [
    "## Évaluation d’une maquette de réservation fictive",
    "| Scénario simulé | Lisibilité |",
    "| --- | --- |",
    "| salle bloquée | 4/5 |",
    "## Bilan",
    "Aucun blocage réel.",
  ].join("\n");

  const frenchFictionalSpaced = [
    "## Évaluation d’une maquette de réservation fictive",
    "",
    "| Scénario simulé | Lisibilité |",
    "| --- | --- |",
    "| salle bloquée | 4/5 |",
    "",
    "## Bilan",
    "Aucun blocage réel.",
  ].join("\n");

  const frenchNeutral = frenchFictionalCompact.replace("bloquée", "occupée");

  const frenchOperational = [
    "## État opérationnel",
    "La publication est bloquée car le serveur est hors ligne.",
  ].join("\n");

  const frenchMixed = [
    "## Évaluation d’une maquette de réservation fictive",
    "| Scénario simulé | Lisibilité |",
    "| --- | --- |",
    "| salle bloquée | 4/5 |",
    "## État opérationnel",
    "La publication est bloquée car le serveur est hors ligne.",
  ].join("\n");

  const englishFictionalCompact = [
    "## Evaluation of a fictional booking mockup",
    "| Simulated scenario | Readability |",
    "| --- | --- |",
    "| room blocked | 4/5 |",
    "## Summary",
    "No actual blocker.",
  ].join("\n");

  const englishFictionalSpaced = [
    "## Evaluation of a fictional booking mockup",
    "",
    "| Simulated scenario | Readability |",
    "| --- | --- |",
    "| room blocked | 4/5 |",
    "",
    "## Summary",
    "No actual blocker.",
  ].join("\n");

  const englishNeutral = englishFictionalCompact.replace("blocked", "occupied");

  const englishOperational = [
    "## Operational status",
    "Publication is blocked because the server is offline.",
  ].join("\n");

  const englishMixed = [
    "## Evaluation of a fictional booking mockup",
    "",
    "| Simulated scenario | Readability |",
    "| --- | --- |",
    "| room blocked | 4/5 |",
    "",
    "## Operational status",
    "Publication is blocked because the server is offline.",
  ].join("\n");

  it.each([
    ["french fictional compact", frenchFictionalCompact],
    ["french fictional with blank line", frenchFictionalSpaced],
    ["french neutral control", frenchNeutral],
    ["english fictional compact", englishFictionalCompact],
    ["english fictional with blank line", englishFictionalSpaced],
    ["english neutral control", englishNeutral],
    [
      "table-header-only fictional grid without fictional heading",
      "## Summary\n| Simulated scenario | Readability |\n| --- | --- |\n| room blocked | 4/5 |",
    ],
    [
      "bare french simulated table",
      "| Scénario simulé | Lisibilité |\n| --- | --- |\n| salle bloquée | 4/5 |",
    ],
  ])("turns %s into zero obligations and preserves source text", async (_label, reply) => {
    const { runBothPasses } = fixture();
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
      "fictional",
      reply,
    );
    expect(parsed.items.filter((i) => i.kind !== "review")).toEqual([]);
    expect(analysis.items).toEqual([]);
    expect(saved.items.filter((i) => i.kind !== "review")).toEqual([]);
    expect(actions).toEqual([]);
    expect(sourcePreserved).toBe(reply);
  });

  it.each([
    [
      "french standalone operational",
      frenchOperational,
      "La publication est bloquée car le serveur est hors ligne.",
    ],
    [
      "french mixed fictional + operational",
      frenchMixed,
      "La publication est bloquée car le serveur est hors ligne.",
    ],
    [
      "english standalone operational",
      englishOperational,
      "Publication is blocked because the server is offline.",
    ],
    [
      "english mixed fictional + operational",
      englishMixed,
      "Publication is blocked because the server is offline.",
    ],
  ])("retains exactly one operational blocker for %s", async (_label, reply, expectedQuote) => {
    const { runBothPasses } = fixture();
    const { saved, analysis, sourcePreserved } = await runBothPasses("mixed", reply);
    const blockers = saved.items.filter((i) => i.kind === "blocker");
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.text).toBe(expectedQuote);
    expect(analysis.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      expectedQuote,
    ]);
    expect(JSON.stringify(saved.items)).not.toContain("salle bloquée");
    expect(JSON.stringify(saved.items)).not.toContain("room blocked");
    expect(sourcePreserved).toBe(reply);
  });

  it("preserves genuine blockers, decisions and tasks in operational status tables without closing-sentence overrides", async () => {
    const { runBothPasses } = fixture();

    const enStatusTable = [
      "## Release status",
      "| Component | Status | Notes |",
      "| --- | --- | --- |",
      "| API | Ready | Tests passed |",
      "| Billing | Blocked | Production access is missing |",
      "",
      "## Summary",
      "No other blockers.",
    ].join("\n");
    const enStatus = await runBothPasses("en-status-table", enStatusTable);
    expect(enStatus.saved.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      "Billing | Blocked | Production access is missing",
    ]);

    const frStatusTable = [
      "## Évaluation d’une maquette de réservation fictive",
      "| Scénario simulé | Lisibilité |",
      "| --- | --- |",
      "| salle bloquée | 4/5 |",
      "",
      "## État opérationnel",
      "| Module | État | Détail |",
      "| --- | --- | --- |",
      "| Recherche | Prêt | Les tests passent |",
      "| Publication | Bloqué | Le serveur est hors ligne |",
    ].join("\n");
    const frStatus = await runBothPasses("fr-status-table", frStatusTable);
    expect(frStatus.saved.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      "Publication | Bloqué | Le serveur est hors ligne",
    ]);

    const blockerColTable = [
      "## Operational status",
      "| Service | Blocker |",
      "| --- | --- |",
      "| API | None |",
      "| Payments | Server is offline |",
    ].join("\n");
    const blockerCol = await runBothPasses("blocker-col", blockerColTable);
    expect(blockerCol.saved.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      "Payments | Server is offline",
    ]);

    const actionableTable = [
      "## Open items",
      "| Area | Status | Action |",
      "| --- | --- | --- |",
      "| Billing | Blocked | Which account should we use? |",
      "| Checkout | Pending | Add integration tests |",
    ].join("\n");
    const actionable = await runBothPasses("actionable-table", actionableTable);
    expect(actionable.saved.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      "Billing | Blocked",
    ]);
    expect(actionable.saved.items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
      "Which account should we use?",
    ]);
    expect(actionable.saved.items.filter((i) => i.kind === "task").map((i) => i.text)).toEqual([
      "Add integration tests",
    ]);
  });

  it("shares document context with workerProgress and keeps exact monotonic source spans", () => {
    const fictionalProgress = [
      "## Évaluation d’une maquette de réservation fictive",
      "| Scénario simulé | Résultat |",
      "| --- | --- |",
      "| réservation validée | Published the guide |",
    ].join("\n");
    expect(workerProgress({ outcome: "unverified", summary: fictionalProgress })).toEqual([]);

    const operationalProgress = [
      "## Operational status",
      "| Component | Status | Notes |",
      "| --- | --- | --- |",
      "| API | Ready | Tests passed |",
      "| Billing | Blocked | Production access is missing |",
    ].join("\n");
    expect(workerProgress({ outcome: "unverified", summary: operationalProgress })).toEqual([
      "tests passed",
    ]);

    const spanCheckText = [
      "## Interview questions",
      "",
      "1. How do you find the guide?",
      "",
      "## Open items",
      "| Area | Status | Action |",
      "| --- | --- | --- |",
      "| Billing | Blocked | Which account should we use? |",
      "| Checkout | Pending | Add integration tests |",
      "",
      "For you: Should I send the guide for review?",
    ].join("\n");
    const extracted = proseLines(spanCheckText);
    let prevEnd = 0;
    for (const entry of extracted) {
      expect(spanCheckText.slice(entry.offset, entry.offset + entry.raw.length)).toBe(entry.raw);
      expect(entry.offset).toBeGreaterThanOrEqual(prevEnd);
      prevEnd = entry.offset + entry.raw.length;
    }
  });
});
