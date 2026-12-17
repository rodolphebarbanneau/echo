import type { EchoClientState } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  isWorkerRecovery,
  type Action,
  type EnvironmentId,
  type RecoveryPage,
} from "@echo/contracts";
import { useEffect, useState } from "react";
import type { EchoContextValue } from "../EchoProvider";
import { resolveNotificationLocale } from "../notifications/actionNotificationPresentation";
import { useClientSettings } from "../t3";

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

// Restarts and later progress change the report, not the saved answer. Use
// the most recent report activity in this Space to invalidate live details.
export function useReportAccess(state: EchoClientState, action: Action | null) {
  const grant = useRecoveryAccess(state, !!action);
  const event = action?.spaceId
    ? state.recentActivity.find(
        (entry) => entry.subjectType === "worker_result" && entry.detail.spaceId === action.spaceId,
      )?.id
    : undefined;
  // Closing a recovery notice can release or retire an entire batch without
  // a separate activity entry for each affected report.
  const recoveries: string[] = [];
  if (action?.spaceId) {
    for (const candidate of state.actions.values()) {
      if (candidate.spaceId === action.spaceId && isPending(candidate))
        recoveries.push(candidate.id);
    }
  }
  return JSON.stringify([grant, event, recoveries]);
}

function subject(page: RecoveryPage, fr: boolean) {
  const names = [...new Set(page.reports.map((report) => report.title.trim()).filter(Boolean))];
  if (!names.length) return null;
  const labels = names.slice(0, 2).map((name) => {
    const chars = Array.from(name);
    const text = chars.slice(0, 44).join("") + (chars.length > 44 ? "…" : "");
    return fr ? `« ${text} »` : `“${text}”`;
  });
  const more = names.length > 2 || page.next !== null || page.unavailable > 0;
  if (fr)
    return (
      "Réexaminer les tâches de " +
      labels.join(more ? ", " : " et ") +
      (more ? " et d’autres rapports ?" : " ?")
    );
  return "Review unfinished work from " + labels.join(" and ") + (more ? " and more?" : "?");
}

// Keep a stable display identity before names arrive, offline and in history.
// Only the access-scoped cache below can hold hydrated report titles.
const frenchFallbacks = new WeakMap<Action, Action>();
function frenchFallback(action: Action) {
  const found = frenchFallbacks.get(action);
  if (found) return found;
  const display = {
    ...action,
    ask: "Réexaminer les tâches en attente ?",
    summary: "Après deux examens, l’orchestrateur n’a toujours pas attribué certaines tâches.",
  };
  frenchFallbacks.set(action, display);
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
    names: ReadonlyMap<Action, { en: Action; fr: Action }>;
  }>();
  useEffect(() => {
    if (!pending) return;
    let stale = false;
    async function read() {
      const current = cache?.host === host && cache.access === access ? cache.names : undefined;
      const names = new Map<Action, { en: Action; fr: Action }>();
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
        const en = valid && subject(valid, false);
        const fr = valid && subject(valid, true);
        const fallback = frenchFallback(action);
        names.set(action, {
          en: en ? { ...action, ask: en } : action,
          fr: fr ? { ...fallback, ask: fr } : fallback,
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
  if (!names && language === "en") return state;
  let projected: Map<Action["id"], Action> | undefined;
  for (const action of actions.values()) {
    if (!isWorkerRecovery(action)) continue;
    const named =
      names?.get(action)?.[language] ?? (language === "fr" ? frenchFallback(action) : action);
    if (named === action) continue;
    projected ??= new Map(actions);
    projected.set(action.id, named);
  }
  return projected ? { ...state, actions: projected } : state;
}
