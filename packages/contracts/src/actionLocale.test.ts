import { describe, expect, it } from "vite-plus/test";
import {
  acceptsRecoveryChoice,
  type Action,
  type ActionOption,
  type ActionStep,
} from "./action.ts";
import {
  assistanceProposalCopy,
  checkProposalCopy,
  dailyBudgetCopy,
  deliveryAttentionCopy,
  detectActionConversationLocale,
  detectConversationLocale,
  extractWorkerRecoveryCount,
  extractWorkerRecoveryCounts,
  failedWorkerOptionCopy,
  formatStepAnswerValueForLocale,
  goalChangeProposalCopy,
  humanReviewCopy,
  localizeSystemOptionLabel,
  manualHandoffCopy,
  normalizeActionLocale,
  pinnedResolutionLocale,
  presentSystemActionCopy,
  resolveActionLocale,
  reviewAttentionCopy,
  reviewOutcomeSummaryCopy,
  routeRecoveryCopy,
  ruleProposalCopy,
  stalledGoalCopy,
  storedSystemActionLocale,
  stripAssistanceFooter,
  verifierReadyCopy,
  wakeDeliveryCopy,
  workerModelCopy,
  workerRecoveryCopy,
  workerRecoveryCountTitle,
  workerRecoveryFallbackCopy,
  workerRecoverySubjectTitle,
} from "./actionLocale.ts";
import type {
  ActionId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  ProjectId,
  SpaceId,
  ThreadId,
} from "./ids.ts";

function makeAction(overrides: Partial<Action> = {}): Action {
  return {
    id: "act_locale_1" as ActionId,
    spaceId: "spc_1" as SpaceId,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "engine",
    sourceRef: null,
    dedupeKey: "proposal:test",
    kind: "approval",
    rank: 10,
    ask: "Save this Space preference?",
    summary: "This guides the orchestrator. It cannot change permissions.",
    options: [
      { id: "approve", label: "Save preference" },
      { id: "decline", label: "Decline" },
    ],
    steps: [],
    recommendation: null,
    evidence: [],
    effect: null,
    payloadDigest: null,
    status: "open",
    snoozedUntil: null,
    resolvedBy: null,
    resolution: null,
    undo: null,
    createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
    resolvedAt: null,
    ...overrides,
  };
}

describe("normalizeActionLocale and resolveActionLocale", () => {
  it("normalizes supported locales and rejects system/auto/unsupported values", () => {
    expect(normalizeActionLocale("fr")).toBe("fr");
    expect(normalizeActionLocale("fr-FR")).toBe("fr");
    expect(normalizeActionLocale("fr_CA")).toBe("fr");
    expect(normalizeActionLocale("en")).toBe("en");
    expect(normalizeActionLocale("en-US")).toBe("en");
    expect(normalizeActionLocale("system")).toBeNull();
    expect(normalizeActionLocale("auto")).toBeNull();
    expect(normalizeActionLocale("es-ES")).toBeNull();
    expect(normalizeActionLocale("")).toBeNull();
    expect(normalizeActionLocale(null)).toBeNull();
  });

  it("prioritizes confirmed conversation locale over app language, then explicit fallback, then en", () => {
    expect(resolveActionLocale({ conversationLocale: "fr", appLanguage: "en" })).toBe("fr");
    expect(resolveActionLocale({ conversationLocale: "en", appLanguage: "fr" })).toBe("en");
    expect(resolveActionLocale({ conversationLocale: null, appLanguage: "fr-FR" })).toBe("fr");
    expect(
      resolveActionLocale({
        conversationLocale: null,
        appLanguage: "system",
        fallbackLocale: "fr",
      }),
    ).toBe("fr");
    expect(
      resolveActionLocale({ conversationLocale: null, appLanguage: "de", fallbackLocale: "ja" }),
    ).toBe("en");
    expect(resolveActionLocale({})).toBe("en");
  });
});

