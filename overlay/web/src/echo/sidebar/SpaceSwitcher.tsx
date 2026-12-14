import { useOrderedSpaces } from "./useSidebarOutline";
import { selectBoardsForScope } from "@echo/client/state/boards";
import { selectSpaceGoals } from "@echo/client/state/goals";
import { selectActiveSpaces, selectSpaceProjects } from "@echo/client/state/spaces";
import { ECHO_RPC_METHODS, type Space, type SpaceId } from "@echo/contracts";
import { LegendList } from "@legendapp/list/react";
import { useNavigate } from "@tanstack/react-router";
import {
  BotMessageSquareIcon,
  ChevronsUpDownIcon,
  FolderRootIcon,
  Layers3Icon,
  LayersPlusIcon,
  LayoutDashboardIcon,
  Settings2Icon,
  SettingsIcon,
  TargetIcon,
} from "lucide-react";
import { Fragment, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useEcho } from "../EchoProvider";
import { CreateGoalDialog } from "../components/CreateGoalDialog";
import { CreateSpaceDialog } from "../components/CreateSpaceDialog";
import { SpaceIcon } from "../components/SpaceIcon";
import { boardDestination, orchestratorDestination } from "../routes/echoRoutes";
import {
  Button,
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxListVirtualized,
  ComboboxTrigger,
  ProjectPinButton,
  ProjectRowActions,
  type ResolvedKeybindingsConfig,
  ScopeRowIcon,
  ScrollArea,
  SidebarHeaderIconButton,
  VirtualizedComboboxList,
  isProjectPinShortcut,
  shortcutLabelForCommand,
  textDirection,
  toastManager,
  useComboboxFilter,
  useGT,
  useOrderWhileOpen,
  useSidebarMobile,
} from "../t3";
import { GoalSwitcher } from "./GoalSwitcher";
import { ScopePickerPopup, useScopePicker } from "./ScopePickerPopup";
import { SpaceCounts } from "./SidebarFields";
import {
  ADD,
  NEW_GOAL,
  ORCHESTRATOR,
  ROOT,
  SETTINGS,
  SET_UP_BOARD,
  spacePickerItems,
} from "./spacePicker";

const commandIcons = new Map([
  [ADD, LayersPlusIcon],
  [ROOT, FolderRootIcon],
  [ORCHESTRATOR, BotMessageSquareIcon],
  [NEW_GOAL, TargetIcon],
  [SETTINGS, Settings2Icon],
]);
const spaceKey = (space: Space) => `space:${space.id}`;

interface SidebarScopeProps {
  readonly spaceId: SpaceId | null;
  readonly keybindings: ResolvedKeybindingsConfig;
}

/** Occupies the same toolbar slot immediately before the native Projects picker. */
export function SidebarScopeButton({ spaceId, keybindings }: SidebarScopeProps) {
  const gt = useGT();
  if (spaceId) return <GoalSwitcher key={spaceId} spaceId={spaceId} />;
  return (
    <SpacePicker mode="sidebar" spaceId={null} keybindings={keybindings}>
      <ComboboxTrigger
        render={<SidebarHeaderIconButton data-space-switcher="" label={gt`Spaces`} />}
      >
        <Layers3Icon className="size-4" />
      </ComboboxTrigger>
    </SpacePicker>
  );
}

