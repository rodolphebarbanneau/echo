import { describe, expect, it } from "vite-plus/test";
import { cleanSummary, parseWorkerReport } from "./WorkerReport.ts";

describe("Worker reports", () => {
  it("retains work and dependencies in historical v1 reports with repetitive copy", () => {
    const legacy = {
      version: 1,
      outcome: "partial",
      summary: "Which format?",
      changes: [{ text: "Prepared a draft", evidenceKeys: [] }],
      evidence: [],
      verification: [],
      decisions: [
        {
          key: "format",
          question: "Which format?",
          options: [{ key: "pdf", label: "PDF" }],
          recommendation: { optionKey: "pdf", rationale: "PDF" },
          allowCustom: true,
          evidenceKeys: [],
        },
      ],
      blockers: [{ key: "review", text: "Awaiting review", evidenceKeys: [] }],
      nextSteps: [
        {
          key: "export",
          text: "Export the draft",
          evidenceKeys: [],
          dependsOn: ["format", "review"],
        },
      ],
    };
    for (const result of [
      parseWorkerReport("", "completed", false, legacy),
      parseWorkerReport("```echo-report\n" + JSON.stringify(legacy) + "\n```", "completed"),
    ]) {
      expect(result.report).toMatchObject({
        structured: true,
        inconsistent: false,
        changes: ["Prepared a draft"],
      });
      const [decision, blocker, task] = result.items;
      expect(decision?.kind).toBe("decision");
      expect(blocker?.kind).toBe("blocker");
      expect(task).toMatchObject({ kind: "task", dependsOn: [decision?.id, blocker?.id] });
    }
  });
  it("extracts multiple questions, open tasks and blockers while skipping quotes and code", () => {
    const result = parseWorkerReport(
      [
        "Tests passed, should we use JSON? Which region should go first?",
        "Faut-il publier ce soir ?",
        "> Should we trust this example?",
        "```ts",
        "Should this be skipped?",
        "```",
        "### Next steps",
        "- [x] Already done",
        "- [ ] Verify desktop",
        "- Audit mobile",
        "",
        "Blocked on access",
      ].join("\n"),
      "completed",
    );
    expect(result.items.map((item) => item.kind)).toEqual([
      "decision",
      "decision",
      "decision",
      "task",
      "task",
      "blocker",
      "review",
    ]);
    expect(result.report.structured).toBe(false);
  });

  it("keeps check and execution authority outside model output, bounds items and redacts credentials", () => {
    const report = {
      outcome: "completed",
      runId: "fake",
      summary: "echo_session_aabbccddeeff",
      decisions: [{ question: "Release?", options: ["Yes", "Yes", "No"], effect: "merge" }],
      nextSteps: Array.from({ length: 50 }, (_, i) => "Item " + i),
    };
    const result = parseWorkerReport(
      "```echo-report\n" + JSON.stringify(report) + "\n```",
      "failed",
    );
    expect(result.report).toMatchObject({
      outcome: "failed",
      structured: false,
      truncated: true,
      inconsistent: true,
    });
    expect(result.items[0]).toMatchObject({
      id: expect.stringMatching(/^item_/u),
      kind: "decision",
      text: "Release?",
      options: ["Yes", "No"],
    });
    expect(result.items).toHaveLength(33);
    expect(result.items.at(-1)?.text).toContain("remaining output");
    expect(JSON.stringify(result)).not.toContain("fake");
    expect(JSON.stringify(result)).not.toContain("echo_session_");
  });

  it("keeps actionable prose beside empty, malformed and contradictory structured output", () => {
    const native = {
      version: 1,
      outcome: "completed",
      summary: "Done",
      changes: [],
      evidence: [],
      verification: [],
      nextSteps: [],
      decisions: [],
      blockers: [],
    };
    for (const input of [{}, { version: 1, decisions: [{ question: "Which account?" }] }, native]) {
      const { items, report } = parseWorkerReport(
        "Should we migrate? No. Add coverage. Which account?",
        "completed",
        false,
        input,
      );
      expect(report.inconsistent).toBe(true);
      expect(items.filter((i) => i.kind === "decision").map((i) => i.text)).toEqual([
        "Which account?",
      ]);
      expect(items.filter((i) => i.kind === "task").map((i) => i.text)).toEqual(["Add coverage."]);
      expect(report.structured).toBe(input === native);
    }
    const invalid = parseWorkerReport("", "completed", false, {
      version: 1,
      decisions: [{ question: "Which account?" }],
    });
    expect(invalid.items[0]).toMatchObject({ kind: "review", text: "Which account?" });
  });

  it("retains native choices and dependencies across reordering and distinguishes changed choices", () => {
    const read = (labels: string[]) =>
      parseWorkerReport("Which region?", "completed", false, {
        version: 1,
        outcome: "partial",
        summary: "Awaiting region",
        changes: [],
        evidence: [],
        verification: [],
        blockers: [],
        decisions: [
          {
            key: "region",
            question: "Which region?",
            options: labels.map((label, i) => ({ key: "k" + i, label })),
            allowCustom: false,
            evidenceKeys: [],
          },
        ],
        nextSteps: [
          {
            key: "publish",
            text: "Deploy after approval",
            evidenceKeys: [],
            dependsOn: ["region"],
          },
        ],
      });
    const first = read(["Paris", "London"]);
    expect(first.report.channel).toBe("native");
    expect(first.items.filter((i) => i.kind === "decision")).toHaveLength(1);
    expect(first.items[0]?.allowCustom).toBe(false);
    expect(first.items[1]?.dependsOn).toEqual([first.items[0]?.id]);
    expect(read(["London", "Paris"]).items[0]?.id).toBe(first.items[0]?.id);
    expect(read(["Berlin", "Paris"]).items[0]?.id).not.toBe(first.items[0]?.id);
  });

  it("retains a review obligation on malformed, missing and partial results", () => {
    for (const text of ["", "```echo-report\ninvalid\n```", "x".repeat(16_010)]) {
      const result = parseWorkerReport(text, "completed");
      expect(result.report.structured).toBe(false);
      expect(result.items.at(-1)?.kind).toBe("review");
    }
  });

  it("truncates long summaries at sentence or word boundaries with an ellipsis while preserving nearby context", () => {
    const intro = "Le compte rendu présente la configuration. ".repeat(15);
    const q1 = "Quel format devons-nous utiliser ?";
    const q2 = "Quelle date devons-nous retenir ?";
    const q3 = "Quel canal souhaitez-vous choisir ?";
    const body = [
      intro.trimEnd(),
      `Le format détermine la compatibilité des fichiers. ${q1}`,
      `La fenêtre de livraison ferme vendredi. ${q2}`,
      `Le canal public informe les partenaires. ${q3}`,
    ].join("\n");

    const parsed = parseWorkerReport(body, "completed");
    expect(parsed.report.summary.length).toBeLessThanOrEqual(550);
    expect(parsed.report.summary.isWellFormed()).toBe(true);
    expect(parsed.report.summary).toMatch(/configuration\. …$/u);
    expect(parsed.report.summary).not.toMatch(/\bconfig$/u);
    expect(parsed.report.truncated).toBe(false);

    const decisions = parsed.items.filter((i) => i.kind === "decision");
    expect(decisions.map((d) => d.text)).toEqual([q1, q2, q3]);
    expect(parsed.report.proseSource?.items?.[decisions[0]!.id]?.help).toContain(
      "Le format détermine la compatibilité des fichiers.",
    );
    expect(parsed.report.proseSource?.items?.[decisions[1]!.id]?.help).toBe(
      "La fenêtre de livraison ferme vendredi.",
    );
    expect(parsed.report.proseSource?.items?.[decisions[2]!.id]?.help).toBe(
      "Le canal public informe les partenaires.",
    );

    // Single long sentence snaps cleanly to a word boundary and trims trailing punctuation.
    const longClause =
      "Export configuration requires verifying compatibility across " +
      "legacy archive tools, audit viewers, partner spreadsheets, ".repeat(12) +
      "before final sign-off";
    const clauseSummary = cleanSummary(longClause, 550);
    expect(clauseSummary.length).toBeLessThanOrEqual(550);
    expect(clauseSummary.isWellFormed()).toBe(true);
    expect(clauseSummary).toMatch(/ …$/u);
    expect(clauseSummary).not.toMatch(/[,:;\u2013\u2014-] …$/u);
    const withoutMarker = clauseSummary.slice(0, -2);
    expect(longClause.startsWith(withoutMarker)).toBe(true);
    expect(/[\s,:;]/u.test(longClause[withoutMarker.length] ?? "")).toBe(true);

    // Legacy fenced report summaries longer than 550 chars also truncate cleanly without mid-word cuts.
    const fenced = parseWorkerReport(
      "```echo-report\n" +
        JSON.stringify({
          outcome: "completed",
          summary: intro + "Dernière vérification effectuée.",
          changes: [],
          verification: [],
          evidence: [],
          decisions: [],
          blockers: [],
          nextSteps: [],
        }) +
        "\n```",
      "completed",
    );
    expect(fenced.report.structured).toBe(true);
    expect(fenced.report.summary.length).toBeLessThanOrEqual(550);
    expect(fenced.report.summary).toMatch(/configuration\. …$/u);

    // Unspaced surrogate-pair runs remain UTF-16 well-formed and signal truncation.
    const emojiSummary = cleanSummary("x".repeat(10) + "📄".repeat(300), 550);
    expect(emojiSummary.length).toBeLessThanOrEqual(550);
    expect(emojiSummary.isWellFormed()).toBe(true);
    expect(emojiSummary.endsWith("…")).toBe(true);

    // Short summaries remain verbatim without adding an ellipsis.
    expect(cleanSummary("Deux exemples prêts.", 550)).toBe("Deux exemples prêts.");
  });
});
