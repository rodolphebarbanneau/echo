import type { EchoClientState } from "@echo/client/sync";
import {
  DEFAULT_ACTION_LOCALE,
  deriveProviderInputAsk,
  detectActionConversationLocale,
  detectConversationLocale,
  extractActionConversationTexts,
  isWorkerRecovery,
  pinnedResolutionLocale,
  presentSystemActionCopy,
  quoteForLocale,
  resolveActionLocale,
  storedSystemActionLocale,
  type Action,
  type ActionId,
  type ActionLocale,
  type EffectPayload,
  type RecoveryPage,
  type SpaceId,
} from "@echo/contracts";

export type ActionLocaleStateSlice = Pick<
  EchoClientState,
  "actions" | "rules" | "goals" | "checks" | "spaces"
>;

export interface ResolvedClientActionLocale {
  readonly locale: ActionLocale;
  readonly confirmedConversationLocale: ActionLocale | null;
}

/** Extract natural-language report titles, summaries, and items from a hydrated RecoveryPage. */
export function recoveryPageTexts(page: RecoveryPage | null | undefined): string[] {
  if (!page) return [];
  const texts: string[] = [];
  for (const report of page.reports) {
    if (report.title.trim()) texts.push(report.title);
    if (report.summary.trim()) texts.push(report.summary);
    for (const item of report.items) {
      if (item.trim()) texts.push(item);
    }
  }
  return texts;
}

/** Conservatively detect confirmed conversation locale from a hydrated RecoveryPage. */
export function detectRecoveryPageLocale(
  page: RecoveryPage | null | undefined,
): ActionLocale | null {
  return detectConversationLocale(recoveryPageTexts(page));
}

// Lightweight reactive store holding ONLY the 2-letter confirmed locale ("en" | "fr")
// observed from access-scoped RecoveryPage views. Never stores report text, titles, or IDs.
const observedRecoveryByKey = new Map<string, Map<string, ActionLocale>>();
const observedRecoveryListeners = new Set<() => void>();

export function recoveryLocaleKey(
  action: Pick<Action, "id" | "createdAt" | "status" | "spaceId">,
): string {
  return JSON.stringify([action.id, action.createdAt, action.status, action.spaceId]);
}

export function setObservedRecoveryLocale(
  key: string,
  ownerToken: string,
  locale: ActionLocale | null,
): void {
  const prev = getObservedRecoveryLocale(key);
  let owners = observedRecoveryByKey.get(key);
  if (locale === null) {
    if (!owners?.delete(ownerToken)) return;
    if (owners.size === 0) observedRecoveryByKey.delete(key);
  } else {
    if (!owners) {
      owners = new Map();
      observedRecoveryByKey.set(key, owners);
    }
    if (owners.get(ownerToken) === locale) return;
    owners.set(ownerToken, locale);
  }
  if (getObservedRecoveryLocale(key) !== prev) {
    for (const listener of observedRecoveryListeners) listener();
  }
}

export function getObservedRecoveryLocale(key: string): ActionLocale | null {
  const owners = observedRecoveryByKey.get(key);
  if (!owners || owners.size === 0) return null;
  let latest: ActionLocale | null = null;
  for (const value of owners.values()) latest = value;
  return latest;
}

export function subscribeObservedRecoveryLocale(listener: () => void): () => void {
  observedRecoveryListeners.add(listener);
  return () => {
    observedRecoveryListeners.delete(listener);
  };
}

/** Conservatively infer confirmed conversation locale for a Space (or Root when spaceId is null)
 * from synced workspace state when an individual Action carries no confirmed language itself. */
