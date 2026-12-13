import {
  SidebarOutline,
  useSectionRows,
  type RowRenderer,
  type RowCommands,
} from "./SidebarOutline";
import type { ActionCollection } from "../actions/actionOrigin";
import { useDetailSnooze, useOpenAction, useOpenActionQueue } from "../actions/useActionOrigin";
import { useSidebarDisclosure } from "./sidebarDisclosure";
import { useQueueAnchor } from "./useQueueAnchor";
import { managedThreadKey } from "@echo/client-runtime/sync";
import { ECHO_RPC_METHODS, type Action, type Goal, type SpaceId } from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ClockIcon } from "lucide-react";
import { useRef, useState, type MouseEvent } from "react";
import { useEcho } from "../EchoProvider";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import { shortAge } from "../components/EchoBrand";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import {
  Button,
  CollapsibleSectionHeader,
  SharedTooltipTrigger,
  cn,
  contextMenuSourceOf,
  ensureLocalApi,
  toastManager,
  useGT,
  useSidebarMobile,
  useT3Projects,
} from "../t3";
import { ActionFields, GoalFields, SpaceFields } from "./SidebarFields";
import type { Field, SidebarLayout } from "./layout";
import { findGoalForAction, extractActionIdFromPath, type SidebarThreadShell } from "./scope";
import { summarizeSidebar, type Progress, type SpaceSummary } from "./summary";

const ACTION_CARD =
  "rounded-lg border border-sidebar-border bg-sidebar-control-surface transition-colors hover:bg-sidebar-row-hover has-aria-[current=page]:border-transparent has-aria-[current=page]:bg-sidebar-row-selected group-data-[echo-dragging]/outline:border-transparent";
const DRAG_SURFACE =
  "group-data-[echo-dragging]/outline:bg-sidebar! group-data-[echo-dragging]/outline:bg-linear-to-b group-data-[echo-dragging]/outline:from-sidebar-row-active group-data-[echo-dragging]/outline:to-sidebar-row-active group-data-[echo-dragging]/outline:shadow-lg";
const ROW =
  "block w-full min-w-0 cursor-pointer overflow-hidden rounded-md px-2.5 py-1.5 text-left text-sidebar-foreground select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none";
const ACTIVE_ROW =
  "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2";
const IDLE_ROW = "bg-transparent hover:bg-sidebar-row-hover";
const ACCESSORY =
  "absolute end-1 top-0.5 text-sidebar-muted-foreground opacity-0 group-any-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 any-pointer-coarse:opacity-100 sm:top-1 group-data-[echo-grouped]/outline:top-1 sm:group-data-[echo-grouped]/outline:top-1.5 group-data-[echo-grouped]/outline:end-2.5 group-data-[echo-dragging]/outline:invisible group-data-[echo-carried]/outline:invisible";

function Section({
  name,
  spaceId,
  ids,
  selected,
  label,
  children,
  searching,
}: {
  readonly name: "actions" | "spaces" | "goals" | "paused";
  readonly spaceId: SpaceId | null;
  readonly ids: readonly string[];
  readonly selected?: string | null | undefined;
  readonly label: string;
  readonly children: RowRenderer;
  readonly searching: boolean;
}) {
  const { activeMasterEnvironmentId } = useEcho();
  const [open, setOpen] = useSidebarDisclosure(spaceId, name);
  const expanded = open || searching;
  const count = ids.length;
  const model = useSectionRows({ name, spaceId, ids, selected, searching });
  const section = useQueueAnchor(
    JSON.stringify([activeMasterEnvironmentId, spaceId, searching]),
    name === "actions" ? model.rows.map((row) => row.key) : undefined,
    expanded,
    name === "actions" ? selected : undefined,
    model.saved,
  );
  if (!count) return null;

  return (
    <section
      ref={section}
      aria-label={label}
      data-sidebar-section={name}
      data-echo-search-hit={searching ? "" : undefined}
      className="mb-2 min-w-0"
    >
      <div
        className={cn("px-0.5", name === "actions" && "sticky top-0 z-10 bg-sidebar surface-grain")}
      >
        <CollapsibleSectionHeader
          data-sidebar-row={`section:${name}`}
          expanded={expanded}
          onClick={() => setOpen(!open)}
          disabled={searching}
          accessory={<span className="font-normal tabular-nums">{count}</span>}
        >
          {label}
        </CollapsibleSectionHeader>
      </div>
      {expanded && (
        <SidebarOutline key={model.scope} model={model}>
          {children}
        </SidebarOutline>
      )}
    </section>
  );
}

