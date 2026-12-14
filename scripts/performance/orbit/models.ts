import type {
  Action,
  ActionId,
  ActionKind,
  Goal,
  GoalCheck,
  GoalCheckId,
  GoalId,
  IsoDateTime,
  SpaceId,
} from "../../../packages/contracts/src/index.ts";
import type {
  OrbitActionModel,
  OrbitCheckModel,
  OrbitGoalModel,
  OrbitRingSegment,
  OrbitRingTone,
  OrbitSpaceNodeId,
} from "../../../overlay/web/src/echo/orbit/orbitTypes.ts";
import type { OrbitColorsModule } from "./engine.ts";

function buildRingSegments(
  checks: ReadonlyArray<OrbitCheckModel>,
  segRank: Readonly<Record<OrbitRingTone, number>>,
): ReadonlyArray<OrbitRingSegment> {
  if (checks.length === 0) return [];
  const ordered = [...checks].sort((a, b) => segRank[a.tone] - segRank[b.tone]);
  const total = ordered.length;
  const out: Array<OrbitRingSegment> = [];
  let startIndex = 0;
  while (startIndex < total) {
    const tone = ordered[startIndex]!.tone;
    const checkIds: Array<GoalCheckId> = [ordered[startIndex]!.id];
    let end = startIndex + 1;
    while (end < total && ordered[end]!.tone === tone) {
      checkIds.push(ordered[end]!.id);
      end += 1;
    }
    out.push({
      tone,
      startIndex,
      count: end - startIndex,
      total,
      checkIds,
    });
    startIndex = end;
  }
  return out;
}

export function makeSyntheticAction(
  id: string,
  spaceNodeId: OrbitSpaceNodeId,
  kind: ActionKind,
  ask: string,
  urgency: number,
  goalId: GoalId | null,
  checkId: GoalCheckId | null,
  colors: OrbitColorsModule,
): OrbitActionModel {
  const createdAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;
  const rawAction: Action = {
    id: id as ActionId,
    spaceId: spaceNodeId === "__loose__" ? null : (spaceNodeId as SpaceId),
    checkId,
    environmentId: null,
    threadId: null,
    source: "orchestrator",
    sourceRef: null,
    dedupeKey: `bench:${id}`,
    kind,
    rank: 1,
    ask,
    summary: `Summary for ${ask}`,
    options: [],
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
    createdAt,
    resolvedAt: null,
  };
  return {
    id: id as ActionId,
    action: rawAction,
    spaceId: rawAction.spaceId,
    spaceNodeId,
    checkId,
    goalId,
    kind,
    tone: colors.actionKindToTone(kind),
    ask,
    summary: rawAction.summary,
    urgency,
    recommendedOptionId: null,
    environmentId: null,
    threadId: null,
    createdAt,
  };
}

export function makeSyntheticGoal(
  id: string,
  spaceId: SpaceId,
  checkTones: ReadonlyArray<OrbitRingTone>,
  status: Goal["status"],
  colors: OrbitColorsModule,
): OrbitGoalModel {
  const createdAt = "2026-01-01T00:00:00.000Z" as IsoDateTime;
  const rawGoal: Goal = {
    id: id as GoalId,
    spaceId,
    title: `Goal ${id}`,
    dueAt: null,
    closeMode: "all_checks",
    status,
    loopEnabled: false,
    loopSchedule: null,
    createdAt,
    achievedAt: status === "achieved" ? createdAt : null,
  };
  const checks: Array<OrbitCheckModel> = checkTones.map((tone, idx) => {
    const activity =
      tone === "ok"
        ? "met"
        : tone === "run"
          ? "working"
          : tone === "you"
            ? "waiting_you"
            : tone === "bad"
              ? "stopped"
              : "open";
    const rawCheck: GoalCheck = {
      id: `${id}_chk_${idx}` as GoalCheckId,
      goalId: rawGoal.id,
      text: `Check ${idx + 1}`,
      position: idx,
      status: "active",
      decider: "echo",
      verifierKind: "none",
      verifierConfig: { kind: "none" },
      verifierApprovalDigest: null,
      expectedProof: null,
      met: tone === "ok",
      heldOpen: false,
      proofKind: null,
      proofText: null,
      proofBy: null,
      proofAt: null,
      lastVerifiedAt: null,
      lastCommandResult: null,
    };
    return {
      id: rawCheck.id,
      check: rawCheck,
      goalId: rawGoal.id,
      text: rawCheck.text,
      activity,
      tone,
      met: rawCheck.met,
      proofText: null,
      proofBy: null,
      actionId: null,
      linkedThreadIds: [],
    };
  });
  return {
    id: rawGoal.id,
    goal: rawGoal,
    spaceId,
    title: rawGoal.title,
    status,
    dueAt: null,
    loopEnabled: false,
    loopSchedule: null,
    checks,
    segments: buildRingSegments(checks, colors.SEG_RANK),
    metCount: checks.filter((c) => c.met).length,
    totalCount: checks.length,
    openActionCount: 0,
    hasWorking: checks.some((c) => c.activity === "working"),
    hasWaiting: checks.some((c) => c.activity === "waiting_you"),
    hasFailed: checks.some((c) => c.activity === "stopped"),
  };
}
