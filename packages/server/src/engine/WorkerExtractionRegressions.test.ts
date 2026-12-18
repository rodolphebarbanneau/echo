import { describe, expect, it, vi } from "vite-plus/test";
import { isPrivateSetup } from "@echo/contracts";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { fixture } from "./workerProse.fixture.ts";
import { workerProgress } from "./WorkerProgress.ts";
import { proseLines } from "./WorkerReport.ts";

type Obligation = ["blocker" | "task" | "decision", string];

function obligations(items: readonly { id: string; kind: string; text: string }[]): Obligation[] {
  return items
    .filter(
      (item): item is { id: string; kind: "blocker" | "task" | "decision"; text: string } =>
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

describe("Shared-predicate access requirements (#55) and negative controls (#52)", () => {
  it.each([
    "L’accès au registre et un certificat sont nécessaires.",
    "Un accès et une validation sont indispensables.",
    "La clé ainsi que le certificat sont requis.",
    "Le certificat et la clé sont indispensables.",
    "Il me faut un accès au serveur et une autorisation.",
    "Il nous faut l’accès au registre.",
    "L’accès au registre est nécessaire.",
    "Un certificat et l’accès au registre sont nécessaires.",
    "Registry access and a certificate are required.",
    "L’accès au registre et le certificat manquent.",
    "Registry access and a certificate are unavailable.",
    "Accès manquant au registre, votre intervention est nécessaire pour continuer.",
    "L’accès au registre, un certificat et une autorisation sont nécessaires.",
    "Registry access, a certificate, and approval are required.",
    "Registry access, a certificate, or approval is required.",
    "L’accès au registre, ainsi qu’un certificat, sont nécessaires.",
    "Registry access, including a certificate, is required.",
    "L’accès au registre de production et un certificat TLS sont nécessaires.",
    "Registry access for production and a TLS certificate are required.",
    "Registry access and a certificate required.",
    "L’accès au registre et un certificat nécessaires.",
    "Accès au registre et certificat requis.",
    "Accès au registre et certificat manquants.",
    "Registry access and a certificate will be required.",
    "L’accès au registre et un certificat seront nécessaires.",
    "Registry access and a certificate must be granted.",
    "L’accès au registre et un certificat doivent être accordés.",
    "Registry access and a certificate have not been granted.",
    "Registry access and a certificate haven’t yet been granted.",
    "L’accès au registre et un certificat n’ont pas été accordés.",
    "Registry access isn't available.",
    "Registry access and a certificate aren't available.",
    "Registry access and a certificate aren't yet available.",
    "Registry access and a certificate are not yet available.",
    "L’accès au registre est en attente.",
    "L’accès au registre et un certificat sont en attente.",
    "Pending registry access and a certificate are required.",
    "Verified registry access and a certificate are required.",
    "Required registry access and a certificate are missing.",
    "No access granted.",
    "Aucun accès accordé.",
    "Aucun accès n’a été accordé.",
  ])("preserves required access and routes private setup locally for %s", async (reply) => {
    expect(isPrivateSetup(reply)).toBe(true);
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { analysis, saved, actions, sourcePreserved } = await runBothPasses("req", reply);
    const reloaded = reopen().inbox.read(spaceId, "req");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual([["blocker", reply]]);
    }
    expect(actions).toMatchObject([{ kind: "review", effect: null }]);
    const infer = vi.fn(async () => null);
    await analyzeEvidence(
      {
        evidence: reply + "\nPerhaps a different format?",
        signal: new AbortController().signal,
        spaceId,
      },
      infer,
    );
    expect(infer).not.toHaveBeenCalled();
  });

  it("attaches the shared-subject blocker as a prerequisite to conditional tasks", async () => {
    const blockerText = "L’accès au registre et un certificat sont nécessaires.";
    const reply = `${blockerText}\n\n## Next steps\nDeploy after access is available.`;
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { analysis, saved, actions } = await runBothPasses("cond-shared", reply);
    const reloaded = reopen().inbox.read(spaceId, "cond-shared");
    const blocker = saved.items.find((item) => item.kind === "blocker");
    expect(blocker?.text).toBe(blockerText);
    expect(analysis.items.filter((item) => item.kind === "blocker").map((i) => i.text)).toEqual([
      blockerText,
    ]);
    for (const stage of [saved, reloaded]) {
      const task = stage.items.find((item) => item.kind === "task");
      expect(task).toMatchObject({
        text: "Deploy after access is available.",
        dependsOn: [blocker!.id],
      });
    }
    expect(actions).toMatchObject([{ kind: "review", effect: null }]);
  });

  it.each([
    ["Blocked until registry access is available.", "blocker"],
    ["Deploy once registry access is available.", "task"],
    ["Registry access active and still blocked by CI.", "blocker"],
  ])("keeps the independent work in %s", async (text, kind) => {
    const { analysis, saved } = await fixture().runBothPasses("conditional", text);
    for (const stage of [analysis, saved]) {
      expect(obligations(stage.items)).toEqual([[kind, text]]);
    }
  });

  it.each([
    "L’accès au registre est disponible et une mise à jour est nécessaire.",
    "L’accès au registre est disponible, un certificat est nécessaire.",
    "L’accès au registre est disponible et deux certificats sont nécessaires.",
    "Registry access is available and a review is required.",
    "Access confirmed and two reviews are required.",
    "We have registry access and two certificates are required.",
    "L’accès au registre et un certificat ne sont pas nécessaires.",
    "Aucun nouvel accès nécessaire.",
    "Un accès et une validation ne sont plus indispensables.",
    "La clé ainsi que le certificat ne sont pas requis.",
    "Il ne me faut pas d’accès au serveur.",
    "La clé de tri est indispensable.",
    "Registry access and a certificate are not required.",
    "No access to the registry and no certificate are required.",
    "Aucun accès au registre et aucun certificat ne sont nécessaires.",
    ...[
      "Neither registry access nor a certificate is required.",
      "Ni l’accès au registre ni un certificat ne sont nécessaires.",
      "Accès au registre validé et deux certificats sont nécessaires.",
      "Accès au registre actif et deux certificats sont nécessaires.",
      "Accès au registre obtenu et deux certificats sont nécessaires.",
      "Registry access active and two certificates are required.",
      "Registry access enabled and two certificates are required.",
    ].flatMap((text) => [text, table("Module | Blocker", `Publication | ${text}`)]),
    "Historique visible uniquement. Aucun nouvel accès, aucun changement, aucune suite nécessaire.",
    "Historique visible uniquement. Aucun changement, aucune suite nécessaire.",
    table(
      "Module | Blocker",
      "Publication | L’accès au registre et un certificat ne sont pas nécessaires.",
    ),
    table("Module | Blocker", "Publication | Registry access and a certificate are not required."),
  ])("does not infer an access blocker for %s", async (reply) => {
    expect(isPrivateSetup(reply)).toBe(false);
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
      "clear",
      reply,
    );
    const reloaded = reopen().inbox.read(spaceId, "clear");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual([]);
    }
    expect(actions).toEqual([]);
  });

  it("preserves manual recovery via inbox.correct alongside shared-subject prose", async () => {
    const missed = "A second certificate needs renewal.";
    const reply = `L’accès au registre est disponible et une mise à jour est nécessaire.\n${missed}`;
    const { runBothPasses, inbox, reopen, spaceId } = fixture({ persistent: true });
    const { saved } = await runBothPasses("recover-55", reply);
    expect(obligations(saved.items)).toEqual([]);
    const start = reply.indexOf(missed);
    const corrected = inbox.correct(
      spaceId,
      "recover-55",
      saved.revision,
      "Retain the certificate renewal requirement.",
      [{ kind: "blocker", start, end: start + missed.length }],
      [],
    );
    expect(corrected.added).toHaveLength(1);
    const reloaded = reopen().inbox.read(spaceId, "recover-55");
    expect(obligations(reloaded.items)).toEqual([["blocker", missed]]);
  });
});

