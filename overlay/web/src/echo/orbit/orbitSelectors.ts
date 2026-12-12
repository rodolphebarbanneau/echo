import {
  selectOpenActions,
  selectPastActions,
  selectSnoozedActions,
} from "@echo/client-runtime/state/actions";
import {
  deriveCheckActivity,
  selectCheckLinks,
  selectGoalChecks,
  selectProjectGoals,
} from "@echo/client-runtime/state/goals";
import { selectActiveProjects } from "@echo/client-runtime/state/projects";
import { managedThreadKey, type EchoClientState } from "@echo/client-runtime/sync";
import type {
  Action,
  ActionId,
  ActionKind,
  EchoProject,
  EchoProjectId,
  EnvironmentId,
  GoalCheckId,
  GoalId,
  ThreadId,
} from "@echo/contracts";
import {
  collectOrchestratorThreadIds,
  findGoalForAction,
  isInternalEchoT3Project,
  isThreadSettled,
  isThreadSnoozed,
  resolveThreadEchoProjectId,
  threadVisualStatus,
  type SidebarT3Project,
  type SidebarThreadShell,
} from "../sidebar/EchoSidebar.logic";
import {
  SEG_RANK,
  actionKindToTone,
  checkActivityToRingTone,
  resolveOrbitProjectColor,
} from "./orbitColors";
import {
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitActionModel,
  type OrbitCheckModel,
  type OrbitCluster,
  type OrbitGoalModel,
  type OrbitHeadlineLink,
  type OrbitProjectModel,
  type OrbitProjectNodeId,
  type OrbitRingSegment,
  type OrbitThreadModel,
  type OrbitWorldModel,
} from "./orbitTypes";

const ACTION_KIND_URGENCY: Record<ActionKind, number> = {
  failed: 0,
  approval: 1,
  input: 2,
  review: 3,
};

const COUNT_WORDS = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
] as const;

const COUNT_WORDS_LOWER = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
] as const;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function countThingsCap(n: number): string {
  const word = COUNT_WORDS[n];
  if (word !== undefined) {
    return `${word} ${n === 1 ? "thing" : "things"}`;
  }
  return `${n} things`;
}

function countWordLower(n: number): string {
  return COUNT_WORDS_LOWER[n] ?? String(n);
}

/**
 * Truncates an action ask on a clean word boundary (splitting at the last space before `maxLen`),
 * never chopping words or scoped package identifiers mid-token.
 */
export function truncateActionLabel(ask: string, maxLen = 28): string {
  const trimmed = ask.trim().replace(/\s+/g, " ");
  if (trimmed.length <= maxLen) return trimmed;
  const budget = Math.max(1, maxLen - 1);
  if (trimmed[budget] === " ") {
    const exact = trimmed
      .slice(0, budget)
      .replace(/[,:;—–-]+$/, "")
      .trimEnd();
    if (exact.length > 0) return `${exact}…`;
  }
  const slice = trimmed.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace > 0) {
    const wordCut = slice
      .slice(0, lastSpace)
      .replace(/[,:;—–-]+$/, "")
      .trimEnd();
    if (wordCut.length > 0) return `${wordCut}…`;
  }
  const lastSep = Math.max(slice.lastIndexOf("/"), slice.lastIndexOf("-"));
  if (lastSep >= Math.floor(budget * 0.4)) {
    return `${slice.slice(0, lastSep)}…`;
  }
  return `${slice.trimEnd()}…`;
}

function shortActionLabel(ask: string, maxLen = 28): string {
  return truncateActionLabel(ask, maxLen);
}

function formatDuePhrase(
  dueIso: string,
  nowMs: number,
): { readonly dueTs: number; readonly diffDays: number; readonly phrase: string } | null {
  const dueTs = Date.parse(dueIso);
  if (Number.isNaN(dueTs)) return null;
  const nowDate = new Date(nowMs);
  const dueDate = new Date(dueTs);
  const nowDay = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const dueDay = Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth(), dueDate.getUTCDate());
  const diffDays = Math.round((dueDay - nowDay) / MS_PER_DAY);

  if (diffDays < 0) {
    return { dueTs, diffDays, phrase: "overdue" };
  }
  if (diffDays === 0) {
    return { dueTs, diffDays, phrase: "due today" };
  }
  if (diffDays === 1) {
    return { dueTs, diffDays, phrase: "due tomorrow" };
  }
  if (diffDays <= 6) {
    const weekday = dueDate.toLocaleDateString("en-US", {
      weekday: "long",
      timeZone: "UTC",
    });
    return { dueTs, diffDays, phrase: `due ${weekday}` };
  }
  const shortDate = dueDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return { dueTs, diffDays, phrase: `due ${shortDate}` };
}