export function detectSpaceConversationLocale(
  state: ActionLocaleStateSlice | null | undefined,
  spaceId: SpaceId | null | undefined,
  excludeActionId?: ActionId,
): ActionLocale | null {
  if (!state) return null;
  const targetSpaceId = spaceId ?? null;

  // 1. Recent Actions in the same Space/Root (newest first), skipping Echo's own English wrappers.
  const spaceActions: Action[] = [];
  for (const candidate of state.actions.values()) {
    if (candidate.spaceId !== targetSpaceId) continue;
    if (excludeActionId && candidate.id === excludeActionId) continue;
    spaceActions.push(candidate);
  }
  spaceActions.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  for (const candidate of spaceActions.slice(0, 20)) {
    if (storedSystemActionLocale(candidate) === "fr") return "fr";
    const direct = detectConversationLocale(extractActionConversationTexts(candidate));
    if (direct) return direct;
  }

  if (!targetSpaceId) return null;

  // 2. Enabled learned rules in the Space.
  const ruleTexts: string[] = [];
  for (const rule of state.rules.values()) {
    if (rule.spaceId === targetSpaceId && rule.enabled && rule.text.trim()) {
      ruleTexts.push(rule.text);
    }
  }
  const fromRules = detectConversationLocale(ruleTexts);
  if (fromRules) return fromRules;

  // 3. Goals and checks in the Space.
  const goalTexts: string[] = [];
  const spaceGoalIds = new Set<string>();
  for (const goal of state.goals.values()) {
    if (goal.spaceId !== targetSpaceId) continue;
    spaceGoalIds.add(goal.id);
    if (goal.title.trim()) goalTexts.push(goal.title);
  }
  for (const check of state.checks.values()) {
    if (!spaceGoalIds.has(check.goalId)) continue;
    if (check.text.trim()) goalTexts.push(check.text);
    if (check.expectedProof?.trim()) goalTexts.push(check.expectedProof);
  }
  const fromGoals = detectConversationLocale(goalTexts);
  if (fromGoals) return fromGoals;

  // 4. Space description and name.
  const space = state.spaces.get(targetSpaceId);
  if (space) {
    const fromSpace = detectConversationLocale([space.description, space.name]);
    if (fromSpace) return fromSpace;
  }

  return null;
}

/** Resolve the decision locale for an Action on the client:
 * 1. Confirmed conversation locale from stored French template, direct authored text,
 *    or hydrated RecoveryPage reports
 * 2. Confirmed conversation locale from Space history (only when Action itself is neutral)
 * 3. Explicit fallback to the app language (General → Language)
 * 4. Default locale ("en") */
export function resolveClientActionLocale(
  action: Action | null | undefined,
  options?: {
    readonly state?: ActionLocaleStateSlice | null | undefined;
    readonly recoveryPage?: RecoveryPage | null | undefined;
    readonly observedRecoveryLocale?: ActionLocale | null | undefined;
    readonly appLanguage?: string | null | undefined;
    readonly fallbackLocale?: string | null | undefined;
  },
): ResolvedClientActionLocale {
  const pinned = pinnedResolutionLocale(action);
  if (pinned) {
    return { locale: pinned, confirmedConversationLocale: pinned };
  }
  const extraTexts = recoveryPageTexts(options?.recoveryPage);
  const direct = detectActionConversationLocale(action, extraTexts);
  const fromObserved =
    direct ??
    (action && isWorkerRecovery(action) ? (options?.observedRecoveryLocale ?? null) : null);
  const confirmedConversationLocale =
    fromObserved ??
    (action && options?.state
      ? detectSpaceConversationLocale(options.state, action.spaceId, action.id)
      : null);
  // For legacy closed non-recovery Actions without a pinned resolution.locale,
  // keep the stored system template locale so switching app language never re-translates old answers.
  if (
    confirmedConversationLocale === null &&
    action &&
    !isWorkerRecovery(action) &&
    (action.status === "resolved" || action.status === "dismissed" || action.status === "expired")
  ) {
    const stored = storedSystemActionLocale(action);
    if (stored) {
      return { locale: stored, confirmedConversationLocale: null };
    }
  }
  const locale = resolveActionLocale({
    conversationLocale: confirmedConversationLocale,
    appLanguage: options?.appLanguage,
    fallbackLocale: options?.fallbackLocale,
  });
  return { locale, confirmedConversationLocale };
}

/** Pure, non-mutating display projection combining decision locale resolution,
 * system-template localization, and verbatim provider/user text preservation. */