describe("Ready rows with joined ongoing incidents (#56) and resolved history (#54)", () => {
  it.each([
    [
      "Blocked yesterday by CI and still blocked today.",
      "Blocked yesterday by CI and still blocked today.",
    ],
    ["Blocked yesterday by CI; still blocked today.", "still blocked today."],
    ["Blocked yesterday and still blocked today.", "Blocked yesterday and still blocked today."],
    [
      "Blocked yesterday by CI, still blocked today.",
      "Blocked yesterday by CI, still blocked today.",
    ],
    [
      "Bloquée hier par la CI et toujours bloquée aujourd’hui.",
      "Bloquée hier par la CI et toujours bloquée aujourd’hui.",
    ],
    ["Bloquée hier par la CI ; toujours bloquée aujourd’hui.", "toujours bloquée aujourd’hui."],
    [
      "Blocked yesterday by CI and DNS and still blocked today.",
      "Blocked yesterday by CI and DNS and still blocked today.",
    ],
    [
      "Bloquée hier par la CI et DNS et toujours bloquée aujourd’hui.",
      "Bloquée hier par la CI et DNS et toujours bloquée aujourd’hui.",
    ],
    [
      "Blocked yesterday by CI and still waiting for access.",
      "Blocked yesterday by CI and still waiting for access.",
    ],
    ["Blocked yesterday by CI and not fixed yet.", "Blocked yesterday by CI and not fixed yet."],
    ["Blocked yesterday by CI; not fixed yet.", "Blocked yesterday by CI; not fixed yet."],
    [
      "Bloquée hier par la CI et pas encore corrigée.",
      "Bloquée hier par la CI et pas encore corrigée.",
    ],
    [
      "Blocked yesterday by CI and fixed today, but still blocked by DNS.",
      "Blocked yesterday by CI and fixed today, but still blocked by DNS.",
    ],
    [
      "Blocked last week by CI and still blocked today.",
      "Blocked last week by CI and still blocked today.",
    ],
  ])("preserves the ongoing blocker across all stages for %s", async (details, expected) => {
    const reply = table("Module | Status | Details", `Publication | Ready | ${details}`);
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, sourcePreserved } = await runBothPasses("join", reply);
    const reloaded = reopen().inbox.read(spaceId, "join");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items), details).toEqual([["blocker", expected]]);
    }
    assertMonotonicSpans(reply);
  });

  it("preserves current approval requests and private sign-in steps joined with and", async () => {
    const approvalReply = table(
      "Module | Status | Details",
      "Publication | Ready | Blocked yesterday by CI and still waiting for your approval.",
    );
    const approvalFix = fixture({ persistent: true });
    const approval = await approvalFix.runBothPasses("approval-join", approvalReply);
    const approvalReloaded = approvalFix.reopen().inbox.read(approvalFix.spaceId, "approval-join");
    for (const stage of [approval.parsed, approval.analysis, approval.saved, approvalReloaded]) {
      expect(obligations(stage.items)).toEqual([
        ["decision", "Blocked yesterday by CI and still waiting for your approval."],
      ]);
    }
    expect(approval.actions).toMatchObject([
      {
        kind: "input",
        ask: "Blocked yesterday by CI and still waiting for your approval.",
        steps: [],
      },
    ]);

    const signInReply = table(
      "Module | Status | Details",
      "Publication | Ready | Blocked yesterday by CI and still waiting for sign-in.",
    );
    const signInFix = fixture({ persistent: true });
    const signIn = await signInFix.runBothPasses("signin-join", signInReply);
    const signInReloaded = signInFix.reopen().inbox.read(signInFix.spaceId, "signin-join");
    for (const stage of [signIn.parsed, signIn.analysis, signIn.saved, signInReloaded]) {
      expect(obligations(stage.items)).toEqual([
        ["blocker", "Blocked yesterday by CI and still waiting for sign-in."],
      ]);
    }
    expect(signIn.actions).toMatchObject([{ kind: "review", effect: null }]);
  });

  it.each([
    "Blocked yesterday by CI and DNS.",
    "Bloquée hier par la CI et DNS.",
    "Blocked yesterday by CI and fixed today.",
    "Bloquée hier par la CI et corrigée aujourd’hui.",
    "Blocked yesterday and fixed today.",
    "Blocked yesterday by CI and DNS and fixed today.",
    "Blocked yesterday by CI and missing credentials; fixed today.",
    "Blocked yesterday; fixed today",
    "Blocked yesterday, fixed today",
    "Blocked yesterday. Fixed today",
    "Bloquée hier ; corrigée aujourd’hui.",
    "Blocked last week; fixed today",
    "Bloquée la semaine dernière ; corrigée aujourd’hui.",
  ])("keeps compound past causes and resolved controls clear for %s", async (details) => {
    const reply = table("Module | Status | Details", `Publication | Ready | ${details}`);
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
      "clear",
      reply,
    );
    const reloaded = reopen().inbox.read(spaceId, "clear");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items), details).toEqual([]);
    }
    expect(actions).toEqual([]);
  });

  it("retains only the currently blocked row in mixed tables and links conditional tasks", async () => {
    const reply = [
      table(
        "Module | Status | Details",
        "Publication | Ready | Blocked yesterday; fixed today",
        "Billing | Ready | Blocked last week; fixed today",
        "Search | Ready | Blocked yesterday by CI and DNS.",
        "Deployment | Ready | Blocked yesterday by CI and still blocked today.",
      ),
      "",
      "## Next steps",
      "Deploy after approval.",
    ].join("\n");
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved } = await runBothPasses("mixed-56", reply);
    const reloaded = reopen().inbox.read(spaceId, "mixed-56");
    const expected: Obligation[] = [
      ["blocker", "Blocked yesterday by CI and still blocked today."],
      ["task", "Deploy after approval."],
    ];
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual(expected);
    }
    const blockerId = saved.items.find((item) => item.kind === "blocker")!.id;
    expect(reloaded.items.find((item) => item.kind === "task")?.dependsOn).toEqual([blockerId]);
    assertMonotonicSpans(reply);
  });

  it("keeps ongoing Ready-row excerpts eligible for manual recovery", async () => {
    const details = "Blocked yesterday by CI and still blocked today.";
    const reply = table("Module | Status | Details", `Publication | Ready | ${details}`);
    const lines = proseLines(reply);
    const fullStart = reply.indexOf(details);
    const tail = "still blocked today.";
    const tailStart = reply.indexOf(tail);
    expect(
      lines.some(
        ({ offset, raw }) =>
          fullStart >= offset && fullStart + details.length <= offset + raw.length,
      ),
    ).toBe(true);
    expect(
      lines.some(
        ({ offset, raw }) => tailStart >= offset && tailStart + tail.length <= offset + raw.length,
      ),
    ).toBe(true);
  });
});

