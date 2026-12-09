import { ArrowRightIcon, Loader2Icon, MessageSquareIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ProjectMonogram, shortAge } from "../components/EchoBrand";
import { cn } from "../t3";
import type {
  OrbitProjectModel,
  OrbitProjectNodeId,
  OrbitRect,
  OrbitScreenPoint,
  OrbitWorldModel,
} from "./orbitTypes";

export interface OrbitClusterPickerProps {
  readonly open: boolean;
  readonly anchor?: OrbitScreenPoint | null | undefined;
  readonly anchorRect?: OrbitRect | null | undefined;
  readonly title: string;
  readonly projectIds: ReadonlyArray<OrbitProjectNodeId>;
  readonly world: OrbitWorldModel;
  readonly clusterId?: string | null | undefined;
  readonly clusterName?: string | null | undefined;
  readonly onClose: () => void;
  readonly onSelectProject: (projectId: OrbitProjectNodeId) => void;
  readonly onOpenCluster?: ((clusterId: string) => void) | undefined;
}

interface PickerGroup {
  readonly key: string;
  readonly heading: string;
  readonly items: ReadonlyArray<OrbitProjectModel>;
}

function pluralizeProject(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

function computePickerPosition(
  anchor?: OrbitScreenPoint | null,
  anchorRect?: OrbitRect | null,
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly maxHeight: number;
} {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const width = Math.min(304, Math.max(220, vw - 16));
  const maxHeight = Math.min(440, Math.max(180, vh - 16));
  if (!anchor && !anchorRect) {
    return {
      left: Math.max(8, Math.round((vw - width) / 2)),
      top: Math.max(8, Math.round((vh - maxHeight) / 3)),
      width,
      maxHeight,
    };
  }
  let rawLeft: number;
  let ay: number;
  if (anchorRect) {
    const rightSpace = vw - (anchorRect.right + 14) - 8;
    rawLeft = rightSpace >= width ? anchorRect.right + 14 : anchorRect.left - 14 - width;
    ay = anchor ? anchor[1] : anchorRect.top;
  } else {
    const [ax, anchorY] = anchor!;
    const rightSpace = vw - (ax + 16) - 8;
    rawLeft = rightSpace >= width ? ax + 16 : ax - 16 - width;
    ay = anchorY;
  }
  const left = Math.max(8, Math.min(vw - width - 8, Math.round(rawLeft)));
  const top = Math.max(8, Math.min(vh - maxHeight - 8, Math.round(ay - 46)));
  return { left, top, width, maxHeight };
}

function buildPickerGroups(
  projects: ReadonlyArray<OrbitProjectModel>,
  query: string,
): ReadonlyArray<PickerGroup> {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length > 0) {
    const matched = projects.filter(
      (p) =>
        p.name.toLowerCase().includes(trimmed) ||
        p.statusLine.toLowerCase().includes(trimmed) ||
        p.initials.toLowerCase().includes(trimmed),
    );
    if (matched.length === 0) return [];
    return [
      {
        key: "search",
        heading: pluralizeProject(matched.length),
        items: matched,
      },
    ];
  }

  const needsYou: OrbitProjectModel[] = [];
  const working: OrbitProjectModel[] = [];
  const other: OrbitProjectModel[] = [];

  for (const project of projects) {
    if (project.openActions.length > 0) {
      needsYou.push(project);
    } else if (project.workingCount > 0) {
      working.push(project);
    } else {
      other.push(project);
    }
  }

  needsYou.sort(
    (a, b) =>
      a.minUrgency - b.minUrgency ||
      b.openActions.length - a.openActions.length ||
      a.name.localeCompare(b.name),
  );
  working.sort(
    (a, b) => b.workingCount - a.workingCount || a.name.localeCompare(b.name),
  );

  const groups: PickerGroup[] = [];
  if (needsYou.length > 0) {
    groups.push({ key: "needs", heading: "Needs you", items: needsYou });
  }
  if (working.length > 0) {
    groups.push({ key: "working", heading: "Working", items: working });
  }
  if (other.length > 0) {
    const hasAbove = groups.length > 0;
    groups.push({
      key: "other",
      heading: hasAbove ? `Other · ${other.length}` : pluralizeProject(other.length),
      items: other,
    });
  }
  return groups;
}

