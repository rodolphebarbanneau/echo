import { describe, expect, it } from "vite-plus/test";
import { fixture } from "./workerProse.fixture.ts";
import { proseLines } from "./WorkerReport.ts";

type Obligation = ["blocker" | "task" | "decision", string];

function table(header: string, ...rows: string[]) {
  const delimiter = header
    .split("|")
    .map(() => "---")
    .join(" | ");
  return [header, delimiter, ...rows].map((line) => `| ${line} |`).join("\n");
}

async function checkReport(reply: string, expected: Obligation[]) {
  const { runBothPasses, spaceId, reopen } = fixture({ persistent: true });
  const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses("run", reply);
  const { inbox } = reopen();
  const reloaded = inbox.read(spaceId, "run");
  for (const result of [parsed, analysis, saved, reloaded]) {
    expect(
      result.items.filter((item) => item.id !== "review").map((item) => [item.kind, item.text]),
      reply,
    ).toEqual(expected);
  }
  if (!expected.length) expect(actions).toEqual([]);
  expect(sourcePreserved).toBe(reply);
  let end = 0;
  for (const { offset, raw } of proseLines(reply)) {
    expect(offset).toBeGreaterThanOrEqual(end);
    end = offset + raw.length;
    expect(reply.slice(offset, end)).toBe(raw);
  }
}