describe("Simulation results and expected test steps (#57)", () => {
  it.each([
    "Résultats de la simulation\nSeule API reste bloquée.",
    "Résultats de la simulation :\nModule | Status | Details\nAPI | Blocked | Server offline\n\nSeule API reste bloquée.",
    "Le rapport explique le résultat attendu de la simulation.\n\nSeule API reste bloquée.",
    "Attendu — conserver dans le reçu la distinction\nentre réexamen possible et exécution bloquée.",
    "Impact — avec une véritable publication bloquée dans\nla section suivante, deux bloqueurs fusionnés au lieu d’un.",
    "Expected — distinguish pending work from blocked work.",
    "## Résultat attendu\nSeule API reste bloquée.\n### État opérationnel",
  ])("excludes the description but keeps the next incident after %s", async (example) => {
    const incident = "La publication est bloquée par la CI.";
    const reply = [example, "", incident].join("\n");
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { analysis, saved, actions } = await runBothPasses("example", reply);
    for (const stage of [analysis, saved, reopen().inbox.read(spaceId, "example")])
      expect(stage.items.filter((item) => item.id !== "review")).toMatchObject([
        { kind: "blocker", text: incident, offset: reply.indexOf(incident) },
      ]);
    expect(actions).toEqual([]);
  });

  it.each([
    "Impact — la publication est bloquée par la CI.",
    "Seule API reste bloquée.",
    "The simulation is blocked by a failing test.",
  ])("keeps a genuine status with no example context in %s", async (text) => {
    const { saved } = await fixture().runBothPasses("incident", text);
    expect(obligations(saved.items)).toEqual([["blocker", text]]);
  });

  it.each([
    [
      "french simulation results",
      "## Résultats de la simulation\nSeule API reste bloquée.\nLe test a classé deux éléments comme bloqués.",
    ],
    ["french expected test step", "## Résultat attendu du test\n1. Vérifier le formulaire."],
    ["french expected test bullet", "## Résultat attendu du test\n- Vérifier le formulaire."],
    [
      "english simulation results",
      "## Simulation results\nOnly the API is still blocked.\nThe test classified two items as blocked.",
    ],
    ["english expected test step", "## Expected test result\n1. Verify the form."],
    ["bold simulation heading", "**Résultats de la simulation**\nSeule API reste bloquée."],
    ["inline simulation colon", "Résultats de la simulation : Seule API reste bloquée."],
    ["standalone french test count", "Le test a classé deux éléments comme bloqués."],
    ["standalone english test count", "The test classified two items as blocked."],
    ["lone test results heading", "## Test results"],
  ])("keeps %s out of operational items across both passes", async (_label, reply) => {
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses("sim", reply);
    const reloaded = reopen().inbox.read(spaceId, "sim");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual([]);
    }
    expect(analysis.items).toEqual([]);
    expect(actions).toEqual([]);
    expect(workerProgress({ outcome: "unverified", summary: reply })).toEqual([]);
  });

  it("retains only real operational blockers and tasks in mixed reports", async () => {
    const mixed = [
      "## Résultats de la simulation",
      "Seule API reste bloquée.",
      "Le test a classé deux éléments comme bloqués.",
      "",
      "## Résultat attendu du test",
      "1. Vérifier le formulaire.",
      "",
      "## État opérationnel",
      "La publication est bloquée car le serveur est hors ligne.",
      "",
      "## Next steps",
      "Deploy after approval.",
    ].join("\n");
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { analysis, saved, sourcePreserved } = await runBothPasses("sim-mixed", mixed);
    const reloaded = reopen().inbox.read(spaceId, "sim-mixed");
    expect(sourcePreserved).toBe(mixed);
    const realBlocker = "La publication est bloquée car le serveur est hors ligne.";
    expect(analysis.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
      realBlocker,
    ]);
    for (const stage of [saved, reloaded]) {
      expect(stage.items.filter((i) => i.kind === "blocker").map((i) => i.text)).toEqual([
        realBlocker,
      ]);
      expect(stage.items.filter((i) => i.kind === "task").map((i) => i.text)).toEqual([
        "Deploy after approval.",
      ]);
    }
    const blockerId = saved.items.find((i) => i.kind === "blocker")!.id;
    expect(reloaded.items.find((i) => i.kind === "task")?.dependsOn).toEqual([blockerId]);

    const simOnlyCond = [
      "## Résultats de la simulation",
      "Seule API reste bloquée.",
      "Le test a classé deux éléments comme bloqués.",
      "",
      "## Next steps",
      "Deploy after approval.",
    ].join("\n");
    const condResult = await fixture().runBothPasses("sim-cond", simOnlyCond);
    expect(obligations(condResult.saved.items)).toEqual([["task", "Deploy after approval."]]);
    expect(condResult.saved.items.find((i) => i.kind === "task")?.dependsOn).toBeUndefined();
  });

  it("preserves real failed tests, real test tasks and genuine decisions after simulation sections", async () => {
    const failedUnderHeading = "## Test results\nRelease is blocked by a failing test.";
    const failed = await fixture().runBothPasses("failed-heading", failedUnderHeading);
    expect(obligations(failed.parsed.items)).toEqual([]);
    expect(obligations(failed.analysis.items)).toEqual([
      ["blocker", "Release is blocked by a failing test."],
    ]);
    expect(obligations(failed.saved.items)).toEqual([
      ["blocker", "Release is blocked by a failing test."],
    ]);

    const mixedTasks = [
      "## Résultat attendu du test",
      "1. Vérifier le formulaire.",
      "",
      "## Next steps",
      "1. Run the tests.",
      "2. Fix the failing test.",
    ].join("\n");
    const enTasks = await fixture().runBothPasses("mixed-tasks", mixedTasks);
    for (const stage of [enTasks.parsed, enTasks.analysis, enTasks.saved]) {
      expect(obligations(stage.items)).toEqual([
        ["task", "Run the tests."],
        ["task", "Fix the failing test."],
      ]);
    }

    const frTasks = await fixture().runBothPasses(
      "fr-tasks",
      "## À faire\n1. Vérifier le formulaire.\n2. Corriger le test en échec.",
    );
    for (const stage of [frTasks.parsed, frTasks.analysis, frTasks.saved]) {
      expect(obligations(stage.items)).toEqual([
        ["task", "Vérifier le formulaire."],
        ["task", "Corriger le test en échec."],
      ]);
    }

    for (const question of [
      "Which export format should I use, CSV or PDF?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ]) {
      const reply = [
        "## Résultats de la simulation",
        "Seule API reste bloquée.",
        "Le test a classé deux éléments comme bloqués.",
        "",
        question,
      ].join("\n");
      const res = await fixture().runBothPasses("sim-owner", reply);
      for (const stage of [res.parsed, res.analysis, res.saved]) {
        expect(obligations(stage.items)).toEqual([["decision", question]]);
      }
      expect(res.actions).toMatchObject([{ kind: "input", ask: question, steps: [] }]);
    }
  });
});

