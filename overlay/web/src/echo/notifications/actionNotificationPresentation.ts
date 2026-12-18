import type { EchoClientState } from "@echo/client/sync";
import {
  collapseActionWhitespace,
  containsSensitiveCredential,
  deriveProviderInputAsk,
  extractWorkerRecoveryCounts,
  isIssueDraftAction,
  isWorkerRecovery,
  isManualSetupAction,
  isPrivateOrNativeAction,
  isPrivateSetup,
  stepDisplayLabel,
  truncateActionText,
  workerThreadTitle,
  type Action,
  type ThreadId,
} from "@echo/contracts";
import { presentActionForDisplay } from "../actions/actionLocale";
import { isHiddenNativeThread, type EchoVisibilityContext } from "./attentionLifecycle";

export type ActionDesktopNotificationPreview = "minimal" | "preview";
export type NotificationLocale = "en" | "fr";

const DESKTOP_PREVIEW_STORAGE_KEY = "echo.desktopNotificationPreview";
const previewChanged = "echo:desktop-preview-changed";

export function setDesktopNotificationPreview(mode: ActionDesktopNotificationPreview) {
  if (mode === "minimal") window.localStorage.removeItem(DESKTOP_PREVIEW_STORAGE_KEY);
  else window.localStorage.setItem(DESKTOP_PREVIEW_STORAGE_KEY, mode);
  window.dispatchEvent(new Event(previewChanged));
}

export function subscribeDesktopNotificationPreview(notify: () => void) {
  if (typeof window === "undefined" || !window.addEventListener) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === DESKTOP_PREVIEW_STORAGE_KEY || event.key === null) notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(previewChanged, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(previewChanged, notify);
  };
}
const MAX_SUBJECT_GRAPHEMES = 48;
const MAX_DECISION_GRAPHEMES = 96;
const MAX_GROUP_FIRST_GRAPHEMES = 64;

export interface NotificationThreadSource {
  readonly id: ThreadId;
  readonly projectId: string;
  readonly title?: string | null | undefined;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly snoozed: boolean;
}

export interface ActionNotificationContent {
  readonly locale: NotificationLocale;
  readonly sensitive: boolean;
  readonly inApp: {
    readonly title: string;
    readonly description: string;
    readonly actionLabel: string;
  };
  readonly desktop: {
    readonly title: string;
    readonly body: string;
    readonly isRich: boolean;
  };
  /** Stable across late thread hydration and benign title edits. */
  readonly contentKey: string;
  readonly subjectKeys: readonly string[];
}

interface NotificationStrings {
  readonly openDecision: string;
  readonly kindTitle: Record<Action["kind"], string>;
  readonly minimalBody: Record<Action["kind"], string>;
  readonly privateStep: string;
  readonly nativeStep: string;
  readonly manualSetup: string;
  readonly more: (remaining: number) => string;
}

const STRINGS: Record<NotificationLocale, NotificationStrings> = {
  en: {
    openDecision: "Open decision",
    kindTitle: {
      input: "Decision needed",
      approval: "Approval needed",
      review: "Review ready",
      failed: "Action failed",
    },
    minimalBody: {
      input: "A decision needs your attention",
      approval: "An approval needs your attention",
      review: "A review is ready",
      failed: "A task needs your attention",
    },
    privateStep: "Private step in worker thread",
    nativeStep: "Continue in the worker thread",
    manualSetup: "Manual setup required",
    more: (remaining) => `+ ${remaining} more`,
  },
  fr: {
    openDecision: "Ouvrir la décision",
    kindTitle: {
      input: "Décision requise",
      approval: "Approbation requise",
      review: "Revue prête",
      failed: "Action échouée",
    },
    minimalBody: {
      input: "Une décision demande votre attention",
      approval: "Une approbation demande votre attention",
      review: "Une revue est prête",
      failed: "Une tâche demande votre attention",
    },
    privateStep: "Étape privée dans le fil de travail",
    nativeStep: "Continuer dans le fil de travail",
    manualSetup: "Configuration manuelle requise",
    more: (remaining) => (remaining === 1 ? "+ 1 autre" : `+ ${remaining} autres`),
  },
};

function isSafeDisplayText(text: string): boolean {
  return Boolean(text) && !isPrivateSetup(text) && !containsSensitiveCredential(text);
}

function matchesActionIdentifier(text: string, action: Action): boolean {
  const normalized = text.toLowerCase();
  const ids = [action.id, action.threadId, action.spaceId, action.sourceRef, action.dedupeKey];
  return ids.some(
    (id) => typeof id === "string" && id.length > 0 && id.toLowerCase() === normalized,
  );
}

export function readDesktopNotificationPreview(
  explicit?: ActionDesktopNotificationPreview | undefined,
): ActionDesktopNotificationPreview {
  if (explicit === "minimal" || explicit === "preview") return explicit;
  try {
    const stored = globalThis.localStorage?.getItem(DESKTOP_PREVIEW_STORAGE_KEY);
    return stored === "preview" ? "preview" : "minimal";
  } catch {
    return "minimal";
  }
}

