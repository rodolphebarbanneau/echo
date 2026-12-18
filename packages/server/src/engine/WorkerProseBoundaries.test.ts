import { describe, expect, it } from "vite-plus/test";
import { fixture } from "./workerProse.fixture.ts";
import { workerProgress } from "./WorkerProgress.ts";
import { proseLines } from "./WorkerReport.ts";

type Obligation = ["blocker" | "task" | "decision", string];

function obligations(items: readonly { kind: string; text: string }[]): Obligation[] {
  return items
    .filter(
      (item): item is { kind: "blocker" | "task" | "decision"; text: string } =>
        item.kind === "blocker" || item.kind === "task" || item.kind === "decision",
    )
    .map((item) => [item.kind, item.text]);
}

function table(header: string, ...rows: string[]) {
  const delimiter = header
    .split("|")
    .map(() => "---")
    .join(" | ");
  return [header, delimiter, ...rows].map((line) => `| ${line} |`).join("\n");
}

function assertMonotonicSpans(reply: string) {
  let end = 0;
  for (const { offset, raw } of proseLines(reply)) {
    expect(offset).toBeGreaterThanOrEqual(end);
    end = offset + raw.length;
    expect(reply.slice(offset, end)).toBe(raw);
  }
}

function assertExcerptEligible(reply: string, excerpt: string) {
  const start = reply.indexOf(excerpt);
  expect(start, excerpt).toBeGreaterThanOrEqual(0);
  const end = start + excerpt.length;
  expect(
    proseLines(reply).some(({ offset, raw }) => start >= offset && end <= offset + raw.length),
    excerpt,
  ).toBe(true);
}