export function presentActionForDisplay(
  action: Action,
  options?: {
    readonly state?: ActionLocaleStateSlice | null | undefined;
    readonly recoveryPage?: RecoveryPage | null | undefined;
    readonly observedRecoveryLocale?: ActionLocale | null | undefined;
    readonly appLanguage?: string | null | undefined;
    readonly fallbackLocale?: string | null | undefined;
    readonly subject?: string | null | undefined;
    readonly overrideLocale?: ActionLocale | undefined;
  },
) {
  const resolved = resolveClientActionLocale(action, options);
  const locale = options?.overrideLocale ?? resolved.locale;
  const presented = presentSystemActionCopy(action, locale, {
    confirmedConversationLocale: resolved.confirmedConversationLocale,
  });
  const ask =
    action.source === "engine"
      ? presented.ask
      : deriveProviderInputAsk(action, { subject: options?.subject });
  return {
    locale,
    confirmedConversationLocale: resolved.confirmedConversationLocale,
    ask,
    summary: presented.summary,
    optionLabel: presented.optionLabel,
  };
}

// ---------------------------------------------------------------------------
// Reusable decision UI copy (English & French)
// ---------------------------------------------------------------------------

export function reportChangeCopy(
  locale: ActionLocale,
  history: boolean,
  restart: boolean,
  count: number,
) {
  if (locale === "fr") {
    const verb = restart ? "Relancer" : history ? "Arrêter" : "Enregistrer et arrêter";
    return {
      title: `${verb} ${count} élément${count === 1 ? "" : "s"}`,
      review: restart ? "Vérifier la relance" : "Vérifier les arrêts",
      answer: history ? "Réponse enregistrée" : "Votre réponse",
      explanation: restart
        ? "Echo remettra ces éléments dans la file pour examen. Les opérations précédentes ne seront pas répétées. Vérifiez ce qui a déjà été fait avant d’autoriser de nouveaux travaux."
        : "Ces éléments resteront à l’arrêt jusqu’à leur relance, même si votre réponse demande de continuer. Les workers en cours et les vérifications des objectifs restent inchangés.",
      stopped: "Un prérequis reste à l’arrêt. Cet élément risque de rester bloqué.",
      waiting: "Un prérequis reste en cours. Cet élément attendra sa fin.",
      reviewNeeded: "Un prérequis doit encore être vérifié avant de pouvoir continuer.",
      back: "Retour",
    };
  }
  const verb = restart ? "Restart" : history ? "Stop" : "Save and stop";
  return {
    title: `${verb} ${count} ${count === 1 ? "item" : "items"}`,
    review: restart ? "Review restart" : "Review stops",
    answer: history ? "Saved answer" : "Your answer",
    explanation: restart
      ? "Echo will return these items to the queue for review. Restarting does not repeat a previous operation. Check what already happened before authorizing any new work."
      : "These items cannot run until you restart them, even if your answer asks Echo to continue. Running workers and Goal checks stay unchanged.",
    stopped: "A prerequisite is still stopped. This item may stay blocked.",
    waiting: "A prerequisite is still open. This item will wait until it finishes.",
    reviewNeeded: "A prerequisite still needs review before this item can run.",
    back: "Back",
  };
}

