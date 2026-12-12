import { SpaceIcon } from "../components/SpaceIcon";
import { ArrowRightIcon, Loader2Icon, MessageSquareIcon, SearchIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { shortAge } from "../components/EchoBrand";
import { Input, Popover, PopoverPopup, cn } from "../t3";
import type {
  OrbitSpaceModel,
  OrbitSpaceNodeId,
  OrbitRect,
  OrbitScreenPoint,
  OrbitWorldModel,
} from "./orbitTypes";

export interface OrbitClusterPickerProps {
  readonly open: boolean;
  readonly anchorEl?: HTMLElement | null | undefined;
  readonly anchor?: OrbitScreenPoint | null | undefined;
  readonly anchorRect?: OrbitRect | null | undefined;
  readonly title: string;
  readonly spaceIds: ReadonlyArray<OrbitSpaceNodeId>;
  readonly world: OrbitWorldModel;
  readonly clusterId?: string | null | undefined;
  readonly clusterName?: string | null | undefined;
  readonly onClose: () => void;
  readonly onSelectSpace: (spaceId: OrbitSpaceNodeId) => void;
  readonly onOpenCluster?: ((clusterId: string) => void) | undefined;
}

interface PickerGroup {
  readonly key: string;
  readonly heading: string;
  readonly items: ReadonlyArray<OrbitSpaceModel>;
}

function pluralizeSpace(count: number): string {
  return count === 1 ? "1 space" : `${count} spaces`;
}

function makeVirtualDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON() {
      return {
        x: left,
        y: top,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
      };
    },
  };
}

function createVirtualAnchor(
  anchor?: OrbitScreenPoint | null,
  anchorRect?: OrbitRect | null,
): { getBoundingClientRect: () => DOMRect } {
  if (anchorRect) {
    const width = Math.max(0, anchorRect.right - anchorRect.left);
    const height = Math.max(0, anchorRect.bottom - anchorRect.top);
    const rect = makeVirtualDomRect(anchorRect.left, anchorRect.top, width, height);
    return { getBoundingClientRect: () => rect };
  }
  if (anchor) {
    const rect = makeVirtualDomRect(anchor[0], anchor[1], 0, 0);
    return { getBoundingClientRect: () => rect };
  }
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const rect = makeVirtualDomRect(Math.round(vw / 2), Math.round(vh / 3), 0, 0);
  return { getBoundingClientRect: () => rect };
}

function buildPickerGroups(
  spaces: ReadonlyArray<OrbitSpaceModel>,
  query: string,
): ReadonlyArray<PickerGroup> {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length > 0) {
    const matched = spaces.filter(
      (p) =>
        p.name.toLowerCase().includes(trimmed) ||
        p.statusLine.toLowerCase().includes(trimmed) ||
        p.initials.toLowerCase().includes(trimmed),
    );
    if (matched.length === 0) return [];
    return [
      {
        key: "search",
        heading: pluralizeSpace(matched.length),
        items: matched,
      },
    ];
  }

  // The list follows the same manual order as the diagram, even as work starts or finishes.
  return spaces.length
    ? [{ key: "all", heading: pluralizeSpace(spaces.length), items: spaces }]
    : [];
}

export function OrbitClusterPicker(props: OrbitClusterPickerProps) {
  const { open, anchorEl, anchor, anchorRect, title, clusterId, onClose } = props;
  const resolvedAnchor = anchorEl ?? createVirtualAnchor(anchor, anchorRect);
  const resetKey = `${clusterId ?? ""}\0${title}`;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <PopoverPopup
        anchor={resolvedAnchor}
        side="right"
        align="start"
        sideOffset={12}
        padding="none"
        className="w-[min(304px,calc(100vw-16px))] overflow-hidden"
        aria-label={title ? `Spaces in ${title}` : "Spaces"}
        data-orbit-picker=""
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <OrbitClusterPickerBody key={resetKey} {...props} />
      </PopoverPopup>
    </Popover>
  );
}

