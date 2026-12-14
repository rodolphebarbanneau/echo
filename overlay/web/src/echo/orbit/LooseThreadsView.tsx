import type { ActionId, EnvironmentId, ThreadId } from "@echo/contracts";
import { useEffect, useRef } from "react";
import { actionKindLabel } from "../actions/ActionView.logic";
import { shortAge } from "../components/EchoBrand";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle, cn } from "../t3";
import {
  ORBIT_TONE_COLORS,
  ORBIT_TONE_INK_VARS,
  actionKindToTone,
  orbitToneBadgeInk,
} from "./orbitColors";
import { buildLooseHeadline } from "./orbitSelectors";
import type {
  OrbitActionModel,
  OrbitMetrics,
  OrbitSpaceModel,
  OrbitWorldModel,
} from "./orbitTypes";
import { ActionKindGlyph } from "../actions/ActionKindGlyph";
import { threadDotFill, sortThreadsForList, describeThreadStatus } from "./spacePresentation";
import { OrbitScrollPane } from "./OrbitScrollPane";

/**
 * Centered clean view for "No space" loose threads & unattached actions (`level === "loose"`).
 */
export function LooseThreadsView({
  world,
  metrics,
  space,
  selectedItemId,
  onOpenAction,
  onOpenThread,
}: {
  readonly world: OrbitWorldModel;
  readonly metrics: OrbitMetrics;
  readonly space: OrbitSpaceModel | null;
  readonly selectedItemId: string | null;
  readonly onOpenAction: (actionId: ActionId) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const looseSpace = space ?? world.looseSpace;
  const looseActions: ReadonlyArray<OrbitActionModel> =
    looseSpace?.openActions ?? world.openActions.filter((a) => a.spaceId === null);
  const looseThreads = sortThreadsForList(looseSpace?.allThreads ?? []);
  const headline = looseSpace ? buildLooseHeadline(looseSpace) : "No loose threads.";
  const isEmpty = looseActions.length === 0 && looseThreads.length === 0;

  useEffect(() => {
    if (!selectedItemId) return;
    const target = rowRefs.current.get(selectedItemId);
    if (!target) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({
      block: "nearest",
      behavior: prefersReduced ? "auto" : "smooth",
    });
  }, [selectedItemId]);

  const looseSubtitle = [
    "No space",
    looseActions.length > 0
      ? `${looseActions.length} open ${looseActions.length === 1 ? "action" : "actions"}`
      : null,
    looseThreads.length > 0
      ? `${looseThreads.length} ${looseThreads.length === 1 ? "thread" : "threads"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const looseTopPad = Math.round(Math.max(metrics.u * 19.5, Math.min(metrics.H * 0.25, 260)));

  return (
    <section
      data-orbit-loose-view=""
      className="absolute inset-0 flex flex-col items-center overflow-hidden"
      style={{
        paddingTop: `${looseTopPad}px`,
        paddingLeft: `${Math.max(20, Math.round(metrics.u * 3))}px`,
        paddingRight: `${Math.max(20, Math.round(metrics.u * 3))}px`,
      }}
    >
      <header className="ob-hd" data-orbit-headline="">
        <h1>{headline}</h1>
        <p className="ob-hd-sub">{looseSubtitle}</p>
      </header>

      <div className="flex min-h-0 w-full max-w-[720px] flex-1 flex-col">
        {isEmpty ? (
          <div className="flex flex-1 items-center justify-center">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No loose threads</EmptyTitle>
                <EmptyDescription>
                  Threads and actions without a Space will appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <OrbitScrollPane u={metrics.u} resetKey="loose">
            <div className="space-y-5">
              {looseActions.length > 0 ? (
                <div className="space-y-1">
                  <h2 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    Needs you ({looseActions.length})
                  </h2>
                  {looseActions.map((item) => {
                    const tone = item.tone ?? actionKindToTone(item.kind);
                    const color = ORBIT_TONE_COLORS[tone];
                    const inkColor = ORBIT_TONE_INK_VARS[tone];
                    const itemId = `action:${item.id}`;
                    const isSelected = selectedItemId === itemId;
                    const age = shortAge(item.createdAt);
                    return (
                      <button
                        key={item.id}
                        ref={(node) => {
                          if (node) rowRefs.current.set(itemId, node);
                          else rowRefs.current.delete(itemId);
                        }}
                        type="button"
                        className={cn("ob-row", isSelected && "is-lit")}
                        style={{
                          padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                        }}
                        onClick={() => onOpenAction(item.id)}
                      >
                        <span
                          aria-hidden="true"
                          className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full"
                          style={{ background: color, color: orbitToneBadgeInk(tone) }}
                        >
                          <ActionKindGlyph
                            centerTriangle
                            kind={item.kind}
                            className="size-3.5 stroke-[2.4]"
                          />
                        </span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="ob-row-title block truncate">{item.ask}</span>
                          <span className="ob-row-sub flex items-center gap-x-1.5 truncate">
                            <span className="shrink-0" style={{ color: inkColor }}>
                              {actionKindLabel(item.action)}
                            </span>
                            {age ? (
                              <>
                                <span aria-hidden="true" className="shrink-0 opacity-50">
                                  ·
                                </span>
                                <span className="shrink-0 tabular-nums">{age}</span>
                              </>
                            ) : null}
                          </span>
                          {item.summary ? (
                            <span className="ob-row-sub block truncate opacity-85">
                              {item.summary}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {looseThreads.length > 0 ? (
                <div className="space-y-1">
                  <h2 className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    Threads ({looseThreads.length})
                  </h2>
                  {looseThreads.map((thread) => {
                    const itemId = `thread:${thread.key}`;
                    const isSelected = selectedItemId === itemId;
                    const age = shortAge(thread.updatedAt);
                    const dotColor = threadDotFill(thread);
                    return (
                      <button
                        key={thread.key}
                        ref={(node) => {
                          if (node) rowRefs.current.set(itemId, node);
                          else rowRefs.current.delete(itemId);
                        }}
                        type="button"
                        className={cn("ob-row", isSelected && "is-lit")}
                        style={{
                          padding: "calc(var(--u, 10px) * 1) calc(var(--u, 10px) * 1.4)",
                        }}
                        onClick={() => onOpenThread(thread.environmentId, thread.threadId)}
                      >
                        <span
                          aria-hidden="true"
                          className="mt-1.5 inline-flex size-4 shrink-0 items-center justify-center"
                        >
                          <span
                            className="size-2.5 rounded-full"
                            style={{ background: dotColor }}
                          />
                        </span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="ob-row-title block truncate">{thread.title}</span>
                          <span className="ob-row-sub flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span
                              style={
                                thread.actionId || thread.status === "waiting"
                                  ? { color: ORBIT_TONE_INK_VARS["you"] }
                                  : thread.status === "failed"
                                    ? { color: ORBIT_TONE_INK_VARS["bad"] }
                                    : undefined
                              }
                            >
                              {describeThreadStatus(thread)}
                            </span>
                            {thread.repoTitle ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="truncate">{thread.repoTitle}</span>
                              </>
                            ) : null}
                            {thread.branch ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <code className="truncate font-mono text-[0.9em]">
                                  {thread.branch}
                                </code>
                              </>
                            ) : null}
                            {age ? (
                              <>
                                <span aria-hidden="true" className="opacity-50">
                                  ·
                                </span>
                                <span className="tabular-nums">{age}</span>
                              </>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </OrbitScrollPane>
        )}
      </div>
    </section>
  );
}