export function resolveNotificationLocale(
  settingsLanguage?: string | null | undefined,
  explicitLocale?: string | null | undefined,
): NotificationLocale {
  const pick = (candidate: string | null | undefined): NotificationLocale | null => {
    const clean = candidate?.trim().toLowerCase();
    if (!clean || clean === "system" || clean === "auto") return null;
    if (clean === "fr" || clean.startsWith("fr-") || clean.startsWith("fr_")) return "fr";
    return "en";
  };
  const fromSettings = pick(settingsLanguage);
  if (fromSettings) return fromSettings;
  const fromExplicit = pick(explicitLocale);
  if (fromExplicit) return fromExplicit;
  const docLang =
    typeof document !== "undefined" ? (document.documentElement?.lang ?? undefined) : undefined;
  const fromDoc = pick(docLang);
  if (fromDoc) return fromDoc;
  const navLang =
    typeof navigator !== "undefined"
      ? (navigator.languages?.[0] ?? navigator.language ?? undefined)
      : undefined;
  return pick(navLang) ?? "en";
}

/** A native request may be private even before its Echo Action is available. */
export function nativeAttentionCopy(language?: string, explicitLocale?: string) {
  const locale = resolveNotificationLocale(language, explicitLocale);
  return {
    title: "Echo",
    body: STRINGS[locale].minimalBody.input,
    open: locale === "fr" ? "Ouvrir" : "Open",
  };
}

export function isSensitiveNotificationAction(action: Action): boolean {
  if (isIssueDraftAction(action)) return true;
  if (isPrivateOrNativeAction(action) || isManualSetupAction(action)) return true;
  if (isPrivateSetup(action.ask) || containsSensitiveCredential(action.ask)) return true;
  for (const step of action.steps) {
    if (
      isPrivateSetup(step.heading) ||
      isPrivateSetup(step.question) ||
      containsSensitiveCredential(step.heading) ||
      containsSensitiveCredential(step.question)
    ) {
      return true;
    }
  }
  for (const option of action.options) {
    if (containsSensitiveCredential(option.label)) return true;
  }
  return false;
}

function resolveAuthorizedSubjects(options: {
  readonly state: EchoClientState;
  readonly action: Action;
  readonly visibility: EchoVisibilityContext;
  readonly thread: NotificationThreadSource | null;
}) {
  const { state, action, visibility, thread } = options;
  // Retain every eligible source so a late, higher-priority title does not
  // invalidate an alert that still shows an authorized Goal or Space.
  const subjects: Array<{ key: string; title: string }> = [];

  const sanitize = (raw: string | null | undefined): string | null => {
    const clean = collapseActionWhitespace(raw ?? "");
    if (!clean || !isSafeDisplayText(clean) || matchesActionIdentifier(clean, action)) return null;
    return truncateActionText(clean, MAX_SUBJECT_GRAPHEMES);
  };

  if (action.environmentId && action.threadId && thread) {
    const threadVisible =
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      !thread.snoozed &&
      visibility.inProjectScope(action.environmentId, thread.projectId) &&
      !isHiddenNativeThread(
        state,
        visibility.projects,
        {
          environmentId: action.environmentId,
          id: thread.id,
          projectId: thread.projectId,
          archivedAt: thread.archivedAt,
          deletedAt: thread.deletedAt,
        },
        visibility.hiddenThreadKeys,
      );
    if (threadVisible) {
      const threadTitle = sanitize(workerThreadTitle(thread.title, action.threadId));
      if (threadTitle)
        subjects.push({
          key: JSON.stringify(["thread", thread.projectId, thread.id]),
          title: threadTitle,
        });
    }
  }

  const space = action.spaceId ? (state.spaces.get(action.spaceId) ?? null) : null;
  const activeSpace = space && space.status === "active" ? space : null;

  if (action.checkId && activeSpace) {
    const check = state.checks.get(action.checkId);
    const goal = check ? state.goals.get(check.goalId) : null;
    if (goal && goal.spaceId === activeSpace.id) {
      const goalTitle = sanitize(goal.title);
      if (goalTitle) subjects.push({ key: JSON.stringify(["goal", goal.id]), title: goalTitle });
    }
  }

  if (activeSpace) {
    const spaceName = sanitize(activeSpace.name);
    if (spaceName)
      subjects.push({ key: JSON.stringify(["space", activeSpace.id]), title: spaceName });
  }

  return subjects;
}

function stripLeadingSubject(text: string, subject: string | null): string {
  const clean = collapseActionWhitespace(text);
  if (!subject) return clean;
  const lower = clean.toLowerCase();
  const subjectLower = subject.toLowerCase();
  for (const sep of [" · ", " - ", ": "]) {
    const prefix = subjectLower + sep;
    if (lower.startsWith(prefix)) {
      const rest = clean.slice(prefix.length).trim();
      if (rest) return rest;
    }
  }
  return clean;
}

