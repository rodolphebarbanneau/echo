import type { ActionId, EnvironmentId, SpaceId, ThreadId } from "@echo/contracts";
import type { FleetMirror } from "../fleet/FleetMirror.ts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";
import { isPrivateSetup, redactCredentials } from "../redaction.ts";
import { nowIso } from "../time.ts";
import { assistanceTaskSummary } from "./ActionProposals.ts";
import { isSupervisedBrowserThread } from "./assistanceThread.ts";

export type AssistanceViewState =
  | "active"
  | "human_control"
  | "dialog"
  | "paused"
  | "stalled"
  | "read_only"
  | "disconnected"
  | "missing"
  | "ambiguous"
  | "unavailable";

export type AssistanceControl =
  | "shared_browser_open"
  | "open_shared_browser"
  | "open_specific_tab"
  | "resume_viewer"
  | "reconnect"
  | "release_control"
  | "shared_browser_dialog"
  | "open_in_helper_thread"
  | "open_helper_thread"
  | "check_again";

export interface AssistanceBrowserStatus {
  readonly state: AssistanceViewState;
  readonly visible: boolean;
  /** Safe short tab labels only (for example, `tab_3`), never URLs, titles, epochs or secrets. */
  readonly tabLabels: ReadonlyArray<string>;
  readonly controlOwner: "agent" | "human" | null;
  readonly checkedAt: string;
  readonly limit?: string;
}

export interface AssistanceStatusChoice {
  readonly label: string;
  readonly consequence: string;
}

export interface AssistanceStatusGuidance {
  readonly task: string;
  readonly verifiedState: string;
  readonly nextStep: string;
  readonly summary: string;
  readonly availableControls: ReadonlyArray<AssistanceControl>;
  readonly needsUserAction: boolean;
  readonly suggestedChoices?: ReadonlyArray<AssistanceStatusChoice>;
}

export interface AssistanceStatusReport extends AssistanceBrowserStatus {
  readonly approvalActionId: ActionId | null;
  readonly task: string;
  readonly turnEnded: boolean;
  readonly guidance: AssistanceStatusGuidance;
}

/** Match the short ID shown by AssistanceSession without leaking server epochs or arbitrary text. */
export function shortAssistanceTabLabel(tabId: string, position: number): string {
  return /^(tab_[a-z0-9]{1,24})(?:_|$)/iu.exec(tabId)?.[1] ?? `tab ${position + 1}`;
}

export function unavailableAssistanceStatus(
  limit: string,
  tabLabels: ReadonlyArray<string> = [],
  checkedAt: string = nowIso(),
): AssistanceBrowserStatus {
  return {
    state: "unavailable",
    visible: false,
    tabLabels: [...tabLabels],
    controlOwner: null,
    checkedAt,
    limit,
  };
}

export function isSupervisedAssistanceThread(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  const managed = store.getManagedThread(environmentId, threadId);
  return Boolean(
    managed?.managed &&
    managed.launchedByEcho &&
    managed.purpose === "helper" &&
    managed.spaceId === spaceId &&
    (managed.assistanceActionId || isSupervisedBrowserThread(threadId)),
  );
}

function cleanTaskLabel(raw: string | null | undefined): string {
  const trimmed = redactCredentials(raw ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.!?:;]+$/u, "")
    .trim();
  if (!trimmed || /^supervised assistance$/iu.test(trimmed)) return "The supervised browser task";
  return trimmed.slice(0, 140);
}

export function getSupervisedAssistanceContext(
  store: OrchestrationStore,
  spaceId: SpaceId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  fallbackTitle?: string | null,
): { readonly approvalActionId: ActionId | null; readonly task: string } | null {
  const managed = store.getManagedThread(environmentId, threadId);
  if (
    !managed?.managed ||
    !managed.launchedByEcho ||
    managed.purpose !== "helper" ||
    managed.spaceId !== spaceId ||
    (!managed.assistanceActionId && !isSupervisedBrowserThread(threadId))
  ) {
    return null;
  }
  const approval = managed.assistanceActionId
    ? store.actions.getAction(managed.assistanceActionId)
    : null;
  const approvedTask =
    approval &&
    approval.spaceId === spaceId &&
    approval.status === "resolved" &&
    approval.resolution?.optionId === "approve"
      ? assistanceTaskSummary(approval.summary)
      : null;
  return {
    approvalActionId: approval && approval.spaceId === spaceId ? approval.id : null,
    task: cleanTaskLabel(approvedTask || fallbackTitle),
  };
}

