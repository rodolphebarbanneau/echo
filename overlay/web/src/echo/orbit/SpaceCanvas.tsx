import { OrbitScopeIcon } from "./OrbitScopeIcon";
import type { ActionId, GoalCheckId, GoalId } from "@echo/contracts";
import { useRef, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { actionKindLabel } from "../actions/ActionView.logic";
import { activityLabel } from "../goals/GoalView.logic";
import { SharedTooltipTrigger, cn } from "../t3";
import { ORBIT_TONE_COLORS, actionKindToTone } from "./orbitColors";
import { buildRingSegmentArcs } from "./orbitEngine";
import type { OrbitThreadModel } from "./orbitTypes";
import { ActionKindGlyph } from "../actions/ActionKindGlyph";
import {
  type SpaceBodyProps,
  formatCheckProofLabel,
  threadDotToneClass,
  threadDotFill,
  describeThreadStatus,
  type SpacePresentation,
} from "./spacePresentation";
import type { SpaceSelection } from "./useSpaceSelection";
import { type SpaceSpringTargets, useSpaceMotion } from "./useSpaceMotion";

function compactActionTitle(ask: string): string {
  const trimmed = ask.trim();
  return trimmed.length > 26 ? `${trimmed.slice(0, 25)}…` : trimmed;
}

export function SpaceCanvas({
  view,
  model,
  selection,
  reducedMotion,
}: {
  readonly view: SpaceBodyProps;
  readonly model: SpacePresentation;
  readonly selection: SpaceSelection;
  readonly reducedMotion: boolean;
}) {
  const {
    level,
    goal,
    space,
    metrics,
    tab,
    onTabChange,
    selectedItemId,
    onSelectItem,
    onOpenGoal,
    onBackToSpace,
    onOpenThread,
    onOpenAction,
  } = view;
  const {
    spaceId,
    effectiveSpaceTab,
    geom,
    u,
    outerExtent,
    sideLeft,
    hideCanvasForSmallPortraitGoal,
    goalLookup,
    openActionLookup,
  } = model;
  const {
    hoveredGoalId,
    setHoveredGoalId,
    hoveredThreadKey,
    setHoveredThreadKey,
    hoveredActionId,
    setHoveredActionId,
    hoveredCheckId,
    setHoveredCheckId,
    ringHoverTip,
    setRingHoverTip,
    hoveredTickTip,
    setHoveredTickTip,
  } = selection;
  const canvasRef = useRef<HTMLDivElement | null>(null);
  // Orbiting threads: up to 10 active threads (fallback to first 10 threads if none active)
  const orbitThreads: ReadonlyArray<OrbitThreadModel> = (
    space.activeThreads.length > 0 ? space.activeThreads : space.allThreads
  ).slice(0, 10);
  const hasWorkingOrbitThread = orbitThreads.some((t) => t.status === "working");
  const shouldAnimateThreads =
    !reducedMotion &&
    hasWorkingOrbitThread &&
    !hideCanvasForSmallPortraitGoal &&
    orbitThreads.length > 0;

  // Selected/hovered highlight IDs for synchronized cross-highlighting and initial focus
  const explicitActionHighlightId: ActionId | null =
    hoveredActionId ??
    (selectedItemId?.startsWith("action:")
      ? (selectedItemId.slice("action:".length) as ActionId)
      : null);
  const defaultFocusedActionId: ActionId | null =
    explicitActionHighlightId === null &&
    level === "space" &&
    effectiveSpaceTab === "actions" &&
    hoveredGoalId === null &&
    hoveredThreadKey === null &&
    hoveredCheckId === null &&
    geom.actions.length > 0
      ? (geom.actions[0]?.action.id ?? null)
      : null;
  const activeActionHighlightId: ActionId | null =
    explicitActionHighlightId ?? defaultFocusedActionId;
  const activeActionPlacement =
    activeActionHighlightId !== null
      ? (geom.actions.find((p) => p.action.id === activeActionHighlightId) ?? null)
      : null;
  const activeHighlightedAction =
    activeActionHighlightId !== null
      ? (openActionLookup.get(activeActionHighlightId) ?? null)
      : null;
  const activeCheckHighlightId: GoalCheckId | null =
    hoveredCheckId ??
    activeActionPlacement?.tiedCheckId ??
    activeHighlightedAction?.checkId ??
    (selectedItemId?.startsWith("check:")
      ? (selectedItemId.slice("check:".length) as GoalCheckId)
      : null);
  const activeThreadHighlightKey: string | null =
    hoveredThreadKey ??
    (selectedItemId?.startsWith("thread:") ? selectedItemId.slice("thread:".length) : null);

  const visibleRingGoalIds = new Set(geom.rings.map((r) => r.goal.id));
  const activeHoveredRingGoalId: GoalId | null =
    hoveredGoalId !== null && visibleRingGoalIds.has(hoveredGoalId) ? hoveredGoalId : null;
  const ringSpacing =
    geom.rings.length > 1
      ? Math.abs(geom.rings[1]!.radius - geom.rings[0]!.radius)
      : Number.POSITIVE_INFINITY;

  // Hover emphasizes a mark and its associated ring without changing layout.
  const springTargets: SpaceSpringTargets = {
    spaceId: space.id,
    center: geom.center,
    reducedMotion,
    shouldAnimateThreads,
    targetThreadOrbitR: geom.threadRadius,
    rings: geom.rings.map((ring) => {
      const isHoveredGoal = level === "space" && activeHoveredRingGoalId === ring.goal.id;
      const isOtherGoalHovered =
        level === "space" && activeHoveredRingGoalId !== null && !isHoveredGoal;
      const hasTiedActionOnActionsTab =
        level === "space" &&
        effectiveSpaceTab === "actions" &&
        activeActionPlacement?.tiedGoalId === ring.goal.id;
      const targetW = isHoveredGoal
        ? ring.width * 1.45
        : isOtherGoalHovered
          ? ring.width * 0.7
          : hasTiedActionOnActionsTab
            ? ring.width * 1.32
            : ring.width;
      return {
        goalId: ring.goal.id,
        segments: ring.goal.segments,
        targetR: ring.radius,
        targetW,
        targetO: 1,
      };
    }),
    actions: geom.actions.map((placement) => {
      const isFocused = placement.action.id === activeActionHighlightId;
      const lens = activeActionHighlightId === null ? 1 : isFocused ? 1.14 : 0.9;
      const dimmedInGoal =
        level === "goal" &&
        goal !== null &&
        placement.action.goalId !== null &&
        placement.action.goalId !== goal.id;
      return {
        actionId: placement.action.id,
        targetX: placement.screen[0],
        targetY: placement.screen[1],
        targetS: placement.size * lens,
        targetO: dimmedInGoal ? 0.34 : 1,
      };
    }),
    ticks: geom.ticks.map((t) => ({
      key: `${t.goalId}:${t.check.id}`,
      goalId: t.goalId,
      angle: t.angle,
    })),
    threads: orbitThreads.map((thread, idx) => {
      const count = Math.max(1, orbitThreads.length);
      const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
      const dotScale =
        activeThreadHighlightKey === null
          ? 1
          : activeThreadHighlightKey === thread.key
            ? 1.9
            : 0.72;
      return {
        key: thread.key,
        status: thread.status,
        basePhase,
        targetDotR: geom.threadDotRadius * dotScale,
      };
    }),
  };

  const {
    discScaleRef,
    ringGroupRefs,
    ringHitRefs,
    tickButtonRefs,
    actionWrapRefs,
    actionButtonRefs,
    dotCircleRefs,
    dotButtonRefs,
  } = useSpaceMotion(springTargets, hideCanvasForSmallPortraitGoal);
  if (hideCanvasForSmallPortraitGoal) return null;
  const updateRingHoverTip = (goalId: GoalId, event: ReactMouseEvent<SVGCircleElement>) => {
    const host = canvasRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    setRingHoverTip({
      goalId,
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  };

  const activeRingTipGoal =
    ringHoverTip !== null &&
    (level === "space" ? effectiveSpaceTab !== "goals" : ringHoverTip.goalId !== goal?.id)
      ? (goalLookup.get(ringHoverTip.goalId) ?? null)
      : null;

  return (
    <div
      ref={canvasRef}
      className="pointer-events-none absolute inset-0"
      data-orbit-space-canvas=""
    >
      {/* SVG Layer: Windowed Goal Rings + Orbiting Thread Dots */}
      <svg className="ob-svg" aria-hidden="true">
        <g>
          {geom.rings.map((ring) => {
            const isSelectedGoal = level === "goal" && goal?.id === ring.goal.id;
            const isHoveredGoal = activeHoveredRingGoalId === ring.goal.id;
            const arcs = buildRingSegmentArcs(
              geom.center[0],
              geom.center[1],
              ring.radius,
              ring.goal.segments,
              0,
              ring.width,
            );
            const hasTiedSegment =
              activeCheckHighlightId !== null &&
              arcs.some((arc) => arc.checkIds.includes(activeCheckHighlightId));
            const isMuted =
              (level === "goal" && goal !== null && !isSelectedGoal) ||
              (level === "space" &&
                activeHoveredRingGoalId !== null &&
                !isHoveredGoal &&
                !hasTiedSegment);
            const hitStrokeWidth = Number.isFinite(ringSpacing)
              ? Math.max(4, Math.min(Math.max(ring.width + 8, 12), ringSpacing - 2))
              : Math.max(ring.width + 8, 12);

            return (
              <g
                key={ring.goal.id}
                ref={(node) => {
                  if (node) ringGroupRefs.current.set(ring.goal.id, node);
                  else ringGroupRefs.current.delete(ring.goal.id);
                }}
                className={cn("ob-dial-group", isMuted && "is-muted", hasTiedSegment && "is-tied")}
              >
                {arcs.map((arc, arcIdx) => {
                  const isLit =
                    hasTiedSegment &&
                    activeCheckHighlightId !== null &&
                    arc.checkIds.includes(activeCheckHighlightId);
                  const segKey = `${ring.goal.id}:${arcIdx}:${arc.tone}`;
                  const segClass = cn("ob-dial-seg", `sg-${arc.tone}`, isLit && "is-lit");
                  if (arc.isFullCircle) {
                    return (
                      <circle
                        key={segKey}
                        data-orbit-seg=""
                        cx={geom.center[0]}
                        cy={geom.center[1]}
                        r={ring.radius}
                        fill="none"
                        strokeWidth={ring.width}
                        className={segClass}
                      />
                    );
                  }
                  return (
                    <path
                      key={segKey}
                      data-orbit-seg=""
                      d={arc.d}
                      fill="none"
                      strokeWidth={ring.width}
                      strokeLinecap="round"
                      className={segClass}
                    />
                  );
                })}

                {/* Capped invisible ring hit target so outer rings never steal inner ring clicks */}
                <circle
                  ref={(node) => {
                    if (node) ringHitRefs.current.set(ring.goal.id, node);
                    else ringHitRefs.current.delete(ring.goal.id);
                  }}
                  cx={geom.center[0]}
                  cy={geom.center[1]}
                  r={ring.radius}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={hitStrokeWidth}
                  style={{ pointerEvents: "stroke", cursor: "pointer" }}
                  onMouseEnter={(event) => {
                    setHoveredGoalId(ring.goal.id);
                    updateRingHoverTip(ring.goal.id, event);
                  }}
                  onMouseMove={(event) => {
                    updateRingHoverTip(ring.goal.id, event);
                  }}
                  onMouseLeave={() => {
                    setHoveredGoalId((prev) => (prev === ring.goal.id ? null : prev));
                    setRingHoverTip((prev) => (prev?.goalId === ring.goal.id ? null : prev));
                  }}
                  onClick={() => {
                    onSelectItem(`goal:${ring.goal.id}`);
                    if (spaceId) {
                      onOpenGoal(spaceId, ring.goal.id);
                    }
                  }}
                />
              </g>
            );
          })}
        </g>

        {/* Orbiting Thread Dots (up to 10) */}
        <g>
          {orbitThreads.map((thread, idx) => {
            const count = Math.max(1, orbitThreads.length);
            const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
            const x = geom.center[0] + geom.threadRadius * Math.cos(basePhase);
            const y = geom.center[1] + geom.threadRadius * Math.sin(basePhase);
            const isLit = activeThreadHighlightKey === thread.key;
            const dotRadius = isLit ? geom.threadDotRadius * 1.75 : geom.threadDotRadius;

            return (
              <circle
                key={thread.key}
                ref={(node) => {
                  if (node) dotCircleRefs.current.set(thread.key, node);
                  else dotCircleRefs.current.delete(thread.key);
                }}
                cx={Number(x.toFixed(1))}
                cy={Number(y.toFixed(1))}
                r={Number(dotRadius.toFixed(1))}
                fill={threadDotFill(thread)}
                className={cn("ob-thread-dot is-spring", threadDotToneClass(thread))}
                opacity={
                  activeThreadHighlightKey !== null && !isLit
                    ? 0.42
                    : level === "goal"
                      ? 0.65
                      : 0.95
                }
              />
            );
          })}
        </g>
      </svg>

      {/* Interactive DOM Overlay Layer: Space Disc, Thread Hit Targets, De-overlapped Action Marks */}
      <div className="ob-nodes">
        {/* Space Disc (9u * f) + Caption */}
        <div
          className="ob-node is-focused"
          style={
            {
              transform: `translate3d(${geom.center[0].toFixed(1)}px, ${geom.center[1].toFixed(1)}px, 0)`,
              "--c": space.vividColor,
            } as CSSProperties
          }
        >
          <div ref={discScaleRef} className="pointer-events-none">
            <button
              type="button"
              className={cn("ob-disc", space.isLoose && "is-loose", level === "goal" && "is-back")}
              aria-label={level === "goal" ? `Back to ${space.name}` : `${space.name} space`}
              style={
                {
                  width: `${geom.discSize.toFixed(1)}px`,
                  height: `${geom.discSize.toFixed(1)}px`,
                  left: `${(-geom.discSize / 2).toFixed(1)}px`,
                  top: `${(-geom.discSize / 2).toFixed(1)}px`,
                  fontSize: `${Math.max(14, geom.discSize * 0.33).toFixed(1)}px`,
                  "--tint": "26%",
                  cursor: level === "goal" ? "pointer" : "default",
                } as CSSProperties
              }
              onClick={() => {
                if (level === "goal" && spaceId) {
                  onBackToSpace(spaceId);
                }
              }}
            >
              <OrbitScopeIcon space={space} size={geom.discSize} disc />
            </button>
          </div>

          {/* Space Name & Status Caption below outer ring */}
          <div
            className="ob-node-label side-b"
            style={{
              top: `${(outerExtent + u * 3.4).toFixed(1)}px`,
              pointerEvents: "none",
            }}
          >
            <b
              style={{
                fontSize: `calc(var(--u, 10px) * ${metrics.small ? 2 : 2.35})`,
              }}
            >
              {space.name}
            </b>
            <small className="tabular-nums">
              {[
                space.goals.length > 0
                  ? `${space.goals.length} ${space.goals.length === 1 ? "goal" : "goals"}`
                  : null,
                space.workingCount > 0 ? `${space.workingCount} working` : null,
                space.openActions.length > 0 ? `${space.openActions.length} waiting` : null,
              ]
                .filter(Boolean)
                .join(" · ") || space.statusLine}
            </small>
          </div>
        </div>

        {/* Interactive Thread Dot Hit Targets (matching SVG thread dots) */}
        {orbitThreads.map((thread, idx) => {
          const count = Math.max(1, orbitThreads.length);
          const basePhase = (206 * Math.PI) / 180 + (idx * 2 * Math.PI) / count;
          const x = geom.center[0] + geom.threadRadius * Math.cos(basePhase);
          const y = geom.center[1] + geom.threadRadius * Math.sin(basePhase);
          const itemId = `thread:${thread.key}`;
          const isSelected = selectedItemId === itemId;
          const isHovered = hoveredThreadKey === thread.key;
          const hitSize = Math.max(20, geom.threadDotRadius * 2 + 12);

          return (
            <SharedTooltipTrigger
              key={thread.key}
              side="top"
              label={`${thread.title} · ${describeThreadStatus(thread)}`}
              render={
                <button
                  ref={(node) => {
                    if (node) dotButtonRefs.current.set(thread.key, node);
                    else dotButtonRefs.current.delete(thread.key);
                  }}
                  type="button"
                  aria-label={`Thread: ${thread.title} (${describeThreadStatus(thread)})`}
                  aria-pressed={isSelected}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: `${hitSize}px`,
                    height: `${hitSize}px`,
                    marginLeft: `${(-hitSize / 2).toFixed(1)}px`,
                    marginTop: `${(-hitSize / 2).toFixed(1)}px`,
                    transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`,
                    borderRadius: "50%",
                    pointerEvents: "auto",
                    cursor: "pointer",
                    zIndex: isHovered || isSelected ? 7 : 3,
                  }}
                  onMouseEnter={() => setHoveredThreadKey(thread.key)}
                  onMouseLeave={() =>
                    setHoveredThreadKey((prev) => (prev === thread.key ? null : prev))
                  }
                  onClick={() => {
                    if (isSelected) {
                      onOpenThread(thread.environmentId, thread.threadId);
                      return;
                    }
                    onSelectItem(itemId);
                    if (level === "space" && tab !== "threads") {
                      onTabChange("threads");
                    }
                  }}
                />
              }
            />
          );
        })}

        {/* Interactive Check Ticks along Goal Rings on the Goals tab */}
        {level === "space" && effectiveSpaceTab === "goals"
          ? geom.ticks.map((tick) => {
              const tickKey = `${tick.goalId}:${tick.check.id}`;
              const tickSize = Math.max(18, u * 2.4);
              const isTickActive = hoveredCheckId === tick.check.id;
              const isRingHovered = activeHoveredRingGoalId === tick.goalId;
              return (
                <button
                  key={tickKey}
                  ref={(node) => {
                    if (node) tickButtonRefs.current.set(tickKey, node);
                    else tickButtonRefs.current.delete(tickKey);
                  }}
                  type="button"
                  aria-label={`Check: ${tick.check.text}`}
                  className={cn(
                    "ob-tick-btn",
                    isRingHovered && "is-ring-hovered",
                    isTickActive && "is-active",
                  )}
                  style={{
                    width: `${tickSize.toFixed(1)}px`,
                    height: `${tickSize.toFixed(1)}px`,
                    marginLeft: `${(-tickSize / 2).toFixed(1)}px`,
                    marginTop: `${(-tickSize / 2).toFixed(1)}px`,
                    transform: `translate3d(${tick.screen[0].toFixed(1)}px, ${tick.screen[1].toFixed(1)}px, 0)`,
                  }}
                  onMouseEnter={(event) => {
                    setHoveredGoalId(tick.goalId);
                    setHoveredCheckId(tick.check.id);
                    const host = canvasRef.current;
                    if (host) {
                      const rect = host.getBoundingClientRect();
                      setHoveredTickTip({
                        goalId: tick.goalId,
                        check: tick.check,
                        x: event.clientX - rect.left,
                        y: event.clientY - rect.top,
                      });
                    }
                  }}
                  onMouseLeave={() => {
                    setHoveredGoalId((prev) => (prev === tick.goalId ? null : prev));
                    setHoveredCheckId((prev) => (prev === tick.check.id ? null : prev));
                    setHoveredTickTip((prev) => (prev?.check.id === tick.check.id ? null : prev));
                  }}
                  onClick={() => {
                    if (spaceId) {
                      onOpenGoal(spaceId, tick.goalId);
                    }
                  }}
                />
              );
            })
          : null}

        {/* Up to 14 De-overlapped Action Marks around Outer Ring */}
        {geom.actions.map((placement) => {
          const { action, screen, size } = placement;
          const tone = action.tone ?? actionKindToTone(action.kind);
          const color = ORBIT_TONE_COLORS[tone];
          const itemId = `action:${action.id}`;
          const isSelected =
            selectedItemId === itemId ||
            (level === "goal" &&
              action.checkId !== null &&
              selectedItemId === `check:${action.checkId}`);
          const isHovered =
            hoveredActionId === action.id ||
            (level === "goal" && action.checkId !== null && hoveredCheckId === action.checkId);
          const isFocused = activeActionHighlightId === action.id;
          const dimmedInGoal =
            level === "goal" &&
            goal !== null &&
            action.goalId !== null &&
            action.goalId !== goal.id;

          // Clamp `.ob-tt` action pill strictly inside [16px, sideLeft - 16px]
          const pillText = compactActionTitle(action.ask);
          const maxAllowedPillW = Math.max(84, Math.min(u * 20, sideLeft - 32));
          const estPillW = Math.min(
            maxAllowedPillW,
            Math.max(u * 8, pillText.length * u * 0.78 + u * 2.4),
          );
          const horizPillGap = size / 2 + u * 1.8;
          const vertPillGap = size / 2 + u * 1.35;
          const rightRoom = sideLeft - 16 - (screen[0] + horizPillGap);
          const leftRoom = screen[0] - horizPillGap - 16;
          const prefersRight = screen[0] >= geom.center[0];

          let pillStyle: CSSProperties;
          if (prefersRight && rightRoom >= estPillW) {
            pillStyle = {
              top: 0,
              left: `${horizPillGap.toFixed(1)}px`,
              transform: "translateY(-50%)",
              maxWidth: `${Math.min(maxAllowedPillW, rightRoom).toFixed(0)}px`,
              pointerEvents: "none",
            };
          } else if (!prefersRight && leftRoom >= estPillW) {
            pillStyle = {
              top: 0,
              right: `${horizPillGap.toFixed(1)}px`,
              transform: "translateY(-50%)",
              maxWidth: `${Math.min(maxAllowedPillW, leftRoom).toFixed(0)}px`,
              pointerEvents: "none",
            };
          } else if (prefersRight && leftRoom >= estPillW) {
            pillStyle = {
              top: 0,
              right: `${horizPillGap.toFixed(1)}px`,
              transform: "translateY(-50%)",
              maxWidth: `${Math.min(maxAllowedPillW, leftRoom).toFixed(0)}px`,
              pointerEvents: "none",
            };
          } else if (!prefersRight && rightRoom >= estPillW) {
            pillStyle = {
              top: 0,
              left: `${horizPillGap.toFixed(1)}px`,
              transform: "translateY(-50%)",
              maxWidth: `${Math.min(maxAllowedPillW, rightRoom).toFixed(0)}px`,
              pointerEvents: "none",
            };
          } else {
            const placeAbove =
              screen[1] >= geom.center[1] && screen[1] - vertPillGap - u * 3.4 >= 52;
            const clampedAbsLeft = Math.max(
              16,
              Math.min(screen[0] - estPillW / 2, Math.max(16, sideLeft - 16 - estPillW)),
            );
            pillStyle = {
              left: `${(clampedAbsLeft - screen[0]).toFixed(1)}px`,
              ...(placeAbove
                ? { bottom: `${vertPillGap.toFixed(1)}px` }
                : { top: `${vertPillGap.toFixed(1)}px` }),
              maxWidth: `${maxAllowedPillW.toFixed(0)}px`,
              pointerEvents: "none",
            };
          }

          return (
            <div
              key={action.id}
              ref={(node) => {
                if (node) actionWrapRefs.current.set(action.id, node);
                else actionWrapRefs.current.delete(action.id);
              }}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                transform: `translate3d(${screen[0].toFixed(1)}px, ${screen[1].toFixed(1)}px, 0)`,
                pointerEvents: "none",
                zIndex: isFocused || isSelected || isHovered ? 8 : 5,
                opacity: dimmedInGoal ? 0.34 : 1,
              }}
            >
              <button
                ref={(node) => {
                  if (node) actionButtonRefs.current.set(action.id, node);
                  else actionButtonRefs.current.delete(action.id);
                }}
                type="button"
                data-orbit-action-mark={action.id}
                aria-label={`${actionKindLabel(action.action)}: ${action.ask}`}
                aria-pressed={isSelected}
                className={cn(
                  "ob-act-mark is-spring",
                  `t-${tone}`,
                  isSelected && "is-selected",
                  isFocused && "is-focused",
                )}
                style={
                  {
                    width: `${size.toFixed(1)}px`,
                    height: `${size.toFixed(1)}px`,
                    marginLeft: `${(-size / 2).toFixed(1)}px`,
                    marginTop: `${(-size / 2).toFixed(1)}px`,
                    background: color,
                    color,
                  } as CSSProperties
                }
                onMouseEnter={() => setHoveredActionId(action.id)}
                onMouseLeave={() =>
                  setHoveredActionId((prev) => (prev === action.id ? null : prev))
                }
                onClick={() => {
                  onOpenAction(action.id);
                }}
              >
                <ActionKindGlyph centerTriangle kind={action.kind} />
              </button>

              {/* Hover / Selected Pill Tag (landscape only, clamped within left canvas bounds) */}
              {!metrics.turn && (isHovered || isSelected) ? (
                <span
                  aria-hidden="true"
                  className={cn("ob-tt", (isSelected || isHovered) && "is-selected")}
                  style={pillStyle}
                >
                  <span className="ob-tt-text">{pillText}</span>
                </span>
              ) : null}
            </div>
          );
        })}

        {/* Instant Orbit Tooltip when hovering a check tick on Goals tab */}
        {hoveredTickTip && level === "space" && effectiveSpaceTab === "goals"
          ? (() => {
              const tipRightBound = metrics.turn ? metrics.W - 16 : Math.max(16, sideLeft - 16);
              const tipMaxWidth = Math.max(120, Math.min(u * 30, tipRightBound - 16));
              const estHalfWidth =
                Math.min(
                  tipMaxWidth,
                  Math.max(120, hoveredTickTip.check.text.length * u * 0.8 + u * 2.8),
                ) / 2;
              const clampedTipX = Math.max(
                16 + estHalfWidth,
                Math.min(
                  hoveredTickTip.x,
                  Math.max(16 + estHalfWidth, tipRightBound - estHalfWidth),
                ),
              );
              const tickStatus = hoveredTickTip.check.met
                ? formatCheckProofLabel(hoveredTickTip.check)
                : activityLabel(hoveredTickTip.check.activity);
              return (
                <div
                  aria-hidden="true"
                  className="ob-tip"
                  style={{
                    left: `${clampedTipX.toFixed(1)}px`,
                    top: `${Math.max(54, hoveredTickTip.y - 14).toFixed(1)}px`,
                    transform: "translate(-50%, -100%)",
                    maxWidth: `${tipMaxWidth.toFixed(0)}px`,
                  }}
                >
                  <b className="truncate">{hoveredTickTip.check.text}</b>
                  <small className="truncate">{tickStatus}</small>
                </div>
              );
            })()
          : null}

        {/* Instant Orbit Tooltip when hovering a goal ring on Actions/Threads tab or muted ring */}
        {!hoveredTickTip && activeRingTipGoal && ringHoverTip
          ? (() => {
              const tipRightBound = metrics.turn ? metrics.W - 16 : Math.max(16, sideLeft - 16);
              const tipMaxWidth = Math.max(120, Math.min(u * 30, tipRightBound - 16));
              const estHalfWidth =
                Math.min(
                  tipMaxWidth,
                  Math.max(120, activeRingTipGoal.title.length * u * 0.82 + u * 2.8),
                ) / 2;
              const clampedTipX = Math.max(
                16 + estHalfWidth,
                Math.min(ringHoverTip.x, Math.max(16 + estHalfWidth, tipRightBound - estHalfWidth)),
              );
              return (
                <div
                  aria-hidden="true"
                  className="ob-tip"
                  style={{
                    left: `${clampedTipX.toFixed(1)}px`,
                    top: `${Math.max(54, ringHoverTip.y - 14).toFixed(1)}px`,
                    transform: "translate(-50%, -100%)",
                    maxWidth: `${tipMaxWidth.toFixed(0)}px`,
                  }}
                >
                  <b className="truncate">{activeRingTipGoal.title}</b>
                  <small className="tabular-nums">
                    {activeRingTipGoal.goal.closeMode === "standing"
                      ? "Kept true"
                      : `${activeRingTipGoal.metCount} of ${activeRingTipGoal.totalCount} checks`}
                    {activeRingTipGoal.openActionCount > 0
                      ? ` · ${activeRingTipGoal.openActionCount} waiting`
                      : ""}
                  </small>
                </div>
              );
            })()
          : null}
      </div>
    </div>
  );
}