function restrictedInAppCopy(action: Action, copy: NotificationStrings): string {
  if (isIssueDraftAction(action)) return copy.minimalBody.review;
  const hasSecretOrPrivate =
    action.steps.some(
      (step) =>
        step.kind === "secret" ||
        isPrivateSetup(step.heading) ||
        isPrivateSetup(step.question) ||
        containsSensitiveCredential(step.heading) ||
        containsSensitiveCredential(step.question),
    ) ||
    isPrivateSetup(action.ask) ||
    containsSensitiveCredential(action.ask);
  if (hasSecretOrPrivate) return copy.privateStep;
  if (action.steps.some((step) => step.kind === "native")) return copy.nativeStep;
  if (isManualSetupAction(action)) return copy.manualSetup;
  return copy.minimalBody.input;
}

function notificationAskText(
  state: EchoClientState,
  action: Action,
  locale: NotificationLocale,
): string {
  if (action.source === "engine") {
    return presentActionForDisplay(action, {
      state,
      appLanguage: locale,
    }).ask;
  }
  return deriveProviderInputAsk(action);
}

function safeDecisionSummary(
  state: EchoClientState,
  action: Action,
  subject: string | null,
  title: string,
  copy: NotificationStrings,
  locale: NotificationLocale,
): string {
  if (action.kind === "input" && action.steps.length > 1) {
    const remaining = action.steps.length - 1;
    const more = copy.more(remaining);
    if (action.source === "t3_request" || action.source === "t3_workflow") {
      const firstLabel = stepDisplayLabel(action.steps[0]!, {
        maxLength: MAX_GROUP_FIRST_GRAPHEMES,
      });
      if (firstLabel) return `${firstLabel} ${more}`;
    }
    const stripped = stripLeadingSubject(notificationAskText(state, action, locale), subject);
    const bounded = truncateActionText(stripped, MAX_GROUP_FIRST_GRAPHEMES);
    if (bounded) {
      return /\+\s*\d+\s*(?:more|autres?)\s*$/iu.test(bounded) ? bounded : `${bounded} ${more}`;
    }
    return copy.minimalBody.input;
  }

  const base = stripLeadingSubject(notificationAskText(state, action, locale), subject);
  const bounded = truncateActionText(base, MAX_DECISION_GRAPHEMES);
  if (!bounded || bounded.toLowerCase() === title.toLowerCase()) {
    return copy.minimalBody[action.kind];
  }
  return bounded;
}

export function composeActionNotification(input: {
  readonly state: EchoClientState;
  readonly action: Action;
  readonly visibility: EchoVisibilityContext;
  readonly thread: NotificationThreadSource | null;
  readonly language?: string | null | undefined;
  readonly explicitLocale?: string | null | undefined;
  readonly desktopPreview?: ActionDesktopNotificationPreview | undefined;
}): ActionNotificationContent {
  const locale = resolveNotificationLocale(input.language, input.explicitLocale);
  const copy = STRINGS[locale];
  const sensitive = isSensitiveNotificationAction(input.action);
  const subjects = resolveAuthorizedSubjects({
    state: input.state,
    action: input.action,
    visibility: input.visibility,
    thread: input.thread,
  });
  const subject = subjects[0]?.title ?? null;
  const inAppTitle = subject ?? copy.kindTitle[input.action.kind];
  const inAppDescription = sensitive
    ? restrictedInAppCopy(input.action, copy)
    : safeDecisionSummary(input.state, input.action, subject, inAppTitle, copy, locale);

  const previewMode = readDesktopNotificationPreview(input.desktopPreview);
  // Recovery subjects can be hydrated from a scoped report read. They may
  // only be shown inside Echo, even when rich desktop previews are enabled.
  const richDesktop =
    previewMode === "preview" &&
    !sensitive &&
    (!isWorkerRecovery(input.action) || extractWorkerRecoveryCounts(input.action.ask) !== null);
  const minimalDesktopBody = sensitive
    ? copy.minimalBody.input
    : copy.minimalBody[input.action.kind];
  const desktop = richDesktop
    ? { title: inAppTitle, body: inAppDescription, isRich: true }
    : { title: "Echo", body: minimalDesktopBody, isRich: false };

  const contentKey = JSON.stringify([
    locale,
    sensitive,
    input.action.kind,
    input.action.spaceId,
    input.action.payloadDigest,
    input.action.environmentId,
    input.action.threadId,
    input.action.checkId,
    // Render the question without the optional subject for change detection.
    // Hydration may strip a repeated title but must not consume the alert.
    sensitive
      ? inAppDescription
      : safeDecisionSummary(input.state, input.action, null, "", copy, locale),
  ]);

  return {
    locale,
    sensitive,
    inApp: {
      title: inAppTitle,
      description: inAppDescription,
      actionLabel: copy.openDecision,
    },
    desktop,
    contentKey,
    subjectKeys: subjects.map(({ key }) => key),
  };
}
