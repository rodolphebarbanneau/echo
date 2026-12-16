import type { GoalCheckId, GoalId } from "@echo/contracts";
import { useRouterState } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useEcho } from "../EchoProvider";

interface Visit {
  readonly expanded: ReadonlySet<GoalCheckId>;
  readonly focusId: string;
  readonly threadKey: string | null;
  readonly scrollTop: number;
}

// Keep IDs and position only. A fresh URL, host or history entry starts clean.
const visits = new Map<string, Visit>();
function remember(key: string | null, visit: Visit) {
  if (!key) return;
  visits.delete(key);
  visits.set(key, visit);
  if (visits.size > 40) visits.delete(visits.keys().next().value ?? "");
}

function useEntry(scope: string) {
  const { activeHostEnvironmentId } = useEcho();
  const key = useRouterState({ select: (state) => state.resolvedLocation?.state.__TSR_key });
  return key && activeHostEnvironmentId
    ? JSON.stringify([activeHostEnvironmentId, key, scope])
    : null;
}

function viewport(node: HTMLElement) {
  return node.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
}

function findRow(root: HTMLElement, id: string) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-goal-check-id]")).find(
    (row) => row.dataset.goalCheckId === id,
  );
}

export function useGoalVisit(goalId: GoalId, ready: boolean) {
  const key = useEntry("goal:" + goalId);
  const content = useRef<HTMLDivElement>(null);
  const previous = key ? visits.get(key) : undefined;
  const [visit, setVisit] = useState({
    key,
    expanded: previous?.expanded ?? new Set<GoalCheckId>(),
  });
  const expanded =
    key === visit.key ? visit.expanded : (previous?.expanded ?? new Set<GoalCheckId>());
  if (key !== visit.key) setVisit({ key, expanded });

  const expand = (id: GoalCheckId, open: boolean) => {
    setVisit((current) => {
      const next = new Set(current.expanded);
      if (open) next.add(id);
      else next.delete(id);
      return { key, expanded: next };
    });
  };

  useLayoutEffect(() => {
    const root = content.current;
    const saved = key ? visits.get(key) : undefined;
    if (!ready || !saved || !root) return;
    const row = findRow(root, saved.focusId);
    if (!row) return;
    const target =
      Array.from(row.querySelectorAll<HTMLElement>("[data-thread-key]")).find(
        (item) => item.dataset.threadKey === saved.threadKey,
      ) ??
      row.querySelector<HTMLElement>("[data-check-history-trigger]") ??
      row;
    const area = viewport(root);
    if (area) area.scrollTop = saved.scrollTop;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  }, [key, ready]);

  const jump = (id: GoalCheckId) => {
    expand(id, true);
    const row = content.current && findRow(content.current, id);
    if (!row) return;
    const target = row.querySelector<HTMLElement>("[data-check-history-trigger]") ?? row;
    target.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  };

  const capture = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>("[data-goal-check-id]");
    if (!row?.dataset.goalCheckId) return;
    remember(key, {
      expanded,
      focusId: row.dataset.goalCheckId,
      threadKey: event.target.closest<HTMLElement>("[data-thread-key]")?.dataset.threadKey ?? null,
      scrollTop: viewport(row)?.scrollTop ?? 0,
    });
  };
  return { content, capture, expanded, expand, jump };
}

export function useGoalListVisit(scope: string, ready: boolean) {
  const key = useEntry("goals:" + scope);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const root = list.current;
    const saved = key ? visits.get(key) : undefined;
    if (!ready || !root || !saved) return;
    const selected = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-goal-id]")).find(
      (item) => item.dataset.goalId === saved.focusId,
    );
    if (!selected) return;
    const area = viewport(root);
    if (area) area.scrollTop = saved.scrollTop;
    selected.focus({ preventScroll: true });
    selected.scrollIntoView({ block: "nearest" });
  }, [key, ready]);
  return {
    list,
    save: (id: GoalId) => {
      if (list.current)
        remember(key, {
          focusId: id,
          threadKey: null,
          expanded: new Set(),
          scrollTop: viewport(list.current)?.scrollTop ?? 0,
        });
    },
  };
}
