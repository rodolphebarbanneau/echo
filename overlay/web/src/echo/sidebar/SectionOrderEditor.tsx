import { DndContext, DragOverlay, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { EyeIcon, EyeOffIcon, GripVerticalIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, cn, SidebarPointerSensor, useGT } from "../t3";
import { moveSection, SECTIONS, type Field, type SectionKind } from "./layout";

interface Target {
  readonly field: Field;
  readonly index: number | null;
}

function SectionChip({
  field,
  label,
  hidden,
  move,
}: {
  readonly field: Field;
  readonly label: string;
  readonly hidden: boolean;
  readonly move: (key: string) => void;
}) {
  const gt = useGT();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: field });
  const toggle = hidden ? gt`Show ${{ label }}` : gt`Hide ${{ label }}`;
  return (
    <div
      data-section-choice={field}
      className={cn(
        "flex items-center rounded-md border bg-background px-1 text-sm",
        isDragging && "opacity-40",
      )}
    >
      <button
        ref={setNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        aria-label={gt`Move ${{ label }}`}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
        data-section-handle={field}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          move(event.key);
        }}
        className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 rounded-md py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
      >
        <GripVerticalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{label}</span>
      </button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={toggle}
        title={toggle}
        onClick={() => move(hidden ? "ArrowLeft" : "ArrowRight")}
      >
        {hidden ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
      </Button>
    </div>
  );
}