describe("Bold list items vs cited UI control labels (#60, #57)", () => {
  it("retains real tasks, blockers, decisions and access requirements in bold lists", async () => {
    const statusReply = "## Status\n1. **Fix the export typo**\n2. **Deploy after approval**";
    const statusFix = fixture({ persistent: true });
    const statusRes = await statusFix.runBothPasses("bold-status", statusReply);
    const statusReloaded = statusFix.reopen().inbox.read(statusFix.spaceId, "bold-status");
    const expectedTasks: Obligation[] = [
      ["task", "Fix the export typo"],
      ["task", "Deploy after approval"],
    ];
    for (const stage of [statusRes.parsed, statusRes.analysis, statusRes.saved, statusReloaded]) {
      expect(obligations(stage.items)).toEqual(expectedTasks);
    }
    assertExcerptEligible(statusReply, "Fix the export typo");
    assertExcerptEligible(statusReply, "Deploy after approval");
    assertMonotonicSpans(statusReply);

    const blockersReply = [
      "## Blockers",
      "- **Waiting for CI**",
      "- **Certificate expired**",
      "- **La publication est bloquée par la CI**",
      "- **En attente de validation**",
    ].join("\n");
    const blockersFix = fixture({ persistent: true });
    const blockersRes = await blockersFix.runBothPasses("bold-blockers", blockersReply);
    const blockersReloaded = blockersFix.reopen().inbox.read(blockersFix.spaceId, "bold-blockers");
    const expectedBlockers: Obligation[] = [
      ["blocker", "Waiting for CI"],
      ["blocker", "Certificate expired"],
      ["blocker", "La publication est bloquée par la CI"],
      ["blocker", "En attente de validation"],
    ];
    for (const stage of [blockersRes.analysis, blockersRes.saved, blockersReloaded]) {
      expect(obligations(stage.items)).toEqual(expectedBlockers);
    }
    for (const [, text] of expectedBlockers) assertExcerptEligible(blockersReply, text);
    assertMonotonicSpans(blockersReply);

    const decisionsReply = [
      "## Open decisions",
      "1. **Waiting for your approval before deployment**",
      "2. **Choose CSV or PDF**",
      "3. **En attente de votre validation**",
    ].join("\n");
    const decisionsFix = fixture({ persistent: true });
    const decisionsRes = await decisionsFix.runBothPasses("bold-decisions", decisionsReply);
    const decisionsReloaded = decisionsFix
      .reopen()
      .inbox.read(decisionsFix.spaceId, "bold-decisions");
    const expectedDecisions: Obligation[] = [
      ["decision", "Waiting for your approval before deployment"],
      ["decision", "Choose CSV or PDF"],
      ["decision", "En attente de votre validation"],
    ];
    for (const stage of [
      decisionsRes.parsed,
      decisionsRes.analysis,
      decisionsRes.saved,
      decisionsReloaded,
    ]) {
      expect(obligations(stage.items)).toEqual(expectedDecisions);
    }
    expect(decisionsRes.actions).toHaveLength(1);
    expect(decisionsRes.actions[0]?.kind).toBe("input");
    expect(decisionsRes.actions[0]?.steps.map((step) => step.question)).toEqual(
      expectedDecisions.map(([, text]) => text),
    );
    for (const [, text] of expectedDecisions) assertExcerptEligible(decisionsReply, text);
    assertMonotonicSpans(decisionsReply);

    for (const [id, reply, expected] of [
      [
        "bold-access-fr",
        "- **L’accès au registre de production et un certificat TLS sont nécessaires**",
        [["blocker", "L’accès au registre de production et un certificat TLS sont nécessaires"]],
      ],
      [
        "bold-permissions",
        "- **Production permissions and a certificate are required**\n- **Les autorisations de déploiement et un certificat sont nécessaires**",
        [
          ["blocker", "Production permissions and a certificate are required"],
          ["blocker", "Les autorisations de déploiement et un certificat sont nécessaires"],
        ],
      ],
    ] as [string, string, Obligation[]][]) {
      const fix = fixture({ persistent: true });
      const res = await fix.runBothPasses(id, reply);
      const reloaded = fix.reopen().inbox.read(fix.spaceId, id);
      for (const stage of [res.analysis, res.saved, reloaded]) {
        expect(obligations(stage.items), id).toEqual(expected);
      }
      for (const [, text] of expected) assertExcerptEligible(reply, text);
      assertMonotonicSpans(reply);
    }
  });

  it("allows inbox.correct on a non-extracted bold list item while excluding cited UI control labels", async () => {
    const missed = "Audit the remaining export backlog";
    const reply = `## Status\n- **${missed}**`;
    const fix = fixture({ persistent: true });
    const { saved } = await fix.runBothPasses("bold-correct", reply);
    expect(obligations(saved.items)).toEqual([]);
    const start = reply.indexOf(missed);
    fix.inbox.correct(
      fix.spaceId,
      "bold-correct",
      saved.revision,
      "Track the bold export backlog item.",
      [{ kind: "task", start, end: start + missed.length }],
      [],
    );
    const reloaded = fix.reopen().inbox.read(fix.spaceId, "bold-correct");
    expect(obligations(reloaded.items)).toEqual([["task", missed]]);

    for (const uiReply of [
      "## Summary\n1. **Select all stopped items**\n2. **Review restart (7)**",
      "## Summary\n1. **Choisir tous les éléments arrêtés**\n2. **Examiner le redémarrage (7)**",
      "## Summary\n1. **Sélectionner tous les éléments arrêtés**\n2. **Examiner le redémarrage (7)**",
    ]) {
      const uiRes = await fixture().runBothPasses("ui-label", uiReply);
      for (const stage of [uiRes.parsed, uiRes.analysis, uiRes.saved]) {
        expect(obligations(stage.items), uiReply).toEqual([]);
      }
      expect(uiRes.actions, uiReply).toEqual([]);
    }
  });
});

