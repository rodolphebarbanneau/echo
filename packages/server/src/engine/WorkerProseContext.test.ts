import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentId, FleetEvent, FleetEventId, RunId, ThreadId } from "@echo/contracts";
import { fixture } from "./workerProse.fixture.ts";
import { itemKey } from "./WorkerReport.ts";
import { nowIso } from "../time.ts";

const intro = "Le compte rendu présente la configuration. ".repeat(15);
const question = "Which format should we use?";
const reason = "Le format détermine la compatibilité des fichiers.";

describe("plain text decision context", () => {
  it("keeps the nearby reason, consequence and next step in complete sentences", async () => {
    const { runBothPasses } = fixture();
    const source =
      intro + reason + " " + question + " Older readers cannot use XML. Verify the new export.";
    const { actions, sourcePreserved, saved } = await runBothPasses("reason", source);
    expect(sourcePreserved).toBe(source);
    expect(actions).toHaveLength(1);
    expect(actions[0]!.ask).toBe(question);
    expect(actions[0]!.summary).toContain(
      reason + " Older readers cannot use XML. Verify the new export.",
    );
    expect(actions[0]!.summary).toMatch(/^… /);
    expect(actions[0]!.summary.length).toBeLessThanOrEqual(550);
    expect(JSON.stringify(saved)).not.toContain("proseSource");
  });

  it("keeps the right explanation by each question without exposing redacted text", async () => {
    const { runBothPasses } = fixture();
    const second = "The price depends on the date.";
    const { actions } = await runBothPasses(
      "two",
      intro + reason + " " + question + "\n" + second + " Which date should we use?",
    );
    expect(actions[0]!.steps).toHaveLength(2);
    expect(actions[0]!.steps[0]!.help).toContain(reason);
    expect(actions[0]!.steps[0]!.help).not.toContain(second);
    expect(actions[0]!.steps[1]!.help).toBe(second);
    const { actions: minimal } = await runBothPasses("bare", "Which layout should we use?");
    expect(minimal[0]!.summary).toBe("");
    const { actions: hidden } = await runBothPasses(
      "hidden",
      "The code is [redacted]. Which template should we use?",
    );
    expect(hidden[0]!.summary).toBe("");
  });

  it("keeps trailing explanations on their own question, preserves shared lead-ins, and cleans dangling prefixes", async () => {
    const { runBothPasses } = fixture();

    // Finding 4a: Q1 trailing explanation before Q2 stays on Q1.
    const trailing = await runBothPasses(
      "trailing",
      "Which format should we use? Older readers cannot use XML.\n" +
        "Which date should we use? The deadline is Friday.",
    );
    expect(trailing.actions).toHaveLength(1);
    expect(trailing.actions[0]!.summary).toBe("");
    expect(trailing.actions[0]!.steps[0]!.help).toBe("Older readers cannot use XML.");
    expect(trailing.actions[0]!.steps[1]!.help).toBe("The deadline is Friday.");

    // Finding 4b: shared lead-in + numbered list + trailing task preserves shared summary.
    const sharedList = await runBothPasses(
      "shared-list",
      [
        "Export for customer North.",
        "1. Which format should we use?",
        "2. Which timezone should we use?",
        "3. Which language should we use?",
        "Review the export after choosing.",
      ].join("\n"),
    );
    expect(sharedList.actions).toHaveLength(1);
    expect(sharedList.actions[0]!.summary).toBe(
      "Export for customer North. Review the export after choosing.",
    );
    expect(sharedList.actions[0]!.steps.map((s) => s.help)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);

    // Shared lead-in + per-question reasons keeps both visible without duplication.
    const sharedAndOwn = await runBothPasses(
      "shared-and-own",
      [
        "Export for customer North.",
        "1. Which format should we use? Older readers cannot use XML.",
        "2. Which date should we use? The deadline is Friday.",
        "Review the export after choosing.",
      ].join("\n"),
    );
    expect(sharedAndOwn.actions).toHaveLength(1);
    expect(sharedAndOwn.actions[0]!.summary).toBe(
      "Export for customer North. Review the export after choosing.",
    );
    expect(sharedAndOwn.actions[0]!.steps[0]!.help).toBe("Older readers cannot use XML.");
    expect(sharedAndOwn.actions[0]!.steps[1]!.help).toBe("The deadline is Friday.");

    // Finding 12: dangling colon/separator trimmed on per-step help.
    const colonPrefix = await runBothPasses(
      "colon-prefix",
      "For North: Which format should we use?\nFor South: Which date should we use?",
    );
    expect(colonPrefix.actions[0]!.steps[0]!.help).toBe("For North");
    expect(colonPrefix.actions[0]!.steps[1]!.help).toBe("For South");

    // Finding 11: single >546-char sentence keeps a UTF-16-safe tail slice; duplicate adjacent sentences keep earlier context.
    const longSentence =
      "Export configuration for North requires compatibility across " +
      "legacy archive tools, audit viewers, and partner spreadsheets, ".repeat(10) +
      "before final sign-off.";
    const longSingle = await runBothPasses("long-single", longSentence + " " + question);
    expect(longSingle.actions[0]!.summary).toMatch(/^… /);
    expect(longSingle.actions[0]!.summary).toContain("before final sign-off.");
    expect(longSingle.actions[0]!.summary.length).toBeLessThanOrEqual(550);

    // Surrogate pair at the 546-char boundary never splits UTF-16 surrogates.
    const emojiLong = "x".repeat(50) + "📄".repeat(300) + " end.";
    const emojiSingle = await runBothPasses("emoji-single", emojiLong + " " + question);
    expect(emojiSingle.actions[0]!.summary).toMatch(/^… /);
    expect(emojiSingle.actions[0]!.summary).toContain("end.");
    expect(emojiSingle.actions[0]!.summary.isWellFormed()).toBe(true);

    // Multi-paragraph trailing explanations stay attached to their own question.
    const { runBothPasses: runParagraphs } = fixture();
    const paragraphs = await runParagraphs(
      "paragraphs",
      "Which format should we use?\nOlder readers cannot use XML.\n\nWhich date should we use?\nThe deadline is Friday.",
    );
    expect(paragraphs.actions[0]!.steps[0]!.help).toBe("Older readers cannot use XML.");
    expect(paragraphs.actions[0]!.steps[1]!.help).toBe("The deadline is Friday.");

    // Standalone lead-in line before bare Q1 + inline-reason Q2 stays shared.
    const { runBothPasses: runLead } = fixture();
    const standaloneLead = await runLead(
      "standalone-lead",
      "Export for customer North.\nWhich format should we use?\nThe deadline is Friday. Which date should we use?",
    );
    expect(standaloneLead.actions[0]!.summary).toBe("Export for customer North.");
    expect(standaloneLead.actions[0]!.steps[0]!.help).toBeUndefined();
    expect(standaloneLead.actions[0]!.steps[1]!.help).toBe("The deadline is Friday.");

    const dupAdjacent = await runBothPasses(
      "dup-adjacent",
      "Customer North needs strict encoding. Check passed. Check passed. Which encoding should we use?",
    );
    expect(dupAdjacent.actions[0]!.summary).toContain("Customer North needs strict encoding.");
  });

  it.each(["open", "resolved", "dismissed"] as const)(
    "never borrows a %s decision on a different file with the same long prefix",
    async (status) => {
      const { store, spaceId, inbox, runBothPasses, reopen } = fixture({ persistent: true });
      const report = (name: string) =>
        "📄 " +
        intro +
        "The export belongs to " +
        name +
        ". " +
        question +
        "\nReview the new export after choosing.";
      const north = (await runBothPasses("north", report("North"))).actions[0]!;
      if (status !== "open")
        store.actions.updateAction("test", {
          ...north,
          status,
          resolvedAt: nowIso(),
          resolvedBy: "user",
          resolution: status === "resolved" ? { note: "CSV" } : null,
        });
      const { actions, saved } = await runBothPasses("south", report("South"));
      expect(actions).toHaveLength(1);
      expect(actions[0]!.id).not.toBe(north.id);
      expect(actions[0]!.summary).toContain("South");
      const task = saved.items.find((item) => item.kind === "task")!;
      expect(task).toBeDefined();
      expect(() => inbox.operationSource(spaceId, "south", task.id)).toThrow();
      expect((await runBothPasses("southAgain", report("South"))).actions).toHaveLength(0);
      const restored = reopen();
      expect(restored.store.actions.getAction(actions[0]!.id)?.summary).toContain("South");
      expect(() => restored.inbox.operationSource(spaceId, "south", task.id)).toThrow();
    },
  );

  it("never reuses a structured or legacy Alpha 19 answer for a two-question prose report on a different target", async () => {
    const { store, spaceId, inbox, runBothPasses } = fixture();
    const northStructured = {
      version: 1,
      outcome: "partial",
      summary: "File North is ready for export.",
      changes: [],
      verification: [],
      evidence: [],
      blockers: [],
      nextSteps: [],
      decisions: [
        {
          key: "fmt",
          question,
          allowCustom: true,
          options: [],
          evidenceKeys: [],
        },
      ],
    };
    const north = (await runBothPasses("north-v1", "", northStructured)).actions[0]!;
    store.actions.updateAction("test", {
      ...north,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "CSV" },
    });

    const south = await runBothPasses(
      "south-2q",
      "File South needs a web-friendly format. Which format should we use?\n" +
        "The publication window closes Friday. Which date should we use?\n" +
        "Review File South after choosing.",
    );
    expect(south.actions).toHaveLength(1);
    expect(south.actions[0]!.id).not.toBe(north.id);
    expect(south.actions[0]!.steps).toHaveLength(2);
    expect(south.actions[0]!.steps[0]!.help).toBe("File South needs a web-friendly format.");
    expect(south.actions[0]!.steps[1]!.help).toBe("The publication window closes Friday.");
    const formatItem = south.saved.items.find((i) => i.text === question)!;
    expect(formatItem.disposition).toMatchObject({
      kind: "action",
      reference: south.actions[0]!.id,
    });
    const task = south.saved.items.find((i) => i.kind === "task")!;
    expect(() => inbox.operationSource(spaceId, "south-2q", task.id)).toThrow();

    // Structured report with short lead-in + prose report adding a fenced code block must not silently borrow.
    const structPrepared = (
      await runBothPasses("prep-v1", "", {
        ...northStructured,
        summary: "Prepared the export.",
        decisions: [
          {
            key: "enc",
            question: "Which encoding should we use?",
            allowCustom: true,
            options: [],
            evidenceKeys: [],
          },
        ],
      })
    ).actions[0]!;
    store.actions.updateAction("test", {
      ...structPrepared,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "UTF-8" },
    });
    const proseWithCode = await runBothPasses(
      "prep-code-south",
      'Prepared the export.\n```json\n{"file":"South"}\n```\nWhich encoding should we use?',
    );
    expect(proseWithCode.actions).toHaveLength(0);
    expect(
      proseWithCode.saved.items.find((i) => i.text === "Which encoding should we use?"),
    ).toMatchObject({ kind: "review", suggestedKind: "decision" });
  });

  it("stays conservative on persisted Alpha 19 reports without proseSource, code blocks, truncation, and redaction across cold reload", async () => {
    const { store, runBothPasses, reopen } = fixture({ persistent: true });

    // Alpha 19 row differing in plain text -> new Action for South.
    const a19Plain = (
      await runBothPasses(
        "a19-plain",
        "File North is ready for export. Which timezone should we use?",
      )
    ).actions[0]!;
    const stripProseSource = (id: string, mutate?: (obj: Record<string, unknown>) => void) => {
      const row = store.database.db
        .prepare("SELECT report_json FROM worker_result WHERE id=?")
        .get(id) as { report_json: string };
      const parsed = JSON.parse(row.report_json) as Record<string, unknown>;
      delete parsed.proseSource;
      mutate?.(parsed);
      store.database.db
        .prepare("UPDATE worker_result SET report_json=? WHERE id=?")
        .run(JSON.stringify(parsed), id);
    };
    stripProseSource("a19-plain");
    store.actions.updateAction("test", {
      ...a19Plain,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "UTC" },
    });
    const southPlain = await runBothPasses(
      "south-after-a19",
      "File South needs Pacific time. Which timezone should we use?\nDeadline is Tuesday. Which date should we use?",
    );
    expect(southPlain.actions).toHaveLength(1);
    expect(southPlain.actions[0]!.steps).toHaveLength(2);
    expect(
      southPlain.saved.items.find((i) => i.text === "Which timezone should we use?")?.disposition
        ?.reference,
    ).toBe(southPlain.actions[0]!.id);

    // Alpha 19 row differing only in fenced code block -> routed to review (never borrows North).
    const a19Code = (
      await runBothPasses(
        "a19-code",
        'Prepared the export:\n```json\n{"file":"North"}\n```\nWhich format should we use?',
      )
    ).actions[0]!;
    stripProseSource("a19-code");
    store.actions.updateAction("test", {
      ...a19Code,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "CSV" },
    });
    const southCode = await runBothPasses(
      "south-code",
      'Prepared the export:\n```json\n{"file":"South"}\n```\nWhich format should we use?',
    );
    expect(southCode.actions).toHaveLength(0);
    expect(southCode.saved.items.find((i) => i.text === question)).toMatchObject({
      kind: "review",
      suggestedKind: "decision",
    });

    // Alpha 19 row with truncated=true and [redacted] token -> bare echo routed to review (never borrows).
    const a19Redacted = (
      await runBothPasses(
        "a19-redacted",
        "Using ghp_north1234567890abcdef for export. Which channel should we use?",
      )
    ).actions[0]!;
    expect(a19Redacted.summary).toBe("");
    stripProseSource("a19-redacted", (obj) => {
      obj.actionContext = "Using [redacted] for export.";
      obj.truncated = true;
    });
    store.actions.updateAction("test", {
      ...a19Redacted,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "Email" },
    });
    const bareAfterRedacted = await runBothPasses(
      "bare-after-redacted",
      "Which channel should we use?",
    );
    expect(bareAfterRedacted.actions).toHaveLength(0);
    expect(
      bareAfterRedacted.saved.items.find((i) => i.text === "Which channel should we use?"),
    ).toMatchObject({
      kind: "review",
      suggestedKind: "decision",
    });

    // Cold reload preserves newly captured proseSource digests (fenced code distinction).
    const newCodeNorth = (
      await runBothPasses(
        "new-code-north",
        'Prepared the release:\n```json\n{"file":"North"}\n```\nWhich region should we use?',
      )
    ).actions[0]!;
    store.actions.updateAction("test", {
      ...newCodeNorth,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:02:00Z",
      resolution: { note: "EU" },
    });
    const reopened = reopen();
    const spaceId = reopened.store.listSpaces()[0]!.id;
    const rev = reopened.store.getThreadAssignment(
      "local" as EnvironmentId,
      "thread" as ThreadId,
    )!.revision;
    const send = (id: string, latestReply: string) => {
      const ev: FleetEvent = {
        environmentId: "local" as EnvironmentId,
        threadId: "thread" as ThreadId,
        type: "run_settled",
        runId: id as RunId,
        id: id as FleetEventId,
        dedupeKey: id,
        observedAt: "2026-03-01T00:03:00Z",
        processedAt: null,
        payload: { latestReply, status: "completed", spaceId, assignmentRevision: rev },
      };
      reopened.store.recordFleetEvent(ev);
      reopened.inbox.capture(spaceId, ev, "Guide work");
      return {
        saved: reopened.inbox.read(spaceId, id),
        actions: reopened.store.actions.listActions().filter((a) => a.sourceRef === id),
      };
    };
    const newCodeSouth = send(
      "new-code-south",
      'Prepared the release:\n```json\n{"file":"South"}\n```\nWhich region should we use?',
    );
    expect(newCodeSouth.actions).toHaveLength(1);
    expect(newCodeSouth.actions[0]!.id).not.toBe(newCodeNorth.id);
    const newCodeNorthAgain = send(
      "new-code-north-again",
      'Prepared the release:\n```json\n{"file":"North"}\n```\nWhich region should we use?',
    );
    expect(newCodeNorthAgain.actions).toHaveLength(0);
    expect(newCodeNorthAgain.saved.items[0]!.disposition).toMatchObject({
      kind: "action",
      reference: newCodeNorth.id,
    });
  });

  it("reuses identical subset questions while never borrowing a different target after a shared preamble", async () => {
    const { store, runBothPasses } = fixture();

    // Finding 7: 2-question prose -> 1-question subset repeat of Q1 reuses Q1.
    const pair = await runBothPasses(
      "pair",
      "File North needs CSV for legacy tools. Which format should we use?\n" +
        "Deadline is Friday. Which date should we use?",
    );
    expect(pair.actions).toHaveLength(1);
    const q1Id = pair.saved.items.find((i) => i.text === question)!.id;
    const q2Id = pair.saved.items.find((i) => i.text === "Which date should we use?")!.id;

    const subsetQ1 = await runBothPasses(
      "subset-q1",
      "File North needs CSV for legacy tools. Which format should we use?",
    );
    expect(subsetQ1.actions).toHaveLength(0);
    expect(subsetQ1.saved.items[0]!.disposition).toMatchObject({
      kind: "action",
      reference: pair.actions[0]!.id,
      stepId: q1Id,
    });

    // Partial update: Q1 unchanged, Q2 changed -> reuses Q1, opens single Action for changed Q2.
    const partialUpdate = await runBothPasses(
      "partial-update",
      "File North needs CSV for legacy tools. Which format should we use?\n" +
        "Deadline moved to Monday. Which date should we use?",
    );
    expect(partialUpdate.actions).toHaveLength(1);
    expect(partialUpdate.actions[0]!.ask).toBe("Which date should we use?");
    expect(partialUpdate.actions[0]!.summary).toBe("Deadline moved to Monday.");
    expect(partialUpdate.saved.items.find((i) => i.text === question)?.disposition).toMatchObject({
      kind: "action",
      reference: pair.actions[0]!.id,
      stepId: q1Id,
    });
    expect(
      partialUpdate.saved.items.find((i) => i.text === "Which date should we use?")?.disposition
        ?.reference,
    ).toBe(partialUpdate.actions[0]!.id);
    expect(q2Id).toBeTruthy();

    // Long shared preamble + 2-question list: identical subset reuses, different target NEVER borrows.
    const preamble = intro + "Customer North release batch.\n";
    const listNorth = await runBothPasses(
      "preamble-north",
      preamble +
        "1. File North needs UTF-8. Which encoding should we use?\n" +
        "2. Partner window closes Thursday. Which window should we use?",
    );
    expect(listNorth.actions).toHaveLength(1);
    store.actions.updateAction("test", {
      ...listNorth.actions[0]!,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: {
        answers: {
          [listNorth.actions[0]!.steps[0]!.id]: "UTF-8",
          [listNorth.actions[0]!.steps[1]!.id]: "Thursday",
        },
      },
    });

    const identicalSubset = await runBothPasses(
      "preamble-north-subset",
      preamble + "File North needs UTF-8. Which encoding should we use?",
    );
    expect(identicalSubset.actions).toHaveLength(0);
    expect(identicalSubset.saved.items[0]!.disposition).toMatchObject({
      kind: "action",
      reference: listNorth.actions[0]!.id,
      stepId: listNorth.actions[0]!.steps[0]!.id,
    });

    const differentTarget = await runBothPasses(
      "preamble-south-target",
      preamble + "File South needs Shift-JIS. Which encoding should we use?",
    );
    expect(differentTarget.actions).toHaveLength(1);
    expect(differentTarget.actions[0]!.id).not.toBe(listNorth.actions[0]!.id);
    expect(differentTarget.actions[0]!.summary).toContain("File South needs Shift-JIS.");
  });

  it.each(["resolved", "dismissed", "open", "snoozed"] as const)(
    "reviews a changed capture without attributing new context to a %s decision",
    async (status) => {
      const { store, spaceId, inbox, runBothPasses } = fixture();
      const environmentId = "local" as EnvironmentId;
      const threadId = "thread" as ThreadId;
      const partial = "Export for Alpha. Which compression should we use?";
      const complete = partial + " The client only supports zip. Review the export after choosing.";
      const capture = (revision: number, latestReply: string) => {
        const event: FleetEvent = {
          environmentId,
          threadId,
          type: "run_settled",
          runId: "compression" as RunId,
          id: ("capture-" + revision) as FleetEventId,
          dedupeKey: "capture-" + revision,
          observedAt: "2026-03-01T00:06:00Z",
          processedAt: null,
          payload: {
            latestReply,
            captureState: revision === 1 ? "truncated" : "complete",
            sourceRevision: revision,
            status: "completed",
            spaceId,
            assignmentRevision: store.getThreadAssignment(environmentId, threadId)!.revision,
          },
        };
        store.recordFleetEvent(event);
        inbox.capture(spaceId, event, "Guide work");
      };
      capture(1, partial);
      const original = store.actions.listActions()[0]!;
      const closed = status === "resolved" || status === "dismissed";
      store.actions.updateAction("test", {
        ...original,
        status,
        resolvedAt: closed ? nowIso() : null,
        resolvedBy: closed ? "user" : null,
        resolution: status === "resolved" ? { note: "gzip" } : null,
      });
      capture(2, complete);
      expect(store.actions.listActions()).toMatchObject([
        {
          id: original.id,
          summary: "Export for Alpha.",
          status: closed ? status : "expired",
          resolution: status === "resolved" ? { note: "gzip" } : null,
        },
      ]);
      const saved = inbox.read(spaceId, "capture-1");
      const pending = saved.items.find((item) => item.text === original.ask)!;
      expect(pending).toMatchObject({ kind: "review", suggestedKind: "decision" });
      expect(pending.disposition).toBeUndefined();
      const task = saved.items.find((item) => item.kind === "task")!;
      expect(task.dependsOn).toContain(pending.id);
      expect(() => inbox.operationSource(spaceId, saved.resultId, task.id)).toThrow();
      const repeat = await runBothPasses("repeat", complete);
      expect(repeat.actions).toHaveLength(1);
      expect(repeat.actions[0]!.id).not.toBe(original.id);
      expect(repeat.actions[0]!.summary).toContain("The client only supports zip.");
    },
  );

  it.each(["original", "replay"])(
    "retires an open group only when recapturing the changed form's own run (%s)",
    async (run) => {
      const { store, spaceId, inbox, runBothPasses } = fixture();
      const text = (client: string) =>
        `Export for ${client}. ${question}\nDeadline is Friday. Which date should we use?`;
      const group = (await runBothPasses("original", text("Alpha"))).actions[0]!;
      expect(group.steps).toHaveLength(2);
      if (run === "replay") {
        const replay = await runBothPasses(run, text("Alpha"));
        expect(replay.actions).toHaveLength(0);
      }
      const environmentId = "local" as EnvironmentId;
      const threadId = "thread" as ThreadId;
      const event: FleetEvent = {
        environmentId,
        threadId,
        type: "run_settled",
        runId: run as RunId,
        id: "changed" as FleetEventId,
        dedupeKey: "changed",
        observedAt: "2026-03-01T00:06:00Z",
        processedAt: null,
        payload: {
          latestReply: text("Beta"),
          sourceRevision: 1,
          status: "completed",
          spaceId,
          assignmentRevision: store.getThreadAssignment(environmentId, threadId)!.revision,
        },
      };
      store.recordFleetEvent(event);
      inbox.capture(spaceId, event, "Guide work");
      const { items } = inbox.read(spaceId, run);
      const changed = items.find((item) => item.text === question)!;
      const sibling = items.find((item) => item.text === "Which date should we use?")!;
      expect(changed).toMatchObject({
        kind: "review",
        suggestedKind: "decision",
        offset: text("Beta").indexOf(question),
      });
      expect(changed.disposition).toBeUndefined();
      if (run === "original") {
        expect(store.actions.getAction(group.id)?.status).toBe("expired");
        expect(sibling).toMatchObject({ kind: "review", suggestedKind: "decision" });
        expect(sibling.disposition).toBeUndefined();
      } else {
        expect(store.actions.getAction(group.id)?.status).toBe("open");
        expect(sibling.disposition?.reference).toBe(group.id);
      }
    },
  );

  it("uses nearby sentences and per-item identity for corrected and analysis-discovered decisions after a long intro", async () => {
    const { store, spaceId, inbox, runBothPasses } = fixture();

    // Finding 10a: inbox.correct() after a 15-sentence intro keeps nearby target sentence, not 550-char clipped prefix.
    const tailDecision = "Il convient de choisir le format d'export.";
    const northReply = intro + "Le fichier Nord est destiné aux outils anciens. " + tailDecision;
    const southReply = intro + "Le fichier Sud est destiné aux outils web. " + tailDecision;

    const northSaved = (await runBothPasses("corr-north", northReply)).saved;
    inbox.correct(
      spaceId,
      northSaved.resultId,
      northSaved.revision,
      "The user must pick the export format for Nord.",
      [{ kind: "decision", start: northReply.indexOf(tailDecision), end: northReply.length }],
    );
    const northAction = store.actions.listActions().find((a) => a.sourceRef === "corr-north")!;
    expect(northAction).toBeDefined();
    expect(northAction.summary).toMatch(/^… /);
    expect(northAction.summary).toContain("Le fichier Nord est destiné aux outils anciens.");
    expect(northAction.summary.endsWith("la config")).toBe(false);
    expect(northAction.summary.length).toBeLessThanOrEqual(550);
    store.actions.updateAction("test", {
      ...northAction,
      status: "resolved",
      resolvedBy: "user",
      resolvedAt: "2026-03-01T00:01:00Z",
      resolution: { note: "CSV" },
    });

    // Second corrected report with different target after the same long intro must NEVER borrow Nord.
    const southSaved = (await runBothPasses("corr-south", southReply)).saved;
    inbox.correct(
      spaceId,
      southSaved.resultId,
      southSaved.revision,
      "The user must pick the export format for Sud.",
      [{ kind: "decision", start: southReply.indexOf(tailDecision), end: southReply.length }],
    );
    const southAction = store.actions.listActions().find((a) => a.sourceRef === "corr-south")!;
    expect(southAction).toBeDefined();
    expect(southAction.id).not.toBe(northAction.id);
    expect(southAction.summary).toMatch(/^… /);
    expect(southAction.summary).toContain("Le fichier Sud est destiné aux outils web.");
    expect(southAction.summary.endsWith("la config")).toBe(false);
    expect(JSON.stringify(inbox.read(spaceId, "corr-south"))).not.toContain("proseSource");

    // Finding 10b: analysisResult-discovered decision after long intro also receives nearby context.
    const analysisDecision = "Le schéma d'export doit-il rester strict ?";
    const analysisReply =
      intro + "Le fichier Est exige une validation stricte. " + analysisDecision;
    const rev = store.getThreadAssignment("local" as EnvironmentId, "thread" as ThreadId)!.revision;
    const analysisEvent: FleetEvent = {
      environmentId: "local" as EnvironmentId,
      threadId: "thread" as ThreadId,
      type: "run_settled",
      runId: "ana-east" as RunId,
      id: "ana-east" as FleetEventId,
      dedupeKey: "ana-east",
      observedAt: "2026-03-01T00:05:00Z",
      processedAt: null,
      payload: {
        latestReply: analysisReply,
        status: "completed",
        spaceId,
        assignmentRevision: rev,
      },
    };
    store.recordFleetEvent(analysisEvent);
    inbox.capture(spaceId, analysisEvent, "Guide work");
    const offset = analysisReply.indexOf(analysisDecision);
    inbox.analysisResult(
      {
        kind: "analysis",
        source_id: "ana-east",
        space_id: spaceId,
        owner_revision: rev,
        attempts: 1,
        generation: 1,
      },
      analysisEvent,
      {
        version: "local-2",
        incomplete: false,
        cost: analysisReply.length,
        coverage: {
          sourceRevision: 0,
          length: analysisReply.length,
          covered: [{ start: offset, end: analysisReply.length }],
          omitted: [],
          submitted: [],
        },
        items: [
          {
            id: itemKey("decision", analysisDecision),
            kind: "decision",
            text: analysisDecision,
            origin: "analysis",
            offset,
          },
        ],
      },
    );
    const eastAction = store.actions.listActions().find((a) => a.sourceRef === "ana-east")!;
    expect(eastAction).toBeDefined();
    expect(eastAction.summary).toMatch(/^… /);
    expect(eastAction.summary).toContain("Le fichier Est exige une validation stricte.");
    expect(eastAction.summary.endsWith("la config")).toBe(false);
    expect(JSON.stringify(inbox.read(spaceId, "ana-east"))).not.toContain("proseSource");

    // Re-capture upgrading from truncated to complete refreshes proseSource for the run.
    const capTrunc: FleetEvent = {
      environmentId: "local" as EnvironmentId,
      threadId: "thread" as ThreadId,
      type: "run_settled",
      runId: "cap-run" as RunId,
      id: "cap-1" as FleetEventId,
      dedupeKey: "cap-1",
      observedAt: "2026-03-01T00:06:00Z",
      processedAt: null,
      payload: {
        latestReply: "Export for Alpha. Which compression should we use?",
        replyTruncated: true,
        captureState: "truncated",
        sourceRevision: 1,
        status: "completed",
        spaceId,
        assignmentRevision: rev,
      },
    };
    store.recordFleetEvent(capTrunc);
    inbox.capture(spaceId, capTrunc, "Guide work");
    const capComplete: FleetEvent = {
      ...capTrunc,
      id: "cap-2" as FleetEventId,
      dedupeKey: "cap-2",
      payload: {
        latestReply: "Export for Alpha. Which compression should we use?",
        replyTruncated: false,
        captureState: "complete",
        sourceRevision: 2,
        status: "completed",
        spaceId,
        assignmentRevision: rev,
      },
    };
    store.recordFleetEvent(capComplete);
    inbox.capture(spaceId, capComplete, "Guide work");
    const capAction = store.actions.listActions().find((a) => a.sourceRef === "cap-1")!;
    expect(capAction).toBeDefined();
    const capRepeat = await runBothPasses(
      "cap-repeat",
      "Export for Alpha. Which compression should we use?",
    );
    expect(capRepeat.actions).toHaveLength(0);
    expect(capRepeat.saved.items[0]!.disposition).toMatchObject({
      kind: "action",
      reference: capAction.id,
    });
  });
});