export function decisionPanelCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      heading: "Votre décision",
      closeWithoutRetrying: "Fermer sans réessayer",
      privateStepLabel: "Étape privée",
      workerQuestionLabel: "Question du worker",
      privateLinked:
        "Saisissez les informations privées uniquement dans l’invite sécurisée du worker. Cette action se met à jour automatiquement.",
      privateUnlinked:
        "Le fil du worker est indisponible. Ne saisissez aucune information privée dans la discussion.",
      nativeLinked:
        "Répondez à cette question dans le fil du worker. Cette action se met à jour automatiquement.",
      nativeUnlinked: "Le fil du worker est indisponible.",
      openWorkerThread: "Ouvrir le fil du worker",
      deniedChangeRules:
        "La modification des règles de l’espace nécessite l’accès aux paramètres de l’espace de travail.",
      deniedSavePermission:
        "L’enregistrement de l’autorisation nécessite l’accès aux paramètres de l’espace de travail.",
      alwaysAllowTitle: "Toujours autoriser les demandes correspondantes\u00a0?",
      alwaysAllowNote:
        "Le fournisseur pourra approuver les demandes correspondantes lors des prochaines sessions sans vous le redemander.",
      goBack: "Retour",
      alwaysAllowConfirm: "Toujours autoriser",
    } as const;
  }
  return {
    heading: "Your decision",
    closeWithoutRetrying: "Close without retrying",
    privateStepLabel: "Private step",
    workerQuestionLabel: "Worker question",
    privateLinked:
      "Enter private information only in the worker’s secure prompt. This Action updates automatically.",
    privateUnlinked: "The worker thread is unavailable. Keep private information out of chat.",
    nativeLinked: "Complete this question in the worker thread. This Action updates automatically.",
    nativeUnlinked: "The worker thread is unavailable.",
    openWorkerThread: "Open worker thread",
    deniedChangeRules: "Changing Space rules requires access to workspace settings.",
    deniedSavePermission: "Saving permission requires access to workspace settings.",
    alwaysAllowTitle: "Always allow matching requests?",
    alwaysAllowNote:
      "The provider can approve matching requests in future sessions without asking you again.",
    goBack: "Go back",
    alwaysAllowConfirm: "Always allow",
  } as const;
}

function proposalApproveSummary(action: Action, locale: ActionLocale): string {
  const proposal = action.proposal;
  if (locale === "fr") {
    switch (proposal?.kind) {
      case "check":
        return "Inclure cette vérification dans l’objectif. Cela ne la marque pas comme atteinte et n’autorise aucune commande.";
      case "goal":
        return {
          delete:
            "Supprimer définitivement l’objectif et ses vérifications. Les fils des workers restent disponibles.",
          pause:
            "Arrêter de planifier de nouvelles tâches pour cet objectif. Les fils existants restent disponibles.",
          resume: "Autoriser Echo à poursuivre le travail sur les vérifications restantes.",
        }[proposal.operation];
      case "preference":
        return "Orienter les tâches futures dans cet espace sans modifier les permissions.";
      case "ask_before_steering":
        return "Exiger votre approbation chaque fois qu’Echo démarre ou oriente un worker dans cet espace.";
      case "ask_before_merging":
        return "Exiger votre approbation avant qu’Echo fusionne une pull request dans cet espace.";
      case "protect_branch":
        return `Appliquer la protection de branche à ${quoteForLocale(proposal.branch, "fr")} dans cet espace.`;
      default:
        return "Démarrer un worker supervisé pour cette tâche. Vous gérez la connexion, les jetons et les codes de vérification dans le navigateur.";
    }
  }
  switch (proposal?.kind) {
    case "check":
      return "Include this check in the Goal. This does not mark it met or authorize any command.";
    case "goal":
      return {
        delete: "Delete the Goal and its checks permanently. Worker threads stay available.",
        pause: "Stop scheduling new work for this Goal. Existing threads remain available.",
        resume: "Allow Echo to continue work on the remaining checks.",
      }[proposal.operation];
    case "preference":
      return "Guide future work in this Space without changing permissions.";
    case "ask_before_steering":
      return "Require your approval each time Echo starts or steers a worker in this Space.";
    case "ask_before_merging":
      return "Require your approval before Echo merges a pull request in this Space.";
    case "protect_branch":
      return `Apply branch protection to ${quoteForLocale(proposal.branch, "en")} in this Space.`;
    default:
      return "Start a supervised worker for this task. You handle sign-in, tokens and verification codes in the browser.";
  }
}