export function SpaceSwitcher({ spaceId, keybindings }: SidebarScopeProps & { spaceId: SpaceId }) {
  const gt = useGT();
  const { state } = useEcho();
  const active = state.spaces.get(spaceId);
  const title = active?.name ?? gt`Space`;
  const projects = selectSpaceProjects(state, spaceId).length;
  const goals = selectSpaceGoals(state, spaceId).filter((g) => g.status !== "achieved").length;

  return (
    <SpacePicker mode="sidebar" spaceId={spaceId} keybindings={keybindings}>
      <ComboboxTrigger
        render={
          <button
            type="button"
            data-space-switcher=""
            aria-label={gt`Switch Space, current ${{ title }}`}
            className="mb-1 flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none data-popup-open:bg-sidebar-row-selected"
          />
        }
      >
        {active && <SpaceIcon space={active} size={32} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-tight font-semibold tracking-tight">
            {title}
          </span>
          <span className="mt-0.5 block truncate text-xs leading-tight text-sidebar-muted-foreground">
            <SpaceCounts projects={projects} goals={goals} />
          </span>
        </span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
      </ComboboxTrigger>
    </SpacePicker>
  );
}

type SpacePickerProps = {
  readonly spaceId: SpaceId | null;
  readonly children: ReactNode;
} & (
  | { readonly mode: "sidebar"; readonly keybindings: ResolvedKeybindingsConfig }
  | {
      readonly mode: "orchestrator";
      readonly pending: ReadonlyMap<SpaceId | null, number>;
      readonly onSwitch: (id: SpaceId | null) => void;
    }
);

/** Both entry points use the native Project picker. Only the sidebar has management commands. */
export function SpacePicker(props: SpacePickerProps) {
  const { spaceId, mode } = props;
  const gt = useGT();
  const { state, mutate } = useEcho();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [dialog, setDialog] = useState<"space" | "goal" | null>(null);
  const picker = useScopePicker();
  const { open, query, combobox, changeOpen } = picker;
  const shortcutsRef = useRef<HTMLDivElement>(null);
  const filter = useComboboxFilter();
  const openingSettings = useRef(false);
  const pinning = useRef(new Set<SpaceId>());

  const active = mode === "sidebar" && spaceId !== null ? state.spaces.get(spaceId) : null;
  const selected = spaceId === null ? ROOT : `space:${spaceId}`;
  const pending = mode === "orchestrator" ? props.pending : null;

  // Match the native Project picker. A pin changes the order on the next open.
  const spaces = useOrderWhileOpen(useOrderedSpaces(selectActiveSpaces(state)), spaceKey, open);
  const byKey = new Map(spaces.map((space) => [spaceKey(space), space]));
  const boards = active ? selectBoardsForScope(state, active.id) : [];
  const boardByKey = new Map(boards.map((board) => [`board:${board.id}`, board]));

  const labelForKey = (key: string) => {
    if (key === ADD) return gt`Add space`;
    if (key === ROOT) return gt`Root`;
    if (key === ORCHESTRATOR) return gt`Orchestrator`;
    if (key === SET_UP_BOARD) return gt`Set up board`;
    if (key === NEW_GOAL) return gt`New goal`;
    if (key === SETTINGS) return gt`Space settings`;
    return byKey.get(key)?.name ?? boardByKey.get(key)?.title ?? "";
  };
  const search = query.trim();
  const { keys, filtered, firstBoard, firstAction, shortcutCount } = spacePickerItems(
    byKey.keys(),
    active ? boardByKey.keys() : null,
    search ? (key) => filter.contains(labelForKey(key), search) : null,
    mode,
  );
  const destinations = shortcutCount ? filtered.slice(shortcutCount) : filtered;
  const virtualized = !active || spaces.length > 16;
  const pinShortcut =
    open && mode === "sidebar" ? shortcutLabelForCommand(props.keybindings, "thread.pin") : null;

  function select(key: string | null) {
    if (!key || openingSettings.current) return;
    const space = byKey.get(key);
    if (mode === "orchestrator") {
      // A stale or archived destination must never resolve to Root.
      if (key !== ROOT && !space) return;
      const next = space?.id ?? null;
      changeOpen(false);
      if (next !== spaceId) props.onSwitch(next);
      return;
    }
    if (key === ADD || (key === NEW_GOAL && active)) {
      changeOpen(false);
      setDialog(key === ADD ? "space" : "goal");
      return;
    }
    if (key === SETTINGS && active) {
      openSettings(active);
      return;
    }
    if (key === ORCHESTRATOR && active) {
      if (isMobile) setOpenMobile(false);
      void navigate(orchestratorDestination(active.id));
      return;
    }
    const board = boardByKey.get(key);
    if (active && (board || key === SET_UP_BOARD)) {
      if (isMobile) setOpenMobile(false);
      void navigate(boardDestination(active.id, board?.slug ?? null, boards[0]?.slug));
      return;
    }
    if (!space && key !== ROOT) return;
    if (isMobile) setOpenMobile(false);
    if (space) {
      void navigate({ to: "/echo/spaces/$spaceId", params: { spaceId: space.id } });
    } else {
      void navigate({ to: "/echo" });
    }
  }

  function openSettings(space: Space, event?: SyntheticEvent) {
    event?.preventDefault();
    event?.stopPropagation();
    // A context click can also commit the option in Safari.
    openingSettings.current = true;
    changeOpen(false);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/spaces", search: { spaceId: space.id } });
  }

  async function togglePin(space: Space) {
    if (pinning.current.has(space.id)) return;
    pinning.current.add(space.id);
    try {
      await mutate(ECHO_RPC_METHODS.spacesUpdate, { spaceId: space.id, pinned: !space.pinned });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not update Space`,
        description: String(error),
      });
    } finally {
      pinning.current.delete(space.id);
    }
  }

  function renderItem(key: string, index: number) {
    const space = byKey.get(key);
    const label = labelForKey(key);
    const count = space && pending?.get(space.id);
    const isSelected = key === selected;
    const Icon = commandIcons.get(key) ?? LayoutDashboardIcon;
    return (
      <Fragment key={key}>
        {key === firstBoard && (
          <div className="flex h-7 items-center px-2 text-xs font-medium text-muted-foreground">
            {gt`Boards`}
          </div>
        )}
        {key === firstAction && index > 0 && (
          <div aria-hidden className="mx-2 my-1 h-px bg-border" />
        )}
        <ComboboxItem
          index={index}
          aria-posinset={index + 1}
          aria-setsize={filtered.length}
          hideIndicator
          value={key}
          aria-selected={isSelected}
          data-selected={undefined}
          onContextMenu={(event) => {
            if (space && mode === "sidebar") openSettings(space, event);
          }}
        >
          <ScopeRowIcon isSelected={isSelected}>
            {space ? <SpaceIcon space={space} size={16} /> : <Icon className="size-4 shrink-0" />}
          </ScopeRowIcon>
          <span className="min-w-0 truncate text-sm" dir={textDirection(label)}>
            {label}
          </span>
          {mode === "orchestrator" ? (
            <span className="ms-auto flex h-7 shrink-0 items-center sm:h-6">
              {count ? (
                <span
                  data-orchestrator-pending={count}
                  aria-label={gt`Pending actions: ${{ count }}`}
                  className="text-xs text-muted-foreground tabular-nums"
                >
                  {count}
                </span>
              ) : null}
            </span>
          ) : space ? (
            <ProjectRowActions
              pin={
                <ProjectPinButton
                  name={space.name}
                  pinned={space.pinned}
                  shortcutLabel={pinShortcut}
                  onToggle={() => void togglePin(space)}
                />
              }
              settings={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  tabIndex={-1}
                  aria-hidden="true"
                  title={gt`Space settings for ${{ space: space.name }}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => openSettings(space, event)}
                >
                  <SettingsIcon className="size-3.5" />
                </Button>
              }
            />
          ) : (
            <span className="ml-auto size-7 shrink-0 sm:size-6" />
          )}
        </ComboboxItem>
      </Fragment>
    );
  }

  return (
    <>
      <Combobox
        items={keys}
        filteredItems={filtered}
        autoHighlight
        virtualized={virtualized}
        itemToStringLabel={labelForKey}
        open={open}
        onOpenChange={(next, details) => {
          if (details.isCanceled) return;
          if (next) openingSettings.current = false;
          changeOpen(next);
        }}
        onItemHighlighted={(key, details) => {
          // Both sections share one keyboard order. The virtual scroller only
          // owns the rows below search, so its indices start after the shortcuts.
          const index = details.index - shortcutCount;
          if (virtualized && index < 0 && details.index >= 0 && details.reason === "keyboard") {
            shortcutsRef.current
              ?.querySelector(`[aria-posinset="${details.index + 1}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
          combobox.onItemHighlighted(open, key, { ...details, index });
        }}
        // The current Space is indicated on its row. Don't auto-scroll past the
        // shortcuts to highlight a potentially distant Space when opening.
        value={active ? null : selected}
        onValueChange={select}
      >
        {props.children}
        <ScopePickerPopup
          picker={picker}
          kind={mode === "sidebar" ? "space" : "orchestrator"}
          scoped={!!active}
          filtered={filtered}
          onSelect={select}
          onKeyDown={(event, highlighted) => {
            if (mode !== "sidebar") return;
            const space = byKey.get(highlighted ?? "");
            if (!space) return;
            if (isProjectPinShortcut(event, props.keybindings)) {
              event.preventDefault();
              event.stopPropagation();
              void togglePin(space);
            } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              openSettings(space, event);
            }
          }}
        >
          {shortcutCount ? (
            // Keep the text field outside the listbox. The two scroll areas
            // straddle it visually, without remounting the input as users type.
            <ComboboxListVirtualized flush className="contents">
              <ScrollArea
                ref={shortcutsRef}
                className="order-first h-auto max-h-[min(20rem,calc(var(--available-height)*0.6))] shrink-0"
                observeContent
                scrollbarGutter
                scrollFade
              >
                <div className="px-1 pt-1">{filtered.slice(0, shortcutCount).map(renderItem)}</div>
              </ScrollArea>
              <div aria-hidden className="order-first mx-3 mt-1 h-px shrink-0 bg-border" />
              {virtualized ? (
                <LegendList<string>
                  ref={combobox.listRef}
                  data={destinations}
                  keyExtractor={(key) => key}
                  renderItem={({ item, index }) => renderItem(item, index + shortcutCount)}
                  extraData={renderItem}
                  estimatedItemSize={32}
                  drawDistance={160}
                  className="h-80 min-h-0 overflow-x-hidden overscroll-y-contain py-1 ps-1 scrollbar-gutter-stable"
                />
              ) : (
                <ScrollArea className="h-auto" observeContent scrollbarGutter scrollFade>
                  <div className="p-1">
                    {destinations.map((key, index) => renderItem(key, index + shortcutCount))}
                  </div>
                </ScrollArea>
              )}
            </ComboboxListVirtualized>
          ) : virtualized ? (
            <VirtualizedComboboxList
              items={filtered}
              controller={combobox}
              extraData={{ spaces, boards, selected, pinShortcut, pending }}
              searchQuery={query}
              renderItem={renderItem}
            />
          ) : (
            <ComboboxList>{filtered.map(renderItem)}</ComboboxList>
          )}
        </ScopePickerPopup>
      </Combobox>
      {dialog === "space" && (
        <CreateSpaceDialog open onOpenChange={(value) => !value && setDialog(null)} />
      )}
      {dialog === "goal" && active && (
        <CreateGoalDialog
          key={active.id}
          spaceId={active.id}
          open
          onOpenChange={(value) => !value && setDialog(null)}
        />
      )}
    </>
  );
}