describe("detectConversationLocale", () => {
  it("confirms French and English prose including French with English tech terms", () => {
    expect(detectConversationLocale(["Privilégier les résumés courts."])).toBe("fr");
    expect(
      detectConversationLocale([
        "Merci de vérifier le pull request et le worker avant de fusionner sur `main`.",
      ]),
    ).toBe("fr");
    expect(detectConversationLocale(["Prefer short summaries."])).toBe("en");
    expect(detectConversationLocale(["Ask first"])).toBe("en");
    expect(
      detectConversationLocale([
        "Run the release checks against staging?\n\nNeeded for the rollout.",
      ]),
    ).toBe("en");
  });

  it("returns null for neutral identifiers, code, paths, short mixed labels, and unsupported languages", () => {
    expect(detectConversationLocale(["JSON"])).toBeNull();
    expect(detectConversationLocale(["main"])).toBeNull();
    expect(detectConversationLocale(["API v2.3.1"])).toBeNull();
    expect(detectConversationLocale(["```ts\nconst prefer = 'the';\n```"])).toBeNull();
    expect(
      detectConversationLocale(["/src/app/index.ts https://example.com/the/review"]),
    ).toBeNull();
    expect(
      detectConversationLocale(["Guide", "Check Guide", "Glossaire", "Check Glossaire"]),
    ).toBeNull();
    expect(
      detectConversationLocale(["Por favor usa resúmenes cortos y confirma antes de publicar."]),
    ).toBeNull();
    expect(
      detectConversationLocale([
        "Bitte kurze Zusammenfassungen verwenden und vor dem Speichern prüfen.",
      ]),
    ).toBeNull();
    expect(detectConversationLocale(["短い要約を優先してください"])).toBeNull();
  });
});