function computeActionUrgency(action: Action): number {
  return ACTION_KIND_URGENCY[action.kind] * 1000 + action.rank;
}

function computeProjectInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s\-_/]+/)
    .filter((w) => w.length > 0);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0]!.slice(0, 2).toUpperCase();
  }
  return "?";
}

function deterministicPhase(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ((h % 3600) / 3600) * Math.PI * 2;
}

function maxIso(a: string, b: string | null | undefined): string {
  if (!b) return a;
  return b > a ? b : a;
}

function formatStatusLine(counts: {
  readonly openActions: number;
  readonly working: number;
  readonly failed: number;
  readonly waiting: number;
  readonly isIdle: boolean;
}): string {
  const parts: Array<string> = [];
  if (counts.openActions > 0) {
    parts.push(`${counts.openActions} waiting`);
  }
  if (counts.working > 0) {
    parts.push(`${counts.working} working`);
  }
  if (counts.failed > 0) {
    parts.push(`${counts.failed} failed`);
  }
  if (counts.waiting > 0 && counts.openActions === 0) {
    parts.push(`${counts.waiting} waiting`);
  }
  if (parts.length > 0) return parts.join(" · ");
  return counts.isIdle ? "Idle" : "Nothing waiting";
}

function resolveMasterEnvName(state: EchoClientState): string {
  if (state.hello?.masterEnvironmentId) {
    const master = state.environments.get(state.hello.masterEnvironmentId);
    if (master && master.name.trim().length > 0) return master.name.trim();
  }
  for (const env of state.environments.values()) {
    if (env.role === "master" && env.status !== "removed" && env.name.trim().length > 0) {
      return env.name.trim();
    }
  }
  for (const env of state.environments.values()) {
    if (env.status !== "removed" && env.name.trim().length > 0) {
      return env.name.trim();
    }
  }
  return "this machine";
}

/**
 * Sorts checks by `SEG_RANK` (`ok` -> `run` -> `you` -> `bad` -> `wait`) and merges
 * consecutive `ok` checks into a single continuous arc run (matching `obOrder` + `obRuns`).
 */
export function buildMergedRingSegments(
  checks: ReadonlyArray<OrbitCheckModel>,
): ReadonlyArray<OrbitRingSegment> {
  const total = checks.length;
  if (total === 0) return [];

  const sorted = [...checks].sort((a, b) => SEG_RANK[a.tone] - SEG_RANK[b.tone]);
  const out: Array<{
    tone: OrbitRingSegment["tone"];
    startIndex: number;
    count: number;
    total: number;
    checkIds: Array<GoalCheckId>;
  }> = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const check = sorted[i]!;
    const last = out[out.length - 1];
    if (check.tone === "ok" && last && last.tone === "ok") {
      last.count += 1;
      last.checkIds.push(check.id);
    } else {
      out.push({
        tone: check.tone,
        startIndex: i,
        count: 1,
        total,
        checkIds: [check.id],
      });
    }
  }

  return out;
}

/**
 * Pure top-level selector converting Echo client state, T3 threads/projects, and
 * user clusters into a normalized `OrbitWorldModel` ready for `orbitEngine.ts`.
 */