export function decisionOptionHint(
  action: Action,
  decision: "recovery" | "delivery" | "manual" | "permission" | "assistance" | "proposal",
  optionId: string,
  locale: ActionLocale,
): string {
  const fr = locale === "fr";
  if (decision === "recovery") {
    if (action.dedupeKey.startsWith("route-recovery:")) {
      if (fr) {
        return optionId === "retry"
          ? "Demander à Root de réexaminer la réponse enregistrée. Cela ne relance pas le travail de l’espace."
          : "Clore la demande sans nouvel examen par Root.";
      }
      return optionId === "retry"
        ? "Ask Root to review the saved response again. This does not repeat the Space’s work."
        : "Close the request without another review by Root.";
    }
    if (fr) {
      return optionId === "retry"
        ? "L’orchestrateur examinera ces rapports pour planifier la suite. Ce choix ne relance aucune commande."
        : "Les tâches quittent la file d’examen. Aucune n’est marquée comme terminée.";
    }
    return optionId === "retry"
      ? "Return these reports to the Orchestrator to plan the next steps. This choice repeats no commands."
      : "Leave the work out of the review queue. Nothing is marked complete.";
  }
  if (decision === "delivery") {
    if (fr) {
      return optionId === "inspect_delivery"
        ? "Vérifier si le worker a reçu votre réponse sans la renvoyer."
        : "Fermer cet avis et conserver la réponse enregistrée inchangée.";
    }
    return optionId === "inspect_delivery"
      ? "Check whether the worker received your answer without sending it again."
      : "Close this notice and leave the saved answer unchanged.";
  }
  if (decision === "manual") {
    if (fr) {
      if (optionId === "ready") {
        return "Confirmer que vous avez terminé la configuration en privé. N’indiquez aucun identifiant dans la discussion.";
      }
      if (optionId === "blocked") {
        return "Indiquer à Echo que la configuration reste bloquée.";
      }
      return "Arrêter sans confirmer l’accès.";
    }
    if (optionId === "ready") {
      return "Confirm you finished setup privately. Keep credentials out of chat.";
    }
    if (optionId === "blocked") return "Let Echo know setup is still blocked.";
    return "Stop without confirming access.";
  }
  if (decision === "permission") {
    if (fr) {
      switch (optionId) {
        case "approve":
          return "Autoriser cette demande une seule fois.";
        case "acceptForSession":
          return "Autoriser les demandes correspondantes pendant cette session du worker.";
        case "acceptAlways":
          return "Enregistrer l’autorisation pour les demandes correspondantes lors des prochaines sessions.";
        case "cancel":
          return "Annuler la tâche en cours du worker.";
        default:
          return "Refuser cette demande et en informer le worker.";
      }
    }
    switch (optionId) {
      case "approve":
        return "Allow this request once.";
      case "acceptForSession":
        return "Allow matching requests during this worker session.";
      case "acceptAlways":
        return "Save permission for matching requests in future sessions.";
      case "cancel":
        return "Cancel the worker’s current task.";
      default:
        return "Deny this request and notify the worker.";
    }
  }
  if (optionId === "approve") return proposalApproveSummary(action, locale);
  if (optionId === "manual") {
    return fr
      ? "Garder la main sur cette tâche. Echo attendra votre retour."
      : "Keep control of this task. Echo will wait for your update.";
  }
  if (action.proposal?.kind === "check") {
    return fr ? "Retirer cette vérification proposée." : "Remove this proposed check.";
  }
  if (decision === "assistance") {
    return fr
      ? "Ne pas démarrer de worker pour cette tâche."
      : "Do not start a worker for this task.";
  }
  if (action.proposal?.kind === "goal") {
    return fr
      ? "Conserver l’objectif et ses vérifications tels quels."
      : "Keep the Goal and its checks as they are.";
  }
  return fr ? "Conserver les paramètres actuels de l’espace." : "Keep the current Space settings.";
}