describe("Operational dates and evaluation headers (#53)", () => {
  it.each([
    ["Cas | État | Date de livraison attendue", "Publication | Bloquée | Vendredi"],
    ["Case | Status | Expected delivery date", "Publication | Blocked | Friday"],
    ["Case | Status | Expected delivery", "Publication | Blocked | Friday"],
    ["Case | Status | Expected release", "Publication | Blocked | Friday"],
    ["Cas | État | Livraison attendue", "Publication | Bloquée | Vendredi"],
    ["Cas | État | Lancement attendu", "Publication | Bloquée | Vendredi"],
    ["Case | Status | Expected launch", "Publication | Blocked | Friday"],
    ["Case | Status | Expected availability", "Publication | Blocked | Friday"],
    ["Cas | État | Début attendu", "Publication | Bloquée | Vendredi"],
    ["Cas | État | Date de lancement attendue", "Publication | Bloquée | Vendredi"],
    ["Test case | Status | Expected ship date", "Publication | Blocked | Friday"],
    ["Cas de test | Statut | Date de sortie attendue", "Publication | Bloquée | Vendredi"],
    ["Case | Status | Expected date", "Publication | Blocked | Friday"],
    ["Cas | État | Date attendue", "Publication | Bloquée | Vendredi"],
    ["Module | Status | Expected delivery date", "Publication | Blocked | Friday"],
    ["Module | État | Date de livraison attendue", "Publication | Bloquée | Vendredi"],
  ])("retains a single current blocker in %s", async (header, row) => {
    const french = row.includes("Vendredi");
    const heading = french ? "État opérationnel" : "Operational status";
    const ready = french ? "Portail | Prêt | Jeudi" : "Portal | Ready | Thursday";
    await checkReport(`### ${heading}\n\n${table(header, row, ready)}`, [["blocker", row]]);
  });

  it("preserves independent work and questions in the same row as a blocker", async () => {
    const question = "Which account should we use?";
    const task = "Verify the deployment logs.";
    await checkReport(
      table(
        "Case | Status | Expected delivery date | Action",
        `Billing | Blocked | Friday | ${question}`,
        `Publication | Blocked | Monday | ${task}`,
        "Portal | Ready | Thursday | None",
      ),
      [
        ["blocker", "Billing | Blocked"],
        ["decision", question],
        ["blocker", "Publication | Blocked"],
        ["task", task],
      ],
    );
  });

  it("keeps explicitly scheduled work even without a dedicated status column", async () => {
    const task = "Verify the logs.";
    const decision = "Quel compte devons-nous utiliser ?";
    await checkReport(
      [
        table("Case | Action | Expected release date", `Publish | ${task} | Monday`),
        table("Cas | Décision | Date de livraison attendue", `Publier | ${decision} | Jeudi`),
        table(
          "Module | Blocker",
          "Deploy | None",
          "Blocked room | None",
          "Publication | No additional access required",
        ),
      ].join("\n\n"),
      [
        ["task", task],
        ["decision", decision],
      ],
    );
  });

  it("extracts work within a blocker cell without turning the explanation into another blocker", async () => {
    const ask = "Which fallback should we use?";
    const task = "Verify the deployment logs.";
    await checkReport(
      [
        table("Component | Blocker", `Payments | Server offline. ${ask}`),
        table("Case | Status | Details", `Portal | Blocked | Missing approval. ${task}`),
        table(
          "Module | Status | Blocker",
          "Publication | Ready | Blocked yesterday; fixed today. Which account should we use?",
        ),
      ].join("\n\n"),
      [
        ["blocker", "Server offline."],
        ["decision", ask],
        ["blocker", "Portal | Blocked | Missing approval."],
        ["task", task],
        ["decision", "Which account should we use?"],
      ],
    );
  });

  it("keeps a single safe source span for a status and its supporting details", async () => {
    await checkReport(
      [
        table(
          "Case | Status | Blocker | Action",
          "Portal | Blocked | Missing approval | Verify the logs.",
        ),
        table(
          "Case | Status | Details | Decision",
          "Payments | Blocked | Production access is missing | Which account should we use?",
        ),
        table(
          "Case | Expected delivery date | Status | Decision",
          "Billing | Friday | Blocked | Which route should we use?",
        ),
        table("Cas | État | Décision attendue", "API | Bloquée | Quel compte utiliser ?"),
        table(
          "Case | Status | Note",
          "Deploy | Blocked | Blocked by API outage. https://example.com/log",
        ),
        table(
          "Case | Status | Details",
          "Search | Blocked | Which index should we use? Waiting on ops.",
        ),
      ].join("\n\n"),
      [
        ["blocker", "Portal | Blocked | Missing approval"],
        ["task", "Verify the logs."],
        ["blocker", "Payments | Blocked | Production access is missing"],
        ["decision", "Which account should we use?"],
        ["blocker", "Billing | Friday | Blocked"],
        ["decision", "Which route should we use?"],
        ["blocker", "API | Bloquée"],
        ["decision", "Quel compte utiliser ?"],
        ["blocker", "Deploy | Blocked | Blocked by API outage."],
        ["blocker", "Search | Blocked"],
        ["decision", "Which index should we use?"],
      ],
    );
  });

  it("keeps explicit simulations, grading and expected answers out of work", async () => {
    const row = "Portal | Blocked | Friday | 4";
    await checkReport(
      [
        table("Simulated scenario | Status | Expected delivery date | Note", row),
        table("Test case | Status | Expected delivery date | Score", row),
        table("Cas | État | Date de livraison attendue | Note /5", "Portail | Bloqué | Jeudi | 4"),
        table("Case | Status | Expected response | Date", "Portal | Blocked | Try again | Friday"),
        table("Case | Status | Expected behavior", "Portal | Blocked | Try again"),
        table("Cas | État | Résultat attendu", "Portail | Bloqué | Réessayer"),
        table("Cas | État | Réponse attendue | Date", "Portail | Bloqué | Réessayer | Jeudi"),
        "## Fictional scenarios",
        table("Case | Status | Expected delivery date", "Billing | Blocked | Friday"),
      ].join("\n\n"),
      [],
    );
  });

  it.each([
    "Voici une grille d’évaluation fictive.",
    "Voici une grille d’évaluation fictive :",
    "An evaluation grid for a fictional scenario.",
  ])("limits %s to the example table", async (intro) => {
    const row = "Portail | Bloqué | Lundi";
    await checkReport(
      [
        intro,
        "",
        table("Libellé | Lisibilité", "salle bloquée | 4/5"),
        "",
        table("Cas | État | Lancement attendu", row, "API | Prête | Bloqué"),
      ].join("\n"),
      [["blocker", row]],
    );
  });
});