const diagnosticOptionOnly =
  /^(?:yes|no|oui|non|sí|si|ja|nein|visible|not visible|hidden|connected|disconnected|paused|reconnected|still (?:blank|hidden|paused|disconnected|loading|not visible)|i (?:see|don['’]t see|can see|can['’]t see) it|control released|handed back)(?:[.! ]*)$/iu;

// A longer answer can still be a diagnostic ("Yes, I see the reconnect button").
// Do not match options that actually decide whether the task should continue.
const viewerConfirmation =
  /^(?:(?:yes|no)[,.:! ]+)?(?:i )?(?:(?:can |cannot |can['’]t |don['’]t |do not )?see (?:it|(?:the )?(?:reconnect(?: button)?|shared browser|shared view|tab))|(?:clicked|pressed|tried) (?:the )?reconnect(?: button)?|(?:still )?(?:blank|not visible|disconnected|visible))[.! ]*$/iu;
const externalReconnect =
  /\breconnect\b[^?]{0,80}\b(?:page|dashboard|app|website|router|gateway|vpn|portal)\b|\b(?:page|dashboard|app|website|router|gateway|vpn|portal)\b[^?]{0,80}\breconnect\b/iu;

const genuineTaskChoice =
  /(?<![\p{L}\p{N}_])(?:(?:check|complete|finish|review|do|handle)(?![\p{L}\p{N}_])[^?]{0,40}(?<![\p{L}\p{N}_])(?:myself|yourself|manually)|(?:keep|put|leave)(?![\p{L}\p{N}_])[^?]{0,40}(?<![\p{L}\p{N}_])on hold|(?:stop|cancel|abort|abandon|pause) (?:the |this )?(?:review|task|check|work|session)|(?:would you (?:like|rather|prefer)|do you (?:want|prefer))(?![\p{L}\p{N}_])[^?]{0,40}(?<![\p{L}\p{N}_])(?:to (?:check|complete|finish|review|do|handle|keep|hold|stop|publish|submit|proceed|continue)|finish|complete|manually|yourself)|should (?:i|we)\s+(?:publish|submit|save|send|delete|merge|approve|deploy|order|book|keep|hold|wait|stop|cancel|close)|(?:faut-il|préférez-vous|voulez-vous)(?![\p{L}\p{N}_])[^?]{0,50}(?<![\p{L}\p{N}_])(?:vous-même|toi-même|manuellement|en attente|en pause|publier|envoyer|valider|annuler|arrêter))(?![\p{L}\p{N}_])/iu;

const viewerControlDiagnostic =
  /(?<![\p{L}\p{N}_])(?:reconnect(?:ion)?\s+(?:button|control|link|option)|(?:click|press|hit|use|see|seeing|showing|find|have|tried|try)(?![\p{L}\p{N}_])[^?]{0,28}(?<![\p{L}\p{N}_])reconnect|open shared browser|open in helper thread|release control|hand(?:ed|ing)?\s+(?:control\s+back|back\s+control)|return(?:ed|ing)?\s+(?:browser\s+)?control|preview_status|bouton\s+(?:de\s+)?reconn?e(?:xion|cter)|cliqu(?:er|é)\s+sur\s+reconnecter|ouvrir\s+le\s+navigateur\s+partagé|rendre\s+le\s+contrôle|rendu\s+le\s+contrôle|botón\s+de\s+reconectar|abrir\s+(?:el\s+)?navegador\s+compartido|devolver\s+el\s+control|button\s+zum\s+erneuten\s+verbinden|geteilten\s+browser\s+öffnen|kontrolle\s+(?:freigeben|zurückgeben))(?![\p{L}\p{N}_])/iu;