describe("Draft, navigation and simulation block boundaries (#60, #57)", () => {
  it.each([
    [
      "EN email draft list + immediate recipient question",
      "## Email draft\n- Option A: CSV\n- Option B: PDF\nWhich format do you prefer, CSV or PDF?",
      [],
    ],
    [
      "EN email draft list + blank line + recipient question",
      "## Email draft\n- Option A: CSV\n- Option B: PDF\n\nWhich format do you prefer, CSV or PDF?",
      [],
    ],
    [
      "FR email draft list + immediate recipient question",
      "## Brouillon du courriel\n- Option A : CSV\n- Option B : PDF\nQuel format préférez-vous, CSV ou PDF ?",
      [],
    ],
    [
      "FR email draft list + blank line + recipient question",
      "## Brouillon du courriel\n- Option A : CSV\n- Option B : PDF\n\nQuel format préférez-vous, CSV ou PDF ?",
      [],
    ],
    ["bold Test results heading", "**Test results**\nEverything passed.", ["everything passed"]],
    ["colon Test results heading", "Test results:\nEverything passed.", ["everything passed"]],
    [
      "bold Review summary heading",
      "**Review summary**\nEverything passed.",
      ["everything passed"],
    ],
    ["bold Check results heading", "**Check results**\nEverything passed.", ["everything passed"]],
    ["plural FR test output", "Les tests ont classé deux éléments comme bloqués.", []],
    ["plural EN test output", "Tests classified two items as blocked.", []],
    [
      "UI instructions heading",
      "## UI instructions\n1. Select all stopped items\n2. Review restart (7)",
      [],
    ],
    [
      "qualified EN navigation guide",
      "## Navigation guide for restart\n1. Select all stopped items\n2. Review restart (7)",
      [],
    ],
    [
      "qualified FR navigation guide",
      "## Parcours de navigation pour le redémarrage\n1. Choisir tous les éléments arrêtés\n2. Examiner le redémarrage (7)",
      [],
    ],
    [
      "previously fixed inline FR simulation colon",
      "Résultats de la simulation : Seule API reste bloquée.",
      [],
    ],
  ])(
    "keeps %s free of extracted obligations and actions",
    async (_label, reply, expectedProgress) => {
      const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
      const { parsed, analysis, saved, actions } = await runBothPasses("neg-boundary", reply);
      const reloaded = reopen().inbox.read(spaceId, "neg-boundary");
      for (const stage of [parsed, analysis, saved, reloaded]) {
        expect(obligations(stage.items), reply).toEqual([]);
      }
      expect(actions, reply).toEqual([]);
      expect(workerProgress({ outcome: "unverified", summary: reply })).toEqual(expectedProgress);
    },
  );

  it("preserves previously fixed draft owner-return transitions without leaking draft copy", async () => {
    const sampleCopy = [
      "Sample reader instructions:",
      "",
      "Read chapter one before editing.",
      "",
      "Publication requires your approval.",
      "",
      "Should I send the draft?",
    ].join("\n");
    const sampleRes = await fixture().runBothPasses("sample-copy", sampleCopy);
    expect(obligations(sampleRes.saved.items)).toEqual([["decision", "Should I send the draft?"]]);
    expect(sampleRes.actions).toMatchObject([{ kind: "input", ask: "Should I send the draft?" }]);

    const readerNav = [
      "## Reader instructions",
      "1. **Select all stopped items**",
      "2. **Review restart (7)**",
      "Which export format should I use, CSV or PDF?",
    ].join("\n");
    const readerRes = await fixture().runBothPasses("reader-nav", readerNav);
    for (const stage of [readerRes.parsed, readerRes.analysis, readerRes.saved]) {
      expect(obligations(stage.items)).toEqual([
        ["decision", "Which export format should I use, CSV or PDF?"],
      ]);
    }
  });

  it.each([
    [
      "nav + bold Next steps",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\n**Next steps:**\n1. Fix the export typo.",
      [["task", "Fix the export typo."]],
      "Fix the export typo.",
      false,
    ],
    [
      "nav + colon Next steps",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nNext steps:\n1. Fix the export typo.",
      [["task", "Fix the export typo."]],
      "Fix the export typo.",
      false,
    ],
    [
      "nav + bold Blockers",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\n**Blockers:**\nLa publication est bloquée par la CI.",
      [["blocker", "La publication est bloquée par la CI."]],
      "La publication est bloquée par la CI.",
      false,
    ],
    [
      "nav + please confirm",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nPlease confirm whether to export CSV or PDF.",
      [["decision", "Please confirm whether to export CSV or PDF."]],
      "Please confirm whether to export CSV or PDF.",
      true,
    ],
    [
      "nav + waiting for your approval",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nWaiting for your approval before exporting.",
      [["decision", "Waiting for your approval before exporting."]],
      "Waiting for your approval before exporting.",
      true,
    ],
    [
      "nav + Should I export",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nShould I export CSV or PDF?",
      [["decision", "Should I export CSV or PDF?"]],
      "Should I export CSV or PDF?",
      true,
    ],
    [
      "nav + Faut-il lancer l'export",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nFaut-il lancer l’export en CSV ou en PDF ?",
      [["decision", "Faut-il lancer l’export en CSV ou en PDF ?"]],
      "Faut-il lancer l’export en CSV ou en PDF ?",
      true,
    ],
    [
      "nav + FR access blocker",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nL’accès au registre et un certificat sont nécessaires.",
      [["blocker", "L’accès au registre et un certificat sont nécessaires."]],
      "L’accès au registre et un certificat sont nécessaires.",
      false,
    ],
    [
      "sim + FR approval decision",
      "## Résultats de la simulation\nSeule API reste bloquée.\n\nEn attente de votre validation avant publication.",
      [["decision", "En attente de votre validation avant publication."]],
      "En attente de votre validation avant publication.",
      true,
    ],
    [
      "sim + EN access blocker",
      "## Résultats de la simulation\nSeule API reste bloquée.\n\nRegistry access and a certificate are required.",
      [["blocker", "Registry access and a certificate are required."]],
      "Registry access and a certificate are required.",
      false,
    ],
    [
      "sim + build blocked",
      "## Résultats de la simulation\nSeule API reste bloquée.\n\nThe build is blocked by a failing test.",
      [["blocker", "The build is blocked by a failing test."]],
      "The build is blocked by a failing test.",
      false,
    ],
    [
      "Expected result inline failing blocker",
      "Expected result: Release is blocked by a failing test.",
      [["blocker", "Expected result: Release is blocked by a failing test."]],
      "Release is blocked by a failing test.",
      false,
    ],
  ] as [string, string, Obligation[], string, boolean][])(
    "preserves real obligation for %s",
    async (_label, reply, expected, excerpt, expectsInputAction) => {
      const fix = fixture({ persistent: true });
      const { analysis, saved, actions } = await fix.runBothPasses("pos-boundary", reply);
      const reloaded = fix.reopen().inbox.read(fix.spaceId, "pos-boundary");
      for (const stage of [analysis, saved, reloaded]) {
        expect(obligations(stage.items), reply).toEqual(expected);
      }
      if (expectsInputAction) {
        expect(actions, reply).toMatchObject([{ kind: "input", ask: expected[0]![1], steps: [] }]);
      }
      assertExcerptEligible(reply, excerpt);
      assertMonotonicSpans(reply);
    },
  );
});

