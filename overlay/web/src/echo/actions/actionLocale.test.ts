import { describe, expect, it } from "vite-plus/test";
import { emptyEchoState } from "@echo/client/sync";
import type {
  Action,
  ActionId,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  RecoveryPage,
  Space,
  SpaceId,
  ThreadId,
} from "@echo/contracts";
import {
  actionEffectCopy,
  actionImpactCopy,
  actionOptionCopy,
  actionRecoveryCopy,
  assistanceNoticeCopy,
  decisionOptionHint,
  decisionPanelCopy,
  deliverySourceCopy,
  detectRecoveryPageLocale,
  detectSpaceConversationLocale,
  getObservedRecoveryLocale,
  presentActionForDisplay,
  recoveryDecisionCopy,
  recoveryLocaleKey,
  reportChangeCopy,
  resolveClientActionLocale,
  setObservedRecoveryLocale,
} from "./actionLocale";
import {
  actionKindLabel,
  actionQuestions,
  actionSavedToast,
  actionSettingsLink,
  decisionHistoryLabel,
  describeActionEffect,
  formatActionResolution,
  formatResolvedAnswers,
  missingActionContextNote,
  optionDetailLines,
  resolvedOptionLabel,
} from "./ActionView.logic";

function makeAction(overrides: Partial<Action> = {}): Action {
  return {
    id: "act_ui_1" as ActionId,
    spaceId: "spc_1" as SpaceId,
    checkId: null,
    environmentId: null,
    threadId: null,
    source: "engine",
    sourceRef: null,
    dedupeKey: "proposal:pref:1",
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

function makeRecoveryPage(
  reports: ReadonlyArray<{ title: string; items: string[]; summary?: string }>,
): RecoveryPage {
  return {
    version: "v1",
    visibility: "same",
    status: "open",
    reportCount: reports.length,
    itemCount: reports.reduce((sum, r) => sum + r.items.length, 0),
    unavailable: 0,
    reports: reports.map((r, i) => ({
      key: `rep_${i}`,
      title: r.title,
      summary: r.summary ?? "",
      environmentId: "env_1" as EnvironmentId,
      threadId: null,
      items: r.items,
    })),
    next: null,
  };
}

describe("client decision locale resolution and fallback matrix", () => {
  it("explains stop and restart confirmations in the decision language", () => {
    expect(reportChangeCopy("fr", false, false, 1)).toMatchObject({
      title: "Enregistrer et arrêter 1 élément",
      review: "Vérifier les arrêts",
    });
    expect(reportChangeCopy("fr", true, true, 2)).toMatchObject({
      title: "Relancer 2 éléments",
      stopped: expect.stringContaining("prérequis"),
      explanation: expect.stringContaining("ne seront pas répétées"),
    });
    expect(reportChangeCopy("en", true, false, 2).title).toBe("Stop 2 items");
  });
  it("keeps French preference in French when app language is English, and English preference in English when app language is French", () => {
    // Legacy English-stored wrapper around a French preference, opened in an English app
    const frPref = makeAction({
      proposal: { kind: "preference", text: "Privilégier les résumés courts." },
      ask: "Save this Space preference?",
      summary:
        "Privilégier les résumés courts.\n\nThis guides the orchestrator. It cannot change permissions.",
    });
    const frPresented = presentActionForDisplay(frPref, { appLanguage: "en" });
    expect(frPresented.locale).toBe("fr");
    expect(frPresented.confirmedConversationLocale).toBe("fr");
    expect(frPresented.ask).toBe("Enregistrer cette préférence pour cet espace\u00a0?");
    expect(frPresented.summary).toContain("Privilégier les résumés courts.");
    expect(frPresented.summary).toContain("Cela guide l’orchestrateur.");
    expect(frPresented.optionLabel(frPref.options[0]!)).toBe("Enregistrer la préférence");
    expect(frPresented.optionLabel(frPref.options[1]!)).toBe("Refuser");
    expect(decisionPanelCopy(frPresented.locale).heading).toBe("Votre décision");
    expect(decisionOptionHint(frPref, "proposal", "approve", frPresented.locale)).toBe(
      "Orienter les tâches futures dans cet espace sans modifier les permissions.",
    );
    expect(decisionOptionHint(frPref, "proposal", "decline", frPresented.locale)).toBe(
      "Conserver les paramètres actuels de l’espace.",
    );

    // English preference opened in a French app stays English
    const enPref = makeAction({
      proposal: { kind: "preference", text: "Prefer short summaries." },
      ask: "Save this Space preference?",
      summary:
        "Prefer short summaries.\n\nThis guides the orchestrator. It cannot change permissions.",
    });
    const enPresented = presentActionForDisplay(enPref, { appLanguage: "fr" });
    expect(enPresented.locale).toBe("en");
    expect(enPresented.confirmedConversationLocale).toBe("en");
    expect(enPresented.ask).toBe("Save this Space preference?");
    expect(enPresented.optionLabel(enPref.options[0]!)).toBe("Save preference");
    expect(decisionPanelCopy(enPresented.locale).heading).toBe("Your decision");
  });

  it("falls back explicitly to app language for neutral preferences and pins saved history against later app locale switches", () => {
    const neutralOpen = makeAction({
      proposal: { kind: "preference", text: "JSON" },
      ask: "Save this Space preference?",
      summary: "JSON\n\nThis guides the orchestrator. It cannot change permissions.",
    });

    // Open neutral -> follows App Language ("fr" -> FR, "en" -> EN, unsupported -> EN default)
    expect(presentActionForDisplay(neutralOpen, { appLanguage: "fr" }).locale).toBe("fr");
    expect(
      presentActionForDisplay(neutralOpen, { appLanguage: "fr" }).optionLabel(
        neutralOpen.options[0]!,
      ),
    ).toBe("Enregistrer la préférence");
    expect(presentActionForDisplay(neutralOpen, { appLanguage: "en" }).locale).toBe("en");
    expect(presentActionForDisplay(neutralOpen, { appLanguage: "de" }).locale).toBe("en");

    // Once saved with pinned locale "fr", switching app language to "en" preserves French history
    const savedFr: Action = {
      ...neutralOpen,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve", locale: "fr" },
    };
    const afterSwitchToEn = presentActionForDisplay(savedFr, { appLanguage: "en" });
    expect(afterSwitchToEn.locale).toBe("fr");
    expect(afterSwitchToEn.ask).toBe("Enregistrer cette préférence pour cet espace\u00a0?");
    expect(resolvedOptionLabel(savedFr, afterSwitchToEn.locale)).toBe("Enregistrer la préférence");
    expect(formatActionResolution(savedFr, "en").headline).toBe("Enregistrer la préférence");
    expect(actionSavedToast(savedFr, afterSwitchToEn.ask, null, "en").title).toBe(
      "Décision enregistrée",
    );

    // Saved with pinned locale "en", switching app language to "fr" preserves English history
    const savedEn: Action = {
      ...neutralOpen,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve", locale: "en" },
    };
    const afterSwitchToFr = presentActionForDisplay(savedEn, { appLanguage: "fr" });
    expect(afterSwitchToFr.locale).toBe("en");
    expect(afterSwitchToFr.ask).toBe("Save this Space preference?");
    expect(formatActionResolution(savedEn, "fr").headline).toBe("Save preference");

    // Legacy resolved neutral preference (no resolution.locale) keeps stored English even in French app
    const legacySaved: Action = {
      ...neutralOpen,
      status: "resolved",
      resolvedBy: "user",
      resolution: { optionId: "approve" },
    };
    const legacyInFr = presentActionForDisplay(legacySaved, { appLanguage: "fr" });
    expect(legacyInFr.locale).toBe("en");
    expect(legacyInFr.ask).toBe("Save this Space preference?");
    expect(resolvedOptionLabel(legacySaved, legacyInFr.locale)).toBe("Save preference");
  });

  it("handles worker recovery and route recovery across French, English, and neutral reports", () => {
    const recovery = makeAction({
      kind: "failed",
      dedupeKey: "worker-recovery:batch",
      ask: "Review unfinished work?",
      summary: "The orchestrator did not assign some work after two reviews.",
      options: [
        { id: "retry", label: "Return for review" },
        { id: "dismiss", label: "Close without another review" },
      ],
    });

    // French reports override English app language
    const frPage = makeRecoveryPage([
      { title: "Mise à jour de la documentation", items: ["Vérifier les liens avant publication"] },
    ]);
    expect(detectRecoveryPageLocale(frPage)).toBe("fr");
    const frRec = resolveClientActionLocale(recovery, { recoveryPage: frPage, appLanguage: "en" });
    expect(frRec.locale).toBe("fr");
    expect(decisionOptionHint(recovery, "recovery", "retry", frRec.locale)).toContain(
      "L’orchestrateur examinera ces rapports",
    );

    // English reports override French app language
    const enPage = makeRecoveryPage([
      { title: "Fix login redirect", items: ["Verify session expiry after signing out on mobile"] },
    ]);
    expect(detectRecoveryPageLocale(enPage)).toBe("en");
    const enRec = resolveClientActionLocale(recovery, { recoveryPage: enPage, appLanguage: "fr" });
    expect(enRec.locale).toBe("en");
    expect(decisionOptionHint(recovery, "recovery", "retry", enRec.locale)).toContain(
      "Return these reports to the Orchestrator",
    );

    // Neutral reports ("Check Guide", "Check Glossaire") fall back to French app language
    const neutralPage = makeRecoveryPage([
      { title: "Guide", items: ["Check Guide"] },
      { title: "Glossaire", items: ["Check Glossaire"] },
    ]);
    expect(detectRecoveryPageLocale(neutralPage)).toBeNull();
    expect(
      resolveClientActionLocale(recovery, { recoveryPage: neutralPage, appLanguage: "fr" }).locale,
    ).toBe("fr");

    // Observed recovery locale store propagates only locale enum and cleans up safely
    const key = recoveryLocaleKey(recovery);
    setObservedRecoveryLocale(key, "owner-1", "fr");
    expect(getObservedRecoveryLocale(key)).toBe("fr");
    expect(
      resolveClientActionLocale(recovery, {
        observedRecoveryLocale: getObservedRecoveryLocale(key),
        appLanguage: "en",
      }).locale,
    ).toBe("fr");
    setObservedRecoveryLocale(key, "owner-1", null);
    expect(getObservedRecoveryLocale(key)).toBeNull();

    // Route recovery localizes Root hints while preserving Space response body verbatim
    const routeFr = makeAction({
      spaceId: null,
      kind: "failed",
      dedupeKey: "route-recovery:r1",
      ask: "Examiner la réponse de «\u00a0Produit\u00a0»",
      summary:
        "Root n’a pas pu traiter cette réponse après deux essais. Vous pouvez lui demander de la réexaminer ou clore cette demande sans répéter le travail de l’espace.\n\nSynthèse livrée.",
      options: [
        { id: "retry", label: "Demander un nouvel examen" },
        { id: "dismiss", label: "Clore sans nouvel examen" },
      ],
    });
    expect(resolveClientActionLocale(routeFr, { appLanguage: "en" }).locale).toBe("fr");
    expect(decisionOptionHint(routeFr, "recovery", "retry", "fr")).toContain("Demander à Root");
  });

  it("infers neutral Space action locale from synced Space history while keeping general UI chrome separate", () => {
    const state = emptyEchoState();
    const space: Space = {
      id: "spc_fr" as SpaceId,
      name: "Produit",
      color: "#2244aa",
      description: "Suivi des livraisons et de la documentation produit.",
      pinned: false,
      position: 0,
      icon: null,
      updatedAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
      status: "active",
      orchestratorThreadId: null,
      createdAt: "2026-05-11T10:00:00.000Z" as IsoDateTime,
    };
    const synced = { ...state, spaces: new Map([[space.id, space]]) };
    expect(detectSpaceConversationLocale(synced, space.id)).toBe("fr");

    const neutralAction = makeAction({
      spaceId: space.id,
      proposal: { kind: "protect_branch", branch: "main" },
      ask: "Protect branch “main” in this Space?",
      summary: "This changes the enforced Space policy.\n\nmain",
      options: [
        { id: "approve", label: "Apply restriction" },
        { id: "decline", label: "Decline" },
      ],
    });
    const resolved = presentActionForDisplay(neutralAction, { state: synced, appLanguage: "en" });
    expect(resolved.locale).toBe("fr");
    expect(resolved.ask).toBe("Protéger la branche «\u00a0main\u00a0» dans cet espace\u00a0?");

    // General app chrome helpers stay independent of conversation language
    expect(actionKindLabel(neutralAction)).toBe("Approval");
    expect(decisionHistoryLabel({ ...neutralAction, status: "resolved", resolvedBy: "user" })).toBe(
      "By you",
    );
    const modelAction = makeAction({
      spaceId: space.id,
      sourceRef: "worker-model",
      ask: "Choisir un modèle de worker pour Laptop",
    });
    expect(actionSettingsLink(modelAction)?.label).toBe("Open worker model settings");
  });

  it("preserves provider wording on native permissions while localizing Echo hints, confirmation, impact, and history helpers", () => {
    const providerPerm = makeAction({
      source: "t3_workflow",
      threadId: "thr_1" as ThreadId,
      environmentId: "env_1" as EnvironmentId,
      ask: "Command approval · Release tools",
      summary: "Exécuter les vérifications avant la publication de la version ?",
      options: [
        { id: "approve", label: "Allow once" },
        { id: "acceptAlways", label: "Save this permission", hint: "Applies across projects" },
      ],
    });
    const presented = presentActionForDisplay(providerPerm, { appLanguage: "en" });
    expect(presented.locale).toBe("fr");
    // Provider ask, option labels, and hints stay verbatim
    expect(presented.ask).toBe("Command approval · Release tools");
    expect(presented.optionLabel(providerPerm.options[0]!)).toBe("Allow once");
    expect(presented.optionLabel(providerPerm.options[1]!)).toBe("Save this permission");
    // Echo's own decision framing and confirmation copy follow French
    expect(decisionPanelCopy(presented.locale).alwaysAllowTitle).toBe(
      "Toujours autoriser les demandes correspondantes\u00a0?",
    );
    expect(decisionOptionHint(providerPerm, "permission", "approve", presented.locale)).toBe(
      "Autoriser cette demande une seule fois.",
    );

    // Impact, recovery dialog, assistance notice, delivery link, missing context, and questions
    expect(
      describeActionEffect(
        {
          kind: "launch_thread",
          environmentId: "env_1" as EnvironmentId,
          projectId: "prj_1" as ProjectId,
          purpose: "helper",
          supervisedAssistance: true,
          useWorktree: true,
          baseBranch: "main",
          prompt: "internal",
        },
        "fr",
      ),
    ).toBe("Démarrer un worker supervisé dans un nouveau worktree depuis main.");
    expect(
      actionEffectCopy(
        {
          kind: "merge_pr",
          environmentId: "env_1" as EnvironmentId,
          projectId: "prj_1" as ProjectId,
          pullRequestNumber: 42,
          targetBranch: "main",
          method: "squash",
          expectedHeadSha: "abcdef1234567890",
        },
        "fr",
      ),
    ).toBe("Fusionner #42 dans main (squash) au commit abcdef123456.");
    expect(actionImpactCopy("fr").sectionLabel).toBe("Ce qui se passe ensuite");
    expect(actionRecoveryCopy("fr").dialogTitle).toBe("Envoyer une correction au worker\u00a0?");
    expect(assistanceNoticeCopy("fr").expired).toContain("Cette approbation a expiré.");
    expect(deliverySourceCopy("fr").openOriginal).toBe("Ouvrir la demande d’origine");

    const bareInput = makeAction({
      source: "orchestrator",
      kind: "input",
      ask: "Quelle branche choisir ?",
      summary: "",
      options: [],
    });
    expect(
      missingActionContextNote(bareInput, { canOpenThread: false, canAsk: true }, "fr"),
    ).toContain("Aucun contexte supplémentaire");
    expect(actionQuestions(bareInput, "fr")).toEqual([
      "De quelles informations avez-vous besoin et pourquoi\u00a0?",
    ]);

    const resolvedSteps = makeAction({
      source: "orchestrator",
      kind: "input",
      status: "resolved",
      resolvedBy: "user",
      options: [],
      steps: [
        { id: "s1", kind: "confirm", heading: "Déploiement", question: "Publier maintenant ?" },
        {
          id: "s2",
          kind: "choice",
          heading: "Canal",
          question: "Quel canal ?",
          choices: [{ value: "beta", label: "Beta channel" }],
        },
      ],
      resolution: { answers: { s1: "yes", s2: "beta" }, locale: "fr" },
    });
    expect(formatResolvedAnswers(resolvedSteps, "en")).toEqual([
      { id: "s1", heading: "Déploiement", answer: "Confirmé" },
      { id: "s2", heading: "Canal", answer: "Beta channel" },
    ]);
    expect(formatActionResolution(resolvedSteps, "en").headline).toBe("2 étapes répondues");
  });

  it("falls back explicitly to app language for project picker and target guidance when conversation language is unconfirmed", () => {
    const picker = makeAction({
      spaceId: "spc_neutral" as SpaceId,
      kind: "input",
      sourceRef: "op_1",
      dedupeKey: "launch-picker:op_1",
      ask: "Choose a Project for “API v2.3.1”",
      summary: "JSON",
      options: [
        { id: "p1", label: "Docs · Laptop", hint: "/docs" },
        { id: "cancel", label: "Cancel launch" },
      ],
    });
    const guidance = makeAction({
      spaceId: "spc_neutral" as SpaceId,
      kind: "failed",
      sourceRef: "no_member",
      dedupeKey: "launch-guide:spc_neutral:no_member:op_2",
      ask: "Link a Project to this Space",
      summary:
        "This Space has no linked Project. Ask a Space manager to link the checkout under Projects. Echo will not retry automatically.",
      options: [{ id: "dismiss", label: "Close without retrying" }],
    });

    // No confirmed conversation language -> explicit fallback to App Language
    expect(resolveClientActionLocale(picker, { appLanguage: "fr" }).locale).toBe("fr");
    expect(resolveClientActionLocale(picker, { appLanguage: "en" }).locale).toBe("en");
    expect(resolveClientActionLocale(picker, { appLanguage: "de" }).locale).toBe("en");
    expect(resolveClientActionLocale(guidance, { appLanguage: "fr" }).locale).toBe("fr");
    expect(decisionPanelCopy("fr").closeWithoutRetrying).toBe("Fermer sans réessayer");
    expect(resolveClientActionLocale(guidance, { appLanguage: "en" }).locale).toBe("en");
    expect(decisionPanelCopy("en").closeWithoutRetrying).toBe("Close without retrying");
    const project = presentActionForDisplay(picker, { appLanguage: "fr" });
    expect(project.ask).toBe("Choisir un projet pour « API v2.3.1 »");
    expect(project.summary).toBe("JSON");
    expect(project.optionLabel(picker.options[0]!)).toBe("Docs · Laptop");
    expect(project.optionLabel(picker.options[1]!)).toBe("Annuler le lancement");
    const setup = presentActionForDisplay(guidance, { appLanguage: "fr" });
    expect(setup.ask).toBe("Lier un projet à cet espace");
    expect(setup.summary).toContain("Echo ne réessaiera pas automatiquement.");
    expect(setup.optionLabel(guidance.options[0]!)).toBe("Fermer sans réessayer");
    const saved = presentActionForDisplay(
      { ...picker, status: "resolved", resolution: { optionId: "cancel", locale: "fr" } },
      { appLanguage: "en" },
    );
    expect(saved.ask).toBe(project.ask);
    expect(saved.optionLabel(picker.options[1]!)).toBe("Annuler le lancement");
  });

  it("separates app UI chrome from decision copy across all four EN/FR language pairs", () => {
    const frPref = makeAction({
      proposal: { kind: "preference", text: "Privilégier les résumés courts." },
      ask: "Save this Space preference?",
      summary:
        "Privilégier les résumés courts.\n\nThis guides the orchestrator. It cannot change permissions.",
    });
    const enPref = makeAction({
      proposal: { kind: "preference", text: "Prefer short summaries." },
      ask: "Save this Space preference?",
      summary:
        "Prefer short summaries.\n\nThis guides the orchestrator. It cannot change permissions.",
    });

    const cases = [
      {
        app: "en" as const,
        action: enPref,
        expectedDecision: "en" as const,
        expectedKind: "Approval",
        expectedHistory: "By you",
        expectedAsk: "Save this Space preference?",
      },
      {
        app: "en" as const,
        action: frPref,
        expectedDecision: "fr" as const,
        expectedKind: "Approval",
        expectedHistory: "By you",
        expectedAsk: "Enregistrer cette préférence pour cet espace\u00a0?",
      },
      {
        app: "fr" as const,
        action: enPref,
        expectedDecision: "en" as const,
        expectedKind: "Approbation",
        expectedHistory: "Par vous",
        expectedAsk: "Save this Space preference?",
      },
      {
        app: "fr" as const,
        action: frPref,
        expectedDecision: "fr" as const,
        expectedKind: "Approbation",
        expectedHistory: "Par vous",
        expectedAsk: "Enregistrer cette préférence pour cet espace\u00a0?",
      },
    ];

    for (const c of cases) {
      const presented = presentActionForDisplay(c.action, { appLanguage: c.app });
      expect(presented.locale).toBe(c.expectedDecision);
      expect(presented.ask).toBe(c.expectedAsk);
      // App chrome tracks app language independently of conversation locale
      expect(actionKindLabel(c.action, c.app)).toBe(c.expectedKind);
      expect(
        decisionHistoryLabel({ ...c.action, status: "resolved", resolvedBy: "user" }, c.app),
      ).toBe(c.expectedHistory);
      // Recommendation framing tracks decision locale
      expect(actionOptionCopy(presented.locale).recommended).toBe(
        c.expectedDecision === "fr" ? "Recommandé" : "Recommended",
      );
    }

    // Legacy closed worker recovery without a report list preserves stored English in a French app
    const legacyEmptyRecovery = makeAction({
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
    const emptyPage = makeRecoveryPage([]);
    const legacyResolved = presentActionForDisplay(legacyEmptyRecovery, {
      recoveryPage: { ...emptyPage, status: "resolved" },
      appLanguage: "fr",
    });
    expect(legacyResolved.locale).toBe("en");
    expect(legacyResolved.ask).toBe("Review unfinished worker reports?");
    expect(legacyResolved.optionLabel(legacyEmptyRecovery.options[1]!)).toBe(
      "Close without another review",
    );
  });

  it("explains honest close vs review consequences, all answer_request effects, and recovery save toasts in EN/FR", () => {
    const workerRec = makeAction({
      kind: "failed",
      dedupeKey: "worker-recovery:batch",
      ask: "Review unfinished work from 2 reports?",
      options: [
        { id: "retry", label: "Return for review" },
        { id: "dismiss", label: "Close without another review" },
      ],
    });
    const routeRec = makeAction({
      spaceId: null,
      kind: "failed",
      dedupeKey: "route-recovery:r1",
      ask: "Review the response from Alpha",
      options: [
        { id: "retry", label: "Request a review" },
        { id: "dismiss", label: "Close without another review" },
      ],
    });

    expect(decisionOptionHint(workerRec, "recovery", "dismiss", "en")).toContain(
      "cannot be reopened",
    );
    expect(decisionOptionHint(workerRec, "recovery", "dismiss", "en")).toContain(
      "without marking work complete",
    );
    expect(decisionOptionHint(workerRec, "recovery", "dismiss", "fr")).toContain(
      "ne pourra pas être rouverte",
    );
    expect(decisionOptionHint(workerRec, "recovery", "retry", "fr")).toContain(
      "ne présume pas qu’une exécution a eu lieu ou non",
    );
    expect(decisionOptionHint(routeRec, "recovery", "dismiss", "en")).toContain(
      "cannot be reopened",
    );
    expect(decisionOptionHint(routeRec, "recovery", "dismiss", "fr")).toContain(
      "ne pourra pas être rouverte",
    );

    expect(recoveryDecisionCopy("fr").statusChanged("resolved")).toBe(
      "Cette demande est désormais résolue.",
    );
    expect(recoveryDecisionCopy("en").statusChanged("resolved")).toBe(
      "This request is now resolved.",
    );

    // Every answer_request decision produces a distinct honest effect in EN and FR
    const baseReq = {
      kind: "answer_request" as const,
      environmentId: "env_1" as EnvironmentId,
      threadId: "thr_1" as ThreadId,
      requestId: "req_1",
      source: "t3_request" as const,
    };
    expect(actionEffectCopy({ ...baseReq, decision: "cancel" }, "en")).toBe(
      "Cancel the worker’s current task.",
    );
    expect(actionEffectCopy({ ...baseReq, decision: "cancel" }, "fr")).toBe(
      "Annuler la tâche en cours du worker.",
    );
    expect(actionEffectCopy({ ...baseReq, decision: "acceptForSession" }, "en")).toContain(
      "worker session",
    );
    expect(actionEffectCopy({ ...baseReq, decision: "acceptForSession" }, "fr")).toContain(
      "session du worker",
    );
    expect(actionEffectCopy({ ...baseReq, decision: "acceptAlways" }, "en")).toContain(
      "future sessions",
    );
    expect(actionEffectCopy({ ...baseReq, decision: "acceptAlways" }, "fr")).toContain(
      "prochaines sessions",
    );

    // Option effect lines appear localized on options with typed effects
    const publishOption = {
      id: "publish",
      label: "Publier maintenant",
      effect: {
        kind: "publish_branch" as const,
        environmentId: "env_1" as EnvironmentId,
        projectId: "prj_1" as ProjectId,
        threadId: "thr_1" as ThreadId,
        branch: "release/alpha20",
        force: false,
      },
    };
    expect(
      optionDetailLines(makeAction({ options: [publishOption] }), publishOption, "fr"),
    ).toEqual([{ kind: "consequence", text: "Publier release/alpha20." }]);

    // Saved toasts for worker and route recovery report exact close vs review outcome
    expect(
      actionSavedToast(
        { ...workerRec, status: "resolved", resolution: { optionId: "dismiss", locale: "fr" } },
        workerRec.ask,
        null,
        "en",
      ),
    ).toMatchObject({
      title: "Demande close sans nouvel examen",
      description: expect.stringContaining("ne peut pas être rouverte"),
      type: "success",
    });
    expect(
      actionSavedToast(
        { ...workerRec, status: "resolved", resolution: { optionId: "retry", locale: "en" } },
        workerRec.ask,
        null,
        "fr",
      ),
    ).toMatchObject({
      title: "Returned for review",
      description: expect.stringContaining("Execution is tracked separately"),
      type: "success",
    });
    expect(
      actionSavedToast(
        { ...routeRec, status: "resolved", resolution: { optionId: "dismiss", locale: "en" } },
        routeRec.ask,
        null,
        "en",
      ),
    ).toMatchObject({
      title: "Closed without another review",
      description: expect.stringContaining("cannot be reopened"),
      type: "success",
    });
  });
});