export function OrbitClusterPicker({
  open,
  anchor,
  anchorRect,
  title,
  projectIds,
  world,
  clusterId,
  clusterName,
  onClose,
  onSelectProject,
  onOpenCluster,
}: OrbitClusterPickerProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frameId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [open, title, clusterId]);

  useEffect(() => {
    if (!open) return;
    const handleGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown, true);
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const projects: OrbitProjectModel[] = [];
  const seen = new Set<OrbitProjectNodeId>();
  for (const id of projectIds) {
    if (seen.has(id)) continue;
    const model = world.projectsById.get(id);
    if (model) {
      seen.add(id);
      projects.push(model);
    }
  }

  const groups = buildPickerGroups(projects, query);
  const flatItems: OrbitProjectModel[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      flatItems.push(item);
    }
  }

  const clampedActive =
    flatItems.length > 0 ? Math.max(0, Math.min(activeIndex, flatItems.length - 1)) : -1;

  const pos = computePickerPosition(anchor, anchorRect);
  const placeholder = title ? `Find a project in ${title}` : "Find a project";

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      if (flatItems.length === 0) return;
      const next = clampedActive < 0 ? 0 : Math.min(flatItems.length - 1, clampedActive + 1);
      setActiveIndex(next);
      const nextRow = rowRefs.current[next];
      nextRow?.scrollIntoView({ block: "nearest" });
      if (document.activeElement !== inputRef.current) {
        nextRow?.focus();
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (flatItems.length === 0) return;
      const next = clampedActive <= 0 ? 0 : clampedActive - 1;
      setActiveIndex(next);
      const nextRow = rowRefs.current[next];
      nextRow?.scrollIntoView({ block: "nearest" });
      if (document.activeElement !== inputRef.current) {
        nextRow?.focus();
      }
      return;
    }
    if (event.key === "Enter") {
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest("button")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const target = flatItems[clampedActive >= 0 ? clampedActive : 0];
      if (target) {
        onSelectProject(target.id);
        onClose();
      }
    }
  };

  let runningIndex = 0;

  return createPortal(
    <>
      <div
        className="ob-pick-scrim"
        aria-hidden="true"
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      />
      <div
        className="ob-pick"
        role="dialog"
        aria-label={title ? `Projects in ${title}` : "Projects"}
        data-orbit-picker=""
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          width: `${pos.width}px`,
          maxHeight: `${pos.maxHeight}px`,
        }}
        onKeyDown={handleKeyDown}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <label className="ob-pick-search">
          <SearchIcon aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            autoComplete="off"
            spellCheck={false}
          />
          <small>{projects.length}</small>
        </label>

        <span className="ob-pick-sep" aria-hidden="true" />

        <div className="ob-pick-list" role="listbox" aria-label={title || "Projects"}>
          {flatItems.length === 0 ? (
            <p className="ob-pick-empty">
              {query.trim().length > 0
                ? title
                  ? `No project in "${title}" matches "${query.trim()}".`
                  : `No project matches "${query.trim()}".`
                : "No projects here."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.key}>
                <h6 className="ob-pick-group">{group.heading}</h6>
                {group.items.map((project) => {
                  const rowIndex = runningIndex;
                  runningIndex += 1;
                  const isActive = rowIndex === clampedActive;
                  const ageText = shortAge(project.latestActivityAt);

                  return (
                    <button
                      key={project.id}
                      ref={(el) => {
                        rowRefs.current[rowIndex] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={cn("ob-pick-row", isActive && "is-active")}
                      data-orbit-picker-project={project.id}
                      onMouseEnter={() => setActiveIndex(rowIndex)}
                      onFocus={() => setActiveIndex(rowIndex)}
                      onClick={() => {
                        onSelectProject(project.id);
                        onClose();
                      }}
                    >
                      {project.isLoose ? (
                        <span
                          aria-hidden="true"
                          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-dashed border-foreground/45 text-muted-foreground"
                        >
                          <MessageSquareIcon className="size-2.5" />
                        </span>
                      ) : (
                        <ProjectMonogram
                          name={project.name}
                          color={project.vividColor}
                          size="sm"
                        />
                      )}
                      <span className="ob-pick-row-name">{project.name}</span>
                      <span className="ob-pick-row-meta">
                        {project.openActions.length > 0 ? (
                          <span className="ob-pick-row-badge">
                            {project.openActions.length}
                          </span>
                        ) : project.workingCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-foreground">
                            <Loader2Icon className="size-3.5" aria-hidden="true" />
                            <span>{project.workingCount}</span>
                          </span>
                        ) : (
                          <span>{ageText || project.statusLine}</span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {clusterId && onOpenCluster ? (
          <>
            <span className="ob-pick-sep" aria-hidden="true" />
            <div className="ob-pick-footer">
              <button
                type="button"
                className="ob-pick-row"
                data-orbit-picker-open-cluster={clusterId}
                onClick={() => {
                  onOpenCluster(clusterId);
                  onClose();
                }}
              >
                <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="ob-pick-row-name">
                  Open {clusterName || title || "cluster"}
                </span>
              </button>
            </div>
          </>
        ) : null}
      </div>
    </>,
    document.body,
  );
}