export function actionEffectCopy(
  effect: EffectPayload,
  locale: ActionLocale = DEFAULT_ACTION_LOCALE,
): string {
  if (locale === "fr") {
    switch (effect.kind) {
      case "launch_thread":
        return (
          [
            effect.supervisedAssistance ? "Démarrer un worker supervisé" : "Démarrer un worker",
            effect.useWorktree ? "dans un nouveau worktree" : "",
            effect.baseBranch ? `depuis ${effect.baseBranch}` : "",
          ]
            .filter(Boolean)
            .join(" ") + "."
        );
      case "send_message":
        return "Envoyer un message au worker.";
      case "settle_thread":
        return "Déplacer le fil du worker vers Terminés.";
      case "answer_request":
        if (effect.decision === "approve") return "Approuver la demande du worker.";
        if (effect.decision === "reject") return "Refuser la demande du worker.";
        return "Envoyer la réponse au worker.";
      case "publish_branch":
        return (effect.force ? "Pousser de force " : "Publier ") + effect.branch + ".";
      case "open_pr":
        return `Ouvrir une pull request${effect.draft ? " en brouillon" : ""} de ${effect.branch} vers ${effect.baseBranch}.`;
      case "merge_pr":
        return `Fusionner #${effect.pullRequestNumber} dans ${effect.targetBranch} (${effect.method}) au commit ${effect.expectedHeadSha.slice(0, 12)}.`;
    }
  }
  switch (effect.kind) {
    case "launch_thread":
      return (
        [
          effect.supervisedAssistance ? "Start a supervised worker" : "Start a worker",
          effect.useWorktree ? "in a new worktree" : "",
          effect.baseBranch ? "from " + effect.baseBranch : "",
        ]
          .filter(Boolean)
          .join(" ") + "."
      );
    case "send_message":
      return "Send a message to the worker.";
    case "settle_thread":
      return "Move the worker thread to Settled.";
    case "answer_request":
      if (effect.decision === "approve") return "Approve the worker request.";
      if (effect.decision === "reject") return "Reject the worker request.";
      return "Send the response to the worker.";
    case "publish_branch":
      return (effect.force ? "Force-push " : "Publish ") + effect.branch + ".";
    case "open_pr":
      return `Open a ${effect.draft ? "draft " : ""}pull request from ${effect.branch} into ${effect.baseBranch}.`;
    case "merge_pr":
      return `Merge #${effect.pullRequestNumber} into ${effect.targetBranch} using ${effect.method} at ${effect.expectedHeadSha.slice(0, 12)}.`;
  }
}

export function actionImpactCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      sectionLabel: "Ce qui se passe ensuite",
      stoppingHold: "Arrêt des workers en cours. Les réponses sont en attente.",
      replyHold: "Reprenez l’automatisation pour envoyer votre réponse au worker.",
      approveHold: "Reprenez l’automatisation pour approuver ou démarrer le travail.",
      unknownProject: "Projet inconnu",
      unknownThread: "Fil inconnu",
      unknownMachine: "Machine inconnue",
      targetDetails: "Détails de la cible",
      machineId: "ID de machine",
      projectId: "ID de projet",
      threadId: "ID de fil",
      reviewLaunchApproval: "Examiner l’approbation de lancement",
      fullWorkerPrompt: "Instructions complètes du worker",
    } as const;
  }
  return {
    sectionLabel: "What happens next",
    stoppingHold: "Stopping workers. Replies are on hold.",
    replyHold: "Resume automation to send your reply to the worker.",
    approveHold: "Resume automation to approve or start work.",
    unknownProject: "Unknown project",
    unknownThread: "Unknown thread",
    unknownMachine: "Unknown machine",
    targetDetails: "Target details",
    machineId: "Machine ID",
    projectId: "Project ID",
    threadId: "Thread ID",
    reviewLaunchApproval: "Review launch approval",
    fullWorkerPrompt: "Full worker prompt",
  } as const;
}