function OrbitClusterPickerBody({
  title,
  spaceIds,
  world,
  clusterId,
  clusterName,
  onClose,
  onSelectSpace,
  onOpenCluster,
}: OrbitClusterPickerProps) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, []);

  const spaces: OrbitSpaceModel[] = [];
  const seen = new Set<OrbitSpaceNodeId>();
  for (const id of spaceIds) {
    if (seen.has(id)) continue;
    const model = world.spacesById.get(id);
    if (model) {
      seen.add(id);
      spaces.push(model);
    }
  }

  const groups = buildPickerGroups(spaces, query);
  const flatItems: OrbitSpaceModel[] = [];
  const rowIndexById = new Map<OrbitSpaceNodeId, number>();
  for (const group of groups) {
    for (const item of group.items) {
      rowIndexById.set(item.id, flatItems.length);
      flatItems.push(item);
    }
  }

  const clampedActive =
    flatItems.length > 0 ? Math.max(0, Math.min(activeIndex, flatItems.length - 1)) : -1;

  const placeholder = title ? `Find a space in ${title}` : "Find a space";

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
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
        onSelectSpace(target.id);
        onClose();
      }
    }
  };

  return (
    <div
      className="ob-pick-content flex max-h-[min(440px,calc(100vh-16px))] flex-col p-1.5"
      onKeyDown={handleKeyDown}
    >
      <div className="relative flex-none">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          size="compact"
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          placeholder={placeholder}
          role="combobox"
          aria-label={placeholder}
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={clampedActive >= 0 ? `${listId}-${clampedActive}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="[&_input]:pr-8 [&_input]:pl-7.5"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-2xs text-muted-foreground tabular-nums"
        >
          {spaces.length}
        </span>
      </div>

      <span className="ob-pick-sep" aria-hidden="true" />

      <div id={listId} className="ob-pick-list" role="listbox" aria-label={title || "Spaces"}>
        {flatItems.length === 0 ? (
          <p className="ob-pick-empty">
            {query.trim().length > 0
              ? title
                ? `No space in "${title}" matches "${query.trim()}".`
                : `No space matches "${query.trim()}".`
              : "No spaces here."}
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.key}>
              <h6 className="ob-pick-group">{group.heading}</h6>
              {group.items.map((space) => {
                const rowIndex = rowIndexById.get(space.id) ?? 0;
                const isActive = rowIndex === clampedActive;
                const ageText = shortAge(space.latestActivityAt);

                return (
                  <button
                    key={space.id}
                    ref={(el) => {
                      rowRefs.current[rowIndex] = el;
                    }}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    id={`${listId}-${rowIndex}`}
                    aria-selected={isActive}
                    className={cn("ob-pick-row", isActive && "is-active")}
                    data-orbit-picker-space={space.id}
                    onMouseEnter={() => setActiveIndex(rowIndex)}
                    onFocus={() => setActiveIndex(rowIndex)}
                    onClick={() => {
                      onSelectSpace(space.id);
                      onClose();
                    }}
                  >
                    {space.isLoose ? (
                      <span
                        aria-hidden="true"
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-dashed border-foreground/45 text-muted-foreground"
                      >
                        <MessageSquareIcon className="size-2.5" />
                      </span>
                    ) : (
                      space.record && <SpaceIcon space={space.record} size={18} />
                    )}
                    <span className="ob-pick-row-name">{space.name}</span>
                    <span className="ob-pick-row-meta">
                      {space.openActions.length > 0 ? (
                        <span className="ob-pick-row-badge">{space.openActions.length}</span>
                      ) : space.workingCount > 0 ? (
                        <span className="inline-flex items-center gap-1 text-foreground">
                          <Loader2Icon className="size-3.5" aria-hidden="true" />
                          <span>{space.workingCount}</span>
                        </span>
                      ) : (
                        <span>{ageText || space.statusLine}</span>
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
              <span className="ob-pick-row-name">Open {clusterName || title || "cluster"}</span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