export function buildOrbitWorldModel(
  state: EchoClientState,
  t3Threads: ReadonlyArray<SidebarThreadShell>,
  t3Projects: ReadonlyArray<SidebarT3Project>,
  clusters: ReadonlyArray<OrbitCluster>,
  nowMs = Date.now(),
): OrbitWorldModel {
  const activeEchoProjects = selectActiveProjects(state);
  const activeEchoProjectIds = new Set<EchoProjectId>(activeEchoProjects.map((p) => p.id));
  const orchestratorIds = collectOrchestratorThreadIds(state);

  const memberMap = new Map<string, EchoProjectId>();
  for (const member of state.members) {
    memberMap.set(`${member.environmentId}:${member.t3ProjectId}`, member.echoProjectId);
  }

  const t3ProjectByKey = new Map<string, SidebarT3Project>();
  for (const project of t3Projects) {
    t3ProjectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  // Track T3 projects hosting any orchestrator / wake / widget-builder thread so sibling internal threads never leak into "No project".
  const internalT3ProjectKeys = new Set<string>();
  for (const thread of t3Threads) {
    if (orchestratorIds.has(thread.id as ThreadId)) {
      internalT3ProjectKeys.add(`${thread.environmentId}:${thread.projectId}`);
    }
  }

  // Index non-dismissed goal/check links by thread key.
  const linksByThreadKey = new Map<
    string,
    { readonly goalIds: Set<GoalId>; readonly checkIds: Set<GoalCheckId> }
  >();
  for (const link of state.links.values()) {
    if (link.status === "dismissed") continue;
    const check = state.checks.get(link.checkId);
    if (!check || check.status === "removed") continue;
    const tKey = `${link.environmentId}:${link.threadId}`;
    let entry = linksByThreadKey.get(tKey);
    if (!entry) {
      entry = { goalIds: new Set<GoalId>(), checkIds: new Set<GoalCheckId>() };
      linksByThreadKey.set(tKey, entry);
    }
    entry.checkIds.add(check.id);
    entry.goalIds.add(check.goalId);
  }

  // Map open, snoozed, and past actions consistently.
  const toOrbitActionModel = (action: Action): OrbitActionModel => {
    const goal = findGoalForAction(state, action);
    const projectNodeId: OrbitProjectNodeId = action.echoProjectId ?? ORBIT_LOOSE_PROJECT_ID;
    const recommendedOptionId =
      action.recommendation?.optionId ??
      action.options.find((o) => o.recommended)?.id ??
      null;
    return {
      id: action.id,
      action,
      echoProjectId: action.echoProjectId,
      projectNodeId,
      checkId: action.checkId,
      goalId: goal?.id ?? null,
      kind: action.kind,
      tone: actionKindToTone(action.kind),
      ask: action.ask,
      summary: action.summary,
      urgency: computeActionUrgency(action),
      recommendedOptionId,
      environmentId: action.environmentId,
      threadId: action.threadId,
      createdAt: action.createdAt,
    };
  };

  const rawOpenActions = selectOpenActions(state);
  const openActionModels: Array<OrbitActionModel> = [];
  const openActionByThreadKey = new Map<string, ActionId>();
  const openActionsByNode = new Map<OrbitProjectNodeId, Array<OrbitActionModel>>();
  const openActionByCheckId = new Map<GoalCheckId, ActionId>();

  for (const action of rawOpenActions) {
    if (action.echoProjectId !== null && !activeEchoProjectIds.has(action.echoProjectId)) {
      continue;
    }
    const model = toOrbitActionModel(action);
    openActionModels.push(model);

    if (action.environmentId && action.threadId) {
      const tKey = `${action.environmentId}:${action.threadId}`;
      if (!openActionByThreadKey.has(tKey)) {
        openActionByThreadKey.set(tKey, action.id);
      }
    }
    if (action.checkId && !openActionByCheckId.has(action.checkId)) {
      openActionByCheckId.set(action.checkId, action.id);
    }

    const bucket = openActionsByNode.get(model.projectNodeId);
    if (bucket) bucket.push(model);
    else openActionsByNode.set(model.projectNodeId, [model]);
  }

  const compareActions = (a: OrbitActionModel, b: OrbitActionModel): number =>
    a.urgency - b.urgency || a.createdAt.localeCompare(b.createdAt);

  openActionModels.sort(compareActions);
  for (const list of openActionsByNode.values()) {
    list.sort(compareActions);
  }

  const snoozedActionModels: Array<OrbitActionModel> = [];
  const snoozedActionsByNode = new Map<OrbitProjectNodeId, Array<OrbitActionModel>>();
  for (const action of selectSnoozedActions(state)) {
    if (action.echoProjectId !== null && !activeEchoProjectIds.has(action.echoProjectId)) {
      continue;
    }
    const model = toOrbitActionModel(action);
    snoozedActionModels.push(model);
    const bucket = snoozedActionsByNode.get(model.projectNodeId);
    if (bucket) bucket.push(model);
    else snoozedActionsByNode.set(model.projectNodeId, [model]);
  }

  const pastActionModels: Array<OrbitActionModel> = [];
  const pastActionsByNode = new Map<OrbitProjectNodeId, Array<OrbitActionModel>>();
  for (const action of selectPastActions(state)) {
    if (action.echoProjectId !== null && !activeEchoProjectIds.has(action.echoProjectId)) {
      continue;
    }
    const model = toOrbitActionModel(action);
    pastActionModels.push(model);
    const bucket = pastActionsByNode.get(model.projectNodeId);
    if (bucket) bucket.push(model);
    else pastActionsByNode.set(model.projectNodeId, [model]);
  }

  // Map threads & build threadStatusMap for deriveCheckActivity.
  const threadStatusMap = new Map<string, "working" | "waiting" | "failed" | "done" | "idle">();
  const threadTitleByKey = new Map<string, string>();
  const threadsByNode = new Map<OrbitProjectNodeId, Array<OrbitThreadModel>>();

  for (const thread of t3Threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (orchestratorIds.has(thread.id as ThreadId)) continue;

    const t3ProjectKey = `${thread.environmentId}:${thread.projectId}`;
    if (internalT3ProjectKeys.has(t3ProjectKey)) continue;
    const t3Project = t3ProjectByKey.get(t3ProjectKey);
    // Skip archived or internal Echo `.echo` / orchestrator / widget-builder projects so they never leak into "No project".
    if (t3Project && (t3Project.archivedAt != null || isInternalEchoT3Project(t3Project))) continue;

    const resolvedProjectId = resolveThreadEchoProjectId(state, thread, memberMap);
    // Threads belonging to an archived/inactive Echo project stay out of both active projects and "No project".
    if (resolvedProjectId !== null && !activeEchoProjectIds.has(resolvedProjectId)) {
      continue;
    }

    const tKey = `${thread.environmentId}:${thread.id}`;
    const status = threadVisualStatus(thread);
    const settled = isThreadSettled(thread);
    const snoozed = isThreadSnoozed(thread, nowMs);

    threadStatusMap.set(tKey, settled && status === "idle" ? "done" : status);
    threadTitleByKey.set(tKey, thread.title || "Untitled thread");

    const projectNodeId: OrbitProjectNodeId = resolvedProjectId ?? ORBIT_LOOSE_PROJECT_ID;
    const managed =
      state.managedThreads.get(managedThreadKey(thread.environmentId, thread.id))?.managed ?? false;
    const linkEntry = linksByThreadKey.get(tKey);

    const model: OrbitThreadModel = {
      key: tKey,
      environmentId: thread.environmentId as EnvironmentId,
      threadId: thread.id as ThreadId,
      echoProjectId: resolvedProjectId,
      projectNodeId,
      title: thread.title || "Untitled thread",
      branch: thread.branch,
      repoTitle: t3Project?.title ?? null,
      status,
      settled,
      snoozed,
      managed,
      updatedAt: thread.updatedAt,
      createdAt: thread.createdAt,
      goalIds: linkEntry ? [...linkEntry.goalIds] : [],
      checkIds: linkEntry ? [...linkEntry.checkIds] : [],
      actionId: openActionByThreadKey.get(tKey) ?? null,
      phase: deterministicPhase(tKey),
    };

    const bucket = threadsByNode.get(projectNodeId);
    if (bucket) bucket.push(model);
    else threadsByNode.set(projectNodeId, [model]);
  }

  for (const list of threadsByNode.values()) {
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // Build project models for active Echo projects.
  const projects: Array<OrbitProjectModel> = [];
  const projectsById = new Map<OrbitProjectNodeId, OrbitProjectModel>();
  const activeProjects: Array<OrbitProjectModel> = [];
  const idleProjects: Array<OrbitProjectModel> = [];

  const buildEchoProjectModel = (project: EchoProject): OrbitProjectModel => {
    const projectActions = openActionsByNode.get(project.id) ?? [];
    const allThreads = threadsByNode.get(project.id) ?? [];
    const activeThreads = allThreads.filter((t) => !t.settled && !t.snoozed);

    let workingCount = 0;
    let failedCount = 0;
    let waitingCount = 0;
    let idleThreadCount = 0;
    for (const thread of activeThreads) {
      if (thread.status === "working") workingCount += 1;
      else if (thread.status === "failed") failedCount += 1;
      else if (thread.status === "waiting") waitingCount += 1;
      else idleThreadCount += 1;
    }

    const rawGoals = selectProjectGoals(state, project.id);
    const goalModels: Array<OrbitGoalModel> = rawGoals.map((goal) => {
      const rawChecks = selectGoalChecks(state, goal.id, false);
      const checkModels: Array<OrbitCheckModel> = rawChecks.map((check) => {
        const activity = deriveCheckActivity(state, check, threadStatusMap);
        const tone = checkActivityToRingTone(activity);
        const linkedThreadIds = selectCheckLinks(state, check.id)
          .filter((l) => l.status === "linked")
          .map((link) => {
            const key = `${link.environmentId}:${link.threadId}`;
            return {
              environmentId: link.environmentId,
              threadId: link.threadId,
              title: threadTitleByKey.get(key) ?? "Thread",
            };
          });
        return {
          id: check.id,
          check,
          goalId: goal.id,
          text: check.text,
          activity,
          tone,
          met: check.met,
          proofText: check.proofText,
          proofBy: check.proofBy,
          actionId: openActionByCheckId.get(check.id) ?? null,
          linkedThreadIds,
        };
      });

      const segments = buildMergedRingSegments(checkModels);
      const metCount = checkModels.filter((c) => c.met).length;
      const openActionCount = projectActions.filter((a) => a.goalId === goal.id).length;

      return {
        id: goal.id,
        goal,
        echoProjectId: project.id,
        title: goal.title,
        status: goal.status,
        dueAt: goal.dueAt,
        loopEnabled: goal.loopEnabled,
        loopSchedule: goal.loopSchedule,
        checks: checkModels,
        segments,
        metCount,
        totalCount: checkModels.length,
        openActionCount,
        hasWorking: checkModels.some((c) => c.activity === "working"),
        hasWaiting: checkModels.some((c) => c.activity === "waiting_you"),
        hasFailed: checkModels.some((c) => c.activity === "stopped"),
      };
    });

    const hasRunningActiveGoal = goalModels.some(
      (g) => g.status === "active" && (g.hasWorking || g.hasFailed),
    );
    const isActive =
      projectActions.length > 0 ||
      workingCount > 0 ||
      waitingCount > 0 ||
      failedCount > 0 ||
      hasRunningActiveGoal;
    const isIdle = !isActive;

    const minUrgency =
      projectActions.length > 0 ? projectActions[0]!.urgency : Number.POSITIVE_INFINITY;

    let latestActivityAt: string = project.createdAt;
    for (const thread of allThreads) {
      latestActivityAt = maxIso(latestActivityAt, thread.updatedAt);
    }
    for (const action of projectActions) {
      latestActivityAt = maxIso(latestActivityAt, action.createdAt);
    }

    const baseColor = project.color || "#9ca3af";
    const vividColor = resolveOrbitProjectColor(project.id, project.name, project.color, false);

    return {
      id: project.id,
      isLoose: false,
      echoProject: project,
      name: project.name,
      initials: computeProjectInitials(project.name),
      color: baseColor,
      vividColor,
      statusLine: formatStatusLine({
        openActions: projectActions.length,
        working: workingCount,
        failed: failedCount,
        waiting: waitingCount,
        isIdle,
      }),
      openActions: projectActions,
      snoozedActions: snoozedActionsByNode.get(project.id) ?? [],
      pastActions: pastActionsByNode.get(project.id) ?? [],
      goals: goalModels,
      activeThreads,
      allThreads,
      workingCount,
      failedCount,
      waitingCount,
      idleThreadCount,
      isActive,
      isIdle,
      minUrgency,
      latestActivityAt,
      createdAt: project.createdAt,
    };
  };

  for (const project of activeEchoProjects) {
    const model = buildEchoProjectModel(project);
    projects.push(model);
    projectsById.set(model.id, model);
    if (model.isActive) activeProjects.push(model);
    else idleProjects.push(model);
  }

  // Build synthetic "No project" (__loose__) node.
  const looseActions = openActionsByNode.get(ORBIT_LOOSE_PROJECT_ID) ?? [];
  const looseAllThreads = threadsByNode.get(ORBIT_LOOSE_PROJECT_ID) ?? [];
  const looseOpenThreads = looseAllThreads.filter((t) => !t.settled && !t.snoozed);

  let looseProject: OrbitProjectModel | null = null;
  if (looseActions.length > 0 || looseOpenThreads.length > 0) {
    let workingCount = 0;
    let failedCount = 0;
    let waitingCount = 0;
    let idleThreadCount = 0;
    for (const thread of looseOpenThreads) {
      if (thread.status === "working") workingCount += 1;
      else if (thread.status === "failed") failedCount += 1;
      else if (thread.status === "waiting") waitingCount += 1;
      else idleThreadCount += 1;
    }

    const isActive =
      looseActions.length > 0 || workingCount > 0 || waitingCount > 0 || failedCount > 0;
    const isIdle = !isActive;

    let latestActivityAt = "";
    let earliestCreatedAt = "";
    for (const thread of looseAllThreads) {
      latestActivityAt = maxIso(latestActivityAt, thread.updatedAt);
      if (!earliestCreatedAt || thread.createdAt < earliestCreatedAt) {
        earliestCreatedAt = thread.createdAt;
      }
    }
    for (const action of looseActions) {
      latestActivityAt = maxIso(latestActivityAt, action.createdAt);
      if (!earliestCreatedAt || action.createdAt < earliestCreatedAt) {
        earliestCreatedAt = action.createdAt;
      }
    }

    const neutralColor = resolveOrbitProjectColor(
      ORBIT_LOOSE_PROJECT_ID,
      "No project",
      "#71717a",
      true,
    );

    looseProject = {
      id: ORBIT_LOOSE_PROJECT_ID,
      isLoose: true,
      echoProject: null,
      name: "No project",
      initials: "NP",
      color: neutralColor,
      vividColor: neutralColor,
      statusLine: formatStatusLine({
        openActions: looseActions.length,
        working: workingCount,
        failed: failedCount,
        waiting: waitingCount,
        isIdle,
      }),
      openActions: looseActions,
      snoozedActions: snoozedActionsByNode.get(ORBIT_LOOSE_PROJECT_ID) ?? [],
      pastActions: pastActionsByNode.get(ORBIT_LOOSE_PROJECT_ID) ?? [],
      goals: [],
      activeThreads: looseOpenThreads,
      allThreads: looseAllThreads,
      workingCount,
      failedCount,
      waitingCount,
      idleThreadCount,
      isActive,
      isIdle,
      minUrgency: looseActions.length > 0 ? looseActions[0]!.urgency : Number.POSITIVE_INFINITY,
      latestActivityAt,
      createdAt: earliestCreatedAt,
    };

    projects.push(looseProject);
    projectsById.set(looseProject.id, looseProject);
    if (looseProject.isActive) activeProjects.push(looseProject);
    else idleProjects.push(looseProject);
  }

  // Filter clusters to active Echo projects only; clusters with < 2 active members dissolve.
  const activeRealProjectIds = new Set<EchoProjectId>(
    activeProjects.filter((p) => !p.isLoose).map((p) => p.id as EchoProjectId),
  );
  const validClusters: Array<OrbitCluster> = [];
  for (const cluster of clusters) {
    const seen = new Set<EchoProjectId>();
    const filtered: Array<EchoProjectId> = [];
    for (const id of cluster.projects) {
      if ((id as string) === ORBIT_LOOSE_PROJECT_ID) continue;
      if (!activeRealProjectIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      filtered.push(id);
    }
    if (filtered.length >= 2) {
      validClusters.push({
        ...cluster,
        projects: filtered,
      });
    }
  }

  let totalWorkingThreads = 0;
  for (const project of projects) {
    totalWorkingThreads += project.workingCount;
  }
  const totalOpenActions = openActionModels.length;
  const totalSnoozedActions = snoozedActionModels.length;
  const isEmptyHome = projects.length === 0;
  const masterEnvName = resolveMasterEnvName(state);

  let headline: string;
  let headlineSub: string | null = null;
  if (isEmptyHome) {
    headline = `Echo is ready on ${masterEnvName}.`;
  } else if (totalOpenActions > 0) {
    const datedActions: Array<{
      readonly dueTs: number;
      readonly diffDays: number;
      readonly phrase: string;
    }> = [];
    for (const action of openActionModels) {
      if (!action.goalId) continue;
      const goal = state.goals.get(action.goalId);
      if (!goal?.dueAt) continue;
      const formatted = formatDuePhrase(goal.dueAt, nowMs);
      if (formatted) datedActions.push(formatted);
    }
    datedActions.sort((a, b) => a.dueTs - b.dueTs);

    let dueClause = "";
    if (datedActions.length > 0) {
      const nearest = datedActions[0]!;
      if (totalOpenActions === 1) {
        dueClause = `, ${nearest.phrase}`;
      } else if (datedActions.length === 1) {
        dueClause = `, one ${nearest.phrase}`;
      } else {
        const sameDayCount = datedActions.filter((d) => d.diffDays === nearest.diffDays).length;
        dueClause =
          sameDayCount === 1 && nearest.diffDays <= 6
            ? `, one ${nearest.phrase}`
            : `, ${countWordLower(datedActions.length)} with a date`;
      }
    }

    headline = `${countThingsCap(totalOpenActions)} ${totalOpenActions === 1 ? "waits" : "wait"} on you${dueClause}.`;
    if (totalWorkingThreads > 0) {
      headlineSub = `${totalWorkingThreads} ${totalWorkingThreads === 1 ? "thread" : "threads"} working`;
    }
  } else if (totalWorkingThreads > 0) {
    headline = "Nothing waits on you.";
    headlineSub = `${totalWorkingThreads} ${totalWorkingThreads === 1 ? "thread" : "threads"} working`;
  } else {
    headline = "Nothing waits on you.";
    if (idleProjects.length > 0 && activeProjects.length === 0) {
      headlineSub = `${idleProjects.length} idle ${idleProjects.length === 1 ? "project" : "projects"}`;
    }
  }

  const headlineLinks: ReadonlyArray<OrbitHeadlineLink> = openActionModels.slice(0, 3).map((a) => ({
    id: `hl:${a.id}`,
    actionId: a.id,
    projectNodeId: a.projectNodeId,
    projectName: projectsById.get(a.projectNodeId)?.name ?? "No project",
    label: shortActionLabel(a.ask),
    tone: a.tone,
  }));

  return {
    projects,
    projectsById,
    activeProjects,
    idleProjects,
    looseProject,
    clusters: validClusters,
    openActions: openActionModels,
    snoozedActions: snoozedActionModels,
    pastActions: pastActionModels,
    totalWorkingThreads,
    totalOpenActions,
    totalSnoozedActions,
    isEmptyHome,
    masterEnvName,
    headline,
    headlineSub,
    headlineLinks,
  };
}

export function buildProjectHeadline(project: OrbitProjectModel): string {
  if (project.isLoose) {
    return buildLooseHeadline(project);
  }
  if (project.openActions.length > 0) {
    const n = project.openActions.length;
    return `${countThingsCap(n)} ${n === 1 ? "waits" : "wait"} on you.`;
  }
  if (project.workingCount > 0) {
    return `${project.workingCount} ${project.workingCount === 1 ? "thread is" : "threads are"} working in ${project.name}.`;
  }
  if (project.failedCount > 0) {
    return `${project.failedCount} ${project.failedCount === 1 ? "thread" : "threads"} failed in ${project.name}.`;
  }
  return `Nothing waits in ${project.name}.`;
}

export function buildGoalHeadline(goal: OrbitGoalModel): string {
  if (goal.status === "achieved") {
    return "Goal achieved.";
  }
  if (goal.openActionCount > 0) {
    const n = goal.openActionCount;
    return `${countThingsCap(n)} ${n === 1 ? "waits" : "wait"} on you.`;
  }
  if (goal.totalCount > 0) {
    return `${goal.metCount} of ${goal.totalCount} checks met.`;
  }
  return "No checks yet.";
}

export function buildClusterHeadline(
  cluster: OrbitCluster,
  members: ReadonlyArray<OrbitProjectModel>,
): string {
  let openCount = 0;
  for (const member of members) {
    openCount += member.openActions.length;
  }
  if (openCount > 0) {
    return `${countThingsCap(openCount)} ${openCount === 1 ? "waits" : "wait"} on you in ${cluster.name}.`;
  }
  if (members.length > 0 && members.every((m) => m.isIdle)) {
    return `${members.length} idle ${members.length === 1 ? "project" : "projects"}.`;
  }
  return `Nothing waits in ${cluster.name}.`;
}

export function buildLooseHeadline(loose: OrbitProjectModel | null): string {
  if (!loose) {
    return "No loose threads.";
  }
  if (loose.openActions.length > 0) {
    const n = loose.openActions.length;
    return `${countThingsCap(n)} ${n === 1 ? "waits" : "wait"} on you with no project.`;
  }
  const n = loose.activeThreads.length;
  return `${n} ${n === 1 ? "thread" : "threads"} with no project.`;
}