export function actionRecoveryCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      undoButton: "Annuler…",
      reopenButton: "Rouvrir",
      askNextTime: "Me demander la prochaine fois",
      preferencePrefix: "Demander mon avis avant de traiter\u00a0: ",
      preferenceSavedTitle: "Préférence enregistrée",
      preferenceSavedDescription: (spaceName: string) =>
        `Ajoutée aux règles apprises de ${spaceName}.`,
      reopenedTitle: "Action rouverte",
      correctionSentDescription:
        "Correction envoyée. Vérifiez le fil du worker pour voir le résultat.",
      savePreferenceErrorTitle: "Impossible d’enregistrer la préférence",
      reopenErrorTitle: "Impossible de rouvrir l’action",
      dialogTitle: "Envoyer une correction au worker\u00a0?",
      dialogDescription:
        "La réouverture remet cette action dans votre file. Le worker peut tenter d’annuler la décision si vous envoyez cette instruction.",
      pausedNote: "Reprenez l’automatisation pour envoyer une correction.",
      cancel: "Annuler",
      reopenOnly: "Rouvrir uniquement",
      reopenAndSend: "Rouvrir et envoyer",
    } as const;
  }
  return {
    undoButton: "Undo…",
    reopenButton: "Reopen",
    askNextTime: "Ask me next time",
    preferencePrefix: "Ask me before handling: ",
    preferenceSavedTitle: "Preference saved",
    preferenceSavedDescription: (spaceName: string) => `Added to ${spaceName}’s learned rules.`,
    reopenedTitle: "Action reopened",
    correctionSentDescription: "Correction sent. Check the worker thread for the result.",
    savePreferenceErrorTitle: "Couldn’t save preference",
    reopenErrorTitle: "Couldn’t reopen Action",
    dialogTitle: "Send a correction to the worker?",
    dialogDescription:
      "Reopening puts this Action back in your queue. The worker can try to reverse the decision if you send this instruction.",
    pausedNote: "Resume automation to send a correction.",
    cancel: "Cancel",
    reopenOnly: "Reopen only",
    reopenAndSend: "Reopen and send",
  } as const;
}

export function assistanceNoticeCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      expired:
        "Cette approbation a expiré. Demandez une nouvelle requête à l’orchestrateur pour ouvrir un navigateur.",
      expiresPrefix: "L’approbation expire à ",
      expiresSuffix: " (15 minutes après la demande).",
      failedLaunch:
        "Echo n’a pas pu confirmer le démarrage du navigateur. Vérifiez le worker avant de demander une nouvelle approbation.",
      waitingHelper:
        "En attente du démarrage de l’assistant. Revenez sur cette approbation dans Actions → Par vous pour ouvrir le navigateur partagé.",
    } as const;
  }
  return {
    expired: "This approval expired. Ask the Orchestrator for a fresh request to start a browser.",
    expiresPrefix: "Approval expires at ",
    expiresSuffix: " (15 minutes after the request).",
    failedLaunch:
      "Echo couldn’t confirm the browser started. Check the worker before requesting fresh approval.",
    waitingHelper:
      "Waiting for the helper to start. Return to this approval under Actions → By you to open the shared browser.",
  } as const;
}

export function deliverySourceCopy(locale: ActionLocale) {
  return locale === "fr"
    ? { openOriginal: "Ouvrir la demande d’origine" }
    : { openOriginal: "Open original request" };
}

export function actionHistoryLabels(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      savedRuleLabel: "Règle enregistrée\u00a0: ",
      attachedContextLabel: "Contexte joint\u00a0: ",
      ruleSavedBadge: "Règle enregistrée",
      dismissedWithoutAnswer: "Action ignorée sans réponse",
      expiredStatus: "Expirée",
      resolvedFallback: "Résolue",
      answeredFallback: "Répondu",
      answeredSteps: (count: number) =>
        count === 1 ? "1 étape répondue" : `${count} étapes répondues`,
      followUpSent: "Suivi envoyé",
      replySent: "Réponse envoyée",
      prMerged: "Pull request fusionnée",
      handledForYou: "Traité pour vous",
      undoToastButton: "Annuler",
      reopenedToastTitle: "Action rouverte",
      saveErrorToastTitle: "Impossible d’enregistrer la modification",
    } as const;
  }
  return {
    savedRuleLabel: "Saved rule: ",
    attachedContextLabel: "Attached context: ",
    ruleSavedBadge: "Rule saved",
    dismissedWithoutAnswer: "Dismissed without answering",
    expiredStatus: "Expired",
    resolvedFallback: "Resolved",
    answeredFallback: "Answered",
    answeredSteps: (count: number) => `Answered ${count} ${count === 1 ? "step" : "steps"}`,
    followUpSent: "Follow-up sent",
    replySent: "Reply sent",
    prMerged: "Pull request merged",
    handledForYou: "Handled for you",
    undoToastButton: "Undo",
    reopenedToastTitle: "Action reopened",
    saveErrorToastTitle: "Couldn't save change",
  } as const;
}