function useSidebarNavigation() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return {
    navigate,
    close: () => {
      if (isMobile) setOpenMobile(false);
    },
  };
}

function SpaceRow({
  summary,
  order,
  menu,
  parent,
}: {
  readonly summary: SpaceSummary;
  readonly order: readonly Field[];
  readonly menu: () => RowCommands;
  readonly parent: string | null;
}) {
  const gt = useGT();
  const { mutate } = useEcho();
  const { navigate, close } = useSidebarNavigation();
  const { space } = summary;
  const { id, pinned } = space;
  const busy = useRef(false);
  const open = () => {
    close();
    void navigate({ to: "/echo/spaces/$spaceId", params: { spaceId: id } });
  };
  const showMenu = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    try {
      const commands = menu();
      const command = await ensureLocalApi().contextMenu.show(
        [
          { id: "open", label: gt`Open Space` },
          { id: "settings", label: gt`Space settings`, icon: "settings" },
          {
            id: "pin",
            label: pinned ? gt`Unpin Space` : gt`Pin Space`,
            icon: pinned ? "pin-off" : "pin",
          },
          ...commands.items,
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      );
      if (command === "open") open();
      if (command === "settings") {
        close();
        void navigate({ to: "/settings/spaces", search: { spaceId: id } });
      }
      if (command === "pin") {
        await mutate(ECHO_RPC_METHODS.spacesUpdate, { spaceId: id, pinned: !pinned });
      }
      const swapWith =
        command === "up" || command === "down" ? commands.swap?.[command] : undefined;
      if (swapWith) await mutate(ECHO_RPC_METHODS.spacesUpdate, { spaceId: id, swapWith });
      else if (command) commands.run(command);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not update Space`,
        description: String(error),
      });
    } finally {
      busy.current = false;
    }
  };
  return (
    <button
      type="button"
      className={cn(
        ROW,
        IDLE_ROW,
        DRAG_SURFACE,
        parent ? "ps-3" : "px-(--sidebar-row-content-inset)",
      )}
      data-space-id={id}
      aria-keyshortcuts="Shift+F10 Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
      data-sidebar-row={`space:${id}`}
      data-sidebar-parent={parent ?? "section:spaces"}
      onContextMenu={showMenu}
      onClick={open}
      title={space.name}
    >
      <SpaceFields summary={summary} order={order} grouped={parent !== null} />
    </button>
  );
}

function GoalRow({
  goal,
  parent,
  grouped,
  qualifier,
  progress,
  selected,
  order,
}: {
  readonly goal: Goal;
  readonly parent: string;
  readonly grouped: boolean;
  readonly qualifier: string | null;
  readonly progress: Progress;
  readonly selected: boolean;
  readonly order: readonly Field[];
}) {
  const { navigate, close } = useSidebarNavigation();
  return (
    <button
      className={cn(ROW, selected ? ACTIVE_ROW : IDLE_ROW, DRAG_SURFACE, grouped && "ps-3")}
      type="button"
      data-sidebar-parent={parent}
      aria-keyshortcuts="Shift+F10 Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
      data-sidebar-row={`goal:${goal.id}`}
      aria-current={selected ? "page" : undefined}
      title={goal.title}
      onClick={() => {
        close();
        void navigate({
          to: "/echo/spaces/$spaceId/goals/$goalId",
          params: { spaceId: goal.spaceId, goalId: goal.id },
        });
      }}
    >
      <GoalFields
        order={order}
        goal={goal}
        progress={progress}
        grouped={grouped}
        qualifier={qualifier}
      />
    </button>
  );
}

function ActionRow({
  action,
  parent,
  collection,
  selected,
  order,
  thread,
  spaceId,
  count,
}: {
  readonly action: Action;
  readonly parent: string | null;
  readonly collection: ActionCollection;
  readonly spaceId: SpaceId | null;
  readonly count: number;
  readonly selected: boolean;
  readonly order: readonly Field[];
  readonly thread?: string | undefined;
}) {
  const gt = useGT();
  const { close } = useSidebarNavigation();
  const openAction = useOpenAction();
  const snoozeDetail = useDetailSnooze();
  const { state, mutate } = useEcho();
  const space = action.spaceId ? state.spaces.get(action.spaceId) : null;
  const goal = findGoalForAction(state, action);
  const context = [space?.name ?? gt`Root`, goal?.title, thread, action.summary]
    .filter(Boolean)
    .join(" · ");
  const [pending, setPending] = useState(false);
  const [menuReady, setMenuReady] = useState(count <= 50);
  const [menuOpen, setMenuOpen] = useState(false);
  const busy = useRef(false);
  const toggle = async (snoozedUntil: string) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await mutate(ECHO_RPC_METHODS.actionsSnooze, { actionId: action.id, snoozedUntil });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not update action`,
        description: String(error),
      });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <div
      className={cn(
        "group/row relative min-w-0",
        parent ? ["rounded-md", selected ? ACTIVE_ROW : IDLE_ROW] : ACTION_CARD,
        DRAG_SURFACE,
        count > 50 && "[contain:layout_style]",
      )}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setMenuReady(true);
      }}
      onFocusCapture={(event) => {
        if (event.target.hasAttribute("data-sidebar-row")) setMenuReady(true);
      }}
      aria-busy={pending}
    >
      <SharedTooltipTrigger
        side="right"
        className="max-w-sm wrap-anywhere"
        label={
          <>
            <strong className="block">{action.ask}</strong>
            {context}
          </>
        }
        render={
          <button
            type="button"
            className={cn(ROW, "scroll-mt-9", parent ? "ps-3" : "rounded-lg")}
            aria-keyshortcuts="Shift+F10 Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
            data-sidebar-row={`action:${action.id}`}
            data-sidebar-parent={parent ?? "section:actions"}
            aria-current={selected ? "page" : undefined}
            onClick={() => {
              close();
              openAction(action.id, { spaceId, collection });
            }}
          />
        }
      >
        <ActionFields
          order={order}
          action={action}
          thread={thread}
          space={space}
          scoped={spaceId !== null}
          goal={goal}
          age={shortAge(action.createdAt)}
          grouped={parent !== null}
        />
      </SharedTooltipTrigger>
      {menuReady || menuOpen ? (
        <SnoozeMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          disabled={pending}
          side="bottom"
          showShortcut={false}
          triggerLabel=""
          dueAt={goal?.dueAt}
          environmentId={action.environmentId}
          onSelectPreset={(preset) =>
            selected ? void snoozeDetail(action, preset) : void toggle(preset.snoozedUntil)
          }
          triggerRender={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              className={ACCESSORY}
              data-sidebar-action-for={`action:${action.id}`}
              aria-label={gt`Snooze action`}
            />
          }
        />
      ) : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          className={ACCESSORY}
          data-sidebar-action-for={`action:${action.id}`}
          aria-label={gt`Snooze action`}
          aria-haspopup="menu"
          onClick={() => {
            setMenuReady(true);
            setMenuOpen(true);
          }}
        >
          <ClockIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function SidebarSections({
  spaceId,
  threads,
  query,
  layout,
}: {
  readonly spaceId: SpaceId | null;
  readonly threads: readonly SidebarThreadShell[];
  readonly query: string;
  readonly layout: SidebarLayout;
}) {
  const gt = useGT();
  const { state, isInitialLoading } = useEcho();
  const projects = useT3Projects();
  const { pathname } = useShownWorkspacePathname();
  const queue = useOpenActionQueue(spaceId);
  if (isInitialLoading) return null;

  const { summaries, progress, threadTitles, goalsBySpace, threadProjects } = summarizeSidebar(
    state,
    threads,
    projects,
  );
  const needle = query.trim().toLocaleLowerCase();
  const matches = (...text: Array<string | undefined>) =>
    !needle || text.some((t) => t?.toLocaleLowerCase().includes(needle));
  const namesBySpace = new Map(summaries.map((summary) => [summary.space.id, summary.projects]));
  const spaces = summaries.filter(({ space, projects: names }) =>
    matches(space.name, space.description, ...names),
  );
  const allGoals = spaceId
    ? (goalsBySpace.get(spaceId) ?? [])
    : needle
      ? summaries.flatMap(({ space }) => goalsBySpace.get(space.id) ?? [])
      : [];
  const goals = allGoals.filter((goal) =>
    needle
      ? matches(
          goal.title,
          state.spaces.get(goal.spaceId)?.name,
          ...(namesBySpace.get(goal.spaceId) ?? []),
        )
      : goal.status === "active",
  );
  const paused = needle ? [] : allGoals.filter((goal) => goal.status === "paused");
  const threadKey = (action: Action) =>
    action.threadId && action.environmentId
      ? managedThreadKey(action.environmentId, action.threadId)
      : "";
  const pending = queue.actions.filter(
    (action) =>
      !needle ||
      matches(
        action.ask,
        action.summary,
        findGoalForAction(state, action)?.title,
        threadTitles.get(threadKey(action)),
        threadProjects.get(threadKey(action)),
        action.spaceId ? state.spaces.get(action.spaceId)?.name : gt`Root`,
      ),
  );
  const selected = extractActionIdFromPath(pathname);
  const bySpace = new Map<string, SpaceSummary>(
    spaces.map((summary) => [summary.space.id, summary]),
  );
  const byAction = new Map<string, Action>(pending.map((action) => [action.id, action]));
  const byGoal = new Map<string, Goal>(allGoals.map((goal) => [goal.id, goal]));
  const selectedGoal = allGoals.find((goal) => pathname.endsWith(`/goals/${goal.id}`))?.id;
  const renderGoal: RowRenderer = (row) => {
    const goal = byGoal.get(row.key)!;
    return (
      <GoalRow
        key={goal.id}
        goal={goal}
        grouped={row.parent !== null}
        parent={
          row.parent ?? (!needle && goal.status === "paused" ? "section:paused" : "section:goals")
        }
        order={layout.goalRow}
        qualifier={
          needle
            ? [
                !spaceId && state.spaces.get(goal.spaceId)?.name,
                goal.status === "paused"
                  ? gt`Paused`
                  : goal.status === "achieved"
                    ? gt`Achieved`
                    : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : null
        }
        progress={progress.get(goal.id) ?? { met: 0, total: 0, pending: 0 }}
        selected={selectedGoal === goal.id}
      />
    );
  };
  const sections =
    !spaceId && needle && layout.sections.includes("spaces")
      ? layout.sections.flatMap((id) => (id === "spaces" ? [id, "goals"] : [id]))
      : layout.sections;

  return (
    <div className="shrink-0">
      {sections.map((id) => {
        if (id === "spaces")
          return (
            <Section
              key={id}
              name={id}
              spaceId={spaceId}
              label={gt`Spaces`}
              ids={spaces.map((summary) => summary.space.id)}
              searching={!!needle}
            >
              {(row, menu) => (
                <SpaceRow
                  summary={bySpace.get(row.key)!}
                  order={layout.spaceRow}
                  menu={menu}
                  parent={row.parent}
                />
              )}
            </Section>
          );
        if (id === "goals")
          return (
            <div key={id}>
              <Section
                name="goals"
                spaceId={spaceId}
                label={gt`Goals`}
                ids={goals.map((goal) => goal.id)}
                selected={selectedGoal}
                searching={!!needle}
              >
                {renderGoal}
              </Section>
              <Section
                name="paused"
                spaceId={spaceId}
                label={gt`Paused goals`}
                ids={paused.map((goal) => goal.id)}
                selected={selectedGoal}
                searching={!!needle}
              >
                {renderGoal}
              </Section>
            </div>
          );
        if (id === "actions")
          return (
            <Section
              key={id}
              name="actions"
              spaceId={spaceId}
              label={gt`Pending actions`}
              selected={selected}
              ids={pending.map((action) => action.id)}
              searching={!!needle}
            >
              {(row) => {
                const action = byAction.get(row.key)!;
                return (
                  <ActionRow
                    parent={row.parent}
                    action={action}
                    collection={queue.collection}
                    order={layout.actionRow}
                    count={pending.length}
                    spaceId={spaceId}
                    thread={threadTitles.get(threadKey(action))}
                    selected={selected === action.id}
                  />
                );
              }}
            </Section>
          );
        return null;
      })}
    </div>
  );
}