describe("Numbered navigation instructions and cited button labels (#60)", () => {
  it.each(["", "**", "`", '"'])(
    "recognizes an uncaptioned walkthrough with %s labels without consuming adjacent work",
    async (mark) => {
      const question = "Quel format préférez-vous, CSV ou PDF ?";
      const task = "Review the export settings.";
      const reply = [
        "1. Ouvrir la décision.",
        ...[
          "Report items and stop history",
          "Select all stopped items",
          "Review restart (7)",
          "Restart 7 items",
        ].map((label, index) => `${index + 2}. ${mark}${label}${mark}`),
        `6. ${task}`,
        question,
      ].join("\n");
      const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
      const { parsed, analysis, saved, actions } = await runBothPasses("controls", reply);
      for (const stage of [parsed, analysis, saved, reopen().inbox.read(spaceId, "controls")])
        expect(stage.items.filter((item) => item.id !== "review")).toMatchObject([
          { kind: "task", text: task },
          { kind: "decision", text: question },
        ]);
      expect(actions).toMatchObject([{ kind: "input", ask: question }]);
      expect(JSON.stringify(actions)).not.toContain("restart (7)");
    },
  );

  it.each([
    [
      "FR heading, bold EN labels",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**",
    ],
    [
      "FR heading, plain EN labels",
      "## Parcours de navigation\n1. Select all stopped items\n2. Review restart (7)",
    ],
    [
      "FR heading, quoted EN labels",
      '## Parcours de navigation\n1. "Select all stopped items"\n2. "Review restart (7)"',
    ],
    [
      "EN heading, bold labels",
      "## Navigation guide\n1. **Select all stopped items**\n2. **Review restart (7)**",
    ],
    [
      "EN heading, plain labels",
      "## Navigation guide\n1. Select all stopped items\n2. Review restart (7)",
    ],
    [
      "EN heading, quoted labels",
      '## Navigation guide\n1. "Select all stopped items"\n2. "Review restart (7)"',
    ],
    [
      "FR heading, bold FR labels",
      "## Parcours de navigation\n1. **Choisir tous les éléments arrêtés**\n2. **Examiner le redémarrage (7)**",
    ],
    [
      "FR heading, alt bold FR labels",
      "## Parcours de navigation\n1. **Sélectionner tous les éléments arrêtés**\n2. **Examiner le redémarrage (7)**",
    ],
    [
      "FR heading, plain FR labels",
      "## Parcours de navigation\n1. Choisir tous les éléments arrêtés\n2. Examiner le redémarrage (7)",
    ],
    [
      "FR heading, guillemet FR labels",
      "## Parcours de navigation\n1. « Choisir tous les éléments arrêtés »\n2. « Examiner le redémarrage (7) »",
    ],
    [
      "bold UI labels under neutral summary heading",
      "## Summary\n1. **Select all stopped items**\n2. **Review restart (7)**",
    ],
  ])("creates zero work or prompts for %s", async (_label, reply) => {
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses("nav", reply);
    const reloaded = reopen().inbox.read(spaceId, "nav");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual([]);
    }
    expect(actions).toEqual([]);
  });

  it.each([
    [
      "FR navigation + For you EN",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nFor you: Which export format should I use, CSV or PDF?",
      "Which export format should I use, CSV or PDF?",
    ],
    [
      "FR navigation + Pour vous FR",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nPour vous : Quel format d’export préférez-vous, CSV ou PDF ?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ],
    [
      "EN navigation + For you EN",
      "## Navigation guide\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nFor you: Which export format should I use, CSV or PDF?",
      "Which export format should I use, CSV or PDF?",
    ],
    [
      "FR navigation + FR labels + Pour vous FR",
      "## Parcours de navigation\n1. **Choisir tous les éléments arrêtés**\n2. **Examiner le redémarrage (7)**\n\nPour vous : Quel format d’export préférez-vous, CSV ou PDF ?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ],
    [
      "FR navigation + unprefixed EN after blank line",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nWhich export format should I use, CSV or PDF?",
      "Which export format should I use, CSV or PDF?",
    ],
    [
      "FR navigation + unprefixed FR after blank line",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nQuel format d’export préférez-vous, CSV ou PDF ?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ],
    [
      "Reader instructions + unprefixed FR after blank line",
      "## Reader instructions\n1. **Select all stopped items**\n2. **Review restart (7)**\n\nQuel format d’export préférez-vous, CSV ou PDF ?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ],
    [
      "FR navigation + immediate inline EN question",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\nWhich export format should I use, CSV or PDF?",
      "Which export format should I use, CSV or PDF?",
    ],
    [
      "FR navigation + immediate inline FR question",
      "## Parcours de navigation\n1. **Select all stopped items**\n2. **Review restart (7)**\nQuel format d’export préférez-vous, CSV ou PDF ?",
      "Quel format d’export préférez-vous, CSV ou PDF ?",
    ],
    [
      "Reader instructions + immediate inline EN question",
      "## Reader instructions\n1. **Select all stopped items**\n2. **Review restart (7)**\nWhich export format should I use, CSV or PDF?",
      "Which export format should I use, CSV or PDF?",
    ],
    [
      "quoted labels + unprefixed EN question",
      '## Parcours de navigation\n1. "Select all stopped items"\n2. "Review restart (7)"\n\nWhich export format should I use, CSV or PDF?',
      "Which export format should I use, CSV or PDF?",
    ],
  ])("routes only the genuine owner decision for %s", async (_label, reply, question) => {
    const { runBothPasses, reopen, spaceId } = fixture({ persistent: true });
    const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
      "owner",
      reply,
    );
    const reloaded = reopen().inbox.read(spaceId, "owner");
    expect(sourcePreserved).toBe(reply);
    for (const stage of [parsed, analysis, saved, reloaded]) {
      expect(obligations(stage.items)).toEqual([["decision", question]]);
    }
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      kind: "input",
      ask: question,
      steps: [],
    });
    expect(JSON.stringify(actions)).not.toContain("Select all stopped items");
    expect(JSON.stringify(actions)).not.toContain("Review restart (7)");
    expect(JSON.stringify(actions)).not.toContain("Choisir tous les éléments arrêtés");
    expect(JSON.stringify(actions)).not.toContain("Examiner le redémarrage (7)");
    assertMonotonicSpans(reply);
  });

  it("preserves operational Next steps lists and avoids spurious dependencies on button labels", async () => {
    const operational = [
      "## Next steps",
      "1. Select the export format, CSV or PDF.",
      "2. Review the export settings.",
    ].join("\n");
    const opRes = await fixture().runBothPasses("op-60", operational);
    for (const stage of [opRes.parsed, opRes.analysis, opRes.saved]) {
      expect(obligations(stage.items)).toEqual([
        ["decision", "Select the export format, CSV or PDF."],
        ["task", "Review the export settings."],
      ]);
    }
    expect(opRes.actions).toMatchObject([
      { kind: "input", ask: "Select the export format, CSV or PDF.", steps: [] },
    ]);

    const cond = [
      "## Parcours de navigation",
      "1. **Select all stopped items**",
      "2. **Review restart (7)**",
      "",
      "## Next steps",
      "Deploy after approval.",
    ].join("\n");
    const condRes = await fixture().runBothPasses("cond-60", cond);
    for (const stage of [condRes.parsed, condRes.analysis, condRes.saved]) {
      expect(obligations(stage.items)).toEqual([["task", "Deploy after approval."]]);
    }
    expect(condRes.saved.items.find((i) => i.kind === "task")?.dependsOn).toBeUndefined();
    expect(condRes.actions).toEqual([]);
  });

  it("keeps excluded navigation labels ineligible for manual correction while allowing real prose", async () => {
    const label = "Select all stopped items";
    const note = "Audit the remaining export backlog.";
    const reply = [
      "## Parcours de navigation",
      `1. **${label}**`,
      "2. **Review restart (7)**",
      "",
      "## Notes",
      note,
    ].join("\n");
    const { runBothPasses, inbox, reopen, spaceId } = fixture({ persistent: true });
    const { saved } = await runBothPasses("recover-60", reply);
    const labelStart = reply.indexOf(label);
    expect(() =>
      inbox.correct(
        spaceId,
        "recover-60",
        saved.revision,
        "Try to promote a button label.",
        [{ kind: "decision", start: labelStart, end: labelStart + label.length }],
        [],
      ),
    ).toThrow(/complete, safe excerpt/i);

    const noteStart = reply.indexOf(note);
    inbox.correct(
      spaceId,
      "recover-60",
      saved.revision,
      "Track the export backlog follow-up.",
      [{ kind: "task", start: noteStart, end: noteStart + note.length }],
      [],
    );
    const reloaded = reopen().inbox.read(spaceId, "recover-60");
    expect(obligations(reloaded.items)).toEqual([["task", note]]);
  });
});