describe("Incident history outside completed Markdown rows", () => {
  it.each([
    "Blocked last week; fixed today.",
    "Blocked earlier this month by CI, resolved today.",
    "Previously blocked by CI; fixed today.",
    "The release was blocked last week; fixed today and ready for release.",
    "Bloquée la semaine dernière ; résolue aujourd’hui.",
    "La semaine dernière, la publication était bloquée. Résolue aujourd’hui.",
    "Bloquée ce matin ; corrigée depuis.",
    "Hier, bloqué par la CI ; résolu aujourd’hui.",
    "Bloqué depuis hier ; corrigé ce matin.",
  ])("does not revive %s or lose the next incident", async (history) => {
    const active = "Blocked by the database.";
    await checkReport(`${history} ${active}`, [["blocker", active]]);
  });

  it.each([
    ["Blocked yesterday by CI; still blocked today.", "still blocked today."],
    [
      "Blocked yesterday by CI and still blocked today.",
      "Blocked yesterday by CI and still blocked today.",
    ],
    ["Blocked yesterday; not fixed yet.", "Blocked yesterday; not fixed yet."],
    [
      "Blocked last week; fixed today, but now blocked by DNS.",
      "fixed today, but now blocked by DNS.",
    ],
    ["Bloqué depuis hier.", "Bloqué depuis hier."],
  ])("tracks one current incident in prose and plain tables for %s", async (details, current) => {
    const question = "Which region should we use?";
    for (const prefix of ["", "Module | Status | Details\nRelease | Ready | "])
      await checkReport(`${prefix}${details} ${question}`, [
        ["blocker", current],
        ["decision", question],
      ]);
  });
});

describe("Incident history on completed rows (#54)", () => {
  it.each([
    "Blocked yesterday; fixed today",
    "Bloquée hier ; résolue aujourd’hui",
    "Blocked yesterday;fixed today",
    "Blocked yesterday, fixed today",
    "Bloquée hier, résolue aujourd’hui",
    "Blocked yesterday. Fixed today.",
    "Bloquée hier. Résolue aujourd’hui.",
    "Blocked yesterday \u2014 fixed today",
    "Bloquée hier – corrigée aujourd'hui",
    "Blocked yesterday by CI; fixed today",
    "Blocked yesterday – resolved this morning",
    "Blocked yesterday – resolved by retry",
    "Bloquée hier, résolue ce matin",
  ])("does not revive %s", async (note) => {
    await checkReport(
      note.startsWith("Bloquée")
        ? table("Module | État | Détails", `Publication | Prête | ${note}`)
        : table("Module | Status | Details", `Publication | Ready | ${note}`),
      [],
    );
  });

  it("retains a blocked sibling, a later decision and a later task", async () => {
    const blocked = "Billing | Blocked | Missing approval";
    const question = "Which account should we use?";
    const task = "Review the logs.";
    await checkReport(
      table(
        "Module | Status | Details",
        "Publication | Ready | Blocked yesterday; fixed today",
        blocked,
        `API | Ready | **Blocked yesterday**; fixed today. ${question}`,
        `Portal | Ready | Bloqué hier ; résolu aujourd’hui. ${task}`,
      ),
      [
        ["blocker", blocked],
        ["decision", question],
        ["task", task],
      ],
    );
  });

  it("distinguishes a cleared blocker field from a current request for approval", async () => {
    const request = "Still waiting for your approval.";
    await checkReport(
      table(
        "Case | Status | Blocker | Note",
        "Portal | Ready | Blocked yesterday; fixed today | Tests passed",
        `API | Ready | None | Blocked yesterday. ${request}`,
      ),
      [["decision", request]],
    );
  });

  it.each([
    ["Blocked yesterday; still blocked today", "still blocked today"],
    ["Bloquée hier ; toujours bloquée aujourd’hui", "toujours bloquée aujourd’hui"],
    ["Blocked yesterday. Still blocked today.", "Still blocked today."],
    ["Blocked yesterday; still waiting for approval.", "still waiting for approval."],
    ["Blocked yesterday; not fixed yet.", "Blocked yesterday; not fixed yet."],
    ["Bloquée hier ; pas encore résolue.", "Bloquée hier ; pas encore résolue."],
    ["Blocked yesterday, not fixed.", "Blocked yesterday, not fixed."],
    ["Bloquée hier, non corrigée.", "Bloquée hier, non corrigée."],
    ["Blocked yesterday; no fix yet.", "Blocked yesterday; no fix yet."],
    ["Blocked yesterday; missing approval.", "Blocked yesterday; missing approval."],
    ["Bloquée hier ; en attente de validation.", "Bloquée hier ; en attente de validation."],
    ["Blocked by missing credentials.", "Blocked by missing credentials."],
    [
      "Blocked yesterday, fixed today. Now blocked by a new dependency.",
      "Now blocked by a new dependency.",
    ],
  ])("keeps currently unresolved work exactly once in %s", async (note, current) => {
    await checkReport(table("Module | Status | Details", `Publication | Ready | ${note}`), [
      ["blocker", current],
    ]);
  });
});
