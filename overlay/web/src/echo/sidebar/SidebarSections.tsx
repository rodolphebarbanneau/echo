import {
  SidebarOutline,
  useSectionRows,
  type RowCommands,
  type RowRenderer,
} from "./SidebarOutline";
import { canSnoozeAction, type SnoozePreset } from "../actions/ActionView.logic";
import { useDetailSnooze, useOpenAction, useOpenActionQueue } from "../actions/useActionOrigin";
import {
  actionHeightBucket,
  actionRowLayoutSignature,
  createRowHeightSnapshot,
  estimateActionCardHeightPx,
  estimateGroupHeadingHeightPx,
  lookupRowHeight,
  mergeMeasuredRowHeights,
  type ActionHeightBucket,
  type RowHeightSnapshot,
} from "./actionQueueWindow";
import type { SortableOutlineHeightModel } from "./SortableOutline";
import { useSidebarDisclosure } from "./sidebarDisclosure";
import type { OutlineSection } from "./useSidebarOutline";
import { useQueueAnchor } from "./useQueueAnchor";
import { managedThreadKey } from "@echo/client/sync";
import {
  ECHO_RPC_METHODS,
  matchesActionSearch,
  type Action,
  type Goal,
  type Space,
  type SpaceId,
} from "@echo/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ClockIcon } from "lucide-react";
import { memo, useInsertionEffect, useRef, useState, type MouseEvent } from "react";
import { useEcho } from "../EchoProvider";
import { SnoozeMenu } from "../actions/SnoozeMenu";
import {
  AutomationSidebarCardControl,
  useCanOperateAutomation,
} from "../orchestrator/AutomationControls";
import { useShownWorkspacePathname } from "../routes/EchoRouteView";
import { orchestratorDestination, resolveEchoRouteTarget } from "../routes/echoRoutes";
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
import {
  ACTION_CARD,
  ACTIVE_ROW,
  IDLE_ROW,
  ROW,
  ActionFields,
  actionQueueTitle,
  GoalFields,
  OrchestratorFields,
  SidebarAge,
  SpaceFields,
} from "./SidebarFields";
import type { SidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import type { SidebarLayout } from "./layout";
import {
  findGoalForAction,
  extractActionIdFromPath,
  resolveOrchestratorThreadId,
  type SidebarThreadShell,
} from "./scope";
import { OrchestratorMetadata } from "./SpaceOrchestratorStatus";
import { summarizeSidebar, type Progress, type SpaceSummary } from "./summary";

const DRAG_SURFACE =
  "group-data-[echo-dragging]/outline:bg-sidebar! group-data-[echo-dragging]/outline:bg-linear-to-b group-data-[echo-dragging]/outline:from-sidebar-row-active group-data-[echo-dragging]/outline:to-sidebar-row-active group-data-[echo-dragging]/outline:shadow-lg";
const ACCESSORY =
  "absolute end-1 top-0.5 text-sidebar-muted-foreground opacity-0 group-any-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 any-pointer-coarse:opacity-100 sm:top-1 group-data-[echo-grouped]/outline:top-1 sm:group-data-[echo-grouped]/outline:top-1.5 group-data-[echo-grouped]/outline:end-2.5 group-data-[echo-dragging]/outline:invisible group-data-[echo-carried]/outline:invisible";

const OFFSCREEN_ACTION_CARD_IDLE = `${ROW} scroll-mt-9 truncate text-sm leading-5 font-medium rounded-lg border border-sidebar-border bg-sidebar-control-surface`;
const OFFSCREEN_ACTION_CARD_SELECTED = `${ROW} scroll-mt-9 truncate text-sm leading-5 font-medium rounded-lg border border-transparent bg-sidebar-row-selected`;
const OFFSCREEN_ACTION_GROUPED_IDLE = `${ROW} scroll-mt-9 truncate text-sm leading-5 font-medium rounded-md ps-3 ${IDLE_ROW}`;
const OFFSCREEN_ACTION_GROUPED_SELECTED = `${ROW} scroll-mt-9 truncate text-sm leading-5 font-medium rounded-md ps-3 ${ACTIVE_ROW}`;

function useStableFn<Args extends ReadonlyArray<unknown>, Result>(
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(fn);
  useInsertionEffect(() => {
    latest.current = fn;
  });
  const [stable] = useState(
    () =>
      (...args: Args) =>
        latest.current(...args),
  );
  return stable;
}

interface ActionHeightConfig {
  readonly layout: SidebarRowLayout;
  readonly hasDue: (key: string) => boolean;
}

function Section({
  name,
  spaceId,
  ids,
  selected,
  label,
  children,
  searching,
  actionHeightConfig,
}: {
  readonly name: OutlineSection;
  readonly spaceId: SpaceId | null;
  readonly ids: readonly string[];
  readonly selected?: string | null | undefined;
  readonly label: string;
  readonly children: RowRenderer;
  readonly searching: boolean;
  readonly actionHeightConfig?: ActionHeightConfig | undefined;
}) {
  const { activeHostEnvironmentId } = useEcho();
  const [open, setOpen] = useSidebarDisclosure(spaceId, name);
  const expanded = open || searching;
  const count = ids.length;
  const model = useSectionRows({ name, spaceId, ids, selected, searching });
  const rowOrder = name === "actions" ? model.rows.map((row) => row.key) : undefined;
  const syncScrollRef = useRef<(() => void) | null>(null);
  const registerScrollSync = useStableFn((fn: (() => void) | null) => {
    syncScrollRef.current = fn;
  });
  const [anchorHint, setAnchorHint] = useState<{
    readonly scope: string;
    readonly index: number;
  } | null>(null);
  const queueAnchor = useQueueAnchor(
    JSON.stringify([activeHostEnvironmentId, spaceId, searching]),
    rowOrder,
    expanded,
    name === "actions" ? selected : undefined,
    model.saved,
    () => syncScrollRef.current?.(),
  );

  const layoutSignature = actionHeightConfig
    ? actionRowLayoutSignature(actionHeightConfig.layout)
    : "";
  const [heightSnapshot, setHeightSnapshot] = useState<RowHeightSnapshot>(() =>
    createRowHeightSnapshot(layoutSignature),
  );
  const handleMeasureHeights = useStableFn(
    (
      context: { readonly signature: string; readonly width: number; readonly fontSize: number },
      measurements: ReadonlyArray<{
        readonly key: string;
        readonly bucket: ActionHeightBucket;
        readonly height: number;
        readonly fallback: number;
      }>,
    ) => {
      setHeightSnapshot((current) => mergeMeasuredRowHeights(current, context, measurements));
    },
  );

  let heightModel: SortableOutlineHeightModel | undefined;
  if (name === "actions" && actionHeightConfig) {
    const { layout: actionLayout, hasDue } = actionHeightConfig;
    const fontSize = heightSnapshot.fontSize;
    const fallbacks: Record<ActionHeightBucket, number> = {
      group: estimateGroupHeadingHeightPx(fontSize),
      "card:plain": estimateActionCardHeightPx(actionLayout, {
        grouped: false,
        hasDue: false,
        rootFontSize: fontSize,
      }),
      "card:due": estimateActionCardHeightPx(actionLayout, {
        grouped: false,
        hasDue: true,
        rootFontSize: fontSize,
      }),
      "grouped:plain": estimateActionCardHeightPx(actionLayout, {
        grouped: true,
        hasDue: false,
        rootFontSize: fontSize,
      }),
      "grouped:due": estimateActionCardHeightPx(actionLayout, {
        grouped: true,
        hasDue: true,
        rootFontSize: fontSize,
      }),
    };
    const getBucket = (row: (typeof model.rows)[number]): ActionHeightBucket =>
      actionHeightBucket(
        row.group !== null,
        row.parent !== null,
        row.group === null && hasDue(row.key),
      );
    const getFallbackHeight = (row: (typeof model.rows)[number]) => fallbacks[getBucket(row)];
    heightModel = {
      signature: layoutSignature,
      getBucket,
      getFallbackHeight,
      estimateHeight: (row) => {
        const bucket = getBucket(row);
        return lookupRowHeight(heightSnapshot, layoutSignature, row.key, bucket, fallbacks[bucket]);
      },
      onMeasure: handleMeasureHeights,
    };
  }

  if (!count) return null;

  const effectiveAnchorHint =
    !searching && anchorHint !== null && anchorHint.scope === model.scope ? anchorHint.index : null;

  return (
    <section
      ref={queueAnchor.ref}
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
          onClick={() => {
            if (name === "actions" && open && rowOrder) {
              const index = queueAnchor.peekAnchorIndex(rowOrder);
              setAnchorHint(index === null ? null : { scope: model.scope, index });
            }
            setOpen(!open);
          }}
          disabled={searching}
          accessory={<span className="font-normal tabular-nums">{count}</span>}
        >
          {label}
        </CollapsibleSectionHeader>
      </div>
      {expanded && (
        <SidebarOutline
          key={model.scope}
          model={model}
          anchorHint={effectiveAnchorHint}
          onRegisterScrollSync={name === "actions" ? registerScrollSync : undefined}
          heightModel={heightModel}
        >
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
  layout,
  menu,
  parent,
}: {
  readonly summary: SpaceSummary;
  readonly layout: SidebarRowLayout;
  readonly menu: () => RowCommands;
  readonly parent: string | null;
}) {
  const gt = useGT();
  const { mutate } = useEcho();
  const { navigate, close } = useSidebarNavigation();
  const { space } = summary;
  const { id, pinned, orchestratorThreadId } = space;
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
      <OrchestratorMetadata threadId={orchestratorThreadId} layout={layout}>
        {(status) => <SpaceFields summary={summary} layout={layout} orchestratorStatus={status} />}
      </OrchestratorMetadata>
    </button>
  );
}

function GoalRow({
  goal,
  automationPaused,
  parent,
  grouped,
  qualifier,
  progress,
  selected,
  layout,
}: {
  readonly goal: Goal;
  readonly automationPaused: boolean;
  readonly parent: string;
  readonly grouped: boolean;
  readonly qualifier: string | null;
  readonly progress: Progress;
  readonly selected: boolean;
  readonly layout: SidebarRowLayout;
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
        layout={layout}
        automationPaused={automationPaused}
        goal={goal}
        progress={progress}
        qualifier={qualifier}
      />
    </button>
  );
}

interface ActionRowProps {
  readonly action: Action;
  readonly space: Space | null;
  readonly goal: Goal | null;
  readonly parent: string | null;
  readonly scoped: boolean;
  readonly containLayout: boolean;
  readonly selected: boolean;
  readonly layout: SidebarRowLayout;
  readonly thread: string | undefined;
  readonly rootLabel: string;
  readonly snoozeLabel: string;
  readonly errorTitle: string;
  readonly onOpen: (actionId: Action["id"]) => void;
  readonly onSnooze: (action: Action, preset: SnoozePreset, selected: boolean) => Promise<void>;
  readonly onMenuOpenChange: (key: string, open: boolean) => void;
}

const ActionRow = memo(function ActionRow({
  action,
  space,
  goal,
  parent,
  scoped,
  containLayout,
  selected,
  layout,
  thread,
  rootLabel,
  snoozeLabel,
  errorTitle,
  onOpen,
  onSnooze,
  onMenuOpenChange,
}: ActionRowProps) {
  const context = [space?.name ?? rootLabel, goal?.title, thread, action.summary]
    .filter(Boolean)
    .join(" · ");
  const [pending, setPending] = useState(false);
  const [menuReady, setMenuReady] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const canSnooze = canSnoozeAction(action);
  const busy = useRef(false);

  const handleMenuOpenChange = (nextOpen: boolean) => {
    setMenuOpen(nextOpen);
    onMenuOpenChange(action.id, nextOpen);
  };

  const toggle = async (preset: SnoozePreset) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await onSnooze(action, preset, false);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: errorTitle,
        description: String(error),
      });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return (
    <div
      data-echo-row-surface=""
      className={cn(
        "group/row relative min-w-0",
        parent ? ["rounded-md", selected ? ACTIVE_ROW : IDLE_ROW] : ACTION_CARD,
        DRAG_SURFACE,
        containLayout && "[contain:layout_style]",
      )}
      aria-busy={pending}
    >
      <SharedTooltipTrigger
        side="right"
        className="max-w-sm wrap-anywhere"
        label={
          <>
            <strong className="block">{actionQueueTitle(action, thread)}</strong>
            {context}
          </>
        }
        render={
          <button
            type="button"
            className={cn(ROW, "scroll-mt-9", parent ? "ps-3" : "rounded-lg")}
            aria-keyshortcuts={
              canSnooze
                ? "Shift+F10 Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                : "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
            }
            data-sidebar-row={`action:${action.id}`}
            data-sidebar-parent={parent ?? "section:actions"}
            aria-current={selected ? "page" : undefined}
            onClick={() => onOpen(action.id)}
          />
        }
      >
        <ActionFields
          layout={layout}
          action={action}
          thread={thread}
          space={space}
          scoped={scoped}
          goal={goal}
          age={<SidebarAge timestamp={action.createdAt} />}
        />
      </SharedTooltipTrigger>
      {!canSnooze ? null : menuReady || menuOpen ? (
        <SnoozeMenu
          open={menuOpen}
          onOpenChange={handleMenuOpenChange}
          disabled={pending}
          side="bottom"
          showShortcut={false}
          triggerLabel=""
          dueAt={goal?.dueAt}
          action={action}
          onSelectPreset={(preset) =>
            selected ? void onSnooze(action, preset, true) : void toggle(preset)
          }
          triggerRender={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              className={ACCESSORY}
              data-sidebar-action-for={`action:${action.id}`}
              aria-label={snoozeLabel}
            />
          }
        />
      ) : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={pending}
          className={ACCESSORY}
          data-sidebar-action-for={`action:${action.id}`}
          aria-label={snoozeLabel}
          aria-haspopup="menu"
          aria-expanded={false}
          onClick={() => {
            setMenuReady(true);
            handleMenuOpenChange(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setMenuReady(true);
              handleMenuOpenChange(true);
            }
          }}
        >
          <ClockIcon className="size-3.5" />
        </Button>
      )}
    </div>
  );
});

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
  const { state, mutate, isInitialLoading } = useEcho();
  const canOperateAutomation = useCanOperateAutomation();
  const projects = useT3Projects();
  const { pathname } = useShownWorkspacePathname();
  const queue = useOpenActionQueue(spaceId);
  const { close, navigate } = useSidebarNavigation();
  const openAction = useOpenAction();
  const snoozeDetail = useDetailSnooze();

  const handleOpenAction = useStableFn((actionId: Action["id"]) => {
    close();
    openAction(actionId, { spaceId, collection: queue.collection });
  });
  const handleSnoozeAction = useStableFn(
    async (action: Action, preset: SnoozePreset, isSelected: boolean) => {
      if (isSelected) {
        await snoozeDetail(action, preset);
        return;
      }
      await mutate(ECHO_RPC_METHODS.actionsSnooze, {
        actionId: action.id,
        snoozedUntil: preset.snoozedUntil,
      });
    },
  );

  if (isInitialLoading) return null;

  const rootLabel = gt`Root`;
  const snoozeLabel = gt`Snooze action`;
  const actionErrorTitle = gt`Could not update action`;

  const { rootSummary, summaries, progress, threadTitles, goalsBySpace, threadProjects } =
    summarizeSidebar(state, threads, projects);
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
      : goal.status !== "achieved",
  );
  const threadKey = (action: Action) =>
    action.threadId && action.environmentId
      ? managedThreadKey(action.environmentId, action.threadId)
      : "";
  const pending = needle
    ? queue.actions.filter((action) => {
        const key = threadKey(action);
        const threadTitle = key ? threadTitles.get(key) : undefined;
        return matchesActionSearch(action, needle, {
          goalTitle: findGoalForAction(state, action)?.title,
          threadTitle,
          projectName: key ? threadProjects.get(key) : undefined,
          spaceName: action.spaceId ? state.spaces.get(action.spaceId)?.name : rootLabel,
        });
      })
    : queue.actions;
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
        automationPaused={!!state.automationPause}
        goal={goal}
        grouped={row.parent !== null}
        parent={row.parent ?? "section:goals"}
        layout={layout.goalRow}
        qualifier={needle && !spaceId ? (state.spaces.get(goal.spaceId)?.name ?? null) : null}
        progress={progress.get(goal.id) ?? { met: 0, total: 0, pending: 0 }}
        selected={selectedGoal === goal.id}
      />
    );
  };
  const sections =
    !spaceId && needle && layout.sections.includes("spaces")
      ? layout.sections.flatMap((id) => (id === "spaces" ? [id, "goals"] : [id]))
      : layout.sections;
  const actionHeightConfig: ActionHeightConfig = {
    layout: layout.actionRow,
    hasDue: (key) => {
      const action = byAction.get(key);
      return Boolean(action && findGoalForAction(state, action)?.dueAt);
    },
  };
  const containActionLayout = pending.length > 50;

  return (
    <div className="shrink-0">
      {sections.map((id) => {
        if (id === "orchestrator" && state.hydrated) {
          const summary =
            spaceId === null ? rootSummary : summaries.find(({ space }) => space.id === spaceId);
          if (!summary || !matches(gt`Orchestrator`, summary.space?.name ?? rootLabel)) return null;
          const route = resolveEchoRouteTarget(pathname);
          const current = route?.kind === "orchestrator" && route.spaceId === spaceId;
          return (
            <div key={id} data-echo-row-surface="" className="group/row relative mb-2 min-w-0">
              <button
                type="button"
                data-sidebar-section={id}
                data-sidebar-row={id}
                data-echo-search-hit={needle ? "" : undefined}
                aria-current={current ? "page" : undefined}
                className={cn(
                  ROW,
                  "px-(--sidebar-row-content-inset)",
                  current ? ACTIVE_ROW : IDLE_ROW,
                )}
                onClick={() => {
                  close();
                  void navigate(orchestratorDestination(spaceId));
                }}
              >
                <OrchestratorMetadata
                  threadId={resolveOrchestratorThreadId(state, spaceId)}
                  layout={layout.orchestratorRow}
                  includeThreadAge
                  automationPaused={state.automationPause !== null}
                >
                  {(status, updatedAt) => (
                    <OrchestratorFields
                      layout={layout.orchestratorRow}
                      space={summary.space}
                      goals={summary.goals}
                      working={summary.working}
                      pending={queue.actions.length}
                      status={status}
                      updatedAt={updatedAt}
                      hasAccessory={canOperateAutomation}
                    />
                  )}
                </OrchestratorMetadata>
              </button>
              {canOperateAutomation ? <AutomationSidebarCardControl className={ACCESSORY} /> : null}
            </div>
          );
        }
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
                  layout={layout.spaceRow}
                  menu={menu}
                  parent={row.parent}
                />
              )}
            </Section>
          );
        if (id === "goals")
          return (
            <Section
              key={id}
              name={id}
              spaceId={spaceId}
              label={gt`Goals`}
              ids={goals.map((goal) => goal.id)}
              selected={selectedGoal}
              searching={!!needle}
            >
              {renderGoal}
            </Section>
          );
        if (id === "actions")
          return (
            <Section
              key={id}
              name="actions"
              spaceId={spaceId}
              label={gt`Actions`}
              selected={selected}
              ids={pending.map((action) => action.id)}
              searching={!!needle}
              actionHeightConfig={actionHeightConfig}
            >
              {(row, _menu, renderState) => {
                const action = byAction.get(row.key)!;
                const isSelected = selected === action.id;
                if (!renderState.hydrated) {
                  return (
                    <button
                      type="button"
                      className={
                        row.parent
                          ? isSelected
                            ? OFFSCREEN_ACTION_GROUPED_SELECTED
                            : OFFSCREEN_ACTION_GROUPED_IDLE
                          : isSelected
                            ? OFFSCREEN_ACTION_CARD_SELECTED
                            : OFFSCREEN_ACTION_CARD_IDLE
                      }
                      style={{ height: renderState.placeholderHeight }}
                      aria-keyshortcuts="Shift+F10 Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                      data-sidebar-row={`action:${action.id}`}
                      data-sidebar-parent={row.parent ?? "section:actions"}
                      aria-current={isSelected ? "page" : undefined}
                      onClick={() => handleOpenAction(action.id)}
                    >
                      {actionQueueTitle(
                        action,
                        threadKey(action) ? threadTitles.get(threadKey(action)) : undefined,
                      )}
                    </button>
                  );
                }
                const key = threadKey(action);
                return (
                  <ActionRow
                    parent={row.parent}
                    action={action}
                    space={action.spaceId ? (state.spaces.get(action.spaceId) ?? null) : null}
                    goal={findGoalForAction(state, action)}
                    layout={layout.actionRow}
                    containLayout={containActionLayout}
                    scoped={spaceId !== null}
                    thread={key ? threadTitles.get(key) : undefined}
                    selected={isSelected}
                    rootLabel={rootLabel}
                    snoozeLabel={snoozeLabel}
                    errorTitle={actionErrorTitle}
                    onOpen={handleOpenAction}
                    onSnooze={handleSnoozeAction}
                    onMenuOpenChange={renderState.onMenuOpenChange}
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