export function actionToastCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      launchCancelledTitle: "Lancement annulé",
      launchCancelledDescription: "Aucun worker n’a été démarré.",
      projectSelectedTitle: "Projet sélectionné",
      projectSelectedDescription:
        "Echo vérifie la politique de l’espace et demande séparément si une approbation est requise.",
      answerSavedTitle: "Réponse enregistrée",
      trackingDeliveryDescription: "Echo suit la transmission vers le worker.",
      decisionRecordedTitle: "Décision enregistrée",
    } as const;
  }
  return {
    launchCancelledTitle: "Launch cancelled",
    launchCancelledDescription: "No worker started.",
    projectSelectedTitle: "Project selected",
    projectSelectedDescription:
      "Echo checks the Space policy and asks separately if approval is required.",
    answerSavedTitle: "Answer saved",
    trackingDeliveryDescription: "Echo is tracking delivery to the worker.",
    decisionRecordedTitle: "Decision recorded",
  } as const;
}

export function missingContextCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      openBoth:
        "Aucun contexte supplémentaire n’était joint à cette question. Ouvrez le fil lié ou utilisez Demander d’abord avant de répondre.",
      openThread:
        "Aucun contexte supplémentaire n’était joint à cette question. Ouvrez le fil lié avant de répondre.",
      openAsk:
        "Aucun contexte supplémentaire n’était joint à cette question. Utilisez Demander d’abord pour clarifier ce qui a changé et l’impact de chaque réponse.",
      openNone: "Aucun contexte supplémentaire n’était joint à cette question.",
      closedThread:
        "Aucun contexte supplémentaire n’a été enregistré avec cette décision. Ouvrez le fil lié pour plus de détails.",
      closedNone: "Aucun contexte supplémentaire n’a été enregistré avec cette décision.",
    } as const;
  }
  return {
    openBoth:
      "No extra context was included with this question. Open the linked thread or use Ask first before answering.",
    openThread:
      "No extra context was included with this question. Open the linked thread before answering.",
    openAsk:
      "No extra context was included with this question. Use Ask first to clarify what changed and what each answer affects.",
    openNone: "No extra context was included with this question.",
    closedThread:
      "No extra context was recorded with this decision. Open the linked thread for details.",
    closedNone: "No extra context was recorded with this decision.",
  } as const;
}

export function actionQuestionsCopy(locale: ActionLocale) {
  if (locale === "fr") {
    return {
      recoveryRemaining: "Qu’est-ce qui doit encore être réexaminé\u00a0?",
      recoveryClose: "Que se passe-t-il si je clos cette demande\u00a0?",
      whyRecommended: "Pourquoi recommandez-vous ce choix\u00a0?",
      whatIfDecline: "Que se passe-t-il si je refuse\u00a0?",
      whatIfApprove: "Qu’est-ce qui changerait si j’approuve\u00a0?",
      whatNeeded: "De quelles informations avez-vous besoin et pourquoi\u00a0?",
      explainInput: "De quoi avez-vous besoin et comment utiliserez-vous ma réponse\u00a0?",
      explainDecision:
        "Expliquez cette décision simplement. Qu’est-ce que chaque choix modifierait\u00a0?",
    } as const;
  }
  return {
    recoveryRemaining: "What still needs review?",
    recoveryClose: "What happens if I close this request?",
    whyRecommended: "Why do you recommend this?",
    whatIfDecline: "What happens if I decline?",
    whatIfApprove: "What would change if I approve?",
    whatNeeded: "What information do you need from me, and why?",
    explainInput: "What do you need from me, and how will you use my answer?",
    explainDecision: "Explain this decision in plain terms. What would each choice change?",
  } as const;
}
