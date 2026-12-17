import { describe, expect, it, vi } from "vite-plus/test";
import { analyzeEvidence } from "./WorkerAnalysis.ts";
import { fixture } from "./workerProse.fixture.ts";

const history =
  "Historique visible uniquement. Aucun nouvel accès, aucun changement, aucune suite nécessaire.";

describe("Access requirements in worker replies", () => {
  it.each(["prose", "native"])(
    "keeps a negative %s status clear through review, restart and recovery",
    async (channel) => {
      const { runBothPasses, spaceId, reopen } = fixture({ persistent: true });
      const id = "history";
      const nativeOutput =
        channel === "native"
          ? {
              version: 1,
              outcome: "completed",
              summary: "Historique visible uniquement.",
              changes: [],
              verification: [],
              evidence: [],
              decisions: [],
              blockers: [],
              nextSteps: [],
            }
          : undefined;
      const { parsed, analysis, saved, actions, sourcePreserved } = await runBothPasses(
        id,
        history,
        nativeOutput,
      );
      expect(parsed.report.channel).toBe(channel);
      expect(sourcePreserved).toBe(history);
      expect(actions).toEqual([]);
      const { inbox } = reopen();
      const reloaded = inbox.read(spaceId, id);
      expect(analysis.items).toEqual([]);
      for (const stage of [parsed, saved, reloaded]) {
        expect(stage.items).toMatchObject([{ id: "review", kind: "review" }]);
      }
      expect(reloaded.analysis).toBe("complete");
      inbox.account(
        spaceId,
        id,
        "review",
        "handled",
        "Inspected the history. No remaining access or follow-up work.",
        undefined,
        reloaded.revision,
      );
      const fresh = reopen();
      fresh.inbox.recover();
      expect(fresh.inbox.eligible(spaceId, id)).toBe(false);
      expect(fresh.wakes).toEqual([]);
      expect(fresh.store.actions.listActions()).toEqual([]);
    },
  );

  it.each([
    "Historique visible uniquement. Aucun changement, aucune suite nécessaire.",
    "Aucun nouvel accès. Aucun changement. Aucune suite nécessaire.",
    "Aucun nouvel accès n’est nécessaire.",
    "Aucun nouveau droit d’accès n’est nécessaire.",
    "Aucune autorisation supplémentaire requise.",
    "L’accès au registre n'est plus requis.",
    "Historique : accès vérifié, aucune suite nécessaire.",
    "Accès disponible : aucune intervention nécessaire.",
    "History only. No new access, no changes, no follow-up required.",
    "No new access is required.",
    "No access required.",
    "No additional permissions needed.",
    "Access to production is no longer needed.",
    "Sign-in is not required.",
    "Access confirmed, no follow-up needed.",
    "Access confirmed and no changes needed.",
    "Access available: no follow-up required.",
    "Access was missing, but fixed today.",
    "Access was missing, but resolved today.",
    "Access was missing, but no new access is required.",
    "No write access needed.",
    "No SSH credentials are needed.",
    "No other permissions are required.",
    "Pas de nouveaux accès nécessaires.",
    "Pas d’autres autorisations requises.",
    "Aucun accès manquant.",
    "Aucune autorisation manquante.",
    "No access to the registry is missing.",
    "No access needed, but no intervention is required.",
    "No new access, but no manual intervention is required.",
    "| Module | Blocker |\n| --- | --- |\n| Publication | No additional access required |",
    "| Module | Blocker |\n| --- | --- |\n| Publication | No new access, no changes, no follow-up required |",
  ])("creates no obligation or setup Action for %s", async (text) => {
    const { parsed, analysis, saved, actions } = await fixture().runBothPasses("clear", text);
    for (const stage of [parsed, analysis, saved]) {
      expect(stage.items.filter((item) => item.kind !== "review")).toEqual([]);
    }
    expect(actions).toEqual([]);
  });

  it.each([
    "Accès manquant au registre, votre intervention est nécessaire pour continuer.",
    "Aucun accès disponible au registre.",
    "Accès refusé au registre.",
    "Aucun nouvel accès, mais l’accès au registre est toujours nécessaire.",
    "Aucun nouvel accès, mais votre intervention est nécessaire pour continuer.",
    "No access to the deployment registry.",
    "No access to the required registry.",
    "Access checked, but production permission is missing.",
    "No new access, but your intervention is required to continue.",
    "No new access is required, but the release certificate has expired.",
    "No new access is required, but it is still waiting on the vendor.",
    "No new access except production access is required.",
    "No new access though registry access is required.",
    "Aucun nouvel accès par contre l’accès au registre est requis.",
    "Aucun nouvel accès sauf l’accès au registre qui est nécessaire.",
    "No new access: registry access is required.",
    "Aucun blocage, néanmoins l’accès au registre est requis.",
    "Access checked, however production permission is missing.",
    "J’ai déjà vérifié, cependant l’accès au registre est manquant.",
    "Already tested, but deployment is blocked.",
    "Access was fixed, but now blocked by CI.",
    "L’accès au registre n’est pas disponible.",
    "Aucun accès n’est disponible au registre.",
    "No permissions are available.",
    "No access for production.",
    "Aucun accès en production.",
    "Access is not yet available.",
    "No new access is required, but credentials are missing.",
    "No credentials are available.",
    "Access to the deployment registry is required to continue.",
    "Registry access is not available.",
    "The vault requires sign-in before export.",
  ])("preserves the current dependency in %s", async (text) => {
    const { analysis, saved } = await fixture().runBothPasses("blocked", text);
    for (const stage of [analysis, saved]) {
      expect(
        stage.items.filter((item) => item.kind === "blocker").map((item) => item.text),
      ).toEqual([text]);
    }
  });

  it("recognizes unavailable credentials but respects whole-value redaction in worker replies", async () => {
    // Even a single extra word means this is no longer a known status.
    const sentinel = "sensitive-private-value";
    const { analysis, saved, actions } = await fixture().runBothPasses(
      "private-credentials",
      "No credentials are available " + sentinel,
    );
    expect(JSON.stringify({ analysis, saved, actions })).not.toContain(sentinel);
  });

  it.each([
    "No new access is required, but deploy the patch.",
    "Aucun nouvel accès, mais il reste à vérifier les journaux.",
    "Access was checked, however verify the live environment.",
  ])("keeps the explicit task after the completed status in %s", async (text) => {
    const { analysis, saved, actions } = await fixture().runBothPasses("task", text);
    for (const stage of [analysis, saved]) {
      expect(stage.items.filter((item) => item.id !== "review")).toMatchObject([
        { kind: "task", text, offset: 0 },
      ]);
    }
    expect(actions).toEqual([]);
  });

  it("preserves a real private setup step and never submits the reply for remote classification", async () => {
    const evidence = "No new access needed. Sign-in required.";
    const { runBothPasses, spaceId } = fixture();
    const { actions, saved } = await runBothPasses("private", evidence);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: "review", effect: null });
    expect(saved.items.filter((item) => item.kind === "blocker")).toMatchObject([
      { text: "Sign-in required.", disposition: { kind: "action" } },
    ]);
    const infer = vi.fn(async () => null);
    await analyzeEvidence(
      { evidence, signal: new AbortController().signal, spaceId },
      undefined,
      infer,
    );
    expect(infer).not.toHaveBeenCalled();
  });
});