describe("reusable EN/FR system templates", () => {
  it("builds English and French preference, policy, goal, check, assistance, and handoff templates", () => {
    const prefFr = ruleProposalCopy(
      { kind: "preference", text: "Privilégier les résumés courts." },
      "Privilégier les résumés courts.",
      "fr",
    );
    expect(prefFr.ask).toBe("Enregistrer cette préférence pour cet espace\u00a0?");
    expect(prefFr.summary).toContain("Privilégier les résumés courts.");
    expect(prefFr.summary).toContain("Cela guide l’orchestrateur.");
    expect(prefFr.confirm).toBe("Enregistrer la préférence");
    expect(prefFr.decline).toBe("Refuser");

    const branchFr = ruleProposalCopy(
      { kind: "protect_branch", branch: "release/v2" },
      "Protéger la branche de publication.",
      "fr",
    );
    expect(branchFr.ask).toBe(
      "Protéger la branche «\u00a0release/v2\u00a0» dans cet espace\u00a0?",
    );
    expect(branchFr.confirm).toBe("Appliquer la restriction");

    const goalDelFr = goalChangeProposalCopy(
      "API «Alpha» V2",
      "delete",
      "Objectif obsolète.",
      "fr",
    );
    expect(goalDelFr.ask).toBe("Supprimer «\u00a0API «Alpha» V2\u00a0»\u00a0?");
    expect(goalDelFr.confirm).toBe("Supprimer l’objectif");

    const checkFr = checkProposalCopy(
      "Livraison v2",
      {
        text: "Les tests passent",
        expectedProof: "Sortie CI verte",
        verifierKind: "command",
        decider: "echo",
      },
      "fr",
    );
    expect(checkFr.ask).toBe("Ajouter cette vérification à «\u00a0Livraison v2\u00a0»\u00a0?");
    expect(checkFr.confirm).toBe("Ajouter la vérification");

    const assistFr = assistanceProposalCopy("MacBook", "Se connecter au tableau de bord", "fr");
    expect(assistFr.ask).toBe("Ouvrir un navigateur supervisé sur MacBook\u00a0?");
    expect(stripAssistanceFooter(assistFr.summary)).toBe("Se connecter au tableau de bord");

    const assistEn = assistanceProposalCopy("MacBook", "Sign in to billing dashboard", "en");
    expect(stripAssistanceFooter(assistEn.summary)).toBe("Sign in to billing dashboard");

    const handoffFr = manualHandoffCopy("Se connecter au tableau de bord", "fr");
    expect(handoffFr.ask).toBe("L’étape manuelle est-elle terminée\u00a0?");
    expect(handoffFr.options.map((o) => o.id)).toEqual(["ready", "blocked"]);
  });

  it("handles singular/plural worker recovery, route recovery, verifier, wake delivery, and review templates", () => {
    expect(workerRecoveryCopy(1, "en").ask).toBe("Review unfinished work from one report?");
    expect(workerRecoveryCopy(3, "en").ask).toBe("Review unfinished work from 3 reports?");
    expect(workerRecoveryCopy(1, "fr").ask).toBe(
      "Réexaminer les tâches en attente d’un rapport\u00a0?",
    );
    expect(workerRecoveryCopy(3, "fr").ask).toBe(
      "Réexaminer les tâches en attente de 3 rapports\u00a0?",
    );
    expect(extractWorkerRecoveryCount(workerRecoveryCopy(1, "fr").ask)).toBe(1);
    expect(extractWorkerRecoveryCount(workerRecoveryCopy(4, "en").ask)).toBe(4);
    expect(workerRecoveryFallbackCopy("fr", 1).ask).toBe(
      "Réexaminer les tâches en attente d’un rapport\u00a0?",
    );
    expect(workerRecoverySubjectTitle(["Guide", "Glossaire"], false, "fr")).toBe(
      "Réexaminer les tâches de «\u00a0Guide\u00a0» et «\u00a0Glossaire\u00a0»\u00a0?",
    );
    expect(workerRecoverySubjectTitle(["Guide", "Glossaire"], true, "fr")).toBe(
      "Réexaminer les tâches de «\u00a0Guide\u00a0», «\u00a0Glossaire\u00a0» et d’autres rapports\u00a0?",
    );

    const routeFr = routeRecoveryCopy("Produit", "Synthèse enregistrée.", "fr");
    expect(routeFr.ask).toBe("Examiner la réponse de «\u00a0Produit\u00a0»");
    expect(routeFr.summary).toContain("Synthèse enregistrée.");

    expect(
      deliveryAttentionCopy(
        "Valider la publication",
        "The worker didn’t confirm receipt.",
        false,
        true,
        "fr",
      ).ask,
    ).toBe("Vérifier votre réponse à «\u00a0Valider la publication\u00a0»");
    expect(stalledGoalCopy("Sortie Alpha", true, "fr").options.map((o) => o.id)).toEqual([
      "retry",
      "pause",
    ]);
    expect(verifierReadyCopy("CI verte", "ci_green", "ok", "fr").ask).toBe(
      "La vérification semble satisfaite. Marquer «\u00a0CI verte\u00a0» comme atteinte\u00a0?",
    );
    expect(failedWorkerOptionCopy("fr").retryLabel).toBe("Relancer la dernière étape");
    expect(workerModelCopy("review", "Laptop", "PR #12", "Quota exceeded", "fr").ask).toBe(
      "Choisir un modèle d’examen pour Laptop",
    );
    expect(reviewAttentionCopy("launch", 1, "fr").ask).toBe("Vérifier l’examen du worker");
    expect(humanReviewCopy("feat/fr", "Fallback", "Résumé", true, "fr").ask).toBe(
      "Examiner les modifications de feat/fr",
    );
    expect(reviewOutcomeSummaryCopy("clean", 1, "fr")).toContain("1 tour");
    expect(reviewOutcomeSummaryCopy("clean", 2, "fr")).toContain("2 tours");

    const undelivered = wakeDeliveryCopy("undelivered", "Produit", undefined, "excerpt", "fr");
    expect(undelivered.ask).toBe(
      "Les mises à jour de l’orchestrateur ne sont pas transmises pour Produit",
    );
    expect(undelivered.summary).not.toContain("undefined");
    const uncertain = wakeDeliveryCopy("uncertain", "Produit", "timeout", "excerpt", "en");
    expect(uncertain.summary).toContain("(timeout)");
    expect(dailyBudgetCopy("Produit", false, "2026-05-12 00:00:00", "fr").ask).toBe(
      "Limite quotidienne de réveils atteinte pour Produit",
    );
  });
});

