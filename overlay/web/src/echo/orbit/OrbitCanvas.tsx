import { ChevronDownIcon, ChevronUpIcon, MoreHorizontalIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useOrbitLayoutStore } from "../stores/useOrbitLayoutStore";
import { cn } from "../t3";
import { OrbitClusterPicker } from "./OrbitClusterPicker";
import { CLUSTER_LABEL_WIDTH, CLUSTER_PAGE_SIZE } from "./orbitEngine";
import { buildClusterHeadline } from "./orbitSelectors";
import {
  ORBIT_ROOT_NAME,
  type OrbitActionModel,
  type OrbitCluster,
  type OrbitHeadlineLink,
  type OrbitSpaceModel,
} from "./orbitTypes";
import { type OrbitCanvasProps, useCanvasLayout } from "./useCanvasLayout";
import { useCanvasInteraction } from "./useCanvasInteraction";
import { useCanvasGestures } from "./useCanvasGestures";
import { shortActionLabel } from "./canvasScene";
import { useCanvasMotion } from "./useCanvasMotion";
import { CanvasMember } from "./CanvasMember";
import { CanvasRings } from "./CanvasRings";

function ClusterInlineRenameInput({
  initialName,
  onCommit,
  onCancel,
}: {
  readonly initialName: string;
  readonly onCommit: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(initialName);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const committedRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    const trimmed = value.trim();
    onCommit(trimmed || initialName || "Cluster");
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        commit();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        ref={inputRef}
        id="obName"
        type="text"
        className="ob-head-input"
        value={value}
        maxLength={80}
        autoComplete="off"
        spellCheck={false}
        placeholder="Name"
        aria-label="Group name"
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            committedRef.current = true;
            onCancel();
          }
        }}
      />
    </form>
  );
}