const sharedViewSubject =
  /(?<![\p{L}\p{N}_])(?:shared\s+(?:browser|view|tab|screen|window|preview)|supervised\s+(?:browser|view|tab|session)|helper['’]?s?\s+(?:browser|tab|view|preview|window|screen)|blank\s+tab|browser\s+(?:preview|viewer|stream|display)|preview\s+(?:tab|window|stream|viewer|display)|interactive\s+viewer|screen\s?share|tab_[a-z0-9]+|navigateur\s+partagé|vue\s+partagée|onglet\s+partagé|onglet\s+vierge|aperçu\s+partagé|lecteur\s+interactif|écran\s+partagé|navegador\s+compartido|vista\s+compartida|pestaña\s+compartida|geteilte[rn]?\s+(?:browser|tab|ansicht)|interaktive[rn]?\s+viewer)(?![\p{L}\p{N}_])/iu;

const sharedViewStatePredicate =
  /(?<![\p{L}\p{N}_])(?:see|seeing|visible|visibility|display(?:ed|ing)?|shown|showing|appear(?:s|ed|ing)?|load(?:ed|ing)?|blank|black|frozen|stalled|frame|picture|image|stream|connect(?:ed|ing)?|disconnect(?:ed)?|attach(?:ed)?|reconnect(?:ed|ing)?|paused?|unpaused?|hidden|open(?:ed)?|closed?|missing|listed|available|active|live|read[- ]?only|control|confirm|working|still\s+there|multiple\s+tabs|several\s+tabs|which\s+tab|voir|voyez|vois|affiché[es]?|connecté[es]?|déconnecté[es]?|en\s+pause|figé[es]?|flux|contrôle|ouvert[es]?|fermé[es]?|listé[es]?|disponible|actif|active|lecture\s+seule|confirmer|plusieurs\s+onglets|quel\s+onglet|ver|ves|conectad[oa]|desconectad[oa]|pausad[oa]|confirmar|abiert[oa]|siehst|sehen|sichtbar|verbunden|getrennt|pausiert|kontrolle|bestätigen|offen|verfügbar)(?![\p{L}\p{N}_])/iu;

const directDisplayConfirmation =
  /(?:^(?:can|could|do|are|is|did|have|please)\b[^?]{0,40}\b(?:(?:see|seeing)\s+(?:the\s+|a\s+)?(?:display|screen|picture|preview|browser(?:\s+window)?|viewer|frame|tab)\b|(?:confirm|tell\s+me)\b[^?]{0,35}\b(?:visible|visibility|display(?:ed|ing)?|connected|attached|working|live|unpaused|paused)|(?:display|viewer|stream|picture|screen)\b[^?]{0,25}\b(?:visible|working|connected|disconnected|paused|stalled|live|showing|loaded|attached|blank)|connected\s+to\s+the\s+(?:browser|viewer|tab))\b|^(?:voyez-vous|peux-tu\s+voir|pouvez-vous\s+voir|est-ce\s+que)\b[^?]{0,40}\b(?:l['’]écran|l['’]aperçu|le\s+navigateur|l['’]image|le\s+lecteur|visible|connecté|en\s+pause))/iu;

/**
 * Identifies helper prompts that ask the user to diagnose Echo's observable shared-view state
 * or viewer controls. Never suppresses private setup, genuine task choices, or user-only observations.
 */
export function isAssistanceViewDiagnostic(text: string, options?: ReadonlyArray<string>): boolean {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return false;
  if (isPrivateSetup([normalized, ...(options ?? [])].join("\n"))) return false;
  if (
    options?.length &&
    options.some(
      (label) => !diagnosticOptionOnly.test(label.trim()) && !viewerConfirmation.test(label.trim()),
    )
  ) {
    return false;
  }
  if (genuineTaskChoice.test(normalized)) return false;
  if (
    externalReconnect.test(normalized) ||
    /\b(?:should|may|can|shall) (?:i|we)\s+(?:click|press|use|try|hit|reconnect)\b/iu.test(
      normalized,
    )
  )
    return false;
  if (viewerControlDiagnostic.test(normalized)) return true;
  if (sharedViewSubject.test(normalized) && sharedViewStatePredicate.test(normalized)) return true;
  return directDisplayConfirmation.test(normalized);
}

function waitingLead(task: string, activeRunning = false): string {
  if (activeRunning) return `${task}:`;
  return `${task} is waiting.`;
}

function defaultManualChoices(task: string): ReadonlyArray<AssistanceStatusChoice> {
  const shortTask = task.length <= 48 ? task : "this task";
  return [
    {
      label: `I’ll handle ${shortTask} myself`,
      consequence:
        "Moves the task into your hands so you can complete it directly without waiting on the shared browser.",
    },
    {
      label: `Keep ${shortTask} on hold`,
      consequence:
        "Leaves the task paused without starting another helper session or repeating browser checks.",
    },
  ];
}

export function describeAssistanceStatus(input: {
  readonly status: AssistanceBrowserStatus;
  readonly task: string;
  readonly turnEnded: boolean;
}): AssistanceStatusGuidance {
  const task = cleanTaskLabel(input.task);
  const { status, turnEnded } = input;
  const tabHint = status.tabLabels.length ? ` (${status.tabLabels.join(", ")})` : "";

  const afterTurn = (controls: AssistanceControl[]): AssistanceControl[] =>
    turnEnded ? [...controls, "open_in_helper_thread"] : controls;
  switch (status.state) {
    case "active": {
      const verifiedState =
        "Echo checked this helper’s shared view: it is open and visible under helper control.";
      const nextStep = turnEnded
        ? "The helper’s last turn ended. Open the helper thread (or choose Open in helper thread from the shared browser) to check its update or ask it to continue."
        : "No viewer action is needed. Keep the shared browser visible while the helper continues.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task, !turnEnded)} ${verifiedState} ${nextStep}`,
        availableControls: ["shared_browser_open", "open_in_helper_thread", "open_helper_thread"],
        needsUserAction: turnEnded,
      };
    }

    case "human_control": {
      const verifiedState =
        "Echo checked this helper’s shared view: it is visible, and you currently have browser control.";
      const nextStep = turnEnded
        ? "The helper’s last turn ended. When you’re ready, choose Release control, then Open in helper thread to ask it to continue."
        : "Choose Release control in the shared browser when you’re ready for the helper to continue.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: afterTurn(["release_control"]),
        needsUserAction: true,
      };
    }

    case "dialog": {
      const verifiedState =
        "Echo checked this helper’s shared view: it is visible, and a browser dialog is waiting for you.";
      const nextStep = turnEnded
        ? "The helper’s last turn ended. Handle the dialog in the shared browser, then choose Open in helper thread to ask it to continue."
        : "Handle the dialog in the shared browser so the helper can continue.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: afterTurn(["shared_browser_dialog"]),
        needsUserAction: true,
      };
    }

    case "paused": {
      const verifiedState =
        "Echo checked this helper’s shared view: the interactive viewer is paused.";
      const nextStep = turnEnded
        ? "Bring the shared browser back on screen so it resumes displaying, then choose Open in helper thread to continue."
        : "Bring the shared browser back on screen so it resumes displaying.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: afterTurn([
          "resume_viewer",
          "open_shared_browser",
          "open_helper_thread",
        ]),
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "stalled": {
      const verifiedState =
        "Echo checked this helper’s shared view: an interactive viewer is connected, but no current picture has been displayed.";
      const nextStep = turnEnded
        ? "Choose Reconnect in the shared browser view (or reload older Echo windows if you recently updated), then choose Open in helper thread to continue."
        : "Choose Reconnect in the shared browser view (or reload older Echo windows if you recently updated).";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: ["reconnect", "open_in_helper_thread", "open_helper_thread"],
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "read_only": {
      const verifiedState =
        "Echo checked this helper’s shared view: only a read-only viewer is connected.";
      const nextStep =
        "In Actions → By you, open the original approved assistance Action on a device with browser access to the helper’s machine.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: ["open_helper_thread"],
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "disconnected": {
      const verifiedState =
        "Echo checked this helper’s shared view: the shared tab is open, but no viewer is connected.";
      const nextStep = turnEnded
        ? "In Actions → By you, open the original approved assistance Action, choose Open shared browser, and then choose Open in helper thread to continue."
        : "In Actions → By you, open the original approved assistance Action and choose Open shared browser.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: afterTurn(["open_shared_browser", "open_helper_thread"]),
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "missing": {
      const verifiedState = "Echo checked this helper’s shared view: no shared view is available.";
      const nextStep =
        "Open the helper’s last update in Open helper thread before deciding what to do next.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: ["open_helper_thread", "check_again"],
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "ambiguous": {
      const verifiedState = `Echo checked this helper’s shared view: several shared tabs are open${tabHint}, so Echo won’t guess which tab to use.`;
      const nextStep = turnEnded
        ? "In Actions → By you, open the original approved assistance Action and choose the helper’s exact tab by its short ID, then choose Open in helper thread to continue, or choose Open helper thread to check its last update."
        : "In Actions → By you, open the original approved assistance Action and choose the helper’s exact tab by its short ID, or choose Open helper thread to check which tab it is using.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: afterTurn(["open_specific_tab", "open_helper_thread"]),
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }

    case "unavailable": {
      const verifiedState =
        status.limit?.trim() ||
        "Echo couldn’t check this helper’s live shared-view status right now.";
      const nextStep =
        "Open the helper’s last update in Open helper thread, or check the original approved assistance Action under Actions → By you once the helper’s machine is connected.";
      return {
        task,
        verifiedState,
        nextStep,
        summary: `${waitingLead(task)} ${verifiedState} ${nextStep}`,
        availableControls: ["open_helper_thread"],
        needsUserAction: true,
        suggestedChoices: defaultManualChoices(task),
      };
    }
  }
}

export async function readSupervisedAssistanceStatus(input: {
  readonly store: OrchestrationStore;
  readonly gateway: T3Gateway;
  readonly mirror?: FleetMirror | undefined;
  readonly spaceId: SpaceId;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly fallbackTitle?: string | null;
}): Promise<AssistanceStatusReport | null> {
  const { store, gateway, mirror, spaceId, environmentId, threadId, fallbackTitle } = input;
  const context = getSupervisedAssistanceContext(
    store,
    spaceId,
    environmentId,
    threadId,
    fallbackTitle,
  );
  if (!context) return null;
  const assignment = store.getThreadAssignment(environmentId, threadId);
  const shell = mirror?.getThreadShell(environmentId, threadId) ?? null;
  const turnEnded = Boolean(
    shell &&
    !shell.hasPendingWork &&
    (shell.settled ||
      shell.status === "completed" ||
      shell.status === "failed" ||
      shell.status === "cancelled"),
  );
  let status: AssistanceBrowserStatus;
  if (!gateway.readSupervisedBrowserStatus) {
    status = unavailableAssistanceStatus(
      "Echo couldn’t check this helper’s live shared-view status because this host does not expose viewer status.",
    );
  } else {
    try {
      // Viewer state supplements the saved report. It must not consume the full
      // five-second evidence deadline, even when an older gateway ignores abort.
      const signal = AbortSignal.timeout(2000);
      status = await Promise.race([
        gateway.readSupervisedBrowserStatus(environmentId, threadId, signal),
        new Promise<AssistanceBrowserStatus>((resolve) => {
          signal.addEventListener(
            "abort",
            () =>
              resolve(
                unavailableAssistanceStatus(
                  "Echo couldn’t verify the helper’s live shared view in time.",
                ),
              ),
            { once: true },
          );
        }),
      ]);
    } catch {
      status = unavailableAssistanceStatus(
        "Echo couldn’t check this helper’s live shared-view status right now.",
      );
    }
  }
  if (
    !assignment ||
    assignment.spaceId !== spaceId ||
    store.getThreadAssignment(environmentId, threadId)?.revision !== assignment.revision ||
    !isSupervisedAssistanceThread(store, spaceId, environmentId, threadId)
  )
    throw new Error("Helper ownership changed while reading viewer status.");
  const guidance = describeAssistanceStatus({
    status,
    task: context.task,
    turnEnded,
  });
  return {
    ...status,
    approvalActionId: context.approvalActionId,
    task: context.task,
    turnEnded,
    guidance,
  };
}