describe("anchored nested-quote extraction and display projection", () => {
  it("preserves full verbatim titles with nested and mixed quotes across all system forms", () => {
    const nested = "API «Alpha» “V2”";
    const deleteAction = makeAction({
      proposal: {
        kind: "goal",
        goalId: "gol_1" as GoalId,
        operation: "delete",
        expectedDigest: "abc",
      },
      ask: `Delete “${nested}”?`,
      summary:
        "This permanently removes the Goal, its checks and their links. Worker threads are kept.\n\nOld goal.",
      options: [
        { id: "approve", label: "Delete Goal" },
        { id: "decline", label: "Decline" },
      ],
    });
    const toFr = presentSystemActionCopy(deleteAction, "fr");
    expect(toFr.ask).toBe(`Supprimer «\u00a0${nested}\u00a0»\u00a0?`);
    const roundTripEn = presentSystemActionCopy(
      { ...deleteAction, ask: toFr.ask, summary: toFr.summary },
      "en",
    );
    expect(roundTripEn.ask).toBe(`Delete “${nested}”?`);

    const checkAction = makeAction({
      proposal: { kind: "check", checkId: "chk_1" as GoalCheckId, expectedDigest: "def" },
      ask: `Add this check to “Release "v2" «Alpha»”?`,
      summary: "Tests pass\n\nYou decide when this check is met.",
      options: [
        { id: "approve", label: "Add check" },
        { id: "decline", label: "Decline" },
      ],
    });
    expect(presentSystemActionCopy(checkAction, "fr").ask).toBe(
      `Ajouter cette vérification à «\u00a0Release "v2" «Alpha»\u00a0»\u00a0?`,
    );

    const deliveryAction = makeAction({
      kind: "failed",
      dedupeKey: "delivery:eff_1",
      ask: `Check your answer to “${nested}”`,
      summary: "Check the worker.",
    });
    expect(presentSystemActionCopy(deliveryAction, "fr").ask).toBe(
      `Vérifier votre réponse à «\u00a0${nested}\u00a0»`,
    );

    const stalledAction = makeAction({
      kind: "failed",
      dedupeKey: "stalled_goal:gol_1",
      ask: `Retry “${nested}” or pause it?`,
      summary:
        "Echo could not start a worker or identify the next step. You can add context to your answer.",
    });
    expect(presentSystemActionCopy(stalledAction, "fr").ask).toBe(
      `Relancer «\u00a0${nested}\u00a0» ou le mettre en pause\u00a0?`,
    );

    const verifierAction = makeAction({
      kind: "input",
      dedupeKey: "verifier_ready:chk_1",
      ask: `Check looks satisfied. Mark "Run «Alpha» "check"" as met?`,
      summary: "Deterministic verifier (command) passed: ok",
    });
    expect(presentSystemActionCopy(verifierAction, "fr").ask).toBe(
      `La vérification semble satisfaite. Marquer «\u00a0Run «Alpha» "check"\u00a0» comme atteinte\u00a0?`,
    );

    const failedRetry = makeAction({
      kind: "failed",
      dedupeKey: "failed:run_1",
      ask: `Retry “${nested}”?`,
      summary: "Run failed.",
    });
    expect(presentSystemActionCopy(failedRetry, "fr").ask).toBe(
      `Relancer «\u00a0${nested}\u00a0»\u00a0?`,
    );
  });

  it("pins saved choice locale for neutral text across app language changes and preserves legacy history", () => {
    const neutralPref = makeAction({
      proposal: { kind: "preference", text: "JSON" },
      ask: "Save this Space preference?",
      summary: "JSON\n\nThis guides the orchestrator. It cannot change permissions.",
      options: [
        { id: "approve", label: "Save preference" },
        { id: "decline", label: "Decline" },
      ],
    });
    expect(detectActionConversationLocale(neutralPref)).toBeNull();
    // Open neutral preference follows fallback locale ("fr").
    expect(presentSystemActionCopy(neutralPref, "fr").optionLabel(neutralPref.options[0]!)).toBe(
      "Enregistrer la préférence",
    );

    // Once resolved with pinned locale "fr", switching app language to "en" keeps French history.
    const savedInFrench: Action = {
      ...neutralPref,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve", locale: "fr" },
    };
    expect(pinnedResolutionLocale(savedInFrench)).toBe("fr");
    expect(detectActionConversationLocale(savedInFrench)).toBe("fr");
    const projectedInEnApp = presentSystemActionCopy(savedInFrench, "en");
    expect(projectedInEnApp.ask).toBe("Enregistrer cette préférence pour cet espace\u00a0?");
    expect(projectedInEnApp.optionLabel(savedInFrench.options[0]!)).toBe(
      "Enregistrer la préférence",
    );

    // Resolved with pinned locale "en", switching app language to "fr" keeps English history.
    const savedInEnglish: Action = {
      ...neutralPref,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve", locale: "en" },
    };
    const projectedInFrApp = presentSystemActionCopy(savedInEnglish, "fr");
    expect(projectedInFrApp.ask).toBe("Save this Space preference?");
    expect(projectedInFrApp.optionLabel(savedInEnglish.options[0]!)).toBe("Save preference");

    // Legacy resolved neutral preference (no resolution.locale) keeps stored English verbatim.
    const legacySaved: Action = {
      ...neutralPref,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve" },
    };
    expect(presentSystemActionCopy(legacySaved, "fr").ask).toBe("Save this Space preference?");
    expect(localizeSystemOptionLabel(legacySaved, legacySaved.options[0]!, "fr")).toBe(
      "Save preference",
    );
  });

  it("never rewrites native provider labels, custom non-template labels, or immutable IDs", () => {
    const providerPermission = makeAction({
      source: "t3_workflow",
      threadId: "thr_1" as ThreadId,
      environmentId: "env_1" as EnvironmentId,
      ask: "Command approval · Release tools",
      summary: "Run npm test?",
      options: [
        { id: "approve", label: "Allow once" },
        { id: "acceptAlways", label: "Save this permission", hint: "Applies across projects" },
      ],
    });
    expect(storedSystemActionLocale(providerPermission)).toBeNull();
    const projected = presentSystemActionCopy(providerPermission, "fr");
    expect(projected.ask).toBe("Command approval · Release tools");
    expect(projected.optionLabel(providerPermission.options[0]!)).toBe("Allow once");
    expect(projected.optionLabel(providerPermission.options[1]!)).toBe("Save this permission");

    const customLabelAction = makeAction({
      proposal: { kind: "preference", text: "Privilégier les résumés courts." },
      options: [
        { id: "approve", label: "Save rule" },
        { id: "decline", label: "Decline" },
      ],
    });
    expect(localizeSystemOptionLabel(customLabelAction, customLabelAction.options[0]!, "fr")).toBe(
      "Save rule",
    );
    expect(localizeSystemOptionLabel(customLabelAction, customLabelAction.options[1]!, "fr")).toBe(
      "Refuser",
    );

    const recovery = makeAction({
      kind: "failed",
      dedupeKey: "worker-recovery:batch",
      ask: "Review unfinished work?",
      options: [
        { id: "retry", label: "Return for review" },
        { id: "dismiss", label: "Close without another review" },
      ],
    });
    expect(acceptsRecoveryChoice(recovery, { optionId: "retry", locale: "fr" })).toBe(true);
    expect(acceptsRecoveryChoice(recovery, { optionId: "dismiss", locale: "en" })).toBe(true);
    expect(acceptsRecoveryChoice(recovery, { optionId: "retry", note: "extra" })).toBe(false);
  });

  it("localizes confirm step answers while preserving provider choice labels verbatim", () => {
    const confirmStep: ActionStep = {
      id: "confirm_1",
      kind: "confirm",
      heading: "Confirmation",
      question: "Continuer ?",
    };
    expect(formatStepAnswerValueForLocale(confirmStep, "yes", "fr")).toBe("Confirmé");
    expect(formatStepAnswerValueForLocale(confirmStep, "no", "fr")).toBe("Refusé");
    expect(formatStepAnswerValueForLocale(confirmStep, "yes", "en")).toBe("Confirmed");

    const choiceStep: ActionStep = {
      id: "choice_1",
      kind: "choice",
      heading: "Mode",
      question: "Mode ?",
      choices: [{ value: "fast", label: "Fast mode (provider)" }],
    };
    expect(formatStepAnswerValueForLocale(choiceStep, "fast", "fr")).toBe("Fast mode (provider)");
  });

  it("handles supervised assistance display projection and option localization", () => {
    const assist = makeAction({
      dedupeKey: "proposal:assist:1",
      ask: "Open a supervised browser on Laptop?",
      summary:
        "Se connecter au compte de facturation\n\nAfter approval, open the shared browser here and keep that tab visible. Handle sign-in and private details yourself.",
      effect: {
        kind: "launch_thread",
        supervisedAssistance: true,
        purpose: "helper",
        environmentId: "env_1" as EnvironmentId,
        projectId: "prj_1" as ProjectId,
        prompt: "internal prompt",
      },
      options: [
        { id: "approve", label: "Start supervised assistance" },
        { id: "manual", label: "I’ll do it myself" },
        { id: "decline", label: "Decline" },
      ] as ActionOption[],
    });
    expect(detectActionConversationLocale(assist)).toBe("fr");
    const fr = presentSystemActionCopy(assist, "fr");
    expect(fr.ask).toBe("Ouvrir un navigateur supervisé sur Laptop\u00a0?");
    expect(fr.summary).toContain("Se connecter au compte de facturation");
    expect(fr.summary).toContain("Après approbation, ouvrez le navigateur partagé ici");
    expect(fr.optionLabel(assist.options[0]!)).toBe("Démarrer l’assistance supervisée");
    expect(fr.optionLabel(assist.options[1]!)).toBe("Je m’en charge moi-même");
  });

  it("formats established worker recovery item/report counts and honest close vs review copy in EN/FR", () => {
    expect(workerRecoveryCountTitle(1, 1, "en")).toBe("1 item from 1 report still needs review");
    expect(workerRecoveryCountTitle(1, 2, "en")).toBe("1 item from 2 reports still needs review");
    expect(workerRecoveryCountTitle(4, 1, "en")).toBe("4 items from 1 report still need review");
    expect(workerRecoveryCountTitle(4, 2, "en")).toBe("4 items from 2 reports still need review");

    expect(workerRecoveryCountTitle(1, 1, "fr")).toBe("1 élément d’un rapport reste à vérifier");
    expect(workerRecoveryCountTitle(1, 2, "fr")).toBe("1 élément de 2 rapports reste à vérifier");
    expect(workerRecoveryCountTitle(4, 1, "fr")).toBe("4 éléments d’un rapport restent à vérifier");
    expect(workerRecoveryCountTitle(4, 2, "fr")).toBe(
      "4 éléments de 2 rapports restent à vérifier",
    );

    const enWithItems = workerRecoveryCopy(2, "en", 4);
    expect(enWithItems.ask).toBe("4 items from 2 reports still need review");
    expect(enWithItems.summary).toContain("two Orchestrator passes");
    expect(enWithItems.summary).toContain("without marking work complete");
    expect(enWithItems.summary).toContain("cannot be reopened");

    const frWithItems = workerRecoveryCopy(2, "fr", 4);
    expect(frWithItems.ask).toBe("4 éléments de 2 rapports restent à vérifier");
    expect(frWithItems.summary).toContain("deux examens");
    expect(frWithItems.summary).toContain("ne peut pas être rouverte");

    expect(extractWorkerRecoveryCounts(enWithItems.ask)).toEqual({ reportCount: 2, itemCount: 4 });
    expect(extractWorkerRecoveryCounts(frWithItems.ask)).toEqual({ reportCount: 2, itemCount: 4 });
    expect(extractWorkerRecoveryCounts(workerRecoveryCountTitle(1, 1, "fr"))).toEqual({
      reportCount: 1,
      itemCount: 1,
    });

    const countAction = makeAction({
      kind: "failed",
      dedupeKey: "worker-recovery:batch",
      ask: enWithItems.ask,
      summary: enWithItems.summary,
      options: enWithItems.options,
    });
    expect(storedSystemActionLocale(countAction)).toBe("en");
    const projectedFr = presentSystemActionCopy(countAction, "fr");
    expect(projectedFr.ask).toBe("4 éléments de 2 rapports restent à vérifier");
    expect(projectedFr.summary).toContain("ne peut pas être rouverte");
    expect(projectedFr.optionLabel(countAction.options[1]!)).toBe("Clore sans nouvel examen");

    const routeEn = routeRecoveryCopy("Product", "", "en");
    expect(routeEn.options[1]!.label).toBe("Close without another review");
    expect(routeEn.summary).toContain("cannot be reopened");
    const emptyOutcomeRoute = makeAction({
      spaceId: null,
      kind: "failed",
      dedupeKey: "route-recovery:empty",
      ask: routeEn.ask,
      summary: routeEn.summary,
      options: [
        { id: "retry", label: "Request a review" },
        { id: "dismiss", label: "Leave it here" },
      ],
    });
    const routeToFr = presentSystemActionCopy(emptyOutcomeRoute, "fr");
    expect(routeToFr.ask).toBe("Examiner la réponse de «\u00a0Product\u00a0»");
    expect(routeToFr.optionLabel(emptyOutcomeRoute.options[1]!)).toBe("Clore sans nouvel examen");
  });

  it("preserves legacy closed worker-recovery wording when no conversation locale or pin exists", () => {
    const legacyClosed = makeAction({
      kind: "failed",
      dedupeKey: "worker-recovery:legacy",
      status: "resolved",
      resolvedBy: "user",
      ask: "Review unfinished worker reports?",
      summary: "The Orchestrator left work unassigned after reviewing worker reports.",
      options: [
        { id: "retry", label: "Return for review" },
        { id: "dismiss", label: "Close without another review" },
      ],
      resolution: { optionId: "dismiss" },
    });

    // Without a confirmed conversation locale or pinned locale, switching app language preserves history.
    const unconfirmed = presentSystemActionCopy(legacyClosed, "fr", {
      confirmedConversationLocale: null,
    });
    expect(unconfirmed.ask).toBe("Review unfinished worker reports?");
    expect(unconfirmed.optionLabel(legacyClosed.options[1]!)).toBe("Close without another review");

    // With confirmed French reports, legacy English wrapper projects cleanly into French.
    const confirmedFr = presentSystemActionCopy(legacyClosed, "fr", {
      confirmedConversationLocale: "fr",
    });
    expect(confirmedFr.ask).toBe("Réexaminer les tâches en attente\u00a0?");
    expect(confirmedFr.optionLabel(legacyClosed.options[1]!)).toBe("Clore sans nouvel examen");

    // With pinned locale "fr", switching app language to "en" preserves French history.
    const pinnedFr = presentSystemActionCopy(
      { ...legacyClosed, resolution: { optionId: "dismiss", locale: "fr" } },
      "en",
    );
    expect(pinnedFr.ask).toBe("Réexaminer les tâches en attente\u00a0?");
    expect(pinnedFr.optionLabel(legacyClosed.options[1]!)).toBe("Clore sans nouvel examen");
  });
});