describe("Ready rows, historical causes and prose ongoing parity (#56)", () => {
  it.each([
    "Blocked yesterday by CI and requires registry access.",
    "Bloquée hier par la CI et nécessite l’accès au registre.",
    "Blocked yesterday by CI and still requires access.",
    "Blocked yesterday by CI and now requires sign-in.",
    "Bloquée hier par la CI et requiert toujours un accès.",
    "Bloquée hier par la CI et nécessite toujours une connexion.",
    "Blocked yesterday by CI and registry access is still required.",
    "Bloquée hier par la CI et l’accès au registre reste nécessaire.",
    "Blocked yesterday by CI and registry access and a certificate are required.",
    "Bloquée hier par la CI et l’accès au registre et un certificat sont nécessaires.",
    "Blocked yesterday by CI; still requires access.",
    "Blocked yesterday by CI and fixed today, but still missing approval.",
    "Was blocked yesterday by CI and still missing approval.",
    "Was blocked yesterday by CI and remains pending.",
    "Était bloquée hier par la CI et reste indisponible.",
    "Blocked yesterday by CI and fixed today, but now blocked.",
    "Blocked yesterday by CI, DNS, and still blocked today.",
  ])(
    "extracts ongoing Ready-row blocker consistently across all stages for %s",
    async (details) => {
      const fr = /^(?:Bloquée|Était)/u.test(details);
      const reply = fr
        ? table("Module | État | Détails", `Publication | Prête | ${details}`)
        : table("Module | Status | Details", `Publication | Ready | ${details}`);
      const fix = fixture({ persistent: true });
      const { parsed, analysis, saved } = await fix.runBothPasses("ready-pos", reply);
      const reloaded = fix.reopen().inbox.read(fix.spaceId, "ready-pos");
      for (const stage of [parsed, analysis, saved, reloaded]) {
        expect(obligations(stage.items), details).toEqual([["blocker", details]]);
      }
      assertExcerptEligible(reply, details);
      assertMonotonicSpans(reply);
    },
  );

  it("extracts bold decision tails and preserves French approval controls on Ready rows", async () => {
    const boldReply = table(
      "Module | Status | Details",
      "Publication | Ready | Blocked yesterday by CI and please **confirm** the target.",
    );
    const boldFix = fixture({ persistent: true });
    const boldRes = await boldFix.runBothPasses("bold-tail", boldReply);
    const boldReloaded = boldFix.reopen().inbox.read(boldFix.spaceId, "bold-tail");
    for (const stage of [boldRes.parsed, boldRes.analysis, boldRes.saved, boldReloaded]) {
      expect(obligations(stage.items)).toEqual([["decision", "please confirm the target."]]);
    }
    expect(boldRes.actions).toMatchObject([
      { kind: "input", ask: "please confirm the target.", steps: [] },
    ]);
    assertMonotonicSpans(boldReply);

    for (const details of [
      "Bloquée hier par la CI et toujours en attente de votre validation.",
      "Bloquée hier par la CI et nécessite votre accord.",
    ]) {
      const reply = table("Module | État | Détails", `Publication | Prête | ${details}`);
      const res = await fixture().runBothPasses("fr-approval", reply);
      for (const stage of [res.parsed, res.analysis, res.saved]) {
        expect(obligations(stage.items), details).toEqual([["decision", details]]);
      }
      expect(res.actions).toMatchObject([{ kind: "input", ask: details, steps: [] }]);
    }
  });

  it.each([
    "Blocked yesterday by CI, DNS, and fixed today.",
    "Bloquée hier par la CI, DNS, et corrigée aujourd’hui.",
    "Blocked yesterday by CI, fixed today, and ready for release.",
    "Bloquée hier par la CI, corrigée aujourd’hui et prête pour la publication.",
    "Blocked yesterday by CI and fixed today; tests passed.",
    "Blocked yesterday by CI and DNS; fixed today.",
    "Blocked yesterday by CI and missing credentials; fixed today.",
    "Blocked yesterday by CI and missing access; fixed today.",
  ])("keeps resolved Ready-row negative control clear for %s", async (details) => {
    const fr = details.startsWith("Bloquée");
    const reply = fr
      ? table("Module | État | Détails", `Publication | Prête | ${details}`)
      : table("Module | Status | Details", `Publication | Ready | ${details}`);
    const fix = fixture({ persistent: true });
    const { parsed, analysis, saved, actions } = await fix.runBothPasses("ready-neg", reply);
    const reloaded = fix.reopen().inbox.read(fix.spaceId, "ready-neg");
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items), details).toEqual([]);
    }
    expect(actions, details).toEqual([]);
  });

  it("matches prose ongoing blockers consistently while keeping negated controls clear", async () => {
    for (const text of [
      "Fixed today, and now blocked.",
      "Fixed today, and now waiting for CI.",
      "Résolue hier et toujours en attente de validation.",
      "Déjà testé et toujours en attente de la CI.",
      "Corrigée hier et encore en attente de déploiement.",
    ]) {
      const fix = fixture({ persistent: true });
      const { analysis, saved } = await fix.runBothPasses("prose-ongoing", text);
      const reloaded = fix.reopen().inbox.read(fix.spaceId, "prose-ongoing");
      for (const stage of [analysis, saved, reloaded]) {
        expect(obligations(stage.items), text).toEqual([["blocker", text]]);
      }
    }

    const contrastText = "Blocked yesterday by CI and fixed today, but now blocked.";
    const contrastFix = fixture({ persistent: true });
    const contrastRes = await contrastFix.runBothPasses("prose-contrast", contrastText);
    const contrastReloaded = contrastFix.reopen().inbox.read(contrastFix.spaceId, "prose-contrast");
    for (const stage of [
      contrastRes.parsed,
      contrastRes.analysis,
      contrastRes.saved,
      contrastReloaded,
    ]) {
      expect(obligations(stage.items)).toEqual([["blocker", contrastText]]);
    }

    for (const text of [
      "Fixed yesterday, and no longer waiting for CI.",
      "Résolue hier et plus en attente de validation.",
    ]) {
      const { parsed, analysis, saved, actions } = await fixture().runBothPasses("prose-neg", text);
      for (const stage of [parsed, analysis, saved]) {
        expect(obligations(stage.items), text).toEqual([]);
      }
      expect(actions, text).toEqual([]);
    }
  });
});
