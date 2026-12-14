import { cn } from "../t3";
import { buildClusterArcSegments } from "./orbitEngine";
import type { OrbitScreenPoint } from "./orbitTypes";
import type { RefObject } from "react";
import type { CanvasScene } from "./canvasScene";

export function CanvasRings({
  scene,
  hoveredDotKey,
  dotElRefs,
}: {
  readonly scene: CanvasScene;
  readonly hoveredDotKey: string | null;
  readonly dotElRefs: RefObject<Map<string, SVGCircleElement>>;
}) {
  const {
    ringRadii,
    u,
    activeFrame,
    ringOpacityFor,
    laid,
    getAnimatedHead,
    getAnimatedMember,
    memberOuterRadiusMap,
    getAnimatedPlus,
    getUnitEffectiveDim,
    dragState,
    freeLandGhostScreen,
    orderSlotScreen,
    hoverDiscSize,
    goalRingDrawList,
    nextDotEntries,
  } = scene;
  return (
    <svg className="ob-svg" aria-hidden="true">
      {/* 1. Ridden-only dashed orbit rings */}
      <g data-orbit-rings="">
        {ringRadii.map((radius) => {
          const screenR = radius * u * activeFrame.z;
          const opacity = ringOpacityFor(radius);
          return (
            <circle
              key={`ring:${radius.toFixed(2)}`}
              className="ob-ring"
              cx={activeFrame.c[0].toFixed(1)}
              cy={activeFrame.c[1].toFixed(1)}
              r={Math.max(0, screenR).toFixed(1)}
              strokeOpacity={opacity.toFixed(3)}
            />
          );
        })}
      </g>

      {/* 2. Solid cluster arcs broken cleanly around member discs (computed from sprung positions) */}
      <g data-orbit-arcs="">
        {!laid.solo
          ? laid.units.map((unit) => {
              if (unit.kind !== "cluster" || unit.visibleMembers.length === 0) {
                return null;
              }
              const sprungHead = getAnimatedHead(unit);
              if (!sprungHead) return null;

              const screenR = unit.orbitRadius * u * activeFrame.z;
              const stops: Array<{
                readonly id: string;
                readonly screen: OrbitScreenPoint;
                readonly gap: number;
              }> = [{ id: "head", screen: sprungHead, gap: 1.3 * u }];
              for (const member of unit.visibleMembers) {
                const anim = getAnimatedMember(member);
                const outer = memberOuterRadiusMap.get(member.spaceId) ?? anim.size / 2;
                stops.push({
                  id: member.spaceId,
                  screen: [anim.x, anim.y],
                  gap: outer + 1.5 * u,
                });
              }
              const sprungPlus = getAnimatedPlus(unit);
              if (sprungPlus) {
                stops.push({
                  id: "plus",
                  screen: sprungPlus.screen,
                  gap: sprungPlus.size / 2 + 1.2 * u,
                });
              }

              const arcSegments: Array<{ readonly key: string; readonly d: string }> = [];
              for (let i = 0; i < stops.length - 1; i += 1) {
                const fromStop = stops[i]!;
                const toStop = stops[i + 1]!;
                const [segPath] = buildClusterArcSegments(activeFrame.c, screenR, [
                  fromStop,
                  toStop,
                ]);
                if (segPath) {
                  arcSegments.push({
                    key: `arc:${unit.id}:${fromStop.id}->${toStop.id}`,
                    d: segPath,
                  });
                }
              }
              const arcOpacity = 0.5 * getUnitEffectiveDim(unit);
              return (
                <g key={`arc:${unit.id}`}>
                  {arcSegments.map((seg) => (
                    <path
                      key={seg.key}
                      className="ob-arc"
                      d={seg.d}
                      strokeOpacity={arcOpacity.toFixed(3)}
                    />
                  ))}
                </g>
              );
            })
          : null}
      </g>

      {/* 3. Live dashed join / land-ghost / order-slot preview (.ob-slot) while carrying */}
      {dragState?.active &&
      (dragState.joinTarget !== null ||
        freeLandGhostScreen !== null ||
        orderSlotScreen !== null) ? (
        <g data-orbit-slots="">
          {dragState.joinTarget ? (
            dragState.joinTarget.kind === "space" ? (
              <circle
                className="ob-slot"
                cx={dragState.joinTarget.screen[0].toFixed(1)}
                cy={dragState.joinTarget.screen[1].toFixed(1)}
                r={(hoverDiscSize / 2 + 0.7 * u).toFixed(1)}
              />
            ) : (
              <circle
                className="ob-slot"
                cx={dragState.joinTarget.slotScreen[0].toFixed(1)}
                cy={dragState.joinTarget.slotScreen[1].toFixed(1)}
                r={(hoverDiscSize / 2).toFixed(1)}
              />
            )
          ) : freeLandGhostScreen ? (
            <circle
              className="ob-slot"
              data-orbit-land-slot=""
              cx={freeLandGhostScreen[0].toFixed(1)}
              cy={freeLandGhostScreen[1].toFixed(1)}
              r={(hoverDiscSize / 2).toFixed(1)}
            />
          ) : orderSlotScreen ? (
            <circle
              className="ob-slot"
              data-orbit-order-slot=""
              cx={orderSlotScreen[0].toFixed(1)}
              cy={orderSlotScreen[1].toFixed(1)}
              r={(hoverDiscSize / 2).toFixed(1)}
            />
          ) : null}
        </g>
      ) : null}

      {/* 4. Goal rings around each active space disc (CSS .ob-dial-seg.sg-* + .is-muted single source of truth) */}
      <g data-orbit-dials="">
        {goalRingDrawList.map((ring) => (
          <g key={ring.key} className={cn("ob-dial-group", ring.isMuted && "is-muted")}>
            {ring.arcs.map((arc) => {
              const arcKey =
                arc.checkIds.length > 0
                  ? `${ring.key}:${arc.tone}:${arc.checkIds[0]}`
                  : `${ring.key}:${arc.tone}:empty`;
              return arc.isFullCircle ? (
                <circle
                  key={arcKey}
                  className={cn("ob-dial-seg", `sg-${arc.tone}`)}
                  cx={ring.x.toFixed(1)}
                  cy={ring.y.toFixed(1)}
                  r={ring.radius.toFixed(1)}
                  strokeWidth={ring.width.toFixed(1)}
                />
              ) : (
                <path
                  key={arcKey}
                  className={cn("ob-dial-seg", `sg-${arc.tone}`)}
                  d={arc.d}
                  strokeWidth={ring.width.toFixed(1)}
                />
              );
            })}
          </g>
        ))}
      </g>

      {/* 5. Orbiting working thread dots */}
      <g data-orbit-dots="">
        {nextDotEntries.map((dot) => {
          const isHovered = hoveredDotKey === dot.key && !dragState?.active;
          const toneClass = dot.thread.actionId
            ? "dt-amber"
            : dot.thread.status === "failed"
              ? "dt-red"
              : "";
          return (
            <circle
              key={dot.key}
              ref={(el) => {
                if (el) dotElRefs.current.set(dot.key, el);
                else dotElRefs.current.delete(dot.key);
              }}
              className={cn("ob-thread-dot", toneClass)}
              r={(isHovered ? dot.dotRadius * 1.65 : dot.dotRadius).toFixed(1)}
              opacity={(isHovered ? 1 : dot.dim).toFixed(2)}
            />
          );
        })}
      </g>
    </svg>
  );
}