/** Root and Cluster share a layout, a spring simulation and one pointer session. */
export function OrbitCanvas(view: OrbitCanvasProps) {
  const {
    world,
    metrics,
    level,
    clusterId,
    clusterPage,
    onChangeClusterPage,
    renamingClusterId,
    onFocusChange,
    onOpenSpace,
    onOpenThread,
    onOpenCluster,
    onStartRenameCluster,
    onSelectHeadlineLink,
  } = view;
  const renameCluster = useOrbitLayoutStore((s) => s.renameCluster);

  const viewScopeKey = `${level}\0${clusterId ?? ""}`;

  const interaction = useCanvasInteraction(viewScopeKey);
  const {
    dragState,
    picker,
    setPicker,
    hoveredDotKey,
    setHoveredDotKey,
    setHoveredUnitId,
    setHoveredHeadUnitId,
    openPickerAt,
  } = interaction;
  const layout = useCanvasLayout(view, dragState);
  const { scene, publishSnapshot, dotElRefs, dotHitRefs } = useCanvasMotion(
    view,
    layout,
    interaction,
  );
  const {
    laid,
    activeFrame,
    getUnitEffectiveDim,
    getAnimatedHead,
    getAnimatedPlus,
    nextDotEntries,
    floatingCarriedMember,
  } = scene;
  const gestures = useCanvasGestures(view, layout, interaction, publishSnapshot);
  const { canvasRef, handleCanvasBackgroundClick, beginGrab, isClickSwallowed } = gestures;
  // Compute active cluster metadata when level === "cluster"
  const activeCluster: OrbitCluster | null =
    level === "cluster" && clusterId
      ? (world.clusters.find((c) => c.id === clusterId) ?? null)
      : null;

  const clusterMembers: ReadonlyArray<OrbitSpaceModel> = activeCluster
    ? activeCluster.spaces
        .map((id) => world.spacesById.get(id))
        .filter((space): space is OrbitSpaceModel => space !== undefined)
    : [];

  const totalClusterPages = Math.max(1, Math.ceil(laid.unitCount / CLUSTER_PAGE_SIZE));
  const safeClusterPage = Math.max(0, Math.min(clusterPage, totalClusterPages - 1));
  const pageStart = safeClusterPage * CLUSTER_PAGE_SIZE;
  const pageEnd = Math.min(laid.unitCount, pageStart + CLUSTER_PAGE_SIZE);

  // Headline & quick-links for Root vs Cluster view
  const headlineText = activeCluster
    ? buildClusterHeadline(activeCluster, clusterMembers)
    : world.headline;

  const headlineSub =
    level === "cluster"
      ? (() => {
          const working = clusterMembers.reduce((sum, p) => sum + p.workingCount, 0);
          return working > 0 ? `${working} ${working === 1 ? "thread" : "threads"} working` : null;
        })()
      : world.headlineSub;

  const scopedOpenActions: ReadonlyArray<OrbitActionModel> =
    level === "cluster"
      ? (() => {
          const memberIdSet = new Set(clusterMembers.map((p) => p.id));
          return world.openActions.filter((a) => memberIdSet.has(a.spaceNodeId));
        })()
      : world.openActions;

  const headlineLinks: ReadonlyArray<OrbitHeadlineLink> =
    level === "cluster"
      ? scopedOpenActions.slice(0, 3).map((a) => ({
          id: `hl:${a.id}`,
          actionId: a.id,
          spaceNodeId: a.spaceNodeId,
          spaceName: world.spacesById.get(a.spaceNodeId)?.name ?? ORBIT_ROOT_NAME,
          label: shortActionLabel(a.ask, 28),
          tone: a.tone,
        }))
      : world.headlineLinks;

  const totalScopedOpenActions =
    level === "cluster" ? scopedOpenActions.length : world.totalOpenActions;
  const moreHeadlineActionCount = Math.max(0, totalScopedOpenActions - headlineLinks.length);

  return (
    <div
      ref={canvasRef}
      className={cn("ob-canvas", dragState?.active && "dragging")}
      data-orbit-canvas=""
      data-orbit-level={level}
      data-orbit-lod={laid.lod}
      data-orbit-solo={laid.solo ? "true" : "false"}
      onClick={handleCanvasBackgroundClick}
    >
      {/* Headline (.ob-hd) + quick links (.ob-then) + unplaced overflow (.ob-lost) */}
      <header className="ob-hd" data-orbit-headline="">
        <h1>{headlineText}</h1>
        {headlineSub ? <p className="ob-hd-sub">{headlineSub}</p> : null}

        {headlineLinks.length > 0 ? (
          <p className="ob-then">
            {"First "}
            {headlineLinks.map((link, idx) => (
              <span key={link.id}>
                {idx === 1 ? ", then " : null}
                {idx === 2 ? " and " : null}
                <button
                  type="button"
                  className={cn("ob-then-btn", `t-${link.tone}`)}
                  data-orbit-headline-link={link.actionId}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectHeadlineLink(link);
                  }}
                >
                  {link.label}
                </button>
              </span>
            ))}
            {moreHeadlineActionCount > 0 ? (
              <span className="whitespace-nowrap">
                <i className="ob-then-sep" aria-hidden="true">
                  ·
                </i>
                <button
                  type="button"
                  className="ob-then-btn"
                  onClick={(event) => {
                    event.stopPropagation();
                    const nextAction = scopedOpenActions[headlineLinks.length];
                    if (nextAction) {
                      onSelectHeadlineLink({
                        id: `hl:${nextAction.id}`,
                        actionId: nextAction.id,
                        spaceNodeId: nextAction.spaceNodeId,
                        spaceName:
                          world.spacesById.get(nextAction.spaceNodeId)?.name ?? ORBIT_ROOT_NAME,
                        label: shortActionLabel(nextAction.ask, 28),
                        tone: nextAction.tone,
                      });
                    }
                  }}
                >
                  {moreHeadlineActionCount} more
                </button>
              </span>
            ) : null}
          </p>
        ) : null}

        {laid.lost.length > 0 ? (
          <button
            type="button"
            className="ob-lost"
            aria-haspopup="dialog"
            data-orbit-lost-btn=""
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openPickerAt(rect, "More spaces", laid.lost, {
                anchor: [rect.right, rect.bottom + 8],
              });
            }}
          >
            <MoreHorizontalIcon className="size-3.5" aria-hidden="true" />
            <span>
              {laid.lost.length} more {laid.lost.length === 1 ? "space" : "spaces"}
            </span>
          </button>
        ) : null}
      </header>

      <CanvasRings scene={scene} hoveredDotKey={hoveredDotKey} dotElRefs={dotElRefs} />
      {/* Interactive Nodes Layer (.ob-nodes) */}
      <div className="ob-nodes">
        {/* Cluster Zoom Pagination (.ob-pgl) when a cluster exceeds one page */}
        {level === "cluster" && totalClusterPages > 1 ? (
          <div
            className="ob-pgl"
            data-orbit-cluster-pager=""
            style={{
              left: `${activeFrame.c[0].toFixed(1)}px`,
              top: `${activeFrame.c[1].toFixed(1)}px`,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Previous spaces"
              disabled={safeClusterPage <= 0}
              onClick={() => onChangeClusterPage(Math.max(0, safeClusterPage - 1))}
            >
              <ChevronUpIcon aria-hidden="true" />
            </button>
            <em>
              {pageStart + 1} to {pageEnd} of {laid.unitCount}
            </em>
            <button
              type="button"
              aria-label="Next spaces"
              disabled={safeClusterPage >= totalClusterPages - 1}
              onClick={() =>
                onChangeClusterPage(Math.min(totalClusterPages - 1, safeClusterPage + 1))
              }
            >
              <ChevronDownIcon aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Interactive Orbiting Working Thread Dot Hit Targets */}
        {!dragState?.active
          ? nextDotEntries.map((dot) => {
              const cx = dot.centerX + dot.orbitRadius * Math.cos(dot.phase);
              const isHovered = hoveredDotKey === dot.key;
              const statusText = dot.thread.actionId
                ? "Waits on you"
                : dot.thread.status === "failed"
                  ? "Failed"
                  : "Working";
              return (
                <div
                  key={`hit:${dot.key}`}
                  ref={(el) => {
                    if (el) dotHitRefs.current.set(dot.key, el);
                    else dotHitRefs.current.delete(dot.key);
                  }}
                  className={cn("ob-dot-hit-wrap", isHovered && "is-hovered")}
                >
                  <button
                    type="button"
                    className="ob-dot-hit"
                    data-orbit-thread-dot={dot.thread.key}
                    aria-label={`${dot.thread.title} (${statusText})`}
                    onMouseEnter={() => {
                      setHoveredDotKey(dot.key);
                      setHoveredUnitId(dot.unitId);
                    }}
                    onMouseLeave={() => {
                      setHoveredDotKey((prev) => (prev === dot.key ? null : prev));
                      setHoveredUnitId((prev) => (prev === dot.unitId ? null : prev));
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isClickSwallowed()) return;
                      if (onOpenThread) {
                        onOpenThread(dot.thread.environmentId, dot.thread.threadId);
                      } else {
                        onFocusChange(dot.unitId, dot.spaceId, dot.thread.actionId ?? null);
                      }
                    }}
                  />
                  {isHovered ? (
                    <div
                      className="ob-tip"
                      style={
                        cx > metrics.W * 0.65
                          ? {
                              right: `${(dot.dotRadius + 10).toFixed(1)}px`,
                              top: 0,
                              transform: "translateY(-50%)",
                            }
                          : {
                              left: `${(dot.dotRadius + 10).toFixed(1)}px`,
                              top: 0,
                              transform: "translateY(-50%)",
                            }
                      }
                    >
                      <b>{dot.thread.title}</b>
                      <small>{statusText}</small>
                    </div>
                  ) : null}
                </div>
              );
            })
          : null}

        {/* Placed Units */}
        {laid.units.map((unit) => {
          // Active Space or Cluster Unit
          const isClusterUnit = unit.kind === "cluster" && unit.clusterId !== undefined;
          const isJoinClusterTarget =
            dragState?.active === true &&
            dragState.joinTarget?.kind === "cluster" &&
            dragState.joinTarget.clusterId === unit.clusterId;
          const headSideLeft = !metrics.turn && unit.anchorWorld.x < 0;
          const unitEffectiveDim = getUnitEffectiveDim(unit);
          const sprungHead = getAnimatedHead(unit);
          const sprungPlus = getAnimatedPlus(unit);

          return (
            <div key={unit.id} data-orbit-unit-id={unit.id}>
              {/* Cluster Head Button or Inline Rename Input (#obName) */}
              {isClusterUnit && sprungHead && !laid.solo ? (
                renamingClusterId === unit.clusterId ? (
                  <div
                    className={cn("ob-head-btn", headSideLeft && "side-l")}
                    style={{
                      left: `${sprungHead[0].toFixed(1)}px`,
                      top: `${sprungHead[1].toFixed(1)}px`,
                    }}
                  >
                    <i className="ob-head-knot" aria-hidden="true" />
                    <ClusterInlineRenameInput
                      initialName={unit.label}
                      onCommit={(nextName) => {
                        if (unit.clusterId) {
                          renameCluster(unit.clusterId, nextName);
                        }
                        onStartRenameCluster(null);
                      }}
                      onCancel={() => onStartRenameCluster(null)}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className={cn(
                      "ob-head-btn",
                      headSideLeft && "side-l",
                      isJoinClusterTarget && "is-join-target",
                    )}
                    data-orbit-cluster-head={unit.clusterId}
                    aria-label={`Open cluster ${unit.label} (${unit.memberIds.length} ${unit.memberIds.length === 1 ? "space" : "spaces"})`}
                    style={{
                      left: `${sprungHead[0].toFixed(1)}px`,
                      top: `${sprungHead[1].toFixed(1)}px`,
                      opacity: unitEffectiveDim,
                    }}
                    onMouseEnter={() => {
                      if (dragState?.active) return;
                      setHoveredUnitId(unit.id);
                      setHoveredHeadUnitId(unit.id);
                    }}
                    onMouseLeave={() => {
                      setHoveredUnitId((prev) => (prev === unit.id ? null : prev));
                      setHoveredHeadUnitId((prev) => (prev === unit.id ? null : prev));
                    }}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      beginGrab(event, {
                        kind: "cluster",
                        unitId: unit.id,
                        spaceId: null,
                        fromClusterId: null,
                        itemScreen: sprungHead,
                      });
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (isClickSwallowed()) return;
                      if (unit.clusterId) {
                        onOpenCluster(unit.clusterId);
                      }
                    }}
                  >
                    <i className="ob-head-knot" aria-hidden="true" />
                    <span
                      className="ob-head-name truncate"
                      style={{ maxWidth: `calc(var(--u) * ${CLUSTER_LABEL_WIDTH})` }}
                    >
                      {unit.label}
                    </span>
                    <em className="ob-head-count">{unit.memberIds.length}</em>
                  </button>
                )
              ) : null}

              {/* Visible Space Members */}

              {unit.visibleMembers.map((member) => (
                <CanvasMember
                  key={member.spaceId}
                  view={view}
                  scene={scene}
                  interaction={interaction}
                  gestures={gestures}
                  unitId={unit.id}
                  isClusterUnit={isClusterUnit}
                  unitClusterId={unit.clusterId}
                  member={member}
                />
              ))}
              {/* Cluster +N Overflow Button */}
              {isClusterUnit && sprungPlus && !laid.solo ? (
                <button
                  type="button"
                  className={cn(
                    "ob-plus-btn",
                    headSideLeft && "side-l",
                    isJoinClusterTarget && "is-join-target",
                  )}
                  data-orbit-cluster-plus={unit.clusterId}
                  aria-label={`Show all ${unit.memberIds.length} spaces in ${unit.label}`}
                  aria-haspopup="dialog"
                  style={
                    {
                      "--ps": `${sprungPlus.size.toFixed(1)}px`,
                      left: `${sprungPlus.screen[0].toFixed(1)}px`,
                      top: `${sprungPlus.screen[1].toFixed(1)}px`,
                      opacity: unitEffectiveDim,
                    } as CSSProperties
                  }
                  onMouseEnter={() => {
                    if (!dragState?.active) setHoveredUnitId(unit.id);
                  }}
                  onMouseLeave={() => setHoveredUnitId((prev) => (prev === unit.id ? null : prev))}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isClickSwallowed()) return;
                    openPickerAt(
                      event.currentTarget.getBoundingClientRect(),
                      unit.label,
                      unit.memberIds,
                      {
                        clusterId: unit.clusterId ?? null,
                        clusterName: unit.label,
                      },
                    );
                  }}
                >
                  <span className={cn("ob-plus-circle", unit.overflowCount > 99 && "is-long")}>
                    +{unit.overflowCount}
                  </span>
                  <span className="ob-plus-meta">
                    <b>{unit.overflowCount} more</b>
                    {(() => {
                      let waits = 0;
                      let working = 0;
                      for (const pid of unit.overflowIds) {
                        const m = world.spacesById.get(pid);
                        if (!m) continue;
                        waits += m.openActions.length;
                        working += m.workingCount;
                      }
                      if (waits === 0 && working === 0) return null;
                      return (
                        <small>
                          {waits > 0 ? (
                            <span className="t-amber">
                              {waits} {waits === 1 ? "waits" : "wait"}
                            </span>
                          ) : null}
                          {waits > 0 && working > 0 ? " · " : null}
                          {working > 0 ? `${working} working` : null}
                        </small>
                      );
                    })()}
                  </span>
                </button>
              ) : null}
            </div>
          );
        })}

        {/* Floating carried space when torn out of a cluster (excluded from laid.units) */}

        {floatingCarriedMember ? (
          <CanvasMember
            key={`drag:${floatingCarriedMember.spaceId}`}
            view={view}
            scene={scene}
            interaction={interaction}
            gestures={gestures}
            unitId={floatingCarriedMember.spaceId}
            isClusterUnit={false}
            member={floatingCarriedMember}
            forceDragging
          />
        ) : null}
      </div>

      {/* Anchored Searchable Cluster / Lost Overflow Picker */}
      <OrbitClusterPicker
        open={picker !== null}
        anchor={picker?.anchor ?? null}
        anchorRect={picker?.anchorRect ?? null}
        title={picker?.title ?? ""}
        spaceIds={picker?.spaceIds ?? []}
        world={world}
        clusterId={picker?.clusterId}
        clusterName={picker?.clusterName}
        onClose={() => setPicker(null)}
        onSelectSpace={(spaceId) => {
          setPicker(null);
          onOpenSpace(spaceId);
        }}
        onOpenCluster={(cid) => {
          setPicker(null);
          onOpenCluster(cid);
        }}
      />
    </div>
  );
}
