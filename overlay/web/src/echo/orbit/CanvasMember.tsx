import { OrbitDiscIcon } from "./OrbitDiscIcon";
import { MessageSquareIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "../t3";
import { actionKindToTone } from "./orbitColors";
import { OB_NAME, computeActionFanPlacements } from "./orbitEngine";
import type { OrbitActionModel, OrbitActionTone, OrbitPlacedMember } from "./orbitTypes";
import { ActionKindGlyph } from "../actions/ActionKindGlyph";
import type { OrbitCanvasProps } from "./useCanvasLayout";
import type { CanvasInteraction } from "./useCanvasInteraction";
import type { CanvasGestures } from "./useCanvasGestures";
import { shortActionLabel, computeOverflowFanScreen, type CanvasScene } from "./canvasScene";

export function CanvasMember({
  view,
  scene,
  interaction,
  gestures,
  unitId,
  isClusterUnit,
  unitClusterId,
  member,
  forceDragging = false,
}: {
  readonly view: OrbitCanvasProps;
  readonly scene: CanvasScene;
  readonly interaction: CanvasInteraction;
  readonly gestures: CanvasGestures;
  readonly unitId: string;
  readonly isClusterUnit: boolean;
  readonly unitClusterId?: string | undefined;
  readonly member: OrbitPlacedMember;
  readonly forceDragging?: boolean;
}) {
  const { world, metrics, selectedActionId, onOpenSpace, onFocusChange, onOpenAction } = view;
  const {
    laid,
    getAnimatedMember,
    dragState,
    getMemberEffectiveDim,
    memberOuterRadiusMap,
    u,
    memberFanMap,
    baseDiscSize,
    activeFrame,
    targetMembers,
    matchingSnapshot,
  } = scene;
  const {
    hoveredOverflowSpaceId,
    setHoveredUnitId,
    setHoveredSpaceId,
    hoveredActionId,
    enterActionHover,
    leaveActionHover,
    enterOverflowHover,
    leaveOverflowHover,
  } = interaction;
  const { beginGrab, isClickSwallowed } = gestures;
  if (!forceDragging && laid.solo && member.spaceId !== laid.focusedSpaceId) return null;
  const space = world.spacesById.get(member.spaceId);
  if (!space) return null;

  const anim = getAnimatedMember(member);
  const isFocusedMember = !forceDragging && member.spaceId === laid.focusedSpaceId;
  const isDraggingMember =
    forceDragging ||
    (dragState?.active === true &&
      ((dragState.kind === "space" && dragState.spaceId === space.id) ||
        (dragState.kind === "cluster" && dragState.unitId === unitId)));
  const memberDim = forceDragging ? 1 : getMemberEffectiveDim(unitId, member, isFocusedMember);
  const isDim = !isFocusedMember && memberDim < 0.99;

  const outerRadius = memberOuterRadiusMap.get(space.id) ?? anim.size / 2;
  const discSize = `${anim.size.toFixed(1)}px`;
  const labelGap =
    outerRadius - anim.size / 2 + OB_NAME[isFocusedMember ? 0 : 1] * (metrics.turn ? 0.5 : 1) * u;
  const isLeft = member.world.x < 0;
  const labelSideClass = metrics.turn
    ? isLeft
      ? "side-t"
      : "side-b"
    : isLeft
      ? "side-l"
      : "side-r";

  const cachedFan = memberFanMap.get(space.id);
  const memberScale = anim.size / baseDiscSize;
  const fan =
    cachedFan?.fan ??
    computeActionFanPlacements(
      space,
      [anim.x, anim.y],
      anim.size,
      metrics,
      memberScale,
      isFocusedMember,
      laid.lod,
      isLeft,
      activeFrame.c,
    );
  const effectiveLod: 0 | 1 | 2 = isFocusedMember ? 0 : laid.lod;
  const overflowSlot =
    cachedFan !== undefined
      ? cachedFan.overflowSlot
      : fan.overflowCount > 0
        ? computeOverflowFanScreen(
            space,
            [anim.x, anim.y],
            anim.size,
            metrics,
            memberScale,
            isFocusedMember,
            laid.lod,
            fan.marks.length,
            fan.overflowCount,
            isLeft,
            activeFrame.c,
          )
        : null;

  const overflowActions: ReadonlyArray<OrbitActionModel> =
    fan.overflowCount > 0 ? space.openActions.slice(fan.marks.length) : [];
  const selectedOverflowAction =
    isFocusedMember && selectedActionId !== null
      ? (overflowActions.find((a) => a.id === selectedActionId) ?? null)
      : null;
  const isOverflowSelected = selectedOverflowAction !== null;
  const hasSelectedMarkInFan =
    selectedActionId !== null && fan.marks.some((m) => m.action.id === selectedActionId);

  const ovfKey = `ovf:${space.id}`;
  const ovfTgt = targetMembers.get(ovfKey);
  const sprungOvf =
    ovfTgt?.immediate || matchingSnapshot === null
      ? ovfTgt
      : (matchingSnapshot.members.get(ovfKey) ?? ovfTgt);
  const ovfDx = sprungOvf ? sprungOvf.x : (overflowSlot?.offset[0] ?? 0);
  const ovfDy = sprungOvf ? sprungOvf.y : (overflowSlot?.offset[1] ?? 0);
  const ovfSize = sprungOvf ? sprungOvf.s : (overflowSlot?.size ?? 28);
  const isHoveredOverflow = hoveredOverflowSpaceId === space.id && !dragState?.active;

  return (
    <div
      className={cn(
        "ob-node",
        isFocusedMember && "is-focused",
        isDraggingMember && "is-dragging",
        isDim && "is-dim",
        effectiveLod === 1 && "is-lod1",
        effectiveLod === 2 && "is-lod2",
      )}
      data-orbit-space-id={space.id}
      style={
        {
          transform: `translate3d(${anim.x.toFixed(1)}px, ${anim.y.toFixed(1)}px, 0)`,
          "--c": space.vividColor,
          "--ob-dim": memberDim.toFixed(2),
        } as CSSProperties
      }
      onMouseEnter={() => {
        if (dragState?.active) return;
        setHoveredUnitId(unitId);
        setHoveredSpaceId(space.id);
      }}
      onMouseLeave={() => {
        setHoveredUnitId((prev) => (prev === unitId ? null : prev));
        setHoveredSpaceId((prev) => (prev === space.id ? null : prev));
      }}
    >
      {/* Space Disc: clicking ALWAYS opens the space (never flees under cursor) */}
      <button
        type="button"
        className={cn("ob-disc", space.isLoose && "is-loose")}
        style={{ "--ob-disc-size": discSize } as CSSProperties}
        aria-label={`Open ${space.name}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          beginGrab(event, {
            kind: "space",
            unitId: isClusterUnit ? unitId : space.id,
            spaceId: space.id,
            fromClusterId: isClusterUnit ? (unitClusterId ?? null) : null,
            itemScreen: [anim.x, anim.y],
          });
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (isClickSwallowed()) return;
          onOpenSpace(space.id);
        }}
      >
        {space.isLoose ? (
          <MessageSquareIcon className="size-[44%]" aria-hidden="true" />
        ) : (
          <OrbitDiscIcon space={space} diameter={anim.size} />
        )}
      </button>

      {/* Space Name & Status Label: 1st click focuses, 2nd click opens */}
      <button
        type="button"
        aria-pressed={isFocusedMember}
        className={cn("ob-node-label", labelSideClass)}
        style={
          {
            "--ob-label-offset": `calc(${discSize} / 2 + ${labelGap.toFixed(1)}px)`,
          } as CSSProperties
        }
        onClick={(event) => {
          event.stopPropagation();
          if (isClickSwallowed()) return;
          if (isFocusedMember) {
            onOpenSpace(space.id);
          } else {
            onFocusChange(unitId, space.id, space.openActions[0]?.id ?? null);
          }
        }}
      >
        <b>{space.name}</b>
        {effectiveLod === 0 ? (
          <small>
            {space.openActions.length > 0 ? (
              <span className="t-amber">
                {space.openActions.length} {space.openActions.length === 1 ? "waits" : "wait"}
              </span>
            ) : null}
            {space.openActions.length > 0 && space.workingCount > 0 ? <i>·</i> : null}
            {space.workingCount > 0 ? <span>{space.workingCount} working</span> : null}
            {space.openActions.length === 0 && space.workingCount === 0 ? (
              <span>{space.statusLine}</span>
            ) : null}
          </small>
        ) : null}
      </button>

      {/* Action Fan Marks + Persistent/Hover .ob-tt Pills (positioned via outer wrapper; zero hover teleport!) */}
      {fan.marks.map((mark, markIdx) => {
        const tone: OrbitActionTone = mark.action.tone ?? actionKindToTone(mark.action.kind);
        const isSelected = selectedActionId === mark.action.id;
        const isLead =
          isFocusedMember &&
          (isSelected || (!hasSelectedMarkInFan && !isOverflowSelected && markIdx === 0));
        const isSecondary = isFocusedMember && !isLead && !isSelected;
        const isHoveredMark = hoveredActionId === mark.action.id && !dragState?.active;
        const showPill = isFocusedMember || isHoveredMark;

        const actKey = `act:${mark.action.id}`;
        const actTgt = targetMembers.get(actKey);
        const sprungAct =
          actTgt?.immediate || matchingSnapshot === null
            ? actTgt
            : (matchingSnapshot.members.get(actKey) ?? actTgt);
        const actDx = sprungAct ? sprungAct.x : mark.offset[0];
        const actDy = sprungAct ? sprungAct.y : mark.offset[1];
        const actSize = sprungAct ? sprungAct.s : mark.size;

        const pillRelStyle: CSSProperties = metrics.turn
          ? {
              left: "0px",
              top:
                fan.pillSide > 0
                  ? `${(actSize / 2 + u * 1.35).toFixed(1)}px`
                  : `${(-actSize / 2 - u * 1.35).toFixed(1)}px`,
              transform: fan.pillSide > 0 ? "translateX(-50%)" : "translate(-50%, -100%)",
            }
          : fan.pillSide > 0
            ? {
                left: `${(actSize / 2 + u * 1.8).toFixed(1)}px`,
                top: "0px",
                transform: "translateY(-50%)",
              }
            : {
                left: `${(-actSize / 2 - u * 1.8).toFixed(1)}px`,
                top: "0px",
                transform: "translate(-100%, -50%)",
              };

        return (
          <div
            key={mark.action.id}
            className={cn("ob-act-wrap", isHoveredMark && "is-hovered")}
            style={{
              transform: `translate3d(${actDx.toFixed(1)}px, ${actDy.toFixed(1)}px, 0)`,
            }}
          >
            <button
              type="button"
              className={cn(
                "ob-act-mark",
                `t-${tone}`,
                isSelected && "is-selected",
                isLead && "is-lead",
                isSecondary && "is-secondary",
              )}
              data-orbit-action-mark={mark.action.id}
              aria-label={mark.action.ask}
              style={{ "--ob-mark-size": `${actSize.toFixed(1)}px` } as CSSProperties}
              onMouseEnter={() => {
                if (!dragState?.active) enterActionHover(mark.action.id);
              }}
              onMouseLeave={() => leaveActionHover(mark.action.id)}
              onClick={(event) => {
                event.stopPropagation();
                if (isClickSwallowed()) return;
                if (!isFocusedMember) {
                  onFocusChange(unitId, space.id, mark.action.id);
                } else if (isSelected || isLead) {
                  onOpenAction(mark.action.id);
                } else {
                  onFocusChange(unitId, space.id, mark.action.id);
                }
              }}
            >
              <ActionKindGlyph centerTriangle kind={mark.action.kind} />
            </button>

            {showPill ? (
              <button
                type="button"
                className={cn(
                  "ob-tt",
                  isFocusedMember && "is-persistent",
                  isLead && "is-lead",
                  isSelected && "is-selected",
                  isSecondary && "is-secondary",
                )}
                data-orbit-action-pill={mark.action.id}
                style={pillRelStyle}
                onMouseEnter={() => {
                  if (!dragState?.active) enterActionHover(mark.action.id);
                }}
                onMouseLeave={() => leaveActionHover(mark.action.id)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isClickSwallowed()) return;
                  if (isFocusedMember) {
                    onOpenAction(mark.action.id);
                  } else {
                    onFocusChange(unitId, space.id, mark.action.id);
                  }
                }}
              >
                <span className="ob-tt-text">{shortActionLabel(mark.action.ask)}</span>
              </button>
            ) : null}
          </div>
        );
      })}

      {/* Action Overflow: Focused Pile (.ob-act-pile + "N more") OR Compact Badge (+N / LOD2 Amber + hover pill) */}
      {overflowSlot && fan.overflowCount > 0 ? (
        isFocusedMember ? (
          <button
            type="button"
            className={cn("ob-act-pile", isOverflowSelected && "is-lead is-selected")}
            data-orbit-action-pile={space.id}
            aria-label={`${fan.overflowCount} more actions in ${space.name}`}
            style={
              {
                "--ps": `${ovfSize.toFixed(1)}px`,
                left: `${(ovfDx + (fan.pillSide < 0 ? ovfSize / 2 : -ovfSize / 2)).toFixed(1)}px`,
                top: `${ovfDy.toFixed(1)}px`,
                transform: fan.pillSide < 0 ? "translate(-100%, -50%)" : "translateY(-50%)",
                flexDirection: fan.pillSide < 0 ? "row-reverse" : "row",
                gap: `${(u * 1.0).toFixed(1)}px`,
              } as CSSProperties
            }
            onClick={(event) => {
              event.stopPropagation();
              if (isClickSwallowed()) return;
              if (selectedOverflowAction) {
                onOpenAction(selectedOverflowAction.id);
              } else {
                onOpenSpace(space.id);
              }
            }}
          >
            <span className="ob-act-pile-dots">
              {overflowActions.slice(0, 3).map((act, idx) => {
                const tone = act.tone ?? actionKindToTone(act.kind);
                return (
                  <span
                    key={act.id}
                    className={cn("ob-act-pile-dot", `t-${tone}`)}
                    style={{ zIndex: 4 - idx }}
                  >
                    <ActionKindGlyph centerTriangle kind={act.kind} />
                  </span>
                );
              })}
            </span>
            <span className="ob-tt is-plain is-persistent" style={{ position: "static" }}>
              {fan.overflowCount} more
            </span>
          </button>
        ) : (
          <div
            className={cn("ob-act-badge-wrap", isHoveredOverflow && "is-hovered")}
            style={{
              transform: `translate3d(${ovfDx.toFixed(1)}px, ${ovfDy.toFixed(1)}px, 0)`,
            }}
          >
            <button
              type="button"
              className={cn("ob-act-badge", effectiveLod === 2 && "is-all")}
              data-orbit-action-badge={space.id}
              aria-label={
                effectiveLod === 2
                  ? `${fan.overflowCount} actions in ${space.name}`
                  : `${fan.overflowCount} more actions in ${space.name}`
              }
              style={{ "--bs": `${ovfSize.toFixed(1)}px` } as CSSProperties}
              onMouseEnter={() => {
                if (!dragState?.active) enterOverflowHover(space.id);
              }}
              onMouseLeave={() => leaveOverflowHover(space.id)}
              onClick={(event) => {
                event.stopPropagation();
                if (isClickSwallowed()) return;
                onFocusChange(unitId, space.id, space.openActions[0]?.id ?? null);
              }}
            >
              {effectiveLod === 2 ? fan.overflowCount : `+${fan.overflowCount}`}
            </button>

            {isHoveredOverflow ? (
              <button
                type="button"
                className="ob-tt"
                style={
                  metrics.turn
                    ? {
                        left: "0px",
                        top:
                          fan.pillSide > 0
                            ? `${(ovfSize / 2 + u * 1.1).toFixed(1)}px`
                            : `${(-ovfSize / 2 - u * 1.1).toFixed(1)}px`,
                        transform: fan.pillSide > 0 ? "translateX(-50%)" : "translate(-50%, -100%)",
                      }
                    : fan.pillSide > 0
                      ? {
                          left: `${(ovfSize / 2 + u * 1.4).toFixed(1)}px`,
                          top: "0px",
                          transform: "translateY(-50%)",
                        }
                      : {
                          left: `${(-ovfSize / 2 - u * 1.4).toFixed(1)}px`,
                          top: "0px",
                          transform: "translate(-100%, -50%)",
                        }
                }
                onMouseEnter={() => enterOverflowHover(space.id)}
                onMouseLeave={() => leaveOverflowHover(space.id)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isClickSwallowed()) return;
                  onFocusChange(unitId, space.id, space.openActions[0]?.id ?? null);
                }}
              >
                <span className="ob-tt-text">
                  {effectiveLod === 2
                    ? `${fan.overflowCount} ${fan.overflowCount === 1 ? "action" : "actions"}`
                    : `${fan.overflowCount} more`}
                </span>
              </button>
            ) : null}
          </div>
        )
      ) : null}
    </div>
  );
}