export function SectionOrderEditor({
  scope,
  sections,
  onSensorChange,
  working,
  onChange,
}: {
  readonly scope: SectionKind;
  readonly sections: readonly Field[];
  readonly onSensorChange: (instance: SidebarPointerSensor | null) => void;
  readonly working: boolean;
  readonly onChange: (sections: readonly Field[]) => void;
}) {
  const gt = useGT();
  const labels: Record<Field, string> = {
    orchestrator: gt`Orchestrator`,
    spaces: gt`Spaces`,
    actions: gt`Actions`,
    goals: gt`Goals`,
    pinned: gt`Pinned`,
    active: gt`Active`,
    working: gt`Working`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
  };
  const enabled = (field: Field) => working || field !== "working";
  const visible = sections.filter(enabled);
  const hidden = SECTIONS[scope].filter((field) => enabled(field) && !visible.includes(field));
  const sensor = useRef<SidebarPointerSensor | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const focus = useRef<Field | null>(null);
  const active = useRef<Field | null>(null);
  const release = useRef<Target | null>(null);
  const [drag, setDrag] = useState<Field | null>(null);
  const [mark, setMark] = useState<Target | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useLayoutEffect(() => {
    if (!focus.current) return;
    root.current
      ?.querySelector<HTMLButtonElement>('[data-section-handle="' + focus.current + '"]')
      ?.focus();
    focus.current = null;
  });
  useLayoutEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !sensor.current || !active.current) return;
      event.stopPropagation();
      event.preventDefault();
      sensor.current.cancel();
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      sensor.current?.cancel();
    };
  }, [sensor]);

  const commit = ({ field, index }: Target, keyboard = false) => {
    const next = moveSection(scope, visible, field, index);
    if (next.join() === visible.join()) return;
    // The global Working switch masks this slot. Preserve its saved position
    // while other sections are edited with Working unavailable.
    const retainWorking = !working && sections.includes("working");
    const afterSnoozed =
      sections.includes("snoozed") && sections.indexOf("snoozed") < sections.indexOf("working");
    onChange(
      retainWorking ? moveSection(scope, next, "working", afterSnoozed ? next.length : 0) : next,
    );
    if (keyboard) focus.current = field;
    const label = labels[field];
    setAnnouncement(
      index === null
        ? gt`Hidden ${{ label }}.`
        : gt`${{ label }} moved to position ${{ position: next.indexOf(field) + 1 }}.`,
    );
  };

  const locate = ({ x, y }: { x: number; y: number }): Target | null => {
    const field = active.current;
    if (!field || !root.current) return null;
    for (const lane of root.current.querySelectorAll<HTMLElement>("[data-section-lane]")) {
      const rect = lane.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
      if (lane.dataset.sectionLane === "hidden")
        return visible.includes(field) ? { field, index: null } : null;
      const before = [...lane.querySelectorAll<HTMLElement>("[data-section-choice]")].filter(
        (item) => {
          const box = item.getBoundingClientRect();
          return item.dataset.sectionChoice !== field && y > box.top + box.height / 2;
        },
      );
      const next = moveSection(scope, visible, field, before.length);
      return next.join() === visible.join() ? null : { field, index: next.indexOf(field) };
    }
    return null;
  };
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: 4,
      onAttach: (instance) => {
        sensor.current = instance;
        onSensorChange(instance);
      },
      onFinish: () => {
        sensor.current = null;
        onSensorChange(null);
      },
      onMove: (point) => {
        const target = locate(point);
        setMark((old) => (old?.index === target?.index ? old : target));
        return false;
      },
      onDrop: (point) => {
        release.current = locate(point);
        return false;
      },
    }),
  );
  const finish = () => {
    active.current = null;
    release.current = null;
    setDrag(null);
    setMark(null);
  };
  const insertBefore =
    mark && mark.index !== null ? visible.filter((id) => id !== mark.field)[mark.index] : null;
  return (
    <DndContext
      sensors={sensors}
      onDragStart={({ active: item }) => {
        active.current = [...visible, ...hidden].find((id) => id === item.id) ?? null;
        setDrag(active.current);
      }}
      onDragCancel={finish}
      onDragEnd={() => {
        if (release.current) commit(release.current);
        finish();
      }}
      accessibility={{
        screenReaderInstructions: {
          draggable: gt`Use Up and Down to reorder, Left to show and Right to hide.`,
        },
      }}
    >
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          {gt`Drag to reorder or hide sections. Threads follow the other sections, with Pinned first and Settled last.`}
        </p>
        <div ref={root} className="grid gap-3 sm:grid-cols-2">
          {(["visible", "hidden"] as const).map((lane) => {
            const shown = lane === "visible";
            const fields = shown ? visible : hidden;
            const label = shown ? gt`Visible` : gt`Hidden`;
            return (
              <section
                key={lane}
                aria-label={label}
                data-section-lane={lane}
                className={cn(
                  "flex min-h-20 min-w-0 flex-col gap-2 rounded-lg p-2",
                  shown ? "bg-muted/50" : "border border-dashed",
                  mark && (mark.index !== null) === shown && "ring-1 ring-ring/50",
                )}
              >
                <h3 className="px-1 text-xs text-muted-foreground">{label}</h3>
                <div className="relative flex flex-col gap-1.5">
                  {fields.map((field, index) => (
                    <div className="relative" key={field}>
                      {shown && insertBefore === field && (
                        <span className="absolute inset-x-0 -top-1 h-0.5 rounded-full bg-primary" />
                      )}
                      <SectionChip
                        field={field}
                        label={labels[field]}
                        hidden={!shown}
                        move={(key) => {
                          if (key === "ArrowRight" && shown) commit({ field, index: null }, true);
                          else if (key === "ArrowLeft" && !shown)
                            commit({ field, index: visible.length }, true);
                          else if (shown && (key === "ArrowUp" || key === "ArrowDown")) {
                            commit({ field, index: index + (key === "ArrowUp" ? -1 : 1) }, true);
                          }
                        }}
                      />
                    </div>
                  ))}
                  {shown && insertBefore === undefined && (
                    <span className="absolute inset-x-0 -bottom-1 h-0.5 rounded-full bg-primary" />
                  )}
                  {!fields.length && (
                    <span className="px-1 text-xs text-muted-foreground">
                      {shown
                        ? gt`Drop a section here to show it.`
                        : gt`Drop a section here to hide it.`}
                    </span>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
      </div>
      {createPortal(
        <DragOverlay className="pointer-events-none" dropAnimation={null} zIndex={100}>
          {drag && (
            <span className="flex items-center gap-1.5 rounded-md border bg-background px-1 py-2 text-sm shadow-lg">
              <GripVerticalIcon aria-hidden className="size-3.5 text-muted-foreground" />
              {labels[drag]}
            </span>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
