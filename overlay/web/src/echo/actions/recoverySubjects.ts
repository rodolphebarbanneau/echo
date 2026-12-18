import type { EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  extractWorkerRecoveryCounts,
  isWorkerRecovery,
  pinnedResolutionLocale,
  storedSystemActionLocale,
  workerRecoveryCountTitle,
  isCorrectionReviewSummary,
  workerRecoveryFallbackCopy,
  workerRecoverySubjectTitle,
  type Action,
  type ActionLocale,
  type EnvironmentId,
  type RecoveryPage,
} from "@echo/contracts";
import { useEffect, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { resolveNotificationLocale } from "../notifications/actionNotificationPresentation";
import { useClientSettings } from "../t3";
import { detectRecoveryPageLocale, resolveClientActionLocale } from "./actionLocale";

export function useRecoveryLanguage() {
  return resolveNotificationLocale(useClientSettings((settings) => settings.language));
}

// Mirror the inputs to WorkerCapture.ownsReport. A linked worker can lose
// access from a Goal or check delta alone. Ignore edits to titles, proof,
// progress counters and machine heartbeats while the reviewer is reading.
function reportAccessKey(state: EchoClientState) {
  const activeLinks = [];
  for (const link of state.links.values()) {
    if (link.role !== "works_for" || link.status !== "linked") continue;
    const check = state.checks.get(link.checkId);
    if (check?.status !== "active") continue;
    const goal = state.goals.get(check.goalId);
    if (goal?.status === "active") activeLinks.push([link.id, goal.id, goal.spaceId]);
  }
  return JSON.stringify([
    [...state.environments].map(([id, env]) => [id, env.status, env.role, env.scopes]),
    [...state.managedThreads].map(([key, thread]) => [
      key,
      thread.spaceId,
      thread.managed,
      thread.purpose,
    ]),
    activeLinks,
  ]);
}

export function useRecoveryAccess(state: EchoClientState, enabled: boolean) {
  const grants = enabled
    ? [
        reportAccessKey(state),
        state.hello,
        state.members,
        state.links,
        state.threadAssignments,
        state.spaces,
      ]
    : [];
  const [previous, setPrevious] = useState({ grants, epoch: 0 });
  if (
    grants.length !== previous.grants.length ||
    grants.some((grant, i) => grant !== previous.grants[i])
  ) {
    setPrevious({ grants, epoch: previous.epoch + 1 });
    return previous.epoch + 1;
  }
  return previous.epoch;
}

// Restarts, prerequisite updates and later progress change the report, not the
// saved answer. Use report activity and same-Space decisions/checks to refresh live details.
export function useReportAccess(state: EchoClientState, action: Action | null) {
  const grant = useRecoveryAccess(state, !!action);
  const event = action?.spaceId
    ? state.recentActivity.find(
        (entry) => entry.subjectType === "worker_result" && entry.detail.spaceId === action.spaceId,
      )?.id
    : undefined;
  // Closing a recovery notice or changing another decision or check in the same
  // Space can change item or prerequisite readiness without rewriting this Action.
  const decisions: Array<readonly [string, string, string | null, string | undefined, number]> = [];
  const checks: Array<readonly [string, string, boolean, string | null]> = [];
  if (action?.spaceId) {
    for (const candidate of state.actions.values()) {
      if (candidate.spaceId === action.spaceId) {
        decisions.push([
          candidate.id,
          candidate.status,
          candidate.resolvedAt,
          candidate.deliveryId,
          candidate.resolution?.stopItems?.length ?? 0,
        ]);
      }
    }
    for (const check of state.checks.values()) {
      if (state.goals.get(check.goalId)?.spaceId === action.spaceId) {
        checks.push([check.id, check.status, check.met, check.proofAt]);
      }
    }
  }
  return JSON.stringify([grant, event, decisions, checks]);
}

function subject(page: RecoveryPage, locale: ActionLocale) {
  const names = [...new Set(page.reports.map((report) => report.title.trim()).filter(Boolean))];
  if (!names.length) {
    return page.reportCount > 0 && page.itemCount > 0
      ? workerRecoveryCountTitle(page.itemCount, page.reportCount, locale)
      : null;
  }
  const more = names.length > 2 || page.next !== null || page.unavailable > 0;
  return workerRecoverySubjectTitle(names, more, locale);
}

// Keep a stable display identity before names arrive, offline and in history.
// Only the access-scoped cache below can hold hydrated report titles.
const fallbackCache = new WeakMap<Action, { en?: Action; fr?: Action }>();
function recoveryFallback(action: Action, locale: ActionLocale): Action {
  const stored = storedSystemActionLocale(action);
  if (stored === locale) return action;
  let entry = fallbackCache.get(action);
  const existing = entry?.[locale];
  if (existing) return existing;
  const counts = extractWorkerRecoveryCounts(action.ask);
  const copy = workerRecoveryFallbackCopy(
    locale,
    counts?.reportCount,
    counts?.itemCount,
    isCorrectionReviewSummary(action.summary),
  );
  const display: Action = {
    ...action,
    ask: copy.ask,
    summary: copy.summary,
  };
  entry ??= {};
  entry[locale] = display;
  fallbackCache.set(action, entry);
  return display;
}

const isPending = (action: Action) =>
  isWorkerRecovery(action) && (action.status === "open" || action.status === "snoozed");

// A replayed Action must never contain a report body or a stale thread name.
// Hydrate only current queue labels, once per notice and access generation.
export function useRecoverySubjects(
  state: EchoClientState,
  host: EnvironmentId | null,
  rpc: EchoContextValue["rpc"],
) {
  const { status, actions } = state;
  const language = useRecoveryLanguage();
  const connected = status === "connected" && !!host;
  const pending = connected && Array.from(actions.values()).some(isPending);
  const access = useRecoveryAccess(state, pending);
  const [cache, setCache] = useState<{
    host: EnvironmentId | null;
    access: number;
    names: ReadonlyMap<Action, { en: Action; fr: Action; pageLocale: ActionLocale | null }>;
  }>();
  useEffect(() => {
    if (!pending) return;
    let stale = false;
    async function read() {
      const current = cache?.host === host && cache.access === access ? cache.names : undefined;
      const names = new Map<Action, { en: Action; fr: Action; pageLocale: ActionLocale | null }>();
      let changed = false;
      for (const action of actions.values()) {
        if (!isPending(action)) continue;
        const existing = current?.get(action);
        if (existing) {
          names.set(action, existing);
          continue;
        }
        const page = await rpc<RecoveryPage>(ECHO_RPC_METHODS.actionsRecovery, {
          actionId: action.id,
        }).catch(() => null);
        if (stale) return;
        const valid = page?.status === action.status ? page : null;
        const en = valid && subject(valid, "en");
        const fr = valid && subject(valid, "fr");
        const enBase = recoveryFallback(action, "en");
        const frBase = recoveryFallback(action, "fr");
        names.set(action, {
          en: en ? { ...enBase, ask: en } : enBase,
          fr: fr ? { ...frBase, ask: fr } : frBase,
          pageLocale: detectRecoveryPageLocale(valid),
        });
        changed = true;
      }
      if (!stale && (changed || names.size !== current?.size)) setCache({ host, access, names });
    }
    void read();
    return () => {
      stale = true;
    };
  }, [host, access, cache, pending, actions, rpc]);
  const names = pending && cache?.host === host && cache.access === access ? cache.names : null;
  let projected: Map<Action["id"], Action> | undefined;
  for (const action of actions.values()) {
    if (!isWorkerRecovery(action)) continue;
    const entry = names?.get(action);
    const { locale, confirmedConversationLocale } = resolveClientActionLocale(action, {
      state,
      observedRecoveryLocale: entry?.pageLocale ?? null,
      appLanguage: language,
    });
    const closed =
      action.status === "resolved" || action.status === "dismissed" || action.status === "expired";
    if (closed && !pinnedResolutionLocale(action) && confirmedConversationLocale === null) {
      continue;
    }
    const named = entry?.[locale] ?? recoveryFallback(action, locale);
    if (named === action) continue;
    projected ??= new Map(actions);
    projected.set(action.id, named);
  }
  return projected ? { ...state, actions: projected } : state;
}
